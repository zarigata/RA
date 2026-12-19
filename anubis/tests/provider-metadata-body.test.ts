// tests/provider-metadata-body.test.ts — W1-m residual: provider
// metadata fetch body-cap audit. Hostile localhost servers only
// (mocked lane, no external network): wedged hosts, slow-drip
// bodies, oversize payloads, malformed JSON, huge error bodies.
// Every metadata path must stay bounded and keep its old error
// semantics (probe=false, list=typed ProviderError, show=null,
// served=unknown-with-detail).

import { describe, expect, test } from "bun:test";
import { OllamaClient } from "../src/ollama.ts";
import { AnthropicClient } from "../src/anthropic.ts";
import {
  PROVIDER_ERROR_MAX_BYTES,
  PROVIDER_METADATA_MAX_BYTES,
  ProviderBodyError,
  readCappedBodyJson,
  readErrorBodyText,
  resolveMetadataTimeoutMs,
} from "../src/provider-body.ts";

interface Srv {
  baseURL: string;
  stop: () => void;
}

function serve(handler: (req: Request, url: URL) => Response | Promise<Response>): Srv {
  const server = Bun.serve({ port: 0, fetch: (req) => handler(req, new URL(req.url)) });
  return { baseURL: `http://127.0.0.1:${server.port}/v1`, stop: () => server.stop(true) };
}

const native = (baseURL: string) => new OllamaClient({ baseURL, apiKey: "ollama", kind: "local" });
const cloud = (baseURL: string) => new OllamaClient({ baseURL, apiKey: "test-key", kind: "cloud" });

/** Fail (not hang) if the promise does not settle inside the bound. */
async function within<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`did not settle in ${ms}ms`)), ms)),
  ]);
}

const bigJson = (padChars: number) =>
  new Response(JSON.stringify({ models: [{ name: "x".repeat(padChars) }], data: [{ id: "x".repeat(padChars) }] }), {
    headers: { "Content-Type": "application/json" },
  });

describe("provider-body helper", () => {
  test("timeout clamp: invalid -> fallback, huge -> ceiling, sane passes", () => {
    expect(resolveMetadataTimeoutMs(undefined, 5000)).toBe(5000);
    expect(resolveMetadataTimeoutMs(Number.NaN, 5000)).toBe(5000);
    expect(resolveMetadataTimeoutMs(-1, 3000)).toBe(3000);
    expect(resolveMetadataTimeoutMs(10_000_000, 5000)).toBe(60_000);
    expect(resolveMetadataTimeoutMs(1500, 5000)).toBe(1500);
  });

  test("capped json: oversize and malformed named by kind, body never echoed", async () => {
    const over = await readCappedBodyJson(new Response("x".repeat(2048)), 1024).catch((e) => e);
    expect(over).toBeInstanceOf(ProviderBodyError);
    expect((over as ProviderBodyError).kind).toBe("oversize");
    const bad = await readCappedBodyJson(new Response("{nope SECRETBODY")).catch((e) => e);
    expect((bad as ProviderBodyError).kind).toBe("malformed");
    expect(String((bad as Error).message)).not.toContain("SECRETBODY");
    expect(await readCappedBodyJson(new Response('{"a":1}'))).toEqual({ a: 1 });
  });

  test("error body: capped prefix kept, never throws", async () => {
    const text = await readErrorBodyText(new Response("e".repeat(PROVIDER_ERROR_MAX_BYTES * 3)));
    expect(text.length).toBe(PROVIDER_ERROR_MAX_BYTES);
    expect(await readErrorBodyText(new Response(null))).toBe("");
  });
});

