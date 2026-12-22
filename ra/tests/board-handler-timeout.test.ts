// tests/board-handler-timeout.test.ts — P9 Board/daemon
// slow-handler deadline (2026-12-15): Bun.serve's default
// idleTimeout is 10 s, so any handler sending nothing for 10 s had
// its socket silently dropped (empty reply, no JSON) — but skill
// URL import legitimately fetches with a 15 s timeout, so a
// starter user importing from a slow-but-working link got a
// generic fetch failure instead of RA's plain-words answer.
// Non-SSE handlers now answer an honest 504 handler_timeout past
// the deadline, Bun's idleTimeout is pinned above it, and SSE
// (long-lived by design, cap + byte-budget bounded) is excluded.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HANDLER_TIMEOUT_CEILING_MS,
  HANDLER_TIMEOUT_MS,
  daemonIdleTimeoutSeconds,
  isSseRoute,
  resolveHandlerTimeoutMs,
  startDaemon,
  withHandlerDeadline,
} from "../src/server/daemon.ts";
import { URL_IMPORT_CAPS } from "../src/skills-import.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const req = (path: string, method = "GET") => new Request(`http://127.0.0.1${path}`, { method });

describe("handler deadline resolution (unit)", () => {
  test("default deadline exceeds the longest legitimate handler wait (skill URL fetch)", () => {
    expect(HANDLER_TIMEOUT_MS).toBe(45_000);
    expect(HANDLER_TIMEOUT_MS).toBeGreaterThan(URL_IMPORT_CAPS.timeoutMs);
    // And Bun's old 10 s default really was below the fetch timeout:
    expect(URL_IMPORT_CAPS.timeoutMs).toBeGreaterThan(10_000);
  });

  test("invalid injected values fall back; oversized clamp; valid pass through", () => {
    expect(resolveHandlerTimeoutMs(undefined)).toBe(HANDLER_TIMEOUT_MS);
    expect(resolveHandlerTimeoutMs(NaN)).toBe(HANDLER_TIMEOUT_MS);
    expect(resolveHandlerTimeoutMs(Infinity)).toBe(HANDLER_TIMEOUT_MS);
    expect(resolveHandlerTimeoutMs(0)).toBe(HANDLER_TIMEOUT_MS);
    expect(resolveHandlerTimeoutMs(-5)).toBe(HANDLER_TIMEOUT_MS);
    expect(resolveHandlerTimeoutMs(1_500)).toBe(1_500);
    expect(resolveHandlerTimeoutMs(10_000_000)).toBe(HANDLER_TIMEOUT_CEILING_MS);
  });

  test("idleTimeout is always pinned above the deadline, within Bun's 255 s max", () => {
    expect(daemonIdleTimeoutSeconds(HANDLER_TIMEOUT_MS)).toBe(60);
    expect(daemonIdleTimeoutSeconds(200)).toBe(16);
    expect(daemonIdleTimeoutSeconds(HANDLER_TIMEOUT_CEILING_MS)).toBe(255);
    expect(daemonIdleTimeoutSeconds(NaN)).toBe(60);
    for (const ms of [1, 1_000, 15_000, 45_000, 120_000, 240_000]) {
      expect(daemonIdleTimeoutSeconds(ms) * 1000).toBeGreaterThan(resolveHandlerTimeoutMs(ms));
    }
  });

  test("only GET/HEAD /api/events counts as the SSE route", () => {
    expect(isSseRoute(req("/api/events"))).toBe(true);
    expect(isSseRoute(req("/api/events", "HEAD"))).toBe(true);
    expect(isSseRoute(req("/api/events", "POST"))).toBe(false);
    expect(isSseRoute(req("/api/state"))).toBe(false);
    expect(isSseRoute(req("/api/events/extra"))).toBe(false);
  });
});

describe("withHandlerDeadline (unit)", () => {
  test("fast handler passes through untouched", async () => {
    const res = await withHandlerDeadline(req("/api/state"), Promise.resolve(new Response("ok", { status: 200 })), 1_000);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });

  test("handler completing inside the deadline succeeds", async () => {
    const slow = (async () => { await sleep(60); return new Response("slow-ok"); })();
    const res = await withHandlerDeadline(req("/api/skills/import/preview", "POST"), slow, 2_000);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("slow-ok");
  });

  test("handler past the deadline answers 504 with plain words, promptly", async () => {
    const hung = (async () => { await sleep(5_000); return new Response("too late"); })();
    const started = Date.now();
    const res = await withHandlerDeadline(req("/api/state"), hung, 150);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(res.status).toBe(504);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(false);
    expect(body.error).toBe("handler_timeout");
    expect(body.timeoutMs).toBe(150);
    expect(typeof body.message).toBe("string");
    expect(typeof body.plainMessage).toBe("string");
    expect(String(body.plainMessage)).not.toContain("handler_timeout");
  });

  test("late rejection after the 504 is swallowed, never unhandled", async () => {
    const rejecting = (async () => { await sleep(80); throw new Error("late boom"); })();
    const res = await withHandlerDeadline(req("/api/state"), rejecting, 30);
    expect(res.status).toBe(504);
    await sleep(150); // an unhandled rejection would fail the run here
  });

  test("fast rejection still propagates (real errors are not masked as 504)", async () => {
    const failing = Promise.reject(new Error("real failure"));
    await expect(withHandlerDeadline(req("/api/state"), failing, 1_000)).rejects.toThrow("real failure");
  });

  test("SSE route is never cut by the deadline", async () => {
    const stream = (async () => { await sleep(120); return new Response("stream"); })();
    const res = await withHandlerDeadline(req("/api/events"), stream, 30);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("stream");
  });

  test("invalid injected deadline falls back instead of firing instantly", async () => {
    const slow = (async () => { await sleep(60); return new Response("ok"); })();
    const res = await withHandlerDeadline(req("/api/state"), slow, NaN);
    expect(res.status).toBe(200);
  });
});

