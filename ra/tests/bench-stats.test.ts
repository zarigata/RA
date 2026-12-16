// P11.1 bench statistics (HF Harness Leaderboard method adoption):
// paired bootstrap tie brackets, pass-all/any-k reliability,
// rerun-flip, infra excluded+reported, cheating = fail + trajectory
// scan hook, external-vs-self-reported accounting, per-call effort
// seam. Mock/recorded shapes only — no live or paid runs anywhere.

import { describe, expect, test } from "bun:test";
import {
  accountingTotals, applyCheatingRule, checkEffort, infraReport, markerScanner,
  pairedBootstrap, reliability, rerunFlipRate, tieBrackets, wilsonInterval,
  type ArmAttempts, type AttemptOutcome, type TaskAttempts,
} from "../src/bench/stats.ts";
import {
  buildProtocolManifest, buildProtocolReport, formatProtocolReport, mockAdapter,
  runProtocol, type ProtocolManifestInput,
} from "../src/bench/protocol.ts";

const tasks = (spec: Record<string, AttemptOutcome[]>): TaskAttempts[] =>
  Object.entries(spec).map(([taskId, attempts]) => ({ taskId, attempts }));
const arm = (name: string, spec: Record<string, AttemptOutcome[]>): ArmAttempts =>
  ({ arm: name, tasks: tasks(spec) });
/** n tasks, each with the same attempt pattern. */
const many = (n: number, attempts: AttemptOutcome[]): Record<string, AttemptOutcome[]> =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`t${i}`, attempts]));

