import { describe, expect, test } from "bun:test";
import {
  AnthropicClient,
  DEFAULT_ANTHROPIC_MODELS,
  MAX_ANTHROPIC_IMAGES_PER_MESSAGE,
  MAX_ANTHROPIC_MESSAGE_CHARS,
  MAX_ANTHROPIC_MESSAGES,
  MAX_ANTHROPIC_RESPONSE_BLOCKS,
  buildAnthropicRequest,
  hasAnthropicKey,
  mapAnthropicResponse,
  parseAnthropicEvent,
  resolveAnthropicClient,
  toAnthropicPayload,
  validateThinkingBudget,
} from "../src/anthropic.ts";

// W1-m entry bounds (PROVISIONAL, 2026-12-26): hostile probe pre-fix found
// hasAnthropicKey/toAnthropicPayload/buildAnthropicRequest/mapAnthropicResponse/
// parseAnthropicEvent/resolveAnthropicClient/fromEnv raw-threw TypeErrors on
// null/junk input, junk entries (null messages, bogus roles, null images,
// null content blocks) threw or passed to the wire, counts/chars were
// unbounded (1e6 messages, 5e6-char content, 1e5 images, 1e6 blocks,
// 5e6-char SSE token, 1e6-char error echo), junk usage produced a "5-3"
// total, NaN/Infinity usage and 1e9 temperature passed through, negative
// block indexes / string token counts passed through, whitespace/placeholder
// keys counted as usable, and DEFAULT_ANTHROPIC_MODELS was mutable/aliased.
// Sane output is byte-identical (existing anthropic-client suite pins it).

