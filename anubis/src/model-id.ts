// src/model-id.ts — configured-model-id routing predicates (leaf).
//
// Single source for "which wire does this configured id ride", shared
// by the client router (ollama.ts pickClientForModel) and callers
// that stamp run facts without constructing a client (bench meta,
// `ra harness config` resolved-config output cap, P11.4). Leaf module:
// no imports, so stamping never pulls the client chain.

/** claude/* and anthropic/* configured ids route to the native
 * Anthropic Messages client (max_tokens required on that wire);
 * every other prefix rides OpenAI-compat or native Ollama. */
export function isClaudeModel(configured: unknown): boolean {
  // W1-m entry bound (PROVISIONAL): regex .test coerces junk —
  // Symbol/hostile-toString threw, an object stringifying to
  // "claude/x" routed Anthropic. Non-strings never route there;
  // normal ids byte-identical.
  return typeof configured === "string" && /^(claude|anthropic)\//i.test(configured);
}
