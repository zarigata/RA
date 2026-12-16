// tests/board-sessions-narrow.test.ts — P9 Board advanced sessions
// table narrow viewport (ROADMAP 629, 2026-12-16). The 6-column
// sessions table used to sideways-scroll inside its section at
// phone width, with the Transcript action far off-screen right and
// row identity losable mid-scroll. At <=900px each row is now a
// stacked card (same pattern as the skills registry 627 and
// harness profiles 628): same DOM, same exact fields/buttons,
// keyboard order = visual order, column names carried on
// data-label. Pins cover the served CSS + server-rendered rows +
// the client re-render labels — the exact code the browser runs —
// including hostile shapes (huge session id/cwd wraps un-clipped,
// escaped markup, transcript button + aria-label intact, empty
// sessions, filtered rows stay hidden).

import { describe, expect, test } from "bun:test";
import {
  AgentTreeStore,
  buildBoardState,
  renderBoard,
  type BoardState,
} from "../src/server/web.ts";

type SessionRow = BoardState["sessions"][number];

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
  state.checkpoints = [];
  return state;
}

const HUGE_ID = "session-" + "x".repeat(300);
const HUGE_CWD = "/home/user/" + "deep/".repeat(80) + "project";

function row(over: Partial<SessionRow>): SessionRow {
  return {
    id: "sess-bakery",
    cwd: "/home/user/bakery",
    created: Date.UTC(2026, 11, 16, 8, 30, 0),
    updated: null,
    messages: 12,
    preview: "fix the oven timer",
    starterTitle: "Fix the oven timer",
    starterMeta: "today",
    searchText: "fix the oven timer sess-bakery",
    plainSearchText: "fix the oven timer",
    model: null,
    harness: null,
    ...over,
  };
}

function htmlWith(rows: SessionRow[]): string {
  const state = controlledState();
  state.sessions = rows;
  state.sessionsTotal = rows.length;
  return renderBoard(state, { mode: "advanced" });
}

