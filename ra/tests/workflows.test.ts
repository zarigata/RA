// tests/workflows.test.ts — P4.9 saved workflow scripts: validation
// (named errors), dry-run plans, recorded end-to-end runs on the
// Legion scheduler, budget denial (exit 5), gate routing, branch
// routing, parallel scope-claim serialisation, run-record
// persistence, and Board tree emission.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyError, EXIT } from "../src/exit-codes.ts";
import type { LegionTreeEvent } from "../src/legion/types.ts";
import { AgentTreeStore, buildBoardState, workflowRunTasks } from "../src/server/web.ts";
import {
  buildPlan,
  defineWorkflow,
  listWorkflowRuns,
  loadWorkflows,
  renderPlan,
  resolveInputs,
  runWorkflow,
  scaffoldWorkflow,
  validateWorkflow,
  type WorkflowDef,
} from "../src/workflows/index.ts";

function tmpProject(): string {
  const dir = tmpTracker.dir("ra-workflow-");
  writeFileSync(join(dir, "a.ts"), "export const needle = 1;\n");
  writeFileSync(join(dir, "b.ts"), "export const other = 2;\n");
  return dir;
}

function runsDir(): string {
  return tmpTracker.dir("ra-workflow-runs-");
}

const base = (over: Partial<WorkflowDef> = {}): WorkflowDef =>
  defineWorkflow({
    name: "test-wf",
    description: "test workflow",
    budgetTokens: 100_000,
    steps: [{ kind: "agent", id: "only", role: "scout", prompt: "look around", budgetTokens: 10_000 }],
    ...over,
  });

describe("workflow validation", () => {
  test("a minimal valid workflow passes", () => {
    expect(validateWorkflow(base()).errors).toEqual([]);
  });

  test("cycle is named", () => {
    const def = base({
      steps: [
        { kind: "agent", id: "a", role: "scout", prompt: "{b.summary}", budgetTokens: 100 },
        { kind: "agent", id: "b", role: "scout", prompt: "{a.summary}", budgetTokens: 100 },
      ],
    });
    expect(validateWorkflow(def).errors.join("\n")).toContain("cycle detected");
  });

  test("unknown step and input refs are named", () => {
    const def = base({
      inputs: { topic: { type: "string", default: "x" } },
      steps: [{ kind: "agent", id: "a", role: "scout", prompt: "{nope.summary} and {input.missing}", budgetTokens: 100 }],
    });
    const errors = validateWorkflow(def).errors.join("\n");
    expect(errors).toContain("unknown-ref 'nope'");
    expect(errors).toContain("unknown-ref 'input.missing'");
  });

  test("scope-less write steps are refused (agent and tool)", () => {
    const def = base({
      steps: [
        { kind: "agent", id: "w", role: "builder", prompt: "write it", write: true, budgetTokens: 100 },
        { kind: "tool", id: "t", tool: "test", write: true },
      ],
    });
    const errors = validateWorkflow(def).errors.join("\n");
    expect(errors.match(/undeclared-scope/g)?.length).toBe(2);
  });

  test("budget overflow: step sum above workflow budget, and parallel below children", () => {
    const over = base({
      budgetTokens: 150,
      steps: [
        { kind: "agent", id: "a", role: "scout", prompt: "x", budgetTokens: 100 },
        { kind: "agent", id: "b", role: "scout", prompt: "y", budgetTokens: 100 },
      ],
    });
    expect(validateWorkflow(over).errors.join("\n")).toContain("budget-overflow");
    const par = base({
      steps: [{
        kind: "parallel", id: "p", budgetTokens: 50,
        steps: [{ kind: "agent", id: "c", role: "scout", prompt: "x", budgetTokens: 100 }],
      }],
    });
    expect(validateWorkflow(par).errors.join("\n")).toContain("below its children sum");
  });

  test("unknown role, unknown tool (strict), missing budget, duplicate id", () => {
    const def = base({
      steps: [
        { kind: "agent", id: "a", role: "wizard" as never, prompt: "x", budgetTokens: 100 },
        { kind: "agent", id: "a", role: "scout", prompt: "y", budgetTokens: 0 },
        { kind: "tool", id: "t", tool: "teleport" },
      ],
    });
    const errors = validateWorkflow(def, { strictTools: true }).errors.join("\n");
    expect(errors).toContain("unknown-role 'wizard'");
    expect(errors).toContain("duplicate-step-id 'a'");
    expect(errors).toContain("missing-budget");
    expect(errors).toContain("unknown-tool 'teleport'");
  });

  test("requiresPack defers pack tools at discovery, strict at run", () => {
    const def = base({ requiresPack: "mmorpg", steps: [{ kind: "tool", id: "t", tool: "count-py-tests" }] });
    expect(validateWorkflow(def).errors).toEqual([]);
    expect(validateWorkflow(def, { strictTools: true }).errors.join("\n")).toContain("unknown-tool 'count-py-tests'");
    expect(validateWorkflow(def, { strictTools: true, knownTools: ["count-py-tests"] }).errors).toEqual([]);
  });

  test("branch target and gate route errors are named", () => {
    const def = base({
      steps: [
        { kind: "gate", id: "g", check: { kind: "file-exists", path: "x" }, onFail: { routeTo: "ghost" } },
        { kind: "branch", id: "br", on: "g", when: { field: "status", equals: "done" }, then: "also-ghost" },
      ],
    });
    const errors = validateWorkflow(def).errors.join("\n");
    expect(errors).toContain("gate-route-missing 'ghost'");
    expect(errors).toContain("branch-target-missing 'also-ghost'");
  });
});

