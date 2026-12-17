// tests/reasoning-in-history.test.ts — P11.3 residual: live
// enforcement of the reasoning-in-history ablation variable
// (keep|strip). Pure units for resolveReasoningInHistory /
// stripReasoningBlocks / stripReasoningFromHistory, the full agent
// loop against a scripted fake provider (recorded/mocked lane only,
// no live model), and the Anthropic client seam (stored thinking
// blocks re-emitted on keep, withheld + not stored on strip).
//
// Measured entry paths (2026-12-17): inline <think> tags in the
// completion enter history verbatim; Anthropic thinking re-enters
// via the client block store; reasoning_content / Ollama
// message.thinking are never parsed and never enter.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTaskAgent } from "../src/agent.ts";
import {
  REASONING_STRIPPED_MARKER,
  resolveReasoningInHistory,
  stripReasoningBlocks,
  stripReasoningFromHistory,
} from "../src/reasoning-history.ts";
import { AnthropicClient } from "../../anubis/src/anthropic.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

// ---- pure: mode resolution ----

describe("resolveReasoningInHistory", () => {
  test("unset stays unset (not opted in); known modes pass through", () => {
    expect(resolveReasoningInHistory(undefined)).toBeUndefined();
    expect(resolveReasoningInHistory("keep")).toBe("keep");
    expect(resolveReasoningInHistory("strip")).toBe("strip");
  });

  test("hostile/mistyped values are refused by name, never coerced", () => {
    for (const bad of ["banana", "KEEP", "Strip", "", null, 0, true, {}, ["strip"]]) {
      expect(() => resolveReasoningInHistory(bad)).toThrow(/Invalid reasoningInHistory/);
    }
    expect(() => resolveReasoningInHistory("banana")).toThrow(/banana/);
    expect(() => resolveReasoningInHistory("banana")).toThrow(/keep.*strip/);
  });
});

// ---- pure: strip ----

describe("stripReasoningBlocks", () => {
  test("closed think/thinking/reasoning blocks removed, visible content intact", () => {
    const r = stripReasoningBlocks("<think>secret plan</think>\nREAD notes.txt");
    expect(r).toMatchObject({ content: "READ notes.txt", stripped: true });
    expect(r.charsRemoved).toBeGreaterThan(0);
    expect(stripReasoningBlocks("before <thinking type=\"x\">mid</thinking> after").content)
      .toBe("before  after");
    expect(stripReasoningBlocks("<REASONING>loud</REASONING>DONE ok").content).toBe("DONE ok");
    expect(stripReasoningBlocks("<think>a</think>one <think>b</think>two").content).toBe("one two");
  });

  test("no reasoning markup = byte-identical, stripped=false", () => {
    for (const clean of ["READ notes.txt", "", "  spaced  \n\ntext  ", "a < b and c > d"]) {
      const r = stripReasoningBlocks(clean);
      expect(r.content).toBe(clean);
      expect(r.stripped).toBe(false);
      expect(r.charsRemoved).toBe(0);
    }
  });

  test("reasoning-only turn becomes the honest marker, never empty", () => {
    expect(stripReasoningBlocks("<think>only thinking</think>").content)
      .toBe(REASONING_STRIPPED_MARKER);
    expect(stripReasoningBlocks("<think></think>").content).toBe(REASONING_STRIPPED_MARKER);
  });

  test("unclosed reasoning cuts to the tool line, or to end", () => {
    expect(stripReasoningBlocks("<think>rambling\nmore rambling\nREAD notes.txt").content)
      .toBe("READ notes.txt");
    expect(stripReasoningBlocks("visible intro\n<think>never closes").content)
      .toBe("visible intro");
    expect(stripReasoningBlocks("<think>never closes at all").content)
      .toBe(REASONING_STRIPPED_MARKER);
  });

  test("harmony analysis channel and orphan close tags removed", () => {
    const harmony = "<|start|>assistant<|channel|>analysis<|message|>secret<|end|>" +
      "<|start|>assistant<|channel|>final<|message|>READ notes.txt";
    const r = stripReasoningBlocks(harmony);
    expect(r.content).not.toContain("secret");
    expect(r.content).toContain("READ notes.txt");
    expect(stripReasoningBlocks("text</think> more").content).toBe("text more");
    // Nested: first close wins, orphan close cleaned after.
    expect(stripReasoningBlocks("<think>outer <think>inner</think> tail</think>READ x").content)
      .toBe("tailREAD x");
  });

  test("huge reasoning stripped; huge visible content preserved", () => {
    const huge = "s".repeat(200_000);
    const r = stripReasoningBlocks(`<think>${huge}</think>\nDONE ${huge}`);
    expect(r.content).toBe(`DONE ${huge}`);
    expect(r.charsRemoved).toBeGreaterThan(200_000);
  });
});

