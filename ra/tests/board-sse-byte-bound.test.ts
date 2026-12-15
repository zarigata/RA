// tests/board-sse-byte-bound.test.ts — P9 Board/daemon SSE
// slow-consumer bound by queued BYTES (2026-12-15): the
// frame-count bound (16) let 16 large state frames queue per
// non-draining subscriber (measured state frame 45,140 B
// empty-tree, ~576 KB with 128 maxed tree nodes — ~9.2 MB per
// subscriber, ~590 MB at the 64 cap). Now the stream queuing
// strategy charges each frame its byte length (floored at
// budget/16 so the count bound survives for tiny frames)
// against a 1 MiB PROVISIONAL budget; a frame that does not
// fit the remaining budget drops + errors the slow consumer
// (slot freed, queue discarded), except one oversized frame on
// an empty queue, which a healthy tab must always receive.
// Invalid injected budgets fall back; oversized clamp.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SSE_MAX_QUEUED_BYTES,
  SSE_MAX_QUEUED_BYTES_CEILING,
  SSE_MAX_QUEUED_FRAMES,
  SseHub,
  resolveSseQueuedBytes,
  sseFrameQueueCost,
  sseQueuingStrategy,
  startDaemon,
} from "../src/server/daemon.ts";

const dec = new TextDecoder();
const enc = new TextEncoder();

type FakeController = {
  desiredSize: number | null;
  frames: Uint8Array[];
  errored: unknown;
  closed: boolean;
  enqueue(frame: Uint8Array): void;
  error(e: unknown): void;
  close(): void;
};

