// tui/overlays.ts — floating menu, shortcuts modal, and onboarding wizard
// renderers (pure: lines in → lines + hitboxes out).

import { visibleWidth, truncateVisible } from "./markdown.ts";
import { t } from "../i18n.ts";
import { diffLines, diffStats, intoHunks } from "../diff.ts";
import { BRAND } from "../brand.ts";
import { clampScreenW, clampScreenH } from "./read-bounds.ts";

export interface MenuEntry {
  label: string;
  detail?: string;
  /** PaletteAction-style payload consumed by the app */
  run?: Record<string, unknown>;
  /** open a submenu with these entries instead of running */
  submenu?: MenuEntry[];
  separator?: boolean;
}

export interface MenuFrame {
  lines: Array<{ y: number; text: string }>;
  /** screen y → item index (separators excluded) */
  hitbox: Map<number, number>;
}

// W1-m: screen dims/fit width clamped PROVISIONAL (512x256, fit 1024)
// so hostile dims cannot size megabyte frames; normal sizes identical.
const fit = (rawWidth: number, s: string) => {
  const width = !Number.isFinite(rawWidth) ? 0 : Math.min(1024, Math.max(0, Math.floor(rawWidth)));
  const v = visibleWidth(s);
  return v > width ? truncateVisible(s, width) : s + " ".repeat(width - v);
};

export interface MenuStyle {
  accent: (s: string) => string;
  strong: (s: string) => string;
  muted: (s: string) => string;
  bar: (s: string) => string;
  /** Diff colours (PromptUp view); fall back to accent/muted when absent. */
  add?: (s: string) => string;
  remove?: (s: string) => string;
}

/** W1-m entry bounds (PROVISIONAL): menu entries, themes, skills,
 *  previews and form state cross delegate boundaries, so junk must
 *  degrade, never throw, coerce into invented text, or inject
 *  terminal controls into the render. Display strings are
 *  control-stripped and capped (bodies keep tabs/newlines); junk
 *  entries are skipped or blanked with click indexes preserved;
 *  scans are capped before wrapping. Normal inputs render
 *  byte-identical. */
export const OVERLAY_LABEL_MAX_CHARS = 512;
export const OVERLAY_DETAIL_MAX_CHARS = 2_048;
export const OVERLAY_DESC_MAX_CHARS = 16_384;
export const OVERLAY_BODY_SCAN_MAX_CHARS = 1_000_000;
export const OVERLAY_ROWS_SCAN_MAX = 1_024;

function cleanStr(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  return v.slice(0, max).replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
}
/** Body text: tabs/newlines survive, other controls do not. */
function cleanBody(v: unknown): string {
  if (typeof v !== "string") return "";
  return v.slice(0, OVERLAY_BODY_SCAN_MAX_CHARS)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, " ");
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
function safeIndex(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : 0;
}
function safeStrList(v: unknown, cap: number, max: number): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v.slice(0, cap)) if (typeof item === "string") out.push(cleanStr(item, max));
  return out;
}
/** Style fns are caller code: junk/throwing/huge results degrade to
 *  the plain text instead of crashing or flooding the frame. */
function safeStyle(st: unknown): MenuStyle {
  const wrapFn = (key: string) => (s: string): string => {
    try {
      const fn = safeGet(st, key);
      if (typeof fn !== "function") return s;
      const r = (fn as (x: string) => unknown)(s);
      return typeof r === "string" && r.length <= s.length + 1_024 ? r : s;
    } catch { return s; }
  };
  const out: MenuStyle = { accent: wrapFn("accent"), strong: wrapFn("strong"), muted: wrapFn("muted"), bar: wrapFn("bar") };
  if (typeof safeGet(st, "add") === "function") out.add = wrapFn("add");
  if (typeof safeGet(st, "remove") === "function") out.remove = wrapFn("remove");
  return out;
}
function safeSkill(v: unknown): { name: string; description: string; whenToUse?: string; source: string; trustLines?: string[] } {
  if (!isObj(v)) return { name: "", description: "", source: "" };
  const when = safeGet(v, "whenToUse");
  return {
    name: cleanStr(safeGet(v, "name"), OVERLAY_LABEL_MAX_CHARS),
    description: cleanStr(safeGet(v, "description"), OVERLAY_DESC_MAX_CHARS),
    ...(typeof when === "string" ? { whenToUse: cleanStr(when, OVERLAY_DESC_MAX_CHARS) } : {}),
    source: cleanStr(safeGet(v, "source"), 128),
    trustLines: safeStrList(safeGet(v, "trustLines"), 16, OVERLAY_DETAIL_MAX_CHARS),
  };
}

/**
 * Render a floating menu box anchored at (x, y), clamped to the screen.
 * Returns overlay lines (absolute y) plus the click hitbox.
 */
export function renderMenuOverlay(opts: {
  base: string[];
  screenW: number;
  screenH: number;
  x: number;
  y: number;
  title: string;
  entries: MenuEntry[];
  selected: number;
  style: MenuStyle;
}): MenuFrame {
  if (!isObj(opts)) opts = {} as typeof opts;
  const style = safeStyle(safeGet(opts, "style"));
  const title = cleanStr(safeGet(opts, "title"), OVERLAY_LABEL_MAX_CHARS);
  const selectedIdx = safeIndex(safeGet(opts, "selected"));
  const rawBase = safeGet(opts, "base");
  const base = Array.isArray(rawBase)
    ? rawBase.slice(0, OVERLAY_ROWS_SCAN_MAX).map((l) => (typeof l === "string" ? l.slice(0, OVERLAY_BODY_SCAN_MAX_CHARS) : ""))
    : [];
  const ox = safeIndex(safeGet(opts, "x")), oy = safeIndex(safeGet(opts, "y"));
  const W = clampScreenW(safeGet(opts, "screenW") as number), H = clampScreenH(safeGet(opts, "screenH") as number);
  const rawEntries = safeGet(opts, "entries");
  const entries: MenuEntry[] = (Array.isArray(rawEntries) ? rawEntries.slice(0, 256) : []).map((e) =>
    isObj(e)
      ? { label: cleanStr(safeGet(e, "label"), OVERLAY_LABEL_MAX_CHARS),
          ...(typeof safeGet(e, "detail") === "string" ? { detail: cleanStr(safeGet(e, "detail"), OVERLAY_DETAIL_MAX_CHARS) } : {}),
          ...(safeGet(e, "separator") === true ? { separator: true } : {}),
          ...(Array.isArray(safeGet(e, "submenu")) ? { submenu: [] } : {}) }
      : { label: "" });
  const inner = entries.map((e) => (e.separator ? "───" : e.label + (e.submenu ? "  ▸" : "")));
  const maxLabel = Math.max(10, ...inner.map((l) => visibleWidth(l)));
  const boxW = Math.min(W - 2, maxLabel + 12);
  const boxH = Math.min(H - 3, entries.length + 3); // borders + title + rows
  const x0 = Math.max(1, Math.min(ox, W - boxW - 1));
  const y0 = Math.max(2, Math.min(oy, H - boxH - 2));
  const lines: MenuFrame["lines"] = [];
  const hitbox = new Map<number, number>();
  lines.push({ y: y0, text: style.accent(`╭${"─".repeat(Math.max(0, boxW - 2))}╮`) });
  lines.push({ y: y0 + 1, text: style.accent("│") + fit(boxW - 2, style.strong(` ${title} `)) + style.accent("│") });
  let itemIndex = -1;
  for (let i = 0; i < entries.length && i < boxH - 3; i++) {
    const e = entries[i];
    const yy = y0 + 2 + i;
    if (e.separator) {
      lines.push({ y: yy, text: style.accent("│") + style.muted(fit(boxW - 2, ` ${"─".repeat(Math.max(2, boxW - 6))} `)) + style.accent("│") });
      continue;
    }
    itemIndex++;
    const selected = itemIndex === selectedIdx;
    const marker = selected ? style.accent("▌") : " ";
    const label = selected ? style.strong(e.label) : e.label;
    const detail = e.detail ? style.muted(` — ${truncateVisible(e.detail, Math.max(6, boxW - visibleWidth(e.label) - 10))}`) : "";
    lines.push({ y: yy, text: style.accent("│") + fit(boxW - 2, `${marker}${label}${detail}`) + style.accent("│") });
    hitbox.set(yy, itemIndex);
  }
  lines.push({ y: y0 + boxH - 1, text: style.accent(`╰${"─".repeat(Math.max(0, boxW - 2))}╯`) });
  // Paint over the base frame (later y wins).
  const painted = base.slice(0, H);
  for (const l of lines) painted[l.y] = l.text;
  for (let i = 0; i < painted.length; i++) if (!(i in painted)) painted[i] = "";
  return { lines: painted.map((text, y) => ({ y, text: truncateVisible(text, W) })), hitbox };
}