// Live: the regression itself. A skill link slower than Bun's old
// 10 s idle default (but inside the 15 s fetch timeout) must now
// answer with a real preview, not a dropped connection.
// Assigned by the OS in beforeAll: fixed ports made this file fail
// wholesale whenever another process held one — a second suite run on
// the same machine, say (issue #25).
let PORT = 0;
let SLOW_SKILL_PORT = 0;
let SHORT_PORT = 0;
let server: ReturnType<typeof startDaemon> | null = null;
let shortServer: ReturnType<typeof startDaemon> | null = null;
let slowSkill: ReturnType<typeof Bun.serve> | null = null;
const workDir = mkdtempSync(join(tmpdir(), "ra-handler-timeout-"));

beforeAll(() => {
  server = startDaemon({ port: 0, cwd: workDir });
  PORT = server.port;
  // Short injected deadline: the skill-import preview below waits
  // on a 3 s link, so this daemon must answer 504 plain words.
  shortServer = startDaemon({ port: 0, cwd: workDir, handlerTimeoutMs: 400 });
  SHORT_PORT = shortServer.port;
  slowSkill = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 60,
    async fetch(req) {
      const url = new URL(req.url);
      const delay = url.pathname === "/very-slow/SKILL.md" ? 10_500 : 3_000;
      await sleep(delay);
      return new Response(
        "---\nname: slow-skill\ndescription: Arrives slowly but surely.\nwhen-to-use: When testing slow links.\n---\n\n# slow-skill\n\nBody.\n",
        { headers: { "Content-Type": "text/markdown" } },
      );
    },
  });
  SLOW_SKILL_PORT = slowSkill.port;
});
afterAll(() => {
  server?.stop(true);
  shortServer?.stop(true);
  slowSkill?.stop(true);
  rmSync(workDir, { recursive: true, force: true });
});

describe("daemon handler deadline (live)", () => {
  test("skill import from a link slower than Bun's old 10 s idle default now answers a preview", async () => {
    const started = Date.now();
    const res = await fetch(`http://127.0.0.1:${PORT}/api/skills/import/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "url", url: `http://127.0.0.1:${SLOW_SKILL_PORT}/very-slow/SKILL.md` }),
    });
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThan(10_000); // really past the old drop point
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(JSON.stringify(body)).toContain("slow-skill");
  }, 30_000);

  test("injected short deadline answers 504 handler_timeout with plain words + security headers", async () => {
    const started = Date.now();
    const res = await fetch(`http://127.0.0.1:${SHORT_PORT}/api/skills/import/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "url", url: `http://127.0.0.1:${SLOW_SKILL_PORT}/slow/SKILL.md` }),
    });
    expect(Date.now() - started).toBeLessThan(2_500); // answered at the deadline, not the 3 s link
    expect(res.status).toBe(504);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(false);
    expect(body.error).toBe("handler_timeout");
    expect(body.timeoutMs).toBe(400);
    expect(typeof body.plainMessage).toBe("string");
    expect(String(body.plainMessage)).toContain("still running");
  }, 15_000);

  test("daemon still serves normally after a 504; fast routes unaffected", async () => {
    const health = await fetch(`http://127.0.0.1:${SHORT_PORT}/health`);
    expect(health.status).toBe(200);
    const state = await fetch(`http://127.0.0.1:${PORT}/api/state`);
    expect(state.status).toBe(200);
  });

  test("SSE stream stays open past a short handler deadline", async () => {
    const controller = new AbortController();
    const res = await fetch(`http://127.0.0.1:${SHORT_PORT}/api/events`, { signal: controller.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    await sleep(700); // past the 400 ms handler deadline
    const second = await Promise.race([
      reader.read(),
      sleep(3_000).then(() => "still-open" as const),
    ]);
    // Either a telemetry/heartbeat frame arrived or the stream is
    // simply still open — never a 504, never closed by the deadline.
    if (second !== "still-open") expect(second.done).toBe(false);
    controller.abort();
  }, 15_000);
});
