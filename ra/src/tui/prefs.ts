// tui/prefs.ts — TUI preferences (~/.ra/tui.json) load/save (P9 Crew D).
//
// Root cause of the 2026-12-13 "onboarding re-asks every launch" bug:
// app.ts loaded `const prefs = loadPrefs()` once and every save spread that
// stale snapshot (`savePrefs({ ...prefs, theme: id })`). On a first run the
// snapshot has no `onboarded`, so ANY later theme save in the same session
// rewrote tui.json without `onboarded: true` — the next launch re-asked.
// `onboarded` was also only written at step 3/3, so a kill after picking a
// theme (capture rigs do exactly this) lost it too, and save failures were
// swallowed silently. Fixes here: merge-on-save (re-read disk, patch wins,
// unknown keys preserved), atomic tmp+rename write, mkdir of the parent,
// and a named result instead of a silent catch. Path resolves at call time
// (homedir() then), not at module import.

import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { readJsonFileBounded } from "../server/bounded-json.ts";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

export interface TuiPrefs {
  theme?: string;
  mouse?: boolean;
  scrollSpeed?: number;
  onboarded?: boolean;
  notify?: boolean;
  /** Unknown keys written by other versions/tools survive a save. */
  [key: string]: unknown;
}

export type PrefsSaveResult =
  | { ok: true; path: string; prefs: TuiPrefs }
  | { ok: false; path: string; prefs: TuiPrefs; error: string };

/** Prefs path: explicit override > $RA_TUI_PREFS > ~/.ra/tui.json (call-time home). */
export function prefsPath(override?: string, env: Record<string, string | undefined> = process.env, home = homedir()): string {
  if (override) return override;
  if (env.RA_TUI_PREFS) return env.RA_TUI_PREFS;
  return join(home, ".ra", "tui.json");
}

/** Whole-file cap (W1-m residual, 2026-12-20; PROVISIONAL). */
export const PREFS_MAX_BYTES = 256 * 1024;

/** Load prefs; absent/corrupt/non-object/oversize file = {} (never throws). */
export function loadPrefs(path = prefsPath()): TuiPrefs {
  const r = readJsonFileBounded(path, PREFS_MAX_BYTES);
  if (!r.ok) return {};
  const parsed = r.value;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  return parsed as TuiPrefs;
}

/**
 * Merge `patch` over the prefs currently on disk and write atomically.
 * Re-reading disk first is the anti-wipe guarantee: a stale in-memory
 * snapshot can never delete keys (e.g. `onboarded`) another save wrote.
 * Failure is named in the result — callers surface it once, never crash.
 */
export function savePrefs(patch: Partial<TuiPrefs>, path = prefsPath()): PrefsSaveResult {
  // W1-m residual: an oversize/unreadable prefs file was never
  // parsed, so merging over {} would silently wipe it. Refuse by
  // name, no write. (Small-corrupt keeps the old recovery overwrite.)
  const existing = readJsonFileBounded(path, PREFS_MAX_BYTES);
  if (!existing.ok && (existing.reason === "too_large" || existing.reason === "unreadable")) {
    return {
      ok: false, path, prefs: { ...patch },
      error: existing.reason === "too_large"
        ? `prefs file ${path} is too large to read whole (${existing.size} bytes exceeds the ${PREFS_MAX_BYTES}-byte cap); not overwritten — trim or move it, then retry`
        : `prefs file ${path} is not a readable regular file; not overwritten — fix or move it, then retry`,
    };
  }
  const merged: TuiPrefs = { ...loadPrefs(path), ...patch };
  // Save/load cap symmetry: unknown keys are preserved by design, so a
  // compact near-cap file re-serialised pretty (or a huge patch value)
  // crossed PREFS_MAX_BYTES and the loader then read {} — onboarded
  // lost, later saves refusing the oversize file forever. Pretty when
  // it fits (byte-identical normal path), compact when only that fits
  // (keys never shed silently), else refuse by name, file untouched.
  let body = JSON.stringify(merged, null, 2) + "\n";
  if (Buffer.byteLength(body) > PREFS_MAX_BYTES) body = JSON.stringify(merged) + "\n";
  if (Buffer.byteLength(body) > PREFS_MAX_BYTES) {
    return {
      ok: false, path, prefs: merged,
      error: `prefs would serialise to ${Buffer.byteLength(body)} bytes, over the ${PREFS_MAX_BYTES}-byte read cap; refusing to write an unloadable prefs file — trim unknown keys in ${path}, then retry`,
    };
  }
  try {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, body);
    renameSync(tmp, path);
    return { ok: true, path, prefs: merged };
  } catch (e) {
    return { ok: false, path, prefs: merged, error: e instanceof Error ? e.message : String(e) };
  }
}

/** True when the first-run wizard should show for these prefs. */
export function shouldOnboard(prefs: TuiPrefs): boolean {
  return prefs.onboarded !== true;
}

/**
 * Completing onboarding (or confirming the theme step, step 2/3) persists
 * BOTH onboarded and the chosen theme in one write — a kill before step
 * 3/3 must not re-ask the theme step on the next launch.
 */
export function completeOnboarding(theme: string, path = prefsPath()): PrefsSaveResult {
  return savePrefs({ onboarded: true, theme }, path);
}
