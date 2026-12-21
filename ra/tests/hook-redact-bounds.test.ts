// hook-redact-bounds.test.ts — W1-m residual: hook redactValue deep/cyclic
// payload. Pre-fix both copies (hooks/runner.ts, plugins/hook-shim.ts)
// recursed unbounded: cyclic/deep input threw RangeError out of the
// never-throws runHookCommand, a 2M-node payload sync-blocked the event
// loop ~13 s (hook timeout timer starved), and native cyclic payloads
// stalled the full hook timeout with a misleading "timed out" reason.
import { describe, expect, test, afterAll } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  redactHookValue,
  HOOK_PAYLOAD_MAX_DEPTH,
  HOOK_PAYLOAD_MAX_NODES,
  HOOK_PAYLOAD_MAX_STRING_CHARS,
  HOOK_PAYLOAD_MAX_TOTAL_CHARS,
} from "../src/redact-value.ts";
import { runHookCommand, type RegisteredHook } from "../src/plugins/hook-shim.ts";
import { runHook } from "../src/hooks/runner.ts";
import type { HookDef, HookPayload } from "../src/hooks/types.ts";

const SECRET = "sk-ant-" + "A".repeat(24);
const tmpDirs: string[] = [];
afterAll(() => { for (const d of tmpDirs) rmSync(d, { recursive: true, force: true }); });

describe("redactHookValue bounds", () => {
  test("cyclic object/array terminate with named circular marker, secrets still redacted", () => {
    const cyc: Record<string, unknown> = { tool: "bash", note: `key ${SECRET}` };
    cyc.self = cyc;
    const arr: unknown[] = [1, SECRET];
    arr.push(arr);
    const out = redactHookValue({ cyc, arr }) as any;
    expect(out.cyc.self).toBe("[circular]");
    expect(out.cyc.note).not.toContain(SECRET);
    expect(out.arr[2]).toBe("[circular]");
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });

  test("shared (DAG) reference is not mislabelled circular", () => {
    const shared = { v: "x" };
    const out = redactHookValue({ a: shared, b: shared }) as any;
    expect(out).toEqual({ a: { v: "x" }, b: { v: "x" } });
  });

  test("deep nesting truncates at depth cap instead of overflowing", () => {
    let deep: unknown = "leaf";
    for (let i = 0; i < 200_000; i++) deep = { a: deep };
    const out = redactHookValue(deep) as any;
    let node = out;
    let depth = 0;
    while (node && typeof node === "object") { node = node.a; depth++; }
    expect(depth).toBeLessThanOrEqual(HOOK_PAYLOAD_MAX_DEPTH + 1);
    expect(String(node)).toContain("truncated");
    expect(() => JSON.stringify(out)).not.toThrow();
  });

  test("wide payload stops at node budget, marker named, fast", () => {
    const wide = { arr: Array.from({ length: 2_000_000 }, (_, i) => `item-${i}`) };
    const t0 = Date.now();
    const out = redactHookValue(wide) as any;
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(out.arr.length).toBeLessThanOrEqual(HOOK_PAYLOAD_MAX_NODES + 1);
    expect(JSON.stringify(out)).toContain("truncated");
  });

  test("exponential DAG sharing is bounded by node budget", () => {
    let dag: unknown = { v: "x" };
    for (let i = 0; i < 40; i++) dag = { l: dag, r: dag };
    const t0 = Date.now();
    const out = redactHookValue(dag);
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(JSON.stringify(out).length).toBeLessThan(2_000_000);
  });

  test("overlong string dropped whole (no partial secret fragment), length named", () => {
    const big = "x".repeat(HOOK_PAYLOAD_MAX_STRING_CHARS) + SECRET;
    const out = redactHookValue({ big }) as any;
    expect(out.big).toContain("truncated");
    expect(out.big).toContain(String(big.length));
    expect(out.big).not.toContain(SECRET.slice(0, 16));
  });

  test("total char budget bounds cumulative strings", () => {
    const chunk = "y".repeat(60_000);
    const out = redactHookValue({ a: chunk, b: chunk, c: chunk, d: chunk, e: chunk, f: chunk }) as any;
    const total = Object.values(out).reduce((n: number, v) => n + String(v).length, 0);
    expect(total).toBeLessThanOrEqual(HOOK_PAYLOAD_MAX_TOTAL_CHARS + 200);
    expect(JSON.stringify(out)).toContain("truncated");
  });

  test("bigint/function/symbol/throwing getter cannot break serialization", () => {
    const hostile: Record<string, unknown> = { n: 10n, f: () => 1, s: Symbol("s") };
    Object.defineProperty(hostile, "boom", { enumerable: true, get() { throw new Error("getter"); } });
    const out = redactHookValue(hostile) as any;
    expect(() => JSON.stringify(out)).not.toThrow();
    expect(out.n).toBe("10");
    expect(String(out.boom)).toContain("unreadable");
  });

  test("unbounded key length cannot defeat the char budget", () => {
    const out = redactHookValue({ ["k".repeat(100_000)]: "v" }) as any;
    expect(JSON.stringify(out).length).toBeLessThan(2_000);
    expect(JSON.stringify(out)).toContain("truncated key");
  });

  test("ordinary payload passes through unchanged apart from redaction", () => {
    const input = { tool: "bash", args: ["ls", SECRET], nested: { n: 3, ok: true, nil: null } };
    const out = redactHookValue(input) as any;
    expect(out.tool).toBe("bash");
    expect(out.args[0]).toBe("ls");
    expect(out.args[1]).not.toContain(SECRET);
    expect(out.nested).toEqual({ n: 3, ok: true, nil: null });
  });
});

describe("hook entry points never throw / stall on hostile payloads", () => {
  const shimHook: RegisteredHook = {
    id: "test:hook", raHook: "tool.execute.before", event: "PreToolUse",
    handler: { type: "command", command: "cat >/dev/null; echo ok" },
  };

  test("imported-hook cyclic input returns a decision (was RangeError)", async () => {
    const cyc: Record<string, unknown> = { tool: "bash" };
    cyc.self = cyc;
    const r = await runHookCommand(shimHook, cyc, tmpdir(), 5_000);
    expect(r.decision.action).toBe("allow");
    expect(r.timedOut).toBeFalsy();
  });

  test("native hook cyclic payload reaches hook promptly, not full-timeout stall", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-hook-redact-"));
    tmpDirs.push(dir);
    const script = join(dir, "echo.ts");
    writeFileSync(script, `const t = await new Response(Bun.stdin.stream()).text(); console.log(JSON.stringify({decision:"block",reason:t.includes("[circular]")?"saw-circular":"no-marker"}));`);
    const def: HookDef = { name: "h", source: "test", event: "PreToolUse", blocking: true, timeoutMs: 5_000, command: ["bun", script] };
    const payload = { event: "PreToolUse", sessionId: "s", cwd: dir, timestamp: "t" } as unknown as Record<string, unknown>;
    payload.self = payload;
    const t0 = Date.now();
    const r = await runHook(def, payload as unknown as HookPayload, dir);
    expect(Date.now() - t0).toBeLessThan(4_000);
    expect(r.firing.action).toBe("block");
    expect(r.firing.reason).toBe("saw-circular");
  });
});
