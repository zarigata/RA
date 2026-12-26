// tui/history.ts — prompt history for the TUI input line (parity row 42).
// Readline-like up/down recall with draft restore, bounded to the last 200
// prompts, persisted as JSON under ~/.ra (same shape as tui.json prefs).

import { writeFileSync, mkdirSync } from "node:fs";
import { readJsonFileBounded } from "../server/bounded-json.ts";
import { join } from "node:path";
import { homedir } from "node:os";

export const HISTORY_LIMIT = 200;
/** Whole-file cap (W1-m residual, 2026-12-20; PROVISIONAL): history
 *  JSON was read whole unbounded at TUI start. Oversize/non-file
 *  read as empty (recall is disposable; next add rewrites bounded). */
export const HISTORY_FILE_MAX_BYTES = 4 * 1024 * 1024;
/** W1-m entry bounds (PROVISIONAL): persisted lists, store callbacks,
 *  prompts and drafts cross delegate boundaries, so junk must degrade,
 *  never throw, coerce into invented entries, or inject terminal
 *  controls into the editor on recall. Stored entries are capped and
 *  control-stripped (newline/tab survive: multiline pastes are real
 *  prompts); the draft cap is far larger so a real in-progress paste
 *  is restored whole. Normal inputs behave byte-identical. */
export const HISTORY_ENTRY_MAX_CHARS = 16_384;
export const HISTORY_DRAFT_MAX_CHARS = 262_144;
/** Bound the scan of a hostile persisted/read list before the
 *  HISTORY_LIMIT slice, so cleaning work stays finite. */
const HISTORY_SCAN_MAX = 100_000;

const HISTORY_PATH = join(homedir(), ".ra", "history-prompts.json");

function cleanEntry(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  return v.slice(0, max).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, " ");
}
/** Junk list -> []; junk/empty entries skipped, newest HISTORY_LIMIT kept. */
function sanitizeEntries(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  let len = 0;
  try { len = v.length; } catch { return []; }
  if (!Number.isFinite(len) || len < 0) return [];
  const start = Math.max(0, len - HISTORY_SCAN_MAX);
  const out: string[] = [];
  for (let i = start; i < len; i++) {
    let raw: unknown;
    try { raw = v[i]; } catch { continue; }
    const e = cleanEntry(raw, HISTORY_ENTRY_MAX_CHARS);
    if (e) out.push(e);
  }
  return out.slice(-HISTORY_LIMIT);
}
/** Save-cap guard (2026-12-26): the default write serialised the whole
 *  list unbounded while the loader refuses over HISTORY_FILE_MAX_BYTES
 *  (oversize reads as empty) — 200 entries at HISTORY_ENTRY_MAX_CHARS
 *  of multibyte text serialise to ~9.8 MB, so one add silently wiped
 *  all recall on next start and every later add rewrote over-cap.
 *  Recall is disposable and newest-first valuable: shed oldest until
 *  the pretty form fits (byte-identical when it already fits), UTF-8
 *  bytes not chars. A single entry is bounded upstream
 *  (HISTORY_ENTRY_MAX_CHARS, worst-case escaped ~98 KB), so the
 *  truncate-last path only guards unbounded direct callers. */
export function serializePromptHistory(entries: string[]): string {
  const list = (Array.isArray(entries) ? entries : []).slice(-HISTORY_LIMIT);
  if (!list.length) return "[]\n";
  const parts = list.map((e) => "  " + JSON.stringify(typeof e === "string" ? e : ""));
  const partBytes = parts.map((p) => Buffer.byteLength(p, "utf-8"));
  // "[\n" + parts.join(",\n") + "\n]\n"
  let total = 2 + partBytes.reduce((s, b) => s + b, 0) + 2 * (parts.length - 1) + 3;
  let start = 0;
  while (total > HISTORY_FILE_MAX_BYTES && start < parts.length - 1) {
    total -= partBytes[start]! + 2;
    start++;
  }
  if (total > HISTORY_FILE_MAX_BYTES) {
    let e = list[list.length - 1]!;
    while (e.length && Buffer.byteLength(JSON.stringify([e], null, 2) + "\n", "utf-8") > HISTORY_FILE_MAX_BYTES) {
      e = e.slice(0, Math.floor(e.length / 2));
    }
    return JSON.stringify(e ? [e] : [], null, 2) + "\n";
  }
  return "[\n" + parts.slice(start).join(",\n") + "\n]\n";
}
function safeGet(obj: unknown, key: string): unknown {
  try { return (obj as Record<string, unknown>)?.[key]; } catch { return undefined; }
}

