// src/long-horizon.ts — ROADMAP 632 persistent-mode long-horizon audit.
// Long runs checkpoint/resume across process death with budget caps
// (wall/tokens/cost) named in the run record and enforced by name,
// never silent overrun. Caps are opt-in: absent caps = behaviour and
// run record unchanged. Enforcement is per-turn (after each chat's
// usage accounting, beside --max-budget-usd) and between pipeline
// stages — a single in-flight provider call can overrun the wall cap
// until it returns; that residual is named, not hidden.

import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { readTextFileBounded } from "./server/bounded-json.ts";
import { dirname } from "node:path";

export interface LongHorizonCaps {
  /** Wall-clock cap for the whole run (incl. resumed segments), ms. */
  maxWallMs?: number;
  /** Total token cap (in + out, provider-reported or chars/4 estimate). */
  maxTokens?: number;
  /** USD cost cap (same accounting as --max-budget-usd). */
  maxCostUsd?: number;
}

export interface LongHorizonTotals {
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  /** Accumulated wall time across segments (excludes dead time between
   *  process death and resume — the cap bounds work, not calendar). */
  elapsedMs: number;
}

export type CapKind = "wall" | "tokens" | "cost";

export interface CapBreach {
  kind: CapKind;
  cap: number;
  actual: number;
  /** Human line naming cap, actual, and totals — used verbatim in the
   *  BudgetError and the run record. */
  message: string;
}

const CAP_LIMITS: Record<keyof LongHorizonCaps, number> = {
  maxWallMs: 7 * 24 * 3600 * 1000, // 7 days: beyond any sane single run
  maxTokens: 1e12,
  maxCostUsd: 1e9,
};

/** Validate caps by name; hostile values refused, never coerced. */
export function resolveCaps(input: unknown): LongHorizonCaps {
  if (input === undefined) return {};
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error(`Invalid longHorizon caps: expected an object {maxWallMs?, maxTokens?, maxCostUsd?}, got ${Array.isArray(input) ? "array" : typeof input}`);
  }
  const out: LongHorizonCaps = {};
  for (const key of Object.keys(input as Record<string, unknown>)) {
    if (!(key in CAP_LIMITS)) throw new Error(`Invalid longHorizon caps: unknown cap '${key}' (known: maxWallMs, maxTokens, maxCostUsd)`);
    const v = (input as Record<string, unknown>)[key];
    if (v === undefined) continue;
    const k = key as keyof LongHorizonCaps;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > CAP_LIMITS[k]) {
      throw new Error(`Invalid longHorizon caps: ${key} must be a finite number in [0, ${CAP_LIMITS[k]}], got ${String(v)}`);
    }
    if ((k === "maxWallMs" || k === "maxTokens") && !Number.isInteger(v)) {
      throw new Error(`Invalid longHorizon caps: ${key} must be an integer, got ${v}`);
    }
    out[k] = v;
  }
  return out;
}

export function hasCaps(caps: LongHorizonCaps): boolean {
  return caps.maxWallMs !== undefined || caps.maxTokens !== undefined || caps.maxCostUsd !== undefined;
}

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(4));

/** Caps a subagent spawn inherits: what is LEFT of the parent's caps
 *  after the parent's spend so far, never the whole cap re-spent.
 *  Unset parent caps stay unset; exhausted caps floor at 0 (the
 *  child's first spend breaches by name, exactly-at-cap semantics
 *  preserved). Hostile totals (non-finite/negative) fail closed to
 *  0 remaining rather than minting fresh budget. Integer caps floor
 *  so a fractional elapsed/token remainder never rounds up. */
export function remainingCaps(caps: LongHorizonCaps, totals: LongHorizonTotals): LongHorizonCaps {
  const left = (cap: number, spent: number, integer: boolean): number => {
    if (!Number.isFinite(spent) || spent < 0) return 0;
    const r = Math.max(0, cap - spent);
    return integer ? Math.floor(r) : r;
  };
  const out: LongHorizonCaps = {};
  if (caps.maxWallMs !== undefined) out.maxWallMs = left(caps.maxWallMs, totals.elapsedMs, true);
  if (caps.maxTokens !== undefined) {
    const spent = Number.isFinite(totals.tokensIn) && Number.isFinite(totals.tokensOut)
      ? totals.tokensIn + totals.tokensOut : Number.NaN;
    out.maxTokens = left(caps.maxTokens, spent, true);
  }
  if (caps.maxCostUsd !== undefined) out.maxCostUsd = left(caps.maxCostUsd, totals.costUsd, false);
  return out;
}

/** First breached cap, or null. Breach = strictly over, matching the
 *  existing --max-budget-usd semantics (exactly-at-cap is allowed). */