describe("stripReasoningFromHistory", () => {
  test("assistant turns only; identity kept for untouched; input unmutated", () => {
    const msgs = [
      { role: "user", content: "<think>user quoting tags</think> keep me" },
      { role: "assistant", content: "<think>secret</think>READ a.txt" },
      { role: "assistant", content: "clean turn" },
    ];
    const r = stripReasoningFromHistory(msgs);
    expect(r.strippedTurns).toBe(1);
    expect(r.messages[0]).toBe(msgs[0]);
    expect(r.messages[1]!.content).toBe("READ a.txt");
    expect(r.messages[2]).toBe(msgs[2]);
    expect(msgs[1]!.content).toContain("secret"); // input untouched
    expect(stripReasoningFromHistory([])).toMatchObject({ strippedTurns: 0, charsRemoved: 0 });
  });
});

// ---- full loop against a scripted fake provider ----

interface ChatBody { messages?: Array<{ role: string; content: string }> }

function startFake(script: string[]) {
  const bodies: ChatBody[] = [];
  let n = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "tiny" }] });
      if (url.pathname === "/v1/chat/completions") {
        bodies.push((await req.json()) as ChatBody);
        const step = script[Math.min(n, script.length - 1)]!;
        n++;
        const payload = JSON.stringify({
          model: "tiny",
          choices: [{ delta: { content: step } }],
          usage: { prompt_tokens: 800, completion_tokens: 100, total_tokens: 900 },
        });
        return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://localhost:${server.port}/v1`, bodies };
}

function config(url: string): RaConfig {
  return {
    model: "fakelan/tiny",
    small_model: "fakelan/tiny",
    agent: { thoth: { model: "fakelan/tiny" } },
    provider: { fakelan: { options: { baseURL: url }, models: { tiny: { context: 8192 } } } },
    capability_router: { enabled: false },
    context: { adaptive: true, resume_limit: 2, low_watermark: 0.5, critical_watermark: 0.8 },
  } as RaConfig;
}

const OBJECTIVE = "Read the migration notes and summarize";
const SCRIPT = [
  "<think>SECRET-PLAN-1 decide to read</think>\nREAD notes.txt",
  "<thinking>SECRET-PLAN-2 wrapping up</thinking>\nDONE summarized",
];

