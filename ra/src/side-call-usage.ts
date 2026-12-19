// Side-call usage accounting (ROADMAP 509 residual): tribunal model
// review, mentor escalation and compaction summarization are real
// provider calls inside a run. They already charged the provider-spend
// ledger, but their tokens/cost never entered the run totals — so
// TaskResult tokens, --max-budget-usd, long-horizon caps and bench
// rows understated spend (invisible spend, the thing 509 exists to
// kill). Every side call now appends here exactly once.
//
// Honesty rules mirror the main loop: provider-reported usage wins;
// absent usage falls back to the chars/4 estimate and flags the run
// estimated. Hostile usage shapes (NaN, negative, fractional, huge)
// are sanitized, never trusted raw. Cost is priced from the table via
// estimateCost — an unpriced model prices 0, same as the main loop.

import { estimateCost, estimateTokensFromChars } from "../../anubis/src/cost.ts";

export interface UsageTotals {
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  estimated: boolean;
}

export interface SideCallUsage {
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  estimated: boolean;
}

const MAX_TOKENS = Number.MAX_SAFE_INTEGER;

function cleanTokens(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.min(Math.ceil(value), MAX_TOKENS);
}

/**
 * Append one side call's spend to the run totals (no-op without a
 * totals sink, e.g. a bare executeTaskAgent call). Returns what was
 * appended, or null when there was nowhere to append it.
 */
export function appendSideCallUsage(
  totals: UsageTotals | undefined,
  call: {
    model: string;
    usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
    promptChars: number;
    contentChars: number;
  },
): SideCallUsage | null {
  if (!totals) return null;
  const reportedIn = cleanTokens(call.usage?.prompt_tokens);
  const reportedOut = cleanTokens(call.usage?.completion_tokens);
  const estimated = reportedIn === null || reportedOut === null;
  const tokensIn = reportedIn ?? estimateTokensFromChars(Math.max(0, call.promptChars || 0));
  const tokensOut = reportedOut ?? estimateTokensFromChars(Math.max(0, call.contentChars || 0));
  const costUsd = estimateCost(call.model, tokensIn, tokensOut);
  totals.tokensIn = Math.min(totals.tokensIn + tokensIn, MAX_TOKENS);
  totals.tokensOut = Math.min(totals.tokensOut + tokensOut, MAX_TOKENS);
  totals.costUsd += Number.isFinite(costUsd) && costUsd > 0 ? costUsd : 0;
  if (estimated) totals.estimated = true;
  return { tokensIn, tokensOut, costUsd, estimated };
}

/**
 * ROADMAP 509 residual: a side call that pushes the run over
 * --max-budget-usd must surface at that side call, not at the next
 * main-turn accounting point (which would spend one more main turn
 * first — or, on the DONE turn, never surface at all). Pure breach
 * check shared by the main loop and every side-call append site.
 * Breach = strictly over, matching the main loop (exactly-at-cap is
 * allowed). No cap / no totals / non-finite cap = no breach claim.
 */
export function budgetBreachMessage(
  totals: UsageTotals | undefined,
  maxBudgetUsd: number | undefined,
  context?: string,
): string | null {
  if (!totals || maxBudgetUsd === undefined || !Number.isFinite(maxBudgetUsd)) return null;
  if (!(totals.costUsd > maxBudgetUsd)) return null;
  const where = context ? ` during ${context}` : "";
  return `budget exceeded${where}: run cost $${totals.costUsd.toFixed(4)} exceeds --max-budget-usd $${maxBudgetUsd} (tokens in ${totals.tokensIn}, out ${totals.tokensOut}). Next: raise the cap, or narrow the task.`;
}
