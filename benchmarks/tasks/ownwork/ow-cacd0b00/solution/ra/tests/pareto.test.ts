// tests/pareto.test.ts — P6.4 Pareto bench reporting.
//
// The video's frontier (Warp 81%/$5.50, pi 76%/$4.30, CC 75%/$4.70)
// proves "best harness" is a cost/quality choice. RA marks
// Pareto-optimal legs and names the cheapest good-enough one.

import { describe, expect, test } from "bun:test";
import { formatParetoReport, paretoFromScores, paretoReport } from "../src/bench/pareto.ts";
import type { BenchRow } from "../src/bench/run.ts";

function row(model: string, profileId: string, pass: boolean, tokens: number, cost: number): BenchRow {
  return {
    ts: "", runId: "r", suite: "tb", taskId: "t", model, profileId,
    scaffoldVersion: "v1", live: true, runIndex: 0, pass,
    tokensIn: tokens, tokensOut: 0, tokensEstimated: false, wallMs: 100, costUsd: cost,
  };
}

function leg(model: string, profileId: string, passes: number, runs: number, tokens: number, cost: number): BenchRow[] {
  return Array.from({ length: runs }, (_, i) => row(model, profileId, i < passes, tokens, cost));
}

describe("paretoReport", () => {
  test("video frontier: all three legs Pareto-optimal, cheapest good-enough named", () => {
    const rows = [
      ...leg("opus-5.5", "warp-like", 81, 100, 9000, 5.5),
      ...leg("opus-5.5", "pi-like", 76, 100, 7000, 4.3),
      ...leg("opus-5.5", "cc-like", 75, 100, 7500, 4.7),
    ];
    const r = paretoReport(rows);
    expect(r.costAxis).toBe("usd");
    const byId = Object.fromEntries(r.legs.map((l) => [l.profileId, l]));
    expect(byId["warp-like"]!.paretoOptimal).toBe(true);
    expect(byId["pi-like"]!.paretoOptimal).toBe(true);
    // cc-like is dominated by pi-like (lower pass, higher cost).
    expect(byId["cc-like"]!.paretoOptimal).toBe(false);
    // Within 5 pts of 81% → pi-like (76%) qualifies and is cheapest.
    expect(r.cheapestGoodEnough).toContain("pi-like");
    expect(r.frontier.length).toBe(2);
  });

  test("unpriced rows fall back to the tokens axis, named honestly", () => {
    const rows = [...leg("m", "a", 9, 10, 1000, 0), ...leg("m", "b", 8, 10, 500, 0)];
    const r = paretoReport(rows);
    expect(r.costAxis).toBe("tokens");
    expect(formatParetoReport(r)).toContain("median tokens");
  });

  test("formatted report carries stars and the callout", () => {
    const rows = [...leg("m", "a", 9, 10, 1000, 1), ...leg("m", "b", 5, 10, 2000, 2)];
    const text = formatParetoReport(paretoReport(rows));
    expect(text).toContain("★ m · a");
    expect(text).toContain("Cheapest good-enough");
    expect(text).toContain("m · a");
  });

  test("empty rows → no frontier, no crash", () => {
    const r = paretoReport([]);
    expect(r.legs).toEqual([]);
    expect(r.cheapestGoodEnough).toBeNull();
    expect(formatParetoReport(r)).toContain("no bench rows");
  });

  test("paretoFromScores reconstructs the frontier from a summary", () => {
    const r = paretoFromScores([
      { profileId: "strong", passAt1: 0.8, medianTokens: 9000, totalCostUsd: 55, runsPerTask: 1, tasks: 25 },
      { profileId: "cheap", passAt1: 0.76, medianTokens: 7000, totalCostUsd: 43, runsPerTask: 1, tasks: 25 },
    ], "opus-5.5");
    expect(r.cheapestGoodEnough).toContain("cheap");
    expect(r.legs.every((l) => l.paretoOptimal)).toBe(true);
  });
});
