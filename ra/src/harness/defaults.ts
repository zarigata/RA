// Defaults discipline (P6.4 — April-proofing).
//
// Anthropic's April regression changed NO model: the effort default
// dropped high→medium, a cleanup bug deleted thinking history, and a
// verbosity cap landed in the prompt. Users felt a nerf; every cause
// was a silent default. RA's rule: profile defaults are load-bearing,
// so changing one requires a bench delta or a recorded rationale.
//
// Mechanism: a fingerprint of every profile's default-bearing fields
// is snapshotted to benchmarks/defaults-snapshot.json whenever a
// bench runs (and on demand). `ra harness defaults-diff` compares
// the live matrix against the snapshot and exits 1 listing every
// uncovered change — the change must then be justified (bench delta
// or rationale entry) and re-snapshotted, never slipped in silently.

import { mkdirSync, writeFileSync } from "node:fs";
import { readJsonFileBounded } from "../server/bounded-json.ts";
import { join } from "node:path";
import { listHarnessProfiles, type HarnessProfile } from "./matrix.ts";

/** The fields whose silent change alters model behaviour or cost. */
export interface ProfileDefaults {
  temperature: number;
  reasoning: string;
  pressure: { low: number; critical: number };
  compaction: { thresholdFrac: number; verbatimTail: number; reinjectFiles: number };
  toolOutput: { headTailChars: number; errorContextLines: number };
  contextBudget: number;
  retry: { maxAttempts: number; selfReview: string };
  toolCall: { format: string; repair: string; maxRepairAttempts: number };
  editFormat: string;
}

/** W1-m entry bounds (loop 1516Z): entry delegates fail closed by
 * name on junk instead of throwing raw, minting colliding
 * fingerprints (NaN/Infinity/null all JSON-serialise to null), or
 * letting a shape-corrupt snapshot pass the drift gate silently. */
export const DEFAULTS_RATIONALE_MAX_CHARS = 4096;
export const DEFAULTS_SNAPSHOT_MAX_PROFILES = 4096;
const PROFILE_FIELD_MAX_CHARS = 256;
const DIFF_MAX_DEPTH = 16;
const DIFF_MAX_KEYS = 256;

function refuse(what: string): never {
  throw new Error(`defaults refused: ${what}`);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function finiteField(v: unknown, field: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) refuse(`profile field ${field} must be a finite number`);
  return v;
}

function stringField(v: unknown, field: string): string {
  if (typeof v !== "string" || v.length > PROFILE_FIELD_MAX_CHARS) {
    refuse(`profile field ${field} must be a string of at most ${PROFILE_FIELD_MAX_CHARS} chars`);
  }
  return v;
}

function subObject(v: unknown, field: string): Record<string, unknown> {
  if (!isPlainObject(v)) refuse(`profile field ${field} must be a plain object`);
  return v;
}

export function profileDefaults(p: HarnessProfile): ProfileDefaults {
  // W3 (2026-12-08): the snapshot previously read retry.maxRetries /
  // retry.backoffMs — fields no profile has — so every snapshot stored
  // retry:{} and retry/self-review drift was invisible to the diff.
  // pressure/toolCall were typed string while holding objects. The
  // fingerprint now carries the real fields.
  // W1-m: only the known scalar fields are picked (extra/circular
  // subfields cannot smuggle into the fingerprint), and every value
  // is validated finite/bounded so distinct defaults never collide.
  if (!isPlainObject(p)) refuse("profile must be a plain object");
  const pressure = subObject(p.pressure, "pressure");
  const compaction = subObject(p.compaction, "compaction");
  const toolOutput = subObject(p.toolOutput, "toolOutput");
  const retry = subObject(p.retry, "retry");
  const toolCall = subObject(p.toolCall, "toolCall");
  return {
    temperature: finiteField(p.temperature, "temperature"),
    reasoning: stringField(p.reasoning, "reasoning"),
    pressure: {
      low: finiteField(pressure.low, "pressure.low"),
      critical: finiteField(pressure.critical, "pressure.critical"),
    },
    compaction: {
      thresholdFrac: finiteField(compaction.thresholdFrac, "compaction.thresholdFrac"),
      verbatimTail: finiteField(compaction.verbatimTail, "compaction.verbatimTail"),
      reinjectFiles: finiteField(compaction.reinjectFiles, "compaction.reinjectFiles"),
    },
    toolOutput: {
      headTailChars: finiteField(toolOutput.headTailChars, "toolOutput.headTailChars"),
      errorContextLines: finiteField(toolOutput.errorContextLines, "toolOutput.errorContextLines"),
    },
    contextBudget: finiteField(p.contextBudget, "contextBudget"),
    retry: {
      maxAttempts: finiteField(retry.maxAttempts, "retry.maxAttempts"),
      selfReview: stringField(retry.selfReview, "retry.selfReview"),
    },
    toolCall: {
      format: stringField(toolCall.format, "toolCall.format"),
      repair: stringField(toolCall.repair, "toolCall.repair"),
      maxRepairAttempts: finiteField(toolCall.maxRepairAttempts, "toolCall.maxRepairAttempts"),
    },
    editFormat: stringField(p.editFormat, "editFormat"),
  };
}

