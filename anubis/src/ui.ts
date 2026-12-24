// src/ui.ts — UI customization and color palettes (testable; user theme
// files are the one filesystem read, user-tier only — see loadUserThemes)

import { scanDirBounded } from "../../ra/src/server/bounded-dir.ts";
import { readTextFileBounded } from "../../ra/src/server/bounded-json.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadUiOptIns, type UiOptInConfig } from "./config.ts";
import { capRenderField, renderOmitted, renderStr, safeGet } from "./truncate.ts";

export type { UiOptInConfig };

export interface ColorPalette {
  name: string;
  foreground: string;
  background: string;
  accent: string;
  muted: string;
  success: string;
  warning: string;
  error: string;
}

const PALETTES: Record<string, ColorPalette> = {
  // P10.5 plain default (2026-12-16): ink/stone/brass, no gold-on-black
  // ornament. Pharaonic stays selectable; Egyptian styling is opt-in
  // (RA_EGYPTIAN=1), never the default surface.
  stone: {
    name: "Stone",
    foreground: "#e8e2d6",
    background: "#171512",
    accent: "#c89b4b",
    muted: "#a89c86",
    success: "#84cf96",
    warning: "#e6c15c",
    error: "#ef9a86",
  },
  papyrus: {
    name: "Papyrus",
    foreground: "#26221a",
    background: "#f4efe4",
    accent: "#8a6414",
    muted: "#5d5546",
    success: "#1e6b34",
    warning: "#8a5a00",
    error: "#a8321f",
  },
  obsidian: {
    name: "Obsidian",
    foreground: "#e2e8f0",
    background: "#0f172a",
    accent: "#38bdf8",
    muted: "#64748b",
    success: "#22c55e",
    warning: "#eab308",
    error: "#ef4444",
  },
  emerald: {
    name: "Emerald",
    foreground: "#ecfdf5",
    background: "#064e3b",
    accent: "#34d399",
    muted: "#6ee7b7",
    success: "#10b981",
    warning: "#fbbf24",
    error: "#f87171",
  },
  desert: {
    name: "Desert",
    foreground: "#fef3c7",
    background: "#78350f",
    accent: "#f59e0b",
    muted: "#d97706",
    success: "#84cc16",
    warning: "#eab308",
    error: "#dc2626",
  },
  neon: {
    name: "Neon",
    foreground: "#ffffff",
    background: "#000000",
    accent: "#00ffcc",
    muted: "#888888",
    success: "#00ff00",
    warning: "#ffff00",
    error: "#ff0055",
  },
  classic: {
    name: "Classic",
    foreground: "#c0c0c0",
    background: "#000080",
    accent: "#00ffff",
    muted: "#808080",
    success: "#00ff00",
    warning: "#ffff00",
    error: "#ff0000",
  },
  monochrome: {
    name: "Monochrome",
    foreground: "#ffffff",
    background: "#111111",
    accent: "#cccccc",
    muted: "#777777",
    success: "#ffffff",
    warning: "#cccccc",
    error: "#ffffff",
  },
  cyberpunk: {
    name: "Cyberpunk",
    foreground: "#f43f5e",
    background: "#1e1b4b",
    accent: "#06b6d4",
    muted: "#818cf8",
    success: "#10b981",
    warning: "#f59e0b",
    error: "#e11d48",
  },
  royal: {
    name: "Royal",
    foreground: "#f3e8ff",
    background: "#3b0764",
    accent: "#c084fc",
    muted: "#a855f7",
    success: "#4ade80",
    warning: "#facc15",
    error: "#f87171",
  },
  sunset: {
    name: "Sunset",
    foreground: "#fff7ed",
    background: "#431407",
    accent: "#fb923c",
    muted: "#ea580c",
    success: "#48bb78",
    warning: "#ecc94b",
    error: "#e53e3e",
  },
  nord: {
    name: "Nord",
    foreground: "#eceff4",
    background: "#2e3440",
    accent: "#88c0d0",
    muted: "#4c566a",
    success: "#a3be8c",
    warning: "#ebcb8b",
    error: "#bf616a",
  },
  pharaonic: {
    name: "Pharaonic",
    foreground: "#fef08a",
    background: "#3f2c00",
    accent: "#fbbf24",
    muted: "#78350f",
    success: "#84cc16",
    warning: "#eab308",
    error: "#ef4444",
  },
};

export interface UiConfig {
  palette: string;
  unicodeBanners: boolean;
  compactLogs: boolean;
  borderStyle: "single" | "double" | "rounded" | "none";
}

