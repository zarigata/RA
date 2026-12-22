// src/router.ts — role→model resolution (pure, testable). No model is ever locked.

import { roleDisplayName } from "./ui.ts";
import { capRenderField, renderArr, renderOmitted, RENDER_ITEMS_MAX } from "./truncate.ts";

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

// Priority: flag > config (agent.<role>.model) > global default
export function resolveRoleModel(
  role: string,
  config: RouterConfig,
  flagModel?: string,
): RoleAssignment {
  if (flagModel) return { role, model: flagModel, source: "flag" };
  // W1-m: hostile config shape threw (null config) / passed
  // non-string models through; degrade to empty default.
  const cfg = config && typeof config === "object" ? config : ({} as RouterConfig);
  const agentCfg = cfg.agent && typeof cfg.agent === "object" ? cfg.agent[role] : undefined;
  if (agentCfg && typeof agentCfg.model === "string" && agentCfg.model) return { role, model: agentCfg.model, source: "config" };
  return { role, model: typeof cfg.model === "string" ? cfg.model : "", source: "default" };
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
  const names = shown.map((a) => capRenderField(roleDisplayName(capRenderField(a.role, 128), safeEnv), 128));
  const roleW = Math.max("ROLE".length, ...names.map((n) => n.length)) + 2;
  const header = `${"ROLE".padEnd(roleW)}${"MODEL".padEnd(31)}SOURCE`;
  const sep = "-".repeat(header.length);
  const rows = shown.map((a, i) => {
    const role = names[i]!.padEnd(roleW);
    const model = capRenderField(a.model).padEnd(30);
    return `${role}${model}${capRenderField(a.source, 128)}`;
  });
  const omitted = renderOmitted(all.length, RENDER_ITEMS_MAX, "assignments");
  return [header, sep, ...rows, ...(omitted ? [omitted] : [])].join("\n");
}

export function validateConfig(config: unknown): config is RouterConfig {
  if (typeof config !== "object" || config === null) return false;
  const c = config as Record<string, unknown>;
  if (typeof c.model !== "string") return false;
  if (typeof c.agent !== "object" || c.agent === null) return false;
  return true;
}
