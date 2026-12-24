// tests/permission-entry-bounds.test.ts — W1-m permission entry
// null/hostile bounds. Pre-fix: empty bashLayers waved ANY shell
// command through (fail-open), hostile getters/proxies in
// bashRules/whitelist/parent layers raw-threw, an unreadable
// specific role rule fell through to a wildcard allow, one hostile
// config value hid every restricted tool, assertTool echoed a
// 100k verb unbounded.
import { describe, expect, test } from "bun:test";
import {
  assertBash, assertTool, resolveCapabilities, restrictedTools,
  type AgentCapabilities,
} from "../src/permission.ts";

const caps = (over: Record<string, unknown>): AgentCapabilities =>
  ({ tools: new Set(["bash"]), readOnly: false, bashLayers: [{ rules: [], fallback: "allow" }], ...over }) as AgentCapabilities;
const getter = (obj: Record<string, unknown>, key: string) =>
  Object.defineProperty(obj, key, { enumerable: true, get() { throw new Error("boom"); } });

describe("permission entry bounds", () => {
  test("empty/unreadable bashLayers fails CLOSED by name, never open", () => {
    expect(() => assertBash(caps({ bashLayers: [] }), "rm -rf /")).toThrow("not permitted");
    expect(() => assertBash(caps({ bashLayers: null }), "ls")).toThrow("not permitted");
    expect(() => assertBash(null as never, "ls")).toThrow("not permitted");
    expect(() => assertBash(caps({}), "ls")).not.toThrow();
  });

  test("hostile layer/rule getters deny by name, never raw-throw", () => {
    expect(() => assertBash(caps({ bashLayers: [getter({ rules: [] }, "fallback")] }), "ls")).toThrow("not permitted");
    expect(() => assertBash(caps({ bashLayers: [getter({ fallback: "allow" }, "rules")] }), "ls")).toThrow("not permitted");
    expect(() => assertBash(caps({ bashLayers: [{ rules: [getter({}, "pattern")], fallback: "deny" }] }), "ls")).toThrow("not permitted");
  });

  test("resolveCapabilities never raw-throws on hostile rules/whitelist/parent", () => {
    expect(() => resolveCapabilities({} as never, {}, undefined, [getter({}, "pattern")] as never)).not.toThrow();
    const proxy = new Proxy([], { get(t, p) { if (p === Symbol.iterator) throw new Error("boom"); return (t as never)[p]; } });
    expect(resolveCapabilities({} as never, {}, proxy as never).tools.has("bash")).toBe(false);
    expect(resolveCapabilities({} as never, {}, undefined, proxy as never).bashLayers.at(-1)?.fallback).toBe("deny");
    const parent = caps({ bashLayers: proxy });
    expect(() => resolveCapabilities({} as never, {}, undefined, [], parent)).not.toThrow();
    expect(() => assertBash(resolveCapabilities({} as never, {}, undefined, [], parent), "ls")).toThrow("not permitted");
  });

  test("unreadable specific role rule asks, never falls through to wildcard allow", () => {
    const role = getter({ "*": "allow" }, "bash");
    const resolved = resolveCapabilities({} as never, role as never);
    expect(resolved.bashLayers.at(-1)?.fallback).toBe("ask");
    expect(() => assertBash(resolved, "ls")).toThrow("not permitted");
    const star = getter({}, "*");
    expect(resolveCapabilities({} as never, star as never).bashLayers.at(-1)?.fallback).toBe("ask");
  });

  test("restrictedTools: one hostile value hides nothing", () => {
    const tool = getter({ bash: "deny", read: "allow" }, "edit");
    expect(restrictedTools({ permission: { tool } } as never).sort()).toEqual(["bash", "edit"]);
    expect(restrictedTools(null as never)).toEqual([]);
    expect(restrictedTools({} as never)).toEqual([]);
  });

  test("assertTool caps verb echo and survives hostile Set", () => {
    let message = "";
    try { assertTool(caps({ tools: new Set() }), "x".repeat(100_000)); } catch (e) { message = (e as Error).message; }
    expect(message).toContain("not permitted");
    expect(message.length).toBeLessThan(200);
    class HostileSet extends Set<string> { override has(): boolean { throw new Error("boom"); } }
    expect(() => assertTool(caps({ tools: new HostileSet(["bash"]) }), "bash")).toThrow("not permitted");
    expect(() => assertTool(caps({}), "bash")).not.toThrow();
  });
});
