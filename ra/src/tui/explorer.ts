// tui/explorer.ts — the "walk around" split-pane explorer overlay (pure render,
// testable: state in → lines + hitboxes out, no I/O here; the app loads data).
// Left pane: clickable workspace file tree (dirs expand on click).
// Right pane: file preview + symbol outline · agent cards · sessions · web.
// Opened with Ctrl+E or /files via the palette; q/Esc closes; Tab switches the
// right-pane source. ASCII mode (RA_ASCII=1) degrades tree glyphs cleanly.

import { visibleWidth, truncateVisible } from "./markdown.ts";
import { clampTuiCap, clampScreenW, clampScreenH } from "./read-bounds.ts";
import { readDirNamesBounded } from "../server/bounded-dir.ts";
import { outlineSymbols } from "../symbols.ts";
import { t } from "../i18n.ts";
import type { CatalogEntry } from "../agents/catalog.ts";
import { roleDisplayName } from "../../../anubis/src/ui.ts";

export interface TreeNode {
  name: string;
  /** workspace-relative path; "" = the root itself */
  path: string;
  dir: boolean;
  children?: TreeNode[];
}

export interface AgentCard {
  role: string;
  category: string;
  description: string;
  scope: string;
}

export interface WebResult {
  title: string;
  url: string;
  snippet: string;
}

export type RightPane =
  | { kind: "file"; path: string; content: string }
  | { kind: "agent"; card?: AgentCard }
  | { kind: "sessions"; list: SessionExplorerRow[] }
  | { kind: "web"; results: WebResult[]; query: string; fetched?: string; fetching?: boolean };


/** W1-m entry bounds (PROVISIONAL): tree nodes, session rows, agent
 *  cards, web results and pane state cross delegate boundaries, so
 *  junk must degrade, never throw, coerce into invented text, or
 *  inject terminal controls/newlines into the render. Stored/display
 *  strings are control-stripped and capped (preview body lines keep
 *  tabs, drop every other control incl. ESC); junk entries are
 *  skipped with click indexes preserved; flatten is cycle-safe and
 *  capped with a "..." marker. Normal inputs render byte-identical. */
export const EXPLORER_NAME_MAX_CHARS = 512;
export const EXPLORER_PATH_MAX_CHARS = 4_096;
export const EXPLORER_TITLE_MAX_CHARS = 512;
export const EXPLORER_URL_MAX_CHARS = 2_048;
export const EXPLORER_SNIPPET_MAX_CHARS = 1_024;
export const EXPLORER_DESC_MAX_CHARS = 16_384;
export const EXPLORER_BODY_SCAN_MAX_CHARS = 1_000_000;
export const EXPLORER_FLAT_MAX_ROWS = 20_000;

function cleanStr(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  return v.slice(0, max).replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
}
/** Preview body line: tabs survive (code), other controls do not. */
function cleanBodyLine(v: string): string {
  return v.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, " ");
}
function safeGet(obj: unknown, key: string): unknown {
  try { return (obj as Record<string, unknown>)?.[key]; } catch { return undefined; }
}
function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}
function safeCount(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.min(1_000_000_000, Math.max(0, Math.floor(v))) : 0;
}
function safeHas(set: unknown, key: string): boolean {
  try {
    const has = safeGet(set, "has");
    return typeof has === "function" && (has as (k: string) => unknown).call(set, key) === true;
  } catch { return false; }
}
/** Style fns are caller code: junk/throwing/huge results degrade to
 *  the plain text instead of crashing or flooding the frame. */
function safeStyle(st: unknown): ExplorerStyle {
  const wrapFn = (key: string) => (s: string): string => {
    try {
      const fn = safeGet(st, key);
      if (typeof fn !== "function") return s;
      const r = (fn as (x: string) => unknown)(s);
      return typeof r === "string" && r.length <= s.length + 1_024 ? r : s;
    } catch { return s; }
  };
  return { accent: wrapFn("accent"), strong: wrapFn("strong"), muted: wrapFn("muted"), bar: wrapFn("bar") };
}

export interface SessionExplorerRow { id: string; cwd: string; messages: number; current: boolean }

