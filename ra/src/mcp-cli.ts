// ra mcp (P8 W1-M1): management surface over the MCP client —
// add/list/remove/status/debug/auth. Config writes are atomic and
// secret-safe ({env:VAR} templates only, never literal tokens).
// Status/debug actually probe the server (tools/list) with a short
// timeout and name down servers instead of hiding them.

import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { readJsonFileBounded } from "./server/bounded-json.ts";

/** W1-m residual (2026-12-20), PROVISIONAL: config read before MCP
 * add/remove merge. Oversize/non-file refuses by name, untouched —
 * never merged-as-empty and overwritten. */
export const MCP_CLI_CONFIG_MAX_BYTES = 16 * 10216 * 1024;
import { dirname } from "node:path";
import { resolveConfigPath, type RaConfig } from "../../anubis/src/config.ts";
import { flushMcpAuthAutoStarts, isHttpConfig, McpAuthError, McpClient, McpHttpClient, McpSseClient, mcpVersionWarning, mcpAuthRequiredState, noteMcpAuthRequired, toolAllowed, toolFilterOf, type McpServerEntry } from "./mcp.ts";
import { BRAND } from "./brand.ts";

export interface McpServerRow {
  name: string;
  kind: "stdio" | "http";
  target: string;
  tools: string[] | null;
  status: "up" | "down" | "unknown" | "auth-required";
  error?: string;
  /** Named stale/pin-mismatch version warning (supply-chain guard). */
  warning?: string;
  version?: string;
}

function readConfigFile(path: string): Record<string, unknown> {
  const bounded = readJsonFileBounded(path, MCP_CLI_CONFIG_MAX_BYTES);
  if (bounded.ok) return bounded.value as Record<string, unknown>;
  if (bounded.reason === "too_large" || bounded.reason === "unreadable") {
    throw new Error(`ra mcp: config ${path} is ${bounded.reason === "too_large" ? `too large (${bounded.size} bytes, cap ${MCP_CLI_CONFIG_MAX_BYTES})` : "not a readable regular file"} — refusing to edit it; left untouched`);
  }
  return {}; // missing/corrupt keep prior semantics
}

