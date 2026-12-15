// tests/board-auth-rate-limit.test.ts — P9 Board/daemon
// auth-failure rate limit (2026-12-15): token auth was enforced
// but a wrong token could be guessed online without limit (minted
// tokens are high-entropy; an operator-set RA_WEB_TOKEN may not
// be). Now: per-socket-address sliding window over
// presented-but-wrong tokens, 429 + Retry-After + plainMessage
// over the limit with no token comparison at all, missing token
// never counted, correct token clears the bucket, bucket map
// capped, forwarded-for never trusted, drive-by 403 / health /
// no-token 401 precedence unchanged.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AUTH_FAILURE_LIMIT,
  AUTH_FAILURE_LIMIT_CEILING,
  AUTH_FAILURE_MAX_CLIENTS,
  AUTH_FAILURE_WINDOW_CEILING_MS,
  AUTH_FAILURE_WINDOW_MS,
  AuthFailureLimiter,
  resolveAuthFailureLimit,
  resolveAuthFailureWindowMs,
} from "../src/server/auth.ts";
import { startDaemon } from "../src/server/daemon.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("resolveAuthFailureLimit/WindowMs (unit)", () => {
  test("defaults: 20 failures per 60s, ceilings pinned", () => {
    expect(AUTH_FAILURE_LIMIT).toBe(20);
    expect(AUTH_FAILURE_WINDOW_MS).toBe(60_000);
    expect(AUTH_FAILURE_LIMIT_CEILING).toBe(1000);
    expect(AUTH_FAILURE_WINDOW_CEILING_MS).toBe(3_600_000);
    expect(AUTH_FAILURE_MAX_CLIENTS).toBe(1024);
    expect(resolveAuthFailureLimit(undefined)).toBe(20);
    expect(resolveAuthFailureWindowMs(undefined)).toBe(60_000);
  });

  test("invalid values fall back to the default, never disable the guard", () => {
    for (const bad of [0, -1, -20, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(resolveAuthFailureLimit(bad)).toBe(AUTH_FAILURE_LIMIT);
      expect(resolveAuthFailureWindowMs(bad)).toBe(AUTH_FAILURE_WINDOW_MS);
    }
  });

  test("valid values floor and clamp to the ceiling", () => {
    expect(resolveAuthFailureLimit(3.9)).toBe(3);
    expect(resolveAuthFailureLimit(1)).toBe(1);
    expect(resolveAuthFailureLimit(999_999)).toBe(AUTH_FAILURE_LIMIT_CEILING);
    expect(resolveAuthFailureWindowMs(1500.9)).toBe(1500);
    expect(resolveAuthFailureWindowMs(999_999_999)).toBe(AUTH_FAILURE_WINDOW_CEILING_MS);
  });
});

