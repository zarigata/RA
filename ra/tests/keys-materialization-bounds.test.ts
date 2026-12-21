// W1-m residual: Object.keys materialisation before node/byte budget
// in redact-value + mcp-tasks args measure. Pre-fix Object.keys fired
// the Proxy descriptor trap for every key (200,000 measured) before
// the 10,000-node budget could break; mcp-tasks droppable/inherited
// keys added no bytes, so millions scanned with no abort at all.
// Mocked pool only, no network.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOOK_PAYLOAD_MAX_NODES, redactHookValueCounted } from "../src/redact-value.ts";
import { McpConnectionPool, type McpClientFactory, type McpServerEntry } from "../src/mcp.ts";
import {
  MCP_TASK_ARGS_MAX_KEYS_SCANNED, McpTaskError, startMcpTask,
} from "../src/mcp-tasks.ts";

const CTX = { cwd: process.cwd() };
const http = (): McpServerEntry => ({ url: "http://127.0.0.1:9/mcp" });
const tmpDirs: string[] = [];
afterAll(() => { for (const d of tmpDirs) rmSync(d, { recursive: true, force: true }); });
let seq = 0;
async function attempt(args: unknown) {
  const calls: unknown[] = [];
  const factory: McpClientFactory = () => ({
    async start() {},
    async callTool() { return "ok"; },
    async requestMethod(method: string, params?: Record<string, unknown>) {
      calls.push(params);
      if (method === "tasks/create")
        return { task: { taskId: `task-${++seq}`, status: "working", ttl: 3_600_000 } };
      throw new Error(`MCP ${method} error: method not found`);
    },
    async close() {},
  });
  const pool = new McpConnectionPool(factory);
  const dir = mkdtempSync(join(tmpdir(), "ra-keys-"));
  tmpDirs.push(dir);
  try {
    const ticket = await startMcpTask("s", http(), "render", args as never, undefined,
      { pool, storePath: join(dir, "tasks.json"), context: CTX });
    return { ticket, calls, error: null as Error | null };
  } catch (error) {
    return { ticket: null, calls, error: error as Error };
  } finally {
    await pool.closeAll();
  }
}

describe("redact-value keys materialisation (W1-m)", () => {
  test("proxy descriptor trap bounded by node budget, not key count", () => {
    let desc = 0, gets = 0;
    const p = new Proxy({}, {
      ownKeys: () => Array.from({ length: 200_000 }, (_, i) => "k" + i),
      getOwnPropertyDescriptor: () => { desc++; return { enumerable: true, configurable: true }; },
      get: () => { gets++; return 1; },
    });
    const r = redactHookValueCounted(p);
    expect(r.truncated).toBe(true);
    expect(gets).toBeLessThanOrEqual(HOOK_PAYLOAD_MAX_NODES);
    // for-in descriptor + hasOwn descriptor per scanned key, capped.
    expect(desc).toBeLessThanOrEqual(2 * (HOOK_PAYLOAD_MAX_NODES + 1));
  });

  test("wide inherited enumerable chain truncates by name, own kept", () => {
    const proto: Record<string, unknown> = {};
    for (let i = 0; i < 50_000; i++) proto["p" + i] = 1;
    const child = Object.create(proto) as Record<string, unknown>;
    child.a = "kept";
    const r = redactHookValueCounted(child);
    expect(r.truncated).toBe(true);
    expect((r.value as Record<string, unknown>).a).toBe("kept");
    expect((r.value as Record<string, unknown>)["[truncated]"]).toBe("[truncated: node budget]");
  });

  test("normal object unchanged: own enumerable only, order, __proto__", () => {
    const child = Object.create({ inh: 1 }) as Record<string, unknown>;
    child.b = 2; child.a = "x";
    Object.defineProperty(child, "hidden", { value: 3, enumerable: false });
    Object.defineProperty(child, "__proto__",
      { value: { polluted: false }, enumerable: true, configurable: true, writable: true });
    const r = redactHookValueCounted(child);
    expect(r.truncated).toBe(false);
    expect(Object.keys(r.value as object)).toEqual(["b", "a", "__proto__"]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test("throwing ownKeys proxy is unreadable, never throws", () => {
    const p = new Proxy({}, { ownKeys: () => { throw new Error("sk-secret"); } });
    const r = redactHookValueCounted(p);
    expect(r.value).toBe("[unreadable]" as never);
    expect(r.truncated).toBe(true);
  });
});

describe("mcp-tasks keys materialisation (W1-m)", () => {
  test("droppable-only bulk past scanned cap refuses by name, pool untouched", async () => {
    const args: Record<string, unknown> = {};
    for (let i = 0; i < MCP_TASK_ARGS_MAX_KEYS_SCANNED + 50_000; i++) args["k" + i] = undefined;
    const { error, calls } = await attempt(args);
    expect(error).toBeInstanceOf(McpTaskError);
    expect(error!.message).toMatch(/refused by name: arguments have more than 65536 keys to scan/);
    expect(calls.length).toBe(0);
  });

  test("wide inherited chain counts toward scanned cap", async () => {
    const proto: Record<string, unknown> = {};
    for (let i = 0; i < MCP_TASK_ARGS_MAX_KEYS_SCANNED + 10_000; i++) proto["p" + i] = 1;
    const child = Object.create(proto) as Record<string, unknown>;
    child.a = 1;
    const { error, calls } = await attempt(child);
    expect(error).toBeInstanceOf(McpTaskError);
    expect(error!.message).toMatch(/keys to scan/);
    expect(calls.length).toBe(0);
  });

  test("proxy descriptor trap bounded, byte cap still refuses", async () => {
    let desc = 0;
    const p = new Proxy({}, {
      ownKeys: () => Array.from({ length: 200_000 }, (_, i) => "k" + i),
      getOwnPropertyDescriptor: () => { desc++; return { enumerable: true, configurable: true }; },
      get: () => 1,
    });
    const { error, calls } = await attempt(p);
    expect(error).toBeInstanceOf(McpTaskError);
    expect(calls.length).toBe(0);
    expect(desc).toBeLessThan(50_000);
  });

  test("normal args unchanged: droppables + inherited ignored, accepted", async () => {
    const child = Object.create({ inh: "no" }) as Record<string, unknown>;
    child.a = 1; child.drop = undefined; child.fn = () => 1; child.sym = Symbol("s");
    const { ticket, calls, error } = await attempt(child);
    expect(error).toBeNull();
    expect(ticket).not.toBeNull();
    expect(calls.length).toBe(1);
  });
});