export interface PromptHistory {
  /** Prompts oldest→newest, at most HISTORY_LIMIT entries. */
  entries(): string[];
  /** Record a submitted prompt (dedup vs the previous entry, trim, bound). */
  add(prompt: string): void;
  /** Navigate up (older) from the draft; saves `draft` for restore. Returns the recalled prompt or null. */
  up(draft: string): string | null;
  /** Navigate down (newer); returns the next entry, or the saved draft at the end. */
  down(): string | null;
  /** True while navigating (index set). */
  browsing(): boolean;
}

/**
 * Pure navigation/recall state machine over a list of prompts. The TUI owns
 * the editor text; this class only tracks position. Newest-first indices:
 * `index` counts back from the end (0 = not browsing, 1 = newest entry).
 */
export function createPromptHistory(persisted: string[] = [], store: {
  read?: () => string[];
  write?: (entries: string[]) => void;
} = {}): PromptHistory {
  let entries = sanitizeEntries(persisted);
  let index = 0;
  let savedDraft = "";
  const storeObj = typeof store === "object" && store !== null ? store : {};
  const readRaw = safeGet(storeObj, "read");
  const writeRaw = safeGet(storeObj, "write");
  // Absent callback -> file default; present-but-junk -> inert (a junk
  // write must not silently fall back to writing the real ~/.ra file).
  const read: () => unknown = typeof readRaw === "function"
    ? (readRaw as () => unknown)
    : readRaw === undefined
      ? () => {
          const r = readJsonFileBounded(HISTORY_PATH, HISTORY_FILE_MAX_BYTES);
          return r.ok && Array.isArray(r.value) ? r.value : [];
        }
      : () => [];
  const write: (list: string[]) => void = typeof writeRaw === "function"
    ? (writeRaw as (list: string[]) => void)
    : writeRaw === undefined
      ? (list: string[]) => {
          try {
            mkdirSync(join(homedir(), ".ra"), { recursive: true });
            writeFileSync(HISTORY_PATH, serializePromptHistory(list));
          } catch { /* read-only home */ }
        }
      : () => {};
  if (!entries.length) {
    try { entries = sanitizeEntries(read()); } catch { /* corrupt/absent */ }
  }
  return {
    entries: () => [...entries],
    add(prompt: string) {
      const p = cleanEntry(prompt, HISTORY_ENTRY_MAX_CHARS).trim();
      if (!p) return;
      if (entries[entries.length - 1] === p) return; // consecutive dedup
      entries.push(p);
      if (entries.length > HISTORY_LIMIT) entries = entries.slice(-HISTORY_LIMIT);
      index = 0;
      savedDraft = "";
      // Caller store is delegate code: a throwing/mutating write must
      // neither crash the TUI nor corrupt live state (copy passed).
      try { write([...entries]); } catch { /* persistence is disposable */ }
    },
    up(draft: string) {
      if (!entries.length) return null;
      if (index === 0) savedDraft = cleanEntry(draft, HISTORY_DRAFT_MAX_CHARS);
      index = Math.min(index + 1, entries.length);
      return entries[entries.length - index] ?? null;
    },
    down() {
      if (index === 0) return null;
      index--;
      return index === 0 ? savedDraft : entries[entries.length - index] ?? null;
    },
    browsing: () => index > 0,
  };
}

// ponytail: single shared instance — the TUI is one process, one input line;
// tests inject their own via createPromptHistory(store).
let shared: PromptHistory | null = null;
export function promptHistory(): PromptHistory {
  return shared ??= createPromptHistory();
}
