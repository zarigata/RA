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

const KNEE_LEVEL_SET = new Set<string>(KNEE_LEVELS);
/** W1-m bounds (PROVISIONAL): hostile shapes reject by name. */
const MAX_PROFILES = 10_000;
const MAX_POINTS = 64;
const MAX_FIXTURES = 100_000;
const MAX_ID_CHARS = 128;
const MAX_SOURCE_CHARS = 512;

export function isKneeLevel(v: unknown): v is ReasoningLevel {
  // Set membership, never `in`: "toString"/"__proto__" are not levels.
  return typeof v === "string" && KNEE_LEVEL_SET.has(v);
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
  if (!Array.isArray(profiles)) return { rows, rejected: ["profiles input is not a list"] };
  for (const p of profiles.slice(0, MAX_PROFILES)) {
    if (!p || typeof p !== "object") { rejected.push("profile entry is not an object, dropped"); continue; }
    let knee: HarnessProfile["effortKnee"], pid: unknown;
    try { knee = p.effortKnee; pid = p.id; }
    catch { rejected.push("profile entry unreadable, dropped"); continue; }
    if (knee !== undefined && (typeof pid !== "string" || !pid || pid.length > MAX_ID_CHARS)) {
      rejected.push("profile without a valid id dropped");
      continue;
    }
    const id = pid as string;
    if (knee === undefined) continue;
    let kneeLevel: unknown, kneeEvidence: unknown, kneeSource: unknown, kneePoints: unknown;
    try {
      kneeLevel = (knee as { level?: unknown } | null)?.level;
      kneeEvidence = (knee as { evidence?: unknown } | null)?.evidence;
      kneeSource = (knee as { source?: unknown } | null)?.source;
      kneePoints = (knee as { points?: unknown } | null)?.points;
    } catch { rejected.push(`${id}: effortKnee unreadable, dropped`); continue; }
    if (!knee || typeof knee !== "object" || !isKneeLevel(kneeLevel)) {
      rejected.push(`${id}: effortKnee.level is not a reasoning level`);
      continue;
    }
    if (!["vendor", "recorded", "live"].includes(kneeEvidence as string)) {
      rejected.push(`${id}: effortKnee.evidence must be vendor|recorded|live`);
      continue;
    }
    if (typeof kneeSource !== "string" || !kneeSource.trim()) {
      rejected.push(`${id}: effortKnee.source must name the sweep provenance`);
      continue;
    }
    const points: EffortKneeRow["points"] = [];
    const seen = new Set<string>();
    for (const ptRaw of Array.isArray(kneePoints) ? kneePoints.slice(0, MAX_POINTS) : []) {
      let pt: { level?: unknown; passRate?: unknown; usdPerTask?: unknown } | null;
      try {
        pt = ptRaw && typeof ptRaw === "object"
          ? { level: ptRaw.level, passRate: ptRaw.passRate, usdPerTask: ptRaw.usdPerTask } : null;
      } catch { pt = null; }
      if (!pt || !isKneeLevel(pt.level)) {
        rejected.push(`${id}: knee point with unknown level dropped`);
        continue;
      }
      if (seen.has(pt.level as string)) {
        rejected.push(`${id}: duplicate knee point ${pt.level} dropped`);
        continue;
      }
      seen.add(pt.level as string);
      const row: EffortKneeRow["points"][number] = { level: pt.level as ReasoningLevel };
      if (pt.passRate !== undefined) {
        if (validRate(pt.passRate)) row.passRate = pt.passRate;
        else rejected.push(`${id}: knee point ${pt.level} passRate out of range, dropped`);
      }
      if (pt.usdPerTask !== undefined) {
        if (validUsd(pt.usdPerTask)) row.usdPerTask = pt.usdPerTask;
        else rejected.push(`${id}: knee point ${pt.level} usdPerTask invalid, dropped`);
      }
      points.push(row);
    }
    points.sort((a, b) => LEVEL_RANK[a.level]! - LEVEL_RANK[b.level]!);
    const atKnee = points.find((pt) => pt.level === kneeLevel)?.usdPerTask ?? null;
    const priced = points.filter((pt) => pt.usdPerTask !== undefined);
    const atTop = priced.length ? priced[priced.length - 1]!.usdPerTask! : null;
    rows.push({
      profileId: id,
      kneeLevel: kneeLevel as ReasoningLevel,
      evidence: kneeEvidence as EffortKneeEvidence,
      source: (kneeSource as string).slice(0, MAX_SOURCE_CHARS),
      points,
      usdPerTaskAtKnee: atKnee,
      usdPerTaskAtTop: atTop,
      savingVsTopFrac: atKnee !== null && atTop !== null && atTop > 0 ? (atTop - atKnee) / atTop : null,
      routingActive: kneeEvidence !== "vendor",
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
  if (!Array.isArray(fixtures)) rejected.push("fixtures input is not a list");
  for (const f of Array.isArray(fixtures) ? fixtures.slice(0, MAX_FIXTURES) : []) {
    let taskId: unknown;
    try { taskId = (f as KneeRoutingFixture | null)?.taskId; } catch { taskId = undefined; }
    if (!f || typeof f !== "object" || typeof taskId !== "string" || !taskId.trim() || taskId.length > MAX_ID_CHARS) {
      rejected.push("fixture without a taskId rejected");
      continue;
    }
    if (seen.has(taskId)) {
      rejected.push(`${taskId}: duplicate fixture rejected`);
      continue;
    }
    const readArm = (arm: unknown): { pass: boolean; usd: number } | null => {
      try {
        if (!arm || typeof arm !== "object") return null;
        const pass = (arm as { pass?: unknown }).pass;
        const usd = (arm as { usd?: unknown }).usd;
        return typeof pass === "boolean" && validUsd(usd) ? { pass, usd } : null;
      } catch { return null; }
    };
    let maxArm: { pass: boolean; usd: number } | null, kneeArm: { pass: boolean; usd: number } | null;
    try { maxArm = readArm(f.maxEffort); kneeArm = readArm(f.kneeEffort); }
    catch { maxArm = null; kneeArm = null; }
    if (!maxArm || !kneeArm) {
      rejected.push(`${taskId}: arm with non-boolean pass or invalid usd rejected`);
      continue;
    }
    seen.add(taskId);
    tasks++;
    if (maxArm.pass) maxPass++;
    if (kneeArm.pass) kneePass++;
    if (maxArm.pass && !kneeArm.pass) regressions++;
    if (!maxArm.pass && kneeArm.pass) gains++;
    maxUsd += maxArm.usd;
    kneeUsd += kneeArm.usd;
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
  let usdRaw: unknown, levelRaw: unknown, evidenceRaw: unknown, activeRaw: unknown;
  try {
    usdRaw = row?.usdPerTaskAtKnee; levelRaw = row?.kneeLevel;
    evidenceRaw = row?.evidence; activeRaw = row?.routingActive;
  } catch { usdRaw = undefined; }
  const level = isKneeLevel(levelRaw) ? levelRaw : "unknown";
  const evidence = evidenceRaw === "vendor" || evidenceRaw === "recorded" || evidenceRaw === "live"
    ? evidenceRaw : "unknown";
  const usd = validUsd(usdRaw) ? `$${usdRaw.toFixed(2)}/task at knee ${level}` : `knee ${level} ($/task not recorded)`;
  return `${usd} (${evidence}${activeRaw === true ? "" : ", not routing — awaiting RA bench"})`;
}
