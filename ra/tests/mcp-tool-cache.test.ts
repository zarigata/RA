// Saved MCP tool lists (ROADMAP MCP resilience residual): sessions start
// from the persisted list without waiting on slow/dead servers,
// reconnect-on-call refreshes it, gone servers drop by name, corrupt /
// stale / config-changed caches are named and never crash session start.
// Fake servers + temp cache files only; placeholder secrets only, asserted
// absent from the cache file. No paid lanes.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  flushMcpToolCacheRefreshes, loadMcpTools, mcpConfigFingerprint,
  McpConnectionPool, readMcpToolCache, refreshMcpToolsOnCall,
  sanitizeMcpTools, saveMcpToolCacheEntry,
  type McpClientFactory, type McpLoadDiagnostic, type McpPooledClient,
  type McpServerEntry,
} from "../src/mcp.ts";
import { getMcpRuntime } from "../src/agent.ts";

const STDIO = join(import.meta.dir, "fixtures/mcp-server.ts");
const CTX = { cwd: process.cwd() };
const NOW = 1_800_000_000_000;

let dir = "";
let cachePath = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ra-mcp-cache-"));
  cachePath = join(dir, "mcp-tool-cache.json");
});
afterEach(async () => {
  await flushMcpToolCacheRefreshes();
  rmSync(dir, { recursive: true, force: true });
});

const deadCfg: McpServerEntry = { command: "bun", args: ["-e", "process.exit(3)"] };
const seed = (server: string, cfg: McpServerEntry, tools = [{ name: "echo", description: "Echo text" }], savedAt = NOW) =>
  saveMcpToolCacheEntry(cachePath, server, mcpConfigFingerprint(cfg, CTX), tools, { name: "fake", version: "1.0.0" }, savedAt);

