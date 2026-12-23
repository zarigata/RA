// agent-helper-core-bounds.test.ts — W1-m: remaining exported
// agent.ts helpers core null/hostile-shape bounds (global hooks,
// buildToolHint, fallbackHintNote, agent-file role, bash pattern
// level, project memory, MCP runtime entry, renderer/tracker
// setters, withRetry, planCompaction). Hostile shapes must deny /
// default by name, never raw-throw, and never disarm a guard
// (whitelist substring, bogus permission level, unbounded retry).
// Normal behaviour pinned. Local only, no model calls.

import { describe, test, expect, afterEach } from "bun:test";
import {
  onGlobalHook, emitGlobalHook, buildToolHint, TOOL_HINT, fallbackHintNote,
  readAgentFile, loadAgentPrompt, loadAgentPermissions, loadAgentMeta,
  bashPatternMatches, resolveBashLevel, loadProjectMemory, getMcpRuntime,
  setActiveStreamRenderer, getActiveStreamRenderer,
  setActiveSubagentTracker, getActiveSubagentTracker,
  withRetry, WITH_RETRY_MAX, planCompaction,
} from "../src/agent.ts";

const N = null as never;
afterEach(() => { setActiveStreamRenderer(null); setActiveSubagentTracker(null); });

describe("global hooks", () => {
  test("unreadable event/handler registers nothing; emit never throws", () => {
    let hits = 0;
    onGlobalHook("w1m-helper-probe", () => { hits++; });
    onGlobalHook(N, () => { hits += 100; });
    onGlobalHook("w1m-helper-probe", N);
    onGlobalHook("w1m-helper-probe", "x" as never);
    emitGlobalHook("w1m-helper-probe", {});
    expect(hits).toBe(1);
    emitGlobalHook(N, N);
    emitGlobalHook("w1m-helper-probe", N);
    expect(hits).toBe(2);
  });
  test("non-object payload arrives as an empty record", () => {
    let seen: unknown = "unset";
    onGlobalHook("w1m-helper-payload", (input) => { seen = input; });
    emitGlobalHook("w1m-helper-payload", "nope" as never);
    expect(seen).toEqual({});
  });
});

describe("buildToolHint / fallbackHintNote", () => {
  test("normal hint unchanged; string allowed no longer substring-matches", () => {
    expect(buildToolHint()).toBe(TOOL_HINT);
    expect(buildToolHint(["bash"])).toContain("BASH command here");
    expect(buildToolHint(["bash"])).not.toContain("WRITE path/to/file");
    // Pre-fix: "bash" as a bare string substring-matched the whitelist.
    expect(buildToolHint("bash" as never)).not.toContain("BASH command here");
    expect(buildToolHint(N)).not.toContain("BASH command here");
    expect(buildToolHint([123, null, "read"] as never)).toContain("READ path/to/file");
  });
  test("hostile mcp/skills/profile/opts degrade, never throw", () => {
    expect(buildToolHint(undefined, [N, { server: "s", name: "t" }] as never)).toContain("s.t");
    expect(buildToolHint(undefined, "x" as never)).toContain("WRITE path/to/file");
    expect(buildToolHint(undefined, undefined, undefined, undefined, { skills: "x" } as never)).toContain("SKILL name|list");
    expect(buildToolHint(undefined, undefined, "x" as never, undefined, N)).toContain("WRITE path/to/file");
    expect(fallbackHintNote(N, N, N)).toContain("(unknown)");
    expect(fallbackHintNote("a", { id: "p" } as never, "m")).toContain("profile p (was a)");
  });
});

