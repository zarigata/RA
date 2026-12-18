// Pooled MCP connections (ROADMAP MCP resilience residual): one shared
// started client per server+config fingerprint, reused across calls.
// Fake clients via factory injection + the real stdio fixture; no paid lanes,
// no real-looking secrets (placeholder values only, asserted absent from
// fingerprints/keys/names).
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  McpConnectionPool, callMcpPooled, closeMcpPool, mcpConfigFingerprint, mcpPool,
  type McpClientFactory, type McpPooledClient, type McpServerEntry,
} from "../src/mcp.ts";
import { getMcpRuntime } from "../src/agent.ts";

const STDIO = join(import.meta.dir, "fixtures/mcp-server.ts");
const CTX = { cwd: process.cwd() };

interface Fake extends McpPooledClient {
  starts: number; calls: string[]; closes: number;
  onCall?: (tool: string, args: Record<string, unknown>) => Promise<string>;
  onStart?: () => Promise<void>;
}
function fakeFactory(made: Fake[]): McpClientFactory {
  return () => {
    const fake: Fake = {
      starts: 0, calls: [], closes: 0,
      async start() { fake.starts++; await fake.onStart?.(); },
      async callTool(tool, args) {
        fake.calls.push(tool);
        if (fake.onCall) return fake.onCall(tool, args);
        return `${tool}:${String(args.text ?? "")}`;
      },
      async close() { fake.closes++; },
    };
    made.push(fake);
    return fake;
  };
}
const http = (headers?: Record<string, string>): McpServerEntry =>
  ({ url: "http://127.0.0.1:9/mcp", headers });

