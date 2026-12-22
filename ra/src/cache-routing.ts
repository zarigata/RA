// cache-routing.ts — cache-boundary-aware routing + per-turn effort
// (ROADMAP 504, 2026-12-08 meta-watch).
//
// The Copilot Fusion lesson: per-prompt model+effort choice wins on
// $/task only when model switches happen at cache boundaries — a
// mid-prefix switch re-pays the whole prompt cache on the new model.
// RA's router switched at spawn/fallback granularity with no cache
// accounting, and effort was fixed per run, so cheap turns paid full
// reasoning. This module adds both rules as deterministic arithmetic
// (P7: evidence before confidence, no simulated metrics):
//
//  (a) assessModelSwitch — a switch is free at a cache boundary
//      (fresh run / just-compacted prefix / empty prefix), free when
//      it is not a switch at all, and otherwise MID-PREFIX: it must
//      carry a named justification (provider failure, quota, policy
//      denial, user pin, escalation) or it is refused by name with
//      the estimated cache re-pay. Estimates are chars/4 over the
//      live prefix and labelled estimates — never billed numbers.
//  (b) per-turn effort tiers — a turn whose job is mechanical
//      (re-emit a clean tool call after a harness repair rejection,
//      TODO bookkeeping echo, background-status poll echo) caps at
//      low effort without a respawn. Never raises effort, never
//      overrides an explicit user --effort, never touches leverage
//      roles. PROVISIONAL cheap-turn set: repair/todo/bash_poll only;
//      widening needs recorded evidence, not vibes.
//
// The recorded-lane comparison (compareRoutingPolicies) is fixture
// arithmetic over caller-supplied turn outcomes: identical outcomes
// in, token accounting out. It proves the accounting identity, not
// live pass@1 — labelled as such wherever surfaced.

import { createHash } from "node:crypto";
import type { EffortLevel } from "./harness/wiring.ts";

export type SwitchJustification =
  | "provider-failure"
  | "quota-exhausted"
  | "policy-denial"
  | "user-pin"
  | "escalation"
  | "cache-boundary";

export interface SwitchAssessment {
  allowed: boolean;
  boundary: "same-model" | "cache-boundary" | "mid-prefix";
  /** Estimated prefix tokens the new model must re-pay (0 at a boundary). */
  cacheRepayTokensEst: number;
  /** Named justification, present whenever a mid-prefix switch is allowed. */
  justification?: SwitchJustification;
  reason: string;
}

const JUSTIFICATIONS = new Set<string>([
  "provider-failure", "quota-exhausted", "policy-denial", "user-pin", "escalation", "cache-boundary",
]);

/** W1-m bounds (PROVISIONAL): hostile shapes deny/default by name. */
const MAX_PREFIX_TOKENS = 100_000_000;
const MAX_MODEL_CHARS = 128;
const MAX_MESSAGES = 10_000;
const MAX_HASH_CHARS_PER_MESSAGE = 1_000_000;
const MAX_TURNS = 100_000;
const MAX_NOTE_SCAN_CHARS = 8192;

function cleanTokens(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0
    ? Math.min(MAX_PREFIX_TOKENS, Math.floor(v)) : 0;
}
function modelLabel(v: unknown): string {
  return typeof v === "string" && v ? v.slice(0, MAX_MODEL_CHARS) : "(unknown model)";
}

/**
 * Decide whether switching models now respects the cache boundary.
 * A mid-prefix switch without a recognised justification is refused
 * by name (the caller keeps the current model or waits for a
 * boundary); hostile/unknown justification strings never count.
 */
