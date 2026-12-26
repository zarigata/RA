import { describe, expect, test } from "bun:test";
import {
  validateStages,
  planPipeline,
  DEFAULT_PIPELINE_STAGES,
  MAX_PIPELINE_STAGES,
  MAX_PIPELINE_STAGE_CHARS,
  MAX_PIPELINE_TASK_CHARS,
} from "../src/pipeline.ts";

// W1-m entry bounds (PROVISIONAL, 2026-12-26): hostile probe pre-fix found
// null/undefined/Symbol/number/throwing-proxy stage lists raw-threw, a bare
// string "ptah" validated, junk entries ([null,42,{},Symbol]) and blank
// stages validated, "Anubis"/" anubis " bypassed the orchestrator guard,
// 1e6-entry / 1e6-char stages were unbounded, planPipeline stored null /
// Symbol / 1e6-char tasks verbatim, and the returned plan aliased both the
// caller's array and DEFAULT_PIPELINE_STAGES (mutating a plan mutated the
// module default). Sane output is byte-identical (snapshot old-vs-new).

describe("pipeline entry bounds", () => {
  test("non-array stage lists are invalid, never throw", () => {
    for (const junk of [null, undefined, Symbol("x"), 5, "ptah", "anubis", {}, { length: 1, includes: () => false }]) {
      expect(validateStages(junk as never)).toBe(false);
      if (junk !== undefined) expect(planPipeline("t", junk as never)).toBeNull();
    }
    // undefined stages = omitted argument = the default plan.
    expect(planPipeline("t", undefined)!.stages).toEqual([...DEFAULT_PIPELINE_STAGES]);
    const evil = new Proxy(["ptah"], {
      get(t, p) { if (p === "length") throw new Error("boom"); return (t as never)[p]; },
    });
    expect(validateStages(evil)).toBe(false);
    const evilEntry = new Proxy(["ptah"], {
      get(t, p) { if (p === "0") throw new Error("boom"); return (t as never)[p]; },
    });
    expect(validateStages(evilEntry)).toBe(false);
  });

  test("junk, blank and oversized entries are invalid", () => {
    for (const junk of [[null], [42], [{}], [Symbol("s")], [""], ["  "], ["ptah", null], ["x".repeat(MAX_PIPELINE_STAGE_CHARS + 1)]]) {
      expect(validateStages(junk as never)).toBe(false);
    }
    expect(validateStages(Array(MAX_PIPELINE_STAGES + 1).fill("ptah"))).toBe(false);
    expect(validateStages(Array(MAX_PIPELINE_STAGES).fill("ptah"))).toBe(true);
    expect(validateStages(["x".repeat(MAX_PIPELINE_STAGE_CHARS)])).toBe(true);
  });

  test("orchestrator guard cannot be bypassed by case or padding", () => {
    for (const s of ["anubis", "Anubis", "ANUBIS", " anubis ", "\tanubis\n"]) {
      expect(validateStages([s])).toBe(false);
      expect(planPipeline("t", ["ptah", s])).toBeNull();
    }
    // Custom stage names keep their spelling/spacing (stored verbatim).
    expect(validateStages(["custom stage", "Ptah"])).toBe(true);
    expect(planPipeline("t", ["custom stage"])!.stages).toEqual(["custom stage"]);
  });

  test("task must be a bounded real string", () => {
    for (const junk of [null, undefined, Symbol("t"), 42, {}, ["t"]]) {
      expect(planPipeline(junk as never)).toBeNull();
    }
    expect(planPipeline("x".repeat(MAX_PIPELINE_TASK_CHARS + 1))).toBeNull();
    expect(planPipeline("x".repeat(MAX_PIPELINE_TASK_CHARS))).not.toBeNull();
    expect(planPipeline("")!.task).toBe("");
  });

  test("plan copies stages; default is frozen", () => {
    const src = ["ptah"];
    const plan = planPipeline("t", src)!;
    src.push("anubis");
    expect(plan.stages).toEqual(["ptah"]);
    const def = planPipeline("t")!;
    def.stages.push("HACKED");
    expect(DEFAULT_PIPELINE_STAGES).not.toContain("HACKED");
    expect(Object.isFrozen(DEFAULT_PIPELINE_STAGES)).toBe(true);
    expect(planPipeline("t")!.stages).toEqual([...DEFAULT_PIPELINE_STAGES]);
  });

  test("sane behaviour unchanged", () => {
    expect(validateStages(DEFAULT_PIPELINE_STAGES)).toBe(true);
    expect(validateStages(["thoth", "ptah", "maat"])).toBe(true);
    expect(validateStages([])).toBe(false);
    expect(planPipeline("fix bug")).toEqual({
      task: "fix bug",
      stages: ["thoth", "ptah", "maat", "sekhmet", "ptah", "sekhmet", "seshat"],
    });
    expect(planPipeline("x", [])).toBeNull();
  });
});
