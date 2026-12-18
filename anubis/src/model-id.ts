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
export function isClaudeModel(configured: string): boolean {
  return /^(claude|anthropic)\//i.test(configured);
}