const SHORTCUTS: Array<[string, string]> = [
  ["/", t("search everything — commands, agents, files, models, themes")],
  ["ctrl+p", t("open the palette")],
  ["ctrl+e", t("explorer — walk the workspace, agents, sessions, web with the mouse")],
  ["?", t("this shortcuts panel")],
  ["tab", t("complete the highlighted palette entry")],
  ["esc", t("close overlay · cancel the running task")],
  ["ctrl+c", t("cancel task / clear input")],
  ["ctrl+d", t("quit {0}", BRAND.proseName)],
  ["ctrl+l", t("clear the screen")],
  ["ctrl+u", t("clear the input line")],
  ["↑ ↓ / pgup pgdn", t("scroll history or palette · ↑ in the input recalls previous prompts")],
  ["right-click", t("context menu at the mouse")],
  ["click header", t("logo = main menu · model chips = model menu")],
  ["wheel", t("scroll the conversation")],
  ["agent:<name> <task>", t("delegate directly to one agent")],
  ["@file", t("attach a project file to the prompt")],
  ["!shell", t("run a shell command (standard tools apply)")],
  ["/skills", t("browse native skills — enter injects /<name>, v reads it, e edits it, n makes your own, d removes it")],
  ["/promptup", t("improve the current draft — before/after, you accept or keep")],
];

/** Full-screen shortcuts modal ("?"). */
export function renderShortcutsOverlay(opts: {
  screenW: number;
  screenH: number;
  style: MenuStyle;
  themeName: string;
}): string[] {
  if (!isObj(opts)) opts = {} as typeof opts;
  opts = { screenW: safeGet(opts, "screenW") as number, screenH: safeGet(opts, "screenH") as number,
    style: safeStyle(safeGet(opts, "style")), themeName: cleanStr(safeGet(opts, "themeName"), OVERLAY_LABEL_MAX_CHARS) };
  const W = clampScreenW(opts.screenW), H = clampScreenH(opts.screenH);
  const out: string[] = [];
  out.push(opts.style.bar(fit(W, t("  ?  {0} shortcuts — click or press any key to close  ", BRAND.proseName))));
  out.push("");
  for (const [k, v] of SHORTCUTS) {
    const key = opts.style.bar(` ${k} `);
    const rest = opts.style.muted(` ${v}`);
    out.push(fit(Math.max(10, W - 2), "   " + key + rest));
  }
  out.push("");
  out.push(opts.style.muted(fit(W, t("  theme: {0} — change with /theme or the theme menu", opts.themeName))));
  while (out.length < H - 1) out.push("");
  out.push(opts.style.muted(fit(W, t("  press any key to close  "))));
  return out;
}

export const SHORTCUT_COUNT = SHORTCUTS.length;

export interface OnboardFrame {
  lines: string[];
  themeHit: Map<number, string>;
  actionHit: Map<number, string>;
}

/** First-run wizard: 0 = model setup, 1 = pick a look, 2 = pick a first move. */
export function renderOnboardingOverlay(opts: {
  screenW: number;
  screenH: number;
  style: MenuStyle;
  step: 0 | 1 | 2;
  themes: Array<{ id: string; name: string }>;
  selectedTheme: number;
  version: string;
}): OnboardFrame {
  if (!isObj(opts)) opts = {} as typeof opts;
  const rawThemes = safeGet(opts, "themes");
  const stepRaw = safeGet(opts, "step");
  opts = { screenW: safeGet(opts, "screenW") as number, screenH: safeGet(opts, "screenH") as number,
    style: safeStyle(safeGet(opts, "style")), step: stepRaw === 1 || stepRaw === 2 ? stepRaw : 0,
    themes: (Array.isArray(rawThemes) ? rawThemes.slice(0, 64) : [])
      .filter(isObj).map((tt) => ({ id: cleanStr(safeGet(tt, "id"), 128), name: cleanStr(safeGet(tt, "name"), OVERLAY_LABEL_MAX_CHARS) })),
    selectedTheme: safeIndex(safeGet(opts, "selectedTheme")),
    version: cleanStr(safeGet(opts, "version"), 128) };
  const W = clampScreenW(opts.screenW), H = clampScreenH(opts.screenH);
  const st = opts.style;
  const lines: string[] = [];
  const themeHit = new Map<number, string>();
  const actionHit = new Map<number, string>();
  const boxW = Math.min(W - 4, 72);
  const x0 = Math.max(2, Math.floor((W - boxW) / 2));
  const pad = (s: string) => st.accent("│") + fit(boxW - 2, s) + st.accent("│");

  lines.push("");
  lines.push(fit(W, " ".repeat(x0) + st.accent(`╭${"─".repeat(boxW - 2)}╮`)));
  lines.push(fit(W, " ".repeat(x0) + pad(st.strong(t("  Welcome to {0} ({1})", BRAND.proseName, opts.version)))));
  lines.push(fit(W, " ".repeat(x0) + pad(st.muted(t("  the swiss-army terminal agent — for first-timers and pros")))));

  if (opts.step === 1) {
    lines.push(fit(W, " ".repeat(x0) + pad("")));
    lines.push(fit(W, " ".repeat(x0) + pad(t("  Step 2/3 — pick a look (↑↓ + enter, or click):"))));
    opts.themes.slice(0, 8).forEach((tt, i) => {
      const selected = i === opts.selectedTheme;
      const marker = selected ? st.accent("▌") : " ";
      const label = `${marker}${selected ? st.strong(tt.name) : tt.name}${st.muted(`   · ${tt.id}`)}`;
      lines.push(fit(W, " ".repeat(x0) + pad(`  ${label}`)));
      themeHit.set(lines.length, tt.id);
    });
    lines.push(fit(W, " ".repeat(x0) + pad("")));
    lines.push(fit(W, " ".repeat(x0) + pad(st.muted(t("  enter confirms · you can change it any time with /theme")))));
  } else if (opts.step === 2) {
    lines.push(fit(W, " ".repeat(x0) + pad("")));
    lines.push(fit(W, " ".repeat(x0) + pad(t("  Step 3/3 — what do you want to do first? (click or ↑↓ + enter)"))));
    const actions: Array<[string, string, string]> = [
      [t("Build something"), "/quick ", t("describe an app — {0} plans, codes and verifies it", BRAND.proseName)],
      [t("Get opinions"), "/moa ", t("several agents review a problem and synthesize")],
      [t("Just chat"), "", t("type anything — {0} answers and can use tools", BRAND.proseName)],
    ];
    actions.forEach(([label, prefix, detail], i) => {
      const marker = i === opts.selectedTheme ? st.accent("▌") : " ";
      lines.push(fit(W, " ".repeat(x0) + pad(`  ${marker}${st.strong(label)}${st.muted(` — ${detail}`)}`)));
      actionHit.set(lines.length, prefix);
    });
    lines.push(fit(W, " ".repeat(x0) + pad("")));
    lines.push(fit(W, " ".repeat(x0) + pad(st.muted(t("  ? shows every shortcut · / searches everything")))));
  }
  lines.push(fit(W, " ".repeat(x0) + st.accent(`╰${"─".repeat(boxW - 2)}╯`)));
  while (lines.length < H - 1) lines.push("");
  return { lines, themeHit, actionHit };
}

export type SetupPhase =
  | "idle"
  | "scanning-local"
  | "ask-lan"
  | "scanning-lan"
  | "ask-cloud"
  | "pick"
  | "testing"
  | "saving"
  | "done"
  | "skipped";

export interface SetupFrame {
  lines: string[];
  /** screen y → "small:<model>" | "big:<model>" | "lan:yes" | "lan:no" | "cloud:<id>" */
  hit: Map<number, string>;
}

/**
 * Step 1/3 of the first-run wizard: the live model-setup panel.
 * Pure renderer — state in, lines + hitboxes out; no network, no writes.
 */
