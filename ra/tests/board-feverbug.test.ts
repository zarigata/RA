// tests/board-feverbug.test.ts — P12.5 slice 1 (2026-12-16): first
// staged FEVERBUG visible-label/theme slice, Board chrome only.
// Pins: title/meta/h1/sub/footer/health/connection wording sourced
// from the BRAND registry (not hard-coded copies), honest
// "formerly RA" migration note, plain-words promise kept, Egyptian
// hieroglyph still opt-in only, FEVERBUG accent tokens confined to
// header/brand-mark/mode-toggle, and WCAG AA contrast (>= 4.5:1,
// computed) for every new text/background pairing as rendered.

import { describe, expect, test } from "bun:test";
import { BRAND } from "../src/brand.ts";
import { plainCostClass } from "../src/server/board-workflow.ts";
import { showBoardSkill } from "../src/server/board-skills-show.ts";
import { plainMessageText, plainSkillSource } from "../src/server/plain-words.ts";
import { plainRole } from "../src/server/transcript.ts";

import {
  AgentTreeStore,
  BOARD_CSS,
  BOARD_FAVICON_SVG,
  BOARD_THEME_COLOR,
  BOARD_THEME_COLOR_CRT,
  BOARD_THEME_COLOR_LIGHT,
  buildBoardState,
  CLIENT_JS,
  renderBoard,
  THEME_INIT_JS,
} from "../src/server/web.ts";

function html(mode: "starter" | "advanced" = "starter", egyptian = false): string {
  const state = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp", null, null);
  return renderBoard(state, { mode, egyptian });
}