/** Explorer session rows from metadata summaries (newest first, capped). */
export function sessionExplorerRows(
  summaries: ReadonlyArray<{ id: string; cwd: string; messageCount: number }>,
  cwd: string,
  limit = 20,
): SessionExplorerRow[] {
  if (!Array.isArray(summaries)) return [];
  const out: SessionExplorerRow[] = [];
  for (const s of summaries.slice(0, clampTuiCap(limit, 20, 100))) {
    if (!isObj(s)) continue;
    const rawCwd = safeGet(s, "cwd");
    out.push({
      id: cleanStr(safeGet(s, "id"), EXPLORER_NAME_MAX_CHARS),
      cwd: cleanStr(rawCwd, EXPLORER_PATH_MAX_CHARS),
      messages: safeCount(safeGet(s, "messageCount")),
      current: typeof rawCwd === "string" && typeof cwd === "string" && rawCwd === cwd,
    });
  }
  return out;
}

export interface ExplorerStyle {
  accent: (s: string) => string;
  strong: (s: string) => string;
  muted: (s: string) => string;
  bar: (s: string) => string;
}

const fit = (rawWidth: number, s: string) => {
  const width = !Number.isFinite(rawWidth) ? 0 : Math.min(1024, Math.max(0, Math.floor(rawWidth)));
  const v = visibleWidth(s);
  return v > width ? truncateVisible(s, width) : s + " ".repeat(width - v);
};

/** Hidden dirs never worth showing in the walk-around tree. */
const HIDDEN_DIRS = new Set(["node_modules", ".git", "dist", "build", ".turbo", "coverage", ".next", ".cache"]);
/** ponytail: fixed hidden lists instead of parsing .gitignore patterns —
 * `git ls-files --exclude-standard` (palette.ts collectProjectFiles) is the
 * honored ignore path; these only guard the raw dir walk. Upgrade path:
 * parse .gitignore or `git check-ignore` per entry. */
const IGNORED_FILE_RE = /\.(png|jpg|jpeg|gif|webp|ico|pdf|woff2?|ttf|eot|zip|tar|gz|xz|7z|mp4|mp3|mov|dylib|so|dll|exe|class|pyc|wasm|node|lock)$|^package-lock\./i;

/** Build the workspace tree (sync walk with caps; expand lazily via children=[]).
 *  ponytail: caps (depth 8 / 2000 entries) instead of streaming — giant repos
 *  get "…" per dir. Upgrade path: readdir-on-expand like an IDE sidebar. */
export function buildTree(cwd: string, opts: { maxDepth?: number; maxEntries?: number; fs?: typeof import("node:fs") } = {}): TreeNode {
  if (typeof cwd !== "string") cwd = "";
  if (!isObj(opts)) opts = {};
  const fs = (safeGet(opts, "fs") ?? require("node:fs")) as typeof import("node:fs");
  // W1-m residual: NaN/Infinity caps disabled the walk bound, and
  // hidden/ignored names never counted, so a dir of dotfiles looped
  // unbounded. Caps clamped PROVISIONAL; every scanned name counts.
  const maxDepth = clampTuiCap(safeGet(opts, "maxDepth") as number | undefined, 8, 32);
  const maxEntries = clampTuiCap(safeGet(opts, "maxEntries") as number | undefined, 2000, 20_000);
  let count = 0;
  const walk = (dir: string, depth: number): TreeNode[] => {
    if (depth > maxDepth || count >= maxEntries) return [];
    // Bounded scan: collect at most the remaining entry budget (+1
    // so the "..." truncation marker still fires) instead of
    // materialising a huge directory before the cap applies.
    let names: string[];
    try { names = readDirNamesBounded(dir ? `${cwd}/${dir}` : cwd, maxEntries - count + 1, fs).names; } catch { return []; }
    const out: TreeNode[] = [];
    for (const name of names.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))) {
      if (count >= maxEntries) { out.push({ name: "...", path: "", dir: false }); break; }
      count++;
      if (typeof name !== "string" || name.length > EXPLORER_PATH_MAX_CHARS) continue;
      if (name.startsWith(".") || HIDDEN_DIRS.has(name)) continue;
      const path = dir ? `${dir}/${name}` : name;
      let isDir = false;
      try { isDir = fs.statSync(`${cwd}/${path}`).isDirectory(); } catch { continue; }
      if (!isDir && IGNORED_FILE_RE.test(name)) continue;
      // eager one-pass walk within the caps — expand/collapse is pure Set state
      out.push(isDir ? { name, path, dir: true, children: walk(path, depth + 1) } : { name, path, dir: false });
    }
    return [...out.filter((n) => n.dir), ...out.filter((n) => !n.dir)];
  };
  return { name: ".", path: "", dir: true, children: walk("", 0) };
}

