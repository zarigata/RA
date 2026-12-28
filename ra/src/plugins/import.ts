// import.ts — convert detected store entries into RA's native formats.
// NEVER executes third-party code: declarative files are copied/remapped,
// imperative plugins are listed with an honest note and skipped.

import { cpSync, existsSync, lstatSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { readJsonFileBounded, readTextFileBounded } from "../server/bounded-json.ts";
import { readDirNamesBounded } from "../server/bounded-dir.ts";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { PluginHost } from "./host.ts";
import { extractHookCommands } from "./hook-shim.ts";
import { hookDefsDigest, shortDigest, treeDigest } from "./digest.ts";
import { evaluateInstallPolicy, readInstallPolicy, resolvedSourceForEntry } from "./source-policy.ts";
import { parseRulePaths } from "../rules.ts";
import { droppedFieldsNote, portableImportSkillMd } from "../skills-portable.ts";
import { BRAND } from "../brand.ts";
import type { RooMode } from "./roo-modes.ts";
import type { StoreEntry } from "./stores.ts";

export interface ImportRecord {
  id: string;
  source: StoreEntry["source"];
  kind: StoreEntry["kind"];
  name: string;
  originPath: string;
  targetPath: string | null;
  importedAt: string;
  /** Claude hook event → RA hook name; `null` = no sensible mapping (reported, never dropped). */
  hooks?: Record<string, string | null>;
  /** User opted into executing this entry's command hooks (default-deny otherwise). */
  hooksEnabled?: boolean;
  /** Runnable hook definitions (event/matcher/command/timeout) for the runtime shim. */
  hookDefs?: Array<{ event: string; matcher?: string; command: string; timeout?: number }>;
  /** Digest pin of the origin entry at import time (`sha256:<hex>`). */
  originDigest?: string;
  /** Digest pin of the installed target at import time; `ra plugins verify` re-checks it. */
  targetDigest?: string;
  /** Pin over hookDefs; the runtime shim refuses hooks whose pin no longer matches. */
  hookDigest?: string;
  /** Resolved install-source identity (redacted), e.g. `git+https://host/repo#v1`. */
  installSource?: string;
  /** Allow rule that permitted the install under plugin_runtime.install_allow. */
  installRule?: string;
  /** Settings-import detail: translated permission rules / recorded-not-applied keys. */
  settings?: {
    /** ra.json permission.tool entries derived from permissions.{allow,ask,deny}. */
    permissionRules?: Record<string, string[]>;
    /** env keys recorded but never applied (security). */
    envRecordedOnly?: string[];
    /** model alias noted for the manifest. */
    model?: string;
  };
  note?: string;
}

// W1-m residual (2026-12-20): imports manifest + ra.json merge targets
// were read whole unbounded and a failed parse read as empty, so the
// next save silently overwrote a file never parsed (fifo blocked too).
// Stat-first caps PROVISIONAL; oversize/corrupt/non-file refuse BY
// NAME with no overwrite. Missing files keep fresh-start behaviour.
export const IMPORT_MANIFEST_MAX_BYTES = 4 * 1024 * 1024;
export const IMPORT_CONFIG_MAX_BYTES = 1024 * 1024;
export const IMPORT_MD_MAX_BYTES = 1024 * 1024;
// Skill-dir tree copy caps PROVISIONAL (W1-m residual): cpSync of a
// foreign skill dir was unbounded — a huge tree could fill the disk
// before any check ran. Preflight walk (symlinks counted, never
// followed) refuses by name before a byte is copied.
export const IMPORT_SKILL_TREE_MAX_BYTES = 64 * 1024 * 1024;
export const IMPORT_SKILL_TREE_MAX_ENTRIES = 4096;

/** Refusal reason if copying the tree at `root` would exceed caps, else null. */
export function skillTreeCopyRefusal(root: string, maxBytes = IMPORT_SKILL_TREE_MAX_BYTES, maxEntries = IMPORT_SKILL_TREE_MAX_ENTRIES): string | null {
  let bytes = 0, entries = 0;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    let names: string[];
    // W1-m residual: stream at most the remaining entry budget — one
    // huge directory must refuse, not materialise whole first.
    try {
      const scan = readDirNamesBounded(dir, maxEntries - entries);
      if (scan.truncated) return `skill dir ${root} has more than ${maxEntries} entries (cap) — not copied; trim it or raise the cap deliberately`;
      names = scan.names;
    } catch { return `skill dir ${root} is not a readable directory — not copied`; }
    for (const name of names) {
      if (++entries > maxEntries) return `skill dir ${root} has more than ${maxEntries} entries (cap) — not copied; trim it or raise the cap deliberately`;
      const abs = join(dir, name);
      let st;
      try { st = lstatSync(abs); } catch { return `skill dir entry ${abs} is unreadable — not copied`; }
      if (st.isDirectory()) stack.push(abs);
      else {
        bytes += st.size;
        if (bytes > maxBytes) return `skill dir ${root} exceeds ${maxBytes} bytes total (cap) — not copied; trim it or raise the cap deliberately`;
      }
    }
  }
  return null;
}

interface Manifest {
  imports: ImportRecord[];
}

// Claude Code hook event → RA PluginHost hook. Name-level mapping only;
// the underlying shell commands are NEVER executed by RA.
const HOOK_MAP: Record<string, string | null> = {
  UserPromptSubmit: "tui.prompt.append",
  PreToolUse: "tool.execute.before",
  Stop: "agent.turn.end",
  SubagentStop: "agent.turn.end",
  SessionStart: "session.start",
  SessionEnd: "session.end",
  PostToolUse: "tool.execute.after",
  Notification: null,
  PreCompact: "context.compact",
};

/** Map Claude hook names onto KNOWN_HOOKS; unmapped ones are kept as null. */
export function mapHooks(hooks: Record<string, unknown>): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const event of Object.keys(hooks)) {
    const mapped = HOOK_MAP[event];
    out[event] = mapped !== undefined && (PluginHost.KNOWN_HOOKS as readonly string[]).includes(mapped) ? mapped : null;
  }
  return out;
}

