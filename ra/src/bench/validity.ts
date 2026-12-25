// Bench evidence validity (P10.2, director order 2026-12-16; source:
// docs/muse/HARNESS-REGRESSION-P0.md item 3 + promotion gate item 7).
//
// One judge for every place a bench number can earn something:
// - the regression gate (harness/iterate.ts evaluateGate) — the old
//   zero-token PASS path: a provider-dead Dec-5 baseline at 0% made
//   any later score an "improvement" and the gate mechanically
//   passed (benchmarks/RESULTS.md, qwen4 TB/Pro void PASSes);
// - tuned labelling (bench/status.ts evaluateTransition) — a leg
//   with 5/6 provider-error rows and one clean pass used to tune;
// - the generic-default selector (harness/selector.ts judgeEvidence)
//   — P10.1 checked median tokens + judgeable clean rate only, not
//   provider-degraded share or clean-rate denominators (its named
//   residual);
// - delta report + capability registry bestPassAt1.
//
// Law: an invalid, zero-token, zero-call, provider-dead, degraded,
// or non-live leg can never earn tuned/promotion/selection, even if
// the score increased. Incomplete or internally inconsistent rows
// are rejected; impossible usage is marked unknown (outcome retained,
// never counted as valid evidence); only an independent verifier can
// pass a row; raw rows are the source of truth over summaries.
//
// Structural types only — no imports from bench/run.ts, so every
// consumer can use this without an import cycle.

import { isInfraFailureClass } from "../harness/failures.ts";

/**
 * PROVISIONAL (director may retune): a leg whose infra rows
 * (provider-error + check-unavailable) exceed this share of its rows
 * is provider-degraded and cannot promote. Historical separation:
 * scoreable iteration-2 cells ran 15–18% excluded; degraded/void
 * cells ran 60–81%.
 */
export const MAX_PROVIDER_DEGRADED_SHARE = 0.25;

/**
 * PROVISIONAL: per-row token total above this is impossible usage
 * (the Dec-11 ~60M-token provider accounting artifact class; a
 * 24-step cell on a 262k window cannot honestly reach 10M). Such
 * usage is marked unknown — the row outcome is retained, the number
 * never feeds a median or a gate.
 */
export const MAX_PLAUSIBLE_ROW_TOKENS = 10_000_000;

/**
 * W1-m entry bounds (PROVISIONAL, 2026-12-25): hostile shapes
 * raw-threw (null leg/row, throwing getters, perTask null) or
 * masked a degraded leg as valid (NaN/negative infra counts,
 * Infinity totalRows diluting 9999 infra rows to a 0% share,
 * NaN/over-claimed cleanTasks, inflated totalRows vs
 * tasks×runsPerTask). Counts are now non-negative integers within
 * these caps, unreadable fields judge as absent/invalid, reason
 * text never echoes unbounded/control-bearing input, and valid
 * legs/rows judge byte-identically to before.
 */
export const VALIDITY_LEG_ROWS_MAX = 1_000_000;
export const VALIDITY_PER_TASK_SCAN_MAX = 8_192;
export const VALIDITY_REASONS_PER_TASK_MAX = 8;
export const VALIDITY_LABEL_MAX_CHARS = 128;
export const VALIDITY_ROW_WALL_MS_MAX = 86_400_000;
export const VALIDITY_ROW_COST_USD_MAX = 1_000_000;

const UNREADABLE = Symbol("unreadable");
type Read = unknown;

/** Read one field without letting a hostile getter throw. */
function readField(obj: unknown, key: string): Read {
  if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return UNREADABLE;
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return UNREADABLE;
  }
}

/** Bounded, control-stripped rendering for reason text. Numbers and
 * short clean strings render exactly as String(v) did before;
 * objects are never coerced (no toString ESC smuggling). */
function fmt(v: Read): string {
  if (v === UNREADABLE) return "(unreadable)";
  if (typeof v === "number" || typeof v === "boolean" || v === null || v === undefined) return String(v);
  if (typeof v === "string") {
    const clean = v.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
    return clean.length > 64 ? `${clean.slice(0, 64)}…` : clean;
  }
  return `(${typeof v})`;
}

function boundLabel(label: unknown): string {
  if (typeof label !== "string") return "leg";
  const clean = label.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, VALIDITY_LABEL_MAX_CHARS);
  return clean || "leg";
}

/** Integer count in [min, VALIDITY_LEG_ROWS_MAX], else null. */
function countOk(v: Read, min: number): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= VALIDITY_LEG_ROWS_MAX ? v : null;
}

