/**
 * Tool-catalog economy (ROADMAP 516, 2026-12-06 meta-watch).
 *
 * Large MCP catalogs used to be silently truncated at 20 entries in
 * the system prompt: every tool past the cap was invisible to the
 * model, with no way to discover it. Now small catalogs render
 * byte-identically to the legacy form, and large ones render a
 * pinned head plus an `MCPSEARCH <query>` discovery verb, so the
 * per-turn catalog stays bounded while every tool stays reachable.
 *
 * PROVISIONAL constants (director may retune): inline cap 20,
 * pinned head 8, search results 20.
 */

export interface CatalogTool {
  server: string;
  name: string;
  description?: string;
}

export const CATALOG_INLINE_MAX = 20;
export const CATALOG_PINNED = 8;
export const CATALOG_SEARCH_MAX = 20;
const DESC_INLINE = 100;
const DESC_SEARCH = 200;
const QUERY_MAX = 200;


/** Hostile-entry bounds (W1-m): catalogs arrive from MCP servers /
 * skill frontmatter, so entries are untrusted shapes. Non-array
 * lists, null entries, throwing getters/proxies, and non-string
 * fields degrade to skipped/blank — never a raw throw, never
 * foreign code beyond one guarded read per field. Name/server are
 * whitespace-collapsed (no newline injection into the prompt) and
 * capped; descriptions are pre-capped before any regex/scan.
 * Scan cap PROVISIONAL: counts name usable entries scanned. */
export const CATALOG_SCAN_MAX = 10_000;
const NAME_MAX = 128;
const DESC_SCAN_MAX = 4_096;

export function catalogField(entry: unknown, key: string): unknown {
  if (!entry || (typeof entry !== "object" && typeof entry !== "function")) return undefined;
  try { return (entry as Record<string, unknown>)[key]; } catch { return undefined; }
}

export function catalogName(value: unknown): string {
  return typeof value === "string" ? value.slice(0, NAME_MAX * 4).replace(/\s+/g, " ").trim().slice(0, NAME_MAX) : "";
}

export function catalogDesc(value: unknown): string {
  return typeof value === "string" ? value.slice(0, DESC_SCAN_MAX) : "";
}

export function catalogEntries(list: unknown): unknown[] {
  if (!Array.isArray(list)) return [];
  let len = 0;
  try { len = Math.min(list.length, CATALOG_SCAN_MAX); } catch { return []; }
  const out: unknown[] = [];
  for (let i = 0; i < len; i++) {
    try { out.push(list[i]); } catch { /* hostile element: skip */ }
  }
  return out;
}

export function catalogQuery(raw: unknown): string {
  return typeof raw === "string" ? raw.slice(0, DESC_SCAN_MAX).replace(/\s+/g, " ").trim().slice(0, QUERY_MAX) : "";
}

function normalizeTools(list: unknown): CatalogTool[] {
  const out: CatalogTool[] = [];
  for (const e of catalogEntries(list)) {
    const server = catalogName(catalogField(e, "server"));
    const name = catalogName(catalogField(e, "name"));
    if (!server || !name) continue;
    const description = catalogDesc(catalogField(e, "description"));
    out.push(description ? { server, name, description } : { server, name });
  }
  return out;
}

function line(t: CatalogTool, descMax: number): string {
  const desc = (t.description ?? "").replace(/\s+/g, " ").trim();
  return `  ${t.server}.${t.name}${desc ? ` — ${desc.slice(0, descMax)}` : ""}`;
}

/**
 * Render the MCP section of the tool hint. Returns null for an empty
 * catalog. At or under the inline cap the output is the legacy form
 * verbatim; above it, a pinned head + omitted count + search verb.
 */
export function renderMcpCatalog(input: CatalogTool[]): string | null {
  const tools = normalizeTools(input);
  if (!tools.length) return null;
  if (tools.length <= CATALOG_INLINE_MAX) {
    // Legacy form verbatim (no whitespace collapsing on this path).
    const lines = tools.map((t) => `  ${t.server}.${t.name}${t.description ? ` — ${t.description.slice(0, DESC_INLINE)}` : ""}`);
    return `Or: MCP <server.tool> <json-args>   (configured MCP tools:\n${lines.join("\n")})`;
  }
  const pinned = tools.slice(0, CATALOG_PINNED).map((t) => line(t, DESC_INLINE));
  const omitted = tools.length - CATALOG_PINNED;
  return [
    `Or: MCP <server.tool> <json-args>   (configured MCP tools: ${tools.length} total, first ${CATALOG_PINNED} pinned below; ${omitted} more not shown)`,
    ...pinned,
    `Or: MCPSEARCH <query>   (search all ${tools.length} MCP tools by name/server/description, then call the match with MCP <server.tool>)`,
  ].join("\n");
}

function score(t: CatalogTool, terms: string[]): number {
  const name = t.name.toLowerCase();
  const server = t.server.toLowerCase();
  const desc = (t.description ?? "").toLowerCase();
  let s = 0;
  for (const term of terms) {
    if (name === term) s += 100;
    else if (name.startsWith(term)) s += 50;
    else if (name.includes(term)) s += 30;
    if (server === term) s += 20;
    else if (server.includes(term)) s += 10;
    if (desc.includes(term)) s += 5;
  }
  return s;
}

/**
 * Ranked discovery over the full catalog. Every term must match
 * somewhere (name/server/description); exact-name hits rank first.
 * Bounded query and result count; no match names the catalog size
 * instead of returning silence.
 */
export function searchMcpCatalog(input: CatalogTool[], rawQuery: string): string {
  const tools = normalizeTools(input);
  const query = catalogQuery(rawQuery);
  if (!tools.length) return "Error: no MCP tools are configured in this run.";
  if (!query) return `Error: MCPSEARCH needs a query (searches ${tools.length} MCP tools by name/server/description).`;
  const terms = query.toLowerCase().split(" ").filter(Boolean).slice(0, 8);
  const hits = tools
    .map((t, i) => ({ t, i, s: score(t, terms) }))
    .filter((h) => terms.every((term) =>
      h.t.name.toLowerCase().includes(term) ||
      h.t.server.toLowerCase().includes(term) ||
      (h.t.description ?? "").toLowerCase().includes(term)))
    .sort((a, b) => b.s - a.s || a.i - b.i);
  if (!hits.length) {
    return `No MCP tool matches "${query}" (${tools.length} tools configured). Try a shorter term from the tool name or its description.`;
  }
  const shown = hits.slice(0, CATALOG_SEARCH_MAX);
  const more = hits.length - shown.length;
  return [
    `MCP tools matching "${query}" (${hits.length} of ${tools.length}):`,
    ...shown.map((h) => line(h.t, DESC_SEARCH)),
    ...(more > 0 ? [`  …and ${more} more — narrow the query.`] : []),
    "Call one with: MCP <server.tool> <json-args>",
  ].join("\n");
}
