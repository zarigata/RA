// lane-compaction-core-bounds.test.ts — W1-m: lane / compaction
// core null/hostile-shape bounds. Hostile shapes must never throw
// raw, never widen assistant-lane capabilities, never fold/prune
// on an unreadable threshold, and never let cap=0/NaN smuggle rows
// through. Normal behaviour pinned byte-identical.
// Recorded/local only — no model calls.

import { describe, test, expect } from "bun:test";
import {
  classifyLane, resolveLane, assistantCapabilities, ASSISTANT_TOOLS,
  resolveAssistantModel, assistantSystemPrompt,
} from "../src/lane.ts";
import {
  planCompactionV2, extractVerbatimRules, extractFilesTouched,
  extractErrorsAndFixes, parseNarrativeSections, parseStructuredSummary,
  assembleStructuredSummary, buildReinjectionSet, resolveCompactionPolicy,
  pruneToolOutputs, COMPACTION_SECTIONS, COMPACTION_POLICY_KINDS,
} from "../src/compaction.ts";

const N = null as never;
const SYM = Symbol("x") as never;
const THROWER = { toString() { throw new Error("boom"); } } as never;
const MSGS = [
  { role: "system", content: "sys" },
  { role: "user", content: "task anchor" },
  { role: "assistant", content: "WRITE src/a.ts\n" + "a".repeat(500) },
  { role: "user", content: "Always use pnpm, never npm in this repo" },
  { role: "assistant", content: "ok" },
  { role: "user", content: "latest" },
] as never[];

describe("lane core bounds", () => {
  test("classifyLane hostile input never throws, defaults assistant/empty", () => {
    for (const bad of [N, undefined, 123, SYM, {}, []]) {
      expect(classifyLane(bad as never)).toEqual({ lane: "assistant", reason: "empty input" });
    }
    expect(classifyLane("fix the bug in src/a.ts").lane).toBe("coding");
    expect(classifyLane("what is a monad?").lane).toBe("assistant");
    expect(classifyLane("x".repeat(300_000)).lane).toBe("assistant");
  });

  test("resolveLane hostile env falls back to auto, never throws", () => {
    expect(resolveLane("hello", N).lane).toBe("assistant");
    expect(resolveLane("hello", { RA_LANE: 123 } as never).lane).toBe("assistant");
    const getter = Object.defineProperty({}, "RA_LANE", { get() { throw new Error("boom"); } });
    expect(resolveLane("fix src/a.ts please", getter as never).lane).toBe("coding");
    expect(resolveLane("hello", { RA_LANE: " CODING " }).lane).toBe("coding");
    expect(resolveLane("fix src/a.ts", { RA_LANE: "assistant" }).lane).toBe("assistant");
    expect(resolveLane("hello", { RA_LANE: "bogus" }).lane).toBe("assistant");
  });

  test("ASSISTANT_TOOLS frozen against bash poison", () => {
    expect(Object.isFrozen(ASSISTANT_TOOLS)).toBe(true);
    expect(ASSISTANT_TOOLS).not.toContain("bash");
    expect(() => (ASSISTANT_TOOLS as string[]).push("bash")).toThrow();
  });

  test("resolveAssistantModel: only non-empty strings count", () => {
    expect(resolveAssistantModel(N)).toBe("");
    expect(resolveAssistantModel({ agent: { general: { model: "" } }, small_model: "small", model: "main" })).toBe("small");
    expect(resolveAssistantModel({ agent: { general: { model: "  " } }, model: "main" })).toBe("main");
    expect(resolveAssistantModel({ agent: { general: { model: 123 } }, model: "main" } as never)).toBe("main");
    expect(resolveAssistantModel({ agent: { general: { model: "pin" } }, small_model: "small", model: "main" })).toBe("pin");
    expect(resolveAssistantModel({ small_model: "small", model: "main" })).toBe("small");
    expect(resolveAssistantModel({ model: "main" })).toBe("main");
    const getter = Object.defineProperty({}, "agent", { get() { throw new Error("boom"); } });
    expect(resolveAssistantModel(getter as never)).toBe("");
  });

  test("assistantCapabilities hostile config denies, never widens", () => {
    const caps = assistantCapabilities(N);
    expect(caps.readOnly).toBe(true);
    expect([...caps.tools]).toEqual(["done"]);
    const parent = { tools: new Set(["read", "bash"]), readOnly: false, bashLayers: [] };
    const narrowed = assistantCapabilities(N, parent as never);
    expect([...narrowed.tools]).toEqual([]);
    const ok = assistantCapabilities({} as never);
    expect(ok.tools.has("read")).toBe(true);
    expect(ok.tools.has("bash")).toBe(false);
    expect(ok.tools.has("write")).toBe(false);
  });

  test("assistantSystemPrompt hostile cwd still returns base prompt", () => {
    for (const bad of [N, 123, SYM, ""]) {
      const p = assistantSystemPrompt(bad as never);
      expect(p).toContain("general-purpose assistant");
      expect(p).not.toContain("Project memory");
    }
  });
});

