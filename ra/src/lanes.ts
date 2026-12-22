// lanes.ts — feverdream lane policy (director order 2026-12-04).
//
// Director policy, verbatim: "Opus 5 = leverage only (architecture,
// hard debugging, final synthesis, bench frontier cells — never
// volume); free gateway models + Ollama carry volume (scans,
// summaries, routine fixes, critics, drafting). Usage-aware routing:
// per-lane usage vs window tracked, big waves paced after resets,
// budgets enforced before spawn, near-cap work degrades to
// free/local lanes, a run never fails mid-flight from a window cap."
//
// Three accounting lanes:
//   leverage — Opus 5 family only (the scarce lane; window-capped).
//   volume   — free gateway models (window-capped, generous).
//   local    — Ollama/LAN/local servers (own hardware; tracked
//              separately, uncapped by default).
// P5.1-prep: usage-lanes.ts persists per-lane windows; router-lanes.ts
// routes by lane state. Full policy: docs/PROVIDERS.md.

export type Lane = "leverage" | "volume" | "local";

export const LANES: readonly Lane[] = ["leverage", "volume", "local"];

/** Models pinned to the leverage lane by id pattern (Opus 5 family).
 * P6.1: feverdream's codder-claude-* lane (gateway-claimed Claude
 * Opus/Sonnet 5.5) is leverage too — scarce gateway capacity, never
 * volume. Identity stays labelled suspected/assumed (provider-probe). */
const LEVERAGE_PATTERN = /opus[-_. ]?5|codder-claude/i;

/** Local-server model ids (own hardware). Ollama *Cloud* is a hosted
 *  subscription lane, not local — it stays volume. */
const LOCAL_PATTERN = /^(ollama-lan|ollama|lmstudio|llamacpp)([-/:]|$)/i;
const CLOUD_OLLAMA_PATTERN = /^ollama-cloud([/:]|$)/i;

/** Extra leverage model ids from RA_LEVERAGE_MODELS (comma-separated). */
function leverageOverrides(): Set<string> {
  return new Set((process.env.RA_LEVERAGE_MODELS ?? "").split(",").map((s) => s.trim()).filter(Boolean));
}

/** Extra local model ids from RA_LOCAL_MODELS (comma-separated). */
function localOverrides(): Set<string> {
  return new Set((process.env.RA_LOCAL_MODELS ?? "").split(",").map((s) => s.trim()).filter(Boolean));
}

/** The lane a model belongs to. Unknown/free gateway models are volume.
 * Hostile shapes (W1-m): non-string/empty is unknown => volume, never
 * a raw TypeError from RegExp coercion (Symbol / throwing toString);
 * pattern scan capped (model ids are short; overrides stay exact). */
export function laneForModel(model: string): Lane {
  if (typeof model !== "string" || !model) return "volume";
  if (leverageOverrides().has(model)) return "leverage";
  const scan = model.length > 512 ? model.slice(0, 512) : model;
  if (LEVERAGE_PATTERN.test(scan)) return "leverage";
  if (localOverrides().has(model)) return "local";
  if (CLOUD_OLLAMA_PATTERN.test(scan)) return "volume";
  return LOCAL_PATTERN.test(scan) ? "local" : "volume";
}

// ------------------------------------------------------------ work class
//
// Work is classified BEFORE spawn (director policy): leverage-class
// work may spend the Opus 5 lane; volume-class work never does —
// not even when every free lane is down (it queues or is denied by
// name). The class map is data, not vibes: roles and bench tiers.

export type WorkClass = "leverage" | "volume";

/** Roles whose work is leverage-class: architecture/planning and
 *  final synthesis. Everything else (scout, builder, critic, verify,
 *  docs, routine fixes) is volume-class. */
const LEVERAGE_ROLES = new Set(["planner", "synthesis", "architect"]);

/** Work class for a subagent/MoA role. Non-string role (W1-m) is
 * volume-class least-privilege — never leverage by accident. */
export function classForRole(role: string): WorkClass {
  return typeof role === "string" && LEVERAGE_ROLES.has(role.toLowerCase()) ? "leverage" : "volume";
}

/** Work class for a bench cell: frontier-tier profiles are the
 *  "bench frontier cells" of the director policy; the generic leg on
 *  a frontier model is frontier too (same model, same lane). */
export function classForBenchTier(tier: string): WorkClass {
  return tier === "frontier-cloud" ? "leverage" : "volume";
}

/** Lanes a work class may route to, best first. Volume-class work
 *  degrades volume → local; leverage is never a fallback for it. */
export function eligibleLanes(workClass: WorkClass): Lane[] {
  return workClass === "leverage" ? ["leverage"] : ["volume", "local"];
}

/** Per-lane token totals, split by provenance (measured vs estimated). */
export interface LaneUsage {
  tokensIn: number;
  tokensOut: number;
  estimatedTokensIn: number;
  estimatedTokensOut: number;
}

export const emptyLaneUsage = (): LaneUsage => ({ tokensIn: 0, tokensOut: 0, estimatedTokensIn: 0, estimatedTokensOut: 0 });

/** Finite non-negative token count; hostile values count as 0. */
function saneTokens(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(v, Number.MAX_SAFE_INTEGER) : 0;
}

/** Attribute one card/run's tokens to its lane bucket. Hostile
 * shapes (W1-m): absent record/bucket never throws, NaN/string/
 * negative counts never poison (or erase) the bucket. */
export function attributeUsage(
  byLane: Record<Lane, LaneUsage>,
  model: string,
  tokensIn: number,
  tokensOut: number,
  estimated: boolean,
): void {
  if (!byLane || typeof byLane !== "object") return;
  const lane = laneForModel(model);
  let bucket = byLane[lane];
  if (!bucket || typeof bucket !== "object") {
    bucket = emptyLaneUsage();
    try { byLane[lane] = bucket; } catch { return; } // frozen record: drop, never throw
  }
  const add = (cur: unknown, inc: number) => Math.min(saneTokens(cur) + saneTokens(inc), Number.MAX_SAFE_INTEGER);
  if (estimated) {
    bucket.estimatedTokensIn = add(bucket.estimatedTokensIn, tokensIn);
    bucket.estimatedTokensOut = add(bucket.estimatedTokensOut, tokensOut);
  } else {
    bucket.tokensIn = add(bucket.tokensIn, tokensIn);
    bucket.tokensOut = add(bucket.tokensOut, tokensOut);
  }
}
