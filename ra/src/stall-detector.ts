// stall-detector.ts — evidence-based stall detection (P7 M3).
//
// The runner loop feeds one observation per step; the detector decides
// whether the agent is STALLED (evidence the current approach is dead)
// or merely slow. Directive §6: escalate earlier than 3 meaningless
// retries when fingerprints prove the approach dead; NEVER escalate a
// productive agent for slowness alone — progress (edits landing, test
// counts improving) suppresses every trigger except regression growth,
// which is anti-progress by definition.
//
// Triggers:
//   repeated-fingerprint  same failure fingerprint ≥ maxRepeatedFailures
//   dead-approach         same fingerprint twice with zero mutations and
//                         the same tool signature between them (early)
//   no-progress           ≥ maxNoProgressCycles steps with no mutations
//                         and no test improvement
//   regression-growth     failing-test count rising across observations
//   reasoning-loop        ≥ maxReasoningWithoutEdits reasoning-heavy
//                         steps with no edits
//   stationarity          ≥ maxIdenticalSteps consecutive steps with
//                         the identical tool signature, mutations or
//                         not (P11.3 grok-build delta: its guard
//                         nudges at 8 identical steps; RA's other
//                         triggers all reset on mutation, so an
//                         identical succeeding write loop was
//                         invisible until the step bound)

import { createHash } from "node:crypto";
import type { FailureFingerprint } from "./failure-fingerprint.ts";
import { signatureSimilarity } from "./failure-fingerprint.ts";

export interface StallThresholds {
  maxRepeatedFailures: number;
  maxNoProgressCycles: number;
  maxReasoningWithoutEdits: number;
  /** Failing-test increase (over the best seen) that counts as regression growth. */
  regressionGrowthThreshold: number;
  /** Reasoning chars in one step that make it "reasoning-heavy". */
  reasoningCharsThreshold: number;
  /** Signature similarity at/above which two failures count as the same. */
  similarityThreshold: number;
  /** Consecutive identical tool signatures that count as stationary. */
  maxIdenticalSteps: number;
}

export const DEFAULT_STALL_THRESHOLDS: StallThresholds = {
  maxRepeatedFailures: 3,
  maxNoProgressCycles: 3,
  maxReasoningWithoutEdits: 4,
  regressionGrowthThreshold: 2,
  reasoningCharsThreshold: 2000,
  similarityThreshold: 0.85,
  maxIdenticalSteps: 8,
};

export type StallTrigger =
  | "repeated-fingerprint"
  | "dead-approach"
  | "no-progress"
  | "regression-growth"
  | "reasoning-loop"
  | "stationarity";

export interface StepObservation {
  step: number;
  /** Failure fingerprint for this step, when the step failed. */
  fingerprint?: FailureFingerprint;
  /** Stable signature of the tool call attempted (verb + normalized args). */
  toolSignature?: string;
  /** File mutations performed this step. */
  mutations: number;
  /** Failing-test count observed this step (null = no test evidence). */
  failingTests?: number | null;
  /** Chars of model output this step (reasoning proxy). */
  reasoningChars?: number;
}

export interface StallVerdict {
  stalled: boolean;
  trigger?: StallTrigger;
  /** True when recent evidence shows progress (edits / tests improving). */
  progress: boolean;
  evidence: {
    fingerprintHash?: string;
    fingerprintClass?: string;
    fingerprintCount: number;
    noProgressCycles: number;
    identicalSteps: number;
    reasoningWithoutEdits: number;
    failingTestsNow?: number | null;
    failingTestsBest?: number | null;
    stepsObserved: number;
    detail: string;
  };
}