/** Toggle one dir path in the expanded set (pure). */
export function toggleDir(expanded: Set<string>, path: string): Set<string> {
  const next = new Set<string>();
  try {
    if (expanded && typeof (expanded as Set<string>)[Symbol.iterator] === "function") {
      for (const v of expanded as Iterable<unknown>) {
        if (next.size >= EXPLORER_FLAT_MAX_ROWS) break;
        if (typeof v === "string" && v.length <= EXPLORER_PATH_MAX_CHARS) next.add(v);
      }
    }
  } catch { /* junk iterable degrades to empty */ }
  if (typeof path !== "string" || path.length > EXPLORER_PATH_MAX_CHARS) return next;
  path = cleanStr(path, EXPLORER_PATH_MAX_CHARS);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  return next;
}

/** Flatten the tree into visible rows honoring the expanded set (pure). */
export function flattenTree(root: TreeNode, expanded: Set<string>): Array<TreeNode & { depth: number }> {
  const out: Array<TreeNode & { depth: number }> = [];
  let truncated = false;
  const walk = (nodes: unknown, depth: number) => {
    if (depth > 64 || !Array.isArray(nodes)) return;
    for (const n of nodes) {
      if (out.length >= EXPLORER_FLAT_MAX_ROWS) { truncated = true; return; }
      if (!isObj(n)) continue;
      const dir = safeGet(n, "dir") === true;
      const path = cleanStr(safeGet(n, "path"), EXPLORER_PATH_MAX_CHARS);
      const children = safeGet(n, "children");
      const row = {
        name: cleanStr(safeGet(n, "name"), EXPLORER_NAME_MAX_CHARS), path, dir,
        ...(Array.isArray(children) ? { children: children as TreeNode[] } : {}),
        depth,
      } as TreeNode & { depth: number };
      out.push(row);
      if (dir && safeHas(expanded, path) && Array.isArray(children)) walk(children, depth + 1);
    }
  };
  walk(isObj(root) ? safeGet(root, "children") : undefined, 0);
  if (truncated) out.push({ name: "...", path: "", dir: false, depth: 0 });
  return out;
}

export interface TabSpec { id: RightPane["kind"]; label: string }

export const EXPLORER_TABS: TabSpec[] = [
  { id: "file", label: t("file") },
  { id: "agent", label: t("agents") },
  { id: "sessions", label: t("sessions") },
  { id: "web", label: t("web") },
  // TODO(explorer): plugin-store tab — the plugins agent owns ra/src/plugins/stores.ts;
  // add { id: "plugins", label: "store" } here once that module lands.
];

export interface ExplorerFrame {
  lines: string[];
  /** screen y → tree row path (left pane clicks). */
  leftHit: Map<number, string>;
  /** screen y → right-pane entry index (agent/session/web row clicks). */
  rightHit: Map<number, number>;
  /** column where the right pane starts (clicks left of it = tree). */
  leftW: number;
  /** title-row tab column ranges: [from, to) on row 0. */
  tabHits: Array<{ from: number; to: number; tab: RightPane["kind"] }>;
}

/** Right-pane render: lines out, each tagged with a clickable entry index. */
interface RightLine { text: string; entry?: number }

