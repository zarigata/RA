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
  const id = declaredId.toLowerCase();
  const declaresClaude = ANTHROPIC_NEEDLES.some((n) => id.includes(n));
  const reasons: string[] = [];
  let suspectedFamily: string | null = null;
  let strength: "strong" | "weak" = "weak";

  if (signals.ownedBy) {
    const ownerFamily = familyOf(signals.ownedBy);
    if (declaresClaude && ownerFamily && ownerFamily !== "anthropic") {
      suspectedFamily = ownerFamily;
      strength = "strong";
      reasons.push(`gateway reports owned_by "${signals.ownedBy}" (${ownerFamily}) for a Claude-declared id`);
    } else if (ownerFamily && !id.includes(ownerFamily.split("-")[0]!) && !declaresClaude) {
      suspectedFamily = ownerFamily;
      strength = "strong";
      reasons.push(`gateway reports owned_by "${signals.ownedBy}" (${ownerFamily}) but the id does not name that family`);
    }
  }

  if (declaresClaude && signals.contextWindow != null) {
    const matches = CLAUDE_WINDOWS.some((w) => Math.abs(signals.contextWindow! - w) / w <= 0.1);
    if (!matches) {
      strength = "strong";
      suspectedFamily ??= "non-anthropic";
      reasons.push(`context window ${signals.contextWindow.toLocaleString()} matches no known Claude window (200k / 1M)`);
    }
  }

  if (declaresClaude && !signals.ownedBy && signals.providerName && signals.providerName.toLowerCase() !== "anthropic" && signals.providerName.toLowerCase() !== "claude") {
    reasons.push(`Claude-declared id served by provider "${signals.providerName}" with no owned_by metadata — identity unverifiable`);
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

/** Look up a user-declared assumption for a served model id. */
export function assumedModelFor(
  declaredId: string,
  identity: IdentityConfig | undefined,
): string | undefined {
  if (!identity?.assume) return undefined;
  const bare = declaredId.includes("/") ? declaredId.slice(declaredId.lastIndexOf("/") + 1) : declaredId;
  return identity.assume[declaredId] ?? identity.assume[bare];
}
