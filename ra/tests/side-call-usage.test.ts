// tests/side-call-usage.test.ts — ROADMAP 509 residual: tribunal /
// mentor / compaction side-call spend enters the run totals exactly
// once (scripted fake provider + injected transports, mocked +
// labelled — no real model calls).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTaskAgent } from "../src/agent.ts";
import { appendSideCallUsage, type UsageTotals } from "../src/side-call-usage.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

const fresh = (): UsageTotals => ({ tokensIn: 0, tokensOut: 0, costUsd: 0, estimated: false });

describe("appendSideCallUsage (pure)", () => {
  test("reported usage appends exactly, not estimated", () => {
    const t = fresh();
    const r = appendSideCallUsage(t, { model: "fakelan/big", usage: { prompt_tokens: 1000, completion_tokens: 500 }, promptChars: 99999, contentChars: 99999 });
    expect(r).toMatchObject({ tokensIn: 1000, tokensOut: 500, estimated: false });
    expect(t.tokensIn).toBe(1000);
    expect(t.tokensOut).toBe(500);
    expect(t.estimated).toBe(false);
  });

  test("absent usage falls back to chars/4 estimate and flags estimated", () => {
    const t = fresh();
    const r = appendSideCallUsage(t, { model: "fakelan/big", usage: null, promptChars: 400, contentChars: 80 });
    expect(r!.estimated).toBe(true);
    expect(t.tokensIn).toBeGreaterThan(0);
    expect(t.estimated).toBe(true);
  });

  test("hostile usage sanitized: NaN/negative fall back, fractional ceils, huge caps", () => {
    const t = fresh();
    appendSideCallUsage(t, { model: "m", usage: { prompt_tokens: Number.NaN, completion_tokens: -5 }, promptChars: 40, contentChars: 40 });
    expect(t.estimated).toBe(true);
    const t2 = fresh();
    appendSideCallUsage(t2, { model: "m", usage: { prompt_tokens: 1.2, completion_tokens: 1e30 }, promptChars: 0, contentChars: 0 });
    expect(t2.tokensIn).toBe(2);
    expect(t2.tokensOut).toBe(Number.MAX_SAFE_INTEGER);
    expect(Number.isFinite(t2.costUsd)).toBe(true);
  });

  test("no sink is a no-op; repeated calls accumulate (exactly once each)", () => {
    expect(appendSideCallUsage(undefined, { model: "m", usage: { prompt_tokens: 1, completion_tokens: 1 }, promptChars: 0, contentChars: 0 })).toBeNull();
    const t = fresh();
    appendSideCallUsage(t, { model: "m", usage: { prompt_tokens: 10, completion_tokens: 5 }, promptChars: 0, contentChars: 0 });
    appendSideCallUsage(t, { model: "m", usage: { prompt_tokens: 10, completion_tokens: 5 }, promptChars: 0, contentChars: 0 });
    expect(t.tokensIn).toBe(20);
    expect(t.tokensOut).toBe(10);
  });
});

function startProvider() {
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "tiny" }, { id: "big" }] });
      if (url.pathname === "/v1/chat/completions") {
        const body = (await req.json()) as { model?: string; messages?: Array<{ role: string; content: string }> };
        const assistantText = (body.messages ?? []).filter((m) => m.role === "assistant").map((m) => m.content).join("\n");
        const reply = assistantText.includes("WRITE fixed.txt") ? "DONE fixed.txt created" : "WRITE fixed.txt\n```\nfixed\n```";
        const payload = JSON.stringify({ model: body.model, choices: [{ delta: { content: reply } }], usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 } });
        return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://localhost:${server.port}/v1` };
}

function config(url: string, modelReview: boolean): RaConfig {
  return {
    model: "fakelan/tiny",
    small_model: "fakelan/tiny",
    provider: { fakelan: { options: { baseURL: url }, models: { tiny: { context: 32768 }, big: { context: 32768 } } } },
    capability_router: { enabled: false },
    intelligence: {
      mode: "offline",
      tiers: { horus: { model: "fakelan/tiny" }, thoth: { model: "fakelan/big" } },
      cloud: { authorized: true },
      verification: { command: "test -f fixed.txt", ...(modelReview ? { model_review: "thoth" } : {}) },
      routing: { escalation_cooldown_steps: 0 },
    },
  } as RaConfig;
}

describe("tribunal side-call spend in run totals (fake provider)", () => {
  test("model-review usage delta lands in TaskResult tokens exactly once", async () => {
    const { server, url } = startProvider();
    const dirs: string[] = [];
    try {
      const run = async (modelReview: boolean) => {
        const cwd = mkdtempSync(join(tmpdir(), "ra-sidecall-"));
        dirs.push(cwd);
        writeFileSync(join(cwd, "app.txt"), "x\n");
        let transportCalls = 0;
        const result = await runTaskAgent("ptah", "Create fixed.txt so the verification passes", config(url, modelReview), { cwd }, {}, {
          maxSteps: 12,
          tribunalTransport: async (model) => {
            transportCalls++;
            return { model, content: JSON.stringify({ verdict: "pass", findings: [] }), usage: { prompt_tokens: 1000, completion_tokens: 500 } };
          },
        });
        return { result, transportCalls };
      };
      const base = await run(false);
      const reviewed = await run(true);
      expect(base.transportCalls).toBe(0);
      expect(reviewed.transportCalls).toBe(1);
      expect(reviewed.result.tribunal?.modelReview.status).toBe("applied");
      // Same scripted main loop both runs: the only delta is the
      // tribunal side call. Pre-fix this delta was 0 (invisible spend).
      expect((reviewed.result.tokensIn ?? 0) - (base.result.tokensIn ?? 0)).toBe(1000);
      expect((reviewed.result.tokensOut ?? 0) - (base.result.tokensOut ?? 0)).toBe(500);
    } finally {
      server.stop(true);
      for (const d of dirs) rmSync(d, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("wiring pins", () => {
  const agent = readFileSync(join(import.meta.dir, "../src/agent.ts"), "utf-8");
  test("mentor + compaction append through the same helper", () => {
    expect(agent).toContain("const mentorTransport: MentorTransport = async");
    expect(agent).toContain("compactConversationV2(plan, config, ctx.filesWritten ?? [], opts.usageTotals)");
    expect(agent.match(/appendSideCallUsage\(/g)?.length).toBeGreaterThanOrEqual(4);
  });
});
