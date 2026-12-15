// tests/board-sse-cap.test.ts — P9 Board/daemon SSE subscriber
// cap + slow-consumer backpressure (2026-12-15): the subscriber
// set was unbounded and broadcasts enqueued full state/telemetry
// frames ignoring controller.desiredSize, so a client that
// connects and never reads buffered frames unboundedly and N idle
// connections each received every broadcast. Now: concurrent
// subscribers are capped (503 too_many_streams + Retry-After over
// cap, HEAD never consumes a slot, 401/403/405/OPTIONS precedence
// unchanged) and a controller whose queue is not draining
// (frame does not fit the remaining queued-byte budget — see
// board-sse-byte-bound.test.ts) is dropped and
// errored — queue discarded, slot freed — instead of buffering
// forever. Healthy subscribers are unaffected.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MAX_SSE_SUBSCRIBERS,
  MAX_SSE_SUBSCRIBERS_CEILING,
  SSE_MAX_QUEUED_BYTES,
  SSE_MAX_QUEUED_FRAMES,
  SseHub,
  resolveSseSubscriberCap,
  resolveSseQueuedBytes,
  sseFrameQueueCost,
  sseQueuingStrategy,
  startDaemon,
} from "../src/server/daemon.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dec = new TextDecoder();

type FakeController = {
  desiredSize: number | null;
  frames: Uint8Array[];
  errored: unknown;
  closed: boolean;
  enqueue(frame: Uint8Array): void;
  error(e: unknown): void;
  close(): void;
};

function fake(desiredSize: number | null = SSE_MAX_QUEUED_BYTES): FakeController {
  return {
    desiredSize,
    frames: [],
    errored: null,
    closed: false,
    enqueue(frame) {
      this.frames.push(frame);
      if (this.desiredSize !== null) this.desiredSize -= sseFrameQueueCost(frame.byteLength, SSE_MAX_QUEUED_BYTES);
    },
    error(e) {
      this.errored = e;
    },
    close() {
      this.closed = true;
    },
  };
}
const asController = (f: FakeController) => f as unknown as ReadableStreamDefaultController<Uint8Array>;

