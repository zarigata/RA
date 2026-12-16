// tests/board-moa-narrow.test.ts — P9 Board advanced MoA tables
// narrow viewport (ROADMAP 631, 2026-12-16). The 7-column MoA
// proposals/critics tables used to sideways-scroll inside their
// section at phone width, with Lane/Note far off-screen right, the
// model cell ellipsised, and row identity losable mid-scroll. At
// <=900px each row is now a stacked card (same pattern as skills
// registry 627, harness profiles 628, sessions 629, past-tasks
// 630): same DOM, same exact fields, keyboard order = visual
// order, column names carried on data-label, mission + synthesis
// note intact. MoA is server-rendered only (no client re-render),
// so the pins cover the served CSS + server-rendered rows,
// including hostile shapes (huge agent/model/note wraps
// un-clipped, escaped markup, empty proposals/critics,
// estimated-tokens labelling).

import { describe, expect, test } from "bun:test";
import {
  AgentTreeStore,
  buildBoardState,
  renderBoard,
  type BoardState,
  type MoaBoardView,
} from "../src/server/web.ts";

function controlledState(): BoardState {
  const state = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp");
  state.intelligence = null;
  state.hybridBench = null;
  state.sessions = [];
  state.sessionsTotal = 0;
  state.tree = [];
  state.moa = [];
  state.swarm = [];
  state.providers = { configured: [], rows: [] };
  state.workflowRuns = [];
  state.compare = null;
  state.compareError = null;
  state.tasks = [];
  state.tasksTotal = 0;
  state.checkpoints = [];
  return state;
}

const HUGE_AGENT = "anubis-" + "guardianofthethreshold".repeat(12);
const HUGE_MODEL = "vendor/" + "extremelylongmodelname".repeat(10) + "-v9";
const HUGE_NOTE = "needs a second look " + "becausetheevidenceisambiguous".repeat(20);

type Card = MoaBoardView["proposals"][number];

function card(over: Partial<Card>): Card {
  return {
    agent: "anubis",
    model: "qwen4-coder",
    status: "done",
    ms: 1234,
    tokensIn: 1200,
    tokensOut: 340,
    lane: "local",
    note: "solid proposal",
    ...over,
  };
}

function board(over: Partial<MoaBoardView>): MoaBoardView {
  return {
    name: "team-alpha",
    mission: "Fix the oven timer without breaking the clock.",
    status: "done",
    proposals: [card({})],
    critics: [card({ agent: "thoth", status: "done", note: "no blockers" })],
    updatedAt: "2026-12-16T08:30:00.000Z",
    ...over,
  };
}

function htmlWith(boards: MoaBoardView[]): string {
  const state = controlledState();
  state.moa = boards;
  return renderBoard(state, { mode: "advanced" });
}

