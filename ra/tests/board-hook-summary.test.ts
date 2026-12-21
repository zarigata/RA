// P9 639 shadow-verdict aggregate on Board: counts derive from the
// same hook nodes the tree renders; names/reasons never enter the
// summary. Starter plain-words practice card + advanced exact line,
// both hidden when nothing fired.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// buildBoardState scans $HOME sessions — isolate from the real home.
const realHome = process.env.HOME;
const tmpHome = mkdtempSync(join(tmpdir(), "ra-hook-summary-home-"));
process.env.HOME = tmpHome;
// Restore HOME before removing the dir. HOME stayed bound to the removed
// dir for the rest of the test process, so every later test file (and
// each bun child it spawned) recreated it by writing under $HOME —
// ~600K of Bun transpiler cache per suite run (issue #25).
afterAll(() => {
  if (realHome === undefined) delete process.env.HOME;
  else process.env.HOME = realHome;
  rmSync(tmpHome, { recursive: true, force: true });
});
import {
  AgentTreeStore,
  buildBoardState,
  CLIENT_JS,
  hookVerdictSummary,
  renderBoard,
  renderHookSummary,
  renderStarterHookPractice,
  type TreeNode,
} from "../src/server/web.ts";

function node(partial: Partial<TreeNode>): TreeNode {
  return {
    id: Math.random().toString(36).slice(2),
    role: "agent",
    task: "work",
    status: "done",
    kind: "llm",
    tokensIn: 0,
    tokensOut: 0,
    costUsd: 0,
    startedAt: 0,
    children: [],
    ...partial,
  };
}
function hook(result: string, role = "hook:guard"): TreeNode {
  return node({ kind: "hook", role, task: "PreToolUse", result });
}

describe("hookVerdictSummary counter", () => {
  test("empty and hook-free trees count zero", () => {
    expect(hookVerdictSummary([])).toEqual({ firings: 0, blocked: 0, shadowBlock: 0, shadowModify: 0, shadow: 0 });
    expect(hookVerdictSummary([node({}), node({ kind: "tool" })]).firings).toBe(0);
  });

  test("counts nested decisions exactly, unknown decisions are firings only", () => {
    const tree = [
      node({
        children: [
          hook("shadow-block: would block bash"),
          hook("shadow-block"),
          hook("shadow-modify: would change input"),
          hook("block: no"),
          hook("failed-closed: timeout"),
          hook("allow"),
          hook("annotate: note"),
          hook("modify"),
          hook("something-new: future decision"),
          hook(""),
        ],
      }),
      hook("shadow-block"),
    ];
    expect(hookVerdictSummary(tree)).toEqual({
      firings: 11, blocked: 2, shadowBlock: 3, shadowModify: 1, shadow: 4,
    });
  });

  test("decision is the first token only — hostile result text cannot fake a verdict", () => {
    const tree = [hook("allow shadow-block"), hook("xshadow-block"), hook("shadow-blocked")];
    const h = hookVerdictSummary(tree);
    expect(h.firings).toBe(3);
    expect(h.shadow).toBe(0);
    expect(h.blocked).toBe(0);
  });

  test("cyclic and huge trees terminate", () => {
    const a = node({ kind: "hook", result: "shadow-block" });
    const b = node({ children: [a] });
    a.children = [b];
    expect(hookVerdictSummary([a]).shadowBlock).toBe(1);
    const huge = Array.from({ length: 50_000 }, () => hook("shadow-block"));
    expect(hookVerdictSummary(huge).shadowBlock).toBe(50_000);
  });
});

