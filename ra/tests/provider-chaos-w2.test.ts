// tests/provider-chaos-w2.test.ts — W2 reliability sweep: provider
// chaos pins.
//
// Fake providers (Bun.serve, localhost only) throw every wire-level
// failure at the clients: 500/429 at response start, mid-stream
// error frames, malformed SSE/NDJSON payloads, truncated streams,
// empty streams, tool-call JSON drift, socket drops, slow-loris
// drips, malformed-JSON 200s. Every case must surface as a typed
// ProviderError with the right retry verdict — never an untyped
// throw, never partial content passed off as a finished reply,
// never an unbounded retry.

import { describe, expect, test } from "bun:test";
import { OllamaClient, parseOllamaStreamLine, parseSSEFrame, type ChatMessage } from "../../anubis/src/ollama.ts";
import { AnthropicClient, mapAnthropicResponse, parseAnthropicEvent } from "../../anubis/src/anthropic.ts";
import { ProviderError, isBlankReplyError, providerKindOf } from "../../anubis/src/provider-error.ts";
import { collectToolCalls, collectedToolText } from "../../anubis/src/tool-call.ts";
import { isTransientError, withRetry } from "../src/agent.ts";

const MSGS: ChatMessage[] = [{ role: "user", content: "hi" }];

interface ChaosServer {
  baseURL: string;
  hits: () => number;
  stop: () => void;
}

function chaosServer(handler: (req: Request, url: URL) => Response | Promise<Response>): ChaosServer {
  let hits = 0;
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      hits += 1;
      return handler(req, new URL(req.url));
    },
  });
  return {
    baseURL: `http://127.0.0.1:${server.port}/v1`,
    hits: () => hits,
    stop: () => server.stop(true),
  };
}

function cloudClient(baseURL: string): OllamaClient {
  return new OllamaClient({ baseURL, apiKey: "test-key", kind: "cloud" });
}
function nativeClient(baseURL: string): OllamaClient {
  return new OllamaClient({ baseURL, apiKey: "ollama", kind: "local" });
}

const SSE_HEADERS = { "Content-Type": "text/event-stream" };
function sseToken(text: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`;
}
function sseToolCall(name: string, args: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name, arguments: args } }] } }] })}\n\n`;
}

async function expectProviderError(p: Promise<unknown>, kind: string, pattern: RegExp): Promise<ProviderError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ProviderError);
    const err = e as ProviderError;
    expect(err.kind).toBe(kind);
    expect(err.message).toMatch(pattern);
    return err;
  }
  throw new Error(`expected ProviderError(${kind}) matching ${pattern}, but the call succeeded`);
}

