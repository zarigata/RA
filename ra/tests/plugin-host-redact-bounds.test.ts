// plugin-host-redact-bounds.test.ts — W1-m residual: plugins/host.ts
// built-in tool.execute.before vibeguard ran redact(JSON.stringify(args)):
// cyclic or BigInt args threw TypeError out of PluginHost.emit, and a
// huge arg stringified+regex-scanned unbounded. Separately the shared
// redactHookValue never redacted key NAMES, so a secret used as a key
// leaked into hook stdin payloads. Fix: host routes args through the
// bounded counted walker (fail-closed named markers when unscannable,
// clean args keep identity), walker redacts keys too.
import { describe, expect, test, beforeAll } from "bun:test";
import { PluginHost } from "../src/plugins/host.ts";
import { redactHookValue, redactHookValueCounted } from "../src/redact-value.ts";

const SECRET = "sk-ant-" + "A".repeat(24);
let host: PluginHost;
beforeAll(async () => { host = new PluginHost(); await host.load([]); });

const emit = (tool: string, args: unknown) =>
  host.emit("tool.execute.before", { tool }, { args });

describe("host tool.execute.before bounded redaction", () => {
  test("cyclic args do not throw; circular named, secret still redacted", async () => {
    const cyc: Record<string, unknown> = { command: `echo ${SECRET}` };
    cyc.self = cyc;
    const out = await emit("bash", cyc);
    const text = JSON.stringify(out);
    expect(text).not.toContain(SECRET);
    expect(text).toContain("[circular]");
  });

  test("BigInt args do not throw", async () => {
    const out = await emit("bash", { command: "ls", n: 10n });
    expect(JSON.stringify(out)).toContain('"10"');
  });

  test("huge arg is dropped whole with named marker, no secret fragment, fast", async () => {
    const huge = { command: "x".repeat(5_000_000) + " " + SECRET };
    const t0 = Date.now();
    const out = await emit("bash", huge);
    expect(Date.now() - t0).toBeLessThan(2_000);
    const text = JSON.stringify(out);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("sk-ant-");
    expect(text).toContain("[truncated:");
    expect(text.length).toBeLessThan(10_000);
  });

  test("clean args keep identity (negative control)", async () => {
    const clean = { command: "ls -la", timeout: 30 };
    const out = await emit("bash", clean);
    expect(out.args).toBe(clean);
  });

  test("value secret redacted, other fields preserved", async () => {
    const out = await emit("bash", { command: `echo ${SECRET}`, timeout: 5 });
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect((out.args as any).timeout).toBe(5);
  });

  test("key-name secret redacted via host", async () => {
    const out = await emit("read", { [SECRET]: "v", path: "/tmp/x" });
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect((out.args as any).path).toBe("/tmp/x");
  });

  test("non-guarded tool untouched even with secret/cycle", async () => {
    const cyc: Record<string, unknown> = { command: SECRET };
    cyc.self = cyc;
    const out = await emit("write", cyc);
    expect(out.args).toBe(cyc);
  });

  test("throwing getter does not throw, named unreadable", async () => {
    const evil: Record<string, unknown> = { command: "ls" };
    Object.defineProperty(evil, "boom", { enumerable: true, get() { throw new Error("no"); } });
    const out = await emit("bash", evil);
    expect(JSON.stringify(out)).toContain("[unreadable]");
  });

  test("deep/wide args bounded, no throw", async () => {
    let deep: unknown = SECRET;
    for (let i = 0; i < 100_000; i++) deep = { a: deep };
    const out = await emit("bash", { deep, wide: Array.from({ length: 500_000 }, (_, i) => i) });
    const text = JSON.stringify(out);
    expect(text).not.toContain(SECRET);
    expect(text).toContain("truncated");
    expect(text.length).toBeLessThan(1_000_000);
  });
});

describe("redactHookValue key-name redaction + counted variant", () => {
  test("secret as key name redacted (hook payload path)", () => {
    const out = redactHookValue({ [SECRET]: "v", normal: SECRET }) as any;
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(Object.values(out)).toContain("v");
  });

  test("overlong key dropped whole, no fragment", () => {
    const out = redactHookValue({ [SECRET + "x".repeat(2_000)]: 1 }) as any;
    const text = JSON.stringify(out);
    expect(text).not.toContain("sk-ant-");
    expect(text).toContain("[truncated key:");
  });

  test("__proto__ key stays an own property, no prototype pollution", () => {
    const payload = JSON.parse('{"__proto__":{"polluted":true},"a":1}');
    const out = redactHookValue(payload) as any;
    expect(Object.prototype.hasOwnProperty.call(out, "__proto__")).toBe(true);
    expect(({} as any).polluted).toBeUndefined();
    expect(JSON.stringify(out)).toContain("__proto__");
  });

  test("counted variant reports redactions/truncation honestly", () => {
    const clean = redactHookValueCounted({ a: "ls" });
    expect(clean.redactions).toBe(0);
    expect(clean.truncated).toBe(false);
    const dirty = redactHookValueCounted({ [SECRET]: SECRET });
    expect(dirty.redactions).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(dirty.value)).not.toContain(SECRET);
    const cyc: Record<string, unknown> = {}; cyc.self = cyc;
    expect(redactHookValueCounted(cyc).truncated).toBe(true);
  });
});
