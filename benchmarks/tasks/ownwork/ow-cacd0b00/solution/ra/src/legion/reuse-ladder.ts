// Reuse-first builder layer (P4.11, Ponytail-informed).
//
// The ladder concept — reuse before writing — comes from Ponytail
// (DietrichGebert/ponytail, MIT; v5 measured −53% code / −26% cost on
// its own bench). RA writes its own prompt text for the same idea and
// ships it as an OPTIONAL harness layer: default-on only if RA's own
// A/B (benchmarks/ponytail-ab.ts) earns it. No Ponytail code or text
// is copied here.

export const REUSE_LADDER = [
  "Reuse ladder — work down it in order, stop at the first rung that solves the task:",
  "1. Map before writing: find the existing callers, tests, and config for the area you will touch.",
  "2. Reuse an existing function/module if one already does the job; extend it before adding a sibling.",
  "3. Prefer the standard library / platform API over a new dependency or a hand-rolled helper.",
  "4. Delete or simplify before adding: the smallest change that passes the tests wins.",
  "5. Write new code only for what no rung above covers, in the codebase's existing style.",
  "End your reply with two lines: 'Skipped: …' and 'Not checked: …' — name what you deliberately",
  "left alone and what you did not verify, so the lead can route follow-up instead of guessing.",
].join("\n");

export interface ReuseLayerOptions {
  enabled: boolean;
}

/** Append the reuse ladder to a builder system prompt when enabled. */
export function applyReuseLadder(systemPrompt: string, opts: ReuseLayerOptions): string {
  if (!opts.enabled) return systemPrompt;
  return `${systemPrompt}\n\n${REUSE_LADDER}`;
}
