// tests/board-harness-profiles-narrow.test.ts — P9 Board advanced
// harness profiles table narrow viewport (ROADMAP 628, 2026-12-16).
// The 11-column profiles table used to sideways-scroll inside its
// section at phone width, with Trend/Gate far off-screen right and
// row identity losable mid-scroll. At <=900px each row is now a
// stacked card (same pattern as the skills registry, slice 627):
// same DOM, same exact fields, keyboard order = visual order,
// column names carried on data-label. Pins cover the served CSS +
// server-rendered rows — the exact code the browser runs —
// including hostile shapes (huge profile/model text wraps
// un-clipped, gate/trend states intact, empty profiles).

import { describe, expect, test } from "bun:test";
import {
  AgentTreeStore,
  buildBoardState,
  renderBoard,
  type BoardState,
  type HarnessRow,
} from "../src/server/web.ts";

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

const HUGE_ID = "profile-" + "x".repeat(300);
const HUGE_MODEL = "vendor/" + "m".repeat(300);

function row(over: Partial<HarnessRow>): HarnessRow {
  return {
    id: "qwen-test",
    model: "vendor/qwen-test",
    family: "qwen",
    tier: "volume",
    evalStatus: "smoke-passed",
    contextBudget: 128000,
    editFormat: "diff",
    repair: "retry",
    smokePassed: 7,
    smokeChecks: 7,
    bench: null,
    trend: [],
    gate: null,
    ...over,
  };
}

function htmlWith(rows: HarnessRow[]): string {
  const state = controlledState();
  state.harnessRows = rows;
  state.smoke = { passed: 21, checks: 21, ok: true };
  state.bench = null;
  return renderBoard(state, { mode: "advanced" });
}