/** Stable fingerprint of one profile's defaults (order-fixed JSON). */
export function profileDefaultsFingerprint(p: HarnessProfile): string {
  return JSON.stringify(profileDefaults(p));
}

export interface DefaultsSnapshot {
  takenAt: string;
  rationale: string;
  profiles: Record<string, ProfileDefaults>;
}

export interface DefaultsChange {
  profileId: string;
  field: string;
  from: unknown;
  to: unknown;
}

export function takeDefaultsSnapshot(rationale: string, now = new Date()): DefaultsSnapshot {
  if (typeof rationale !== "string" || rationale.trim().length === 0 || rationale.length > DEFAULTS_RATIONALE_MAX_CHARS) {
    refuse(`rationale must be a non-empty string of at most ${DEFAULTS_RATIONALE_MAX_CHARS} chars`);
  }
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) refuse("snapshot time must be a valid Date");
  const profiles: Record<string, ProfileDefaults> = {};
  for (const p of listHarnessProfiles()) profiles[p.id] = profileDefaults(p);
  return { takenAt: now.toISOString(), rationale, profiles };
}

export function defaultsSnapshotPath(repoRoot: string): string {
  if (typeof repoRoot !== "string" || repoRoot.length === 0 || repoRoot.length > 4096 || repoRoot.includes("\0")) {
    refuse("repo root must be a non-empty path string");
  }
  return join(repoRoot, "benchmarks", "defaults-snapshot.json");
}

export function writeDefaultsSnapshot(repoRoot: string, rationale: string): DefaultsSnapshot {
  const snap = takeDefaultsSnapshot(rationale);
  const path = defaultsSnapshotPath(repoRoot);
  const body = `${JSON.stringify(snap, null, 2)}\n`;
  // Never write a snapshot our own bounded reader would refuse.
  if (Buffer.byteLength(body) > DEFAULTS_SNAPSHOT_MAX_BYTES) refuse("snapshot exceeds the bounded-read cap");
  mkdirSync(join(repoRoot, "benchmarks"), { recursive: true });
  writeFileSync(path, body);
  return snap;
}

/** PROVISIONAL cap (W1-m residual): real snapshot ~76 KiB. Oversize/
 * fifo/corrupt/missing all read as no snapshot (prior corrupt
 * semantics); the file is never touched. */
export const DEFAULTS_SNAPSHOT_MAX_BYTES = 4 * 1024 * 1024;

/** Shape gate shared by read + diff. A snapshot that is not a plain
 * object with bounded takenAt/rationale and 1..4096 plain-object
 * profile entries is NO snapshot — never an empty one, which would
 * diff as 0 changes / 0 removed and pass the drift gate silently. */
