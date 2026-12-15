// tests/board-focus-integrity.test.ts — P9 Board keyboard focus
// integrity (2026-12-14, captain priority rule: a11y above the
// secret-grammar tail). Probes before the fix: the Ctrl+K palette
// declares aria-modal="true" yet Tab walked straight into the
// background page (skip link → mode toggle → composer behind the
// backdrop), and an SSE state re-render destroyed the focused tree
// button, dropping keyboard focus to <body>. Starter live regions
// also rebuilt identical words on every state event. The pure
// helpers are extracted from the served client JS and hostile-tested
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

function clientJs(html: string): string {
  const start = html.lastIndexOf("<script>");
  const end = html.lastIndexOf("</script>");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return html.slice(start + "<script>".length, end);
}

type Trap = (focusedIndex: unknown, total: unknown, backwards: unknown) => number;
type KeyFor = (kind: unknown, id: unknown) => string | null;
type Sig = (parts: unknown) => string;
function extractHelpers(html: string): { trap: Trap; keyFor: KeyFor; sig: Sig } {
  const js = clientJs(html);
  const start = js.indexOf("function trapTargetIndex");
  const end = js.indexOf("// focus-integrity:end", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const factory = new Function(
    `${js.slice(start, end)}\nreturn { trap: trapTargetIndex, keyFor: focusKeyFor, sig: renderSignature };`,
  ) as () => { trap: Trap; keyFor: KeyFor; sig: Sig };
  const helpers = factory();
  expect(typeof helpers.trap).toBe("function");
  expect(typeof helpers.keyFor).toBe("function");
  expect(typeof helpers.sig).toBe("function");
  return helpers;
}

const { trap, keyFor, sig } = extractHelpers(starterHtml);

describe("trapTargetIndex (extracted client code)", () => {
  test("Tab cycles forward and wraps; Shift+Tab cycles backward and wraps", () => {
    expect(trap(0, 3, false)).toBe(1);
    expect(trap(2, 3, false)).toBe(0);
    expect(trap(2, 3, true)).toBe(1);
    expect(trap(0, 3, true)).toBe(2);
  });

  test("single focusable control (today's palette input) keeps focus", () => {
    expect(trap(0, 1, false)).toBe(0);
    expect(trap(0, 1, true)).toBe(0);
  });

  test("focus outside the trap is pulled back in, direction-aware", () => {
    expect(trap(-1, 4, false)).toBe(0);
    expect(trap(-1, 4, true)).toBe(3);
    expect(trap(99, 4, false)).toBe(0);
    expect(trap(99, 4, true)).toBe(3);
  });

  test("hostile shapes never throw and never invent a target", () => {
    for (const total of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, "3", null, undefined, {}]) {
      expect(trap(0, total, false)).toBe(-1);
    }
    expect(trap(Number.NaN, 3, false)).toBe(0);
    expect(trap("x", 3, true)).toBe(2);
    expect(trap(1.9, 3, false)).toBe(2);
    expect(trap(0, 3.9, false)).toBe(1);
  });
});

describe("focusKeyFor (extracted client code)", () => {
  test("stable kind:id keys for real controls", () => {
    expect(keyFor("node", "abc-123")).toBe("node:abc-123");
    expect(keyFor("transcript", "sess_1")).toBe("transcript:sess_1");
  });

  test("unidentifiable ids get no key instead of a colliding one", () => {
    for (const id of ["", null, undefined, 42, {}, "x".repeat(257)]) {
      expect(keyFor("node", id)).toBeNull();
    }
    for (const kind of ["", null, undefined, 7, "k".repeat(33)]) {
      expect(keyFor(kind, "abc")).toBeNull();
    }
    expect(keyFor("node", "x".repeat(256))).toBe(`node:${"x".repeat(256)}`);
  });
});

