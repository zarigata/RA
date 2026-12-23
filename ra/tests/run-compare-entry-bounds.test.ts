// W1-m (2026-12-23): run-compare.ts entry null/hostile bounds.
// Records come off disk; listWorkflowRuns only proves id+workflow
// are strings. Pre-fix proven live: null / totals-less record
// crashed summarizeWorkflowRun raw; numeric fields leaked ("10null"
// tokens); NaN/Infinity totals serialised as null, negative wallMs
// passed; 1 MB id passed whole; throwing getter crashed; compare
// crashed on null/missing steps/junk entries, stack-overflowed on
// 200k-deep and cyclic children, and walked 2M steps unbounded
// (~5.3 s). Fix: guarded field snapshots, junk -> ""/0, string +
// depth + total caps PROVISIONAL; normal records identical.

import { describe, expect, test } from "bun:test";
import {
  compareWorkflowRuns,
  summarizeWorkflowRun,
  WorkflowCompareError,
  RUN_COMPARE_DEPTH_MAX,
  RUN_COMPARE_STEPS_MAX,
  RUN_COMPARE_STRING_MAX,
} from "../src/server/run-compare.ts";

const step = (over: Record<string, unknown> = {}) => ({
  stepId: "a", kind: "agent", status: "ok", summary: "", artifacts: [],
  tokensIn: 10, tokensOut: 5, ms: 100, costUsd: 0.1, ...over,
});
const record = (over: Record<string, unknown> = {}) => ({
  id: "r1", workflow: "w", status: "done", mode: "m", startedAt: "2026-01-01",
  steps: [step()],
  totals: { steps: 1, tokensIn: 10, tokensOut: 5, costUsd: 0.1, wallMs: 100 },
  ...over,
});

describe("run-compare entry bounds (W1-m)", () => {
  test("summarize: null/junk/totals-less records default, never crash", () => {
    for (const bad of [null, undefined, 123, "x", []]) {
      expect(summarizeWorkflowRun(bad as never)).toEqual({
        id: "", workflow: "", status: "", mode: "", startedAt: "",
        steps: 0, tokens: 0, costUsd: 0, wallMs: 0,
      });
    }
    // The exact shape listWorkflowRuns lets through from disk.
    const s = summarizeWorkflowRun({ id: "x", workflow: "w" } as never);
    expect(s.id).toBe("x");
    expect(s.tokens).toBe(0);
  });

  test("summarize: numeric/junk fields never leak into the payload", () => {
    const s = summarizeWorkflowRun(record({
      id: 42, status: 7, startedAt: 9, pack: 5,
      totals: { steps: "3", tokensIn: "10", tokensOut: null, costUsd: "x", wallMs: undefined },
    }) as never);
    expect(s).toEqual({
      id: "", workflow: "w", status: "", mode: "m", startedAt: "",
      steps: 0, tokens: 0, costUsd: 0, wallMs: 0,
    });
    expect("pack" in s).toBe(false);
  });

  test("summarize: NaN/Infinity/negative/huge numbers sanitised finite", () => {
    const s = summarizeWorkflowRun(record({
      totals: { steps: NaN, tokensIn: Infinity, tokensOut: 1e308, costUsd: NaN, wallMs: -5 },
    }) as never);
    expect(s.steps).toBe(0);
    expect(s.costUsd).toBe(0);
    expect(s.wallMs).toBe(0);
    expect(Number.isFinite(s.tokens)).toBe(true);
    expect(JSON.stringify(s)).not.toContain("null");
  });

  test("summarize: oversize strings capped; throwing getter reads absent", () => {
    expect(summarizeWorkflowRun(record({ id: "x".repeat(1_000_000) }) as never).id.length)
      .toBe(RUN_COMPARE_STRING_MAX);
    const hostile = Object.defineProperty(record(), "totals", {
      get() { throw new Error("boom"); },
    });
    const s = summarizeWorkflowRun(hostile as never);
    expect(s.id).toBe("r1");
    expect(s.tokens).toBe(0);
  });

  test("compare: null/missing-steps/junk entries fail closed, diff still honest", () => {
    expect(() => compareWorkflowRuns(null as never, record() as never))
      .toThrow(WorkflowCompareError);
    const noSteps = compareWorkflowRuns(
      { id: "a", workflow: "w", totals: record().totals } as never, record() as never);
    expect(noSteps.steps).toEqual([]);
    expect(noSteps.onlyB).toEqual(["a"]);
    const junk = compareWorkflowRuns(
      record({ steps: [null, 42, { stepId: 9 }, step()] }) as never, record() as never);
    expect(junk.steps.map((d) => d.key)).toEqual(["a"]);
    expect(junk.onlyA).toEqual([]);
  });

  test("compare: deep and cyclic children bounded, never stack-overflow", () => {
    let deep: Record<string, unknown> = step({ stepId: "d0" });
    let cur = deep;
    for (let i = 1; i < 200_000; i++) {
      cur.children = [step({ stepId: `d${i}` })];
      cur = (cur.children as Record<string, unknown>[])[0]!;
    }
    const d = compareWorkflowRuns(record({ steps: [deep] }) as never, record() as never);
    expect(d.onlyA.length).toBe(RUN_COMPARE_DEPTH_MAX + 1);
    const cyclic: Record<string, unknown> = step();
    cyclic.children = [cyclic];
    const c = compareWorkflowRuns(record({ steps: [cyclic] }) as never, record() as never);
    expect(c.steps.map((x) => x.key)).toEqual(["a"]);
    expect(c.onlyA.length).toBe(RUN_COMPARE_DEPTH_MAX);
  });

  test("compare: step count capped; junk step numbers sanitised", () => {
    const many = Array.from({ length: RUN_COMPARE_STEPS_MAX + 50_000 },
      (_, i) => step({ stepId: `s${i}` }));
    const d = compareWorkflowRuns(
      record({ steps: many }) as never, record({ steps: many }) as never);
    expect(d.steps.length).toBe(RUN_COMPARE_STEPS_MAX);
    const nan = compareWorkflowRuns(
      record({ steps: [step({ tokensIn: NaN, tokensOut: Infinity, ms: "x", costUsd: null })] }) as never,
      record() as never);
    expect(nan.steps[0]!.tokensA).toBe(0);
    expect(nan.steps[0]!.msA).toBe(0);
    expect(Number.isFinite(nan.steps[0]!.costDelta)).toBe(true);
  });

  test("normal records unchanged: summary, diff, order, pack", () => {
    expect(summarizeWorkflowRun(record({ pack: "p" }) as never)).toEqual({
      id: "r1", workflow: "w", status: "done", mode: "m", pack: "p",
      startedAt: "2026-01-01", steps: 1, tokens: 15, costUsd: 0.1, wallMs: 100,
    });
    const a = record({ steps: [
      step({ stepId: "fan", kind: "parallel", children: [step({ stepId: "s", tokensIn: 10 })] }),
      step({ stepId: "tail" }),
    ] });
    const b = record({ steps: [
      step({ stepId: "fan", kind: "parallel", children: [step({ stepId: "s", tokensIn: 4 })] }),
      step({ stepId: "tail", status: "error" }),
    ] });
    const d = compareWorkflowRuns(a as never, b as never);
    expect(d.steps.map((x) => x.key)).toEqual(["fan", "fan/s", "tail"]);
    expect(d.steps[1]!.tokensDelta).toBe(-6);
    expect(d.steps[2]!.outcomeChanged).toBe(true);
    expect(() => compareWorkflowRuns(a as never, record({ workflow: "other" }) as never))
      .toThrow(/different workflows/);
  });
});
