// P12.4 — central FEVERBUG brand registry.
//
// Single source of truth for brand identity (display name, command,
// version, author link, theme tokens, asset paths) per
// docs/muse/FEVERBUG-BRAND-AND-MIGRATION.md (director sign-off
// 2026-12-16). Surfaces read identity from here instead of hard-coding
// their own strings, so the staged P12.5 visible-label slices change
// one registry, not every surface independently.
//
// Compatibility law (P12.4): legacy inputs stay valid — `ra` /
// `anubis` launchers, `RA_*` / `ANUBIS_*` env, `~/.ra` state dir,
// project `RA.md`, old schema keys. The registry records those legacy
// identifiers; it never rewrites them. Original version numbers,
// history, and licensing are maintained (version is the existing
// RA_VERSION stardate, not a new scheme). No visible label changes in
// this slice beyond the new `feverbug` launcher dispatching the same
// CLI; restyling surfaces is P12.5, gated on director eyeball.
import { RA_VERSION } from "../../anubis/src/version.ts";

export interface BrandThemeTokens {
  void: string;
  ink: string;
  muted: string;
  panel: string;
  bevel: string;
  /** Brand primary. */
  violet: string;
  /** Active / positive accent (shared with EZpenguin). */
  lime: string;
  /** Info. */
  cyan: string;
  /** Errors. */
  coral: string;
  /** Warning. */
  amber: string;
  cream: string;
  blackInk: string;
  /* Board surface roles (P12.5 slice 11 full theme): every colour
     the Board paints comes from these tokens, dark and light, so
     no surface hard-codes its own palette. Text pairings are
     AA-pinned (>= 4.5:1, computed) in board-feverbug tests. */
  panel2: string;
  panel3: string;
  line: string;
  lineSoft: string;
  /** Accent as text/links on surfaces (violet, lifted/deepened). */
  accentText: string;
  /** Text on an accentText/accent fill. */
  onAccent: string;
  ok: string;
  err: string;
  run: string;
  saved: string;
  /** Code/diff surface. */
  diff: string;
}

export interface BrandRegistry {
  /** Display wordmark. */
  displayName: string;
  /** Prose form. */
  proseName: string;
  /** Primary command. `fb` is NOT registered: collision-unchecked. */
  command: string;
  /** Legacy commands that must keep working (never removed here). */
  legacyCommands: readonly string[];
  /** Former name, for "formerly RA" migration docs. */
  formerly: string;
  author: string;
  authorLink: string;
  tagline: string;
  secondaryLine: string;
  /** Existing version scheme, maintained unchanged. */
  version: string;
  /** Functional role names for normal UI (internal ids stay stable). */
  roles: readonly string[];
  theme: { dark: BrandThemeTokens; light: BrandThemeTokens & { canvas: string } };
  assets: {
    /** Concept mood board — NOT the final logo (P12.5 production assets). */
    concept: string;
    brandDoc: string;
    inventoryDoc: string;
  };
  /** Backward-compatible legacy inputs, recorded not rewritten. */
  compat: {
    envPrefixes: readonly string[];
    stateDir: string;
    projectFile: string;
    configFiles: readonly string[];
  };
}

export const BRAND: BrandRegistry = Object.freeze({
  displayName: "FEVERBUG",
  proseName: "FeverBug",
  command: "feverbug",
  legacyCommands: Object.freeze(["ra", "anubis"]),
  formerly: "RA",
  author: "FeverDream.dev",
  authorLink: "https://feverdream.dev",
  tagline: "Code like it's 1999. Think like it's tomorrow.",
  secondaryLine: "Your machine. Your rules.",
  version: RA_VERSION,
  roles: Object.freeze([
    "Planner",
    "Builder",
    "Verifier",
    "Reviewer",
    "Researcher",
    "Memory",
    "Router",
  ]),
  theme: Object.freeze({
    dark: Object.freeze({
      void: "#111019",
      ink: "#F1EFE7",
      muted: "#B4B1C5",
      panel: "#1B1928",
      bevel: "#3D3752",
      violet: "#AC91FF",
      lime: "#CAFF16",
      cyan: "#70F4DA",
      coral: "#FF6D85",
      amber: "#FFCB68",
      cream: "#E8DFC7",
      blackInk: "#121117",
      panel2: "#232033",
      panel3: "#2C2845",
      line: "#4A4370",
      lineSoft: "#332E4F",
      accentText: "#C9B8FF",
      onAccent: "#121117",
      ok: "#CAFF16",
      err: "#FF6D85",
      run: "#FFCB68",
      saved: "#70F4DA",
      diff: "#0B0A12",
    }),
    // Calm light twin (P12.5 slice 11): cream canvas, deep-violet
    // accent text, lime kept as the pressed/active fill only (lime
    // as text on cream would fail AA; deepened functional tones
    // carry text). Same identity, readable in daylight.
    light: Object.freeze({
      canvas: "#F5F2E8",
      void: "#F5F2E8",
      ink: "#121117",
      muted: "#45415C",
      panel: "#FFFDF6",
      bevel: "#8A7FA8",
      violet: "#4A2BC4",
      lime: "#CAFF16",
      cyan: "#0B6B5C",
      coral: "#B4233A",
      amber: "#7A4D00",
      cream: "#E8DFC7",
      blackInk: "#121117",
      panel2: "#EFE9DA",
      panel3: "#E6DEC9",
      line: "#8A7FA8",
      lineSoft: "#C9BFD8",
      accentText: "#4A2BC4",
      onAccent: "#FFFFFF",
      ok: "#3F6B00",
      err: "#B4233A",
      run: "#7A4D00",
      saved: "#0B5E73",
      diff: "#EFE9DA",
    }),
  }),
  assets: Object.freeze({
    concept: "docs/muse/assets/feverbug-brand-concept.webp",
    brandDoc: "docs/muse/FEVERBUG-BRAND-AND-MIGRATION.md",
    inventoryDoc: "docs/FEVERBUG-BRAND-INVENTORY.md",
  }),
  compat: Object.freeze({
    envPrefixes: Object.freeze(["RA_", "ANUBIS_"]),
    stateDir: "~/.ra",
    projectFile: "RA.md",
    configFiles: Object.freeze(["ra.json", "anubis.json"]),
  }),
});

/**
 * Which command name invoked the CLI, normalised from an argv[1]-style
 * path. Returns the brand command, a legacy command, or null for
 * anything else (direct `bun ra/src/cli.ts`, tests, unknown wrappers) —
 * callers must treat null as legacy behaviour, never guess FEVERBUG.
 */
export function invokedCommand(argv1: string | undefined): string | null {
  if (!argv1) return null;
  const base = argv1.replace(/\\/g, "/").split("/").pop() ?? "";
  const name = base.replace(/\.(cmd|bat|exe|sh)$/i, "").toLowerCase();
  if (name === BRAND.command) return BRAND.command;
  if (BRAND.legacyCommands.includes(name)) return name;
  return null;
}

/** True only when invoked as the new `feverbug` command. */
export function invokedAsFeverbug(argv1: string | undefined): boolean {
  return invokedCommand(argv1) === BRAND.command;
}
