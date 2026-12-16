// tests/board-swarm-narrow.test.ts — P9 Board advanced swarm table
// narrow viewport (ROADMAP 632, 2026-12-16). The 6-column swarm
// table used to sideways-scroll inside its section at phone width,
// with Failed/Worktrees far off-screen right and row identity
// losable mid-scroll. At <=900px each row is now a stacked card
// (same pattern as skills registry 627, harness profiles 628,
// sessions 629, past-tasks 630, MoA 631): same DOM, same exact
// fields, keyboard order = visual order, column names carried on
// data-label. Swarm is server-rendered only (no client re-render),
// so the pins cover the served CSS + server-rendered rows,
// including hostile shapes (huge swarm id / worktree list wraps
// un-clipped, escaped markup, empty swarms / no worktrees).

import { describe, expect, test } from "bun:test";
import {
  AgentTreeStore,
  buildBoardState,
  renderBoard,
  type BoardState,
  type SwarmView,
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

const HUGE_ID = "swarm-" + "guardianofthethreshold".repeat(12);
const HUGE_WORKTREE = "/tmp/" + "extremelylongworktreepath".repeat(10) + "/wt-9";

function swarm(over: Partial<SwarmView>): SwarmView {
  return {
    id: "swarm-alpha",
    status: "running",
    tasks: 12,
    ready: 3,
    failed: 1,
    worktrees: ["/tmp/wt-a", "/tmp/wt-b"],
    ...over,
  };
}

function htmlWith(swarms: SwarmView[]): string {
  const state = controlledState();
  state.swarm = swarms;
  return renderBoard(state, { mode: "advanced" });
}

function swarmSection(html: string): string {
  const start = html.indexOf('id="swarm-section"');
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf('id="diff-section"', start);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

function narrowBlock(html: string): string {
  const start = html.indexOf("/* ---- Swarm stacked rows");
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf("\n}\n", html.indexOf("@media(max-width:900px){", start));
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

const hostileHtml = htmlWith([
  swarm({ id: HUGE_ID, worktrees: [HUGE_WORKTREE, HUGE_WORKTREE + "-b"], tasks: 987654 }),
  swarm({
    id: '<script>alert("x")</script>',
    status: '"><img src=x onerror=alert(1)>',
    worktrees: ["<b>bold path</b>"],
    failed: 0,
  }),
  swarm({ id: "swarm-bare", status: "queued", tasks: 0, ready: 0, failed: 0, worktrees: [] }),
]);

describe("Swarm narrow stacked rows (CSS)", () => {
  const css = narrowBlock(hostileHtml);

  test("stacked block is scoped to <=900px and the swarm section only", () => {
    expect(css).toContain("@media(max-width:900px){");
    const body = css.slice(css.indexOf("@media(max-width:900px){"));
    for (const line of body.split("\n")) {
      const rule = line.trim();
      if (!rule || rule.startsWith("@media") || rule === "}") continue;
      expect(rule.startsWith("#swarm-section ")).toBe(true);
    }
  });

  test("no sideways scroll: table min-width dropped, scroll region visible, chevron off", () => {
    expect(css).toContain("#swarm-section table{display:block;min-width:0;width:100%}");
    expect(css).toContain("#swarm-section .table-scroll-inner{overflow-x:visible}");
    expect(css).toContain('#swarm-section .table-scroll[data-more-right="true"]::after{display:none}');
    expect(css).not.toContain("overflow-x:auto");
  });

  test("header row visually hidden, not display:none (names stay in the a11y tree)", () => {
    expect(css).toContain(
      "#swarm-section thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}",
    );
    expect(css).not.toContain("#swarm-section thead{display:none}");
  });

  test("each row is a card led by its swarm id; hidden rows stay hidden", () => {
    expect(css).toContain("#swarm-section tbody tr{display:block;");
    expect(css).toContain("border-top:2px solid var(--brass)");
    expect(css).toContain("#swarm-section tbody tr[hidden]{display:none}");
    expect(css).toContain("#swarm-section td:first-child{");
    expect(css).toContain("#swarm-section td:first-child::before{display:none}");
    expect(css).toContain("#swarm-section td:last-child{border-bottom:none}");
  });

  test("hostile huge id/worktrees wraps un-clipped; numeric cells left-align", () => {
    expect(css).toContain("white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip");
    expect(css).toContain("min-width:0;max-width:none;position:static;box-shadow:none;text-align:left");
    expect(css).not.toContain("text-overflow:ellipsis");
    expect(css).not.toContain("#swarm-section td{white-space:nowrap");
    expect(css).toContain("#swarm-section .pill{white-space:normal;overflow-wrap:anywhere}");
  });

  test("every field keeps its column name via data-label", () => {
    expect(css).toContain("#swarm-section td::before{content:attr(data-label);");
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

describe("Swarm narrow stacked rows (server rows)", () => {
  const section = swarmSection(hostileHtml);

  test("cells carry data-labels in exact header order, DOM order = visual order", () => {
    const labels = ["Swarm", "Status", "Tasks", "Ready", "Failed", "Worktrees"];
    expect(section).toContain(
      '<th>Swarm</th><th>Status</th><th class="num">Tasks</th><th class="num">Ready</th><th class="num">Failed</th><th>Worktrees</th>',
    );
    let at = -1;
    for (const label of labels) {
      const next = section.indexOf(`data-label="${label}"`, at + 1);
      expect(next).toBeGreaterThan(at);
      at = next;
    }
    // 3 rendered swarms, 6 labelled cells each.
    expect(section.split('data-label="').length - 1).toBe(18);
  });

  test("huge id/worktree list present in full, never truncated server-side", () => {
    expect(section).toContain(HUGE_ID);
    expect(section).toContain(HUGE_WORKTREE);
    expect(section).toContain('data-label="Tasks">987654</td>');
    expect(section).toContain('data-label="Ready">3</td>');
    expect(section).toContain('data-label="Failed">1</td>');
  });

  test("hostile markup in id/status/worktrees is escaped, never live", () => {
    expect(section).not.toContain('<script>alert("x")</script>');
    expect(section).not.toContain("<img src=x onerror=alert(1)>");
    expect(section).not.toContain("<b>bold path</b>");
    expect(section).toContain("&lt;script&gt;");
    expect(section).toContain("&lt;b&gt;bold path&lt;/b&gt;");
  });

  test("no worktrees renders honest dash; zero counts stay zero", () => {
    expect(section).toContain('data-label="Worktrees">—</td>');
    expect(section).toContain('data-label="Status">queued</td>');
    expect(section).toContain('data-label="Tasks">0</td>');
  });

  test("no swarms at all: honest empty state, no phantom labels/table", () => {
    const s = swarmSection(htmlWith([]));
    expect(s).toContain("No swarms in this repository yet.");
    expect(s).not.toContain("data-label=");
    expect(s).not.toContain("<table>");
  });
});