export function renderRightPane(right: RightPane, agents: CatalogEntry[], width: number, st: ExplorerStyle, ascii = false): RightLine[] {
  const out: RightLine[] = [];
  const w = clampScreenW(width);
  st = safeStyle(st);
  if (!Array.isArray(agents)) agents = [];
  ascii = ascii === true;
  const kind = isObj(right) ? safeGet(right, "kind") : undefined;
  if (kind !== "file" && kind !== "agent" && kind !== "sessions" && kind !== "web") {
    right = { kind: "file", path: "", content: "" };
  }
  const curGlyph = ascii ? ">" : "▶";
  const dot = ascii ? "-" : "·";
  const section = t(ascii ? "-- content --" : "── content ──");
  const fetchedHead = t(ascii ? "-- fetched page (text) - click another result to switch --" : "── fetched page (text) · click another result to switch ──");
  if (right.kind === "file") {
    const filePath = cleanStr(safeGet(right, "path"), EXPLORER_PATH_MAX_CHARS);
    const rawContent = safeGet(right, "content");
    const content = typeof rawContent === "string" ? rawContent.slice(0, EXPLORER_BODY_SCAN_MAX_CHARS) : "";
    if (!filePath) {
      out.push({ text: st.muted(t("click a file on the left to preview it")) });
      out.push({ text: st.muted(t("symbol outline {0} {1} agents {2} sessions {2} /web search in the tabs above", dot, agents.length, dot)) });
      return out;
    }
    const lines = content.split("\n");
    const symbols = outlineSymbols(content).slice(0, 40);
    out.push({ text: st.strong(truncateVisible(filePath, w)) });
    out.push({ text: st.muted(t("{0} lines {1} {2} symbols", lines.length, dot, symbols.length)) });
    out.push({ text: "" });
    for (const s of symbols) out.push({ text: st.muted(truncateVisible(`  ${safeCount(safeGet(s, "line"))}: ${cleanStr(safeGet(s, "kind"), 64)} ${cleanStr(safeGet(s, "name"), EXPLORER_NAME_MAX_CHARS)}`, w)) });
    out.push({ text: "" });
    out.push({ text: st.muted(section) });
    for (const l of lines.slice(0, 400)) out.push({ text: truncateVisible(cleanBodyLine(l), w) });
    return out;
  }
  if (right.kind === "agent") {
    const rawCard = safeGet(right, "card");
    if (isObj(rawCard)) {
      const c = {
        role: cleanStr(safeGet(rawCard, "role"), 128),
        category: cleanStr(safeGet(rawCard, "category"), 128),
        description: cleanStr(safeGet(rawCard, "description"), EXPLORER_DESC_MAX_CHARS),
        scope: cleanStr(safeGet(rawCard, "scope"), 128),
      };
      out.push({ text: st.strong(truncateVisible(roleDisplayName(c.role), w)) });
      out.push({ text: st.muted(truncateVisible(`${c.category} ${dot} ${c.scope}`, w)) });
      out.push({ text: "" });
      for (const l of wrap(c.description || t("(no description)"), w - 4)) out.push({ text: `  ${l}` });
      out.push({ text: "" });
      out.push({ text: st.muted(truncateVisible(t("delegate: agent:{0} <task> in the prompt", roleDisplayName(c.role).replace(/ /g, "-")), w)) });
      out.push({ text: st.muted(t("esc/back: back to the catalog")) });
      return out;
    }
    out.push({ text: st.muted(t(ascii ? "agent catalog - click one for its card" : "agent catalog — click one for its card")) });
    out.push({ text: "" });
    agents.slice(0, 300).forEach((a, i) => {
      if (!isObj(a)) return;
      const role = cleanStr(safeGet(a, "role"), 128);
      const category = cleanStr(safeGet(a, "category"), 128);
      const description = cleanStr(safeGet(a, "description"), EXPLORER_DESC_MAX_CHARS);
      out.push({ text: truncateVisible(`${st.strong(roleDisplayName(role))}${st.muted(` ${dot} ${category}`)}`, w), entry: i });
      out.push({ text: st.muted(`  ${truncateVisible(description || "(no description)", w - 4)}`), entry: i });
    });
    return out;
  }
  if (right.kind === "sessions") {
    out.push({ text: st.muted(t(ascii ? "sessions - click to switch (restart ra to reopen)" : "sessions — click to switch (restart ra to reopen)")) });
    out.push({ text: "" });
    const list = Array.isArray(safeGet(right, "list")) ? (safeGet(right, "list") as unknown[]) : [];
    list.slice(0, 100).forEach((s, i) => {
      if (!isObj(s)) return;
      const mark = safeGet(s, "current") === true ? st.accent(curGlyph) : "  ";
      out.push({ text: `${mark}${st.strong(truncateVisible(cleanStr(safeGet(s, "id"), EXPLORER_NAME_MAX_CHARS), w - 20))}`, entry: i });
      out.push({ text: st.muted(`  ${truncateVisible(cleanStr(safeGet(s, "cwd"), EXPLORER_PATH_MAX_CHARS), w - 6)} ${dot} ${safeCount(safeGet(s, "messages"))} ${t("msg")}`), entry: i });
    });
    if (!list.length) out.push({ text: st.muted(t("  (no saved sessions)")) });
    return out;
  }
  // web
  const query = cleanStr(safeGet(right, "query"), EXPLORER_NAME_MAX_CHARS);
  out.push({ text: st.muted(query ? t("web: {0}", truncateVisible(query, w - 6)) : t("type /web <query> in the prompt to search")) });
  out.push({ text: "" });
  if (safeGet(right, "fetching") === true) { out.push({ text: st.muted(t(ascii ? "fetching..." : "fetching…")) }); return out; }
  const fetched = safeGet(right, "fetched");
  if (typeof fetched === "string") {
    out.push({ text: st.muted(fetchedHead) });
    for (const l of fetched.slice(0, EXPLORER_BODY_SCAN_MAX_CHARS).split("\n").slice(0, 400)) out.push({ text: truncateVisible(cleanBodyLine(l), w) });
    return out;
  }
  const results = Array.isArray(safeGet(right, "results")) ? (safeGet(right, "results") as unknown[]) : [];
  results.slice(0, 50).forEach((r, i) => {
    if (!isObj(r)) return;
    const title = cleanStr(safeGet(r, "title"), EXPLORER_TITLE_MAX_CHARS);
    const url = cleanStr(safeGet(r, "url"), EXPLORER_URL_MAX_CHARS);
    const snippet = cleanStr(safeGet(r, "snippet"), EXPLORER_SNIPPET_MAX_CHARS);
    out.push({ text: st.strong(truncateVisible(title || url, w)), entry: i });
    out.push({ text: st.muted(`  ${truncateVisible(url, w - 2)}`), entry: i });
    out.push({ text: st.muted(`  ${truncateVisible(snippet, w - 4)}`), entry: i });
    out.push({ text: "" });
  });
  if (!results.length && query) out.push({ text: st.muted(t("  (no results)")) });
  return out;
}

