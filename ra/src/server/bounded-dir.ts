import { opendirSync, type Dirent } from "node:fs";

/**
 * Bounded one-directory scans (W1-m residual, 2026-12-20):
 * `readdirSync(dir)` materialises EVERY entry name of a directory
 * into one array before any cap, filter, or sort applies, so a
 * hostile or accidental huge directory (millions of entries in an
 * untrusted cwd / `.ra/` config dir) OOMs or stalls startup, the
 * TUI, and agent tools even where downstream counts were capped.
 *
 * Contract: stream entries one at a time via `opendirSync` +
 * `readSync()` (Bun's Dir is not sync-iterable), stop at the
 * caller's scan cap, and report `truncated` honestly when at
 * least one more entry existed past the cap — a truncated subset
 * is never presented as complete by this helper; callers either
 * surface the truncation or refuse. Missing / not-a-directory /
 * unreadable throws exactly like `readdirSync`, so existing
 * try/catch callers keep their semantics. A non-finite or
 * negative cap fails closed to 0 scanned (never unbounded).
 * Entry order is the OS order, same as `readdirSync`.
 */

export interface DirScanResult {
  /** Entries handed to the visitor (<= cap). */
  scanned: number;
  /** True when an entry existed past the cap (subset is partial). */
  truncated: boolean;
  /** True when the visitor stopped the scan early. */
  stopped: boolean;
}

function clampCap(maxScanned: number): number {
  return Number.isFinite(maxScanned) ? Math.max(0, Math.floor(maxScanned)) : 0;
}

/** Stream one directory, visiting at most `maxScanned` entries.
 *  Return `false` from `visit` to stop early. Throws like readdirSync. */
export function scanDirBounded(
  dir: string,
  maxScanned: number,
  visit: (name: string, entry: Dirent) => boolean | void,
  fsLike: { opendirSync: typeof opendirSync } = { opendirSync },
): DirScanResult {
  const cap = clampCap(maxScanned);
  const handle = fsLike.opendirSync(dir);
  let scanned = 0;
  let truncated = false;
  let stopped = false;
  try {
    for (;;) {
      const entry = handle.readSync();
      if (entry === null) break;
      if (scanned >= cap) { truncated = true; break; }
      scanned++;
      if (visit(entry.name, entry) === false) { stopped = true; break; }
    }
  } finally {
    try { handle.closeSync(); } catch { /* already closed */ }
  }
  return { scanned, truncated, stopped };
}

/** Collect at most `maxEntries` names; `truncated` when more existed. */
export function readDirNamesBounded(
  dir: string,
  maxEntries: number,
  fsLike?: { opendirSync: typeof opendirSync },
): { names: string[]; truncated: boolean } {
  const names: string[] = [];
  const r = scanDirBounded(dir, maxEntries, (name) => { names.push(name); }, fsLike);
  return { names, truncated: r.truncated };
}

/** Collect at most `maxEntries` Dirents; `truncated` when more existed. */
export function readDirEntriesBounded(
  dir: string,
  maxEntries: number,
  fsLike?: { opendirSync: typeof opendirSync },
): { entries: Dirent[]; truncated: boolean } {
  const entries: Dirent[] = [];
  const r = scanDirBounded(dir, maxEntries, (_name, entry) => { entries.push(entry); }, fsLike);
  return { entries, truncated: r.truncated };
}

/**
 * Refusal semantics for completeness-critical scans (W1-m residual,
 * 2026-12-20): digest/pin/snapshot/copy walks where a silently
 * truncated subset would corrupt the result (wrong hash, partial
 * copy presented as whole). Collect at most `maxEntries` streaming;
 * if one more entry exists, throw the caller's named error instead
 * of returning a subset. NaN/negative cap fails closed (any entry
 * refuses). Missing/not-a-directory throws like readdirSync.
 */
export function readDirNamesOrRefuse(
  dir: string,
  maxEntries: number,
  refuse: () => Error,
): string[] {
  const { names, truncated } = readDirNamesBounded(dir, maxEntries);
  if (truncated) throw refuse();
  return names;
}

/** Dirent form of readDirNamesOrRefuse. */
export function readDirEntriesOrRefuse(
  dir: string,
  maxEntries: number,
  refuse: () => Error,
): Dirent[] {
  const { entries, truncated } = readDirEntriesBounded(dir, maxEntries);
  if (truncated) throw refuse();
  return entries;
}
