// hooks-tool-execution-core-bounds.test.ts — W1-m: hooks /
// tool-execution core null/hostile-shape bounds. Hostile shapes must
// never throw raw and never grant: unreadable = block / deny / empty,
// only exact values grant. Normal behaviour pinned byte-identical.
// Recorded/local only — no model calls (local /bin hooks only).

import { describe, test, expect } from "bun:test";
import {
  HOOK_EVENTS, TOOL_MATCHER_EVENTS, BLOCKABLE_EVENTS, defaultBlocking,
} from "../src/hooks/types.ts";
import { matcherMatches, matcherToRegExp, validateHooksConfig } from "../src/hooks/config.ts";
import { runHook, scrubHookEnv } from "../src/hooks/runner.ts";
import {
  HookRuntime, buildHookRuntime, setHookFiringListener, summarize, summarizeToolArgs,
} from "../src/hooks/runtime.ts";
import { aggregateHookAudit, defaultHookAuditPath, loadHookAuditHistory } from "../src/hooks/audit-history.ts";
import { settledPool, withAgentRun } from "../src/execution.ts";
import { TOOL_SET_PRESETS, TOOL_SET_VERBS, intersectToolSet, resolveToolSet } from "../src/tool-set.ts";
import { ROLE_TOOL_SUBSETS, subsetAllows, subsetRefusal, toolSubsetForRole } from "../src/tool-subsets.ts";

const N = null as never;
const THROWER = { toString() { throw new Error("boom"); } } as never;
const getter = (key: string) =>
  Object.defineProperty({}, key, { enumerable: true, get() { throw new Error("boom"); } }) as never;
const def = (extra: object = {}) => ({
  name: "h", event: "PreToolUse", command: ["/bin/true"],
  timeoutMs: 1000, blocking: true, source: "t", ...extra,
}) as never;
const payload = { event: "PreToolUse", sessionId: "s", cwd: "/tmp", timestamp: "t" } as never;
const sh = (script: string, extra: object = {}) => def({ command: ["/bin/sh", "-c", script], ...extra });