function cssVars(): Record<string, string> {
  const root = BOARD_CSS.slice(BOARD_CSS.indexOf(":root{"), BOARD_CSS.indexOf("}", BOARD_CSS.indexOf(":root{")));
  const vars: Record<string, string> = {};
  for (const m of root.matchAll(/--([\w-]+):(#[0-9a-fA-F]{6})/g)) vars[m[1]!] = m[2]!;
  return vars;
}

function luminance(hex: string): number {
  const channel = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe("FEVERBUG Board chrome (P12.5 slice 1)", () => {
  test("title + meta description from registry, formerly note, plain-words promise", () => {
    const page = html();
    expect(page).toContain(`<title>${BRAND.displayName} Board — formerly ${BRAND.formerly}</title>`);
    expect(page).toContain(
      `<meta name="description" content="${BRAND.displayName} Board (formerly ${BRAND.formerly}) — build in plain words, or open every dial.">`,
    );
    expect(page).not.toContain("Relic Agent");
    expect(page).not.toContain("<title>RA Board");
  });

  test("h1 wordmark + beetle mark + sub-line with formerly note", () => {
    const page = html();
    expect(page).toContain(`>${BRAND.displayName} <span class="brand-board">Board</span></h1>`);
    expect(page).toContain('<svg class="brand-mark"');
    expect(page).toContain('aria-hidden="true" focusable="false"');
    expect(page).toContain(
      `${BRAND.proseName} <span class="formerly">(formerly ${BRAND.formerly})</span> — build in plain words, or open every dial`,
    );
  });

  test("footer starter + advanced brand mentions, formerly note", () => {
    const page = html();
    expect(page).toContain(`${BRAND.displayName} Board (formerly ${BRAND.formerly}) · Starter keeps it in plain words`);
    expect(page).toContain(`talks only to ${BRAND.proseName} running on your own computer`);
    expect(page).toContain(`${BRAND.displayName} Board (formerly ${BRAND.formerly}) · Starter for plain words, Advanced for the full control plane`);
    expect(page).not.toContain("RA Board ·");
  });

  test("health + connection chrome say FeverBug (server render and client JS)", () => {
    expect(html()).toContain(`<span id="health">Connected to ${BRAND.proseName} on this computer</span>`);
    expect(html("advanced")).toContain('<span id="health">daemon pid ');
    expect(CLIENT_JS).toContain(`'Connected to ${BRAND.proseName} on this computer'`);
    expect(CLIENT_JS).toContain(`'${BRAND.proseName} stopped.'`);
    expect(CLIENT_JS).toContain(`'${BRAND.proseName} stopped on this computer'`);
    const page = html();
    expect(page).toContain(`lost its connection to ${BRAND.proseName} on this computer`);
    expect(page).toContain(`${BRAND.proseName} stopped on this computer, so this page will not update`);
    expect(page).not.toContain("Connected to RA");
  });

  test("Egyptian hieroglyph opt-in preserved, absent by default", () => {
    expect(html()).not.toMatch(/[\u{13000}-\u{1342F}]/u);
    const egyptian = html("starter", true);
    expect(egyptian).toContain('<span class="eye" aria-hidden="true">𓂀</span> ');
    expect(egyptian).toContain(`>${BRAND.displayName} <span class="brand-board">Board</span></h1>`);
  });

  test("accent tokens are the registry tokens, confined to chrome selectors", () => {
    const vars = cssVars();
    expect(vars["brand-violet"]!.toUpperCase()).toBe(BRAND.theme.dark.violet);
    expect(vars["brand-lime"]!.toUpperCase()).toBe(BRAND.theme.dark.lime);
    expect(vars["brand-cyan"]!.toUpperCase()).toBe(BRAND.theme.dark.cyan);
    expect(vars["brand-void"]!.toUpperCase()).toBe(BRAND.theme.dark.void);
    expect(vars["brand-black"]!.toUpperCase()).toBe(BRAND.theme.dark.blackInk);
    expect(BOARD_CSS).toContain("header{display:flex;align-items:center;gap:var(--s4);padding:var(--s3) var(--s5);border-bottom:2px solid var(--brand-violet)");
    expect(BOARD_CSS).toContain('.mode-toggle{display:inline-flex;border:1px solid var(--brand-violet)');
    expect(BOARD_CSS).toContain('.mode-toggle button[aria-pressed="true"]{background:var(--brand-lime);color:var(--brand-black)}');
    // No texture/scanline treatment introduced over text surfaces.
    expect(BOARD_CSS.toLowerCase()).not.toContain("scanline");
    expect(BOARD_CSS).toContain("@media (prefers-reduced-motion: reduce)");
  });

  test("favicon is the FEVERBUG beetle in registry tokens", () => {
    for (const token of [BRAND.theme.dark.void, BRAND.theme.dark.violet, BRAND.theme.dark.lime, BRAND.theme.dark.cyan]) {
      expect(BOARD_FAVICON_SVG).toContain(token);
    }
    expect(BOARD_FAVICON_SVG).toContain("<ellipse");
    expect(BOARD_FAVICON_SVG.length).toBeLessThan(1024);
  });

  test("AA contrast >= 4.5:1 for every new text/background pairing as rendered", () => {
    const vars = cssVars();
    // [fg, bg] as rendered: h1 "Board" + eye (violet on header bg),
    // formerly note (cyan on bg), pressed mode button (black on
    // lime), unpressed mode button (dim on panel, unchanged pairing
    // re-pinned beside the new pressed state), sub/footer/health
    // (dim on bg), h1 wordmark (text on bg).
    const pairs: [string, string][] = [
      ["brand-violet", "bg"],
      ["brand-cyan", "bg"],
      ["brand-black", "brand-lime"],
      ["dim", "panel"],
      ["dim", "bg"],
      ["text", "bg"],
      ["brand-lime", "bg"],
      ["brand-violet", "panel"],
    ];
    for (const [fg, bg] of pairs) {
      expect(vars[fg], `--${fg} defined`).toBeDefined();
      expect(vars[bg], `--${bg} defined`).toBeDefined();
      expect(contrast(vars[fg]!, vars[bg]!), `--${fg} on --${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("internal ids untouched: routes, state key, env names unchanged", () => {
    const page = html("advanced");
    expect(page).toContain('id="ra-state"');
    expect(page).toContain("<code>/api/events</code>");
    expect(page).toContain("<code>/api/state</code>");
    expect(page).toContain('href="/favicon.svg"');
  });
});

describe("FEVERBUG Board body copy (P12.5 slice 2)", () => {
  const P = BRAND.proseName;

  test("starter body prose says FeverBug, sourced from registry", () => {
    const page = html();
    for (const phrase of [
      `${P} reads your project, makes the change, and checks its own work`,
      `press Improve my words and ${P} will help you sharpen it`,
      `Before ${P} changes files or runs commands, it asks you here first`,
      `<strong>${P} does the work</strong>`,
      `Skills are saved know-how ${P} can follow`,
      `Use this skill and ${P} will follow that recipe`,
      `describe the job and ${P} will use what fits`,
      `Add it below — ${P} checks it first`,
      `Want ${P} to remember your own recipe?`,
      `A workflow is a saved plan ${P} can run for you`,
      `what you asked and what ${P} answered`,
      `Teach ${P} your own recipe`,
      `When should ${P} use it? (optional)`,
      `Instructions for ${P}`,
      `aria-label="${P} needs your okay"`,
    ]) {
      expect(page).toContain(phrase);
    }
  });

  test("advanced body prose + compat paths: FeverBug label, ~/.ra untouched", () => {
    const page = html("advanced");
    expect(page).toContain(`edits the winning ${P}-owned copy`);
    expect(page).toContain("<code>~/.ra/skills</code>");
    expect(page).toContain('id="ra-state"');
  });

  test("no stale RA body phrases remain in server render", () => {
    for (const raw of [html(), html("advanced")]) {
      const page = raw.slice(0, raw.indexOf("<script>"));
      for (const stale of [
        "RA reads your project",
        "RA does the work",
        "know-how RA can follow",
        "plan RA can run",
        "Teach RA your own recipe",
        "Instructions for RA",
        'aria-label="RA needs your okay"',
        "what RA answered",
        "RA-owned copy",
      ]) {
        expect(page).not.toContain(stale);
      }
    }
  });

  test("client JS twins of body phrases carry the registry name", () => {
    expect(CLIENT_JS).toContain(`what ${P} answered`);
    expect(CLIENT_JS).toContain(`and ${P} will help you sharpen it`);
    expect(() => new Function(CLIENT_JS)).not.toThrow();
  });
});

describe("FEVERBUG client dynamic + API plainMessage labels (P12.5 slice 3)", () => {
  const P = BRAND.proseName;

  test("client dynamic strings (toasts/status/empty/aria) say FeverBug", () => {
    for (const phrase of [
      `${P} needs your okay`,
      `Tell ${P} what to build first`,
      `Could not reach ${P} on this computer`,
      `${P} is on it`,
      `Here is what ${P} did`,
      `${P} wants to run a command on this computer`,
      `Built into ${P}`,
      `Only ${P}`,
      `${P} could not open that skill`,
      `${P} could not build that plan`,
      `while ${P} works`,
    ]) {
      expect(CLIENT_JS).toContain(phrase);
    }
    // No stale standalone-RA dynamic phrasing ships to the client.
    expect(CLIENT_JS).not.toMatch(/['"]RA\b/);
    expect(CLIENT_JS).not.toMatch(/\bRA (needs|will|can|cannot|could|is|wants|follows|treats|counts|refuses|never|already|did|has)\b/);
    expect(() => new Function(CLIENT_JS)).not.toThrow();
  });

  test("API plainMessage/plain fields say FeverBug, machine keys unchanged", () => {
    const bad = showBoardSkill(null);
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.error).toBe("skill_show_invalid");
      expect(bad.plainMessage).toContain(`${P} could not tell which skill to open`);
      expect(bad.plainMessage).not.toMatch(/\bRA\b/);
    }
    const hostile = showBoardSkill({ name: "x".repeat(500) });
    expect(hostile.ok).toBe(false);
    if (!hostile.ok) expect(hostile.plainMessage).toContain(`skill name ${P} can open`);
    expect(plainCostClass("live")).toContain(`${P} sets a size limit`);
    expect(plainCostClass("live")).not.toMatch(/\bRA\b/);
    expect(plainRole("assistant")).toBe(P);
    expect(plainRole("user")).toBe("You");
    expect(plainSkillSource("bundled")).toContain(P);
  });

  test("plainMessageText brands upstream raw text, compat ids survive", () => {
    const out = plainMessageText("RA could not read RA.md; set RA_HOME or check ~/.ra first. RA's call.").text;
    expect(out).toContain(`${P} could not read RA.md`);
    expect(out).toContain("RA_HOME");
    expect(out).toContain(".ra in your home folder");
    expect(out).toContain(`${P}'s call`);
    expect(plainMessageText("").text).toBe("");
    expect(plainMessageText(null).text).toBe("");
    expect(plainMessageText(42).text).toBe("");
    expect(plainMessageText("RA ".repeat(5000)).text).not.toMatch(/\bRA\b/);
  });

  test("compat strings unchanged in rendered page + client", () => {
    const page = html("advanced");
    expect(page).toContain('id="ra-state"');
    expect(page).toContain("<code>~/.ra/skills</code>");
    expect(CLIENT_JS).toContain("~/.ra/skill-usage.jsonl");
    expect(BRAND.compat.stateDir).toBe("~/.ra");
    expect(BRAND.compat.projectFile).toBe("RA.md");
    expect(BRAND.compat.envPrefixes).toContain("RA_");
  });
});

describe("FEVERBUG Board full theme (P12.5 slice 11)", () => {
  function themeVars(selector: string): Record<string, string> {
    const start = BOARD_CSS.indexOf(selector + "{");
    expect(start, selector).toBeGreaterThan(-1);
    const block = BOARD_CSS.slice(start, BOARD_CSS.indexOf("}", start));
    const vars: Record<string, string> = {};
    for (const m of block.matchAll(/--([\w-]+):(#[0-9a-fA-F]{6})/g)) vars[m[1]!] = m[2]!;
    return vars;
  }
  const dark = () => themeVars(":root");
  const light = () => themeVars(':root[data-theme="light"]');

  test("default is system: server render, toggle, pre-paint init before style", () => {
    const page = html();
    expect(page).toContain('<html lang="en" data-theme="system">');
    expect(page).toContain('aria-label="Board theme: System follows your computer, or pick Dark, Light, or CRT"');
    expect(page).toContain('id="theme-system" data-theme-choice="system" aria-pressed="true"');
    expect(page).toContain('id="theme-dark" data-theme-choice="dark" aria-pressed="false"');
    expect(page).toContain('id="theme-light" data-theme-choice="light" aria-pressed="false"');
    // Slice 17: CRT exists as opt-in only — never the pressed default.
    expect(page).toContain('id="theme-crt" data-theme-choice="crt" aria-pressed="false"');
    // Init script precedes the stylesheet: no wrong-theme flash.
    expect(page.indexOf(THEME_INIT_JS)).toBeGreaterThan(-1);
    expect(page.indexOf(THEME_INIT_JS)).toBeLessThan(page.indexOf("<style>"));
    expect(BOARD_CSS).toContain("@media (prefers-color-scheme: light)");
    expect(BOARD_CSS).toContain(':root:not([data-theme="dark"]):not([data-theme="light"]):not([data-theme="crt"])');
    expect(BOARD_CSS).toContain("color-scheme:dark");
    expect(BOARD_CSS).toContain("color-scheme:light");
    // No splash/audio by default (CRT opt-in pinned in slice 17).
    expect(page.toLowerCase()).not.toContain("<audio");
  });

  test("toggle persists client-side; system follows OS changes; chrome colour follows", () => {
    expect(CLIENT_JS).toContain("localStorage.setItem('ra-board-theme', c)");
    expect(CLIENT_JS).toContain("localStorage.getItem('ra-board-theme')");
    expect(CLIENT_JS).toContain("matchMedia('(prefers-color-scheme: light)')");
    expect(CLIENT_JS).toContain("addEventListener('change'");
    expect(CLIENT_JS).toContain(BOARD_THEME_COLOR);
    expect(CLIENT_JS).toContain(BOARD_THEME_COLOR_LIGHT);
    expect(BOARD_THEME_COLOR).toBe(BRAND.theme.dark.void.toLowerCase());
    expect(BOARD_THEME_COLOR_LIGHT).toBe(BRAND.theme.light.canvas.toLowerCase());
    expect(() => new Function(CLIENT_JS)).not.toThrow();
    expect(() => new Function(THEME_INIT_JS)).not.toThrow();
  });

  test("hostile stored values fall back to system (validator + init script)", () => {
    const start = CLIENT_JS.indexOf("// board-theme:start");
    const end = CLIENT_JS.indexOf("// board-theme:end");
    const src = CLIENT_JS.slice(start, end);
    const choice = new Function(src + "; return boardThemeChoice;")() as (v: unknown) => string;
    for (const ok of ["system", "dark", "light", "crt"]) expect(choice(ok)).toBe(ok);
    for (const bad of [null, undefined, "", "DARK", " dark ", "CRT", " crt", "crt ", "x".repeat(100000), 42, {}, [], "dark\0light", "crt\0dark"]) {
      expect(choice(bad)).toBe("system");
    }
    const runInit = (stored: string | null, throws = false) => {
      const documentElement: { dataset: Record<string, string> } = { dataset: {} };
      const localStorage = {
        getItem: () => {
          if (throws) throw new Error("denied");
          return stored;
        },
      };
      new Function("localStorage", "document", THEME_INIT_JS)(localStorage, { documentElement });
      return documentElement.dataset.theme;
    };
    expect(runInit("dark")).toBe("dark");
    expect(runInit("light")).toBe("light");
    expect(runInit("crt")).toBe("crt");
    expect(runInit("CRT")).toBe("system");
    expect(runInit(null)).toBe("system");
    expect(runInit("y".repeat(100000))).toBe("system");
    expect(runInit('"><script>alert(1)</script>')).toBe("system");
    expect(runInit("dark", true)).toBe("system");
  });

  test("both themes sourced from registry tokens, no hard-coded palette in CSS", () => {
    const map: [string, (t: typeof BRAND.theme.dark) => string][] = [
      ["bg", (t) => t.void], ["panel", (t) => t.panel], ["panel2", (t) => t.panel2],
      ["panel3", (t) => t.panel3], ["line", (t) => t.line], ["line-soft", (t) => t.lineSoft],
      ["text", (t) => t.ink], ["dim", (t) => t.muted], ["brass", (t) => t.violet],
      ["brass2", (t) => t.accentText], ["on-brass", (t) => t.onAccent], ["ok", (t) => t.ok],
      ["err", (t) => t.err], ["run", (t) => t.run], ["saved", (t) => t.saved],
      ["diff", (t) => t.diff], ["brand-violet", (t) => t.violet], ["brand-lime", (t) => t.lime],
      ["brand-cyan", (t) => t.cyan], ["brand-void", (t) => t.void], ["brand-black", (t) => t.blackInk],
    ];
    for (const [vars, tokens] of [[dark(), BRAND.theme.dark], [light(), BRAND.theme.light], [themeVars(':root[data-theme="crt"]'), BRAND.theme.crt]] as const) {
      for (const [name, pick] of map) {
        expect(vars[name]!.toUpperCase(), `--${name}`).toBe(pick(tokens));
      }
    }
    const registryHex = new Set(
      [...Object.values(BRAND.theme.dark), ...Object.values(BRAND.theme.light), ...Object.values(BRAND.theme.crt)].map((h) => h.toLowerCase()),
    );
    for (const m of BOARD_CSS.matchAll(/#[0-9a-fA-F]{6}\b/g)) {
      expect(registryHex.has(m[0].toLowerCase()), m[0]).toBe(true);
    }
  });

  test("AA contrast >= 4.5:1 for every text pairing in ALL themes (calm dark/light + CRT)", () => {
    const surfaces = ["bg", "panel", "panel2", "panel3", "diff"];
    const textRoles = ["text", "dim", "brass", "brass2", "ok", "err", "run", "saved", "brand-violet", "brand-cyan"];
    for (const vars of [dark(), light(), themeVars(':root[data-theme="crt"]')]) {
      for (const fg of textRoles) {
        for (const bg of surfaces) {
          expect(contrast(vars[fg]!, vars[bg]!), `--${fg} on --${bg}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      // Filled controls: primary/pressed-theme (on-brass), pressed
      // mode + selection (brand-black on lime).
      expect(contrast(vars["on-brass"]!, vars["brass2"]!)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(vars["on-brass"]!, vars["brass"]!)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(vars["brand-black"]!, vars["brand-lime"]!)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("calm surfaces: no texture/gradients over text, code, diff", () => {
    const css = BOARD_CSS.toLowerCase();
    // Slice 17 exception, decoration only: the CRT phosphor strip on
    // the header's bottom edge. Every gradient/repeating occurrence
    // must live inside that one rule; all other surfaces stay flat.
    const strip = css.match(/:root\[data-theme="crt"\] header::after\{[^}]*\}/);
    expect(strip).not.toBeNull();
    const rest = css.replace(strip![0], "");
    for (const banned of ["scanline", "repeating-", "gradient", "backdrop-filter", "background-image"]) {
      expect(rest).not.toContain(banned);
    }
    expect(css).not.toContain("backdrop-filter");
    expect(css).not.toContain("background-image");
    expect(BOARD_CSS).toContain("pre.diff{background:var(--diff);");
    expect(BOARD_CSS).toContain("@media (prefers-reduced-motion: reduce)");
    expect(BOARD_CSS).toContain("@media (forced-colors: active)");
    expect(BOARD_CSS).toContain('.theme-toggle button[aria-pressed="true"]{outline:3px solid Highlight');
    expect(html()).not.toMatch(/[\u{13000}-\u{1342F}]/u);
  });

  test("slice-10 residual: skills-show scripts line says FeverBug via registry", async () => {
    const cli = await Bun.file(new URL("../src/cli.ts", import.meta.url)).text();
    const out = await Bun.file(new URL("../src/cli-output.ts", import.meta.url)).text();
    expect(cli).toContain("formatSkillShowCli(skill, u, BRAND.proseName)");
    expect(out).toContain("never run by ${proseName}");
    expect(cli).not.toContain("never run by RA");
    expect(out).not.toContain("never run by RA");
  });
});

describe("FEVERBUG Board optional EXE/CRT theme (P12.5 slice 17)", () => {
  function crtVars(): Record<string, string> {
    const sel = ':root[data-theme="crt"]';
    const start = BOARD_CSS.indexOf(sel + "{");
    expect(start).toBeGreaterThan(-1);
    const block = BOARD_CSS.slice(start, BOARD_CSS.indexOf("}", start));
    const vars: Record<string, string> = {};
    for (const m of block.matchAll(/--([\w-]+):(#[0-9a-fA-F]{6})/g)) vars[m[1]!] = m[2]!;
    return vars;
  }

  test("calm system default unchanged; CRT is explicit opt-in only", () => {
    const page = html();
    expect(page).toContain('<html lang="en" data-theme="system">');
    expect(page).toContain('id="theme-system" data-theme-choice="system" aria-pressed="true"');
    expect(page).toContain('id="theme-crt" data-theme-choice="crt" aria-pressed="false" aria-label="CRT theme (retro screen)">CRT</button>');
    // Light OS scheme must never override an explicit CRT choice.
    expect(BOARD_CSS).toContain(':root:not([data-theme="dark"]):not([data-theme="light"]):not([data-theme="crt"])');
    expect(BOARD_CSS).toContain(':root[data-theme="crt"]{');
    expect(page.toLowerCase()).not.toContain("<audio");
    expect(page).not.toMatch(/[\u{13000}-\u{1342F}]/u);
  });

  test("CRT persists via the same key; chrome colour follows; hostile falls back", () => {
    expect(CLIENT_JS).toContain("localStorage.setItem('ra-board-theme', c)");
    expect(CLIENT_JS).toContain(BOARD_THEME_COLOR_CRT);
    expect(BOARD_THEME_COLOR_CRT).toBe(BRAND.theme.crt.void.toLowerCase());
    expect(THEME_INIT_JS).toContain("t==='crt'");
    expect(() => new Function(CLIENT_JS)).not.toThrow();
    expect(() => new Function(THEME_INIT_JS)).not.toThrow();
    const runInit = (stored: string | null) => {
      const documentElement: { dataset: Record<string, string> } = { dataset: {} };
      new Function("localStorage", "document", THEME_INIT_JS)(
        { getItem: () => stored },
        { documentElement },
      );
      return documentElement.dataset.theme;
    };
    expect(runInit("crt")).toBe("crt");
    for (const bad of [null, "", "CRT", " crt ", "crt;evil", "z".repeat(100000)]) {
      expect(runInit(bad)).toBe("system");
    }
  });

  test("CRT tokens are registry-sourced; identity anchors kept", () => {
    const vars = crtVars();
    expect(vars["bg"]!.toUpperCase()).toBe(BRAND.theme.crt.void);
    expect(vars["brand-lime"]!.toUpperCase()).toBe(BRAND.theme.crt.lime);
    expect(BRAND.theme.crt.lime).toBe(BRAND.theme.dark.lime);
    expect(BRAND.theme.crt.cyan).toBe(BRAND.theme.dark.cyan);
    expect(Object.isFrozen(BRAND.theme.crt)).toBe(true);
    const registryHex = new Set(
      [...Object.values(BRAND.theme.dark), ...Object.values(BRAND.theme.light), ...Object.values(BRAND.theme.crt)]
        .map((h) => h.toLowerCase()),
    );
    for (const m of BOARD_CSS.matchAll(/#[0-9a-fA-F]{6}\b/g)) {
      expect(registryHex.has(m[0].toLowerCase()), m[0]).toBe(true);
    }
  });

  test("AA contrast >= 4.5:1 for every CRT text pairing incl. lime chrome", () => {
    const vars = crtVars();
    const surfaces = ["bg", "panel", "panel2", "panel3", "diff"];
    const textRoles = ["text", "dim", "brass", "brass2", "ok", "err", "run", "saved", "brand-violet", "brand-cyan", "brand-lime"];
    for (const fg of textRoles) {
      for (const bg of surfaces) {
        expect(contrast(vars[fg]!, vars[bg]!), `--${fg} on --${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    // Filled controls in CRT: pressed theme/mode + selection.
    expect(contrast(vars["brand-black"]!, vars["brand-lime"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(vars["on-brass"]!, vars["brass2"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(vars["on-brass"]!, vars["brass"]!)).toBeGreaterThanOrEqual(4.5);
  });

  test("phosphor flavour on chrome only: no texture/animation over text, forced-colors safe", () => {
    const css = BOARD_CSS.toLowerCase();
    // The only gradient in the sheet is the CRT header-edge strip.
    const gradientRules = [...css.matchAll(/([^{}]+)\{[^}]*gradient[^}]*\}/g)].map((m) => m[1]!.trim());
    expect(gradientRules).toEqual([':root[data-theme="crt"] header::after']);
    // No CRT rule animates; reduced-motion block still present.
    for (const m of BOARD_CSS.matchAll(/:root\[data-theme="crt"\][^{]*\{([^}]*)\}/g)) {
      expect(m[1]).not.toContain("animation");
      expect(m[1]).not.toContain("transition");
    }
    expect(BOARD_CSS).toContain("@media (prefers-reduced-motion: reduce)");
    expect(BOARD_CSS).toContain('@media (forced-colors: active)');
    expect(BOARD_CSS).toContain(':root[data-theme="crt"] header::after{display:none}');
    expect(BOARD_CSS).toContain("pre.diff{background:var(--diff);");
    // Narrow: header wraps, theme toggle gets its own row.
    expect(BOARD_CSS).toContain("header{display:flex;");
    expect(BOARD_CSS).toContain("flex-wrap:wrap}");
    expect(BOARD_CSS).toContain(".theme-toggle{order:5}");
  });
});