function writeConfigFile(path: string, cfg: Record<string, unknown>): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp.${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(cfg, null, 2)}\n`, "utf-8");
  renameSync(tmp, path);
}

export function mcpServersOf(config: RaConfig): Record<string, McpServerEntry> {
  return (config.mcp ?? {}) as Record<string, McpServerEntry>;
}

export function addMcpServer(name: string, entry: McpServerEntry, configPath = resolveConfigPath()): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name)) {
    throw new Error(`ra mcp add: server name '${name}' is invalid (letters, digits, - and _). Next: pick a short name like 'filesystem'.`);
  }
  const cfg = readConfigFile(configPath);
  const mcp = (typeof cfg.mcp === "object" && cfg.mcp !== null ? cfg.mcp : {}) as Record<string, unknown>;
  if (name in mcp) throw new Error(`ra mcp add: server '${name}' already exists. Next: ra mcp remove ${name} first, or pick another name.`);
  mcp[name] = entry;
  cfg.mcp = mcp;
  writeConfigFile(configPath, cfg);
}

export function removeMcpServer(name: string, configPath = resolveConfigPath()): boolean {
  const cfg = readConfigFile(configPath);
  const mcp = (typeof cfg.mcp === "object" && cfg.mcp !== null ? cfg.mcp : {}) as Record<string, unknown>;
  if (!(name in mcp)) return false;
  delete mcp[name];
  cfg.mcp = mcp;
  writeConfigFile(configPath, cfg);
  return true;
}

/** Probe one server: tools/list with timeout; down servers named. */
export async function probeMcpServer(name: string, entry: McpServerEntry, cwd: string, timeoutMs = 5000): Promise<McpServerRow> {
  const kind = isHttpConfig(entry) ? "http" : "stdio";
  const target = isHttpConfig(entry) ? entry.url : [entry.command, ...(entry.args ?? [])].join(" ");
  const client = isHttpConfig(entry)
    ? entry.type === "sse" ? new McpSseClient(entry) : new McpHttpClient(entry)
    : new McpClient(entry, { cwd });
  try {
    const tools = await Promise.race([
      (async () => {
        await client.start();
        return client.listTools();
      })(),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs)),
    ]);
    const filter = toolFilterOf(entry);
    const warning = mcpVersionWarning(name, entry, client.serverInfo) ?? undefined;
    return { name, kind, target, tools: tools.filter((t) => toolAllowed(filter, t.name)).map((t) => t.name), status: "up", warning, version: client.serverInfo.version };
  } catch (e) {
    if (e instanceof McpAuthError) {
      // Named auth-required state + sign-in auto-start; the probe reports
      // the exact next step instead of a generic down.
      noteMcpAuthRequired(name, entry, e);
      await flushMcpAuthAutoStarts();
      const settled = mcpAuthRequiredState(name);
      return { name, kind, target, tools: null, status: "auth-required",
        error: `${settled?.nextStep ?? e.message} (auto-start: ${settled?.autoStart ?? "unavailable"})` };
    }
    return { name, kind, target, tools: null, status: "down", error: e instanceof Error ? e.message : String(e) };
  } finally {
    await client.close().catch(() => {});
  }
}

export async function mcpStatus(config: RaConfig, cwd: string): Promise<McpServerRow[]> {
  const rows: McpServerRow[] = [];
  for (const [name, entry] of Object.entries(mcpServersOf(config))) {
    rows.push(await probeMcpServer(name, entry, cwd));
  }
  return rows;
}

export function formatMcpRows(rows: McpServerRow[]): string {
  if (!rows.length) return `${BRAND.proseName} MCP servers\n  (none configured — add one with ra mcp add <name> --command <cmd> or --url <url>)`;
  const lines = [`${BRAND.proseName} MCP servers`];
  for (const r of rows) {
    lines.push(`  ${r.status === "up" ? "✓" : "✗"} ${r.name} (${r.kind}) ${r.target}`);
    if (r.status === "up") lines.push(`      tools: ${r.tools?.length ? r.tools.join(", ") : "(none)"}${r.version ? ` (server v${r.version})` : ""}`);
    if (r.warning) lines.push(`      warning: ${r.warning}`);
    else if (r.status === "auth-required") lines.push(`      auth-required: ${r.error ?? "sign-in required"}`);
    else if (r.status !== "up") lines.push(`      down: ${r.error ?? "unreachable"} — next: ra mcp debug ${r.name}`);
  }
  return lines.join("\n");
}

/** Debug one server: config shape + probe + named fix hints. */
export async function mcpDebug(name: string, config: RaConfig, cwd: string): Promise<string> {
  const entry = mcpServersOf(config)[name];
  if (!entry) return `ra mcp debug: server '${name}' is not configured. Next: ra mcp list to see configured servers, or ra mcp add ${name} --command <cmd>.`;
  const lines = [`${BRAND.proseName} MCP debug: ${name}`, `  config: ${JSON.stringify(entry)}`];
  if (isHttpConfig(entry)) {
    lines.push(`  kind: http — url ${entry.url}`);
    const headers = (entry as { headers?: Record<string, string> }).headers ?? {};
    for (const [k, v] of Object.entries(headers)) {
      if (!/^\{env:[A-Z0-9_]+\}$/.test(v) && /authorization|token|key/i.test(k)) {
        lines.push(`  warning: header ${k} holds a literal value — prefer an {env:VAR} template`);
      }
    }
  } else {
    lines.push(`  kind: stdio — command ${entry.command} ${(entry.args ?? []).join(" ")}`);
  }
  const row = await probeMcpServer(name, entry, cwd, 8000);
  lines.push(row.status === "up"
    ? `  probe: up — ${row.tools?.length ?? 0} tools (${row.tools?.join(", ") || "none"})`
    : `  probe: DOWN — ${row.error}\n  next: check the command/url runs standalone, then ra mcp status`);
  return lines.join("\n");
}
