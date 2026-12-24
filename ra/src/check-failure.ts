// check-failure.ts — "unable to check" is never "allow" (P6.4,
// 2026-12-06 meta-watch; extended 2026-12-08 with the ask shape).
//
// RA's check surfaces (blocking hooks, bash policy, rule globs) can
// fail to *run*: a hook emits unparseable output, a shell command
// hides its real shape behind substitution, a glob is malformed.
// The old behaviour in each spot was a quiet proceed. The meta
// ships two explicit shapes instead — Claude Code 2.1.337 exits
// 1/`is_error` when its safety check cannot run; 2.1.339's
// `askWhenAutoModeCannotCheck` routes to the human. RA mirrors
// both, plus an explicit opt-out:
//
//   RA_CHECK_FAILURE=stop     (default) named stop, exit 5
//   RA_CHECK_FAILURE=ask      route to the approval surface;
//                             no surface or a refusal = stop
//   RA_CHECK_FAILURE=proceed  proceed, labelled everywhere the
//                             run leaves a record (stderr + audit)
//
// An unrecognized value is `stop` — bad config fails closed too.

import { EXIT } from "./exit-codes.ts";

/** W1-m entry bounds (PROVISIONAL, 2026-12-24): junk/hostile shapes
 *  raw-threw out of the cannot-check gate (null opts/env, non-string
 *  env value, hostile getters, throwing onAsk/record), a truthy
 *  non-true onAsk/onAskAsync result GRANTED (fail open), and huge
 *  check/detail echoed whole into the label/error (200,051 chars).
 *  Unreadable = stop (CheckUnavailableError), only exact-true
 *  approval grants, a broken record sink falls back to stderr so a
 *  proceed is never silent; normal behaviour byte-identical. */
export const CHECK_FAILURE_CHECK_MAX_CHARS = 512;
export const CHECK_FAILURE_DETAIL_MAX_CHARS = 2_048;
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const THREW = Symbol("threw");
const safeGet = (v: unknown, key: string): unknown => {
  try { return isRecord(v) ? v[key] : undefined; } catch { return THREW; }
};
const boundText = (v: unknown, cap: number, what: string): string => {
  const text = typeof v === "string" ? v : "";
  return text.length <= cap ? text
    : `${text.slice(0, cap)}… [${what} truncated in check-failure label: ${text.length} chars exceeds the ${cap}-char cap]`;
};
const boundCheck = (v: unknown): string => boundText(v, CHECK_FAILURE_CHECK_MAX_CHARS, "check") || "check";
const boundDetail = (v: unknown): string => boundText(v, CHECK_FAILURE_DETAIL_MAX_CHARS, "detail");

export type CheckFailureMode = "stop" | "ask" | "proceed";

/** A check that could not run. Denial-class: the run stops, exit 5. */
export class CheckUnavailableError extends Error {
  readonly exitCode = EXIT.BUDGET;
  readonly check: string;
  readonly detail: string;
  constructor(check: string, detail: string) {
    const boundedCheck = boundCheck(check);
    const boundedDetail = boundDetail(detail);
    super(
      `check unavailable: ${boundedCheck} could not run (${boundedDetail}) — refusing to proceed unchecked. ` +
        `Fix the check, or set RA_CHECK_FAILURE=ask|proceed to choose a different cannot-check behaviour.`,
    );
    this.check = boundedCheck;
    this.detail = boundedDetail;
    this.name = "CheckUnavailableError";
  }
}

export function checkFailureMode(env: Record<string, string | undefined> = process.env): CheckFailureMode {
  const value = safeGet(env, "RA_CHECK_FAILURE");
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (raw === "ask" || raw === "proceed") return raw;
  return "stop";
}

interface ResolvedGuard {
  mode: CheckFailureMode;
  check: string;
  detail: string;
  onAsk: unknown;
  onAskAsync: unknown;
  record: (label: string) => void;
}
function resolveGuard(check: string, detail: string, opts: CheckFailureOptions): ResolvedGuard {
  const rawMode = safeGet(opts, "mode");
  const rawEnv = safeGet(opts, "env");
  const mode: CheckFailureMode = !isRecord(opts) ? "stop"
    : rawMode === undefined
      ? rawEnv === undefined ? checkFailureMode()
        : isRecord(rawEnv) ? checkFailureMode(rawEnv as Record<string, string | undefined>) : "stop"
      : rawMode === "ask" || rawMode === "proceed" || rawMode === "stop" ? rawMode : "stop";
  const rawRecord = safeGet(opts, "record");
  const record = (label: string): void => {
    if (typeof rawRecord === "function") {
      try { (rawRecord as (l: string) => void)(label); return; } catch { /* broken sink: fall through, never silent */ }
    }
    console.error(`RA ${label}`);
  };
  return { mode, check: boundCheck(check), detail: boundDetail(detail), onAsk: safeGet(opts, "onAsk"), onAskAsync: safeGet(opts, "onAskAsync"), record };
}

export interface CheckFailureOptions {
  mode?: CheckFailureMode;
  env?: Record<string, string | undefined>;
  /** Approval surface for ask mode; absent or false = stop. */
  onAsk?: (check: string, detail: string) => boolean;
  /** Async approval surface (P8 W1-B1 TUI modal); preferred over onAsk when present. */
  onAskAsync?: (check: string, detail: string) => Promise<boolean>;
  /** Run-record label sink; defaults to a stderr warning line. */
  record?: (label: string) => void;
}

/**
 * Resolve a cannot-check moment. Returns the label that was
 * recorded when the caller may proceed; throws
 * CheckUnavailableError when it may not. Callers that proceed
 * must surface the label (audit reason, run record, stderr) —
 * a silent proceed is the defect this module exists to kill.
 */
export function guardCheck(check: string, detail: string, opts: CheckFailureOptions = {}): string {
  const g = resolveGuard(check, detail, opts);
  if (g.mode === "proceed") {
    const label = `check-failure:proceed ${g.check}: ${g.detail} (RA_CHECK_FAILURE=proceed)`;
    g.record(label);
    return label;
  }
  if (g.mode === "ask" && typeof g.onAsk === "function") {
    let approved = false;
    try { approved = (g.onAsk as (c: string, d: string) => unknown)(g.check, g.detail) === true; } catch { approved = false; }
    if (approved) {
      const label = `check-failure:ask-approved ${g.check}: ${g.detail}`;
      g.record(label);
      return label;
    }
  }
  throw new CheckUnavailableError(g.check, g.detail);
}

/** Async twin of guardCheck for surfaces that prompt (TUI modal). Same law. */
export async function guardCheckAsync(check: string, detail: string, opts: CheckFailureOptions = {}): Promise<string> {
  const g = resolveGuard(check, detail, opts);
  if (g.mode === "proceed") {
    const label = `check-failure:proceed ${g.check}: ${g.detail} (RA_CHECK_FAILURE=proceed)`;
    g.record(label);
    return label;
  }
  if (g.mode === "ask") {
    let approved = false;
    try {
      approved = (typeof g.onAskAsync === "function"
        ? await (g.onAskAsync as (c: string, d: string) => Promise<unknown>)(g.check, g.detail)
        : typeof g.onAsk === "function" ? (g.onAsk as (c: string, d: string) => unknown)(g.check, g.detail) : false) === true;
    } catch { approved = false; }
    if (approved) {
      const label = `check-failure:ask-approved ${g.check}: ${g.detail}`;
      g.record(label);
      return label;
    }
  }
  throw new CheckUnavailableError(g.check, g.detail);
}
