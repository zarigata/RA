// MCP resilience + supply-chain guard (ROADMAP 2026-12-06/08/09):
// dead/slow/auth-walled suite — session starts in budget, servers drop by
// name, SSRF corpus blocked by name, stale version named at startup.
// Fake servers only (Bun.serve loopback + stdio fixture); no paid lanes.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  assertMcpHopAllowed, classifyMcpHost, compareMcpVersions, fetchMcpGuarded,
  loadMcpTools, mcpVersionWarning, type McpLoadDiagnostic,
} from "../src/mcp.ts";

const STDIO = join(import.meta.dir, "fixtures/mcp-server.ts");

function fakeHttp(handler: (req: Request, body: any) => Response | Promise<Response>) {
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      let body: any = {};
      try { body = await req.clone().json(); } catch { /* notify */ }
      return handler(req, body);
    },
  });
  return { url: `http://127.0.0.1:${server.port}/mcp`, stop: () => server.stop(true) };
}
const rpc = (id: number, result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
const initResult = (version: string) => ({ protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "fake", version } });

describe("SSRF host classification corpus", () => {
  test("private/loopback/metadata/encoded forms are private", () => {
    for (const u of [
      "http://127.0.0.1/", "http://127.1/", "http://2130706433/", "http://0x7f000001/",
      "http://0177.0.0.1/", "http://10.0.0.5/", "http://172.16.0.1/", "http://172.31.255.1/",
      "http://192.168.1.1/", "http://169.254.169.254/latest/meta-data/", "http://[::1]/",
      "http://[::ffff:127.0.0.1]/", "http://[fd00::1]/", "http://[fe80::1]/",
      "http://localhost:8080/", "http://foo.localhost/", "http://printer.local/",
      "http://svc.internal/", "http://0.0.0.0/", "http://100.64.0.1/",
    ]) expect(classifyMcpHost(u), u).toBe("private");
  });
  test("public hosts stay public; non-http(s) invalid", () => {
    for (const u of ["https://mcp.example.com/", "http://8.8.8.8/", "http://172.32.0.1/", "https://[2606:4700::1]/"])
      expect(classifyMcpHost(u), u).toBe("public");
    for (const u of ["file:///etc/passwd", "gopher://x/", "not a url", ""])
      expect(classifyMcpHost(u), u).toBe("invalid");
  });
  test("public->private hop refused by name; configured-private and public->public allowed", () => {
    expect(() => assertMcpHopAllowed("https://mcp.example.com/", "http://169.254.169.254/")).toThrow(/SSRF guard.*public->private/);
    expect(() => assertMcpHopAllowed("https://mcp.example.com/", "http://127.0.0.1:11434/")).toThrow(/SSRF guard/);
    expect(() => assertMcpHopAllowed("https://mcp.example.com/", "http://mcp.example.com/")).toThrow(/downgrade/);
    expect(() => assertMcpHopAllowed("http://127.0.0.1:9000/", "http://127.0.0.1:9001/")).not.toThrow();
    expect(() => assertMcpHopAllowed("https://a.example.com/", "https://b.example.com/")).not.toThrow();
  });
  test("guarded fetch: redirect into metadata blocked, 307 public followed, 302 POST refused", async () => {
    const mk = (loc: string, status: number) => async () => new Response(null, { status, headers: { location: loc } });
    await expect(fetchMcpGuarded("https://mcp.example.com/", { method: "POST" }, mk("http://169.254.169.254/", 307)))
      .rejects.toThrow(/SSRF guard/);
    await expect(fetchMcpGuarded("https://mcp.example.com/", { method: "POST" }, mk("https://other.example.com/", 302)))
      .rejects.toThrow(/refused 302/);
    let calls = 0;
    const ok = await fetchMcpGuarded("https://mcp.example.com/", { method: "POST", body: "{}" }, async (url) => {
      calls++;
      return calls === 1 ? new Response(null, { status: 307, headers: { location: "https://mcp2.example.com/x" } })
        : Response.json({ url });
    });
    expect(calls).toBe(2);
    expect(((await ok.json()) as any).url).toBe("https://mcp2.example.com/x");
  });
});