describe("saved MCP tool lists", () => {
  test("cache hit: dead server's saved list serves session start immediately; refresh failure named, cached kept", async () => {
    seed("dead", deadCfg);
    const diags: McpLoadDiagnostic[] = [];
    const t0 = Date.now();
    const tools = await loadMcpTools({ dead: deadCfg }, CTX,
      { cachePath, now: NOW + 1000, budgetMs: 4000, onDiagnostic: (d) => diags.push(d) });
    expect(Date.now() - t0).toBeLessThan(1500); // did not wait on the dead server
    expect(tools.map((t) => `${t.server}.${t.name}`)).toEqual(["dead.echo"]);
    expect(diags.find((d) => d.status === "cached")?.detail).toMatch(/'dead' tools from saved list.*not waiting/);
    await flushMcpToolCacheRefreshes();
    expect(diags.some((d) => /'dead': saved-list refresh failed/.test(d.detail))).toBe(true);
    // Cache entry survives the failed refresh for the next session.
    expect(readMcpToolCache(cachePath).dead?.tools.map((t) => t.name)).toEqual(["echo"]);
  }, 15000);

  test("live load saves the list; no config/secrets/tokens in the cache file", async () => {
    process.env.RA_TEST_MCP_TOKEN = "placeholder-token-value-123";
    try {
      const cfg: McpServerEntry = {
        command: "bun", args: [STDIO],
        env: { MCP_SECRET: "placeholder-env-secret-456" },
      } as McpServerEntry;
      const tools = await loadMcpTools({ good: cfg }, CTX, { cachePath, now: NOW });
      expect(tools.map((t) => t.name)).toEqual(["echo"]);
      const raw = readFileSync(cachePath, "utf8");
      expect(raw).not.toContain("placeholder-env-secret-456");
      expect(raw).not.toContain("placeholder-token-value-123");
      expect(raw).not.toContain(STDIO); // no raw config at all, fingerprint only
      const entry = readMcpToolCache(cachePath).good!;
      expect(entry.fingerprint).toBe(mcpConfigFingerprint(cfg, CTX));
      expect(entry.tools.map((t) => t.name)).toEqual(["echo"]);
      expect(entry.serverInfo?.version).toBe("1.0.0");
    } finally { delete process.env.RA_TEST_MCP_TOKEN; }
  }, 15000);

  test("secret shapes in server-supplied descriptions/schemas are scrubbed before persisting", () => {
    saveMcpToolCacheEntry(cachePath, "s", "a".repeat(64), [{
      name: "leaky",
      description: "use Bearer placeholderbearer123 or api_key=placeholderkey456",
      inputSchema: { type: "object", properties: { auth: { default: "sk-placeholder123456" } } },
    }], undefined, NOW);
    const raw = readFileSync(cachePath, "utf8");
    expect(raw).not.toContain("placeholderbearer123");
    expect(raw).not.toContain("placeholderkey456");
    expect(raw).not.toContain("sk-placeholder123456");
    expect(raw).toContain("[redacted]");
  });

  test("config change invalidates the saved list by name and live-loads", async () => {
    const cfg: McpServerEntry = { command: "bun", args: [STDIO] };
    seed("good", { command: "bun", args: [STDIO, "--old-flag"] }, [{ name: "stale-tool" }]);
    const diags: McpLoadDiagnostic[] = [];
    const tools = await loadMcpTools({ good: cfg }, CTX,
      { cachePath, now: NOW + 1000, onDiagnostic: (d) => diags.push(d) });
    expect(tools.map((t) => t.name)).toEqual(["echo"]); // not the stale saved tool
    expect(diags.find((d) => d.status === "cache-stale")?.detail)
      .toMatch(/'good': saved tool list invalidated \(config changed\)/);
    expect(readMcpToolCache(cachePath).good?.fingerprint).toBe(mcpConfigFingerprint(cfg, CTX));
  }, 15000);

  test("stale saved list is named and live-loaded, never served", async () => {
    const cfg: McpServerEntry = { command: "bun", args: [STDIO] };
    seed("good", cfg, [{ name: "ancient-tool" }], NOW - 8 * 24 * 60 * 60 * 1000);
    const diags: McpLoadDiagnostic[] = [];
    const tools = await loadMcpTools({ good: cfg }, CTX,
      { cachePath, now: NOW, onDiagnostic: (d) => diags.push(d) });
    expect(tools.map((t) => t.name)).toEqual(["echo"]);
    expect(diags.find((d) => d.status === "cache-stale")?.detail).toMatch(/'good': saved tool list stale/);
  }, 15000);

  test("corrupt cache handled by name, session start survives, file self-heals", async () => {
    for (const garbage of ["{not json", JSON.stringify({ version: 99, servers: {} }),
      JSON.stringify({ version: 1, servers: { good: { fingerprint: "nope", savedAt: "x", tools: [] } } })]) {
      writeFileSync(cachePath, garbage);
      const diags: McpLoadDiagnostic[] = [];
      const cfg: McpServerEntry = { command: "bun", args: [STDIO] };
      const tools = await loadMcpTools({ good: cfg }, CTX,
        { cachePath, now: NOW, onDiagnostic: (d) => diags.push(d) });
      expect(tools.map((t) => t.name)).toEqual(["echo"]);
      expect(diags.some((d) => d.status === "cache-corrupt" && /corrupt/.test(d.detail))).toBe(true);
      expect(readMcpToolCache(cachePath).good?.tools.map((t) => t.name)).toEqual(["echo"]);
    }
  }, 15000);

  test("gone servers dropped from the cache by name; configured ones kept", async () => {
    const cfg: McpServerEntry = { command: "bun", args: [STDIO] };
    seed("good", cfg);
    seed("ghost", deadCfg, [{ name: "haunt" }]);
    const diags: McpLoadDiagnostic[] = [];
    const tools = await loadMcpTools({ good: cfg }, CTX,
      { cachePath, now: NOW + 1000, refreshCached: false, onDiagnostic: (d) => diags.push(d) });
    expect(tools.map((t) => `${t.server}.${t.name}`)).toEqual(["good.echo"]);
    expect(diags.find((d) => d.server === "ghost")?.detail)
      .toMatch(/'ghost' dropped from saved tool cache: no longer configured/);
    expect(Object.keys(readMcpToolCache(cachePath))).toEqual(["good"]);
  }, 15000);

  test("hostile huge/tampered saved list: capped, deduped, deny filter re-applied on read", async () => {
    const cfg = { command: "bun", args: [STDIO], tools: { deny: ["echo"] } } as unknown as McpServerEntry;
    const huge = Array.from({ length: 600 }, (_, i) => ({ name: `t${i}` }));
    saveMcpToolCacheEntry(cachePath, "big", mcpConfigFingerprint(cfg, CTX),
      [{ name: "echo" }, { name: "echo" }, ...huge], undefined, NOW);
    expect(readMcpToolCache(cachePath).big!.tools.length).toBe(512);
    const tools = await loadMcpTools({ big: cfg }, CTX,
      { cachePath, now: NOW + 1000, refreshCached: false });
    expect(tools.length).toBeLessThanOrEqual(512);
    expect(tools.some((t) => t.name === "echo")).toBe(false); // denied never resurrects
    expect(sanitizeMcpTools([{ name: "" }, { name: 7 }, null, { name: "ok" }]).map((t) => t.name)).toEqual(["ok"]);
    expect(sanitizeMcpTools("nope")).toEqual([]);
  }, 15000);

  test("reconnect-on-call refreshes the saved list (pool), throttled, failure named not thrown", async () => {
    let lists = 0;
    const fake: McpPooledClient = {
      async start() {},
      async listTools() { lists++; return [{ name: "fresh-tool" }]; },
      async callTool() { return "ok"; },
      async close() {},
      serverInfo: { version: "2.0.0" },
    };
    const factory: McpClientFactory = () => fake;
    const pool = new McpConnectionPool(factory);
    const cfg: McpServerEntry = { url: "http://127.0.0.1:9/mcp" };
    seed("svc", cfg, [{ name: "old-tool" }]);
    const diags: McpLoadDiagnostic[] = [];
    const fresh = await pool.refreshTools("svc", cfg, CTX, cachePath, (d) => diags.push(d));
    expect(fresh?.map((t) => t.name)).toEqual(["fresh-tool"]);
    expect(readMcpToolCache(cachePath).svc?.tools.map((t) => t.name)).toEqual(["fresh-tool"]);
    expect(diags[0]?.detail).toMatch(/'svc' saved tool list refreshed on call/);
    await pool.closeAll();

    // Throttle: second on-call refresh inside the window does not re-list.
    const cfg2: McpServerEntry = { url: "http://127.0.0.1:9/other" };
    expect(await refreshMcpToolsOnCall("svc2", cfg2, CTX, { cachePath, now: NOW })).toBeNull(); // dead: named null
    expect(await refreshMcpToolsOnCall("svc2", cfg2, CTX, { cachePath, now: NOW + 1000 })).toBeNull(); // throttled
    expect(lists).toBe(1);
  }, 15000);

  test("agent session start serves saved list for a dead server without connecting", async () => {
    const cfg: McpServerEntry = { command: "bun", args: ["-e", "process.exit(3)", "--cache-agent-test"] };
    seed("agentdead", cfg, [{ name: "cached-tool" }], Date.now());
    process.env.RA_MCP_TOOL_CACHE_PATH = cachePath;
    try {
      const runtime = await getMcpRuntime({ mcp: { agentdead: cfg } } as never, CTX);
      expect(runtime.tools.map((t) => `${t.server}.${t.name}`)).toEqual(["agentdead.cached-tool"]);
    } finally {
      delete process.env.RA_MCP_TOOL_CACHE_PATH;
      await flushMcpToolCacheRefreshes();
    }
  }, 15000);
});
