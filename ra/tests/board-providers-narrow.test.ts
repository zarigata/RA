// tests/board-providers-narrow.test.ts — P9 Board advanced
// providers table narrow viewport (ROADMAP 633, 2026-12-16). The
// 5-column providers table used to sideways-scroll inside its
// section at phone width, with Cost/Avg latency far off-screen
// right and row identity losable mid-scroll. At <=900px each row
// is now a stacked card (same pattern as skills registry 627,
// harness profiles 628, sessions 629, past-tasks 630, MoA 631,
// swarm 632): same DOM, same exact fields incl. unpriced/dash
// honesty, keyboard order = visual order, column names carried
// on data-label. Providers is server-rendered only (no client
// re-render), so the pins cover the served CSS + server-rendered
// rows, including hostile shapes (huge model name wraps
// un-clipped, escaped markup, empty providers, unpriced +
// missing-latency dashes).

import { describe, expect, test } from "bun:test";
import {
  AgentTreeStore,
  buildBoardState,
  renderBoard,
  type BoardState,
  type ProviderRow,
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

const HUGE_MODEL = "vendor/" + "extremelylongmodelidentifier".repeat(10) + "-v9";

function row(over: Partial<ProviderRow>): ProviderRow {
  return {
    model: "qwen/qwen3-coder",
    tokensIn: 1_250_000,
    tokensOut: 48_200,
    costUsd: 3.456,
    priced: true,
    avgMs: 12_400,
    ...over,
  };
}

function htmlWith(rows: ProviderRow[], configured: string[] = []): string {
  const state = controlledState();
  state.providers = { configured, rows };
  return renderBoard(state, { mode: "advanced" });
}

function providersSection(html: string): string {
  const start = html.indexOf('id="providers-section"');
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf('id="auth-audit-section"', start);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

function narrowBlock(html: string): string {
  const start = html.indexOf("/* ---- Providers stacked rows");
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf("\n}\n", html.indexOf("@media(max-width:900px){", start));
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

const hostileHtml = htmlWith(
  [
    row({ model: HUGE_MODEL, tokensIn: 987_654_321, tokensOut: 0, costUsd: 0.00042, avgMs: 999 }),
    row({
      model: '<script>alert("x")</script>',
      priced: false,
      costUsd: 0,
      avgMs: null,
    }),
    row({ model: "local/bonsai", tokensIn: 0, tokensOut: 0, costUsd: 0, priced: true, avgMs: 65_000 }),
  ],
  ['<img src=x onerror=alert(1)>'],
);

describe("Providers narrow stacked rows (CSS)", () => {
  const css = narrowBlock(hostileHtml);

  test("stacked block is scoped to <=900px and the providers section only", () => {
    expect(css).toContain("@media(max-width:900px){");
    const body = css.slice(css.indexOf("@media(max-width:900px){"));
    for (const line of body.split("\n")) {
      const rule = line.trim();
      if (!rule || rule.startsWith("@media") || rule === "}") continue;
      expect(rule.startsWith("#providers-section ")).toBe(true);
    }
  });

  test("no sideways scroll: table min-width dropped, scroll region visible, chevron off", () => {
    expect(css).toContain("#providers-section table{display:block;min-width:0;width:100%}");
    expect(css).toContain("#providers-section .table-scroll-inner{overflow-x:visible}");
    expect(css).toContain('#providers-section .table-scroll[data-more-right="true"]::after{display:none}');
    expect(css).not.toContain("overflow-x:auto");
  });

  test("header row visually hidden, not display:none (names stay in the a11y tree)", () => {
    expect(css).toContain(
      "#providers-section thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}",
    );
    expect(css).not.toContain("#providers-section thead{display:none}");
  });

  test("each row is a card led by its model; hidden rows stay hidden", () => {
    expect(css).toContain("#providers-section tbody tr{display:block;");
    expect(css).toContain("border-top:2px solid var(--brass)");
    expect(css).toContain("#providers-section tbody tr[hidden]{display:none}");
    expect(css).toContain("#providers-section td:first-child{");
    expect(css).toContain("#providers-section td:first-child::before{display:none}");
    expect(css).toContain("#providers-section td:last-child{border-bottom:none}");
  });

  test("hostile huge model name wraps un-clipped; numeric cells left-align", () => {
    expect(css).toContain("white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip");
    expect(css).toContain("min-width:0;max-width:none;position:static;box-shadow:none;text-align:left");
    expect(css).not.toContain("text-overflow:ellipsis");
    expect(css).not.toContain("#providers-section td{white-space:nowrap");
    expect(css).toContain("#providers-section .pill{white-space:normal;overflow-wrap:anywhere}");
  });

  test("every field keeps its column name via data-label", () => {
    expect(css).toContain("#providers-section td::before{content:attr(data-label);");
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

describe("Providers narrow stacked rows (server rows)", () => {
  const section = providersSection(hostileHtml);

  test("cells carry data-labels in exact header order, DOM order = visual order", () => {
    const labels = ["Model", "Tokens in", "Tokens out", "Cost", "Avg latency"];
    expect(section).toContain(
      '<th>Model</th><th class="num">Tokens in</th><th class="num">Tokens out</th><th class="num">Cost</th><th class="num">Avg latency</th>',
    );
    let at = -1;
    for (const label of labels) {
      const next = section.indexOf(`data-label="${label}"`, at + 1);
      expect(next).toBeGreaterThan(at);
      at = next;
    }
    // 3 rendered rows, 5 labelled cells each.
    expect(section.split('data-label="').length - 1).toBe(15);
  });

  test("huge model name present in full, never truncated server-side", () => {
    expect(section).toContain(HUGE_MODEL);
    expect(section).toContain('data-label="Tokens in">987.65M</td>');
    expect(section).toContain('data-label="Tokens out">0</td>');
    expect(section).toContain('data-label="Cost">$0.0004</td>');
    expect(section).toContain('data-label="Avg latency">999ms</td>');
  });

  test("hostile markup in model/configured names is escaped, never live", () => {
    expect(section).not.toContain('<script>alert("x")</script>');
    expect(section).not.toContain("<img src=x onerror=alert(1)>");
    expect(section).toContain("&lt;script&gt;");
    expect(section).toContain("&lt;img");
  });

  test("unpriced + missing latency stay honest, never $0 or 0ms", () => {
    expect(section).toContain('data-label="Cost">unpriced</td>');
    expect(section).toContain('data-label="Avg latency">—</td>');
    expect(section).not.toContain('data-label="Avg latency">0ms</td>');
  });

  test("zero usage stays zero; long latency formats honestly", () => {
    expect(section).toContain('data-label="Tokens in">0</td>');
    expect(section).toContain('data-label="Cost">$0.0000</td>');
    expect(section).toContain('data-label="Avg latency">1m 5s</td>');
  });

  test("no usage at all: honest empty state, no phantom labels/table", () => {
    const s = providersSection(htmlWith([]));
    expect(s).toContain("No custom providers configured (built-in lanes only).");
    expect(s).toContain("No usage recorded yet.");
    expect(s).not.toContain("data-label=");
    expect(s).not.toContain("<table>");
  });
});
