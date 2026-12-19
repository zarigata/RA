// chat-rate-limit-headers.test.ts — ROADMAP 517 residual: chat-response
// rate-limit headers fold into the provider-reported lane snapshot
// (was probe-only). Pins: parser shapes + hostile drops, fake-gateway
// chat/stream + Anthropic chat carry ChatResult.rateLimit, absent
// headers stay absent, recordLaneFromChat folds cloud-only into the
// model's lane without touching ledger arithmetic or exhaustion.

import { describe, test, expect, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { parseProviderRateLimit } from "../../anubis/src/endpoint-errors.ts";
import { OllamaClient } from "../../anubis/src/ollama.ts";
import { AnthropicClient } from "../../anubis/src/anthropic.ts";
import { LaneLedger, DEFAULT_LANE_WINDOWS, recordLaneFromChat, formatProviderReported } from "../src/usage-lanes.ts";

const RESET = "2026-12-19T04:00:00.000Z";

describe("parseProviderRateLimit", () => {
  test("x-ratelimit-* full set", () => {
    const h = new Headers({
      "x-ratelimit-limit-tokens": "1000000",
      "x-ratelimit-limit-requests": "400",
      "x-ratelimit-remaining-tokens": "812345",
      "x-ratelimit-remaining-requests": "377",
      "x-ratelimit-reset": RESET,
    });
    expect(parseProviderRateLimit(h)).toEqual({
      tokenCap: 1000000, requestCap: 400, remainingTokens: 812345, remainingRequests: 377, resetAt: RESET,
    });
  });

  test("anthropic-ratelimit-* set, epoch-seconds reset", () => {
    const epoch = Math.floor(Date.parse(RESET) / 1000);
    const h = new Headers({
      "anthropic-ratelimit-tokens-limit": "80000",
      "anthropic-ratelimit-tokens-remaining": "79000",
      "anthropic-ratelimit-requests-limit": "50",
      "anthropic-ratelimit-requests-remaining": "49",
      "anthropic-ratelimit-requests-reset": String(epoch),
    });
    expect(parseProviderRateLimit(h)).toEqual({
      tokenCap: 80000, requestCap: 50, remainingTokens: 79000, remainingRequests: 49, resetAt: RESET,
    });
  });

  test("absent / retry-after-only / hostile values yield undefined or drop individually", () => {
    expect(parseProviderRateLimit(new Headers())).toBeUndefined();
    expect(parseProviderRateLimit(undefined)).toBeUndefined();
    // retry-after is error pacing, not a healthy window reset.
    expect(parseProviderRateLimit(new Headers({ "retry-after": "120" }))).toBeUndefined();
    const hostile = new Headers({
      "x-ratelimit-limit-tokens": "-5",
      "x-ratelimit-remaining-tokens": "banana",
      "x-ratelimit-remaining-requests": "1e99",
      "x-ratelimit-limit-requests": "10.9",
      "x-ratelimit-reset": "not-a-date",
    });
    expect(parseProviderRateLimit(hostile)).toEqual({ requestCap: 10 });
  });
});

function fakeGateway(headers: Record<string, string>) {
  return Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname.endsWith("/chat/completions")) {
        return Response.json(
          { model: "minimax-m2.5", choices: [{ message: { content: "hi" } }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } },
          { headers },
        );
      }
      if (url.pathname.endsWith("/messages")) {
        return Response.json(
          { model: "claude-opus-5", content: [{ type: "text", text: "hi" }], usage: { input_tokens: 10, output_tokens: 2 } },
          { headers },
        );
      }
      return new Response("nope", { status: 404 });
    },
  });
}

describe("clients carry rateLimit", () => {
  test("OpenAI-compat chat + Anthropic chat; absent headers stay absent", async () => {
    const srv = fakeGateway({
      "x-ratelimit-remaining-tokens": "5000",
      "x-ratelimit-remaining-requests": "40",
      "anthropic-ratelimit-tokens-remaining": "7000",
      "anthropic-ratelimit-requests-remaining": "41",
    });
    try {
      const cloud = new OllamaClient({ baseURL: `http://127.0.0.1:${srv.port}/v1`, apiKey: "k", kind: "cloud" });
      const res = await cloud.chat("minimax-m2.5", [{ role: "user", content: "hi" }]);
      expect(res.rateLimit).toEqual({ remainingTokens: 5000, remainingRequests: 40 });

      const anth = new AnthropicClient({ baseURL: `http://127.0.0.1:${srv.port}`, apiKey: "k" });
      const ares = await anth.chat("claude-opus-5", [{ role: "user", content: "hi" }]);
      // x-ratelimit-* wins when both families ride one response.
      expect(ares.rateLimit?.remainingTokens).toBe(5000);
    } finally {
      srv.stop(true);
    }
    const bare = fakeGateway({});
    try {
      const cloud = new OllamaClient({ baseURL: `http://127.0.0.1:${bare.port}/v1`, apiKey: "k", kind: "cloud" });
      const res = await cloud.chat("minimax-m2.5", [{ role: "user", content: "hi" }]);
      expect(res.rateLimit).toBeUndefined();
    } finally {
      bare.stop(true);
    }
  });
});

describe("recordLaneFromChat fold", () => {
  test("cloud folds into model lane, labelled, arithmetic + exhaustion untouched; local never folds", () => {
    const dir = tmpTracker.dir("ra-rl-");
    const now = Date.parse("2026-12-19T03:00:00Z");
    const ledger = new LaneLedger(join(dir, "usage-lanes.json"), structuredClone(DEFAULT_LANE_WINDOWS), () => now);
    recordLaneFromChat("feverdream/minimax-m2.5", true, { prompt_tokens: 100, completion_tokens: 50 }, undefined, ledger,
      { remainingTokens: 0, remainingRequests: 3, resetAt: RESET });
    const vol = ledger.state("volume", now);
    expect(vol.providerReported?.remainingTokens).toBe(0);
    expect(vol.providerReported?.remainingRequests).toBe(3);
    expect(formatProviderReported(vol)).toContain("provider-reported:");
    // Ledger arithmetic is RA's own count, not the provider snapshot.
    expect(vol.usedTokens).toBe(150);
    // Healthy response with zero remaining does NOT mark exhaustion.
    expect(vol.capped).toBe(false);
    expect(vol.resetSource).toBe("window");
    // Other lanes untouched.
    expect(ledger.state("leverage", now).providerReported).toBeNull();

    recordLaneFromChat("qwen3-coder:30b", false, { prompt_tokens: 10, completion_tokens: 5 }, undefined, ledger,
      { remainingTokens: 1 });
    expect(ledger.state("local", now).providerReported).toBeNull();

    // Hostile snapshot values drop in recordGatewayCaps, never stored.
    recordLaneFromChat("feverdream/minimax-m2.5", true, null, undefined, ledger,
      { remainingTokens: -9, remainingRequests: Number.NaN } as never);
    expect(ledger.state("volume", now).providerReported?.remainingTokens).toBe(0);
  });

  test("agent call sites pass res.rateLimit (wiring pin)", () => {
    const src = readFileSync(join(import.meta.dir, "../src/agent.ts"), "utf8");
    expect(src.match(/res\.rateLimit/g)?.length).toBeGreaterThanOrEqual(7);
  });
});
