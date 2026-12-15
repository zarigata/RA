// tests/board-table-scroll.test.ts — P9 Board narrow table scroll
// regions (2026-12-14, captain priority rule: a11y/narrow craft
// above the secret-grammar tail). Measured before the fix at 390px
// Advanced: 5 table sections scrolled inside the whole <section>
// (scrollW 656-4,533 vs clientW 362), the heading shifted 294px on
// a 300px scroll, the row-identity first column scrolled off, and
// no scroll region was keyboard-focusable. The pure helpers are
// extracted from the served client JS and hostile-tested directly,
// so the pins cover the exact code the browser runs.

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

const starterHtml = renderBoard(controlledState());
const advancedHtml = renderBoard(controlledState(), { mode: "advanced" });

function clientJs(html: string): string {
  const start = html.lastIndexOf("<script>");
  const end = html.lastIndexOf("</script>");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return html.slice(start + "<script>".length, end);
}

type Label = (heading: unknown, index: unknown) => string;
type Edges = (
  scrollLeft: unknown,
  scrollWidth: unknown,
  clientWidth: unknown,
) => { moreLeft: boolean; moreRight: boolean };

function extractHelpers(html: string): { label: Label; edges: Edges } {
  const js = clientJs(html);
  const start = js.indexOf("function tableScrollLabel");
  const end = js.indexOf("// table-scroll:end", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const factory = new Function(
    `${js.slice(start, end)}\nreturn { label: tableScrollLabel, edges: scrollEdgeState };`,
  ) as () => { label: Label; edges: Edges };
  const helpers = factory();
  expect(typeof helpers.label).toBe("function");
  expect(typeof helpers.edges).toBe("function");
  return helpers;
}

const { label, edges } = extractHelpers(advancedHtml);

describe("tableScrollLabel (extracted client code)", () => {
  test("heading becomes the region name", () => {
    expect(label("Sessions", 0)).toBe("Sessions table");
    expect(label("Harness matrix and gate", 0)).toBe("Harness matrix and gate table");
  });

  test("later tables in one section are disambiguated by number", () => {
    expect(label("Intelligence", 1)).toBe("Intelligence table 2");
    expect(label("Intelligence", 4)).toBe("Intelligence table 5");
  });

  test("whitespace is normalised, never an empty name", () => {
    expect(label("  Past\n\t tasks  ", 0)).toBe("Past tasks table");
    expect(label("", 0)).toBe("Data table");
    expect(label("   ", 2)).toBe("Data table 3");
    expect(label(null, 0)).toBe("Data table");
    expect(label(undefined, undefined)).toBe("Data table");
    expect(label(42, "x")).toBe("Data table");
    expect(label({}, [])).toBe("Data table");
  });

  test("huge headings are capped, hostile indexes collapse", () => {
    const huge = label("x".repeat(100_000), 0);
    expect(huge.length).toBeLessThanOrEqual(80 + " table".length);
    expect(label("Sessions", -3)).toBe("Sessions table");
    expect(label("Sessions", Number.NaN)).toBe("Sessions table");
    expect(label("Sessions", Number.POSITIVE_INFINITY)).toBe("Sessions table");
    expect(label("Sessions", 1.9)).toBe("Sessions table 2");
  });
});

describe("scrollEdgeState (extracted client code)", () => {
  test("more columns right until scrolled to the end", () => {
    expect(edges(0, 656, 362)).toEqual({ moreLeft: false, moreRight: true });
    expect(edges(294, 656, 362)).toEqual({ moreLeft: true, moreRight: false });
    expect(edges(150, 656, 362)).toEqual({ moreLeft: true, moreRight: true });
  });

  test("table that fits hides nothing", () => {
    expect(edges(0, 362, 362)).toEqual({ moreLeft: false, moreRight: false });
    expect(edges(0, 200, 362)).toEqual({ moreLeft: false, moreRight: false });
  });

  test("sub-pixel slack does not flicker the affordance", () => {
    expect(edges(0.5, 656, 362).moreLeft).toBe(false);
    expect(edges(293.5, 656, 362).moreRight).toBe(false);
  });

  test("hostile geometry collapses to nothing hidden", () => {
    const none = { moreLeft: false, moreRight: false };
    expect(edges(Number.NaN, 656, 362)).toEqual(none);
    expect(edges(0, Number.NaN, 362)).toEqual(none);
    expect(edges(0, 656, Number.NaN)).toEqual(none);
    expect(edges(-50, 656, 362)).toEqual(none);
    expect(edges(0, -656, 362)).toEqual(none);
    expect(edges(0, 656, 0)).toEqual(none);
    expect(edges("10", 656, 362)).toEqual(none);
    expect(edges(null, undefined, {})).toEqual(none);
    expect(edges(0, Number.POSITIVE_INFINITY, 362)).toEqual(none);
  });

  test("huge tables still report honestly", () => {
    expect(edges(0, 1e9, 362)).toEqual({ moreLeft: false, moreRight: true });
    expect(edges(1e9 - 362, 1e9, 362)).toEqual({ moreLeft: true, moreRight: false });
  });
});

describe("served Board carries the scroll-region surface", () => {
  for (const [name, html] of [
    ["starter", starterHtml],
    ["advanced", advancedHtml],
  ] as const) {
    test(`${name}: enhancer wraps tables focusable + labelled, idempotent`, () => {
      const js = clientJs(html);
      expect(js).toContain("function enhanceTableScrollRegions()");
      expect(js).toContain("inner.tabIndex = 0");
      expect(js).toContain("inner.setAttribute('role', 'region')");
      expect(js).toContain("tableScrollLabel(heading, index)");
      expect(js).toContain("clone.querySelectorAll('.kicker, [id$=\"-count\"]')");
      // already-wrapped tables are skipped (SSE re-renders, observer)
      expect(js).toContain("classList.contains('table-scroll-inner')");
      // focus inside a wrapped table survives the move
      expect(js).toContain("refocus.focus({ preventScroll: true })");
      expect(js).toContain("new MutationObserver(() => enhanceTableScrollRegions())");
      expect(js).toContain("window.addEventListener('resize', resyncTableScrollEdges)");
    });

    test(`${name}: CSS scrolls the table, not the section heading`, () => {
      expect(html).toContain(".table-scroll-inner{overflow-x:auto");
      expect(html).toContain(".table-scroll-inner:focus-visible{outline:2px solid var(--brass2)");
      expect(html).toContain('.table-scroll[data-more-right="true"]::after');
      // sticky row-identity column at narrow widths
      expect(html).toContain(
        ".table-scroll th:first-child,.table-scroll td:first-child{position:sticky;left:0",
      );
      // skills prose/path cells wrap with caps (was a 3,389px column)
      expect(html).toContain("#skills-section td:nth-child(2){white-space:normal");
      expect(html).toContain("#skills-section td:nth-child(6){white-space:normal;overflow-wrap:anywhere");
    });
  }

  test("no emoji affordance, no external assets in the new surface", () => {
    const js = clientJs(advancedHtml);
    const start = js.indexOf("// table-scroll:start");
    const end = js.indexOf("resyncTableScrollEdges", start);
    const slice = js.slice(start, end);
    expect(slice).not.toMatch(/https?:\/\//);
    expect(advancedHtml).toContain('content:"›"');
  });
});
