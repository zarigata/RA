// tests/workflows-foreach.test.ts — P5.6 forEach artifact budgeting:
// known counts budget per-item exactly at wave time (array sources
// directly, glob-pattern string inputs via the zero-token glob
// pre-pass); unknown counts reserve the maxItems cap and warn by name
// in the run record; denial still exits 5 with the record saved.

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyError, EXIT } from "../src/exit-codes.ts";
import { defineWorkflow, listWorkflowRuns, runWorkflow, validateWorkflow, type WorkflowDef } from "../src/workflows/index.ts";

function tmpProject(): string {
  const dir = mkdtempSync(join(tmpdir(), "ra-foreach-"));
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "a.ts"), "export const a = 1;\n");
  writeFileSync(join(dir, "src", "b.ts"), "export const b = 2;\n");
  writeFileSync(join(dir, "src", "c.md"), "# notes\n");
  return dir;
}

const runsDir = () => mkdtempSync(join(tmpdir(), "ra-foreach-runs-"));

const fanout = (over: Partial<WorkflowDef> = {}): WorkflowDef =>
  defineWorkflow({
    name: "fanout",
    description: "forEach budgeting probe",
    budgetTokens: 100_000,
    inputs: { items: { type: "string" } },
    steps: [
      {
        kind: "parallel",
        id: "each",
        forEach: {
          over: "input.items",
          maxItems: 10,
          step: { kind: "agent", id: "work", role: "scout", prompt: "handle {item}", budgetTokens: 100 },
        },
      },
    ],
    recordedHandlers: { work: (prompt) => `handled: ${prompt}` },
    ...over,
  });

describe("forEach artifact budgeting (P5.6)", () => {
  test("known array count budgets exactly: fits at 3×100, denied below it (exit 5)", async () => {
    const cwd = tmpProject();
    const runs = runsDir();
    const fits = await runWorkflow(fanout({ budgetTokens: 300 }), {
      cwd, inputs: { items: ["x", "y", "z"] }, runsDir: runs,
    });
    expect(fits.status).toBe("completed");
    expect(fits.steps.find((s) => s.stepId === "each")?.children?.length).toBe(3);

    let thrown: unknown;
    try {
      await runWorkflow(fanout({ budgetTokens: 299 }), {
        cwd, inputs: { items: ["x", "y", "z"] }, runsDir: runs,
      });
    } catch (e) {
      thrown = e;
    }
    expect(classifyError(thrown)).toBe(EXIT.BUDGET);
    const denied = listWorkflowRuns(runs).find((r) => r.status === "denied")!;
    expect(denied.steps.find((s) => s.stepId === "each")?.status).toBe("denied");
    rmSync(cwd, { recursive: true, force: true });
    rmSync(runs, { recursive: true, force: true });
  });

  test("exact budgeting beats the maxItems reserve: 2 items fit a budget maxItems would bust", async () => {
    const cwd = tmpProject();
    const runs = runsDir();
    // maxItems 10 × 100 = 1000 > 250, but the actual 2 items cost 200.
    const record = await runWorkflow(fanout({ budgetTokens: 250 }), {
      cwd, inputs: { items: ["x", "y"] }, runsDir: runs,
    });
    expect(record.status).toBe("completed");
    expect(record.steps.find((s) => s.stepId === "each")?.children?.length).toBe(2);
    rmSync(cwd, { recursive: true, force: true });
    rmSync(runs, { recursive: true, force: true });
  });

  test("glob-pattern string input is counted by the glob pre-pass, items are file paths", async () => {
    const cwd = tmpProject();
    const runs = runsDir();
    const record = await runWorkflow(fanout({ budgetTokens: 250 }), {
      cwd, inputs: { items: "src/*.ts" }, runsDir: runs,
    });
    expect(record.status).toBe("completed");
    const each = record.steps.find((s) => s.stepId === "each")!;
    expect(each.children?.length).toBe(2); // a.ts + b.ts, not c.md
    expect(each.summary).toContain("src/a.ts");
    expect(each.summary).toContain("src/b.ts");
    rmSync(cwd, { recursive: true, force: true });
    rmSync(runs, { recursive: true, force: true });
  });

  test("step-artifact source budgets from the artifact count", async () => {
    const cwd = tmpProject();
    const runs = runsDir();
    const def = defineWorkflow({
      name: "artifact-fanout",
      description: "forEach over step artifacts",
      budgetTokens: 250,
      steps: [
        { kind: "tool", id: "find", tool: "glob", args: { pattern: "src/*.ts" } },
        {
          kind: "parallel",
          id: "each",
          inputs: ["find"],
          forEach: {
            over: "find.artifacts",
            maxItems: 10,
            step: { kind: "agent", id: "work", role: "scout", prompt: "handle {item}", budgetTokens: 100 },
          },
        },
      ],
      recordedHandlers: { work: (prompt) => `handled: ${prompt}` },
    });
    expect(validateWorkflow(def).errors).toEqual([]);
    const record = await runWorkflow(def, { cwd, inputs: {}, runsDir: runs });
    expect(record.status).toBe("completed");
    expect(record.steps.find((s) => s.stepId === "each")?.children?.length).toBe(2);
    rmSync(cwd, { recursive: true, force: true });
    rmSync(runs, { recursive: true, force: true });
  });

  test("unknown count: named warning in the record, no instances, maxItems reserve can deny", async () => {
    const cwd = tmpProject();
    const runs = runsDir();
    const record = await runWorkflow(fanout(), { cwd, inputs: {}, runsDir: runs });
    expect(record.status).toBe("failed");
    expect(record.annotations.some((a) => a.startsWith("forEach-count-unknown:each"))).toBe(true);
    const each = record.steps.find((s) => s.stepId === "each")!;
    expect(each.status).toBe("error");
    expect(each.summary).toContain("forEach-count-unknown:each");

    // Reserve = maxItems 10 × 100 = 1000 > 500 → wave denied, exit 5.
    let thrown: unknown;
    try {
      await runWorkflow(fanout({ budgetTokens: 500 }), { cwd, inputs: {}, runsDir: runs });
    } catch (e) {
      thrown = e;
    }
    expect(classifyError(thrown)).toBe(EXIT.BUDGET);
    const denied = listWorkflowRuns(runs).find((r) => r.status === "denied")!;
    expect(denied.annotations.some((a) => a.startsWith("forEach-count-unknown:each"))).toBe(true);
    rmSync(cwd, { recursive: true, force: true });
    rmSync(runs, { recursive: true, force: true });
  });

  test("overflow caps on ITEMS, not chunks (chunk 3, 7 items, maxItems 5)", async () => {
    const cwd = tmpProject();
    const runs = runsDir();
    const def = fanout({
      steps: [
        {
          kind: "parallel",
          id: "each",
          forEach: {
            over: "input.items",
            maxItems: 5,
            chunk: 3,
            step: { kind: "agent", id: "work", role: "scout", prompt: "handle {item}", budgetTokens: 100 },
          },
        },
      ],
    });
    const record = await runWorkflow(def, {
      cwd, inputs: { items: ["1", "2", "3", "4", "5", "6", "7"] }, runsDir: runs,
    });
    const each = record.steps.find((s) => s.stepId === "each")!;
    expect(each.status).toBe("error");
    expect(each.summary).toContain("7 items exceed maxItems 5");
    rmSync(cwd, { recursive: true, force: true });
    rmSync(runs, { recursive: true, force: true });
  });
});
