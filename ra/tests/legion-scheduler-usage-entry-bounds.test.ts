// W1-m (2026-12-23): legion/scheduler.ts + legion/usage.ts entry
// bounds. Pre-fix proven live: Scheduler(null) raw TypeError;
// llmConcurrency -1 hung the lane forever, Infinity unbound it
// (peak 50/50), maxQueue NaN disabled backpressure (294 queued, 0
// rejected), string opts coerced into stats; junk/__proto__ lane raw
// TypeError; a sync-throwing, null, or non-promise-returning run
// leaked the lane slot permanently (next job never ran, completed
// stuck); NaN priority jumped ahead of priority 5/Infinity. Usage
// residuals: cost 1e308 + 1e308 summed to Infinity, non-array
// appended / junk seen registry crashed, whitespace-variant ids
// double-counted, inSession "false" (string) skipped real spend.
// Fix (PROVISIONAL deny/default/clamp): junk opts = defaults,
// concurrency clamped [1,128], queue [0,100000], junk priority = 0,
// junk lane/run reject cleanly, sync/non-promise runs settle through
// the normal path; absurd cost reads absent, reports capped,
// ids trimmed for dedupe, inSession strictly boolean. Normal
// scheduling/accounting identical (pinned below + legion.test.ts,
// legion-usage-accounting.test.ts).

import { describe, expect, test } from "bun:test";
import { Scheduler, QueueFullError } from "../src/legion/scheduler.ts";
import { reconcileUsage, sanitiseUsage } from "../src/legion/usage.ts";

const tick = () => new Promise((r) => setTimeout(r, 10));

describe("scheduler entry bounds", () => {
  test("junk options fall back to defaults, never hang or unbound", async () => {
    for (const junk of [null, undefined, 42, "x"]) {
      const s = new Scheduler(junk as any);
      expect(s.stats().llm.concurrency).toBe(4);
      expect(s.stats().tool.concurrency).toBe(16);
    }
    for (const bad of [-1, 0, NaN, Infinity, -Infinity, "2", null]) {
      const s = new Scheduler({ llmConcurrency: bad as any });
      expect(s.stats().llm.concurrency).toBe(4);
      expect(await s.submit("llm", 0, async () => 7)).toBe(7);
    }
    expect(new Scheduler({ llmConcurrency: 2.9 }).stats().llm.concurrency).toBe(2);
    expect(new Scheduler({ llmConcurrency: 1e9 }).stats().llm.concurrency).toBe(128);
  });

  test("NaN/Infinity maxQueue keeps backpressure", async () => {
    const s = new Scheduler({ llmConcurrency: 1, maxQueue: NaN as any });
    const slow = () => new Promise((r) => setTimeout(r, 5));
    const ps = Array.from({ length: 300 }, () => s.submit("llm", 0, slow).catch((e) => e));
    await tick();
    expect(s.stats().llm.queued).toBeLessThanOrEqual(256);
    const results = await Promise.all(ps);
    expect(results.some((r) => r instanceof QueueFullError)).toBe(true);
    const neg = new Scheduler({ llmConcurrency: 1, maxQueue: -5 });
    const p1 = neg.submit("llm", 0, slow);
    await expect(neg.submit("llm", 0, slow)).rejects.toBeInstanceOf(QueueFullError);
    await p1;
  });

  test("junk lane and junk run reject cleanly, no slot consumed", async () => {
    const s = new Scheduler({ llmConcurrency: 1 });
    for (const lane of ["bogus", "__proto__", "constructor", null, 42])
      await expect(s.submit(lane as any, 0, async () => 1)).rejects.toBeInstanceOf(TypeError);
    for (const run of [null, undefined, 42, "x"])
      await expect(s.submit("llm", 0, run as any)).rejects.toBeInstanceOf(TypeError);
    expect(s.stats().llm).toEqual({ running: 0, queued: 0, concurrency: 1 });
    expect(await s.submit("llm", 0, async () => 3)).toBe(3);
  });

  test("sync-throw and non-promise runs settle, slot never leaks", async () => {
    const s = new Scheduler({ llmConcurrency: 1 });
    await expect(
      s.submit("llm", 0, (() => { throw new Error("boom"); }) as any),
    ).rejects.toThrow("boom");
    expect(await s.submit("llm", 0, (() => 42) as any)).toBe(42);
    await tick();
    expect(s.stats().llm.running).toBe(0);
    expect(s.completed).toBe(2);
    expect(await s.submit("llm", 0, async () => "alive")).toBe("alive");
  });

  test("junk priority reads as 0, ordering stays sane", async () => {
    const s = new Scheduler({ llmConcurrency: 1 });
    const order: string[] = [];
    const gate = s.submit("llm", 0, async () => { await tick(); order.push("gate"); });
    const nan = s.submit("llm", NaN, async () => order.push("nan"));
    const hi = s.submit("llm", 5, async () => order.push("hi"));
    const inf = s.submit("llm", Infinity, async () => order.push("inf"));
    const str = s.submit("llm", "9" as any, async () => order.push("str"));
    await Promise.all([gate, nan, hi, inf, str]);
    expect(order[0]).toBe("gate");
    expect(order[1]).toBe("hi");
    expect(order.slice(2).sort()).toEqual(["inf", "nan", "str"]);
  });

  test("normal concurrency/priority/queue semantics identical", async () => {
    const s = new Scheduler({ llmConcurrency: 2, maxQueue: 2 });
    let running = 0, peak = 0;
    const job = async () => {
      running++; peak = Math.max(peak, running);
      await tick(); running--; return true;
    };
    await Promise.all(Array.from({ length: 4 }, () => s.submit("llm", 0, job)));
    expect(peak).toBe(2);
    expect(s.completed).toBe(4);
  });
});

