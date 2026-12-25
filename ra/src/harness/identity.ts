// Fake-Claude identity resolution (P6.4, director order 2026-12-05).
//
// Some gateways serve models that call themselves "Claude" but are
// really Qwen (or other) models underneath. Harness tuning is
// per-model, so resolving a fake Claude to the Claude profile tunes
// the wrong loop. Two mechanisms, in priority order:
//
// 1. User declaration wins: `--assume-model <real-id>` / config
//    `identity: { assume: { "<declared>": "<real-id>" } }` resolves
//    the ASSUMED model's profile, labelled source "assumed".
// 2. Automatic suspicion (labelled, never overriding): heuristics
//    over the served id + gateway metadata produce
//    "suspected: <family> (inferred)" warnings in probe output and
//    `ra harness resolve`. Inference advises; only the user decides.
//
// Entry bounds (W1-m, loop 1546Z): every input here crosses a
// trust boundary — served ids + owned_by/context metadata are
// gateway-controlled, the assume map is config-file data. Hostile
// shapes must degrade to "no suspicion / no assumption", never
// throw raw, never smuggle terminal escapes or unbounded text
// into the label, and never leak prototype members as a model id
// (a served id "constructor" with an empty assume map used to
// return the Object constructor function as the assumed model).

export interface IdentitySignals {
  /** Gateway-reported owner (`owned_by` in /models payloads). */
  ownedBy?: string;
  /** Gateway-reported context window, when the payload carries one. */
  contextWindow?: number;
  /** Provider block name serving the model (e.g. "feverdream"). */
  providerName?: string;
}

export interface IdentitySuspicion {
  suspectedFamily: string;
  /** "strong" = metadata contradicts the declared identity; "weak" = unverifiable. */
  strength: "strong" | "weak";
  reasons: string[];
  label: string;
}

const ANTHROPIC_NEEDLES = ["claude", "opus", "sonnet", "haiku", "fable"];
/** Real Claude windows RA knows: 200k standard, 1M long-context. */
const CLAUDE_WINDOWS = [200_000, 1_000_000];
const FAMILY_NEEDLES: Array<{ family: string; needles: string[] }> = [
  { family: "qwen", needles: ["qwen"] },
  { family: "deepseek", needles: ["deepseek"] },
  { family: "zhipu-glm", needles: ["glm", "zhipu"] },
  { family: "moonshot-kimi", needles: ["kimi", "moonshot"] },
  { family: "minimax", needles: ["minimax"] },
  { family: "openai", needles: ["openai", "gpt"] },
  { family: "google", needles: ["google", "gemini", "gemma"] },
  { family: "meta", needles: ["meta", "llama"] },
  { family: "mistral", needles: ["mistral"] },
];

/** Caps (PROVISIONAL): real ids/owners/providers are tens of chars;
 * the caps only bound hostile gateway/config text. */
const MAX_ID_CHARS = 512;
const MAX_SIGNAL_CHARS = 128;
/** Largest context window treated as metadata at all (100M tokens
 * is far past any served window; beyond it is junk, not evidence). */
const MAX_CONTEXT_WINDOW = 100_000_000;

/** Strip control chars / collapse whitespace / cap — gateway text
 * must never smuggle terminal escapes or unbounded text into a
 * suspicion label. Non-strings and empties read as absent. */
function cleanSignal(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_SIGNAL_CHARS);
  return cleaned || undefined;
}

function familyOf(text: string): string | null {
  const t = text.toLowerCase();
  for (const f of FAMILY_NEEDLES) if (f.needles.some((n) => t.includes(n))) return f.family;
  return null;
}

/**
 * Suspicion heuristics for a declared model id. Returns null when
 * nothing contradicts the declared identity. Never resolves or
 * overrides — the label is the product.
 */
