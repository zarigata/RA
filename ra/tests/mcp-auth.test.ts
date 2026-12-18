// MCP 401 sign-in auto-start (ROADMAP MCP resilience, final residual):
// fake 401 servers only — challenge parsing, named auth-required state,
// exact next step, PKCE sign-in URL auto-start, cooldown vs 401 loops,
// recovery after auth succeeds, no secret leakage. No paid lanes.
import { describe, expect, test } from "bun:test";
import {
  clearMcpAuthRequiredState, flushMcpAuthAutoStarts, loadMcpTools,
  McpAuthError, McpConnectionPool, mcpAuthNextStep, mcpAuthRequiredState,
  parseMcpAuthChallenge, redactMcpUrl, startMcpSignIn,
  type McpLoadDiagnostic, type McpServerEntry,
} from "../src/mcp.ts";
import { formatMcpRows, probeMcpServer } from "../src/mcp-cli.ts";

const rpc = (id: number, result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
const initResult = { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "fake", version: "1.0.0" } };

function fakeServer(handler: (req: Request, body: any) => Response | Promise<Response>) {
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      let body: any = {};
      try { body = await req.clone().json(); } catch { /* GET/notify */ }
      return handler(req, body);
    },
  });
  return { url: `http://127.0.0.1:${server.port}/mcp`, port: server.port, stop: () => server.stop(true) };
}
const healthy = (req: Request, body: any) =>
  body.method === "initialize" ? rpc(body.id, initResult)
  : body.method === "tools/list" ? rpc(body.id, { tools: [{ name: "echo", description: "e" }] })
  : body.method === "tools/call" ? rpc(body.id, { content: [{ type: "text", text: "ok" }] })
  : new Response(null, { status: 202 });

describe("challenge parsing + URL redaction (hostile)", () => {
  test("parses scheme/realm/error/resource_metadata; drops hostile fields", () => {
    const c = parseMcpAuthChallenge(
      'Bearer realm="mcp", error="invalid_token", resource_metadata="https://auth.example.com/.well-known/oauth-protected-resource", scope="read write"');
    expect(c?.scheme).toBe("Bearer");
    expect(c?.realm).toBe("mcp");
    expect(c?.error).toBe("invalid_token");
    expect(c?.resourceMetadata).toContain("auth.example.com");
    expect(parseMcpAuthChallenge('Bearer resource_metadata="javascript:alert(1)"')?.resourceMetadata).toBeUndefined();
    expect(parseMcpAuthChallenge("")).toBeUndefined();
    expect(parseMcpAuthChallenge(null)).toBeUndefined();
    const huge = parseMcpAuthChallenge(`Bearer realm="${"x".repeat(5000)}"`);
    expect((huge?.realm ?? "").length).toBeLessThanOrEqual(200);
    const secret = parseMcpAuthChallenge('Bearer realm="Bearer abcdefgh12345678"');
    expect(secret?.realm).not.toContain("abcdefgh12345678");
  });
  test("redactMcpUrl strips userinfo + query values", () => {
    const out = redactMcpUrl("https://user:hunter2@mcp.example.com/x?token=sekret&mode=1");
    expect(out).not.toContain("hunter2");
    expect(out).not.toContain("sekret");
    expect(out).toContain("mcp.example.com");
    expect(new McpAuthError(401, "https://u:p@h.example.com/?api_key=zzz").message).not.toContain("zzz");
  });
});