describe("compaction core bounds", () => {
  test("planCompactionV2 hostile shapes never throw / never fold on NaN", () => {
    expect(planCompactionV2(N, { thresholdChars: 10, verbatimTail: 2 })).toBeNull();
    expect(planCompactionV2(MSGS, N)).toBeNull();
    expect(planCompactionV2(MSGS, { thresholdChars: NaN, verbatimTail: 2 })).toBeNull();
    expect(planCompactionV2(MSGS, { thresholdChars: Infinity, verbatimTail: 2 })).toBeNull();
    const withNulls = planCompactionV2([N, ...MSGS, { role: "user", content: 42 } as never], { thresholdChars: 10, verbatimTail: 2 });
    expect(withNulls?.head.map((m) => m.content)).toEqual(["sys", "task anchor"]);
    expect(withNulls?.verbatimTail.length).toBe(2);
    const nanTail = planCompactionV2(MSGS, { thresholdChars: 10, verbatimTail: NaN });
    expect(nanTail?.verbatimTail.length).toBe(2);
    expect(planCompactionV2(MSGS, { thresholdChars: 10, verbatimTail: Infinity })).toBeNull();
    expect(planCompactionV2(MSGS, { thresholdChars: 100_000, verbatimTail: 2 })).toBeNull();
  });

  test("extractors: null-safe, cap 0 means 0, NaN means default", () => {
    expect(extractVerbatimRules(N)).toEqual([]);
    expect(extractVerbatimRules(MSGS, 0)).toEqual([]);
    expect(extractVerbatimRules(MSGS, NaN)).toEqual(["Always use pnpm, never npm in this repo"]);
    expect(extractVerbatimRules([N, { role: "user", content: 9 } as never])).toEqual([]);
    expect(extractFilesTouched(N)).toEqual([]);
    expect(extractFilesTouched(MSGS, "abc.ts" as never)).toEqual(["src/a.ts"]);
    expect(extractFilesTouched([], [N, 123, "", "src/b.ts"] as never)).toEqual(["src/b.ts"]);
    const err = [{ role: "user", content: "Tool result:\nError: x" }] as never[];
    expect(extractErrorsAndFixes(N)).toEqual([]);
    expect(extractErrorsAndFixes(err, 0)).toEqual([]);
    expect(extractErrorsAndFixes(err, -1)).toEqual([]);
    expect(extractErrorsAndFixes(err, NaN)).toEqual([{ error: "Error: x", fixed: false }]);
  });

  test("parsers/assemble hostile shapes degrade honestly", () => {
    expect(parseNarrativeSections(N)).toBeNull();
    expect(parseNarrativeSections(SYM)).toBeNull();
    expect(parseStructuredSummary(N)).toBeNull();
    expect(parseStructuredSummary(SYM)).toBeNull();
    const a = assembleStructuredSummary(N, N);
    expect(a.schemaOk).toBe(false);
    expect(a.summary.intent).toBe("");
    expect(a.text).toContain("## Verbatim rules");
    const b = assembleStructuredSummary({ head: [], summarize: MSGS, verbatimTail: [] } as never,
      "## Intent\ndo it\n## Decisions\n- chose pnpm\n## Pending\n- ship");
    expect(b.schemaOk).toBe(true);
    expect(b.summary.verbatimRules).toEqual(["Always use pnpm, never npm in this repo"]);
    expect(b.summary.filesTouched).toEqual(["src/a.ts"]);
  });

  test("buildReinjectionSet hostile opts never throw / never char-split", () => {
    expect(buildReinjectionSet(N)).toEqual([]);
    expect(buildReinjectionSet({ cwd: 123, editedFiles: [], maxFiles: 5 } as never)).toEqual([]);
    const items = buildReinjectionSet({ cwd: "/nonexistent-ra-probe", editedFiles: "ab", maxFiles: 5 } as never);
    expect(items).toEqual([]);
    const items2 = buildReinjectionSet({ cwd: "/nonexistent-ra-probe", editedFiles: [N, 42, "gone.ts"], maxFiles: NaN } as never);
    expect(items2).toEqual([]);
    const items3 = buildReinjectionSet({ cwd: "/nonexistent-ra-probe", editedFiles: ["gone.ts"], maxFiles: 5 });
    expect(items3.map((i) => i.name)).toEqual(["gone.ts"]);
    expect(items3[0]!.body).toContain("deleted since edit");
  });

  test("resolveCompactionPolicy refuses hostile values by name", () => {
    expect(resolveCompactionPolicy(undefined)).toBe("auto-threshold");
    expect(resolveCompactionPolicy("prune")).toBe("prune");
    expect(() => resolveCompactionPolicy(THROWER)).toThrow(/Invalid compactionPolicy/);
    expect(() => resolveCompactionPolicy(SYM)).toThrow(/Invalid compactionPolicy/);
    expect(() => resolveCompactionPolicy("toString")).toThrow(/Invalid compactionPolicy/);
    expect(Object.isFrozen(COMPACTION_POLICY_KINDS)).toBe(true);
    expect(Object.isFrozen(COMPACTION_SECTIONS)).toBe(true);
  });

  test("pruneToolOutputs hostile shapes never throw, positions kept", () => {
    expect(pruneToolOutputs(N, { verbatimTail: 2 })).toBeNull();
    expect(pruneToolOutputs(MSGS, N)).toBeNull();
    const big = [
      { role: "system", content: "s" }, { role: "user", content: "task" },
      { role: "user", content: "Tool result:\n" + "y".repeat(2000) },
      N,
      { role: "assistant", content: "a" }, { role: "user", content: "b" },
    ] as never[];
    const r = pruneToolOutputs(big, { verbatimTail: NaN });
    expect(r?.pruned).toBe(1);
    expect(r?.messages.length).toBe(6);
    expect(r?.messages[3]).toBeNull();
    expect(r!.charsRemoved).toBeGreaterThan(0);
    // idempotent
    expect(pruneToolOutputs(r!.messages as never[], { verbatimTail: 2 })).toBeNull();
  });
});