function validSnapshotShape(v: unknown): DefaultsSnapshot | null {
  if (!isPlainObject(v)) return null;
  if (typeof v.takenAt !== "string" || v.takenAt.length > 64 || !Number.isFinite(Date.parse(v.takenAt))) return null;
  if (typeof v.rationale !== "string" || v.rationale.length > DEFAULTS_RATIONALE_MAX_CHARS) return null;
  if (!isPlainObject(v.profiles)) return null;
  const ids = Object.keys(v.profiles);
  if (ids.length === 0 || ids.length > DEFAULTS_SNAPSHOT_MAX_PROFILES) return null;
  for (const id of ids) {
    if (id.length > PROFILE_FIELD_MAX_CHARS || !isPlainObject(v.profiles[id])) return null;
  }
  return v as unknown as DefaultsSnapshot;
}

export function readDefaultsSnapshot(repoRoot: string): DefaultsSnapshot | null {
  const r = readJsonFileBounded(defaultsSnapshotPath(repoRoot), DEFAULTS_SNAPSHOT_MAX_BYTES);
  return r.ok ? validSnapshotShape(r.value) : null;
}

/** Change records carry bounded values: a hostile snapshot entry
 * must not make the diff report itself unbounded. */
function boundChangeValue(v: unknown): unknown {
  if (v === null || typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "string") return v.length > 512 ? `${v.slice(0, 512)}…[truncated]` : v;
  let json: string | undefined;
  try { json = JSON.stringify(v); } catch { return "[unserialisable value omitted]"; }
  return json !== undefined && json.length <= 512 ? v : "[oversize value omitted]";
}

function diffValue(profileId: string, field: string, from: unknown, to: unknown, out: DefaultsChange[], depth = 0): void {
  if (from !== null && to !== null && typeof from === "object" && typeof to === "object") {
    const fromKeys = Object.keys(from as object);
    const toKeys = Object.keys(to as object);
    if (depth >= DIFF_MAX_DEPTH || fromKeys.length > DIFF_MAX_KEYS || toKeys.length > DIFF_MAX_KEYS) {
      // Beyond the bounds the subtree counts as one named change —
      // never silently equal, never an unbounded scan/report.
      if (JSON.stringify(boundChangeValue(from)) !== JSON.stringify(boundChangeValue(to))) {
        out.push({ profileId, field: field.replace(/^\./, "") || "(profile)", from: boundChangeValue(from), to: boundChangeValue(to) });
      }
      return;
    }
    const keys = new Set([...fromKeys, ...toKeys]);
    for (const k of keys) {
      const label = k.length > 128 ? `${k.slice(0, 128)}…` : k;
      diffValue(profileId, `${field}.${label}`, (from as Record<string, unknown>)[k], (to as Record<string, unknown>)[k], out, depth + 1);
    }
    return;
  }
  if (JSON.stringify(from) !== JSON.stringify(to)) {
    out.push({ profileId, field: field.replace(/^\./, "") || "(profile)", from: boundChangeValue(from), to: boundChangeValue(to) });
  }
}

/**
 * Compare the live matrix defaults against a snapshot. New profiles
 * (absent from the snapshot) are reported as additions, not changes —
 * adding a profile is coverage, changing one is a default drift.
 * A shape-invalid snapshot is refused by name: it must never diff
 * as a clean 0/0 (the April guard failing open).
 */
export function diffDefaults(snapshot: DefaultsSnapshot): { changes: DefaultsChange[]; added: string[]; removed: string[] } {
  const snap = validSnapshotShape(snapshot);
  if (!snap) refuse("snapshot shape invalid (bounded takenAt/rationale and 1..4096 plain-object profile entries required)");
  const changes: DefaultsChange[] = [];
  const added: string[] = [];
  const live = new Map(listHarnessProfiles().map((p) => [p.id, profileDefaults(p)]));
  for (const [id, defs] of live) {
    if (!Object.hasOwn(snap.profiles, id)) {
      added.push(id);
      continue;
    }
    diffValue(id, "", snap.profiles[id], defs, changes);
  }
  const removed = Object.keys(snap.profiles).filter((id) => !live.has(id));
  return { changes, added, removed };
}