describe("SSE (OpenAI-compat) chaos", () => {
  test("HTTP 500 at response start → typed server error, retryable", async () => {
    const srv = chaosServer(() => new Response("upstream exploded", { status: 500 }));
    try {
      const err = await expectProviderError(cloudClient(srv.baseURL).chatStream("m", MSGS), "server", /500|chatStream/);
      expect(err.retryable).toBe(true);
      expect(err.status).toBe(500);
      expect(isTransientError(err)).toBe(true);
    } finally { srv.stop(); }
  });

  test("HTTP 429 carries the retry-after pacing hint", async () => {
    const srv = chaosServer(() => new Response("slow down", { status: 429, headers: { "retry-after": "2" } }));
    try {
      const err = await expectProviderError(cloudClient(srv.baseURL).chatStream("m", MSGS), "rate-limit", /429|rate/i);
      expect(err.retryAfterMs).toBe(2000);
      expect(err.retryable).toBe(true);
    } finally { srv.stop(); }
  });

  test("HTTP 401 is auth-class and never retried", async () => {
    const srv = chaosServer(() => new Response("bad key", { status: 401 }));
    try {
      const client = cloudClient(srv.baseURL);
      const err = await expectProviderError(withRetry(() => client.chatStream("m", MSGS), 3, 1), "auth", /401|auth/i);
      expect(err.retryable).toBe(false);
      expect(srv.hits()).toBe(1); // bounded: permanent errors pass through once
    } finally { srv.stop(); }
  });

  test("mid-stream error frame → typed server error (partial content refused)", async () => {
    const srv = chaosServer(() => new Response(
      sseToken("partial ") + `data: ${JSON.stringify({ error: "upstream died" })}\n\n`,
      { headers: SSE_HEADERS },
    ));
    try {
      await expectProviderError(cloudClient(srv.baseURL).chatStream("m", MSGS), "server", /Provider stream error/);
    } finally { srv.stop(); }
  });

  test("truncated stream (no [DONE]) → typed truncation error, never a finished reply", async () => {
    const srv = chaosServer(() => new Response(sseToken("half an ans"), { headers: SSE_HEADERS }));
    try {
      await expectProviderError(cloudClient(srv.baseURL).chatStream("m", MSGS), "server", /ended before completion/);
    } finally { srv.stop(); }
  });

  test("malformed SSE payloads are counted and refused by name", async () => {
    const srv = chaosServer(() => new Response(
      "data: {not json}\n\n" + sseToken("ok") + "data: [DONE]\n\n",
      { headers: SSE_HEADERS },
    ));
    try {
      await expectProviderError(cloudClient(srv.baseURL).chatStream("m", MSGS), "server", /1 malformed SSE frame/);
    } finally { srv.stop(); }
  });

  test("non-object SSE payload (data: null) is malformed, not a crash", async () => {
    const srv = chaosServer(() => new Response(
      "data: null\n\n" + sseToken("ok") + "data: [DONE]\n\n",
      { headers: SSE_HEADERS },
    ));
    try {
      await expectProviderError(cloudClient(srv.baseURL).chatStream("m", MSGS), "server", /malformed SSE frame/);
    } finally { srv.stop(); }
  });

  test("empty stream ([DONE] only) → blank-class empty error", async () => {
    const srv = chaosServer(() => new Response("data: [DONE]\n\n", { headers: SSE_HEADERS }));
    try {
      const err = await expectProviderError(cloudClient(srv.baseURL).chatStream("m", MSGS), "server", /Empty response/);
      expect(isBlankReplyError(err)).toBe(true);
    } finally { srv.stop(); }
  });

  test("204 with no body → typed empty error, not a TypeError on getReader", async () => {
    const srv = chaosServer(() => new Response(null, { status: 204 }));
    try {
      await expectProviderError(cloudClient(srv.baseURL).chatStream("m", MSGS), "server", /no response body/);
    } finally { srv.stop(); }
  });

  test("healthy stream still completes (control)", async () => {
    const srv = chaosServer(() => new Response(sseToken("hel") + sseToken("lo") + "data: [DONE]\n\n", { headers: SSE_HEADERS }));
    try {
      const r = await cloudClient(srv.baseURL).chatStream("m", MSGS);
      expect(r.content).toBe("hello");
    } finally { srv.stop(); }
  });

  test("socket drop mid-stream → typed transient failure, bounded retries", async () => {
    const srv = chaosServer(() => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sseToken("partial")));
          controller.error(new Error("socket hang up"));
        },
      });
      return new Response(stream, { headers: SSE_HEADERS });
    });
    try {
      const client = cloudClient(srv.baseURL);
      let caught: unknown;
      try {
        await withRetry(() => client.chatStream("m", MSGS), 2, 1);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeDefined();
      expect(isTransientError(caught)).toBe(true);
      expect(srv.hits()).toBe(3); // 1 + 2 retries — bounded, never a retry storm
    } finally { srv.stop(); }
  });

  test("slow-loris drip hits the client deadline as a typed timeout", async () => {
    const srv = chaosServer(() => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const enc = new TextEncoder();
          const iv = setInterval(() => {
            try { controller.enqueue(enc.encode(": keepalive\n\n")); } catch { clearInterval(iv); }
          }, 50);
          setTimeout(() => { clearInterval(iv); try { controller.close(); } catch { /* closed */ } }, 10_000);
        },
      });
      return new Response(stream, { headers: SSE_HEADERS });
    });
    try {
      const t0 = Date.now();
      await expectProviderError(cloudClient(srv.baseURL).chatStream("m", MSGS, { timeoutMs: 300 }), "timeout", /timeout/);
      expect(Date.now() - t0).toBeLessThan(3000); // bounded wall time
    } finally { srv.stop(); }
  });
});

