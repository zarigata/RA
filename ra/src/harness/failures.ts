// Bench failure classification + failure-class → profile-field mapping
// (P5.2). The iteration loop's deterministic core: every failed bench
// row lands in exactly one class, and each class maps to the profile
// fields that govern it. Pure functions — the proposal builder and
// the bench runner share them, tests pin the mapping field-by-field.
//
// Classification honesty: live lanes stamp rows with the class derived
// from verifier signals (error text, failed check names, wall-clock
// vs the task timeout). Richer in-run signals (repair counts, edit
// rejects inside the agent loop) are not yet exported by the runner;
// when they are, they refine this classifier, not replace it. Rows
// may carry an explicit failureClass (synthetic fixtures do); an
// explicit valid class always wins over heuristics.

import type { HarnessProfile, RepairStrategy, SelfReview } from "./matrix.ts";

export const FAILURE_CLASSES = [
  "tool-call-malformed",
  "edit-format-reject",
  "context-overflow",
  "timeout",
  "wrong-answer",
  // P5.2 live iteration (2026-12-06): the provider/gateway died before
  // the model could answer (502 HTML pages, blank replies, transport
  // faults). Infra, not capability — 120/120 qwen4 live rows were this
  // class mislabelled wrong-answer. Never a profile-edit signal.
  "provider-error",
  // 2026-12-12: the verifier itself could not run (bash-policy
  // check-unavailable, P6.4 fail-closed). Infra like provider-error —
  // the agent was never judged — but a different owner (our checker,
  // not the gateway), so a different label. Iteration-2 B5 carried 8
  // such rows scattered across timeout/edit/tool/wrong-answer.
  "check-unavailable",
] as const;

/** Infra classes: the row was never judged on capability. Excluded
 * from clean pass@1 / reliability denominators, never profile edits. */
export const INFRA_FAILURE_CLASSES = ["provider-error", "check-unavailable"] as const;

export function isInfraFailureClass(v: unknown): boolean {
  return typeof v === "string" && (INFRA_FAILURE_CLASSES as readonly string[]).includes(v);
}

export type FailureClass = (typeof FAILURE_CLASSES)[number];

export function isFailureClass(v: unknown): v is FailureClass {
  return typeof v === "string" && (FAILURE_CLASSES as readonly string[]).includes(v);
}

export interface FailureSignals {
  /** Explicit class stamped on the row (synthetic fixtures, future runner signals). */
  failureClass?: string;
  verifyError?: string;
  failedChecks?: string[];
  wallMs?: number;
  timeoutMs?: number;
  /** Tokens the cell actually consumed (live rows). 0/0 + no verifier
   * checks = the provider never answered — provider-error, never a
   * capability verdict. Undefined = unknown (rule does not fire). */
  tokensIn?: number;
  tokensOut?: number;
}

const PATTERNS: Array<{ cls: FailureClass; re: RegExp }> = [
  // Verifier death first: "check unavailable: bash-policy could not
  // run (...) — refusing to proceed unchecked" embeds the agent's
  // command text, which matches edit/tool/timeout patterns downstream.
  { cls: "check-unavailable", re: /check unavailable:|refusing to proceed unchecked/i },
  // Step-limit exhaustion is agent behaviour (timeout class), and its
  // verifyError embeds the last tool result — sandbox banners carry
  // "network=shared", command text carries anything. It must win over
  // the provider patterns below (iteration-2 B5: 4/4 provider-error
  // rows were 24-step-limit ends tripping bare /network/; 10 such rows
  // across 5 live runs, all mislabelled infra, all excluded from clean).
  { cls: "timeout", re: /reached its \d+-step limit|step limit|step-limit|max ?steps/i },
  // Provider death next: a 502 page must never fall through to
  // wrong-answer (or match "tool" inside gateway HTML boilerplate).
  // Bare provider/gateway/network/socket words are NOT evidence — they
  // occur in tool output and sandbox banners; require a failure word.
  { cls: "provider-error", re: /chatStream\s*\d{3}|<!DOCTYPE|<html|ECONN|ENOTFOUND|fetch failed|blank (?:reply|response|completion)|empty (?:reply|response|completion)|(?:provider|gateway|upstream|network|socket)[^\n]{0,40}\b(?:error|failed|failure|unavailable|timeout|timed out|closed|hang ?up|unreachable|refused|reset)\b/i },
  { cls: "timeout", re: /timed? ?out|timeout|deadline/i },
  { cls: "context-overflow", re: /context|overflow|too long|truncat|token limit|window exceeded/i },
  { cls: "edit-format-reject", re: /edit|patch|hunk|search-replace|diff|anchor/i },
  { cls: "tool-call-malformed", re: /tool|repair|malformed|unparseable|parse|invoke|verb/i },
];

