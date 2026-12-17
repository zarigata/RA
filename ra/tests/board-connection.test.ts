// tests/board-connection.test.ts — P9 Board connection-loss notice
// (2026-12-14): if the daemon dies/restarts, the Board must say so
// instead of silently showing stale state. Starter wording is plain
// (no daemon/SSE/pid jargon), advanced keeps the technical words,
// the notice clears on reconnect, a transient blip inside the grace
// window never flashes it, and readyState CLOSED (no retry coming)
// is worded honestly vs CONNECTING (retrying). The pure state
// machine is extracted from the served client JS and hostile-tested
// directly, so the pins cover the exact code the browser runs.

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

function noticeSlice(html: string): string {
  const start = html.indexOf('id="connection-notice"');
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf('id="transcript-panel"', start);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

function variant(html: string, cls: string): string {
  const start = html.indexOf(`conn-text ${cls}`);
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf("</span>", start);
  return html.slice(start, end);
}

function clientJs(html: string): string {
  const start = html.lastIndexOf("<script>");
  const end = html.lastIndexOf("</script>");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return html.slice(start + "<script>".length, end);
}

type Step = (current: string, event: string, readyState?: number) => string;
function extractStep(html: string): Step {
  const js = clientJs(html);
  const start = js.indexOf("function connectionNoticeStep");
  const end = js.indexOf("// connection-notice:end", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const fn = new Function(`${js.slice(start, end)}\nreturn connectionNoticeStep;`)() as Step;
  expect(typeof fn).toBe("function");
  return fn;
}

describe("connection notice markup", () => {
  test("hidden by default, status role, retrying default state", () => {
    for (const html of [starterHtml, advancedHtml]) {
      expect(html).toContain('<div id="connection-notice" hidden role="status" aria-live="polite" data-connection="retrying">');
    }
  });

  test("all four wording variants server-rendered (mode x retrying/closed)", () => {
    const notice = noticeSlice(starterHtml);
    for (const cls of ["conn-starter-retrying", "conn-starter-closed", "conn-advanced-retrying", "conn-advanced-closed"]) {
      expect(notice).toContain(cls);
    }
    // Same notice in both server modes; CSS picks the variant, so a
    // mode toggle while disconnected rewords it in place.
    expect(noticeSlice(advancedHtml)).toBe(notice);
  });

  test("starter wording is plain: stale framing, saved work, no jargon", () => {
    for (const cls of ["conn-starter-retrying", "conn-starter-closed"]) {
      const text = variant(starterHtml, cls).toLowerCase();
      expect(text).toContain("lost its connection to feverbug on this computer");
      expect(text).toContain("may be out of date");
      expect(text).toContain("your saved work is safe");
      for (const jargon of ["daemon", "sse", "pid", "eventsource", "readystate", "/api/"]) {
        expect(text).not.toContain(jargon);
      }
    }
    expect(variant(starterHtml, "conn-starter-retrying")).toContain("Trying to reconnect");
    const closed = variant(starterHtml, "conn-starter-closed");
    expect(closed).toContain("will not update");
    expect(closed).toContain("reload this page");
    expect(closed).not.toContain("Trying to reconnect");
  });

  test("advanced wording keeps daemon/SSE truth, closed vs retrying distinct", () => {
    const retrying = variant(advancedHtml, "conn-advanced-retrying");
    expect(retrying).toContain("SSE link to the daemon dropped");
    expect(retrying).toContain("retrying automatically");
    const closed = variant(advancedHtml, "conn-advanced-closed");
    expect(closed).toContain("readyState CLOSED");
    expect(closed).toContain("will not update");
    expect(closed).not.toContain("retrying automatically");
  });

  test("CSS shows exactly the variant for the current mode + state", () => {
    for (const rule of [
      'body[data-mode="starter"] #connection-notice[data-connection="retrying"] .conn-starter-retrying',
      'body[data-mode="starter"] #connection-notice[data-connection="closed"] .conn-starter-closed',
      'body[data-mode="advanced"] #connection-notice[data-connection="retrying"] .conn-advanced-retrying',
      'body[data-mode="advanced"] #connection-notice[data-connection="closed"] .conn-advanced-closed',
      "#connection-notice[hidden]{display:none}",
      "#connection-notice .conn-text{display:none}",
    ]) {
      expect(starterHtml).toContain(rule);
    }
    // Ink/stone/brass identity, no animation to respect reduced-motion
    // by construction (global reduced-motion block also kills motion).
    expect(starterHtml).toContain("#connection-notice{background:var(--panel2)");
    expect(starterHtml).toContain("border-left:3px solid var(--err)");
    expect(starterHtml).toContain("@media (prefers-reduced-motion: reduce)");
    const noticeCss = starterHtml.slice(starterHtml.indexOf("#connection-notice{"), starterHtml.indexOf(".mode-toggle"));
    expect(noticeCss).not.toContain("animation");
    expect(noticeCss).not.toContain("transition");
  });

  test("narrow viewport: notice padding tightens at 640px", () => {
    const narrow = starterHtml.slice(starterHtml.indexOf("@media(max-width:640px)"));
    expect(narrow).toContain("#connection-notice{padding:var(--s3) var(--s4)}");
  });
});

describe("health line plain-words in starter", () => {
  test("server-rendered initial health follows mode", () => {
    expect(starterHtml).toContain('<span id="health">Connected to FeverBug on this computer</span>');
    expect(advancedHtml).toContain('<span id="health">daemon pid ');
  });

  test("client health refresh is mode-aware, disconnected honest", () => {
    const js = clientJs(starterHtml);
    expect(js).toContain("function refreshConnectionChrome()");
    expect(js).toContain("'Connected to FeverBug on this computer'");
    expect(js).toContain("'Not connected right now'");
    expect(js).toContain("'daemon unreachable · SSE '");
    expect(js).toContain("'daemon pid ' + lastHealth.pid");
    // Mode toggle rewords health + notice immediately.
    const setMode = js.slice(js.indexOf("function setMode"), js.indexOf("function initMode"));
    expect(setMode).toContain("refreshConnectionChrome()");
  });
});

describe("EventSource wiring", () => {
  const js = clientJs(starterHtml);

  test("error/open/message all feed the state machine with real readyState", () => {
    expect(js).toContain("source.addEventListener('error', () => connectionEvent('error', source.readyState))");
    expect(js).toContain("source.addEventListener('open', () => connectionEvent('open', source.readyState))");
    expect(js).toContain("connectionEvent('message', source.readyState)");
    // Existing render/telemetry flow untouched.
    expect(js).toContain("render(JSON.parse(e.data))");
    expect(js).toContain("renderBand(t.band)");
  });

  test("grace timer armed once, cleared on reconnect", () => {
    expect(js).toContain("const CONNECTION_GRACE_MS = 1500;");
    expect(js).toContain("if (connectionState === 'grace' && prev !== 'grace')");
    expect(js).toContain("clearTimeout(connectionGraceTimer)");
    expect(js).toContain("connectionEvent('grace-elapsed')");
  });

  test("client JS still parses as a whole", () => {
    expect(() => new Function(js)).not.toThrow();
  });
});

describe("connectionNoticeStep hostile sequences", () => {
  const step = extractStep(starterHtml);
  const CONNECTING = 0;
  const OPEN = 1;
  const CLOSED = 2;

  test("transient blip inside grace never shows the notice", () => {
    let s = step("connected", "error", CONNECTING);
    expect(s).toBe("grace");
    s = step(s, "open", OPEN);
    expect(s).toBe("connected");
    // A late grace timer after reconnect must not resurrect it.
    expect(step(s, "grace-elapsed")).toBe("connected");
  });

  test("sustained drop: grace elapses to retrying, clears on message", () => {
    let s = step("connected", "error", CONNECTING);
    s = step(s, "grace-elapsed");
    expect(s).toBe("retrying");
    expect(step(s, "message", OPEN)).toBe("connected");
    expect(step("retrying", "open", OPEN)).toBe("connected");
  });

  test("repeated errors never re-arm grace or downgrade the notice", () => {
    expect(step("grace", "error", CONNECTING)).toBe("grace");
    expect(step("retrying", "error", CONNECTING)).toBe("retrying");
    expect(step("closed", "error", CONNECTING)).toBe("closed");
    expect(step("closed", "error", CLOSED)).toBe("closed");
  });

  test("CLOSED shows immediately from any state, no grace", () => {
    expect(step("connected", "error", CLOSED)).toBe("closed");
    expect(step("grace", "error", CLOSED)).toBe("closed");
    expect(step("retrying", "error", CLOSED)).toBe("closed");
  });

  test("unknown events and stray timers are inert", () => {
    for (const state of ["connected", "grace", "retrying", "closed"]) {
      expect(step(state, "bogus", CONNECTING)).toBe(state);
    }
    expect(step("connected", "grace-elapsed")).toBe("connected");
    expect(step("retrying", "grace-elapsed")).toBe("retrying");
    expect(step("closed", "grace-elapsed")).toBe("closed");
  });

  test("full daemon restart cycle: drop, notice, reconnect, drop again", () => {
    let s = "connected";
    s = step(s, "error", CONNECTING);
    s = step(s, "grace-elapsed");
    expect(s).toBe("retrying");
    s = step(s, "error", CONNECTING); // failed retry attempt
    expect(s).toBe("retrying");
    s = step(s, "open", OPEN);
    expect(s).toBe("connected");
    s = step(s, "error", CLOSED); // daemon gone for good this time
    expect(s).toBe("closed");
  });
});
