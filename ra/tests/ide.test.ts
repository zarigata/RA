import { describe, expect, test } from "bun:test";
import { dispatchRpc, raHandlers } from "../src/ide.ts";

describe("IDE JSON-RPC bridge", () => {
  test("dispatchRpc returns result for a known method", async () => {
    const res = await dispatchRpc(
      { jsonrpc: "2.0", id: 1, method: "ra/health" },
      raHandlers(),
    );
    expect(res.id).toBe(1);
    expect((res.result as { ok: boolean }).ok).toBe(true);
  });

  test("dispatchRpc returns method-not-found for unknown method", async () => {
    const res = await dispatchRpc(
      { jsonrpc: "2.0", id: 2, method: "ra/nope" },
      raHandlers(),
    );
    expect(res.error?.code).toBe(-32601);
  });

  test("dispatchRpc returns invalid-params on handler error", async () => {
    const res = await dispatchRpc(
      { jsonrpc: "2.0", id: 3, method: "ra/run", params: {} },
      raHandlers(),
    );
    expect(res.error?.code).toBe(-32602);
  });

  test("ra/sessions returns an array", async () => {
    const res = await dispatchRpc(
      { jsonrpc: "2.0", id: 4, method: "ra/sessions" },
      raHandlers(),
    );
    expect(Array.isArray((res.result as { sessions: unknown[] }).sessions)).toBe(true);
  });
});

import { serveRpc, IDE_RPC_MAX_LINE_BYTES } from "../src/ide.ts";

async function serve(input: (string | Uint8Array)[], maxLineBytes?: number) {
  const out: string[] = [];
  async function* gen() { for (const c of input) yield typeof c === "string" ? new TextEncoder().encode(c) : c; }
  await serveRpc(raHandlers(), { input: gen(), output: { write: (s: string) => { out.push(s); } }, maxLineBytes });
  return out.join("").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
const health = (id: number) => JSON.stringify({ jsonrpc: "2.0", id, method: "ra/health" }) + "\n";

describe("IDE RPC hostile stdio bounds (W1-m)", () => {
  test("cap is exported and aligned with CLI prompt cap", () => {
    expect(IDE_RPC_MAX_LINE_BYTES).toBe(4 * 1024 * 1024);
  });
  test("oversize line refused by name, stream resyncs to next request", async () => {
    const res = await serve(["x".repeat(5000), "\n", health(7)], 1024);
    expect(res[0].error.code).toBe(-32600);
    expect(res[0].error.message).toContain("1024-byte cap");
    expect(res[1].id).toBe(7);
    expect(res[1].result.ok).toBe(true);
  });
  test("oversize split across many chunks without newline, then EOF: one refusal, no hang", async () => {
    const chunks = Array.from({ length: 50 }, () => "y".repeat(100));
    const res = await serve(chunks, 1024);
    expect(res.length).toBe(1);
    expect(res[0].error.message).toContain("cap");
  });
  test("null / array / scalar lines do not crash the server", async () => {
    const res = await serve(["null\n", "[1,2]\n", "42\n", '"str"\n', health(9)]);
    expect(res.filter((r: any) => r.error?.code === -32600).length).toBe(4);
    expect(res.at(-1).result.ok).toBe(true);
  });
  test("missing method / bad id refused, handler never runs", async () => {
    const res = await serve([JSON.stringify({ jsonrpc: "2.0", id: 1 }) + "\n",
      JSON.stringify({ jsonrpc: "2.0", id: { evil: 1 }, method: "ra/health" }) + "\n", health(3)]);
    expect(res[0].error.code).toBe(-32600);
    expect(res[1].error.code).toBe(-32600);
    expect(res[2].result.ok).toBe(true);
  });
  test("line exactly at cap accepted; cap+1 refused; CRLF + multi-byte UTF-8 intact", async () => {
    const mk = (pad: number) => JSON.stringify({ jsonrpc: "2.0", id: 5, method: "ra/health", params: { pad: "é".repeat(pad) } });
    // é = 2 bytes; size the line to exactly 1024 bytes
    const base = new TextEncoder().encode(mk(0)).length;
    const pad = Math.floor((1024 - base) / 2);
    const exact = mk(pad) + ((1024 - base) % 2 ? " " : "");
    expect(new TextEncoder().encode(exact).length).toBe(1024);
    const res = await serve([exact + "\r\n", exact + " \n", health(6)], 1024);
    expect(res[0].result.ok).toBe(true);
    expect(res[1].error.code).toBe(-32600);
    expect(res[2].result.ok).toBe(true);
  });
  test("many small requests in one chunk all answered in order", async () => {
    const res = await serve([health(1) + health(2) + health(3)]);
    expect(res.map((r: any) => r.id)).toEqual([1, 2, 3]);
  });
});