export function assessModelSwitch(input: {
  currentModel: string;
  candidateModel: string;
  /** Estimated tokens in the live prompt prefix (chars/4). */
  prefixTokensEst: number;
  /** True when the prefix was just rebuilt (compaction/checkpoint/fresh). */
  atCacheBoundary?: boolean;
  justification?: string;
}): SwitchAssessment {
  let current: unknown, candidate: unknown, prefixRaw: unknown, atBoundary: unknown, justRaw: unknown;
  try {
    current = input?.currentModel; candidate = input?.candidateModel;
    prefixRaw = input?.prefixTokensEst; atBoundary = input?.atCacheBoundary;
    justRaw = input?.justification;
  } catch {
    return { allowed: false, boundary: "mid-prefix", cacheRepayTokensEst: 0, reason: "switch input unreadable; refused by name, current model keeps serving" };
  }
  const prefix = cleanTokens(prefixRaw);
  if (typeof candidate !== "string" || !candidate) {
    return { allowed: false, boundary: "mid-prefix", cacheRepayTokensEst: 0, reason: "no valid candidate model named; switch refused by name, current model keeps serving" };
  }
  if (candidate === current) {
    return { allowed: true, boundary: "same-model", cacheRepayTokensEst: 0, reason: "no switch: candidate is the current model, prompt cache untouched" };
  }
  if (atBoundary === true || prefix === 0) {
    return {
      allowed: true, boundary: "cache-boundary", cacheRepayTokensEst: 0, justification: "cache-boundary",
      reason: `switch ${modelLabel(current)} → ${modelLabel(candidate)} at a cache boundary (prefix just rebuilt/empty): no cache re-pay`,
    };
  }
  const justification = typeof justRaw === "string" && JUSTIFICATIONS.has(justRaw)
    ? (justRaw as SwitchJustification)
    : undefined;
  if (!justification || justification === "cache-boundary") {
    return {
      allowed: false, boundary: "mid-prefix", cacheRepayTokensEst: prefix,
      reason: `mid-prefix switch ${modelLabel(current)} → ${modelLabel(candidate)} refused: it would re-pay ~${prefix.toLocaleString()} cached prefix tokens (estimate) with no named justification; switch at a cache boundary or name one (provider-failure/quota-exhausted/policy-denial/user-pin/escalation)`,
    };
  }
  return {
    allowed: true, boundary: "mid-prefix", cacheRepayTokensEst: prefix, justification,
    reason: `mid-prefix switch ${modelLabel(current)} → ${modelLabel(candidate)} justified by ${justification}: cache re-pay ~${prefix.toLocaleString()} prefix tokens (estimate), named in the run record`,
  };
}

/** Stable fingerprint of a prompt prefix — hash only, content never stored. */
export function prefixFingerprint(messages: ReadonlyArray<{ role: string; content: string }>): string {
  const h = createHash("sha256");
  const list = Array.isArray(messages) ? messages.slice(0, MAX_MESSAGES) : [];
  for (const m of list) {
    let role: unknown, content: unknown;
    try { role = m?.role; content = m?.content; } catch { role = undefined; content = undefined; }
    const roleStr = typeof role === "string" ? role.slice(0, MAX_MODEL_CHARS) : "";
    const contentStr = typeof content === "string" ? content : "";
    h.update(roleStr);
    h.update("\0");
    h.update(String(contentStr.length));
    h.update("\0");
    h.update(contentStr.slice(0, MAX_HASH_CHARS_PER_MESSAGE));
    if (contentStr.length > MAX_HASH_CHARS_PER_MESSAGE) h.update("\0truncated");
    h.update("\0");
  }
  if (Array.isArray(messages) && messages.length > MAX_MESSAGES) h.update("truncated-list\0");
  return h.digest("hex").slice(0, 16);
}

/** Estimated prefix tokens (chars/4, the repo-wide estimator). */
export function prefixTokensEst(messages: ReadonlyArray<{ content: string }>): number {
  let chars = 0;
  const list = Array.isArray(messages) ? messages.slice(0, MAX_MESSAGES) : [];
  for (const m of list) {
    let content: unknown;
    try { content = m?.content; } catch { content = undefined; }
    if (typeof content === "string") chars = Math.min(MAX_PREFIX_TOKENS * 4, chars + content.length);
  }
  return Math.ceil(chars / 4);
}

