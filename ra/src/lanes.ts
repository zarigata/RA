// lanes.ts — feverdream lane policy (director order 2026-12-04).
//
// Two lanes share one gateway (https://ia.feverdream.cloud/v1):
//   leverage — Opus 5 only: architecture, hard debugging, final
//              synthesis, bench frontier cells. Never volume.
//   volume   — free gateway models + Ollama: scans, summaries,
//              routine fixes, critics, drafting.
// Usage-aware routing (P5.1) paces by lane: per-lane usage vs its
// window, big waves after resets, graceful degradation to free/local
// lanes near caps. Accounting therefore attributes every run to a
// lane from day one (P5.6), so P5.1 can pace without re-instrumenting.
// Full policy: docs/PROVIDERS.md.

export type Lane = "leverage" | "volume";

/** Models pinned to the leverage lane by id pattern (Opus 5 family). */
const LEVERAGE_PATTERN = /opus[-_. ]?5/i;

/** Extra leverage model ids from RA_LEVERAGE_MODELS (comma-separated). */
function leverageOverrides(): Set<string> {
  return new Set((process.env.RA_LEVERAGE_MODELS ?? "").split(",").map((s) => s.trim()).filter(Boolean));
}

/** The lane a model belongs to. Unknown/free/local models are volume. */
export function laneForModel(model: string): Lane {
  if (leverageOverrides().has(model)) return "leverage";
  return LEVERAGE_PATTERN.test(model) ? "leverage" : "volume";
}

/** Per-lane token totals, split by provenance (measured vs estimated). */
export interface LaneUsage {
  tokensIn: number;
  tokensOut: number;
  estimatedTokensIn: number;
  estimatedTokensOut: number;
}

export const emptyLaneUsage = (): LaneUsage => ({ tokensIn: 0, tokensOut: 0, estimatedTokensIn: 0, estimatedTokensOut: 0 });

/** Attribute one card/run's tokens to its lane bucket. */
export function attributeUsage(
  byLane: Record<Lane, LaneUsage>,
  model: string,
  tokensIn: number,
  tokensOut: number,
  estimated: boolean,
): void {
  const bucket = byLane[laneForModel(model)];
  if (estimated) {
    bucket.estimatedTokensIn += tokensIn;
    bucket.estimatedTokensOut += tokensOut;
  } else {
    bucket.tokensIn += tokensIn;
    bucket.tokensOut += tokensOut;
  }
}