describe("renderSignature (extracted client code)", () => {
  test("identical part lists sign identically; any change differs", () => {
    expect(sig(["ready", "", "a|b"])).toBe(sig(["ready", "", "a|b"]));
    expect(sig(["ready", "", "a|b"])).not.toBe(sig(["working", "", "a|b"]));
    expect(sig([])).toBe(sig([]));
    expect(sig([])).not.toBe(sig([""]));
  });

  test("length-prefixing stops boundary collisions", () => {
    expect(sig(["ab", "c"])).not.toBe(sig(["a", "bc"]));
    expect(sig(["1:a;", "b"])).not.toBe(sig(["1:a;b"]));
  });

  test("hostile shapes are capped, never throw", () => {
    expect(sig(null)).toBe("");
    expect(sig("ready")).toBe("");
    expect(sig([null, undefined, 42, {}])).toContain("42");
    expect(sig(["x".repeat(100_000)])).toBe(sig(["x".repeat(512)]));
    expect(sig(Array.from({ length: 500 }, () => "a"))).toBe(
      sig(Array.from({ length: 64 }, () => "a")),
    );
  });
});

describe("focus-integrity wiring in the served Board", () => {
  const js = clientJs(starterHtml);

  test("palette Tab is trapped while the modal is open, both directions", () => {
    expect(starterHtml).toContain('id="palette" hidden role="dialog" aria-modal="true"');
    expect(js).toContain("if (e.key === 'Tab' && !palette.hidden) { e.preventDefault(); trapTab(palette, e.shiftKey); return; }");
    expect(js).toContain("trapTargetIndex(items.indexOf(document.activeElement), items.length, backwards)");
  });

  test("SSE render captures focus before rebuilding and restores it after", () => {
    const renderAt = js.indexOf("function render(s) {");
    const captureAt = js.indexOf("const savedFocus = captureFocus();", renderAt);
    const treeAt = js.indexOf("renderTreeInto(document.getElementById('tree'), s.tree);", renderAt);
    const restoreAt = js.indexOf("restoreFocus(savedFocus);", renderAt);
    expect(renderAt).toBeGreaterThan(-1);
    expect(captureAt).toBeGreaterThan(renderAt);
    expect(treeAt).toBeGreaterThan(captureAt);
    expect(restoreAt).toBeGreaterThan(treeAt);
  });

  test("restore never steals focus the user already moved", () => {
    expect(js).toContain("if (a && a !== document.body) return; // user moved focus; never steal it back");
    expect(js).toContain("c.focus({ preventScroll: true })");
  });

  test("rebuilt controls carry stable focus keys, client and server render alike", () => {
    expect(js).toContain("focusKeyFor('node', n.id)");
    expect(js).toContain("focusKeyFor('read', s.id)");
    expect(js).toContain("focusKeyFor('read', sess.id)");
    const state = controlledState();
    state.tree = [{
      id: "node-1", role: "builder", task: "probe", status: "running", kind: "agent",
      tokensIn: 0, tokensOut: 0, costUsd: 0, startedAt: Date.now(), children: [],
    }] as BoardState["tree"];
    state.sessions = [{
      id: "sess-1", messages: 2, created: Date.now(), cwd: "/tmp",
      preview: "hello", starterTitle: "hello", starterMeta: "in tmp · today · 2 messages",
    }] as BoardState["sessions"];
    const html = renderBoard(state);
    expect(html).toContain('data-focus-key="node:node-1"');
    // starter Read-it + advanced Read share the key but live in
    // different focus scopes, so restore stays in its own list.
    expect(html.split('data-focus-key="read:sess-1"').length - 1).toBe(2);
  });

  test("identical starter status/conversation renders are skipped", () => {
    expect(js).toContain("if (host.dataset.renderSig === sig) return; // identical words: no rebuild, no re-announce");
    expect(js).toContain("if (host.dataset.renderSig === sig) return; // identical list: keep DOM + focus as they are");
  });

  test("advanced serves the same focus machinery (one client script)", () => {
    expect(clientJs(advancedHtml)).toContain("function trapTargetIndex");
    expect(clientJs(advancedHtml)).toContain("restoreFocus(savedFocus);");
  });
});
