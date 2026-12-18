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

export const DECISION_THRESHOLDS: Record<DecisionKind, number> = {
  "routing": 0.8,
  "tool-choice": 0.85,
  "compaction-trigger": 0.75,
  "review-gating": 0.95,
};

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
  const dflt = DECISION_THRESHOLDS[req.kind] ?? 0.8;
  const t = req.threshold;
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
  const optionId = o.optionId ?? o.option;
  const probability = o.probability;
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
  if (!Array.isArray(req.options) || req.options.length === 0) {
    return refuse("invalid-request", "no options offered");
  }
  const byId = new Map<string, DecisionOption>();
  for (const opt of req.options) {
    if (!opt || typeof opt.id !== "string" || !opt.id
      || typeof opt.safetyTier !== "number" || !Number.isFinite(opt.safetyTier)) {
      return refuse("invalid-request", "malformed option");
    }
    if (byId.has(opt.id)) return refuse("invalid-request", `duplicate option ${opt.id}`);
    byId.set(opt.id, opt);
  }
  const baseline = byId.get(req.baselineOptionId);
  if (!baseline) return refuse("invalid-request", "baseline option not offered");

  if (!answer || typeof answer.optionId !== "string" || !answer.optionId
    || typeof answer.probability !== "number"
    || !Number.isFinite(answer.probability)
    || answer.probability < 0 || answer.probability > 1) {
    return refuse("invalid-answer", "answer missing or probability out of [0,1]");
  }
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
      `probability ${answer.probability} below ${req.kind} threshold ${threshold}; full-model fallback`,
      answer.probability,
    );
  }
  return {
    accepted: true,
    optionId: chosen.id,
    reason: `${req.kind} decision accepted at probability ${answer.probability} (threshold ${threshold})`,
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
  const base = classifyLane(text);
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
  for (const f of fixtures) {
    const v = assessDecision(f.request, f.answer);
    if (v.accepted) {
      accepted++;
      if (v.optionId === f.fullModelOptionId) matched++;
    } else if (v.fallback) {
      fallbacks[v.fallback]++;
    }
    // Token accounting only over sane recorded numbers.
    if (Number.isFinite(f.decisionTokens) && f.decisionTokens > 0) decisionTokens += f.decisionTokens;
    if (Number.isFinite(f.fullModelTokens) && f.fullModelTokens > 0) fullModelTokens += f.fullModelTokens;
  }
  return {
    total: fixtures.length,
    accepted,
    matched,
    fallbacks,
    decisionTokens,
    fullModelTokens,
    tokenFraction: fullModelTokens > 0 ? decisionTokens / fullModelTokens : 0,
  };
}
