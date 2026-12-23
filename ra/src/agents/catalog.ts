// agents/catalog.ts — the RA agent-library registry (ra.76 "Agent Legion").
// An agent is a Markdown file with YAML frontmatter. Scopes, closest wins:
//   project  <cwd>/.ra/agents/<role>.md
//   user     ~/.ra/agents/<role>.md
//   builtin  anubis/.anubis/agents/<role>.md   (the shipped 76-agent library)
// Hidden agents (mode: hidden) never show in palettes or TASK hints but stay
// programmatically invocable (title / summary / compaction).

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { readDirNamesBounded } from "../server/bounded-dir.ts";
import { readTextFileBounded } from "../server/bounded-json.ts";
import { join } from "node:path";
import { homedir } from "node:os";
import { UsageError } from "../exit-codes.ts";
import { BRAND } from "../brand.ts";
import { AGENTS_DIR } from "../paths.ts";

/** Per-file cap (W1-m residual, 2026-12-20; PROVISIONAL). */
export const AGENT_FILE_MAX_BYTES = 256 * 1024;
/** Per-scope dir scan cap (PROVISIONAL); truncation is logged. */
export const AGENT_DIR_SCAN_MAX = 2000;
import { roleDisplayName } from "../../../anubis/src/ui.ts";

export type AgentScope = "project" | "user" | "builtin";
export type AgentMode = "primary" | "subagent" | "hidden" | "all";

export interface CatalogEntry {
  role: string;
  category: string;
  description: string;
  /** Original frontmatter length when the parse cap truncated the
   *  field (2026-12-23): render bounds name the truncation instead
   *  of the parse slice silently swallowing it. Absent = whole. */
  descriptionTruncatedFrom?: number;
  categoryTruncatedFrom?: number;
  mode: AgentMode;
  scope: AgentScope;
  path: string;
}

export interface ParsedFrontmatter {
  description: string;
  category?: string;
  descriptionTruncatedFrom?: number;
  categoryTruncatedFrom?: number;
  mode: AgentMode;
}

const ROLE_RE = /^[a-z][a-z0-9_-]{0,63}$/i;
/** PROVISIONAL entry bounds (W1-m, 2026-12-23): junk cwd raw
 *  TypeError from path.join, parse/estTokens raw TypeError on null,
 *  frontmatter description/category returned unbounded (1M chars),
 *  scaffoldAgent(null) created null.md (regex coerced) and a newline
 *  in description injected frontmatter (mode: hidden won), search
 *  lowercased unbounded fields over unbounded entries (~10s at
 *  20k x 100k-char descriptions), catalog cache grew per-cwd
 *  forever. Named refusal (junk roots never cwd) / deny-to-default
 *  / caps mirroring render caps; normal behaviour identical. */
export const CATALOG_ENTRIES_MAX = 8192;
export const CATALOG_CACHE_MAX = 64;
export const CATALOG_DESCRIPTION_MAX_CHARS = 2_048;
export const CATALOG_CATEGORY_MAX_CHARS = 512;
export const CATALOG_BUDGET_TOKENS_MAX = 100_000;
const catalogCwd = (cwd: unknown): string => {
  if (typeof cwd !== "string" || !cwd.trim() || cwd.length > 4096) {
    throw new Error("agent catalog: cwd must be a non-empty string path (junk roots never resolve to cwd)");
  }
  return cwd;
};
const catalogBudget = (budget: unknown): number =>
  typeof budget === "number" && Number.isFinite(budget)
    ? Math.min(Math.max(Math.floor(budget), 0), CATALOG_BUDGET_TOKENS_MAX)
    : 1200;
/** Rough token estimate (~4 chars/token) used to budget the TASK hint. */
export const estTokens = (text: string): number =>
  typeof text === "string" ? Math.ceil(text.length / 4) : 0;

export function agentScopeDirs(cwd = process.cwd()): Array<{ scope: AgentScope; dir: string }> {
  cwd = catalogCwd(cwd);
  // ponytail: RA_PLUGIN_HOME seam shared with hook-shim — prod callers never set it.
  const envHome = process.env.RA_PLUGIN_HOME;
  const home = typeof envHome === "string" && envHome.trim() && envHome.length <= 4096 ? envHome : homedir();
  return [
    { scope: "project", dir: join(cwd, ".ra", "agents") },
    { scope: "user", dir: join(home, ".ra", "agents") },
    { scope: "builtin", dir: AGENTS_DIR },
  ];
}