function moaSection(html: string): string {
  const start = html.indexOf('id="moa-section"');
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf('id="swarm-section"', start);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

function narrowBlock(html: string): string {
  const start = html.indexOf("/* ---- MoA stacked rows");
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf("\n}\n", html.indexOf("@media(max-width:900px){", start));
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

const hostileHtml = htmlWith([
  board({
    proposals: [
      card({ agent: HUGE_AGENT, model: HUGE_MODEL, note: HUGE_NOTE, status: "running", ms: 987654 }),
      card({
        agent: '<script>alert("x")</script>',
        model: '"><img src=x onerror=alert(1)>',
        note: "<b>bold claim</b>",
        status: "error",
        tokensIn: 4000,
        tokensOut: 800,
        tokensEstimated: true,
        lane: "cloud",
      }),
      card({ agent: "bare", model: undefined, ms: undefined, tokensIn: undefined, tokensOut: undefined, lane: undefined, note: undefined, status: "queued" }),
    ],
    critics: [
      card({ agent: "thoth", tokensIn: 500, tokensOut: 60, note: "provider-reported" }),
    ],
  }),
  board({ name: "team-empty", status: "running", proposals: [], critics: [] }),
]);

describe("MoA narrow stacked rows (CSS)", () => {
  const css = narrowBlock(hostileHtml);

  test("stacked block is scoped to <=900px and the MoA section only", () => {
    expect(css).toContain("@media(max-width:900px){");
    const body = css.slice(css.indexOf("@media(max-width:900px){"));
    for (const line of body.split("\n")) {
      const rule = line.trim();
      if (!rule || rule.startsWith("@media") || rule === "}") continue;
      expect(rule.startsWith("#moa-section ")).toBe(true);
    }
  });

  test("no sideways scroll: table min-width dropped, scroll region visible, chevron off", () => {
    expect(css).toContain("#moa-section table{display:block;min-width:0;width:100%}");
    expect(css).toContain("#moa-section .table-scroll-inner{overflow-x:visible}");
    expect(css).toContain('#moa-section .table-scroll[data-more-right="true"]::after{display:none}');
    expect(css).not.toContain("overflow-x:auto");
  });

  test("header row visually hidden, not display:none (names stay in the a11y tree)", () => {
    expect(css).toContain(
      "#moa-section thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}",
    );
    expect(css).not.toContain("#moa-section thead{display:none}");
  });

  test("each row is a card led by its agent; hidden rows stay hidden", () => {
    expect(css).toContain("#moa-section tbody tr{display:block;");
    expect(css).toContain("border-top:2px solid var(--brass)");
    expect(css).toContain("#moa-section tbody tr[hidden]{display:none}");
    expect(css).toContain("#moa-section td:first-child{");
    expect(css).toContain("#moa-section td:first-child::before{display:none}");
    expect(css).toContain("#moa-section td:last-child{border-bottom:none}");
  });

  test("hostile huge agent/model/note wraps un-clipped; numeric cells left-align", () => {
    // td rule overrides .agent-cell nowrap + .model-cell ellipsis
    expect(css).toContain("white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip");
    expect(css).toContain("min-width:0;max-width:none;position:static;box-shadow:none;text-align:left");
    expect(css).not.toContain("text-overflow:ellipsis");
    expect(css).not.toContain("#moa-section td{white-space:nowrap");
    expect(css).toContain("#moa-section .pill{white-space:normal;overflow-wrap:anywhere}");
  });

  test("every field keeps its column name via data-label", () => {
    expect(css).toContain("#moa-section td::before{content:attr(data-label);");
  });

  test("ink/stone/brass identity, no emoji, reduced-motion + focus rules untouched", () => {
    expect(css).toContain("background:var(--panel2)");
    expect(css).toContain("border:1px solid var(--line)");
    expect(css).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
    expect(hostileHtml).toContain("@media (prefers-reduced-motion: reduce)");
    expect(hostileHtml).toContain(":focus-visible{outline:2px solid var(--brass2)");
    expect(css).not.toContain("transition");
    expect(css).not.toContain("animation");
  });

  test("starter mode carries the same stylesheet (mode switch needs no reload)", () => {
    const state = controlledState();
    expect(narrowBlock(renderBoard(state))).toBe(css);
  });
});

describe("MoA narrow stacked rows (server rows)", () => {
  const section = moaSection(hostileHtml);

  test("both tables: cells carry data-labels in exact header order, DOM order = visual order", () => {
    const labels = ["Agent", "Model", "Status", "ms", "Tokens", "Lane", "Note"];
    expect(section).toContain(
      '<th>Agent</th><th>Model</th><th>Status</th><th class="num">ms</th><th class="num">Tokens</th><th>Lane</th><th>Note</th>',
    );
    let at = -1;
    for (const label of labels) {
      const next = section.indexOf(`data-label="${label}"`, at + 1);
      expect(next).toBeGreaterThan(at);
      at = next;
    }
    // 4 rendered cards (3 proposals + 1 critic), 7 labelled cells each;
    // the empty board contributes none.
    expect(section.split('data-label="').length - 1).toBe(28);
    expect(section).toContain("<h4>Proposals (layer 1)</h4>");
    expect(section).toContain("<h4>Critics (layer 2)</h4>");
  });

  test("huge agent/model/note present in full, never truncated server-side", () => {
    expect(section).toContain(HUGE_AGENT);
    expect(section).toContain(HUGE_MODEL);
    expect(section).toContain(HUGE_NOTE);
    expect(section).toContain('data-label="ms">987654</td>');
  });

  test("hostile markup in agent/model/note is escaped, never live", () => {
    expect(section).not.toContain('<script>alert("x")</script>');
    expect(section).not.toContain("<img src=x onerror=alert(1)>");
    expect(section).not.toContain("<b>bold claim</b>");
    expect(section).toContain("&lt;script&gt;");
    expect(section).toContain("&lt;b&gt;bold claim&lt;/b&gt;");
  });

  test("estimated tokens keep ~… est labelling; provider-reported stay bare", () => {
    expect(section).toContain('data-label="Tokens">~4.8k est</td>');
    expect(section).toContain('data-label="Tokens">560</td>');
    expect(section).toContain(
      "Tokens without ~ are provider-reported usage; ~… est are chars/4 estimates.",
    );
  });

  test("missing model/ms/tokens/lane render honest dashes, empty note stays empty", () => {
    expect(section).toContain('data-label="Model" title="">—</td>');
    expect(section).toContain('data-label="ms">—</td>');
    expect(section).toContain('data-label="Tokens">—</td>');
    expect(section).toContain('data-label="Lane">—</td>');
    expect(section).toContain('data-label="Note"></td>');
    expect(section).toContain('data-label="Status">queued</td>');
  });

  test("mission + synthesis note + board status pill intact", () => {
    expect(section).toContain(
      '<p class="mission">Fix the oven timer without breaking the clock.</p>',
    );
    expect(section).toContain(
      "Synthesis is recorded on the board mission log; updated 2026-12-16T08:30:00.000Z.",
    );
    expect(section).toContain('<span class="pill pill-done">done</span>');
    expect(section).toContain('<span class="pill pill-running">running</span>');
  });

  test("empty proposals/critics: honest none, no phantom table", () => {
    const s = moaSection(htmlWith([board({ proposals: [], critics: [] })]));
    expect(s.split('<p class="empty">none</p>').length - 1).toBe(2);
    expect(s).not.toContain("data-label=");
    expect(s).not.toContain("<table>");
  });

  test("no boards at all: honest empty state, no phantom labels", () => {
    const s = moaSection(htmlWith([]));
    expect(s).toContain("No team boards yet. Run a MoA team to populate this view.");
    expect(s).not.toContain("data-label=");
  });
});