/** Classify one failed bench row. Total: unknown failures are wrong-answer. */
export function classifyFailure(signals: FailureSignals): FailureClass {
  if (isFailureClass(signals.failureClass)) return signals.failureClass;
  if (signals.timeoutMs !== undefined && signals.wallMs !== undefined && signals.wallMs >= signals.timeoutMs) {
    return "timeout";
  }
  const haystack = [signals.verifyError ?? "", ...(signals.failedChecks ?? [])].join("\n");
  for (const { cls, re } of PATTERNS) {
    if (re.test(haystack)) return cls;
  }
  // Zero-token death: the cell consumed nothing and no verifier check
  // ever ran — the provider never answered (blank reply / dead route).
  if (
    signals.tokensIn === 0 && signals.tokensOut === 0 &&
    !(signals.failedChecks?.length)
  ) {
    return "provider-error";
  }
  return "wrong-answer";
}

// ------------------------------------------------------- field mapping

export interface ProfileEdit {
  /** Dotted field path on HarnessProfile, e.g. "toolCall.repair". */
  field: string;
  from: unknown;
  to: unknown;
  cls: FailureClass;
  rationale: string;
}

const REPAIR_LADDER: RepairStrategy[] = ["strict", "lenient", "aggressive"];
const REVIEW_LADDER: SelfReview[] = ["none", "on-failure", "always"];
const REASONING_LADDER = ["none", "low", "medium", "high", "max"] as const;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Map failure-class counts to candidate profile edits. Deterministic:
 * classes apply in count order (ties broken by class name), each edit
 * records the count that motivated it. A class whose ladder is
 * exhausted produces a note, not a fake edit.
 */
