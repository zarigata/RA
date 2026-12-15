// tests/board-body-timeout.test.ts — P9 Board/daemon request-body
// read deadline (2026-12-15): bodies were size-capped (413) but not
// time-capped, so a client dripping bytes slowly — or stalled
// mid-body — held the handler/connection indefinitely (slowloris
// against the daemon that owns sessions). The capped reader now
// enforces a total deadline (drip chunks do not reset it), cancels
// the stream on expiry, and the daemon answers 408 body_timeout
// with advanced message + starter plainMessage, handler never
// invoked, precedence (403/401/405/OPTIONS/404/413) unchanged.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { connect } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REQUEST_BODY_READ_TIMEOUT_MS, readBodyCapped, startDaemon } from "../src/server/daemon.ts";

const enc = new TextEncoder();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function streamRequest(stream: ReadableStream<Uint8Array>, headers: Record<string, string> = {}): Request {
  return new Request("http://127.0.0.1/x", {
    method: "POST",
    body: stream,
    headers,
    // @ts-expect-error duplex is required by some runtimes for stream bodies
    duplex: "half",
  });
}

describe("readBodyCapped deadline (unit)", () => {
  test("default deadline is 10 s", () => {
    expect(REQUEST_BODY_READ_TIMEOUT_MS).toBe(10_000);
  });

  test("stall before the first byte times out and cancels the stream", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull() { /* never enqueue, never close */ },
      cancel() { cancelled = true; },
    });
    const started = Date.now();
    expect(await readBodyCapped(streamRequest(stream), 1024, 120)).toEqual({ ok: false, reason: "timeout" });
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(cancelled).toBe(true);
  });

  test("drip-fed chunks do not reset the total deadline", async () => {
    let cancelled = false;
    let drip: ReturnType<typeof setInterval> | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // One byte every 30 ms, forever: an idle-timeout reader
        // would never fire; the total deadline must.
        drip = setInterval(() => {
          try { controller.enqueue(enc.encode("x")); } catch { /* cancelled */ }
        }, 30);
      },
      cancel() {
        cancelled = true;
        clearInterval(drip);
      },
    });
    const started = Date.now();
    expect(await readBodyCapped(streamRequest(stream), 1_048_576, 150)).toEqual({ ok: false, reason: "timeout" });
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(120);
    expect(elapsed).toBeLessThan(3_000);
    expect(cancelled).toBe(true);
  });

  test("a body completing inside the deadline succeeds byte-identical", async () => {
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(enc.encode('{"prompt":"slow'));
        await sleep(40);
        controller.enqueue(enc.encode(' but fine"}'));
        controller.close();
      },
    });
    const capped = await readBodyCapped(streamRequest(stream), 1024, 2_000);
    expect(capped.ok).toBe(true);
    if (capped.ok) expect(new TextDecoder().decode(capped.bytes)).toBe('{"prompt":"slow but fine"}');
  });

  test("invalid timeout values fall back to the default, never disable it", async () => {
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const req = new Request("http://127.0.0.1/x", { method: "POST", body: "hello" });
      const capped = await readBodyCapped(req, 1024, bad);
      expect(capped.ok).toBe(true);
      if (capped.ok) expect(new TextDecoder().decode(capped.bytes)).toBe("hello");
    }
  });

  test("declared-oversized beats stall: 413 path, no waiting for the deadline", async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull() { /* stalled forever */ },
    });
    const started = Date.now();
    expect(
      await readBodyCapped(streamRequest(stream, { "Content-Length": "999999999" }), 64, 5_000),
    ).toEqual({ ok: false, reason: "too_large" });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  test("a stream error before the deadline is read_error, not timeout", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode("partial"));
        controller.error(new Error("boom"));
      },
    });
    expect(await readBodyCapped(streamRequest(stream), 1024, 5_000)).toEqual({ ok: false, reason: "read_error" });
  });

  test("a cancel() that never settles cannot extend the deadline unboundedly", async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull() { /* stalled */ },
      cancel() { return new Promise<void>(() => { /* never settles */ }); },
    });
    const started = Date.now();
    expect(await readBodyCapped(streamRequest(stream), 1024, 100)).toEqual({ ok: false, reason: "timeout" });
    // 100 ms deadline + bounded 250 ms cancel grace, generous slack.
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});

