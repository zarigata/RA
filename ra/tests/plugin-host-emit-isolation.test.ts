// plugin-host-emit-isolation.test.ts — W1-m residual: PluginHost.emit
// let a throwing hook escape — skipping every later hook (including the
// built-in vibeguard, registered after plugins in load()), crashing the
// awaited appendPrompt path, and surfacing as an unhandled rejection on
// the void agent.turn.* emits, with any secret in the error propagated
// raw. The old plugins.test.ts isolation test asserted none of this.
// Fix: per-hook isolation, named bounded+redacted stderr, later hooks
// still run, pre-throw mutations retained (PROVISIONAL semantics).
import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { PluginHost } from "../src/plugins/host.ts";

const SECRET = "sk-ant-" + "A".repeat(24);
let errors: string[] = [];
const origError = console.error;
beforeEach(() => { errors = []; console.error = (...a: unknown[]) => { errors.push(a.join(" ")); }; });
afterEach(() => { console.error = origError; });

describe("PluginHost.emit per-hook isolation", () => {
  test("throwing hook does not escape; later hooks still run", async () => {
    const host = new PluginHost();
    const order: string[] = [];
    host.on("h", async () => { order.push("a"); throw new Error("boom"); });
    host.on("h", async (_i, o) => { order.push("b"); o.ran = true; });
    const out = await host.emit("h", {});
    expect(order).toEqual(["a", "b"]);
    expect(out.ran).toBe(true);
    expect(errors.join("\n")).toContain("hook h failed (isolated");
    expect(errors.join("\n")).toContain("boom");
  });

  test("sync throw and async reject both isolated; all hooks attempted", async () => {
    const host = new PluginHost();
    let ran = 0;
    host.on("h", (() => { throw new Error("sync"); }) as never);
    host.on("h", async () => { ran++; throw new Error("async"); });
    host.on("h", async () => { ran++; });
    await host.emit("h", {});
    expect(ran).toBe(2);
    expect(errors.length).toBe(2);
  });

  test("throwing plugin hook cannot skip built-in vibeguard redaction", async () => {
    const host = new PluginHost();
    host.on("tool.execute.before", async () => { throw new Error("plugin broke"); });
    await host.load([]);
    const out = await host.emit("tool.execute.before", { tool: "bash" },
      { args: { command: `echo ${SECRET}` } });
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });

  test("appendPrompt survives a throwing hook, returns text", async () => {
    const host = new PluginHost();
    host.on("tui.prompt.append", async () => { throw new Error("nope"); });
    expect(await host.appendPrompt("hello")).toBe("hello");
  });

  test("secret in error message is redacted on stderr, never propagated", async () => {
    const host = new PluginHost();
    host.on("h", async () => { throw new Error(`failed with ${SECRET}`); });
    await host.emit("h", {});
    expect(errors.join("\n")).not.toContain(SECRET);
  });

  test("non-Error throws named by type; hostile objects never stringified", async () => {
    const host = new PluginHost();
    const cyc: Record<string, unknown> = { secret: SECRET };
    cyc.self = cyc;
    host.on("h", async () => { throw cyc; });
    host.on("h", async () => { throw 42; });
    host.on("h", async () => { throw `plain ${SECRET}`; });
    await host.emit("h", {});
    const log = errors.join("\n");
    expect(log).toContain("[non-Error throw: object]");
    expect(log).toContain("[non-Error throw: number]");
    expect(log).not.toContain(SECRET);
  });

  test("huge error message dropped whole by length, log stays bounded", async () => {
    const host = new PluginHost();
    host.on("h", async () => { throw new Error("x".repeat(5_000_000) + SECRET); });
    await host.emit("h", {});
    expect(errors.join("\n")).toContain("[error message truncated: 5000031 chars]");
    expect(errors.join("\n").length).toBeLessThan(500);
  });

  test("error with throwing message getter is named unreadable", async () => {
    const host = new PluginHost();
    const evil = new Error("x");
    Object.defineProperty(evil, "message", { get() { throw new Error("gotcha"); } });
    host.on("h", async () => { throw evil; });
    await host.emit("h", {});
    expect(errors.join("\n")).toContain("[unreadable error]");
  });

  test("mutations before the throw are retained; output identity kept", async () => {
    const host = new PluginHost();
    host.on("h", async (_i, o) => { o.partial = 1; throw new Error("late"); });
    const out: Record<string, unknown> = {};
    expect(await host.emit("h", {}, out)).toBe(out);
    expect(out.partial).toBe(1);
  });

  test("hook registered during emit does not run in the same emit", async () => {
    const host = new PluginHost();
    let late = 0;
    host.on("h", async () => { host.on("h", async () => { late++; }); });
    await host.emit("h", {});
    expect(late).toBe(0);
    await host.emit("h", {});
    expect(late).toBe(1);
  });
});
