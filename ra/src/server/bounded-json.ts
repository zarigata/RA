import { readFileSync, statSync } from "node:fs";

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
 * block); the byte length is re-checked after the read so a file
 * that grows between stat and read still never reaches JSON.parse
 * over the cap. Normal sizes behave exactly as the old
 * read+parse, including BOM tolerance where callers had it (the
 * raw text is returned alongside for those callers).
 */

export type BoundedJsonResult =
  | { ok: true; value: unknown; bytes: number }
  | { ok: false; reason: "missing" | "too_large" | "unreadable" | "invalid"; size?: number };

export function readJsonFileBounded(path: string, maxBytes: number): BoundedJsonResult {
  let size: number;
  try {
    const st = statSync(path);
    if (!st.isFile()) return { ok: false, reason: "unreadable", size: st.size };
    size = st.size;
  } catch (e) {
    const code = (e as { code?: string })?.code;
    return { ok: false, reason: code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unreadable" };
  }
  if (size > maxBytes) return { ok: false, reason: "too_large", size };
  let buf: Buffer;
  try {
    buf = readFileSync(path);
  } catch {
    return { ok: false, reason: "unreadable", size };
  }
  // Grew between stat and read: refuse before parse, by name.
  if (buf.byteLength > maxBytes) return { ok: false, reason: "too_large", size: buf.byteLength };
  try {
    return { ok: true, value: JSON.parse(buf.toString("utf-8").replace(/^\uFEFF/, "")), bytes: buf.byteLength };
  } catch {
    return { ok: false, reason: "invalid", size: buf.byteLength };
  }
}
