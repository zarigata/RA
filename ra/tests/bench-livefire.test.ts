// P6.1 live-fire tests: bench live against a fake feverdream-style
// gateway. The gateway accepts SERVED alias ids but echoes the
// CANONICAL model name in response frames — the exact shape that
// broke the captain's first live cell (RA adopted the echo as the
// next request's model -> 400 "Unknown model", then fell back to
// the Ollama small path). These tests pin: wire model stays the
// served id across steps, profile stays forced, generic leg sends
// the served id too, provider failures fail cells (not the wave),
// explicit selections never substitute, gateway fallbacks never
// leave the provider, and codder identity suspicion labels fire.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { liveLane, runBench } from "../src/bench/run.ts";
import { probeProvider } from "../src/provider-probe.ts";
import { pickClientForModel, resolveModelFallbacks, type ProviderDef } from "../../anubis/src/ollama.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

const ALIAS_TO_CANON: Record<string, string> = {
  "glm-coding-plan-flash": "glm-5.3-flash",
  "glm-coding-plan": "glm-5.3",
  "codder-claude-opus-5-5": "claude-opus-5-5",
  "qwen4": "qwen4-35b-a3b",
};

interface FakeGateway {
  baseURL: string;
  wireModels: string[];
  stop: () => void;
}

function startGateway(opts: { failChat?: number } = {}): FakeGateway {
  const wireModels: string[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") {
        return Response.json({
          data: Object.keys(ALIAS_TO_CANON).map((id) => ({
            id,
            owned_by: id.startsWith("codder") ? "codder" : "feverdream",
            ...(id.startsWith("codder") ? { context_length: 156000 } : {}),
          })),
        });
      }
      if (url.pathname === "/v1/chat/completions") {
        const body = (await req.json()) as { model: string };
        wireModels.push(body.model);
        if (opts.failChat) {
          return Response.json({ error: { message: "upstream exploded" } }, { status: opts.failChat });
        }
        const canon = ALIAS_TO_CANON[body.model];
        if (!canon) {
          return Response.json({ error: { message: `Unknown model: ${body.model}` } }, { status: 400 });
        }
        const frame = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
        const sse =
          frame({ model: canon, choices: [{ delta: { content: "DONE fake gateway reply" }, finish_reason: null }] }) +
          frame({ model: canon, choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }) +
          "data: [DONE]\n\n";
        return new Response(sse, { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { baseURL: `http://127.0.0.1:${server.port}/v1`, wireModels, stop: () => server.stop(true) };
}

function gatewayConfig(baseURL: string): RaConfig {
  const real = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "anubis", "ra.json"), "utf-8")) as RaConfig;
  const cfg = structuredClone(real) as RaConfig & { provider: Record<string, { options: { baseURL: string; apiKey: string } }> };
  cfg.provider.feverdream!.options.baseURL = baseURL;
  return cfg as RaConfig;
}

const ENV = { FEVERDREAM_TOKEN: "dummy-token" };

describe("bench live wire-model pinning (P6.1)", () => {
  test("canonical echo never becomes the next request's model; profile + generic legs send the served id", async () => {
    const gw = startGateway();
    try {
      const cfg = gatewayConfig(gw.baseURL);
      const { rows } = await runBench({
        suite: "tb",
        model: "feverdream/glm-coding-plan-flash",
        profileIds: ["glm-5.3-flash", "generic"],
        runs: 1,
        live: true,
        lane: liveLane(cfg, ENV),
        taskIds: ["tb-csv-transform"],
        writeArtifacts: false,
      });
      expect(rows.length).toBe(2);
      expect(rows.map((r) => r.profileId).sort()).toEqual(["generic", "glm-5.3-flash"]);
      // Every wire request carried the served alias — never the
      // canonical echo (glm-5.3-flash), never a fallback model.
      expect(gw.wireModels.length).toBeGreaterThanOrEqual(2);
      for (const m of gw.wireModels) expect(m).toBe("glm-coding-plan-flash");
      // Rows record the served model id for attribution.
      for (const r of rows) expect(r.model).toBe("feverdream/glm-coding-plan-flash");
    } finally {
      gw.stop();
    }
  }, 120_000);

  test("provider 500 fails the cell honestly; the wave completes and never swaps models", async () => {
    const gw = startGateway({ failChat: 500 });
    try {
      const cfg = gatewayConfig(gw.baseURL);
      const { rows, summary } = await runBench({
        suite: "tb",
        model: "feverdream/glm-coding-plan-flash",
        profileIds: ["glm-5.3-flash"],
        runs: 1,
        live: true,
        lane: liveLane(cfg, ENV),
        taskIds: ["tb-csv-transform"],
        writeArtifacts: false,
      });
      expect(rows.length).toBe(1);
      expect(rows[0]!.pass).toBe(false);
      expect(rows[0]!.verifyError ?? "").toContain("500");
      expect(summary.rows).toBe(1);
      for (const m of gw.wireModels) expect(m).toBe("glm-coding-plan-flash");
    } finally {
      gw.stop();
    }
  }, 120_000);
});

