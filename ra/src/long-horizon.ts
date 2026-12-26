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
const CAP_KEYS = ["maxWallMs", "maxTokens", "maxCostUsd"] as const;
/** Totals may legitimately overrun caps (one in-flight call), so the
 * parse bound is headroom above the cap limit, not the cap itself. */
const TOTAL_LIMITS: Record<keyof LongHorizonTotals, number> = {
  tokensIn: 1e15, tokensOut: 1e15, costUsd: 1e12, elapsedMs: 30 * 24 * 3600 * 1000,
};

const FORMAT_CHARS = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;
/** Bounded echo for error messages: control/format chars stripped,
 * capped, non-scalars named by type — hostile names/values can
 * never smuggle terminal escapes or 50k chars into an error. */
function echo(v: unknown): string {
  if (typeof v === "number" || typeof v === "boolean" || v === null || v === undefined) return String(v);
  if (typeof v !== "string") return typeof v;
  const clean = v.replace(FORMAT_CHARS, "");
  return clean.length > 80 ? `${clean.slice(0, 80)}\u2026 [${clean.length} chars]` : clean;
}
const UNREADABLE = Symbol("unreadable");
/** Own-property read, getter-isolated: inherited values never count
 * as caps/totals, a throwing getter reads as UNREADABLE. */
function readOwn(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== "object") return undefined;
  try {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) return undefined;
    return (obj as Record<string, unknown>)[key];
  } catch { return UNREADABLE; }
}
/** Effective cap for enforcement: a present-but-invalid cap (NaN,
 * negative, non-number, unreadable) fails closed to 0 — it can
 * never silently disable enforcement. Over-limit clamps to the
 * resolveCaps limit. Absent stays absent. */
function effectiveCap(caps: unknown, key: (typeof CAP_KEYS)[number]): number | undefined {
  const v = readOwn(caps, key);
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return 0;
  return Math.min(v, CAP_LIMITS[key]);
}
/** Totals field for enforcement: invalid (non-finite, negative,
 * non-number, unreadable) reads as +Infinity so a set cap breaches
 * by name instead of failing open. */
function totalField(totals: unknown, key: keyof LongHorizonTotals): number {
  const v = readOwn(totals, key);
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : Number.POSITIVE_INFINITY;
}

/** Validate caps by name; hostile values refused, never coerced. */
export function resolveCaps(input: unknown): LongHorizonCaps {
  if (input === undefined) return {};
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error(`Invalid longHorizon caps: expected an object {maxWallMs?, maxTokens?, maxCostUsd?}, got ${Array.isArray(input) ? "array" : typeof input}`);
  }
  let keys: string[];
  try { keys = Object.keys(input as Record<string, unknown>); } catch {
    throw new Error("Invalid longHorizon caps: caps object is unreadable");
  }
  if (keys.length > 16) {
    throw new Error(`Invalid longHorizon caps: ${keys.length} keys exceeds the 16-key cap (known: maxWallMs, maxTokens, maxCostUsd)`);
  }
  const out: LongHorizonCaps = {};
  for (const key of keys) {
    // Own-name whitelist, never `in`: '__proto__'/'constructor'/
    // 'toString' are inherited names, not caps, and refuse by name.
    if (!(CAP_KEYS as readonly string[]).includes(key)) throw new Error(`Invalid longHorizon caps: unknown cap '${echo(key)}' (known: maxWallMs, maxTokens, maxCostUsd)`);
    const k = key as keyof LongHorizonCaps;
    const v = readOwn(input, key);
    if (v === UNREADABLE) throw new Error(`Invalid longHorizon caps: ${key} is unreadable`);
    if (v === undefined) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > CAP_LIMITS[k]) {
      throw new Error(`Invalid longHorizon caps: ${key} must be a finite number in [0, ${CAP_LIMITS[k]}], got ${echo(v)}`);
    }
    if ((k === "maxWallMs" || k === "maxTokens") && !Number.isInteger(v)) {
      throw new Error(`Invalid longHorizon caps: ${key} must be an integer, got ${echo(v)}`);
    }
    out[k] = v;
  }
  return out;
}

