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

function sanitiseCost(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > USAGE_COST_MAX_USD)
    return undefined;
  return value;
}

/** Hostile-input-proof one usage figure. Non-objects read as zero. */
export function sanitiseUsage(raw: unknown): SanitisedUsage {
  const r = (raw ?? {}) as Record<string, unknown>;
  const costUsd = sanitiseCost(r.costUsd);
  return {
    tokensIn: sanitiseTokens(r.tokensIn),
    tokensOut: sanitiseTokens(r.tokensOut),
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
  const reports = Array.isArray(appended) ? appended : [];
  const registry = seen instanceof Set ? seen : new Set<string>();
  const selfKey = typeof selfId === "string" ? selfId.trim() : undefined;
  let appendedTokensIn = 0;
  let appendedTokensOut = 0;
  let appendedCostUsd: number | undefined;
  let reportsAppended = 0;
  let reportsIgnored = 0;
  const add = (a: number, n: number) => Math.min(a + n, Number.MAX_SAFE_INTEGER);

  if (reports.length > USAGE_REPORTS_MAX) reportsIgnored += reports.length - USAGE_REPORTS_MAX;
  for (const report of reports.slice(0, USAGE_REPORTS_MAX)) {
    const rawId = (report as UsageReport | null)?.id;
    if (!report || typeof report !== "object" || typeof rawId !== "string" || !rawId.trim()) {
      reportsIgnored++;
      continue;
    }
    // Whitespace variants of one id are the same spend.
    const id = rawId.trim();
    if (registry.has(id)) {
      reportsIgnored++;
      continue;
    }
    // First sight claims the id even when the report itself is
    // skipped (in-session / self re-report): that spend is already
    // inside some base usage, so a later appended re-report of the
    // same id — same task or another — must not add it again.
    registry.add(id);
    if (report.inSession === true || (selfKey !== undefined && id === selfKey)) {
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
  const e = (err ?? {}) as { usage?: unknown; appendedUsage?: UsageReport[] };
  return reconcileUsage(e.usage, Array.isArray(e.appendedUsage) ? e.appendedUsage : undefined, selfId, seen);
}