export function renderSetupOverlay(opts: {
  screenW: number;
  screenH: number;
  style: MenuStyle;
  phase: SetupPhase;
  /** One line per target/result, already formatted by the caller (live scan log). */
  scanLines?: string[];
  found: Array<{ host: string; port: number; name: string; models: string[]; ms: number }>;
  small?: string;
  big?: string;
  selected: number;
  version: string;
}): SetupFrame {
  if (!isObj(opts)) opts = {} as typeof opts;
  const phases = ["idle","scanning-local","ask-lan","scanning-lan","ask-cloud","pick","testing","saving","done","skipped"];
  const phaseRaw = safeGet(opts, "phase");
  const rawScan = safeGet(opts, "scanLines");
  const smallRaw = safeGet(opts, "small"), bigRaw = safeGet(opts, "big");
  opts = { screenW: safeGet(opts, "screenW") as number, screenH: safeGet(opts, "screenH") as number,
    style: safeStyle(safeGet(opts, "style")),
    phase: (typeof phaseRaw === "string" && phases.includes(phaseRaw) ? phaseRaw : "idle") as SetupPhase,
    scanLines: Array.isArray(rawScan) ? rawScan.slice(-6).filter((l) => typeof l === "string").map((l) => cleanStr(l, OVERLAY_DETAIL_MAX_CHARS)) : [],
    found: [],
    ...(typeof smallRaw === "string" ? { small: cleanStr(smallRaw, OVERLAY_LABEL_MAX_CHARS) } : {}),
    ...(typeof bigRaw === "string" ? { big: cleanStr(bigRaw, OVERLAY_LABEL_MAX_CHARS) } : {}),
    selected: safeIndex(safeGet(opts, "selected")),
    version: cleanStr(safeGet(opts, "version"), 128) };
  const W = clampScreenW(opts.screenW), H = clampScreenH(opts.screenH);
  const st = opts.style;
  const lines: string[] = [];
  const hit = new Map<number, string>();
  const boxW = Math.min(W - 4, 72);
  const x0 = Math.max(2, Math.floor((W - boxW) / 2));
  const pad = (s: string) => st.accent("│") + fit(boxW - 2, s) + st.accent("│");

  lines.push("");
  lines.push(fit(W, " ".repeat(x0) + st.accent(`╭${"─".repeat(boxW - 2)}╮`)));
  lines.push(fit(W, " ".repeat(x0) + pad(st.strong(t("  Welcome to {0} ({1})", BRAND.proseName, opts.version)))));
  lines.push(fit(W, " ".repeat(x0) + pad(st.strong(t("  Step 1/3 — find your models")))));
  lines.push(fit(W, " ".repeat(x0) + pad("")));
  // live scan log (or the phase line when nothing has printed yet)
  const scanLines = (opts.scanLines ?? []).slice(-6);
  if (scanLines.length === 0 && (opts.phase === "scanning-local" || opts.phase === "scanning-lan")) {
    scanLines.push(st.muted(t("  scanning…")));
  }
  for (const s of scanLines) lines.push(fit(W, " ".repeat(x0) + pad(truncateVisible(s, boxW - 6))));
  if (opts.phase === "ask-lan") {
    lines.push(fit(W, " ".repeat(x0) + pad("")));
    lines.push(fit(W, " ".repeat(x0) + pad(t("  Scan my local network for AI servers?"))));
    lines.push(fit(W, " ".repeat(x0) + pad(`  ${st.accent("▌")}${t("Yes — scan this /24 for Ollama / LM Studio / llama.cpp")}`)));
    hit.set(lines.length, "lan:yes");
    lines.push(fit(W, " ".repeat(x0) + pad(t("   No — localhost only"))));
    hit.set(lines.length, "lan:no");
  }
  if (opts.phase === "ask-cloud") {
    lines.push(fit(W, " ".repeat(x0) + pad("")));
    lines.push(fit(W, " ".repeat(x0) + pad(st.muted(t("  No local server found. Use a cloud provider?")))));
    lines.push(fit(W, " ".repeat(x0) + pad(`  ${st.accent("▌")}${t("Skip for now — local-only / later (ra setup)")}`)));
    hit.set(lines.length, "cloud:skip");
  }
  if (opts.phase === "pick" || opts.phase === "testing" || opts.phase === "saving" || opts.phase === "done") {
    lines.push(fit(W, " ".repeat(x0) + pad("")));
    lines.push(fit(W, " ".repeat(x0) + pad(st.muted(t("  Pick your lanes — small detects, big fixes:")))));
    const opts_ = [
      opts.small ? t("small  {0}", opts.small) : t("small  (none found)"),
      opts.big ? t("big    {0}", opts.big) : t("big    unset (local-only)"),
      t("Finish — test + save"),
    ];
    for (let i = 0; i < opts_.length; i++) {
      const marker = i === opts.selected ? st.accent("▌") : " ";
      lines.push(fit(W, " ".repeat(x0) + pad(`  ${marker}${i === opts.selected ? st.strong(opts_[i]!) : opts_[i]}`)));
      hit.set(lines.length, i === 0 ? `small:${opts.small ?? ""}` : i === 1 ? `big:${opts.big ?? ""}` : "finish");
    }
  }
  lines.push(fit(W, " ".repeat(x0) + pad("")));
  lines.push(fit(W, " ".repeat(x0) + pad(st.muted(t("  s skip · esc skip setup · ↑↓ + enter selects")))));
  lines.push(fit(W, " ".repeat(x0) + st.accent(`╰${"─".repeat(boxW - 2)}╯`)));
  while (lines.length < H - 1) lines.push("");
  return { lines, hit };
}

// ---------- P9 native skills + PromptUp overlays ----------

export interface SkillsFrame {
  lines: string[];
  /** screen y → skill index */
  hit: Map<number, number>;
}

/** Strip terminal controls from a filter echo (defence in depth:
 * the reducer already sanitises; a hostile filter is never echoed raw). */
function safeFilterEcho(raw: string): string {
  if (typeof raw !== "string") return "";
  return raw.slice(0, OVERLAY_LABEL_MAX_CHARS)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[ -/]*[0-~]/g, "")
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ");
}

/**
 * /skills browser: bundled/user/project skills, ↑↓ + enter (or
 * click) injects. `skills` is the filtered match list when a
 * filter is applied/being typed (`total` = unfiltered count);
 * `/` or typing opens the filter line, esc clears it before
 * closing, and the action keys act on the filtered selection.
 */
