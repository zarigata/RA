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
  buildBoardState,
  CLIENT_JS,
  renderBoard,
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