export function proposeEdits(
  profile: HarnessProfile,
  counts: Partial<Record<FailureClass, number>>,
  totalFailures: number,
): { edits: ProfileEdit[]; notes: string[] } {
  const edits: ProfileEdit[] = [];
  const notes: string[] = [];
  const ordered = (Object.entries(counts) as Array<[FailureClass, number]>)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  // Work on a scratch copy so later classes see earlier edits.
  const scratch: HarnessProfile = JSON.parse(JSON.stringify(profile)) as HarnessProfile;
  const why = (cls: FailureClass, n: number) => `${n}/${totalFailures} failures ${cls}`;

  for (const [cls, n] of ordered) {
    if (cls === "tool-call-malformed") {
      const rank = REPAIR_LADDER.indexOf(scratch.toolCall.repair);
      let moved = false;
      if (rank < REPAIR_LADDER.length - 1) {
        const to = REPAIR_LADDER[rank + 1]!;
        edits.push({
          field: "toolCall.repair",
          from: scratch.toolCall.repair,
          to,
          cls,
          rationale: `${why(cls, n)} → repair ${scratch.toolCall.repair}→${to} (more malformed calls recovered before rejection)`,
        });
        scratch.toolCall.repair = to;
        moved = true;
      }
      if (scratch.toolCall.maxRepairAttempts < 4) {
        edits.push({
          field: "toolCall.maxRepairAttempts",
          from: scratch.toolCall.maxRepairAttempts,
          to: scratch.toolCall.maxRepairAttempts + 1,
          cls,
          rationale: `${why(cls, n)} → maxRepairAttempts ${scratch.toolCall.maxRepairAttempts}→${scratch.toolCall.maxRepairAttempts + 1}`,
        });
        scratch.toolCall.maxRepairAttempts += 1;
        moved = true;
      }
      if (!moved) notes.push(`${why(cls, n)} but repair ladder exhausted (aggressive ×4) — inspect raw tool output before changing toolCall.format`);
    } else if (cls === "edit-format-reject") {
      const to = scratch.editFormat === "diff" ? "search-replace" : scratch.editFormat === "search-replace" ? "whole-file" : "search-replace";
      edits.push({
        field: "editFormat",
        from: scratch.editFormat,
        to,
        cls,
        rationale: `${why(cls, n)} → editFormat ${scratch.editFormat}→${to} (current format's payloads are being rejected)`,
      });
      scratch.editFormat = to;
    } else if (cls === "context-overflow") {
      const budget = Math.max(8192, Math.floor((scratch.contextBudget * 0.8) / 1000) * 1000);
      if (budget !== scratch.contextBudget) {
        edits.push({
          field: "contextBudget",
          from: scratch.contextBudget,
          to: budget,
          cls,
          rationale: `${why(cls, n)} → contextBudget ${scratch.contextBudget}→${budget} (plan against a smaller usable window)`,
        });
        scratch.contextBudget = budget;
      }
      const low = Math.max(0.5, round2(scratch.pressure.low - 0.05));
      const critical = Math.max(round2(low + 0.05), round2(scratch.pressure.critical - 0.03));
      if (low !== scratch.pressure.low) {
        edits.push({
          field: "pressure.low",
          from: scratch.pressure.low,
          to: low,
          cls,
          rationale: `${why(cls, n)} → pressure.low ${scratch.pressure.low}→${low} (wrap-up mode starts earlier)`,
        });
        scratch.pressure.low = low;
      }
      if (critical !== scratch.pressure.critical) {
        edits.push({
          field: "pressure.critical",
          from: scratch.pressure.critical,
          to: critical,
          cls,
          rationale: `${why(cls, n)} → pressure.critical ${scratch.pressure.critical}→${critical} (checkpoint-and-continue starts earlier)`,
        });
        scratch.pressure.critical = critical;
      }
      if (budget === profile.contextBudget && low === profile.pressure.low && critical === profile.pressure.critical) {
        notes.push(`${why(cls, n)} but budget/pressure already at floors — the task set may exceed this tier's window`);
      }
    } else if (cls === "timeout") {
      if (scratch.retry.maxAttempts < 5) {
        edits.push({
          field: "retry.maxAttempts",
          from: scratch.retry.maxAttempts,
          to: scratch.retry.maxAttempts + 1,
          cls,
          rationale: `${why(cls, n)} → retry.maxAttempts ${scratch.retry.maxAttempts}→${scratch.retry.maxAttempts + 1} (more attempts inside the same wall-clock)`,
        });
        scratch.retry.maxAttempts += 1;
      }
      const rRank = REASONING_LADDER.indexOf(scratch.reasoning);
      if (rRank > 1) {
        const to = REASONING_LADDER[rRank - 1]!;
        edits.push({
          field: "reasoning",
          from: scratch.reasoning,
          to,
          cls,
          rationale: `${why(cls, n)} → reasoning ${scratch.reasoning}→${to} (shorter deliberation per step)`,
        });
        scratch.reasoning = to;
      }
      if (scratch.retry.maxAttempts >= 5 && rRank <= 1) {
        notes.push(`${why(cls, n)} but retry/reasoning ladders exhausted — check task timeouts before editing the profile`);
      }
    } else if (cls === "provider-error") {
      // Infra, not harness: no profile field fixes a dead gateway route.
      notes.push(`${why(cls, n)} — provider/gateway death, not capability; no profile edit (re-run cells after the route recovers; excluded from clean pass@1)`);
    } else if (cls === "check-unavailable") {
      // Infra, not harness: our verifier refused to run the check.
      notes.push(`${why(cls, n)} — verifier could not run, not capability; no profile edit (fix the checker, re-run cells; excluded from clean pass@1)`);
    } else if (cls === "wrong-answer") {
      const temp = Math.max(0, round2(scratch.temperature - 0.05));
      if (temp !== scratch.temperature) {
        edits.push({
          field: "temperature",
          from: scratch.temperature,
          to: temp,
          cls,
          rationale: `${why(cls, n)} → temperature ${scratch.temperature}→${temp} (less sampling variance on verified tasks)`,
        });
        scratch.temperature = temp;
      }
      const vRank = REVIEW_LADDER.indexOf(scratch.retry.selfReview);
      if (vRank < REVIEW_LADDER.length - 1) {
        const to = REVIEW_LADDER[vRank + 1]!;
        edits.push({
          field: "retry.selfReview",
          from: scratch.retry.selfReview,
          to,
          cls,
          rationale: `${why(cls, n)} → selfReview ${scratch.retry.selfReview}→${to} (catch wrong answers before DONE)`,
        });
        scratch.retry.selfReview = to;
      }
      if (temp === profile.temperature && vRank >= REVIEW_LADDER.length - 1) {
        notes.push(`${why(cls, n)} but temperature/selfReview already at their floors — wrong answers here are capability, not harness`);
      }
    }
  }
  return { edits, notes };
}