export function hasCaps(caps: LongHorizonCaps): boolean {
  // Presence-based and own-property only: a present-but-invalid cap
  // still counts, so enforcement runs and fails closed.
  return CAP_KEYS.some((k) => readOwn(caps, k) !== undefined);
}

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(4));
const fmtTotal = (n: number) => (Number.isFinite(n) ? String(Math.round(n)) : "invalid");

/** Caps a subagent spawn inherits: what is LEFT of the parent's caps
 *  after the parent's spend so far, never the whole cap re-spent.
 *  Unset parent caps stay unset; exhausted caps floor at 0 (the
 *  child's first spend breaches by name, exactly-at-cap semantics
 *  preserved). Hostile caps/totals (non-finite/negative/unreadable,
 *  incl. a negative component laundered through a positive sum)
 *  fail closed to 0 remaining rather than minting fresh budget.
 *  Integer caps floor so a fractional elapsed/token remainder
 *  never rounds up. */
export function remainingCaps(caps: LongHorizonCaps, totals: LongHorizonTotals): LongHorizonCaps {
  const left = (cap: number, spent: number, integer: boolean): number => {
    if (!Number.isFinite(spent)) return 0;
    const r = Math.max(0, cap - spent);
    return integer ? Math.floor(r) : r;
  };
  const out: LongHorizonCaps = {};
  const wall = effectiveCap(caps, "maxWallMs");
  if (wall !== undefined) out.maxWallMs = left(wall, totalField(totals, "elapsedMs"), true);
  const tokens = effectiveCap(caps, "maxTokens");
  if (tokens !== undefined) {
    out.maxTokens = left(tokens, totalField(totals, "tokensIn") + totalField(totals, "tokensOut"), true);
  }
  const cost = effectiveCap(caps, "maxCostUsd");
  if (cost !== undefined) out.maxCostUsd = left(cost, totalField(totals, "costUsd"), false);
  return out;
}

/** First breached cap, or null. Breach = strictly over, matching the
 *  existing --max-budget-usd semantics (exactly-at-cap is allowed).
 *  Invalid caps fail closed to 0 and invalid totals breach any set
 *  cap by name — hostile input can never disable enforcement. */
