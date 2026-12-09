// Checkpoint/undo — snapshot files before an agent edit batch, restore on demand.

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { RA_GLOBAL, slugifyCwd } from "../../../anubis/src/config.ts";

export interface Checkpoint {
  id: string;
  cwd: string;
  ts: number;
  files: string[]; // relative paths snapshotted
}

function checkpointDir(cwd: string): string {
  const slug = slugifyCwd(cwd);
  return join(RA_GLOBAL, "checkpoints", slug);
}

function manifestPath(cwd: string): string {
  return join(checkpointDir(cwd), "manifest.json");
}

function loadManifest(cwd: string): Checkpoint[] {
  const p = manifestPath(cwd);
  if (!existsSync(p)) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(p, "utf-8"));
    if (!Array.isArray(parsed)) throw new Error("manifest is not an array");
    // Shape-filter (W2): entries without id/files must not crash
    // snapshot/restore paths that call cp.files.includes.
    return parsed.filter(
      (c): c is Checkpoint =>
        !!c && typeof c === "object" &&
        typeof (c as Checkpoint).id === "string" &&
        typeof (c as Checkpoint).cwd === "string" &&
        typeof (c as Checkpoint).ts === "number" && Number.isFinite((c as Checkpoint).ts) &&
        Array.isArray((c as Checkpoint).files) &&
        (c as Checkpoint).files.every((f) => typeof f === "string"),
    );
  } catch (e) {
    console.warn(`RA checkpoints: ${p} was corrupt (${String(e instanceof Error ? e.message : e).slice(0, 80)}) — ignoring it; snapshot files on disk are left untouched.`);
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
 * does not exist (nothing to snapshot).
 */
export function snapshotFile(cwd: string, relPath: string): string | null {
  const abs = join(cwd, relPath);
  if (!existsSync(abs)) return null;
  const content = readFileSync(abs, "utf-8");
  const list = loadManifest(cwd);
  let cp = list[0];
  if (!cp) {
    cp = { id: `cp-${Date.now()}`, cwd, ts: Date.now(), files: [] };
    list.unshift(cp);
  }
  if (cp.files.includes(relPath)) return cp.id;
  if (!cp.files.includes(relPath)) cp.files.push(relPath);
  const store = join(checkpointDir(cwd), cp.id, relPath);
  mkdirSync(dirname(store), { recursive: true });
  writeFileSync(store, content, "utf-8");
  saveManifest(cwd, list);
  return cp.id;
}

/** Restore the most recent checkpoint, returning the list of restored files. */
export function restoreLatest(cwd: string): string[] {
  const list = loadManifest(cwd);
  if (!list.length) return [];
  const cp = list[0];
  const restored: string[] = [];
  for (const rel of cp.files) {
    const store = join(checkpointDir(cwd), cp.id, rel);
    if (!existsSync(store)) continue;
    const abs = join(cwd, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, readFileSync(store, "utf-8"), "utf-8");
    restored.push(rel);
  }
  // Drop the consumed checkpoint.
  list.shift();
  saveManifest(cwd, list);
  return restored;
}

/** List pending checkpoints (newest first). */
export function listCheckpoints(cwd: string): Checkpoint[] {
  return loadManifest(cwd);
}

/** Discard all checkpoints for a project. */
export function clearCheckpoints(cwd: string): void {
  const dir = checkpointDir(cwd);
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}

/** Return the latest checkpoint's snapshot content for a file, or null. */
export function checkpointContent(cwd: string, relPath: string): string | null {
  const list = loadManifest(cwd);
  if (!list.length) return null;
  const cp = list[0];
  const store = join(checkpointDir(cwd), cp.id, relPath);
  if (!existsSync(store)) return null;
  return readFileSync(store, "utf-8");
}