// ------------------------------------------------- unexecutable rate (W3)
//
// ROADMAP (2026-12-06 meta-watch): bench summaries should report the
// per-leg unexecutable-tool-call rate (repair failures / total calls)
// beside pass@1 — Flint's maker 0.1% vs field 15.6% is a
// harness/context effect RA must measure on its own profiles.
//
// Two honest levels:
// - repairFailureRate: CALL-level, exact — over repair attempts
//   (attempted calls only; prose is not a failed call). This is the
//   ROADMAP definition. The runner exports per-call counts into
//   bench rows since 2026-12-09 (wiring RepairTotals → TaskResult →
//   BenchRow.toolCallAttempts/Failures → legExactUnexecutableRate);
//   rows without counts (recorded lane, pre-2026-12-09 summaries)
//   report the exact rate as unmeasured, never as 0%.
// - legUnexecutableRate: ROW-level proxy over bench rows —
//   tool-call-malformed rows / clean rows (provider-error rows
//   excluded, infra is not unexecutability). Labelled a proxy
//   wherever reported; never presented as the call-level rate.

export interface RepairAttempt {
  /** The reply attempted a tool call (wiring.attemptedToolCall). */
  attempted: boolean;
  /** Repair produced executable RA tool text. */
  ok: boolean;
}

export interface UnexecutableRate {
  /** Attempted calls (call-level) or clean rows (row-level). */
  total: number;
  /** Attempts that never became executable tool text. */
  failed: number;
  /** failed/total; null when total is 0 (no measurement, not 0%). */
  rate: number | null;
}

/** Call-level unexecutable rate over repair attempts. Exact. */
export function repairFailureRate(attempts: RepairAttempt[]): UnexecutableRate {
  const tried = attempts.filter((a) => a.attempted);
  const failed = tried.filter((a) => !a.ok).length;
  return { total: tried.length, failed, rate: tried.length ? failed / tried.length : null };
}

export interface LegRowLike {
  failureClass?: string;
}

export interface LegCallRowLike {
  toolCallAttempts?: number;
  toolCallFailures?: number;
}

/**
 * Call-level exact rate per leg from bench-row counters. Rows that
 * carry no counters are unmeasured and excluded; when no row measured
 * anything the rate is null (unmeasured, not 0%).
 */
export function legExactUnexecutableRate(rows: LegCallRowLike[]): UnexecutableRate {
  let total = 0;
  let failed = 0;
  for (const r of rows) {
    if (typeof r.toolCallAttempts !== "number") continue;
    total += r.toolCallAttempts;
    failed += r.toolCallFailures ?? 0;
  }
  return { total, failed, rate: total ? failed / total : null };
}

/** Row-level proxy: tool-call-malformed rows / clean rows per leg. */
export function legUnexecutableRate(rows: LegRowLike[]): UnexecutableRate {
  const clean = rows.filter((r) => !isInfraFailureClass(r.failureClass));
  const failed = clean.filter((r) => r.failureClass === "tool-call-malformed").length;
  return { total: clean.length, failed, rate: clean.length ? failed / clean.length : null };
}

/** Apply dotted-field edits to a profile clone. Unknown fields throw. */
export function applyEdits(profile: HarnessProfile, edits: ProfileEdit[]): HarnessProfile {
  const out: HarnessProfile = JSON.parse(JSON.stringify(profile)) as HarnessProfile;
  for (const e of edits) {
    const parts = e.field.split(".");
    let node: Record<string, unknown> = out as unknown as Record<string, unknown>;
    for (let i = 0; i < parts.length - 1; i++) {
      const next = node[parts[i]!];
      if (!next || typeof next !== "object") throw new Error(`applyEdits: field ${e.field} does not resolve on profile ${profile.id}`);
      node = next as Record<string, unknown>;
    }
    const leaf = parts[parts.length - 1]!;
    if (!(leaf in node)) throw new Error(`applyEdits: field ${e.field} does not resolve on profile ${profile.id}`);
    node[leaf] = e.to;
  }
  return out;
}
