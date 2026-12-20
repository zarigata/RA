// provider-probe-offline.test.ts — W1-m residual: `ra provider
// probe` fetch body-cap audit. Mocked lane only: injected fake
// fetch, no real network, no paid runs. Pins: named deadline
// racing fetch AND body, streamed cap before parse, error-body
// capped prefix + cancel, hostile model-id shapes filtered,
// honest exit-4 wording preserved.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  probeProvider, ProbeError,
  PROVIDER_PROBE_MAX_BYTES, PROVIDER_PROBE_MAX_MODELS,
} from "../src/provider-probe.ts";

let healthDir = "";
beforeAll(() => {
  healthDir = mkdtempSync(join(tmpdir(), "ra-probe-health-"));
  process.env.RA_PROVIDER_HEALTH_PATH = join(healthDir, "h.jsonl");
});
afterAll(() => { rmSync(healthDir, { recursive: true, force: true }); });

const CFG = { provider: { gw: { options: { baseURL: "https://gw.example/v1", apiKey: "k" } } } };
type FetchFn = typeof fetch;
const asFetch = (fn: (url: string, init: RequestInit) => Promise<Response>): FetchFn =>
  fn as unknown as FetchFn;
const probe = (fetchFn: FetchFn, timeoutMs?: number) =>
  probeProvider("gw", CFG, {}, { fetchFn, writeMap: false, ...(timeoutMs ? { timeoutMs } : {}) });

function tracked(chunks: Array<Uint8Array | string>, status = 200) {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (const ch of chunks) c.enqueue(typeof ch === "string" ? new TextEncoder().encode(ch) : ch);
      c.close();
    },
    cancel() { cancelled = true; },
  });
  return { res: new Response(stream, { status }), wasCancelled: () => cancelled };
}

describe("provider probe bounds: happy path preserved", () => {
  test("models mapped; abort signal + UA sent; chunked body reassembles", async () => {
    let seenInit: RequestInit = {};
    const { res } = tracked(['{"data":[{"id":"claude-opus-5"},', '{"id":"brand-new-9b"}]}']);
    const r = await probe(asFetch(async (_u, init) => { seenInit = init; return res; }));
    expect(r.models.map((m) => m.id).sort()).toEqual(["brand-new-9b", "claude-opus-5"]);
    expect(seenInit.signal).toBeInstanceOf(AbortSignal);
    expect((seenInit.headers as Record<string, string>)["User-Agent"]).toBeTruthy();
  });
});

describe("provider probe bounds: hostile/wedged gateway", () => {
  test("fetch that never answers hits the named deadline (exit 4, timeout class)", async () => {
    const started = Date.now();
    const err = await probe(asFetch(() => new Promise<Response>(() => {})), 60).catch((e) => e);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(err).toBeInstanceOf(ProbeError);
    expect(err.exitCode).toBe(4);
    expect(err.endpointClass).toBe("timeout");
  });

  test("slow-drip body past deadline is cut, not awaited", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new TextEncoder().encode('{"data":[')); },
    });
    const err = await probe(asFetch(async () => new Response(stream, { status: 200 })), 60).catch((e) => e);
    expect(err).toBeInstanceOf(ProbeError);
    expect(err.endpointClass).toBe("timeout");
  });

  test("oversize body refused during download, reader cancelled", async () => {
    let cancelled = false;
    const big = new Uint8Array(PROVIDER_PROBE_MAX_BYTES + 1).fill(0x61);
    const stream = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(big); },
      cancel() { cancelled = true; },
    });
    const err = await probe(asFetch(async () => new Response(stream, { status: 200 }))).catch((e) => e);
    expect(err).toBeInstanceOf(ProbeError);
    expect(err.message).toContain("refusing to buffer");
    expect(cancelled).toBe(true);
  });

  test("non-ok huge error body: capped prefix, tail cancelled, text scrubbed", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new TextEncoder().encode("bad key\u001b[31m " + "x".repeat(200_000))); },
      cancel() { cancelled = true; },
    });
    const res = new Response(stream, { status: 401 });
    const wasCancelled = () => cancelled;
    const err = await probe(asFetch(async () => res)).catch((e) => e);
    expect(err).toBeInstanceOf(ProbeError);
    expect(err.exitCode).toBe(4);
    expect(err.message).not.toContain("\u001b");
    expect(err.message.length).toBeLessThan(1_000);
    expect(wasCancelled()).toBe(true);
  });

  test("hostile payload shapes named, never coerced", async () => {
    for (const payload of ["not json", "[]", "null", '{"data":{}}', ""]) {
      const { res } = tracked([payload]);
      const err = await probe(asFetch(async () => res)).catch((e) => e);
      expect(err).toBeInstanceOf(ProbeError);
      expect(err.exitCode).toBe(4);
    }
    // Numeric/object/huge/empty ids filtered, honest ids kept.
    const { res } = tracked([JSON.stringify({ data: [
      { id: 42 }, { id: { x: 1 } }, { id: "y".repeat(500) }, { id: "" }, null, "junk",
      { id: "claude-opus-5" },
    ] })]);
    const r = await probe(asFetch(async () => res));
    expect(r.models.map((m) => m.id)).toEqual(["claude-opus-5"]);
  });

  test("model count capped", async () => {
    const data = Array.from({ length: PROVIDER_PROBE_MAX_MODELS + 500 }, (_, i) => ({ id: `m-${i}` }));
    const r = await probe(asFetch(async () => Response.json({ data })));
    expect(r.models.length).toBe(PROVIDER_PROBE_MAX_MODELS);
  });

  test("offline failure classified, no host/key echoed", async () => {
    const err = await probe(asFetch(async () => { throw new Error("getaddrinfo ENOTFOUND gw.example"); })).catch((e) => e);
    expect(err).toBeInstanceOf(ProbeError);
    expect(err.exitCode).toBe(4);
    expect(err.message).not.toContain("gw.example");
  });
});