describe("inputs + dry-run plan", () => {
  test("resolveInputs coerces, defaults, and refuses unknown/missing", () => {
    const def = base({
      inputs: {
        topic: { type: "string", default: "code" },
        count: { type: "number", required: true },
        flag: { type: "boolean", default: false },
        items: { type: "json", default: [] },
      },
    });
    expect(resolveInputs(def, { count: "3", flag: "yes", items: "[1,2]" })).toEqual({ topic: "code", count: 3, flag: true, items: [1, 2] });
    expect(() => resolveInputs(def, {})).toThrow("missing required input 'count'");
    expect(() => resolveInputs(def, { count: "1", bogus: "x" })).toThrow("unknown input 'bogus'");
    expect(() => resolveInputs(def, { count: "abc" })).toThrow("needs a number");
  });

  test("dry-run plan: waves respect deps, lanes and budgets are named", () => {
    const def = base({
      steps: [
        { kind: "tool", id: "inv", tool: "glob", args: { pattern: "*.ts" } },
        { kind: "agent", id: "look", role: "scout", prompt: "{inv.summary}", budgetTokens: 5_000 },
        { kind: "gate", id: "ok", check: { kind: "step-status", step: "look", status: "done" } },
      ],
    });
    const plan = buildPlan(def, {});
    expect(plan.waves.map((w) => w.map((s) => s.id))).toEqual([["inv"], ["look"], ["ok"]]);
    expect(plan.waves[0]![0]!.lane).toBe("tool:glob");
    expect(plan.waves[1]![0]!.lane).toStartWith("llm:scout→");
    expect(plan.waves[1]![0]!.budgetTokens).toBe(5_000);
    expect(renderPlan(def, plan)).toContain("wave 2:");
  });
});

