// src/decision-lane.ts — cheap structured-probability decision calls
// (ROADMAP 594, 2026-12-13 meta-watch; extended 2026-12-16).
//
// Copilot `decisions.ask`, Cloudflare Clef 2, aiXdecision-4B, Gemini
// Decision 2 and NVIDIA Nemotron 3.5 Decision 8B all ship the same
// shape: a small model answers a bounded choice with a probability,
// instead of a full model burning a reasoning turn on routing,
// tool-choice, compaction-trigger or review-gating. RA's shape:
//
//  (a) assessDecision — a decision-model answer is accepted only
//      when it is well-formed (known option, probability in [0,1]),
//      at or above the per-kind threshold, and never safety-
//      lowering. Anything else falls back BY NAME to the full-model
//      path; the fallback reason is part of the verdict, never a
//      silent shrug.
//  (b) HARD RULE: a decision model never lowers a safety/review
//      lane. Every option carries a safety tier; the caller names
//      the baseline option the full pipeline would take by default.
//      Choosing a lower tier than baseline is refused regardless of
//      probability — a confident small model does not get to skip
//      review, drop a gate, or route an edit into a read-only lane.
//      Raising the tier (more review, heavier lane) is allowed.
//  (c) parseDecisionAnswer — strict parsing of the structured
//      answer ({option, probability}); hostile shapes (NaN, >1,
//      strings-as-numbers, extra nesting) are invalid by name, not
//      coerced. A decision endpoint is untrusted input.
//
// Thresholds are PROVISIONAL (director may retune): routing 0.80,
// tool-choice 0.85, compaction-trigger 0.75, review-gating 0.95.
// Caller overrides clamp to [0.5, 1]; a hostile override (NaN,
// negative) falls back to the kind default rather than disabling
// the gate.
//
// The recorded-lane comparison (compareDecisionLane) is fixture
// arithmetic over caller-supplied recorded answers: match rate vs
// the full-model router, fallback counts by name, token fraction.
// It proves the accounting identity on recorded data, not live
// quality — labelled as such wherever surfaced. No live decision
// model is called from this module; wiring a served decision
// endpoint (free-listing candidates named in ROADMAP 594) is a
// director-approved lane-config step, recorded as the residual.

import { classifyLane, type Lane } from "./lane.ts";

export type DecisionKind =
  | "routing"
  | "tool-choice"
  | "compaction-trigger"
  | "review-gating";

export const DECISION_THRESHOLDS: Readonly<Record<DecisionKind, number>> = Object.freeze({
  "routing": 0.8,
  "tool-choice": 0.85,
  "compaction-trigger": 0.75,
  "review-gating": 0.95,
});

/** W1-m bounds (PROVISIONAL): hostile shapes refuse by name. */
const MAX_OPTIONS = 512;
const MAX_ID_CHARS = 128;
const MAX_FIXTURES = 100_000;
const MAX_TOKENS_PER_FIXTURE = 1_000_000_000_000;
const KNOWN_KINDS = new Set<string>(["routing", "tool-choice", "compaction-trigger", "review-gating"]);
function kindLabel(kind: unknown): string {
  return typeof kind === "string" && KNOWN_KINDS.has(kind) ? kind : "unknown-kind";
}

export interface DecisionOption {
  id: string;
  /** Higher = safer / more review / heavier lane. Baseline-relative. */
  safetyTier: number;
}

export interface DecisionRequest {
  kind: DecisionKind;
  options: readonly DecisionOption[];
  /** Option the full pipeline takes by default; nothing below its
   *  safety tier may be chosen by a decision model. */
  baselineOptionId: string;
  /** PROVISIONAL override; clamped to [0.5, 1], hostile → default. */
  threshold?: number;
}

export interface DecisionAnswer {
  optionId: string;
  probability: number;
}

export type DecisionFallback =
  | "below-threshold"
  | "safety-lowering"
  | "unknown-option"
  | "invalid-answer"
  | "invalid-request";

export interface DecisionVerdict {
  accepted: boolean;
  /** Present only when accepted. */
  optionId?: string;
  /** Present only when refused — the full-model path takes over. */
  fallback?: DecisionFallback;
  reason: string;
  threshold: number;
  /** Echoed only when the answer carried a valid probability. */
  probability?: number;
}

