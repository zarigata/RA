// tests/board-inflight-cap.test.ts — P9 Board/daemon global
// in-flight request cap (2026-12-15): the 45 s handler deadline
// bounded how long one non-SSE request may run, but concurrency
// was unbounded, so a burst of slow requests (skill-import
// fetches, wedged handlers, slow bodies) piled up sockets/memory
// and the starter user got hangs instead of a plain-words "busy".
// Now: bounded in-flight count, immediate 503 too_many_requests +
// Retry-After + plainMessage over cap (handler never invoked),
// SSE exempt (subscriber-capped), /health exempt PROVISIONAL
// (cheap liveness: busy must not read as dead), and the counter
// decrements on every exit path — return, throw, deadline 504,
// client disconnect — because a leak would be a permanent 503.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, type Socket } from "node:net";
import {
  IN_FLIGHT_RETRY_AFTER_SECONDS,
  InFlightRequestLimiter,
  MAX_IN_FLIGHT_REQUESTS,
  MAX_IN_FLIGHT_REQUESTS_CEILING,
  isInFlightExemptRoute,
  resolveMaxInFlightRequests,
  startDaemon,
  withHandlerDeadline,
  withInFlightCap,
} from "../src/server/daemon.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const req = (path: string, method = "GET", signal?: AbortSignal) =>
  new Request(`http://127.0.0.1${path}`, { method, ...(signal ? { signal } : {}) });

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe("in-flight cap resolution (unit)", () => {
  test("defaults: 64 in flight, 1024 ceiling, 5 s Retry-After", () => {
    expect(MAX_IN_FLIGHT_REQUESTS).toBe(64);
    expect(MAX_IN_FLIGHT_REQUESTS_CEILING).toBe(1024);
    expect(IN_FLIGHT_RETRY_AFTER_SECONDS).toBe(5);
    expect(resolveMaxInFlightRequests(undefined)).toBe(MAX_IN_FLIGHT_REQUESTS);
  });

  test("invalid values fall back to the default, never disable the guard", () => {
    for (const bad of [undefined, 0, -1, -64, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(resolveMaxInFlightRequests(bad)).toBe(MAX_IN_FLIGHT_REQUESTS);
    }
  });

  test("valid values floor and clamp to the ceiling", () => {
    expect(resolveMaxInFlightRequests(1)).toBe(1);
    expect(resolveMaxInFlightRequests(2.9)).toBe(2);
    expect(resolveMaxInFlightRequests(64)).toBe(64);
    expect(resolveMaxInFlightRequests(1_000_000)).toBe(MAX_IN_FLIGHT_REQUESTS_CEILING);
  });

  test("only SSE and /health are exempt", () => {
    expect(isInFlightExemptRoute(req("/api/events"))).toBe(true);
    expect(isInFlightExemptRoute(req("/api/events", "HEAD"))).toBe(true);
    expect(isInFlightExemptRoute(req("/api/events", "POST"))).toBe(false);
    expect(isInFlightExemptRoute(req("/health"))).toBe(true);
    expect(isInFlightExemptRoute(req("/health", "HEAD"))).toBe(true);
    expect(isInFlightExemptRoute(req("/health", "POST"))).toBe(true);
    expect(isInFlightExemptRoute(req("/health/extra"))).toBe(false);
    expect(isInFlightExemptRoute(req("/api/state"))).toBe(false);
    expect(isInFlightExemptRoute(req("/"))).toBe(false);
  });
});

describe("InFlightRequestLimiter (unit)", () => {
  test("boundary is exact; release is idempotent and floored at zero", () => {
    const limiter = new InFlightRequestLimiter(2);
    expect(limiter.cap).toBe(2);
    expect(limiter.active).toBe(0);
    expect(limiter.full).toBe(false);
    expect(limiter.tryAcquire()).toBe(true);
    expect(limiter.tryAcquire()).toBe(true);
    expect(limiter.active).toBe(2);
    expect(limiter.full).toBe(true);
    expect(limiter.tryAcquire()).toBe(false);
    expect(limiter.active).toBe(2);
    limiter.release();
    expect(limiter.tryAcquire()).toBe(true);
    limiter.release();
    limiter.release();
    limiter.release(); // double-release mints no extra slots
    expect(limiter.active).toBe(0);
    expect(limiter.tryAcquire()).toBe(true);
    expect(limiter.tryAcquire()).toBe(true);
    expect(limiter.tryAcquire()).toBe(false);
  });

  test("invalid injected cap falls back; oversized clamps", () => {
    expect(new InFlightRequestLimiter(undefined).cap).toBe(MAX_IN_FLIGHT_REQUESTS);
    expect(new InFlightRequestLimiter(0).cap).toBe(MAX_IN_FLIGHT_REQUESTS);
    expect(new InFlightRequestLimiter(NaN).cap).toBe(MAX_IN_FLIGHT_REQUESTS);
    expect(new InFlightRequestLimiter(1_000_000).cap).toBe(MAX_IN_FLIGHT_REQUESTS_CEILING);
  });
});

describe("withInFlightCap (unit)", () => {
  test("under cap passes through untouched; slot held during, freed after", async () => {
    const limiter = new InFlightRequestLimiter(2);
    let activeDuring = -1;
    const res = await withInFlightCap(req("/api/state"), limiter, async () => {
      activeDuring = limiter.active;
      return new Response("ok", { status: 200 });
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
    expect(activeDuring).toBe(1);
    expect(limiter.active).toBe(0);
  });

  test("at cap: immediate 503 + Retry-After + plain words, handler never invoked; freeing a slot admits again", async () => {
    const limiter = new InFlightRequestLimiter(2);
    const a = deferred<Response>();
    const b = deferred<Response>();
    const pa = withInFlightCap(req("/api/state"), limiter, () => a.promise);
    const pb = withInFlightCap(req("/api/board"), limiter, () => b.promise);
    expect(limiter.active).toBe(2);

    let invoked = false;
    const started = Date.now();
    const over = await withInFlightCap(req("/api/state"), limiter, async () => {
      invoked = true;
      return new Response("must not run");
    });
    expect(Date.now() - started).toBeLessThan(1_000); // immediate, never queued
    expect(invoked).toBe(false);
    expect(over.status).toBe(503);
    expect(over.headers.get("retry-after")).toBe(String(IN_FLIGHT_RETRY_AFTER_SECONDS));
    const body = (await over.json()) as Record<string, unknown>;
    expect(body.ok).toBe(false);
    expect(body.error).toBe("too_many_requests");
    expect(body.limit).toBe(2);
    expect(body.retryAfterSeconds).toBe(IN_FLIGHT_RETRY_AFTER_SECONDS);
    expect(String(body.message)).toContain("2");
    expect(typeof body.plainMessage).toBe("string");
    expect(String(body.plainMessage)).toContain("busy");
    expect(String(body.plainMessage)).toContain("try again");
    expect(String(body.plainMessage)).not.toContain("too_many_requests");
    expect(String(body.plainMessage)).not.toContain("503");
    expect(String(body.plainMessage)).not.toContain("in flight");
    expect(limiter.active).toBe(2); // refused request took no slot

    a.resolve(new Response("a"));
    expect((await pa).status).toBe(200);
    expect(limiter.active).toBe(1);
    const admitted = await withInFlightCap(req("/api/state"), limiter, async () => new Response("in"));
    expect(admitted.status).toBe(200);
    b.resolve(new Response("b"));
    expect((await pb).status).toBe(200);
    expect(limiter.active).toBe(0);
  });

  test("handler throw propagates and frees the slot (no leak)", async () => {
    const limiter = new InFlightRequestLimiter(1);
    await expect(
      withInFlightCap(req("/api/state"), limiter, async () => { throw new Error("boom"); }),
    ).rejects.toThrow("boom");
    expect(limiter.active).toBe(0);
    const res = await withInFlightCap(req("/api/state"), limiter, async () => new Response("ok"));
    expect(res.status).toBe(200);
    expect(limiter.active).toBe(0);
  });

  test("deadline 504 frees the slot while the handler still runs in the background", async () => {
    const limiter = new InFlightRequestLimiter(1);
    const hung = deferred<Response>();
    const r = req("/api/skills/import/preview", "POST");
    const res = await withInFlightCap(r, limiter, () => withHandlerDeadline(r, hung.promise, 30));
    expect(res.status).toBe(504);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBe("handler_timeout");
    expect(limiter.active).toBe(0); // freed at the 504, not at handler end
    const next = await withInFlightCap(req("/api/state"), limiter, async () => new Response("ok"));
    expect(next.status).toBe(200);
    hung.resolve(new Response("too late"));
    await sleep(20);
    expect(limiter.active).toBe(0); // late finish cannot double-free
  });

  test("client disconnect frees the slot while the handler is still pending", async () => {
    const limiter = new InFlightRequestLimiter(1);
    const abort = new AbortController();
    const pending = deferred<Response>();
    const p = withInFlightCap(req("/api/state", "GET", abort.signal), limiter, () => pending.promise);
    expect(limiter.active).toBe(1);
    abort.abort();
    expect(limiter.active).toBe(0); // freed on disconnect, handler still pending
    const next = await withInFlightCap(req("/api/state"), limiter, async () => new Response("ok"));
    expect(next.status).toBe(200);
    pending.resolve(new Response("late"));
    expect((await p).status).toBe(200);
    expect(limiter.active).toBe(0); // finally after abort is a no-op
  });

  test("already-aborted signal holds no slot", async () => {
    const limiter = new InFlightRequestLimiter(1);
    const abort = new AbortController();
    abort.abort();
    let activeDuring = -1;
    const res = await withInFlightCap(req("/api/state", "GET", abort.signal), limiter, async () => {
      activeDuring = limiter.active;
      return new Response("ok");
    });
    expect(res.status).toBe(200);
    expect(activeDuring).toBe(0);
    expect(limiter.active).toBe(0);
  });

  test("SSE and /health pass through even at the cap; lookalikes do not", async () => {
    const limiter = new InFlightRequestLimiter(1);
    expect(limiter.tryAcquire()).toBe(true); // saturate
    try {
      for (const r of [req("/api/events"), req("/api/events", "HEAD"), req("/health"), req("/health", "POST")]) {
        const res = await withInFlightCap(r, limiter, async () => new Response("exempt"));
        expect(res.status).toBe(200);
        expect(await res.text()).toBe("exempt");
      }
      for (const r of [req("/api/events", "POST"), req("/health/extra"), req("/api/state")]) {
        let invoked = false;
        const res = await withInFlightCap(r, limiter, async () => { invoked = true; return new Response("no"); });
        expect(res.status).toBe(503);
        expect(invoked).toBe(false);
        await res.text();
      }
      expect(limiter.active).toBe(1); // exempt/refused took no slots
    } finally {
      limiter.release();
    }
  });
});

// Live daemon with cap 1: one slow-body POST holds the only slot.
const PORT = 4395;
let server: ReturnType<typeof startDaemon> | null = null;
const workDir = mkdtempSync(join(tmpdir(), "ra-inflight-cap-"));
beforeAll(() => {
  server = startDaemon({ port: PORT, cwd: workDir, maxInFlightRequests: 1 });
});
afterAll(() => {
  server?.stop(true);
  rmSync(workDir, { recursive: true, force: true });
});

/** Open a raw socket and park a POST mid-body: headers + a partial
 *  body under a larger Content-Length, so the daemon's capped body
 *  read waits and the request stays in flight until we close. */
async function parkSlowBody(): Promise<Socket> {
  const socket = connect(PORT, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  socket.write(
    "POST /api/tree/event HTTP/1.1\r\n" +
    `Host: 127.0.0.1:${PORT}\r\n` +
    "Content-Type: application/json\r\n" +
    "Content-Length: 100\r\n" +
    "Connection: close\r\n\r\n" +
    '{"role":',
  );
  await sleep(150); // let the daemon take the slot and start the body read
  return socket;
}

describe("daemon in-flight cap (live)", () => {
  test("under cap unchanged: Board, state, health all answer", async () => {
    const health = await fetch(`http://127.0.0.1:${PORT}/health`);
    expect(health.status).toBe(200);
    expect(((await health.json()) as Record<string, unknown>).ok).toBe(true);
    const state = await fetch(`http://127.0.0.1:${PORT}/api/state`);
    expect(state.status).toBe(200);
    await state.text();
    const board = await fetch(`http://127.0.0.1:${PORT}/`);
    expect(board.status).toBe(200);
    expect(await board.text()).toContain("<html");
  }, 30_000);

  test("saturated: next request is immediate 503 busy + Retry-After + security headers; /health and SSE still answer; disconnect frees the slot", async () => {
    const parked = await parkSlowBody();
    const abort = new AbortController();
    try {
      const over = await fetch(`http://127.0.0.1:${PORT}/api/state`);
      expect(over.status).toBe(503);
      expect(over.headers.get("retry-after")).toBe(String(IN_FLIGHT_RETRY_AFTER_SECONDS));
      expect(over.headers.get("x-content-type-options")).toBe("nosniff");
      expect(over.headers.get("x-frame-options")).toBe("DENY");
      expect(over.headers.get("content-security-policy")).toContain("default-src 'none'");
      const body = (await over.json()) as Record<string, unknown>;
      expect(body.ok).toBe(false);
      expect(body.error).toBe("too_many_requests");
      expect(body.limit).toBe(1);
      expect(body.retryAfterSeconds).toBe(IN_FLIGHT_RETRY_AFTER_SECONDS);
      expect(String(body.plainMessage)).toContain("busy");

      // Hammering while saturated: every answer is the busy 503,
      // and liveness still distinguishes busy from dead.
      for (let i = 0; i < 10; i++) {
        const hammer = await fetch(`http://127.0.0.1:${PORT}/api/board`);
        expect(hammer.status).toBe(503);
        await hammer.text();
      }
      const health = await fetch(`http://127.0.0.1:${PORT}/health`);
      expect(health.status).toBe(200);
      await health.text();

      // SSE is exempt from this cap (its own subscriber cap applies).
      const stream = await fetch(`http://127.0.0.1:${PORT}/api/events`, { signal: abort.signal });
      expect(stream.status).toBe(200);
      expect(stream.headers.get("content-type")).toContain("text/event-stream");
      abort.abort();
    } finally {
      abort.abort();
      parked.destroy(); // client disconnect mid-body
    }
    // Slot freed on disconnect: state answers again (bounded poll —
    // the abort propagates asynchronously through the socket).
    const deadline = Date.now() + 10_000;
    let recovered = 0;
    while (Date.now() < deadline) {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/state`);
      recovered = res.status;
      await res.text();
      if (recovered === 200) break;
      await sleep(100);
    }
    expect(recovered).toBe(200);
  }, 30_000);
});
