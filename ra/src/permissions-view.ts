// /permissions viewer (P8 W1-M6): every permission rule with its
// source, so "why was that denied?" is answerable at a glance.
// Sources: config file (ra.json permission.tool), persisted approval
// rules (bash prefixes), agent frontmatter is per-agent (noted),
// defaults named as defaults.

import type { RaConfig } from "../../anubis/src/config.ts";
import { TOOL_VERBS, toolPermission } from "./permission.ts";
import { persistedRulesFromConfig } from "./approvals.ts";
import { BRAND } from "./brand.ts";

export interface PermissionRow {
  tool: string;
  level: "allow" | "ask" | "deny";
  source: string;
}

export function permissionRows(config: RaConfig, configPath: string): PermissionRow[] {
  const rules = config.permission?.tool ?? {};
  const rows: PermissionRow[] = [];
  for (const tool of TOOL_VERBS) {
    if (tool === "done") continue;
    const explicit = rules[tool] ?? (tool === "write" ? rules.edit : undefined);
    rows.push({
      tool,
      level: toolPermission(config, tool),
      source: explicit ? `config ${configPath}` : rules["*"] ? `config ${configPath} (wildcard *)` : "default",
    });
  }
  return rows;
}

export function formatPermissions(config: RaConfig, configPath: string): string {
  const rows = permissionRows(config, configPath);
  const persisted = persistedRulesFromConfig(config);
  const mode = config.permission?.mode ?? "ask";
  const lines = [
    `${BRAND.proseName} permissions`,
    `  mode: ${mode} (ask = prompt interactively · auto = approve asks · read-only = deny writes · plan = plan-gated)`,
    `  edit review: ${config.edit_review ?? "auto"}`,
    "",
    "  tool        level  source",
  ];
  for (const r of rows) {
    lines.push(`  ${r.tool.padEnd(11)} ${r.level.padEnd(6)} ${r.source}`);
  }
  lines.push("");
  lines.push(`  persisted bash prefixes (always-allow): ${persisted.bashPrefixes.length ? persisted.bashPrefixes.map((p) => `${p} *`).join(", ") : "none"}`);
  lines.push(`  sandbox: mode=${config.sandbox?.mode ?? "workspace-write"} network=${config.sandbox?.network ?? "deny"}`);
  lines.push("  note: MCP servers and hooks run OUTSIDE the sandbox (they are your own configured code); bash/tool execution is sandboxed.");
  lines.push("  change: ra config edit permission.tool.bash ask · /mode in the TUI · approval prompts can persist rules with [a]lways");
  return lines.join("\n");
}
