// tests/board-past-tasks-narrow.test.ts — P9 Board advanced
// past-tasks table narrow viewport (ROADMAP 630, 2026-12-16). The
// 8-column past-tasks table used to sideways-scroll inside its
// section at phone width, with Tests/Nodes far off-screen right
// and row identity losable mid-scroll. At <=900px each row is now
// a stacked card (same pattern as skills registry 627, harness
// profiles 628, sessions 629): same DOM, same exact fields,
// keyboard order = visual order, column names carried on
// data-label, reuse footnote + capped-count note intact. Pins
// cover the served CSS + server-rendered rows + the client
// re-render labels — the exact code the browser runs — including
// hostile shapes (huge task text wraps un-clipped, escaped
// markup, every status state, empty tasks).

import { describe, expect, test } from "bun:test";
import {
  AgentTreeStore,
  buildBoardState,
  renderBoard,
  type BoardState,
  type TaskRow,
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

const HUGE_TITLE = "fix the oven " + "andcheckthetimer".repeat(40);

function task(over: Partial<TaskRow>): TaskRow {
  return {
    id: "task-1",
    title: "fix the oven timer",
    status: "done",
    startedAt: Date.UTC(2026, 11, 16, 8, 30, 0),
    durationMs: 65_000,
    nodes: 7,
    tokensIn: 1200,
    tokensOut: 340,
    costUsd: 0.0123,
    reuse: 0.43,
    tests: "pass",
    ...over,
  };
}

function htmlWith(rows: TaskRow[], total = rows.length): string {
  const state = controlledState();
  state.tasks = rows;
  state.tasksTotal = total;
  return renderBoard(state, { mode: "advanced" });
}

function boardSection(html: string): string {
  const start = html.indexOf('id="board-section"');
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf('id="tree-section"', start);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

function narrowBlock(html: string): string {
  const start = html.indexOf("/* ---- past-tasks stacked rows");
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf("\n}\n", html.indexOf("@media(max-width:900px){", start));
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

const hostileHtml = htmlWith(
  [
    task({ id: "t-huge", title: HUGE_TITLE, status: "running", nodes: 4096, tests: "unknown" }),
    task({ id: "t-xss", title: '<script>alert("x")</script>', status: "error", tests: "fail" }),
    task({ id: "t-plain", status: "cancelled", reuse: 0, costUsd: 0 }),
    task({ id: "t-saved", status: "saved", reuse: 1 }),
    task({ id: "t-done", status: "done" }),
  ],
  123,
);

describe("past-tasks narrow stacked rows (CSS)", () => {
  const css = narrowBlock(hostileHtml);

  test("stacked block is scoped to <=900px and the past-tasks board only", () => {
    expect(css).toContain("@media(max-width:900px){");
    const body = css.slice(css.indexOf("@media(max-width:900px){"));
    for (const line of body.split("\n")) {
      const rule = line.trim();
      if (!rule || rule.startsWith("@media") || rule === "}") continue;
      // #board scope: the workflow-compare table sharing the
      // section must keep its own layout.
      expect(rule.startsWith("#board-section #board ")).toBe(true);
    }
  });

  test("no sideways scroll: table min-width dropped, scroll region visible, chevron off", () => {
    expect(css).toContain("#board-section #board table{display:block;min-width:0;width:100%}");
    expect(css).toContain("#board-section #board .table-scroll-inner{overflow-x:visible}");
    expect(css).toContain('#board-section #board .table-scroll[data-more-right="true"]::after{display:none}');
    expect(css).not.toContain("overflow-x:auto");
  });

  test("header row visually hidden, not display:none (names stay in the a11y tree)", () => {
    expect(css).toContain(
      "#board-section #board thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}",
    );
    expect(css).not.toContain("#board-section #board thead{display:none}");
  });

  test("each row is a card led by its task title; hidden rows stay hidden", () => {
    expect(css).toContain("#board-section #board tbody tr{display:block;");
    expect(css).toContain("border-top:2px solid var(--brass)");
    expect(css).toContain("#board-section #board tbody tr[hidden]{display:none}");
    expect(css).toContain("#board-section #board td:first-child{");
    expect(css).toContain("#board-section #board td:first-child::before{display:none}");
    expect(css).toContain("#board-section #board td:last-child{border-bottom:none}");
  });

  test("hostile huge task text wraps un-clipped; numeric cells left-align", () => {
    expect(css).toContain("white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip");
    expect(css).toContain("min-width:0;max-width:none;position:static;box-shadow:none;text-align:left");
    expect(css).not.toContain("text-overflow:ellipsis");
    expect(css).not.toContain("#board-section #board td{white-space:nowrap");
    expect(css).toContain("#board-section #board .pill{white-space:normal;overflow-wrap:anywhere}");
  });

  test("every field keeps its column name via data-label", () => {
    expect(css).toContain("#board-section #board td::before{content:attr(data-label);");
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

describe("past-tasks narrow stacked rows (server rows)", () => {
  const section = boardSection(hostileHtml);

  test("cells carry data-labels in exact header order, DOM order = visual order", () => {
    const labels = ["Task", "Status", "Cost", "Tokens", "Time", "Reuse*", "Tests", "Nodes"];
    expect(section).toContain(
      '<th>Task</th><th>Status</th><th class="num">Cost</th><th class="num">Tokens</th><th class="num">Time</th><th class="num">Reuse*</th><th>Tests</th><th class="num">Nodes</th>',
    );
    let at = -1;
    for (const label of labels) {
      const next = section.indexOf(`data-label="${label}"`, at + 1);
      expect(next).toBeGreaterThan(at);
      at = next;
    }
    // every rendered row has all 8 labelled cells
    expect(section.split('data-label="').length - 1).toBe(40);
  });

  test("huge task title present in full, never truncated server-side", () => {
    expect(section).toContain(HUGE_TITLE);
    expect(section).toContain('data-label="Nodes">4096</td>');
  });

  test("hostile markup in the title is escaped, never live", () => {
    expect(section).not.toContain('<script>alert("x")</script>');
    expect(section).toContain("&lt;script&gt;");
  });

  test("every status state intact as its pill + filter hooks", () => {
    for (const status of ["running", "error", "cancelled", "saved", "done"]) {
      expect(section).toContain(`data-status="${status}"`);
      expect(section).toContain(`<span class="pill pill-${status}">${status}</span>`);
    }
    expect(section).toContain('data-title="fix the oven timer"');
  });

  test("exact fields intact: cost/tokens/time/reuse/tests", () => {
    expect(section).toContain('data-label="Reuse*">43%</td>');
    expect(section).toContain('data-label="Reuse*">0%</td>');
    expect(section).toContain('data-label="Reuse*">100%</td>');
    expect(section).toContain('data-label="Tests">pass</td>');
    expect(section).toContain('data-label="Tests">fail</td>');
    expect(section).toContain('data-label="Tests">unknown</td>');
  });

  test("reuse footnote + capped-count note intact", () => {
    expect(section).toContain(
      "*Reuse = share of the task's nodes executed by zero-token tool workers (deterministic work that never touched a model). Showing the newest 5 of 123 tasks.",
    );
    // uncapped: footnote without the capped-count sentence
    const uncapped = boardSection(htmlWith([task({})]));
    expect(uncapped).toContain("never touched a model).</p>");
    expect(uncapped).not.toContain("Showing the newest");
  });

  test("client re-render carries the same labels (SSE parity)", () => {
    expect(hostileHtml).toContain(
      "const taskCellLabels = ['Task', 'Status', 'Cost', 'Tokens', 'Time', 'Reuse*', 'Tests', 'Nodes'];",
    );
    expect(hostileHtml).toContain("td.dataset.label = taskCellLabels[i] || '';");
    // client footnote + capped note parity
    expect(hostileHtml).toContain("'*Reuse = share of the task nodes executed by zero-token tool workers.'");
  });

  test("empty tasks: honest empty state, no phantom table or labels", () => {
    const s = boardSection(htmlWith([]));
    expect(s).toContain('<p class="empty">No tasks recorded yet.</p>');
    expect(s).not.toContain("data-label=");
    expect(s).not.toContain('id="board-table"');
    expect(s).not.toContain("*Reuse");
  });
});
