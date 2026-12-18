// src/effort-knee.ts — effort-aware routing + $/task table
// (ROADMAP 628, 2026-12-13 meta-watch).
//
// The Astra vendor sweep (low 49.7%/$0.68, medium 62.4%/$1.31, max
// 67.3%/$4.40 per TB 4.1 task — vendor numbers) shows effort is a
// routing axis with a knee, not max-by-default: past the knee,
// $/task roughly triples for a few pass points; below it, quality
// regresses. RA's shape:
//
//  (a) Per-profile knees live on the harness profile
//      (matrix.ts EffortKnee) ONLY where sweep evidence exists.
//      Vendor knees are labelled vendor and never move routing
//      until an RA bench reproduces them; recorded/live knees cap
//      volume-role default effort in wiring.ts effortFor, never
//      lowering leverage (safety/review-class) lanes, never
//      overriding explicit user --effort, and always under the
//      org effort ceiling.
//  (b) effortKneeTable — the $/task table: one row per profile
//      carrying a knee, sweep points sorted by effort rank, knee
//      $/task and saving vs the highest recorded point, every row
//      carrying its evidence tier + source label. Hostile rows
//      (NaN/negative/huge costs, unknown levels, duplicate points)
//      are dropped BY NAME in `rejected`, never coerced — a
//      $/task figure with no provenance is worse than none.
//  (c) compareKneeRouting — the recorded-lane proof: fixture rows
//      replay max-effort vs knee-effort outcomes (pass + USD per
//      task) and report pass@1 and $/task for both arms plus the
//      regression count (tasks max passed and knee failed). This
//      is fixture arithmetic over recorded data, labelled recorded
//      wherever surfaced — it proves the accounting identity, not
//      live quality. No model is called from this module.

import type { EffortKneeEvidence, HarnessProfile, ReasoningLevel } from "./harness/matrix.ts";

const LEVEL_RANK: Record<string, number> = { none: 0, low: 1, medium: 2, high: 3, max: 4 };
export const KNEE_LEVELS: readonly ReasoningLevel[] = ["none", "low", "medium", "high", "max"];
/** A $/task above this is a data error, not a price (PROVISIONAL). */
export const MAX_USD_PER_TASK = 1_000_000;

export function isKneeLevel(v: unknown): v is ReasoningLevel {
  return typeof v === "string" && v in LEVEL_RANK;
}
function validUsd(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= MAX_USD_PER_TASK;
}
function validRate(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
}

export interface EffortKneeRow {
  profileId: string;
  kneeLevel: ReasoningLevel;
  evidence: EffortKneeEvidence;
  source: string;
  /** Sweep points sorted by effort rank, hostile points dropped. */
  points: Array<{ level: ReasoningLevel; passRate?: number; usdPerTask?: number }>;
  /** $/task at the knee, when the sweep recorded it. */
  usdPerTaskAtKnee: number | null;
  /** Highest-effort point with a $/task (the max-effort arm). */
  usdPerTaskAtTop: number | null;
  /** (top - knee) / top, when both are known and top > 0. */
  savingVsTopFrac: number | null;
  /** True when this knee may cap routing (recorded/live evidence). */
  routingActive: boolean;
}

export interface EffortKneeTable {
  rows: EffortKneeRow[];
  /** Profiles/points refused, each named with its reason. */
  rejected: string[];
}

/** Build the $/task table from profiles carrying effort knees. */
export function effortKneeTable(profiles: readonly HarnessProfile[]): EffortKneeTable {
  const rows: EffortKneeRow[] = [];
  const rejected: string[] = [];
  for (const p of profiles) {
    const knee = p.effortKnee;
    if (knee === undefined) continue;
    if (!knee || typeof knee !== "object" || !isKneeLevel(knee.level)) {
      rejected.push(`${p.id}: effortKnee.level is not a reasoning level`);
      continue;
    }
    if (!["vendor", "recorded", "live"].includes(knee.evidence)) {
      rejected.push(`${p.id}: effortKnee.evidence must be vendor|recorded|live`);
      continue;
    }
    if (typeof knee.source !== "string" || !knee.source.trim()) {
      rejected.push(`${p.id}: effortKnee.source must name the sweep provenance`);
      continue;
    }
    const points: EffortKneeRow["points"] = [];
    const seen = new Set<string>();
    for (const pt of Array.isArray(knee.points) ? knee.points : []) {
      if (!pt || typeof pt !== "object" || !isKneeLevel(pt.level)) {
        rejected.push(`${p.id}: knee point with unknown level dropped`);
        continue;
      }
      if (seen.has(pt.level)) {
        rejected.push(`${p.id}: duplicate knee point ${pt.level} dropped`);
        continue;
      }
      seen.add(pt.level);
      const row: EffortKneeRow["points"][number] = { level: pt.level };
      if (pt.passRate !== undefined) {
        if (validRate(pt.passRate)) row.passRate = pt.passRate;
        else rejected.push(`${p.id}: knee point ${pt.level} passRate out of range, dropped`);
      }
      if (pt.usdPerTask !== undefined) {
        if (validUsd(pt.usdPerTask)) row.usdPerTask = pt.usdPerTask;
        else rejected.push(`${p.id}: knee point ${pt.level} usdPerTask invalid, dropped`);
      }
      points.push(row);
    }
    points.sort((a, b) => LEVEL_RANK[a.level]! - LEVEL_RANK[b.level]!);
    const atKnee = points.find((pt) => pt.level === knee.level)?.usdPerTask ?? null;
    const priced = points.filter((pt) => pt.usdPerTask !== undefined);
    const atTop = priced.length ? priced[priced.length - 1]!.usdPerTask! : null;
    rows.push({
      profileId: p.id,
      kneeLevel: knee.level,
      evidence: knee.evidence,
      source: knee.source,
      points,
      usdPerTaskAtKnee: atKnee,
      usdPerTaskAtTop: atTop,
      savingVsTopFrac: atKnee !== null && atTop !== null && atTop > 0 ? (atTop - atKnee) / atTop : null,
      routingActive: knee.evidence !== "vendor",
    });
  }
  rows.sort((a, b) => a.profileId.localeCompare(b.profileId));
  return { rows, rejected };
}

