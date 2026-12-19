// ROADMAP 509 — subagent usage accounting (Pi appendUsage pattern):
// Legion run token totals reconcile subagent-reported usage to the
// token, including spend session messages don't carry; duplicates
// and in-session re-reports never double-count; hostile numbers
// never poison totals; failed subagents' spend is salvaged, not
// zeroed; the live lane uses the runner's reported totals instead
// of chars/4. All lanes fake/recorded — no paid runs.

import { afterAll, describe, expect, test } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { LegionLead } from "../src/legion/lead.ts";
import { runLegionTask, usageFromTaskResult } from "../src/legion/run-cli.ts";
import { reconcileUsage, sanitiseUsage, usageFromError } from "../src/legion/usage.ts";
import type { LegionTreeEvent } from "../src/legion/types.ts";
import { LaneLedger } from "../src/usage-lanes.ts";

function tmpProject(): string {
  const dir = tmpTracker.dir("ra-legion-usage-");
  writeFileSync(join(dir, "a.ts"), "export const needle = 1;\n");
  return dir;
}

describe("reconcileUsage", () => {
  test("base + appended reconciles to the token, cost included", () => {
    const u = reconcileUsage({ tokensIn: 100, tokensOut: 20, costUsd: 0.5 }, [
      { id: "nested-1", tokensIn: 30, tokensOut: 5, costUsd: 0.25 },
      { id: "retry-1", tokensIn: 7, tokensOut: 3, costUsd: 0.05 },
    ], "builder");
    expect(u.tokensIn).toBe(137);
    expect(u.tokensOut).toBe(28);
    expect(u.costUsd).toBeCloseTo(0.8, 10);
    expect(u.appendedTokensIn).toBe(37);
    expect(u.appendedTokensOut).toBe(8);
    expect(u.reportsAppended).toBe(2);
    expect(u.reportsIgnored).toBe(0);
  });

  test("duplicate ids, in-session and self re-reports never double-count", () => {
    const u = reconcileUsage({ tokensIn: 100, tokensOut: 20 }, [
      { id: "nested-1", tokensIn: 30, tokensOut: 5 },
      { id: "nested-1", tokensIn: 30, tokensOut: 5 }, // duplicate report
      { id: "session-chat", tokensIn: 100, tokensOut: 20, inSession: true },
      { id: "builder", tokensIn: 100, tokensOut: 20 }, // self re-report
    ], "builder");
    expect(u.tokensIn).toBe(130);
    expect(u.tokensOut).toBe(25);
    expect(u.reportsAppended).toBe(1);
    expect(u.reportsIgnored).toBe(3);
  });

  test("hostile numbers: NaN/Infinity/negative zero, fractional ceils, huge caps exact", () => {
    const u = reconcileUsage({ tokensIn: Number.NaN, tokensOut: -50, costUsd: Number.NaN }, [
      { id: "a", tokensIn: 1.2, tokensOut: Number.POSITIVE_INFINITY, costUsd: -1 },
      { id: "b", tokensIn: 1e30, tokensOut: 0.1 },
    ]);
    expect(u.tokensIn).toBe(Number.MAX_SAFE_INTEGER);
    expect(u.tokensOut).toBe(1); // 0.1 ceils, Infinity reads 0
    expect(u.costUsd).toBeUndefined();
    expect(sanitiseUsage(null)).toEqual({ tokensIn: 0, tokensOut: 0 });
    expect(sanitiseUsage("junk")).toEqual({ tokensIn: 0, tokensOut: 0 });
    expect(sanitiseUsage({ tokensIn: "100" }).tokensIn).toBe(0);
  });

  test("malformed reports are ignored and counted, never crash or invent spend", () => {
    const u = reconcileUsage({ tokensIn: 10, tokensOut: 2 }, [
      null as never,
      { tokensIn: 999, tokensOut: 999 } as never, // no id
      { id: "  ", tokensIn: 999, tokensOut: 999 },
      { id: "real", tokensIn: 5, tokensOut: 1 },
    ]);
    expect(u.tokensIn).toBe(15);
    expect(u.tokensOut).toBe(3);
    expect(u.reportsAppended).toBe(1);
    expect(u.reportsIgnored).toBe(3);
    expect(reconcileUsage(undefined, undefined).tokensIn).toBe(0);
  });

  test("usageFromError salvages base + appended, plain errors read zero", () => {
    const err = Object.assign(new Error("boom"), {
      usage: { tokensIn: 40, tokensOut: 9, costUsd: 0.1 },
      appendedUsage: [{ id: "nested", tokensIn: 11, tokensOut: 2 }],
    });
    const u = usageFromError(err, "builder");
    expect(u.tokensIn).toBe(51);
    expect(u.tokensOut).toBe(11);
    expect(usageFromError(new Error("plain")).tokensIn).toBe(0);
    expect(usageFromError(null).tokensOut).toBe(0);
  });
});