describe("401 on connect/list: named state, exact next step, session not blocked", () => {
  test("no oauth configured -> auth-command next step, healthy server still loads fast", async () => {
    clearMcpAuthRequiredState("walled1");
    const walled = fakeServer(() => new Response("no", {
      status: 401, headers: { "www-authenticate": 'Bearer realm="mcp"' },
    }));
    const good = fakeServer(healthy);
    const diags: McpLoadDiagnostic[] = [];
    const t0 = Date.now();
    const tools = await loadMcpTools(
      { walled1: { url: walled.url }, good1: { url: good.url } },
      { cwd: process.cwd() }, { budgetMs: 3000, onDiagnostic: (d) => diags.push(d) });
    await flushMcpAuthAutoStarts();
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(tools.map((t) => t.name)).toEqual(["echo"]);
    const state = mcpAuthRequiredState("walled1");
    expect(state?.status).toBe("auth-required");
    expect(state?.httpStatus).toBe(401);
    expect(state?.challenge?.realm).toBe("mcp");
    expect(state?.nextStep).toContain("ra mcp auth walled1 --env WALLED1_TOKEN");
    expect(diags.some((d) => d.status === "auth-required" && d.detail.includes("ra mcp auth walled1"))).toBe(true);
    expect(diags.some((d) => d.status === "auth-walled")).toBe(true);
    walled.stop(); good.stop();
  });

  test("oauth metadata configured -> PKCE sign-in URL auto-started, no secrets in it", async () => {
    clearMcpAuthRequiredState("walled2");
    let metadataHits = 0;
    const srv = fakeServer((req, body) => {
      const path = new URL(req.url).pathname;
      if (path === "/.well-known/oauth-authorization-server") {
        metadataHits++;
        return Response.json({ authorization_endpoint: `http://127.0.0.1:${srv.port}/authorize` });
      }
      return new Response("no", { status: 401, headers: { "www-authenticate": "Bearer" } });
    });
    const cfg: McpServerEntry = { url: srv.url, oauth: {
      clientId: "client-123", clientSecret: "shhh-secret-value",
      metadataUrl: `http://127.0.0.1:${srv.port}/.well-known/oauth-authorization-server`,
      scopes: ["read"], redirectUri: "http://127.0.0.1:9999/cb",
    } };
    const diags: McpLoadDiagnostic[] = [];
    await loadMcpTools({ walled2: cfg }, { cwd: process.cwd() },
      { budgetMs: 3000, onDiagnostic: (d) => diags.push(d) });
    await flushMcpAuthAutoStarts();
    const state = mcpAuthRequiredState("walled2");
    expect(metadataHits).toBe(1);
    expect(state?.autoStart).toBe("started");
    expect(state?.signInUrl).toContain("/authorize?");
    expect(state?.signInUrl).toContain("code_challenge=");
    expect(state?.signInUrl).toContain("client_id=client-123");
    expect(JSON.stringify(state)).not.toContain("shhh-secret-value");
    expect(diags.map((d) => d.detail).join("\n")).not.toContain("shhh-secret-value");
    srv.stop();
  });

  test("resource_metadata chain discovers authorization server", async () => {
    const srv = fakeServer((req) => {
      const path = new URL(req.url).pathname;
      if (path === "/resource") return Response.json({ authorization_servers: [`http://127.0.0.1:${srv.port}`] });
      if (path === "/.well-known/oauth-authorization-server")
        return Response.json({ authorization_endpoint: `http://127.0.0.1:${srv.port}/authorize` });
      return new Response("no", { status: 404 });
    });
    const started = await startMcpSignIn("walled3",
      { url: srv.url, oauth: { clientId: "cid" } },
      { challenge: { scheme: "Bearer", resourceMetadata: `http://127.0.0.1:${srv.port}/resource` } });
    expect(started.kind).toBe("oauth");
    expect(started.signInUrl).toContain("code_challenge_method=S256");
    srv.stop();
  });

  test("tokenEnvVar unset vs rejected names the exact env step; value never leaks", async () => {
    delete process.env.MCP_AUTH_TEST_TOKEN;
    expect(mcpAuthNextStep("s", { url: "http://x/", oauth: { clientId: "c", tokenEnvVar: "MCP_AUTH_TEST_TOKEN" } }))
      .toContain("set MCP_AUTH_TEST_TOKEN to your token");
    process.env.MCP_AUTH_TEST_TOKEN = "live-token-value-123";
    const step = mcpAuthNextStep("s", { url: "http://x/", oauth: { clientId: "c", tokenEnvVar: "MCP_AUTH_TEST_TOKEN" } });
    expect(step).toContain("was rejected");
    expect(step).not.toContain("live-token-value-123");
    delete process.env.MCP_AUTH_TEST_TOKEN;
  });
});