describe("AuthFailureLimiter (unit)", () => {
  test("under the limit is not limited; the limit-th failure trips it", () => {
    const lim = new AuthFailureLimiter(3, 60_000);
    const t0 = 1_000_000;
    expect(lim.check("1.2.3.4", t0).limited).toBe(false);
    lim.recordFailure("1.2.3.4", t0);
    lim.recordFailure("1.2.3.4", t0 + 1);
    expect(lim.check("1.2.3.4", t0 + 2).limited).toBe(false);
    lim.recordFailure("1.2.3.4", t0 + 2);
    const gate = lim.check("1.2.3.4", t0 + 3);
    expect(gate.limited).toBe(true);
    // Retry when the oldest failure ages out of the window.
    expect(gate.retryAfterMs).toBe(t0 + 60_000 - (t0 + 3));
  });

  test("window slides: failures older than the window stop counting", () => {
    const lim = new AuthFailureLimiter(2, 1000);
    lim.recordFailure("a", 0);
    lim.recordFailure("a", 100);
    expect(lim.check("a", 200).limited).toBe(true);
    expect(lim.check("a", 1000).limited).toBe(false); // first aged out
    expect(lim.check("a", 1101).limited).toBe(false);
    expect(lim.size).toBe(0); // empty bucket pruned away
  });

  test("clients are independent; success clears only its own bucket", () => {
    const lim = new AuthFailureLimiter(2, 60_000);
    lim.recordFailure("a", 0);
    lim.recordFailure("a", 0);
    lim.recordFailure("b", 0);
    expect(lim.check("a", 1).limited).toBe(true);
    expect(lim.check("b", 1).limited).toBe(false);
    lim.recordSuccess("a");
    expect(lim.check("a", 1).limited).toBe(false);
    expect(lim.size).toBe(1);
  });

  test("unknown/empty/whitespace clients share one conservative bucket; keys capped", () => {
    const lim = new AuthFailureLimiter(2, 60_000);
    lim.recordFailure(null, 0);
    lim.recordFailure(undefined, 0);
    expect(lim.check("", 1).limited).toBe(true);
    expect(lim.check("   ", 1).limited).toBe(true);
    expect(lim.size).toBe(1);
    const huge = "x".repeat(10_000);
    lim.recordFailure(huge, 0);
    expect(lim.check(huge, 1).limited).toBe(false);
    expect(lim.size).toBe(2);
  });

  test("bucket map is capped: least-recently-active client evicted", () => {
    const lim = new AuthFailureLimiter(5, 60_000, 3);
    lim.recordFailure("a", 0);
    lim.recordFailure("b", 0);
    lim.recordFailure("c", 0);
    lim.recordFailure("a", 1); // a most-recently-active now
    lim.recordFailure("d", 2); // evicts b, not a
    expect(lim.size).toBe(3);
    lim.recordFailure("b", 3);
    lim.recordFailure("b", 3);
    lim.recordFailure("b", 3);
    lim.recordFailure("b", 3);
    expect(lim.check("b", 4).limited).toBe(false); // b restarted from 0 after eviction: 4 < 5
    expect(lim.size).toBe(3);
  });

  test("hostile constructor values fall back/clamp, guard stays on", () => {
    const lim = new AuthFailureLimiter(0, Number.NaN, 0);
    expect(lim.limit).toBe(AUTH_FAILURE_LIMIT);
    expect(lim.windowMs).toBe(AUTH_FAILURE_WINDOW_MS);
    expect(lim.maxClients).toBe(AUTH_FAILURE_MAX_CLIENTS);
    const clamped = new AuthFailureLimiter(10 ** 9, 10 ** 12);
    expect(clamped.limit).toBe(AUTH_FAILURE_LIMIT_CEILING);
    expect(clamped.windowMs).toBe(AUTH_FAILURE_WINDOW_CEILING_MS);
  });
});

// ---- live daemon ----

const PORT = 4373; // token + tiny limit, long window
const WINDOW_PORT = 4374; // token + tiny limit, short window
const OPEN_PORT = 4375; // no token (loopback default)
const TOKEN = "rate-limit-test-token";
let workDir = "";
let server: ReturnType<typeof startDaemon> | null = null;
let windowServer: ReturnType<typeof startDaemon> | null = null;
let openServer: ReturnType<typeof startDaemon> | null = null;

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), "ra-auth-rate-"));
  server = startDaemon({ port: PORT, cwd: workDir, token: TOKEN, authFailureLimit: 3, authFailureWindowMs: 60_000 });
  windowServer = startDaemon({ port: WINDOW_PORT, cwd: workDir, token: TOKEN, authFailureLimit: 2, authFailureWindowMs: 400 });
  openServer = startDaemon({ port: OPEN_PORT, cwd: workDir });
});