/** Parse the frontmatter fields the catalog cares about. Pure. */
export function parseAgentFrontmatter(raw: string): ParsedFrontmatter {
  if (typeof raw !== "string") return { description: "", mode: "subagent" };
  const fm = raw.slice(0, AGENT_FILE_MAX_BYTES).match(/^---\r?\n([\s\S]*?)\r?\n---/); // \r?\n: CRLF files (Wave 3a)
  if (!fm) return { description: "", mode: "subagent" };
  const body = fm[1];
  const rawDesc = body.match(/^description:[ \t]*(.+)$/m)?.[1]?.trim() ?? "";
  const desc = rawDesc.slice(0, CATALOG_DESCRIPTION_MAX_CHARS);
  const rawCategory = body.match(/^category:[ \t]*(.+)$/m)?.[1]?.trim();
  const category = rawCategory?.slice(0, CATALOG_CATEGORY_MAX_CHARS);
  const rawMode = body.match(/^mode:[ \t]*(\w+)$/m)?.[1]?.trim().toLowerCase();
  const mode: AgentMode =
    rawMode === "primary" || rawMode === "hidden" || rawMode === "all" || rawMode === "subagent"
      ? (rawMode as AgentMode)
      : "subagent";
  return {
    description: desc, category, mode,
    ...(rawDesc.length > CATALOG_DESCRIPTION_MAX_CHARS
      ? { descriptionTruncatedFrom: rawDesc.length } : {}),
    ...(rawCategory !== undefined && rawCategory.length > CATALOG_CATEGORY_MAX_CHARS
      ? { categoryTruncatedFrom: rawCategory.length } : {}),
  };
}

/** Resolve the winning file for a role across scopes (project > user > builtin). */
export function resolveAgentFile(role: string, cwd = process.cwd()): string | null {
  if (typeof role !== "string" || !ROLE_RE.test(role)) return null;
  for (const { dir } of agentScopeDirs(cwd)) {
    const p = join(dir, `${role}.md`);
    if (existsSync(p)) return p;
  }
  return null;
}

const cache = new Map<string, CatalogEntry[]>();

/** Drop the memoized catalog (tests / after scaffolding new agents). */
export function refreshCatalog(): void {
  cache.clear();
}

/** Full catalog, deterministic order: category groups, then role name. */
export function listCatalog(cwd = process.cwd()): CatalogEntry[] {
  const key = catalogCwd(cwd);
  const hit = cache.get(key);
  if (hit) return hit;
  const byRole = new Map<string, CatalogEntry>();
  for (const { scope, dir } of agentScopeDirs(cwd)) {
    let files: string[] = [];
    try {
      const r = readDirNamesBounded(dir, AGENT_DIR_SCAN_MAX);
      files = r.names;
      if (r.truncated) console.error(`\x1b[2m[agents] ${dir}: scan truncated at ${AGENT_DIR_SCAN_MAX} entries — some agents not listed\x1b[0m`);
    } catch { continue; }
    for (const f of files) {
      if (!f.endsWith(".md")) continue;
      const role = f.slice(0, -3);
      if (!ROLE_RE.test(role)) continue;
      if (byRole.has(role)) continue; // closer scope already won
      const path = join(dir, f);
      let parsed: ParsedFrontmatter = { description: "", mode: "subagent" };
      // W1-m residual (2026-12-20): agent markdown read whole
      // unbounded at catalog load; oversize/non-file keep the old
      // unreadable semantics (listed by filename, default fields).
      const bounded = readTextFileBounded(path, AGENT_FILE_MAX_BYTES);
      if (bounded.ok) {
        try { parsed = parseAgentFrontmatter(bounded.text); } catch { /* unreadable */ }
      }
      byRole.set(role, {
        role,
        category: parsed.category ?? (scope === "builtin" ? "core" : "custom"),
        description: parsed.description,
        ...(parsed.descriptionTruncatedFrom !== undefined
          ? { descriptionTruncatedFrom: parsed.descriptionTruncatedFrom } : {}),
        ...(parsed.categoryTruncatedFrom !== undefined
          ? { categoryTruncatedFrom: parsed.categoryTruncatedFrom } : {}),
        mode: parsed.mode,
        scope,
        path,
      });
    }
  }
  const entries = [...byRole.values()].sort((a, b) =>
    a.category === b.category ? a.role.localeCompare(b.role) : a.category.localeCompare(b.category),
  );
  if (cache.size >= CATALOG_CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, entries);
  return entries;
}

