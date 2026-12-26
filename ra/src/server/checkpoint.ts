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
import { readJsonFileBounded, readTextFileBounded, saneEpochMs } from "./bounded-json.ts";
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

/** Core hostile-shape bounds (W1-m residual, 2026-12-23;
 *  PROVISIONAL deny/default): checkpoint/rewind/redo/import delegate
 *  cores read cwd/id/label/files directly, so null cwd/id, throwing
 *  getters and proxy file lists crashed raw, a 100k-char cwd/label/id
 *  was persisted verbatim into paths/manifests, and clearCheckpoints
 *  on a hostile cwd could aim rmSync at a derived store (all proven
 *  live). Invalid cwd/id/path refuses or no-ops by name, scans and
 *  labels are capped; normal checkpoints are byte-identical. */
export const CHECKPOINT_CWD_MAX_CHARS = 4096;
export const CHECKPOINT_ID_MAX_CHARS = 128;
export const CHECKPOINT_REL_MAX_CHARS = 4096;
export const CHECKPOINT_LABEL_MAX_CHARS = 512;
export const CHECKPOINT_FILES_SCAN_MAX = 10_000;
export const CHECKPOINT_MANIFEST_ENTRIES_MAX = 4096;
function coreCwd(cwd: unknown): string | null {
  return typeof cwd === "string" && cwd.length > 0 && cwd.length <= CHECKPOINT_CWD_MAX_CHARS && !cwd.includes("\0")
    ? cwd : null;
}
function coreLabel(label: unknown): string | undefined {
  return typeof label === "string" && label ? label.slice(0, CHECKPOINT_LABEL_MAX_CHARS) : undefined;
}
function coreFiles(v: unknown): unknown[] {
  try { return Array.isArray(v) ? v.slice(0, CHECKPOINT_FILES_SCAN_MAX) : []; } catch { return []; }
}

function checkpointDir(cwd: string): string {
  const slug = slugifyCwd(typeof cwd === "string" ? cwd.slice(0, CHECKPOINT_CWD_MAX_CHARS) : "");
  // Bound the store dirname: a deep cwd slug past the filesystem
  // component limit could never be created; hash-suffix instead.
  const bounded = slug.length <= 240 ? slug
    : `${slug.slice(0, 220)}-${Bun.hash(slug).toString(36)}`;
  return join(RA_GLOBAL, "checkpoints", bounded);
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
  if (rel.length > CHECKPOINT_REL_MAX_CHARS) return { ok: false, reason: "path is too long to restore safely" };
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
  const rootCwd = coreCwd(cwd);
  if (!rootCwd) return { ok: false, reason: "project folder is not a usable path" };
  const root = resolve(rootCwd);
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
  if (typeof checkpointId !== "string" || checkpointId.length > CHECKPOINT_ID_MAX_CHARS || !CHECKPOINT_ID_RE.test(checkpointId) || checkpointId.includes("..")) {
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
  if (typeof before !== "string" || typeof after !== "string") return "diff input is not text";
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
    for (const c of parsed.slice(0, CHECKPOINT_MANIFEST_ENTRIES_MAX)) {
      if (!c || typeof c !== "object") continue;
      const cp = c as NamedCheckpoint;
      if (
        typeof cp.id !== "string" || cp.id.length > CHECKPOINT_ID_MAX_CHARS ||
        typeof cp.cwd !== "string" || cp.cwd.length > CHECKPOINT_CWD_MAX_CHARS ||
        saneEpochMs(cp.ts) === undefined ||
        !Array.isArray(cp.files)
      ) continue;
      const files = cp.files.slice(0, CHECKPOINT_FILES_SCAN_MAX)
        .filter((f): f is string => typeof f === "string" && f.length <= CHECKPOINT_REL_MAX_CHARS);
      out.push({
        id: cp.id,
        cwd: cp.cwd,
        ts: cp.ts,
        files,
        ...(Array.isArray(cp.absent) ? { absent: cp.absent.slice(0, CHECKPOINT_FILES_SCAN_MAX).filter((f): f is string => typeof f === "string" && f.length <= CHECKPOINT_REL_MAX_CHARS) } : {}),
        ...(coreLabel(cp.label) ? { label: coreLabel(cp.label) } : {}),
      });
    }
    return out;
  } catch (e) {
    console.warn(`${BRAND.proseName} checkpoints: ${p} was corrupt (${String(e instanceof Error ? e.message : e).slice(0, 80)}) — ignoring it; snapshot files on disk are left untouched.`);
    return [];
  }
}

