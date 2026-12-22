// tui/chrome.ts — terminal chrome primitives for FeverBug.
// Pure helpers keep glyph selection and responsive labels testable outside a TTY.

import { truncateVisible } from "./markdown.ts";
import { t } from "../i18n.ts";
import { egyptianStylingEnabled, type StatusKind, type UiOptInConfig } from "../../../anubis/src/ui.ts";
import { BRAND } from "../brand.ts";

export interface TuiGlyphs {
  brand: string;
  user: string;
  assistant: string;
  warning: string;
  info: string;
  streaming: string;
  busy: string;
  idle: string;
  branch: string;
  prompt: string;
}

export const UNICODE_GLYPHS: TuiGlyphs = {
  // P10.5: plain brand mark by default; hieroglyph only under
  // RA_EGYPTIAN=1 (see getTuiGlyphs).
  brand: "◆",
  user: "›",
  assistant: "◆",
  warning: "▲",
  info: "·",
  streaming: "▌",
  busy: "◉",
  idle: "○",
  branch: "⑂",
  prompt: "╼",
};

export const ASCII_GLYPHS: TuiGlyphs = {
  // ASCII initials of the prose name (not a command; `fb` stays unregistered).
  brand: BRAND.proseName.replace(/[^A-Z]/g, ""),
  user: ">",
  assistant: "*",
  warning: "!",
  info: "-",
  streaming: "|",
  busy: "*",
  idle: "o",
  branch: "git",
  prompt: ">",
};

/**
 * Force ASCII chrome with RA_ASCII=1. TERM=dumb also opts into the portable
 * set so logs/basic consoles do not receive ambiguous-width Unicode glyphs.
 */
/** Render bounds (W1-m residual, 2026-12-22; PROVISIONAL): narrow
 *  header echoed app/version/profile/status whole (4 x 10K fields =
 *  40,010 chars), hook strip max was uncapped (max 1e9 rendered all
 *  1,000 firings), input label / workspace label echoed fields whole,
 *  hostile shapes threw, spinnerFrame(NaN) rendered "undefined".
 *  Fields cap via truncateVisible (512; glyphs 32), width clamps to
 *  [0, 512], hook rows cap 100, normal output byte-identical. */
const chromeStr = (v: unknown): string => (typeof v === "string" ? v : "");
const chromeWidth = (w: unknown): number =>
  typeof w === "number" && Number.isFinite(w) ? Math.min(512, Math.max(0, Math.floor(w))) : 80;
const capField = (v: unknown, max = 512): string => truncateVisible(chromeStr(v), max);
const glyphsOf = (g: unknown): TuiGlyphs => {
  const src = (g && typeof g === "object" ? g : {}) as Record<string, unknown>;
  const pick = (k: keyof TuiGlyphs) => capField(src[k], 32) || UNICODE_GLYPHS[k];
  return {
    brand: pick("brand"), user: pick("user"), assistant: pick("assistant"),
    warning: pick("warning"), info: pick("info"), streaming: pick("streaming"),
    busy: pick("busy"), idle: pick("idle"), branch: pick("branch"), prompt: pick("prompt"),
  };
};

export function useAsciiGlyphs(env: Record<string, string | undefined> = process.env): boolean {
  const e = env && typeof env === "object" ? env : {};
  return e.RA_ASCII === "1" || e.RA_ASCII === "true" || e.TERM === "dumb";
}

export function getTuiGlyphs(
  ascii = false,
  env: Record<string, string | undefined> = process.env,
  config?: UiOptInConfig | null,
): TuiGlyphs {
  if (ascii) return ASCII_GLYPHS;
  // P10.5 slice 3: one central gate (env > ra.json ui.egyptian > plain),
  // no duplicate env check here.
  if (egyptianStylingEnabled(env, config)) {
    return { ...UNICODE_GLYPHS, brand: "𓂀" };
  }
  return UNICODE_GLYPHS;
}

export function shortModel(model?: string, max = 24): string {
  if (typeof model !== "string" || !model) return "?";
  const cap = typeof max === "number" && Number.isFinite(max)
    ? Math.min(512, Math.max(1, Math.floor(max))) : 24;
  const bare = model.includes("/") ? model.split("/").pop()! : model;
  return bare.length > cap ? bare.slice(0, Math.max(1, cap - 1)) + "…" : bare;
}

/** Context pressure 0–100 from the live context ledger; undefined when idle/unknown. */
export function contextPctFromLive(live: { windowTokens: number; usedTokens: number } | null | undefined): number | undefined {
  if (!live || !Number.isFinite(live.windowTokens) || !Number.isFinite(live.usedTokens) || live.windowTokens <= 0) return undefined;
  return Math.min(100, Math.max(0, Math.round((live.usedTokens / live.windowTokens) * 100)));
}