export function checkCaps(caps: LongHorizonCaps, totals: LongHorizonTotals): CapBreach | null {
  const tokensIn = totalField(totals, "tokensIn");
  const tokensOut = totalField(totals, "tokensOut");
  const costUsd = totalField(totals, "costUsd");
  const elapsedMs = totalField(totals, "elapsedMs");
  const tokens = tokensIn + tokensOut;
  const tail = `(elapsed ${fmtTotal(elapsedMs)}ms, tokens in ${fmtTotal(tokensIn)} out ${fmtTotal(tokensOut)}, cost $${Number.isFinite(costUsd) ? costUsd.toFixed(4) : "invalid"})`;
  const wall = effectiveCap(caps, "maxWallMs");
  if (wall !== undefined && elapsedMs > wall) {
    return { kind: "wall", cap: wall, actual: Number.isFinite(elapsedMs) ? Math.round(elapsedMs) : Number.POSITIVE_INFINITY,
      message: `long-horizon wall cap exceeded: elapsed ${fmtTotal(elapsedMs)}ms exceeds maxWallMs ${wall}ms ${tail}. Next: raise the cap, or resume from the checkpoint with a raised cap.` };
  }
  const tokenCap = effectiveCap(caps, "maxTokens");
  if (tokenCap !== undefined && tokens > tokenCap) {
    return { kind: "tokens", cap: tokenCap, actual: tokens,
      message: `long-horizon token cap exceeded: ${fmtTotal(tokens)} tokens exceeds maxTokens ${tokenCap} ${tail}. Next: raise the cap, or resume from the checkpoint with a raised cap.` };
  }
  const costCap = effectiveCap(caps, "maxCostUsd");
  if (costCap !== undefined && costUsd > costCap) {
    return { kind: "cost", cap: costCap, actual: costUsd,
      message: `long-horizon cost cap exceeded: $${Number.isFinite(costUsd) ? costUsd.toFixed(4) : "invalid"} exceeds maxCostUsd $${fmt(costCap)} ${tail}. Next: raise the cap, or resume from the checkpoint with a raised cap.` };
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

/** Atomic write (stage + rename): a kill mid-write leaves the previous
 *  checkpoint intact, never a torn file. */
export function writeCheckpoint(path: string, cp: LongHorizonCheckpoint): void {
  if (typeof path !== "string" || !path || path.length > 4096) {
    throw new Error(`Invalid long-horizon checkpoint path: expected a non-empty string <=4096 chars, got ${echo(path)}`);
  }
  let body: string;
  try {
    // Compact first, pretty-print the parsed plain copy (same funnel
    // as teams/board.ts flush): Bun's indented stringify stalls
    // ~6 s before throwing on a cyclic graph (measured 2026-12-26:
    // compact 11 ms vs indented 6,279 ms on {self:self}), so a
    // hostile/cyclic checkpoint hung writeCheckpoint past test and
    // caller timeouts instead of refusing by name. Parsing also
    // means hostile toJSON/getters run exactly once and cannot
    // turn cyclic on a second pass. Valid checkpoints serialise
    // byte-identically (key order/number repr preserved).
    const compact = JSON.stringify(cp);
    if (typeof compact !== "string") throw new Error("unserializable checkpoint");
    const compactBytes = Buffer.byteLength(compact, "utf8");
    if (compactBytes > CHECKPOINT_MAX_BYTES) {
      throw new Error(`Invalid long-horizon checkpoint: ${compactBytes} bytes exceeds ${CHECKPOINT_MAX_BYTES} cap`);
    }
    body = JSON.stringify(JSON.parse(compact), null, 2);
    // Pretty only when its bytes fit; compact keeps every stage.
    if (Buffer.byteLength(body, "utf8") > CHECKPOINT_MAX_BYTES) body = compact;
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("Invalid long-horizon checkpoint:")) throw e;
    throw new Error("Invalid long-horizon checkpoint: checkpoint is not JSON-serializable");
  }
  if (typeof body !== "string" || Buffer.byteLength(body, "utf8") > CHECKPOINT_MAX_BYTES) {
    throw new Error(`Invalid long-horizon checkpoint: ${typeof body === "string" ? Buffer.byteLength(body, "utf8") : 0} bytes exceeds ${CHECKPOINT_MAX_BYTES} cap`);
  }
  // Never write a checkpoint parseCheckpoint would refuse on resume.
  parseCheckpoint(body);
  try {
    mkdirSync(dirname(path) || ".", { recursive: true });
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, body, "utf-8");
    renameSync(tmp, path);
  } catch (e) {
    throw new Error(`Long-horizon checkpoint not writable at '${echo(path)}' (${echo(e instanceof Error ? e.message : String(e))}). Next: check the path is writable, or start without --checkpoint.`);
  }
}

function num(v: unknown, field: string, max = Number.POSITIVE_INFINITY): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > max) {
    throw new Error(`Invalid long-horizon checkpoint: ${field} must be a finite number in [0, ${max}], got ${echo(v)}`);
  }
  return v;
}

function parseTotals(v: unknown): LongHorizonTotals {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("Invalid long-horizon checkpoint: totals missing");
  const t = v as Record<string, unknown>;
  return {
    tokensIn: num(readOwn(t, "tokensIn"), "totals.tokensIn", TOTAL_LIMITS.tokensIn),
    tokensOut: num(readOwn(t, "tokensOut"), "totals.tokensOut", TOTAL_LIMITS.tokensOut),
    costUsd: num(readOwn(t, "costUsd"), "totals.costUsd", TOTAL_LIMITS.costUsd),
    elapsedMs: num(readOwn(t, "elapsedMs"), "totals.elapsedMs", TOTAL_LIMITS.elapsedMs),
  };
}

function str(v: unknown, field: string, max = TEXT_CAP): string {
  if (typeof v !== "string") throw new Error(`Invalid long-horizon checkpoint: ${field} must be a string`);
  if (v.length > max) throw new Error(`Invalid long-horizon checkpoint: ${field} exceeds ${max} chars`);
  return v;
}