/** Claude Code tool name → RA permission verb (mcp servers map to the mcp verb). */
const CLAUDE_TOOL_TO_RA: Record<string, string> = {
  Bash: "bash", Read: "read", Edit: "edit", Write: "write", MultiEdit: "multiedit", Glob: "glob",
  Grep: "grep", WebFetch: "webfetch", WebSearch: "websearch", Task: "task", TodoWrite: "todo",
  Skill: "skill", WebFetchTool: "webfetch",
};

/**
 * Claude settings.json `permissions.{allow,ask,deny}` rule → namespaced RA
 * permission.tool entry. Rules are `Tool` or `Tool(specifier)`; only bare
 * tool names map (RA's permission keys are per-verb — specifiers like
 * `Bash(npm run *)` have no RA key and pass through as a note, never a
 * mistranslation). Namespaced as `claude:<level>:<Tool>` so an import can
 * never overwrite a user's own rule.
 */
export function claudePermRuleToRa(rule: string): { key: string; level: "allow" | "ask" | "deny" } | null {
  const bare = rule.match(/^([A-Za-z]+)(?:[([]|$)/);
  if (!bare) return null;
  const verb = CLAUDE_TOOL_TO_RA[bare[1]];
  if (!verb) return null;
  const hasSpecifier = /[([]/.test(rule);
  const key = hasSpecifier ? `claude:${verb}:${rule}` : `claude:${verb}`;
  return { key, level: "allow" };
}

/**
 * Claude settings.json → RA import payload. `permissions.{allow,ask,deny}`
 * become namespaced ra.json permission.tool entries; `env` is RECORDED,
 * never applied (auto-exporting env would be a silent security change);
 * `model` is noted in the manifest. Returns the manifest `settings` record
 * plus the permission entries to merge (never overwriting existing keys).
 */
export function claudeSettingsToImport(data: Record<string, unknown>): {
  settings: NonNullable<ImportRecord["settings"]>;
  permissionRules: Record<string, "allow" | "ask" | "deny">;
  notes: string[];
} {
  const settings: NonNullable<ImportRecord["settings"]> = {};
  const permissionRules: Record<string, "allow" | "ask" | "deny"> = {};
  const notes: string[] = [];
  const perms = data.permissions as { allow?: unknown[]; ask?: unknown[]; deny?: unknown[] } | undefined;
  if (perms) {
    for (const level of ["deny", "ask", "allow"] as const) {
      for (const raw of Array.isArray(perms[level]) ? perms[level]! : []) {
        if (typeof raw !== "string") continue;
        const m = raw.match(/^([A-Za-z]+)(\(|$)/);
        if (!m || !CLAUDE_TOOL_TO_RA[m[1]]) { notes.push(`rule not mappable (kept as note): ${raw}`); continue; }
        const verb = CLAUDE_TOOL_TO_RA[m[1]];
        const hasSpec = raw.includes("(");
        // Namespaced key: bare verbs collapse onto claude:<verb>; specifier
        // rules keep their full text so two Bash rules never collide.
        const key = hasSpec ? `claude:${verb}:${raw}` : `claude:${verb}`;
        // Import-safety (2026-12-27): same key at several levels
        // (deny Read + allow Read) — most restrictive wins, never
        // last-write. Processing order deny→ask→allow previously let
        // an allow silently overwrite a deny for the same key.
        const prev = permissionRules[key];
        const rank = (l: string) => l === "deny" ? 2 : l === "ask" ? 1 : 0;
        if (prev === undefined || rank(level) > rank(prev)) {
          if (prev !== undefined) notes.push(`rule conflict on ${key}: ${prev} vs ${level} — kept ${level} (most restrictive)`);
          permissionRules[key] = level;
        } else if (prev !== level) {
          notes.push(`rule conflict on ${key}: ${prev} vs ${level} — kept ${prev} (most restrictive)`);
        }
        (settings.permissionRules ??= {})[level] ??= [];
        settings.permissionRules[level]!.push(raw);
      }
    }
  }
  if (data.env && typeof data.env === "object") {
    settings.envRecordedOnly = Object.keys(data.env as object);
    notes.push(`env keys recorded but NOT applied (security): ${settings.envRecordedOnly.join(", ")}`);
  }
  if (typeof data.model === "string") {
    settings.model = data.model;
    notes.push(`model noted: ${data.model}`);
  }
  const unknownKeys = Object.keys(data).filter((k) => !["permissions", "env", "model"].includes(k));
  if (unknownKeys.length) {
    notes.push(`settings keys not mapped, dropped by name: ${unknownKeys.join(", ")}`);
  }
  return { settings, permissionRules, notes };
}

export function manifestPath(home = homedir()): string {
  return join(home, ".ra", "imports.json");
}

export function loadManifest(home = homedir()): Manifest {
  const path = manifestPath(home);
  const r = readJsonFileBounded(path, IMPORT_MANIFEST_MAX_BYTES);
  if (!r.ok) {
    if (r.reason === "missing") return { imports: [] };
    throw new Error(`imports manifest ${path} is ${r.reason}${r.size !== undefined ? ` (${r.size} bytes, cap ${IMPORT_MANIFEST_MAX_BYTES})` : ""} — refusing to treat it as empty (a save would overwrite it); fix or move it, then retry`);
  }
  const m = r.value as Manifest;
  if (!m || typeof m !== "object" || !Array.isArray(m.imports)) {
    throw new Error(`imports manifest ${path} is not a manifest object with an imports array — refusing to treat it as empty (a save would overwrite it); fix or move it, then retry`);
  }
  return m;
}

/** Bounded verbatim-copy read for imported markdown; refusal by name. */
function readImportMd(path: string): string {
  const r = readTextFileBounded(path, IMPORT_MD_MAX_BYTES);
  if (!r.ok) {
    throw new Error(`import source ${path} refused: ${r.reason}${r.size !== undefined ? ` (${r.size} bytes, cap ${IMPORT_MD_MAX_BYTES})` : ""} — not copied`);
  }
  return r.text;
}

/** ra.json merge target: missing = fresh {}; anything unparsed refuses. */
function readConfigForMerge(configPath: string): { cfg: Record<string, unknown> } | { error: string } {
  const r = readJsonFileBounded(configPath, IMPORT_CONFIG_MAX_BYTES);
  if (!r.ok) {
    if (r.reason === "missing") return { cfg: {} };
    return { error: `config ${configPath} is ${r.reason}${r.size !== undefined ? ` (${r.size} bytes, cap ${IMPORT_CONFIG_MAX_BYTES})` : ""} — not overwritten` };
  }
  if (!r.value || typeof r.value !== "object" || Array.isArray(r.value)) {
    return { error: `config ${configPath} is not a JSON object — not overwritten` };
  }
  return { cfg: r.value as Record<string, unknown> };
}

/* Save-cap guard (2026-12-26): saveManifest wrote the whole list
 * unbounded while loadManifest refuses over IMPORT_MANIFEST_MAX_BYTES
 * — proven live: a compact 4,135,824-byte manifest (181 hook-heavy
 * records) loaded fine, then even removeImported (a shrink)
 * re-serialised pretty to 6,503,565 bytes and every later load /
 * import / remove / verify refused the oversize file forever.
 * Records carry digest pins + hooksEnabled (security state), so
 * never shed silently: pretty when it fits (byte-identical normal
 * path), compact when only that fits, else refuse by name with the
 * manifest untouched. UTF-8 bytes, not chars. */
function saveManifest(m: Manifest, home: string): void {
  const pretty = JSON.stringify(m, null, 2);
  let body = pretty;
  if (Buffer.byteLength(pretty, "utf-8") > IMPORT_MANIFEST_MAX_BYTES) {
    const compact = JSON.stringify(m);
    const bytes = Buffer.byteLength(compact, "utf-8");
    if (bytes > IMPORT_MANIFEST_MAX_BYTES) {
      throw new Error(`imports manifest ${manifestPath(home)} would serialise to ${bytes} bytes, over the ${IMPORT_MANIFEST_MAX_BYTES}-byte read cap — refusing to write an unloadable manifest, left untouched (fix: remove stale imports first, then retry)`);
    }
    body = compact;
  }
  mkdirSync(join(home, ".ra"), { recursive: true });
  writeFileSync(manifestPath(home), body);
}

export interface ImportResult {
  record: ImportRecord;
  status: "imported" | "skipped" | "already" | "refused";
  /** MCP config snippet for the user to paste into their ra config (never auto-applied). */
  snippet?: string;
  report: string[];
}

export interface ImportOpts {
  /** `--with-hooks`: mark imported command hooks as runnable (still gated by ra.json plugin_runtime.hooks). */
  withHooks?: boolean;
  /** Explicit install_allow rules (tests/embedders); default reads ra.json plugin_runtime.install_allow. */
  installAllow?: string[];
  /** Project dir for ra.json policy resolution (default process.cwd()). */
  cwd?: string;
}

/** Cline/OpenCode MCP server JSON → RA mcp config snippet (stdio or url shape). */
export function mcpSnippet(name: string, data: Record<string, unknown>): string | null {
  if (typeof data.url === "string") {
    return `"mcp": { "${name}": { "url": "${data.url}" } }`;
  }
  const command = Array.isArray(data.command) ? data.command.map(String) : typeof data.command === "string" ? [data.command] : null;
  if (!command?.length) return null;
  const args = command.slice(1).map((a) => JSON.stringify(a)).join(", ");
  const env = data.env && typeof data.env === "object" && Object.keys(data.env as object).length
    ? `, "env": ${JSON.stringify(data.env)}` : "";
  return `"mcp": { "${name}": { "command": ${JSON.stringify(command[0])}${args ? `, "args": [${args}]` : ""}${env} } }`;
}

/** MCP server JSON → RA MCP config entry (stdio command/args/env or url). Never synthesizes secrets. */
export function mcpConfigEntry(data: Record<string, unknown>): Record<string, unknown> | null {
  if (typeof data.url === "string") {
    // Cline: `"type":"sse"` selects legacy SSE; `"streamableHttp"` (default)
    // is the modern transport. The marker rides the entry so mcp.ts picks
    // the right client.
    // ponytail: Cline's zod schema also defaults url-without-type to legacy
    // SSE, but defaulting ALL url entries to sse would mistype Codex/OpenCode
    // streamable endpoints — pass the source through here if that default
    // ever needs honoring.
    return data.type === "sse" ? { url: data.url, type: "sse" } : { url: data.url };
  }
  const argv = Array.isArray(data.command) ? data.command.map(String) : typeof data.command === "string" ? [data.command] : null;
  if (!argv?.length) return null;
  const out: Record<string, unknown> = { command: argv[0] };
  const args = argv.length > 1 ? argv.slice(1) : Array.isArray(data.args) ? data.args.map(String) : undefined;
  if (args?.length) out.args = args;
  if (data.env && typeof data.env === "object") out.env = data.env;
  // Codex startup_timeout_sec / tool_timeout_sec ride the entry verbatim
  // (INTEROP §4: timeouts → mcp config). Consumers may read them when wiring
  // per-server timeouts; unknown keys never block the import.
  for (const k of ["startup_timeout_sec", "tool_timeout_sec"] as const) {
    const v = data[k];
    if (typeof v === "number" || typeof v === "string") out[k] = v;
  }
  // Per-server tool allowlist (Cline autoApprove / Codex enabled_tools).
  // Enforced by mcp.ts at tool-registration + call time (toolAllowed()).
  const allow = allowlistOf(data);
  if (allow) out.tools = allow;
  return out;
}

/** Cline `autoApprove` / Codex `enabled_tools`+`disabled_tools` → {allow,deny} record. */
function allowlistOf(data: Record<string, unknown>): { allow?: string[]; deny?: string[] } | undefined {
  const allow = Array.isArray(data.autoApprove) ? data.autoApprove.map(String)
    : Array.isArray(data.enabled_tools) ? data.enabled_tools.map(String) : undefined;
  const deny = Array.isArray(data.disabled_tools) ? data.disabled_tools.map(String) : undefined;
  return allow?.length || deny?.length ? { ...(allow?.length ? { allow } : {}), ...(deny?.length ? { deny } : {}) } : undefined;
}

// ---- Agent restriction survival (import-safety audit 2026-12-28) -----------------------
// A foreign agent's tool restrictions must survive import: OpenCode
// `permission`/`tools:{x:false}` and Claude markdown `tools:` (allowlist)
// / `disallowedTools:` were dropped/ignored, so a read-only foreign agent
// imported as full-access. Translation is narrow-only (PROVISIONAL):
// deny/ask survive as RA frontmatter `permission:` entries (enforced by
// loadAgentPermissions), imported allow grants nothing beyond RA default,
// most-restrictive wins, unmappable restrictions are noted by name.

const RA_AGENT_VERBS = ["write", "edit", "multiedit", "read", "outline", "diagnose", "glob", "grep", "bash", "test", "webfetch", "websearch", "skill", "repomap", "todo", "task", "mcp", "question", "code", "lspdefs", "lsprefs"];
const OPENCODE_TOOL_TO_RA: Record<string, string> = {
  write: "write", edit: "edit", patch: "edit", multiedit: "multiedit", read: "read",
  grep: "grep", glob: "glob", list: "glob", bash: "bash", webfetch: "webfetch",
  websearch: "websearch", task: "task", skill: "skill", todowrite: "todo", todoread: "todo",
  question: "question", lsp: "lspdefs",
};
const CLAUDE_AGENT_TOOL_TO_RA: Record<string, string> = {
  ...CLAUDE_TOOL_TO_RA, NotebookEdit: "edit", NotebookRead: "read",
  BashOutput: "bash", KillShell: "bash", Agent: "task",
};
type PermLevel = "allow" | "ask" | "deny";
const PERM_RANK: Record<PermLevel, number> = { allow: 0, ask: 1, deny: 2 };
const asPermLevel = (v: unknown): PermLevel | null =>
  v === "allow" || v === "ask" || v === "deny" ? v : null;

/** Merge restriction entries most-restrictive-wins; returns fm lines + notes. */
function restrictionFm(entries: Map<string, PermLevel>, notes: string[]): string[] {
  const kept = [...entries].filter(([, l]) => l !== "allow");
  if (!kept.length) return [];
  notes.push(`tool restrictions preserved as permission block (${kept.map(([v, l]) => `${v}:${l}`).join(", ")})`);
  return ["permission:", ...kept.map(([v, l]) => `  ${v}: ${l}`)];
}
function narrow(entries: Map<string, PermLevel>, verb: string, level: PermLevel): void {
  const prev = entries.get(verb);
  if (!prev || PERM_RANK[level] > PERM_RANK[prev]) entries.set(verb, level);
}

/** OpenCode agent JSON → RA agent markdown (mode names already match). */
function agentMdFromJson(name: string, def: Record<string, unknown>): { md: string; notes: string[] } {
  const notes: string[] = [];
  const entries = new Map<string, PermLevel>();
  const perm = def.permission;
  if (perm && typeof perm === "object" && !Array.isArray(perm)) {
    let star: PermLevel | null = null;
    const allowed = new Set<string>();
    for (const [tool, raw] of Object.entries(perm as Record<string, unknown>)) {
      // Nested specifier maps collapse to "*" or most-restrictive entry.
      let level = asPermLevel(raw);
      if (!level && raw && typeof raw === "object" && !Array.isArray(raw)) {
        const vals = Object.entries(raw as Record<string, unknown>)
          .map(([k, v]) => [k, asPermLevel(v)] as const).filter(([, v]) => v);
        const starEntry = vals.find(([k]) => k === "*");
        level = starEntry ? starEntry[1]
          : vals.reduce<PermLevel | null>((m, [, v]) => (!m || PERM_RANK[v!] > PERM_RANK[m] ? v : m), null);
      }
      if (!level) { notes.push(`permission.${tool} unreadable — recorded only`); continue; }
      if (tool === "*") { star = level; continue; }
      const verb = OPENCODE_TOOL_TO_RA[tool.toLowerCase()];
      if (!verb) { if (level !== "allow") notes.push(`permission.${tool}:${level} has no RA verb — recorded only`); continue; }
      if (level === "allow") allowed.add(verb);
      narrow(entries, verb, level);
    }
    // RA frontmatter parser cannot read a `*` key — expand it over every
    // verb not explicitly allowed (allow under a star deny is the point).
    if (star && star !== "allow") {
      for (const verb of RA_AGENT_VERBS) if (!allowed.has(verb)) narrow(entries, verb, star);
    }
  } else if (perm !== undefined) {
    notes.push("permission (non-object) recorded only");
  }
  const tools = def.tools;
  if (tools && typeof tools === "object" && !Array.isArray(tools)) {
    for (const [tool, raw] of Object.entries(tools as Record<string, unknown>)) {
      if (raw !== false) continue;
      const verb = OPENCODE_TOOL_TO_RA[tool.toLowerCase()];
      if (verb) narrow(entries, verb, "deny");
      else notes.push(`tools.${tool}:false has no RA verb — recorded only`);
    }
  }
  const fm = [
    `description: ${String(def.description ?? `Imported from OpenCode: ${name}`).replace(/\s+/g, " ")}`,
    `mode: ${def.mode === "primary" || def.mode === "all" ? def.mode : "subagent"}`,
    typeof def.steps === "number" ? `steps: ${def.steps}` : null,
    typeof def.temperature === "number" ? `temperature: ${def.temperature}` : null,
    ...restrictionFm(entries, notes),
  ].filter(Boolean);
  return { md: `---\n${fm.join("\n")}\n---\n\n${String(def.system ?? "").trim() || "(no system prompt in source)"}\n`, notes };
}

/** Claude markdown agent: translate `tools:`/`disallowedTools:` frontmatter
 *  into an enforced RA `permission:` block (original lines kept verbatim). */
export function translateMarkdownAgentRestrictions(md: string): { md: string; notes: string[] } {
  const notes: string[] = [];
  const fmMatch = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fmMatch) return { md, notes };
  const fm = fmMatch[1];
  const listOf = (key: string): string[] | null => {
    const inline = fm.match(new RegExp(`^${key}:[ \\t]*(.+)$`, "m"));
    if (inline && inline[1].trim()) {
      return inline[1].replace(/^\[|\]$/g, "").split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
    }
    const block = fm.match(new RegExp(`^${key}:\\s*\\n((?:\\s+-\\s*.+\\n?)+)`, "m"));
    if (block) return block[1].split(/\r?\n/).map((l) => l.replace(/^\s+-\s*/, "").trim()).filter(Boolean);
    return null;
  };
  const verbOf = (tool: string): string | null => {
    const bare = tool.replace(/\(.*$/, "").trim();
    if (bare.startsWith("mcp__")) return "mcp";
    return CLAUDE_AGENT_TOOL_TO_RA[bare] ?? null;
  };
  const entries = new Map<string, PermLevel>();
  const disallowed = listOf("disallowedTools");
  if (disallowed) {
    for (const tool of disallowed) {
      const verb = verbOf(tool);
      if (verb) narrow(entries, verb, "deny");
      else notes.push(`disallowedTools ${tool} has no RA verb — recorded only`);
    }
  }
  const allowedTools = listOf("tools");
  if (allowedTools) {
    const allowed = new Set<string>();
    for (const tool of allowedTools) {
      const verb = verbOf(tool);
      if (verb) allowed.add(verb);
      else notes.push(`tools ${tool} has no RA verb — grants nothing`);
    }
    // Allowlist semantics: everything not listed is denied.
    for (const verb of RA_AGENT_VERBS) if (!allowed.has(verb)) narrow(entries, verb, "deny");
  }
  if (!entries.size) return { md, notes };
  // Existing permission block wins per-verb; only add verbs it lacks.
  const existing = new Set([...fm.matchAll(/^\s+([a-zA-Z]+):\s*(?:allow|ask|deny)\s*$/gm)].map((m) => m[1]));
  for (const verb of existing) entries.delete(verb);
  const lines = restrictionFm(entries, notes);
  if (!lines.length) return { md, notes };
  const insert = existing.size || /^permission:\s*$/m.test(fm)
    ? lines.slice(1).join("\n") + "\n"
    : lines.join("\n") + "\n";
  const anchor = /^permission:\s*$/m.test(fm) ? /^permission:\s*$/m : null;
  const newFm = anchor ? fm.replace(anchor, (m) => `${m}\n${insert.trimEnd()}`) : `${fm}\n${insert.trimEnd()}`;
  return { md: md.replace(fmMatch[0], `---\n${newFm}\n---`), notes };
}

// ---- Roo modes → RA agents (INTEROP §2) ------------------------------------------------

/** Roo group → RA tool allow/deny sets. edit+fileRegex → path-scoped rule. */
function rooGroupsToPermission(mode: RooMode): { fm: string[]; notes: string[] } {
  const tools: Record<string, "allow" | "deny"> = {};
  const notes: string[] = [];
  let fileRegex: string | undefined;
  for (const g of mode.groups) {
    switch (g.name) {
      case "read": tools.read = "allow"; tools.glob = "allow"; tools.grep = "allow"; tools.outline = "allow"; tools.repomap = "allow"; break;
      case "edit":
        tools.edit = "allow"; tools.multiedit = "allow"; tools.write = "allow";
        if (g.fileRegex) fileRegex = g.fileRegex;
        break;
      case "command": tools.bash = "allow"; tools.diagnose = "allow"; tools.test = "allow"; break;
      case "mcp": tools.mcp = "allow"; break;
      case "browser": notes.push(`browser group has no ${BRAND.proseName} equivalent — recorded only`); break;
    }
  }
  const fm: string[] = [];
  const keys = Object.keys(tools);
  if (keys.length) {
    // Deny everything not in the group-derived allow set: RA's default-allow
    // would otherwise hand a read-only Roo mode WRITE/BASH.
    const allTools = ["write", "edit", "multiedit", "read", "outline", "diagnose", "glob", "grep", "bash", "test", "webfetch", "websearch", "skill", "repomap", "todo", "task", "mcp"];
    const lines = allTools.map((t) => `  ${t}: ${tools[t] === "allow" ? "allow" : "deny"}`);
    fm.push("permission:", ...lines);
  } else {
    // groups: [] → read-only agent.
    fm.push("permission:", "  read: allow", "  glob: allow", "  grep: allow", "  outline: allow", "  write: deny", "  edit: deny", "  bash: deny", "  mcp: deny");
    notes.push("empty groups → read-only agent");
  }
  if (fileRegex) fm.push(`  # roo fileRegex: ${fileRegex} (edit path scope)`);
  return { fm, notes };
}

/** A Roo mode → RA agent markdown (same artifact shape `ra plugins import` writes). */
export function rooModeToAgentMd(mode: RooMode, ns = "roo"): string {
  const description = [mode.description, mode.whenToUse].filter(Boolean).join(" — ") || `Imported Roo mode ${mode.slug}.`;
  const { fm, notes } = rooGroupsToPermission(mode);
  const body = [
    mode.roleDefinition.trim(),
    mode.customInstructions?.trim(),
    "When working on this project, consult the memory bank rules (memory-bank/*.md, loaded as .ra/rules/memory-bank/) for current context and progress before large changes.",
    notes.length ? `<!-- roo-import: ${notes.join("; ")} -->` : null,
  ].filter(Boolean).join("\n\n");
  return `---\ndescription: ${description.replace(/\n/g, " ")}\ncategory: roo\nmode: subagent\n${fm.join("\n")}\n---\n\n${body}\n`;
}

// ---- Cline rules / Codex artifacts ------------------------------------------------------

export function importEntry(entry: StoreEntry, home = homedir(), opts: ImportOpts = {}): ImportResult {
  const id = `${entry.source}:${entry.kind}:${entry.name}`;
  const manifest = loadManifest(home);
  const existing = manifest.imports.find((r) => r.id === id);
  if (existing) {
    return { record: existing, status: "already", report: [`already imported (${existing.targetPath ?? "note only"}) — idempotent skip`] };
  }
  // Install-source policy (plugin_runtime.install_allow): checked before
  // any file or manifest write. Absent policy = pre-policy behaviour.
  // Wildcard allows match registry sources only; git/URL/tarball/local
  // sources need an exact-source rule (source-policy.ts).
  const policy = opts.installAllow !== undefined ? { rules: opts.installAllow } : readInstallPolicy(home, opts.cwd);
  const resolved = resolvedSourceForEntry(entry);
  let installSource: string | undefined;
  let installRule: string | undefined;
  if (policy.error || policy.rules !== undefined) {
    const refuse = (reason: string): ImportResult => ({
      record: { id, source: entry.source, kind: entry.kind, name: entry.name, originPath: entry.path, targetPath: null, importedAt: new Date().toISOString(), note: reason },
      status: "refused",
      report: [reason],
    });
    if (policy.error) return refuse(policy.error);
    if (!resolved.ok) return refuse(`install-source policy refused ${entry.kind} '${entry.name}': ${resolved.error}`);
    const verdict = evaluateInstallPolicy(resolved.source, policy.rules!);
    if (!verdict.allowed) {
      const invalid = verdict.invalidRules.length ? ` (invalid allow rules ignored: ${verdict.invalidRules.join("; ")})` : "";
      return refuse(verdict.reason + invalid);
    }
    installSource = resolved.source.identity;
    installRule = verdict.matchedRule;
  } else if (resolved.ok) {
    installSource = resolved.source.identity;
  }
  const report: string[] = [];
  if (installRule) report.push(`install source ${installSource} allowed by rule ${JSON.stringify(installRule)}`);
  else if (!resolved.ok) report.push(`install source unrecognized (${resolved.error}) — no install_allow policy configured, proceeding; set plugin_runtime.install_allow to gate sources`);
  let targetPath: string | null = null;
  let snippet: string | undefined;
  let note: string | undefined;
  let hooks: Record<string, string | null> | undefined;
  let hookDefs: ImportRecord["hookDefs"] | undefined;
  let hooksEnabled: boolean | undefined;
  let settingsRecord: ImportRecord["settings"] | undefined;

  if (entry.kind === "skill") {
    // Copy the whole skill dir (SKILL.md + assets), then apply the
    // portable-context rule: foreign frontmatter fields RA does not
    // honour drop BY NAME in the report (original untouched).
    const treeRefusal = skillTreeCopyRefusal(entry.path);
    if (treeRefusal) {
      return { record: { id, source: entry.source, kind: entry.kind, name: entry.name, originPath: entry.path, targetPath: null, importedAt: new Date().toISOString(), note: treeRefusal }, status: "refused", report: [treeRefusal] };
    }
    targetPath = join(home, ".ra", "skills", entry.name);
    cpSync(entry.path, targetPath, { recursive: true });
    try {
      const mdPath = join(targetPath, "SKILL.md");
      const bounded = readTextFileBounded(mdPath, IMPORT_MD_MAX_BYTES);
      if (!bounded.ok) throw new Error(`SKILL.md ${bounded.reason}${bounded.size !== undefined ? ` (${bounded.size} bytes, cap ${IMPORT_MD_MAX_BYTES})` : ""}`);
      const portable = portableImportSkillMd(bounded.text);
      if (portable.droppedFields.length) {
        writeFileSync(mdPath, portable.text, "utf-8");
        const dropNote = droppedFieldsNote(portable.droppedFields);
        if (dropNote) report.push(dropNote);
      }
    } catch (e) { report.push(`SKILL.md portable rewrite skipped: ${e instanceof Error ? e.message : String(e)} (discovery refuses it by name later if unusable)`); }
  } else if (entry.kind === "agent") {
    targetPath = join(home, ".ra", "agents", `${entry.name}.md`);
    mkdirSync(join(home, ".ra", "agents"), { recursive: true });
    if (entry.data) {
      // OpenCode JSON agent → markdown frontmatter, restrictions included.
      const converted = agentMdFromJson(entry.name, entry.data);
      writeFileSync(targetPath, converted.md);
      if (converted.notes.length) { note = converted.notes.join("; "); report.push(...converted.notes); }
    } else {
      // Markdown agent: copy verbatim — name/description frontmatter already
      // match — plus translate tools:/disallowedTools: restrictions into an
      // enforced permission block (RA ignores the foreign keys themselves,
      // so verbatim alone would silently grant full access).
      const translated = translateMarkdownAgentRestrictions(readImportMd(entry.path));
      writeFileSync(targetPath, translated.md);
      note = [`model/tools frontmatter keys preserved verbatim (${BRAND.proseName} uses config-driven role models)`, ...translated.notes].join("; ");
      report.push(...translated.notes);
    }
  } else if (entry.kind === "command") {
    targetPath = join(home, ".ra", "commands", `${entry.name}.md`);
    mkdirSync(join(home, ".ra", "commands"), { recursive: true });
    // Claude Code + OpenCode both use $ARGUMENTS/$1..$N — same syntax as RA. Copy verbatim.
    writeFileSync(targetPath, readImportMd(entry.path));
  } else if (entry.kind === "workflow") {
    // Cline workflows are slash-invoked markdown procedures — same shape as
    // RA commands. Copy verbatim; $ARGUMENTS semantics already match.
    targetPath = join(home, ".ra", "commands", `${entry.name}.md`);
    mkdirSync(join(home, ".ra", "commands"), { recursive: true });
    writeFileSync(targetPath, readImportMd(entry.path));
  } else if (entry.kind === "rule") {
    // Cline rules → project-memory-style instruction files under .ra/rules/
    // (injected by loadProjectMemory via the rules loader). `paths:` frontmatter
    // is preserved so the conditional activation survives for tools that honor it.
    targetPath = join(home, ".ra", "rules", `${entry.name}.md`);
    mkdirSync(join(home, ".ra", "rules"), { recursive: true });
    writeFileSync(targetPath, readImportMd(entry.path));
    const paths = parseRulePaths(readImportMd(entry.path));
    if (paths.length) note = `paths-gated rule (${paths.join(", ")}) — injected when a touched file matches`;
  } else if (entry.kind === "roo-mode") {
    targetPath = join(home, ".ra", "agents", `roo-${entry.name}.md`);
    mkdirSync(join(home, ".ra", "agents"), { recursive: true });
    writeFileSync(targetPath, rooModeToAgentMd(entry.data as unknown as RooMode));
    note = `Roo mode → ${BRAND.proseName} agent (groups mapped to tool permission gates)`;
  } else if (entry.kind === "settings") {
    // Claude Code settings.json: permissions → namespaced ra.json
    // permission.tool entries (merged, never overwriting existing keys); env
    // RECORDED not applied (security); model noted in the manifest.
    const data = entry.data ?? {};
    const { settings, permissionRules, notes } = claudeSettingsToImport(data);
    let configPath: string | null = null;
    const ruleKeys = Object.keys(permissionRules);
    if (ruleKeys.length) {
      const apply = applyPermissionRules(permissionRules, home);
      configPath = apply.configPath;
      report.push(...ruleKeys.map((k) => `permission entry: ${k} = ${permissionRules[k]}`));
      if (apply.skipped.length) report.push(`already present (never overwritten): ${apply.skipped.join(", ")}`);
    }
    report.push(...notes);
    note = notes.join("; ") || "no mappable keys in settings.json";
    if (configPath) note += `; rules merged into ${configPath}`;
    settingsRecord = settings;
  } else if (entry.kind === "memory-bank") {
    // Roo/Cline memory-bank/*.md → .ra/rules/memory-bank/ (always-on rules;
    // injected by loadRules — the memory-bank dir is one of its roots).
    targetPath = join(home, ".ra", "rules", "memory-bank", `${entry.name}.md`);
    mkdirSync(join(home, ".ra", "rules", "memory-bank"), { recursive: true });
    writeFileSync(targetPath, readImportMd(entry.path));
    note = "memory-bank file → .ra/rules/memory-bank (always-on rule; roo-* agents consult it via TASK routing)";
  } else if (entry.kind === "permission-profile") {
    // Codex approval_policy/sandbox_mode → record-only. RA has its own
    // permission/sandbox machinery; importing Codex's trust posture wholesale
    // would silently change the security stance, so this is reported, not enforced.
    note = "Codex approval_policy/sandbox_mode recorded (report-only, not auto-enforced)";
    report.push(note);
  } else if (entry.kind === "mcp") {
    snippet = entry.data ? mcpSnippet(entry.name, entry.data) ?? undefined : undefined;
    note = snippet ? "config snippet returned — add it to your ra config manually (never auto-edited)" : "unrecognized MCP server shape (no command/url)";
    report.push(`MCP snippet: ${snippet ?? note}`);
  } else {
    // Imperative plugin code: listed but never imported or executed.
    note = "imperative plugin code — listed only, NOT imported or executed";
    report.push(note);
  }

  // Claude hook JSON (plugin manifests): map names, record unmapped — never silently dropped.
  const rawHooks = entry.kind === "plugin" ? (entry.data?.hooks as Record<string, unknown> | undefined) : undefined;
  if (rawHooks && typeof rawHooks === "object") {
    hooks = mapHooks(rawHooks);
    const unmapped = Object.entries(hooks).filter(([, v]) => v === null).map(([k]) => k);
    report.push(`hooks mapped: ${Object.entries(hooks).filter(([, v]) => v).map(([k, v]) => `${k}→${v}`).join(", ") || "(none)"}`);
    if (unmapped.length) report.push(`hooks with no ${BRAND.proseName} equivalent (not dropped, recorded here): ${unmapped.join(", ")}`);
    if (opts.withHooks) {
      // Opt-in (--with-hooks): record runnable definitions. Execution remains
      // gated by ra.json plugin_runtime.hooks:"on" (default "opt-in" = off).
      hookDefs = extractHookCommands(rawHooks).map((h) => ({ event: h.event, matcher: h.matcher, command: h.handler.command, timeout: h.handler.timeout }));
      hooksEnabled = true;
      report.push(`hooks marked RUNNABLE (--with-hooks; also requires ra.json plugin_runtime.hooks:"on"): ${hookDefs.length} handler(s)`);
    } else {
      report.push("hooks imported as records only — re-import with --with-hooks to enable execution (plus ra.json plugin_runtime.hooks:\"on\")");
    }
  }

  // Digest pins (signed-plugin verification): pin origin + installed
  // target + runnable hooks at import time so later tampering is
  // detectable by name (`ra plugins verify`, hook-shim gate). A pin
  // that cannot be computed (symlink/huge tree) is reported by name,
  // never silently absent; declarative import itself still proceeds.
  const pinOf = (p: string, label: string): string | undefined => {
    try { return treeDigest(p).digest; }
    catch (e) { report.push(`digest pin skipped for ${label}: ${e instanceof Error ? e.message : String(e)}`); return undefined; }
  };
  const originDigest = existsSync(entry.path) ? pinOf(entry.path, "origin") : undefined;
  const targetDigest = targetPath && existsSync(targetPath) ? pinOf(targetPath, "installed target") : undefined;
  const hookDigest = hookDefs?.length ? hookDefsDigest(hookDefs) : undefined;
  if (targetDigest) report.push(`digest pinned: ${shortDigest(targetDigest)} (verify later with: ra plugins verify ${entry.name})`);
  else if (originDigest) report.push(`origin digest pinned: ${shortDigest(originDigest)}`);

  const record: ImportRecord = { id, source: entry.source, kind: entry.kind, name: entry.name, originPath: entry.path, targetPath, importedAt: new Date().toISOString(), hooks, ...(hooksEnabled !== undefined ? { hooksEnabled } : {}), ...(hookDefs ? { hookDefs } : {}), ...(originDigest ? { originDigest } : {}), ...(targetDigest ? { targetDigest } : {}), ...(hookDigest ? { hookDigest } : {}), ...(installSource ? { installSource } : {}), ...(installRule ? { installRule } : {}), ...(settingsRecord ? { settings: settingsRecord } : {}), note };
  manifest.imports.push(record);
  saveManifest(manifest, home);
  if (targetPath) report.unshift(`→ ${targetPath}`);
  return { record, status: targetPath || snippet || entry.kind === "settings" ? "imported" : "skipped", snippet, report };
}

/** Remove imported entry/entries: delete copied files + manifest records (all name matches). */
export function removeImported(idOrName: string, home = homedir()): boolean {
  const manifest = loadManifest(home);
  const matches = manifest.imports.filter((r) => r.id === idOrName || r.name === idOrName);
  if (!matches.length) return false;
  manifest.imports = manifest.imports.filter((r) => !matches.includes(r));
  // Save first: a save-cap refusal must delete nothing (records and
  // files stay consistent); file removal after is force/best-effort.
  saveManifest(manifest, home);
  for (const rec of matches) {
    if (!rec.targetPath) continue;
    if (rec.kind === "skill") rmSync(rec.targetPath, { recursive: true, force: true });
    else if (existsSync(rec.targetPath)) rmSync(rec.targetPath);
  }
  return true;
}

export interface ImportVerify {
  id: string;
  name: string;
  state: "ok" | "mismatch" | "missing" | "unpinned" | "no-files";
  detail: string;
}

/**
 * Re-check import digest pins against the installed bytes. A mismatch
 * or vanished target is a named refusal state, never a silent pass;
 * pre-pin (legacy) records report `unpinned` honestly instead of ok.
 */
export function verifyImported(home = homedir(), name?: string): ImportVerify[] {
  const { imports } = loadManifest(home);
  return imports
    /* W1-m manifest-row bounds (PROVISIONAL, 2026-12-23): a null/
     * junk row in ~/.ra/imports.json raw-crashed verify (TypeError
     * r.hookDefs). Junk rows refuse by name as mismatch, never
     * crash or silently pass; normal rows unchanged. */
    .filter((r) => !name || (r && typeof r === "object" && (r.id === name || r.name === name)))
    .map((r): ImportVerify => {
      if (!r || typeof r !== "object" || Array.isArray(r)) {
        return { id: "(junk manifest row)", name: "(junk manifest row)", state: "mismatch", detail: "manifest row is not an import record — fix or remove it in ~/.ra/imports.json, then re-run verify" };
      }
      if (Array.isArray(r.hookDefs) && r.hookDefs.length && typeof r.hookDigest === "string" && r.hookDigest && hookDefsDigest(r.hookDefs) !== r.hookDigest) {
        return { id: r.id, name: r.name, state: "mismatch", detail: "runnable hook definitions changed since import (hook pin mismatch) — hooks refused at runtime; re-import from a trusted source to re-pin" };
      }
      if (typeof r.targetPath !== "string" || !r.targetPath) {
        return typeof r.originDigest === "string" && r.originDigest
          ? { id: r.id, name: r.name, state: "no-files", detail: `no installed files; origin pinned ${shortDigest(r.originDigest)}` }
          : { id: r.id, name: r.name, state: "unpinned", detail: "no installed files and no digest pin (legacy record)" };
      }
      if (typeof r.targetDigest !== "string" || !r.targetDigest) return { id: r.id, name: r.name, state: "unpinned", detail: `installed at ${r.targetPath} without a digest pin (legacy record — remove + re-import to pin)` };
      if (!existsSync(r.targetPath)) return { id: r.id, name: r.name, state: "missing", detail: `installed target vanished: ${r.targetPath} (pinned ${shortDigest(r.targetDigest)})` };
      try {
        const now = treeDigest(r.targetPath).digest;
        return now === r.targetDigest
          ? { id: r.id, name: r.name, state: "ok", detail: `${shortDigest(now)} matches pin` }
          : { id: r.id, name: r.name, state: "mismatch", detail: `installed bytes changed since import — pinned ${shortDigest(r.targetDigest)}, now ${shortDigest(now)} (${r.targetPath}); refusing to trust it, re-import from a trusted source to re-pin` };
      } catch (e) {
        return { id: r.id, name: r.name, state: "mismatch", detail: `cannot digest installed target: ${e instanceof Error ? e.message : String(e)}` };
      }
    });
}

// ---- MCP auto-apply (--apply-mcp) ------------------------------------------------------

export interface McpApplyResult {
  applied: string[];
  skipped: string[];
  configPath: string;
}

/**
 * Write detected MCP servers into a ra.json `mcp` block (project ra.json when
 * present, else ~/.ra/ra.json — mirroring loadRaConfig resolution). Never
 * overwrites an existing server of the same name; `{env:VAR}` templates and
 * literal key names pass through untouched (no secret synthesis).
 */
export function applyMcpToConfig(
  servers: Array<{ name: string; data: Record<string, unknown> }>,
  home = homedir(),
  projectRoot?: string,
): McpApplyResult {
  const applied: string[] = [];
  const skipped: string[] = [];
  const configPath = projectRoot && existsSync(join(projectRoot, "ra.json"))
    ? join(projectRoot, "ra.json")
    : join(home, ".ra", "ra.json");
  const merged = readConfigForMerge(configPath);
  if ("error" in merged) {
    return { applied: [], skipped: servers.map(({ name }) => `${name} (refused: ${merged.error})`), configPath };
  }
  const cfg = merged.cfg;
  for (const { name, data } of servers) {
    const entry = mcpConfigEntry(data);
    if (!entry) { skipped.push(`${name} (unrecognized shape)`); continue; }
    const mcp = (cfg.mcp ?? {}) as Record<string, unknown>;
    if (mcp[name] !== undefined) { skipped.push(`${name} (already configured — never overwritten)`); continue; }
    mcp[name] = entry;
    cfg.mcp = mcp;
    applied.push(name);
  }
  if (applied.length) {
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(configPath, JSON.stringify(cfg, null, 2) + "\n", "utf-8");
  }
  return { applied, skipped, configPath };
}

/**
 * Merge namespaced permission.tool rules (Claude settings import) into ra.json
 * (project ra.json > ~/.ra/ra.json — same resolution as applyMcpToConfig).
 * Existing keys are NEVER overwritten; returns which keys were skipped.
 */
export function applyPermissionRules(
  rules: Record<string, "allow" | "ask" | "deny">,
  home = homedir(),
  projectRoot?: string,
): { applied: string[]; skipped: string[]; configPath: string } {
  const configPath = projectRoot && existsSync(join(projectRoot, "ra.json"))
    ? join(projectRoot, "ra.json")
    : join(home, ".ra", "ra.json");
  const merged = readConfigForMerge(configPath);
  if ("error" in merged) {
    return { applied: [], skipped: Object.keys(rules).map((k) => `${k} (refused: ${merged.error})`), configPath };
  }
  const cfg = merged.cfg;
  const permission = (cfg.permission ?? {}) as { tool?: Record<string, string> };
  const tool = permission.tool ?? {};
  const applied: string[] = [];
  const skipped: string[] = [];
  for (const [key, level] of Object.entries(rules)) {
    if (tool[key] !== undefined) { skipped.push(key); continue; }
    tool[key] = level;
    applied.push(key);
  }
  if (applied.length) {
    permission.tool = tool;
    cfg.permission = permission;
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(configPath, JSON.stringify(cfg, null, 2) + "\n", "utf-8");
  }
  return { applied, skipped, configPath };
}
