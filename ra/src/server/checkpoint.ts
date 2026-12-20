// Checkpoint/undo — snapshot files before an agent edit batch, restore on demand.
//
// Safety (P9 Board undo, 2026-12-13): the manifest is on-disk data and
// restore is now reachable over HTTP, so every path a manifest names is
// validated here — CLI `ra undo` gets the same protection. Entries that
// escape the project (../, absolute, drive paths) or pass through a
// symlink are refused BY NAME and never written/deleted; snapshot-store
// reads likewise cannot escape the checkpoint dir (hostile checkpoint
// ids included). Snapshots are raw bytes, so binary files round-trip.

import { BRAND } from "../brand.ts";
import { copyFileSync, writeFileSync, existsSync, mkdirSync, rmSync, lstatSync, renameSync } from "node:fs";
import { readJsonFileBounded, readTextFileBounded } from "./bounded-json.ts";
import { join, dirname, resolve, sep, isAbsolute } from "node:path";
import { RA_GLOBAL, slugifyCwd } from "../../../anubis/src/config.ts";

export interface Checkpoint {
  id: string;
  cwd: string;
  ts: number;
  files: string[]; // relative paths snapshotted
}

export interface RefusedEntry {
  file: string;
  reason: string;
}

export interface RestoreReport {
  checkpointId: string | null;
  restored: string[];
  deleted: string[];
  refused: RefusedEntry[];
  /** Undo points left after this restore (latest restore consumes one). */
  remaining: number;
}

function checkpointDir(cwd: string): string {
  const slug = slugifyCwd(cwd);
  return join(RA_GLOBAL, "checkpoints", slug);
}

/** Where a project's checkpoint manifest + snapshot store live. */
export function checkpointStoreDir(cwd: string): string {
  return checkpointDir(cwd);
}

function manifestPath(cwd: string): string {
  return join(checkpointDir(cwd), "manifest.json");
}

const CHECKPOINT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Validate a manifest-relative path. Returns the normalised relative
 * path, or a refusal reason. Absolute paths, `..` segments, drive
 * letters, backslash separators, NULs and empty segments never pass —
 * a tampered manifest cannot point restore outside the project.
 */
export function safeCheckpointRel(rel: unknown): { ok: true; rel: string } | { ok: false; reason: string } {
  if (typeof rel !== "string" || !rel) return { ok: false, reason: "empty path in the saved list" };
  if (rel.includes("\0")) return { ok: false, reason: "path contains a NUL byte" };
  if (rel.includes("\\")) return { ok: false, reason: "path uses backslash separators" };
  if (isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) return { ok: false, reason: "absolute paths are never restored" };
  const parts = rel.split("/");
  for (const part of parts) {
    if (part === "..") return { ok: false, reason: "path climbs out of the project (..)" };
    if (part === "" || part === ".") return { ok: false, reason: "path has an empty or . segment" };
  }
  return { ok: true, rel: parts.join("/") };
}

/** First existing component under `base` that is a symlink, if any. */
function symlinkComponent(base: string, rel: string): string | null {
  let cur = base;
  for (const part of rel.split("/")) {
    cur = join(cur, part);
    let st;
    try {
      st = lstatSync(cur);
    } catch {
      return null; // does not exist yet — nothing beyond it exists either
    }
    if (st.isSymbolicLink()) return cur.slice(base.length + 1);
  }
  return null;
}

/**
 * Resolve where a manifest entry would be written/deleted inside the
 * project, or refuse it by name. Any symlinked component below the
 * project root refuses the entry (PROVISIONAL: even a link that points
 * back inside — restore never follows links, so it can never be aimed
 * outside). A directory where a file should land also refuses.
 */
export function checkpointTargetPath(
  cwd: string,
  rel: string,
): { ok: true; path: string; rel: string } | { ok: false; reason: string } {
  const safe = safeCheckpointRel(rel);
  if (!safe.ok) return safe;
  const root = resolve(cwd);
  const path = resolve(root, safe.rel);
  if (path !== root && !path.startsWith(root + sep)) {
    return { ok: false, reason: "path climbs out of the project" };
  }
  const link = symlinkComponent(root, safe.rel);
  if (link) return { ok: false, reason: `${link} is a symbolic link — undo never follows links` };
  try {
    if (lstatSync(path).isDirectory()) return { ok: false, reason: "a folder sits where this file should go" };
  } catch { /* absent is fine */ }
  return { ok: true, path, rel: safe.rel };
}