/** Parse + validate a checkpoint; every defect refused by name. */
export function parseCheckpoint(text: string): LongHorizonCheckpoint {
  if (typeof text !== "string") {
    throw new Error(`Invalid long-horizon checkpoint: expected JSON text, got ${echo(text)}`);
  }
  const textBytes = Buffer.byteLength(text, "utf8");
  if (textBytes > CHECKPOINT_MAX_BYTES) {
    throw new Error(`Invalid long-horizon checkpoint: ${textBytes} bytes exceeds ${CHECKPOINT_MAX_BYTES} cap`);
  }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) {
    throw new Error(`Invalid long-horizon checkpoint: not JSON (${echo(e instanceof Error ? e.message : String(e))})`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid long-horizon checkpoint: expected an object");
  const o = raw as Record<string, unknown>;
  if (o.version !== CHECKPOINT_VERSION) {
    throw new Error(`Invalid long-horizon checkpoint: version ${echo(o.version)} unsupported (expected ${CHECKPOINT_VERSION})`);
  }
  let caps: LongHorizonCaps;
  try { caps = resolveCaps(o.caps ?? {}); } catch (e) {
    throw new Error(`Invalid long-horizon checkpoint: ${e instanceof Error ? e.message : echo(e)}`);
  }
  const totals = parseTotals(o.totals);
  const updatedAt = str(o.updatedAt ?? "", "updatedAt", 64);
  if (o.kind === "agent") {
    const status = o.status;
    if (status !== "resumable" && status !== "done" && status !== "partial" && status !== "cap-breach") {
      throw new Error(`Invalid long-horizon checkpoint: agent status '${echo(status)}' unknown`);
    }
    if (!Number.isInteger(o.continuations) || (o.continuations as number) < 0 || (o.continuations as number) > 10_000) {
      throw new Error(`Invalid long-horizon checkpoint: continuations must be an integer in [0, 10000], got ${echo(o.continuations)}`);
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
      throw new Error(`Invalid long-horizon checkpoint: pipeline status '${echo(status)}' unknown`);
    }
    if (!Array.isArray(o.stages) || o.stages.some((s) => typeof s !== "string" || s.length > 128) || o.stages.length > 64) {
      throw new Error("Invalid long-horizon checkpoint: stages must be an array of <=64 stage names, each <=128 chars");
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
        tokensIn: num(r.tokensIn ?? 0, `completed[${i}].tokensIn`, TOTAL_LIMITS.tokensIn),
        tokensOut: num(r.tokensOut ?? 0, `completed[${i}].tokensOut`, TOTAL_LIMITS.tokensOut),
        costUsd: num(r.costUsd ?? 0, `completed[${i}].costUsd`, TOTAL_LIMITS.costUsd),
      };
    });
    return {
      version: CHECKPOINT_VERSION, kind: "pipeline",
      task: str(o.task, "task"), stages: o.stages as string[], completed,
      caps, totals, status, updatedAt,
    };
  }
  throw new Error(`Invalid long-horizon checkpoint: kind '${echo(o.kind)}' unknown (expected agent|pipeline)`);
}

export function readCheckpoint(path: string): LongHorizonCheckpoint {
  const read = readTextFileBounded(path, CHECKPOINT_MAX_BYTES);
  if (!read.ok) {
    if (read.reason === "too_large")
      throw new Error(`Invalid long-horizon checkpoint at '${echo(path)}': ${read.size ?? CHECKPOINT_MAX_BYTES + 1} bytes exceeds ${CHECKPOINT_MAX_BYTES} cap`);
    throw new Error(`Long-horizon checkpoint not readable at '${echo(path)}' (${read.reason}). Next: check the path, or start without --resume-checkpoint.`);
  }
  return parseCheckpoint(read.text);
}

function builderText(v: unknown, field: string, cap: number): string {
  if (typeof v !== "string") throw new Error(`Invalid long-horizon checkpoint: ${field} must be a string, got ${echo(v)}`);
  return v.length > cap ? v.slice(0, cap) : v;
}
function builderTotals(t: LongHorizonTotals): LongHorizonTotals {
  return parseTotals(t);
}