export const DEFAULT_UI_CONFIG: UiConfig = {
  palette: "stone",
  unicodeBanners: false,
  compactLogs: false,
  borderStyle: "rounded",
};

export const HIEROGLYPHS = {
  THOTH: "𓁹",      // Visão / Planejamento
  PTAH: "𓃠",       // Criação / Implementação
  MAAT: "⚖️",       // Justiça / Diagnóstico
  SEKHMET: "𓄿",    // Poder / Review Adversarial
  SESHAT: "𓏟",     // Escrita / Documentação
  OSIRIS: "𓇋",     // Ressurreição / Fix
  ANUBIS: "𓃡",     // Orquestrador
};

/** Shared status vocabulary: same meaning = same colour on every surface. */
export type StatusKind = "ok" | "warn" | "error" | "info" | "busy";

/** Map a status meaning to its palette colour (pure — header, splash, setup and doctor all use this). */
export function statusColor(palette: ColorPalette, kind: StatusKind): string {
  // Entry bounds (W1-m, 2026-12-24; PROVISIONAL): null/getter/Proxy
  // palettes raw-threw and a huge field echoed whole (probe-proven).
  // Unreadable reads as absent; normal palettes byte-identical.
  const field = kind === "ok" ? "success" : kind === "warn" ? "warning"
    : kind === "error" ? "error" : kind === "busy" ? "accent" : "muted"; // info
  return capRenderField(safeGet(palette, field));
}

/**
 * W1-m user theme files (PROVISIONAL design, 2026-12-19).
 *
 * User-tier only: `~/.ra/themes/*.json`. There is deliberately NO
 * cwd/project tier — a cloned repo must never silently retheme the
 * user's surfaces (same trust law as hooks/mcp). A theme file is
 * colours only: exactly the ColorPalette fields, strict `#rrggbb`
 * hex, name `^[A-Za-z][A-Za-z0-9_-]{0,31}$`. Extra fields (including
 * secret-shaped ones), missing fields, bad hex, malformed JSON,
 * non-objects, oversize (>16 KiB) and non-regular files are refused
 * BY FILENAME in `problems` and skipped — never a crash, never
 * silently enabled. Caps: at most 32 files considered (sorted by
 * filename; excess named in `problems`). A name colliding with a
 * builtin is refused (builtins are never shadowed, so picker/config
 * names stay unambiguous); duplicate user names: first sorted file
 * wins, later ones refused by name. Contrast: foreground on
 * background below WCAG 4.5:1 is refused by name (anubis cannot
 * import ra/src/tui/theme.ts readablePalette — dependency runs the
 * other way — so the floor is enforced here by refusal; muted is
 * still adapted at paint time by readablePalette in the TUI).
 * With no user themes, getPalette/listPalettes are byte-identical
 * to the builtin-only behaviour; default stays stone.
 */
export interface UserThemeProblem {
  file: string;
  reason: string;
}

export interface UserThemesResult {
  themes: ColorPalette[];
  problems: UserThemeProblem[];
}

export interface UserThemeOptions {
  /** Home directory for the ~/.ra tier (default os.homedir()). */
  home?: string;
  /** Explicit themes directory (tests); overrides `home`. */
  dir?: string;
}

export const USER_THEME_MAX_FILES = 32;
/** PROVISIONAL per-dir scan cap for the themes dir (W1-m). */
export const USER_THEME_DIR_SCAN_MAX = 4096;
export const USER_THEME_MAX_BYTES = 16 * 1024;
export const USER_THEME_CONTRAST_FLOOR = 4.5;

const THEME_FIELDS = ["name", "foreground", "background", "accent", "muted", "success", "warning", "error"] as const;
const THEME_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const THEME_HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function userThemesDir(opts: UserThemeOptions = {}): string {
  // Entry bounds (W1-m, 2026-12-24): null/getter/Proxy opts and a
  // non-string home raw-threw, a non-string dir returned as a path
  // (probe-proven). Junk opts read as no themes dir (""); unreadable
  // fields read as absent; normal opts byte-identical.
  if (!opts || typeof opts !== "object") return "";
  const dir = safeGet(opts, "dir");
  if (typeof dir === "string") return dir;
  const home = safeGet(opts, "home");
  return join(typeof home === "string" ? home : homedir(), ".ra", "themes");
}