describe("advanced summary line", () => {
  test("hidden when no hook fired", () => {
    expect(renderHookSummary([])).toBe("");
    expect(renderHookSummary([node({})])).toBe("");
  });

  test("exact counts + promote teaching when shadow verdicts exist", () => {
    const html = renderHookSummary([hook("shadow-block"), hook("shadow-block"), hook("shadow-modify"), hook("block")]);
    expect(html).toContain("Hooks in this live tree: 4 firings · 1 blocked · 3 shadow (2 would-block, 1 would-modify).");
    expect(html).toContain("never block or change anything");
    expect(html).toContain('mode: "enforce"');
  });

  test("no shadow: no promote teaching; singular firing grammar", () => {
    const html = renderHookSummary([hook("allow")]);
    expect(html).toContain("1 firing.");
    expect(html).not.toContain("shadow");
    expect(html).not.toContain("enforce");
  });

  test("hook names and reasons never leak into the summary", () => {
    const html = renderHookSummary([
      hook("shadow-block: SECRET-VALUE-123 in reason", "hook:secret-guard-name"),
    ]);
    expect(html).not.toContain("SECRET-VALUE-123");
    expect(html).not.toContain("secret-guard-name");
  });
});

describe("starter practice card", () => {
  function stateWith(tree: TreeNode[]) {
    const state = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp");
    state.tree = tree;
    return state;
  }

  test("hidden without shadow verdicts (even with real blocks)", () => {
    expect(renderStarterHookPractice(stateWith([]))).toBe("");
    expect(renderStarterHookPractice(stateWith([hook("block"), hook("allow")]))).toBe("");
  });

  test("plain words, exact counts, stopped-nothing honesty, no jargon", () => {
    const html = renderStarterHookPractice(stateWith([
      hook("shadow-block: SECRET-VALUE-123", "hook:secret-guard-name"),
      hook("shadow-block"),
      hook("shadow-modify"),
    ]));
    expect(html).toContain("Safety checks in practice mode");
    expect(html).toContain("would have stopped 2 actions and would have changed 1 action before it ran");
    expect(html).toContain("stopped and changed nothing");
    for (const jargon of [/\bhook\b/i, /\bshadow\b/i, /\benforce\b/i, /SECRET-VALUE-123/, /secret-guard-name/]) {
      expect(html).not.toMatch(jargon);
    }
  });

  test("singular grammar, modify-only", () => {
    const html = renderStarterHookPractice(stateWith([hook("shadow-modify")]));
    expect(html).toContain("would have changed 1 action before it ran");
    expect(html).not.toContain("would have stopped");
  });
});

describe("Board wiring", () => {
  test("server render carries both hosts; client mirror re-renders on state", () => {
    const state = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp");
    state.tree = [hook("shadow-block"), hook("shadow-modify"), hook("block")];
    const html = renderBoard(state, "starter");
    expect(html).toContain('id="starter-hooks"');
    expect(html).toContain("Safety checks in practice mode");
    expect(html).toContain('id="hook-summary"');
    expect(html).toContain("3 firings · 1 blocked · 2 shadow (1 would-block, 1 would-modify)");
    expect(CLIENT_JS).toContain("function hookCounts");
    expect(CLIENT_JS).toContain("renderHookSummaryInto(s)");
    expect(CLIENT_JS).toContain("Safety checks in practice mode");
  });

  test("served client JS parses and its hookCounts mirror counts identically", () => {
    // Template-literal escape pin: a cooked \' or \s in the client
    // mirror breaks the whole Board script / miscounts shadow-block.
    expect(() => new Function(CLIENT_JS)).not.toThrow();
    const start = CLIENT_JS.indexOf("function hookCounts");
    const end = CLIENT_JS.indexOf("function renderHookSummaryInto", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const hookCounts = new Function(`${CLIENT_JS.slice(start, end)}; return hookCounts;`)() as (
      nodes: unknown,
    ) => ReturnType<typeof hookVerdictSummary>;
    const tree = [hook("shadow-block: x"), hook("shadow-modify"), hook("block"), hook("allow")];
    expect(hookCounts(tree)).toEqual(hookVerdictSummary(tree));
    expect(hookCounts([])).toEqual(hookVerdictSummary([]));
  });

  test("no firings: hosts present but empty (live update can fill them)", () => {
    const state = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp");
    const html = renderBoard(state, "advanced");
    expect(html).toContain('<div id="hook-summary"></div>');
    expect(html).toContain('<div id="starter-hooks"></div>');
    expect(html).not.toContain('<div class="result-card practice-card">');
  });
});