/** Builders validate caps/totals/status by name (same rules as
 * parseCheckpoint) so a constructed checkpoint always round-trips;
 * text fields clip as before. Hostile state is refused, never
 * written into a checkpoint resume would reject — or worse, accept
 * with minted budget. */
export function agentCheckpoint(cp: Omit<AgentCheckpoint, "version" | "kind" | "updatedAt" | "objective" | "handoff"> & { objective: string; handoff: string }): AgentCheckpoint {
  const c = (cp && typeof cp === "object" ? cp : {}) as AgentCheckpoint;
  const status = readOwn(c, "status");
  if (status !== "resumable" && status !== "done" && status !== "partial" && status !== "cap-breach") {
    throw new Error(`Invalid long-horizon checkpoint: agent status '${echo(status)}' unknown`);
  }
  const continuations = readOwn(c, "continuations");
  if (!Number.isInteger(continuations) || (continuations as number) < 0 || (continuations as number) > 10_000) {
    throw new Error(`Invalid long-horizon checkpoint: continuations must be an integer in [0, 10000], got ${echo(continuations)}`);
  }
  return {
    version: CHECKPOINT_VERSION, kind: "agent",
    role: builderText(readOwn(c, "role"), "role", 128),
    objective: builderText(readOwn(c, "objective"), "objective", TEXT_CAP),
    handoff: builderText(readOwn(c, "handoff"), "handoff", TEXT_CAP),
    caps: resolveCaps(readOwn(c, "caps") ?? {}),
    totals: builderTotals(readOwn(c, "totals") as LongHorizonTotals),
    continuations: continuations as number, status,
    updatedAt: new Date().toISOString(),
  };
}

export function pipelineCheckpoint(cp: Omit<PipelineCheckpoint, "version" | "kind" | "updatedAt" | "task" | "completed"> & { task: string; completed: PipelineStageRecord[] }): PipelineCheckpoint {
  const c = (cp && typeof cp === "object" ? cp : {}) as PipelineCheckpoint;
  const status = readOwn(c, "status");
  if (status !== "running" && status !== "done" && status !== "cap-breach") {
    throw new Error(`Invalid long-horizon checkpoint: pipeline status '${echo(status)}' unknown`);
  }
  const stages = readOwn(c, "stages");
  if (!Array.isArray(stages) || stages.length > 64 || stages.some((s) => typeof s !== "string")) {
    throw new Error("Invalid long-horizon checkpoint: stages must be an array of <=64 stage names, each <=128 chars");
  }
  const completedIn = readOwn(c, "completed");
  if (!Array.isArray(completedIn) || completedIn.length > 64) {
    throw new Error("Invalid long-horizon checkpoint: completed must be an array of <=64 stage records");
  }
  const completed = completedIn.map((rec, i) => {
    const r = (rec && typeof rec === "object" ? rec : {}) as PipelineStageRecord;
    return {
      stage: builderText(readOwn(r, "stage"), `completed[${i}].stage`, 128),
      model: builderText(readOwn(r, "model") ?? "", `completed[${i}].model`, 256),
      content: builderText(readOwn(r, "content") ?? "", `completed[${i}].content`, 20_000),
      tokensIn: num(readOwn(r, "tokensIn") ?? 0, `completed[${i}].tokensIn`, TOTAL_LIMITS.tokensIn),
      tokensOut: num(readOwn(r, "tokensOut") ?? 0, `completed[${i}].tokensOut`, TOTAL_LIMITS.tokensOut),
      costUsd: num(readOwn(r, "costUsd") ?? 0, `completed[${i}].costUsd`, TOTAL_LIMITS.costUsd),
    };
  });
  return {
    version: CHECKPOINT_VERSION, kind: "pipeline",
    task: builderText(readOwn(c, "task"), "task", TEXT_CAP),
    stages: stages.map((s) => (s.length > 128 ? s.slice(0, 128) : s)),
    completed,
    caps: resolveCaps(readOwn(c, "caps") ?? {}),
    totals: builderTotals(readOwn(c, "totals") as LongHorizonTotals),
    status,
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
