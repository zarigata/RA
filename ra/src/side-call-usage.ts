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
// W1-m entry bounds (PROVISIONAL): hostile totals/call shapes degrade
// honestly instead of throwing into the agent loop or poisoning the
// budget ledger with NaN/Infinity (which would never breach a cap).
const MAX_MODEL_CHARS = 512;
const MAX_CONTEXT_CHARS = 128;

function safeGet(obj: unknown, key: string): unknown {
  try {
    return obj !== null && (typeof obj === "object" || typeof obj === "function")
      ? (obj as Record<string, unknown>)[key]
      : undefined;
  } catch { return undefined; }
}
function cleanTotal(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.min(value, MAX_TOKENS) : 0;
}
function safeSet(obj: object, key: string, value: unknown): void {
  try { (obj as Record<string, unknown>)[key] = value; } catch { /* frozen sink: append still reported */ }
}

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
  if (!totals || typeof totals !== "object") return null;
  const usage = safeGet(call, "usage");
  const reportedIn = cleanTokens(safeGet(usage, "prompt_tokens"));
  const reportedOut = cleanTokens(safeGet(usage, "completion_tokens"));
  const estimated = reportedIn === null || reportedOut === null;
  const chars = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
  const tokensIn = reportedIn ?? estimateTokensFromChars(chars(safeGet(call, "promptChars")));
  const tokensOut = reportedOut ?? estimateTokensFromChars(chars(safeGet(call, "contentChars")));
  const rawModel = safeGet(call, "model");
  const model = typeof rawModel === "string" ? rawModel.slice(0, MAX_MODEL_CHARS) : "";
  const costUsd = estimateCost(model, tokensIn, tokensOut);
  safeSet(totals, "tokensIn", Math.min(cleanTotal(safeGet(totals, "tokensIn")) + tokensIn, MAX_TOKENS));
  safeSet(totals, "tokensOut", Math.min(cleanTotal(safeGet(totals, "tokensOut")) + tokensOut, MAX_TOKENS));
  safeSet(totals, "costUsd", Math.min(cleanTotal(safeGet(totals, "costUsd")) + (Number.isFinite(costUsd) && costUsd > 0 ? costUsd : 0), MAX_TOKENS));
  if (estimated) safeSet(totals, "estimated", true);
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
  if (!totals || typeof totals !== "object" || typeof maxBudgetUsd !== "number" || !Number.isFinite(maxBudgetUsd) || maxBudgetUsd < 0) return null;
  const costUsd = cleanTotal(safeGet(totals, "costUsd"));
  if (!(costUsd > maxBudgetUsd)) return null;
  const where = typeof context === "string" && context ? ` during ${context.slice(0, MAX_CONTEXT_CHARS)}` : "";
  return `budget exceeded${where}: run cost $${costUsd.toFixed(4)} exceeds --max-budget-usd $${maxBudgetUsd} (tokens in ${cleanTotal(safeGet(totals, "tokensIn"))}, out ${cleanTotal(safeGet(totals, "tokensOut"))}). Next: raise the cap, or narrow the task.`;
}