export function suspectIdentity(declaredId: string, signals: IdentitySignals = {}): IdentitySuspicion | null {
  if (typeof declaredId !== "string" || !declaredId) return null;
  const sig: IdentitySignals = signals && typeof signals === "object" ? signals : {};
  const id = declaredId.slice(0, MAX_ID_CHARS).toLowerCase();
  const declaresClaude = ANTHROPIC_NEEDLES.some((n) => id.includes(n));
  const ownedBy = cleanSignal(sig.ownedBy);
  const providerName = cleanSignal(sig.providerName);
  // Junk context metadata (NaN/Infinity/negative/non-number/absurd)
  // proves nothing about identity — it is ignored, never upgraded
  // to a strong suspicion.
  const contextWindow =
    typeof sig.contextWindow === "number" &&
    Number.isFinite(sig.contextWindow) &&
    sig.contextWindow > 0 &&
    sig.contextWindow <= MAX_CONTEXT_WINDOW
      ? sig.contextWindow
      : undefined;
  const reasons: string[] = [];
  let suspectedFamily: string | null = null;
  let strength: "strong" | "weak" = "weak";

  if (ownedBy) {
    const ownerFamily = familyOf(ownedBy);
    if (declaresClaude && ownerFamily && ownerFamily !== "anthropic") {
      suspectedFamily = ownerFamily;
      strength = "strong";
      reasons.push(`gateway reports owned_by "${ownedBy}" (${ownerFamily}) for a Claude-declared id`);
    } else if (ownerFamily && !id.includes(ownerFamily.split("-")[0]!) && !declaresClaude) {
      suspectedFamily = ownerFamily;
      strength = "strong";
      reasons.push(`gateway reports owned_by "${ownedBy}" (${ownerFamily}) but the id does not name that family`);
    }
  }

  if (declaresClaude && contextWindow != null) {
    const matches = CLAUDE_WINDOWS.some((w) => Math.abs(contextWindow - w) / w <= 0.1);
    if (!matches) {
      strength = "strong";
      suspectedFamily ??= "non-anthropic";
      reasons.push(`context window ${contextWindow.toLocaleString()} matches no known Claude window (200k / 1M)`);
    }
  }

  if (declaresClaude && !ownedBy && providerName && providerName.toLowerCase() !== "anthropic" && providerName.toLowerCase() !== "claude") {
    reasons.push(`Claude-declared id served by provider "${providerName}" with no owned_by metadata — identity unverifiable`);
    suspectedFamily ??= "unverifiable";
  }

  if (!reasons.length || !suspectedFamily) return null;
  return {
    suspectedFamily,
    strength,
    reasons,
    label: `suspected: ${suspectedFamily} (inferred, ${strength}) — ${reasons.join("; ")}. Declare the real model with --assume-model or provider identity config to resolve its profile.`,
  };
}

/** Config shape: provider.<name>.identity.assume = { declared: real }. */
export interface IdentityConfig {
  assume?: Record<string, string>;
}

/** A usable assumed model id: bounded string, no control chars.
 * Anything else in config is a typo/hostile shape, not a model. */
function cleanAssumed(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_ID_CHARS) return undefined;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
  return trimmed;
}

/** Look up a user-declared assumption for a served model id. */
export function assumedModelFor(
  declaredId: string,
  identity: IdentityConfig | undefined,
): string | undefined {
  if (typeof declaredId !== "string" || !declaredId || declaredId.length > MAX_ID_CHARS) return undefined;
  const assume = identity && typeof identity === "object" ? identity.assume : undefined;
  // Plain map only: arrays/strings index into junk ("0", "length"),
  // and inherited members must never resolve — own keys only, so a
  // served id "constructor"/"toString"/"__proto__" with no explicit
  // user mapping assumes nothing.
  if (!assume || typeof assume !== "object" || Array.isArray(assume)) return undefined;
  const bare = declaredId.includes("/") ? declaredId.slice(declaredId.lastIndexOf("/") + 1) : declaredId;
  if (Object.hasOwn(assume, declaredId)) return cleanAssumed(assume[declaredId]);
  if (bare !== declaredId && Object.hasOwn(assume, bare)) return cleanAssumed(assume[bare]);
  return undefined;
}
