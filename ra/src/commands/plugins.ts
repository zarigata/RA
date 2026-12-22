// commands/plugins.ts — `ra plugins` CLI: detect stores, import entries, show manifest.
import { UsageError } from "../exit-codes.ts";
import { BRAND } from "../brand.ts";
import type { StoreEntry } from "../plugins/stores.ts";
import { detectStores } from "../plugins/stores.ts";
import { importEntry, loadManifest, removeImported, applyMcpToConfig, verifyImported } from "../plugins/import.ts";
import { shortDigest } from "../plugins/digest.ts";

export const PLUGINS_HELP = `${BRAND.proseName} plugins — convert other stores' declarative content into ${BRAND.proseName} formats
  ra plugins                      Detect local stores (Claude Code, OpenCode, Cursor, Cline, Roo, Codex) + counts
  ra plugins --json               Detected entries as JSON
  ra plugins import <name>        Convert one entry into ~/.ra/{skills,agents,commands,rules}
  ra plugins import <name> --with-hooks   Also mark imported command hooks runnable
                                         (still needs ra.json plugin_runtime.hooks:"on")
  ra plugins import <name> --apply-mcp    Write MCP servers into ra.json instead of paste-only
                                         (existing names are skipped, never overwritten)
  ra plugins list-imported        Show the import manifest (~/.ra/imports.json)
  ra plugins verify [name]        Re-check import digest pins against installed bytes (mismatch refuses by name)
  ra plugins remove <name>        Delete an imported item (files + manifest record)
Install-source policy: ra.json plugin_runtime.install_allow (string[]) gates
imports by resolved source. Wildcard allows ("*", "name@*", "@scope/*") match
registry sources only; git/URL/tarball/local sources need an exact-source rule
(e.g. "git+https://github.com/owner/repo#v1.0.0",
"https://host/pkg.tgz#sha256:<64 hex>", "local:/path"). A refusal names the
exact rule to add. No install_allow configured = no gating (compat).
Import never executes third-party code unless hooks are explicitly enabled twice
(--with-hooks at import + plugin_runtime.hooks:"on" in ra.json); imperative
plugins are listed with a note. MCP is paste-only unless --apply-mcp is passed.
Sources: Claude Code, Cursor (plugin caches + skills), OpenCode (global +
project opencode.json), Cline (rules/workflows/MCP), Roo (.roomodes YAML+JSON,
MCP), Codex (config.toml MCP, skills, legacy prompts). Claude Code settings.json
(permissions → namespaced permission entries, env recorded not applied) and the
Roo/Cline memory-bank/ dir (→ .ra/rules/memory-bank) import too.`;

export function pluginsCommand(args: string[], opts: { json?: boolean; home?: string } = {}): { code: number; data: unknown; text: string } {
  const home = opts.home ?? (process.env.HOME ?? "");
  const [action, name] = args;
  if (!action || action === "help") return { code: 0, data: { help: PLUGINS_HELP }, text: PLUGINS_HELP };

  if (action === "list-imported") {
    const { imports } = loadManifest(home);
    const text = imports.length
      ? [`${BRAND.proseName} imported plugins (~/.ra/imports.json)`, ...imports.map((r) => `  ${r.id} → ${r.targetPath ?? `(no files — ${r.note ?? "snippet only"})`}${r.hooksEnabled ? " [hooks RUNNABLE]" : ""}${r.targetDigest ? ` [pin ${shortDigest(r.targetDigest)}]` : " [unpinned]"}${r.installSource ? ` [src ${r.installSource}]` : ""}`)]
      : ["No imports yet. Run: ra plugins"];
    return { code: 0, data: imports, text: text.join("\n") };
  }

  if (action === "verify") {
    const results = verifyImported(home, name && !name.startsWith("--") ? name : undefined);
    if (name && !results.length) return { code: 1, data: { ok: false, error: `not imported: ${name}` }, text: `Not imported: ${name}. Try: ra plugins list-imported` };
    const bad = results.filter((r) => r.state === "mismatch" || r.state === "missing");
    const text = results.length
      ? [`${BRAND.proseName} plugins verify — ${results.length} import(s), ${bad.length} refused`, ...results.map((r) => `  ${r.state === "ok" ? "✓" : r.state === "mismatch" || r.state === "missing" ? "✗" : "○"} ${r.id} [${r.state}] ${r.detail}`)]
      : ["No imports yet. Run: ra plugins"];
    return { code: bad.length ? 1 : 0, data: results, text: text.join("\n") };
  }

  const entries = detectStores(home);
  if (action === "import" || action === "remove") {
    if (!name || name.startsWith("--")) throw new UsageError(`Usage: ra plugins ${action} <name> (fix: name the entry to ${action}; list entries with: ra plugins)`);
    if (action === "remove") {
      const ok = removeImported(name, home);
      return { code: ok ? 0 : 1, data: { removed: ok }, text: ok ? `Removed ${name}` : `Not imported: ${name}` };
    }
    const withHooks = args.includes("--with-hooks");
    const applyMcp = args.includes("--apply-mcp");
    const matches = entries.filter((e) => e.name === name || e.name === `${name}.md`);
    if (!matches.length) return { code: 1, data: { ok: false, error: `no detected entry named '${name}'` }, text: `No detected entry named '${name}'. Try: ra plugins` };
    const results = matches.map((e) => importEntry(e, home, { withHooks }));
    const text = results.map((r) => [`${BRAND.proseName} plugins import ${r.record.name} [${r.status}]`, ...r.report].join("\n")).join("\n\n");
    let mcpText = "";
    if (applyMcp) {
      const mcpEntries = matches.filter((e, i) => e.kind === "mcp" && e.data && results[i].status !== "refused").map((e) => ({ name: e.name, data: e.data! }));
      if (mcpEntries.length) {
        const applied = applyMcpToConfig(mcpEntries, home);
        mcpText = `\n\nMCP auto-apply → ${applied.configPath}\n${applied.applied.map((n) => `  + ${n}`).join("\n")}${applied.skipped.map((n) => `  ! skipped ${n}`).join("\n")}`;
      }
    }
    const refused = results.some((r) => r.status === "refused");
    return { code: refused ? 1 : 0, data: results.map((r) => ({ ...r.record, status: r.status, snippet: r.snippet })), text: text + mcpText };
  }

  throw new UsageError(`unknown plugins action '${action}' (fix: use import, list-imported, verify or remove)\n${PLUGINS_HELP}`);
}

