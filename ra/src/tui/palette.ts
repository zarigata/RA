// tui/palette.ts — the unified "/ everything" palette (pure, testable).
// One searchable space: commands, custom commands, agents, project files,
// sessions, models, and themes. Every item carries an action the app executes.

import { fuzzyFilter, type FuzzyItem } from "./fuzzy.ts";
import { roleDisplayName, type UserThemeProblem } from "../../../anubis/src/ui.ts";
import { scrubEndpointText } from "../../../anubis/src/endpoint-errors.ts";
import { BRAND } from "../brand.ts";
import { clampTuiCap } from "./read-bounds.ts";
import { scanDirBounded } from "../server/bounded-dir.ts";

export type PaletteAction =
  | { type: "command"; command: string }
  | { type: "skill"; name: string }
  | { type: "skills" }
  | { type: "skills-new" }
  | { type: "skills-import" }
  | { type: "skills-paste" }
  | { type: "promptup" }
  | { type: "insert"; text: string }
  | { type: "theme"; theme: string }
  | { type: "theme-problem"; file: string; reason: string }
  | { type: "model"; slot: "big" | "small"; model: string }
  | { type: "session"; id: string }
  | { type: "exit" };

export interface PaletteEntry {
  label: string;
  category: "command" | "custom" | "agent" | "skill" | "file" | "session" | "model" | "theme";
  detail?: string;
  action: PaletteAction;
}

export interface PaletteRow {
  entry: PaletteEntry;
  indices: number[];
}

export const THEME_PROBLEM_ENTRY_CAP = 8;

/* W1-m render bounds (PROVISIONAL): hostile sources rendered whole
 * (paletteItems 1,400,555 chars; searchPalette limit Infinity/1e6
 * returned all 5,000 rows). Label 512 / detail 2,048 / rows 1,000
 * per source / search limit 400 mirror prior slices; action payloads
 * (command/id/model/theme/skill) stay intact, normal output identical. */