afterAll(() => {
  server?.stop(true);
  windowServer?.stop(true);
  openServer?.stop(true);
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

const wrong = (port: number, extra: Record<string, string> = {}) =>
  fetch(`http://127.0.0.1:${port}/api/state`, { headers: { authorization: "Bearer wrong-guess", ...extra } });

describe("daemon auth-failure rate limit (live)", () => {
  test("missing token is a first visit: repeated 401s never trip the limit, then correct token works", async () => {
    for (let i = 0; i < 6; i++) {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/state`);
      expect(res.status).toBe(401);
      await res.text();
    }
    const ok = await fetch(`http://127.0.0.1:${PORT}/api/state`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(ok.status).toBe(200);
    await ok.text();
  });

  test("wrong tokens: limit-th is still 401, next is 429 + Retry-After + plainMessage + security headers; even the correct token waits", async () => {
    for (let i = 0; i < 3; i++) {
      const res = await wrong(PORT);
      expect(res.status).toBe(401);
      const body = (await res.json()) as { error: string };
      expect(body.error).toContain("unauthorized");
    }
    const limited = await wrong(PORT);
    expect(limited.status).toBe(429);
    const retryAfter = Number(limited.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(limited.headers.get("x-content-type-options")).toBe("nosniff");
    const body = (await limited.json()) as { error: string; plainMessage: string; retryAfterSeconds: number };
    expect(body.error).toBe("too_many_auth_failures");
    expect(body.plainMessage).toContain("Too many wrong sign-in codes");
    expect(body.retryAfterSeconds).toBe(retryAfter);
    // No comparison while limited: the correct token also waits
    // (comparing anyway would keep the guessing oracle open).
    const correct = await fetch(`http://127.0.0.1:${PORT}/api/state`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(correct.status).toBe(429);
    await correct.text();
    // But a request with NO token is still the plain first-visit 401,
    // and health stays public while limited.
    const noToken = await fetch(`http://127.0.0.1:${PORT}/api/state`);
    expect(noToken.status).toBe(401);
    await noToken.text();
    const health = await fetch(`http://127.0.0.1:${PORT}/health`);
    expect(health.status).toBe(200);
    await health.text();
  });

  test("forwarded-for spoofing does not reset the bucket (socket address only)", async () => {
    // PORT is already limited from the previous test (same socket
    // address); a fresh spoofed forwarded-for must not help.
    const res = await wrong(PORT, { "x-forwarded-for": "203.0.113.99" });
    expect(res.status).toBe(429);
    await res.text();
    const res2 = await wrong(PORT, { "x-forwarded-for": "198.51.100.7, 10.0.0.1" });
    expect(res2.status).toBe(429);
    await res2.text();
  });

  test("drive-by 403 still precedes the rate limit", async () => {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/state`, {
      headers: { authorization: "Bearer wrong-guess", origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
    await res.text();
  });

  test("window expiry restores access; success clears the bucket for the next round", async () => {
    for (let i = 0; i < 2; i++) {
      const res = await wrong(WINDOW_PORT);
      expect(res.status).toBe(401);
      await res.text();
    }
    const limited = await wrong(WINDOW_PORT);
    expect(limited.status).toBe(429);
    await limited.text();
    await sleep(500); // window is 400ms
    const ok = await fetch(`http://127.0.0.1:${WINDOW_PORT}/api/state`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(ok.status).toBe(200);
    await ok.text();
    // One fresh wrong guess after success: 401, not an instant 429.
    const oneWrong = await wrong(WINDOW_PORT);
    expect(oneWrong.status).toBe(401);
    await oneWrong.text();
    const okAgain = await fetch(`http://127.0.0.1:${WINDOW_PORT}/api/state`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(okAgain.status).toBe(200);
    await okAgain.text();
  });

  test("no-token loopback daemon is unaffected (auth not enforced)", async () => {
    for (let i = 0; i < 5; i++) {
      const res = await fetch(`http://127.0.0.1:${OPEN_PORT}/api/state`, { headers: { authorization: "Bearer anything" } });
      expect(res.status).toBe(200);
      await res.text();
    }
  });
});
