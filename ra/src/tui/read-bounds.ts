// tui/read-bounds.ts — bounded TUI file reads (W1-m residual, 2026-12-20).
//
// Audit: prefs/history already stat-capped via readJsonFileBounded, but
// the explorer preview read the selected file whole then sliced to
// 60,000 chars (huge file OOMs the TUI, fifo blocks it), and the
// $EDITOR round-trips (compose/plan/skill in app.ts, plan in legacy.ts)
// read the editor temp file whole unbounded. Now stat-first via the
// shared bounded helpers: preview is a head read sized to the char cap
// with truncation labelled, non-files never opened; editor text over
// the cap refuses (null — caller keeps the draft / rejects the plan,
// exactly as an editor failure did). Normal sizes byte-identical.

import { join } from "node:path";
import { readTextFileBounded, readTextFileHead } from "../server/bounded-json.ts";

/** Explorer preview char cap (was the post-read slice; PROVISIONAL). */
export const EXPLORER_PREVIEW_CHAR_CAP = 60_000;
/** $EDITOR temp-file whole-read cap (PROVISIONAL). */
export const EDITOR_TEMP_MAX_BYTES = 4 * 1024 * 1024;

/** Clamp a caller cap so NaN/Infinity/huge cannot disable a bound. */
export function clampTuiCap(v: number | undefined, dflt: number, max: number): number {
  return v === undefined || !Number.isFinite(v) ? dflt : Math.min(max, Math.max(0, Math.floor(v)));
}

/** Explorer right-pane preview: head read, truncation labelled. */
export function readExplorerPreview(cwd: string, path: string): string {
  const head = readTextFileHead(join(cwd, path), EXPLORER_PREVIEW_CHAR_CAP * 4);
  if (!head.ok) return `(unreadable: ${path})`;
  const body = head.text.slice(0, EXPLORER_PREVIEW_CHAR_CAP);
  return head.truncated || head.text.length > EXPLORER_PREVIEW_CHAR_CAP
    ? `${body}\n… (preview truncated at ${EXPLORER_PREVIEW_CHAR_CAP} chars; file is ${head.size} bytes)`
    : body;
}

/** $EDITOR temp file: bounded whole read; oversize/non-file = null. */
export function readEditorTempFile(path: string): string | null {
  const r = readTextFileBounded(path, EDITOR_TEMP_MAX_BYTES);
  return r.ok ? r.text : null;
}

/** Clamp a screen dimension so NaN/Infinity/huge cannot size a render. */
export function clampTuiDim(v: number, dflt: number, min: number, max: number): number {
  return !Number.isFinite(v) ? dflt : Math.min(max, Math.max(min, Math.floor(v)));
}
export const clampScreenW = (v: number) => clampTuiDim(v, 80, 10, 512);
export const clampScreenH = (v: number) => clampTuiDim(v, 24, 8, 256);
