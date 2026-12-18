// System-instruction policy (P11.3 residual): opt-in replacement
// for the role-prompt head of a run's system text — the live
// enforcement seam for the prompt ablation variable. Before this,
// a prompt variant moved systemPrompt.* in resolved-config but the
// bench seam dropped it, so the variant would silently run the
// default instruction under its variant label.
//
// Arms (opt-in only; unset = current behaviour byte-identical):
// - set: replaces ONLY loadAgentPrompt(role) in system assembly;
//   access-mode, language directive, project memory, project
//   files, and the tool hint stay pinned exactly as before.
// - unset: role prompt head, run record unchanged.
//
// The raw text is operator-supplied measurement config: it may
// ride local bench artifacts (scaffoldPolicies stamps) so a run
// is reproducible, but version suffixes, resolved-config, and the
// run record carry hash+chars only, never the text.

import { createHash } from "node:crypto";

/** Cap shared with the ablation planner (its MAX_PROMPT_CHARS
 * re-exports this — one source, no cycle: this module is a leaf). */
export const MAX_SYSTEM_INSTRUCTION_CHARS = 8_000;

/**
 * Validate an opt-in system instruction by name. Unset stays
 * unset (undefined = not opted in, current behaviour, run record
 * unchanged); a present-but-hostile value (wrong type, empty or
 * whitespace-only, over the cap) is REFUSED — never coerced or
 * truncated, which would mislabel the run record. The refusal
 * names type/length only, never echoes the raw text (it could be
 * secret-shaped). Valid text returns verbatim (no trim mutation).
 */
export function resolveSystemInstruction(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new Error(
      `Invalid systemInstruction: ${Array.isArray(value) ? "array" : typeof value} (expected a non-empty string of at most ${MAX_SYSTEM_INSTRUCTION_CHARS} chars)`,
    );
  }
  if (!value.trim()) {
    throw new Error(
      `Invalid systemInstruction: empty/whitespace-only string (${value.length} chars; expected a non-empty string of at most ${MAX_SYSTEM_INSTRUCTION_CHARS} chars)`,
    );
  }
  if (value.length > MAX_SYSTEM_INSTRUCTION_CHARS) {
    throw new Error(
      `Invalid systemInstruction: string of ${value.length} chars (max ${MAX_SYSTEM_INSTRUCTION_CHARS})`,
    );
  }
  return value;
}

/** Hash+chars stamp for records/suffixes — raw text never stamps.
 * sha256 prefix slice matches resolved-config's systemPrompt stamp. */
export function systemInstructionFingerprint(text: string): { sha256: string; chars: number } {
  return {
    sha256: createHash("sha256").update(text).digest("hex").slice(0, 16),
    chars: text.length,
  };
}
