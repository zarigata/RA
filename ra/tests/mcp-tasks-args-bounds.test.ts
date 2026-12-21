// W1-m residual: startMcpTask args pre-flight bounds. The old
// Buffer.byteLength(JSON.stringify(args)) materialised the whole
// payload before the 64 KiB cap and let cyclic/BigInt/throwing
// getter/toJSON args escape as raw TypeError/Error (secret-bearing
// messages included) instead of refused-by-name. Mocked pool only.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpConnectionPool, type McpClientFactory, type McpServerEntry } from "../src/mcp.ts";
import { MCP_TASK_ARGS_MAX_BYTES, McpTaskError, startMcpTask } from "../src/mcp-tasks.ts";

const CTX = { cwd: process.cwd() };
const http = (): McpServerEntry => ({ url: "http://127.0.0.1:9/mcp" });
const tmpDirs: string[] = [];
afterAll(() => { for (const d of tmpDirs) rmSync(d, { recursive: true, force: true }); });
function tmpStore(): string {
  const dir = mkdtempSync(join(tmpdir(), "ra-mcp-args-"));
  tmpDirs.push(dir);
  return join(dir, "tasks.json");
}
let seq = 0;
function fakePool() {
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
  return { pool: new McpConnectionPool(factory), calls };
}
async function attempt(args: unknown) {
  const { pool, calls } = fakePool();
  try {
    const ticket = await startMcpTask("s", http(), "render", args as never, undefined,
      { pool, storePath: tmpStore(), context: CTX });
    return { ticket, calls, error: null as Error | null };
  } catch (error) {
    return { ticket: null, calls, error: error as Error };
  } finally {
    await pool.closeAll();
  }
}

describe("startMcpTask args bounds (W1-m)", () => {
  test("cyclic args refuse by name, pool never called", async () => {
    const args: Record<string, unknown> = {}; args.self = args;
    const { error, calls } = await attempt(args);
    expect(error).toBeInstanceOf(McpTaskError);
    expect(error!.message).toMatch(/refused by name: arguments are not JSON-serialisable \(cyclic/);
    expect(calls.length).toBe(0);
  });

  test("BigInt args refuse by name (nested and in array)", async () => {
    for (const args of [{ n: 10n }, { list: [1, 2n] }]) {
      const { error, calls } = await attempt(args);
      expect(error).toBeInstanceOf(McpTaskError);
      expect(error!.message).toMatch(/BigInt/);
      expect(calls.length).toBe(0);
    }
  });

  test("throwing getter / toJSON refuse by name without echoing the secret", async () => {
    const getter = Object.defineProperty({}, "x", {
      enumerable: true, get() { throw new Error("getter-secret-value"); },
    });
    const toJSON = { toJSON() { throw new Error("tojson-secret-value"); } };
    for (const args of [getter, { nested: toJSON }, toJSON]) {
      const { error, calls } = await attempt(args);
      expect(error).toBeInstanceOf(McpTaskError);
      expect(error!.message).toMatch(/not JSON-serialisable/);
      expect(error!.message).not.toContain("secret-value");
      expect(calls.length).toBe(0);
    }
  });

  test("over-cap args refuse by name; huge string not serialised first", async () => {
    const { error, calls } = await attempt({ blob: "z".repeat(50_000_000) });
    expect(error).toBeInstanceOf(McpTaskError);
    expect(error!.message).toMatch(/over the 64 KiB limit/);
    expect(calls.length).toBe(0);
  });

  test("exact boundary: == cap accepted, cap+1 refused (escapes + unicode counted)", async () => {
    // {"blob":"..."} overhead is 11 bytes; fill with a mix whose JSON
    // byte cost is known exactly: '"' costs 2, 'é' costs 2, 'z' costs 1.
    const overhead = Buffer.byteLength(JSON.stringify({ blob: "" }), "utf8");
    const fill = MCP_TASK_ARGS_MAX_BYTES - overhead;
    const exact = '"' + "é" + "z".repeat(fill - 4);
    expect(Buffer.byteLength(JSON.stringify({ blob: exact }), "utf8")).toBe(MCP_TASK_ARGS_MAX_BYTES);
    const ok = await attempt({ blob: exact });
    expect(ok.error).toBeNull();
    expect(ok.ticket).not.toBeNull();
    const over = await attempt({ blob: exact + "z" });
    expect(over.error).toBeInstanceOf(McpTaskError);
    expect(over.error!.message).toMatch(/64 KiB/);
    expect(over.calls.length).toBe(0);
  });

  test("deep nesting refuses by name even under the byte cap", async () => {
    let deep: Record<string, unknown> = {}; let cur = deep;
    for (let i = 0; i < 1000; i++) { cur.n = {}; cur = cur.n as Record<string, unknown>; }
    expect(Buffer.byteLength(JSON.stringify(deep), "utf8")).toBeLessThan(MCP_TASK_ARGS_MAX_BYTES);
    const { error, calls } = await attempt(deep);
    expect(error).toBeInstanceOf(McpTaskError);
    expect(error!.message).toMatch(/nest deeper than 256/);
    expect(calls.length).toBe(0);
  });

  test("legit shapes still accepted: DAG shared refs, Date toJSON, droppables, holes", async () => {
    const shared = { a: 1 };
    for (const args of [
      { x: shared, y: shared },
      { when: new Date(0) },
      { keep: 1, drop: undefined, fn: () => 1, sym: Symbol("s") },
      { list: [1, undefined, , "x", null, true, 1.5, -0, Number.NaN] },
      { width: 800, nested: { list: [{ a: "b" }] } },
      {},
    ]) {
      const { error, ticket } = await attempt(args);
      expect(error).toBeNull();
      expect(ticket).not.toBeNull();
    }
  });

  test("many small keys abort at cap without walking the whole object", async () => {
    const args: Record<string, number> = {};
    for (let i = 0; i < 200_000; i++) args[`k${i}`] = i;
    const { error, calls } = await attempt(args);
    expect(error).toBeInstanceOf(McpTaskError);
    expect(error!.message).toMatch(/64 KiB/);
    expect(calls.length).toBe(0);
  });
});
