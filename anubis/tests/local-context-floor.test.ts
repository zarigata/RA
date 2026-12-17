// tests/local-context-floor.test.ts — local-lane context-floor assertion
// (ROADMAP 2026-12-09 meta-watch): served context read per local model,
// 64K PROVISIONAL floor judged before a profile binds, refuse/warn BY
// NAME, hostile served values never crash and never silently bind as OK.
// Proof shape: fake Ollama /api/tags + /api/show at 4k refused by name,
// 64k binds.

import { describe, expect, test } from "bun:test";
import {
  OllamaClient,
  parseOllamaShowServedContext,
  parseOpenAIServedContext,
  MAX_SERVED_CONTEXT_TOKENS,
} from "../src/ollama.ts";
import {
  assessLocalContextFloor,
  LOCAL_CONTEXT_FLOOR_TOKENS,
} from "../src/context-limits.ts";

describe("parseOllamaShowServedContext", () => {
  test("Modelfile num_ctx pin is the served window; arch is the ceiling", () => {
    const info = parseOllamaShowServedContext({
      parameters: "temperature 0.7\nnum_ctx 4096\nstop \"<|end|>\"",
      model_info: { "qwen3.context_length": 262144 },
    });
    expect(info.servedTokens).toBe(4096);
    expect(info.pinnedTokens).toBe(4096);
    expect(info.archTokens).toBe(262144);
    expect(info.source).toBe("ollama-parameters");
  });

  test("pin above the architecture ceiling clamps to the ceiling", () => {
    const info = parseOllamaShowServedContext({
      parameters: "num_ctx 999999",
      model_info: { "llama.context_length": 8192 },
    });
    expect(info.servedTokens).toBe(8192);
  });

  test("no pin: architecture ceiling is the honest upper bound", () => {
    const info = parseOllamaShowServedContext({
      model_info: { "llama.context_length": 4096, "llama.embedding_length": 2048 },
    });
    expect(info.servedTokens).toBe(4096);
    expect(info.source).toBe("ollama-model-info");
    expect(info.pinnedTokens).toBeNull();
  });

  test("hostile values are unknown with the field named, never a window", () => {
    for (const payload of [
      { parameters: "num_ctx 0" },
      { parameters: "num_ctx -4096" },
      { parameters: "num_ctx banana" },
      { parameters: `num_ctx ${MAX_SERVED_CONTEXT_TOKENS + 1}` },
      { parameters: 4096 },
      { model_info: { "llama.context_length": 0 } },
      { model_info: { "llama.context_length": -1 } },
      { model_info: { "llama.context_length": "65536" } },
      { model_info: { "llama.context_length": Number.NaN } },
      { model_info: { "llama.context_length": 1e12 } },
      { model_info: "nope" },
      {},
      null,
      "junk",
      [1, 2],
    ]) {
      const info = parseOllamaShowServedContext(payload);
      expect(info.servedTokens).toBeNull();
      expect(info.source).toBe("unknown");
      expect(info.detail).toBeTruthy();
    }
  });

  test("malformed pin does not hide a valid architecture ceiling", () => {
    const info = parseOllamaShowServedContext({
      parameters: "num_ctx banana",
      model_info: { "llama.context_length": 131072 },
    });
    expect(info.servedTokens).toBe(131072);
    expect(info.detail).toContain("num_ctx");
  });
});

describe("parseOpenAIServedContext", () => {
  test("annotation keys read in order; missing entry is unknown", () => {
    expect(parseOpenAIServedContext({ id: "m", max_context_length: 65536 }).servedTokens).toBe(65536);
    expect(parseOpenAIServedContext({ id: "m", context_window: 4096 }).servedTokens).toBe(4096);
    expect(parseOpenAIServedContext({ id: "m" }).servedTokens).toBeNull();
    expect(parseOpenAIServedContext(undefined).detail).toContain("not listed");
  });

  test("hostile annotations are unknown, never trusted", () => {
    for (const v of [0, -4096, "65536", Number.NaN, Number.POSITIVE_INFINITY, 1e12, null, {}]) {
      const info = parseOpenAIServedContext({ id: "m", max_context_length: v });
      expect(info.servedTokens).toBeNull();
      expect(info.detail).toContain("max_context_length");
    }
  });
});