/**
 * Resolve a snapshot-store path for (checkpoint id, rel), or refuse.
 * The id is manifest data too: anything but a plain token refuses, so
 * `../../` ids cannot aim reads outside the checkpoint dir.
 */
export function checkpointSnapshotPath(
  cwd: string,
  checkpointId: string,
  rel: string,
): { ok: true; path: string; rel: string } | { ok: false; reason: string } {
  if (!CHECKPOINT_ID_RE.test(checkpointId) || checkpointId.includes("..")) {
    return { ok: false, reason: "the saved copy's id is not a plain name" };
  }
  const safe = safeCheckpointRel(rel);
  if (!safe.ok) return safe;
  const base = checkpointDir(cwd);
  const path = resolve(base, checkpointId, safe.rel);
  const storeRoot = resolve(base, checkpointId);
  if (!path.startsWith(storeRoot + sep)) return { ok: false, reason: "saved copy path escapes its store" };
  const link = symlinkComponent(base, `${checkpointId}/${safe.rel}`);
  if (link) return { ok: false, reason: `saved copy passes through a symbolic link (${link})` };
  return { ok: true, path, rel: safe.rel };
}

/**
 * Manifest read cap (PROVISIONAL, W1-m residual 2026-12-20): the
 * manifest was read unbounded on every list/snapshot/restore/diff,
 * so one huge/hostile manifest.json could OOM the daemon. Oversize
 * is refused by name and treated like corrupt (ignored, snapshot
 * files untouched) — same contract as store/session reads.
 */
export const CHECKPOINT_MANIFEST_MAX_BYTES = 16 * 1024 * 1024;

/**
 * Diff-side cap (PROVISIONAL): matches board-undo's
 * UNDO_DIFF_BYTE_CAP; checkpoint/current text over this is refused
 * by name instead of feeding an unbounded LCS diff.
 */
export const CHECKPOINT_DIFF_MAX_BYTES = 512 * 1024;

/** LCS is quadratic in lines; board-undo uses the same product cap. */
export const CHECKPOINT_DIFF_MAX_LINE_PRODUCT = 4_000_000;

/** Named refusal when a diff's line counts would blow up the LCS table. */
export function checkpointDiffLineRefusal(before: string, after: string): string | null {
  const a = before.split("\n").length;
  const b = after.split("\n").length;
  return a * b > CHECKPOINT_DIFF_MAX_LINE_PRODUCT
    ? `too many lines to diff (${a} x ${b}; cap ${CHECKPOINT_DIFF_MAX_LINE_PRODUCT})`
    : null;
}

/** True only for a plain file (dir/fifo/device snapshots never open). */
function isPlainFile(path: string): boolean {
  try { return lstatSync(path).isFile(); } catch { return false; }
}

function loadManifest(cwd: string): NamedCheckpoint[] {
  const p = manifestPath(cwd);
  const read = readJsonFileBounded(p, CHECKPOINT_MANIFEST_MAX_BYTES);
  if (!read.ok) {
    if (read.reason === "missing") return [];
    const why = read.reason === "too_large"
      ? `too large to load (${read.size} bytes, cap ${CHECKPOINT_MANIFEST_MAX_BYTES})`
      : read.reason === "unreadable" ? "unreadable (not a plain file)" : "corrupt (invalid JSON)";
    console.warn(`${BRAND.proseName} checkpoints: ${p} was ${why} — ignoring it; snapshot files on disk are left untouched.`);
    return [];
  }
  try {
    const parsed: unknown = read.value;
    if (!Array.isArray(parsed)) throw new Error("manifest is not an array");
    // Shape-filter (W2): entries without id/files must not crash
    // snapshot/restore paths that call cp.files.includes. `absent` /
    // `label` are kept only when well-typed.
    const out: NamedCheckpoint[] = [];
    for (const c of parsed) {
      if (!c || typeof c !== "object") continue;
      const cp = c as NamedCheckpoint;
      if (
        typeof cp.id !== "string" ||
        typeof cp.cwd !== "string" ||
        typeof cp.ts !== "number" || !Number.isFinite(cp.ts) ||
        !Array.isArray(cp.files) || !cp.files.every((f) => typeof f === "string")
      ) continue;
      out.push({
        id: cp.id,
        cwd: cp.cwd,
        ts: cp.ts,
        files: cp.files,
        ...(Array.isArray(cp.absent) ? { absent: cp.absent.filter((f) => typeof f === "string") } : {}),
        ...(typeof cp.label === "string" ? { label: cp.label } : {}),
      });
    }
    return out;
  } catch (e) {
    console.warn(`${BRAND.proseName} checkpoints: ${p} was corrupt (${String(e instanceof Error ? e.message : e).slice(0, 80)}) — ignoring it; snapshot files on disk are left untouched.`);
    return [];
  }
}

