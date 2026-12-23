// W1-m (2026-12-23): workflows/load.ts + validate.ts entry bounds.
// Pre-fix proven live: array/empty def, null steps/children/check,
// cyclic tool args, numeric prompt/description, string
// inputs/tools/parallel-steps, moa critics string, opts null all
// crashed validation; numeric name/id coerced through RegExp.test,
// moa models string, 100k gate steps and 100k-char slug name
// validated clean, file-contains pattern echoed whole (100k);
// scaffoldWorkflow(null) wrote workflows/null.ts, workflowTemplate
// interpolated an unvalidated name into generated code,
// resolveInputs crashed on null def/raw + numeric boolean value
// and echoed 100k unknown keys whole. Fix (PROVISIONAL
// deny/default): type guards everywhere, iterative ref/ancestor/
// cycle walks, step/field caps 1024, identity/echo cap 512, slug
// check before template/scaffold/find, named UsageErrors.
// Normal defs byte-identical (shipped set + plan pinned below).

import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  allStepIds, ancestorsOf, buildPlan, dependencyGraph, renderPlan,
  stepRefs, templateRefs, validateWorkflow,
  WORKFLOW_DEF_ECHO_MAX, WORKFLOW_DEF_STEPS_MAX,
} from "../src/workflows/validate.ts";
import {
  findWorkflow, loadWorkflows, resolveInputs, scaffoldWorkflow,
  workflowDirs, workflowTemplate,
} from "../src/workflows/load.ts";

const valid: any = {
  name: "ok-wf", description: "does a thing", budgetTokens: 1000,
  inputs: { topic: { type: "string", default: "code" } },
  steps: [
    { kind: "agent", id: "look", role: "scout", prompt: "Look at {input.topic}", budgetTokens: 100 },
    { kind: "gate", id: "check", check: { kind: "step-status", step: "look", status: "done" } },
  ],
};
const errs = (def: any, opts?: any) => validateWorkflow(def, opts).errors;

