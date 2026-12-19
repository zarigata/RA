import { describe, expect, test } from "bun:test";
import { toProviderDef, buildProviderConfig, countUsableProviders, type Catalog } from "../src/catalog.ts";

const sample: Catalog = {
  "hpc-ai": {
    id: "hpc-ai",
    name: "HPC-AI",
    api: "https://api.hpc-ai.com/inference/v1",
    env: ["HPC_AI_API_KEY"],
    npm: "@ai-sdk/openai-compatible",
    models: {
      "deepseek/deepseek-v4-flash": { id: "deepseek/deepseek-v4-flash", name: "DeepSeek V4 Flash" },
    },
  },
  "no-api": {
    id: "no-api",
    name: "No API",
    env: ["SOME_KEY"],
    models: {},
  },
  "no-env": {
    id: "no-env",
    name: "No Env",
    api: "https://example.com/v1",
    models: {},
  },
};

describe("models.dev catalog", () => {
  test("toProviderDef converts an OpenAI-compatible provider", () => {
    const def = toProviderDef(sample["hpc-ai"]);
    expect(def).not.toBeNull();
    expect(def!.options.baseURL).toBe("https://api.hpc-ai.com/inference/v1");
    expect(def!.options.apiKey).toBe("{env:HPC_AI_API_KEY}");
    expect(def!.models["deepseek/deepseek-v4-flash"].name).toBe("DeepSeek V4 Flash");
  });

  test("toProviderDef returns null without api or env", () => {
    expect(toProviderDef(sample["no-api"])).toBeNull();
    expect(toProviderDef(sample["no-env"])).toBeNull();
  });

  test("buildProviderConfig only includes usable providers", () => {
    const cfg = buildProviderConfig(sample);
    expect(Object.keys(cfg)).toEqual(["hpc-ai"]);
  });

  test("countUsableProviders counts api+env providers", () => {
    expect(countUsableProviders(sample)).toBe(1);
  });
});

import { fetchCatalog } from "../src/catalog.ts";

const jsonRes = (body: string, status = 200) =>
  new Response(body, { status, headers: { "content-type": "application/json" } });

describe("fetchCatalog offline honesty (W1-m residual)", () => {
  test("parses a fake-fetch catalog, default URL, abort signal passed", async () => {
    let seenUrl = ""; let seenSignal: unknown;
    const cat = await fetchCatalog(undefined, {
      fetchImpl: async (url, init) => { seenUrl = String(url); seenSignal = init?.signal; return jsonRes(JSON.stringify(sample)); },
    });
    expect(seenUrl).toBe("https://models.dev/api.json");
    expect(seenSignal).toBeInstanceOf(AbortSignal);
    expect(Object.keys(cat).sort()).toEqual(["hpc-ai", "no-api", "no-env"]);
  });

  test("HTTP error names status + next step, body never echoed", async () => {
    const err = await fetchCatalog("https://example.test/api.json", {
      fetchImpl: async () => jsonRes("SECRET-BODY-TEXT", 503),
    }).catch((e) => e as Error);
    expect(err.message).toContain("503");
    expect(err.message).toContain("Next:");
    expect(err.message).not.toContain("SECRET-BODY-TEXT");
  });

  test("hanging fetch times out by name even if it ignores the signal", async () => {
    const err = await fetchCatalog("https://example.test/api.json", {
      timeoutMs: 30, fetchImpl: () => new Promise<Response>(() => {}),
    }).catch((e) => e as Error);
    expect(err.message).toContain("timed out after 30ms");
    expect(err.message).toContain("Next:");
  });

  test("stalled body times out by name", async () => {
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode('{"a":')); } });
    const err = await fetchCatalog("https://example.test/api.json", {
      timeoutMs: 30, fetchImpl: async () => new Response(body, { status: 200 }),
    }).catch((e) => e as Error);
    expect(err.message).toContain("timed out after 30ms");
  });

  test("oversize body refused at the cap", async () => {
    const err = await fetchCatalog("https://example.test/api.json", {
      maxBytes: 16, fetchImpl: async () => jsonRes(JSON.stringify(sample)),
    }).catch((e) => e as Error);
    expect(err.message).toContain("exceeds 16 bytes");
    expect(err.message).toContain("Next:");
  });

  test("empty, malformed, and non-object bodies refused by name", async () => {
    for (const body of ["", "not json{", "[1,2]", '"str"', "null", "{}"]) {
      const err = await fetchCatalog("https://example.test/api.json", {
        fetchImpl: async () => jsonRes(body),
      }).catch((e) => e as Error);
      expect(err.message).toContain("catalog");
      expect(err.message).toContain("Next:");
    }
  });

  test("non-object provider entries dropped, object entries kept", async () => {
    const cat = await fetchCatalog("https://example.test/api.json", {
      fetchImpl: async () => jsonRes(JSON.stringify({ good: sample["hpc-ai"], bad: "nope", worse: 42, nil: null })),
    });
    expect(Object.keys(cat)).toEqual(["good"]);
  });

  test("network throw named with bounded cause + next step", async () => {
    const err = await fetchCatalog("https://example.test/api.json", {
      fetchImpl: async () => { throw new Error("getaddrinfo ENOTFOUND " + "x".repeat(500)); },
    }).catch((e) => e as Error);
    expect(err.message).toContain("ENOTFOUND");
    expect(err.message).toContain("Next:");
    expect(err.message.length).toBeLessThan(400);
  });
});