describe("explicit provider selection (P6.1)", () => {
  test("pickClientForModel sends the bare served id even when /models lists canonicals + fallbacks", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/v1/models") {
          return Response.json({ data: [{ id: "glm-5.3-flash" }, { id: "glm-5.2" }, { id: "gpt-oss:120b" }] });
        }
        return new Response("nf", { status: 404 });
      },
    });
    try {
      const providers: Record<string, ProviderDef> = {
        feverdream: { options: { baseURL: `http://127.0.0.1:${server.port}/v1`, apiKey: "dummy" } },
      };
      const picked = await pickClientForModel("feverdream/glm-coding-plan-flash", {}, providers);
      expect(picked.model).toBe("glm-coding-plan-flash");
    } finally {
      server.stop(true);
    }
  });

  test("gateway fallbacks stay inside the provider — never Ollama small path", () => {
    const providers: Record<string, ProviderDef> = {
      feverdream: {
        options: { baseURL: "https://ia.feverdream.cloud/v1", apiKey: "x" },
        models: { "glm-coding-plan-flash": {}, "glm-coding-plan": {}, "qwen4": {} },
      },
    };
    const chain = resolveModelFallbacks("feverdream/glm-coding-plan-flash", undefined, providers);
    expect(chain).toEqual(["feverdream/glm-coding-plan", "feverdream/qwen4"]);
    for (const m of chain) expect(m).not.toMatch(/ollama|gemma/);
    // User-configured cross-provider entries are filtered out for gateway primaries.
    const filtered = resolveModelFallbacks(
      "feverdream/glm-coding-plan-flash",
      { models: { "feverdream/glm-coding-plan-flash": ["ollama-lan/qwen3.8:latest", "feverdream/qwen4"] } },
      providers,
    );
    expect(filtered).toEqual(["feverdream/qwen4"]);
  });
});

describe("codder identity (P6.1)", () => {
  test("probe labels codder-claude suspicion + assumption; leverage lane; opus profile", async () => {
    const fetchFn = async () =>
      Response.json({
        data: [
          { id: "codder-claude-opus-5-5", owned_by: "codder", context_length: 156000 },
          { id: "glm-coding-plan-flash", owned_by: "feverdream" },
        ],
      });
    const config = {
      provider: {
        feverdream: {
          options: { baseURL: "https://ia.feverdream.cloud/v1", apiKey: "{env:FEVERDREAM_TOKEN}" },
          identity: { assume: { "codder-claude-opus-5-5": "claude-opus-5.5" } },
        },
      },
    };
    const result = await probeProvider("feverdream", config, ENV, { fetchFn: fetchFn as typeof fetch, writeMap: false });
    const opus = result.models.find((m) => m.id === "codder-claude-opus-5-5")!;
    expect(opus.profileId).toBe("claude-opus-5.5");
    expect(opus.source).toBe("assumed");
    expect(opus.lane).toBe("leverage");
    expect(opus.identity?.assumed).toBe("claude-opus-5.5");
    expect(opus.identity?.suspected ?? "").toContain("suspected");
    const glm = result.models.find((m) => m.id === "glm-coding-plan-flash")!;
    expect(glm.profileId).toBe("glm-5.3-flash");
    expect(glm.lane).toBe("volume");
    expect(glm.identity).toBeUndefined();
  });
});