describe("401 loop cooldown + hostile bodies", () => {
  test("repeated 401s auto-start once per cooldown, attempts counted", async () => {
    clearMcpAuthRequiredState("loopy");
    let metadataHits = 0;
    const srv = fakeServer((req) => {
      if (new URL(req.url).pathname.includes("well-known")) {
        metadataHits++;
        return Response.json({ authorization_endpoint: `http://127.0.0.1:${srv.port}/authorize` });
      }
      return new Response("no", { status: 401 });
    });
    const cfg: McpServerEntry = { url: srv.url, oauth: {
      clientId: "cid", metadataUrl: `http://127.0.0.1:${srv.port}/.well-known/oauth-authorization-server` } };
    for (let i = 0; i < 3; i++)
      await loadMcpTools({ loopy: cfg }, { cwd: process.cwd() }, { budgetMs: 2000, now: 1_000_000 + i });
    await flushMcpAuthAutoStarts();
    expect(metadataHits).toBe(1);
    expect(mcpAuthRequiredState("loopy")?.attempts).toBe(3);
    expect(mcpAuthRequiredState("loopy")?.autoStart).toBe("cooldown");
    srv.stop();
  });

  test("huge 401 body + malformed challenge: prompt named failure, no crash", async () => {
    clearMcpAuthRequiredState("huge1");
    const srv = fakeServer(() => new Response("x".repeat(2_000_000), {
      status: 403,
      headers: { "www-authenticate": `Bearer realm="${"y".repeat(4000)}", resource_metadata="file:///etc/passwd"` },
    }));
    const t0 = Date.now();
    const tools = await loadMcpTools({ huge1: { url: srv.url } }, { cwd: process.cwd() }, { budgetMs: 3000 });
    await flushMcpAuthAutoStarts();
    expect(tools).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(3000);
    const state = mcpAuthRequiredState("huge1");
    expect(state?.httpStatus).toBe(403);
    expect(state?.challenge?.resourceMetadata).toBeUndefined();
    expect((state?.challenge?.realm ?? "").length).toBeLessThanOrEqual(200);
    srv.stop();
  });
});

describe("call path + recovery", () => {
  test("pool call 401: named state, next step in error, no retry; recovery clears", async () => {
    clearMcpAuthRequiredState("callwalled");
    let calls = 0;
    let authed = false;
    const srv = fakeServer((req, body) => {
      if (!authed) return new Response("no", { status: 401, headers: { "www-authenticate": "Bearer" } });
      if (body.method === "tools/call") calls++;
      return healthy(req, body);
    });
    const pool = new McpConnectionPool();
    const cfg: McpServerEntry = { url: srv.url };
    await expect(pool.call("callwalled", cfg, "echo", {}, { cwd: process.cwd() }))
      .rejects.toThrow(/auth-required.*Next: run: ra mcp auth callwalled/);
    await flushMcpAuthAutoStarts();
    expect(calls).toBe(0); // never executed, never retried
    expect(mcpAuthRequiredState("callwalled")?.status).toBe("auth-required");
    authed = true; // sign-in completed server-side
    expect(await pool.call("callwalled", cfg, "echo", {}, { cwd: process.cwd() })).toBe("ok");
    expect(calls).toBe(1);
    expect(mcpAuthRequiredState("callwalled")).toBeUndefined(); // recovered
    await pool.closeAll();
    srv.stop();
  });

  test("load recovery: token env supplied after 401 -> tools load, state cleared", async () => {
    clearMcpAuthRequiredState("recover1");
    delete process.env.MCP_RECOVER_TOKEN;
    const srv = fakeServer((req, body) =>
      req.headers.get("authorization") === "Bearer good-token"
        ? healthy(req, body)
        : new Response("no", { status: 401 }));
    const cfg: McpServerEntry = { url: srv.url, oauth: { clientId: "c", tokenEnvVar: "MCP_RECOVER_TOKEN" } };
    expect(await loadMcpTools({ recover1: cfg }, { cwd: process.cwd() }, { budgetMs: 2000 })).toEqual([]);
    await flushMcpAuthAutoStarts();
    expect(mcpAuthRequiredState("recover1")?.nextStep).toContain("set MCP_RECOVER_TOKEN to your token");
    process.env.MCP_RECOVER_TOKEN = "good-token";
    const tools = await loadMcpTools({ recover1: cfg }, { cwd: process.cwd() }, { budgetMs: 2000 });
    expect(tools.map((t) => t.name)).toEqual(["echo"]);
    expect(mcpAuthRequiredState("recover1")).toBeUndefined();
    delete process.env.MCP_RECOVER_TOKEN;
    srv.stop();
  });

  test("probe/status surface: auth-required row with next step, formatted by name", async () => {
    clearMcpAuthRequiredState("probewalled");
    const srv = fakeServer(() => new Response("no", { status: 401 }));
    const row = await probeMcpServer("probewalled", { url: srv.url }, process.cwd(), 3000);
    expect(row.status).toBe("auth-required");
    expect(row.error).toContain("ra mcp auth probewalled");
    expect(formatMcpRows([row])).toContain("auth-required:");
    srv.stop();
  });
});