export interface LegFacts {
  /** Live lane flag; anything but true is recorded/non-live. */
  live?: boolean;
  passAt1?: number;
  cleanPassAt1?: number | null;
  medianTokens?: number;
  providerErrors?: number;
  checkUnavailable?: number;
  /** Total rows in the leg (tasks × runsPerTask when not given). */
  totalRows?: number;
  tasks?: number;
  runsPerTask?: number;
  /** Tasks with at least one judgeable (non-infra) row. */
  cleanTasks?: number;
  perTask?: Record<string, { n: number; c: number }>;
}

export interface LegVerdict {
  valid: boolean;
  /** Every reason the leg is invalid (empty when valid). */
  reasons: string[];
  /** Infra share of rows, null when the denominator is unknown. */
  infraShare: number | null;
}

function rateOk(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
}

/**
 * Judge one bench leg (profile or generic/baseline) as promotion
 * evidence. Pure and total: hostile shapes yield reasons, never a
 * throw and never a silent pass.
 */
export function judgeLeg(facts: LegFacts, label = "leg"): LegVerdict {
  const reasons: string[] = [];
  const lbl = boundLabel(label);
  const live = readField(facts, "live");
  const passAt1 = readField(facts, "passAt1");
  const cleanPassAt1 = readField(facts, "cleanPassAt1");
  const median = readField(facts, "medianTokens");
  if (live !== true) reasons.push(`${lbl} is non-live (recorded lanes never promote)`);
  if (!rateOk(passAt1)) reasons.push(`${lbl} pass@1 ${fmt(passAt1)} is not a finite rate in [0,1]`);
  if (cleanPassAt1 === null || cleanPassAt1 === undefined) {
    reasons.push(`${lbl} has no judgeable clean rows (provider-dead / verifier-unavailable leg)`);
  } else if (!rateOk(cleanPassAt1)) {
    reasons.push(`${lbl} clean pass@1 ${fmt(cleanPassAt1)} is not a finite rate in [0,1]`);
  }
  if (typeof median !== "number" || !Number.isFinite(median) || median <= 0) {
    reasons.push(`${lbl} median tokens ${fmt(median)} — zero-token/zero-call leg never ran, can never prove anything`);
  } else if (median > MAX_PLAUSIBLE_ROW_TOKENS) {
    reasons.push(`${lbl} median tokens ${median} exceeds plausible maximum ${MAX_PLAUSIBLE_ROW_TOKENS} — usage unknown, not evidence`);
  }
  // Count fields: present-but-impossible counts (NaN, negative,
  // fractional, string, Infinity, over-cap) are invalid evidence,
  // never silently zeroed or diluted into a passing share.
  const countField = (key: string, min: number): number | null | undefined => {
    const v = readField(facts, key);
    if (v === undefined) return undefined;
    const n = countOk(v, min);
    if (n === null) reasons.push(`${lbl} ${key} ${fmt(v)} is not an integer count in [${min},${VALIDITY_LEG_ROWS_MAX}] — impossible count, not evidence`);
    return n;
  };
  const providerErrors = countField("providerErrors", 0);
  const checkUnavailable = countField("checkUnavailable", 0);
  const totalRowsField = countField("totalRows", 1);
  const tasks = countField("tasks", 1);
  const runsPerTask = countField("runsPerTask", 1);
  const cleanTasks = countField("cleanTasks", 0);
  const infraKnown = providerErrors !== null && checkUnavailable !== null;
  const infra = infraKnown ? (providerErrors ?? 0) + (checkUnavailable ?? 0) : null;
  let totalRows: number | undefined;
  if (totalRowsField !== undefined) {
    totalRows = totalRowsField ?? undefined;
    if (totalRows !== undefined && tasks != null && runsPerTask != null && totalRows !== tasks * runsPerTask) {
      reasons.push(`${lbl} totalRows ${totalRows} does not equal tasks×runsPerTask ${tasks}×${runsPerTask} — inflated denominators cannot dilute infra share`);
    }
  } else if (tasks != null && runsPerTask != null) {
    const product = tasks * runsPerTask;
    if (product <= VALIDITY_LEG_ROWS_MAX) totalRows = product;
    else reasons.push(`${lbl} tasks×runsPerTask ${tasks}×${runsPerTask} exceeds plausible maximum ${VALIDITY_LEG_ROWS_MAX} rows`);
  }
  let infraShare: number | null = null;
  if (totalRows === undefined) {
    if (totalRowsField === undefined && tasks === undefined && runsPerTask === undefined) {
      reasons.push(`${lbl} row count unknown — completeness cannot be verified`);
    } else if (totalRowsField === undefined && (tasks === undefined || runsPerTask === undefined)) {
      reasons.push(`${lbl} row count unknown — completeness cannot be verified`);
    }
    // else: the impossible-count reason above already names it.
  } else if (infra === null) {
    reasons.push(`${lbl} infra row count unreadable/impossible — provider-degraded share cannot be verified`);
  } else {
    infraShare = infra / totalRows;
    if (infra >= totalRows) {
      reasons.push(`${lbl} is provider-dead: all ${totalRows} rows are infra errors`);
    } else if (infraShare > MAX_PROVIDER_DEGRADED_SHARE) {
      reasons.push(
        `${lbl} is provider-degraded: ${infra}/${totalRows} infra rows (${(infraShare * 100).toFixed(1)}% > ${(MAX_PROVIDER_DEGRADED_SHARE * 100).toFixed(0)}% cap) — degraded cells cannot promote, rerun both arms`,
      );
    }
  }
  // Clean-rate denominator: a clean pass@1 over fewer tasks than the
  // leg attempted is not comparable to a full-coverage leg (the
  // P10.1 residual). Unknown clean coverage with infra rows present
  // is unverifiable, therefore invalid; with zero infra rows the
  // denominator is trivially complete.
  if (tasks != null) {
    if (cleanTasks != null) {
      if (cleanTasks < tasks) {
        reasons.push(
          `${lbl} clean-rate denominator incomplete: judgeable rows on ${cleanTasks}/${tasks} tasks — clean rates are not comparable`,
        );
      } else if (cleanTasks > tasks) {
        reasons.push(`${lbl} cleanTasks ${cleanTasks} exceeds tasks ${tasks} — impossible coverage, not evidence`);
      }
    } else if (cleanTasks === undefined && infra !== null && infra > 0) {
      reasons.push(`${lbl} clean-task coverage unrecorded with ${infra} infra row(s) — clean-rate denominator unverifiable`);
    }
  } else if (cleanTasks != null && tasks === undefined && infra !== null && infra > 0) {
    // cleanTasks without a task count cannot prove coverage either;
    // only flagged when infra rows make the denominator matter.
    reasons.push(`${lbl} cleanTasks ${cleanTasks} recorded without a task count — clean-rate denominator unverifiable`);
  }
  // Internal consistency: the summary's pass@1 must recompute from
  // its own per-task counts. A claimed rate the counts do not
  // support is a fake pass, whatever the headline says.
  const perTask = readField(facts, "perTask");
  if (perTask !== undefined) {
    if (!perTask || typeof perTask !== "object" || Array.isArray(perTask)) {
      reasons.push(`${lbl} per-task counts are not a task map — incomplete rows`);
    } else {
      let keys: string[] = [];
      try {
        keys = Object.keys(perTask);
      } catch {
        reasons.push(`${lbl} per-task counts are unreadable — incomplete rows`);
      }
      if (keys.length > VALIDITY_PER_TASK_SCAN_MAX) {
        reasons.push(`${lbl} per-task counts cover ${keys.length} tasks, over the ${VALIDITY_PER_TASK_SCAN_MAX} scan cap — not verified, not evidence`);
      } else if (!keys.length) {
        if (!reasons.some((r) => r.includes("per-task counts are unreadable"))) {
          reasons.push(`${lbl} per-task counts are empty — incomplete rows`);
        }
      } else {
        let malformed = 0;
        let sum = 0;
        for (const taskId of keys) {
          const t = readField(perTask, taskId);
          const n = readField(t, "n");
          const c = readField(t, "c");
          if (!t || typeof t !== "object" || countOk(n, 1) === null || countOk(c, 0) === null || (c as number) > (n as number)) {
            malformed++;
            if (malformed <= VALIDITY_REASONS_PER_TASK_MAX) {
              reasons.push(`${lbl} per-task count for '${fmt(taskId)}' is impossible (n=${fmt(n)}, c=${fmt(c)})`);
            }
          } else {
            sum += (c as number) / (n as number);
          }
        }
        if (malformed > VALIDITY_REASONS_PER_TASK_MAX) {
          reasons.push(`${lbl} per-task counts: ${malformed - VALIDITY_REASONS_PER_TASK_MAX} more impossible counts omitted`);
        }
        if (!malformed && rateOk(passAt1)) {
          const recomputed = sum / keys.length;
          if (Math.abs(recomputed - passAt1) > 0.0005) {
            reasons.push(
              `${lbl} pass@1 ${(passAt1 * 100).toFixed(1)}% does not recompute from per-task counts (${(recomputed * 100).toFixed(1)}%) — summary is not evidence, raw rows are`,
            );
          }
        }
        if (tasks != null && keys.length !== tasks) {
          reasons.push(`${lbl} per-task counts cover ${keys.length} tasks, leg claims ${tasks} — incomplete rows`);
        }
      }
    }
  }
  return { valid: reasons.length === 0, reasons, infraShare };
}