export function renderSkillsOverlay(opts: {
  screenW: number;
  screenH: number;
  style: MenuStyle;
  skills: Array<{ name: string; description: string; whenToUse?: string; source: string; trustLines?: string[] }>;
  selected: number;
  unavailable?: string;
  filter?: string;
  filtering?: boolean;
  total?: number;
}): SkillsFrame {
  if (!isObj(opts)) opts = {} as typeof opts;
  const rawSkills = safeGet(opts, "skills");
  const unavailRaw = safeGet(opts, "unavailable"), filterRaw = safeGet(opts, "filter"), totalRaw = safeGet(opts, "total");
  opts = { screenW: safeGet(opts, "screenW") as number, screenH: safeGet(opts, "screenH") as number,
    style: safeStyle(safeGet(opts, "style")),
    skills: (Array.isArray(rawSkills) ? rawSkills.slice(0, 8_192) : []).map(safeSkill),
    selected: safeIndex(safeGet(opts, "selected")),
    ...(typeof unavailRaw === "string" ? { unavailable: cleanStr(unavailRaw, OVERLAY_DESC_MAX_CHARS) } : {}),
    ...(typeof filterRaw === "string" ? { filter: filterRaw.slice(0, OVERLAY_LABEL_MAX_CHARS) } : {}),
    filtering: safeGet(opts, "filtering") === true,
    ...(typeof totalRaw === "number" ? { total: safeCount(totalRaw) } : {}) };
  const W = clampScreenW(opts.screenW), H = clampScreenH(opts.screenH);
  const st = opts.style;
  const lines: string[] = [];
  const hit = new Map<number, number>();
  const filter = safeFilterEcho(opts.filter ?? "");
  const total = opts.total ?? opts.skills.length;
  lines.push(st.bar(fit(W, t("  skills — bundled · user · project — / finds by words, enter injects /<name>, v reads it, e edits it, n makes your own, i adds from a link, p adds by pasting, d removes it, esc closes  "))));
  if (opts.filtering || filter) {
    // Long filters echo their tail, so the words being typed stay visible.
    const room = Math.max(8, W - 34);
    const echo = [...filter].length > room ? `…${[...filter].slice(-room).join("")}` : filter;
    lines.push(opts.filtering
      ? st.accent(fit(W, W >= 72
        ? t("  find: {0}▌  {1} of {2} match — enter applies · esc clears", echo, opts.skills.length, total)
        : t("  find: {0}▌ {1}/{2} · enter · esc clears", echo, opts.skills.length, total)))
      : st.muted(fit(W, W >= 72
        ? t("  showing {0} of {1} for “{2}” — / edits the find · esc clears it", opts.skills.length, total, echo)
        : t("  {0}/{1} for “{2}” · / edit · esc clears", opts.skills.length, total, echo))));
  } else {
    lines.push("");
  }
  if (opts.unavailable) {
    lines.push(st.muted(fit(W, `  ${opts.unavailable}`)));
  } else if (!opts.skills.length && filter) {
    const inner = Math.max(20, W - 4);
    for (const l of wrapPlain(t("No skills match “{0}”.", filter), inner)) lines.push(st.muted(fit(W, `  ${l}`)));
    for (const l of wrapPlain(t("Try fewer or different words.", total), inner)) lines.push(st.muted(fit(W, `  ${l}`)));
    for (const l of wrapPlain(t("backspace edits the find · esc clears it and shows all {0} skills.", total), inner)) lines.push(st.muted(fit(W, `  ${l}`)));
    for (const l of wrapPlain(t("n makes your own · i adds from a link · p adds by pasting.", total), inner)) lines.push(st.muted(fit(W, `  ${l}`)));
  } else if (!opts.skills.length) {
    lines.push(st.muted(fit(W, t("  No skills found. Press n to make your own skill, i to add one from a link, p to add one by pasting its text, or add ~/.ra/skills/<name>/SKILL.md."))));
  } else {
    // Selected-skill detail pane pinned above the footer (Board-card parity:
    // full description + when-to-use, wrapped — never silently truncated).
    const selIdx = Number.isFinite(opts.selected) ? Math.max(0, Math.min(Math.floor(opts.selected), opts.skills.length - 1)) : 0;
    const sel = opts.skills[selIdx]!;
    const inner = Math.max(20, W - 4);
    const detail: string[] = [st.strong(fit(W, `  /${sel.name}  [${sel.source}]`))];
    const cap2 = (ls: string[]) => ls.length > 2 ? [ls[0]!, `${ls[1]!} …`] : ls;
    for (const l of cap2(wrapPlain(sel.description, inner))) detail.push(st.muted(fit(W, `    ${l}`)));
    if (sel.whenToUse) {
      for (const l of cap2(wrapPlain(t("when: {0}", sel.whenToUse), inner))) detail.push(fit(W, `    ${l}`));
    }
    // Provenance + real usage (Board-card parity): where it came
    // from, tamper/script flags, used-count — plain words arrive
    // pre-shaped from tui/native.ts; warnings take the accent.
    for (const line of (sel.trustLines ?? []).slice(0, 16)) {
      const warn = line.startsWith("Heads up:") || line.startsWith("Careful:");
      const wrapped = wrapPlain(line, inner);
      for (const l of wrapped.length > 3 ? [wrapped[0]!, wrapped[1]!, `${wrapped[2]!} …`] : wrapped) detail.push(warn ? st.accent(fit(W, `    ${l}`)) : st.muted(fit(W, `    ${l}`)));
    }
    const maxRows = Math.max(3, H - 4 - detail.length);
    const start = Math.max(0, Math.min(selIdx - Math.floor(maxRows / 2), opts.skills.length - maxRows));
    opts.skills.slice(start, start + maxRows).forEach((sk, i) => {
      const idx = start + i;
      const marker = idx === selIdx ? st.accent("▌") : " ";
      const label = idx === selIdx ? st.strong(`/${sk.name}`) : `/${sk.name}`;
      const row = st.muted(`  [${sk.source}] ${sk.whenToUse ?? sk.description}`);
      lines.push(fit(W, ` ${marker}${label}${row}`));
      hit.set(lines.length - 1, idx);
    });
    while (lines.length < H - 1 - detail.length) lines.push("");
    lines.push(...detail.slice(0, Math.max(0, H - 1 - lines.length)));
  }
  while (lines.length < H - 1) lines.push("");
  lines.push(st.muted(fit(W, opts.filtering
    ? (W >= 72
      ? t("  type words to find a skill · ↑↓ select · enter applies · esc clears  ")
      : t("  type to find · ↑↓ · enter · esc clears  "))
    : W >= 104
      ? t("  ↑↓ · / find · enter · v read · e edit · n new · i add from link · p add by pasting · d remove · esc  ")
      : W >= 92
        ? t("  ↑↓ select · / find · enter · v read · e edit · n new · i link · p paste · d remove · esc  ")
        : t("  / find · ↑↓ · enter · v e n i p d · esc  "))));
  return { lines, hit };
}

export interface SkillViewFrame {
  lines: string[];
  /** Clamped scroll offset actually rendered. */
  scroll: number;
  /** Largest useful scroll offset for this body/viewport. */
  maxScroll: number;
}

/** Wrap one body line preserving its indent; hard-split overlong tokens. */
function wrapBodyLine(text: string, rawWidth: number): string[] {
  if (typeof text !== "string") text = "";
  text = text.slice(0, OVERLAY_DESC_MAX_CHARS);
  const width = !Number.isFinite(rawWidth) ? 80 : Math.min(512, Math.max(10, Math.floor(rawWidth)));
  if (!text.trim()) return [""];
  const indent = text.match(/^ */)![0].slice(0, Math.max(0, width - 10));
  const room = Math.max(10, width - indent.length);
  const out: string[] = [];
  let line = "";
  for (const rawWord of text.trim().split(/ +/)) {
    let word = rawWord;
    while (visibleWidth(word) > room) {
      if (line) { out.push(indent + line); line = ""; }
      out.push(indent + word.slice(0, room));
      word = word.slice(room);
      if (out.length >= 2000) return [...out.slice(0, 2000), "…"];
    }
    if (line && visibleWidth(line) + 1 + visibleWidth(word) > room) { out.push(indent + line); line = word; }
    else line = line ? `${line} ${word}` : word;
  }
  if (line || !out.length) out.push(indent + line);
  return out;
}

/**
 * "Read this skill" viewer (P9 TUI parity): exact instructions RA would
 * follow, header/footer pinned, body scrolls (↑↓/pgup/pgdn/wheel).
 * Reading runs nothing; enter injects, esc returns to the skills list.
 * Body text arrives terminal-sanitised from tui/native.ts.
 */
