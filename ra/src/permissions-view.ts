// /permissions viewer (P8 W1-M6): every permission rule with its
// source, so "why was that denied?" is answerable at a glance.
// Sources: config file (ra.json permission.tool), persisted approval
// rules (bash prefixes), agent frontmatter is per-agent (noted),
// defaults named as defaults.

import type { RaConfig } from "../../anubis/src/config.ts";
import { TOOL_VERBS, toolPermission } from "./permission.ts";
import { persistedRulesFromConfig } from "./approvals.ts";
import { BRAND } from "./brand.ts";


/** W1-m render bounds (PROVISIONAL, 2026-12-22): fields echoed whole
 *  flooded this render (see docs/assets/w1m-report-render-bounds.txt).
 *  Identifier 512 / prose 2,048 / rows 1,000 / list 100 mirror prior
 *  render slices; truncation/omission named, normal output
 *  byte-identical, already-marked text un-re-truncated. */
export const PERMISSIONS_RENDER_ID_MAX_CHARS = 512;
export const PERMISSIONS_RENDER_PROSE_MAX_CHARS = 2_048;
export const PERMISSIONS_RENDER_MAX_ROWS = 1_000;
export const PERMISSIONS_RENDER_MAX_LIST = 100;
const PERMISSIONS_TRUNC_RE = /… \[[^\]]*truncated[^\]]*\]$/;
function boundPermissionsText(text: unknown, cap: number, what: string): string {
  const s = typeof text === "string" ? text : "";
  if (s.length <= cap) return s;
  if (s.length <= cap + 160 && PERMISSIONS_TRUNC_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${what} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}

export interface PermissionRow {
  tool: string;
  level: "allow" | "ask" | "deny";
  source: string;
}

export function permissionRows(config: RaConfig, configPath: string): PermissionRow[] {
  const rawRules = config && typeof config === "object" && !Array.isArray(config)
    ? (config as { permission?: { tool?: unknown } }).permission?.tool : undefined;
  const rules = (rawRules && typeof rawRules === "object" && !Array.isArray(rawRules) ? rawRules : {}) as Record<string, unknown>;
  const path = boundPermissionsText(configPath, PERMISSIONS_RENDER_PROSE_MAX_CHARS, "config path");
  const rows: PermissionRow[] = [];
  for (const tool of TOOL_VERBS) {
    if (tool === "done") continue;
    const explicit = rules[tool] ?? (tool === "write" ? rules.edit : undefined);
    rows.push({
      tool,
      level: toolPermission(config, tool),
      source: explicit ? `config ${path}` : rules["*"] ? `config ${path} (wildcard *)` : "default",
    });
  }
  return rows;
}

export function formatPermissions(config: RaConfig, configPath: string): string {
  const cfg = (config && typeof config === "object" ? config : {}) as RaConfig;
  const rows = permissionRows(cfg, configPath);
  const persisted = persistedRulesFromConfig(cfg);
  const mode = boundPermissionsText(cfg.permission?.mode ?? "ask", PERMISSIONS_RENDER_ID_MAX_CHARS, "mode");
  const lines = [
    `${BRAND.proseName} permissions`,
    `  mode: ${mode} (ask = prompt interactively · auto = approve asks · read-only = deny writes · plan = plan-gated)`,
    `  edit review: ${boundPermissionsText(cfg.edit_review ?? "auto", PERMISSIONS_RENDER_ID_MAX_CHARS, "edit review")}`,
    "",
    "  tool        level  source",
  ];
  for (const r of rows) {
    lines.push(`  ${r.tool.padEnd(11)} ${r.level.padEnd(6)} ${r.source}`);
  }
  lines.push("");
  const shownPrefixes = persisted.bashPrefixes.slice(0, PERMISSIONS_RENDER_MAX_LIST);
  lines.push(`  persisted bash prefixes (always-allow): ${persisted.bashPrefixes.length ? shownPrefixes.map((p) => `${boundPermissionsText(p, PERMISSIONS_RENDER_ID_MAX_CHARS, "bash prefix")} *`).join(", ") + (persisted.bashPrefixes.length > shownPrefixes.length ? `, … ${persisted.bashPrefixes.length - shownPrefixes.length} more bash prefix(es) omitted in render (${PERMISSIONS_RENDER_MAX_LIST}-item cap)` : "") : "none"}`);
  lines.push(`  sandbox: mode=${boundPermissionsText(cfg.sandbox?.mode ?? "workspace-write", PERMISSIONS_RENDER_ID_MAX_CHARS, "sandbox mode")} network=${boundPermissionsText(cfg.sandbox?.network ?? "deny", PERMISSIONS_RENDER_ID_MAX_CHARS, "sandbox network")}`);
  lines.push("  note: MCP servers and hooks run OUTSIDE the sandbox (they are your own configured code); bash/tool execution is sandboxed.");
  lines.push("  change: ra config edit permission.tool.bash ask · /mode in the TUI · approval prompts can persist rules with [a]lways");
  return lines.join("\n");
}
