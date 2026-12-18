// tests/workflow-tool-calls.test.ts — P11.2 residual: Board workflow
// runs record executed tool calls. Chain: Legion tool workers + live
// LLM lane (agent onEvent) -> SubagentResult -> StepOutput (run
// record, sanitized) -> BoardWorkflowResult -> session assistant turn
// (ATIF carries them). Recorded/scripted lanes only — no model, no
// paid API, labelled. Honest absences pinned: cache hits, recorded
// lane and gate steps record none; nothing is invented.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { LegionLead } from "../src/legion/lead.ts";
import { defineWorkflow, runWorkflow, type WorkflowDef } from "../src/workflows/index.ts";
import { BoardWorkflowManager, type BoardWorkflowExecutor } from "../src/server/board-workflow.ts";
import type { WorkflowLoadResult } from "../src/workflows/load.ts";
import type { SessionToolCall } from "../src/server/session.ts";

function tmpProject(): string {
  const dir = tmpTracker.dir("ra-wf-calls-");
  writeFileSync(join(dir, "a.ts"), "export const needle = 1;\n");
  return dir;
}

describe("legion tool-call recording", () => {
  test("tool worker records its executed call; cache hit records none", async () => {
    const dir = tmpProject();
    const lead = new LegionLead({
      project: "t", cwd: dir,
      runLlm: async () => ({ text: "x", tokensIn: 1, tokensOut: 1, costUsd: 0 }),
    });
    const report = await lead.run([
      { id: "g1", title: "grep needle", role: "scout", tool: { name: "grep", args: { pattern: "needle" } } },
      { id: "g2", title: "grep needle again", role: "scout", tool: { name: "grep", args: { pattern: "needle" } }, after: ["g1"] },
    ]);
    const [g1, g2] = report.results;
    expect(g1!.toolCalls).toHaveLength(1);
    expect(g1!.toolCalls![0]).toMatchObject({ tool: "grep", status: "done" });
    expect(g1!.toolCalls![0]!.observation).toContain("needle");
    expect(g2!.cacheHit).toBe(true);
    expect(g2!.toolCalls).toBeUndefined(); // executed nothing — honest absence
  });

  test("LLM lane tool calls pass through; error-carried calls salvage", async () => {
    const dir = tmpProject();
    const ok = new LegionLead({
      project: "t", cwd: dir,
      runLlm: async () => ({
        text: "done", tokensIn: 5, tokensOut: 5, costUsd: 0,
        toolCalls: [{ tool: "read", status: "done" as const, observation: "a.ts" }],
      }),
    });
    const r1 = await ok.run([{ id: "a", title: "look", role: "scout", prompt: "look" }]);
    expect(r1.results[0]!.toolCalls).toEqual([{ tool: "read", status: "done", observation: "a.ts" }]);

    const bad = new LegionLead({
      project: "t", cwd: dir,
      runLlm: async () => {
        const e = new Error("lane died") as Error & { toolCalls?: unknown };
        e.toolCalls = [{ tool: "bash", status: "error", observation: "exit 1" }];
        throw e;
      },
    });
    const r2 = await bad.run([{ id: "a", title: "look", role: "scout", prompt: "look" }]);
    expect(r2.results[0]!.status).toBe("error");
    expect(r2.results[0]!.toolCalls).toEqual([{ tool: "bash", status: "error", observation: "exit 1" }]);
  });
});