/* W1-m render bounds (PROVISIONAL): hostile store entries rendered
 * whole — 5,000 entries with 100K fields = 1,000,655,093 chars.
 * Identifier 512 / rows 100 / kinds 32 mirror prior W1-m slices;
 * truncation/omission named, normal listing byte-identical. */
export const PLUGINS_RENDER_ID_MAX_CHARS = 512;
export const PLUGINS_RENDER_ROWS_MAX = 100;
export const PLUGINS_RENDER_KINDS_MAX = 32;
function boundPluginsRender(text: unknown, label: string): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  return s.length <= PLUGINS_RENDER_ID_MAX_CHARS ? s
    : `${s.slice(0, PLUGINS_RENDER_ID_MAX_CHARS)}… [${label} truncated in plugins render: ${s.length} chars exceeds the ${PLUGINS_RENDER_ID_MAX_CHARS}-char cap]`;
}

/** Human listing for `ra plugins` (no action): stores + kinds + counts. */
export function listStoresText(entries: StoreEntry[]): string {
  const all = Array.isArray(entries) ? entries : [];
  if (!all.length) return `No plugin stores detected. ${BRAND.proseName} scans ~/.claude/plugins, ~/.opencode, ~/.cursor, ~/.codex, ~/.agents/skills, and VS Code globalStorage (Cline/Roo), plus project .roomodes/.clinerules/opencode.json.`;
  const bySource = new Map<string, StoreEntry[]>();
  for (const e of all) {
    const list = bySource.get(e?.source) ?? [];
    list.push(e);
    bySource.set(e?.source, list);
  }
  const lines = [`${BRAND.proseName} plugins — ${all.length} entries in ${bySource.size} stores`];
  let shown = 0;
  for (const [source, list] of bySource) {
    if (shown >= PLUGINS_RENDER_ROWS_MAX) break;
    const kinds = new Map<string, number>();
    for (const e of list) kinds.set(e?.kind, (kinds.get(e?.kind) ?? 0) + 1);
    const kindList = [...kinds];
    const kindsText = kindList.slice(0, PLUGINS_RENDER_KINDS_MAX)
      .map(([k, n]) => `${n} ${boundPluginsRender(k, "kind")}${n > 1 ? "s" : ""}`).join(", ")
      + (kindList.length > PLUGINS_RENDER_KINDS_MAX ? `, +${kindList.length - PLUGINS_RENDER_KINDS_MAX} more kinds omitted in plugins render (cap ${PLUGINS_RENDER_KINDS_MAX})` : "");
    lines.push(`  ${boundPluginsRender(source, "source")}: ${kindsText}`);
    for (const e of list.slice(0, PLUGINS_RENDER_ROWS_MAX - shown)) {
      shown++;
      lines.push(`    ${boundPluginsRender(e?.name, "name")} [${boundPluginsRender(e?.kind, "kind")}]${e?.description ? ` — ${String(e.description).slice(0, 80)}` : ""}`);
    }
  }
  if (all.length > shown) lines.push(`  Showing ${shown} of ${all.length} entries (${all.length - shown} more omitted in plugins render: exceeds the ${PLUGINS_RENDER_ROWS_MAX}-row cap).`);
  lines.push("", "Import with: ra plugins import <name>");
  return lines.join("\n");
}

// Re-export so callers can render the plain listing.
export { detectStores };
