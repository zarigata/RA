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

/* W1-m entry bounds (PROVISIONAL, loop 2316Z): render bounds above
 * capped label/detail/rows, but entry delegates still leaked — null/
 * junk sources or elements and throwing getters raw-threw (one junk
 * row masked the whole palette), junk fields coerced to
 * "[object Object]", label/detail/insert text echoed ANSI/OSC/
 * control verbatim (OSC-8 link, CSI clear), and searchPalette/
 * groupRows scanned/mapped unbounded entry lists (200k rows; empty
 * query rescanned per category). Now: every source/element/field is
 * read through safe accessors (junk rows skipped, never coerced),
 * display text has escape/control sequences stripped (tab survives;
 * command text keeps tab/newline), search/group scans cap at
 * PALETTE_ENTRIES_SCAN_MAX (paletteItems itself emits <= 8,006, so
 * legitimate palettes are untouched), oversized queries match
 * nothing. Action identity payloads (session/model/theme/skill ids)
 * stay intact per the render-bounds pin; only their labels strip.
 * Valid sources/entries render byte-identical. */
export const PALETTE_ENTRIES_SCAN_MAX = 8_192;
export const PALETTE_QUERY_MAX_CHARS = 512;
const PALETTE_CATEGORIES = new Set(["command", "custom", "agent", "skill", "file", "session", "model", "theme"]);
function safeGet(obj: unknown, key: string): unknown {
  try { return (obj as Record<string, unknown> | null)?.[key]; } catch { return undefined; }
}
function safeList(v: unknown, cap: number): unknown[] {
  if (!Array.isArray(v)) return [];
  let len = 0;
  try { len = v.length; } catch { return []; }
  const out: unknown[] = [];
  for (let i = 0; i < Math.min(len, cap); i++) {
    try { out.push(v[i]); } catch { /* throwing element getter: skip row */ }
  }
  return out;
}
const palStr = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
function stripPalControls(s: string, keepNewline = false): string {
  return s
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-Z\\-_]/g, "")
    .replace(keepNewline ? /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g : /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/g, " ");
}
const PAL_CONTROL_RE = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/;
function boundPalette(text: unknown, cap: number, label: string): string {
  const s = typeof text === "string" ? text : "";
  if (s.length <= cap) return PAL_CONTROL_RE.test(s) ? stripPalControls(s) : s;
  // Strip only a bounded head; the note still names the true length.
  const head = stripPalControls(s.slice(0, cap + 1_024)).slice(0, cap);
  return `${head}… [${label} truncated in palette render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
const boundLabel = (t: unknown) => boundPalette(t, PALETTE_LABEL_MAX_CHARS, "label");
const boundDetail = (t: unknown) => typeof t === "string" ? boundPalette(t, PALETTE_DETAIL_MAX_CHARS, "detail") : undefined;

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
  let total = 0;
  try { total = Array.isArray(problems) ? problems.length : 0; } catch { total = 0; }
  const scrub = (v: unknown, cap: number, fallback: string): string => {
    const s = palStr(v);
    if (!s) return fallback;
    try { return stripPalControls(scrubEndpointText(stripPalControls(s), cap)) || fallback; }
    catch { return fallback; }
  };
  const entries: PaletteEntry[] = safeList(problems, THEME_PROBLEM_ENTRY_CAP).map((p) => {
    const file = scrub(safeGet(p, "file"), 80, "(unnamed file)");
    const reason = scrub(safeGet(p, "reason"), 160, "refused");
    return {
      label: `theme-refused:${file}`,
      category: "theme" as const,
      detail: `refused — ${reason} · fix in ~/.ra/themes (ra doctor)`,
      action: { type: "theme-problem" as const, file, reason },
    };
  });
  const more = total - entries.length;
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
  const src = (key: string) => safeList(safeGet(sources, key), PALETTE_SOURCE_ROWS_MAX);
  for (const c of src("commands")) {
    const label = palStr(safeGet(c, "label")), command = palStr(safeGet(c, "command"));
    if (label === undefined || command === undefined) continue;
    items.push({ label: boundLabel(label), category: "command", detail: boundDetail(safeGet(c, "detail")), action: { type: "command", command: stripPalControls(command, true) } });
  }
  for (const a of src("agents")) {
    const name = palStr(safeGet(a, "name"));
    if (name === undefined) continue;
    const model = palStr(safeGet(a, "model"));
    // Plain functional label by default; the inserted agent:<name>
    // resolves back to the persisted role key at parse time.
    let roleName = "";
    try { roleName = roleDisplayName(stripPalControls(name)); } catch { continue; }
    if (typeof roleName !== "string") continue;
    const display = roleName.replace(/ /g, "-");
    items.push({
      label: boundLabel(`agent:${display}`),
      category: "agent",
      detail: boundDetail(model ? `delegate a task to ${roleName} (${model})` : `delegate a task to ${roleName}`),
      action: { type: "insert", text: `agent:${display} ` },
    });
  }
  for (const f of src("files")) {
    if (typeof f !== "string") continue;
    items.push({ label: boundLabel(f), category: "file", detail: "insert file reference", action: { type: "insert", text: `@${stripPalControls(f)} ` } });
  }
  for (const s of src("sessions")) {
    const id = palStr(safeGet(s, "id"));
    if (id === undefined) continue;
    const detail = palStr(safeGet(s, "detail"));
    items.push({ label: boundLabel(`session:${id}`), category: "session", detail: boundDetail(detail ?? "switch session"), action: { type: "session", id } });
  }
  for (const m of src("models")) {
    if (typeof m !== "string") continue;
    const slot = m.length <= PALETTE_LABEL_MAX_CHARS && /glm|gpt-oss|flash|5\.2|kimi|deepseek|gemma|minimax|nemotron|qwen/i.test(m) && /small/i.test(m) ? "small" : undefined;
    items.push({ label: boundLabel(`model:${m}`), category: "model", detail: "use as implementation model (big)", action: { type: "model", slot: (slot as "big" | "small" | undefined) ?? "big", model: m } });
    items.push({ label: boundLabel(`model-small:${m}`), category: "model", detail: "use as planning model (small)", action: { type: "model", slot: "small", model: m } });
  }
  for (const t of src("themes")) {
    const id = palStr(safeGet(t, "id"));
    if (id === undefined) continue;
    items.push({ label: boundLabel(`theme:${id}`), category: "theme", detail: boundDetail(safeGet(t, "name")), action: { type: "theme", theme: id } });
  }
  for (const sk of src("skills")) {
    const name = palStr(safeGet(sk, "name"));
    if (name === undefined) continue;
    const detail = palStr(safeGet(sk, "detail"));
    items.push({ label: boundLabel(`skill:${name}`), category: "skill", detail: boundDetail(detail ?? `inject /${name}`), action: { type: "skill", name } });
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
/** Validate/sanitise one entry; valid entries keep identity. */
function safeEntry(e: unknown): PaletteEntry | undefined {
  const label = palStr(safeGet(e, "label"));
  const category = safeGet(e, "category");
  const action = safeGet(e, "action");
  if (label === undefined || typeof category !== "string" || !PALETTE_CATEGORIES.has(category)) return undefined;
  if (!action || typeof action !== "object" || typeof safeGet(action, "type") !== "string") return undefined;
  const detail = safeGet(e, "detail");
  const cleanLabel = boundLabel(label);
  const cleanDetail = boundDetail(detail);
  if (cleanLabel === label && cleanDetail === detail) return e as PaletteEntry;
  return { ...(e as PaletteEntry), label: cleanLabel, detail: cleanDetail };
}

export function searchPalette(query: string, entries: PaletteEntry[], limitArg = 40): PaletteRow[] {
  const limit = clampTuiCap(limitArg, 40, PALETTE_SEARCH_LIMIT_MAX);
  const raw = typeof query === "string" ? query : "";
  const q = raw.startsWith("/") ? raw.slice(1) : raw;
  if (q.length > 4_096) return [];
  const trimmed = q.trim();
  if (trimmed.length > PALETTE_QUERY_MAX_CHARS) return [];
  const scanned: PaletteEntry[] = [];
  for (const e of safeList(entries, PALETTE_ENTRIES_SCAN_MAX)) {
    const clean = safeEntry(e);
    if (clean) scanned.push(clean);
  }
  if (!trimmed) {
    const categoryOrder = ["command", "custom", "agent", "skill", "file", "session", "model", "theme"] as const;
    const buckets = new Map<string, PaletteEntry[]>(categoryOrder.map((c) => [c, []]));
    for (const e of scanned) buckets.get(e.category)!.push(e);
    const rows: PaletteRow[] = [];
    for (const cat of categoryOrder) {
      for (const e of buckets.get(cat)!) {
        if (rows.length >= limit) return rows;
        rows.push({ entry: e, indices: [] });
      }
    }
    return rows;
  }
  const items: FuzzyItem<PaletteEntry>[] = scanned.map((e) => ({
    text: e.label,
    value: e,
    category: e.category,
    detail: e.detail,
  }));
  const hits = fuzzyFilter(trimmed, items, limit);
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
  for (const row of safeList(rows, PALETTE_ENTRIES_SCAN_MAX)) {
    const entry = safeEntry(safeGet(row, "entry"));
    if (!entry) continue;
    const cleanRow = entry === safeGet(row, "entry") ? (row as PaletteRow) : { ...(row as PaletteRow), entry };
    if (entry.category !== last) {
      last = entry.category;
      out.push({ kind: "header", label: GROUP_LABEL[last as PaletteEntry["category"]] });
    }
    out.push({ kind: "row", row: cleanRow });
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
  if (typeof cwd !== "string" || !cwd || cwd.length > 4_096) return [];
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
  const out: PaletteEntry[] = [];
  for (const sk of safeList(skills, PALETTE_SOURCE_ROWS_MAX)) {
    const name = palStr(safeGet(sk, "name"));
    if (name === undefined) continue;
    const detail = palStr(safeGet(sk, "detail"));
    out.push({
      label: boundLabel(`skill:${name}`),
      category: "skill" as const,
      detail: boundDetail(detail ?? `inject /${name}`),
      action: { type: "skill" as const, name },
    });
  }
  return out;
}

/** Palette session rows from metadata summaries (newest first, capped). */
export function sessionPaletteEntries(
  summaries: ReadonlyArray<{ id: string; cwd: string }>,
  limit = 20,
): PaletteEntry[] {
  const out: PaletteEntry[] = [];
  for (const s of safeList(summaries, clampTuiCap(limit, 20, 100))) {
    const id = palStr(safeGet(s, "id"));
    if (id === undefined) continue;
    out.push({
      label: boundLabel(`session:${id}`),
      category: "session" as const,
      detail: boundDetail(safeGet(s, "cwd")),
      action: { type: "session" as const, id },
    });
  }
  return out;
}