function luminance(hex: string): number {
  const lin = [1, 3, 5].map((i) => {
    const s = parseInt(hex.slice(i, i + 2), 16) / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = luminance(a) >= luminance(b) ? [luminance(a), luminance(b)] : [luminance(b), luminance(a)];
  return (hi + 0.05) / (lo + 0.05);
}

export function loadUserThemes(opts: UserThemeOptions = {}): UserThemesResult {
  const themes: ColorPalette[] = [];
  const problems: UserThemeProblem[] = [];
  let entries: string[] = [];
  let scanTruncated = false;
  try {
    const r = scanDirBounded(userThemesDir(opts), USER_THEME_DIR_SCAN_MAX, (name) => {
      if (name.toLowerCase().endsWith(".json")) entries.push(name);
    });
    scanTruncated = r.truncated;
    entries.sort();
  } catch {
    return { themes, problems }; // no themes dir = no user themes, not an error
  }
  if (scanTruncated) problems.push({ file: "(themes directory)", reason: `directory scan truncated at ${USER_THEME_DIR_SCAN_MAX} entries — theme list may be partial` });
  const seen = new Set<string>();
  entries.forEach((file, index) => {
    const refuse = (reason: string) => problems.push({ file, reason });
    if (index >= USER_THEME_MAX_FILES) return refuse(`over ${USER_THEME_MAX_FILES}-file cap, skipped`);
    const path = join(userThemesDir(opts), file);
    // Bounded fd read (W1-m TOCTOU residual, 2026-12-21): the old
    // stat-then-whole-read let a file that grows after stat — or
    // lies about its stat size (procfs) — load whole past the cap
    // before any refusal. Oversize now refuses by name after at
    // most cap+1 bytes; non-regular/unreadable refuse by name.
    const bounded = readTextFileBounded(path, USER_THEME_MAX_BYTES);
    if (!bounded.ok) {
      return refuse(
        bounded.reason === "too_large"
          ? `over ${USER_THEME_MAX_BYTES}-byte cap (${bounded.size ?? USER_THEME_MAX_BYTES + 1} bytes)`
          : "unreadable",
      );
    }
    const raw = bounded.text;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return refuse("malformed JSON");
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return refuse("not a JSON object");
    const obj = parsed as Record<string, unknown>;
    const keys = Object.keys(obj);
    const extra = keys.filter((k) => !(THEME_FIELDS as readonly string[]).includes(k));
    if (extra.length) return refuse(`unexpected field(s): ${extra.sort().join(", ")} (colours only)`);
    const missing = THEME_FIELDS.filter((k) => !(k in obj));
    if (missing.length) return refuse(`missing field(s): ${missing.join(", ")}`);
    const name = obj["name"];
    if (typeof name !== "string" || !THEME_NAME_RE.test(name)) return refuse("invalid name (letters/digits/_/-, max 32, starts with a letter)");
    const id = name.toLowerCase();
    if (Object.hasOwn(PALETTES, id)) return refuse(`name "${name}" collides with a builtin theme`);
    if (seen.has(id)) return refuse(`duplicate theme name "${name}" (first file wins)`);
    const palette = { name } as ColorPalette;
    for (const field of THEME_FIELDS.slice(1)) {
      const value = obj[field];
      if (typeof value !== "string" || !THEME_HEX_RE.test(value)) return refuse(`field "${field}" is not strict #rrggbb hex`);
      palette[field] = value.toLowerCase();
    }
    if (contrast(palette.foreground, palette.background) < USER_THEME_CONTRAST_FLOOR) {
      return refuse(`foreground/background contrast below ${USER_THEME_CONTRAST_FLOOR}:1 floor`);
    }
    seen.add(id);
    themes.push(palette);
  });
  return { themes, problems };
}

export function getPalette(name: string, opts: UserThemeOptions = {}): ColorPalette {
  const id = renderStr(name).toLowerCase();
  // hasOwn: "__proto__"/"constructor" resolved through the prototype
  // chain to inherited values, not palettes (probe-proven 2026-12-24).
  if (Object.hasOwn(PALETTES, id)) return PALETTES[id]!;
  return loadUserThemes(opts).themes.find((t) => t.name.toLowerCase() === id) ?? PALETTES["stone"]!;
}

export function listPalettes(opts: UserThemeOptions = {}): ColorPalette[] {
  return [...Object.values(PALETTES), ...loadUserThemes(opts).themes];
}

/** Box render bounds (W1-m residual, PROVISIONAL): title/content were
 *  echoed whole and every line padded to the widest, so one 10K line
 *  among 1,000 short ones rendered 10,035,016 chars (proven live
 *  2026-12-22). Title caps at the shared 512 field cap, lines at
 *  4,096 chars x 200 lines; truncation/omission named, normal boxes
 *  byte-identical, hostile shapes render. */
export const BOX_LINE_MAX_CHARS = 4096;
export const BOX_LINES_MAX = 200;

export function formatBox(title: string, content: string, style: UiConfig["borderStyle"] = "rounded"): string {
  title = capRenderField(title);
  const rawLines = renderStr(content).split("\n");
  const lines = rawLines.slice(0, BOX_LINES_MAX).map((l) => capRenderField(l, BOX_LINE_MAX_CHARS));
  const omitted = renderOmitted(rawLines.length, lines.length, "lines");
  if (omitted) lines.push(omitted);
  content = lines.join("\n");
  if (style === "none") return `[${title}]\n${content}`;
  const h = style === "double" ? "═" : style === "single" ? "─" : "─";
  const tl = style === "double" ? "╔" : style === "rounded" ? "╭" : "┌";
  const tr = style === "double" ? "╗" : style === "rounded" ? "╮" : "┐";
  const bl = style === "double" ? "╚" : style === "rounded" ? "╰" : "└";
  const br = style === "double" ? "╝" : style === "rounded" ? "╯" : "┘";
  const v = style === "double" ? "║" : "│";

  const maxLen = Math.max(title.length + 2, ...lines.map((l) => l.length));
  const top = `${tl} ${title} ` + h.repeat(Math.max(0, maxLen - title.length - 1)) + ` ${tr}`;
  const body = lines.map((l) => `${v} ${l.padEnd(maxLen)} ${v}`).join("\n");
  const bottom = `${bl} ` + h.repeat(maxLen + 2) + ` ${br}`;
  return [top, body, bottom].join("\n");
}

/**
 * P10.5 plain-by-default switches (director order 2026-12-16, source
 * docs/muse/RA-DAILY-DRIVER-UX-V2.md): no default splash, hieroglyphs,
 * or theatrical god-names on default surfaces; Egyptian styling is
 * opt-in only. Pure + env-injected so every surface tests the same gate.
 */
const truthy = (v: string | undefined) => v === "1" || v === "true";

/**
 * Config opt-ins for a gate call (P10.5 slice 3). An explicitly passed
 * config wins; otherwise the ra.json `ui.*` opt-ins are consulted ONLY
 * when the caller is on the real process env — callers injecting a
 * synthetic env (tests, recorded lanes) stay hermetic and env-only
 * unless they pass config themselves. Precedence (PROVISIONAL):
 * explicit env > config > plain default; empty env value = unset.
 */
function gateConfig(
  env: Record<string, string | undefined>,
  config: UiOptInConfig | null | undefined,
): UiOptInConfig {
  if (config !== undefined) return config ?? {};
  try { return env === process.env ? loadUiOptIns(env) : {}; } catch { return {}; }
}

/** Entry bounds (W1-m, 2026-12-24; PROVISIONAL): env/config were
 *  read directly — null/getter/Proxy env or config raw-threw out of
 *  egyptianStylingEnabled/splashEnabled/roleDisplayName/
 *  levelDisplayName, and a non-string env value blocked the config
 *  opt-in (probe-proven). Unreadable/non-string reads as unset;
 *  process.env identity still gates config opt-ins; normal gates
 *  byte-identical. */
const envFlag = (env: unknown, key: string): string | undefined => {
  const v = safeGet(env, key);
  return typeof v === "string" && v !== "" ? v : undefined;
};

/** Egyptian styling (hieroglyphs, god-name display) — opt-in only
 *  (RA_EGYPTIAN=1, or `ui.egyptian: true` in ra.json). */
export function egyptianStylingEnabled(
  env: Record<string, string | undefined> = process.env,
  config?: UiOptInConfig | null,
): boolean {
  const flag = envFlag(env, "RA_EGYPTIAN");
  if (flag !== undefined) return truthy(flag);
  return safeGet(gateConfig(env, config), "egyptian") === true;
}

/**
 * Startup splash — OFF by default (no startup delay/animation).
 * Opt in with RA_SPLASH=1 or `ui.splash: true` in ra.json;
 * RA_NO_SPLASH (any non-empty value) always force-off, winning over
 * env opt-in and config alike (pre-P10.5 escape hatch preserved).
 */
export function splashEnabled(
  env: Record<string, string | undefined> = process.env,
  config?: UiOptInConfig | null,
): boolean {
  if (envFlag(env, "RA_NO_SPLASH") !== undefined) return false;
  const flag = envFlag(env, "RA_SPLASH");
  if (flag !== undefined) return truthy(flag);
  return safeGet(gateConfig(env, config), "splash") === true;
}

/**
 * Plain functional display names for the pipeline roles. The god-names
 * remain the persisted keys (agent files, config, stage records) —
 * this is display layer only; RA_EGYPTIAN=1 restores god-name display.
 */
export const ROLE_DISPLAY_NAMES: Record<string, string> = {
  thoth: "planner",
  ptah: "builder",
  maat: "reviewer",
  sekhmet: "adversarial reviewer",
  seshat: "documenter",
  osiris: "fixer",
  anubis: "orchestrator",
  isis: "researcher",
  horus: "quick tasks",
};

export function roleDisplayName(
  role: string,
  env: Record<string, string | undefined> = process.env,
  config?: UiOptInConfig | null,
): string {
  // hasOwn lookup: "__proto__"/"constructor" returned inherited
  // non-strings (probe-proven 2026-12-24). Unknown-role passthrough
  // stays untouched by pin (plain-defaults); render callers cap.
  role = renderStr(role);
  if (egyptianStylingEnabled(env, config)) return role;
  const key = role.toLowerCase();
  return Object.hasOwn(ROLE_DISPLAY_NAMES, key) ? ROLE_DISPLAY_NAMES[key]! : role;
}

/**
 * Reverse of ROLE_DISPLAY_NAMES for user input: a plain functional name
 * typed by the user ("agent:planner", MoA --roles builder) resolves to
 * the persisted god-name key. Old god-names keep working (returned
 * as-is, lowercased); an exact known role always wins over the alias
 * map so a custom agent literally named "planner" is never shadowed.
 * Multi-word display names accept hyphen/underscore/space separators.
 */
export function roleKeyFromDisplayName(
  name: string,
  knownRoles?: Iterable<string>,
): string {
  const key = renderStr(name).trim().toLowerCase();
  if (!key) return key;
  if (knownRoles && typeof knownRoles !== "string") {
    // Hostile iterables/elements raw-threw (probe-proven 2026-12-24);
    // junk elements read as absent, scan capped like safeKeys.
    try {
      let scanned = 0;
      for (const known of knownRoles) {
        if (++scanned > 4096) break;
        if (typeof known === "string" && known.toLowerCase() === key) return known;
      }
    } catch { /* unreadable roster reads as absent */ }
  }
  if (Object.hasOwn(ROLE_DISPLAY_NAMES, key)) return key; // old god-name input
  const normalized = key.replace(/[-_]+/g, " ");
  for (const [role, display] of Object.entries(ROLE_DISPLAY_NAMES)) {
    if (display === normalized) return role;
  }
  return key;
}

/**
 * Plain functional labels for the five intelligence levels (P10.5
 * small slice 2, PROVISIONAL wording — director eyeball is the craft
 * gate). Level keys (scarab/anubis/horus/thoth/ra) remain the config
 * keys in ra.json `intelligence.tiers` and in every persisted record;
 * this is display layer only, RA_EGYPTIAN=1 restores god-name display.
 * Note level "anubis" (small model) is a different axis from role
 * "anubis" (orchestrator) — hence separate maps.
 */
export const LEVEL_DISPLAY_NAMES: Record<string, string> = {
  scarab: "tools only",
  anubis: "small model",
  horus: "standard",
  thoth: "strong",
  ra: "frontier",
};

export function levelDisplayName(
  level: string,
  env: Record<string, string | undefined> = process.env,
  config?: UiOptInConfig | null,
): string {
  level = renderStr(level);
  if (egyptianStylingEnabled(env, config)) return level;
  const key = level.toLowerCase();
  return Object.hasOwn(LEVEL_DISPLAY_NAMES, key) ? LEVEL_DISPLAY_NAMES[key]! : level;
}

/**
 * Parse a user-typed intelligence level: old god-names, plain labels,
 * and L0–L4 all resolve to the canonical config key; anything else is
 * null (never guess). Case/space/hyphen-insensitive.
 */
export function parseLevelName(input: string): string | null {
  const key = renderStr(input).trim().toLowerCase().replace(/[-_]+/g, " ");
  if (!key) return null;
  if (Object.hasOwn(LEVEL_DISPLAY_NAMES, key)) return key; // old god-name input
  const byIndex = ["scarab", "anubis", "horus", "thoth", "ra"];
  const indexMatch = /^l\s*([0-4])$/.exec(key);
  if (indexMatch) return byIndex[Number(indexMatch[1])];
  for (const [level, display] of Object.entries(LEVEL_DISPLAY_NAMES)) {
    if (display === key) return level;
  }
  return null;
}
