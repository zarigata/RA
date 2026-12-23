// W1-m (2026-12-23): packs/pack.ts entry null/hostile bounds.
// Pre-fix proven live: expandHome/packRoot/substituteArgs/
// packToLegionConfig/readOnlyTaskErrors/runPackTool raw TypeError on
// null/junk entries; packToLegionConfig spread a bare-string command
// into char argv and passed Infinity/NaN/negative/1e308 lead caps
// through; readOnlyTaskErrors iterated a bare string per character;
// validatePack accepted maxLines NaN and 1e9 concurrencies / 1e308
// budget, and looped unbounded over 100k declared tools; loadPacks
// echoed a non-string dir into failures[].file. Fix (PROVISIONAL
// deny/default/clamp, named refusal where the path already throws
// named): junk entries deny to defaults or named errors, lead caps
// clamped at the bridge and ceiling-checked at validation, declared
// lists count-capped, junk echoes truncated. Normal behaviour
// identical (pinned below + packs neighbour). No paid model runs.

import { describe, expect, test } from "bun:test";
import {
  expandHome, findPack, loadPacks, packRoot, packToLegionConfig,
  readOnlyTaskErrors, runPackTool, substituteArgs, validatePack,
} from "../src/packs/pack.ts";

const validRaw = (): any => ({
  name: "demo",
  version: 1,
  description: "demo pack",
  root: "/tmp",
  languages: ["ts"],
  lead: { llmConcurrency: 3, toolConcurrency: 8, maxSubagents: 64, projectBudgetTokens: 2_000_000 },
  tools: [{ name: "echoer", command: ["echo", "{word}"], class: "read", args: { word: { pattern: "[a-z]+" } } }],
  suites: {
    scoped: [{ name: "scoped", command: ["echo", "s"], class: "write" }],
    battery: { name: "battery", command: ["echo", "b"], class: "write" },
  },
  inventory: { items: [{ id: "readme", label: "README", group: "docs", kind: "read", file: "README.md", maxLines: 10 }] },
  claims: { recordDir: "/tmp/claims", scopeRule: "claim first" },
  conventions: { scopedWhileIterating: true, fullBatteryBeforeClose: true, notes: [] },
});
const validPack = (): any => validatePack(validRaw()).pack;

describe("expandHome / packRoot entry bounds", () => {
  test("junk path denies to empty, no raw TypeError", () => {
    expect(expandHome(null as any)).toBe("");
    expect(expandHome(42 as any)).toBe("");
    expect(expandHome(undefined as any)).toBe("");
    expect(expandHome("/tmp/x")).toBe("/tmp/x");
    expect(expandHome("~")).not.toContain("~");
  });
  test("junk pack/root is a named refusal", () => {
    expect(() => packRoot(null as any)).toThrow(/pack root/);
    expect(() => packRoot({} as any)).toThrow(/pack root/);
    expect(() => packRoot({ root: 42 } as any)).toThrow(/pack root/);
    expect(packRoot(validPack())).toBe("/tmp");
  });
});

describe("loadPacks / findPack entry bounds", () => {
  test("junk dir is a named failure with a string file, never echoed raw", () => {
    for (const junk of [null, 42, "", [], {}]) {
      const out = loadPacks(junk as any);
      expect(out.packs).toEqual([]);
      expect(out.failures.length).toBe(1);
      expect(typeof out.failures[0]!.file).toBe("string");
      expect(out.failures[0]!.errors[0]).toContain("packs directory");
    }
  });
  test("junk name/dir is a named unknown-pack refusal, echo truncated", () => {
    expect(() => findPack(null as any, null as any)).toThrow(/unknown pack/);
    expect(() => findPack("x".repeat(5000), "/nonexistent-packs-dir")).toThrow(/unknown pack/);
    try { findPack("x".repeat(5000), "/nonexistent-packs-dir"); } catch (e) {
      expect((e as Error).message.length).toBeLessThan(600);
    }
  });
});

describe("substituteArgs entry bounds", () => {
  test("junk tool is a named refusal; valid substitution identical", () => {
    expect(() => substituteArgs(null as any, null as any)).toThrow(/pack tool/);
    expect(() => substituteArgs("echo" as any, {} as any)).toThrow(/pack tool/);
    const tool = validPack().tools[0];
    expect(substituteArgs(tool, { word: "hi" })).toEqual(["echo", "hi"]);
    expect(() => substituteArgs(tool, null as any)).toThrow(/pack tool 'echoer'/);
  });
});

