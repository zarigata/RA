// tests/defaults-discipline.test.ts — P6.4 April-proofing.
//
// Anthropic's April regression changed no model: effort default
// high→medium, a cleanup bug deleted thinking history every turn,
// and a verbosity-cap prompt hurt coding. RA pins all three:
// 1. defaults snapshot/diff — a silent default change exits 1.
// 2. effort is explicit per profile+role and mapped to providers.
// 3. thinking history survives every turn (trimmed only at
//    compaction/resume boundaries, never per-turn).
// 4. builder prompts carry no verbosity caps (lint).

import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  diffDefaults,
  profileDefaults,
  profileDefaultsFingerprint,
  readDefaultsSnapshot,
  takeDefaultsSnapshot,
  writeDefaultsSnapshot,
} from "../src/harness/defaults.ts";
import { effortFor, providerEffortParams, resolveRunHarness } from "../src/harness/wiring.ts";
import { listHarnessProfiles } from "../src/harness/matrix.ts";
const HARNESS_MATRIX = listHarnessProfiles();
import { AnthropicClient } from "../../anubis/src/anthropic.ts";

describe("defaults snapshot/diff", () => {
  test("fresh snapshot diffs clean against the live matrix", () => {
    const snap = takeDefaultsSnapshot("test");
    const { changes, added, removed } = diffDefaults(snap);
    expect(changes).toEqual([]);
    expect(added).toEqual([]);
    expect(removed).toEqual([]);
  });

  test("a silent effort change is caught by name", () => {
    const snap = takeDefaultsSnapshot("test");
    const target = HARNESS_MATRIX[0]!;
    snap.profiles[target.id] = { ...snap.profiles[target.id]!, reasoning: "low" };
    const { changes } = diffDefaults(snap);
    expect(changes.some((c) => c.profileId === target.id && c.field === "reasoning")).toBe(true);
  });

  test("compaction threshold drift is caught (nested field)", () => {
    const snap = takeDefaultsSnapshot("test");
    const target = HARNESS_MATRIX.find((p) => p.id === "claude-opus-5.5")!;
    snap.profiles[target.id]!.compaction.thresholdFrac = 0.9;
    const { changes } = diffDefaults(snap);
    expect(changes.some((c) => c.field === "compaction.thresholdFrac" && c.from === 0.9)).toBe(true);
  });

  test("snapshot round-trips through disk with rationale", () => {
    const root = mkdtempSync(join(tmpdir(), "ra-defaults-"));
    try {
      const { mkdirSync } = require("node:fs") as typeof import("node:fs");
      mkdirSync(join(root, "benchmarks"), { recursive: true });
      writeDefaultsSnapshot(root, "bench test-run");
      const back = readDefaultsSnapshot(root)!;
      expect(back.rationale).toBe("bench test-run");
      expect(Object.keys(back.profiles).length).toBe(HARNESS_MATRIX.length);
      expect(profileDefaultsFingerprint(HARNESS_MATRIX[0]!)).toBe(JSON.stringify(profileDefaults(HARNESS_MATRIX[0]!)));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("effort surface", () => {
  test("leverage roles floor at high; volume cloud floors at medium; local keeps profile", () => {
    const mid = resolveRunHarness("qwen3-32b").profile;
    expect(effortFor(mid, "planner").level).toBe("high");
    expect(effortFor(mid, "synthesis").level).toBe("high");
    expect(effortFor(mid, "builder").level).toBe("medium");
    const local = resolveRunHarness("qwen3-8b", undefined, { experimental: true }).profile;
    expect(effortFor(local, "builder").level).toBe(local.reasoning);
    const frontier = resolveRunHarness("claude-opus-5.5", undefined, { experimental: true }).profile;
    // Volume work never drops below the profile's own reasoning.
    expect(effortFor(frontier, "builder").level).toBe(frontier.reasoning);
    expect(effortFor(frontier, "builder").level).toBe("max");
  });

  test("provider mapping: anthropic budget, openai-compat effort, ollama think, unknown labelled", () => {
    const dec = (level: "none" | "low" | "medium" | "high" | "max") => ({ level, workClass: "volume" as const, label: level });
    expect(providerEffortParams(dec("high"), "anthropic").params).toEqual({ thinking: { type: "enabled", budget_tokens: 16384 } });
    expect(providerEffortParams(dec("none"), "anthropic").params).toEqual({});
    expect(providerEffortParams(dec("max"), "openai-compat").params).toEqual({ reasoning_effort: "high" });
    expect(providerEffortParams(dec("medium"), "openai-compat").params).toEqual({ reasoning_effort: "medium" });
    expect(providerEffortParams(dec("high"), "ollama").params).toEqual({ think: true });
    const unk = providerEffortParams(dec("high"), "unknown");
    expect(unk.supported).toBe(false);
    expect(unk.label).toContain("recorded only");
  });
});

// ------------------------------------------------ thinking-history invariant

function anthropicSse(thinking: string, text: string): string {
  const ev = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  return [
    ev("message_start", { type: "message_start", message: { id: "msg_1", usage: { input_tokens: 10, output_tokens: 1 } } }),
    ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }),
    ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking } }),
    ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-abc" } }),
    ev("content_block_stop", { type: "content_block_stop", index: 0 }),
    ev("content_block_start", { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }),
    ev("content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "text_delta", text } }),
    ev("content_block_stop", { type: "content_block_stop", index: 1 }),
    ev("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 20 } }),
    ev("message_stop", { type: "message_stop" }),
  ].join("");
}

describe("thinking-history invariant (April bug pin)", () => {
  test("thinking blocks ride every follow-up turn, never deleted per-turn", async () => {
    const requests: Array<Record<string, unknown>> = [];
    let turn = 0;
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname.endsWith("/v1/messages")) {
          requests.push((await req.json()) as Record<string, unknown>);
          turn++;
          return new Response(anthropicSse(`reasoning for turn ${turn}`, `READ file${turn}.ts`), {
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        return new Response("not found", { status: 404 });
      },
    });
    try {
      const client = new AnthropicClient({ baseURL: `http://localhost:${server.port}/v1`, apiKey: "test-key" });
      const messages: Array<{ role: "user" | "assistant"; content: string }> = [{ role: "user", content: "Task: read files" }];
      for (let t = 1; t <= 3; t++) {
        const res = await client.nativeChatStream("claude-opus-5.5", messages, { thinkingBudget: 16384, maxTokens: 24576 });
        expect(res.content).toBe(`READ file${t}.ts`);
        messages.push({ role: "assistant", content: res.content });
        messages.push({ role: "user", content: `Tool result:\ncontents ${t}\nContinue.` });
      }
      expect(requests.length).toBe(3);
      // Effort surface: the budget rides the wire.
      expect((requests[0]!.thinking as { budget_tokens: number }).budget_tokens).toBe(16384);
      // Turn 2 request re-sends turn 1's thinking block.
      const req2 = JSON.stringify(requests[1]);
      expect(req2).toContain("reasoning for turn 1");
      // Turn 3 still carries turn 1 AND turn 2 thinking — the April
      // cleanup bug deleted earlier thinking every turn; RA must not.
      const req3 = JSON.stringify(requests[2]);
      expect(req3).toContain("reasoning for turn 1");
      expect(req3).toContain("reasoning for turn 2");
    } finally {
      server.stop(true);
    }
  }, 30_000);
});

// ------------------------------------------------ prompt lint

const VERBOSITY_CAPS: RegExp[] = [
  /\bbe (brief|concise|terse)\b/i,
  /\bkeep (it|your )?(responses?|answers?|output|replies) (short|brief|concise)\b/i,
  /\bat most \d+ (words|lines|characters|sentences)\b/i,
  /\bno more than \d+ (words|lines|characters)\b/i,
  /\b(limit|cap) your (response|answer|output)\b/i,
  /\b\d+ (word|line|character) limit\b/i,
  /\bshort(er)? (responses?|answers?|replies)\b/i,
];

describe("prompt lint: no verbosity caps on work output", () => {
  test("builder-role prompts are cap-free", () => {
    const agentsRoot = join(import.meta.dir, "..", "..", "anubis", ".anubis", "agents");
    // Summary-schema prompts are excluded by design (a summary's
    // section budget is its schema, not a work-output cap).
    const SUMMARY_PROMPTS = new Set(["compaction.md"]);
    const files = readdirSync(agentsRoot)
      .filter((f) => f.endsWith(".md") && !SUMMARY_PROMPTS.has(f))
      .map((f) => join(agentsRoot, f));
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      for (const re of VERBOSITY_CAPS) {
        expect(re.test(text), `${f} trips verbosity-cap lint ${re}`).toBe(false);
      }
    }
  });

  test("runner system strings are cap-free (summary requests excluded by scope)", () => {
    const src = readFileSync(join(import.meta.dir, "..", "src", "agent.ts"), "utf8");
    // "short summary" (DONE) is a summary request, not a work cap —
    // the patterns above deliberately do not match it.
    for (const re of VERBOSITY_CAPS) {
      expect(re.test(src), `agent.ts trips verbosity-cap lint ${re}`).toBe(false);
    }
  });
});