export function renderExplorer(opts: {
  screenW: number;
  screenH: number;
  root: TreeNode;
  expanded: Set<string>;
  selectedPath?: string;
  right: RightPane;
  agents: CatalogEntry[];
  ascii: boolean;
  style: ExplorerStyle;
}): ExplorerFrame {
  if (!isObj(opts)) opts = {} as typeof opts;
  const W = clampScreenW(safeGet(opts, "screenW") as number), H = clampScreenH(safeGet(opts, "screenH") as number);
  const st = safeStyle(safeGet(opts, "style"));
  const ascii = safeGet(opts, "ascii") === true;
  const expanded = safeGet(opts, "expanded") as Set<string>;
  const rawSelected = safeGet(opts, "selectedPath");
  const selectedPath = typeof rawSelected === "string" ? cleanStr(rawSelected, EXPLORER_PATH_MAX_CHARS) : undefined;
  const right = safeGet(opts, "right") as RightPane;
  const agents = (Array.isArray(safeGet(opts, "agents")) ? safeGet(opts, "agents") : []) as CatalogEntry[];
  const leftHit = new Map<number, string>();
  const rightHit = new Map<number, number>();
  const lines: string[] = [];
  const g = ascii
    ? { expanded: "- ", collapsed: "+ ", file: "  ", sel: ">", div: "|", cur: ">" }
    : { expanded: "▾ ", collapsed: "▸ ", file: "  ", sel: "▌", div: "│", cur: "▶" };

  const leftW = Math.max(24, Math.min(38, Math.floor(W / 3)));
  const bodyH = H - 1; // title row + body

  // ---------- title row with clickable tabs ----------
  const tabHits: ExplorerFrame["tabHits"] = [];
  const activeTab = EXPLORER_TABS.find((t) => t.id === (isObj(right) ? safeGet(right, "kind") : undefined));
  let title = st.strong(` explorer `);
  const tabStartCol = leftW + 2;
  title += " ".repeat(Math.max(0, tabStartCol - visibleWidth(title)));
  let col = tabStartCol;
  for (const t of EXPLORER_TABS) {
    const label = ` ${t.label} `;
    const s = t.id === activeTab?.id ? st.bar(label) : st.muted(label);
    tabHits.push({ from: col, to: col + visibleWidth(label), tab: t.id });
    title += s;
    col += visibleWidth(label);
  }
  title += st.muted(t(ascii ? "  q close - tab switch" : "  q close · tab switch"));
  lines.push(fit(W, title));

  // ---------- body rows ----------
  const rows = flattenTree(safeGet(opts, "root") as TreeNode, expanded);
  // ponytail: single scroll window — tree scroll centers on the selected row
  // instead of an independent left scrollbar. Fine for ≤2000-entry trees.
  const selIdx = selectedPath ? rows.findIndex((r) => r.path === selectedPath) : -1;
  const leftScroll = selIdx >= 0 ? Math.max(0, Math.min(selIdx - (bodyH >> 1), rows.length - bodyH)) : 0;
  const visibleRows = rows.slice(leftScroll, leftScroll + bodyH);
  const rightLines = renderRightPane(right, agents, W - leftW - 3, st, ascii);

  for (let y = 0; y < bodyH; y++) {
    const row = visibleRows[y];
    let left = "";
    if (row) {
      const glyph = row.dir ? (safeHas(expanded, row.path) ? g.expanded : g.collapsed) : g.file;
      const marker = row.path === selectedPath ? st.accent(g.sel) : " ";
      const name = row.dir ? st.strong(row.name) : row.name;
      left = `${marker}${"  ".repeat(row.depth)}${glyph}${name}`;
      leftHit.set(y + 1, row.path);
    }
    const rl = rightLines[y];
    if (rl && rl.entry !== undefined) rightHit.set(y + 1, rl.entry);
    const pad = " ".repeat(Math.max(0, leftW - visibleWidth(left)));
    lines.push(fit(W, `${left}${pad}${st.accent(g.div)} ${rl ? rl.text : ""}`));
  }
  return { lines, leftHit, rightHit, leftW, tabHits };
}