function saveManifest(cwd: string, list: Checkpoint[]): void {
  const dir = checkpointDir(cwd);
  mkdirSync(dir, { recursive: true });
  const p = manifestPath(cwd);
  const tmp = `${p}.tmp.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(list, null, 2), "utf-8");
  renameSync(tmp, p);
}

/**
 * Snapshot a single file before it is modified. Stores the original content
 * under the latest checkpoint. Returns the checkpoint id, or null if the file
 * does not exist (nothing to snapshot) or its path is not a safe relative one.
 */
export function snapshotFile(cwd: string, relPath: string): string | null {
  const target = checkpointTargetPath(cwd, relPath);
  if (!target.ok || !isPlainFile(target.path)) return null;
  const list = loadManifest(cwd);
  let cp = list[0];
  if (!cp) {
    cp = { id: `cp-${Date.now()}`, cwd, ts: Date.now(), files: [] };
    list.unshift(cp);
  }
  if (cp.files.includes(target.rel)) return cp.id;
  const store = checkpointSnapshotPath(cwd, cp.id, target.rel);
  if (!store.ok) return null;
  cp.files.push(target.rel);
  mkdirSync(dirname(store.path), { recursive: true });
  // Kernel copy, never whole-file into memory (W1-m): a huge file
  // snapshots byte-identically without an OOM or a size refusal
  // that would silently lose the undo point.
  copyFileSync(target.path, store.path);
  saveManifest(cwd, list);
  return cp.id;
}

/** Shared restore core: put one checkpoint's files back, by name. */
function applyCheckpoint(cwd: string, cp: NamedCheckpoint): Omit<RestoreReport, "checkpointId" | "remaining"> {
  const restored: string[] = [];
  const deleted: string[] = [];
  const refused: RefusedEntry[] = [];
  const seen = new Set<string>();
  for (const rel of cp.files) {
    if (seen.has(rel)) continue;
    seen.add(rel);
    const target = checkpointTargetPath(cwd, rel);
    if (!target.ok) {
      refused.push({ file: rel, reason: target.reason });
      continue;
    }
    const store = checkpointSnapshotPath(cwd, cp.id, rel);
    if (!store.ok) {
      refused.push({ file: rel, reason: store.reason });
      continue;
    }
    if (!existsSync(store.path)) continue; // missing snapshot: preview names it; restore skips
    if (!isPlainFile(store.path)) {
      refused.push({ file: rel, reason: "saved copy is not a plain file — undo never opens it" });
      continue;
    }
    mkdirSync(dirname(target.path), { recursive: true });
    copyFileSync(store.path, target.path); // byte-identical, no whole-file buffer
    restored.push(target.rel);
  }
  for (const rel of cp.absent ?? []) {
    if (seen.has(rel)) continue; // in files too: the snapshot wins
    seen.add(rel);
    const target = checkpointTargetPath(cwd, rel);
    if (!target.ok) {
      refused.push({ file: rel, reason: target.reason });
      continue;
    }
    if (existsSync(target.path)) {
      rmSync(target.path, { force: true });
      deleted.push(target.rel);
    }
  }
  return { restored, deleted, refused };
}

/**
 * Restore the most recent checkpoint (consumed — undo goes
 * newest-first, same as `ra undo` always has). Files recorded absent
 * at snapshot time are deleted; unsafe manifest entries are refused
 * by name and nothing outside the project is ever touched.
 */
export function restoreLatestDetailed(cwd: string): RestoreReport {
  const list = loadManifest(cwd);
  if (!list.length) return { checkpointId: null, restored: [], deleted: [], refused: [], remaining: 0 };
  const cp = list[0]!;
  const applied = applyCheckpoint(cwd, cp);
  list.shift();
  saveManifest(cwd, list);
  return { checkpointId: cp.id, ...applied, remaining: list.length };
}

/**
 * Restore the most recent checkpoint, returning every file put back
 * or removed (CLI-visible list; see restoreLatestDetailed for the
 * split + refusals).
 */
export function restoreLatest(cwd: string): string[] {
  const report = restoreLatestDetailed(cwd);
  return [...report.restored, ...report.deleted];
}

/** List pending checkpoints (newest first). */
export function listCheckpoints(cwd: string): NamedCheckpoint[] {
  return loadManifest(cwd);
}

/** Discard all checkpoints for a project. */
export function clearCheckpoints(cwd: string): void {
  const dir = checkpointDir(cwd);
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}

export interface NamedCheckpoint extends Checkpoint {
  label?: string;
  /** Files that did NOT exist at snapshot time (restore deletes them). */
  absent?: string[];
}

/**
 * Snapshot a named file set as a NEW checkpoint (P8 W1-B2 rewind).
 * Unlike snapshotFile (which folds into the latest edit-batch
 * checkpoint), this always creates a fresh entry so a session can
 * rewind to an exact point. Absent files are recorded so restore
 * can delete files created after the snapshot. Unsafe paths are
 * skipped, never recorded.
 */
export function snapshotFiles(cwd: string, files: string[], label?: string): NamedCheckpoint {
  const list = loadManifest(cwd);
  const cp: NamedCheckpoint = {
    id: `cp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    cwd,
    ts: Date.now(),
    files: [],
    absent: [],
    ...(label ? { label } : {}),
  };
  for (const rel of [...new Set(files)]) {
    const target = checkpointTargetPath(cwd, rel);
    if (!target.ok) continue;
    if (!existsSync(target.path)) {
      cp.absent!.push(target.rel);
      continue;
    }
    if (!isPlainFile(target.path)) continue; // fifo/dir/device: never opened, not recorded
    const store = checkpointSnapshotPath(cwd, cp.id, target.rel);
    if (!store.ok) continue;
    mkdirSync(dirname(store.path), { recursive: true });
    copyFileSync(target.path, store.path);
    cp.files.push(target.rel);
  }
  list.unshift(cp);
  saveManifest(cwd, list);
  return cp;
}

