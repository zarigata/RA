/**
 * Catalog-economy proof (ROADMAP 516 partial 3, 2026-12-18).
 *
 * Partials 1-2 bounded the MCP tool catalog (pinned head +
 * MCPSEARCH) and the agent catalog (pinned core + AGENTSEARCH).
 * This module is the recorded-lane token-delta proof the item
 * still owed: deterministic fixture catalogs rendered through the
 * current code vs the legacy counterfactuals, measured in chars
 * and estimated tokens (chars/4, the estimator the rest of RA
 * uses). Recorded evidence only — no model was run, no task
 * success is claimed; reachability is proven mechanically (every
 * fixture tool/agent is findable by exact-name search).
 *
 * Native verb catalog decision (measured, PROVISIONAL): the
 * built-in verb hint is the grammar itself, not a catalog of
 * optional entries. Deferring it behind a discovery verb would
 * cost a turn before the first real call and strip the format
 * examples dialect models depend on, to save a bounded ~460
 * estimated tokens that role whitelists/subsets already trim per
 * run. It stays inline, under a budget pin so it cannot silently
 * grow: NATIVE_HINT_BUDGET_CHARS.
 */

import { renderMcpCatalog, searchMcpCatalog, type CatalogTool } from "./tool-catalog.ts";
import {
  estTokens, renderAgentCatalogHint, searchAgentCatalog, type CatalogEntry,
} from "./agents/catalog.ts";

/** PROVISIONAL ceiling for the full native verb hint (no MCP, no
 *  agent catalog). Measured 1836 chars at 2026-12-18; headroom for
 *  roughly two more one-line verbs before a deliberate retune. */
export const NATIVE_HINT_BUDGET_CHARS = 2100;

export interface EconomyRow {
  scenario: string;
  entries: number;
  currentChars: number;
  currentEstTokens: number;
  /** Legacy form that actually shipped pre-516 (MCP: silent
   *  truncation at 20; agents: every role echoed). */
  legacyChars: number;
  legacyEstTokens: number;
  /** Naive full echo with no truncation — what bounding avoids. */
  fullEchoChars: number;
  fullEchoEstTokens: number;
  /** Entries the legacy form made invisible to the model. */
  legacyInvisible: number;
  /** Entries findable by exact-name search in the current form. */
  reachable: number;
}

export interface EconomyReport {
  evidence: "recorded";
  estimator: string;
  rows: EconomyRow[];
  nativeHint: { chars: number; estTokens: number; budgetChars: number; withinBudget: boolean };
}

/** Deterministic MCP fixture: 5 servers, realistic name/desc sizes. */
export function fixtureMcpTools(n: number): CatalogTool[] {
  const verbs = ["list", "get", "create", "update", "delete", "search", "export", "sync"];
  const nouns = ["records", "issues", "files", "users", "reports", "events", "tickets", "assets"];
  return Array.from({ length: n }, (_, i) => ({
    server: `srv${i % 5}`,
    name: `${verbs[i % verbs.length]}_${nouns[Math.floor(i / verbs.length) % nouns.length]}_${i}`,
    description: `Performs the ${verbs[i % verbs.length]} operation on ${nouns[Math.floor(i / verbs.length) % nouns.length]} for the workspace.`,
  }));
}

/** Deterministic agent fixture across 6 categories. */
export function fixtureAgents(n: number): CatalogEntry[] {
  const cats = ["core", "build", "review", "research", "ops", "docs"];
  return Array.from({ length: n }, (_, i) => ({
    role: `agent-${i}`,
    category: cats[i % cats.length]!,
    description: `Handles fixture task family ${i} end to end.`,
    mode: "subagent",
    scope: "builtin",
    path: "",
  } as CatalogEntry));
}

function legacyMcpRender(tools: CatalogTool[]): string {
  // Pre-516 shipped form: first 20, rest silently dropped.
  const lines = tools.slice(0, 20).map((t) => `  ${t.server}.${t.name}${t.description ? ` — ${t.description.slice(0, 100)}` : ""}`);
  return `Or: MCP <server.tool> <json-args>   (configured MCP tools:\n${lines.join("\n")})`;
}

function fullEchoMcpRender(tools: CatalogTool[]): string {
  const lines = tools.map((t) => `  ${t.server}.${t.name}${t.description ? ` — ${t.description.slice(0, 100)}` : ""}`);
  return `Or: MCP <server.tool> <json-args>   (configured MCP tools:\n${lines.join("\n")})`;
}

function legacyAgentRender(entries: CatalogEntry[]): string {
  // Pre-516 shipped form at shipped budget: every role grouped.
  const groups = new Map<string, string[]>();
  for (const e of entries) {
    if (!groups.has(e.category)) groups.set(e.category, []);
    groups.get(e.category)!.push(e.role);
  }
  const order = [...groups.entries()].sort((a, b) => (a[0] === "core" ? -1 : b[0] === "core" ? 1 : a[0].localeCompare(b[0])));
  return order.map(([category, roles]) => `${category}: ${roles.join(", ")}`).join("\n");
}

function row(scenario: string, entries: number, current: string, legacy: string, fullEcho: string, legacyInvisible: number, reachable: number): EconomyRow {
  return {
    scenario,
    entries,
    currentChars: current.length,
    currentEstTokens: estTokens(current),
    legacyChars: legacy.length,
    legacyEstTokens: estTokens(legacy),
    fullEchoChars: fullEcho.length,
    fullEchoEstTokens: estTokens(fullEcho),
    legacyInvisible,
    reachable,
  };
}