function saveManifest(cwd: string, list: NamedCheckpoint[]): void {
  const dir = checkpointDir(cwd);
  mkdirSync(dir, { recursive: true });
  const p = manifestPath(cwd);
  // Never write a manifest the bounded loader would refuse to read
  // back (2026-12-26): entries accumulated unbounded, so the file
  // crossed CHECKPOINT_MANIFEST_MAX_BYTES, loadManifest ignored it,
  // and the next save silently wiped every older checkpoint from
  // the index. Shed PROVISIONAL, newest kept: first the counts the
  // loader already slices away (invisible either way), then oldest
  // entries, then — single entry still over — its oldest files.
  // Warn by name what was shed; normal manifests byte-identical.
  let shedEntries = 0;
  let shedFiles = 0;
  if (list.length > CHECKPOINT_MANIFEST_ENTRIES_MAX) {
    shedEntries += list.length - CHECKPOINT_MANIFEST_ENTRIES_MAX;
    list = list.slice(0, CHECKPOINT_MANIFEST_ENTRIES_MAX);
  }
  list = list.map((cp) => {
    const files = Array.isArray(cp.files) ? cp.files.slice(0, CHECKPOINT_FILES_SCAN_MAX) : cp.files;
    const absent = Array.isArray(cp.absent) ? cp.absent.slice(0, CHECKPOINT_FILES_SCAN_MAX) : cp.absent;
    shedFiles += (Array.isArray(cp.files) ? cp.files.length - files.length : 0)
      + (Array.isArray(cp.absent) ? cp.absent.length - (absent?.length ?? 0) : 0);
    return files === cp.files && absent === cp.absent ? cp : { ...cp, files, ...(absent ? { absent } : {}) };
  });
  let body = JSON.stringify(list, null, 2);
  while (Buffer.byteLength(body) > CHECKPOINT_MANIFEST_MAX_BYTES && list.length > 1) {
    // Estimate per-entry bytes once so shedding many entries does
    // not re-stringify the whole manifest per pop.
    const over = Buffer.byteLength(body) - CHECKPOINT_MANIFEST_MAX_BYTES;
    let freed = 0;
    while (list.length > 1 && freed <= over) {
      freed += Buffer.byteLength(JSON.stringify(list[list.length - 1], null, 2)) + 2;
      list.pop();
      shedEntries++;
    }
    body = JSON.stringify(list, null, 2);
  }
  if (Buffer.byteLength(body) > CHECKPOINT_MANIFEST_MAX_BYTES && list.length === 1) {
    const cp = { ...list[0]!, files: [...(list[0]!.files ?? [])], absent: [...(list[0]!.absent ?? [])] };
    while (Buffer.byteLength(body) > CHECKPOINT_MANIFEST_MAX_BYTES && (cp.files.length || cp.absent.length)) {
      const over = Buffer.byteLength(body) - CHECKPOINT_MANIFEST_MAX_BYTES;
      let freed = 0;
      while (freed <= over && (cp.files.length || cp.absent.length)) {
        const dropped = cp.files.length ? cp.files.shift()! : cp.absent.shift()!;
        freed += Buffer.byteLength(JSON.stringify(dropped)) + 8;
        shedFiles++;
      }
      body = JSON.stringify([cp], null, 2);
    }
    list = [cp];
  }
  if (shedEntries || shedFiles) {
    console.warn(`${BRAND.proseName} checkpoints: ${p} would exceed the ${CHECKPOINT_MANIFEST_MAX_BYTES}-byte load cap — shed ${shedEntries} oldest checkpoint(s) and ${shedFiles} oldest file record(s) so the manifest stays loadable; newest kept.`);
  }
  const tmp = `${p}.tmp.${process.pid}`;
  writeFileSync(tmp, body, "utf-8");
  renameSync(tmp, p);
}

/**
 * Snapshot a single file before it is modified. Stores the original content
 * under the latest checkpoint. Returns the checkpoint id, or null if the file
 * does not exist (nothing to snapshot) or its path is not a safe relative one.
 */
export function snapshotFile(cwd: string, relPath: string): string | null {
  if (!coreCwd(cwd)) return null;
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
  if (!coreCwd(cwd)) return { checkpointId: null, restored: [], deleted: [], refused: [], remaining: 0 };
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
  return coreCwd(cwd) ? loadManifest(cwd) : [];
}

/** Discard all checkpoints for a project. */
export function clearCheckpoints(cwd: string): void {
  if (!coreCwd(cwd)) return; // never aim rmSync at a derived store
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
  const safeLabel = coreLabel(label);
  const cp: NamedCheckpoint = {
    id: `cp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    cwd: coreCwd(cwd) ?? "",
    ts: Date.now(),
    files: [],
    absent: [],
    ...(safeLabel ? { label: safeLabel } : {}),
  };
  if (!coreCwd(cwd)) return cp; // unsaved: no store aimed at a hostile cwd
  const list = loadManifest(cwd);
  for (const rel of [...new Set(coreFiles(files))]) {
    const target = checkpointTargetPath(cwd, rel as string);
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
  if (!coreCwd(cwd) || typeof id !== "string" || id.length > CHECKPOINT_ID_MAX_CHARS) return null;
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
  if (!coreCwd(cwd)) return { ok: false, reason: "no_checkpoint" };
  const cap = typeof maxBytes === "number" && Number.isFinite(maxBytes) && maxBytes > 0
    ? Math.min(Math.floor(maxBytes), 64 * 1024 * 1024) : CHECKPOINT_DIFF_MAX_BYTES;
  const list = loadManifest(cwd);
  if (!list.length) return { ok: false, reason: "no_checkpoint" };
  const store = checkpointSnapshotPath(cwd, list[0]!.id, relPath);
  if (!store.ok) return { ok: false, reason: "no_checkpoint" };
  const r = readTextFileBounded(store.path, cap);
  if (r.ok) return { ok: true, text: r.text };
  if (r.reason === "missing") return { ok: false, reason: "no_checkpoint" };
  return { ok: false, reason: r.reason, size: r.size };
}

/** Return the latest checkpoint's snapshot content for a file, or null. */
export function checkpointContent(cwd: string, relPath: string): string | null {
  const r = checkpointContentBounded(cwd, relPath);
  return r.ok ? r.text : null;
}
