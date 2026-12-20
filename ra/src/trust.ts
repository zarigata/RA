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

/** W1-m residual (2026-12-20), PROVISIONAL. Oversize/non-file trust
 * store reads as untrusted (fail closed) and trust/untrust refuse
 * by name rather than overwriting it as an empty list. */
export const TRUST_STORE_MAX_BYTES = 1024 * 1024;
import { dirname, join } from "node:path";
import { RA_GLOBAL, RA_HOME } from "../../anubis/src/config.ts";

function trustPath(): string {
  return join(RA_GLOBAL, "trust.json");
}

export function loadTrustedWorkspaces(path: string = trustPath()): string[] {
  const bounded = readJsonFileBounded(path, TRUST_STORE_MAX_BYTES);
  if (!bounded.ok) return [];
  const parsed = bounded.value as { trusted?: unknown };
  return Array.isArray(parsed.trusted) ? parsed.trusted.filter((t): t is string => typeof t === "string") : [];
}

function refuseOversizeTrustStore(path: string): void {
  const bounded = readJsonFileBounded(path, TRUST_STORE_MAX_BYTES);
  if (!bounded.ok && (bounded.reason === "too_large" || bounded.reason === "unreadable")) {
    throw new Error(`trust store ${path} is ${bounded.reason === "too_large" ? `too large (${bounded.size} bytes, cap ${TRUST_STORE_MAX_BYTES})` : "not a readable regular file"} — refusing to overwrite it; left untouched`);
  }
}

export function isTrustedWorkspace(cwd: string, env: Record<string, string | undefined> = process.env): boolean {
  if (env.RA_TRUST_WORKSPACE === "1") return true;
  const norm = cwd.replace(/\/+$/, "");
  if (norm === RA_HOME.replace(/\/+$/, "")) return true;
  return loadTrustedWorkspaces().some((t) => t.replace(/\/+$/, "") === norm);
}

export function trustWorkspace(cwd: string, path: string = trustPath()): void {
  refuseOversizeTrustStore(path);
  const list = loadTrustedWorkspaces(path);
  const norm = cwd.replace(/\/+$/, "");
  if (!list.includes(norm)) list.push(norm);
  const p = path;
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.tmp.${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify({ trusted: list }, null, 2)}\n`, "utf-8");
  renameSync(tmp, p);
}

export function untrustWorkspace(cwd: string, path: string = trustPath()): boolean {
  refuseOversizeTrustStore(path);
  const norm = cwd.replace(/\/+$/, "");
  const list = loadTrustedWorkspaces(path).filter((t) => t.replace(/\/+$/, "") !== norm);
  const p = path;
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.tmp.${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify({ trusted: list }, null, 2)}\n`, "utf-8");
  renameSync(tmp, p);
  return true;
}

/**
 * Strip executable keys from an untrusted project override.
 * Returns the stripped key names (empty when trusted/nothing to do).
 */
export function gateProjectOverride<T extends Record<string, unknown>>(override: T, cwd: string, env?: Record<string, string | undefined>): { override: T; stripped: string[] } {
  if (isTrustedWorkspace(cwd, env)) return { override, stripped: [] };
  const stripped: string[] = [];
  const out = { ...override };
  for (const key of ["hooks", "mcp", "plugin"] as const) {
    if (key in out) {
      delete out[key];
      stripped.push(key);
    }
  }
  return { override: out, stripped };
}
