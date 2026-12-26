// Scoped context packets + compressed returns (P4.11 token laws).
// A subagent receives only its declared file set, truncated honestly
// with markers — never the whole repo "just in case". Its return is a
// capped summary plus artifact references; raw transcripts stay with
// the subagent and never flow upward to the lead.

import { join } from "node:path";
import { readTextFileHead } from "../server/bounded-json.ts";

export interface PacketFile {
  path: string;
  chars: number;
  truncated: boolean;
}

export interface ContextPacket {
  text: string;
  files: PacketFile[];
  /** Rough token estimate (chars/4) used for budget reservation. */
  estTokens: number;
}

export const PACKET_FILE_HEAD_MAX_BYTES = 1024 * 1024;

/** PROVISIONAL entry caps (W1-m 2026-12-23): junk shapes deny/clamp,
 *  never throw and never unbound the packet. Legit callers pass
 *  maxChars 280..24_000 and a declared file set. */
export const PACKET_MAX_FILES = 1_024;
export const PACKET_MAX_PATH_CHARS = 8_192;
export const PACKET_MAX_CHARS_CAP = 1_048_576;
export const COMPRESS_MAX_CHARS_CAP = 1_048_576;

function saneCap(value: unknown, fallback: number, cap: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(cap, Math.max(0, Math.floor(value)));
}

/** Guarded one-read snapshot of the declared file list (W1-m
 *  2026-12-26, PROVISIONAL): a Proxy/revoked-proxy list or throwing
 *  length/element getters threw raw (secret-bearing messages) out of
 *  packet building. Unreadable list degrades to no files (safe
 *  direction: include nothing); an unreadable element degrades to
 *  that entry only. Length is read once and capped before iterating,
 *  so a hostile length cannot unbound the loop. */
function snapshotFiles(files: unknown): unknown[] {
  try {
    if (!Array.isArray(files)) return [];
    const rawLen: unknown = files.length;
    const len =
      typeof rawLen === "number" && Number.isFinite(rawLen)
        ? Math.min(Math.max(0, Math.floor(rawLen)), PACKET_MAX_FILES)
        : 0;
    const out: unknown[] = [];
    for (let i = 0; i < len; i++) {
      try {
        out.push(files[i]);
      } catch {
        out.push(null); // unreadable element -> (invalid) entry below
      }
    }
    return out;
  } catch {
    return [];
  }
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function buildContextPacket(cwd: string, files: string[], maxChars = 24_000): ContextPacket {
  const safeCwd = typeof cwd === "string" ? cwd : "";
  const list = snapshotFiles(files);
  const cap = saneCap(maxChars, 24_000, PACKET_MAX_CHARS_CAP);
  const perFile = list.length ? Math.max(800, Math.floor(cap / list.length)) : cap;
  cwd = safeCwd;
  const parts: string[] = [];
  const meta: PacketFile[] = [];
  for (const f of list) {
    // Control-char paths are invalid: a newline in the path spoofed
    // the `--- path ---` packet markers (fake trusted sections).
    if (
      typeof f !== "string" ||
      f.length === 0 ||
      f.length > PACKET_MAX_PATH_CHARS ||
      CONTROL_CHARS.test(f)
    ) {
      meta.push({ path: "(invalid)", chars: 0, truncated: false });
      parts.push(`--- (invalid) (unreadable) ---`);
      continue;
    }
    const full = join(cwd, f);
    // W1-m residual (2026-12-20): head-read cap, PROVISIONAL. Packet
    // files were read whole then truncated (fifo blocked, huge file
    // OOM'd despite the packet cap). Files at/under the head cap keep
    // byte-identical packet text incl. the exact char-count marker;
    // larger files slice from the head with a byte-labelled marker.
    const head = readTextFileHead(full, PACKET_FILE_HEAD_MAX_BYTES);
    if (!head.ok) {
      meta.push({ path: f, chars: 0, truncated: false });
      parts.push(`--- ${f} (${head.reason === "missing" ? "missing" : "unreadable"}) ---`);
      continue;
    }
    const content = head.text;
    const truncated = head.truncated || content.length > perFile;
    const slice = !truncated
      ? content
      : head.truncated
        ? `${content.slice(0, perFile)}\n[…truncated: file is ${head.size} bytes, head-read cap ${PACKET_FILE_HEAD_MAX_BYTES}]`
        : `${content.slice(0, perFile)}\n[…truncated ${content.length - perFile} chars]`;
    meta.push({ path: f, chars: slice.length, truncated });
    parts.push(`--- ${f} ---\n${slice}`);
  }
  const text = parts.join("\n\n");
  return { text, files: meta, estTokens: Math.ceil(text.length / 4) };
}

/** Cap a subagent's return: keep head + tail, mark the cut.
 *  Junk raw reads empty; junk/non-finite cap falls back to the
 *  default (a NaN/negative cap used to bypass the cap entirely). */
export function compressReturn(raw: string, maxChars = 1200): string {
  const clean = typeof raw === "string" ? raw.trim() : "";
  const cap = saneCap(maxChars, 1200, COMPRESS_MAX_CHARS_CAP);
  if (clean.length <= cap) return clean;
  if (cap < 80) return clean.slice(0, cap); // marker cannot fit honestly
  const head = Math.floor(cap * 0.7);
  const tail = cap - head - 40;
  return `${clean.slice(0, head)}\n[…${clean.length - head - tail} chars compressed…]\n${clean.slice(clean.length - tail)}`;
}