/** Fake whose desiredSize models remaining byte budget. */
function fake(budget: number, desiredSize: number | null = budget): FakeController {
  return {
    desiredSize,
    frames: [],
    errored: null,
    closed: false,
    enqueue(frame) {
      this.frames.push(frame);
      if (this.desiredSize !== null) this.desiredSize -= sseFrameQueueCost(frame.byteLength, budget);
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
const bytes = (n: number) => new Uint8Array(n).fill(0x61);

describe("resolveSseQueuedBytes (unit)", () => {
  test("defaults: 1 MiB budget, 16 MiB ceiling", () => {
    expect(SSE_MAX_QUEUED_BYTES).toBe(1024 * 1024);
    expect(SSE_MAX_QUEUED_BYTES_CEILING).toBe(16 * 1024 * 1024);
  });

  test("invalid values fall back to the default, never disable the guard", () => {
    for (const bad of [undefined, 0, -1, -1048576, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(resolveSseQueuedBytes(bad)).toBe(SSE_MAX_QUEUED_BYTES);
    }
  });

  test("valid values floor and clamp to the ceiling", () => {
    expect(resolveSseQueuedBytes(1)).toBe(1);
    expect(resolveSseQueuedBytes(4096.9)).toBe(4096);
    expect(resolveSseQueuedBytes(SSE_MAX_QUEUED_BYTES)).toBe(SSE_MAX_QUEUED_BYTES);
    expect(resolveSseQueuedBytes(SSE_MAX_QUEUED_BYTES_CEILING)).toBe(SSE_MAX_QUEUED_BYTES_CEILING);
    expect(resolveSseQueuedBytes(SSE_MAX_QUEUED_BYTES_CEILING + 1)).toBe(SSE_MAX_QUEUED_BYTES_CEILING);
    expect(resolveSseQueuedBytes(1_000_000_000_000)).toBe(SSE_MAX_QUEUED_BYTES_CEILING);
  });

  test("hub resolves its budget the same way", () => {
    expect(new SseHub().maxQueuedBytes).toBe(SSE_MAX_QUEUED_BYTES);
    expect(new SseHub(2, 0).maxQueuedBytes).toBe(SSE_MAX_QUEUED_BYTES);
    expect(new SseHub(2, Number.NaN).maxQueuedBytes).toBe(SSE_MAX_QUEUED_BYTES);
    expect(new SseHub(2, 8192).maxQueuedBytes).toBe(8192);
  });
});

describe("sseFrameQueueCost (unit)", () => {
  test("real byte length above the floor; floor is budget/16", () => {
    const budget = 1600;
    expect(sseFrameQueueCost(13, budget)).toBe(100); // heartbeat-sized: floor
    expect(sseFrameQueueCost(100, budget)).toBe(100);
    expect(sseFrameQueueCost(101, budget)).toBe(101);
    expect(sseFrameQueueCost(576_000, SSE_MAX_QUEUED_BYTES)).toBe(576_000);
    expect(sseFrameQueueCost(13, SSE_MAX_QUEUED_BYTES)).toBe(SSE_MAX_QUEUED_BYTES / SSE_MAX_QUEUED_FRAMES);
  });

  test("strategy: highWaterMark is the budget, size() charges cost", () => {
    const strategy = sseQueuingStrategy(1600);
    expect(strategy.highWaterMark).toBe(1600);
    expect(strategy.size!(bytes(13))).toBe(100);
    expect(strategy.size!(bytes(500))).toBe(500);
  });
});

describe("SseHub byte bound (unit, fake controllers)", () => {
  test("frames queue until the byte budget is spent, then the next drops + errors + frees the slot", () => {
    const hub = new SseHub(2, 1000);
    const slow = fake(1000);
    const healthy = fake(1000);
    hub.add(asController(slow));
    hub.add(asController(healthy));
    // 400 B frames (cost 400 > floor 63): two fit (800), third does not.
    expect(hub.sendRaw(asController(slow), bytes(400))).toBe(true);
    expect(hub.sendRaw(asController(slow), bytes(400))).toBe(true);
    expect(slow.desiredSize).toBe(200);
    expect(hub.sendRaw(asController(slow), bytes(400))).toBe(false);
    expect(slow.frames).toHaveLength(2); // nothing more buffered
    expect(slow.errored).toBeInstanceOf(Error);
    expect((slow.errored as Error).message).toBe("sse_slow_consumer");
    expect(hub.size).toBe(1); // slot freed
    // Healthy neighbour unaffected and still receives broadcasts.
    hub.broadcast("state", { ok: true });
    expect(healthy.frames).toHaveLength(1);
    expect(healthy.errored).toBeNull();
    // Freed slot accepts the EventSource reconnect.
    expect(hub.add(asController(fake(1000)))).toBe(true);
  });

  test("exact fit queues; one byte over the remaining budget drops", () => {
    const hub = new SseHub(1, 1000);
    const c = fake(1000);
    hub.add(asController(c));
    expect(hub.sendRaw(asController(c), bytes(600))).toBe(true);
    expect(hub.sendRaw(asController(c), bytes(400))).toBe(true); // exact fit, desiredSize 0
    expect(c.desiredSize).toBe(0);
    expect(hub.sendRaw(asController(c), bytes(1))).toBe(false);
    expect(hub.size).toBe(0);

    const hub2 = new SseHub(1, 1000);
    const d = fake(1000);
    hub2.add(asController(d));
    expect(hub2.sendRaw(asController(d), bytes(600))).toBe(true);
    expect(hub2.sendRaw(asController(d), bytes(401))).toBe(false); // 1 B over remaining 400
    expect(d.frames).toHaveLength(1);
    expect(hub2.size).toBe(0);
  });

  test("huge single frame on an empty queue is delivered; the next frame drops if still undrained", () => {
    const hub = new SseHub(1, 1000);
    const c = fake(1000);
    hub.add(asController(c));
    expect(hub.sendRaw(asController(c), bytes(5_000_000))).toBe(true);
    expect(c.frames).toHaveLength(1);
    expect(c.errored).toBeNull();
    expect(hub.sendRaw(asController(c), bytes(13))).toBe(false);
    expect(c.frames).toHaveLength(1);
    expect(hub.size).toBe(0);
  });

  test("huge frame behind a partially queued frame drops (empty-queue allowance does not apply)", () => {
    const hub = new SseHub(1, 1000);
    const c = fake(1000);
    hub.add(asController(c));
    expect(hub.sendRaw(asController(c), bytes(100))).toBe(true);
    expect(hub.sendRaw(asController(c), bytes(5_000_000))).toBe(false);
    expect(c.frames).toHaveLength(1);
    expect(hub.size).toBe(0);
  });

  test("many small frames: the count bound survives via the cost floor", () => {
    const hub = new SseHub(1, 1600);
    const c = fake(1600);
    hub.add(asController(c));
    for (let i = 0; i < SSE_MAX_QUEUED_FRAMES; i++) {
      expect(hub.sendRaw(asController(c), bytes(13))).toBe(true);
    }
    expect(c.desiredSize).toBe(0);
    expect(hub.sendRaw(asController(c), bytes(13))).toBe(false);
    expect(c.frames).toHaveLength(SSE_MAX_QUEUED_FRAMES);
    expect(hub.size).toBe(0);
  });

  test("heartbeat is bounded too", () => {
    const hub = new SseHub(1, 1600);
    const c = fake(1600);
    hub.add(asController(c));
    for (let i = 0; i < SSE_MAX_QUEUED_FRAMES; i++) hub.heartbeat();
    expect(hub.size).toBe(1);
    hub.heartbeat();
    expect(hub.size).toBe(0);
    expect(c.errored).toBeInstanceOf(Error);
  });

  test("multibyte UTF-8 counts bytes, not characters", () => {
    // "é" is 2 bytes, the ship emoji 4: 100 chars = 300 bytes.
    const text = "é🏴‍☠️".repeat(25);
    const frame = enc.encode(`event: state\ndata: ${JSON.stringify({ text })}\n\n`);
    expect(frame.byteLength).toBeGreaterThan(text.length * 2);
    // Budget fits the character count but not the byte count
    // once something is already queued.
    const hub = new SseHub(1, frame.byteLength - 1);
    const c = fake(frame.byteLength - 1);
    hub.add(asController(c));
    expect(hub.sendRaw(asController(c), bytes(100))).toBe(true);
    expect(hub.sendRaw(asController(c), frame)).toBe(false);
    expect(hub.size).toBe(0);
  });

  test("churn: repeated fill-and-drop never leaks a slot", () => {
    const hub = new SseHub(1, 1000);
    for (let round = 0; round < 50; round++) {
      const c = fake(1000);
      expect(hub.add(asController(c))).toBe(true);
      expect(hub.sendRaw(asController(c), bytes(900))).toBe(true);
      expect(hub.sendRaw(asController(c), bytes(900))).toBe(false);
      expect(hub.size).toBe(0);
    }
  });

  test("null desiredSize drops even for a tiny frame", () => {
    const hub = new SseHub(1, 1000);
    const c = fake(1000, null);
    hub.add(asController(c));
    expect(hub.sendRaw(asController(c), bytes(13))).toBe(false);
    expect(hub.size).toBe(0);
  });
});

describe("SseHub byte bound (real ReadableStream semantics)", () => {
  function realStream(budget: number) {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>(
      {
        start(c) {
          controller = c;
        },
      },
      sseQueuingStrategy(budget),
    );
    return { stream, controller };
  }

  test("desiredSize is remaining byte budget; over-budget frame drops and discards the queue", async () => {
    const hub = new SseHub(1, 1000);
    const { stream, controller } = realStream(1000);
    expect(controller.desiredSize).toBe(1000);
    hub.add(controller);
    expect(hub.sendRaw(controller, bytes(600))).toBe(true);
    expect(controller.desiredSize).toBe(400);
    expect(hub.sendRaw(controller, bytes(400))).toBe(true);
    expect(controller.desiredSize).toBe(0);
    expect(hub.sendRaw(controller, bytes(13))).toBe(false);
    expect(hub.size).toBe(0);
    await expect(stream.getReader().read()).rejects.toThrow("sse_slow_consumer");
  });

  test("a draining reader receiving large frames is never dropped", async () => {
    const hub = new SseHub(1, 1000);
    const { stream, controller } = realStream(1000);
    hub.add(controller);
    const reader = stream.getReader();
    for (let i = 0; i < 30; i++) {
      // Each frame alone nearly spends the budget; draining
      // restores it before the next.
      expect(hub.sendRaw(controller, bytes(900))).toBe(true);
      const { done, value } = await reader.read();
      expect(done).toBe(false);
      expect(value!.byteLength).toBe(900);
      expect(controller.desiredSize).toBe(1000);
    }
    expect(hub.size).toBe(1);
    await reader.cancel();
  });

  test("oversized frame drains to a healthy reader; budget fully restored after", async () => {
    const hub = new SseHub(1, 1000);
    const { stream, controller } = realStream(1000);
    hub.add(controller);
    const reader = stream.getReader();
    expect(hub.sendRaw(controller, bytes(50_000))).toBe(true);
    const { done, value } = await reader.read();
    expect(done).toBe(false);
    expect(value!.byteLength).toBe(50_000);
    expect(controller.desiredSize).toBe(1000);
    expect(hub.sendRaw(controller, bytes(900))).toBe(true);
    expect(hub.size).toBe(1);
    await reader.cancel();
  });

  test("default budget: 16 small frames queue, the 17th drops (count bound preserved)", async () => {
    const hub = new SseHub(1);
    const { stream, controller } = realStream(SSE_MAX_QUEUED_BYTES);
    hub.add(controller);
    for (let i = 0; i < SSE_MAX_QUEUED_FRAMES; i++) {
      expect(hub.send(controller, "telemetry", { i })).toBe(true);
    }
    expect(controller.desiredSize).toBe(0);
    expect(hub.send(controller, "telemetry", { i: "overflow" })).toBe(false);
    expect(hub.size).toBe(0);
    await expect(stream.getReader().read()).rejects.toThrow("sse_slow_consumer");
  });

  test("default budget: two maxed-state-sized frames do not both queue", () => {
    const hub = new SseHub(1);
    const { controller } = realStream(SSE_MAX_QUEUED_BYTES);
    hub.add(controller);
    // ~576 KB measured maxed state frame: one fits 1 MiB, a
    // second undrained one does not (old bound queued 16).
    expect(hub.sendRaw(controller, bytes(576_000))).toBe(true);
    expect(hub.sendRaw(controller, bytes(576_000))).toBe(false);
    expect(hub.size).toBe(0);
  });
});

// Live daemon: tiny injected budget (state frame alone exceeds
// it — empty-queue allowance must still deliver), invalid
// budget falls back, cap 503 unchanged.
const PORT = 4371;
const FALLBACK_PORT = 4372;
let server: ReturnType<typeof startDaemon> | null = null;
let fallbackServer: ReturnType<typeof startDaemon> | null = null;
const workDir = mkdtempSync(join(tmpdir(), "ra-sse-bytes-"));
beforeAll(() => {
  server = startDaemon({ port: PORT, cwd: workDir, maxSseSubscribers: 1, maxSseQueuedBytes: 4096 });
  fallbackServer = startDaemon({ port: FALLBACK_PORT, cwd: workDir, maxSseQueuedBytes: Number.NaN });
});
afterAll(() => {
  server?.stop(true);
  fallbackServer?.stop(true);
  rmSync(workDir, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, needle: string, timeoutMs = 5_000): Promise<string> {
  let text = "";
  const deadline = Date.now() + timeoutMs;
  while (!text.includes(needle) && Date.now() < deadline) {
    const next = await Promise.race([
      reader.read(),
      sleep(Math.max(1, deadline - Date.now())).then(() => null),
    ]);
    if (next === null || next.done) break;
    if (next.value) text += dec.decode(next.value, { stream: true });
  }
  return text;
}

describe("daemon SSE byte bound (live)", () => {
  test("healthy stream receives the oversized initial state frame; broadcasts keep flowing; cap 503 unchanged", async () => {
    const abort = new AbortController();
    const res = await fetch(`http://127.0.0.1:${PORT}/api/events`, { signal: abort.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const reader = res.body!.getReader();
    try {
      // Initial state frame (~45 KB) exceeds the 4 KiB budget
      // but is delivered on the empty queue.
      expect(await readUntil(reader, "event: state")).toContain("event: state");
      // A broadcast after draining also arrives.
      const post = await fetch(`http://127.0.0.1:${PORT}/api/tree/event`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "sse-bytes-probe", task: "broadcast after drain" }),
      });
      expect(post.status).toBe(200);
      expect(await readUntil(reader, "sse-bytes-probe")).toContain("sse-bytes-probe");
      // Cap behaviour unchanged under a byte budget.
      const over = await fetch(`http://127.0.0.1:${PORT}/api/events`);
      expect(over.status).toBe(503);
      expect(over.headers.get("retry-after")).toBe("5");
      const body = (await over.json()) as Record<string, unknown>;
      expect(body.error).toBe("too_many_streams");
      expect(body.limit).toBe(1);
    } finally {
      abort.abort();
    }
  }, 30_000);

  test("invalid injected budget falls back and the stream works normally", async () => {
    const abort = new AbortController();
    const res = await fetch(`http://127.0.0.1:${FALLBACK_PORT}/api/events`, { signal: abort.signal });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    try {
      expect(await readUntil(reader, "event: state")).toContain("event: state");
      const health = await fetch(`http://127.0.0.1:${FALLBACK_PORT}/health`);
      expect(health.status).toBe(200);
      await health.text();
    } finally {
      abort.abort();
    }
  }, 30_000);
});