export function checkCaps(caps: LongHorizonCaps, totals: LongHorizonTotals): CapBreach | null {
  const tokens = totals.tokensIn + totals.tokensOut;
  const tail = `(elapsed ${Math.round(totals.elapsedMs)}ms, tokens in ${totals.tokensIn} out ${totals.tokensOut}, cost $${totals.costUsd.toFixed(4)})`;
  if (caps.maxWallMs !== undefined && totals.elapsedMs > caps.maxWallMs) {
    return { kind: "wall", cap: caps.maxWallMs, actual: Math.round(totals.elapsedMs),
      message: `long-horizon wall cap exceeded: elapsed ${Math.round(totals.elapsedMs)}ms exceeds maxWallMs ${caps.maxWallMs}ms ${tail}. Next: raise the cap, or resume from the checkpoint with a raised cap.` };
  }
  if (caps.maxTokens !== undefined && tokens > caps.maxTokens) {
    return { kind: "tokens", cap: caps.maxTokens, actual: tokens,
      message: `long-horizon token cap exceeded: ${tokens} tokens exceeds maxTokens ${caps.maxTokens} ${tail}. Next: raise the cap, or resume from the checkpoint with a raised cap.` };
  }
  if (caps.maxCostUsd !== undefined && totals.costUsd > caps.maxCostUsd) {
    return { kind: "cost", cap: caps.maxCostUsd, actual: totals.costUsd,
      message: `long-horizon cost cap exceeded: $${totals.costUsd.toFixed(4)} exceeds maxCostUsd $${fmt(caps.maxCostUsd)} ${tail}. Next: raise the cap, or resume from the checkpoint with a raised cap.` };
  }
  return null;
}

// ---- checkpoint file (process-death resume) ----

export const CHECKPOINT_VERSION = 1;
export const CHECKPOINT_MAX_BYTES = 4 * 1024 * 1024;
const TEXT_CAP = 200_000;

export interface AgentCheckpoint {
  version: typeof CHECKPOINT_VERSION;
  kind: "agent";
  role: string;
  objective: string;
  handoff: string;
  caps: LongHorizonCaps;
  totals: LongHorizonTotals;
  continuations: number;
  status: "resumable" | "done" | "partial" | "cap-breach";
  updatedAt: string;
}

export interface PipelineStageRecord {
  stage: string;
  model: string;
  content: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
}

export interface PipelineCheckpoint {
  version: typeof CHECKPOINT_VERSION;
  kind: "pipeline";
  task: string;
  stages: string[];
  completed: PipelineStageRecord[];
  caps: LongHorizonCaps;
  totals: LongHorizonTotals;
  status: "running" | "done" | "cap-breach";
  updatedAt: string;
}

export type LongHorizonCheckpoint = AgentCheckpoint | PipelineCheckpoint;

const clip = (s: string) => (s.length > TEXT_CAP ? s.slice(0, TEXT_CAP) : s);

/** Atomic write (stage + rename): a kill mid-write leaves the previous
 *  checkpoint intact, never a torn file. */
export function writeCheckpoint(path: string, cp: LongHorizonCheckpoint): void {
  const body = JSON.stringify(cp, null, 2);
  mkdirSync(dirname(path) || ".", { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, body, "utf-8");
  renameSync(tmp, path);
}

function num(v: unknown, field: string): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
    throw new Error(`Invalid long-horizon checkpoint: totals.${field} must be a finite number >= 0, got ${String(v)}`);
  }
  return v;
}

function parseTotals(v: unknown): LongHorizonTotals {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("Invalid long-horizon checkpoint: totals missing");
  const t = v as Record<string, unknown>;
  return {
    tokensIn: num(t.tokensIn, "tokensIn"),
    tokensOut: num(t.tokensOut, "tokensOut"),
    costUsd: num(t.costUsd, "costUsd"),
    elapsedMs: num(t.elapsedMs, "elapsedMs"),
  };
}

function str(v: unknown, field: string, max = TEXT_CAP): string {
  if (typeof v !== "string") throw new Error(`Invalid long-horizon checkpoint: ${field} must be a string`);
  if (v.length > max) throw new Error(`Invalid long-horizon checkpoint: ${field} exceeds ${max} chars`);
  return v;
}

