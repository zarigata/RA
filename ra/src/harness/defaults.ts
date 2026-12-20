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

import { writeFileSync } from "node:fs";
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

export function profileDefaults(p: HarnessProfile): ProfileDefaults {
  // W3 (2026-12-08): the snapshot previously read retry.maxRetries /
  // retry.backoffMs — fields no profile has — so every snapshot stored
  // retry:{} and retry/self-review drift was invisible to the diff.
  // pressure/toolCall were typed string while holding objects. The
  // fingerprint now carries the real fields.
  return {
    temperature: p.temperature,
    reasoning: p.reasoning,
    pressure: { ...p.pressure },
    compaction: { ...p.compaction },
    toolOutput: { ...p.toolOutput },
    contextBudget: p.contextBudget,
    retry: { maxAttempts: p.retry.maxAttempts, selfReview: p.retry.selfReview },
    toolCall: { ...p.toolCall },
    editFormat: p.editFormat,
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
  const profiles: Record<string, ProfileDefaults> = {};
  for (const p of listHarnessProfiles()) profiles[p.id] = profileDefaults(p);
  return { takenAt: now.toISOString(), rationale, profiles };
}

export function defaultsSnapshotPath(repoRoot: string): string {
  return join(repoRoot, "benchmarks", "defaults-snapshot.json");
}

export function writeDefaultsSnapshot(repoRoot: string, rationale: string): DefaultsSnapshot {
  const snap = takeDefaultsSnapshot(rationale);
  writeFileSync(defaultsSnapshotPath(repoRoot), `${JSON.stringify(snap, null, 2)}\n`);
  return snap;
}

/** PROVISIONAL cap (W1-m residual): real snapshot ~76 KiB. Oversize/
 * fifo/corrupt/missing all read as no snapshot (prior corrupt
 * semantics); the file is never touched. */
export const DEFAULTS_SNAPSHOT_MAX_BYTES = 4 * 1024 * 1024;

export function readDefaultsSnapshot(repoRoot: string): DefaultsSnapshot | null {
  const r = readJsonFileBounded(defaultsSnapshotPath(repoRoot), DEFAULTS_SNAPSHOT_MAX_BYTES);
  return r.ok ? (r.value as DefaultsSnapshot) : null;
}

function diffValue(profileId: string, field: string, from: unknown, to: unknown, out: DefaultsChange[]): void {
  if (from !== null && to !== null && typeof from === "object" && typeof to === "object") {
    const keys = new Set([...Object.keys(from as object), ...Object.keys(to as object)]);
    for (const k of keys) diffValue(profileId, `${field}.${k}`, (from as Record<string, unknown>)[k], (to as Record<string, unknown>)[k], out);
    return;
  }
  if (JSON.stringify(from) !== JSON.stringify(to)) out.push({ profileId, field, from, to });
}

/**
 * Compare the live matrix defaults against a snapshot. New profiles
 * (absent from the snapshot) are reported as additions, not changes —
 * adding a profile is coverage, changing one is a default drift.
 */
export function diffDefaults(snapshot: DefaultsSnapshot): { changes: DefaultsChange[]; added: string[]; removed: string[] } {
  const changes: DefaultsChange[] = [];
  const added: string[] = [];
  const live = new Map(listHarnessProfiles().map((p) => [p.id, profileDefaults(p)]));
  for (const [id, defs] of live) {
    const before = snapshot.profiles[id];
    if (!before) {
      added.push(id);
      continue;
    }
    diffValue(id, "", before, defs, changes);
  }
  const removed = Object.keys(snapshot.profiles).filter((id) => !live.has(id));
  for (const c of changes) c.field = c.field.replace(/^\./, "");
  return { changes, added, removed };
}
