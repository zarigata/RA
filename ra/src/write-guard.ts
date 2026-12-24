// Write optimistic-concurrency guard (ROADMAP 2026-12-06 meta-watch,
// Kilo/OpenCode shape): a session that READ a file may only WRITE/EDIT
// it while the on-disk content still matches what it read. Parallel
// agents (or the user, or a bash sed) changing the file in between
// turns the next write into a named stale-read refusal instead of a
// silent clobber. Fingerprints are content hashes (sha256 of the raw
// bytes), never mtimes — a touch is not a change, a same-size edit is.
//
// Scope (PROVISIONAL, recorded in ROADMAP): only read-tracked files
// are guarded. A never-read existing file may still be written
// (fence-write recovery, generated files, mentor patches rely on it);
// the dispatch preview records a fingerprint, so even never-read
// writes are guarded across the approval window. Re-READ refreshes
// the fingerprint and is always the named unblock.

import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { readFileBounded } from "./server/bounded-json.ts";

/** abs path -> sha256 hex of content at read time, null = absent then. */
export type ReadFingerprints = Map<string, string | null>;

export interface FingerprintHolder {
  readFingerprints?: ReadFingerprints;
}

export function fingerprintContent(content: string | Buffer): string {
  // W1-m entry bounds: junk content raw-threw from createHash. A
  // marker that can never equal a real hash/marker fails closed:
  // any stale check against it refuses instead of clobbering.
  if (typeof content !== "string" && !Buffer.isBuffer(content)) return "invalid:content";
  return createHash("sha256").update(content).digest("hex");
}

/** W1-m entry bounds: a corrupt holder (null, hostile getter, fake
 *  non-Map fingerprints whose has() lies) raw-threw or failed OPEN
 *  (stale check returned null = write proceeds). Resolve to a real
 *  Map or null; callers fail closed on null. A settable holder with
 *  junk fingerprints is repaired to a fresh Map. */
function store(holder: FingerprintHolder, repair = false): ReadFingerprints | null {
  try {
    if (!holder || typeof holder !== "object") return null;
    const cur = holder.readFingerprints;
    if (cur instanceof Map) return cur;
    if (cur !== undefined && cur !== null) {
      // Present but not a real Map: corrupt, never trust its has/get.
      // Only an explicit READ baseline (recordFingerprint) may repair
      // it; checks/previews fail closed rather than lose the baseline.
      if (!repair) return null;
      try { holder.readFingerprints = new Map(); } catch { return null; }
      return holder.readFingerprints instanceof Map ? holder.readFingerprints : null;
    }
    holder.readFingerprints = new Map();
    return holder.readFingerprints instanceof Map ? holder.readFingerprints : null;
  } catch { return null; }
}

function validAbs(abs: unknown): abs is string {
  return typeof abs === "string" && abs.length > 0;
}

/** Record what a read (or dispatch preview) just saw. null = absent. */
export function recordFingerprint(holder: FingerprintHolder, abs: string, content: string | Buffer | null): void {
  const m = store(holder, true);
  if (!m || !validAbs(abs)) return;
  m.set(abs, content === null ? null : fingerprintContent(content));
}

/**
 * Record only when this session has no baseline yet. Dispatch
 * previews use this: a preview must never overwrite an earlier READ
 * baseline, or an external change between READ and WRITE would be
 * silently adopted as the new baseline and the clobber would pass.
 */
export function recordFingerprintIfAbsent(holder: FingerprintHolder, abs: string, content: string | Buffer | null): void {
  const m = store(holder);
  if (m && validAbs(abs) && !m.has(abs)) recordFingerprint(holder, abs, content);
}

/** W1-m residual (2026-12-20, PROVISIONAL): fingerprinting read the
 *  whole file unbounded on every stale check / current-record — a
 *  fifo blocked on open, a multi-GB file OOM'd before the edit tools
 *  could refuse by name. Above this cap (aligned with the agent read
 *  cap) the fingerprint is a stat marker (size + mtime): a same-size
 *  same-mtime rewrite above the cap is the accepted blind spot, named
 *  here; any size/mtime change still trips the stale refusal, and a
 *  hash baseline vs an oversize marker never compares equal. */
export const FINGERPRINT_MAX_BYTES = 8 * 1024 * 1024;

/** Fingerprint of the current on-disk state; null = absent. Never
 *  opens a non-regular file, never reads past the cap. */
