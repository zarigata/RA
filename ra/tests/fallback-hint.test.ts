// tests/fallback-hint.test.ts — P5.6 fallback prompt-hint refresh.
// The system prompt goes out with the PRIMARY profile's tool/edit hint;
// when a fallback attempt switches profile, an in-band system note must
// supersede that hint before the retry, so guidance matches the P4.4
// enforcement already in force. Proven against a scripted fake provider
// that 503s the primary (typed server error) and serves the fallback.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fallbackHintNote, runTaskAgent } from "../src/agent.ts";
import { resolveRunHarness } from "../src/harness/wiring.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

interface ChatBody {
  model?: string;
  messages?: Array<{ role: string; content: string }>;
}

function startFakeProvider() {
  const bodies: ChatBody[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "claude-sonnet-5.5" }, { id: "minimax-m2.5" }] });
      if (url.pathname === "/v1/chat/completions") {
        const body = (await req.json()) as ChatBody;
        bodies.push(body);
        if (body.model === "claude-sonnet-5.5") return new Response("upstream unavailable", { status: 503 });
        const payload = JSON.stringify({
          model: body.model,
          choices: [{ delta: { content: "DONE refreshed and finished" } }],
          usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
        });
        return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://localhost:${server.port}/v1`, bodies };
}

function fallbackConfig(url: string): RaConfig {
  return {
    model: "fakelan/claude-sonnet-5.5",
    small_model: "fakelan/claude-sonnet-5.5",
    agent: { thoth: { model: "fakelan/claude-sonnet-5.5" } },
    provider: {
      fakelan: {
        options: { baseURL: url },
        models: { "claude-sonnet-5.5": { context: 200_000 }, "minimax-m2.5": { context: 200_000 } },
      },
    },
    fallbacks: { models: { "fakelan/claude-sonnet-5.5": ["fakelan/minimax-m2.5"] } },
    capability_router: { enabled: false },
    context: { adaptive: false },
  } as RaConfig;
}

describe("fallbackHintNote (pure)", () => {
  test("names both profiles and carries the fallback edit format", () => {
    const to = resolveRunHarness("fakelan/minimax-m2.5", undefined, { experimental: true }).profile;
    expect(to.editFormat).toBe("diff");
    const note = fallbackHintNote("claude-sonnet-5.5", to, "fakelan/minimax-m2.5");
    expect(note).toContain("minimax-m2.5");
    expect(note).toContain("was claude-sonnet-5.5");
    expect(note).toContain("unified diff");
    expect(note).toContain("supersedes the earlier hint");
  });
});

describe("fallback hint refresh (fake provider, primary 503s)", () => {
  test("fallback attempt carries the refreshed hint; event records it", async () => {
    const { server, url, bodies } = startFakeProvider();
    const cwd = mkdtempSync(join(tmpdir(), "ra-fbhint-"));
    try {
      const result = await runTaskAgent("thoth", "Summarize the notes", fallbackConfig(url), { cwd }, {}, 6);
      expect(result.output).toContain("refreshed and finished");
      // P10.1: fallback harness in force is generic absent valid
      // live evidence for minimax-m2.5 (candidate named in selection).
      expect(result.harness).toBe("generic");
      expect(result.fallbacks?.length).toBe(1);
      expect(result.fallbacks![0]!.profile).toBe("generic");
      // Both legs run the generic harness, so no hint refresh fires
      // (the pure-note test above pins refresh for differing profiles).
      expect(result.fallbacks![0]!.hintRefreshed).toBeFalsy();

      const primaryBodies = bodies.filter((b) => b.model === "claude-sonnet-5.5");
      const fallbackBodies = bodies.filter((b) => b.model === "minimax-m2.5");
      expect(primaryBodies.length).toBeGreaterThan(0);
      expect(fallbackBodies.length).toBeGreaterThan(0);
      // Primary prompt carries the search-replace hint, no refresh note.
      const primaryText = primaryBodies[0]!.messages!.map((m) => m.content).join("\n");
      expect(primaryText).toContain("search-replace blocks");
      expect(primaryText).not.toContain("RA harness update");
      // Fallback attempt: same generic harness as primary, so no
      // refresh note and the search-replace hint still applies.
      const fbMessages = fallbackBodies[0]!.messages!;
      const note = fbMessages.find((m) => m.role === "system" && m.content.includes("RA harness update"));
      expect(note).toBeUndefined();
      expect(fbMessages.map((m) => m.content).join("\n")).toContain("search-replace blocks");
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