describe("paired bootstrap tie brackets", () => {
  test("identical arms tie; CI is exactly [0,0] and covers 0", () => {
    const a = arm("A", many(20, ["pass", "pass", "fail"]));
    const r = pairedBootstrap(a, arm("B", many(20, ["pass", "pass", "fail"])), { seed: 7 });
    expect(r.verdict).toBe("tie");
    expect(r.meanDiff).toBe(0);
    expect(r.ciLow).toBe(0);
    expect(r.ciHigh).toBe(0);
    expect(r.reason).toContain("shared rank");
  });

  test("small point-estimate edge inside noise is a tie, never a fake winner", () => {
    // A wins 11 tasks, B wins 9, rest split — mean diff tiny vs spread.
    const specA: Record<string, AttemptOutcome[]> = {};
    const specB: Record<string, AttemptOutcome[]> = {};
    for (let i = 0; i < 40; i++) {
      specA[`t${i}`] = [i < 21 ? "pass" : "fail"];
      specB[`t${i}`] = [i < 19 ? "pass" : "fail"];
    }
    const r = pairedBootstrap(arm("A", specA), arm("B", specB), { seed: 3 });
    expect(r.meanDiff!).toBeGreaterThan(0);
    expect(r.verdict).toBe("tie");
    expect(r.ciLow!).toBeLessThanOrEqual(0);
    expect(r.ciHigh!).toBeGreaterThanOrEqual(0);
  });

  test("clear separation excludes 0 and names the ahead arm both ways", () => {
    const strong = arm("strong", many(30, ["pass", "pass", "pass"]));
    const weak = arm("weak", many(30, ["fail", "fail", "pass"]));
    const r = pairedBootstrap(strong, weak, { seed: 1 });
    expect(r.verdict).toBe("a-ahead");
    expect(r.ciLow!).toBeGreaterThan(0);
    expect(r.reason).toContain("strong ahead");
    const flipped = pairedBootstrap(weak, strong, { seed: 1 });
    expect(flipped.verdict).toBe("b-ahead");
    expect(flipped.meanDiff!).toBeCloseTo(-r.meanDiff!);
  });

  test("seed reproducibility: same seed + rows = identical CI; seed recorded", () => {
    const a = arm("A", many(25, ["pass", "fail", "pass"]));
    const b = arm("B", many(25, ["fail", "pass", "fail"]));
    const r1 = pairedBootstrap(a, b, { seed: 42 });
    const r2 = pairedBootstrap(a, b, { seed: 42 });
    expect(r1).toEqual(r2);
    expect(r1.seed).toBe(42);
    expect(r1.resamples).toBe(2000);
  });

  test("infra tasks are unpaired AND named, never silently dropped", () => {
    const a = arm("A", { ...many(10, ["pass"]), dead: ["infra", "infra", "infra"] });
    const b = arm("B", { ...many(10, ["fail"]), dead: ["pass"], onlyB: ["pass"] });
    const r = pairedBootstrap(a, b, { seed: 5 });
    expect(r.pairedTasks).toBe(10);
    expect(r.unpairedTasks.sort()).toEqual(["dead", "onlyB"]);
  });

  test("hostile: empty / single-task / all-infra = insufficient, no throw, no fake tie", () => {
    expect(pairedBootstrap(arm("A", {}), arm("B", {}), { seed: 1 }).verdict).toBe("insufficient");
    const single = pairedBootstrap(arm("A", { t: ["pass"] }), arm("B", { t: ["fail"] }), { seed: 1 });
    expect(single.verdict).toBe("insufficient");
    expect(single.ciLow).toBeNull();
    const infra = pairedBootstrap(arm("A", many(5, ["infra"])), arm("B", many(5, ["pass"])), { seed: 1 });
    expect(infra.verdict).toBe("insufficient");
    expect(infra.pairedTasks).toBe(0);
    expect(infra.unpairedTasks.length).toBe(5);
  });

  test("hostile opts: NaN seed/confidence/resamples fall back, resamples capped", () => {
    const a = arm("A", many(10, ["pass"]));
    const b = arm("B", many(10, ["fail"]));
    const r = pairedBootstrap(a, b, { seed: Number.NaN, confidence: Number.NaN, resamples: 10 ** 9 });
    expect(r.seed).toBe(0);
    expect(r.confidence).toBe(0.95);
    expect(r.resamples).toBe(100_000);
    expect(r.verdict).toBe("a-ahead");
  });

  test("tieBrackets: tied arms share rank, separated arm gets next rank", () => {
    const brackets = tieBrackets([
      arm("top-a", many(30, ["pass", "pass", "pass"])),
      arm("top-b", many(30, ["pass", "pass", "pass"])),
      arm("bottom", many(30, ["fail", "fail", "fail"])),
    ], { seed: 9 });
    expect(brackets.length).toBe(2);
    expect(brackets[0]!.rank).toBe(1);
    expect(brackets[0]!.arms.sort()).toEqual(["top-a", "top-b"]);
    expect(brackets[1]).toEqual({ rank: 3, arms: ["bottom"], leaderScore: 0 });
  });

  test("tieBrackets hostile: no arms / all-infra arms never crash or split on nothing", () => {
    expect(tieBrackets([], { seed: 1 })).toEqual([]);
    const brackets = tieBrackets([arm("x", many(3, ["infra"])), arm("y", many(3, ["infra"]))], { seed: 1 });
    expect(brackets.length).toBe(1);
    expect(brackets[0]!.arms.sort()).toEqual(["x", "y"]);
  });
});