describe("hooks core bounds", () => {
  test("exported registries reject pushed poison", () => {
    expect(() => (HOOK_EVENTS as unknown as string[]).push("Bogus")).toThrow();
    expect(HOOK_EVENTS).not.toContain("Bogus" as never);
    (BLOCKABLE_EVENTS as Set<string>).add("PostToolUse");
    expect(BLOCKABLE_EVENTS.has("PostToolUse")).toBe(false);
    (TOOL_MATCHER_EVENTS as Set<string>).delete("PreToolUse");
    expect(TOOL_MATCHER_EVENTS.has("PreToolUse")).toBe(true);
    expect(defaultBlocking("PreToolUse")).toBe(true);
    expect(defaultBlocking("PostToolUse")).toBe(false);
    expect(defaultBlocking("Bogus" as never)).toBe(true); // unknown = gate
    expect(defaultBlocking(N)).toBe(true);
  });

  test("matcher: unreadable matcher/tool fires the gate, never skips it", () => {
    expect(matcherMatches(undefined, "bash")).toBe(true);
    expect(matcherMatches("bash|edit", "EDIT")).toBe(true);
    expect(matcherMatches("bash", "read")).toBe(false);
    expect(matcherMatches(123 as never, "bash")).toBe(true);
    expect(matcherMatches(N, "bash")).toBe(true);
    expect(matcherMatches("bash", N)).toBe(true);
    expect(matcherMatches("bash", 123 as never)).toBe(true);
    expect(matcherToRegExp("bash").test("bash")).toBe(true);
    expect(matcherToRegExp(N).test("anything")).toBe(true);
  });

  test("validateHooksConfig: hostile opts/entries named, never raw throw", () => {
    expect(validateHooksConfig([], N)).toEqual({ hooks: [], errors: [] });
    expect(validateHooksConfig(undefined, { path: 123 as never })).toEqual({ hooks: [], errors: [] });
    const bad = validateHooksConfig([getter("name"), N, "x"], { source: 123 as never });
    expect(bad.hooks).toEqual([]);
    expect(bad.errors.length).toBeGreaterThanOrEqual(3);
    const ok = validateHooksConfig([{ name: "a", event: "PreToolUse", command: ["x"] }]);
    expect(ok.errors).toEqual([]);
    expect(ok.hooks[0]).toMatchObject({ name: "a", blocking: true, timeoutMs: 5000, mode: "enforce" });
    const strCmd = validateHooksConfig([{ name: "a", event: "PreToolUse", command: "rm -rf" }]);
    expect(strCmd.hooks).toEqual([]);
    expect(strCmd.errors[0]).toContain("command");
  });

  test("scrubHookEnv: unreadable env = empty, secrets/non-strings dropped", () => {
    expect(scrubHookEnv(N)).toEqual({});
    expect(scrubHookEnv("x" as never)).toEqual({});
    expect(scrubHookEnv({ OK: "1", API_KEY: "s", NUM: 123 as never, NIL: undefined })).toEqual({ OK: "1" });
    expect(scrubHookEnv(getter("OK"))).toEqual({});
  });

  test("runHook: unreadable def/payload/root/command fails closed, never throws", async () => {
    for (const r of [
      await runHook(N, payload, "/tmp"),
      await runHook(def({ command: [] }), payload, "/tmp"),
      await runHook(def({ command: "/bin/true" }), payload, "/tmp"), // no char-split spawn
      await runHook(def({ command: [123] }), payload, "/tmp"),
      await runHook(def({ event: "Bogus" }), payload, "/tmp"),
      await runHook(def(), payload, N),
      await runHook(def(), payload, ""),
      await runHook(def({ timeoutMs: NaN }), payload, "/tmp"),
      await runHook(def({ timeoutMs: Infinity }), payload, "/tmp"),
      await runHook(def({ timeoutMs: 0 }), payload, "/tmp"),
    ]) expect(r.firing.action).toBe("failed-closed");
    const nullPayload = await runHook(def(), N, "/tmp");
    expect(nullPayload.firing.action).toBe("allow"); // payload unreadable = root cwd, hook still gates
    const hugeTimeout = await runHook(def({ timeoutMs: 10 ** 12 }), payload, "/tmp");
    expect(hugeTimeout.firing.action).toBe("allow"); // clamped to max, not 1ms collapse
  });

  test("runHook: only exact-false is observer; garbage blocking still blocks", async () => {
    for (const blocking of [0, "false", undefined, N, 1]) {
      const r = await runHook(sh("exit 2", { blocking }), payload, "/tmp");
      expect(r.firing.action).toBe("block");
    }
    const observer = await runHook(sh("exit 2", { blocking: false }), payload, "/tmp");
    expect(observer.firing.action).toBe("annotate"); // explicit observer unchanged
    const bogusMode = await runHook(sh("exit 2", { mode: "shadowx" }), payload, "/tmp");
    expect(bogusMode.firing.action).toBe("block"); // only exact shadow withholds power
  });

  test("runHook: garbage decision protocol is cannot-check, never silent allow", async () => {
    for (const out of [
      `{"decision":123}`, `{"decision":true}`, `{"decision":"BLOCK"}`,
      `{"decision":"allow","updatedInput":123}`, `{"annotation":123}`, `{"reason":{}}`,
    ]) {
      const r = await runHook(sh(`echo '${out}'`), payload, "/tmp");
      expect(r.firing.action).toBe("failed-closed");
      expect(r.updatedInput).toBeUndefined();
    }
    const modify = await runHook(sh(`echo '{"decision":"allow","updatedInput":"READ x"}'`), payload, "/tmp");
    expect(modify.firing.action).toBe("modify");
    expect(modify.updatedInput).toBe("READ x");
    const block = await runHook(sh(`echo '{"decision":"block","reason":"no"}'`), payload, "/tmp");
    expect(block.firing).toMatchObject({ action: "block", reason: "no" });
  });

  test("runtime: unreadable hooks/event block; summarize caps bounded", async () => {
    const opts = { sessionId: "s", projectRoot: "/tmp", auditPath: null } as never;
    for (const hooks of [N, "ab", [N], [42]]) {
      const rt = new HookRuntime(hooks as never, opts);
      expect(rt.hasHooks("PreToolUse")).toBe(true);
      expect((await rt.fire("PreToolUse")).blocked).toBe(true);
    }
    const empty = new HookRuntime([], opts);
    expect((await empty.fire("PreToolUse")).blocked).toBe(false);
    expect((await empty.fire("Bogus" as never)).blocked).toBe(true);
    expect((await empty.fire("PreToolUse", N)).blocked).toBe(false);
    const nullOpts = new HookRuntime([], N);
    expect((await nullOpts.fire("PreToolUse")).blocked).toBe(false);
    setHookFiringListener(123 as never); // bogus listener ignored, never breaks record
    const one = new HookRuntime([def()], opts);
    expect((await one.fire("PreToolUse", { toolName: 123 as never })).blocked).toBe(false);
    setHookFiringListener(undefined);
    expect(summarize("  a   b  ")).toBe("a b");
    expect(summarize(N)).toBe("");
    expect(summarize("hello world", NaN)).toBe("hello world");
    expect(summarize("x".repeat(500), Infinity).length).toBeLessThanOrEqual(201);
    expect(summarize("x".repeat(500), -5).length).toBeLessThanOrEqual(201);
    expect(summarizeToolArgs({ a: "x".repeat(500) }, NaN).length).toBeLessThanOrEqual(201);
    expect(() => buildHookRuntime(N, opts)).toThrow(/hooks configuration invalid/);
    expect(() => buildHookRuntime(getter("hooks"), opts)).toThrow(/hooks configuration invalid/);
    expect(buildHookRuntime({} as never, opts).hooks).toEqual([]);
  });

  test("audit history: unreadable text/path = empty, truncated exact-true only", () => {
    expect(aggregateHookAudit(N).recordsRead).toBe(0);
    expect(aggregateHookAudit("", "yes" as never).truncated).toBe(false);
    expect(aggregateHookAudit("", true).truncated).toBe(true);
    const line = JSON.stringify({ hook: "h", action: "block", at: "2026-01-01" });
    expect(aggregateHookAudit(line).rules[0]).toMatchObject({ rule: "h", blocked: 1 });
    expect(defaultHookAuditPath(N)).toContain("hooks-audit.jsonl");
    expect(loadHookAuditHistory(N).recordsRead).toBe(0);
  });
});

