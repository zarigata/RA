// W1-m delegate beyond tui/app (2026-12-26, loop 0716Z):
// legion/scheduler.ts hostile-entry residual. Pre-fix probe:
// constructor raw-threw on a throwing llmConcurrency getter and on
// a throwing Proxy; submit() raw-threw on a lane object with a
// throwing toString and echoed a 100k-char lane unbounded;
// QueueFullError raw-threw on hostile lane/cap and printed
// cap 1e+308. Fix (PROVISIONAL): each option field is snapshotted
// once through a guarded read (that field alone falls back),
// unknown-lane rejection never echoes the value, QueueFullError
// only ever prints a known lane and a clamped cap. Sane shapes
// (lead.ts Scheduler construction, llm/tool submits, queue-full
// message) byte-identical.

import { describe, expect, test } from "bun:test";
import { Scheduler, QueueFullError } from "../src/legion/scheduler.ts";

const hostile = { toString() { throw new Error("BOOM-toString"); } };

describe("scheduler hostile entry bounds", () => {
  test("throwing getter falls back for that field only", async () => {
    const opts: Record<string, unknown> = { toolConcurrency: 3, maxQueue: 5 };
    Object.defineProperty(opts, "llmConcurrency", {
      get() { throw new Error("BOOM-getter"); },
    });
    const s = new Scheduler(opts as any);
    expect(s.stats().llm.concurrency).toBe(4);
    expect(s.stats().tool.concurrency).toBe(3);
    expect(await s.submit("llm", 0, async () => 7)).toBe(7);
  });

  test("throwing Proxy options read as all defaults", async () => {
    const s = new Scheduler(new Proxy({}, {
      get() { throw new Error("BOOM-proxy"); },
    }) as any);
    expect(s.stats().llm.concurrency).toBe(4);
    expect(s.stats().tool.concurrency).toBe(16);
    expect(await s.submit("tool", 0, async () => "ok")).toBe("ok");
  });

  test("option fields are read once; later mutation cannot rewire", () => {
    let reads = 0;
    let value = 2;
    const opts: Record<string, unknown> = {};
    Object.defineProperty(opts, "llmConcurrency", {
      get() { reads++; return value; },
    });
    const s = new Scheduler(opts as any);
    value = 99;
    expect(reads).toBe(1);
    expect(s.stats().llm.concurrency).toBe(2);
  });

  test("hostile/huge/symbol lane rejects bounded, never echoed", async () => {
    const s = new Scheduler({ llmConcurrency: 1 });
    for (const lane of [hostile, Symbol("x"), "x".repeat(100_000), ["llm"], { lane: "llm" }]) {
      const err = await s.submit(lane as any, 0, async () => 1).catch((e) => e);
      expect(err).toBeInstanceOf(TypeError);
      expect(err.message).toBe("legion scheduler: unknown lane");
    }
    expect(s.stats().llm).toEqual({ running: 0, queued: 0, concurrency: 1 });
    expect(await s.submit("llm", 0, async () => 3)).toBe(3);
  });

  test("QueueFullError never stringifies hostile lane/cap", () => {
    expect(new QueueFullError(hostile as any, hostile as any).message)
      .toBe("legion unknown lane queue full (cap 0)");
    expect(new QueueFullError("llm", 1e308).message)
      .toBe("legion llm lane queue full (cap 100000)");
    expect(new QueueFullError("tool", -5).message)
      .toBe("legion tool lane queue full (cap 0)");
    expect(new QueueFullError("llm", NaN).message)
      .toBe("legion llm lane queue full (cap 0)");
    expect(new QueueFullError("llm", 2.9).message)
      .toBe("legion llm lane queue full (cap 2)");
  });

  test("sane queue-full path unchanged", async () => {
    const s = new Scheduler({ llmConcurrency: 1, maxQueue: 0 });
    const slow = s.submit("llm", 0, () => new Promise((r) => setTimeout(() => r("done"), 5)));
    const err = await s.submit("llm", 0, async () => 1).catch((e) => e);
    expect(err).toBeInstanceOf(QueueFullError);
    expect(err.message).toBe("legion llm lane queue full (cap 0)");
    expect(await slow).toBe("done");
  });
});