export function fingerprintFile(abs: string): string | null {
  // Junk path must not read as "absent" (null): that compares equal
  // to a read-as-absent baseline and fails open.
  if (!validAbs(abs)) return "unreadable:invalid-path";
  let st;
  try { st = statSync(abs); } catch { return null; }
  if (!st.isFile()) return `nonfile:${st.size}:${st.mtimeMs}`;
  if (st.size > FINGERPRINT_MAX_BYTES) return `oversize:${st.size}:${st.mtimeMs}`;
  // fd-capped read (W1-m): a lying-size file (procfs stat 0) was
  // read whole past the cap before the oversize marker fired; a
  // delete between stat and read threw raw instead of absent.
  const read = readFileBounded(abs, FINGERPRINT_MAX_BYTES);
  if (!read.ok) {
    if (read.reason === "missing") return null;
    if (read.reason === "too_large") return `oversize:${read.size ?? FINGERPRINT_MAX_BYTES + 1}:${st.mtimeMs}`;
    return `unreadable:${st.size}:${st.mtimeMs}`;
  }
  return fingerprintContent(read.buf);
}

/** Record a precomputed fingerprint value (move of an oversize file). */
export function recordFingerprintValue(holder: FingerprintHolder, abs: string, value: string | null): void {
  const m = store(holder, true);
  if (!m || !validAbs(abs)) return;
  m.set(abs, value === null || typeof value === "string" ? value : "invalid:value");
}

/** Record the current on-disk state of `abs` as seen. */
export function recordCurrentFingerprint(holder: FingerprintHolder, abs: string): void {
  recordFingerprintValue(holder, abs, fingerprintFile(abs));
}

/**
 * The named refusal when `abs` changed since this session read it, or
 * null when the write may proceed (unchanged, or never read-tracked).
 */
export function staleReadRefusal(holder: FingerprintHolder, abs: string, displayPath: string): string | null {
  const seen = store(holder);
  const shown = typeof displayPath === "string" && displayPath ? displayPath : String(abs);
  if (!seen || !validAbs(abs)) {
    // Corrupt holder/path: fail closed, never wave the write through.
    return `Error: stale-read refused (optimistic-concurrency): ${shown} fingerprint state is unreadable — refusing to clobber. Re-READ ${shown} and retry against the current content.`;
  }
  if (!seen.has(abs)) return null;
  const expected = seen.get(abs)!;
  const current = fingerprintFile(abs);
  if (current === expected) return null;
  const what = expected === null
    ? "was created after this session read it as absent"
    : current === null
      ? "was deleted after this session read it"
      : "changed since this session read it";
  return `Error: stale-read refused (optimistic-concurrency): ${shown} ${what} — refusing to clobber the newer state. Re-READ ${shown} and retry against the current content.`;
}

/** After a successful mutation the written content is the new baseline. */
export function recordWrittenFingerprint(holder: FingerprintHolder, abs: string, content: string | Buffer): void {
  recordFingerprint(holder, abs, content);
}

export function forgetFingerprint(holder: FingerprintHolder, abs: string): void {
  const m = store(holder);
  if (m && validAbs(abs)) m.delete(abs);
}

// ------------------------------------------------------------------
// Per-path write serialization: concurrent applies to the same path
// queue in arrival order instead of interleaving. The tool applies
// themselves are synchronous today, so this guards the async seams
// around them (approval waits, future async applies) and gives
// parallel-agent dispatch a deterministic order per path.

const pathTails = new Map<string, Promise<unknown>>();

export function withPathWriteLock<T>(abs: string, fn: () => T | Promise<T>): Promise<T> {
  // W1-m: junk fn silently resolved undefined; junk path keyed a
  // lock nobody else could contend. Reject by name, fn never runs.
  if (!validAbs(abs) || typeof fn !== "function") {
    return Promise.reject(new Error("write-lock refused: invalid path or callback"));
  }
  const prev = pathTails.get(abs) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  // The tail never rejects, so one failed write cannot wedge the path.
  const tail = run.then(() => undefined, () => undefined);
  pathTails.set(abs, tail);
  void tail.then(() => {
    if (pathTails.get(abs) === tail) pathTails.delete(abs);
  });
  return run;
}

/** Lock several paths (move: source + destination) in sorted order. */
export function withPathWriteLocks<T>(absPaths: string[], fn: () => T | Promise<T>): Promise<T> {
  // W1-m: null/non-array paths spread to [] and ran fn UNLOCKED.
  if (!Array.isArray(absPaths) || typeof fn !== "function" || !absPaths.every(validAbs)) {
    return Promise.reject(new Error("write-lock refused: invalid paths or callback"));
  }
  const sorted = [...new Set(absPaths)].sort();
  const nest = (i: number): Promise<T> =>
    i >= sorted.length ? Promise.resolve().then(fn) : withPathWriteLock(sorted[i]!, () => nest(i + 1));
  return nest(0);
}