describe("workflow step outputs carry sanitized tool calls", () => {
  test("tool step stamped, recorded-lane agent + gate honest-empty, parallel aggregates", async () => {
    const cwd = tmpProject();
    const runs = tmpTracker.dir("ra-wf-calls-runs-");
    const def = defineWorkflow({
      name: "calls-wf", description: "tool calls", budgetTokens: 100_000,
      steps: [
        {
          kind: "parallel", id: "fan",
          steps: [
            { kind: "tool", id: "inv", tool: "glob", args: { pattern: "*.ts" } },
            { kind: "agent", id: "look", role: "scout", prompt: "look", budgetTokens: 5_000 },
          ],
        },
        { kind: "gate", id: "ok", check: { kind: "step-status", step: "fan", status: "done" }, inputs: ["fan"] },
      ],
      recordedHandlers: { look: () => "looked" },
    });
    const record = await runWorkflow(def, { cwd, inputs: {}, runsDir: runs });
    expect(record.status).toBe("completed");
    const fan = record.steps.find((s) => s.stepId === "fan")!;
    const inv = fan.children!.find((c) => c.stepId === "inv")!;
    const look = fan.children!.find((c) => c.stepId === "look")!;
    expect(inv.toolCalls).toHaveLength(1);
    expect(inv.toolCalls![0]).toMatchObject({ tool: "glob", status: "done" });
    expect(look.toolCalls).toBeUndefined(); // recorded lane executed no tools
    expect(fan.toolCalls).toEqual(inv.toolCalls); // parent aggregates children
    expect(record.steps.find((s) => s.stepId === "ok")!.toolCalls).toBeUndefined();
  });

  test("secret-shaped observation is redacted before the run record persists", async () => {
    const cwd = tmpProject();
    const runs = tmpTracker.dir("ra-wf-calls-runs-");
    const secret = "sk-" + "b".repeat(30);
    writeFileSync(join(cwd, "leak.ts"), `export const k = "${secret}";\n`);
    const def = defineWorkflow({
      name: "leak-wf", description: "leak", budgetTokens: 100_000,
      steps: [{ kind: "tool", id: "g", tool: "grep", args: { pattern: "sk-" } }],
    });
    const record = await runWorkflow(def, { cwd, inputs: {}, runsDir: runs });
    const calls = record.steps[0]!.toolCalls!;
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls)).not.toContain(secret);
  });
});

describe("board workflow session recording", () => {
  const def: WorkflowDef = {
    name: "review-thing", description: "Review", budgetTokens: 10_000,
    steps: [{ kind: "tool", id: "inv", title: "list", tool: "glob", args: { pattern: "*.ts" } }],
  };
  const loadResult = (): WorkflowLoadResult => ({ workflows: [{ def, file: "/w/review-thing.ts" }], failures: [] });
  const until = async (fn: () => boolean) => {
    const t0 = Date.now();
    while (!fn()) {
      if (Date.now() - t0 > 2000) throw new Error("until() timed out");
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  test("executor tool calls land on the recorded assistant turn", async () => {
    const recorded: Array<[string, string, string | undefined, SessionToolCall[] | undefined]> = [];
    const executor: BoardWorkflowExecutor = async () => ({
      recordId: "wf-1", status: "completed", result: "All good.",
      stepsDone: 1, stepsTotal: 1, tokensIn: 0, tokensOut: 0, costUsd: 0,
      toolCalls: [{ tool: "glob", status: "done", observation: "a.ts" }],
    });
    const m = new BoardWorkflowManager({
      cwd: "/tmp", loadWorkflows: async () => loadResult(), executor,
      recordSession: (role, content, model, toolCalls) => recorded.push([role, content, model, toolCalls]),
      cancelActive: () => true,
    });
    const preview = await m.preview("review-thing", {}, undefined);
    if (!preview.ok) throw new Error("preview failed");
    expect((await m.launch(preview.token)).ok).toBe(true);
    await until(() => m.snapshot().status === "done");
    expect(recorded.map(([r]) => r)).toEqual(["user", "assistant"]);
    expect(recorded[0]![3]).toBeUndefined();
    expect(recorded[1]![3]).toEqual([{ tool: "glob", status: "done", observation: "a.ts" }]);
  });

  test("no tool calls recorded when the executor reports none", async () => {
    const recorded: Array<SessionToolCall[] | undefined> = [];
    const m = new BoardWorkflowManager({
      cwd: "/tmp", loadWorkflows: async () => loadResult(),
      executor: async () => ({
        recordId: "wf-2", status: "completed", result: "Done.",
        stepsDone: 1, stepsTotal: 1, tokensIn: 0, tokensOut: 0, costUsd: 0,
      }),
      recordSession: (_role, _content, _model, toolCalls) => recorded.push(toolCalls),
      cancelActive: () => true,
    });
    const preview = await m.preview("review-thing", {}, undefined);
    if (!preview.ok) throw new Error("preview failed");
    await m.launch(preview.token);
    await until(() => m.snapshot().status === "done");
    expect(recorded).toEqual([undefined, undefined]);
  });
});
