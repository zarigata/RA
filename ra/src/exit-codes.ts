// Exit-code contract (P4.5). One mapping for every RA command so scripts
// and CI can branch on *why* a run failed, not just *that* it failed.
// Documented in docs/EXIT_CODES.md; pinned by tests/exit-codes.test.ts.
//
//   0  success
//   1  runtime failure (task/verify/smoke failed, not-found state, …)
//   2  usage error (unknown command/flag, missing argument, bad value,
//      interactive mode without a terminal)
//   3  config error (ra.json missing/invalid, pack invalid, harness
//      profile data invalid — fix the file, then re-run)
//   4  provider/auth failure (model endpoint unreachable, 401/403,
//      missing API key — fix the provider, then re-run)
//   5  budget/denial (spend cap hit, permission or budget denial)
//   130 cancelled by SIGINT (shell convention, kept from MoA)

export const EXIT = {
  OK: 0,
  RUNTIME: 1,
  USAGE: 2,
  CONFIG: 3,
  PROVIDER: 4,
  BUDGET: 5,
  SIGINT: 130,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

/** W1-m entry bounds (PROVISIONAL): classification scans only this
 *  head of a message; normal error messages are far below it. */
export const ERROR_MESSAGE_SCAN_CHARS = 65_536;
const MAX_NAME_CODE_CHARS = 128;

function boundedMessage(message: unknown): string {
  if (typeof message !== "string") return "";
  return message.length > ERROR_MESSAGE_SCAN_CHARS
    ? message.slice(0, ERROR_MESSAGE_SCAN_CHARS) + ` [truncated: ${message.length} chars]`
    : message;
}

/** Error raised for CLI misuse; the dispatcher maps it to EXIT.USAGE. */
export class UsageError extends Error {
  readonly exitCode = EXIT.USAGE;
  constructor(message: string) {
    super(boundedMessage(message));
    this.name = "UsageError";
  }
}

/** Error raised when a spend cap or policy denial stops the run. */
export class BudgetError extends Error {
  readonly exitCode = EXIT.BUDGET;
  constructor(message: string) {
    super(boundedMessage(message));
    this.name = "BudgetError";
  }
}

/**
 * P8 W1 polish: every RA error ends with a next-step hint. Returns
 * "" when the message already carries one ("Next:"/"Try"/"Usage:").
 */
export function hintForError(err: unknown): string {
  const snap = snapshotError(err);
  if (/\bNext:|\bTry |Usage:|run `ra |ra doctor/.test(snap.msg)) return "";
  const code = classifySnapshot(snap);
  switch (code) {
    case EXIT.USAGE:
      return "Next: ra help <command> shows the exact usage.";
    case EXIT.CONFIG:
      return "Next: ra config validate names the broken key; ra config schema prints the JSON Schema.";
    case EXIT.PROVIDER:
      return "Next: ra doctor checks providers; ra auth list shows configured keys.";
    case EXIT.BUDGET:
      return "Next: raise the cap (--max-budget-usd) or re-run with --auto-approve for headless approvals.";
    default:
      return "Next: re-run with RA_DEBUG=1 for a stack trace, or ra doctor for environment checks.";
  }
}

interface ErrorSnapshot { name: string; code: string; msg: string; isError: boolean }

/**
 * Read an arbitrary thrown value without ever running foreign code:
 * no String()/toString coercion (a hostile toString must not run in
 * the exit path, and a null-prototype value must not raw-throw),
 * each field read in isolation so a throwing getter/proxy trap
 * loses only that field, junk fields absent, message scan capped.
 * A thrown string primitive still classifies by its text (legacy).
 */
function snapshotError(err: unknown): ErrorSnapshot {
  if (typeof err === "string") {
    return { name: "", code: "", msg: err.slice(0, ERROR_MESSAGE_SCAN_CHARS), isError: false };
  }
  let isError = false;
  try { isError = err instanceof Error; } catch { isError = false; }
  const read = (key: string): string => {
    try {
      const v = (err as Record<string, unknown> | null)?.[key];
      return typeof v === "string" && v.length <= MAX_NAME_CODE_CHARS ? v : "";
    } catch { return ""; }
  };
  let msg = "";
  if (isError) {
    try {
      const m = (err as Error).message;
      if (typeof m === "string") msg = m.slice(0, ERROR_MESSAGE_SCAN_CHARS);
    } catch { msg = ""; }
  }
  const code = err && typeof err === "object" ? read("code") : "";
  return { name: isError ? read("name") : "", code, msg, isError };
}

const USAGE_PATTERNS = [
  /usage:/i,
  /unknown command/i,
  /unknown subcommand/i,
  /unknown .*option/i,
  /unknown .*action/i,
  /unknown flag/i,
  /unsupported language/i,
  /needs a directory/i,
  /needs a positive integer/i,
  /needs an integer/i,
  /needs a USD amount/i,
  /needs a value/i,
  /needs seconds/i,
  /needs a token count/i,
  /needs k=v/i,
  /needs a port/i,
  /must be one of/i,
  /must be ndjson/i,
  /must be tb/i,
  /invalid agent name/i,
  /apply only to/i,
  /applies only to/i,
  /--model is required/i,
  /missing task/i,
  /unexpected .* argument/i,
  /unknown pack '/i,
  /unknown workflow '/i,
  /unknown team preset/i,
];

const CONFIG_PATTERNS = [
  /configuration not found/i,
  /configuration invalid/i,
  /RA_CONFIG_ERROR/,
  /invalid harness profile/i,
  /pack .*invalid/i,
  /refusing to save: provider/i,
];

const PROVIDER_PATTERNS = [
  /\b401\b/,
  /\b403\b/,
  /unauthorized/i,
  /forbidden/i,
  /invalid api key/i,
  /api key.*(missing|not set|invalid)/i,
  /ECONNREFUSED/,
  /fetch failed/i,
  /provider.*unreachable/i,
  /no model endpoint/i,
  /ollama.*(down|unreachable|not running)/i,
  /no reachable .*ollama/i,
  /ProviderError/,
  /model_not_allowed/i,
  /unknown model/i,
  /model .*not (found|allowed|available)/i,
];

const BUDGET_PATTERNS = [
  /exceeds budget/i,
  /budget exceeded/i,
  /spend cap/i,
  /max-budget-usd/i,
  /permission denied/i,
  /denied by policy/i,
  /write-class and refused/i,
];

/**
 * Map an arbitrary thrown value onto the exit-code contract. Typed errors
 * win (ConfigError, HarnessWiringError, UsageError, BudgetError,
 * ProviderError); message patterns cover the legacy
 * `throw new Error("Usage: …")` sites and untyped provider failures
 * (demoted fallback, P5.6 — typed provider errors never reach them).
 * Anything unrecognised is a runtime failure.
 */
export function classifyError(err: unknown): ExitCode {
  return classifySnapshot(snapshotError(err));
}

function classifySnapshot({ name, code, msg }: ErrorSnapshot): ExitCode {
  if (name === "UsageError") return EXIT.USAGE;
  if (name === "BudgetError") return EXIT.BUDGET;
  // CheckUnavailableError (P6.4): a check that could not run stops
  // the run — denial-class, same exit as a policy denial.
  if (name === "CheckUnavailableError") return EXIT.BUDGET;
  if (name === "ConfigError" || code === "RA_CONFIG_ERROR") return EXIT.CONFIG;
  // HarnessWiringError: the shipped profile data is invalid — that is
  // config-class (fix the data), not a task runtime failure.
  if (name === "HarnessWiringError") return EXIT.CONFIG;
  // WorkflowConfigError (P4.9): the workflow definition is invalid —
  // fix the script, then re-run.
  if (name === "WorkflowConfigError") return EXIT.CONFIG;
  // ProviderError (P5.6): the client layer classified the failure by
  // status/transport kind — provider class regardless of message text.
  if (name === "ProviderError") return EXIT.PROVIDER;
  // LegionProviderError (live-readiness): `ra legion run --live` with
  // no usable provider credential — provider class, env named.
  if (name === "LegionProviderError") return EXIT.PROVIDER;
  if (USAGE_PATTERNS.some((p) => p.test(msg))) return EXIT.USAGE;
  if (CONFIG_PATTERNS.some((p) => p.test(msg))) return EXIT.CONFIG;
  if (BUDGET_PATTERNS.some((p) => p.test(msg))) return EXIT.BUDGET;
  if (PROVIDER_PATTERNS.some((p) => p.test(msg))) return EXIT.PROVIDER;
  return EXIT.RUNTIME;
}

/** True when the error already carries contract meaning (clean message). */
export function isClassifiedError(err: unknown): boolean {
  const snap = snapshotError(err);
  return classifySnapshot(snap) !== EXIT.RUNTIME || snap.isError;
}
