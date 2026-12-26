// W1-m bench/stats.ts entry bounds (loop 0346Z): header claimed
// "pure and total — hostile inputs never throw", but probe pre-fix
// raw-threw on null task/tasks/opts/arms/markers/scan/rows, evil
// toString in checkEffort, Symbol seed; a /g marker regex alternated
// flagged true/false across identical scans (lastIndex state);
// rerunFlipRate was O(attempts^2) (20k attempts = 251ms, 200k ~25s);
// junk outcomes counted as judgeable fails; negative accounting
// values summed into external totals. Valid inputs pinned unchanged
// by bench-stats.test.ts. Synthetic fixtures only, recorded lane.
import { describe, expect, test } from "bun:test";
import {
  accountingTotals, applyCheatingRule, checkEffort, infraReport,
  markerScanner, pairedBootstrap, reliability, rerunFlipRate,
  seededRng, taskScore, tieBrackets, wilsonInterval,
} from "../src/bench/stats.ts";

const junk = [null, undefined, 42, "nope", true, Symbol("x")] as unknown[];

describe("stats entry bounds: attempts family", () => {
  test("taskScore junk -> null, junk outcomes are not attempts", () => {
    for (const j of junk) expect(taskScore(j as never)).toBeNull();
    expect(taskScore({ taskId: "x", attempts: "pass" } as never)).toBeNull();
    // "bogus"/42/null dropped, not judgeable fails: 1 pass of 1.
    expect(taskScore({ taskId: "x", attempts: ["bogus", "pass", 42, null] } as never)).toBe(1);
    expect(taskScore({ taskId: "x", attempts: ["pass", "fail", "infra", "cheating"] })).toBe(1 / 3);
  });
  test("infraReport/reliability/flip junk -> empty named insufficiency", () => {
    for (const j of junk) {
      expect(infraReport(j as never).totalTasks).toBe(0);
      expect(reliability(j as never).macroScore).toBeNull();
      expect(rerunFlipRate(j as never).rate).toBeNull();
    }
    const mixed = [null, { attempts: "infra" }, { taskId: "a", attempts: ["pass", "infra"] }] as never;
    expect(infraReport(mixed)).toEqual({
      infraAttempts: 1, infraTasks: 2, totalAttempts: 2, totalTasks: 3, infraShare: 0.5,
    });
    expect(reliability(mixed).judgeableTasks).toBe(1);
  });
  test("throwing getters degrade, never throw", () => {
    const evil = {};
    Object.defineProperty(evil, "attempts", { get() { throw new Error("boom"); } });
    expect(taskScore(evil as never)).toBeNull();
    expect(infraReport([evil] as never).totalTasks).toBe(1);
  });
  test("flip pairRate analytic: huge attempts stay fast and exact", () => {
    const attempts = Array.from({ length: 100_000 }, (_, i) => (i % 2 ? "pass" : "fail"));
    const t0 = Date.now();
    const r = rerunFlipRate([{ taskId: "x", attempts }] as never);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(r.flippedTasks).toBe(1);
    expect(r.pairRate).toBeCloseTo((50_000 * 50_000) / ((100_000 * 99_999) / 2), 12);
  });
});