// ---- per-turn effort -------------------------------------------------

export type TurnKind = "planning" | "mechanical" | "standard";

const MECHANICAL_VERBS = new Set(["todo", "bash_poll"]);
const REPAIR_NOTE_RE = /Emit exactly one clean tool call/i;

/**
 * Classify the NEXT turn from the previous tool outcome. Mechanical
 * = the model only has to re-emit a clean call / echo bookkeeping /
 * poll status. Anything failed (other than the format-repair note),
 * mutated, or unknown is standard — cheap is opt-in by evidence.
 */
export function classifyTurn(input: {
  step: number;
  prevVerb?: string;
  prevNote?: string;
}): { kind: TurnKind; why: string } {
  let step: unknown, prevVerb: unknown, prevNote: unknown;
  try { step = input?.step; prevVerb = input?.prevVerb; prevNote = input?.prevNote; }
  catch { return { kind: "standard", why: "turn input unreadable; standard engineering turn" }; }
  if (typeof step !== "number" || !Number.isFinite(step)) {
    return { kind: "standard", why: "step unreadable; standard engineering turn" };
  }
  if (step <= 0) return { kind: "planning", why: "first turn plans the run" };
  const note = typeof prevNote === "string" ? prevNote.slice(0, MAX_NOTE_SCAN_CHARS) : "";
  if (REPAIR_NOTE_RE.test(note)) {
    return { kind: "mechanical", why: "harness repair rejection: re-emit one clean tool call" };
  }
  const verb = (typeof prevVerb === "string" ? prevVerb.slice(0, MAX_MODEL_CHARS) : "").toLowerCase();
  if (MECHANICAL_VERBS.has(verb) && !note.startsWith("Error:")) {
    return { kind: "mechanical", why: `${verb} bookkeeping/status echo` };
  }
  return { kind: "standard", why: "standard engineering turn" };
}

const EFFORT_RANK: Record<EffortLevel, number> = { none: 0, low: 1, medium: 2, high: 3, max: 4 };

export interface TurnEffort {
  level: EffortLevel;
  kind: TurnKind;
  /** True when the per-turn tier lowered the run-level effort. */
  capped: boolean;
  label: string;
}

/**
 * Apply the per-turn tier to the run-level effort decision. Caps
 * mechanical turns at low; never raises, never overrides an explicit
 * user effort, never caps leverage roles (planning/synthesis).
 */
export function turnEffort(input: {
  baseLevel: EffortLevel;
  kind: TurnKind;
  why: string;
  explicitUserEffort?: boolean;
  leverageRole?: boolean;
}): TurnEffort {
  let baseRaw: unknown, kindRaw: unknown, whyRaw: unknown, explicit: unknown, leverage: unknown;
  try {
    baseRaw = input?.baseLevel; kindRaw = input?.kind; whyRaw = input?.why;
    explicit = input?.explicitUserEffort; leverage = input?.leverageRole;
  } catch { baseRaw = undefined; kindRaw = undefined; whyRaw = undefined; }
  const validBase = typeof baseRaw === "string" && Object.hasOwn(EFFORT_RANK, baseRaw);
  const baseLevel: EffortLevel = validBase ? baseRaw as EffortLevel : "medium";
  const kind: TurnKind = kindRaw === "planning" || kindRaw === "mechanical" ? kindRaw : "standard";
  const why = typeof whyRaw === "string" ? whyRaw.slice(0, 256) : "standard engineering turn";
  if (!validBase || kind !== "mechanical" || EFFORT_RANK[baseLevel] <= EFFORT_RANK.low) {
    return { level: baseLevel, kind, capped: false, label: `${baseLevel} (${kind} turn: ${why})` };
  }
  if (explicit === true) {
    return { level: baseLevel, kind, capped: false, label: `${baseLevel} (mechanical turn, explicit user --effort wins over per-turn tier)` };
  }
  if (leverage === true) {
    return { level: baseLevel, kind, capped: false, label: `${baseLevel} (mechanical turn, leverage role never capped)` };
  }
  return { level: "low", kind, capped: true, label: `low (per-turn tier: mechanical turn — ${why}; run effort ${baseLevel} resumes next standard turn)` };
}

