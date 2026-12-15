// tests/board-status-announcement.test.ts — P9 Board run-status
// announcement integrity + workflow completion announcement
// (2026-12-15, captain priority: a11y above the secret-grammar
// tail). Audit: applyRunSnapshot re-said the run status into the
// polite live region #starter-status on every 2 s poll (screen
// reader re-announced "RA is on it" for the whole run), while a
// workflow finishing was never announced (named residual of the
// approval-focus slice). Pure helpers are extracted from the served
// client JS and hostile-tested directly.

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

type SaySig = (title: unknown, text: unknown) => string;
type Completion = (previous: unknown, run: unknown) => string;
function extractHelpers(): { saySig: SaySig; completion: Completion } {
  const start = CLIENT_JS.indexOf("function trapTargetIndex");
  const end = CLIENT_JS.indexOf("// focus-integrity:end", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const factory = new Function(
    `${CLIENT_JS.slice(start, end)}\nreturn { saySig: saySignature, completion: workflowCompletionWords };`,
  ) as () => { saySig: SaySig; completion: Completion };
  return factory();
}
const { saySig, completion } = extractHelpers();

describe("saySignature (extracted client code)", () => {
  test("identical title+words sign identically; any change differs", () => {
    expect(saySig("RA is on it", "Working…")).toBe(saySig("RA is on it", "Working…"));
    expect(saySig("Done", "Working…")).not.toBe(saySig("RA is on it", "Working…"));
    expect(saySig("RA is on it", "Still working…")).not.toBe(saySig("RA is on it", "Working…"));
    expect(saySig("", "")).toBe(saySig("", ""));
    expect(saySig("", "")).not.toBe(saySig("", "x"));
  });

  test("title/text boundary cannot collide", () => {
    expect(saySig("ab", "c")).not.toBe(saySig("a", "bc"));
    expect(saySig("1:a", "b")).not.toBe(saySig("1", ":ab"));
  });

  test("a change past 512 chars still differs (no capped-prefix skip)", () => {
    const base = "x".repeat(600);
    expect(saySig("RA is on it", base + "a")).not.toBe(saySig("RA is on it", base + "b"));
    expect(saySig("RA is on it", base)).not.toBe(saySig("RA is on it", base + "a"));
  });

  test("hostile shapes sign as empty, never throw", () => {
    for (const bad of [null, undefined, 42, {}, [], true]) {
      expect(saySig(bad, bad)).toBe(saySig("", ""));
      expect(saySig("Done", bad)).toBe(saySig("Done", ""));
    }
    expect(saySig("Done", "x".repeat(100_000))).toContain(":100000:");
  });
});

describe("workflowCompletionWords (extracted client code)", () => {
  const run = (over: Record<string, unknown> = {}) => ({
    status: "done",
    workflow: "deploy-prod-secret-name",
    plainWorkflow: "Ship the update",
    ...over,
  });

  test("observed busy→terminal transitions speak plain words once", () => {
    expect(completion("running", run())).toBe(
      "Finished: Ship the update. The result is in the saved workflows panel.",
    );
    expect(completion("waiting-approval", run({ status: "failed" }))).toBe(
      "Did not finish: Ship the update. The saved workflows panel says what happened.",
    );
    expect(completion("running", run({ status: "stopped" }))).toBe("Stopped: Ship the update.");
  });

  test("no observed transition stays silent: page load, repeats, idle", () => {
    for (const prev of [null, undefined, "", "idle", "done", "failed", "stopped", 42, {}]) {
      expect(completion(prev, run())).toBe("");
    }
    // Repeated terminal polls: previous is already terminal.
    expect(completion("done", run())).toBe("");
  });

  test("still busy or unknown status stays silent", () => {
    for (const status of ["running", "waiting-approval", "idle", "weird", "", null, 7]) {
      expect(completion("running", run({ status }))).toBe("");
    }
  });

  test("raw workflow name never speaks; missing plain name is generic", () => {
    const words = completion("running", run({ plainWorkflow: null }));
    expect(words).toBe("Finished: A saved workflow. The result is in the saved workflows panel.");
    expect(words).not.toContain("deploy-prod-secret-name");
    expect(completion("running", run({ plainWorkflow: "   " }))).toContain("A saved workflow");
    expect(completion("running", run({ plainWorkflow: 42 }))).toContain("A saved workflow");
  });

  test("name is whitespace-normalised and capped; words capped at 320", () => {
    expect(completion("running", run({ plainWorkflow: "  Ship\n\n the   update  " }))).toContain(
      "Finished: Ship the update.",
    );
    const long = completion("running", run({ plainWorkflow: "y".repeat(5000) }));
    expect(long.length).toBeLessThanOrEqual(320);
    expect(long).toContain("y".repeat(120));
    expect(long).not.toContain("y".repeat(121));
  });

  test("hostile run shapes stay silent, never throw", () => {
    for (const bad of [null, undefined, 42, "done", true, []]) {
      expect(completion("running", bad)).toBe("");
    }
  });
});

describe("status announcement wiring in the served Board", () => {
  test("completion announcer markup: sr-only polite, separate from approvals, both modes", () => {
    for (const html of [starterHtml, advancedHtml]) {
      expect(html).toContain('<p id="completion-announcer" class="sr-only" role="status" aria-live="polite"></p>');
      expect(html).toContain('<p id="approval-announcer" class="sr-only" role="status" aria-live="polite"></p>');
    }
  });

  test("starterSay signature-skips identical words before rebuilding", () => {
    const at = CLIENT_JS.indexOf("function starterSay");
    const body = CLIENT_JS.slice(at, CLIENT_JS.indexOf("function plainWord", at));
    const sigAt = body.indexOf("const sig = saySignature(title, text);");
    const skipAt = body.indexOf("if (host.dataset.saySig === sig) return;");
    const clearAt = body.indexOf("host.textContent = '';");
    expect(sigAt).toBeGreaterThan(-1);
    expect(skipAt).toBeGreaterThan(sigAt);
    expect(clearAt).toBeGreaterThan(skipAt);
    // A say invalidates the renderStarterStatus signature, and vice versa.
    expect(body).toContain("host.dataset.renderSig = '';");
    const statusAt = CLIENT_JS.indexOf("function renderStarterStatus");
    const statusBody = CLIENT_JS.slice(statusAt, CLIENT_JS.indexOf("let promptUpImproved", statusAt));
    expect(statusBody).toContain("host.dataset.saySig = '';");
  });

  test("workflow completion: prev-status tracked, announced once per transition", () => {
    expect(CLIENT_JS).toContain("let prevWfStatus = null;");
    const at = CLIENT_JS.indexOf("function wfApplySnapshot");
    const body = CLIENT_JS.slice(at, CLIENT_JS.indexOf("let wfPollInFlight", at));
    expect(body).toContain("const completion = workflowCompletionWords(prevWfStatus, run);");
    expect(body).toContain("prevWfStatus = typeof run.status === 'string' ? run.status : null;");
    expect(body).toContain("if (completion) announceCompletion(completion);");
    // Announcement computed from the PREVIOUS status before it updates.
    expect(body.indexOf("workflowCompletionWords(prevWfStatus, run)")).toBeLessThan(
      body.indexOf("prevWfStatus ="),
    );
  });

  test("announceCompletion writes only changed words to its own region", () => {
    const at = CLIENT_JS.indexOf("function announceCompletion");
    const body = CLIENT_JS.slice(at, CLIENT_JS.indexOf("function captureFocus", at));
    expect(body).toContain("document.getElementById('completion-announcer')");
    expect(body).toContain("if (host.textContent !== words) host.textContent = words;");
    expect(body).not.toContain("approval-announcer");
  });

  test("served client JS parses", () => {
    expect(() => new Function(CLIENT_JS)).not.toThrow();
  });
});