function resolveThreshold(req: DecisionRequest): number {
  let kind: unknown;
  try { kind = (req as DecisionRequest | null)?.kind; } catch { kind = undefined; }
  const dflt = typeof kind === "string" && Object.hasOwn(DECISION_THRESHOLDS, kind)
    ? DECISION_THRESHOLDS[kind as DecisionKind] : 0.8;
  let t: unknown;
  try { t = req?.threshold; } catch { t = undefined; }
  if (typeof t !== "number" || !Number.isFinite(t)) return dflt;
  return Math.min(1, Math.max(0.5, t));
}

/** Strictly parse an untrusted structured decision answer.
 *  Accepts `{option|optionId, probability}` objects or a JSON string
 *  of one. Returns null for anything else — never coerces. */
export function parseDecisionAnswer(raw: unknown): DecisionAnswer | null {
  let v: unknown = raw;
  if (typeof v === "string") {
    const s = v.trim();
    if (!s || s.length > 4096) return null;
    try { v = JSON.parse(s); } catch { return null; }
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  let optionId: unknown, probability: unknown;
  try { optionId = o.optionId ?? o.option; probability = o.probability; }
  catch { return null; }
  if (typeof optionId !== "string" || !optionId || optionId.length > 128) return null;
  if (typeof probability !== "number" || !Number.isFinite(probability)) return null;
  if (probability < 0 || probability > 1) return null;
  return { optionId, probability };
}

/** Judge one decision-model answer against a request. Pure. */
export function assessDecision(
  req: DecisionRequest,
  answer: DecisionAnswer | null,
): DecisionVerdict {
  const threshold = resolveThreshold(req);
  const refuse = (fallback: DecisionFallback, reason: string, probability?: number): DecisionVerdict =>
    ({ accepted: false, fallback, reason, threshold, ...(probability !== undefined ? { probability } : {}) });

  // Request shape first: a malformed request must not be "decided".
  let options: unknown, baselineOptionId: unknown;
  try { options = req?.options; baselineOptionId = req?.baselineOptionId; }
  catch { return refuse("invalid-request", "request unreadable"); }
  if (!Array.isArray(options) || options.length === 0) {
    return refuse("invalid-request", "no options offered");
  }
  if (options.length > MAX_OPTIONS) {
    return refuse("invalid-request", `too many options (>${MAX_OPTIONS})`);
  }
  const byId = new Map<string, DecisionOption>();
  for (const opt of options as DecisionOption[]) {
    let id: unknown, tier: unknown;
    try { id = opt?.id; tier = opt?.safetyTier; }
    catch { return refuse("invalid-request", "malformed option"); }
    if (typeof id !== "string" || !id || id.length > MAX_ID_CHARS
      || typeof tier !== "number" || !Number.isFinite(tier)) {
      return refuse("invalid-request", "malformed option");
    }
    if (byId.has(id)) return refuse("invalid-request", `duplicate option ${id}`);
    byId.set(id, { id, safetyTier: tier });
  }
  const baseline = typeof baselineOptionId === "string" ? byId.get(baselineOptionId) : undefined;
  if (!baseline) return refuse("invalid-request", "baseline option not offered");

  let ansId: unknown, ansProb: unknown;
  try { ansId = answer?.optionId; ansProb = answer?.probability; }
  catch { return refuse("invalid-answer", "answer unreadable"); }
  if (typeof ansId !== "string" || !ansId || ansId.length > MAX_ID_CHARS
    || typeof ansProb !== "number"
    || !Number.isFinite(ansProb)
    || ansProb < 0 || ansProb > 1) {
    return refuse("invalid-answer", "answer missing or probability out of [0,1]");
  }
  answer = { optionId: ansId, probability: ansProb };
  const chosen = byId.get(answer.optionId);
  if (!chosen) {
    return refuse("unknown-option", `option ${answer.optionId} not offered`, answer.probability);
  }
  // Hard rule before threshold: confidence never buys a safety drop.
  if (chosen.safetyTier < baseline.safetyTier) {
    return refuse(
      "safety-lowering",
      `${chosen.id} (tier ${chosen.safetyTier}) lowers the ${baseline.id} baseline (tier ${baseline.safetyTier}); decision models never lower a safety/review lane`,
      answer.probability,
    );
  }
  if (answer.probability < threshold) {
    return refuse(
      "below-threshold",
      `probability ${answer.probability} below ${kindLabel(req.kind)} threshold ${threshold}; full-model fallback`,
      answer.probability,
    );
  }
  return {
    accepted: true,
    optionId: chosen.id,
    reason: `${kindLabel(req.kind)} decision accepted at probability ${answer.probability} (threshold ${threshold})`,
    threshold,
    probability: answer.probability,
  };
}

/**
 * Lane routing through the decision lane. The heuristic classifier is
 * the baseline: `coding` (full pipeline, tier 1) outranks `assistant`
 * (read-only, tier 0), so a decision model may upgrade an assistant
 * classification to coding above threshold but can never downgrade a
 * coding classification into the read-only lane. No answer (no
 * decision model configured) = heuristic verdict unchanged.
 */
export function resolveLaneWithDecision(
  text: string,
  answer?: DecisionAnswer | null,
): { lane: Lane; reason: string; verdict?: DecisionVerdict } {
  const base = classifyLane(typeof text === "string" ? text : "");
  if (answer === undefined) return base;
  const verdict = assessDecision({
    kind: "routing",
    options: [
      { id: "assistant", safetyTier: 0 },
      { id: "coding", safetyTier: 1 },
    ],
    baselineOptionId: base.lane,
  }, answer);
  if (!verdict.accepted) {
    return { lane: base.lane, reason: `${base.reason}; decision refused (${verdict.fallback})`, verdict };
  }
  return { lane: verdict.optionId as Lane, reason: `decision lane: ${verdict.reason}`, verdict };
}

export interface RecordedDecision {
  request: DecisionRequest;
  /** Recorded decision-model answer (null = endpoint failed). */
  answer: DecisionAnswer | null;
  /** What the full-model router chose on the same input. */
  fullModelOptionId: string;
  /** Recorded token cost of the decision call. */
  decisionTokens: number;
  /** Recorded token cost of the full-model routing call. */
  fullModelTokens: number;
}

export interface DecisionLaneComparison {
  total: number;
  accepted: number;
  /** Accepted answers matching the full-model router. */
  matched: number;
  fallbacks: Record<DecisionFallback, number>;
  decisionTokens: number;
  fullModelTokens: number;
  /** decisionTokens / fullModelTokens over the fixture set. */
  tokenFraction: number;
}

/**
 * Recorded-lane proof arithmetic: replay recorded decision answers
 * against recorded full-model choices. Fixture accounting only —
 * proves match/fallback/token identities on supplied data, never a
 * live quality claim.
 */
export function compareDecisionLane(fixtures: readonly RecordedDecision[]): DecisionLaneComparison {
  const fallbacks: Record<DecisionFallback, number> = {
    "below-threshold": 0, "safety-lowering": 0, "unknown-option": 0,
    "invalid-answer": 0, "invalid-request": 0,
  };
  let accepted = 0, matched = 0, decisionTokens = 0, fullModelTokens = 0;
  const list = Array.isArray(fixtures) ? fixtures.slice(0, MAX_FIXTURES) : [];
  for (const f of list) {
    if (!f || typeof f !== "object") { fallbacks["invalid-request"]++; continue; }
    let v: DecisionVerdict;
    try { v = assessDecision(f.request, f.answer); }
    catch { fallbacks["invalid-request"]++; continue; }
    if (v.accepted) {
      accepted++;
      try { if (v.optionId === f.fullModelOptionId) matched++; } catch { /* unreadable */ }
    } else if (v.fallback) {
      fallbacks[v.fallback]++;
    }
    // Token accounting only over sane recorded numbers, saturating.
    try {
      if (Number.isFinite(f.decisionTokens) && f.decisionTokens > 0)
        decisionTokens = Math.min(Number.MAX_SAFE_INTEGER, decisionTokens + Math.min(f.decisionTokens, MAX_TOKENS_PER_FIXTURE));
      if (Number.isFinite(f.fullModelTokens) && f.fullModelTokens > 0)
        fullModelTokens = Math.min(Number.MAX_SAFE_INTEGER, fullModelTokens + Math.min(f.fullModelTokens, MAX_TOKENS_PER_FIXTURE));
    } catch { /* unreadable token fields count nothing */ }
  }
  return {
    total: list.length,
    accepted,
    matched,
    fallbacks,
    decisionTokens,
    fullModelTokens,
    tokenFraction: fullModelTokens > 0 ? decisionTokens / fullModelTokens : 0,
  };
}
