// tests/board-forced-colors.test.ts — P9 Board forced-colors
// (Windows High Contrast) support (2026-12-15, captain priority
// rule: a11y above the secret-grammar tail). Measured before the
// fix with Chromium `forced-colors: active` emulation against the
// live daemon: pressed vs unpressed mode-toggle buttons computed
// identical (bg rgb(255,255,255), text rgb(0,0,0), border 0px),
// the palette aria-selected row was indistinguishable from
// unselected rows, and primary Run matched secondary buttons —
// every background/colour-only state vanished. These pins cover
// the exact CSS the browser is served: system colours only inside
// the block, no forced-color-adjust escape hatch, and the normal
// ink/stone/brass rules untouched outside it.

import { describe, expect, test } from "bun:test";
import { AgentTreeStore, buildBoardState, renderBoard, type BoardState } from "../src/server/web.ts";

function controlledState(): BoardState {
  const state = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp");
  state.intelligence = null;
  state.hybridBench = null;
  state.sessions = [];
  state.tree = [];
  state.moa = [];
  state.swarm = [];
  state.providers = { configured: [], rows: [] };
  state.workflowRuns = [];
  state.compare = null;
  state.compareError = null;
  state.tasks = [];
  state.checkpoints = [];
  return state;
}

function styleOf(html: string): string {
  const start = html.indexOf("<style>");
  const end = html.indexOf("</style>", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return html.slice(start + "<style>".length, end);
}

/** The forced-colors block, brace-matched (rules nest one level). */
function forcedBlock(css: string): string {
  const start = css.indexOf("@media (forced-colors: active){");
  expect(start).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = start; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(start, i + 1);
  }
  throw new Error("unterminated forced-colors block");
}

const starterCss = styleOf(renderBoard(controlledState()));
const advancedCss = styleOf(renderBoard(controlledState(), { mode: "advanced" }));
const block = forcedBlock(starterCss);
const normalCss = starterCss.replace(block, "");

describe("forced-colors block (served CSS)", () => {
  test("present exactly once, identical in starter and advanced", () => {
    expect(starterCss.split("@media (forced-colors: active)").length - 1).toBe(1);
    expect(forcedBlock(advancedCss)).toBe(block);
  });

  test("comes after the base rules it restates (cascade order)", () => {
    const at = starterCss.indexOf("@media (forced-colors: active)");
    expect(at).toBeGreaterThan(starterCss.indexOf('.mode-toggle button[aria-pressed="true"]{background:var(--brass2)'));
    expect(at).toBeGreaterThan(starterCss.indexOf('#palette-list li[aria-selected="true"]{background:var(--panel3)'));
    expect(at).toBeGreaterThan(starterCss.indexOf(".btn-primary{background:var(--brass2)"));
  });

  test("pressed mode is Highlight, not background-only brass", () => {
    expect(block).toContain(
      '.mode-toggle button[aria-pressed="true"]{outline:3px solid Highlight;outline-offset:-3px;font-weight:700;text-decoration:underline}',
    );
  });

  test("palette selection is outlined, backdrop does not wash the page", () => {
    expect(block).toContain(
      '#palette-list li[aria-selected="true"]{outline:2px solid Highlight;outline-offset:-2px;font-weight:700;text-decoration:underline}',
    );
    expect(block).toContain("#palette-backdrop{background:transparent}");
    // Chromium forced-colors backplate bars HighlightText glyphs
    // (measured) — no rule may pair text with a Highlight fill.
    expect(block).not.toMatch(/:HighlightText/);
  });

  test("primary action and focus get non-colour weight", () => {
    expect(block).toContain(".btn-primary{border:2px solid ButtonText;outline:1px solid ButtonText;outline-offset:2px}");
    expect(block).toContain(":focus-visible{outline:3px solid Highlight;outline-offset:2px}");
    expect(block).toContain(".skip-link:focus{outline:3px solid Highlight;outline-offset:-3px;text-decoration:underline}");
    expect(block).toContain(".btn[disabled]{color:GrayText;border-color:GrayText}");
  });

  test("status dots, lane fill, diff and changed rows keep a cue", () => {
    expect(block).toContain(".dot{border:1px solid CanvasText;background:Canvas}");
    expect(block).toContain(".dot-running{background:Highlight}");
    expect(block).toContain(".dot-done{background:CanvasText}");
    expect(block).toContain(".dot-error,.dot-cancelled{border-width:2px;border-radius:0}");
    expect(block).toContain(".lane-bar>i{background:Highlight}");
    expect(block).toContain(".lane-bar.hot>i{background:CanvasText}");
    expect(block).toContain(".diff-add{text-decoration:underline}");
    expect(block).toContain(".diff-remove{text-decoration:underline dotted}");
    expect(block).toContain("tr.row-changed{outline:1px solid Highlight;outline-offset:-1px}");
  });

  test("system colours only inside the block — no author palette leaks in", () => {
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(block).not.toContain("var(--");
    expect(block).not.toMatch(/rgba?\(/);
    expect(block).not.toMatch(/hsla?\(/);
  });

  test("no forced-color-adjust escape hatch anywhere", () => {
    expect(starterCss).not.toMatch(/forced-color-adjust\\s*:/);
    expect(advancedCss).not.toMatch(/forced-color-adjust\\s*:/);
  });

  test("normal-mode rules outside the block: FEVERBUG toggle accent (P12.5), rest ink/stone/brass untouched", () => {
    expect(normalCss).toContain('.mode-toggle button[aria-pressed="true"]{background:var(--brand-lime);color:var(--brand-black)}');
    expect(normalCss).toContain('#palette-list li[aria-selected="true"]{background:var(--panel3);color:var(--text)}');
    expect(normalCss).toContain(".btn-primary{background:var(--brass2);border-color:var(--brass2);color:var(--on-brass)}");
    expect(normalCss).toContain(":focus-visible{outline:2px solid var(--brass2);outline-offset:2px;border-radius:2px}");
    expect(normalCss).not.toContain("Highlight");
    expect(normalCss).not.toContain("CanvasText");
  });

  test("hostile state (empty + huge) still serves the block exactly once", () => {
    const empty = styleOf(renderBoard(controlledState()));
    expect(empty.split("@media (forced-colors: active)").length - 1).toBe(1);
    const huge = controlledState();
    huge.tasks = [{
      id: "t-huge", title: "x".repeat(200_000), status: "done",
      startedAt: 0, durationMs: 1, nodes: 1, tokensIn: 0, tokensOut: 0,
      costUsd: 0, reuse: 0, tests: "pass",
    }];
    const hugeCss = styleOf(renderBoard(huge, { mode: "advanced" }));
    expect(hugeCss.split("@media (forced-colors: active)").length - 1).toBe(1);
    expect(forcedBlock(hugeCss)).toBe(block);
  });
});
