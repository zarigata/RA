// Workspace trust (P8 W1-M6): a cloned repo's project config must
// not execute hooks or connect MCP servers until the user trusts
// the workspace. The gate sits at project-override merge: an
// untrusted project's `hooks`/`mcp` keys are stripped by name
// (everything else — models, theme — still applies). Trust is
// recorded in ~/.ra/trust.json via `ra trust`; RA_TRUST_WORKSPACE=1
// is the explicit CI opt-in. The user's own ra.json (RA_HOME) is
// always trusted — the gate is about OTHER people's repos.

import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { readJsonFileBounded } from "./server/bounded-json.ts";
import { UsageError } from "./exit-codes.ts";

/** W1-m residual (2026-12-20), PROVISIONAL. Oversize/non-file trust
 * store reads as untrusted (fail closed) and trust/untrust refuse
 * by name rather than overwriting it as an empty list. */
export const TRUST_STORE_MAX_BYTES = 1024 * 1024;

/* W1-m entry bounds (PROVISIONAL, 2026-12-23): a trust store whose
 * JSON was `null` raw-threw TypeError out of the security gate
 * instead of failing closed; junk cwd/env and hostile getters
 * raw-threw in isTrustedWorkspace/gateProjectOverride/trust/
 * untrust; trusting "" or "///" stored an empty-string entry;
 * a 100k-char cwd was written whole into the store; entries were
 * unbounded (5,001 proven); gateProjectOverride silently mangled
 * null/array overrides. This is a security gate, so reads fail
 * CLOSED (junk cwd/env/store = untrusted, executable keys stripped
 * unread even behind hostile getters) and writes refuse by name
 * before touching disk. Caps mirror prior W1-m: paths 4,096,
 * echoes 512; 1,024 entries is generous over real use (a handful
 * of workspaces). Normal inputs byte-identical. */
export const TRUST_ENTRIES_MAX = 1_024;
const TRUST_PATH_MAX_CHARS = 4_096;
const TRUST_ECHO_MAX = 512;

const echoTrust = (v: string): string =>
  v.length <= TRUST_ECHO_MAX ? v
    : `${v.slice(0, TRUST_ECHO_MAX)}… [truncated: ${v.length} chars exceeds the ${TRUST_ECHO_MAX}-char echo cap]`;

const normTrust = (v: string): string => v.replace(/\/+$/, "");

/** A usable workspace/store path, or null. Empty-after-normalise
 * ("", "///") is never a workspace. */
function trustPathArg(v: unknown): string | null {
  if (typeof v !== "string" || v.length === 0 || v.length > TRUST_PATH_MAX_CHARS || v.includes("\0")) return null;
  return normTrust(v).length === 0 ? null : v;
}

function requireTrustPath(v: unknown, name: string): string {
  const p = trustPathArg(v);
  if (p === null) {
    throw new UsageError(`trust ${name} must be a non-empty path string of at most ${TRUST_PATH_MAX_CHARS} chars without NUL (fix: pass a plain workspace directory path)`);
  }
  return p;
}
import { dirname, join } from "node:path";
import { RA_GLOBAL, RA_HOME } from "../../anubis/src/config.ts";

function trustPath(): string {
  return join(RA_GLOBAL, "trust.json");
}

function loadTrustedRaw(path: string): string[] {
  if (trustPathArg(path) === null) return []; // junk store path: fail closed
  const bounded = readJsonFileBounded(path, TRUST_STORE_MAX_BYTES);
  if (!bounded.ok) return [];
  const parsed = bounded.value;
  // Corrupt shape (null/array/number/string JSON): untrusted, never a crash.
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const trusted = (parsed as { trusted?: unknown }).trusted;
  if (!Array.isArray(trusted)) return [];
  return trusted.filter((t): t is string => trustPathArg(t) !== null);
}

export function loadTrustedWorkspaces(path: string = trustPath()): string[] {
  return loadTrustedRaw(path).slice(0, TRUST_ENTRIES_MAX);
}

/** Writes refuse whole on an over-cap store: writing back the
 * capped read would silently drop entries past the cap. */
function refuseOverCapTrustStore(path: string): string[] {
  const raw = loadTrustedRaw(path);
  if (raw.length > TRUST_ENTRIES_MAX) {
    throw new UsageError(`trust store holds ${raw.length} workspaces, over the ${TRUST_ENTRIES_MAX}-entry cap; refusing to rewrite it and drop entries (fix: prune stale entries from the store file by hand)`);
  }
  return raw;
}