describe("tool-execution core bounds", () => {
  test("withAgentRun: unreadable options/limits/signal/work refused by name", async () => {
    expect(await withAgentRun({}, async () => 42)).toBe(42);
    await expect(withAgentRun(N, async () => 42)).rejects.toThrow(/options/);
    await expect(withAgentRun({ limits: "x" as never }, async () => 42)).rejects.toThrow(/limits/);
    await expect(withAgentRun({ limits: getter("max_calls") }, async () => 42)).rejects.toThrow(/max_calls|limits/);
    await expect(withAgentRun({ limits: { max_calls: NaN } }, async () => 42)).rejects.toThrow(/max_calls/);
    await expect(withAgentRun({ signal: { aborted: false } as never }, async () => 42)).rejects.toThrow(/signal/);
    await expect(withAgentRun({}, N)).rejects.toThrow(/work/);
    // bogus tree/renderer are observability: ignored, run still bounded
    expect(await withAgentRun(
      { label: "x", tree: {} as never, renderer: "x" as never, parallel: "yes" as never },
      async () => 7,
    )).toBe(7);
  });

  test("settledPool: string items never char-split, hostile refused by name", async () => {
    expect(await settledPool([1, 2], 2, async (x) => x * 2)).toEqual([
      { status: "fulfilled", value: 2 }, { status: "fulfilled", value: 4 },
    ]);
    await expect(settledPool("ab" as never, 2, async (x) => x)).rejects.toThrow(/items/);
    await expect(settledPool(N, 2, async (x) => x)).rejects.toThrow(/items/);
    await expect(settledPool([1], NaN, async (x) => x)).rejects.toThrow(/concurrency/);
    await expect(settledPool([1], 1, N)).rejects.toThrow(/work/);
  });

  test("tool-set: frozen presets, unreadable whitelist/preset narrows to empty", () => {
    expect(() => (TOOL_SET_PRESETS as unknown as string[]).push("bogus")).toThrow();
    expect(() => (TOOL_SET_VERBS.generic as string[]).push("mcp")).toThrow();
    expect(TOOL_SET_VERBS.generic).not.toContain("mcp");
    expect(resolveToolSet(undefined)).toBeUndefined();
    expect(resolveToolSet("minimal")).toBe("minimal");
    expect(() => resolveToolSet(THROWER)).toThrow(/Invalid toolSet/);
    expect(intersectToolSet(undefined, undefined)).toBeUndefined();
    expect(intersectToolSet(["read"], undefined)).toEqual(["read"]);
    expect(intersectToolSet(undefined, "bash-only")).toContain("bash");
    expect(intersectToolSet("read" as never, "minimal")).toEqual([]); // no char-split
    expect(intersectToolSet(N, "minimal")).toEqual([]);
    expect(intersectToolSet(["read"], "bogus" as never)).toEqual([]);
    expect(intersectToolSet(["read"], N)).toEqual([]);
    expect(intersectToolSet([123 as never, "READ"], "minimal")).toContain("read");
  });

  test("tool-subsets: frozen, prototype roles safe, unreadable role/subset denies", () => {
    expect(() => ROLE_TOOL_SUBSETS.critic!.push("bash")).toThrow();
    expect(toolSubsetForRole("critic").verbs?.has("bash")).toBe(false);
    expect(toolSubsetForRole("critic").verbs?.has("read")).toBe(true);
    for (const role of ["constructor", "__proto__", "toString"]) {
      expect(toolSubsetForRole(role).verbs).toBeNull(); // unknown string role = full, labelled
    }
    for (const role of [N, undefined, 123, ""]) {
      const s = toolSubsetForRole(role as never);
      expect(s.verbs?.size).toBe(0); // unreadable role = deny-all, never full set
      expect(subsetAllows(s, "read")).toBe(false);
    }
    expect(subsetAllows(toolSubsetForRole("critic"), "read")).toBe(true);
    expect(subsetAllows(toolSubsetForRole("critic"), "bash")).toBe(false);
    expect(subsetAllows(N, "bash")).toBe(false);
    expect(subsetAllows({ role: "x", verbs: "bash" as never, label: "" }, "b")).toBe(false);
    expect(subsetAllows(toolSubsetForRole("critic"), N)).toBe(false);
    expect(subsetRefusal(N, "bash")).toContain("outside");
    expect(subsetRefusal(toolSubsetForRole("critic"), N)).toContain("outside");
  });
});