/** One recorded fixture task replayed under both effort arms. */
export interface KneeRoutingFixture {
  taskId: string;
  maxEffort: { pass: boolean; usd: number };
  kneeEffort: { pass: boolean; usd: number };
}

export interface KneeRoutingComparison {
  /** Always "recorded" — fixture arithmetic, never live quality. */
  evidence: "recorded";
  tasks: number;
  maxPassAt1: number;
  kneePassAt1: number;
  /** Tasks max passed and knee failed — the regression count. */
  regressions: number;
  /** Tasks knee passed and max failed. */
  gains: number;
  maxUsdPerTask: number;
  kneeUsdPerTask: number;
  /** (max - knee) / max $/task; null when max arm cost 0. */
  savingFrac: number | null;
  /** Fixture rows refused, each named with its reason. */
  rejected: string[];
}

/**
 * Recorded-lane proof for ROADMAP 628: knee-effort routing vs
 * max-effort on a fixture set. Hostile rows (NaN/negative/huge USD,
 * non-boolean pass, duplicate task ids) are rejected by name and
 * excluded from both arms — never coerced, never silently counted.
 */
export function compareKneeRouting(fixtures: readonly KneeRoutingFixture[]): KneeRoutingComparison {
  const rejected: string[] = [];
  const seen = new Set<string>();
  let tasks = 0, maxPass = 0, kneePass = 0, regressions = 0, gains = 0;
  let maxUsd = 0, kneeUsd = 0;
  for (const f of fixtures) {
    if (!f || typeof f !== "object" || typeof f.taskId !== "string" || !f.taskId.trim()) {
      rejected.push("fixture without a taskId rejected");
      continue;
    }
    if (seen.has(f.taskId)) {
      rejected.push(`${f.taskId}: duplicate fixture rejected`);
      continue;
    }
    const bad = (arm: unknown): boolean =>
      !arm || typeof arm !== "object" ||
      typeof (arm as { pass?: unknown }).pass !== "boolean" ||
      !validUsd((arm as { usd?: unknown }).usd);
    if (bad(f.maxEffort) || bad(f.kneeEffort)) {
      rejected.push(`${f.taskId}: arm with non-boolean pass or invalid usd rejected`);
      continue;
    }
    seen.add(f.taskId);
    tasks++;
    if (f.maxEffort.pass) maxPass++;
    if (f.kneeEffort.pass) kneePass++;
    if (f.maxEffort.pass && !f.kneeEffort.pass) regressions++;
    if (!f.maxEffort.pass && f.kneeEffort.pass) gains++;
    maxUsd += f.maxEffort.usd;
    kneeUsd += f.kneeEffort.usd;
  }
  const maxPer = tasks ? maxUsd / tasks : 0;
  const kneePer = tasks ? kneeUsd / tasks : 0;
  return {
    evidence: "recorded",
    tasks,
    maxPassAt1: tasks ? maxPass / tasks : 0,
    kneePassAt1: tasks ? kneePass / tasks : 0,
    regressions,
    gains,
    maxUsdPerTask: maxPer,
    kneeUsdPerTask: kneePer,
    savingFrac: maxPer > 0 ? (maxPer - kneePer) / maxPer : null,
    rejected,
  };
}

/** "$1.31/task at knee medium (vendor)" — label always rides along. */
export function kneeLabel(row: EffortKneeRow): string {
  const usd = row.usdPerTaskAtKnee !== null ? `$${row.usdPerTaskAtKnee.toFixed(2)}/task at knee ${row.kneeLevel}` : `knee ${row.kneeLevel} ($/task not recorded)`;
  return `${usd} (${row.evidence}${row.routingActive ? "" : ", not routing — awaiting RA bench"})`;
}
