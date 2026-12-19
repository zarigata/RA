// tests/probe-offline.test.ts — W1-m residual: ping/lan probe offline
// honesty. Fake fetch only (mocked lane, labelled): no live endpoint
// is contacted. Pre-fix, pingUrl/pingCloud/scanHost cleared their
// timeout after headers and awaited unbounded res.json() — a stalled
// body hung doctor/setup forever; hostile shapes were trusted and a
// credential-bearing base URL was echoed in PingResult.url.
import { describe, expect, test } from "bun:test";
import { pingCloud, pingUrl } from "../src/ping.ts";
import { scanHost } from "../src/lan.ts";
import { probeJson, redactProbeUrl, resolveProbeTimeoutMs, type ProbeFetch } from "../src/probe-fetch.ts";

const json = (body: unknown, status = 200): Response =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
const fake = (res: Response): ProbeFetch => async () => res;
const stalledBody = (): Response =>
  new Response(new ReadableStream<Uint8Array>({ start() { /* never enqueues */ } }), { status: 200 });
const hanging: ProbeFetch = () => new Promise<Response>(() => { /* ignores abort */ });

describe("probeJson bounds", () => {
  test("hanging fetch ignoring abort still times out, named", async () => {
    await expect(probeJson("http://127.0.0.1:1/x", { timeoutMs: 60, fetchImpl: hanging }))
      .rejects.toThrow("timed out after 60ms");
  });
  test("stalled body after headers times out (pre-fix hang)", async () => {
    await expect(probeJson("http://127.0.0.1:1/x", { timeoutMs: 60, fetchImpl: fake(stalledBody()) }))
      .rejects.toThrow("timed out after 60ms");
  });
  test("oversize body refused by cap", async () => {
    const big = json({ models: [{ name: "x".repeat(2000) }] });
    await expect(probeJson("http://127.0.0.1:1/x", { timeoutMs: 1000, fetchImpl: fake(big), maxBytes: 1024 }))
      .rejects.toThrow(/response too large/);
  });
  test("empty + malformed bodies refused by name, body never echoed", async () => {
    await expect(probeJson("http://h/x", { timeoutMs: 1000, fetchImpl: fake(json("")) }))
      .rejects.toThrow(/malformed JSON response \(empty body\)/);
    const err = await probeJson("http://h/x", { timeoutMs: 1000, fetchImpl: fake(json("SECRET-BODY{{{")) })
      .catch((e: Error) => e);
    expect(err.message).toContain("malformed JSON response");
    expect(err.message).not.toContain("SECRET-BODY");
  });
  test("HTTP error named, body not read into message", async () => {
    await expect(probeJson("http://h/x", { timeoutMs: 1000, fetchImpl: fake(json("SECRET-BODY", 503)) }))
      .rejects.toThrow("HTTP 503");
  });
  test("network cause scrubbed + bounded, transport text preserved", async () => {
    const boom: ProbeFetch = async () => {
      throw new Error(`ECONNREFUSED: Unable to connect https://user:hunter2@host.example/v1?key=sk-abcdefgh12345678 ${"y".repeat(500)}`);
    };
    const err = await probeJson("http://h/x", { timeoutMs: 1000, fetchImpl: boom }).catch((e: Error) => e);
    expect(err.message).toContain("ECONNREFUSED");
    expect(err.message).not.toContain("hunter2");
    expect(err.message).not.toContain("sk-abcdefgh");
    expect(err.message.length).toBeLessThan(300);
  });
  test("timeout clamp: invalid falls back, huge clamps", () => {
    expect(resolveProbeTimeoutMs(undefined, 3000)).toBe(3000);
    expect(resolveProbeTimeoutMs(0, 3000)).toBe(3000);
    expect(resolveProbeTimeoutMs(Number.NaN, 3000)).toBe(3000);
    expect(resolveProbeTimeoutMs(10 ** 9, 3000)).toBe(60_000);
    expect(resolveProbeTimeoutMs(250, 3000)).toBe(250);
  });
  test("redactProbeUrl strips credentials/query/fragment", () => {
    expect(redactProbeUrl("https://user:hunter2@host.example:8443/v1?key=abc#frag"))
      .toBe("https://host.example:8443/v1");
    expect(redactProbeUrl("http://localhost:11434")).toBe("http://localhost:11434");
  });
});