async function runLoop(
  opts: { reasoningInHistory?: "keep" | "strip" },
  history?: Array<{ role: "user" | "assistant"; content: string }>,
) {
  const { server, url, bodies } = startFake(SCRIPT);
  const cwd = mkdtempSync(join(tmpdir(), "ra-reasoning-"));
  writeFileSync(join(cwd, "notes.txt"), "migration notes body");
  try {
    const result = await runTaskAgent("thoth", OBJECTIVE, config(url),
      { cwd, ...(history ? { history } : {}) }, {}, { maxSteps: 4, ...opts });
    return { result, bodies };
  } finally { server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
}

const joined = (b: ChatBody) => b.messages!.map((m) => m.content).join("\n");

describe("agent loop reasoning-in-history (fake provider)", () => {
  test("unset: inline reasoning rides into turn-2 history; record unstamped", async () => {
    const { result, bodies } = await runLoop({});
    expect(result.output).toContain("summarized");
    expect(bodies.length).toBe(2);
    expect(joined(bodies[1]!)).toContain("SECRET-PLAN-1");
    expect(joined(bodies[1]!)).toContain("READ notes.txt");
    expect(result.context?.reasoningInHistory).toBeUndefined();
    expect(result.context?.reasoningStripped).toBeUndefined();
  });

  test("keep: explicit current behaviour; record stamps the arm", async () => {
    const { result, bodies } = await runLoop({ reasoningInHistory: "keep" });
    expect(joined(bodies[1]!)).toContain("SECRET-PLAN-1");
    expect(result.context?.reasoningInHistory).toBe("keep");
    expect(result.context?.reasoningStripped).toBeUndefined();
  });

  test("strip: turn-2 history has no reasoning, tool call + tool result intact", async () => {
    const { result, bodies } = await runLoop({ reasoningInHistory: "strip" });
    expect(result.output).toContain("summarized");
    const turn2 = joined(bodies[1]!);
    expect(turn2).not.toContain("SECRET-PLAN-1");
    expect(turn2).toContain("READ notes.txt"); // visible tool call kept
    expect(turn2).toContain("migration notes body"); // tool result kept
    expect(result.context?.reasoningInHistory).toBe("strip");
    expect(result.context?.reasoningStripped).toBe(2); // both turns stripped
  });

  test("strip: seeded history reasoning removed before the first call", async () => {
    const history = [
      { role: "user" as const, content: "earlier ask" },
      { role: "assistant" as const, content: "<think>SEEDED-SECRET</think>earlier answer" },
    ];
    const { result, bodies } = await runLoop({ reasoningInHistory: "strip" }, history);
    expect(joined(bodies[0]!)).not.toContain("SEEDED-SECRET");
    expect(joined(bodies[0]!)).toContain("earlier answer");
    expect(history[1]!.content).toContain("SEEDED-SECRET"); // caller history unmutated
    expect(result.context?.reasoningStripped).toBe(3); // seed + 2 turns
  });

  test("hostile value refused by name before any model call", async () => {
    const { server, url, bodies } = startFake(["DONE never"]);
    const cwd = mkdtempSync(join(tmpdir(), "ra-reasoning-"));
    try {
      await expect(runTaskAgent("thoth", OBJECTIVE, config(url),
        { cwd }, {}, { maxSteps: 4, reasoningInHistory: "banana" as never }))
        .rejects.toThrow(/Invalid reasoningInHistory.*banana/);
      expect(bodies.length).toBe(0);
    } finally { server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });
});

// ---- Anthropic client seam: stored thinking blocks ----

describe("anthropic thinking-block history seam (fake server)", () => {
  function startAnthropicFake() {
    const bodies: Array<Record<string, unknown>> = [];
    const sse = [
      { type: "message_start", message: { model: "claude-test", usage: { input_tokens: 10 } } },
      { type: "content_block_start", index: 0, content_block: { type: "thinking" } },
      { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "ANTHROPIC-SECRET" } },
      { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-1" } },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "text" } },
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "visible answer" } },
      { type: "content_block_stop", index: 1 },
      { type: "message_delta", usage: { output_tokens: 20 } },
      { type: "message_stop" },
    ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        bodies.push((await req.json()) as Record<string, unknown>);
        return new Response(sse, { headers: { "Content-Type": "text/event-stream" } });
      },
    });
    return { server, url: `http://localhost:${server.port}/v1`, bodies };
  }

  const history = [
    { role: "user" as const, content: "first ask" },
    { role: "assistant" as const, content: "visible answer" },
    { role: "user" as const, content: "tool result, continue" },
  ];

  test("keep/unset: stored thinking block re-emitted on the next call", async () => {
    const { server, url, bodies } = startAnthropicFake();
    try {
      const client = new AnthropicClient({ baseURL: url, apiKey: "sk-ant-test" });
      const first = await client.nativeChatStream("claude-test", [{ role: "user", content: "first ask" }]);
      expect(first.content).toBe("visible answer");
      expect(first.thinking).toBe("ANTHROPIC-SECRET");
      await client.nativeChatStream("claude-test", history);
      expect(JSON.stringify(bodies[1])).toContain("ANTHROPIC-SECRET");
      expect(JSON.stringify(bodies[1])).toContain("visible answer");
    } finally { server.stop(true); }
  });

  test("strip: blocks neither re-emitted nor stored (later keep call stays clean)", async () => {
    const { server, url, bodies } = startAnthropicFake();
    try {
      const client = new AnthropicClient({ baseURL: url, apiKey: "sk-ant-test" });
      const first = await client.nativeChatStream("claude-test",
        [{ role: "user", content: "first ask" }], { stripReasoningHistory: true });
      expect(first.content).toBe("visible answer");
      await client.nativeChatStream("claude-test", history, { stripReasoningHistory: true });
      expect(JSON.stringify(bodies[1])).not.toContain("ANTHROPIC-SECRET");
      expect(JSON.stringify(bodies[1])).toContain("visible answer");
      // Not stored: a later unstripped call cannot resurrect it.
      await client.nativeChatStream("claude-test", history);
      expect(JSON.stringify(bodies[2])).not.toContain("ANTHROPIC-SECRET");
    } finally { server.stop(true); }
  });
});