describe("agent-file role + bash level", () => {
  test("unreadable role refuses; permissions fail closed", () => {
    expect(readAgentFile(N).kind).toBe("refused");
    expect(readAgentFile("").kind).toBe("refused");
    expect(loadAgentPrompt(N)).toBe("You are an agent.");
    expect(loadAgentMeta(N)).toEqual({});
    const perms = loadAgentPermissions(N);
    expect(perms?.bash).toBe("deny");
    expect(perms?.write).toBe("deny");
  });
  test("bashPatternMatches / resolveBashLevel deny unreadable, keep normal", () => {
    expect(bashPatternMatches("git*", "git status")).toBe(true);
    expect(bashPatternMatches(N, "ls")).toBe(false);
    expect(bashPatternMatches("*", N)).toBe(false);
    expect(resolveBashLevel("ls", [{ pattern: "ls*", level: "allow" }])).toBe("allow");
    expect(resolveBashLevel("ls", [])).toBeUndefined();
    expect(resolveBashLevel("ls", [], "ask")).toBe("ask");
    // Pre-fix: bogus levels were returned verbatim to the gate.
    expect(resolveBashLevel("ls", [{ pattern: "ls*", level: "bogus" }] as never)).toBe("deny");
    expect(resolveBashLevel("ls", [], "bogus" as never)).toBe("deny");
    expect(resolveBashLevel(N, [])).toBe("deny");
    expect(resolveBashLevel("ls", N)).toBe("deny");
    expect(resolveBashLevel("ls", [N, { pattern: "ls*", level: "ask" }] as never)).toBe("ask");
  });
  test("loadProjectMemory unreadable cwd injects nothing", () => {
    expect(loadProjectMemory(N)).toBe("");
    expect(loadProjectMemory("")).toBe("");
  });
});

describe("mcp runtime + setters", () => {
  test("unreadable config/context = empty runtime, call refuses by name", async () => {
    const rt = await getMcpRuntime(N);
    expect(rt.tools).toEqual([]);
    await expect(rt.call(N, N)).rejects.toThrow("unknown MCP server");
    await expect(rt.call("nope.tool", N)).rejects.toThrow("unknown MCP server: nope");
    const rt2 = await getMcpRuntime({ mcp: "x" } as never, N);
    expect(rt2.tools).toEqual([]);
  });
  test("setters store only shaped values", () => {
    setActiveStreamRenderer("x" as never);
    expect(getActiveStreamRenderer()).toBeNull();
    const fn = () => {};
    setActiveStreamRenderer(fn);
    expect(getActiveStreamRenderer()).toBe(fn);
    setActiveSubagentTracker("x" as never);
    expect(getActiveSubagentTracker()).toBeNull();
  });
});

describe("withRetry", () => {
  test("normal retry + permanent pass-through unchanged", async () => {
    let n = 0;
    expect(await withRetry(async () => { if (++n < 2) throw new Error("timeout"); return "ok"; }, 1, 1)).toBe("ok");
    await expect(withRetry(async () => { throw new Error("nope"); }, 3, 1)).rejects.toThrow("nope");
    await expect(withRetry(N)).rejects.toThrow("fn is unreadable");
  });
  test("Infinity/NaN retries never storm; count clamps to the ceiling", async () => {
    let n = 0;
    await expect(withRetry(async () => { n++; throw new Error("timeout"); }, Infinity, 1)).rejects.toThrow("timeout");
    expect(n).toBe(1);
    n = 0;
    await expect(withRetry(async () => { n++; throw new Error("timeout"); }, NaN, 1)).rejects.toThrow("timeout");
    expect(n).toBe(1);
    n = 0;
    await expect(withRetry(async () => { n++; throw new Error("timeout"); }, 999, 1)).rejects.toThrow("timeout");
    expect(n).toBe(WITH_RETRY_MAX + 1);
  });
  test("hostile delay/onWait never collapse or break the retry", async () => {
    let n = 0;
    expect(await withRetry(async () => { if (++n < 2) throw new Error("timeout"); return "ok"; }, 1, NaN)).toBe("ok");
    n = 0;
    expect(await withRetry(async () => { if (++n < 2) throw new Error("timeout"); return "ok"; }, 1, 1, { onWait: () => { throw new Error("observer"); } })).toBe("ok");
  });
});

describe("planCompaction", () => {
  const msgs = (chars: number) => Array.from({ length: 6 }, (_, i) => ({ role: i === 0 ? "system" as const : "user" as const, content: "x".repeat(chars) }));
  test("normal plan + under-threshold null unchanged", () => {
    expect(planCompaction(msgs(10))).toBeNull();
    const plan = planCompaction(msgs(20_000));
    expect(plan?.summarize.length).toBe(3);
  });
  test("unreadable messages/threshold never compact, never throw", () => {
    expect(planCompaction(N)).toBeNull();
    expect(planCompaction([N, N, N, N, N] as never, 0)).toBeNull();
    // Pre-fix: NaN threshold compacted a tiny conversation.
    expect(planCompaction(msgs(10), NaN)).toBeNull();
    expect(planCompaction(msgs(10), -1)).toBeNull();
  });
});
