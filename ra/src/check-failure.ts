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

export type CheckFailureMode = "stop" | "ask" | "proceed";

/** A check that could not run. Denial-class: the run stops, exit 5. */
export class CheckUnavailableError extends Error {
  readonly exitCode = EXIT.BUDGET;
  constructor(
    readonly check: string,
    readonly detail: string,
  ) {
    super(
      `check unavailable: ${check} could not run (${detail}) — refusing to proceed unchecked. ` +
        `Fix the check, or set RA_CHECK_FAILURE=ask|proceed to choose a different cannot-check behaviour.`,
    );
    this.name = "CheckUnavailableError";
  }
}

export function checkFailureMode(env: Record<string, string | undefined> = process.env): CheckFailureMode {
  const raw = (env.RA_CHECK_FAILURE ?? "").trim().toLowerCase();
  if (raw === "ask" || raw === "proceed") return raw;
  return "stop";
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
  const mode = opts.mode ?? checkFailureMode(opts.env);
  const record = opts.record ?? ((label: string) => console.error(`RA ${label}`));
  if (mode === "proceed") {
    const label = `check-failure:proceed ${check}: ${detail} (RA_CHECK_FAILURE=proceed)`;
    record(label);
    return label;
  }
  if (mode === "ask" && opts.onAsk?.(check, detail)) {
    const label = `check-failure:ask-approved ${check}: ${detail}`;
    record(label);
    return label;
  }
  throw new CheckUnavailableError(check, detail);
}

/** Async twin of guardCheck for surfaces that prompt (TUI modal). Same law. */
export async function guardCheckAsync(check: string, detail: string, opts: CheckFailureOptions = {}): Promise<string> {
  const mode = opts.mode ?? checkFailureMode(opts.env);
  const record = opts.record ?? ((label: string) => console.error(`RA ${label}`));
  if (mode === "proceed") {
    const label = `check-failure:proceed ${check}: ${detail} (RA_CHECK_FAILURE=proceed)`;
    record(label);
    return label;
  }
  if (mode === "ask") {
    const approved = opts.onAskAsync ? await opts.onAskAsync(check, detail) : opts.onAsk?.(check, detail);
    if (approved) {
      const label = `check-failure:ask-approved ${check}: ${detail}`;
      record(label);
      return label;
    }
  }
  throw new CheckUnavailableError(check, detail);
}