/**
 * Measure current vs legacy catalog cost. `nativeHint` is injected
 * by the caller (agent.ts owns it; importing it here would cycle).
 * Hostile sizes are clamped so a proof run cannot allocate without
 * bound.
 */
export function measureCatalogEconomy(nativeHint: string, sizes: number[] = [0, 5, 20, 21, 76, 200, 512]): EconomyReport {
  const rows: EconomyRow[] = [];
  for (const raw of sizes) {
    // Clamp at 512: the shipped per-server MCP tool cap, and the
    // exact-name reachability scan is O(n^2) by construction.
    const n = Math.max(0, Math.min(512, Math.floor(Number.isFinite(raw) ? raw : 0)));
    const tools = fixtureMcpTools(n);
    const current = renderMcpCatalog(tools) ?? "";
    const reachable = tools.filter((t) => searchMcpCatalog(tools, t.name).includes(`${t.server}.${t.name}`)).length;
    rows.push(row(`mcp-${n}`, n, current, n ? legacyMcpRender(tools) : "", n ? fullEchoMcpRender(tools) : "", Math.max(0, n - 20), reachable));

    const agents = fixtureAgents(n);
    const agentCurrent = n ? renderAgentCatalogHint(agents) : "";
    const agentReachable = agents.filter((e) => searchAgentCatalog(agents, e.role).includes(e.role)).length;
    const agentLegacy = n ? legacyAgentRender(agents) : "";
    rows.push(row(`agents-${n}`, n, agentCurrent, agentLegacy, agentLegacy, 0, agentReachable));
  }
  return {
    evidence: "recorded",
    estimator: "chars/4 estimated tokens; deterministic fixtures; no model run",
    rows,
    nativeHint: {
      chars: nativeHint.length,
      estTokens: estTokens(nativeHint),
      budgetChars: NATIVE_HINT_BUDGET_CHARS,
      withinBudget: nativeHint.length <= NATIVE_HINT_BUDGET_CHARS,
    },
  };
}

/* W1-m render bounds (2026-12-22): evidence/estimator/scenario
 * echoed whole, rows uncapped, threw on null — 10K-char fields x
 * 10K rows rendered 100,610,324 chars. Identifier 512 / prose
 * 2,048 / rows 100 PROVISIONAL mirror prior W1-m slices;
 * truncation/omission named, normal output byte-identical,
 * already-marked text un-re-truncated, hostile shapes render. */
export const ECONOMY_RENDER_ID_MAX_CHARS = 512;
export const ECONOMY_RENDER_PROSE_MAX_CHARS = 2_048;
export const ECONOMY_RENDER_ROWS_MAX = 100;
const ECONOMY_RENDER_MARKED_RE = /… \[[^\]]* truncated(?: in render)?: \d+ chars exceeds the \d+-char (?:render )?cap\]$/;
function boundEconomyRender(text: unknown, label: string, cap: number): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  if (s.length <= cap || (s.length <= cap + 128 && ECONOMY_RENDER_MARKED_RE.test(s))) return s;
  return `${s.slice(0, cap)}… [${label} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
const economyNum = (v: unknown): string =>
  typeof v === "number" && Number.isFinite(v) ? String(v) : boundEconomyRender(v, "number", ECONOMY_RENDER_ID_MAX_CHARS);

export function formatEconomyReport(report: EconomyReport): string {
  const rpt: any = report ?? {};
  const hint: any = rpt.nativeHint ?? {};
  const rows: any[] = Array.isArray(rpt.rows) ? rpt.rows : [];
  const id = (t: unknown, l: string) => boundEconomyRender(t, l, ECONOMY_RENDER_ID_MAX_CHARS);
  const lines = [
    `Catalog economy proof — evidence: ${id(rpt.evidence, "evidence")} (${boundEconomyRender(rpt.estimator, "estimator", ECONOMY_RENDER_PROSE_MAX_CHARS)})`,
    `Native verb hint: ${economyNum(hint.chars)} chars / ~${economyNum(hint.estTokens)} est. tokens (budget ${economyNum(hint.budgetChars)} chars, within: ${id(hint.withinBudget, "within budget")})`,
    "",
    "scenario      entries  current  legacy  full-echo  legacy-invisible  reachable",
  ];
  for (const r of rows.slice(0, ECONOMY_RENDER_ROWS_MAX)) {
    lines.push(
      `${id(r?.scenario, "scenario").padEnd(14)}${economyNum(r?.entries).padStart(7)}  ${economyNum(r?.currentEstTokens).padStart(7)}  ${economyNum(r?.legacyEstTokens).padStart(6)}  ${economyNum(r?.fullEchoEstTokens).padStart(9)}  ${economyNum(r?.legacyInvisible).padStart(16)}  ${economyNum(r?.reachable)}/${economyNum(r?.entries)}`,
    );
  }
  if (rows.length > ECONOMY_RENDER_ROWS_MAX) {
    lines.push(`  ${rows.length - ECONOMY_RENDER_ROWS_MAX} more row(s) omitted in render (${ECONOMY_RENDER_ROWS_MAX}-row cap)`);
  }
  lines.push("", "Token columns are estimated tokens per turn (recorded fixtures, no model run; reachability is exact-name search, not task success).");
  return lines.join("\n");
}
