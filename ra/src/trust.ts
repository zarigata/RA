// Workspace trust (P8 W1-M6): a cloned repo's project config must
// not execute hooks or connect MCP servers until the user trusts
// the workspace. The gate sits at project-override merge: an
// untrusted project's `hooks`/`mcp` keys are stripped by name
// (everything else — models, theme — still applies). Trust is
// recorded in ~/.ra/trust.json via `ra trust`; RA_TRUST_WORKSPACE=1
// is the explicit CI opt-in. The user's own ra.json (RA_HOME) is
// always trusted — the gate is about OTHER people's repos.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { RA_GLOBAL, RA_HOME } from "../../anubis/src/config.ts";

function trustPath(): string {
  return join(RA_GLOBAL, "trust.json");
}

export function loadTrustedWorkspaces(): string[] {
  try {
    const parsed = JSON.parse(readFileSync(trustPath(), "utf-8")) as { trusted?: unknown };
    return Array.isArray(parsed.trusted) ? parsed.trusted.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

export function isTrustedWorkspace(cwd: string, env: Record<string, string | undefined> = process.env): boolean {
  if (env.RA_TRUST_WORKSPACE === "1") return true;
  const norm = cwd.replace(/\/+$/, "");
  if (norm === RA_HOME.replace(/\/+$/, "")) return true;
  return loadTrustedWorkspaces().some((t) => t.replace(/\/+$/, "") === norm);
}

export function trustWorkspace(cwd: string): void {
  const list = loadTrustedWorkspaces();
  const norm = cwd.replace(/\/+$/, "");
  if (!list.includes(norm)) list.push(norm);
  const p = trustPath();
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.tmp.${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify({ trusted: list }, null, 2)}\n`, "utf-8");
  renameSync(tmp, p);
}

export function untrustWorkspace(cwd: string): boolean {
  const norm = cwd.replace(/\/+$/, "");
  const list = loadTrustedWorkspaces().filter((t) => t.replace(/\/+$/, "") !== norm);
  const p = trustPath();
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