export function renderSkillViewOverlay(opts: {
  screenW: number;
  screenH: number;
  style: MenuStyle;
  skill: { name: string; description: string; whenToUse?: string; source: string; body: string; bodyChars: number; bodyTruncated: boolean; trustLines?: string[] };
  scroll?: number;
}): SkillViewFrame {
  if (!isObj(opts)) opts = {} as typeof opts;
  const rawSkill = safeGet(opts, "skill");
  opts = { screenW: safeGet(opts, "screenW") as number, screenH: safeGet(opts, "screenH") as number,
    style: safeStyle(safeGet(opts, "style")),
    skill: { ...safeSkill(rawSkill), body: cleanBody(isObj(rawSkill) ? safeGet(rawSkill, "body") : undefined),
      bodyChars: safeCount(isObj(rawSkill) ? safeGet(rawSkill, "bodyChars") : undefined),
      bodyTruncated: isObj(rawSkill) && safeGet(rawSkill, "bodyTruncated") === true },
    scroll: safeIndex(safeGet(opts, "scroll")) };
  const W = clampScreenW(opts.screenW), H = clampScreenH(opts.screenH);
  const st = opts.style;
  const sk = opts.skill;
  const inner = Math.max(20, W - 4);
  const header = [
    st.bar(fit(W, t("  /{0}  [{1}] — read only, nothing runs  ", sk.name, sk.source))),
    ...wrapPlain(sk.description, inner).slice(0, 2).map((l) => st.muted(fit(W, `  ${l}`))),
    ...(sk.whenToUse ? wrapPlain(t("when: {0}", sk.whenToUse), inner).slice(0, 2).map((l) => fit(W, `  ${l}`)) : []),
    // Provenance + real usage under the description (same plain
    // lines as the browser detail pane; tiny heights keep the
    // first two so body + footer stay pinned).
    ...(sk.trustLines ?? []).slice(0, H >= 16 ? 16 : 2).flatMap((line) => {
      const warn = line.startsWith("Heads up:") || line.startsWith("Careful:");
      const wrapped = wrapPlain(line, inner);
      return (wrapped.length > 3 ? [wrapped[0]!, wrapped[1]!, `${wrapped[2]!} …`] : wrapped).map((l) => warn ? st.accent(fit(W, `  ${l}`)) : st.muted(fit(W, `  ${l}`)));
    }),
    "",
  ];
  const body: string[] = [];
  if (!sk.body.trim()) {
    body.push(st.muted(fit(W, t("  (this skill has no instructions — its body is empty)"))));
  } else {
    for (const raw of sk.body.split("\n")) {
      for (const l of wrapBodyLine(raw, inner)) body.push(fit(W, `  ${l}`));
      if (body.length >= 1000) { body.push(st.muted(fit(W, t("  … body truncated at 1,000 rendered lines")))); break; }
    }
  }
  if (sk.bodyTruncated) {
    body.push("");
    body.push(st.muted(fit(W, t("  … showing the first 8,000 of {0} characters — {1} follows at most 8,000 when the skill runs", sk.bodyChars.toLocaleString("en-US"), BRAND.proseName))));
  }
  const footer = st.muted(fit(W, W >= 78
    ? t("  ↑↓ scroll · enter use this skill · e edit · d remove · esc back to skills  ")
    : W >= 56
      ? t("  ↑↓ scroll · enter use · e edit · d remove · esc back  ")
      : t("  ↑↓ · enter use · e edit · d · esc back  ")));
  const viewH = Math.max(1, H - header.length - 2); // scroll-hint row + footer
  const maxScroll = Math.max(0, body.length - viewH);
  const scroll = Math.max(0, Math.min(opts.scroll ?? 0, maxScroll));
  const lines = [...header, ...body.slice(scroll, scroll + viewH)];
  while (lines.length < H - 2) lines.push("");
  lines.push(maxScroll > 0
    ? st.muted(fit(W, t("  {0}–{1} of {2} lines", scroll + 1, Math.min(body.length, scroll + viewH), body.length)))
    : "");
  lines.push(footer);
  return { lines: lines.slice(0, H), scroll, maxScroll };
}

/**
 * "Make your own skill" form (P9 TUI parity): plain-words steps —
 * name → what it does → when to use it — then the instructions open
 * in $EDITOR and a preview asks before anything is created. Esc
 * cancels at every step; nothing exists until the confirm.
 */
export function renderSkillNewOverlay(opts: {
  screenW: number;
  screenH: number;
  style: MenuStyle;
  form: { step: 0 | 1 | 2; title: string; description: string; whenToUse: string; error?: string };
}): string[] {
  if (!isObj(opts)) opts = {} as typeof opts;
  const rawForm = safeGet(opts, "form");
  const fStep = isObj(rawForm) ? safeGet(rawForm, "step") : undefined;
  const fErr = isObj(rawForm) ? safeGet(rawForm, "error") : undefined;
  opts = { screenW: safeGet(opts, "screenW") as number, screenH: safeGet(opts, "screenH") as number,
    style: safeStyle(safeGet(opts, "style")),
    form: { step: fStep === 1 || fStep === 2 ? fStep : 0,
      title: cleanStr(isObj(rawForm) ? safeGet(rawForm, "title") : undefined, OVERLAY_LABEL_MAX_CHARS),
      description: cleanStr(isObj(rawForm) ? safeGet(rawForm, "description") : undefined, OVERLAY_DESC_MAX_CHARS),
      whenToUse: cleanStr(isObj(rawForm) ? safeGet(rawForm, "whenToUse") : undefined, OVERLAY_DESC_MAX_CHARS),
      ...(typeof fErr === "string" ? { error: cleanStr(fErr, OVERLAY_DESC_MAX_CHARS) } : {}) } };
  const W = clampScreenW(opts.screenW), H = clampScreenH(opts.screenH);
  const st = opts.style;
  const f = opts.form;
  const inner = Math.max(20, W - 4);
  const steps = [
    { label: t("Name your skill"), hint: t("a few plain words, like “Check my spelling”"), value: f.title },
    { label: t("What does it do?"), hint: t("one line — this is what you will see in the list"), value: f.description },
    { label: t("When should {0} use it? (optional)", BRAND.proseName), hint: t("press enter to skip — you write the steps next, in your editor"), value: f.whenToUse },
  ];
  const lines: string[] = [
    st.bar(fit(W, t("  Make your own skill — step {0} of 3  ", f.step + 1))),
    "",
    ...wrapPlain(t("A skill is a recipe {0} follows when you pick it. Nothing is created until you confirm a preview at the end.", BRAND.proseName), inner).map((l) => st.muted(fit(W, `  ${l}`))),
    "",
  ];
  steps.forEach((s, i) => {
    const marker = i === f.step ? st.accent("▌") : " ";
    const label = i === f.step ? st.strong(s.label) : st.muted(s.label);
    lines.push(fit(W, ` ${marker}${label}`));
    if (i < f.step || (i === f.step && s.value)) {
      for (const l of wrapPlain(s.value, inner).slice(0, 2)) lines.push(fit(W, `    ${l}`));
    }
    if (i === f.step) {
      lines.push(st.muted(fit(W, `    ${s.hint}`)));
      if (!s.value) lines.push(fit(W, `    ${st.accent("▌")}`));
    }
    lines.push("");
  });
  if (f.error) {
    for (const l of wrapPlain(f.error, inner).slice(0, 3)) lines.push(fit(W, `  ${l}`));
    lines.push("");
  }
  while (lines.length < H - 1) lines.push("");
  lines.push(st.muted(fit(W, W >= 56
    ? t("  type · enter next step · esc cancel (creates nothing)  ")
    : t("  enter next · esc cancel  "))));
  return lines.slice(0, H);
}

/**
 * Create preview (P9 TUI parity): the Board core's plain-words
 * summary — where the skill would live, what it covers up or hides
 * behind — before anything exists. Enter creates exactly that;
 * esc cancels and burns the preview.
 */
export function renderSkillNewPreviewOverlay(opts: {
  screenW: number;
  screenH: number;
  style: MenuStyle;
  preview: { name: string; plainSummary: string; shadowPlain: string; plainWarnings: string[]; targetPath: string };
}): string[] {
  if (!isObj(opts)) opts = {} as typeof opts;
  const rp = safeGet(opts, "preview");
  opts = { screenW: safeGet(opts, "screenW") as number, screenH: safeGet(opts, "screenH") as number,
    style: safeStyle(safeGet(opts, "style")),
    preview: { name: cleanStr(isObj(rp) ? safeGet(rp, "name") : undefined, OVERLAY_LABEL_MAX_CHARS),
      plainSummary: cleanStr(isObj(rp) ? safeGet(rp, "plainSummary") : undefined, OVERLAY_DESC_MAX_CHARS),
      shadowPlain: cleanStr(isObj(rp) ? safeGet(rp, "shadowPlain") : undefined, OVERLAY_DESC_MAX_CHARS),
      plainWarnings: safeStrList(isObj(rp) ? safeGet(rp, "plainWarnings") : undefined, 64, OVERLAY_DESC_MAX_CHARS),
      targetPath: cleanStr(isObj(rp) ? safeGet(rp, "targetPath") : undefined, OVERLAY_DESC_MAX_CHARS) } };
  const W = clampScreenW(opts.screenW), H = clampScreenH(opts.screenH);
  const st = opts.style;
  const p = opts.preview;
  const inner = Math.max(20, W - 4);
  const lines: string[] = [
    st.bar(fit(W, W >= 56 ? t("  Make this skill? — nothing is created yet  ") : t("  Make this skill?  "))),
    "",
  ];
  for (const l of wrapPlain(p.plainSummary, inner)) lines.push(fit(W, `  ${l}`));
  lines.push("");
  for (const l of wrapPlain(p.shadowPlain, inner)) lines.push(fit(W, `  ${l}`));
  for (const w of p.plainWarnings) {
    lines.push("");
    for (const l of wrapPlain(w, inner)) lines.push(st.muted(fit(W, `  ${l}`)));
  }
  lines.push("");
  lines.push(st.muted(fit(W, t("  It will be saved as /{0} in:", p.name))));
  for (const l of wrapPlain(p.targetPath, inner)) lines.push(st.muted(fit(W, `  ${l}`)));
  while (lines.length < H - 1) lines.push("");
  lines.push(st.muted(fit(W, W >= 56
    ? t("  enter make the skill · esc cancel (creates nothing)  ")
    : t("  enter make it · esc cancel  "))));
  return lines.slice(0, H);
}

