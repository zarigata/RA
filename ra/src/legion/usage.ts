// Subagent usage accounting (ROADMAP 509, Pi `appendUsage()` pattern).
//
// A subagent's session messages carry only its own chats. Spend that
// happens *below* it — nested subagents, side calls, retries the
// transcript never shows — is invisible unless the subagent reports it
// out of band. This module is that channel: a runner returns its base
// (session-message) usage plus `appendedUsage` reports for everything
// the messages don't carry, and the lead reconciles both into the run
// total exactly once.
//
// Reconciliation rules (no invisible spend, no double count):
//   - every report carries an id; a repeated id is a duplicate report
//     of the same spend and is ignored (counted, never re-added) —
//     ids are run-unique: the lead passes one shared registry across
//     tasks, so the same id reported by two tasks counts once;
//   - a report marked `inSession` (or whose id is the task itself) is
//     already inside the base usage and is skipped, not re-added;
//   - hostile numbers never poison totals: NaN/Infinity/negative
//     token counts read as 0, fractional counts ceil (never under-
//     count spend), absurd counts cap at Number.MAX_SAFE_INTEGER so
//     sums stay exact integers; invalid cost reads as absent so the
//     caller can fall back to the price table.

export interface UsageReport {
  /** Stable id of the spend being reported (dedupe key). */
  id: string;
  tokensIn: number;
  tokensOut: number;
  /** Absent/invalid → caller prices the tokens from the table. */
  costUsd?: number;
  /** True when this spend is already inside the base session usage. */
  inSession?: boolean;
  /** Free-form origin label (e.g. "nested-subagent", "retry"). */
  source?: string;
}

export interface SanitisedUsage {
  tokensIn: number;
  tokensOut: number;
  /** Undefined when absent or invalid (NaN/Infinity/negative). */
  costUsd?: number;
}

export interface ReconciledUsage {
  /** Base + appended: the number run totals, budgets and ledgers use. */
  tokensIn: number;
  tokensOut: number;
  /** Present only when base or an appended report carried a valid cost. */
  costUsd?: number;
  /** The appended portion alone (what session messages didn't carry). */
  appendedTokensIn: number;
  appendedTokensOut: number;
  appendedCostUsd?: number;
  /** Reports actually added / skipped as duplicate-or-in-session. */
  reportsAppended: number;
  reportsIgnored: number;
}

function sanitiseTokens(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(Math.ceil(value), Number.MAX_SAFE_INTEGER);
}

/** Per-figure cost cap: absurd costs read as absent (price-table
 * fallback) so sums can never overflow to Infinity. */
export const USAGE_COST_MAX_USD = 1_000_000_000;
/** Report-count cap per reconcile: excess reports count as ignored. */
export const USAGE_REPORTS_MAX = 100_000;
/** Report-id cap (PROVISIONAL): oversize/control-char ids are ignored
 *  and never retained in the run-wide dedupe registry. */
export const USAGE_REPORT_ID_CHARS_MAX = 512;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** Guarded one-read field access: a throwing getter/proxy reads as
 *  `fallback`, never propagates (messages could carry secrets). */
function readField(obj: unknown, key: string, fallback: unknown): unknown {
  try {
    if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return fallback;
    return (obj as Record<string, unknown>)[key];
  } catch {
    return fallback;
  }
}

/** Bounded control-free id, or undefined for junk/oversize shapes. */
function saneReportId(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length > USAGE_REPORT_ID_CHARS_MAX + 64) return undefined;
  const id = raw.trim();
  if (!id || id.length > USAGE_REPORT_ID_CHARS_MAX || CONTROL_CHARS.test(id)) return undefined;
  return id;
}

function sanitiseCost(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > USAGE_COST_MAX_USD)
    return undefined;
  return value;
}

