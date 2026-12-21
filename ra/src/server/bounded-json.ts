import type { Hash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync, statSync } from "node:fs";

/**
 * Bounded whole-file JSON reads (W1-m residual, 2026-12-20): store /
 * session / Board record files were read with unbounded
 * `readFileSync` + `JSON.parse` on hot paths (Board state build,
 * daemon session routes, session list scans), so one huge or
 * hostile file in a store directory could OOM or stall the daemon
 * that owns sessions. The session index already stat-capped its
 * own file (SESSION_INDEX_MAX_BYTES); the session bodies and Board
 * records it indexes did not.
 *
 * Contract: stat first and refuse by name (`too_large`, with the
 * size) without reading a byte past the cap; a non-file (dir/fifo
 * named *.json) is `unreadable`, never opened (a fifo open would
 * block); the read itself is fd-capped at cap+1 bytes (W1-m
 * TOCTOU residual, 2026-12-21) so a file that grows between stat
 * and read — or reports a lying stat size (procfs: size 0, real
 * content unbounded) — is refused after at most cap+1 bytes in
 * memory, never loaded whole before the refusal; the opened fd
 * is re-fstat'd (O_NONBLOCK open) so a swap-to-fifo/dir between
 * stat and open refuses instead of blocking. An invalid cap
 * (negative/NaN/Infinity, e.g. hostile arithmetic) fails closed
 * as `too_large` — it can never disable the guard. Normal sizes
 * behave exactly as the old read+parse, including BOM tolerance
 * where callers had it (the raw text is returned alongside).
 */

export type BoundedJsonResult =
  | { ok: true; value: unknown; bytes: number }
  | { ok: false; reason: "missing" | "too_large" | "unreadable" | "invalid"; size?: number };

export type BoundedFileResult =
  | { ok: true; buf: Buffer; bytes: number }
  | { ok: false; reason: "missing" | "too_large" | "unreadable"; size?: number };

/** Stat-first bounded whole-file read; see contract above. */
export function readFileBounded(path: string, maxBytes: number): BoundedFileResult {
  let size: number;
  try {
    const st = statSync(path);
    if (!st.isFile()) return { ok: false, reason: "unreadable", size: st.size };
    size = st.size;
  } catch (e) {
    const code = (e as { code?: string })?.code;
    return { ok: false, reason: code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unreadable" };
  }
  // Invalid cap fails closed: never let hostile arithmetic disable the guard.
  if (!Number.isFinite(maxBytes) || maxBytes < 0) return { ok: false, reason: "too_large", size };
  const cap = Math.floor(maxBytes);
  if (size > cap) return { ok: false, reason: "too_large", size };
  let fd: number;
  try {
    // O_NONBLOCK: a swap-to-fifo between stat and open must not block;
    // harmless on regular files. Undefined on some platforms -> 0.
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch {
    return { ok: false, reason: "unreadable", size };
  }
  try {
    const fst = fstatSync(fd);
    if (!fst.isFile()) return { ok: false, reason: "unreadable", size: fst.size };
    if (fst.size > cap) return { ok: false, reason: "too_large", size: fst.size };
    // Read at most cap+1 bytes: growth/lying stat size is refused
    // after cap+1 bytes in memory, never loaded whole first.
    const chunks: Buffer[] = [];
    let total = 0;
    while (total <= cap) {
      const want = Math.min(64 * 1024, cap + 1 - total);
      const chunk = Buffer.alloc(want);
      const n = readSync(fd, chunk, 0, want, null);
      if (n <= 0) break;
      chunks.push(chunk.subarray(0, n));
      total += n;
    }
    if (total > cap) {
      // Report the best known size: current fstat vs bytes seen.
      let known = total;
      try { known = Math.max(known, fstatSync(fd).size); } catch { /* keep bytes seen */ }
      return { ok: false, reason: "too_large", size: known };
    }
    const buf = Buffer.concat(chunks, total);
    return { ok: true, buf, bytes: total };
  } catch {
    return { ok: false, reason: "unreadable", size };
  } finally {
    closeSync(fd);
  }
}

export type BoundedTextResult =
  | { ok: true; text: string; bytes: number }
  | { ok: false; reason: "missing" | "too_large" | "unreadable"; size?: number };

/** Bounded whole-file UTF-8 read (checkpoint diff sides, W1-m). */
export function readTextFileBounded(path: string, maxBytes: number): BoundedTextResult {
  const r = readFileBounded(path, maxBytes);
  if (!r.ok) return r;
  return { ok: true, text: r.buf.toString("utf-8"), bytes: r.bytes };
}

export function readJsonFileBounded(path: string, maxBytes: number): BoundedJsonResult {
  const r = readFileBounded(path, maxBytes);
  if (!r.ok) return r;
  try {
    return { ok: true, value: JSON.parse(r.buf.toString("utf-8").replace(/^\uFEFF/, "")), bytes: r.bytes };
  } catch {
    return { ok: false, reason: "invalid", size: r.bytes };
  }
}

export type BoundedHeadResult =
  | { ok: true; text: string; bytes: number; size: number; truncated: boolean }
  | { ok: false; reason: "missing" | "unreadable"; size?: number };

/**
 * Bounded head read (W1-m residual, 2026-12-20): for files whose
 * contract is "first N bytes, labelled truncated" (AGENTS.md memory
 * chain, rules) — stat first, non-files refused without opening
 * (fifo), then at most `maxBytes` read via fd, never the whole file.
 */
export function readTextFileHead(path: string, maxBytes: number): BoundedHeadResult {
  if (!Number.isFinite(maxBytes) || maxBytes < 0) return { ok: false, reason: "unreadable" };
  maxBytes = Math.floor(maxBytes);
  let size: number;
  try {
    const st = statSync(path);
    if (!st.isFile()) return { ok: false, reason: "unreadable", size: st.size };
    size = st.size;
  } catch (e) {
    const code = (e as { code?: string })?.code;
    return { ok: false, reason: code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unreadable" };
  }
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)); } catch { return { ok: false, reason: "unreadable", size }; }
  try {
    const fst = fstatSync(fd);
    if (!fst.isFile()) return { ok: false, reason: "unreadable", size: fst.size };
    size = fst.size;
    const buf = Buffer.alloc(Math.min(maxBytes, size));
    let off = 0;
    while (off < buf.byteLength) {
      const n = readSync(fd, buf, off, buf.byteLength - off, off);
      if (n <= 0) break;
      off += n;
    }
    return { ok: true, text: buf.subarray(0, off).toString("utf-8"), bytes: off, size, truncated: size > off };
  } catch {
    return { ok: false, reason: "unreadable", size };
  } finally { closeSync(fd); }
}

