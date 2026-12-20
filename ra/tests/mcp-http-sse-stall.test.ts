// W1-m residual: MCP HTTP SSE read stall — the outer deadline race used
// to abandon a stalled SSE reader without cancelling it (stream/socket
// held open, pending read leaked). Fake fetch only — mocked lane.
import { describe, expect, test } from "bun:test";
import { McpHttpClient } from "../src/mcp.ts";

type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;
const enc = new TextEncoder();
const tick = () => new Promise((r) => setTimeout(r, 30));
const URL_ = "https://mcp.example.com/mcp?token=supersecretvalue";

/** SSE stream that records cancel; preloaded chunks, never closes. */
function sseTracked(chunks: string[] = []) {
  const state = { cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    start(c) { for (const ch of chunks) c.enqueue(enc.encode(ch)); },
    cancel() { state.cancelled = true; },
  });
  const res = () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  return { state, res };
}
const fetchOf = (res: Response): FetchImpl => async () => res;
const client = (fetchImpl: FetchImpl, timeoutMs = 60, signal?: AbortSignal) =>
  new McpHttpClient({ url: URL_ }, signal, { fetchImpl, timeoutMs });

describe("MCP HTTP SSE stall bounds", () => {
  test("stalled SSE (no events) times out by name + reader cancelled", async () => {
    const t = sseTracked();
    const err = await client(fetchOf(t.res())).start().catch((e: Error) => e);
    expect(err.message).toContain("timed out after 60 ms");
    expect(err.message).not.toContain("supersecretvalue");
    await tick();
    expect(t.state.cancelled).toBe(true);
  });

  test("SSE drip of non-matching events then stall: deadline is whole-read, reader cancelled", async () => {
    const t = sseTracked(['data: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\n\n']);
    const err = await client(fetchOf(t.res())).start().catch((e: Error) => e);
    expect(err.message).toContain("timed out after 60 ms");
    await tick();
    expect(t.state.cancelled).toBe(true);
  });

  test("caller abort during stalled SSE cancels reader, named cancelled", async () => {
    const t = sseTracked();
    const ac = new AbortController();
    const p = client(fetchOf(t.res()), 5000, ac.signal).start().catch((e: Error) => e);
    await tick();
    ac.abort();
    const err = await p;
    expect(err.message).toContain("cancelled by caller");
    await tick();
    expect(t.state.cancelled).toBe(true);
  });

  test("fetch that never answers: late SSE body cancelled on arrival", async () => {
    const t = sseTracked();
    let release!: (r: Response) => void;
    const slow: FetchImpl = () => new Promise<Response>((r) => { release = r; });
    const err = await client(slow).start().catch((e: Error) => e);
    expect(err.message).toContain("timed out after 60 ms");
    release(t.res());
    await tick();
    expect(t.state.cancelled).toBe(true);
  });

  test("happy SSE matching response still returns + cancels (control)", async () => {
    const t = sseTracked(['data: {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","capabilities":{},"serverInfo":{"name":"fake","version":"1"}}}\n\n']);
    let calls = 0;
    const fetchImpl: FetchImpl = async () => (++calls === 1 ? t.res() : new Response(null, { status: 202 }));
    const c = client(fetchImpl, 500);
    await c.start();
    expect(c.serverInfo.name).toBe("fake");
    expect(t.state.cancelled).toBe(true);
  });

  test("SSE stream that closes without our response: named timeout, no hang", async () => {
    const body = new ReadableStream<Uint8Array>({ start(c) { c.close(); } });
    const err = await client(fetchOf(new Response(body, {
      status: 200, headers: { "content-type": "text/event-stream" },
    })), 500).start().catch((e: Error) => e);
    expect(err.message).toContain("timed out: initialize");
  });
});