/**
 * Remove preview (P9 TUI parity): the Board core's plain-words
 * summary — what goes, what is underneath and would be revealed,
 * usage kept — before anything is deleted. `y` removes exactly
 * that; esc/n keeps it. Enter deliberately does nothing here.
 */
export function renderSkillRemovePreviewOverlay(opts: {
  screenW: number;
  screenH: number;
  style: MenuStyle;
  preview: {
    plainName: string; summary: string; plainDescription?: string;
    livesPlain: string; shadowPlain: string; usagePlain: string;
    provenancePlain?: string; plainWarnings: string[]; privateFile: boolean;
    dir: string; fileCount: number; totalBytes: number;
  };
}): string[] {
  if (!isObj(opts)) opts = {} as typeof opts;
  const rp = safeGet(opts, "preview");
  const g = (k: string) => (isObj(rp) ? safeGet(rp, k) : undefined);
  const pDesc = g("plainDescription"), pProv = g("provenancePlain");
  opts = { screenW: safeGet(opts, "screenW") as number, screenH: safeGet(opts, "screenH") as number,
    style: safeStyle(safeGet(opts, "style")),
    preview: { plainName: cleanStr(g("plainName"), OVERLAY_LABEL_MAX_CHARS),
      summary: cleanStr(g("summary"), OVERLAY_DESC_MAX_CHARS),
      ...(typeof pDesc === "string" ? { plainDescription: cleanStr(pDesc, OVERLAY_DESC_MAX_CHARS) } : {}),
      livesPlain: cleanStr(g("livesPlain"), OVERLAY_DESC_MAX_CHARS),
      shadowPlain: cleanStr(g("shadowPlain"), OVERLAY_DESC_MAX_CHARS),
      usagePlain: cleanStr(g("usagePlain"), OVERLAY_DESC_MAX_CHARS),
      ...(typeof pProv === "string" ? { provenancePlain: cleanStr(pProv, OVERLAY_DESC_MAX_CHARS) } : {}),
      plainWarnings: safeStrList(g("plainWarnings"), 64, OVERLAY_DESC_MAX_CHARS),
      privateFile: g("privateFile") === true,
      dir: cleanStr(g("dir"), OVERLAY_DESC_MAX_CHARS),
      fileCount: safeCount(g("fileCount")), totalBytes: safeCount(g("totalBytes")) } };
  const W = clampScreenW(opts.screenW), H = clampScreenH(opts.screenH);
  const st = opts.style;
  const p = opts.preview;
  const inner = Math.max(20, W - 4);
  const lines: string[] = [
    st.bar(fit(W, W >= 56 ? t("  Remove this skill? — nothing is removed yet  ") : t("  Remove this skill?  "))),
    "",
    st.strong(fit(W, `  “${p.plainName}” — ${p.livesPlain}`)),
  ];
  if (p.plainDescription) {
    for (const l of wrapPlain(p.plainDescription, inner).slice(0, 2)) lines.push(st.muted(fit(W, `  ${l}`)));
  }
  lines.push("");
  for (const l of wrapPlain(p.summary, inner)) lines.push(fit(W, `  ${l}`));
  lines.push("");
  for (const l of wrapPlain(p.shadowPlain, inner)) lines.push(fit(W, `  ${l}`));
  lines.push("");
  for (const l of wrapPlain(p.usagePlain, inner)) lines.push(st.muted(fit(W, `  ${l}`)));
  if (p.provenancePlain) {
    lines.push("");
    for (const l of wrapPlain(p.provenancePlain, inner)) lines.push(st.muted(fit(W, `  ${l}`)));
  }
  if (p.privateFile) {
    lines.push("");
    for (const l of wrapPlain(t("Careful: this skill names a private-looking file. Removing it deletes that file with the folder."), inner)) lines.push(fit(W, `  ${l}`));
  }
  for (const w of p.plainWarnings) {
    lines.push("");
    for (const l of wrapPlain(w, inner)) lines.push(st.muted(fit(W, `  ${l}`)));
  }
  lines.push("");
  for (const l of wrapPlain(t("Exactly this folder goes ({0} files, {1} bytes):", p.fileCount, p.totalBytes.toLocaleString("en-US")), inner)) lines.push(st.muted(fit(W, `  ${l}`)));
  for (const l of wrapBodyLine(p.dir, inner)) lines.push(st.muted(fit(W, `  ${l}`)));
  const body = lines.slice(0, Math.max(0, H - 1));
  while (body.length < H - 1) body.push("");
  body.push(st.muted(fit(W, W >= 56
    ? t("  y remove the skill · esc keep it (removes nothing)  ")
    : t("  y remove · esc keep  "))));
  return body.slice(0, H);
}

/**
 * "Add a skill from a link" form (P9 TUI parity): paste a SKILL.md
 * link, tab picks where it would live, enter checks it — RA fetches,
 * validates and shows a plain-words preview before anything is
 * added. Esc cancels; the form itself installs nothing.
 */
export function renderSkillImportOverlay(opts: {
  screenW: number;
  screenH: number;
  style: MenuStyle;
  form: { url: string; target: "user" | "project"; error?: string };
}): string[] {
  if (!isObj(opts)) opts = {} as typeof opts;
  const rawForm = safeGet(opts, "form");
  const fErr = isObj(rawForm) ? safeGet(rawForm, "error") : undefined;
  opts = { screenW: safeGet(opts, "screenW") as number, screenH: safeGet(opts, "screenH") as number,
    style: safeStyle(safeGet(opts, "style")),
    form: { url: cleanStr(isObj(rawForm) ? safeGet(rawForm, "url") : undefined, OVERLAY_DETAIL_MAX_CHARS),
      target: isObj(rawForm) && safeGet(rawForm, "target") === "project" ? "project" : "user",
      ...(typeof fErr === "string" ? { error: cleanStr(fErr, OVERLAY_DESC_MAX_CHARS) } : {}) } };
  const W = clampScreenW(opts.screenW), H = clampScreenH(opts.screenH);
  const st = opts.style;
  const f = opts.form;
  const inner = Math.max(20, W - 4);
  const lines: string[] = [
    st.bar(fit(W, W >= 56 ? t("  Add a skill from a link — nothing is added yet  ") : t("  Add a skill from a link  "))),
    "",
    ...wrapPlain(t("Paste a link to a SKILL.md file. {0} checks it first and shows you exactly what would be added — where it came from, what it does, and any warnings — before you decide.", BRAND.proseName), inner).map((l) => st.muted(fit(W, `  ${l}`))),
    "",
    fit(W, ` ${st.accent("▌")}${st.strong(t("Link to the skill file"))}`),
  ];
  if (f.url) {
    for (const l of wrapBodyLine(f.url, inner).slice(0, 3)) lines.push(fit(W, `    ${l}`));
  } else {
    lines.push(st.muted(fit(W, `    ${t("https://…/SKILL.md")}`)));
    lines.push(fit(W, `    ${st.accent("▌")}`));
  }
  lines.push("");
  lines.push(fit(W, `  ${t("It would live in:")} ${st.strong(f.target === "project" ? t("only this project") : t("your personal skills, for every project"))}`));
  lines.push(st.muted(fit(W, `    ${t("tab switches between personal and this project")}`)));
  if (f.error) {
    lines.push("");
    for (const l of wrapPlain(f.error, inner).slice(0, 3)) lines.push(fit(W, `  ${l}`));
  }
  while (lines.length < H - 1) lines.push("");
  lines.push(st.muted(fit(W, W >= 56
    ? t("  paste link · tab where it lives · enter check it · esc cancel (adds nothing)  ")
    : t("  enter check it · tab target · esc cancel  "))));
  return lines.slice(0, H);
}

