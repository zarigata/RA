// W1-m residual: MCP legacy-SSE stream/POST body-cap audit.
// Fake fetch only — mocked lane, no live server, no network.
import { describe, expect, test } from "bun:test";
import { fetchMcpGuarded, McpSseClient } from "../src/mcp.ts";

const URL_OK = "https://mcp.example.com/sse?token=<redacted>";
type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;
const enc = new TextEncoder();

/** Controllable SSE stream; records cancel. */
function sseStream() {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const state = { cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    start(c) { ctrl = c; },
    cancel() { state.cancelled = true; },
  });
  return {
    state,
    push: (s: string) => { try { ctrl.enqueue(enc.encode(s)); } catch { /* cancelled */ } },
    res: () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }),
  };
}
const tick = () => new Promise((r) => setTimeout(r, 10));

function client(fetchImpl: FetchImpl, opts: { timeoutMs?: number; maxBodyBytes?: number } = {}) {
  return new McpSseClient({ url: URL_OK }, undefined, opts.timeoutMs ?? 500, {
    fetchImpl, maxBodyBytes: opts.maxBodyBytes ?? 4096,
  });
}
/** GET opens stream + endpoint; POSTs answered per handler. */
function happyFetch(s: ReturnType<typeof sseStream>, onPost?: (msg: any) => Response | Promise<Response>): FetchImpl {
  return async (_url, init) => {
    if ((init.method ?? "GET") === "GET") {
      queueMicrotask(() => s.push("event: endpoint\ndata: /messages\n\n"));
      return s.res();
    }
    const msg = JSON.parse(String(init.body));
    if (onPost) return onPost(msg);
    if (msg.id) queueMicrotask(() => s.push(
      `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: msg.method === "tools/list" ? { tools: [{ name: "echo" }] } : {} })}\n\n`));
    return new Response(null, { status: 202 });
  };
}

describe("McpSseClient bounds", () => {
  test("happy handshake + tools/list through the seam", async () => {
    const s = sseStream();
    const c = client(happyFetch(s));
    await c.start();
    expect((await c.listTools()).map((t) => t.name)).toEqual(["echo"]);
    await c.close();
  });

  test("oversize handshake without delimiter refused by name + stream cancelled", async () => {
    const s = sseStream();
    const c = client(async () => { queueMicrotask(() => s.push("x".repeat(8192))); return s.res(); });
    const err = await c.start().catch((e: Error) => e);
    expect(err.message).toContain("exceeds 4096 bytes");
    expect(err.message).not.toContain("supersecretvalue");
    expect(s.state.cancelled).toBe(true);
  });

  test("handshake timeout cancels the reader (no leaked stream)", async () => {
    const s = sseStream();
    const c = client(async () => s.res(), { timeoutMs: 50 });
    const err = await c.start().catch((e: Error) => e);
    expect(err.message).toContain("no `endpoint` event");
    await tick();
    expect(s.state.cancelled).toBe(true);
  });

  test("GET that never answers times out by name, URL token redacted", async () => {
    const c = client(() => new Promise<Response>(() => {}), { timeoutMs: 50 });
    const err = await c.start().catch((e: Error) => e);
    expect(err.message).toContain("timed out");
    expect(err.message).not.toContain("supersecretvalue");
  });

  test("non-SSE answer: URL redacted, unread body cancelled", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(enc.encode("{}")); }, cancel() { cancelled = true; } });
    const c = client(async () => new Response(body, { status: 200, headers: { "content-type": "application/json" } }));
    const err = await c.start().catch((e: Error) => e);
    expect(err.message).toContain("did not open an event stream");
    expect(err.message).not.toContain("supersecretvalue");
    expect(cancelled).toBe(true);
  });

  test("pump oversize without delimiter fails pending by name + cancels", async () => {
    const s = sseStream();
    const c = client(happyFetch(s, (msg) => {
      if (msg.method === "tools/list") queueMicrotask(() => s.push("y".repeat(8192)));
      else if (msg.id) queueMicrotask(() => s.push(
        `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} })}\n\n`));
      return new Response(null, { status: 202 });
    }));
    await c.start();
    const err = await c.listTools().catch((e: Error) => e);
    expect(err.message).toContain("exceeds 4096 bytes");
    expect(s.state.cancelled).toBe(true);
  });

  test("POST oversize JSON body refused by name, not buffered unbounded", async () => {
    const s = sseStream();
    const c = client(happyFetch(s, (msg) => msg.id
      ? new Response(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {}, pad: "z".repeat(8192) }),
          { status: 200, headers: { "content-type": "application/json" } })
      : new Response(null, { status: 202 })));
    const err = await c.start().catch((e: Error) => e);
    expect(err.message).toContain("exceeds 4096 bytes");
    await c.close();
  });

  test("POST 202 unread body cancelled", async () => {
    const s = sseStream();
    let postCancelled = false;
    const c = client(happyFetch(s, (msg) => {
      if (msg.id) queueMicrotask(() => s.push(
        `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} })}\n\n`));
      const body = new ReadableStream<Uint8Array>({ start(cc) { cc.enqueue(enc.encode("junk")); }, cancel() { postCancelled = true; } });
      return new Response(body, { status: 202 });
    }));
    await c.start();
    await tick();
    expect(postCancelled).toBe(true);
    await c.close();
  });

  test("guarded redirect cancels unread hop body", async () => {
    let hopCancelled = false;
    const hopBody = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(enc.encode("x")); }, cancel() { hopCancelled = true; } });
    let n = 0;
    const res = await fetchMcpGuarded("https://mcp.example.com/sse", { method: "GET" }, async () =>
      ++n === 1
        ? new Response(hopBody, { status: 307, headers: { location: "https://mcp.example.com/sse2" } })
        : new Response("ok", { status: 200 }));
    expect(res.status).toBe(200);
    expect(hopCancelled).toBe(true);
  });
});
