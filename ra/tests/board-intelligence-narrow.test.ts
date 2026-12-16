// tests/board-intelligence-narrow.test.ts — P9 Board advanced
// intelligence tables narrow viewport (ROADMAP 635, 2026-12-16).
// The eight intelligence tables kept min-width:36rem at <=900px
// inside sideways-scrolling regions — the last wide-table family
// in advanced mode. At <=900px each row is a stacked card (same
// pattern as 627-634): same DOM, same exact fields incl. colspan
// empty rows and dash/unrecorded/uncapped honesty, keyboard order
// = visual order, column names on data-label. Server-rendered
// only: no client re-render of this section, so labels cannot be
// lost on SSE. Hostile: huge model/lane names, escaped markup,
// empty snapshot, unavailable snapshot.

import { describe, expect, test } from "bun:test";
import {
  AgentTreeStore,
  buildBoardState,
  renderBoard,
  renderIntelligence,
  type BoardState,
  type HybridBenchBoardInfo,
} from "../src/server/web.ts";
import type { IntelligenceSnapshot } from "../src/observability.ts";

function controlledState(): BoardState {
  const state = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp");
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

const HUGE_MODEL = "extremelylongmodelname".repeat(12);
const HUGE_LANE = "lane-" + "x".repeat(240);

function snapshot(over: Partial<IntelligenceSnapshot> = {}): IntelligenceSnapshot {
  return {
    generatedAt: "2026-12-16T00:00:00Z",
    mode: "hybrid",
    modeSource: "config",
    cloudAuthorized: false,
    configured: true,
    tiers: [
      { level: "local", index: 0, model: HUGE_MODEL, source: "config", endpointClass: "local", allowCloud: false },
      { level: "deterministic", index: 1, model: null, source: "default", endpointClass: "none" },
    ],
    active: null,
    whyThisModel: null,
    retries: { completionRejections: 1, escalations: 1, escalationsDenied: 0, escalationsResolved: 1 },
    escalations: [
      { at: "2026-12-16T01:00:00Z", trigger: "low-confidence", from: "local", to: "cloud", reason: "score below bar", resolved: true },
      { at: "2026-12-16T02:00:00Z", trigger: "<script>alert(1)</script>", from: "cloud", to: null, reason: "open one" },
    ],
    budgets: {
      caps: { leverage: 25 },
      state: null,
      lanes: [{ lane: HUGE_LANE, usedTokens: 500, capTokens: null, fraction: 0.5, requests: 3 }],
    },
    memories: {
      retrieved: 1,
      recent: [{ at: "2026-12-16T03:00:00Z", experienceId: "exp-1", score: 0.87, applied: true, strategy: "reuse" }],
    },
    tribunal: {
      independentReview: true,
      modelReview: "on",
      passes: 1,
      fails: 0,
      waivers: 0,
      recent: [{ at: "2026-12-16T04:00:00Z", verdict: "pass", builderModel: HUGE_MODEL, roles: "builder+judge" }],
    },
    experience: null,
    successRates: [
      { model: HUGE_MODEL, bestPassAt1: null, health: "ok", costClass: "cheap", toolReliability: null },
    ],
    providerHealth: [
      { provider: "local", model: HUGE_MODEL, at: "2026-12-16T05:00:00Z", ok: false, errorKind: "timeout", source: "probe", detail: "<img src=x onerror=alert(1)>", ageMs: 1, stale: true },
    ],
    hardware: { platform: "linux", arch: "x64", ramBytes: 1_000_000_000, cpuCount: 4, cpuModel: null, vram: { status: "unknown", source: "none", reason: "not exposed" } },
    journalRecords: 7,
    ...over,
  };
}

const hybrid: HybridBenchBoardInfo = {
  runId: "run-1",
  lane: "recorded",
  localModel: HUGE_MODEL,
  cloudModel: "cloud-1",
  localEndpointClass: "local",
  nonMeasurement: null,
  arms: [{ arm: "hybrid", verified: 0.9, localExecShare: 0.8, cloudCallsPerCompleted: null, costPerCompletedUsd: null, cellErrors: "none" }],
  skipped: [],
};

function htmlWith(snap: IntelligenceSnapshot | null, hb: HybridBenchBoardInfo | null = hybrid): string {
  const state = controlledState();
  state.intelligence = snap;
  state.hybridBench = hb;
  return renderBoard(state, { mode: "advanced" });
}

function intelSection(html: string): string {
  const start = html.indexOf('id="intelligence-section"');
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf('id="providers-section"', start);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

function narrowBlock(html: string): string {
  const start = html.indexOf("/* ---- Intelligence stacked rows");
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf("\n}\n", html.indexOf("@media(max-width:900px){", start));
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

const hostileHtml = htmlWith(snapshot());

describe("Intelligence narrow stacked rows (CSS)", () => {
  const css = narrowBlock(hostileHtml);

  test("stacked block scoped to <=900px and intelligence section only", () => {
    expect(css).toContain("@media(max-width:900px){");
    const body = css.slice(css.indexOf("@media(max-width:900px){"));
    for (const line of body.split("\n")) {
      const rule = line.trim();
      if (!rule || rule.startsWith("@media") || rule === "}") continue;
      expect(rule.startsWith("#intelligence-section ")).toBe(true);
    }
  });

  test("no sideways scroll: 36rem min-width dropped in block, chevron off", () => {
    expect(css).toContain("#intelligence-section table{display:block;min-width:0;width:100%}");
    expect(css).toContain("#intelligence-section .table-scroll-inner{overflow-x:visible}");
    expect(css).toContain('#intelligence-section .table-scroll[data-more-right="true"]::after{display:none}');
    expect(css).not.toContain("overflow-x:auto");
    expect(css).not.toContain("36rem");
  });

  test("header visually hidden, not display:none", () => {
    expect(css).toContain("#intelligence-section thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}");
    expect(css).not.toContain("#intelligence-section thead{display:none}");
  });

  test("row cards, lead cell unlabelled, hidden rows stay hidden", () => {
    expect(css).toContain("#intelligence-section tbody tr{display:block;");
    expect(css).toContain("border-top:2px solid var(--brass)");
    expect(css).toContain("#intelligence-section tbody tr[hidden]{display:none}");
    expect(css).toContain("#intelligence-section td:first-child::before{display:none}");
    expect(css).toContain("#intelligence-section td:last-child{border-bottom:none}");
    expect(css).toContain("#intelligence-section td::before{content:attr(data-label);");
  });

  test("huge names wrap un-clipped, numeric cells left-aligned in cards", () => {
    expect(css).toContain("white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip");
    expect(css).toContain("min-width:0;max-width:none;position:static;box-shadow:none;text-align:left");
    expect(css).not.toContain("text-overflow:ellipsis");
  });

  test("ink/stone/brass, no emoji, reduced-motion + focus untouched", () => {
    expect(css).toContain("background:var(--panel2)");
    expect(css).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
    expect(hostileHtml).toContain("@media (prefers-reduced-motion: reduce)");
    expect(hostileHtml).toContain(":focus-visible{outline:2px solid var(--brass2)");
    expect(css).not.toContain("transition");
    expect(css).not.toContain("animation");
  });

  test("starter mode carries same stylesheet", () => {
    expect(narrowBlock(renderBoard(controlledState()))).toBe(css);
  });
});

describe("Intelligence narrow stacked rows (server rows)", () => {
  const section = intelSection(hostileHtml);

  test("all eight tables labelled in header order", () => {
    const tables: string[][] = [
      ["Level", "Model", "Route", "Source"],
      ["At", "Trigger", "Route", "Outcome", "Reason"],
      ["At", "Verdict", "Builder", "Roles"],
      ["Lane", "Used", "Tokens", "Requests"],
      ["At", "Experience", "Score", "Applied", "Strategy"],
      ["Model", "pass@1", "Health", "Cost", "Tool reliability"],
      ["Provider", "Status", "Probed", "Detail"],
      ["Arm", "Verified", "Local-exec share", "Cloud calls/done", "Cost/done", "Cell errors"],
    ];
    let cursor = -1;
    for (const labels of tables) {
      let at = cursor;
      for (const label of labels) {
        const next = section.indexOf(`data-label="${label}"`, at + 1);
        expect(next).toBeGreaterThan(at);
        at = next;
      }
      cursor = at;
    }
    // 2 ladder*4 + 2 esc*5 + 1 trib*4 + 1 lane*4 + 1 mem*5 + 1 rate*5 + 1 health*4 + 1 hybrid*6 = 46
    expect(section.split('data-label="').length - 1).toBe(46);
  });

  test("huge model/lane present in full, never truncated", () => {
    expect(section).toContain(`data-label="Model">${HUGE_MODEL}</td>`);
    expect(section).toContain(`data-label="Lane">${HUGE_LANE}</td>`);
    expect(section).toContain(`data-label="Builder">${HUGE_MODEL}</td>`);
  });

  test("honesty kept: deterministic, dash, unrecorded, uncapped, stale, open", () => {
    expect(section).toContain('data-label="Model">(deterministic)</td>');
    expect(section).toContain('data-label="pass@1">—</td>');
    expect(section).toContain('data-label="Tool reliability">unrecorded</td>');
    expect(section).toContain("/uncapped</td>");
    expect(section).toContain("· STALE</td>");
    expect(section).toContain('data-label="Outcome">open</td>');
    expect(section).toContain('data-label="Outcome">resolved=true</td>');
    expect(section).toContain('data-label="Cloud calls/done">—</td>');
    expect(section).toContain('data-label="Cost/done">—</td>');
    expect(section).toContain("recorded (scripted providers");
  });

  test("hostile markup escaped, never live", () => {
    expect(section).not.toContain("<script>alert(1)</script>");
    expect(section).not.toContain("<img src=x onerror=alert(1)>");
    expect(section).toContain("&lt;script&gt;");
    expect(section).toContain("&lt;img");
  });

  test("empty snapshot: colspan rows honest, carry no data-label", () => {
    const empty = snapshot({
      tiers: [],
      escalations: [],
      budgets: { caps: {}, state: null, lanes: [] },
      memories: { retrieved: 0, recent: [] },
      tribunal: { independentReview: false, modelReview: "off", passes: 0, fails: 0, waivers: 0, recent: [] },
      successRates: [],
      providerHealth: [],
    });
    const s = intelSection(htmlWith(empty, null));
    expect(s).toContain('<td colspan="5" class="dim">No escalations recorded.</td>');
    expect(s).toContain('<td colspan="4" class="dim">No tribunal verdicts yet.</td>');
    expect(s).toContain('<td colspan="4" class="dim">No lane data.</td>');
    expect(s).toContain('<td colspan="5" class="dim">No memories retrieved yet.</td>');
    expect(s).toContain("No measured models in the capability registry yet.");
    expect(s).toContain("No probe records yet");
    expect(s).toContain("No hybrid bench run yet");
    expect(s).not.toContain("data-label=");
  });

  test("null snapshot: honest unavailable, hybrid still labelled", () => {
    const s = intelSection(htmlWith(null));
    expect(s).toContain("Intelligence snapshot unavailable");
    expect(s).toContain('data-label="Arm">hybrid</td>');
    expect(renderIntelligence(null, null)).toContain("No hybrid bench run yet");
    expect(renderIntelligence(null, null)).not.toContain("data-label=");
  });

  test("no client re-render of intelligence section (labels server-only)", () => {
    expect(hostileHtml).not.toContain("renderIntelligenceInto");
    expect(hostileHtml).not.toContain("intelCellLabels");
  });
});