/** Catalog minus hidden system agents — what users and models may pick. */
export function visibleCatalog(cwd = process.cwd()): CatalogEntry[] {
  return listCatalog(cwd).filter((e) => e.mode !== "hidden");
}

export function findAgent(role: string, cwd = process.cwd()): CatalogEntry | null {
  if (typeof role !== "string" || !role || role.length > 512) return null;
  return listCatalog(cwd).find((e) => e.role === role) ?? null;
}

/**
 * Compact agent directory for the TASK tool hint (ROADMAP 516
 * tool-catalog economy, agent-catalog half). Small catalogs render
 * grouped by category verbatim; large ones pin the core head, name
 * per-category counts, and advertise `AGENTSEARCH <query>` — ranked
 * discovery over role/category/description — instead of echoing
 * every role name every turn (76 roles ~= 276 est. tokens) or
 * collapsing over-budget categories to a human-only /agents pointer
 * the model cannot follow. PROVISIONAL constants mirror the MCP
 * catalog: inline 20, pinned 8, search results 20. The token budget
 * still binds: over-budget hints shed the pinned line, then counts,
 * but always keep the search verb so every agent stays reachable.
 */
export const AGENT_INLINE_MAX = 20;
export const AGENT_PINNED = 8;
export const AGENT_SEARCH_MAX = 20;

export function taskCatalogHint(cwd = process.cwd(), budgetTokens = 1200): string {
  return renderAgentCatalogHint(visibleCatalog(cwd), budgetTokens);
}

/* W1-m render bounds (2026-12-22): hint/search echoed role/category
 * whole (formatCatalog was already bounded) and threw on null —
 * search hit 404,276 chars, no-match category list 100,059,008,
 * hint at a huge caller budget 210,070. Identifier 512 / category
 * rows 100 PROVISIONAL mirror prior W1-m slices; truncation/
 * omission named, normal output byte-identical, already-marked
 * text un-re-truncated, hostile shapes render. */
export const CATALOG_HINT_ID_MAX_CHARS = 512;
export const CATALOG_SEARCH_CATEGORIES_MAX = 100;
const CATALOG_HINT_MARKED_RE = /… \[[^\]]* truncated(?: in render)?: \d+ chars exceeds the \d+-char (?:render )?cap\]$/;
function boundCatalogHint(text: unknown, label: string, truncatedFrom?: unknown): string {
  const str = typeof text === "string" ? text
    : typeof text === "number" || typeof text === "boolean" ? String(text) : "";
  if (str.length <= CATALOG_HINT_ID_MAX_CHARS + 128 && CATALOG_HINT_MARKED_RE.test(str)) return str;
  // Parse-capped categories arrive exactly at cap (2026-12-23): the
  // retained original length names the truncation in hint/search
  // too, mirroring formatCatalog. Junk originals are ignored.
  const original = typeof truncatedFrom === "number" && Number.isFinite(truncatedFrom)
    ? Math.max(Math.floor(truncatedFrom), str.length) : str.length;
  if (original <= CATALOG_HINT_ID_MAX_CHARS) return str;
  return `${str.slice(0, CATALOG_HINT_ID_MAX_CHARS)}… [${label} truncated in render: ${original} chars exceeds the ${CATALOG_HINT_ID_MAX_CHARS}-char cap]`;
}
/** Category parts for hint/search: bound base text plus the largest
 *  known original length (supplied text or parse-cap record), so
 *  truncation is named with the true original. A hostile getter
 *  degrades to the plain bound, never throws. */
function catalogCategoryParts(e: CatalogEntry): { base: string; from: number } {
  const str = typeof e.category === "string" ? e.category
    : typeof e.category === "number" || typeof e.category === "boolean" ? String(e.category) : "";
  if (str.length <= CATALOG_HINT_ID_MAX_CHARS + 128 && CATALOG_HINT_MARKED_RE.test(str)) {
    return { base: str, from: 0 };
  }
  let from = str.length;
  try {
    const v = e.categoryTruncatedFrom;
    if (typeof v === "number" && Number.isFinite(v)) from = Math.max(from, Math.floor(v));
  } catch { /* hostile getter: plain bound */ }
  return { base: str.slice(0, CATALOG_HINT_ID_MAX_CHARS), from };
}
function catalogCategoryLabel(e: CatalogEntry): string {
  const { base, from } = catalogCategoryParts(e);
  return boundCatalogHint(base, "category", from || undefined);
}
const catalogEntries = (v: unknown): CatalogEntry[] =>
  (Array.isArray(v) ? v.slice(0, CATALOG_ENTRIES_MAX) : [])
    .filter((e) => e && typeof e === "object") as CatalogEntry[];