// ---- recorded-lane policy comparison ---------------------------------

export interface RecordedTurn {
  /** Model the spawn-granularity router would use this turn. */
  model: string;
  prefixTokensEst: number;
  atCacheBoundary?: boolean;
  justification?: string;
  /** Caller-supplied outcome; identical under both policies by construction. */
  passed: boolean;
}

export interface PolicyComparison {
  turns: number;
  passed: number;
  /** Switches each policy actually made. */
  switches: { spawnGranularity: number; cacheBoundary: number };
  /** Estimated cache re-pay tokens under each policy. */
  cacheRepayTokensEst: { spawnGranularity: number; cacheBoundary: number };
  /** Mid-prefix switches the cache-boundary policy refused/deferred. */
  deferredSwitches: number;
  label: string;
}

/**
 * Fixture arithmetic: replay recorded turns under (a) switch-whenever
 * spawn-granularity routing and (b) cache-boundary routing (unjustified
 * mid-prefix switches deferred to the next boundary, current model
 * keeps serving). Outcomes are inputs, so pass counts are identical —
 * this measures token accounting only, never live quality.
 */
export function compareRoutingPolicies(turns: readonly RecordedTurn[]): PolicyComparison {
  let spawnModel: string | null = null;
  let cacheModel: string | null = null;
  let pendingModel: string | null = null;
  let spawnSwitches = 0, cacheSwitches = 0, spawnRepay = 0, cacheRepay = 0, deferred = 0;
  const list = Array.isArray(turns) ? turns.slice(0, MAX_TURNS) : [];
  for (const turn of list) {
    if (!turn || typeof turn !== "object" || typeof turn.model !== "string" || !turn.model) continue;
    const prefix = cleanTokens(turn.prefixTokensEst);
    if (spawnModel === null) spawnModel = turn.model;
    else if (turn.model !== spawnModel) {
      spawnSwitches++;
      if (turn.atCacheBoundary !== true) spawnRepay = Math.min(Number.MAX_SAFE_INTEGER, spawnRepay + prefix);
      spawnModel = turn.model;
    }
    if (cacheModel === null) { cacheModel = turn.model; continue; }
    const wanted = pendingModel ?? turn.model;
    if (wanted === cacheModel) { pendingModel = null; continue; }
    const verdict = assessModelSwitch({
      currentModel: cacheModel, candidateModel: wanted, prefixTokensEst: prefix,
      atCacheBoundary: turn.atCacheBoundary, justification: turn.justification,
    });
    if (verdict.allowed) {
      cacheSwitches++;
      cacheRepay = Math.min(Number.MAX_SAFE_INTEGER, cacheRepay + verdict.cacheRepayTokensEst);
      cacheModel = wanted;
      pendingModel = null;
      // A newer wanted model this same turn queues behind the switch.
      if (turn.model !== cacheModel) pendingModel = turn.model;
    } else {
      deferred++;
      pendingModel = turn.model;
    }
  }
  return {
    turns: list.length,
    passed: list.filter((t) => t && typeof t === "object" && (t as RecordedTurn).passed === true).length,
    switches: { spawnGranularity: spawnSwitches, cacheBoundary: cacheSwitches },
    cacheRepayTokensEst: { spawnGranularity: spawnRepay, cacheBoundary: cacheRepay },
    deferredSwitches: deferred,
    label: "recorded-lane fixture arithmetic (outcomes supplied, identical under both policies); token estimates only, not a live pass@1 claim",
  };
}