describe("MCP connection pool", () => {
  test("reuses one started client across N calls, incl. concurrent first calls", async () => {
    const made: Fake[] = [];
    const pool = new McpConnectionPool(fakeFactory(made));
    const out = await Promise.all([
      pool.call("s", http(), "echo", { text: "a" }, CTX),
      pool.call("s", http(), "echo", { text: "b" }, CTX),
      pool.call("s", http(), "echo", { text: "c" }, CTX),
    ]);
    expect(out).toEqual(["echo:a", "echo:b", "echo:c"]);
    expect(await pool.call("s", http(), "echo", { text: "d" }, CTX)).toBe("echo:d");
    expect(made.length).toBe(1);
    expect(made[0]!.starts).toBe(1);
    expect(made[0]!.calls.length).toBe(4);
    expect(made[0]!.closes).toBe(0);
    await pool.closeAll();
  });

  test("config change evicts+closes stale client; key order does not; fingerprint is hash-only", async () => {
    const made: Fake[] = [];
    const pool = new McpConnectionPool(fakeFactory(made));
    await pool.call("s", http({ "X-Test": "placeholder-one", "X-Other": "x" }), "echo", {}, CTX);
    // Same config, different key order: same fingerprint, reused.
    await pool.call("s", http({ "X-Other": "x", "X-Test": "placeholder-one" }), "echo", {}, CTX);
    expect(made.length).toBe(1);
    // Changed header value: never serve the stale-config client.
    await pool.call("s", http({ "X-Test": "placeholder-two", "X-Other": "x" }), "echo", {}, CTX);
    expect(made.length).toBe(2);
    expect(made[0]!.closes).toBe(1);
    expect(made[1]!.starts).toBe(1);
    const fp = mcpConfigFingerprint(http({ Authorization: "Bearer placeholder-secret" }), CTX);
    expect(fp).toMatch(/^[0-9a-f]{64}$/);
    expect(fp).not.toContain("placeholder");
    expect(pool.names()).toEqual(["s"]);
    await pool.closeAll();
  });

  test("rotated tokenEnvVar value changes the fingerprint (hashed, never printed)", () => {
    const cfg: McpServerEntry = { url: "http://127.0.0.1:9/mcp", oauth: { clientId: "c", tokenEnvVar: "RA_TEST_MCP_POOL_TOKEN" } };
    const old = process.env.RA_TEST_MCP_POOL_TOKEN;
    try {
      process.env.RA_TEST_MCP_POOL_TOKEN = "placeholder-a";
      const a = mcpConfigFingerprint(cfg, CTX);
      process.env.RA_TEST_MCP_POOL_TOKEN = "placeholder-b";
      const b = mcpConfigFingerprint(cfg, CTX);
      expect(a).not.toBe(b);
      expect(a + b).not.toContain("placeholder");
    } finally {
      if (old === undefined) delete process.env.RA_TEST_MCP_POOL_TOKEN;
      else process.env.RA_TEST_MCP_POOL_TOKEN = old;
    }
  });

  test("dead client evicted; failing call executed exactly once (no silent retry); next call reconnects", async () => {
    const made: Fake[] = [];
    const pool = new McpConnectionPool(fakeFactory(made));
    const first = pool.call("s", http(), "echo", { text: "x" }, CTX);
    // Arm failure on the first client before its callTool runs.
    made[0]!.onCall = async () => { throw new Error("MCP server exited"); };
    await expect(first).rejects.toThrow("MCP server exited");
    expect(made[0]!.calls.length).toBe(1); // never re-executed
    expect(made[0]!.closes).toBe(1); // evicted+closed
    expect(pool.size).toBe(0);
    expect(await pool.call("s", http(), "echo", { text: "y" }, CTX)).toBe("echo:y");
    expect(made.length).toBe(2);
    expect(made[1]!.starts).toBe(1);
    await pool.closeAll();
  });

  test("start failure evicts; next call reconnects; failed call never reached callTool", async () => {
    const made: Fake[] = [];
    const pool = new McpConnectionPool((cfg, ctx) => {
      const client = fakeFactory(made)(cfg, ctx) as Fake;
      if (made.length === 1) client.onStart = async () => { throw new Error("spawn failed"); };
      return client;
    });
    await expect(pool.call("s", http(), "echo", {}, CTX)).rejects.toThrow("spawn failed");
    expect(made[0]!.calls.length).toBe(0);
    expect(await pool.call("s", http(), "echo", { text: "ok" }, CTX)).toBe("echo:ok");
    expect(made.length).toBe(2);
    await pool.closeAll();
  });

  test("JSON-RPC tools/call error response does not evict (connection alive)", async () => {
    const made: Fake[] = [];
    const pool = new McpConnectionPool(fakeFactory(made));
    await pool.call("s", http(), "echo", {}, CTX);
    made[0]!.onCall = async () => { throw new Error("MCP tools/call error: bad args"); };
    await expect(pool.call("s", http(), "echo", {}, CTX)).rejects.toThrow("bad args");
    made[0]!.onCall = undefined;
    expect(await pool.call("s", http(), "echo", { text: "z" }, CTX)).toBe("echo:z");
    expect(made.length).toBe(1);
    expect(made[0]!.closes).toBe(0);
    await pool.closeAll();
  });

  test("one run's abort rejects only that caller and never poisons the pooled client", async () => {
    const made: Fake[] = [];
    const pool = new McpConnectionPool(fakeFactory(made));
    await pool.call("s", http(), "echo", {}, CTX);
    let release!: (v: string) => void;
    made[0]!.onCall = () => new Promise<string>((r) => { release = r; });
    const ac = new AbortController();
    const pending = pool.call("s", http(), "echo", {}, { ...CTX, signal: ac.signal });
    await new Promise((r) => setTimeout(r, 10));
    ac.abort(new Error("run interrupted"));
    await expect(pending).rejects.toThrow("run interrupted");
    release("echo:late"); // underlying call completes server-side, not re-run
    await new Promise((r) => setTimeout(r, 10));
    made[0]!.onCall = undefined;
    expect(await pool.call("s", http(), "echo", { text: "after" }, CTX)).toBe("echo:after");
    expect(made.length).toBe(1);
    expect(made[0]!.starts).toBe(1);
    expect(made[0]!.closes).toBe(0);
    // Pre-aborted signal: rejected before touching the pool.
    const ac2 = new AbortController(); ac2.abort(new Error("already gone"));
    await expect(pool.call("s", http(), "echo", {}, { ...CTX, signal: ac2.signal })).rejects.toThrow("already gone");
    expect(made[0]!.calls.length).toBe(3);
    await pool.closeAll();
  });

  test("pool cap evicts LRU idle; refuses by name when all entries busy", async () => {
    const made: Fake[] = [];
    const pool = new McpConnectionPool(fakeFactory(made), 2);
    await pool.call("a", http(), "echo", {}, CTX);
    await pool.call("b", http(), "echo", {}, CTX);
    await pool.call("a", http(), "echo", {}, CTX); // a now most-recent
    await pool.call("c", http(), "echo", {}, CTX); // evicts b (LRU idle)
    expect(pool.names().sort()).toEqual(["a", "c"]);
    expect(made[1]!.closes).toBe(1);
    // All busy: refuse the new server by name instead of spawning unbounded.
    const releases: Array<(v: string) => void> = [];
    const hang = () => new Promise<string>((r) => { releases.push(r); });
    made[0]!.onCall = hang; made[2]!.onCall = hang;
    const p1 = pool.call("a", http(), "echo", {}, CTX);
    const p2 = pool.call("c", http(), "echo", {}, CTX);
    await new Promise((r) => setTimeout(r, 10));
    await expect(pool.call("d", http(), "echo", {}, CTX)).rejects.toThrow(/MCP pool full.*'d' refused/);
    for (const r of releases) r("echo:done");
    await Promise.allSettled([p1, p2]);
    await pool.closeAll();
    expect(pool.size).toBe(0);
  });

  test("close/reset closes pooled clients; next call starts fresh", async () => {
    const made: Fake[] = [];
    const pool = new McpConnectionPool(fakeFactory(made));
    await pool.call("s", http(), "echo", {}, CTX);
    await pool.closeAll();
    expect(made[0]!.closes).toBe(1);
    expect(pool.size).toBe(0);
    expect(await pool.call("s", http(), "echo", { text: "new" }, CTX)).toBe("echo:new");
    expect(made.length).toBe(2);
    await pool.closeAll();
  });

  test("real stdio fixture through the process-wide pool: two calls, one entry", async () => {
    await closeMcpPool();
    try {
      const cfg: McpServerEntry = { command: "bun", args: [STDIO] };
      expect(await callMcpPooled("fixture", cfg, "echo", { text: "one" }, CTX)).toContain("echo: one");
      expect(await callMcpPooled("fixture", cfg, "echo", { text: "two" }, CTX)).toContain("echo: two");
      expect(mcpPool.names()).toEqual(["fixture"]);
    } finally {
      await closeMcpPool();
    }
    expect(mcpPool.size).toBe(0);
  });

  test("agent runtime: allow/deny still enforced per call on the pooled path", async () => {
    await closeMcpPool();
    try {
      const config = {
        mcp: { fixture: { command: "bun", args: [STDIO], tools: { deny: ["secret-tool"] } } },
      } as never;
      const runtime = await getMcpRuntime(config, CTX);
      expect(runtime.tools.map((t) => t.name)).toContain("echo");
      expect(await runtime.call("fixture.echo", { text: "hi" })).toContain("echo: hi");
      expect(await runtime.call("fixture.echo", { text: "again" })).toContain("echo: again");
      await expect(runtime.call("fixture.secret-tool", {})).rejects.toThrow(/not permitted by the server's tool allowlist/);
      await expect(runtime.call("nope.echo", {})).rejects.toThrow(/unknown MCP server/);
      expect(mcpPool.names()).toEqual(["fixture"]); // one pooled connection served both calls
    } finally {
      await closeMcpPool();
    }
  });
});