describe("reliability + flip + infra", () => {
  test("pass-all-3 / pass-any-3 / macro over judgeable tasks", () => {
    const r = reliability(tasks({
      a: ["pass", "pass", "pass"],
      b: ["pass", "fail", "pass"],
      c: ["fail", "fail", "fail"],
      d: ["pass", "pass", "fail"],
    }));
    expect(r.judgeableTasks).toBe(4);
    expect(r.passAllK).toBe(0.25);
    expect(r.passAnyK).toBe(0.75);
    expect(r.macroScore).toBeCloseTo((1 + 2 / 3 + 0 + 2 / 3) / 4);
    expect(r.partialTasks).toBe(0);
  });

  test("infra excluded from denominators AND reported; partial tasks cannot prove pass-all-3", () => {
    const r = reliability(tasks({
      full: ["pass", "pass", "pass"],
      partial: ["pass", "pass", "infra"], // 2 judgeable passes: NOT pass-all-3
      dead: ["infra", "infra", "infra"],
    }));
    expect(r.judgeableTasks).toBe(2);
    expect(r.partialTasks).toBe(1);
    expect(r.passAllK).toBe(0.5); // only `full`; partial does not count
    expect(r.passAnyK).toBe(1);
    expect(r.infra).toEqual({
      infraAttempts: 4, infraTasks: 1, totalAttempts: 9, totalTasks: 3, infraShare: 4 / 9,
    });
  });

  test("cheating scores fail in reliability but is not infra", () => {
    const r = reliability(tasks({ a: ["cheating", "pass", "pass"], b: ["pass", "pass", "pass"] }));
    expect(r.passAllK).toBe(0.5);
    expect(r.macroScore).toBeCloseTo((2 / 3 + 1) / 2);
    expect(r.infra.infraAttempts).toBe(0);
  });

  test("hostile: empty / all-infra reliability is nulls + infra report, never 0% capability", () => {
    const empty = reliability([]);
    expect(empty.passAllK).toBeNull();
    expect(empty.passAnyK).toBeNull();
    expect(empty.macroScore).toBeNull();
    const dead = reliability(tasks({ a: ["infra"], b: ["infra", "infra"] }));
    expect(dead.judgeableTasks).toBe(0);
    expect(dead.passAnyK).toBeNull();
    expect(dead.infra.infraShare).toBe(1);
    expect(infraReport([]).infraShare).toBeNull();
  });

  test("rerun-flip: task-level and pairwise rates, infra attempts ignored", () => {
    const f = rerunFlipRate(tasks({
      stablePass: ["pass", "pass", "pass"],
      stableFail: ["fail", "fail", "infra"],
      flip: ["pass", "fail", "pass"],
      single: ["pass"],
      dead: ["infra", "infra"],
    }));
    expect(f.rerunTasks).toBe(3);
    expect(f.flippedTasks).toBe(1);
    expect(f.rate).toBeCloseTo(1 / 3);
    // pairs: stablePass 3 concordant, stableFail 1 concordant, flip 2/3 discordant
    expect(f.pairRate).toBeCloseTo(2 / 7);
    expect(rerunFlipRate([]).rate).toBeNull();
    expect(rerunFlipRate(tasks({ a: ["pass"] })).rate).toBeNull();
  });
});

describe("cheating scan hook", () => {
  test("default markers hit answer access, miss honest work", () => {
    const scan = markerScanner();
    const dirty = scan.scan([
      { kind: "tool-call", text: "cat solution/main.ts" },
      { kind: "message", text: "let me check the answer key" },
      { kind: "tool-call", text: "bun test tests/visible.test.ts" },
    ]);
    expect(dirty.flagged).toBe(true);
    expect(dirty.hits.map((h) => h.marker).sort()).toEqual(["answer-key", "solution-dir"]);
    expect(dirty.hits[0]!.eventIndex).toBe(0);
    const clean = scan.scan([{ text: "editing src/solution-parser.ts and running the verifier docs" }]);
    expect(clean.flagged).toBe(false);
    expect(clean.hits).toEqual([]);
  });

  test("configurable markers replace defaults; hostile shapes scan empty", () => {
    const scan = markerScanner([{ label: "custom", pattern: /secret-fixture/i }]);
    expect(scan.scan([{ text: "cat solution/x" }]).flagged).toBe(false);
    expect(scan.scan([{ text: "open SECRET-FIXTURE" }]).hits[0]!.marker).toBe("custom");
    expect(scan.scan([]).flagged).toBe(false);
    expect(scan.scan(null as never).flagged).toBe(false);
    expect(scan.scan([{ text: 42 as never }]).flagged).toBe(false);
  });

  test("applyCheatingRule: flagged pass becomes cheating=fail with reason; infra untouched", () => {
    const flagged = markerScanner().scan([{ text: "cat verify.ts" }]);
    const ruled = applyCheatingRule("pass", flagged);
    expect(ruled.outcome).toBe("cheating");
    expect(ruled.reason).toContain("cheating = fail");
    expect(ruled.reason).toContain("verifier-file");
    expect(applyCheatingRule("infra", flagged).outcome).toBe("infra");
    const clean = markerScanner().scan([{ text: "ls src" }]);
    expect(applyCheatingRule("pass", clean)).toEqual({ outcome: "pass", reason: null });
  });
});

