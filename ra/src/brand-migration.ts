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
  | { status: "refused-invalid-state-dir"; markerPath: string }
  | { status: "refused-unwritable"; markerPath: string; detail: string }
  | { status: "refused-foreign-marker"; markerPath: string; detail: string };

export type RollbackResult =
  | { status: "rolled-back"; markerPath: string }
  | { status: "nothing-to-roll-back"; markerPath: string }
  | { status: "refused-invalid-state-dir"; markerPath: string }
  | { status: "refused-unwritable"; markerPath: string; detail: string }
  | { status: "refused-foreign-marker"; markerPath: string; detail: string };

/** W1-m entry bounds (PROVISIONAL): a state dir is a bounded,
 * NUL-free, non-empty path string. Anything else is refused before
 * it can resolve to a cwd-relative marker or raw-throw in join(). */
const STATE_DIR_MAX_CHARS = 4096;
const MARKER_VERSION_MAX_CHARS = 128;

function validStateDir(stateDir: unknown): stateDir is string {
  return (
    typeof stateDir === "string" &&
    stateDir.length > 0 &&
    stateDir.length <= STATE_DIR_MAX_CHARS &&
    !stateDir.includes("\0")
  );
}

function markerPath(stateDir: string): string {
  return join(stateDir, BRAND_MARKER_FILE);
}

/** Bounded, echo-free failure detail: error code only, never paths. */
function failureDetail(action: string, err: unknown): string {
  let code = "error";
  try {
    const raw = (err as { code?: unknown } | null)?.code;
    if (typeof raw === "string" && /^[A-Z0-9_]{1,32}$/.test(raw)) code = raw;
  } catch { /* hostile error object: generic detail */ }
  return `marker could not be ${action} (${code})`;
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
  // W1-m: "ours" is the exact shape expectedMarker() writes — five
  // keys, registry identity, bounded printable version. A loose
  // mimic (extra/secret fields, missing formerly/version, hostile
  // version) is foreign: never adopted, never deleted by rollback.
  const keys = Object.keys(m).sort();
  const exactShape =
    keys.length === 5 &&
    keys[0] === "brand" && keys[1] === "command" && keys[2] === "formerly" &&
    keys[3] === "optedIn" && keys[4] === "version";
  const versionOk =
    typeof m.version === "string" &&
    m.version.length > 0 &&
    m.version.length <= MARKER_VERSION_MAX_CHARS &&
    // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control chars is the point
    !/[\u0000-\u001f\u007f]/.test(m.version);
  if (
    !exactShape || !versionOk ||
    m.brand !== BRAND.displayName || m.command !== BRAND.command ||
    m.formerly !== BRAND.formerly || m.optedIn !== true
  ) {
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
  if (!validStateDir(stateDir)) {
    return { status: "refused-invalid-state-dir", markerPath: "" };
  }
  const path = markerPath(stateDir);
  // W1-m: opt-in is exactly boolean true, read once behind getter
  // isolation. Truthy impostors ("yes", 1, {}) never write.
  let optIn: unknown;
  try {
    optIn = (opts as { optIn?: unknown } | null)?.optIn;
  } catch { optIn = undefined; }
  if (optIn !== true) return { status: "refused-no-opt-in", markerPath: path };
  const existing = readMarker(path);
  if (existing.kind === "foreign") {
    return { status: "refused-foreign-marker", markerPath: path, detail: existing.detail };
  }
  if (existing.kind === "ours") {
    // Idempotent: same identity already recorded — write nothing, even
    // if the recorded version is older (history is maintained).
    return { status: "already-applied", markerPath: path };
  }
  try {
    // "wx": fail rather than overwrite if something appeared meanwhile.
    writeFileSync(path, `${JSON.stringify(expectedMarker(), null, 2)}\n`, { flag: "wx" });
  } catch (err) {
    // W1-m: unwritable/missing state dir (or a marker that raced in)
    // is a result, never a raw throw echoing the path. Re-classify a
    // raced-in marker so idempotence/foreign rules still hold.
    const raced = readMarker(path);
    if (raced.kind === "ours") return { status: "already-applied", markerPath: path };
    if (raced.kind === "foreign") {
      return { status: "refused-foreign-marker", markerPath: path, detail: raced.detail };
    }
    return { status: "refused-unwritable", markerPath: path, detail: failureDetail("written", err) };
  }
  return { status: "applied", markerPath: path };
}

/** Rollback removes only our marker; legacy state is never touched. */
export function rollbackBrandMigration(stateDir: string): RollbackResult {
  if (!validStateDir(stateDir)) {
    return { status: "refused-invalid-state-dir", markerPath: "" };
  }
  const path = markerPath(stateDir);
  const existing = readMarker(path);
  if (existing.kind === "absent") return { status: "nothing-to-roll-back", markerPath: path };
  if (existing.kind === "foreign") {
    return { status: "refused-foreign-marker", markerPath: path, detail: existing.detail };
  }
  try {
    rmSync(path);
  } catch (err) {
    return { status: "refused-unwritable", markerPath: path, detail: failureDetail("removed", err) };
  }
  return { status: "rolled-back", markerPath: path };
}

/** True when the user has opted in (our marker present and valid). */
export function brandOptedIn(stateDir: string): boolean {
  if (!validStateDir(stateDir)) return false;
  return readMarker(markerPath(stateDir)).kind === "ours";
}