describe("tool-call JSON drift", () => {
  test("truncated argument JSON → typed retryable ProviderError", async () => {
    const srv = chaosServer(() => new Response(
      sseToolCall("WRITE", '{"path":"a.ts","content":"hel') + "data: [DONE]\n\n",
      { headers: SSE_HEADERS },
    ));
    try {
      const err = await expectProviderError(cloudClient(srv.baseURL).chatStream("m", MSGS), "server", /Invalid tool arguments.*drifted/);
      expect(err.retryable).toBe(true);
    } finally { srv.stop(); }
  });

  test("non-object argument JSON (null) → typed drift error, not a property crash", async () => {
    const srv = chaosServer(() => new Response(sseToolCall("READ", "null") + "data: [DONE]\n\n", { headers: SSE_HEADERS }));
    try {
      await expectProviderError(cloudClient(srv.baseURL).chatStream("m", MSGS), "server", /not a JSON object/);
    } finally { srv.stop(); }
  });

  test("valid tool call still maps to RA tool text (control)", async () => {
    const srv = chaosServer(() => new Response(
      sseToolCall("READ", JSON.stringify({ path: "src/x.ts" })) + "data: [DONE]\n\n",
      { headers: SSE_HEADERS },
    ));
    try {
      const r = await cloudClient(srv.baseURL).chatStream("m", MSGS);
      expect(r.content).toBe("READ src/x.ts");
    } finally { srv.stop(); }
  });

  test("collectToolCalls tolerates garbage entries; collectedToolText stays typed", () => {
    const calls = new Map<number, { name: string; args: string }>();
    collectToolCalls(calls, [null, 42, "x", { index: "NaN", function: null }, { function: { name: "BASH", arguments: '{"command":"ls"}' } }] as never);
    expect(collectedToolText(calls)).toBe("BASH ls");
    const drift = new Map([[0, { name: "BASH", args: "[1,2]" }]]);
    expect(() => collectedToolText(drift)).toThrow(ProviderError);
    expect(providerKindOf((() => { try { collectedToolText(drift); } catch (e) { return e; } })())).toBe("server");
  });
});

describe("non-streaming chat chaos", () => {
  test("malformed JSON on a 200 → typed error naming the payload", async () => {
    const srv = chaosServer(() => new Response("not json{", { status: 200, headers: { "Content-Type": "application/json" } }));
    try {
      await expectProviderError(cloudClient(srv.baseURL).chat("m", MSGS), "server", /malformed JSON/);
    } finally { srv.stop(); }
  });

  test("200 without a choices array → typed malformed-response error", async () => {
    const srv = chaosServer(() => Response.json({ foo: 1 }));
    try {
      await expectProviderError(cloudClient(srv.baseURL).chat("m", MSGS), "server", /no choices array/);
    } finally { srv.stop(); }
  });

  test("non-string message content degrades to blank (agent guard territory), never crashes", async () => {
    const srv = chaosServer(() => Response.json({ choices: [{ message: { content: 42 } }], model: "m" }));
    try {
      const r = await cloudClient(srv.baseURL).chat("m", MSGS);
      expect(r.content).toBe("");
    } finally { srv.stop(); }
  });

  test("listModels: malformed JSON typed; non-string ids filtered", async () => {
    const bad = chaosServer(() => new Response("<html>oops</html>", { status: 200 }));
    try {
      await expectProviderError(cloudClient(bad.baseURL).listModels(), "server", /malformed JSON/);
    } finally { bad.stop(); }
    const mixed = chaosServer(() => Response.json({ data: [{ id: "a" }, { id: 7 }, {}, { id: "b" }] }));
    try {
      expect(await cloudClient(mixed.baseURL).listModels()).toEqual(["a", "b"]);
    } finally { mixed.stop(); }
  });

  test("bounded retries: always-500 server sees exactly 1+retries hits", async () => {
    const srv = chaosServer(() => new Response("down", { status: 503 }));
    try {
      const client = cloudClient(srv.baseURL);
      await expectProviderError(withRetry(() => client.chat("m", MSGS), 2, 1), "server", /503|chat/);
      expect(srv.hits()).toBe(3);
    } finally { srv.stop(); }
  });
});

