// tests/board-approval-focus.test.ts — P9 Board approval focus
// integrity + announcement (2026-12-15, captain priority: a11y
// above the secret-grammar tail). Audit: renderApprovals and
// wfRenderRun rebuilt their DOM on every 2 s poll, dropping
// keyboard focus from Allow/Say-no/Stop to <body>, re-enabling
// decided approvals, and never announcing a newly parked approval.
// Pure helpers are extracted from the served client JS and
// hostile-tested directly, so pins cover the exact browser code.

import { describe, expect, test } from "bun:test";
import { AgentTreeStore, buildBoardState, CLIENT_JS, renderBoard, type BoardState } from "../src/server/web.ts";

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

type Sig = (pending: unknown, detail: unknown) => string;
type Fresh = (previous: unknown, pending: unknown) => string[];
function extractHelpers(): { sig: Sig; fresh: Fresh } {
  const start = CLIENT_JS.indexOf("function trapTargetIndex");
  const end = CLIENT_JS.indexOf("// focus-integrity:end", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const factory = new Function(
    `${CLIENT_JS.slice(start, end)}\nreturn { sig: approvalSignature, fresh: newApprovalIds };`,
  ) as () => { sig: Sig; fresh: Fresh };
  return factory();
}
const { sig, fresh } = extractHelpers();

const approval = (over: Record<string, unknown> = {}) => ({
  id: "ap-1",
  tool: "bash",
  summary: "rm -rf /home/x/build",
  plainSummary: "delete the build folder",
  plainDetail: "",
  detail: "cwd /home/x",
  privateFile: false,
  plainBashPrefix: "the delete command",
  ...over,
});

describe("approvalSignature (extracted client code)", () => {
  test("identical pending lists sign identically, plain and detail apart", () => {
    expect(sig([approval()], false)).toBe(sig([approval()], false));
    expect(sig([approval()], true)).toBe(sig([approval()], true));
    expect(sig([approval()], false)).not.toBe(sig([approval()], true));
    expect(sig([], false)).toBe(sig([], false));
    expect(sig([], false)).not.toBe(sig([approval()], false));
  });

  test("any rendered change differs: id, tool, words, private flag, prefix", () => {
    const base = sig([approval()], false);
    expect(sig([approval({ id: "ap-2" })], false)).not.toBe(base);
    expect(sig([approval({ tool: "write" })], false)).not.toBe(base);
    expect(sig([approval({ plainSummary: "delete the other folder" })], false)).not.toBe(base);
    expect(sig([approval({ privateFile: true })], false)).not.toBe(base);
    expect(sig([approval({ plainBashPrefix: "the copy command" })], false)).not.toBe(base);
    expect(sig([approval(), approval({ id: "ap-2" })], false)).not.toBe(base);
  });

  test("plain signature ignores raw-only fields; detail ignores plain-only", () => {
    const base = sig([approval()], false);
    expect(sig([approval({ summary: "totally different raw", detail: "elsewhere" })], false)).toBe(base);
    const detailBase = sig([approval()], true);
    expect(sig([approval({ plainSummary: "different plain", plainBashPrefix: "x" })], true)).toBe(detailBase);
    expect(sig([approval({ summary: "different raw" })], true)).not.toBe(detailBase);
  });

  test("boundary collisions cannot alias two different lists", () => {
    expect(sig([approval({ id: "ab", tool: "c" })], false)).not.toBe(
      sig([approval({ id: "a", tool: "bc" })], false),
    );
  });

  test("hostile shapes never throw and sign as empty/stable", () => {
    for (const bad of [null, undefined, "x", 42, {}]) expect(sig(bad, false)).toBe("");
    expect(sig([null, 42, "x", {}], false)).toBe(sig([null, 42, "x", {}], false));
    expect(sig([approval({ id: 42, tool: null, plainSummary: { x: 1 } })], false)).toBe(
      sig([approval({ id: 42, tool: null, plainSummary: { x: 1 } })], false),
    );
    const many = Array.from({ length: 100 }, (_, i) => approval({ id: `ap-${i}` }));
    // Capped at 16 approvals: entries past the cap cannot change it.
    expect(sig(many, false)).toBe(sig(many.slice(0, 16), false));
  });
});

describe("newApprovalIds (extracted client code)", () => {
  test("only unseen ids are fresh, in order", () => {
    expect(fresh([], [approval()])).toEqual(["ap-1"]);
    expect(fresh(["ap-1"], [approval()])).toEqual([]);
    expect(fresh(["ap-1"], [approval(), approval({ id: "ap-2" })])).toEqual(["ap-2"]);
    expect(fresh(["ap-9"], [approval({ id: "ap-2" }), approval()])).toEqual(["ap-2", "ap-1"]);
  });

  test("duplicates within one list announce once", () => {
    expect(fresh([], [approval(), approval(), approval({ id: "ap-2" })])).toEqual(["ap-1", "ap-2"]);
  });

  test("hostile shapes never throw, never invent ids, capped", () => {
    for (const bad of [null, undefined, "x", 42, {}]) expect(fresh([], bad)).toEqual([]);
    expect(fresh(null, [approval()])).toEqual(["ap-1"]);
    expect(fresh("ap-1", [approval()])).toEqual(["ap-1"]);
    expect(fresh([42, null], [approval()])).toEqual(["ap-1"]);
    expect(fresh([], [null, {}, { id: "" }, { id: 7 }, { id: "x".repeat(257) }, approval()])).toEqual(["ap-1"]);
    const many = Array.from({ length: 100 }, (_, i) => approval({ id: `ap-${i}` }));
    expect(fresh([], many).length).toBe(16);
  });
});

describe("approval focus/announcement wiring in the served Board", () => {
  test("served client JS parses as a whole (template-escape pin)", () => {
    expect(() => new Function(CLIENT_JS)).not.toThrow();
  });

  test("announcer markup ships in both modes, sr-only polite status", () => {
    for (const html of [starterHtml, advancedHtml]) {
      expect(html).toContain('<p id="approval-announcer" class="sr-only" role="status" aria-live="polite"></p>');
      expect(html).toContain('id="approval-panel" hidden role="region" aria-label="FeverBug needs your okay"');
    }
  });

  test("approval surfaces are focus scopes with stable button keys", () => {
    expect(CLIENT_JS).toContain("'approval-panel', 'workflow-launcher', 'workflow-launcher-advanced'");
    expect(CLIENT_JS).toContain("focusKeyFor('approval', a.id + ':' + decision)");
    expect(CLIENT_JS).toContain("focusKeyFor('wf-approval', a.id + ':' + decision)");
    expect(CLIENT_JS).toContain("stopBtn.dataset.focusKey = 'wf-stop:current'");
  });

  test("identical polls skip rebuilds on all three poll-rendered surfaces", () => {
    expect(CLIENT_JS).toContain("if (panel.dataset.renderSig === sig) return; // identical buttons: keep DOM + focus as they are");
    expect(CLIENT_JS).toContain("if (runHost.dataset.renderSig === sig) continue; // identical panel: keep DOM + focus as they are");
    expect(CLIENT_JS).toContain("if (host.dataset.renderSig === sig) return; // identical result: keep DOM + focus as they are");
    // Capture before rebuild, restore after, in both approval renders.
    const approvalsAt = CLIENT_JS.indexOf("function renderApprovals");
    const captureAt = CLIENT_JS.indexOf("const savedFocus = captureFocus();", approvalsAt);
    const clearAt = CLIENT_JS.indexOf("panel.textContent = '';", approvalsAt);
    const restoreAt = CLIENT_JS.indexOf("restoreFocus(savedFocus);", approvalsAt);
    expect(captureAt).toBeGreaterThan(approvalsAt);
    expect(clearAt).toBeGreaterThan(captureAt);
    expect(restoreAt).toBeGreaterThan(clearAt);
    const wfAt = CLIENT_JS.indexOf("function wfRenderRun");
    expect(CLIENT_JS.indexOf("const savedFocus = captureFocus();", wfAt)).toBeGreaterThan(wfAt);
    expect(CLIENT_JS.indexOf("restoreFocus(savedFocus);", wfAt)).toBeGreaterThan(wfAt);
  });

  test("decided approvals stay disabled across rebuilds; failed POST re-enables", () => {
    expect(CLIENT_JS).toContain("if (decidedApprovalIds.has(a.id)) btn.disabled = true;");
    expect(CLIENT_JS).toContain("if (decidedWfApprovalIds.has(a.id)) btn.disabled = true;");
    expect(CLIENT_JS).toContain("decidedApprovalIds.delete(a.id);");
    expect(CLIENT_JS).toContain("decidedWfApprovalIds.delete(a.id);");
  });

  test("announcer speaks plain words only, capped, only for fresh ids", () => {
    expect(CLIENT_JS).toContain("const fresh = newApprovalIds(seenApprovalIds, list);");
    expect(CLIENT_JS).toContain("const wfFresh = newApprovalIds(seenWfApprovalIds, wfPending);");
    const announceAt = CLIENT_JS.indexOf("function announceApproval");
    const announceBody = CLIENT_JS.slice(announceAt, CLIENT_JS.indexOf("function captureFocus", announceAt));
    expect(announceBody).toContain("a.plainSummary");
    expect(announceBody).toContain(".slice(0, 320)");
    expect(announceBody).not.toContain("a.summary");
    expect(announceBody).not.toContain("a.detail");
  });

  test("workflow panel is no longer a whole-panel live region", () => {
    const wfAt = CLIENT_JS.indexOf("function wfRenderRun");
    const wfBody = CLIENT_JS.slice(wfAt, CLIENT_JS.indexOf("function wfApplySnapshot", wfAt));
    expect(wfBody).toContain("panel.setAttribute('role', 'region');");
    expect(wfBody).not.toContain("aria-live");
  });
});