export function buildHeader(opts: {
  width: number;
  app: string;
  version: string;
  profile: string;
  smallModel?: string;
  bigModel?: string;
  busy?: boolean;
  status?: string;
  glyphs: TuiGlyphs;
  /** Lane summary, e.g. "small@lan · big@cloud". */
  lane?: string;
  /** Session cost in USD; omitted when unavailable. */
  costUsd?: number;
  /** Context pressure 0–100 from the agent token ledger (runs only). */
  contextPct?: number;
  /** True when no usable model lane exists yet (warns "run ra setup"). */
  setupNeeded?: boolean;
}): string {
  const o = (opts && typeof opts === "object" ? opts : {}) as typeof opts;
  const width = chromeWidth(o.width);
  const app = capField(o.app), version = capField(o.version), profile = capField(o.profile);
  const glyphs = glyphsOf(o.glyphs);
  const state = o.busy ? ` ${glyphs.busy} ${capField(o.status) || t("working")}` : "";
  if (width < 68) {
    // Brand + version + profile only, plus a single status glyph.
    const flag = o.setupNeeded && !o.busy ? ` ${glyphs.warning}` : "";
    return truncateVisible(` ${glyphs.brand} ${app} ${version} · ${profile}${flag}${state}`, Math.max(width, 1));
  }
  const lane = o.setupNeeded
    ? `${glyphs.warning} ${t("no model — run ra setup")}`
    : o.lane;
  if (width < 108) {
    const head = ` ${glyphs.brand} ${app} ${version} · ${profile} · S:${shortModel(o.smallModel, 16)} · B:${shortModel(o.bigModel, 16)}`;
    const laneSeg = lane ? ` · ${truncateVisible(lane, 24)}` : "";
    return truncateVisible(`${head}${laneSeg}${state}`, width);
  }
  const parts = [`small ${shortModel(o.smallModel)}`, `big ${shortModel(o.bigModel)}`];
  if (lane) parts.push(truncateVisible(lane, 40));
  if (o.costUsd != null && Number.isFinite(o.costUsd)) parts.push(`$${o.costUsd.toFixed(2)}`);
  if (o.contextPct != null && Number.isFinite(o.contextPct)) parts.push(`ctx ${Math.round(o.contextPct)}%`);
  return truncateVisible(` ${glyphs.brand} ${app} ${version}  ·  ${profile}  ·  ${parts.join("  ·  ")}${state}`, width);
}

/** Thin muted line under the header: cwd · ⑂ branch · theme · lane (pure). */
export function buildStatusLine(opts: {
  width: number;
  cwd: string;
  branch?: string;
  theme: string;
  lane?: string;
  /** assistant|coding lane (ra/src/lane.ts) — which pipeline handles the turn. */
  mode?: string;
  costUsd?: number;
  glyphs: TuiGlyphs;
  /** P8 W1-B5: reasoning effort + permission mode chips. */
  effort?: string;
  permissionMode?: string;
  model?: string;
  /** P8 W1-m4: custom statusline template ({cwd} {branch} {model} {effort} {mode} {cost} {theme}). */
  template?: string;
}): string {
  const o = (opts && typeof opts === "object" ? opts : {}) as typeof opts;
  const width = chromeWidth(o.width);
  const glyphs = glyphsOf(o.glyphs);
  const sep = o.glyphs === ASCII_GLYPHS ? "-" : "·";
  if (typeof o.template === "string" && o.template) {
    const rendered = capField(o.template, 4096)
      .replace(/\{cwd\}/g, capField(o.cwd))
      .replace(/\{branch\}/g, capField(o.branch))
      .replace(/\{model\}/g, capField(o.model))
      .replace(/\{effort\}/g, capField(o.effort))
      .replace(/\{mode\}/g, capField(o.permissionMode))
      .replace(/\{theme\}/g, capField(o.theme))
      .replace(/\{cost\}/g, o.costUsd != null && Number.isFinite(o.costUsd) ? `$${o.costUsd.toFixed(4)}` : "");
    return " " + truncateVisible(rendered.replace(/\s+/g, " ").trim(), Math.max(0, width - 2));
  }
  const git = o.branch ? ` · ${glyphs.branch} ${capField(o.branch)}` : "";
  const lane = o.lane ? ` · ${capField(o.lane)}` : "";
  const mode = o.mode ? ` · lane:${capField(o.mode)}` : "";
  const effort = o.effort ? ` · effort:${capField(o.effort)}` : "";
  const perm = o.permissionMode && o.permissionMode !== "ask" ? ` · ${capField(o.permissionMode)}` : "";
  const cost = o.costUsd != null && Number.isFinite(o.costUsd) ? ` · $${o.costUsd.toFixed(4)}` : "";
  return " " + truncateVisible(`${capField(o.cwd)}${git} ${sep} ${capField(o.theme)}${lane}${mode}${effort}${perm}${cost}`.replace(/ · /g, ` ${sep} `), Math.max(0, width - 2));
}

const ASCII_SPINNER = ["|", "/", "-", "\\"];

/** One spinner frame; ASCII mode cycles the portable set (pure). */
export function spinnerFrame(frame: number, ascii = false): string {
  const set = ascii ? ASCII_SPINNER : ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  const f = typeof frame === "number" && Number.isFinite(frame) ? Math.floor(frame) : 0;
  const i = ((f % set.length) + set.length) % set.length;
  return set[i];
}