describe("LegionLead reconciliation", () => {
  test("run total reconciles subagent-reported usage to the token; budget + tree agree", async () => {
    const dir = tmpProject();
    const events: LegionTreeEvent[] = [];
    const lead = new LegionLead({
      project: "usage-proof",
      cwd: dir,
      config: { projectBudgetTokens: 1_000_000 },
      emitTree: (e) => { events.push(e); },
      runLlm: async ({ task }) =>
        task.id === "planner"
          ? { text: "plan", tokensIn: 100, tokensOut: 20, costUsd: 0.5, appendedUsage: [{ id: "planner-nested", tokensIn: 30, tokensOut: 5, costUsd: 0.25 }] }
          : { text: "built", tokensIn: 200, tokensOut: 40, costUsd: 1, appendedUsage: [
              { id: "builder-nested", tokensIn: 70, tokensOut: 10, costUsd: 0.5 },
              { id: "builder-nested", tokensIn: 70, tokensOut: 10, costUsd: 0.5 }, // dup
              { id: "builder", tokensIn: 200, tokensOut: 40 }, // self re-report
            ] },
    });
    const report = await lead.run([
      { id: "planner", title: "plan", role: "planner", prompt: "plan" },
      { id: "builder", title: "build", role: "builder", prompt: "build", after: ["planner"] },
    ]);
    // (100+30 + 200+70) in, (20+5 + 40+10) out — to the token.
    expect(report.totals.tokensIn).toBe(400);
    expect(report.totals.tokensOut).toBe(75);
    expect(report.totals.appendedTokensIn).toBe(100);
    expect(report.totals.appendedTokensOut).toBe(15);
    expect(report.totals.costUsd).toBeCloseTo(2.25, 10);
    expect(lead.budgets.totalSpent()).toBe(475);
    const builder = report.results.find((r) => r.taskId === "builder")!;
    expect(builder.usageReportsAppended).toBe(1);
    expect(builder.usageReportsIgnored).toBe(2);
    const leadEvent = events.filter((e) => e.role === "lead").at(-1)!;
    expect(leadEvent.tokensIn).toBe(400);
    expect(leadEvent.tokensOut).toBe(75);
  });

  test("failed subagent spend is salvaged into totals, not zeroed", async () => {
    const dir = tmpProject();
    const lead = new LegionLead({
      project: "usage-error",
      cwd: dir,
      config: { projectBudgetTokens: 1_000_000 },
      runLlm: async () => {
        throw Object.assign(new Error("provider died mid-run"), {
          usage: { tokensIn: 40, tokensOut: 9, costUsd: 0.1 },
          appendedUsage: [{ id: "nested", tokensIn: 11, tokensOut: 2, costUsd: 0.02 }],
        });
      },
    });
    const report = await lead.run([{ id: "builder", title: "build", role: "builder", prompt: "build" }]);
    expect(report.results[0]!.status).toBe("error");
    expect(report.results[0]!.summary).toContain("provider died mid-run");
    expect(report.totals.tokensIn).toBe(51);
    expect(report.totals.tokensOut).toBe(11);
    expect(report.totals.appendedTokensIn).toBe(11);
    expect(lead.budgets.totalSpent()).toBe(62);
  });

  test("hostile runner numbers cannot poison totals or budget", async () => {
    const dir = tmpProject();
    const lead = new LegionLead({
      project: "usage-hostile",
      cwd: dir,
      config: { projectBudgetTokens: 1_000_000 },
      runLlm: async () => ({ text: "x", tokensIn: Number.NaN, tokensOut: -5, costUsd: Number.NaN, appendedUsage: [{ id: "n", tokensIn: 2.5, tokensOut: 1 }] }),
    });
    const report = await lead.run([{ id: "scout", title: "scout", role: "scout", prompt: "look" }]);
    expect(report.totals.tokensIn).toBe(3); // NaN→0, 2.5 ceils
    expect(report.totals.tokensOut).toBe(1);
    expect(Number.isFinite(report.totals.costUsd)).toBe(true);
    expect(report.totals.costUsd).toBeGreaterThanOrEqual(0);
    expect(lead.budgets.totalSpent()).toBe(4);
  });

  test("appended spend without reported cost is priced, never silently free", async () => {
    const dir = tmpProject();
    const lead = new LegionLead({
      project: "usage-cost",
      cwd: dir,
      config: { projectBudgetTokens: 1_000_000 },
      runLlm: async () => ({ text: "x", tokensIn: 0, tokensOut: 0, costUsd: 0, appendedUsage: [{ id: "n", tokensIn: 1_000_000, tokensOut: 1_000_000 }] }),
    });
    const report = await lead.run([{ id: "builder", title: "build", role: "builder", prompt: "build", model: "anthropic/claude-sonnet-4-5" }]);
    expect(report.totals.tokensIn).toBe(1_000_000);
    expect(report.totals.costUsd).toBeGreaterThan(0);
  });
});