describe("anthropic entry bounds", () => {
  test("hasAnthropicKey: junk env/key is no key, never throws", () => {
    for (const junk of [null, undefined, 42, "x", []]) {
      expect(hasAnthropicKey(junk as never)).toBe(false);
    }
    for (const junk of [42, null, {}, "   ", " sk-ant-... ", "sk-ant-", "k".repeat(100_000)]) {
      expect(hasAnthropicKey({ ANTHROPIC_API_KEY: junk } as never)).toBe(false);
    }
    expect(hasAnthropicKey({ ANTHROPIC_API_KEY: "sk-ant-real" })).toBe(true);
    expect(hasAnthropicKey({ ANTHROPIC_API_KEY: " sk-ant-real " })).toBe(true);
  });

  test("toAnthropicPayload: junk input degrades to the empty-transcript shape", () => {
    for (const junk of [null, undefined, "hi", 42, {}]) {
      expect(toAnthropicPayload(junk as never)).toEqual({
        system: undefined,
        messages: [{ role: "user", content: "(continue)" }],
      });
    }
    const evil = new Proxy([], { get() { throw new Error("boom"); } });
    expect(() => toAnthropicPayload(evil as never)).not.toThrow();
  });

  test("toAnthropicPayload: junk entries and bogus roles drop, sane turns keep", () => {
    const p = toAnthropicPayload([
      null, 42, "x", {},
      { role: "bogus", content: "nope" },
      { role: "user", content: 42 },
      { role: "system", content: 42 },
      { role: "user", content: "keep" },
    ] as never);
    expect(p.system).toBeUndefined();
    expect(p.messages).toEqual([{ role: "user", content: "keep" }]);
  });

  test("toAnthropicPayload: message count and content chars are capped", () => {
    const many = Array.from({ length: MAX_ANTHROPIC_MESSAGES + 500 }, (_, i) => ({
      role: i % 2 ? "assistant" as const : "user" as const,
      content: `m${i}`,
    }));
    const p = toAnthropicPayload(many);
    const total = p.messages.reduce(
      (n, m) => n + (typeof m.content === "string" ? m.content.split("\n\n").length : 1), 0);
    expect(total).toBeLessThanOrEqual(MAX_ANTHROPIC_MESSAGES);
    const big = toAnthropicPayload([{ role: "user", content: "x".repeat(MAX_ANTHROPIC_MESSAGE_CHARS + 1000) }]);
    expect((big.messages[0]!.content as string).length).toBe(MAX_ANTHROPIC_MESSAGE_CHARS);
    const sys = toAnthropicPayload([
      { role: "system", content: "s".repeat(MAX_ANTHROPIC_MESSAGE_CHARS + 1000) },
      { role: "user", content: "hi" },
    ]);
    expect(sys.system!.length).toBe(MAX_ANTHROPIC_MESSAGE_CHARS);
  });

  test("toAnthropicPayload: junk images drop, image count/data capped", () => {
    const p = toAnthropicPayload([{
      role: "user", content: "hi",
      images: [null, 42, {}, { mime: 42, dataBase64: "AA" }, { mime: "image/png" },
        { mime: "image/png", dataBase64: "AA" }],
    }] as never);
    const blocks = p.messages[0]!.content as Array<{ type: string }>;
    expect(blocks.filter((b) => b.type === "image")).toHaveLength(1);
    const many = toAnthropicPayload([{
      role: "user", content: "hi",
      images: Array.from({ length: MAX_ANTHROPIC_IMAGES_PER_MESSAGE + 50 },
        () => ({ mime: "image/png", dataBase64: "AA" })),
    }]);
    const mb = many.messages[0]!.content as Array<{ type: string }>;
    expect(mb.filter((b) => b.type === "image")).toHaveLength(MAX_ANTHROPIC_IMAGES_PER_MESSAGE);
    // Image-only turn with only junk images drops like an empty turn.
    const junkOnly = toAnthropicPayload([{ role: "user", content: "", images: [null] }] as never);
    expect(junkOnly.messages).toEqual([{ role: "user", content: "(continue)" }]);
  });

  test("toAnthropicPayload: junk thinking map tolerated, blocks copied not aliased", () => {
    const msgs = [{ role: "assistant" as const, content: "a" }];
    expect(() => toAnthropicPayload(msgs, {} as never)).not.toThrow();
    expect(() => toAnthropicPayload(msgs, null as never)).not.toThrow();
    const blk = [{ type: "thinking", thinking: "s" }];
    const p = toAnthropicPayload(msgs, new Map([["a", blk]]));
    const content = p.messages[1]!.content as Array<Record<string, unknown>>;
    content[0]!.thinking = "HACKED";
    content.push({ type: "HACK" });
    expect(blk).toEqual([{ type: "thinking", thinking: "s" }]);
    const junkBlocks = toAnthropicPayload(msgs,
      new Map([["a", [null, 42, { type: 42 }, { type: "thinking", thinking: "ok" }]]]) as never);
    const jc = junkBlocks.messages[1]!.content as Array<{ type: string }>;
    expect(jc.map((b) => b.type)).toEqual(["thinking", "text"]);
  });

  test("buildAnthropicRequest: junk base/key/model/opts degrade, never raw-throw", () => {
    const req = buildAnthropicRequest(null as never, null as never, null as never,
      [{ role: "user", content: "hi" }], null as never);
    expect(req.url).toBe("https://api.anthropic.com/v1/messages");
    expect(req.headers["x-api-key"]).toBe("");
    expect(req.body.model).toBe("");
    for (const t of [NaN, Infinity, "hot", null]) {
      const r = buildAnthropicRequest("https://x/v1", "k", "m",
        [{ role: "user", content: "hi" }], { temperature: t } as never);
      expect(r.body.temperature).toBeUndefined();
    }
    // Anthropic temperature band is 0..1 — clamped, sane values verbatim.
    expect(buildAnthropicRequest("https://x/v1", "k", "m", [{ role: "user", content: "hi" }],
      { temperature: 1e9 }).body.temperature).toBe(1);
    expect(buildAnthropicRequest("https://x/v1", "k", "m", [{ role: "user", content: "hi" }],
      { temperature: -5 }).body.temperature).toBe(0);
    expect(buildAnthropicRequest("https://x/v1", "k", "m", [{ role: "user", content: "hi" }],
      { temperature: 0.2 }).body.temperature).toBe(0.2);
    const stream = buildAnthropicRequest("https://x/v1", "k", "m",
      [{ role: "user", content: "hi" }], { stream: "yes" } as never);
    expect(stream.body.stream).toBeUndefined();
  });

  test("validateThinkingBudget: junk values fail by name, never raw-throw", () => {
    expect(() => validateThinkingBudget(Symbol("b") as never, 8192, "src")).toThrow(/budget_tokens/);
    expect(() => validateThinkingBudget(10, 8192, null as never)).toThrow(/budget_tokens/);
    expect(() => validateThinkingBudget(10, 8192, "x".repeat(100_000))).toThrow(/budget_tokens/);
    try { validateThinkingBudget(10, 8192, "x".repeat(100_000)); } catch (e) {
      expect((e as Error).message.length).toBeLessThan(1000);
    }
    expect(() => validateThinkingBudget(2048, 8192, "src")).not.toThrow();
  });

  test("mapAnthropicResponse: junk blocks drop, blocks capped, usage sanitised", () => {
    const r = mapAnthropicResponse(
      { content: [null, 42, { type: "text", text: "hi" }, { type: "thinking", thinking: "t" }] } as never, "m");
    expect(r.content).toBe("hi");
    expect(r.thinking).toBe("t");
    const many = mapAnthropicResponse(
      { content: Array.from({ length: MAX_ANTHROPIC_RESPONSE_BLOCKS + 500 },
        () => ({ type: "text", text: "x" })) }, "m");
    expect(many.content.length).toBe(MAX_ANTHROPIC_RESPONSE_BLOCKS);
    for (const usage of [
      { input_tokens: "5", output_tokens: -3 },
      { input_tokens: NaN, output_tokens: Infinity },
      "junk", 42,
    ]) {
      expect(mapAnthropicResponse({ content: [], usage } as never, "m").usage).toBeNull();
    }
    expect(mapAnthropicResponse({ content: [], usage: { input_tokens: 5.9, output_tokens: 3 } }, "m").usage)
      .toEqual({ prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 });
    expect(mapAnthropicResponse({ content: [] }, null as never).model).toBe("claude/unknown");
    expect(mapAnthropicResponse(null as never, "claude-haiku-4-5").model).toBe("claude/claude-haiku-4-5");
  });

  test("parseAnthropicEvent: junk input/fields degrade, oversize refused, error capped", () => {
    for (const junk of [null, undefined, 42, {}, []]) {
      expect(parseAnthropicEvent(junk as never)).toBeNull();
    }
    expect(parseAnthropicEvent('{"type":"message_delta","usage":{"output_tokens":"lots"}}'))
      .toEqual({ token: "", done: false, outputTokens: undefined });
    expect(parseAnthropicEvent('{"type":"content_block_stop","index":-99}'))
      .toEqual({ token: "", done: false, blockIndex: undefined, blockDone: true });
    expect(parseAnthropicEvent('{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":42}}'))
      .toEqual({ token: "", done: false, blockIndex: 0 });
    const huge = `{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"${"x".repeat(2_000_000)}"}}`;
    expect(parseAnthropicEvent(huge)).toBeNull();
    try {
      parseAnthropicEvent(JSON.stringify({ error: { message: "x".repeat(1_000_000) } }));
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message.length).toBeLessThan(10_000);
    }
    // Sane events unchanged.
    expect(parseAnthropicEvent('{"type":"message_stop"}')).toEqual({ token: "", done: true });
    expect(parseAnthropicEvent('{"type":"content_block_delta","index":2,"delta":{"type":"text_delta","text":"hi"}}'))
      .toEqual({ token: "hi", done: false, blockIndex: 2 });
  });

  test("resolveAnthropicClient/fromEnv: junk degrades to null, never throws", () => {
    expect(resolveAnthropicClient(null as never, undefined, {})).toBeNull();
    expect(resolveAnthropicClient("claude/x", undefined, null as never)).toBeNull();
    expect(resolveAnthropicClient("claude/x", "junk" as never, {})).toBeNull();
    expect(resolveAnthropicClient("x".repeat(100_000), undefined, {})).toBeNull();
    expect(AnthropicClient.fromEnv(null as never)).toBeNull();
    expect(AnthropicClient.fromEnv({}, { options: { apiKey: 42, baseURL: 42 } } as never)).toBeNull();
    expect(AnthropicClient.fromEnv({ ANTHROPIC_API_KEY: "k".repeat(100_000) })).toBeNull();
    expect(AnthropicClient.fromEnv({ ANTHROPIC_API_KEY: "   " })).toBeNull();
    const ok = AnthropicClient.fromEnv({ ANTHROPIC_API_KEY: " sk-ant-real " });
    expect(ok).not.toBeNull();
    expect(ok!.baseURL).toBe("https://api.anthropic.com/v1");
    const templated = AnthropicClient.fromEnv(
      { MY_KEY: "sk-ant-t" }, { options: { apiKey: "{env:MY_KEY}" } } as never);
    expect(templated).not.toBeNull();
  });

  test("DEFAULT_ANTHROPIC_MODELS is frozen", () => {
    expect(Object.isFrozen(DEFAULT_ANTHROPIC_MODELS)).toBe(true);
    expect([...DEFAULT_ANTHROPIC_MODELS]).toEqual(["claude-sonnet-4-5", "claude-haiku-4-5"]);
  });
});
