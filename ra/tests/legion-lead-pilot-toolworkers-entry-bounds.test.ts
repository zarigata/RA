// W1-m (2026-12-23): legion/lead.ts + pilot.ts + tool-workers.ts
// entry null/hostile bounds (last legion/* residual). Pre-fix proven
// live: substituteTemplate raw TypeError on null command/values/
// non-string part; walkToolFiles NaN cap unbound the walk
// (files.length >= NaN is false); validateLegionConfig accepted
// array raw, llmConcurrency 1e9, projectBudgetTokens 1e15, NaN
// timeoutMs, negative outputCapLines; runToolWorker raw TypeError
// on null args/config, read maxLines -1 dumped the whole head
// (8,747 lines), non-string argv reached spawn; pilot render/apply
// raw TypeError on junk, updateCountPins wrote literal NaN pins,
// pilotPaths/draftsExist raw join TypeError; LegionLead raw
// TypeError on null opts/junk project, run(null)/run([null]) raw
// TypeError. Fix (PROVISIONAL deny/default/clamp, named refusal
// where the path already throws named errors): templates/config/
// candidates capped, concurrency capped 128, budget capped 100M,
// junk args/config deny to defaults, maxLines clamped [0,10k],
// argv string-filtered + capped, codegen junk refused by name,
// lead opts/tasks validated by name. Normal behaviour identical
// (pinned below + legion.test.ts neighbours).

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LegionLead, legionHandoffDirExists, pickModelForRole } from "../src/legion/lead.ts";
import {
  CANDIDATES_51_75, applyCandidatesToMatrix, pilotDraftsExist, pilotPaths,
  readMatrixSource, renderProfileEntry, revertPilotFiles, runPilot, updateCountPins,
} from "../src/legion/pilot.ts";
import {
  relFrom, runToolWorker, substituteTemplate, validateLegionConfig, walkToolFiles,
} from "../src/legion/tool-workers.ts";

const dir = mkdtempSync(join(tmpdir(), "ra-legion-entry-"));
writeFileSync(join(dir, "a.txt"), "alpha\nbeta\ngamma\n");
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const junk = (v: unknown) => v as never;

describe("tool-workers entry bounds", () => {
  test("substituteTemplate junk refuses by name, normal identical", () => {
    expect(() => substituteTemplate(junk(null), undefined, {}, "t")).toThrow("command template");
    expect(() => substituteTemplate(["x"], undefined, junk(null), "t")).toThrow("arg values");
    expect(() => substituteTemplate(junk([42]), undefined, {}, "t")).toThrow("command template");
    expect(() => substituteTemplate(new Array(300).fill("x"), undefined, {}, "t")).toThrow("command template");
    expect(substituteTemplate(["run", "{f}"], { f: { pattern: "[a-z]+" } }, { f: "abc" }, "t")).toEqual(["run", "abc"]);
  });

  test("validateLegionConfig caps hostile numbers/shapes", () => {
    expect(validateLegionConfig(junk([])).errors).toContain("legion config must be an object");
    const { config, errors } = validateLegionConfig({
      llmConcurrency: 1e9, toolConcurrency: 1e9, projectBudgetTokens: 1e15,
      tools: { a: { command: ["x"], timeoutMs: Number.NaN, outputCapLines: -5 } },
    });
    expect(config.llmConcurrency).toBe(128);
    expect(config.toolConcurrency).toBe(128);
    expect(config.projectBudgetTokens).toBe(100_000_000);
    expect(config.tools.a?.timeoutMs).toBeUndefined();
    expect(config.tools.a?.outputCapLines).toBeUndefined();
    expect(errors.length).toBeGreaterThan(0);
    expect(validateLegionConfig(null).config.maxSubagents).toBe(128);
  });

  test("walkToolFiles junk cap/cwd denies, normal identical", () => {
    expect(walkToolFiles(dir, "", Number.NaN)).toEqual({ files: [], truncated: false });
    expect(walkToolFiles(junk(null), "", 5)).toEqual({ files: [], truncated: true });
    expect(walkToolFiles(dir, "", 100).files).toEqual(["a.txt"]);
  });

  test("runToolWorker junk args/config deny to defaults; maxLines clamped", async () => {
    const cfg = validateLegionConfig(null).config;
    await expect(runToolWorker("grep", junk(null), dir, cfg)).rejects.toThrow("needs args.pattern");
    const hit = await runToolWorker("grep", { pattern: "beta" }, dir, junk(null));
    expect(hit.summary).toContain("a.txt:2");
    const neg = await runToolWorker("read", { file: "a.txt", maxLines: -1 }, dir, cfg);
    expect(neg.summary).toBe("");
    const two = await runToolWorker("read", { file: "a.txt", maxLines: 2 }, dir, cfg);
    expect(two.summary).toBe("alpha\nbeta");
    await expect(runToolWorker("shell", { argv: [42] }, dir, cfg)).rejects.toThrow("needs args.argv");
    expect(relFrom(junk(null), "/x")).toBe("");
    expect(relFrom(dir, join(dir, "a.txt"))).toBe("a.txt");
  });
});