describe("recorded end-to-end runs", () => {
  test("tool → parallel scouts → gate → report, with record + Board events", async () => {
    const cwd = tmpProject();
    const runs = runsDir();
    const events: LegionTreeEvent[] = [];
    const def = defineWorkflow({
      name: "mini-inventory",
      description: "mini inventory",
      budgetTokens: 100_000,
      steps: [
        { kind: "tool", id: "inv", tool: "glob", args: { pattern: "*.ts" } },
        {
          kind: "parallel", id: "scouts", inputs: ["inv"],
          steps: [
            { kind: "agent", id: "s-a", role: "scout", prompt: "Count files: {inv.summary}", budgetTokens: 5_000 },
            { kind: "agent", id: "s-b", role: "scout", prompt: "Name files: {inv.summary}", budgetTokens: 5_000 },
          ],
        },
        { kind: "gate", id: "ok", check: { kind: "step-summary", step: "scouts", includes: "files" } },
        { kind: "agent", id: "report", role: "docs", prompt: "Report: {scouts.summary}", inputs: ["scouts", "ok"], budgetTokens: 5_000 },
      ],
      recordedHandlers: {
        "s-a": (prompt) => `found ${(prompt.match(/\.ts/g) ?? []).length} files`,
        "s-b": () => "files: a.ts, b.ts",
        report: (prompt) => `report: ${prompt.includes("found") ? "inventory complete" : "incomplete"}`,
      },
    });
    const record = await runWorkflow(def, { cwd, inputs: {}, runsDir: runs, emitTree: (e) => { events.push(e); } });
    expect(record.status).toBe("completed");
    expect(record.totals.done).toBe(4);
    expect(record.result).toContain("inventory complete");
    expect(record.totals.tokensIn + record.totals.tokensOut).toBeGreaterThan(0);

    // Run record persisted and listable.
    const listed = listWorkflowRuns(runs);
    expect(listed.length).toBe(1);
    expect(listed[0]!.id).toBe(record.id);
    expect(existsSync(join(runs, `${record.id}.json`))).toBe(true);

    // Board events: workflow root → step nodes → subagent nodes.
    const root = events.find((e) => e.id === record.id);
    expect(root?.role).toBe("workflow");
    const scoutStep = events.find((e) => e.id === `${record.id}-scouts` && e.status === "done");
    expect(scoutStep?.parentId).toBe(record.id);
    const subagent = events.find((e) => e.id.includes("-s-a-sub") && e.status === "done");
    expect(subagent?.parentId).toBe(`${record.id}-s-a`);

    // Board past-tasks merge: the record becomes a task row.
    const rows = workflowRunTasks(listed);
    expect(rows[0]!.title).toBe("workflow mini-inventory");
    expect(rows[0]!.status).toBe("done");
    const store = new AgentTreeStore();
    process.env.RA_WORKFLOWS_RUNS_DIR = runs;
    try {
      const board = buildBoardState(store, Date.now(), cwd);
      expect(board.tasks.some((t) => t.id === record.id)).toBe(true);
    } finally {
      delete process.env.RA_WORKFLOWS_RUNS_DIR;
    }
    rmSync(cwd, { recursive: true, force: true });
    rmSync(runs, { recursive: true, force: true });
  });

  test("budget denial: overspend wave 1, wave 2 denied, exit 5, record saved", async () => {
    const cwd = tmpProject();
    const runs = runsDir();
    const def = defineWorkflow({
      name: "hungry",
      description: "overspends",
      budgetTokens: 2_000,
      steps: [
        { kind: "agent", id: "first", role: "builder", prompt: "big job", budgetTokens: 1_000 },
        { kind: "agent", id: "second", role: "builder", prompt: "after {first.summary}", budgetTokens: 1_000 },
      ],
    });
    let thrown: unknown;
    try {
      await runWorkflow(def, {
        cwd, inputs: {}, runsDir: runs,
        runLlm: async () => ({ text: "done", tokensIn: 4_000, tokensOut: 1_000, costUsd: 0 }),
      });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeDefined();
    expect(classifyError(thrown)).toBe(EXIT.BUDGET);
    const listed = listWorkflowRuns(runs);
    expect(listed[0]!.status).toBe("denied");
    expect(listed[0]!.steps.find((s) => s.stepId === "second")?.status).toBe("denied");
    rmSync(cwd, { recursive: true, force: true });
    rmSync(runs, { recursive: true, force: true });
  });

  test("gate failure routes to recovery; dependent of the gate is skipped", async () => {
    const cwd = tmpProject();
    const runs = runsDir();
    const def = defineWorkflow({
      name: "routed",
      description: "gate routing",
      budgetTokens: 50_000,
      steps: [
        { kind: "gate", id: "check", check: { kind: "file-exists", path: "missing.txt" }, onFail: { routeTo: "recover" } },
        { kind: "agent", id: "happy", role: "docs", prompt: "all good", inputs: ["check"], budgetTokens: 5_000 },
        { kind: "agent", id: "recover", role: "docs", prompt: "recover from {check.summary}", budgetTokens: 5_000 },
      ],
      recordedHandlers: { recover: () => "recovered: missing.txt noted", happy: () => "happy path" },
    });
    const record = await runWorkflow(def, { cwd, inputs: {}, runsDir: runs });
    expect(record.status).toBe("completed");
    expect(record.steps.find((s) => s.stepId === "check")?.status).toBe("error");
    expect(record.steps.find((s) => s.stepId === "happy")?.status).toBe("skipped");
    expect(record.steps.find((s) => s.stepId === "recover")?.status).toBe("done");
    expect(record.annotations.join("\n")).toContain("routed to 'recover'");
    rmSync(cwd, { recursive: true, force: true });
    rmSync(runs, { recursive: true, force: true });
  });

  test("gate stop ends the run failed; branch routes then/else exclusively", async () => {
    const cwd = tmpProject();
    const runs = runsDir();
    const stopDef = defineWorkflow({
      name: "stopped",
      description: "gate stop",
      budgetTokens: 50_000,
      steps: [
        { kind: "gate", id: "check", check: { kind: "file-exists", path: "missing.txt" } },
        { kind: "agent", id: "after", role: "docs", prompt: "never", inputs: ["check"], budgetTokens: 5_000 },
      ],
    });
    const stopped = await runWorkflow(stopDef, { cwd, inputs: {}, runsDir: runs });
    expect(stopped.status).toBe("failed");
    expect(stopped.steps.find((s) => s.stepId === "after")?.status).toBe("skipped");

    const branchDef = defineWorkflow({
      name: "branched",
      description: "branch routing",
      budgetTokens: 50_000,
      steps: [
        { kind: "gate", id: "check", check: { kind: "file-exists", path: "a.ts" } },
        { kind: "branch", id: "route", on: "check", when: { field: "testStatus", equals: "pass" }, then: "yes-path", else: "no-path" },
        { kind: "agent", id: "yes-path", role: "docs", prompt: "yes", budgetTokens: 5_000 },
        { kind: "agent", id: "no-path", role: "docs", prompt: "no", budgetTokens: 5_000 },
      ],
      recordedHandlers: { "yes-path": () => "took yes", "no-path": () => "took no" },
    });
    const branched = await runWorkflow(branchDef, { cwd, inputs: {}, runsDir: runs });
    expect(branched.status).toBe("completed");
    expect(branched.steps.find((s) => s.stepId === "yes-path")?.status).toBe("done");
    expect(branched.steps.find((s) => s.stepId === "no-path")?.status).toBe("skipped");
    expect(branched.result).toBe("took yes");
    rmSync(cwd, { recursive: true, force: true });
    rmSync(runs, { recursive: true, force: true });
  });

  test("parallel scope claims: overlapping scopes serialise, disjoint run parallel", async () => {
    const cwd = tmpProject();
    const runs = runsDir();
    const runWithScopes = async (scopesA: string[], scopesB: string[]) => {
      let running = 0;
      let peak = 0;
      const def = defineWorkflow({
        name: "claims",
        description: "claim serialisation",
        budgetTokens: 50_000,
        steps: [{
          kind: "parallel", id: "fan",
          steps: [
            { kind: "agent", id: "one", role: "builder", prompt: "one", scopes: scopesA, budgetTokens: 5_000 },
            { kind: "agent", id: "two", role: "builder", prompt: "two", scopes: scopesB, budgetTokens: 5_000 },
          ],
        }],
      });
      await runWorkflow(def, {
        cwd, inputs: {}, runsDir: runs,
        runLlm: async () => {
          running++;
          peak = Math.max(peak, running);
          await new Promise((r) => setTimeout(r, 40));
          running--;
          return { text: "done", tokensIn: 10, tokensOut: 5, costUsd: 0 };
        },
      });
      return peak;
    };
    expect(await runWithScopes(["src/shared.ts"], ["src/shared.ts"])).toBe(1);
    expect(await runWithScopes(["src/a.ts"], ["src/b.ts"])).toBe(2);
    rmSync(cwd, { recursive: true, force: true });
    rmSync(runs, { recursive: true, force: true });
  });

  test("moa step recorded: synthesis flows to the next step, board artifact recorded", async () => {
    const cwd = tmpProject();
    const runs = runsDir();
    const boards = tmpTracker.dir("ra-workflow-boards-");
    const def = defineWorkflow({
      name: "moa-mini",
      description: "moa step",
      budgetTokens: 100_000,
      steps: [
        { kind: "moa", id: "review", prompt: "Review a.ts for issues", layers: 2, budgetTokens: 50_000 },
        { kind: "agent", id: "verdict", role: "verify", prompt: "Verdict on: {review.summary}", budgetTokens: 5_000 },
      ],
      recordedHandlers: {
        "moa:review": () => "Recorded proposal: a.ts is fine.",
        "moa:review:synthesis": () => "Synthesis: ship it.",
        verdict: (prompt) => `verdict: ${prompt.includes("ship it") ? "ship" : "hold"}`,
      },
    });
    const record = await runWorkflow(def, { cwd, inputs: {}, runsDir: runs, boardRoot: boards });
    expect(record.status).toBe("completed");
    const moa = record.steps.find((s) => s.stepId === "review");
    expect(moa?.summary).toContain("ship it");
    expect(moa?.artifacts.some((a) => a.startsWith("board:"))).toBe(true);
    expect(record.result).toBe("verdict: ship");
    rmSync(cwd, { recursive: true, force: true });
    rmSync(runs, { recursive: true, force: true });
    rmSync(boards, { recursive: true, force: true });
  });
});

describe("discovery + shipped workflows", () => {
  test("scaffold passes validation and loads", async () => {
    const dir = tmpTracker.dir("ra-workflow-scaffold-");
    process.env.RA_WORKFLOWS_DIR = dir;
    try {
      const file = scaffoldWorkflow("my-flow", dir);
      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file, "utf-8")).toContain("defineWorkflow");
      const { workflows, failures } = await loadWorkflows(dir);
      expect(failures).toEqual([]);
      expect(workflows.map((w) => w.def.name)).toEqual(["my-flow"]);
      expect(() => scaffoldWorkflow("my-flow", dir)).toThrow("already exists");
    } finally {
      delete process.env.RA_WORKFLOWS_DIR;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the six shipped workflows load and validate", async () => {
    const repoRoot = join(import.meta.dir, "..", "..");
    const { workflows, failures } = await loadWorkflows(repoRoot);
    expect(failures).toEqual([]);
    expect(workflows.map((w) => w.def.name).sort()).toEqual(["matrix-refresh", "meta-watch", "pack-inventory", "pilot-fix", "profile-iterate", "review-change"]);
    const inventory = workflows.find((w) => w.def.name === "pack-inventory")!;
    // P5.4: steps derive from the bound pack's inventory spec (any pack).
    expect(inventory.def.packInventory).toBe(true);
    expect(inventory.def.requiresPack).toBeUndefined();
    expect(inventory.def.steps).toEqual([]);
  });

  test("runWorkflow refuses a pack-bound workflow without its pack", async () => {
    const cwd = tmpProject();
    const def = base({ requiresPack: "mmorpg", steps: [{ kind: "tool", id: "t", tool: "count-py-tests" }] });
    await expect(runWorkflow(def, { cwd, inputs: {}, runsDir: runsDir() })).rejects.toThrow("requires pack 'mmorpg'");
    rmSync(cwd, { recursive: true, force: true });
  });
});