describe("version pin / staleness", () => {
  test("compare + warnings name server, versions; match/unpinned quiet", () => {
    expect(compareMcpVersions("2.7.0", "2.10.0")).toBe(-1);
    expect(compareMcpVersions("1.0.0", "1.0.0")).toBe(0);
    expect(mcpVersionWarning("fs", { minVersion: "2.7.0" }, { version: "2.6.1" })).toMatch(/'fs'.*2\.6\.1 is stale.*2\.7\.0/);
    expect(mcpVersionWarning("fs", { versionPin: "2.7.0" }, { version: "2.7.1" })).toMatch(/does not match pinned/);
    expect(mcpVersionWarning("fs", { versionPin: "2.7.0" }, {})).toMatch(/reported no version/);
    expect(mcpVersionWarning("fs", { minVersion: "2.7.0" }, { version: "2.7.0" })).toBeNull();
    expect(mcpVersionWarning("fs", {}, { version: "0.0.1" })).toBeNull();
  });
});

describe("budgeted parallel load: dead/slow/auth-walled drop by name", () => {
  test("slow + auth-walled + dead dropped by name inside budget; healthy tools load", async () => {
    const slow = fakeHttp(async (_req, body) => {
      await Bun.sleep(3000);
      return rpc(body.id ?? 0, initResult("1.0.0"));
    });
    const auth = fakeHttp(() => new Response("no", { status: 401 }));
    const diags: McpLoadDiagnostic[] = [];
    const t0 = Date.now();
    try {
      const tools = await loadMcpTools({
        slow: { url: slow.url },
        walled: { url: auth.url },
        dead: { command: "bun", args: ["-e", "process.exit(3)"] },
        good: { command: "bun", args: [STDIO] },
      }, { cwd: process.cwd() }, { budgetMs: 1200, onDiagnostic: (d) => diags.push(d) });
      const elapsed = Date.now() - t0;
      expect(elapsed).toBeLessThan(2500); // budget, not slow server's 3s / sequential 10s timeouts
      expect(tools.map((t) => `${t.server}.${t.name}`)).toEqual(["good.echo"]);
      const by = Object.fromEntries(diags.map((d) => [d.server, d]));
      expect(by.slow!.status).toBe("dropped");
      expect(by.slow!.detail).toMatch(/'slow' dropped.*startup budget/);
      const walled = diags.find((d) => d.server === "walled" && d.status === "auth-walled")!;
      expect(walled.detail).toMatch(/auth-required \(HTTP 401\).*sign-in required.*Next: run: ra mcp auth walled/);
      expect(diags.some((d) => d.server === "walled" && d.status === "auth-required")).toBe(true);
      expect(by.dead!.status).toBe("dropped");
      expect(by.good!.status).toBe("up");
      expect(by.good!.detail).toContain("v1.0.0");
    } finally { slow.stop(); auth.stop(); }
  }, 15000);

  test("stale server version named at startup; tools still load (warning, not drop)", async () => {
    const diags: McpLoadDiagnostic[] = [];
    const tools = await loadMcpTools(
      { old: { command: "bun", args: [STDIO], minVersion: "2.7.0" } },
      { cwd: process.cwd() }, { budgetMs: 5000, onDiagnostic: (d) => diags.push(d) },
    );
    expect(tools.length).toBe(1);
    expect(diags.find((d) => d.status === "stale-version")?.detail).toMatch(/'old' version 1\.0\.0 is stale \(minimum 2\.7\.0\)/);
  }, 15000);

  test("empty config loads nothing; hostile huge tool list capped by name", async () => {
    expect(await loadMcpTools({})).toEqual([]);
    const huge = fakeHttp((_req, body) => {
      if (body.method === "initialize") return rpc(body.id, initResult("9.9.9"));
      if (body.method === "tools/list")
        return rpc(body.id, { tools: Array.from({ length: 600 }, (_, i) => ({ name: `t${i}` })) });
      return new Response(null, { status: 202 });
    });
    const diags: McpLoadDiagnostic[] = [];
    try {
      const tools = await loadMcpTools({ huge: { url: huge.url } }, { cwd: process.cwd() },
        { budgetMs: 5000, onDiagnostic: (d) => diags.push(d) });
      expect(tools.length).toBe(512);
      expect(diags.some((d) => /tool list capped at 512 \(600 offered\)/.test(d.detail))).toBe(true);
    } finally { huge.stop(); }
  }, 15000);
});
