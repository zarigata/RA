// tests/board-auth-audit-narrow.test.ts — P9 Board advanced
// sign-in guard table narrow viewport (ROADMAP 634, 2026-12-16).
// The 4-column auth-audit refusals table used to sideways-scroll
// inside its section at phone width, with Request (method + path)
// and Client off-screen right and row identity losable mid-scroll.
// At <=900px each row is now a stacked card (same pattern as
// skills registry 627, harness profiles 628, sessions 629,
// past-tasks 630, MoA 631, swarm 632, providers 633): same DOM,
// same exact fields incl. the colspan empty row, keyboard order
// = visual order, column names carried on data-label. Unlike
// providers, this table IS client re-rendered (renderAuthAuditInto
// on every SSE state), so pins cover server rows AND the served
// client label assignment, plus hostile shapes (huge path/client
// wraps un-clipped, escaped markup, empty refusals, capped note).

import { describe, expect, test } from "bun:test";
import {
  AgentTreeStore,
  buildBoardState,
  renderAuthAudit,
  renderBoard,
  type BoardState,
} from "../src/server/web.ts";
import type { AuthAuditEntry, AuthAuditSnapshot } from "../src/server/auth.ts";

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

const HUGE_PATH = "/" + "extremelylongpathsegment".repeat(12);
const HUGE_CLIENT = "2001:db8:" + "abcd:".repeat(20) + "1";

function entry(over: Partial<AuthAuditEntry>): AuthAuditEntry {
  return {
    at: 1_700_000_000_000,
    kind: "wrong-token",
    category: null,
    method: "GET",
    path: "/api/state",
    client: "127.0.0.1",
    ...over,
  };
}

function snapshot(entries: AuthAuditEntry[], over: Partial<AuthAuditSnapshot> = {}): AuthAuditSnapshot {
  return {
    cap: 200,
    total: entries.length,
    totals: { "wrong-token": entries.length, "rate-limited": 0, "drive-by": 0 },
    entries,
    ...over,
  };
}

function htmlWith(audit: AuthAuditSnapshot | null): string {
  const state = controlledState();
  state.authAudit = audit;
  return renderBoard(state, { mode: "advanced" });
}