describe("live lane usage (usageFromTaskResult)", () => {
  const price = (_m: string, i: number, o: number) => (i + o) / 1e6;

  test("runner-reported totals win over chars/4 (nested spend visible)", () => {
    const u = usageFromTaskResult(
      { output: "short", tokensIn: 50_000, tokensOut: 4_000, costUsd: 0.42, tokensEstimated: false },
      "tiny prompt",
      "m",
      price,
    );
    expect(u.tokensIn).toBe(50_000);
    expect(u.tokensOut).toBe(4_000);
    expect(u.costUsd).toBe(0.42);
    expect(u.tokensEstimated).toBe(false);
  });

  test("missing/partial/hostile reported usage falls back to labelled chars/4", () => {
    const missing = usageFromTaskResult({ output: "12345678" }, "1234", "m", price);
    expect(missing).toMatchObject({ tokensIn: 1, tokensOut: 2, tokensEstimated: true });
    const partial = usageFromTaskResult({ output: "12345678", tokensIn: 999 }, "1234", "m", price);
    expect(partial.tokensIn).toBe(1);
    expect(partial.tokensEstimated).toBe(true);
    const hostile = usageFromTaskResult({ output: "12345678", tokensIn: Number.NaN, tokensOut: -3 }, "1234", "m", price);
    expect(hostile.tokensEstimated).toBe(true);
    expect(hostile.tokensOut).toBe(2);
  });
});

describe("run record", () => {
  test("record totals + per-result fields carry the appended portion", async () => {
    const dir = tmpProject();
    const { record, exit } = await runLegionTask({
      task: "anything",
      cwd: dir,
      mode: "recorded",
      ledger: new LaneLedger(join(dir, "usage-lanes.json")),
      writeRecord: false,
      runLlm: async () => ({ text: "done", tokensIn: 10, tokensOut: 2, costUsd: 0.01, appendedUsage: [{ id: "nested-x", tokensIn: 3, tokensOut: 1, costUsd: 0.001 }] }),
    });
    expect(exit).toBe(0);
    // planner + builder + verify each report the SAME id "nested-x":
    // run-wide dedupe counts that spend once, later reports ignored.
    expect(record.totals.appendedTokensIn).toBe(3);
    expect(record.totals.appendedTokensOut).toBe(1);
    expect(record.totals.tokensIn).toBe(record.results.reduce((s, r) => s + r.tokensIn, 0));
    const llm = record.results.filter((r) => r.appendedTokensIn !== undefined);
    expect(llm.length).toBe(3);
    expect(llm[0]!.usageReportsAppended).toBe(1);
  });
});

describe("cross-task duplicate report ids (509 residual)", () => {
  test("shared registry: same id across tasks counts once, in-session first sight claims it", () => {
    const seen = new Set<string>();
    const a = reconcileUsage({ tokensIn: 100, tokensOut: 0 }, [
      { id: "shared-nested", tokensIn: 30, tokensOut: 5 },
      { id: "in-base", tokensIn: 100, tokensOut: 0, inSession: true },
    ], "task-a", seen);
    const b = reconcileUsage({ tokensIn: 50, tokensOut: 0 }, [
      { id: "shared-nested", tokensIn: 30, tokensOut: 5 }, // re-report by another task
      { id: "in-base", tokensIn: 100, tokensOut: 0 }, // was in task-a's base
      { id: "task-b-only", tokensIn: 7, tokensOut: 1 },
    ], "task-b", seen);
    expect(a.appendedTokensIn).toBe(30);
    expect(b.appendedTokensIn).toBe(7);
    expect(b.appendedTokensOut).toBe(1);
    expect(b.reportsAppended).toBe(1);
    expect(b.reportsIgnored).toBe(2);
    // Error salvage shares the registry too (retry re-report ignored).
    const err = Object.assign(new Error("x"), { appendedUsage: [{ id: "task-b-only", tokensIn: 7, tokensOut: 1 }] });
    expect(usageFromError(err, "task-c", seen).appendedTokensIn).toBe(0);
  });

  test("LegionLead: two tasks reporting one nested spend count it once run-wide", async () => {
    const dir = tmpProject();
    const lead = new LegionLead({
      project: "usage-cross-task",
      cwd: dir,
      config: { projectBudgetTokens: 1_000_000 },
      runLlm: async ({ task }) => ({
        text: task.id, tokensIn: 100, tokensOut: 10, costUsd: 0.1,
        appendedUsage: [
          { id: "shared-nested", tokensIn: 30, tokensOut: 5, costUsd: 0.03 },
          { id: `${task.id}-own`, tokensIn: 1, tokensOut: 1 },
        ],
      }),
    });
    const tasks = [
      { id: "planner", title: "plan", role: "planner" as const, prompt: "plan" },
      { id: "builder", title: "build", role: "builder" as const, prompt: "build", after: ["planner"] },
    ];
    const report = await lead.run(tasks);
    // Base 200/20 + shared 30/5 once + own 1/1 each.
    expect(report.totals.tokensIn).toBe(232);
    expect(report.totals.tokensOut).toBe(27);
    expect(report.totals.appendedTokensIn).toBe(32);
    const builder = report.results.find((r) => r.taskId === "builder")!;
    expect(builder.usageReportsAppended).toBe(1);
    expect(builder.usageReportsIgnored).toBe(1);
    // A fresh run() resets the registry: same ids count again.
    const again = await lead.run(tasks);
    expect(again.totals.tokensIn).toBe(232);
  });
});
