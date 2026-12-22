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

/** W1-m render bounds (PROVISIONAL, 2026-12-22): server rows echoed
 *  name/target/tools/error/warning/version whole and rows were
 *  uncapped, so one MCP server returning 1,000 x 10K-char tool
 *  names rendered 10,102,061 chars and a 100K error row 300,049.
 *  Identifier cap 512 / prose cap 2,048 / row cap 1,000 mirror
 *  prior render slices; tool list shown to 100 names (far above
 *  real servers); truncation/omission named, normal output
 *  byte-identical, already-marked text un-re-truncated. */
export const MCP_RENDER_ID_MAX_CHARS = 512;
export const MCP_RENDER_PROSE_MAX_CHARS = 2_048;
export const MCP_RENDER_ROWS_MAX = 1_000;
export const MCP_RENDER_TOOLS_MAX = 100;
const MCP_RENDER_TRUNCATED_RE = /… \[[^\]]*truncated[^\]]*\]$/;
function boundMcpText(text: string, cap: number, what: string): string {
  if (typeof text !== "string") text = String(text ?? "");
  if (text.length <= cap) return text;
  if (text.length <= cap + 128 && MCP_RENDER_TRUNCATED_RE.test(text)) return text;
  return `${text.slice(0, cap)}… [${what} truncated in MCP render: ${text.length} chars exceeds the ${cap}-char cap]`;
}
function boundMcpTools(tools: string[]): string {
  const shown = tools.slice(0, MCP_RENDER_TOOLS_MAX).map((t) => boundMcpText(t, MCP_RENDER_ID_MAX_CHARS, "tool name"));
  const base = shown.join(", ");
  return tools.length > shown.length ? `${base}, … (${tools.length - shown.length} more tool(s) omitted in MCP render: exceeds the ${MCP_RENDER_TOOLS_MAX}-tool cap)` : base;
}

export function formatMcpRows(rows: McpServerRow[]): string {
  if (!Array.isArray(rows) || !rows.length) return `${BRAND.proseName} MCP servers\n  (none configured — add one with ra mcp add <name> --command <cmd> or --url <url>)`;
  const lines = [`${BRAND.proseName} MCP servers`];
  const shown = rows.slice(0, MCP_RENDER_ROWS_MAX);
  for (const r of shown) {
    const name = boundMcpText(r.name, MCP_RENDER_ID_MAX_CHARS, "server name");
    lines.push(`  ${r.status === "up" ? "✓" : "✗"} ${name} (${boundMcpText(r.kind, MCP_RENDER_ID_MAX_CHARS, "kind")}) ${boundMcpText(r.target, MCP_RENDER_ID_MAX_CHARS, "target")}`);
    if (r.status === "up") lines.push(`      tools: ${r.tools?.length ? boundMcpTools(r.tools) : "(none)"}${r.version ? ` (server v${boundMcpText(r.version, MCP_RENDER_ID_MAX_CHARS, "version")})` : ""}`);
    if (r.warning) lines.push(`      warning: ${boundMcpText(r.warning, MCP_RENDER_PROSE_MAX_CHARS, "warning")}`);
    else if (r.status === "auth-required") lines.push(`      auth-required: ${boundMcpText(r.error ?? "sign-in required", MCP_RENDER_PROSE_MAX_CHARS, "error")}`);
    else if (r.status !== "up") lines.push(`      down: ${boundMcpText(r.error ?? "unreachable", MCP_RENDER_PROSE_MAX_CHARS, "error")} — next: ra mcp debug ${name}`);
  }
  if (rows.length > shown.length) lines.push(`Showing ${shown.length} of ${rows.length} MCP servers (${rows.length - shown.length} more omitted in MCP render: exceeds the ${MCP_RENDER_ROWS_MAX}-row cap).`);
  return lines.join("\n");
}

/** Debug one server: config shape + probe + named fix hints. */
export async function mcpDebug(name: string, config: RaConfig, cwd: string): Promise<string> {
  const entry = mcpServersOf(config)[name];
  const shownName = boundMcpText(name, MCP_RENDER_ID_MAX_CHARS, "server name");
  if (!entry) return `ra mcp debug: server '${shownName}' is not configured. Next: ra mcp list to see configured servers, or ra mcp add ${shownName} --command <cmd>.`;
  const lines = [`${BRAND.proseName} MCP debug: ${shownName}`, `  config: ${boundMcpText(JSON.stringify(entry) ?? "", MCP_RENDER_PROSE_MAX_CHARS, "config")}`];
  if (isHttpConfig(entry)) {
    lines.push(`  kind: http — url ${boundMcpText(entry.url, MCP_RENDER_ID_MAX_CHARS, "url")}`);
    const headers = (entry as { headers?: Record<string, string> }).headers ?? {};
    for (const [k, v] of Object.entries(headers)) {
      if (!/^\{env:[A-Z0-9_]+\}$/.test(v) && /authorization|token|key/i.test(k)) {
        lines.push(`  warning: header ${boundMcpText(k, MCP_RENDER_ID_MAX_CHARS, "header name")} holds a literal value — prefer an {env:VAR} template`);
      }
    }
  } else {
    lines.push(`  kind: stdio — command ${boundMcpText([entry.command, ...(entry.args ?? [])].join(" "), MCP_RENDER_PROSE_MAX_CHARS, "command")}`);
  }
  const row = await probeMcpServer(name, entry, cwd, 8000);
  lines.push(row.status === "up"
    ? `  probe: up — ${row.tools?.length ?? 0} tools (${row.tools?.length ? boundMcpTools(row.tools) : "none"})`
    : `  probe: DOWN — ${boundMcpText(row.error ?? "", MCP_RENDER_PROSE_MAX_CHARS, "error")}\n  next: check the command/url runs standalone, then ra mcp status`);
  return lines.join("\n");
}
