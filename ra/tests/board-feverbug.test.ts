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