/** Parse + validate a checkpoint; every defect refused by name. */
export function parseCheckpoint(text: string): LongHorizonCheckpoint {
  if (text.length > CHECKPOINT_MAX_BYTES) {
    throw new Error(`Invalid long-horizon checkpoint: ${text.length} bytes exceeds ${CHECKPOINT_MAX_BYTES} cap`);
  }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) {
    throw new Error(`Invalid long-horizon checkpoint: not JSON (${e instanceof Error ? e.message : String(e)})`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid long-horizon checkpoint: expected an object");
  const o = raw as Record<string, unknown>;
  if (o.version !== CHECKPOINT_VERSION) {
    throw new Error(`Invalid long-horizon checkpoint: version ${String(o.version)} unsupported (expected ${CHECKPOINT_VERSION})`);
  }
  let caps: LongHorizonCaps;
  try { caps = resolveCaps(o.caps ?? {}); } catch (e) {
    throw new Error(`Invalid long-horizon checkpoint: ${e instanceof Error ? e.message : String(e)}`);
  }
  const totals = parseTotals(o.totals);
  const updatedAt = str(o.updatedAt ?? "", "updatedAt", 64);
  if (o.kind === "agent") {
    const status = o.status;
    if (status !== "resumable" && status !== "done" && status !== "partial" && status !== "cap-breach") {
      throw new Error(`Invalid long-horizon checkpoint: agent status '${String(status)}' unknown`);
    }
    if (!Number.isInteger(o.continuations) || (o.continuations as number) < 0) {
      throw new Error("Invalid long-horizon checkpoint: continuations must be an integer >= 0");
    }
    return {
      version: CHECKPOINT_VERSION, kind: "agent",
      role: str(o.role, "role", 128), objective: str(o.objective, "objective"),
      handoff: str(o.handoff ?? "", "handoff"), caps, totals,
      continuations: o.continuations as number, status, updatedAt,
    };
  }
  if (o.kind === "pipeline") {
    const status = o.status;
    if (status !== "running" && status !== "done" && status !== "cap-breach") {
      throw new Error(`Invalid long-horizon checkpoint: pipeline status '${String(status)}' unknown`);
    }
    if (!Array.isArray(o.stages) || o.stages.some((s) => typeof s !== "string") || o.stages.length > 64) {
      throw new Error("Invalid long-horizon checkpoint: stages must be an array of <=64 stage names");
    }
    if (!Array.isArray(o.completed) || o.completed.length > 64) {
      throw new Error("Invalid long-horizon checkpoint: completed must be an array of <=64 stage records");
    }
    const completed = o.completed.map((c, i) => {
      if (!c || typeof c !== "object" || Array.isArray(c)) throw new Error(`Invalid long-horizon checkpoint: completed[${i}] not an object`);
      const r = c as Record<string, unknown>;
      return {
        stage: str(r.stage, `completed[${i}].stage`, 128),
        model: str(r.model ?? "", `completed[${i}].model`, 256),
        content: str(r.content ?? "", `completed[${i}].content`, 20_000),
        tokensIn: num(r.tokensIn ?? 0, `completed[${i}].tokensIn`),
        tokensOut: num(r.tokensOut ?? 0, `completed[${i}].tokensOut`),
        costUsd: num(r.costUsd ?? 0, `completed[${i}].costUsd`),
      };
    });
    return {
      version: CHECKPOINT_VERSION, kind: "pipeline",
      task: str(o.task, "task"), stages: o.stages as string[], completed,
      caps, totals, status, updatedAt,
    };
  }
  throw new Error(`Invalid long-horizon checkpoint: kind '${String(o.kind)}' unknown (expected agent|pipeline)`);
}

export function readCheckpoint(path: string): LongHorizonCheckpoint {
  const read = readTextFileBounded(path, CHECKPOINT_MAX_BYTES);
  if (!read.ok) {
    if (read.reason === "too_large")
      throw new Error(`Invalid long-horizon checkpoint at '${path}': ${read.size ?? CHECKPOINT_MAX_BYTES + 1} bytes exceeds ${CHECKPOINT_MAX_BYTES} cap`);
    throw new Error(`Long-horizon checkpoint not readable at '${path}' (${read.reason}). Next: check the path, or start without --resume-checkpoint.`);
  }
  return parseCheckpoint(read.text);
}

export function agentCheckpoint(cp: Omit<AgentCheckpoint, "version" | "kind" | "updatedAt" | "objective" | "handoff"> & { objective: string; handoff: string }): AgentCheckpoint {
  return { ...cp, version: CHECKPOINT_VERSION, kind: "agent", objective: clip(cp.objective), handoff: clip(cp.handoff), updatedAt: new Date().toISOString() };
}

export function pipelineCheckpoint(cp: Omit<PipelineCheckpoint, "version" | "kind" | "updatedAt" | "task" | "completed"> & { task: string; completed: PipelineStageRecord[] }): PipelineCheckpoint {
  return {
    ...cp, version: CHECKPOINT_VERSION, kind: "pipeline", task: clip(cp.task),
    completed: cp.completed.map((c) => ({ ...c, content: c.content.slice(0, 20_000) })),
    updatedAt: new Date().toISOString(),
  };
}

/** Run-record stamp (only when caps/checkpoint opted in). */
export interface LongHorizonRecord {
  caps: LongHorizonCaps;
  totals: LongHorizonTotals;
  checkpointPath?: string;
  resumedFrom?: string;
  breach?: { kind: CapKind; cap: number; actual: number };
}