/**
 * "Add a skill by pasting" capture step (P9 TUI parity): paste the
 * whole SKILL.md text, tab picks where it would live, enter checks
 * it — RA validates and shows a plain-words preview before
 * anything is added. Esc cancels; the capture step installs
 * nothing. Pasted control/escape sequences are stripped before
 * they can reach the screen (defence in depth: the form reducer
 * strips them on capture too) and are never echoed raw.
 */
export function renderSkillPasteOverlay(opts: {
  screenW: number;
  screenH: number;
  style: MenuStyle;
  form: { text: string; target: "user" | "project"; error?: string };
}): string[] {
  if (!isObj(opts)) opts = {} as typeof opts;
  const rawForm = safeGet(opts, "form");
  const fErr = isObj(rawForm) ? safeGet(rawForm, "error") : undefined;
  const fText = isObj(rawForm) ? safeGet(rawForm, "text") : undefined;
  opts = { screenW: safeGet(opts, "screenW") as number, screenH: safeGet(opts, "screenH") as number,
    style: safeStyle(safeGet(opts, "style")),
    form: { text: typeof fText === "string" ? fText.slice(0, OVERLAY_BODY_SCAN_MAX_CHARS) : "",
      target: isObj(rawForm) && safeGet(rawForm, "target") === "project" ? "project" : "user",
      ...(typeof fErr === "string" ? { error: cleanStr(fErr, OVERLAY_DESC_MAX_CHARS) } : {}) } };
  const W = clampScreenW(opts.screenW), H = clampScreenH(opts.screenH);
  const st = opts.style;
  const f = opts.form;
  const inner = Math.max(20, W - 4);
  const clean = f.text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[ -/]*[0-~]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
  const lines: string[] = [
    st.bar(fit(W, W >= 56 ? t("  Add a skill by pasting — nothing is added yet  ") : t("  Add a skill by pasting  "))),
    "",
    ...wrapPlain(t("Paste the whole SKILL.md text — the small header naming the skill, then its instructions. {0} checks it first and shows you exactly what would be added — what it does, and any warnings — before you decide.", BRAND.proseName), inner).map((l) => st.muted(fit(W, `  ${l}`))),
    "",
    fit(W, ` ${st.accent("▌")}${st.strong(t("Skill text"))}`),
  ];
  if (clean.trim()) {
    const bytes = new TextEncoder().encode(clean).length;
    const count = clean.split("\n").length;
    lines.push(st.muted(fit(W, `    ${t("pasted: {0} bytes · {1} lines", bytes.toLocaleString("en-US"), count)}`)));
    for (const raw of clean.split("\n").slice(0, 4)) {
      for (const l of wrapBodyLine(raw, inner - 2).slice(0, 1)) lines.push(fit(W, `    ${l}`));
    }
    if (count > 4) lines.push(st.muted(fit(W, t("    … (the preview shows the first words of its instructions)"))));
  } else {
    lines.push(st.muted(fit(W, `    ${t("paste here — nothing pasted yet")}`)));
    lines.push(fit(W, `    ${st.accent("▌")}`));
  }
  lines.push("");
  lines.push(fit(W, `  ${t("It would live in:")} ${st.strong(f.target === "project" ? t("only this project") : t("your personal skills, for every project"))}`));
  lines.push(st.muted(fit(W, `    ${t("tab switches between personal and this project")}`)));
  if (f.error) {
    lines.push("");
    for (const l of wrapPlain(f.error, inner).slice(0, 3)) lines.push(fit(W, `  ${l}`));
  }
  while (lines.length < H - 1) lines.push("");
  lines.push(st.muted(fit(W, W >= 56
    ? t("  paste skill text · tab where it lives · enter check it · esc cancel (adds nothing)  ")
    : t("  enter check it · tab target · esc cancel  "))));
  return lines.slice(0, H);
}

/**
 * Import preview (P9 TUI parity): the Board core's plain-words
 * summary — what it does, where it came from, untrusted/secret
 * warnings, collision/replace named — before anything is installed.
 * `y` adds exactly that (on a collision preview, `y` only agrees to
 * see the replace preview); esc/n cancels. Enter does nothing here.
 */
export function renderSkillImportPreviewOverlay(opts: {
  screenW: number;
  screenH: number;
  style: MenuStyle;
  preview: {
    name: string; plainName: string; plainSummary: string; plainDescription: string;
    plainWhenToUse?: string; sourcePlain: string; targetPlain: string;
    plainWarnings: string[]; privateFile: boolean; secretCount: number;
    requiresForce: boolean; replacesPlain?: string;
    sha256Short: string; bytes: number; plainBodyPreview: string; bodyTruncated: boolean;
    targetDir: string;
  };
}): string[] {
  if (!isObj(opts)) opts = {} as typeof opts;
  const rp = safeGet(opts, "preview");
  const g = (k: string) => (isObj(rp) ? safeGet(rp, k) : undefined);
  const pWhen = g("plainWhenToUse"), pRepl = g("replacesPlain");
  opts = { screenW: safeGet(opts, "screenW") as number, screenH: safeGet(opts, "screenH") as number,
    style: safeStyle(safeGet(opts, "style")),
    preview: { name: cleanStr(g("name"), OVERLAY_LABEL_MAX_CHARS),
      plainName: cleanStr(g("plainName"), OVERLAY_LABEL_MAX_CHARS),
      plainSummary: cleanStr(g("plainSummary"), OVERLAY_DESC_MAX_CHARS),
      plainDescription: cleanStr(g("plainDescription"), OVERLAY_DESC_MAX_CHARS),
      ...(typeof pWhen === "string" ? { plainWhenToUse: cleanStr(pWhen, OVERLAY_DESC_MAX_CHARS) } : {}),
      sourcePlain: cleanStr(g("sourcePlain"), OVERLAY_DESC_MAX_CHARS),
      targetPlain: cleanStr(g("targetPlain"), OVERLAY_DESC_MAX_CHARS),
      plainWarnings: safeStrList(g("plainWarnings"), 64, OVERLAY_DESC_MAX_CHARS),
      privateFile: g("privateFile") === true, secretCount: safeCount(g("secretCount")),
      requiresForce: g("requiresForce") === true,
      ...(typeof pRepl === "string" ? { replacesPlain: cleanStr(pRepl, OVERLAY_DESC_MAX_CHARS) } : {}),
      sha256Short: cleanStr(g("sha256Short"), 128), bytes: safeCount(g("bytes")),
      plainBodyPreview: cleanBody(g("plainBodyPreview")),
      bodyTruncated: g("bodyTruncated") === true,
      targetDir: cleanStr(g("targetDir"), OVERLAY_DESC_MAX_CHARS) } };
  const W = clampScreenW(opts.screenW), H = clampScreenH(opts.screenH);
  const st = opts.style;
  const p = opts.preview;
  const inner = Math.max(20, W - 4);
  const lines: string[] = [
    st.bar(fit(W, W >= 56
      ? (p.requiresForce ? t("  That name is taken — replace it? Nothing is added yet  ") : t("  Add this skill? — nothing is added yet  "))
      : t("  Add this skill?  "))),
    "",
  ];
  for (const l of wrapPlain(`“${p.plainName}” — ${p.targetPlain}`, inner)) lines.push(st.strong(fit(W, `  ${l}`)));
  for (const l of wrapPlain(p.plainDescription, inner).slice(0, 2)) lines.push(st.muted(fit(W, `  ${l}`)));
  if (p.plainWhenToUse) {
    for (const l of wrapPlain(t("when: {0}", p.plainWhenToUse), inner).slice(0, 2)) lines.push(fit(W, `  ${l}`));
  }
  lines.push("");
  for (const l of wrapPlain(p.plainSummary, inner)) lines.push(fit(W, `  ${l}`));
  lines.push("");
  for (const l of wrapPlain(t("Came from: {0}.", p.sourcePlain), inner)) lines.push(st.muted(fit(W, `  ${l}`)));
  if (p.requiresForce && p.replacesPlain) {
    lines.push("");
    for (const l of wrapPlain(t("Pressing y agrees to {0} — you will see one more preview before anything changes.", p.replacesPlain), inner)) lines.push(fit(W, `  ${l}`));
  }
  if (p.privateFile) {
    lines.push("");
    for (const l of wrapPlain(t("Careful: this skill names a private-looking file. Read it closely before adding."), inner)) lines.push(fit(W, `  ${l}`));
  }
  for (const w of p.plainWarnings) {
    lines.push("");
    for (const l of wrapPlain(w, inner)) lines.push(st.muted(fit(W, `  ${l}`)));
  }
  if (p.plainBodyPreview.trim()) {
    lines.push("");
    lines.push(st.muted(fit(W, t("  First words of its instructions:"))));
    const bodyLines = p.plainBodyPreview.split("\n").flatMap((raw) => wrapBodyLine(raw, inner));
    for (const l of bodyLines.slice(0, 4)) lines.push(st.muted(fit(W, `    ${l}`)));
    if (p.bodyTruncated || bodyLines.length > 4) {
      lines.push(st.muted(fit(W, t("    … (read the whole skill after adding — enter on it in the list shows it)"))));
    }
  }
  lines.push("");
  for (const l of wrapPlain(t("It will be saved as /{0} ({1} bytes, fingerprint {2}) in:", p.name, p.bytes.toLocaleString("en-US"), p.sha256Short), inner)) lines.push(st.muted(fit(W, `  ${l}`)));
  for (const l of wrapBodyLine(p.targetDir, inner)) lines.push(st.muted(fit(W, `  ${l}`)));
  // Short terminal: drop the body-preview block before ever cutting
  // the fingerprint/path tail — the decision facts outrank the sample.
  if (lines.length > H - 1) {
    const at = lines.findIndex((l) => l.includes(t("First words of its instructions:")));
    if (at > 0) {
      let end = at;
      while (end < lines.length && !lines[end]!.includes(t("It will be saved as"))) end++;
      lines.splice(at - 1, end - (at - 1));
    }
  }
  const body = lines.slice(0, Math.max(0, H - 1));
  while (body.length < H - 1) body.push("");
  body.push(st.muted(fit(W, W >= 56
    ? (p.requiresForce ? t("  y see the replace preview · esc keep what you have (adds nothing)  ") : t("  y add the skill · esc cancel (adds nothing)  "))
    : t("  y add · esc cancel  "))));
  return body.slice(0, H);
}