/** Pure form of taskCatalogHint over a supplied visible catalog. */
export function renderAgentCatalogHint(rawEntries: CatalogEntry[], budgetTokens = 1200): string {
  budgetTokens = catalogBudget(budgetTokens);
  const entries = catalogEntries(rawEntries);
  // Group by the bound category text (as before); the label names
  // the largest parse-cap original among merged entries, mirroring
  // formatCatalog, so a capped category is never silently whole.
  const groups = new Map<string, { roles: string[]; from: number }>();
  for (const e of entries) {
    const { base, from } = catalogCategoryParts(e);
    if (!groups.has(base)) groups.set(base, { roles: [], from: 0 });
    const g = groups.get(base)!;
    g.from = Math.max(g.from, from);
    g.roles.push(boundCatalogHint(e.role, "role"));
  }
  const order = [...groups.entries()]
    .map(([base, g]) => [boundCatalogHint(base, "category", g.from || undefined), g.roles] as const)
    .sort((a, b) => (a[0] === "core" ? -1 : b[0] === "core" ? 1 : a[0].localeCompare(b[0])));
  if (entries.length <= AGENT_INLINE_MAX) {
    const lines: string[] = [];
    let used = 0;
    for (const [category, roles] of order) {
      const line = `${category}: ${roles.join(", ")}`;
      if (used + estTokens(line) > budgetTokens) {
        lines.push(`${category}: …${roles.length} agents (see /agents)`);
        continue;
      }
      lines.push(line);
      used += estTokens(line);
    }
    return lines.join("\n");
  }
  const core = entries.filter((e) => e.category === "core");
  const pinned = (core.length ? core : entries).slice(0, AGENT_PINNED);
  const pinnedRoles = new Set(pinned.map((e) => boundCatalogHint(e.role, "role")));
  const pinnedParts = catalogCategoryParts(pinned[0]!);
  const pinnedFrom = Math.max(pinnedParts.from,
    ...entries.filter((e) => catalogCategoryParts(e).base === pinnedParts.base)
      .map((e) => catalogCategoryParts(e).from));
  const pinnedLine = `${boundCatalogHint(pinnedParts.base, "category", pinnedFrom || undefined)}: ${pinned.map((e) => boundCatalogHint(e.role, "role")).join(", ")} (pinned)`;
  const countRows = order
    .map(([category, roles]) => [category, roles.filter((r) => !pinnedRoles.has(r)).length] as const)
    .filter(([, n]) => n > 0);
  const counts = countRows
    .slice(0, CATALOG_SEARCH_CATEGORIES_MAX)
    .map(([category, n]) => `${category} ${n}`)
    .join(", ") + (countRows.length > CATALOG_SEARCH_CATEGORIES_MAX ? `, …and ${countRows.length - CATALOG_SEARCH_CATEGORIES_MAX} more categories omitted in render (${CATALOG_SEARCH_CATEGORIES_MAX}-row cap)` : "");
  const countsLine = `more by category: ${counts}`;
  const searchLine = `Or: AGENTSEARCH <query>   (search all ${entries.length} agents by role/category/description, then spawn with TASK <role> <task>)`;
  for (const lines of [[pinnedLine, countsLine, searchLine], [countsLine, searchLine], [searchLine]]) {
    const hint = lines.join("\n");
    if (estTokens(hint) <= budgetTokens) return hint;
  }
  return searchLine;
}

/**
 * Ranked discovery over the visible agent catalog (hidden system
 * agents are never surfaced, even if passed in). Every term must
 * match somewhere (role/category/description); exact-role hits rank
 * first. Bounded query and result count; no match names the catalog
 * size and categories instead of returning silence.
 */
