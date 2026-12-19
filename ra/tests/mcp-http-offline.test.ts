// W1-m residual: MCP HTTP/OAuth offline honesty. Fake fetch only —
// mocked lane, no live server, no network.
import { describe, expect, test } from "bun:test";
import { McpHttpClient, McpOAuthManager } from "../src/mcp.ts";

const URL_OK = "https://mcp.example.com/rpc?token=supersecretvalue";
type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;
const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const rpcOk = (result: unknown) => jsonRes({ jsonrpc: "2.0", id: 1, result });

function client(fetchImpl: FetchImpl, opts: { timeoutMs?: number; maxBodyBytes?: number } = {}) {
  return new McpHttpClient({ url: URL_OK }, undefined, { fetchImpl, timeoutMs: 200, ...opts });
}

describe("McpHttpClient offline honesty", () => {
  test("happy JSON tools/list through the seam", async () => {
    const c = client(async () => rpcOk({ tools: [{ name: "echo" }] }));
    expect((await c.listTools()).map((t) => t.name)).toEqual(["echo"]);
  });

  test("HTTP error names status + next step, never echoes body or URL token", async () => {
    const c = client(async () => new Response("secret body Bearer abcdefgh1234", { status: 503, statusText: "down" }));
    const err = await c.listTools().catch((e: Error) => e);
    expect(err.message).toContain("HTTP 503");
    expect(err.message).toContain("ra mcp status");
    expect(err.message).not.toContain("secret body");
    expect(err.message).not.toContain("supersecretvalue");
  });

  test("network failure named + scrubbed, URL token redacted", async () => {
    const c = client(async () => { throw new Error("connect ECONNREFUSED Bearer abcdefgh1234"); });
    const err = await c.listTools().catch((e: Error) => e);
    expect(err.message).toContain("failed");
    expect(err.message).not.toContain("abcdefgh1234");
    expect(err.message).not.toContain("supersecretvalue");
  });

  test("hanging fetch that ignores abort still times out by name", async () => {
    const c = client(() => new Promise<Response>(() => {}), { timeoutMs: 50 });
    const err = await c.listTools().catch((e: Error) => e);
    expect(err.message).toContain("timed out after 50 ms");
  });

  test("oversize JSON body refused by name", async () => {
    const c = client(async () => rpcOk({ tools: [{ name: "x".repeat(5000) }] }), { maxBodyBytes: 1024 });
    const err = await c.listTools().catch((e: Error) => e);
    expect(err.message).toContain("exceeds 1024 bytes");
  });

  test("malformed / empty / non-object bodies refused, body not echoed", async () => {
    for (const body of ["{nope Bearer abcdefgh1234", "", "[1,2]", "\"str\""]) {
      const c = client(async () => new Response(body, { status: 200, headers: { "content-type": "application/json" } }));
      const err = await c.listTools().catch((e: Error) => e);
      expect(err.message).toMatch(/malformed JSON|was empty|not a JSON-RPC object/);
      expect(err.message).not.toContain("abcdefgh1234");
    }
  });

  test("SSE stream: matching response returned; endless stream capped", async () => {
    const sse = (chunks: string[]) => new Response(new ReadableStream({
      start(ctrl) { for (const ch of chunks) ctrl.enqueue(new TextEncoder().encode(ch)); ctrl.close(); },
    }), { status: 200, headers: { "content-type": "text/event-stream" } });
    const ok = client(async () => sse([`data: {"jsonrpc":"2.0","id":1,"result":{"tools":[]}}\n\n`]));
    expect(await ok.listTools()).toEqual([]);
    const flood = client(async () => sse([`data: ${"x".repeat(4096)}\n`]), { maxBodyBytes: 1024 });
    const err = await flood.listTools().catch((e: Error) => e);
    expect(err.message).toContain("exceeds 1024 bytes");
  });

  test("server error message scrubbed + capped in tools/call", async () => {
    const c = client(async () => jsonRes({ jsonrpc: "2.0", id: 1, error: { code: -1, message: `Bearer abcdefgh1234 ${"y".repeat(1000)}` } }));
    const err = await c.callTool("t", {}).catch((e: Error) => e);
    expect(err.message).not.toContain("abcdefgh1234");
    expect(err.message.length).toBeLessThan(400);
  });
});

describe("McpOAuthManager.exchangeCode offline honesty", () => {
  const mgr = () => new McpOAuthManager({ clientId: "cid", clientSecret: "shh-secret" });
  const TOKEN_URL = "https://auth.example.com/token?k=supersecretvalue";

  test("happy exchange caches validated token, drops hostile extra fields", async () => {
    const m = mgr();
    const out = await m.exchangeCode(TOKEN_URL, "code1", "verifier1", {
      fetchImpl: async () => jsonRes({ access_token: "tok123", token_type: "Bearer", expires_in: 3600, evil: "x" }),
    });
    expect(out).toEqual({ access_token: "tok123", token_type: "Bearer", expires_in: 3600 });
    expect(m.resolveToken()).toBe("tok123");
  });

  test("HTTP error named, body/code/secret never echoed", async () => {
    const err = await mgr().exchangeCode(TOKEN_URL, "code1", "verifier1", {
      fetchImpl: async () => new Response("invalid_grant shh-secret", { status: 400 }),
    }).catch((e: Error) => e);
    expect(err.message).toContain("HTTP 400");
    expect(err.message).not.toContain("shh-secret");
    expect(err.message).not.toContain("supersecretvalue");
  });

  test("missing/non-string/oversize access_token refused, nothing cached", async () => {
    for (const body of [{}, { access_token: 42 }, { access_token: "" }, { access_token: "x".repeat(9000) }, [1]]) {
      const m = mgr();
      const err = await m.exchangeCode(TOKEN_URL, "c", "v", { fetchImpl: async () => jsonRes(body) }).catch((e: Error) => e);
      expect(err.message).toMatch(/access_token|non-object/);
      expect(m.resolveToken()).toBeNull();
    }
  });

  test("malformed JSON + oversize body refused by name", async () => {
    const bad = await mgr().exchangeCode(TOKEN_URL, "c", "v", {
      fetchImpl: async () => new Response("{nope", { status: 200 }),
    }).catch((e: Error) => e);
    expect(bad.message).toContain("malformed JSON");
    const big = await mgr().exchangeCode(TOKEN_URL, "c", "v", {
      fetchImpl: async () => new Response("x".repeat(70_000), { status: 200 }),
    }).catch((e: Error) => e);
    expect(big.message).toContain("exceeds 65536 bytes");
  });

  test("hanging token endpoint times out by name", async () => {
    const err = await mgr().exchangeCode(TOKEN_URL, "c", "v", {
      fetchImpl: () => new Promise<Response>(() => {}), timeoutMs: 50,
    }).catch((e: Error) => e);
    expect(err.message).toContain("timed out after 50 ms");
  });
});
