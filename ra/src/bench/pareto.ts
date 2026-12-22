// Pareto bench reporting (P6.4 video lessons).
//
// The video's headline is a frontier, not a leaderboard: Warp 81%
// at $5.50/task, pi 76% at $4.30, Claude Code 75% at $4.70 — the
// "best" harness depends on what a point of pass@1 is worth to
// you. RA reports the correctness-vs-cost frontier per model:
// Pareto-optimal legs marked, plus the cheapest good-enough leg
// (within 5 points of the best pass@1) called out by name.

import type { BenchRow } from "./run.ts";

export interface ParetoLeg {
  model: string;
  profileId: string;
  runs: number;
  passAt1: number;
  medianTokens: number;
  medianCostUsd: number;
  paretoOptimal: boolean;
}

export interface ParetoReport {
  legs: ParetoLeg[];
  /** Leg ids on the frontier, cheapest first. */
  frontier: string[];
  /** Cheapest leg within tolerance of the best pass@1 (null when no legs). */
  cheapestGoodEnough: string | null;
  bestPassAt1: number;
  tolerance: number;
}

export function legId(leg: { model: string; profileId: string }): string {
  return `${leg.model} · ${leg.profileId}`;
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Group rows into model×profile legs and compute the frontier.
 * Cost axis: median cost when any leg has priced rows, else median
 * tokens (recorded lanes are often unpriced — the axis is named in
 * the report so nobody mistakes tokens for dollars).
 */
export function paretoReport(rows: BenchRow[], tolerance = 0.05): ParetoReport & { costAxis: "usd" | "tokens" } {
  const groups = new Map<string, BenchRow[]>();
  for (const r of rows) {
    const key = `${r.model}\n${r.profileId}`;
    const g = groups.get(key);
    if (g) g.push(r);
    else groups.set(key, [r]);
  }
  const legs: ParetoLeg[] = [...groups.values()].map((g) => ({
    model: g[0]!.model,
    profileId: g[0]!.profileId,
    runs: g.length,
    passAt1: g.filter((r) => r.pass).length / g.length,
    medianTokens: median(g.map((r) => r.tokensIn + r.tokensOut)),
    medianCostUsd: median(g.map((r) => r.costUsd)),
    paretoOptimal: false,
  }));
  const costAxis: "usd" | "tokens" = legs.some((l) => l.medianCostUsd > 0) ? "usd" : "tokens";
  const cost = (l: ParetoLeg) => (costAxis === "usd" ? l.medianCostUsd : l.medianTokens);
  // Non-dominated: no other leg is both ≥ pass and ≤ cost with one strict.
  for (const leg of legs) {
    leg.paretoOptimal = !legs.some(
      (o) => o !== leg && o.passAt1 >= leg.passAt1 && cost(o) <= cost(leg) && (o.passAt1 > leg.passAt1 || cost(o) < cost(leg)),
    );
  }
  const bestPassAt1 = legs.length ? Math.max(...legs.map((l) => l.passAt1)) : 0;
  const goodEnough = legs
    .filter((l) => l.passAt1 >= bestPassAt1 - tolerance)
    .sort((a, b) => cost(a) - cost(b) || b.passAt1 - a.passAt1);
  const frontier = legs
    .filter((l) => l.paretoOptimal)
    .sort((a, b) => cost(a) - cost(b))
    .map(legId);
  legs.sort((a, b) => b.passAt1 - a.passAt1 || cost(a) - cost(b));
  return {
    legs,
    frontier,
    cheapestGoodEnough: goodEnough.length ? legId(goodEnough[0]!) : null,
    bestPassAt1,
    tolerance,
    costAxis,
  };
}

/**
 * Frontier from summary scores (older summaries without rows at
 * hand): tokens axis, median cost derived from total/runs when
 * priced. Same domination math as the row-level report.
 */
export function paretoFromScores(
  scores: Array<{ profileId: string; passAt1: number; medianTokens: number; totalCostUsd: number; runsPerTask: number; tasks: number }>,
  model: string,
  tolerance = 0.05,
): ParetoReport & { costAxis: "usd" | "tokens" } {
  const rows: BenchRow[] = [];
  for (const s of scores) {
    const runs = Math.max(1, s.tasks * s.runsPerTask);
    const passes = Math.round(s.passAt1 * runs);
    for (let i = 0; i < runs; i++) {
      rows.push({
        ts: "", runId: "", suite: "tb", taskId: "", model, profileId: s.profileId,
        scaffoldVersion: "", live: false, runIndex: i, pass: i < passes,
        tokensIn: s.medianTokens, tokensOut: 0, tokensEstimated: true, wallMs: 0,
        costUsd: s.totalCostUsd / runs,
      });
    }
  }
  return paretoReport(rows, tolerance);
}

/* W1-m render bounds: hostile report objects (huge ids/prose,
 * uncapped rows/lists) rendered multi-MB-to-GB (see
 * docs/assets/w1m-bench-render-bounds.txt). Identifier 512 / prose
 * 2,048 / rows 1,000 / list 100 mirror prior W1-m render slices;
 * truncation/omission named, normal output byte-identical,
 * already-marked text un-re-truncated, hostile shapes render
 * instead of throwing. */
export const PARETO_RENDER_ID_MAX_CHARS = 512;
export const PARETO_RENDER_PROSE_MAX_CHARS = 2_048;
export const PARETO_RENDER_ROWS_MAX = 1_000;
export const PARETO_RENDER_LIST_MAX = 100;
const PARETO_RENDER_TRUNCATED_RE = /… \[[^\]]* truncated in render: \d+ chars exceeds the \d+-char cap\]$/;
function boundParetoRender(text: unknown, label: string, cap: number): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  if (s.length <= cap || PARETO_RENDER_TRUNCATED_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${label} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
function paretoRenderArr(v: unknown): any[] { return Array.isArray(v) ? v : []; }
function paretoRenderNum(v: unknown): number { return typeof v === "number" ? v : Number.NaN; }
function boundParetoList(items: unknown, label: string, sep = ", "): string {
  const arr = paretoRenderArr(items);
  const shown = arr.slice(0, PARETO_RENDER_LIST_MAX).map((x) => boundParetoRender(x, label, PARETO_RENDER_ID_MAX_CHARS)).join(sep);
  return arr.length > PARETO_RENDER_LIST_MAX
    ? `${shown}${sep}+${arr.length - PARETO_RENDER_LIST_MAX} more ${label}(s) omitted in render (${PARETO_RENDER_LIST_MAX}-item cap)`
    : shown;
}

/** Render the frontier for `ra bench summary` and RESULTS.md. */
export function formatParetoReport(report: ParetoReport & { costAxis: "usd" | "tokens" }): string {
  const r: any = report ?? {};
  const legs = paretoRenderArr(r.legs);
  if (!legs.length) return "Pareto frontier: no bench rows yet.";
  const id = (t: unknown, l: string) => boundParetoRender(t, l, PARETO_RENDER_ID_MAX_CHARS);
  const cost = (l: any) =>
    r.costAxis === "usd" ? `$${paretoRenderNum(l?.medianCostUsd).toFixed(4)}/task` : `${Math.round(paretoRenderNum(l?.medianTokens)).toLocaleString()} tok/task`;
  const lines = [
    `Pareto frontier (pass@1 vs median ${r.costAxis === "usd" ? "cost" : "tokens"}; ★ = Pareto-optimal):`,
    ...legs.slice(0, PARETO_RENDER_ROWS_MAX).map(
      (l: any) => `  ${l?.paretoOptimal ? "★" : " "} ${id(l?.model, "leg model")} · ${id(l?.profileId, "leg profile")} — pass@1 ${(paretoRenderNum(l?.passAt1) * 100).toFixed(1)}% · ${cost(l)} · ${id(l?.runs, "leg runs")} runs`,
    ),
  ];
  if (legs.length > PARETO_RENDER_ROWS_MAX) lines.push(`  ${legs.length - PARETO_RENDER_ROWS_MAX} more leg(s) omitted in render (${PARETO_RENDER_ROWS_MAX}-row cap)`);
  if (r.cheapestGoodEnough) {
    lines.push(`Cheapest good-enough (within ${(paretoRenderNum(r.tolerance) * 100).toFixed(0)} pts of best ${(paretoRenderNum(r.bestPassAt1) * 100).toFixed(1)}%): ${id(r.cheapestGoodEnough, "cheapest good-enough leg")}`);
  }
  return lines.join("\n");
}