export interface PromptUpFrame {
  lines: string[];
  /** screen y → "accept" | "keep" (always inside the viewport) */
  hit: Map<number, string>;
  /** Clamped scroll offset actually rendered. */
  scroll: number;
  /** Largest useful scroll offset for this body/viewport. */
  maxScroll: number;
}

function wrapPlain(text: string, rawWidth: number): string[] {
  if (typeof text !== "string") text = "";
  text = text.slice(0, 65_536);
  const width = !Number.isFinite(rawWidth) ? 80 : Math.min(512, Math.max(10, Math.floor(rawWidth)));
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const rawWord of para.split(/\s+/).filter(Boolean)) {
      let word = rawWord;
      while (visibleWidth(word) > width) {
        if (line) { out.push(line); line = ""; }
        out.push(word.slice(0, width));
        word = word.slice(width);
        if (out.length >= 1000) return [...out.slice(0, 1000), "…"];
      }
      if (line && visibleWidth(line) + 1 + visibleWidth(word) > width) { out.push(line); line = word; }
      else line = line ? `${line} ${word}` : word;
    }
    out.push(line);
    if (out.length >= 1000) return [...out.slice(0, 1000), "…"];
  }
  return out;
}

/**
 * PromptUp before/after as a real unified diff (P9 queue: TUI parity):
 * "− your words · + improved", hunks with context, real +/− line stats,
 * then the plain-language changes list. Header and the accept/keep
 * actions are pinned — a huge draft scrolls the body (↑↓/pgup/pgdn/
 * wheel) instead of pushing the decision off-screen. Accept is explicit
 * (enter/y/click); esc keeps the original draft untouched.
 */
export function renderPromptUpOverlay(opts: {
  screenW: number;
  screenH: number;
  style: MenuStyle;
  original: string;
  improved: string;
  changes: Array<{ kind: string; why: string }>;
  source: string;
  scroll?: number;
}): PromptUpFrame {
  if (!isObj(opts)) opts = {} as typeof opts;
  const rawChanges = safeGet(opts, "changes");
  opts = { screenW: safeGet(opts, "screenW") as number, screenH: safeGet(opts, "screenH") as number,
    style: safeStyle(safeGet(opts, "style")),
    original: cleanBody(safeGet(opts, "original")), improved: cleanBody(safeGet(opts, "improved")),
    changes: (Array.isArray(rawChanges) ? rawChanges.slice(0, 100) : []).filter(isObj)
      .map((c) => ({ kind: cleanStr(safeGet(c, "kind"), OVERLAY_LABEL_MAX_CHARS),
                     why: cleanStr(safeGet(c, "why"), OVERLAY_DESC_MAX_CHARS) })),
    source: cleanStr(safeGet(opts, "source"), OVERLAY_LABEL_MAX_CHARS),
    scroll: safeIndex(safeGet(opts, "scroll")) };
  const W = clampScreenW(opts.screenW), H = clampScreenH(opts.screenH);
  const st = opts.style;
  const add = st.add ?? st.accent;
  const remove = st.remove ?? st.muted;
  const inner = Math.max(20, W - 6);
  // LCS diff is O(n·m): cap both sides so a hostile paste cannot hang the
  // TUI; the cap is named on screen, never silent.
  const CAP = 600;
  const capSide = (text: string) => {
    const ls = text.split("\n");
    return ls.length > CAP ? { text: ls.slice(0, CAP).join("\n"), cut: ls.length - CAP } : { text, cut: 0 };
  };
  const before = capSide(opts.original);
  const after = capSide(opts.improved);
  const diff = diffLines(before.text, after.text);
  const stats = diffStats(diff);

  const body: string[] = [];
  if (!stats.added && !stats.removed) {
    body.push(st.muted(fit(W, t("    (no changes — the prompt already reads well)"))));
    for (const l of wrapPlain(opts.improved, inner)) body.push(fit(W, `    ${l}`));
  } else {
    for (const hunk of intoHunks(diff)) {
      body.push(st.muted(fit(W, `    ${hunk.header}`)));
      for (const l of hunk.lines) {
        const sign = l.type === "add" ? "+" : l.type === "remove" ? "−" : " ";
        const paint = l.type === "add" ? add : l.type === "remove" ? remove : (s: string) => s;
        const wrapped = wrapPlain(l.text, inner);
        wrapped.forEach((w, i) => body.push(paint(fit(W, `  ${i === 0 ? sign : " "} ${w}`))));
      }
    }
  }
  if (before.cut || after.cut) {
    body.push(st.muted(fit(W, t("    … diff truncated at {0} lines per side ({1} more not shown)", CAP, before.cut + after.cut))));
  }
  body.push("");
  body.push(st.strong(fit(W, t("  What changed and why:"))));
  if (!opts.changes.length) body.push(st.muted(fit(W, t("    (no changes — the prompt already reads well)"))));
  for (const c of opts.changes.slice(0, 100)) {
    for (const [i, l] of wrapPlain(`${c.kind}: ${c.why}`, inner - 2).entries()) {
      body.push(fit(W, i === 0 ? `    · ${l}` : `      ${l}`));
      if (body.length >= 2000) break;
    }
    if (body.length >= 2000) break;
  }

  const header = [
    st.bar(fit(W, t("  PromptUp — review the rewrite, nothing is replaced yet  "))),
    st.muted(fit(W, t("  − your words · + improved ({0}) · +{1} −{2} lines", opts.source, stats.added, stats.removed))),
    "",
  ];
  const actions = [
    fit(W, `  ${st.bar(t(" enter / y — use the improved prompt "))}`),
    fit(W, `  ${st.muted(t("esc / n — keep my original"))}`),
  ];
  const viewH = Math.max(1, H - header.length - actions.length - 1); // 1 scroll-hint row
  const maxScroll = Math.max(0, body.length - viewH);
  const scroll = Math.max(0, Math.min(opts.scroll ?? 0, maxScroll));
  const lines = [...header, ...body.slice(scroll, scroll + viewH)];
  while (lines.length < H - actions.length - 1) lines.push("");
  lines.push(maxScroll > 0
    ? st.muted(fit(W, t("  ↑↓ / pgup pgdn scroll · {0}–{1} of {2}", scroll + 1, Math.min(body.length, scroll + viewH), body.length)))
    : "");
  const hit = new Map<number, string>();
  hit.set(lines.length, "accept");
  hit.set(lines.length + 1, "keep");
  lines.push(...actions);
  return { lines: lines.slice(0, H), hit, scroll, maxScroll };
}