// W1-m entry bounds (PROVISIONAL, 2026-12-24): hostile direct entry
// (null/getter/non-string/huge/NaN) degrades to no-evidence or the
// documented defaults — never throws, never stalls instantly, never
// disables a trigger silently, never pollutes evidence. Normal
// inputs are byte-identical.
function safeGet(obj: unknown, key: string): unknown {
  try {
    return obj != null && (typeof obj === "object" || typeof obj === "function")
      ? (obj as Record<string, unknown>)[key]
      : undefined;
  } catch {
    return undefined;
  }
}
function boundedStr(v: unknown, cap: number): string {
  return typeof v === "string" ? v.slice(0, cap) : "";
}
function finiteCount(v: unknown, cap: number): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0
    ? Math.min(Math.floor(v), cap)
    : null;
}
function thresholdInt(v: unknown, fallback: number, min: number, max: number): number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : fallback;
}
function sanitizeFingerprint(v: unknown): FailureFingerprint | undefined {
  const cls = boundedStr(safeGet(v, "cls"), 64);
  const hash = boundedStr(safeGet(v, "hash"), 128);
  if (!cls || !hash) return undefined; // invalid core = no fingerprint evidence
  return { cls: cls as FailureFingerprint["cls"], hash, signature: boundedStr(safeGet(v, "signature"), 2_048) };
}

/** Stable tool-call signature: verb + hash of normalized args head. */
export function toolSignatureOf(verb: string, argsHead: string): string {
  const norm = boundedStr(argsHead, 4_096).replace(/\s+/g, " ").trim().toLowerCase().slice(0, 160);
  return `${boundedStr(verb, 64).toLowerCase()}:${createHash("sha256").update(norm).digest("hex").slice(0, 10)}`;
}

export class StallTracker {
  private readonly thresholds: StallThresholds;
  private stepsObservedCount = 0;
  private fingerprintCounts = new Map<string, { fp: FailureFingerprint; count: number; firstStep: number; mutationsSince: number; toolSignatures: Set<string> }>();
  private noProgressCycles = 0;
  private reasoningWithoutEdits = 0;
  private bestFailing: number | null = null;
  private lastFailing: number | null = null;
  private lastMutationStep = -1;
  private lastImprovementStep = -1;
  private lastSignature: string | null = null;
  private identicalSteps = 0;

  constructor(thresholds: Partial<StallThresholds> = {}) {
    const d = DEFAULT_STALL_THRESHOLDS;
    const sim = safeGet(thresholds, "similarityThreshold");
    this.thresholds = {
      maxRepeatedFailures: thresholdInt(safeGet(thresholds, "maxRepeatedFailures"), d.maxRepeatedFailures, 1, 256),
      maxNoProgressCycles: thresholdInt(safeGet(thresholds, "maxNoProgressCycles"), d.maxNoProgressCycles, 1, 256),
      maxReasoningWithoutEdits: thresholdInt(safeGet(thresholds, "maxReasoningWithoutEdits"), d.maxReasoningWithoutEdits, 1, 256),
      regressionGrowthThreshold: thresholdInt(safeGet(thresholds, "regressionGrowthThreshold"), d.regressionGrowthThreshold, 1, 1_000_000),
      reasoningCharsThreshold: thresholdInt(safeGet(thresholds, "reasoningCharsThreshold"), d.reasoningCharsThreshold, 1, 10_000_000),
      similarityThreshold:
        typeof sim === "number" && Number.isFinite(sim) && sim >= 0 && sim <= 1 ? sim : d.similarityThreshold,
      // Hostile stationarity bound falls back to the default; a bound
      // under 2 would stall every second step. +Infinity is the one
      // explicit "off" (P11.3 opt-in; never fires), not hostile.
      maxIdenticalSteps:
        safeGet(thresholds, "maxIdenticalSteps") === Number.POSITIVE_INFINITY
          ? Number.POSITIVE_INFINITY
          : thresholdInt(safeGet(thresholds, "maxIdenticalSteps"), d.maxIdenticalSteps, 2, 256),
    };
  }

  /** All fingerprints seen (for run records / experience provenance). */
  fingerprints(): FailureFingerprint[] {
    return [...this.fingerprintCounts.values()].map((v) => v.fp);
  }