export interface RowFacts {
  pass?: boolean;
  live?: boolean;
  tokensIn?: number;
  tokensOut?: number;
  wallMs?: number;
  costUsd?: number;
  verifyError?: string;
  failureClass?: string;
  /** Independent verifier verdict stamped by the runner (P10.2).
   * Absent = legacy row written before the stamp existed. */
  verifierStatus?: string;
  /** Task timeout the cell ran under (P10.2 stamp). */
  timeoutMs?: number;
}

export interface RowVerdict {
  /** Row may count as evidence (outcome judgeable). */
  valid: boolean;
  /** Token usage is plausible and may feed medians/cost claims. */
  usageKnown: boolean;
  reasons: string[];
}

/**
 * Judge one raw bench row. A pass only an independent verifier can
 * grant: a claimed pass carrying a verifier error, a failure class,
 * or a non-pass verifier stamp is a fake pass and never counts.
 * Impossible usage marks usage unknown but retains the outcome.
 */
export function judgeRow(row: RowFacts): RowVerdict {
  const reasons: string[] = [];
  const pass = readField(row, "pass");
  const live = readField(row, "live");
  const tokensIn = readField(row, "tokensIn");
  const tokensOut = readField(row, "tokensOut");
  const wallMs = readField(row, "wallMs");
  const costUsd = readField(row, "costUsd");
  const verifyError = readField(row, "verifyError");
  const failureClass = readField(row, "failureClass");
  const verifierStatus = readField(row, "verifierStatus");
  const timeoutMs = readField(row, "timeoutMs");
  if (pass !== undefined && typeof pass !== "boolean") {
    reasons.push(`pass ${fmt(pass)} is not a boolean — impossible row shape`);
  }
  if (live !== undefined && typeof live !== "boolean") {
    reasons.push(`live ${fmt(live)} is not a boolean — impossible row shape`);
  }
  let tokensKnown = true;
  if (
    typeof tokensIn !== "number" || typeof tokensOut !== "number" ||
    !Number.isInteger(tokensIn) || !Number.isInteger(tokensOut) ||
    tokensIn < 0 || tokensOut < 0
  ) {
    tokensKnown = false;
    reasons.push(`token usage ${fmt(tokensIn)}/${fmt(tokensOut)} is impossible — marked unknown`);
  } else if (tokensIn + tokensOut > MAX_PLAUSIBLE_ROW_TOKENS) {
    tokensKnown = false;
    reasons.push(`token usage ${tokensIn + tokensOut} exceeds plausible maximum ${MAX_PLAUSIBLE_ROW_TOKENS} — marked unknown, outcome retained`);
  }
  let costKnown = true;
  if (costUsd !== undefined && (typeof costUsd !== "number" || !Number.isFinite(costUsd) || costUsd < 0 || costUsd > VALIDITY_ROW_COST_USD_MAX)) {
    costKnown = false;
    reasons.push(`costUsd ${fmt(costUsd)} is impossible — marked unknown`);
  }
  const usageKnown = tokensKnown && costKnown;
  if (wallMs !== undefined && (typeof wallMs !== "number" || !Number.isFinite(wallMs) || wallMs < 0 || wallMs > VALIDITY_ROW_WALL_MS_MAX)) {
    reasons.push(`wallMs ${fmt(wallMs)} is impossible`);
  }
  if (timeoutMs !== undefined && !(typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= VALIDITY_ROW_WALL_MS_MAX)) {
    reasons.push(`timeoutMs ${fmt(timeoutMs)} omitted/invalid — cell ran without a declared deadline`);
  }
  if (pass === true) {
    if (verifyError) reasons.push("claimed pass carries a verifier error — fake pass, only the verifier can pass");
    if (failureClass) reasons.push(`claimed pass carries failure class '${fmt(failureClass)}' — fake pass`);
    if (verifierStatus !== undefined && verifierStatus !== "pass") {
      reasons.push(`claimed pass but verifier status is '${fmt(verifierStatus)}' — missing/failed verifier can never pass`);
    }
    if (live === true && tokensKnown && tokensIn === 0 && tokensOut === 0) {
      reasons.push("live pass with zero tokens — zero-call pass is impossible, provider never answered");
    }
  }
  if (verifierStatus === "missing") {
    reasons.push("verifier missing — row was never judged");
  }
  const outcomeReasons = reasons.filter((r) => !r.includes("marked unknown"));
  return { valid: outcomeReasons.length === 0, usageKnown, reasons };
}

/** True when a row's pass claim survives judgeRow (fake passes never count). */
export function rowPassCounts(row: RowFacts): boolean {
  return readField(row, "pass") === true && judgeRow(row).valid;
}

export { isInfraFailureClass };