describe("resolveSseSubscriberCap (unit)", () => {
  test("defaults: 64 subscribers, 16 queued frames, 1024 ceiling", () => {
    expect(MAX_SSE_SUBSCRIBERS).toBe(64);
    expect(SSE_MAX_QUEUED_FRAMES).toBe(16);
    expect(SSE_MAX_QUEUED_BYTES).toBe(1024 * 1024);
    expect(resolveSseQueuedBytes(undefined)).toBe(SSE_MAX_QUEUED_BYTES);
    expect(MAX_SSE_SUBSCRIBERS_CEILING).toBe(1024);
  });

  test("invalid values fall back to the default, never disable the guard", () => {
    for (const bad of [undefined, 0, -1, -64, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(resolveSseSubscriberCap(bad)).toBe(MAX_SSE_SUBSCRIBERS);
    }
  });

  test("valid values floor and clamp to the ceiling", () => {
    expect(resolveSseSubscriberCap(1)).toBe(1);
    expect(resolveSseSubscriberCap(2.9)).toBe(2);
    expect(resolveSseSubscriberCap(64)).toBe(64);
    expect(resolveSseSubscriberCap(1024)).toBe(1024);
    expect(resolveSseSubscriberCap(1025)).toBe(1024);
    expect(resolveSseSubscriberCap(1_000_000_000)).toBe(1024);
  });
});

describe("SseHub cap + slots (unit, fake controllers)", () => {
  test("add refuses at the cap; remove frees the slot; remove is idempotent", () => {
    const hub = new SseHub(2);
    const a = fake();
    const b = fake();
    const c = fake();
    expect(hub.add(asController(a))).toBe(true);
    expect(hub.add(asController(b))).toBe(true);
    expect(hub.full).toBe(true);
    expect(hub.add(asController(c))).toBe(false);
    expect(hub.size).toBe(2);
    hub.remove(asController(a));
    hub.remove(asController(a)); // idempotent
    hub.remove(asController(fake())); // unknown: no-op
    expect(hub.size).toBe(1);
    expect(hub.add(asController(c))).toBe(true);
    expect(hub.size).toBe(2);
  });

  test("sequential connect/disconnect past the cap never leaks a slot", () => {
    const hub = new SseHub(1);
    for (let i = 0; i < 50; i++) {
      const c = fake();
      expect(hub.add(asController(c))).toBe(true);
      hub.remove(asController(c));
      expect(hub.size).toBe(0);
    }
  });

  test("broadcast + heartbeat frame format reaches healthy subscribers", () => {
    const hub = new SseHub(4);
    const a = fake();
    hub.add(asController(a));
    hub.broadcast("state", { ok: true });
    hub.heartbeat();
    expect(a.frames.map((f) => dec.decode(f))).toEqual([
      'event: state\ndata: {"ok":true}\n\n',
      ": heartbeat\n\n",
    ]);
    expect(a.errored).toBeNull();
  });
});

describe("SseHub slow-consumer backpressure (unit, fake controllers)", () => {
  test("desiredSize 0 (queue full, not draining) drops + errors, frees slot, healthy neighbour unaffected", () => {
    const hub = new SseHub(2);
    const slow = fake(0);
    const healthy = fake();
    hub.add(asController(slow));
    hub.add(asController(healthy));
    hub.broadcast("state", { n: 1 });
    expect(slow.frames).toHaveLength(0); // nothing more buffered
    expect(slow.errored).toBeInstanceOf(Error);
    expect((slow.errored as Error).message).toBe("sse_slow_consumer");
    expect(hub.size).toBe(1); // slot freed
    expect(healthy.frames).toHaveLength(1);
    expect(healthy.errored).toBeNull();
    // The freed slot accepts a reconnect (EventSource auto-retry).
    const reconnected = fake();
    expect(hub.add(asController(reconnected))).toBe(true);
    hub.broadcast("state", { n: 2 });
    expect(healthy.frames).toHaveLength(2);
    expect(reconnected.frames).toHaveLength(1);
    expect(slow.frames).toHaveLength(0); // dropped stays dropped
  });

  test("negative and null desiredSize drop the same way", () => {
    for (const desired of [-3, null]) {
      const hub = new SseHub(1);
      const c = fake(desired);
      hub.add(asController(c));
      expect(hub.send(asController(c), "telemetry", {})).toBe(false);
      expect(c.frames).toHaveLength(0);
      expect(c.errored).toBeInstanceOf(Error);
      expect(hub.size).toBe(0);
    }
  });

  test("heartbeat also drops a non-draining subscriber", () => {
    const hub = new SseHub(1);
    const c = fake(0);
    hub.add(asController(c));
    hub.heartbeat();
    expect(hub.size).toBe(0);
    expect(c.errored).toBeInstanceOf(Error);
  });

  test("an enqueue that throws removes the subscriber without erroring it again", () => {
    const hub = new SseHub(1);
    const c = fake();
    c.enqueue = () => {
      throw new Error("stream closed");
    };
    hub.add(asController(c));
    expect(hub.send(asController(c), "state", {})).toBe(false);
    expect(hub.size).toBe(0);
    expect(c.errored).toBeNull();
  });

  test("real ReadableStream semantics: HWM frames queue, the next send drops and discards the queue", async () => {
    const hub = new SseHub(1);
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>(
      {
        start(c) {
          controller = c;
        },
      },
      sseQueuingStrategy(SSE_MAX_QUEUED_BYTES),
    );
    expect(controller.desiredSize).toBe(SSE_MAX_QUEUED_BYTES);
    hub.add(controller);
    // Nobody reads: exactly HWM frames queue, desiredSize drains to 0.
    for (let i = 0; i < SSE_MAX_QUEUED_FRAMES; i++) {
      expect(hub.send(controller, "state", { i })).toBe(true);
    }
    expect(controller.desiredSize).toBe(0);
    // One more would buffer past the bound: drop instead.
    expect(hub.send(controller, "state", { i: "overflow" })).toBe(false);
    expect(hub.size).toBe(0);
    // Errored stream: queued frames are discarded, reads reject.
    await expect(stream.getReader().read()).rejects.toThrow("sse_slow_consumer");
  });

  test("real ReadableStream semantics: a draining reader keeps desiredSize positive and is never dropped", async () => {
    const hub = new SseHub(1);
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>(
      {
        start(c) {
          controller = c;
        },
      },
      sseQueuingStrategy(SSE_MAX_QUEUED_BYTES),
    );
    hub.add(controller);
    const reader = stream.getReader();
    for (let i = 0; i < SSE_MAX_QUEUED_FRAMES * 3; i++) {
      expect(hub.send(controller, "state", { i })).toBe(true);
      const { done, value } = await reader.read();
      expect(done).toBe(false);
      expect(dec.decode(value)).toContain(`"i":${i}`);
    }
    expect(hub.size).toBe(1);
    await reader.cancel();
  });
});

// Live daemon with a small injected cap.
const PORT = 4367;
const TOKEN_PORT = 4368;
const TOKEN = "sse-cap-test-token-0123456789";
let server: ReturnType<typeof startDaemon> | null = null;
let tokenServer: ReturnType<typeof startDaemon> | null = null;
const workDir = mkdtempSync(join(tmpdir(), "ra-sse-cap-"));
beforeAll(() => {
  server = startDaemon({ port: PORT, cwd: workDir, maxSseSubscribers: 2 });
  tokenServer = startDaemon({ port: TOKEN_PORT, cwd: workDir, token: TOKEN, maxSseSubscribers: 1 });
});
afterAll(() => {
  server?.stop(true);
  tokenServer?.stop(true);
  rmSync(workDir, { recursive: true, force: true });
});

type OpenStream = { res: Response; abort: AbortController; reader: ReadableStreamDefaultReader<Uint8Array> };

async function openStream(port = PORT, headers: Record<string, string> = {}): Promise<OpenStream> {
  const abort = new AbortController();
  const res = await fetch(`http://127.0.0.1:${port}/api/events`, { signal: abort.signal, headers });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  return { res, abort, reader: res.body!.getReader() };
}

/** Read until `needle` appears in the stream (bounded). */
async function readUntil(stream: OpenStream, needle: string, timeoutMs = 5_000): Promise<string> {
  let text = "";
  const deadline = Date.now() + timeoutMs;
  while (!text.includes(needle) && Date.now() < deadline) {
    const next = await Promise.race([
      stream.reader.read(),
      sleep(Math.max(1, deadline - Date.now())).then(() => null),
    ]);
    if (next === null) break;
    if (next.done) break;
    if (next.value) text += dec.decode(next.value, { stream: true });
  }
  return text;
}

describe("daemon SSE cap (live)", () => {
  test("fill to cap, next GET is 503 too_many_streams + Retry-After + plainMessage + security headers; healthy streams still receive broadcasts", async () => {
    const a = await openStream();
    const b = await openStream();
    try {
      expect(await readUntil(a, "event: state")).toContain("event: state");

      const over = await fetch(`http://127.0.0.1:${PORT}/api/events`);
      expect(over.status).toBe(503);
      expect(over.headers.get("retry-after")).toBe("5");
      expect(over.headers.get("x-content-type-options")).toBe("nosniff");
      expect(over.headers.get("x-frame-options")).toBe("DENY");
      expect(over.headers.get("content-security-policy")).toContain("default-src 'none'");
      const body = (await over.json()) as Record<string, unknown>;
      expect(body.ok).toBe(false);
      expect(body.error).toBe("too_many_streams");
      expect(body.limit).toBe(2);
      expect(String(body.message)).toContain("2");
      expect(typeof body.plainMessage).toBe("string");
      expect(String(body.plainMessage)).not.toContain("subscriber");
      expect(String(body.plainMessage)).not.toContain("503");

      // Over-cap hammering does not disturb the healthy streams.
      for (let i = 0; i < 20; i++) {
        const hammer = await fetch(`http://127.0.0.1:${PORT}/api/events`);
        expect(hammer.status).toBe(503);
        await hammer.text();
      }
      const post = await fetch(`http://127.0.0.1:${PORT}/api/tree/event`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "sse-cap-probe", task: "broadcast reaches healthy" }),
      });
      expect(post.status).toBe(200);
      expect(await readUntil(a, "sse-cap-probe")).toContain("sse-cap-probe");
      expect(await readUntil(b, "sse-cap-probe")).toContain("sse-cap-probe");
    } finally {
      a.abort.abort();
      b.abort.abort();
    }
  }, 30_000);

  test("HEAD /api/events never consumes a slot, even at the cap", async () => {
    const a = await openStream();
    const b = await openStream();
    try {
      for (let i = 0; i < 3; i++) {
        const head = await fetch(`http://127.0.0.1:${PORT}/api/events`, { method: "HEAD" });
        expect(head.status).toBe(200);
        expect(head.headers.get("content-type")).toContain("text/event-stream");
        expect(await head.text()).toBe("");
      }
      // Still exactly at cap: a real GET is refused.
      const over = await fetch(`http://127.0.0.1:${PORT}/api/events`);
      expect(over.status).toBe(503);
      await over.text();
    } finally {
      a.abort.abort();
      b.abort.abort();
    }
  }, 30_000);

  test("disconnect frees the slot; rapid connect/disconnect churn past the cap works", async () => {
    // Wait for the previous test's slots to free, then churn:
    // each iteration opens both slots, aborts, and the next
    // iteration must be able to open again (no leak).
    for (let round = 0; round < 5; round++) {
      let a: OpenStream | null = null;
      let b: OpenStream | null = null;
      const deadline = Date.now() + 5_000;
      while ((!a || !b) && Date.now() < deadline) {
        if (!a) {
          const probe = await fetch(`http://127.0.0.1:${PORT}/api/events`);
          if (probe.status === 200) {
            const abort = new AbortController();
            a = { res: probe, abort, reader: probe.body!.getReader() };
          } else {
            await probe.text();
            await sleep(50);
            continue;
          }
        }
        if (!b) {
          const probe = await fetch(`http://127.0.0.1:${PORT}/api/events`);
          if (probe.status === 200) {
            b = { res: probe, abort: new AbortController(), reader: probe.body!.getReader() };
          } else {
            await probe.text();
            await sleep(50);
          }
        }
      }
      expect(a).not.toBeNull();
      expect(b).not.toBeNull();
      await a!.reader.cancel().catch(() => {});
      await b!.reader.cancel().catch(() => {});
    }
  }, 30_000);

  test("precedence at the cap: 401 unauthenticated, 403 drive-by, 405 wrong verb, OPTIONS 204 — never 503", async () => {
    const held = await openStream(TOKEN_PORT, { Authorization: `Bearer ${TOKEN}` });
    try {
      // At cap (1) on the token daemon, but auth wins over the cap.
      const unauth = await fetch(`http://127.0.0.1:${TOKEN_PORT}/api/events`);
      expect(unauth.status).toBe(401);
      await unauth.text();
      // Drive-by Origin wins over the cap.
      const driveBy = await fetch(`http://127.0.0.1:${TOKEN_PORT}/api/events`, {
        headers: { Authorization: `Bearer ${TOKEN}`, Origin: "https://evil.example" },
      });
      expect(driveBy.status).toBe(403);
      await driveBy.text();
      // Wrong verb wins over the cap.
      const wrongVerb = await fetch(`http://127.0.0.1:${TOKEN_PORT}/api/events`, {
        method: "POST",
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(wrongVerb.status).toBe(405);
      await wrongVerb.text();
      // OPTIONS still answers Allow, no slot consumed.
      const options = await fetch(`http://127.0.0.1:${TOKEN_PORT}/api/events`, {
        method: "OPTIONS",
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(options.status).toBe(204);
      expect(options.headers.get("allow")).toContain("GET");
      // And the plain over-cap GET (authed, same-origin) is the 503.
      const over = await fetch(`http://127.0.0.1:${TOKEN_PORT}/api/events`, {
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(over.status).toBe(503);
      expect(((await over.json()) as Record<string, unknown>).limit).toBe(1);
    } finally {
      held.abort.abort();
    }
  }, 30_000);

  test("unknown path stays 404 while streams are held", async () => {
    const a = await openStream();
    try {
      const missing = await fetch(`http://127.0.0.1:${PORT}/no-such-route`);
      expect(missing.status).toBe(404);
      await missing.text();
      const health = await fetch(`http://127.0.0.1:${PORT}/health`);
      expect(health.status).toBe(200);
      await health.text();
    } finally {
      a.abort.abort();
    }
  }, 30_000);
});