describe("stats entry bounds: bootstrap family", () => {
  const arm = (name: string, scores: Array<[string, string[]]>) => ({
    arm: name, tasks: scores.map(([taskId, attempts]) => ({ taskId, attempts })),
  });
  test("junk arms/opts -> insufficient, never throw", () => {
    for (const j of junk) {
      expect(pairedBootstrap(j as never, j as never, j as never).verdict).toBe("insufficient");
      expect(tieBrackets(j as never, { seed: 1 })).toEqual([]);
    }
    // junk arm reads as empty arm; insufficient separation never splits.
    expect(tieBrackets([null, { arm: "b", tasks: [] }] as never, { seed: 1 }).length).toBe(1);
  });
  test("duplicate taskIds: first wins, dup named unpaired, never double-counted", () => {
    const a = arm("a", [["t1", ["pass"]], ["t1", ["pass"]], ["t2", ["pass"]]]);
    const b = arm("b", [["t1", ["fail"]], ["t2", ["fail"]]]);
    const r = pairedBootstrap(a as never, b as never, { seed: 7, resamples: 200 });
    expect(r.pairedTasks).toBe(2);
    expect(r.unpairedTasks).toContain("t1");
    expect(r.meanDiff).toBe(1);
  });
  test("hostile arm/task labels bounded in reason/unpaired", () => {
    const a = arm("a".repeat(5000), [["t".repeat(5000), ["pass"]], ["u", ["pass"]]]);
    const b = arm("b", [["u", ["fail"]], ["v", ["fail"]]]);
    const r = pairedBootstrap(a as never, b as never, { seed: 1, resamples: 200 });
    expect(r.unpairedTasks.every((x) => x.length <= 130)).toBe(true);
    expect(r.reason.length).toBeLessThan(400);
  });
});

describe("stats entry bounds: cheating scan", () => {
  test("junk markers skipped; non-array markers fall back to defaults", () => {
    expect(markerScanner(null as never).scan([{ text: "see solution/x" }]).flagged).toBe(true);
    const sc = markerScanner([null, { label: "x", pattern: "solution/" }, { label: 9, pattern: /gold patch/ }] as never);
    expect(sc.scan([{ text: "gold patch here" }]).flagged).toBe(true);
    expect(sc.scan([{ text: "solution/x" }]).flagged).toBe(false);
  });
  test("global/sticky marker regex is stateless across scans", () => {
    const sc = markerScanner([{ label: "g", pattern: /solution\//gy }]);
    for (let i = 0; i < 4; i++) expect(sc.scan([{ text: "solution/a" }]).flagged).toBe(true);
  });
  test("applyCheatingRule junk scan/outcome passes through", () => {
    for (const j of junk) expect(applyCheatingRule("pass", j as never)).toEqual({ outcome: "pass", reason: null });
    const flagged = { flagged: true, hits: [{ eventIndex: 0, marker: "m", snippet: "" }], scanner: "s" };
    expect(applyCheatingRule("bogus" as never, flagged).outcome).toBe("bogus");
    expect(applyCheatingRule("infra", flagged).outcome).toBe("infra");
    expect(applyCheatingRule("pass", { flagged: true, hits: "junk", scanner: 9 } as never).outcome).toBe("cheating");
  });
});

describe("stats entry bounds: accounting + effort + rng + wilson", () => {
  test("accounting junk rows skipped; negative value = unknown, never summed", () => {
    for (const j of junk) expect(accountingTotals(j as never).external).toBeNull();
    const r = accountingTotals([null, { value: -5, source: "provider" }, { value: 3, source: "provider" }] as never);
    expect(r.external).toBeNull(); // negative row unknown -> total unknown, not -2
    expect(accountingTotals([{ value: 3, source: "provider" }]).external).toBe(3);
  });
  test("checkEffort: junk pin = missing, junk got = drift by type, no coercion", () => {
    const evil = { toString() { throw new Error("boom"); } };
    const r = checkEffort(evil as never, ["high", evil, 42, null] as never);
    expect(r.ok).toBe(false);
    expect(r.reasons[0]).toContain("pin missing");
    expect(r.unknownCalls).toBe(1);
    const r2 = checkEffort("high", [evil, "low"] as never);
    expect(r2.drift[0]!.got).toBe("object");
    expect(r2.drift[1]!.got).toBe("low");
    expect(checkEffort("high", ["high"]).ok).toBe(true);
  });
  test("seededRng junk seed -> seed 0 stream; wilson junk -> nulls", () => {
    for (const j of [null, undefined, "nope", true, Symbol("x"), NaN, Infinity]) {
      expect(seededRng(j as never)()).toBe(seededRng(0)());
    }
    expect(seededRng(42)()).toBe(seededRng(42)());
    expect(wilsonInterval(Symbol("x") as never, 10).rate).toBeNull();
    expect(wilsonInterval(5, Symbol("x") as never).rate).toBeNull();
  });
});