/** Hostile-input-proof one usage figure. Non-objects read as zero. */
export function sanitiseUsage(raw: unknown): SanitisedUsage {
  // Guarded one-read per figure: a throwing getter zeroes only its
  // own figure; readable figures survive.
  const costUsd = sanitiseCost(readField(raw, "costUsd", undefined));
  return {
    tokensIn: sanitiseTokens(readField(raw, "tokensIn", undefined)),
    tokensOut: sanitiseTokens(readField(raw, "tokensOut", undefined)),
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}

/**
 * Reconcile base session usage with appended subagent reports.
 * `selfId` is the reporting task's own id: a report under that id is
 * the base spend re-reported, so it is ignored rather than doubled.
 * Malformed entries (non-object, missing/empty id) are ignored and
 * counted — a broken report must never crash accounting or invent
 * spend. Sums saturate at MAX_SAFE_INTEGER instead of losing
 * integer exactness.
 */
export function reconcileUsage(
  base: unknown,
  appended: readonly UsageReport[] | undefined,
  selfId?: string,
  /** Shared run-wide registry of report ids already accounted for.
   * The lead passes one set across every task in a run, so a spend
   * re-reported by a second task (or salvaged from a failed task and
   * re-reported by its retry) is never counted twice. Absent = a
   * fresh per-call registry (single-task callers unchanged). */
  seen: Set<string> = new Set<string>(),
): ReconciledUsage {
  const b = sanitiseUsage(base);
  // Entry bounds (W1-m residual): non-array appended / junk seen
  // registry read as empty/fresh instead of crashing accounting.
  // Hostile re-read bounds (W1-m 2026-12-26): proxy arrays, throwing
  // element/field getters and an evil registry degrade to
  // ignored/fresh — accounting never throws, never double-counts.
  let registry: Set<string> = seen instanceof Set ? seen : new Set<string>();
  const registryHas = (id: string): boolean => {
    try {
      return registry.has(id);
    } catch {
      registry = new Set<string>(); // evil registry: fresh, as junk seen
      return false;
    }
  };
  const registryAdd = (id: string): void => {
    try {
      registry.add(id);
    } catch {
      registry = new Set<string>([id]);
    }
  };
  const selfKey = saneReportId(selfId);
  let appendedTokensIn = 0;
  let appendedTokensOut = 0;
  let appendedCostUsd: number | undefined;
  let reportsAppended = 0;
  let reportsIgnored = 0;
  const add = (a: number, n: number) => Math.min(a + n, Number.MAX_SAFE_INTEGER);

  let reportCount = 0;
  try {
    if (Array.isArray(appended)) reportCount = appended.length;
  } catch {
    reportsIgnored++; // unreadable array: dropped, counted once
  }
  if (reportCount > USAGE_REPORTS_MAX) reportsIgnored += reportCount - USAGE_REPORTS_MAX;
  const scan = Math.min(reportCount, USAGE_REPORTS_MAX);
  for (let i = 0; i < scan; i++) {
    let report: unknown;
    try {
      report = (appended as unknown[])[i];
    } catch {
      reportsIgnored++;
      continue;
    }
    if (!report || typeof report !== "object") {
      reportsIgnored++;
      continue;
    }
    // Whitespace variants of one id are the same spend.
    const id = saneReportId(readField(report, "id", undefined));
    if (id === undefined) {
      reportsIgnored++;
      continue;
    }
    if (registryHas(id)) {
      reportsIgnored++;
      continue;
    }
    // First sight claims the id even when the report itself is
    // skipped (in-session / self re-report): that spend is already
    // inside some base usage, so a later appended re-report of the
    // same id — same task or another — must not add it again.
    registryAdd(id);
    // Unreadable inSession ignores the report: when we cannot prove
    // the spend is outside the base, never risk double-counting it.
    const inSession = readField(report, "inSession", "unreadable");
    if (inSession === true || inSession === "unreadable" || (selfKey !== undefined && id === selfKey)) {
      reportsIgnored++;
      continue;
    }
    const u = sanitiseUsage(report);
    appendedTokensIn = add(appendedTokensIn, u.tokensIn);
    appendedTokensOut = add(appendedTokensOut, u.tokensOut);
    if (u.costUsd !== undefined)
      appendedCostUsd = Math.min((appendedCostUsd ?? 0) + u.costUsd, Number.MAX_SAFE_INTEGER);
    reportsAppended++;
  }

  const costUsd =
    b.costUsd !== undefined || appendedCostUsd !== undefined
      ? Math.min((b.costUsd ?? 0) + (appendedCostUsd ?? 0), Number.MAX_SAFE_INTEGER)
      : undefined;
  return {
    tokensIn: add(b.tokensIn, appendedTokensIn),
    tokensOut: add(b.tokensOut, appendedTokensOut),
    ...(costUsd !== undefined ? { costUsd } : {}),
    appendedTokensIn,
    appendedTokensOut,
    ...(appendedCostUsd !== undefined ? { appendedCostUsd } : {}),
    reportsAppended,
    reportsIgnored,
  };
}

/**
 * Salvage usage from a thrown runner error: a subagent that spent
 * tokens and then failed still spent them. Runners may attach
 * `usage` (base) and/or `appendedUsage` to the error they throw;
 * anything else reads as no reported spend.
 */
export function usageFromError(err: unknown, selfId?: string, seen?: Set<string>): ReconciledUsage {
  const usage = readField(err, "usage", undefined);
  const appendedUsage = readField(err, "appendedUsage", undefined);
  let isArr = false;
  try {
    isArr = Array.isArray(appendedUsage);
  } catch {
    isArr = false;
  }
  return reconcileUsage(usage, isArr ? (appendedUsage as UsageReport[]) : undefined, selfId, seen);
}