describe("assessLocalContextFloor", () => {
  test("floor constant is the PROVISIONAL 64K", () => {
    expect(LOCAL_CONTEXT_FLOOR_TOKENS).toBe(65536);
  });

  test("4k served refuses by name; 64k binds", () => {
    const refused = assessLocalContextFloor({ model: "tiny:4k", servedTokens: 4096 });
    expect(refused.verdict).toBe("refuse");
    expect(refused.reason).toContain("tiny:4k");
    expect(refused.reason).toContain("4096");
    expect(refused.reason).toContain("65536");
    const bound = assessLocalContextFloor({ model: "big:64k", servedTokens: 65536 });
    expect(bound.verdict).toBe("bind");
    expect(bound.requiredTokens).toBe(65536);
  });

  test("profile budget below the floor lowers required (local-small binds honestly)", () => {
    const a = assessLocalContextFloor({ model: "small", servedTokens: 32768, profileBudgetTokens: 24000 });
    expect(a.verdict).toBe("bind");
    expect(a.requiredTokens).toBe(24000);
    // …but a 4k serve still refuses even the small profile, by name.
    const b = assessLocalContextFloor({ model: "small", servedTokens: 4096, profileBudgetTokens: 24000 });
    expect(b.verdict).toBe("refuse");
    expect(b.requiredTokens).toBe(24000);
  });

  test("unknown served warns by name and binds — never silent OK", () => {
    const a = assessLocalContextFloor({ model: "mystery", servedTokens: null, detail: "host annotates nothing" });
    expect(a.verdict).toBe("warn-unknown");
    expect(a.reason).toContain("mystery");
    expect(a.reason).toContain("unknown");
    expect(a.reason).toContain("host annotates nothing");
    // Zero/negative served is unknown, not a bind.
    expect(assessLocalContextFloor({ model: "m", servedTokens: 0 }).verdict).toBe("warn-unknown");
  });

  test("native pin below floor with arch headroom warns-raised only when RA can raise", () => {
    const raised = assessLocalContextFloor({
      model: "qwen", servedTokens: 4096, archTokens: 262144, raCanRaise: true,
    });
    expect(raised.verdict).toBe("warn-raised");
    expect(raised.reason).toContain("num_ctx");
    // Same numbers, RA cannot raise (OpenAI-compat / non-adaptive): refuse.
    expect(assessLocalContextFloor({
      model: "qwen", servedTokens: 4096, archTokens: 262144, raCanRaise: false,
    }).verdict).toBe("refuse");
    // Arch itself below the floor: nothing to raise into — refuse.
    expect(assessLocalContextFloor({
      model: "old", servedTokens: 4096, archTokens: 4096, raCanRaise: true,
    }).verdict).toBe("refuse");
  });
});

describe("fake Ollama /api/tags + /api/show (ROADMAP proof shape)", () => {
  function startFakeOllama(show: Record<string, unknown> | "malformed" | "http500") {
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/api/tags") {
          return Response.json({ models: [{ name: "tiny:4k" }, { name: "big:64k" }] });
        }
        if (url.pathname === "/api/show") {
          if (show === "malformed") return new Response("{not json", { headers: { "Content-Type": "application/json" } });
          if (show === "http500") return new Response("boom", { status: 500 });
          const body = (await req.json()) as { model?: string };
          const payload = show[body.model ?? ""];
          if (!payload) return new Response("not found", { status: 404 });
          return Response.json(payload);
        }
        return new Response("not found", { status: 404 });
      },
    });
    return { server, url: `http://localhost:${server.port}` };
  }

  test("4k refused by name, 64k binds, served read from show", async () => {
    const { server, url } = startFakeOllama({
      "tiny:4k": { parameters: "num_ctx 4096", model_info: { "llama.context_length": 4096 } },
      "big:64k": { parameters: "num_ctx 65536", model_info: { "qwen3.context_length": 131072 } },
    });
    try {
      const client = OllamaClient.fromLocal(url);
      expect(await client.probe(2000)).toBe(true);
      expect(client.availableModels).toEqual(["tiny:4k", "big:64k"]);
      const tiny = await client.showServedContext("tiny:4k");
      expect(tiny.servedTokens).toBe(4096);
      expect(assessLocalContextFloor({
        model: "tiny:4k", servedTokens: tiny.servedTokens, archTokens: tiny.archTokens, raCanRaise: true,
      }).verdict).toBe("refuse");
      const big = await client.showServedContext("big:64k");
      expect(big.servedTokens).toBe(65536);
      expect(assessLocalContextFloor({
        model: "big:64k", servedTokens: big.servedTokens, archTokens: big.archTokens,
      }).verdict).toBe("bind");
      const missing = await client.showServedContext("nope:1b");
      expect(missing.servedTokens).toBeNull();
      expect(missing.detail).toContain("404");
    } finally {
      server.stop(true);
    }
  });

  test("malformed JSON and HTTP 500 are named unknowns, never crashes", async () => {
    for (const mode of ["malformed", "http500"] as const) {
      const { server, url } = startFakeOllama(mode);
      try {
        const info = await OllamaClient.fromLocal(url).showServedContext("tiny:4k");
        expect(info.servedTokens).toBeNull();
        expect(info.source).toBe("unknown");
        expect(info.detail).toBeTruthy();
        expect(assessLocalContextFloor({
          model: "tiny:4k", servedTokens: info.servedTokens, detail: info.detail,
        }).verdict).toBe("warn-unknown");
      } finally {
        server.stop(true);
      }
    }
  });

  test("unreachable show endpoint is a named unknown", async () => {
    const { server, url } = startFakeOllama({});
    server.stop(true);
    const info = await OllamaClient.fromLocal(url).showServedContext("tiny:4k", 1000);
    expect(info.servedTokens).toBeNull();
    expect(info.detail).toContain("failed");
  });

  test("OpenAI-compat local: annotation is served; unannotated is unknown", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/v1/models") {
          return Response.json({ data: [{ id: "lm-4k", max_context_length: 4096 }, { id: "lm-64k", context_length: 65536 }, { id: "lm-mystery" }] });
        }
        return new Response("nope", { status: 404 });
      },
    });
    try {
      const client = OllamaClient.fromOpenAI(`http://localhost:${server.port}`);
      const low = await client.showServedContext("lm-4k");
      expect(low.servedTokens).toBe(4096);
      expect(assessLocalContextFloor({ model: "lm-4k", servedTokens: low.servedTokens }).verdict).toBe("refuse");
      const ok = await client.showServedContext("lm-64k");
      expect(assessLocalContextFloor({ model: "lm-64k", servedTokens: ok.servedTokens }).verdict).toBe("bind");
      const mystery = await client.showServedContext("lm-mystery");
      expect(mystery.servedTokens).toBeNull();
      expect(mystery.detail).toContain("annotates no context");
    } finally {
      server.stop(true);
    }
  });
});
