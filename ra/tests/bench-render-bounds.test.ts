import { describe, expect, test } from "bun:test";
import { formatParetoReport } from "../src/bench/pareto.ts";
import { formatProtocolReport } from "../src/bench/protocol.ts";
import { buildCommunityManifest, formatManifestSummary } from "../src/bench/manifest.ts";
import { formatExternalBar, formatExternalBarEvaluation, qwen4ExternalBar } from "../src/bench/external-bar.ts";
import { formatHybridPlan, formatHybridSummary } from "../src/bench/hybrid.ts";

const big = "x".repeat(10_000);
const marked = `${"y".repeat(512)}… [leg model truncated in render: 10000 chars exceeds the 512-char cap]`;

const hostileArm = {
  arm: big, verifiedPasses: 1, started: 2, allStartedRate: 0.5, pairedCleanRate: 0.5,
  pairedCleanCells: 2, p50ElapsedMs: 1, p95ElapsedMs: 2, costPerVerifiedSolveUsd: 1,
  failureTaxonomy: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [big + i, 1])),
  infra: { attempts: 0, share: 0, byClass: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [big + i, 1])) },
  reliability: { k: 3, passAllK: 0.1, passAnyK: 0.9, partialTasks: 1 },
  judgeableRate: 0.5, judgeableAttempts: 2, flipRate: { rate: 0, rerunTasks: 1 }, cheatingCells: 0,
  allStartedCI: { rate: 0.5, ciLow: 0.1, ciHigh: 0.9, n: 2 },
  judgeableCI: { rate: 0.5, ciLow: 0.1, ciHigh: 0.9, n: 2 },
  pairedCleanCI: { rate: 0.5, ciLow: 0.1, ciHigh: 0.9, n: 2 },
  greenTasks: 1, timeToGreen: [1], medianTimeToGreenMs: 1, medianCumulativeToGreenMs: 1,
  neverGreenTasks: Array(1000).fill(big),
  interventions: { total: 1, perStartedCell: 0.5 },
  costAccounting: { mixed: true, external: 1, selfReported: 2 },
};

