// src/router.ts — role→model resolution (pure, testable). No model is ever locked.

import { roleDisplayName } from "./ui.ts";
import { capRenderField, renderArr, renderOmitted, safeGet, RENDER_ITEMS_MAX } from "./truncate.ts";

export interface AgentConfig {
  model?: string;
}

export interface RouterConfig {
  agent: Record<string, AgentConfig>;
  model: string; // global default
}

export const ROLES = [
  "anubis",
  "thoth",
  "ptah",
  "maat",
  "sekhmet",
  "isis",
  "seshat",
  "horus",
] as const;

export type Role = (typeof ROLES)[number];

export interface RoleAssignment {
  role: string;
  model: string;
  source: "flag" | "config" | "default";
}

// W1-m entry bounds (caps PROVISIONAL): role/model ids are short;
// junk types, hostile getters, inherited prototype entries and
// overlong ids degrade to the next tier instead of throwing or
// routing to a non-string / truncated model.
const ID_MAX = 512;
const AGENT_ENTRIES_MAX = 8192;
const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const validModel = (v: unknown): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= ID_MAX;

// Priority: flag > config (agent.<role>.model) > global default
export function resolveRoleModel(
  role: string,
  config: RouterConfig,
  flagModel?: string,
): RoleAssignment {
  const safeRole = typeof role === "string" ? role.slice(0, ID_MAX) : "";
  if (validModel(flagModel)) return { role: safeRole, model: flagModel, source: "flag" };
  const agent = safeGet(config, "agent");
  // Own-property lookup only: "__proto__"/"constructor" roles read
  // config data when explicitly set, never the prototype chain.
  const agentCfg = isObj(agent) && safeRole && Object.hasOwn(agent, safeRole)
    ? safeGet(agent, safeRole) : undefined;
  const cfgModel = safeGet(agentCfg, "model");
  if (validModel(cfgModel)) return { role: safeRole, model: cfgModel, source: "config" };
  const dflt = safeGet(config, "model");
  return { role: safeRole, model: validModel(dflt) ? dflt : "", source: "default" };
}

export function resolveAll(
  config: RouterConfig,
  flagModel?: string,
): RoleAssignment[] {
  return ROLES.map((r) => resolveRoleModel(r, config, flagModel));
}

export function formatAssignments(
  assignments: RoleAssignment[],
  env: Record<string, string | undefined> = process.env,
): string {
  // P10.5: plain functional role names by default (keys unchanged);
  // column sized to the longest display name so rows stay aligned.
  const all = renderArr<RoleAssignment>(assignments);
  const shown = all.slice(0, RENDER_ITEMS_MAX);
  const safeEnv = env && typeof env === "object" ? env : {};
  const names = shown.map((a) => {
    const role = capRenderField(safeGet(a, "role"), 128);
    try { return capRenderField(roleDisplayName(role, safeEnv), 128); }
    catch { return role; } // hostile env getter: plain name, never throw
  });
  const roleW = Math.max("ROLE".length, ...names.map((n) => n.length)) + 2;
  const header = `${"ROLE".padEnd(roleW)}${"MODEL".padEnd(31)}SOURCE`;
  const sep = "-".repeat(header.length);
  const rows = shown.map((a, i) => {
    const role = names[i]!.padEnd(roleW);
    const model = capRenderField(safeGet(a, "model")).padEnd(30);
    return `${role}${model}${capRenderField(safeGet(a, "source"), 128)}`;
  });
  const omitted = renderOmitted(all.length, RENDER_ITEMS_MAX, "assignments");
  return [header, sep, ...rows, ...(omitted ? [omitted] : [])].join("\n");
}

export function validateConfig(config: unknown): config is RouterConfig {
  // A guard must tell unreadable (hostile getter) from absent:
  // safeGet conflates them, so reads here are try/catch explicit.
  const read = (o: unknown, k: string): { ok: boolean; v: unknown } => {
    try { return { ok: true, v: isObj(o) ? o[k] : undefined }; }
    catch { return { ok: false, v: undefined }; }
  };
  if (!isObj(config)) return false;
  const model = read(config, "model");
  if (!model.ok || !validModel(model.v)) return false;
  const agent = read(config, "agent");
  if (!agent.ok || !isObj(agent.v)) return false;
  let keys: string[];
  try { keys = Object.keys(agent.v); } catch { return false; }
  if (keys.length > AGENT_ENTRIES_MAX) return false;
  for (const k of keys) {
    if (k.length > ID_MAX) return false;
    const entry = read(agent.v, k);
    if (!entry.ok || !isObj(entry.v)) return false;
    const m = read(entry.v, "model");
    if (!m.ok || (m.v !== undefined && !validModel(m.v))) return false;
  }
  return true;
}
