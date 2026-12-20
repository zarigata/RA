// W1-m residual: MCP auth-metadata fetch body-cap audit.
// Fake fetch only — mocked lane, no live server, no network.
import { describe, expect, test } from "bun:test";
import {
  fetchMcpAuthJson, McpHttpClient, McpOAuthManager, MCP_AUTH_METADATA_CAP,
} from "../src/mcp.ts";

type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;
const enc = new TextEncoder();
const META = "https://auth.example.com/.well-known/oauth-authorization-server?token=<redacted>";
const tick = () => new Promise((r) => setTimeout(r, 20));

/** Stream that records cancel; optionally preloaded, never closes. */
function tracked(chunks: string[] = [], status = 200, headers: Record<string, string> = {}) {
  const state = { cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    start(c) { for (const ch of chunks) c.enqueue(enc.encode(ch)); },
    cancel() { state.cancelled = true; },
  });
  return { state, res: () => new Response(body, { status, headers }) };
}
const fetchOf = (res: Response): FetchImpl => async () => res;

describe("fetchMcpAuthJson bounds", () => {
  test("happy metadata object returned", async () => {
    const out = await fetchMcpAuthJson(META, fetchOf(Response.json({ authorization_endpoint: "https://auth.example.com/authorize" })));
    expect(out.authorization_endpoint).toBe("https://auth.example.com/authorize");
  });

  test("oversize stream refused by name + cancelled, partial never parsed", async () => {
    const t = tracked([`{"authorization_endpoint":"https://x/","pad":"${"x".repeat(MCP_AUTH_METADATA_CAP)}"}`]);
    const err = await fetchMcpAuthJson(META, fetchOf(t.res())).catch((e: Error) => e);
    expect(err.message).toContain("exceeds 65536 bytes");
    expect(err.message).not.toContain("supersecretvalue");
    expect(t.state.cancelled).toBe(true);
  });

  test("exactly-at-cap accepted, cap+1 refused", async () => {
    const mk = (n: number) => {
      const base = JSON.stringify({ a: "" });
      return JSON.stringify({ a: "x".repeat(n - base.length) });
    };
    expect((await fetchMcpAuthJson(META, fetchOf(new Response(mk(MCP_AUTH_METADATA_CAP))))).a)
      .toBe("x".repeat(MCP_AUTH_METADATA_CAP - JSON.stringify({ a: "" }).length));
    const err = await fetchMcpAuthJson(META, fetchOf(new Response(mk(MCP_AUTH_METADATA_CAP + 1)))).catch((e: Error) => e);
    expect(err.message).toContain("exceeds 65536 bytes");
  });

  test("non-ok unread body cancelled, status named, body/secret not echoed", async () => {
    const t = tracked(["hostile-body-secret"], 500);
    const err = await fetchMcpAuthJson(META, fetchOf(t.res())).catch((e: Error) => e);
    expect(err.message).toContain("HTTP 500");
    expect(err.message).not.toContain("hostile-body-secret");
    expect(err.message).not.toContain("supersecretvalue");
    expect(t.state.cancelled).toBe(true);
  });

  test("malformed / empty / non-object JSON refused by name, body not echoed", async () => {
    for (const body of ["{nope supersecretvalue", "", "[1,2]", "\"str\"", "null", "42"]) {
      const err = await fetchMcpAuthJson(META, fetchOf(new Response(body))).catch((e: Error) => e);
      expect(err.message).toMatch(/malformed JSON|not a JSON object/);
      expect(err.message).not.toContain("supersecretvalue");
    }
  });

  test("stalled body hits deadline by name + stream cancelled", async () => {
    const t = tracked(["{\"a\":"]);
    const err = await fetchMcpAuthJson(META, fetchOf(t.res()), 50).catch((e: Error) => e);
    expect(err.message).toContain("timed out after 50 ms");
    expect(err.message).not.toContain("supersecretvalue");
    await tick();
    expect(t.state.cancelled).toBe(true);
  });

  test("fetch that never answers hits deadline; late body cancelled", async () => {
    const t = tracked(["{}"]);
    let release!: (r: Response) => void;
    const slow: FetchImpl = () => new Promise<Response>((r) => { release = r; });
    const err = await fetchMcpAuthJson(META, slow, 50).catch((e: Error) => e);
    expect(err.message).toContain("timed out after 50 ms");
    release(t.res());
    await tick();
    expect(t.state.cancelled).toBe(true);
  });

  test("fetch failure named + scrubbed, no secret echo", async () => {
    const err = await fetchMcpAuthJson(META, async () => { throw new Error("dial failed supersecretvalue"); })
      .catch((e: Error) => e);
    expect(err.message).toContain("auth metadata");
    expect(err.message).not.toContain("supersecretvalue");
  });
});

describe("sibling unread-body cancels (same defect class)", () => {
  test("OAuth token exchange non-ok body cancelled", async () => {
    const t = tracked(["nope"], 400);
    const mgr = new McpOAuthManager({ clientId: "cid" });
    const err = await mgr.exchangeCode("https://auth.example.com/token", "code", "verifier",
      { fetchImpl: fetchOf(t.res()) }).catch((e: Error) => e);
    expect(err.message).toContain("HTTP 400");
    expect(t.state.cancelled).toBe(true);
  });

  test("MCP HTTP non-ok and 202 bodies cancelled", async () => {
    for (const status of [500, 202]) {
      const t = tracked(["x"], status);
      const c = new McpHttpClient({ url: "https://mcp.example.com/mcp" }, undefined,
        { fetchImpl: fetchOf(t.res()), timeoutMs: 500 });
      await c.start().catch(() => {});
      expect(t.state.cancelled).toBe(true);
    }
  });

  test("MCP HTTP SSE matched response cancels the stream", async () => {
    const t = tracked([], 200, { "content-type": "text/event-stream" });
    // Rebuild with an immediately-available matching event.
    const state = { cancelled: false };
    const body = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(enc.encode('data: {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","capabilities":{},"serverInfo":{"name":"fake","version":"1"}}}\n\n')); },
      cancel() { state.cancelled = true; },
    });
    let calls = 0;
    const fetchImpl: FetchImpl = async () => (++calls === 1
      ? new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })
      : new Response(null, { status: 202 }));
    const c = new McpHttpClient({ url: "https://mcp.example.com/mcp" }, undefined, { fetchImpl, timeoutMs: 500 });
    await c.start();
    expect(state.cancelled).toBe(true);
    expect(t.state.cancelled).toBe(false); // control: untouched stream stays open
  });
});