function harnessSection(html: string): string {
  const start = html.indexOf('id="harness-section"');
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf("</section>", start);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

function narrowBlock(html: string): string {
  const start = html.indexOf("/* ---- harness profiles stacked rows");
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf("\n}\n", html.indexOf("@media(max-width:900px){", start));
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

const hostileHtml = htmlWith([
  row({
    id: HUGE_ID,
    model: HUGE_MODEL,
    bench: { suite: "tb", passAt1: 0.42, passAtK: 0.5, runsPerTask: 1, live: false, date: "2026-12-16" },
    trend: [
      { runId: "r1", date: "2026-12-15", suite: "tb", live: false, passAt1: 0.4, medianTokens: 9000 },
      { runId: "r2", date: "2026-12-16", suite: "tb", live: true, passAt1: 0.42, medianTokens: 8000, unexecutableRate: 0.01, unexecutableExact: true },
    ],
    gate: {
      verdict: "pass",
      deltaPassAt1: 0.02,
      date: "2026-12-16",
      suite: "tb",
      latestRunId: "r2",
      previousRunId: "r1",
      tolerance: 0.01,
      tokenWarning: true,
      reason: "held pass@1",
    },
  }),
  row({
    id: '<script>alert("x")</script>',
    model: '"><img src=x onerror=alert(1)>',
    evalStatus: "untested",
    smokePassed: 0,
    gate: {
      verdict: "refused",
      deltaPassAt1: null,
      date: "d".repeat(200),
      suite: null,
      latestRunId: null,
      previousRunId: null,
      tolerance: 0,
      tokenWarning: false,
      reason: '"><svg onload=alert(2)>',
    },
  }),
  row({ id: "never-benched", bench: null, trend: [], gate: null }),
]);

describe("harness profiles narrow stacked rows (CSS)", () => {
  const css = narrowBlock(hostileHtml);

  test("stacked block is scoped to <=900px and the harness section only", () => {
    expect(css).toContain("@media(max-width:900px){");
    const body = css.slice(css.indexOf("@media(max-width:900px){"));
    for (const line of body.split("\n")) {
      const rule = line.trim();
      if (!rule || rule.startsWith("@media") || rule === "}") continue;
      expect(rule.startsWith("#harness-section")).toBe(true);
    }
  });

  test("no sideways scroll: table min-width dropped, scroll region visible, chevron off", () => {
    expect(css).toContain("#harness-section table{display:block;min-width:0;width:100%}");
    expect(css).toContain("#harness-section .table-scroll-inner{overflow-x:visible}");
    expect(css).toContain('#harness-section .table-scroll[data-more-right="true"]::after{display:none}');
    expect(css).not.toContain("min-width:40rem");
    expect(css).not.toContain("overflow-x:auto");
  });

  test("header row visually hidden, not display:none (names stay in the a11y tree)", () => {
    expect(css).toContain(
      "#harness-section thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}",
    );
    expect(css).not.toContain("#harness-section thead{display:none}");
  });

  test("each row is a card led by its profile id", () => {
    expect(css).toContain("#harness-section tbody tr{display:block;");
    expect(css).toContain("border-top:2px solid var(--brass)");
    expect(css).toContain("#harness-section td:first-child{");
    expect(css).toContain("#harness-section td:first-child::before{display:none}");
  });

  test("hostile huge profile/model text wraps un-clipped; numeric cells left-align", () => {
    expect(css).toContain("white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip");
    expect(css).toContain("min-width:0;max-width:none;position:static;box-shadow:none;text-align:left");
    expect(css).toContain("#harness-section .gate{white-space:normal;overflow-wrap:anywhere}");
    expect(css).not.toContain("text-overflow:ellipsis");
    expect(css).not.toContain("#harness-section td{white-space:nowrap");
  });

  test("every field keeps its column name via data-label", () => {
    expect(css).toContain("#harness-section td::before{content:attr(data-label);");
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

describe("harness profiles narrow stacked rows (server rows)", () => {
  const section = harnessSection(hostileHtml);

  test("cells carry data-labels in exact header order, DOM order = visual order", () => {
    const labels = [
      "Profile", "Model", "Tier", "Budget", "Edit", "Repair",
      "Eval", "Smoke", "Bench pass@1", "Trend", "Gate",
    ];
    // header row unchanged for desktop
    expect(section).toContain(
      "<th>Profile</th><th>Model</th><th>Tier</th>" +
        '<th class="num">Budget</th><th>Edit</th><th>Repair</th><th>Eval</th>' +
        '<th class="num">Smoke</th><th class="num">Bench pass@1</th><th>Trend</th><th>Gate</th>',
    );
    let at = -1;
    for (const label of labels) {
      const next = section.indexOf(`data-label="${label}"`, at + 1);
      expect(next).toBeGreaterThan(at);
      at = next;
    }
    // every rendered row has all 11 labelled cells
    expect(section.split('data-label="').length - 1).toBe(33);
  });

  test("huge profile/model text is present in full, never truncated server-side", () => {
    expect(section).toContain(HUGE_ID);
    expect(section).toContain(HUGE_MODEL);
  });

  test("hostile markup in id/model/gate reason is escaped, never live", () => {
    expect(section).not.toContain('<script>alert("x")</script>');
    expect(section).not.toContain("<img src=x");
    expect(section).not.toContain("<svg onload=");
    expect(section).toContain("&lt;script&gt;");
  });

  test("gate states intact: PASS + delta + token warning, REFUSED, not gated", () => {
    expect(section).toContain('class="gate gate-pass"');
    expect(section).toContain("PASS Δ+2.0%");
    expect(section).toContain("tokens up");
    expect(section).toContain('class="gate gate-refused"');
    expect(section).toContain("REFUSED");
    expect(section).toContain('<span class="dim">not gated</span>');
  });

  test("trend + bench recorded-vs-live labelling untouched", () => {
    // recorded bench cell keeps its recorded label
    expect(section).toContain("42%");
    expect(section).toContain("tb recorded");
    // mixed trend: live present, so the honest brass/grey note stands
    expect(section).toContain("brass = live, grey = recorded");
    expect(section).toContain('class="spark-live"');
    // the lone recorded point renders as a grey dot (segment takes
    // the incoming lane) — recorded identity is still in the frame
    expect(section).toContain('class="spark-rec-dot"');
    expect(section).toContain("(recorded)");
    // never-benched row says so plainly in both cells
    expect(section).toContain('<span class="dim">no bench runs</span>');
    expect(section).toContain('<span class="dim">—</span>');
  });

  test("recorded-only trend keeps the greyed honest note", () => {
    const html = htmlWith([
      row({
        trend: [
          { runId: "r1", date: "2026-12-15", suite: "tb", live: false, passAt1: 0.4, medianTokens: 9000 },
        ],
      }),
    ]);
    const s = harnessSection(html);
    expect(s).toContain("no live runs yet — recorded runs shown greyed");
    expect(s).not.toContain('class="spark-live"');
  });

  test("empty profiles: honest zero summary, headers stand, no phantom rows", () => {
    const s = harnessSection(htmlWith([]));
    expect(s).toContain("0 harness profiles");
    expect(s).toContain("smoke gate 21/21 checks passing");
    expect(s).toContain("trend: no bench runs yet");
    expect(s).toContain("<th>Gate</th>");
    expect(s).not.toContain("data-label=");
    expect(s).toContain("<tbody></tbody>");
  });
});