describe("native Ollama NDJSON chaos", () => {
  const nd = (obj: unknown) => `${JSON.stringify(obj)}\n`;

  test("truncated NDJSON (no done marker) → typed truncation error", async () => {
    const srv = chaosServer(() => new Response(nd({ message: { content: "half" }, done: false }), { headers: { "Content-Type": "application/x-ndjson" } }));
    try {
      await expectProviderError(nativeClient(srv.baseURL).nativeChatStream("m", MSGS), "server", /ended before completion/);
    } finally { srv.stop(); }
  });

  test("malformed NDJSON line counted and refused", async () => {
    const srv = chaosServer(() => new Response(
      "null\n" + nd({ message: { content: "ok" }, done: false }) + nd({ message: { content: "" }, done: true, eval_count: 1, prompt_eval_count: 2 }),
      { headers: { "Content-Type": "application/x-ndjson" } },
    ));
    try {
      await expectProviderError(nativeClient(srv.baseURL).nativeChatStream("m", MSGS), "server", /1 malformed stream line/);
    } finally { srv.stop(); }
  });

  test("empty native stream → blank-class empty error", async () => {
    const srv = chaosServer(() => new Response("", { headers: { "Content-Type": "application/x-ndjson" } }));
    try {
      const err = await expectProviderError(nativeClient(srv.baseURL).nativeChatStream("m", MSGS), "server", /empty response/);
      expect(isBlankReplyError(err)).toBe(true);
    } finally { srv.stop(); }
  });

  test("healthy native stream completes with usage (control)", async () => {
    const srv = chaosServer(() => new Response(
      nd({ message: { content: "hi" }, done: false }) + nd({ message: { content: "" }, done: true, eval_count: 3, prompt_eval_count: 4 }),
      { headers: { "Content-Type": "application/x-ndjson" } },
    ));
    try {
      const r = await nativeClient(srv.baseURL).nativeChatStream("m", MSGS);
      expect(r.content).toBe("hi");
      expect(r.usage?.total_tokens).toBe(7);
    } finally { srv.stop(); }
  });

  test("nativeChat: malformed JSON and missing message are typed", async () => {
    const bad = chaosServer(() => new Response("{nope", { status: 200 }));
    try {
      await expectProviderError(nativeClient(bad.baseURL).nativeChat("m", MSGS), "server", /malformed JSON/);
    } finally { bad.stop(); }
    const noMsg = chaosServer(() => Response.json({ model: "m" }));
    try {
      await expectProviderError(nativeClient(noMsg.baseURL).nativeChat("m", MSGS), "server", /no message object/);
    } finally { noMsg.stop(); }
  });
});

describe("Anthropic chaos", () => {
  const anthropic = (baseURL: string) => new AnthropicClient({ baseURL, apiKey: "sk-ant-test" });
  const evt = (obj: unknown) => `event: x\ndata: ${JSON.stringify(obj)}\n\n`;

  test("truncated Anthropic stream (no message_stop) → typed truncation error", async () => {
    const srv = chaosServer(() => new Response(
      evt({ type: "message_start", message: { model: "m", usage: { input_tokens: 5 } } }) +
      evt({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "half" } }),
      { headers: SSE_HEADERS },
    ));
    try {
      await expectProviderError(anthropic(srv.baseURL).chatStream("m", MSGS), "server", /no message_stop/);
    } finally { srv.stop(); }
  });

  test("malformed Anthropic frame counted and refused", async () => {
    const srv = chaosServer(() => new Response(
      "event: x\ndata: {broken\n\n" +
      evt({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } }) +
      evt({ type: "message_stop" }),
      { headers: SSE_HEADERS },
    ));
    try {
      await expectProviderError(anthropic(srv.baseURL).chatStream("m", MSGS), "server", /1 malformed SSE frame/);
    } finally { srv.stop(); }
  });

  test("healthy Anthropic stream completes (control)", async () => {
    const srv = chaosServer(() => new Response(
      evt({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "done" } }) +
      evt({ type: "message_delta", usage: { output_tokens: 2 } }) +
      evt({ type: "message_stop" }),
      { headers: SSE_HEADERS },
    ));
    try {
      const r = await anthropic(srv.baseURL).chatStream("m", MSGS);
      expect(r.content).toBe("done");
    } finally { srv.stop(); }
  });

  test("Anthropic chat(): malformed JSON typed; mapAnthropicResponse tolerates non-array content", async () => {
    const srv = chaosServer(() => new Response("<<not json>>", { status: 200 }));
    try {
      await expectProviderError(anthropic(srv.baseURL).chat("m", MSGS), "server", /malformed JSON/);
    } finally { srv.stop(); }
    expect(mapAnthropicResponse({ content: "oops" } as never, "m").content).toBe("");
    expect(mapAnthropicResponse(null as never, "m").content).toBe("");
  });
});

describe("parser non-object guards (unit)", () => {
  test("valid-JSON non-objects parse to null, never throw", () => {
    expect(parseSSEFrame("null")).toBeNull();
    expect(parseSSEFrame("5")).toBeNull();
    expect(parseSSEFrame("[1,2]")).toBeNull();
    expect(parseOllamaStreamLine("null")).toBeNull();
    expect(parseOllamaStreamLine('"str"')).toBeNull();
    expect(parseAnthropicEvent("null")).toBeNull();
    expect(parseAnthropicEvent("42")).toBeNull();
  });
});
