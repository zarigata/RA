// tests/blank-reply-guard.test.ts — P6.4 blank-reply loop guard.
//
// A provider that blanks every reply (content filter, dead route
// answering 2xx-empty) must never make RA blind-retry to the wall
// clock. Consecutive blank completions are a provider-side failure
// class: bounded retries below BLANK_REPLY_BOUND, then fail over to
// the fallback chain or stop by name, with the class named in the
// run record (failure fingerprint + fallback reason + guard field).
// Proven against scripted fake providers (mocked + labelled — no
// real model calls): always-blank primary, blank primary with a
// healthy fallback, and a streak-reset script (blank, blank,
// healthy — the guard must NOT fire).

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BLANK_REPLY_BOUND, isTransientError, runTaskAgent } from "../src/agent.ts";
import { classifyRunFailure } from "../src/failure-fingerprint.ts";
import { blankReplyError, isBlankReplyError, providerEmptyError } from "../../anubis/src/provider-error.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

interface FakeState {
  primaryCalls: number;
  fallbackCalls: number;
  blanksThisStep: number;
}

function sse(content: string, model?: string): Response {
  const payload = JSON.stringify({
    model,
    choices: [{ delta: { content } }],
    usage: { prompt_tokens: 100, completion_tokens: content ? 20 : 0, total_tokens: content ? 120 : 100 },
  });
  return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
}

function startProvider(state: FakeState, script: "always-blank" | "streak-reset") {
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "claude-sonnet-5.5" }, { id: "minimax-m2.5" }] });
      if (url.pathname === "/v1/chat/completions") {
        const body = (await req.json()) as { model?: string; messages?: Array<{ role: string; content: string }> };
        if (body.model === "minimax-m2.5") {
          state.fallbackCalls++;
          return sse("DONE recovered by fallback", body.model);
        }
        state.primaryCalls++;
        if (script === "always-blank") return sse("", body.model);
        // streak-reset: two blanks, then a healthy reply, per step.
        if (state.blanksThisStep < 2) {
          state.blanksThisStep++;
          return sse("", body.model);
        }
        state.blanksThisStep = 0;
        const assistantText = (body.messages ?? []).filter((m) => m.role === "assistant").map((m) => m.content).join("\n");
        if (assistantText.includes("WRITE fixed.txt")) return sse("DONE fixed.txt created", body.model);
        return sse("WRITE fixed.txt\n```\nfixed\n```", body.model);
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://localhost:${server.port}/v1` };
}

function guardConfig(url: string, withFallback: boolean): RaConfig {
  return {
    model: "fakelan/claude-sonnet-5.5",
    small_model: "fakelan/claude-sonnet-5.5",
    agent: { ptah: { model: "fakelan/claude-sonnet-5.5" } },
    provider: {
      fakelan: {
        options: { baseURL: url },
        models: { "claude-sonnet-5.5": { context: 200_000 }, "minimax-m2.5": { context: 200_000 } },
      },
    },
    fallbacks: { models: { "fakelan/claude-sonnet-5.5": withFallback ? ["fakelan/minimax-m2.5"] : [] } },
    capability_router: { enabled: false },
    context: { adaptive: false },
  } as RaConfig;
}

describe("blank-reply classification (unit)", () => {
  test("bound is 3 consecutive blanks; below-bound retries, at-bound stops", () => {
    expect(BLANK_REPLY_BOUND).toBe(3);
    const below = blankReplyError("m", 1, BLANK_REPLY_BOUND);
    const at = blankReplyError("m", BLANK_REPLY_BOUND, BLANK_REPLY_BOUND);
    expect(isTransientError(below)).toBe(true);
    expect(below.retryable).toBe(true);
    expect(isTransientError(at)).toBe(false);
    expect(at.retryable).toBe(false);
    expect(at.message).toContain("blank-reply guard bound reached");
  });

  test("every blank shape classifies: typed, client empty-payload, legacy", () => {
    expect(isBlankReplyError(blankReplyError("m", 2, 3))).toBe(true);
    expect(isBlankReplyError(providerEmptyError("Empty response from m; type=text/event-stream"))).toBe(true);
    expect(isBlankReplyError(new Error("Empty response from m"))).toBe(true);
    expect(isBlankReplyError(new Error("chatStream 401: Invalid gateway token"))).toBe(false);
    expect(classifyRunFailure("Blank reply from m: provider returned an empty completion (3/3 consecutive blank replies)")).toBe("provider-error");
  });
});

describe("blank-reply guard (scripted fake provider)", () => {
  test("always-blank primary fails over inside the bound, class named in the record", async () => {
    const state: FakeState = { primaryCalls: 0, fallbackCalls: 0, blanksThisStep: 0 };
    const { server, url } = startProvider(state, "always-blank");
    const cwd = mkdtempSync(join(tmpdir(), "ra-blank-failover-"));
    try {
      const result = await runTaskAgent("ptah", "Say done", guardConfig(url, true), { cwd }, {}, 6);
      expect(result.output).toContain("recovered by fallback");
      // Bounded: the primary was retried only up to the guard bound,
      // never blind-retried past it.
      expect(state.primaryCalls).toBe(BLANK_REPLY_BOUND);
      expect(state.fallbackCalls).toBeGreaterThan(0);
      // Class named in the record: fallback reason + fingerprint + guard field.
      expect(result.fallbacks?.length).toBe(1);
      expect(result.fallbacks![0]!.reason).toContain("Blank reply");
      expect(result.fallbacks![0]!.reason).toContain("blank-reply guard bound reached");
      expect(result.blankReplyGuard).toEqual({ bound: BLANK_REPLY_BOUND, replies: BLANK_REPLY_BOUND, maxStreak: BLANK_REPLY_BOUND });
      const fp = result.failureFingerprints?.find((f) => f.cls === "provider-error");
      expect(fp).toBeDefined();
      expect(fp!.signature).toContain("blank reply");
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("always-blank with no fallback stops by name inside the bound", async () => {
    const state: FakeState = { primaryCalls: 0, fallbackCalls: 0, blanksThisStep: 0 };
    const { server, url } = startProvider(state, "always-blank");
    const cwd = mkdtempSync(join(tmpdir(), "ra-blank-stop-"));
    try {
      let message = "";
      try {
        await runTaskAgent("ptah", "Say done", guardConfig(url, false), { cwd }, {}, 6);
      } catch (e) {
        message = e instanceof Error ? e.message : String(e);
      }
      expect(message).toContain("Blank reply");
      expect(message).toContain("blank-reply guard bound reached");
      expect(state.primaryCalls).toBe(BLANK_REPLY_BOUND);
      expect(state.fallbackCalls).toBe(0);
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("streak resets on a healthy completion: blank,blank,healthy never trips the guard", async () => {
    const state: FakeState = { primaryCalls: 0, fallbackCalls: 0, blanksThisStep: 0 };
    const { server, url } = startProvider(state, "streak-reset");
    const cwd = mkdtempSync(join(tmpdir(), "ra-blank-reset-"));
    try {
      const result = await runTaskAgent("ptah", "Create fixed.txt", guardConfig(url, true), { cwd }, {}, 8);
      expect(result.status ?? "done").toBe("done");
      expect(result.fallbacks ?? []).toEqual([]);
      expect(state.fallbackCalls).toBe(0);
      expect(result.blankReplyGuard?.maxStreak).toBe(2);
      expect(result.blankReplyGuard?.replies).toBeGreaterThanOrEqual(4);
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
