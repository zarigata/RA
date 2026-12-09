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

/** Error raised for CLI misuse; the dispatcher maps it to EXIT.USAGE. */
export class UsageError extends Error {
  readonly exitCode = EXIT.USAGE;
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

/** Error raised when a spend cap or policy denial stops the run. */
export class BudgetError extends Error {
  readonly exitCode = EXIT.BUDGET;
  constructor(message: string) {
    super(message);
    this.name = "BudgetError";
  }
}

/**
 * P8 W1 polish: every RA error ends with a next-step hint. Returns
 * "" when the message already carries one ("Next:"/"Try"/"Usage:").
 */
export function hintForError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/\bNext:|\bTry |Usage:|run `ra |ra doctor/.test(msg)) return "";
  const code = classifyError(err);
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

function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function nameOf(err: unknown): string {
  if (err instanceof Error) return err.name;
  return "";
}

function codeOf(err: unknown): string {
  if (err && typeof err === "object" && "code" in err) {
    const c = (err as { code?: unknown }).code;
    if (typeof c === "string") return c;
  }
  return "";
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
  const name = nameOf(err);
  const code = codeOf(err);
  const msg = messageOf(err);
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
  return classifyError(err) !== EXIT.RUNTIME || err instanceof Error;
}
