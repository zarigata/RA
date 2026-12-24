// Task tier classifier — extends anubis intent

import { detectIntent, type Intent } from "../../anubis/src/intent.ts";

export type TaskTier = "meta" | "light" | "heavy" | "code";

/** W1-m direct entry bounds (PROVISIONAL, 2026-12-24 loop 1946Z):
 *  classifyTier raw-threw on null/numeric text (text.toLowerCase)
 *  and lowercased+regex-scanned unbounded input (5 MB probe), while
 *  detectIntent already scans a bounded head. tierModel returned
 *  inherited prototype members for junk tiers ("toString" ->
 *  function), raw-threw on hostile getters/proxies, and passed
 *  junk/huge/empty model values and fallbacks through verbatim.
 *  Fix: non-string text is absent, heavy scan shares intent's
 *  8,192-char head window; tier lookup is own-property only over
 *  the four known tiers, model/fallback must be non-empty strings
 *  within the 1,024-char model cap (mirrors AIRGAP_MODEL_MAX_CHARS;
 *  oversize falls back, never truncates to a wrong model). Normal
 *  prompts/models byte-identical. */
export const TIER_SCAN_MAX_CHARS = 8_192;
export const TIER_MODEL_MAX_CHARS = 1_024;
export const TIER_DEFAULT_MODEL = "ollama-lan/qwen3.8:latest";
const KNOWN_TIERS: ReadonlySet<string> = new Set(["meta", "light", "heavy", "code"]);

const saneModel = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 && v.length <= TIER_MODEL_MAX_CHARS ? v : undefined;

export function classifyTier(text: string, slashCmd?: string): TaskTier {
  if (slashCmd === "plan" || slashCmd === "help" || slashCmd === "roles" || slashCmd === "cost") return "meta";
  if (slashCmd === "code" || slashCmd === "moa" || slashCmd === "pipeline") return "code";
  if (slashCmd === "review" || slashCmd === "critique" || slashCmd === "docs") return "light";

  const head = typeof text === "string" ? text.slice(0, TIER_SCAN_MAX_CHARS) : "";
  const intent = detectIntent(head);
  const t = head.toLowerCase();
  if (/\b(architect|refactor entire|multi-file|migrate|rewrite)\b/.test(t)) return "heavy";
  if (intent === "code" || intent === "debug") return "code";
  if (intent === "plan") return "light";
  if (intent === "review" || intent === "docs" || intent === "question") return "meta";
  return "light";
}

export function tierModel(tier: TaskTier, tierModels?: Record<string, string>, fallback = TIER_DEFAULT_MODEL): string {
  const fb = saneModel(fallback) ?? TIER_DEFAULT_MODEL;
  if (typeof tier !== "string" || !KNOWN_TIERS.has(tier)) return fb;
  let configured: unknown;
  try {
    if (tierModels && typeof tierModels === "object" &&
        Object.prototype.hasOwnProperty.call(tierModels, tier)) {
      configured = tierModels[tier];
    }
  } catch { return fb; }
  return saneModel(configured) ?? fb;
}

export { detectIntent, enhancePrompt } from "../../anubis/src/intent.ts";
export type { Intent };