/** Standardised message prefixes: same meaning = same glyph + StatusKind colour. */
export function statusPrefix(kind: StatusKind, ascii = false): { glyph: string; kind: StatusKind } {
  const g = ascii
    ? { ok: "+", warn: ASCII_GLYPHS.warning, error: "x", info: ASCII_GLYPHS.info, busy: ASCII_GLYPHS.busy }[kind]
    : { ok: "✓", warn: "▲", error: "✗", info: "·", busy: "◉" }[kind];
  return { glyph: g, kind };
}

/** Prefix a message with its status glyph, applying the palette colour via `color` (pure). */
export function prefixLine(text: string, color: (s: string) => string, kind: StatusKind, ascii = false): string {
  const { glyph } = statusPrefix(kind, ascii);
  const paint = typeof color === "function" ? color : (x: string) => x;
  return `${paint(glyph)} ${capField(text, 4096)}`;
}

export function buildInputLabel(opts: {
  app: string;
  busy?: boolean;
  status?: string;
  spinner?: string;
  glyphs: TuiGlyphs;
}): string {
  const o = (opts && typeof opts === "object" ? opts : {}) as typeof opts;
  const glyphs = glyphsOf(o.glyphs);
  if (o.busy) {
    const spin = o.spinner ? ` ${capField(o.spinner, 32)}` : "";
    return ` ${glyphs.busy}${spin} ${capField(o.status) || t("working…")} `;
  }
  return ` ${glyphs.brand} ${capField(o.app)} ${glyphs.prompt} ${t("/ search · ? shortcuts")} `;
}

/** Structural subset of hooks/types HookFiring the strip renders. */
export interface HookStripEntry {
  hook: string;
  event: string;
  action: string;
  reason?: string;
  annotation?: string;
}

const HOOK_KIND: Record<string, StatusKind> = {
  allow: "ok",
  block: "error",
  "failed-closed": "error",
  "failed-open": "warn",
  annotate: "info",
  modify: "info",
  // Shadow verdicts warn, never error: the call proceeded (P9 638).
  "shadow-block": "warn",
  "shadow-modify": "warn",
};

/**
 * Hook panel strip (P5.4): the most recent hook firings as status
 * lines — name, event, decision, reason — blocks and fail-closed
 * firings in the error kind so they read at a glance. Pure; the app
 * maps kinds to palette styles. Empty input renders no lines.
 */
export function buildHookStrip(
  firings: readonly HookStripEntry[],
  opts: { width: number; ascii?: boolean; max?: number },
): Array<{ text: string; kind: StatusKind }> {
  const rows = (Array.isArray(firings) ? firings.filter((f) => !!f && typeof f === "object") : []) as HookStripEntry[];
  if (!rows.length) return [];
  const o = (opts && typeof opts === "object" ? opts : {}) as typeof opts;
  const width = chromeWidth(o.width);
  const max = typeof o.max === "number" && Number.isFinite(o.max)
    ? Math.min(100, Math.max(0, Math.floor(o.max))) : 3;
  const recent = max === 0 ? [] : rows.slice(-max);
  const lines = recent.map((f) => {
    const action = chromeStr(f.action);
    const kind = HOOK_KIND[action] ?? "info";
    const { glyph } = statusPrefix(kind, o.ascii);
    const detail = chromeStr(f.reason) || chromeStr(f.annotation);
    const text = `${glyph} hook ${capField(f.hook)} · ${capField(f.event)} · ${capField(action).toUpperCase()}${detail ? ` — ${capField(detail)}` : ""}`;
    return { text: truncateVisible(text, Math.max(0, width - 2)), kind };
  });
  if (rows.length > max) {
    const blocked = rows.filter((f) => f.action === "block" || f.action === "failed-closed").length;
    const shadow = rows.filter((f) => f.action === "shadow-block" || f.action === "shadow-modify").length;
    lines.unshift({
      text: truncateVisible(`hooks: ${rows.length} firings${blocked ? ` · ${blocked} blocked` : ""}${shadow ? ` · ${shadow} shadow` : ""} (latest ${max})`, Math.max(0, width - 2)),
      kind: blocked || shadow ? "warn" : "info",
    });
  }
  return lines;
}

export function footerHints(busy: boolean): Array<[string, string]> {
  return [
    ["/", t("search")],
    ["ctrl+p", t("palette")],
    ["ctrl+e", t("explorer")],
    ["?", t("keys")],
    ["esc", busy ? t("cancel") : t("close")],
    ["ctrl+d", t("quit")],
  ];
}

export function workspaceLabel(opts: {
  cwd: string;
  branch?: string;
  theme: string;
  glyphs: TuiGlyphs;
}): string {
  const o = (opts && typeof opts === "object" ? opts : {}) as typeof opts;
  const git = o.branch ? ` · ${glyphsOf(o.glyphs).branch} ${capField(o.branch)}` : "";
  return `${capField(o.cwd)}${git} · ${capField(o.theme)}`;
}