export type BoundedTailResult =
  | { ok: true; text: string; bytes: number; size: number; truncated: boolean }
  | { ok: false; reason: "missing" | "unreadable"; size?: number };

/**
 * Bounded tail read (W1-m residual, 2026-12-20): for append-only
 * JSONL logs whose contract is "newest records" (team mailbox) —
 * stat first, non-files refused without opening (fifo), then at
 * most `maxBytes` read via fd from the end; a partial first line
 * left by the cut is dropped, never parsed half-way.
 */
export function readTextFileTail(path: string, maxBytes: number): BoundedTailResult {
  if (!Number.isFinite(maxBytes) || maxBytes < 0) return { ok: false, reason: "unreadable" };
  maxBytes = Math.floor(maxBytes);
  let size: number;
  try {
    const st = statSync(path);
    if (!st.isFile()) return { ok: false, reason: "unreadable", size: st.size };
    size = st.size;
  } catch (e) {
    const code = (e as { code?: string })?.code;
    return { ok: false, reason: code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unreadable" };
  }
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)); } catch { return { ok: false, reason: "unreadable", size }; }
  try {
    const fst = fstatSync(fd);
    if (!fst.isFile()) return { ok: false, reason: "unreadable", size: fst.size };
    size = fst.size;
    const want = Math.min(maxBytes, size);
    const buf = Buffer.alloc(want);
    let off = 0;
    while (off < want) {
      const n = readSync(fd, buf, off, want - off, size - want + off);
      if (n <= 0) break;
      off += n;
    }
    let text = buf.subarray(0, off).toString("utf-8");
    const truncated = size > off;
    if (truncated) {
      const nl = text.indexOf("\n");
      text = nl >= 0 ? text.slice(nl + 1) : "";
    }
    return { ok: true, text, bytes: off, size, truncated };
  } catch {
    return { ok: false, reason: "unreadable", size };
  } finally { closeSync(fd); }
}

/**
 * Streaming file hash (W1-m residual bench/harvest, 2026-12-20):
 * fixture pinning and mergeability snapshots hashed files with
 * unbounded `readFileSync`, so one huge file in a fixture or an
 * agent-written candidate worktree OOM'd the grader/pinner. This
 * feeds the caller's hash in fixed chunks — digest byte-identical
 * to hashing the whole buffer, memory bounded regardless of file
 * size or growth during the read. `retainUpToBytes` keeps the
 * contents only while the total stays within the cap (style checks
 * on small text); past it the buffer is dropped and `retained` is
 * null. Stat first: a non-file (fifo/dir) is refused by throw,
 * never opened. Throws on unreadable — callers name it.
 */
export function streamFileIntoHash(
  hash: Hash,
  path: string,
  retainUpToBytes = 0,
): { bytes: number; retained: Buffer | null } {
  const st = statSync(path);
  if (!st.isFile()) throw new Error(`not a regular file: ${path}`);
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`not a regular file: ${path}`);
    const chunk = Buffer.alloc(64 * 1024);
    let bytes = 0;
    let kept: Buffer[] | null = Number.isFinite(retainUpToBytes) && retainUpToBytes > 0 ? [] : null;
    for (;;) {
      const n = readSync(fd, chunk, 0, chunk.byteLength, null);
      if (n <= 0) break;
      const part = chunk.subarray(0, n);
      hash.update(part);
      bytes += n;
      if (kept) {
        if (bytes <= retainUpToBytes) kept.push(Buffer.from(part));
        else kept = null; // over the retain cap: drop, keep hashing
      }
    }
    return { bytes, retained: kept ? Buffer.concat(kept, bytes) : null };
  } finally { closeSync(fd); }
}

/**
 * Sane epoch-ms ceiling for disk timestamps (W1-m residual,
 * 2026-12-21): session/checkpoint files are hand-editable, and a
 * finite-but-absurd `created: 1e300` passed the old finite-only
 * checks, then crashed export/list/Board rendering with a Date
 * RangeError (`new Date(1e300).toISOString()`). Ceiling is the JS
 * Date maximum (lane-ledger precedent): everything renderable —
 * including far-future clock-skew values existing sorts rely on —
 * passes byte-identical, only unrenderable absurdity drops. 0 is the
 * "unknown" sentinel callers already use. Absurd values are
 * dropped/degraded by callers, never clamped into a fabricated
 * date and never thrown on.
 */
export const EPOCH_MS_MAX = 8.64e15; // JS Date maximum (275760-09-13)

/** The value when it is a sane epoch-ms timestamp, else undefined. */
export function saneEpochMs(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= EPOCH_MS_MAX ? v : undefined;
}