/** Naive word wrap for card descriptions. */
function wrap(text: string, rawWidth: number): string[] {
  if (typeof text !== "string") text = "";
  const width = !Number.isFinite(rawWidth) ? 80 : Math.min(512, Math.max(10, Math.floor(rawWidth)));
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let cur = "";
    for (const rawWord of para.split(/\s+/)) {
      let word = rawWord;
      if (!word) continue;
      while (word.length > width) {
        if (cur) { out.push(cur); cur = ""; }
        out.push(word.slice(0, width));
        word = word.slice(width);
        if (out.length >= 200) return [...out.slice(0, 200), "…"];
      }
      if ((cur + " " + word).trim().length > width) { if (cur) out.push(cur); cur = word; }
      else cur = cur ? `${cur} ${word}` : word;
    }
    out.push(cur);
    if (out.length >= 200) return [...out.slice(0, 200), "…"];
  }
  return out.length ? out : [""];
}

/** Parse toolWebSearch output back into clickable results (pure). */
export function parseWebResults(raw: string): WebResult[] {
  const out: WebResult[] = [];
  if (typeof raw !== "string") return out;
  const lines = raw.slice(0, EXPLORER_BODY_SCAN_MAX_CHARS).split("\n").slice(0, 10_000);
  for (let i = 0; i < lines.length && out.length < 200; i++) {
    const m = /^(\d+)\.\s+(.*)$/.exec(lines[i]!.trim());
    if (!m) continue;
    const url = lines[i + 1]?.trimStart().startsWith("http") ? lines[i + 1]!.trim() : "";
    const snippet = lines[i + 2] && !/^\d+\./.test(lines[i + 2]!.trim()) ? lines[i + 2]!.trim() : "";
    out.push({
      title: cleanStr(m[2]!, EXPLORER_TITLE_MAX_CHARS),
      url: cleanStr(url, EXPLORER_URL_MAX_CHARS),
      snippet: cleanStr(snippet, EXPLORER_SNIPPET_MAX_CHARS),
    });
  }
  return out;
}