function sessionsSection(html: string): string {
  const start = html.indexOf('id="sessions-section"');
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf("</section>", start);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

function narrowBlock(html: string): string {
  const start = html.indexOf("/* ---- sessions stacked rows");
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf("\n}\n", html.indexOf("@media(max-width:900px){", start));
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

const hostileHtml = htmlWith([
  row({
    id: HUGE_ID,
    cwd: HUGE_CWD,
    messages: 4096,
    harness: {
      profileId: "qwen-test",
      tier: "volume",
      evalStatus: "smoke-passed",
      source: "exact",
      editFormat: "diff",
      repair: "retry",
      contextBudget: 128000,
    },
  }),
  row({
    id: '<script>alert("x")</script>',
    cwd: '"><img src=x onerror=alert(1)>',
    messages: 0,
    created: 0,
  }),
  row({ id: "sess-plain", harness: null }),
]);

describe("sessions narrow stacked rows (CSS)", () => {
  const css = narrowBlock(hostileHtml);

  test("stacked block is scoped to <=900px and the sessions section only", () => {
    expect(css).toContain("@media(max-width:900px){");
    const body = css.slice(css.indexOf("@media(max-width:900px){"));
    for (const line of body.split("\n")) {
      const rule = line.trim();
      if (!rule || rule.startsWith("@media") || rule === "}") continue;
      expect(rule.startsWith("#sessions-section")).toBe(true);
    }
  });

  test("no sideways scroll: table min-width dropped, scroll region visible, chevron off", () => {
    expect(css).toContain("#sessions-section table{display:block;min-width:0;width:100%}");
    expect(css).toContain("#sessions-section .table-scroll-inner{overflow-x:visible}");
    expect(css).toContain('#sessions-section .table-scroll[data-more-right="true"]::after{display:none}');
    expect(css).not.toContain("min-width:40rem");
    expect(css).not.toContain("overflow-x:auto");
  });

  test("header row visually hidden, not display:none (names stay in the a11y tree)", () => {
    expect(css).toContain(
      "#sessions-section thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}",
    );
    expect(css).not.toContain("#sessions-section thead{display:none}");
  });

  test("each row is a card led by its session id; filtered rows stay hidden", () => {
    expect(css).toContain("#sessions-section tbody tr{display:block;");
    expect(css).toContain("border-top:2px solid var(--brass)");
    expect(css).toContain("#sessions-section tbody tr[hidden]{display:none}");
    expect(css).toContain("#sessions-section td:first-child{");
    expect(css).toContain("#sessions-section td:first-child::before{display:none}");
  });

  test("hostile huge id/cwd text wraps un-clipped; numeric cells left-align", () => {
    expect(css).toContain("white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip");
    expect(css).toContain("min-width:0;max-width:none;position:static;box-shadow:none;text-align:left");
    expect(css).not.toContain("text-overflow:ellipsis");
    expect(css).not.toContain("#sessions-section td{white-space:nowrap");
  });

  test("every field keeps its column name via data-label", () => {
    expect(css).toContain("#sessions-section td::before{content:attr(data-label);");
  });

  test("transcript action wraps under its session at a real touch target", () => {
    expect(css).toContain("#sessions-section td.session-action-cell::before{display:none}");
    expect(css).toContain("#sessions-section td.session-action-cell .btn{min-height:2.75rem}");
    expect(css).toContain("#sessions-section td:last-child{border-bottom:none}");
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

describe("sessions narrow stacked rows (server rows)", () => {
  const section = sessionsSection(hostileHtml);

  test("cells carry data-labels in exact header order, DOM order = visual order", () => {
    const labels = ["Session", "Msgs", "Created", "cwd", "Harness profile", "Transcript"];
    // header row unchanged for desktop
    expect(section).toContain(
      '<th>Session</th><th class="num">Msgs</th><th>Created</th><th>cwd</th><th>Harness profile</th><th>Transcript</th>',
    );
    let at = -1;
    for (const label of labels) {
      const next = section.indexOf(`data-label="${label}"`, at + 1);
      expect(next).toBeGreaterThan(at);
      at = next;
    }
    // every rendered row has all 6 labelled cells
    expect(section.split('data-label="').length - 1).toBe(18);
  });

  test("huge session id/cwd present in full, never truncated server-side", () => {
    expect(section).toContain(HUGE_ID);
    expect(section).toContain(HUGE_CWD);
  });

  test("hostile markup in id/cwd is escaped, never live", () => {
    expect(section).not.toContain('<script>alert("x")</script>');
    expect(section).not.toContain("<img src=x");
    expect(section).toContain("&lt;script&gt;");
  });

  test("transcript button intact with aria-label, focus key and session id", () => {
    expect(section).toContain('class="session-action-cell" data-label="Transcript"');
    expect(section).toContain(
      `class="btn btn-small transcript-btn" data-session-id="${HUGE_ID}" data-focus-key="read:${HUGE_ID}" aria-label="Read transcript of session ${HUGE_ID}">Read</button>`,
    );
    expect(section.split("transcript-btn").length - 1).toBe(3);
  });

  test("harness profile and default-lane states intact", () => {
    expect(section).toContain("qwen-test");
    expect(section).toContain("volume · exact · edits diff · repair retry");
    expect(section).toContain('<span class="dim">default lane</span>');
    expect(section).toContain("4096");
    expect(section).toContain("2026-12-16 08:30:00");
  });

  test("client re-render carries the same labels + action cell (SSE parity)", () => {
    expect(hostileHtml).toContain(
      "const sessionCellLabels = ['Session', 'Msgs', 'Created', 'cwd', 'Harness profile', 'Transcript'];",
    );
    expect(hostileHtml).toContain("td.classList.add('session-action-cell')");
    expect(hostileHtml).toContain("readBtn.setAttribute('aria-label', 'Read transcript of session ' + s.id)");
  });

  test("empty sessions: honest empty state, no phantom table or labels", () => {
    const s = sessionsSection(htmlWith([]));
    expect(s).toContain('<p class="empty">No sessions yet.</p>');
    expect(s).not.toContain("data-label=");
    expect(s).not.toContain("transcript-btn");
    expect(s).not.toContain("<table>");
  });
});