/**
 * Restore a named checkpoint: snapshotted files return to their
 * captured content; files absent at snapshot time are deleted.
 * The checkpoint is KEPT (rewind is not destructive — redo and
 * re-rewind stay possible). Unsafe entries refuse by name.
 */
export function restoreCheckpoint(
  cwd: string,
  id: string,
): { restored: string[]; deleted: string[]; refused: RefusedEntry[] } | null {
  const list = loadManifest(cwd);
  const cp = list.find((c) => c.id === id);
  if (!cp) return null;
  return applyCheckpoint(cwd, cp);
}

export type CheckpointContentResult =
  | { ok: true; text: string }
  | { ok: false; reason: "no_checkpoint" | "too_large" | "unreadable"; size?: number };

/**
 * Latest checkpoint's snapshot text for a file, bounded (W1-m):
 * oversize/non-file snapshots refuse by name instead of loading
 * whole into a diff. Normal sizes are byte-identical to before.
 */
export function checkpointContentBounded(
  cwd: string,
  relPath: string,
  maxBytes: number = CHECKPOINT_DIFF_MAX_BYTES,
): CheckpointContentResult {
  const list = loadManifest(cwd);
  if (!list.length) return { ok: false, reason: "no_checkpoint" };
  const store = checkpointSnapshotPath(cwd, list[0]!.id, relPath);
  if (!store.ok) return { ok: false, reason: "no_checkpoint" };
  const r = readTextFileBounded(store.path, maxBytes);
  if (r.ok) return { ok: true, text: r.text };
  if (r.reason === "missing") return { ok: false, reason: "no_checkpoint" };
  return { ok: false, reason: r.reason, size: r.size };
}

/** Return the latest checkpoint's snapshot content for a file, or null. */
export function checkpointContent(cwd: string, relPath: string): string | null {
  const r = checkpointContentBounded(cwd, relPath);
  return r.ok ? r.text : null;
}