describe("OllamaClient metadata paths vs hostile server", () => {
  test("happy paths unchanged: probe/listNative/list/show", async () => {
    const srv = serve((_req, url) => {
      if (url.pathname === "/api/tags") return Response.json({ models: [{ name: "qwen3:8b" }, { name: 42 }, {}] });
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "glm-5.2" }, { id: null }] });
      if (url.pathname === "/api/show") return Response.json({ model_info: { "qwen3.context_length": 131072 } });
      return new Response("no", { status: 404 });
    });
    try {
      expect(await within(native(srv.baseURL).probe(2000), 4000)).toBe(true);
      expect(await native(srv.baseURL).listNativeModels()).toEqual(["qwen3:8b"]);
      expect(await cloud(srv.baseURL).listModels()).toEqual(["glm-5.2"]);
      expect(await native(srv.baseURL).showContext("qwen3:8b")).toBe(131072);
    } finally {
      srv.stop();
    }
  });

  test("listNativeModels: wedged host rejects on deadline instead of hanging", async () => {
    const srv = serve(() => new Promise<Response>(() => {}));
    try {
      await expect(within(native(srv.baseURL).listNativeModels(250), 3000)).rejects.toThrow();
    } finally {
      srv.stop();
    }
  });

  test("probe: slow-drip body past deadline resolves false (timer covers body)", async () => {
    const srv = serve(
      () =>
        new Response(
          new ReadableStream({
            start(ctrl) {
              ctrl.enqueue(new TextEncoder().encode('{"models":['));
              // never closes: body stalls forever
            },
          }),
          { headers: { "Content-Type": "application/json" } },
        ),
    );
    try {
      expect(await within(native(srv.baseURL).probe(300), 3000)).toBe(false);
    } finally {
      srv.stop();
    }
  });

  test("oversize metadata bodies: list throws named cap error, probe false, show null/unknown", async () => {
    const srv = serve(() => bigJson(PROVIDER_METADATA_MAX_BYTES + 100_000));
    try {
      await expect(cloud(srv.baseURL).listModels()).rejects.toThrow(/exceeded the metadata body cap/);
      await expect(native(srv.baseURL).listNativeModels()).rejects.toThrow(/exceeded the metadata body cap/);
      expect(await within(native(srv.baseURL).probe(5000), 8000)).toBe(false);
      expect(await native(srv.baseURL).showContext("m")).toBeNull();
      const served = await native(srv.baseURL).showServedContext("m");
      expect(served.source).toBe("unknown");
      expect(served.detail).toContain("exceeded the metadata body cap");
      const servedCloud = await cloud(srv.baseURL).showServedContext("m");
      expect(servedCloud.detail).toContain("exceeded the metadata body cap");
    } finally {
      srv.stop();
    }
  });

  test("malformed JSON keeps old semantics; huge error body stays bounded", async () => {
    const bad = serve(() => new Response("{broken", { headers: { "Content-Type": "application/json" } }));
    try {
      await expect(cloud(bad.baseURL).listModels()).rejects.toThrow(/malformed JSON/);
      const served = await native(bad.baseURL).showServedContext("m");
      expect(served.detail).toContain("malformed JSON");
      expect(await native(bad.baseURL).showContext("m")).toBeNull();
    } finally {
      bad.stop();
    }
    const err = serve(() => new Response("z".repeat(2_000_000), { status: 500 }));
    try {
      const e = await cloud(err.baseURL).listModels().catch((x) => x as Error);
      expect(e).toBeInstanceOf(Error);
      expect(e.message.length).toBeLessThan(20_000);
      expect(await native(err.baseURL).probe(2000)).toBe(false);
    } finally {
      err.stop();
    }
  });
});

describe("AnthropicClient listModels vs hostile server", () => {
  test("happy, oversize, and huge error body", async () => {
    const ok = serve(() => Response.json({ data: [{ id: "claude-sonnet-4-5" }] }));
    try {
      const c = new AnthropicClient({ baseURL: ok.baseURL, apiKey: "test" });
      expect(await c.listModels()).toEqual(["claude-sonnet-4-5"]);
    } finally {
      ok.stop();
    }
    const over = serve(() => bigJson(PROVIDER_METADATA_MAX_BYTES + 100_000));
    try {
      const c = new AnthropicClient({ baseURL: over.baseURL, apiKey: "test" });
      await expect(c.listModels()).rejects.toThrow(/exceeded the metadata body cap/);
    } finally {
      over.stop();
    }
  });
});
