// P12.4 — opt-in FEVERBUG brand migration: marker-only, non-destructive.
//
// The migration does NOT move, rename, or rewrite user state. Legacy
// state stays exactly where it is (`~/.ra`, project `RA.md`, `RA_*`
// env, old schema keys — see BRAND.compat) and keeps being read as
// before. Opting in only records a small brand marker next to that
// state so surfaces can tell the user chose the FEVERBUG identity;
// rolling back removes only that marker. Consequences, by design:
//
// - Opt-in only: without an explicit opt-in nothing is written.
// - Idempotent: re-running with the same marker is a no-op.
// - No secrets copied: the marker holds brand identity only, never
//   config values, endpoints, keys, or session data.
// - Checkpoints, sessions, skills, permissions, budgets, endpoints,
//   aliases, and local-only flags are untouched byte-for-byte —
//   there is nothing to lose in a rollback because nothing moved.
// - Recovery: a corrupt or foreign marker is reported, never
//   silently overwritten; the caller decides.
import { rmSync, writeFileSync } from "node:fs";
import { readJsonFileBounded } from "./server/bounded-json.ts";

/** W1-m residual (2026-12-20), PROVISIONAL: brand marker is a tiny
 * identity record; oversize/non-file is foreign, never overwritten. */
export const BRAND_MARKER_MAX_BYTES = 64 * 1024;
import { join } from "node:path";
import { BRAND } from "./brand.ts";

export const BRAND_MARKER_FILE = "brand.json";

/** State categories the migration must preserve untouched. */
export const PRESERVED_STATE = Object.freeze([
  "checkpoints",
  "sessions",
  "skills",
  "permissions",
  "budgets",
  "endpoints",
  "aliases",
  "local-only-flags",
] as const);

export interface BrandMarker {
  brand: string;
  command: string;
  formerly: string;
  /** Registry version at opt-in time (existing version scheme). */
  version: string;
  optedIn: true;
}

export type MigrationResult =
  | { status: "applied"; markerPath: string }
  | { status: "already-applied"; markerPath: string }
  | { status: "refused-no-opt-in"; markerPath: string }
  | { status: "refused-foreign-marker"; markerPath: string; detail: string };

export type RollbackResult =
  | { status: "rolled-back"; markerPath: string }
  | { status: "nothing-to-roll-back"; markerPath: string }
  | { status: "refused-foreign-marker"; markerPath: string; detail: string };

function markerPath(stateDir: string): string {
  return join(stateDir, BRAND_MARKER_FILE);
}

function expectedMarker(): BrandMarker {
  return {
    brand: BRAND.displayName,
    command: BRAND.command,
    formerly: BRAND.formerly,
    version: BRAND.version,
    optedIn: true,
  };
}

/** Read + classify an existing marker. Never throws on bad content. */
function readMarker(
  path: string,
): { kind: "absent" } | { kind: "ours"; marker: BrandMarker } | { kind: "foreign"; detail: string } {
  const bounded = readJsonFileBounded(path, BRAND_MARKER_MAX_BYTES);
  if (!bounded.ok) {
    if (bounded.reason === "missing") return { kind: "absent" };
    if (bounded.reason === "too_large") return { kind: "foreign", detail: `marker too large (${bounded.size} bytes, cap ${BRAND_MARKER_MAX_BYTES})` };
    if (bounded.reason === "unreadable") return { kind: "foreign", detail: "marker is not a readable regular file" };
    return { kind: "foreign", detail: "marker is not valid JSON" };
  }
  const parsed: unknown = bounded.value;
  if (typeof parsed !== "object" || parsed === null) {
    return { kind: "foreign", detail: "marker is not an object" };
  }
  const m = parsed as Record<string, unknown>;
  if (m.brand !== BRAND.displayName || m.command !== BRAND.command || m.optedIn !== true) {
    return { kind: "foreign", detail: "marker was not written by FEVERBUG migration" };
  }
  return { kind: "ours", marker: m as unknown as BrandMarker };
}

/**
 * Opt-in migration. `stateDir` is the existing legacy state dir
 * (`~/.ra` in production; a fixture dir in tests). Writes only the
 * brand marker; every other file in the tree is left untouched.
 */
export function applyBrandMigration(
  stateDir: string,
  opts: { optIn: boolean },
): MigrationResult {
  const path = markerPath(stateDir);
  if (!opts.optIn) return { status: "refused-no-opt-in", markerPath: path };
  const existing = readMarker(path);
  if (existing.kind === "foreign") {
    return { status: "refused-foreign-marker", markerPath: path, detail: existing.detail };
  }
  if (existing.kind === "ours") {
    // Idempotent: same identity already recorded — write nothing, even
    // if the recorded version is older (history is maintained).
    return { status: "already-applied", markerPath: path };
  }
  // "wx": fail rather than overwrite if something appeared meanwhile.
  writeFileSync(path, `${JSON.stringify(expectedMarker(), null, 2)}\n`, { flag: "wx" });
  return { status: "applied", markerPath: path };
}

/** Rollback removes only our marker; legacy state is never touched. */
export function rollbackBrandMigration(stateDir: string): RollbackResult {
  const path = markerPath(stateDir);
  const existing = readMarker(path);
  if (existing.kind === "absent") return { status: "nothing-to-roll-back", markerPath: path };
  if (existing.kind === "foreign") {
    return { status: "refused-foreign-marker", markerPath: path, detail: existing.detail };
  }
  rmSync(path);
  return { status: "rolled-back", markerPath: path };
}

/** True when the user has opted in (our marker present and valid). */
export function brandOptedIn(stateDir: string): boolean {
  return readMarker(markerPath(stateDir)).kind === "ours";
}