describe("packToLegionConfig entry bounds", () => {
  test("junk pack/opts deny to defaults, no raw TypeError", () => {
    const c = packToLegionConfig(null as any, null as any);
    expect(c.tools).toEqual({});
    expect(c.maxSubagents).toBe(128);
    expect(c.llmConcurrency).toBe(4);
    expect(c.toolConcurrency).toBe(16);
    expect(c.projectBudgetTokens).toBe(2_000_000);
  });
  test("bare-string tools/command never char-spread; junk tools skipped", () => {
    const c = packToLegionConfig({
      name: "p", tools: "abc",
      suites: { scoped: "x", battery: { name: "b", command: "echo hi", class: "write" } },
      lead: null,
    } as any);
    expect(c.tools).toEqual({});
    const c2 = packToLegionConfig({
      name: "p",
      tools: [null, 42, { name: "ok", command: ["echo"], class: "read" }, { name: "bad", command: "echo", class: "read" }],
      suites: { scoped: [], battery: null }, lead: {},
    } as any);
    expect(Object.keys(c2.tools ?? {})).toEqual(["ok"]);
  });
  test("hostile lead caps clamped, valid caps identical", () => {
    const c = packToLegionConfig({
      ...validPack(),
      lead: { maxSubagents: Infinity, llmConcurrency: NaN, toolConcurrency: -5, projectBudgetTokens: 1e308 },
    });
    expect(c.maxSubagents).toBe(128);
    expect(c.llmConcurrency).toBe(4);
    expect(c.toolConcurrency).toBe(16);
    expect(c.projectBudgetTokens).toBe(1_000_000_000);
    const v = packToLegionConfig(validPack());
    expect([v.maxSubagents, v.llmConcurrency, v.toolConcurrency, v.projectBudgetTokens])
      .toEqual([64, 3, 8, 2_000_000]);
    expect(Object.keys(v.tools ?? {}).sort()).toEqual(["battery", "echoer", "scoped"]);
  });
});

describe("readOnlyTaskErrors entry bounds", () => {
  test("junk pack/names never raw-throw and never silently pass", () => {
    expect(readOnlyTaskErrors(null as any, null as any).length).toBe(1);
    expect(readOnlyTaskErrors(validPack(), "grep" as any).length).toBe(1);
    expect(readOnlyTaskErrors({ name: "p", tools: "x" } as any, ["grep"])).toEqual([]);
    expect(readOnlyTaskErrors(validPack(), [null, 42, "grep"] as any).length).toBe(2);
    expect(readOnlyTaskErrors(validPack(), ["grep", "echoer"])).toEqual([]);
    expect(readOnlyTaskErrors(validPack(), ["scoped"]).length).toBe(1);
  });
});

describe("runPackTool entry bounds", () => {
  test("junk pack/name/args/opts are named refusals", async () => {
    await expect(runPackTool(null as any, "x")).rejects.toThrow(/unknown tool/);
    await expect(runPackTool(validPack(), null as any)).rejects.toThrow(/unknown tool/);
    await expect(runPackTool(validPack(), "echoer", null as any, null as any))
      .rejects.toThrow(/missing arg 'word'/);
  });
  test("hostile outputCapLines cannot unbound the summary; valid run identical", async () => {
    const pack = validPack();
    pack.tools = [{ name: "seq", command: ["sh", "-c", "seq 1 600"], class: "read", outputCapLines: Infinity }];
    const out = await runPackTool(pack, "seq", {}, { readOnly: true });
    expect(out.code).toBe(0);
    expect(out.summary.split("\n").length).toBeLessThanOrEqual(501);
    const ok = await runPackTool(validPack(), "echoer", { word: "hi" }, { readOnly: true });
    expect(ok).toEqual({ summary: "hi", code: 0, testStatus: "pass" });
  });
});

describe("validatePack hostile numerics + count caps", () => {
  test("valid pack still validates clean", () => {
    expect(validatePack(validRaw()).errors).toEqual([]);
  });
  test("maxLines NaN/Infinity rejected by name", () => {
    for (const bad of [NaN, Infinity, -1, 501]) {
      const raw = validRaw();
      raw.inventory.items[0].maxLines = bad;
      expect(validatePack(raw).errors.join(" ")).toContain("maxLines");
    }
  });
  test("lead ceilings: huge concurrency/budget rejected by name", () => {
    const raw = validRaw();
    raw.lead = { llmConcurrency: 1e9, toolConcurrency: 1e9, projectBudgetTokens: 1e308 };
    const errs = validatePack(raw).errors.join(" ");
    expect(errs).toContain("llmConcurrency");
    expect(errs).toContain("toolConcurrency");
    expect(errs).toContain("projectBudgetTokens");
    expect(validatePack(raw).pack).toBeUndefined();
  });
  test("declared-list count caps refuse unbounded loops by name", () => {
    const raw = validRaw();
    raw.tools = Array.from({ length: 100_000 }, (_, i) => ({ name: `t${i}`, command: ["echo"], class: "read" }));
    expect(validatePack(raw).errors.join(" ")).toContain("pack.tools");
    const raw2 = validRaw();
    raw2.inventory.items = Array.from({ length: 5000 }, (_, i) => ({
      id: `i${i}`, label: "x", group: "g", kind: "read", file: "README.md",
    }));
    expect(validatePack(raw2).errors.join(" ")).toContain("pack.inventory.items");
    const raw3 = validRaw();
    raw3.tools[0].command = Array(1000).fill("echo");
    expect(validatePack(raw3).errors.join(" ")).toContain("command");
  });
  test("junk section types named, huge junk echoes truncated", () => {
    const raw = validRaw();
    raw.lead = "junk";
    raw.suites = "junk";
    const errs = validatePack(raw).errors.join(" ");
    expect(errs).toContain("pack.lead");
    expect(errs).toContain("pack.suites");
    const raw2 = validRaw();
    raw2.name = "x".repeat(5000) + "!";
    expect(validatePack(raw2).errors.join(" ").length).toBeLessThan(600);
  });
});