describe("pilot entry bounds", () => {
  test("codegen junk refuses by name, normal identical", () => {
    expect(() => renderProfileEntry(junk(null))).toThrow("candidate must be an object");
    expect(() => renderProfileEntry(junk({ ...CANDIDATES_51_75[0], aliases: "nope" }))).toThrow("aliases");
    expect(renderProfileEntry(CANDIDATES_51_75[0]!)).toContain('profile("ernie-5.5-flash"');
    expect(() => applyCandidatesToMatrix(junk(null), [])).toThrow("matrix source");
    expect(() => applyCandidatesToMatrix("x", junk(null))).toThrow("candidates must be an array");
    expect(() => updateCountPins("expect(HARNESS_PROFILES.length).toBe(50)", Number.NaN)).toThrow("positive integer");
    expect(() => updateCountPins("x", -5)).toThrow("positive integer");
    expect(updateCountPins("expect(HARNESS_PROFILES.length).toBe(50)", 75)).toContain("toBe(75)");
  });

  test("paths/drafts/run/revert junk bounds", async () => {
    expect(pilotPaths(junk(null)).cwd).toBe("");
    expect(pilotDraftsExist(junk(null))).toBe(false);
    expect(() => readMatrixSource(junk(null))).toThrow("non-empty string");
    await expect(revertPilotFiles(junk(null))).rejects.toThrow("non-empty string");
    await expect(runPilot(junk("sideways"), { cwd: dir })).rejects.toThrow("mode must be");
    await expect(runPilot("legion", junk(null))).rejects.toThrow("opts.cwd");
  });
});

describe("lead entry bounds", () => {
  const runLlm = async () => ({ text: "ok" });
  test("constructor junk refuses by name", () => {
    expect(() => new LegionLead(junk(null))).toThrow("options must be an object");
    expect(() => new LegionLead(junk({ project: 42, cwd: dir, runLlm }))).toThrow("project must be");
    expect(() => new LegionLead(junk({ project: "p", cwd: dir }))).toThrow("runLlm must be a function");
    expect(new LegionLead({ project: "p", cwd: dir, runLlm }).config.maxSubagents).toBe(128);
  });

  test("run junk tasks refuse by name; empty roster still runs", async () => {
    const lead = new LegionLead({ project: "p", cwd: dir, runLlm });
    await expect(lead.run(junk(null))).rejects.toThrow("tasks must be an array");
    await expect(lead.run(junk([null]))).rejects.toThrow("index 0");
    const report = await lead.run([]);
    expect(report.totals.subagents).toBe(0);
  });

  test("pickModelForRole junk profiles deny to matrix; handoff exists junk false", () => {
    expect(pickModelForRole("builder", junk(null)).id).toBeTruthy();
    expect(pickModelForRole("builder", []).id).toBeTruthy();
    expect(legionHandoffDirExists(junk(null))).toBe(false);
    expect(legionHandoffDirExists(dir)).toBe(true);
  });
});