export const PALETTE_LABEL_MAX_CHARS = 512;
export const PALETTE_DETAIL_MAX_CHARS = 2_048;
export const PALETTE_SOURCE_ROWS_MAX = 1_000;
export const PALETTE_SEARCH_LIMIT_MAX = 400;
function boundPalette(text: unknown, cap: number, label: string): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  return s.length <= cap ? s : `${s.slice(0, cap)}… [${label} truncated in palette render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
const boundLabel = (t: unknown) => boundPalette(t, PALETTE_LABEL_MAX_CHARS, "label");
const boundDetail = (t: unknown) => t === undefined ? undefined : boundPalette(t, PALETTE_DETAIL_MAX_CHARS, "detail");

/**
 * Refused user theme files as palette rows (W1-m residual). Doctor
 * named them; the picker — where the user actually looks for their
 * theme — silently omitted them. One informational row per refused
 * file (capped, honest +N summary row), scrubbed like doctor (a file
 * or extra field can be named like a credential), activating a row
 * explains instead of switching. No problems = no rows, so the
 * no-user-themes palette is byte-identical.
 */
export function themeProblemEntries(problems: UserThemeProblem[]): PaletteEntry[] {
  const list = Array.isArray(problems) ? problems : [];
  const entries: PaletteEntry[] = list.slice(0, THEME_PROBLEM_ENTRY_CAP).map((p) => {
    const file = scrubEndpointText(String(p?.file ?? "(unnamed file)"), 80) || "(unnamed file)";
    const reason = scrubEndpointText(String(p?.reason ?? "refused"), 160) || "refused";
    return {
      label: `theme-refused:${file}`,
      category: "theme" as const,
      detail: `refused — ${reason} · fix in ~/.ra/themes (ra doctor)`,
      action: { type: "theme-problem" as const, file, reason },
    };
  });
  const more = list.length - entries.length;
  if (more > 0) {
    entries.push({
      label: `theme-refused:+${more} more`,
      category: "theme",
      detail: `${more} more refused theme file(s) not shown (cap ${THEME_PROBLEM_ENTRY_CAP}) — run ra doctor`,
      action: { type: "theme-problem", file: `+${more} more`, reason: "run ra doctor for the full list" },
    });
  }
  return entries;
}

/** Build the item list in source-priority order (commands first). */
export function paletteItems(sources: {
  commands: Array<{ label: string; detail?: string; command: string }>;
  agents: Array<{ name: string; model?: string }>;
  files: string[];
  sessions: Array<{ id: string; detail?: string }>;
  models: string[];
  themes: Array<{ id: string; name: string }>;
  /** P9 native skills (bundled/user/project); optional for older callers. */
  skills?: Array<{ name: string; detail?: string }>;
}): PaletteEntry[] {
  const items: PaletteEntry[] = [];
  for (const c of (sources.commands ?? []).slice(0, PALETTE_SOURCE_ROWS_MAX)) {
    items.push({ label: boundLabel(c.label), category: "command", detail: boundDetail(c.detail), action: { type: "command", command: c.command } });
  }
  for (const a of (sources.agents ?? []).slice(0, PALETTE_SOURCE_ROWS_MAX)) {
    // Plain functional label by default; the inserted agent:<name>
    // resolves back to the persisted role key at parse time.
    const display = roleDisplayName(a.name).replace(/ /g, "-");
    items.push({
      label: boundLabel(`agent:${display}`),
      category: "agent",
      detail: boundDetail(a.model ? `delegate a task to ${roleDisplayName(a.name)} (${a.model})` : `delegate a task to ${roleDisplayName(a.name)}`),
      action: { type: "insert", text: `agent:${display} ` },
    });
  }
  for (const f of (sources.files ?? []).slice(0, PALETTE_SOURCE_ROWS_MAX)) {
    items.push({ label: boundLabel(f), category: "file", detail: "insert file reference", action: { type: "insert", text: `@${f} ` } });
  }
  for (const s of (sources.sessions ?? []).slice(0, PALETTE_SOURCE_ROWS_MAX)) {
    items.push({ label: boundLabel(`session:${s.id}`), category: "session", detail: boundDetail(s.detail ?? "switch session"), action: { type: "session", id: s.id } });
  }
  for (const m of (sources.models ?? []).slice(0, PALETTE_SOURCE_ROWS_MAX)) {
    const slot = /glm|gpt-oss|flash|5\.2|kimi|deepseek|gemma|minimax|nemotron|qwen/i.test(m) && /small/i.test(m) ? "small" : undefined;
    items.push({ label: boundLabel(`model:${m}`), category: "model", detail: "use as implementation model (big)", action: { type: "model", slot: (slot as "big" | "small" | undefined) ?? "big", model: m } });
    items.push({ label: boundLabel(`model-small:${m}`), category: "model", detail: "use as planning model (small)", action: { type: "model", slot: "small", model: m } });
  }
  for (const t of (sources.themes ?? []).slice(0, PALETTE_SOURCE_ROWS_MAX)) {
    items.push({ label: boundLabel(`theme:${t.id}`), category: "theme", detail: boundDetail(t.name), action: { type: "theme", theme: t.id } });
  }
  for (const sk of (sources.skills ?? []).slice(0, PALETTE_SOURCE_ROWS_MAX)) {
    items.push({ label: boundLabel(`skill:${sk.name}`), category: "skill", detail: boundDetail(sk.detail ?? `inject /${sk.name}`), action: { type: "skill", name: sk.name } });
  }
  items.push(...nativeCommandEntries());
  items.push({ label: "/exit", category: "command", detail: `quit ${BRAND.proseName}`, action: { type: "exit" } });
  return items;
}

/**
 * Filter entries. When the query starts with "/", it is stripped so commands
 * match naturally ("/the" finds theme:…). Otherwise everything is searched.
 * Empty queries keep source order grouped by category.
 */
export function searchPalette(query: string, entries: PaletteEntry[], limitArg = 40): PaletteRow[] {
  const limit = clampTuiCap(limitArg, 40, PALETTE_SEARCH_LIMIT_MAX);
  const q = (typeof query === "string" ? query : "").startsWith("/") ? query.slice(1) : query;
  if (!q.trim()) {
    const categoryOrder = ["command", "custom", "agent", "skill", "file", "session", "model", "theme"] as const;
    const rows: PaletteRow[] = [];
    for (const cat of categoryOrder) {
      for (const e of entries) if (e.category === cat && rows.length < limit) rows.push({ entry: e, indices: [] });
    }
    return rows;
  }
  const items: FuzzyItem<PaletteEntry>[] = entries.map((e) => ({
    text: e.label,
    value: e,
    category: e.category,
    detail: e.detail,
  }));
  const hits = fuzzyFilter(q.trim(), items, limit);
  return hits.map((h) => ({ entry: h.item.value, indices: h.indices }));
}

const GROUP_LABEL: Record<PaletteEntry["category"], string> = {
  command: "Commands",
  custom: "Custom commands",
  agent: "Agents",
  skill: "Skills",
  file: "Project files",
  session: "Sessions",
  model: "Models",
  theme: "Themes",
};

/** Insert a dim group header row whenever the category changes (pure). */
export function groupRows(rows: PaletteRow[]): Array<{ kind: "header"; label: string } | { kind: "row"; row: PaletteRow }> {
  const out: Array<{ kind: "header"; label: string } | { kind: "row"; row: PaletteRow }> = [];
  let last = "";
  for (const row of rows) {
    if (row.entry.category !== last) {
      last = row.entry.category;
      out.push({ kind: "header", label: GROUP_LABEL[last] });
    }
    out.push({ kind: "row", row });
  }
  return out;
}

/** List project files for the palette: git ls-files when inside a repo, else a shallow walk. */
export const PALETTE_FILES_LIMIT_MAX = 4_000;
export const PALETTE_WALK_SCAN_MAX = 20_000;

export async function collectProjectFiles(cwd: string, limitArg = 400): Promise<string[]> {
  // W1-m residual: NaN limit made the walk's out.length >= limit
  // always false (unbounded depth-2 walk); hidden entries never
  // counted either. Clamp PROVISIONAL, count every scanned entry.
  const limit = clampTuiCap(limitArg, 400, PALETTE_FILES_LIMIT_MAX);
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const run = promisify(execFile);
  try {
    const { stdout } = await run("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd, timeout: 4000, maxBuffer: 4_000_000 });
    const files = stdout.split("\n").filter(Boolean).filter((f) => !/\.(png|jpg|jpeg|gif|ico|woff2?|ttf|lock)$|(^|\/)package-lock\./i.test(f));
    if (files.length) return files.slice(0, limit);
  } catch { /* not a git repo */ }
  // Shallow walk (depth 2) as a fallback so the palette still has files.
  const path = await import("node:path");
  const { statSync } = await import("node:fs");
  const out: string[] = [];
  let scanned = 0;
  const walk = (dir: string, depth: number) => {
    if (out.length >= limit || scanned >= PALETTE_WALK_SCAN_MAX || depth > 2) return;
    // Bounded streaming scan: a huge dir never materialises whole;
    // the global scan cap stops the walk mid-directory.
    try {
      scanDirBounded(dir, PALETTE_WALK_SCAN_MAX - scanned, (e) => {
        if (++scanned > PALETTE_WALK_SCAN_MAX) return false;
        if (e.startsWith(".") || e === "node_modules") return;
        const p = path.join(dir, e);
        let st: import("node:fs").Stats;
        try { st = statSync(p); } catch { return; }
        if (st.isDirectory()) walk(p, depth + 1);
        else out.push(path.relative(cwd, p));
        if (out.length >= limit) return false;
      });
    } catch { return; }
  };
  walk(cwd, 0);
  return out;
}

/** P9 native surfaces in the palette: /skills browser + /promptup rewrite. */
export function nativeCommandEntries(): PaletteEntry[] {
  return [
    { label: "/skills", category: "command", detail: "browse bundled/user/project skills — pick one to inject", action: { type: "skills" } },
    { label: "/skills new", category: "command", detail: "make your own skill — plain words, then your editor, then a preview", action: { type: "skills-new" } },
    { label: "/skills import", category: "command", detail: "add a skill from a link — checked first, plain-words preview, you decide", action: { type: "skills-import" } },
    { label: "/skills paste", category: "command", detail: "add a skill by pasting its text — checked first, plain-words preview, you decide", action: { type: "skills-paste" } },
    { label: "/promptup", category: "command", detail: "improve the current draft — before/after, you accept or keep", action: { type: "promptup" } },
  ];
}

/** One palette row per skill; selecting injects /<name> into the editor. */
export function skillPaletteEntries(skills: Array<{ name: string; detail?: string }>): PaletteEntry[] {
  return (Array.isArray(skills) ? skills : []).slice(0, PALETTE_SOURCE_ROWS_MAX).map((sk) => ({
    label: boundLabel(`skill:${sk.name}`),
    category: "skill" as const,
    detail: boundDetail(sk.detail ?? `inject /${sk.name}`),
    action: { type: "skill" as const, name: sk.name },
  }));
}

/** Palette session rows from metadata summaries (newest first, capped). */
export function sessionPaletteEntries(
  summaries: ReadonlyArray<{ id: string; cwd: string }>,
  limit = 20,
): PaletteEntry[] {
  return (Array.isArray(summaries) ? summaries : []).slice(0, clampTuiCap(limit, 20, 100)).map((s) => ({
    label: boundLabel(`session:${s.id}`),
    category: "session" as const,
    detail: boundDetail(s.cwd),
    action: { type: "session" as const, id: s.id },
  }));
}