describe("bench render bounds (W1-m)", () => {
  test("normal pareto/manifest/external-bar shape kept, no markers", () => {
    const pareto = formatParetoReport({
      legs: [{ model: "m1", profileId: "p1", runs: 3, passAt1: 0.5, medianTokens: 100, medianCostUsd: 0.25, paretoOptimal: true }],
      frontier: ["m1 · p1"], cheapestGoodEnough: "m1 · p1", bestPassAt1: 0.5, tolerance: 0.05, costAxis: "usd",
    } as never);
    expect(pareto).toContain("★ m1 · p1 — pass@1 50.0% · $0.2500/task · 3 runs");
    expect(pareto).toContain("Cheapest good-enough (within 5 pts of best 50.0%): m1 · p1");
    const manifest = formatManifestSummary(buildCommunityManifest({ version: "0.0.0-test" }));
    expect(manifest).toContain("community manifest:");
    expect(manifest).toContain("readiness only, nothing submitted, no model called");
    const bar = formatExternalBar(qwen4ExternalBar());
    expect(bar).toContain("Qwen4 external bar");
    expect(bar).toContain("target: match/beat");
    for (const out of [pareto, manifest, bar]) {
      expect(out).not.toContain("truncated in render");
      expect(out).not.toContain("omitted in render");
    }
  });

  test("hostile pareto bounded + named, rows capped, marked text un-re-truncated", () => {
    const out = formatParetoReport({
      legs: Array(1000).fill({ model: big, profileId: big, runs: 1, passAt1: 0.5, medianTokens: 1, medianCostUsd: 1, paretoOptimal: true }),
      frontier: [], cheapestGoodEnough: big, bestPassAt1: 0.5, tolerance: 0.05, costAxis: "usd",
    } as never);
    expect(out.length).toBeLessThan(1_300_000);
    expect(out).toContain("[leg model truncated in render: 10000 chars exceeds the 512-char cap]");
    const many = formatParetoReport({
      legs: Array(1500).fill({ model: "m", profileId: "p", runs: 1, passAt1: 0.5, medianTokens: 1, medianCostUsd: 1, paretoOptimal: false }),
      frontier: [], cheapestGoodEnough: null, bestPassAt1: 0.5, tolerance: 0.05, costAxis: "tokens",
    } as never);
    expect(many).toContain("500 more leg(s) omitted in render (1000-row cap)");
    const pre = formatParetoReport({
      legs: [{ model: marked, profileId: "p", runs: 1, passAt1: 0.5, medianTokens: 1, medianCostUsd: 1, paretoOptimal: true }],
      frontier: [], cheapestGoodEnough: null, bestPassAt1: 0.5, tolerance: 0.05, costAxis: "usd",
    } as never);
    expect(pre).toContain(marked);
    expect(pre.match(/truncated in render/g)).toHaveLength(1);
  });

  test("hostile protocol bounded (was 1.27B chars), nested lists capped, omission named", () => {
    const out = formatProtocolReport({
      runId: big, lane: big, seed: 1, manifestSha: big, promotionRefusal: big,
      unmatchedArms: Array(1000).fill(big), arms: Array(10).fill(hostileArm),
      tieBrackets: Array(10).fill({ rank: 1, arms: Array(1000).fill(big) }),
      pairwiseVsReference: Array(1000).fill({ arm: big, bootstrap: { verdict: big, reason: big } }),
      pairedExclusions: Array(1000).fill({ taskId: big, trial: 1, dirtyArms: Array(100).fill(big) }),
      bootstrapSeed: 1,
    } as never);
    expect(out.length).toBeLessThan(2_500_000);
    expect(out).toContain("[run id truncated in render: 10000 chars exceeds the 512-char cap]");
    expect(out).toContain("more unmatched model(s) omitted in render (100-item cap)");
    expect(out).toContain("more never-green task(s) omitted in render (50-item cap)");
    expect(out).toContain("more failure class(s) omitted in render (50-item cap)");
    expect(out).toContain("900 more pairwise comparison(s) omitted in render (100-row cap)");
    expect(out).toContain("900 more exclusion(s) omitted in render (100-row cap)");
    const normal = formatProtocolReport({
      runId: "r1", lane: "mock", seed: 7, manifestSha: "abcdef0123456789", promotionRefusal: "mock lane",
      unmatchedArms: [], arms: [{ ...hostileArm, arm: "generic", failureTaxonomy: { syntax: 2 }, infra: { attempts: 0, share: 0, byClass: {} }, neverGreenTasks: ["t9"] }],
      tieBrackets: [{ rank: 1, arms: ["generic"] }], pairwiseVsReference: [], pairedExclusions: [], bootstrapSeed: 7,
    } as never);
    expect(normal).toContain("Protocol r1 · lane mock (NOT live) · seed 7 · manifest abcdef012345…");
    expect(normal).toContain("failures: syntax=2");
    expect(normal).toContain("never green: t9");
    expect(normal).not.toContain("truncated in render");
    expect(normal).not.toContain("omitted in render");
  });

  test("hostile manifest + external bar/eval bounded, missing bar rows named not thrown", () => {
    const manifest = formatManifestSummary({
      name: big, version: big, wire_api: big, key_env: big,
      install: { kind: big, artifact: big, sha256: big },
      env: Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [big + i, big])),
      run_command: big, version_command: big,
      trajectory: { format: big, schema_version: big, path: big },
      readiness: { submission: big, live_run: big },
    } as never);
    expect(manifest.length).toBeLessThan(200_000);
    expect(manifest).toContain("more env placeholder(s) omitted in render (100-item cap)");
    const bar: any = qwen4ExternalBar();
    bar.source = { board: big, url: big, dataGenerated: big };
    bar.model = { boardVariant: big, effort: big };
    bar.method = { benchmarks: Array(1000).fill(big), runner: big, attemptsPerTask: 3, metric: big, costAccounting: big };
    bar.rows = Array(1000).fill({ harness: big, role: "context", macroResolve: 0.5, costUsdReported: 1, tokensReported: 1, passAll3: 0.5 });
    bar.scoreBarHarness = big; bar.efficiencyBarHarness = big;
    const barOut = formatExternalBar(bar);
    expect(barOut.length).toBeLessThan(1_000_000);
    expect(barOut).toContain("not reported (null, never zero)"); // no score-bar row: named, not thrown
    const ev = formatExternalBarEvaluation({
      verdict: "below", comparable: true, scoreBar: { harness: big, macroResolve: 0.6 },
      candidate: { macroResolve: 0.5, model: big, effort: big, taskCount: 1, attemptsPerTask: 3 },
      deltaMacro: -0.1, reasons: Array(1000).fill(big),
      efficiency: { verdict: "above", candidateCostUsd: 1, barHarness: big, barCostUsd: 1, reasons: Array(1000).fill(big) },
      notes: Array(1000).fill(big), provenance: big,
    } as never);
    expect(ev.length).toBeLessThan(7_000_000);
    expect(ev).toContain("[not-comparable reason truncated in render: 10000 chars exceeds the 2048-char cap]");
  });

  test("hostile hybrid summary/plan bounded (was 1.04B / 50M chars)", () => {
    const metric = {
      arm: big, verifiedCompletionRate: 0.5, localOnlyCompletion: 0.5, cloudAssistedCompletion: 0.5,
      localExecutionShare: 0.5, cloudCallsPerCompleted: 1, cloudTokensPerCompleted: 1,
      costPerCompletedUsd: 1, meanWallMs: 1, totalRetries: 0, regressions: 0,
      memoryUsefulness: 0.5, repeatedProblemResolution: 0.5, meanContextUtilization: 0.5,
      cellErrors: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [big + i, 1])),
      firstCellError: big,
    };
    const summary = formatHybridSummary({
      lane: big, suite: big, localModel: big, cloudModel: big, runId: big,
      seedTaskIds: [big], evalTaskIds: [big], controls: [{ ok: true }], partial: true,
      completedCells: 1, totalCells: 2, completedSeedCells: 1,
      metrics: Array(1000).fill(metric), honesty: Array(1000).fill(big),
    } as never);
    expect(summary.length).toBeLessThan(4_500_000);
    expect(summary).toContain("900 more metric row(s) omitted in render (100-row cap)");
    expect(summary).toContain("more cell error class(es) omitted in render (50-item cap)");
    const plan = formatHybridPlan({
      suite: big, cells: 4, evalTaskIds: Array(1000).fill(big), seedTaskIds: Array(1000).fill(big),
      estTokensPerArm: 1,
      arms: Array(1000).fill({ arm: big, mode: big, memoryEnabled: true, description: big }),
      note: big,
    } as never);
    expect(plan.length).toBeLessThan(4_000_000);
    expect(plan).toContain("more seed task(s) omitted in render (100-item cap)");
    expect(plan).toContain("recorded: ra bench hybrid run --suite all");
  });

  test("null/hostile shapes render instead of throwing on every surface", () => {
    for (const fn of [formatParetoReport, formatProtocolReport, formatManifestSummary,
      formatExternalBarEvaluation, formatHybridSummary, formatHybridPlan] as const) {
      expect(typeof (fn as any)(null)).toBe("string");
      expect(typeof (fn as any)({})).toBe("string");
      expect(typeof (fn as any)({ legs: "nope", arms: 42, metrics: [null], rows: [null] })).toBe("string");
    }
    expect(typeof (formatExternalBar as any)(null)).toBe("string");
    expect(formatParetoReport(null as never)).toBe("Pareto frontier: no bench rows yet.");
  });
});