// Live daemon with a short injected deadline; raw socket so the
// partial-body drip framing is exact.
const PORT = 4361;
let server: ReturnType<typeof startDaemon> | null = null;
const workDir = mkdtempSync(join(tmpdir(), "ra-body-timeout-"));
beforeAll(() => {
  server = startDaemon({ port: PORT, cwd: workDir, bodyReadTimeoutMs: 200 });
});
afterAll(() => {
  server?.stop(true);
  rmSync(workDir, { recursive: true, force: true });
});

/** Send raw bytes, collect the response until the socket closes or
 *  `waitMs` passes (then destroy). Resolves the raw response text. */
function rawSocket(bytes: string, waitMs = 5_000): Promise<string> {
  return new Promise((resolve) => {
    const sock = connect(PORT, "127.0.0.1", () => sock.write(bytes));
    let out = "";
    const done = () => {
      sock.destroy();
      resolve(out);
    };
    const timer = setTimeout(done, waitMs);
    sock.on("data", (d) => {
      out += d.toString("utf-8");
      // A complete small JSON response with Content-Length: stop
      // early instead of waiting for the server to close.
      const head = out.split("\r\n\r\n")[0] ?? "";
      const body = out.slice(head.length + 4);
      const len = Number(/content-length: (\d+)/i.exec(head)?.[1] ?? NaN);
      if (Number.isFinite(len) && body.length >= len) {
        clearTimeout(timer);
        done();
      }
    });
    sock.on("error", () => {
      clearTimeout(timer);
      resolve(out);
    });
    sock.on("close", () => {
      clearTimeout(timer);
      resolve(out);
    });
  });
}

describe("daemon body deadline (live)", () => {
  test("partial body held past the deadline answers 408 body_timeout, no side effect, daemon still serves", async () => {
    const partial = '{"role":"slowloris-probe","task":"never lands"';
    const res = await rawSocket(
      `POST /api/tree/event HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nContent-Type: application/json\r\nContent-Length: 500\r\nConnection: close\r\n\r\n${partial}`,
    );
    expect(res).toContain("408");
    expect(res.toLowerCase()).toContain("x-content-type-options: nosniff");
    const body = JSON.parse(res.split("\r\n\r\n")[1] ?? "{}") as Record<string, unknown>;
    expect(body.ok).toBe(false);
    expect(body.error).toBe("body_timeout");
    expect(body.timeoutMs).toBe(200);
    expect(typeof body.message).toBe("string");
    expect(typeof body.plainMessage).toBe("string");
    expect(String(body.plainMessage)).not.toContain("slowloris");

    // Handler never ran: the probe node is not in the tree.
    const tree = (await (await fetch(`http://127.0.0.1:${PORT}/api/tree`)).json()) as { tree: unknown };
    expect(JSON.stringify(tree)).not.toContain("slowloris-probe");

    // Daemon unharmed: health + a normal under-deadline POST work.
    const health = await fetch(`http://127.0.0.1:${PORT}/health`);
    expect(health.status).toBe(200);
    const ok = await fetch(`http://127.0.0.1:${PORT}/api/tree/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "deadline-ok", task: "lands fine" }),
    });
    expect(ok.status).toBe(200);
  });

  test("unknown path stays 404 without waiting on the body; wrong verb stays 405", async () => {
    const started = Date.now();
    const res = await rawSocket(
      `POST /no-such-route HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nContent-Length: 500\r\nConnection: close\r\n\r\n{"partial":`,
      2_000,
    );
    expect(res).toContain("404");
    expect(Date.now() - started).toBeLessThan(2_000);

    const wrongVerb = await fetch(`http://127.0.0.1:${PORT}/api/promptup`);
    expect(wrongVerb.status).toBe(405);
  });
});
