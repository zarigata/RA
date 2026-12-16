// tests/board-remaining-narrow.test.ts — P9 Board advanced remaining
// sections narrow audit (ROADMAP 636, 2026-12-16). Audit finding:
// workflows/checkpoints/tree are lists/cards, but the workflow
// compare table (board-section, outside #board) was the last
// unstacked wide table with no data-labels on either render path,
// and deep tree indent + unbroken task/model/file labels + the
// 2-col node detail could sideways-scroll at 390px. At <=900px
// compare rows are stacked cards (627-635 pattern, same DOM/fields,
// keyboard order = visual order); remaining sections wrap un-clipped.

import { describe, expect, test } from "bun:test";
import { AgentTreeStore, buildBoardState, renderBoard, renderCompare, type BoardState } from "../src/server/web.ts";

const HUGE = "extremelylongunbrokenlabel".repeat(10);

function controlledState(): BoardState {
  const state = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp");
  state.hybridBench = null;
  state.sessions = [];
  state.sessionsTotal = 0;
  state.moa = [];
  state.swarm = [];
  state.providers = { configured: [], rows: [] };
  state.workflowRuns = [];
  state.compare = null;
  state.compareError = null;
  state.tasks = [];
  state.tasksTotal = 0;
  state.tree = [{
    id: "n1", role: HUGE, task: `<script>alert(1)</script>${HUGE}`, status: "running",
    kind: "agent", model: HUGE, startedAt: Date.now(), tokensIn: 1, tokensOut: 2, costUsd: 0,
    children: [{ id: "n2", role: "child", task: HUGE, status: "done", kind: "agent", startedAt: Date.now(), tokensIn: 0, tokensOut: 0, costUsd: 0, children: [] }],
  } as BoardState["tree"][number]];
  state.checkpoints = [{ id: HUGE, ts: Date.now(), files: [`src/${HUGE}.ts`, "<img src=x onerror=alert(1)>"] }];
  return state;
}

function withCompare(): BoardState {
  const state = controlledState();
  const run = (id: string) => ({
    id, workflow: HUGE, status: "done", mode: "recorded", startedAt: "2026-12-16T00:00:00Z",
    steps: 2, tokens: 100, costUsd: 0.01, wallMs: 1000,
  });
  state.compare = {
    workflow: HUGE, a: run("a"), b: run("b"),
    totals: { tokensDelta: 5, costDelta: 0.001, wallMsDelta: -50 },
    steps: [
      { key: HUGE, stepId: "s1", kind: "agent", statusA: "done", statusB: "error", outcomeChanged: true, tokensA: 1, tokensB: 2, tokensDelta: 1, msA: 1, msB: 2, msDelta: 1, costDelta: 0.001 },
      { key: "<script>alert(1)</script>", stepId: "s2", kind: "tool", statusA: "done", statusB: "done", outcomeChanged: false, tokensA: 1, tokensB: 1, tokensDelta: 0, msA: 1, msB: 1, msDelta: 0, costDelta: 0 },
    ],
    onlyA: [HUGE], onlyB: [],
  } as BoardState["compare"];
  return state;
}

const html = renderBoard(withCompare(), { mode: "advanced" });

function narrowBlock(h: string): string {
  const start = h.indexOf("/* Remaining sections narrow audit");
  expect(start).toBeGreaterThan(-1);
  const end = h.indexOf("\n}\n", h.indexOf("@media(max-width:900px){", start));
  expect(end).toBeGreaterThan(start);
  return h.slice(start, end);
}

describe("Remaining sections narrow audit (CSS)", () => {
  const css = narrowBlock(html);
  test("compare table stacked cards at <=900px, lead cell unlabelled", () => {
    expect(css).toContain("@media(max-width:900px){");
    expect(css).toContain("#compare-out table{display:block;min-width:0;width:100%}");
    expect(css).toContain("#compare-out td::before{content:attr(data-label)");
    expect(css).toContain("#compare-out td:first-child::before{display:none}");
    expect(css).toContain("#compare-out thead{position:absolute");
    expect(css).toContain("#compare-out .table-scroll-inner{overflow-x:visible}");
    expect(css).toContain("#compare-out h3");
  });
  test("tree/checkpoint/workflow labels wrap, detail single column", () => {
    expect(css).toContain("#tree-section ul.tree{padding-left:.55rem}");
    expect(css).toContain("dl.detail{grid-template-columns:1fr;margin-left:0}");
    expect(css).toContain("#diff-section .diff-btn{max-width:100%");
    expect(css).toContain("overflow-wrap:anywhere");
  });
  test("no emoji in block, starter carries same stylesheet", () => {
    expect(css).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    expect(narrowBlock(renderBoard(withCompare(), { mode: "starter" }))).toBe(css);
  });
});

describe("Remaining sections narrow audit (rows)", () => {
  test("compare server rows labelled in header order", () => {
    const out = renderCompare(withCompare());
    const labels = [...out.matchAll(/data-label="([^"]+)"/g)].map((m) => m[1]);
    expect(labels).toEqual(["Step", "Kind", "Outcome", "Δ tokens", "Δ time", "Δ cost", "Step", "Kind", "Outcome", "Δ tokens", "Δ time", "Δ cost"]);
    expect(out).toContain("done → error");
    expect(out).toContain(HUGE);
  });
  test("client compare re-render carries same labels", () => {
    for (const label of ["Step", "Kind", "Outcome", "Δ tokens", "Δ time", "Δ cost"]) {
      expect(html).toContain(`'${label}'`);
    }
    expect(html).toContain("c.dataset.label = label");
  });
  test("hostile markup escaped in compare, tree and checkpoints", () => {
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<img src=x onerror=alert(1)>");
    expect(html).toContain("&lt;script&gt;");
  });
  test("empty compare/checkpoints/tree states stay honest", () => {
    const state = controlledState();
    state.tree = []; state.checkpoints = []; state.compare = null;
    const empty = renderBoard(state, { mode: "advanced" });
    expect(empty).toContain("No agent activity yet.");
    expect(empty).toContain("No checkpoints for this project yet.");
    expect(renderCompare(state)).toBe("");
    state.compareError = "unknown workflow run: x";
    expect(renderCompare(state)).toContain("Comparison unavailable:");
  });
});