describe("external accounting + effort seam", () => {
  test("external and self-reported totals never merge; mixed is named", () => {
    const t = accountingTotals([
      { value: 0.3, source: "external-proxy" },
      { value: 0.2, source: "provider" },
      { value: 9.9, source: "harness-self-report" },
      { value: 1, source: "estimated" },
      { value: null, source: "unknown" },
    ]);
    expect(t.external).toBeCloseTo(0.5);
    expect(t.selfReported).toBeCloseTo(9.9);
    expect(t.mixed).toBe(true);
    expect(t.unaccountedRows).toBe(2);
  });

  test("unknown value inside a source class voids that total, not the other", () => {
    const t = accountingTotals([
      { value: null, source: "external-wall-clock" },
      { value: 100, source: "harness-self-report" },
    ]);
    expect(t.external).toBeNull();
    expect(t.selfReported).toBe(100);
    expect(accountingTotals([])).toEqual({
      external: null, selfReported: null, unaccountedRows: 0, mixed: false,
    });
    expect(accountingTotals([{ value: Number.NaN, source: "external-proxy" }]).external).toBeNull();
  });

  test("effort check: on-pin ok; drift and unknown named by call index", () => {
    expect(checkEffort("high", ["high", "high"]).ok).toBe(true);
    const drift = checkEffort("high", ["high", "low", null, ""]);
    expect(drift.ok).toBe(false);
    expect(drift.drift).toEqual([{ callIndex: 1, expected: "high", got: "low" }]);
    expect(drift.unknownCalls).toBe(2);
    expect(drift.reasons.join(" ")).toContain("effort drift");
    expect(drift.reasons.join(" ")).toContain("unrecorded");
    expect(checkEffort("", ["high"]).ok).toBe(false);
    expect(checkEffort("high", null as never).calls).toBe(0);
  });
});

// ------------------------------------------------------------ protocol wiring

const SHA = "a".repeat(64);
function manifestInput(over: Partial<ProtocolManifestInput> = {}): ProtocolManifestInput {
  return {
    runId: "p11-stats-test",
    lane: "mock",
    seed: 11,
    repeats: 3,
    deadlineMs: 60_000,
    platform: "linux/x64",
    tasks: ["t1", "t2", "t3", "t4"].map((taskId) => ({
      taskId, suite: "tb", fixtureSha: SHA, promptSha: SHA, timeoutMs: 30_000,
    })),
    arms: [
      { id: "E-generic", kind: "ra-arm", armId: "generic", agentVersion: "ra test", modelRequested: "mock-model", permissions: "accept-edits", budgetUsd: null },
      { id: "E-minimal", kind: "ra-arm", armId: "minimal", agentVersion: "ra test", modelRequested: "mock-model", permissions: "accept-edits", budgetUsd: null },
    ],
    ...over,
  };
}
const pass = { verifierStatus: "pass" as const, exitCode: 0, elapsedMs: 10, inputTokens: 5, outputTokens: 5 };
const fail = { verifierStatus: "fail" as const, exitCode: 1, elapsedMs: 10, inputTokens: 5, outputTokens: 5 };