export function searchAgentCatalog(rawEntries: CatalogEntry[], rawQuery: string): string {
  const visible = catalogEntries(rawEntries).filter((e) => e.mode !== "hidden");
  const query = (typeof rawQuery === "string" ? rawQuery : "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!visible.length) return "Error: no agents are configured in this run.";
  if (!query) return `Error: AGENTSEARCH needs a query (searches ${visible.length} agents by role/category/description).`;
  const terms = query.toLowerCase().split(" ").filter(Boolean).slice(0, 8);
  const field = (v: unknown): string =>
    (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "")
      .slice(0, CATALOG_DESCRIPTION_MAX_CHARS);
  const score = (e: CatalogEntry): number => {
    const role = field(e.role).toLowerCase();
    const category = field(e.category).toLowerCase();
    const desc = field(e.description).toLowerCase();
    let s = 0;
    for (const term of terms) {
      if (role === term) s += 100;
      else if (role.startsWith(term)) s += 50;
      else if (role.includes(term)) s += 30;
      if (category === term) s += 20;
      else if (category.includes(term)) s += 10;
      if (desc.includes(term)) s += 5;
    }
    return s;
  };
  const hits = visible
    .map((e, i) => ({ e, i, s: score(e) }))
    .filter((h) => terms.every((term) =>
      field(h.e.role).toLowerCase().includes(term) ||
      field(h.e.category).toLowerCase().includes(term) ||
      field(h.e.description).toLowerCase().includes(term)))
    .sort((a, b) => b.s - a.s || a.i - b.i);
  if (!hits.length) {
    const byBase = new Map<string, number>();
    for (const e of visible) {
      const { base, from } = catalogCategoryParts(e);
      byBase.set(base, Math.max(byBase.get(base) ?? 0, from));
    }
    const allCategories = [...byBase.entries()]
      .map(([base, from]) => boundCatalogHint(base, "category", from || undefined)).sort();
    const categories = allCategories.slice(0, CATALOG_SEARCH_CATEGORIES_MAX).join(", ") +
      (allCategories.length > CATALOG_SEARCH_CATEGORIES_MAX ? `, …and ${allCategories.length - CATALOG_SEARCH_CATEGORIES_MAX} more categories omitted in render (${CATALOG_SEARCH_CATEGORIES_MAX}-row cap)` : "");
    return `No agent matches "${boundCatalogHint(query, "query")}" (${visible.length} agents configured; categories: ${categories}). Try a shorter term from a role name or its description.`;
  }
  const shown = hits.slice(0, AGENT_SEARCH_MAX);
  const more = hits.length - shown.length;
  return [
    `Agents matching "${boundCatalogHint(query, "query")}" (${hits.length} of ${visible.length}):`,
    ...shown.map(({ e }) => {
      const desc = field(e.description).replace(/\s+/g, " ").trim().slice(0, 200);
      return `  ${boundCatalogHint(e.role, "role")} (${catalogCategoryLabel(e)})${desc ? ` — ${desc}` : ""}`;
    }),
    ...(more > 0 ? [`  …and ${more} more — narrow the query.`] : []),
    "Spawn one with: TASK <role> <task>",
  ].join("\n");
}

/**
 * W1-m render bounds (PROVISIONAL, 2026-12-21): description/category
 * are single frontmatter lines inside a 256 KiB-capped agent file and
 * were rendered whole — 20 project agents with 200K-char descriptions
 * + 50K-char categories rendered 4,059,392 chars, and the scan caps
 * allow ~4,000 visible agents. Identifier cap 512 / prose cap 2,048
 * mirror the session/journal render caps; row cap 1,000 mirrors the
 * session render cap. Truncation/omission named, normal catalogs
 * byte-identical, already-marked cells un-re-truncated.
 */
export const CATALOG_RENDER_CATEGORY_MAX_CHARS = 512;
export const CATALOG_RENDER_DESCRIPTION_MAX_CHARS = 2_048;
export const CATALOG_RENDER_ROWS_MAX = 1_000;
const CATALOG_RENDER_TRUNCATED_RE = /… \[(?:category|description|role) truncated in catalog render: \d+ chars exceeds the \d+-char cap\]$/;
function boundCatalogRenderCell(text: string, cap: number, label: "category" | "description" | "role", truncatedFrom?: number): string {
  if (typeof text !== "string") return typeof text === "number" || typeof text === "boolean" ? String(text) : "";
  if (CATALOG_RENDER_TRUNCATED_RE.test(text)) return text;
  // Parse-capped fields arrive exactly at cap; the retained original
  // length lets the render still name the truncation (2026-12-23).
  const original = typeof truncatedFrom === "number" && Number.isFinite(truncatedFrom)
    ? Math.max(Math.floor(truncatedFrom), text.length) : text.length;
  if (original <= cap) return text;
  return `${text.slice(0, cap)}… [${label} truncated in catalog render: ${original} chars exceeds the ${cap}-char cap]`;
}

/** Human-readable grouped listing for `ra agents` and the /agents command. */
export function formatCatalog(cwd = process.cwd(), env: Record<string, string | undefined> = process.env): string {
  if (!env || typeof env !== "object") env = {};
  const entries = visibleCatalog(cwd);
  const groups = new Map<string, CatalogEntry[]>();
  for (const e of entries) {
    if (!groups.has(e.category)) groups.set(e.category, []);
    groups.get(e.category)!.push(e);
  }
  const out: string[] = [`${BRAND.proseName} agents — ${entries.length} visible (+${listCatalog(cwd).length - entries.length} hidden system)`];
  let shown = 0;
  for (const [category, list] of [...groups.entries()].sort((a, b) => (a[0] === "core" ? -1 : b[0] === "core" ? 1 : a[0].localeCompare(b[0])))) {
    if (shown >= CATALOG_RENDER_ROWS_MAX) break;
    const window = list.slice(0, CATALOG_RENDER_ROWS_MAX - shown);
    shown += window.length;
    const categoryFrom = Math.max(0, ...list.map((e) => e.categoryTruncatedFrom ?? 0)) || undefined;
    out.push("", `${boundCatalogRenderCell(category, CATALOG_RENDER_CATEGORY_MAX_CHARS, "category", categoryFrom)} (${list.length})`);
    for (const e of window) {
      const scope = e.scope === "builtin" ? "" : ` · ${e.scope}`;
      out.push(`  ${boundCatalogRenderCell(roleDisplayName(e.role, env), CATALOG_RENDER_CATEGORY_MAX_CHARS, "role")}${scope} — ${boundCatalogRenderCell(e.description, CATALOG_RENDER_DESCRIPTION_MAX_CHARS, "description", e.descriptionTruncatedFrom)}`);
    }
  }
  const omitted = entries.length - shown;
  if (omitted > 0) {
    out.push("", `  Showing ${shown} of ${entries.length} agents (${omitted} more omitted in catalog render: exceeds the ${CATALOG_RENDER_ROWS_MAX}-row cap; narrow with AGENTSEARCH <query> or trim .ra/agents).`);
  }
  return out.join("\n");
}

/** Scaffold a new agent file (project scope by default, `--user` for global). */
export function scaffoldAgent(
  role: string,
  opts: { cwd?: string; user?: boolean; description?: string } = {},
): { path: string } {
  if (typeof role !== "string" || !ROLE_RE.test(role)) throw new UsageError(`invalid agent name '${typeof role === "string" ? role.slice(0, 128) : typeof role}' (fix: use 1-64 chars, starting with a letter, then letters/digits/-/_ — e.g. ra agents new scout)`);
  if (!opts || typeof opts !== "object" || Array.isArray(opts)) throw new UsageError("invalid scaffold options (fix: pass an options object, e.g. { user: true })");
  if (opts.description !== undefined && typeof opts.description !== "string") throw new UsageError("invalid agent description (fix: pass a single-line string)");
  // Single-line only: a newline would inject frontmatter fields
  // (mode/category) ahead of the scaffold's own.
  const description = (opts.description ?? "").replace(/\s+/g, " ").trim().slice(0, CATALOG_DESCRIPTION_MAX_CHARS)
    || `Custom agent ${role}.`;
  const cwd = opts.cwd !== undefined ? catalogCwd(opts.cwd) : process.cwd();
  const envHome = process.env.RA_PLUGIN_HOME;
  const home = typeof envHome === "string" && envHome.trim() && envHome.length <= 4096 ? envHome : homedir();
  const dir = opts.user === true ? join(home, ".ra", "agents") : join(cwd, ".ra", "agents");
  const path = join(dir, `${role}.md`);
  if (existsSync(path)) throw new Error(`Agent already exists: ${path}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, `---
description: ${description}
category: custom
mode: subagent
temperature: 0.2
steps: 8
permission:
  edit: ask
  bash: ask
---

You are the ${role}.

Define this agent's behavior here. Keep the description short and
trigger-oriented so the orchestrator knows when to delegate to you.
`);
  refreshCatalog();
  return { path };
}
