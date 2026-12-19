// src/ui.ts — UI customization and color palettes (pure, testable)

import { loadUiOptIns, type UiOptInConfig } from "./config.ts";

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
  switch (kind) {
    case "ok": return palette.success;
    case "warn": return palette.warning;
    case "error": return palette.error;
    case "busy": return palette.accent;
    default: return palette.muted; // info
  }
}

export function getPalette(name: string): ColorPalette {
  return PALETTES[name.toLowerCase()] ?? PALETTES["stone"];
}

export function listPalettes(): ColorPalette[] {
  return Object.values(PALETTES);
}

export function formatBox(title: string, content: string, style: UiConfig["borderStyle"] = "rounded"): string {
  if (style === "none") return `[${title}]\n${content}`;
  const h = style === "double" ? "═" : style === "single" ? "─" : "─";
  const tl = style === "double" ? "╔" : style === "rounded" ? "╭" : "┌";
  const tr = style === "double" ? "╗" : style === "rounded" ? "╮" : "┐";
  const bl = style === "double" ? "╚" : style === "rounded" ? "╰" : "└";
  const br = style === "double" ? "╝" : style === "rounded" ? "╯" : "┘";
  const v = style === "double" ? "║" : "│";

  const lines = content.split("\n");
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
  return env === process.env ? loadUiOptIns(env) : {};
}

/** Egyptian styling (hieroglyphs, god-name display) — opt-in only
 *  (RA_EGYPTIAN=1, or `ui.egyptian: true` in ra.json). */
export function egyptianStylingEnabled(
  env: Record<string, string | undefined> = process.env,
  config?: UiOptInConfig | null,
): boolean {
  if (env.RA_EGYPTIAN !== undefined && env.RA_EGYPTIAN !== "") {
    return truthy(env.RA_EGYPTIAN);
  }
  return gateConfig(env, config).egyptian === true;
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
  if (env.RA_NO_SPLASH !== undefined && env.RA_NO_SPLASH !== "") return false;
  if (env.RA_SPLASH !== undefined && env.RA_SPLASH !== "") {
    return truthy(env.RA_SPLASH);
  }
  return gateConfig(env, config).splash === true;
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
  if (egyptianStylingEnabled(env, config)) return role;
  return ROLE_DISPLAY_NAMES[role.toLowerCase()] ?? role;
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
  const key = name.trim().toLowerCase();
  if (!key) return key;
  if (knownRoles) {
    for (const known of knownRoles) {
      if (known.toLowerCase() === key) return known;
    }
  }
  if (ROLE_DISPLAY_NAMES[key]) return key; // old god-name input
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
  if (egyptianStylingEnabled(env, config)) return level;
  return LEVEL_DISPLAY_NAMES[level.toLowerCase()] ?? level;
}

/**
 * Parse a user-typed intelligence level: old god-names, plain labels,
 * and L0–L4 all resolve to the canonical config key; anything else is
 * null (never guess). Case/space/hyphen-insensitive.
 */
export function parseLevelName(input: string): string | null {
  const key = input.trim().toLowerCase().replace(/[-_]+/g, " ");
  if (!key) return null;
  if (LEVEL_DISPLAY_NAMES[key]) return key; // old god-name input
  const byIndex = ["scarab", "anubis", "horus", "thoth", "ra"];
  const indexMatch = /^l\s*([0-4])$/.exec(key);
  if (indexMatch) return byIndex[Number(indexMatch[1])];
  for (const [level, display] of Object.entries(LEVEL_DISPLAY_NAMES)) {
    if (display === key) return level;
  }
  return null;
}