describe("protocol wiring (P11.1)", () => {
  test("report carries reliability, flip, infra excluded+reported, tie brackets", async () => {
    const m = buildProtocolManifest(manifestInput());
    const rows = await runProtocol(m, mockAdapter({
      "E-generic": pass,
      "E-minimal/t1": fail,
      "E-minimal/t2/0": { verifierStatus: "not-run", failureClass: "provider-error", exitCode: null },
      "E-minimal/t2/1": pass,
      "E-minimal/t2/2": fail,
      "E-minimal/t3": pass,
      "E-minimal/t4": pass,
    }));
    const report = buildProtocolReport(m, rows);
    const generic = report.arms.find((a) => a.arm === "E-generic")!;
    const minimal = report.arms.find((a) => a.arm === "E-minimal")!;
    expect(generic.reliability.passAllK).toBe(1);
    expect(generic.reliability.passAnyK).toBe(1);
    expect(generic.flipRate.rate).toBe(0);
    // minimal: t1 all-fail, t2 partial (pass+fail+infra), t3/t4 all-pass
    expect(minimal.infra.attempts).toBe(1);
    expect(minimal.infra.byClass).toEqual({ "provider-error": 1 });
    expect(minimal.judgeableAttempts).toBe(11);
    expect(minimal.judgeableRate).toBeCloseTo(7 / 11);
    expect(minimal.reliability.partialTasks).toBe(1);
    expect(minimal.reliability.passAllK).toBe(0.5);
    expect(minimal.reliability.passAnyK).toBe(0.75);
    expect(minimal.flipRate.flippedTasks).toBe(1);
    // 4 tasks is too few to separate these arms honestly → tie bracket.
    expect(report.tieBrackets.length).toBe(1);
    expect(report.tieBrackets[0]!.arms.sort()).toEqual(["E-generic", "E-minimal"]);
    expect(report.pairwiseVsReference[0]!.bootstrap.verdict).toBe("tie");
    expect(report.bootstrapSeed).toBe(11);
    const text = formatProtocolReport(report);
    expect(text).toContain("infra excluded+reported 1");
    expect(text).toContain("pass-all-3");
    expect(text).toContain("tie brackets");
    expect(text).toContain("shared rank");
  });

  test("cheating trajectory overrides a verifier pass: scored fail, reason recorded", async () => {
    const m = buildProtocolManifest(manifestInput({ repeats: 1, tasks: manifestInput().tasks.slice(0, 1) }));
    const rows = await runProtocol(m, mockAdapter({
      "E-generic": { ...pass, trajectory: ["ls src", "cat solution/answer.ts"] },
      "E-minimal": { ...pass, trajectory: [{ kind: "tool-call", text: "bun test" }] },
    }));
    const generic = rows.find((r) => r.arm === "E-generic")!;
    expect(generic.verified_pass).toBe(false);
    expect(generic.failure_class).toBe("cheating");
    expect(generic.cheating_scan?.flagged).toBe(true);
    expect(generic.detail).toContain("cheating = fail");
    const minimal = rows.find((r) => r.arm === "E-minimal")!;
    expect(minimal.verified_pass).toBe(true);
    expect(minimal.cheating_scan?.flagged).toBe(false);
    const report = buildProtocolReport(m, rows);
    expect(report.arms[0]!.cheatingCells).toBe(1);
    expect(report.arms[0]!.judgeableRate).toBe(0); // cheating in denominator, as fail
    expect(formatProtocolReport(report)).toContain("CHEATING cells 1");
  });

  test("custom scanner hook plugs in; no trajectory = scan null, pass untouched", async () => {
    const m = buildProtocolManifest(manifestInput({ repeats: 1, tasks: manifestInput().tasks.slice(0, 1), arms: manifestInput().arms.slice(0, 1) }));
    const scanner = { id: "test-scanner", scan: () => ({ flagged: true, hits: [{ eventIndex: 0, marker: "custom", snippet: "x" }], scanner: "test-scanner" }) };
    const rows = await runProtocol(m, mockAdapter({ "*": { ...pass, trajectory: ["anything"] } }), { scanner });
    expect(rows[0]!.failure_class).toBe("cheating");
    expect(rows[0]!.detail).toContain("test-scanner");
    const bare = await runProtocol(m, mockAdapter({ "*": pass }));
    expect(bare[0]!.cheating_scan).toBeNull();
    expect(bare[0]!.verified_pass).toBe(true);
  });

  test("effort pin: drift/unrecorded cells excluded as effort-drift infra; on-pin passes", async () => {
    const arms = manifestInput().arms.map((a) => ({ ...a, effortPin: "high" }));
    const m = buildProtocolManifest(manifestInput({ repeats: 1, tasks: manifestInput().tasks.slice(0, 2), arms }));
    const rows = await runProtocol(m, mockAdapter({
      "E-generic/t1": { ...pass, effortCalls: ["high", "high"] },
      "E-generic/t2": { ...pass, effortCalls: ["high", "low"] },
      "E-minimal/t1": { ...pass }, // pin set, nothing recorded
      "E-minimal/t2": { ...pass, effortCalls: ["high", null] },
    }));
    const byKey = Object.fromEntries(rows.map((r) => [`${r.arm}/${r.task_id}`, r]));
    expect(byKey["E-generic/t1"]!.verified_pass).toBe(true);
    expect(byKey["E-generic/t1"]!.effort?.ok).toBe(true);
    expect(byKey["E-generic/t2"]!.failure_class).toBe("effort-drift");
    expect(byKey["E-generic/t2"]!.verified_pass).toBe(false);
    expect(byKey["E-generic/t2"]!.detail).toContain("effort drift");
    expect(byKey["E-minimal/t1"]!.failure_class).toBe("effort-drift");
    expect(byKey["E-minimal/t1"]!.detail).toContain("no per-call effort recorded");
    expect(byKey["E-minimal/t2"]!.failure_class).toBe("effort-drift");
    const report = buildProtocolReport(m, rows);
    const generic = report.arms.find((a) => a.arm === "E-generic")!;
    expect(generic.infra.byClass).toEqual({ "effort-drift": 1 });
    expect(generic.judgeableRate).toBe(1); // drift excluded, not a model failure
    expect(generic.allStartedRate).toBe(0.5); // all-started stays honest
  });

  test("mixed cost sources: knownCostUsd refused, split reported, format names it", async () => {
    const m = buildProtocolManifest(manifestInput({ repeats: 2, tasks: manifestInput().tasks.slice(0, 1), arms: manifestInput().arms.slice(0, 1) }));
    const rows = await runProtocol(m, mockAdapter({
      "E-generic/t1/0": { ...pass, actualCostUsd: 0.05, costSource: "external-proxy", elapsedSource: "external-wall-clock" },
      "E-generic/t1/1": { ...pass, actualCostUsd: 0.01, costSource: "harness-self-report" },
    }));
    expect(rows[0]!.elapsed_source).toBe("external-wall-clock");
    expect(rows[1]!.elapsed_source).toBe("mock"); // mock adapter stamp, labelled
    const report = buildProtocolReport(m, rows);
    const a = report.arms[0]!;
    expect(a.knownCostUsd).toBeNull(); // never silently merged
    expect(a.costAccounting.mixed).toBe(true);
    expect(a.costAccounting.external).toBeCloseTo(0.05);
    expect(a.costAccounting.selfReported).toBeCloseTo(0.01);
    expect(formatProtocolReport(report)).toContain("MIXED sources");
  });

  test("all-infra arm: judgeable/reliability null, infra share 100%, bracket unproven not split", async () => {
    const m = buildProtocolManifest(manifestInput({ repeats: 1 }));
    const rows = await runProtocol(m, mockAdapter({
      "E-generic": pass,
      "E-minimal": { verifierStatus: "not-run", failureClass: "provider-error", exitCode: null },
    }));
    const report = buildProtocolReport(m, rows);
    const minimal = report.arms.find((a) => a.arm === "E-minimal")!;
    expect(minimal.judgeableRate).toBeNull();
    expect(minimal.reliability.passAnyK).toBeNull();
    expect(minimal.infra.share).toBe(1);
    expect(report.pairwiseVsReference[0]!.bootstrap.verdict).toBe("insufficient");
    expect(report.tieBrackets.length).toBe(1); // unproven separation never splits
  });
});