  /** The dominant (most-repeated) fingerprint, if any. */
  dominantFingerprint(): { fp: FailureFingerprint; count: number } | null {
    let best: { fp: FailureFingerprint; count: number } | null = null;
    for (const v of this.fingerprintCounts.values()) {
      if (!best || v.count > best.count) best = { fp: v.fp, count: v.count };
    }
    return best;
  }

  private fingerprintKey(fp: FailureFingerprint): string {
    // Exact hash first; semantic similarity folds near-identical
    // signatures (same class, ≥ threshold token overlap) into one key.
    for (const [key, v] of this.fingerprintCounts) {
      if (v.fp.cls === fp.cls && signatureSimilarity(v.fp.signature, fp.signature) >= this.thresholds.similarityThreshold) {
        return key;
      }
    }
    return fp.hash;
  }

  observe(rawObs: StepObservation): StallVerdict {
    const rawStep = finiteCount(safeGet(rawObs, "step"), 1_000_000_000);
    const sig = boundedStr(safeGet(rawObs, "toolSignature"), 512);
    const obs: StepObservation = {
      step: rawStep ?? this.stepsObservedCount,
      fingerprint: sanitizeFingerprint(safeGet(rawObs, "fingerprint")),
      toolSignature: sig || undefined,
      mutations: finiteCount(safeGet(rawObs, "mutations"), 1_000_000) ?? 0,
      failingTests: finiteCount(safeGet(rawObs, "failingTests"), 1_000_000_000),
      reasoningChars: finiteCount(safeGet(rawObs, "reasoningChars"), 100_000_000) ?? 0,
    };
    this.stepsObservedCount += 1;
    const step = obs.step;

    if (obs.mutations > 0) this.lastMutationStep = step;
    if (obs.failingTests != null) {
      if (this.bestFailing == null || obs.failingTests < this.bestFailing) {
        this.bestFailing = obs.failingTests;
        this.lastImprovementStep = step;
      }
      this.lastFailing = obs.failingTests;
    }

    // Stationarity streak: identical consecutive signatures only;
    // a missing signature breaks the streak (no evidence, no claim).
    if (obs.toolSignature && obs.toolSignature === this.lastSignature) {
      this.identicalSteps += 1;
    } else {
      this.identicalSteps = obs.toolSignature ? 1 : 0;
    }
    this.lastSignature = obs.toolSignature ?? null;

    let fpEntry: { fp: FailureFingerprint; count: number; firstStep: number; mutationsSince: number; toolSignatures: Set<string> } | undefined;
    if (obs.fingerprint) {
      const key = this.fingerprintKey(obs.fingerprint);
      fpEntry = this.fingerprintCounts.get(key);
      if (!fpEntry) {
        fpEntry = { fp: obs.fingerprint, count: 0, firstStep: step, mutationsSince: 0, toolSignatures: new Set() };
        this.fingerprintCounts.set(key, fpEntry);
      }
      fpEntry.count += 1;
      fpEntry.mutationsSince += obs.mutations;
      if (obs.toolSignature) fpEntry.toolSignatures.add(obs.toolSignature);
    }

    const improved = obs.failingTests != null && this.lastImprovementStep === step;
    const progressed = obs.mutations > 0 || improved;
    if (progressed) {
      this.noProgressCycles = 0;
      this.reasoningWithoutEdits = 0;
    } else {
      this.noProgressCycles += 1;
      if ((obs.reasoningChars ?? 0) >= this.thresholds.reasoningCharsThreshold) {
        this.reasoningWithoutEdits += 1;
      } else if (obs.mutations === 0) {
        // Non-reasoning no-edit steps don't reset the reasoning counter:
        // interleaved trivial tool calls don't break a reasoning loop.
      }
    }

    // Progress = edits or test improvement within the recent window.
    // A productive agent is never stalled for slowness alone.
    const recentProgress = step - Math.max(this.lastMutationStep, this.lastImprovementStep) <= 1 && (this.lastMutationStep >= 0 || this.lastImprovementStep >= 0);

    const base = {
      fingerprintCount: fpEntry?.count ?? 0,
      noProgressCycles: this.noProgressCycles,
      identicalSteps: this.identicalSteps,
      reasoningWithoutEdits: this.reasoningWithoutEdits,
      failingTestsNow: this.lastFailing,
      failingTestsBest: this.bestFailing,
      stepsObserved: this.stepsObservedCount,
    };
    const verdict = (trigger: StallTrigger, detail: string, fp?: FailureFingerprint): StallVerdict => ({
      stalled: true,
      trigger,
      progress: false,
      evidence: { ...base, ...(fp ? { fingerprintHash: fp.hash, fingerprintClass: fp.cls } : {}), detail },
    });

    // Regression growth is anti-progress: it fires even mid-editing.
    if (
      this.lastFailing != null && this.bestFailing != null &&
      this.lastFailing - this.bestFailing >= this.thresholds.regressionGrowthThreshold &&
      obs.failingTests != null
    ) {
      return verdict(
        "regression-growth",
        `failing tests rose from best ${this.bestFailing} to ${this.lastFailing} (≥ +${this.thresholds.regressionGrowthThreshold}) — the approach is making things worse`,
        obs.fingerprint,
      );
    }

    // Stationarity fires even mid-mutation: the identical call
    // succeeding repeatedly is the loop, progress or not.
    if (this.identicalSteps >= this.thresholds.maxIdenticalSteps) {
      return verdict(
        "stationarity",
        `${this.identicalSteps} consecutive identical tool steps (threshold ${this.thresholds.maxIdenticalSteps}) — the same call repeated is not converging, change approach or finish`,
        obs.fingerprint,
      );
    }

    if (recentProgress) {
      return { stalled: false, progress: true, evidence: { ...base, detail: "progress: edits landing or tests improving — slowness alone never escalates" } };
    }

    if (fpEntry && obs.fingerprint) {
      if (fpEntry.count >= this.thresholds.maxRepeatedFailures) {
        return verdict(
          "repeated-fingerprint",
          `failure fingerprint ${fpEntry.fp.hash} (${fpEntry.fp.cls}) repeated ${fpEntry.count}× (threshold ${this.thresholds.maxRepeatedFailures}) with no progress`,
          fpEntry.fp,
        );
      }
      // Early escalation: the same failure twice, zero mutations since
      // it first appeared, and the identical tool call repeated — the
      // approach is provably dead; a third identical retry burns tokens.
      if (fpEntry.count >= 2 && fpEntry.mutationsSince === 0 && fpEntry.toolSignatures.size <= 1) {
        return verdict(
          "dead-approach",
          `failure fingerprint ${fpEntry.fp.hash} (${fpEntry.fp.cls}) repeated with the identical tool call and zero edits — approach is dead, escalating early instead of a meaningless third retry`,
          fpEntry.fp,
        );
      }
    }

    if (this.reasoningWithoutEdits >= this.thresholds.maxReasoningWithoutEdits) {
      return verdict(
        "reasoning-loop",
        `${this.reasoningWithoutEdits} reasoning-heavy steps (≥${this.thresholds.reasoningCharsThreshold} chars) without a single edit — deliberation is not converging`,
        obs.fingerprint,
      );
    }

    if (this.noProgressCycles >= this.thresholds.maxNoProgressCycles) {
      return verdict(
        "no-progress",
        `${this.noProgressCycles} consecutive steps with no file changes and no test improvement (threshold ${this.thresholds.maxNoProgressCycles})`,
        obs.fingerprint,
      );
    }

    return { stalled: false, progress: recentProgress, evidence: { ...base, detail: "no stall evidence yet" } };
  }

  /** Reset cycle counters after an intervention (memory hit / mentor guidance / strategy change). */
  noteIntervention(): void {
    this.noProgressCycles = 0;
    this.identicalSteps = 0;
    this.lastSignature = null;
    this.reasoningWithoutEdits = 0;
    // Fingerprint history is evidence and survives; mutations-since
    // resets so a post-intervention repeat is judged on new behaviour.
    for (const v of this.fingerprintCounts.values()) v.mutationsSince = 0;
  }
}