function refuseOversizeTrustStore(path: string): void {
  const bounded = readJsonFileBounded(path, TRUST_STORE_MAX_BYTES);
  if (!bounded.ok && (bounded.reason === "too_large" || bounded.reason === "unreadable")) {
    throw new Error(`trust store ${echoTrust(path)} is ${bounded.reason === "too_large" ? `too large (${bounded.size} bytes, cap ${TRUST_STORE_MAX_BYTES})` : "not a readable regular file"} — refusing to overwrite it; left untouched`);
  }
}

export function isTrustedWorkspace(cwd: string, env: Record<string, string | undefined> = process.env): boolean {
  // Read the CI opt-in exactly once; junk/hostile env = no opt-in.
  let optIn: unknown;
  try {
    optIn = env && typeof env === "object" ? env.RA_TRUST_WORKSPACE : undefined;
  } catch {
    optIn = undefined;
  }
  if (optIn === "1") return true;
  if (trustPathArg(cwd) === null) return false; // junk cwd: fail closed
  const norm = normTrust(cwd);
  if (norm === normTrust(RA_HOME)) return true;
  return loadTrustedWorkspaces().some((t) => normTrust(t) === norm);
}

/* Save-cap guard (2026-12-26): entry/path caps multiply past the
 * byte cap (1,024 x 4,096 chars >> 1 MiB; proven live: the 268th
 * long-path add wrote a 1,049,132-byte store the loader refuses,
 * every workspace read untrusted, and trust/untrust then refused
 * the oversize file forever — store bricked short of hand-pruning).
 * A compact hand-written store could likewise cross the cap when
 * re-serialised pretty. Never shed trust entries silently (this is
 * a security gate): refuse the write by name, store untouched. */
function writeTrustStore(p: string, list: string[]): void {
  const body = `${JSON.stringify({ trusted: list }, null, 2)}\n`;
  const bytes = Buffer.byteLength(body, "utf-8");
  if (bytes > TRUST_STORE_MAX_BYTES) {
    throw new UsageError(`trust store would serialise to ${bytes} bytes, over the ${TRUST_STORE_MAX_BYTES}-byte read cap; refusing to write an unloadable store and left it untouched (fix: remove stale entries with \`ra trust --remove\` in those workspaces, then retry)`);
  }
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.tmp.${process.pid}`;
  writeFileSync(tmp, body, "utf-8");
  renameSync(tmp, p);
}

export function trustWorkspace(cwd: string, path: string = trustPath()): void {
  const dir = requireTrustPath(cwd, "workspace");
  const p = requireTrustPath(path, "store path");
  refuseOversizeTrustStore(p);
  const list = refuseOverCapTrustStore(p);
  const norm = normTrust(dir);
  if (!list.some((t) => normTrust(t) === norm)) {
    if (list.length >= TRUST_ENTRIES_MAX) {
      throw new UsageError(`trust store already holds ${list.length} workspaces, at the ${TRUST_ENTRIES_MAX}-entry cap; refusing to add another (fix: remove stale entries with \`ra trust --remove\` in those workspaces)`);
    }
    list.push(norm);
  }
  writeTrustStore(p, list);
}

export function untrustWorkspace(cwd: string, path: string = trustPath()): boolean {
  const dir = requireTrustPath(cwd, "workspace");
  const p = requireTrustPath(path, "store path");
  refuseOversizeTrustStore(p);
  const norm = normTrust(dir);
  const list = refuseOverCapTrustStore(p).filter((t) => normTrust(t) !== norm);
  writeTrustStore(p, list);
  return true;
}

/**
 * Strip executable keys from an untrusted project override.
 * Returns the stripped key names (empty when trusted/nothing to do).
 */
export function gateProjectOverride<T extends Record<string, unknown>>(override: T, cwd: string, env?: Record<string, string | undefined>): { override: T; stripped: string[] } {
  if (!override || typeof override !== "object" || Array.isArray(override)) {
    throw new UsageError("trust gate override must be a plain object (fix: pass the parsed project config object)");
  }
  if (isTrustedWorkspace(cwd, env)) return { override, stripped: [] };
  const stripped: string[] = [];
  const out: Record<string | symbol, unknown> = {};
  for (const key of Reflect.ownKeys(override)) {
    const desc = Object.getOwnPropertyDescriptor(override, key);
    if (!desc || !desc.enumerable) continue;
    // Executable keys are stripped by name WITHOUT reading the
    // value — a hostile getter cannot crash or smuggle past the gate.
    if (key === "hooks" || key === "mcp" || key === "plugin") {
      stripped.push(key);
      continue;
    }
    try {
      out[key] = (override as Record<string | symbol, unknown>)[key];
    } catch {
      throw new UsageError(`trust gate override key ${echoTrust(String(key))} could not be read (fix: pass a plain parsed config object)`);
    }
  }
  const ordered = (["hooks", "mcp", "plugin"] as const).filter((k) => stripped.includes(k));
  return { override: out as T, stripped: ordered };
}