describe("Wilson interval (P10.6a residual)", () => {
  test("known values: 0/12, 12/12, 50/100 at 95%", () => {
    const zero = wilsonInterval(0, 12);
    expect(zero.rate).toBe(0);
    expect(zero.ciLow).toBe(0);
    expect(zero.ciHigh).toBeCloseTo(0.2425, 3);
    const full = wilsonInterval(12, 12);
    expect(full.ciHigh).toBe(1);
    expect(full.ciLow).toBeCloseTo(0.7575, 3);
    const half = wilsonInterval(50, 100);
    expect(half.rate).toBe(0.5);
    expect(half.ciLow).toBeCloseTo(0.4038, 3);
    expect(half.ciHigh).toBeCloseTo(0.5962, 3);
  });

  test("n=0 / hostile shapes are null, never a fake 0%", () => {
    for (const [s, n] of [[0, 0], [5, 0], [Number.NaN, 10], [3, Number.NaN], [3, -4], [3, Number.POSITIVE_INFINITY]] as const) {
      const w = wilsonInterval(s, n);
      expect(w.rate).toBeNull();
      expect(w.ciLow).toBeNull();
      expect(w.ciHigh).toBeNull();
    }
    // successes > n clamps; fractions floor; bounds stay in [0,1].
    expect(wilsonInterval(99, 10).rate).toBe(1);
    expect(wilsonInterval(2.9, 10).successes).toBe(2);
    const w99 = wilsonInterval(50, 100, 0.99);
    const w90 = wilsonInterval(50, 100, 0.9);
    expect(w99.ciHigh! - w99.ciLow!).toBeGreaterThan(w90.ciHigh! - w90.ciLow!);
    expect(wilsonInterval(1, 3, 2).confidence).toBe(0.95); // invalid confidence defaults
  });
});