describe("pingUrl / pingCloud hostile shapes", () => {
  test("valid tags: names + notable, credential URL not echoed", async () => {
    const r = await pingUrl("lan", "http://user:hunter2@127.0.0.1:11434/v1", 1000, undefined,
      fake(json({ models: [{ name: "gemma:latest" }, { model: "qwen3:4b" }] })));
    expect(r.ok).toBe(true);
    expect(r.models).toBe(2);
    expect(r.notable).toEqual(["gemma:latest"]);
    expect(r.url).not.toContain("hunter2");
  });
  test("hostile entries dropped, huge names dropped, count honest", async () => {
    const r = await pingUrl("lan", "http://127.0.0.1:11434", 1000, undefined,
      fake(json({ models: [null, 42, "gemma", { name: 7 }, { name: "" }, { name: "x".repeat(300) }, { name: "gemma:2b" }] })));
    expect(r.ok).toBe(true);
    expect(r.models).toBe(1);
  });
  test("non-array / missing models = malformed, not ok, not crash", async () => {
    for (const body of [{ models: "gemma" }, {}, [], null, "str", 42]) {
      const r = await pingUrl("lan", "http://127.0.0.1:11434", 1000, undefined, fake(json(JSON.stringify(body))));
      expect(r.ok).toBe(false);
      expect(r.error).toContain("malformed response");
    }
  });
  test("stalled body: ping returns named timeout instead of hanging", async () => {
    const r = await pingUrl("lan", "http://127.0.0.1:11434", 60, undefined, fake(stalledBody()));
    expect(r.ok).toBe(false);
    expect(r.error).toBe("timed out after 60ms");
  });
  test("cloud: valid count, key sent as header never echoed on failure", async () => {
    let seenAuth = "";
    const okFetch: ProbeFetch = async (_u, init) => {
      seenAuth = (init.headers as Record<string, string>).Authorization ?? "";
      return json({ data: [{ id: "a" }, { id: "b" }] });
    };
    const ok = await pingCloud("https://ollama.example/v1", "sk-testkey123", 1000, okFetch);
    expect(ok).toMatchObject({ ok: true, models: 2 });
    expect(seenAuth).toBe("Bearer sk-testkey123");
    const bad = await pingCloud("https://ollama.example/v1", "sk-testkey123", 1000, fake(json({ data: "nope" })));
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(bad)).not.toContain("sk-testkey123");
    const http = await pingCloud("https://ollama.example/v1", "sk-testkey123", 1000, fake(json("no", 401)));
    expect(http.error).toBe("HTTP 401");
  });
});

describe("scanHost hostile shapes", () => {
  test("valid ids, hostile entries dropped + capped", async () => {
    const models = await scanHost("127.0.0.1", 11434, 1000,
      fake(json({ data: [{ id: "gemma" }, null, { id: 3 }, { id: "y".repeat(300) }, { id: "qwen3" }] })));
    expect(models).toEqual(["gemma", "qwen3"]);
  });
  test("malformed / HTTP / stalled / hanging all null, never hang", async () => {
    expect(await scanHost("127.0.0.1", 1, 1000, fake(json({ data: "x" })))).toBeNull();
    expect(await scanHost("127.0.0.1", 1, 1000, fake(json("no", 500)))).toBeNull();
    expect(await scanHost("127.0.0.1", 1, 60, fake(stalledBody()))).toBeNull();
    expect(await scanHost("127.0.0.1", 1, 60, hanging)).toBeNull();
  });
  test("empty model list stays [] (reachable, no models)", async () => {
    expect(await scanHost("127.0.0.1", 11434, 1000, fake(json({ data: [] })))).toEqual([]);
  });
});