describe("workflow load/validate entry bounds", () => {
  test("junk defs return named errors, never crash", () => {
    for (const def of [null, undefined, [], "x", 42, true]) {
      expect(errs(def)).toEqual(["workflow: must be an object (export default defineWorkflow({ ... }))"]);
    }
    expect(errs({}).length).toBe(4);
    expect(errs({ ...valid, steps: "abc" })).toContain("workflow.steps: must declare at least one step");
    expect(errs({ ...valid, steps: [null] })).toEqual(["workflow.steps[0]: step must be an object"]);
    expect(errs({ ...valid, description: 123 })).toContain("workflow.description: must be a non-empty string");
    expect(errs({ ...valid, inputs: "abc" })).toContain("workflow.inputs: must be an object of input fields");
    expect(errs({ ...valid, tools: [] })).toContain("workflow.tools: must be an object of tool definitions");
    expect(errs(valid, null)).toEqual([]);
    expect(errs(valid, { knownTools: "glob" })).toEqual([]);
    const getter = Object.defineProperty({ ...valid }, "steps", { get() { throw new Error("boom-secret"); } });
    expect(errs(getter)).toEqual(["workflow: definition could not be read (a property access threw)"]);
  });

  test("numeric/huge identity no longer coerces or validates clean", () => {
    expect(errs({ ...valid, name: 123 }).some((e) => e.startsWith("workflow.name:"))).toBe(true);
    expect(errs({ ...valid, name: "a".repeat(100_000) }).some((e) => e.startsWith("workflow.name:"))).toBe(true);
    const badId = errs({ ...valid, steps: [{ kind: "gate", id: 123, check: { kind: "step-status", step: "x", status: "done" } }] });
    expect(badId.some((e) => e.includes("id must match"))).toBe(true);
    const many = Array.from({ length: WORKFLOW_DEF_STEPS_MAX + 1 }, (_, i) =>
      ({ kind: "gate", id: `g${i}`, check: { kind: "step-status", step: "g0", status: "done" } }));
    expect(errs({ ...valid, steps: many }).some((e) => e.includes("exceeds the"))).toBe(true);
    const pattern = errs({ ...valid, steps: [{ kind: "gate", id: "g", check: { kind: "file-contains", path: "x", pattern: "(".repeat(100_000) } }] });
    expect(pattern.join("").length).toBeLessThan(WORKFLOW_DEF_ECHO_MAX + 200);
  });

  test("junk step shapes are named, cyclic args do not crash", () => {
    const cyclic: any = {}; cyclic.self = cyclic;
    expect(errs({ ...valid, steps: [{ kind: "tool", id: "t", tool: "glob", args: cyclic }] })).toEqual([]);
    expect(errs({ ...valid, steps: [{ kind: "agent", id: "a", role: "scout", prompt: 123, budgetTokens: 1 }] })
      .some((e) => e.includes("agent prompt must be non-empty"))).toBe(true);
    expect(errs({ ...valid, steps: [{ kind: "moa", id: "m", prompt: "hi", budgetTokens: 1, models: "abc" }] })
      .some((e) => e.includes("moa models"))).toBe(true);
    expect(errs({ ...valid, steps: [{ kind: "moa", id: "m", prompt: "hi", budgetTokens: 1, critics: "abc" }] })
      .some((e) => e.includes("moa critics"))).toBe(true);
    expect(errs({ ...valid, steps: [{ kind: "parallel", id: "p", steps: "abc" }] })
      .some((e) => e.includes("parallel steps must be an array"))).toBe(true);
    expect(errs({ ...valid, steps: [{ kind: "parallel", id: "p", steps: [null] }] })
      .some((e) => e.includes("step must be an object"))).toBe(true);
    expect(errs({ ...valid, steps: [{ kind: "parallel", id: "p", forEach: { over: 123, step: null } }] })
      .some((e) => e.includes("forEach.over"))).toBe(true);
    expect(errs({ ...valid, steps: [{ kind: "gate", id: "g", check: null }] })
      .some((e) => e.includes("gate check must be an object"))).toBe(true);
    expect(errs({ ...valid, steps: [{ kind: "gate", id: "g", check: { kind: "nope" } }] })
      .some((e) => e.includes("unknown gate check kind"))).toBe(true);
    expect(errs({ ...valid, packInventory: true, steps: "abc" })
      .some((e) => e.includes("packInventory"))).toBe(true);
  });

  test("graph helpers survive junk and deep chains", () => {
    expect(templateRefs(null as any).inputs.size).toBe(0);
    expect(stepRefs(null as any).steps.size).toBe(0);
    expect(allStepIds(null as any)).toEqual([]);
    expect(allStepIds({ steps: "abc" } as any)).toEqual([]);
    expect(dependencyGraph(null as any).size).toBe(0);
    expect(ancestorsOf(null as any, "x").size).toBe(0);
    const g = new Map<string, Set<string>>();
    for (let i = 0; i < 50_000; i++) g.set(`n${i}`, new Set([`n${i + 1}`]));
    expect(ancestorsOf(g, "n0").size).toBe(50_000);
    expect(buildPlan(null as any)).toEqual({ workflow: "", budgetTokens: 0, totalStepBudget: 0, waves: [] });
    expect(buildPlan({ name: "x", steps: null } as any).waves).toEqual([]);
  });

  test("resolveInputs refuses junk by name, normal coercion unchanged", () => {
    expect(() => resolveInputs(null as any, {})).toThrow("must be an object");
    expect(() => resolveInputs(valid, null as any)).toThrow("key=value");
    expect(() => resolveInputs(valid, [] as any)).toThrow("key=value");
    expect(() => resolveInputs({ ...valid, inputs: { a: null } }, { a: "x" })).toThrow("invalid field");
    expect(() => resolveInputs({ ...valid, inputs: { a: { type: "boolean" } } }, { a: 123 as any })).toThrow("must be a string value");
    expect(() => resolveInputs(valid, { ["k".repeat(100_000)]: "v" })).toThrow(/truncated/);
    expect(resolveInputs(valid, {})).toEqual({ topic: "code" });
    expect(resolveInputs({ ...valid, inputs: { n: { type: "number" }, b: { type: "boolean" } } }, { n: "3", b: "yes" }))
      .toEqual({ n: 3, b: true });
  });

  test("template/scaffold/find require a bounded slug before touching disk or code", async () => {
    expect(() => workflowTemplate(null as any)).toThrow("must be a slug");
    expect(() => workflowTemplate('x"; evil();//')).toThrow("must be a slug");
    expect(() => workflowTemplate("a".repeat(100_000))).toThrow("must be a slug");
    expect(workflowTemplate("ok-name")).toContain('name: "ok-name"');
    const dir = mkdtempSync(join(tmpdir(), "ra-wf-bounds-"));
    try {
      expect(() => scaffoldWorkflow(null as any, dir)).toThrow("must be a slug");
      expect(() => scaffoldWorkflow("ok-name", 123 as any)).toThrow("refusing to write");
      expect(existsSync(join(dir, "workflows", "null.ts"))).toBe(false);
      const file = scaffoldWorkflow("ok-name", dir);
      expect(existsSync(file)).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
    await expect(findWorkflow(null as any, "/tmp")).rejects.toThrow("unknown workflow 'null'");
    await expect(findWorkflow("a".repeat(100_000), "/tmp")).rejects.toThrow(/truncated/);
  });

  test("load entry points tolerate junk cwd/opts", async () => {
    expect(workflowDirs(123 as any).length).toBeGreaterThan(0);
    const loaded = await loadWorkflows("/tmp", null as any);
    expect(Array.isArray(loaded.workflows)).toBe(true);
  });

  test("normal def validates clean and plans/renders identically", () => {
    expect(errs(valid)).toEqual([]);
    const plan = buildPlan(valid, { topic: "code" });
    expect(plan.waves.map((w) => w.map((s) => s.id))).toEqual([["look"], ["check"]]);
    expect(renderPlan(valid, plan)).toContain("workflow ok-wf — does a thing");
  });
});