function auditSection(html: string): string {
  const start = html.indexOf('id="auth-audit-section"');
  expect(start).toBeGreaterThan(-1);
  // Bound at this section's own close, never the next section's id:
  // P6.5 inserted loop-health between auth-audit and harness, and a
  // next-id slice silently swallowed its labelled rows (4 fails).
  const end = html.indexOf("</section>", start);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

function narrowBlock(html: string): string {
  const start = html.indexOf("/* ---- Sign-in guard stacked rows");
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf("\n}\n", html.indexOf("@media(max-width:900px){", start));
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

const hostileAudit = snapshot(
  [
    entry({ path: HUGE_PATH, client: HUGE_CLIENT, method: "POST" }),
    entry({
      kind: "drive-by",
      category: "cross-origin" as AuthAuditEntry["category"],
      path: '/<script>alert("x")</script>',
      client: "<img src=x onerror=alert(1)>",
    }),
    entry({ kind: "rate-limited", method: "?", path: "/", client: "unknown" }),
  ],
  { total: 3, totals: { "wrong-token": 1, "rate-limited": 1, "drive-by": 1 } },
);
const hostileHtml = htmlWith(hostileAudit);

describe("Sign-in guard narrow stacked rows (CSS)", () => {
  const css = narrowBlock(hostileHtml);

  test("stacked block is scoped to <=900px and the auth-audit section only", () => {
    expect(css).toContain("@media(max-width:900px){");
    const body = css.slice(css.indexOf("@media(max-width:900px){"));
    for (const line of body.split("\n")) {
      const rule = line.trim();
      if (!rule || rule.startsWith("@media") || rule === "}") continue;
      expect(rule.startsWith("#auth-audit-section ")).toBe(true);
    }
  });

  test("no sideways scroll: table min-width dropped, scroll region visible, chevron off", () => {
    expect(css).toContain("#auth-audit-section table{display:block;min-width:0;width:100%}");
    expect(css).toContain("#auth-audit-section .table-scroll-inner{overflow-x:visible}");
    expect(css).toContain('#auth-audit-section .table-scroll[data-more-right="true"]::after{display:none}');
    expect(css).not.toContain("overflow-x:auto");
  });

  test("header row visually hidden, not display:none (names stay in the a11y tree)", () => {
    expect(css).toContain(
      "#auth-audit-section thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}",
    );
    expect(css).not.toContain("#auth-audit-section thead{display:none}");
  });

  test("each row is a card led by its timestamp; hidden rows stay hidden", () => {
    expect(css).toContain("#auth-audit-section tbody tr{display:block;");
    expect(css).toContain("border-top:2px solid var(--brass)");
    expect(css).toContain("#auth-audit-section tbody tr[hidden]{display:none}");
    expect(css).toContain("#auth-audit-section td:first-child{");
    // Lead cell (and the colspan empty cell) shows no label.
    expect(css).toContain("#auth-audit-section td:first-child::before{display:none}");
    expect(css).toContain("#auth-audit-section td:last-child{border-bottom:none}");
  });

  test("hostile huge path/client wraps un-clipped", () => {
    expect(css).toContain("white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip");
    expect(css).toContain("min-width:0;max-width:none;position:static;box-shadow:none;text-align:left");
    expect(css).not.toContain("text-overflow:ellipsis");
    expect(css).not.toContain("#auth-audit-section td{white-space:nowrap");
  });

  test("every field keeps its column name via data-label", () => {
    expect(css).toContain("#auth-audit-section td::before{content:attr(data-label);");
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

describe("Sign-in guard narrow stacked rows (server rows)", () => {
  const section = auditSection(hostileHtml);

  test("cells carry data-labels in exact header order, DOM order = visual order", () => {
    const labels = ["At (UTC)", "Refusal", "Request", "Client"];
    expect(section).toContain(
      "<th>At (UTC)</th><th>Refusal</th><th>Request</th><th>Client</th>",
    );
    let at = -1;
    for (const label of labels) {
      const next = section.indexOf(`data-label="${label}"`, at + 1);
      expect(next).toBeGreaterThan(at);
      at = next;
    }
    // 3 rendered rows, 4 labelled cells each.
    expect(section.split('data-label="').length - 1).toBe(12);
  });

  test("huge path/client present in full, never truncated server-side", () => {
    expect(section).toContain(`data-label="Request">POST ${HUGE_PATH}</td>`);
    expect(section).toContain(`data-label="Client">${HUGE_CLIENT}</td>`);
    expect(section).toContain('data-label="At (UTC)">2023-11-14 22:13:20Z</td>');
  });

  test("refusal labels + category + unknown-method honesty kept exact", () => {
    expect(section).toContain('data-label="Refusal">Wrong web token</td>');
    expect(section).toContain('data-label="Refusal">Drive-by refused <span class="dim">(cross-origin)</span></td>');
    expect(section).toContain('data-label="Refusal">Rate-limited (429)</td>');
    expect(section).toContain('data-label="Request">? /</td>');
    expect(section).toContain('data-label="Client">unknown</td>');
  });

  test("hostile markup in path/client is escaped, never live", () => {
    expect(section).not.toContain('<script>alert("x")</script>');
    expect(section).not.toContain("<img src=x onerror=alert(1)>");
    expect(section).toContain("&lt;script&gt;");
    expect(section).toContain("&lt;img");
  });

  test("totals + secret-free note unchanged", () => {
    expect(section).toContain("3 refusal(s) since this daemon started");
    expect(section).toContain("Tokens, headers and query strings are never recorded.");
  });

  test("section slice is isolated: no neighbouring section bleeds in", () => {
    const s = auditSection(htmlWith(snapshot([entry({})])));
    expect(s).not.toContain('id="loop-health-section"');
    expect(s).not.toContain('id="harness-section"');
    expect(s.split('data-label="').length - 1).toBe(4);
  });

  test("empty refusals: colspan row honest, carries no data-label", () => {
    const s = auditSection(htmlWith(snapshot([])));
    expect(s).toContain('<td colspan="4" class="dim">No refusals recorded.</td>');
    expect(s).not.toContain("data-label=");
    expect(s).toContain("0 refusal(s)");
  });

  test("null audit: honest unavailable, no phantom table/labels", () => {
    const s = auditSection(htmlWith(null));
    expect(s).toContain("Audit unavailable (state built without a daemon).");
    expect(s).not.toContain("data-label=");
    expect(s).not.toContain("<table>");
    expect(renderAuthAudit(undefined)).toContain("Audit unavailable");
  });

  test("capped entries: showing-newest note kept, display capped at 25 labelled rows", () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      entry({ at: 1_700_000_000_000 + i * 1000, path: `/p${i}` }),
    );
    const s = auditSection(htmlWith(snapshot(many, { total: 30 })));
    expect(s).toContain("showing newest 25 of 30 kept");
    expect(s.split('data-label="').length - 1).toBe(100);
  });
});

describe("Sign-in guard narrow stacked rows (client re-render)", () => {
  test("served client assigns the same labels in header order", () => {
    expect(hostileHtml).toContain(
      "var auditCellLabels = ['At (UTC)', 'Refusal', 'Request', 'Client'];",
    );
    expect(hostileHtml).toContain("td.dataset.label = auditCellLabels[i] || '';");
  });

  test("client empty row stays unlabelled colspan (label loop only on entry rows)", () => {
    const fnStart = hostileHtml.indexOf("function renderAuthAuditInto");
    expect(fnStart).toBeGreaterThan(-1);
    const fn = hostileHtml.slice(fnStart, hostileHtml.indexOf("function render(s)", fnStart));
    expect(fn).toContain("td0.colSpan = 4");
    // The dataset.label assignment comes after the empty-row branch,
    // inside the per-entry loop — empty cell never gets a label.
    expect(fn.indexOf("dataset.label")).toBeGreaterThan(fn.indexOf("td0.colSpan = 4"));
    expect(fn).toContain("for (const e of shown)");
    expect(fn.indexOf("dataset.label")).toBeGreaterThan(fn.indexOf("for (const e of shown)"));
  });

  test("client builds cells via textContent helpers, no innerHTML injection path", () => {
    const fnStart = hostileHtml.indexOf("function renderAuthAuditInto");
    const fn = hostileHtml.slice(fnStart, hostileHtml.indexOf("function render(s)", fnStart));
    expect(fn).not.toContain("innerHTML");
  });
});