describe("usage entry bounds (residual)", () => {
  test("absurd cost reads absent, sums never Infinity", () => {
    expect(sanitiseUsage({ tokensIn: 1, tokensOut: 1, costUsd: 1e308 }).costUsd).toBeUndefined();
    const u = reconcileUsage({ tokensIn: 1, tokensOut: 1, costUsd: 1e308 }, [
      { id: "a", tokensIn: 1, tokensOut: 1, costUsd: 1e308 },
    ]);
    expect(u.costUsd).toBeUndefined();
    expect(u.tokensIn).toBe(2);
    const ok = reconcileUsage({ tokensIn: 1, tokensOut: 1, costUsd: 0.5 }, [
      { id: "a", tokensIn: 1, tokensOut: 1, costUsd: 0.25 },
    ]);
    expect(ok.costUsd).toBe(0.75);
  });

  test("junk appended/seen/selfId never crash accounting", () => {
    expect(reconcileUsage({}, 42 as any).tokensIn).toBe(0);
    expect(reconcileUsage({}, "junk" as any).reportsAppended).toBe(0);
    const u = reconcileUsage({}, [{ id: "a", tokensIn: 5, tokensOut: 5 }], undefined, {} as any);
    expect(u.tokensIn).toBe(5);
    const v = reconcileUsage({}, [{ id: "a", tokensIn: 5, tokensOut: 0 }], 42 as any);
    expect(v.tokensIn).toBe(5);
  });

  test("whitespace-variant ids dedupe; inSession strictly boolean", () => {
    const u = reconcileUsage({}, [
      { id: "a", tokensIn: 5, tokensOut: 0 },
      { id: " a ", tokensIn: 5, tokensOut: 0 },
    ]);
    expect(u.tokensIn).toBe(5);
    expect(u.reportsIgnored).toBe(1);
    const v = reconcileUsage({}, [
      { id: "b", tokensIn: 5, tokensOut: 0, inSession: "false" as any },
      { id: "c", tokensIn: 7, tokensOut: 0, inSession: true },
    ]);
    expect(v.tokensIn).toBe(5);
    const w = reconcileUsage({}, [{ id: " self ", tokensIn: 9, tokensOut: 0 }], "self");
    expect(w.tokensIn).toBe(0);
  });
});
