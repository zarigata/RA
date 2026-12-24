// src/thinking-budget.ts — Anthropic extended-thinking budget leaf.
//
// Single source for: the provider-config thinking shapes
// (`provider.claude.models.<model>.thinking` / `options.thinking`),
// the budget validity band, and the max_tokens companion rule — so
// the wire builder (anthropic.ts), the agent effort seam, and the
// resolved-config settings record (P11.4) can never disagree on the
// cap a run actually sends. Leaf module: no client/config imports,
// config values are `unknown` (user/hostile input, never trusted).

import { ANTHROPIC_DEFAULT_MAX_TOKENS } from "./context-limits.ts";
import { safeGet } from "./truncate.ts";

/** Anthropic requires thinking budgets of at least 1024 tokens. */
export const MIN_THINKING_BUDGET = 1024;

/** Budget used when config says just `thinking: true`. */
export const DEFAULT_THINKING_BUDGET = 4096;

/** PROVISIONAL validity ceiling: a budget past this cannot ride any
 * current Claude window, so it is a misconfiguration — the wire
 * builder refuses it by name instead of sending an absurd cap, and
 * the settings record never stamps it as a plausible limit. */
export const MAX_THINKING_BUDGET = 262_144;

/** A thinking budget the wire would accept (before the max_tokens
 * companion): integer inside the validity band. */
export function validThinkingBudget(n: unknown): number | null {
  return typeof n === "number" && Number.isInteger(n)
    && n >= MIN_THINKING_BUDGET && n <= MAX_THINKING_BUDGET
    ? n
    : null;
}

/**
 * The max_tokens a native Anthropic request actually sends.
 * An explicit caller cap wins verbatim (floored). With no explicit
 * cap, a valid thinking budget rides with the default headroom as
 * its companion (budget + 8192) — the same rule the agent's effort
 * seam always used; provider-config thinking previously got the
 * bare default, so a budget >= 8192 crashed every call at request
 * build and a smaller one silently ate the reply headroom.
 * No cap and no valid budget: the client default.
 */
/** PROVISIONAL ceiling for an explicit caller cap: past any current
 *  Claude output window, so larger is misconfiguration/hostile —
 *  clamped, never sent as Infinity/absurd gate math (W1-m). */
export const MAX_SENT_MAX_TOKENS = 1_048_576;

export function anthropicSentMaxTokens(opts: {
  maxTokens?: number;
  thinkingBudget?: number;
}): number {
  // Entry bounds (W1-m, 2026-12-24): junk opts threw, Infinity /
  // 1e308 / string caps passed through, 0.5 floored to a wire-
  // invalid 0. Only a finite numeric cap >= 1 wins (clamped);
  // anything else degrades to the companion/default rule.
  const cap = safeGet(opts, "maxTokens");
  if (typeof cap === "number" && Number.isFinite(cap) && Math.floor(cap) >= 1) {
    return Math.min(Math.floor(cap), MAX_SENT_MAX_TOKENS);
  }
  const budget = validThinkingBudget(safeGet(opts, "thinkingBudget"));
  return budget !== null ? budget + ANTHROPIC_DEFAULT_MAX_TOKENS : ANTHROPIC_DEFAULT_MAX_TOKENS;
}

export interface AnthropicThinkingConfig {
  /** Requested thinking budget in tokens (>= 1024, < max_tokens). */
  budgetTokens: number;
  /** Where the budget came from (error messages name the misconfigured spot). */
  source: string;
}

/** Structural slice of a provider block the thinking reader needs. */
export interface ThinkingProviderDef {
  options?: { thinking?: unknown } | null;
  models?: Record<string, unknown> | null;
}

/**
 * Resolve the extended-thinking budget for one model from provider config:
 * `provider.claude.models.<model>.thinking` (true | number | {budget_tokens})
 * wins over the provider-level `options.thinking`. Nothing configured → null
 * (thinking is opt-in: it bills output tokens). Pure — unit-tested.
 * ponytail: config booleans/numbers only — no string ("high"/"medium")
 * effort aliases; map those in config if they ever matter.
 */
export function thinkingBudgetFor(model: string, def?: ThinkingProviderDef | null): AnthropicThinkingConfig | null {
  const read = (v: unknown, source: string): AnthropicThinkingConfig | null => {
    if (v === true) return { budgetTokens: DEFAULT_THINKING_BUDGET, source };
    if (typeof v === "number" && Number.isFinite(v)) return { budgetTokens: v, source };
    if (v && typeof v === "object") {
      const n = safeGet(v, "budget_tokens");
      if (typeof n === "number" && Number.isFinite(n)) return { budgetTokens: n, source };
    }
    return null;
  };
  // Entry bounds (W1-m, 2026-12-24): hostile getters on def/models/
  // entry threw raw, inherited model entries leaked, and the model
  // id rode unbounded/newline-bearing into the source label error
  // messages quote. Unreadable reads as absent; own entries only;
  // label flattened + capped. Numeric budgets still pass through
  // verbatim — the wire builder refuses invalid ones by name.
  const label = (typeof model === "string" ? model : "")
    .slice(0, 128).replace(/[\u0000-\u001f\u007f]+/g, " ");
  const models = safeGet(def, "models");
  let entry: unknown;
  if (models && typeof models === "object" && !Array.isArray(models)
    && typeof model === "string" && model.length <= 512) {
    try { entry = Object.hasOwn(models, model) ? safeGet(models, model) : undefined; }
    catch { entry = undefined; }
  }
  const entryThinking = entry && typeof entry === "object" ? safeGet(entry, "thinking") : undefined;
  return read(entryThinking, `provider model entry thinking (${label})`)
    ?? read(safeGet(safeGet(def, "options"), "thinking"), "provider options thinking");
}

/**
 * The provider-config thinking budget in force for a configured
 * `claude/*` / `anthropic/*` model id, or null. Mirrors
 * resolveAnthropicClient routing (provider key = id prefix, model
 * entry keyed by the bare id). Only a VALID budget returns: a
 * misconfigured one fails at request build by name, so callers
 * stamping records must never present it as the cap in force.
 * Hostile provider blocks (non-object, arrays, huge strings in
 * numeric spots) resolve to null, never throw.
 */
export function providerThinkingBudgetTokens(
  providers: unknown,
  configuredModel: string,
): number | null {
  if (!providers || typeof providers !== "object" || Array.isArray(providers)) return null;
  if (typeof configuredModel !== "string" || configuredModel.length > 512) return null;
  const slash = configuredModel.indexOf("/");
  if (slash <= 0) return null;
  const provider = configuredModel.slice(0, slash).toLowerCase();
  if (provider !== "claude" && provider !== "anthropic") return null;
  let def: unknown;
  try { def = Object.hasOwn(providers, provider) ? safeGet(providers, provider) : undefined; }
  catch { return null; }
  if (!def || typeof def !== "object" || Array.isArray(def)) return null;
  const bare = configuredModel.slice(slash + 1);
  return validThinkingBudget(thinkingBudgetFor(bare, def as ThinkingProviderDef)?.budgetTokens);
}
