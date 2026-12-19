// tests/stream-bounds.test.ts — W1-m residual: streaming
// frame/content bounds. Localhost Bun.serve fixture only (mocked
// lane, no external network, no paid runs): a hostile/wedged
// streaming peer must not buffer an unbounded frame, accumulate
// unbounded content/tool arguments, or hold the turn with an
// idle/slow-drip stream. Well-behaved streams stay byte-identical.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { OllamaClient } from "../src/ollama.ts";
import { AnthropicClient } from "../src/anthropic.ts";
import {
  PROVIDER_STREAM_FRAME_MAX_CHARS,
  PROVIDER_STREAM_IDLE_MS,
  PROVIDER_STREAM_TOTAL_MAX_BYTES,
} from "../src/provider-body.ts";

let server: ReturnType<typeof Bun.serve>;
let base = "";
const enc = new TextEncoder();

type Kind = "native" | "sse" | "anthropic";
function kindOf(path: string): Kind {
  if (path.endsWith("/api/chat")) return "native";
  if (path.endsWith("/messages")) return "anthropic";
  return "sse";
}
function tokenFrame(kind: Kind, text: string): string {
  if (kind === "native") return JSON.stringify({ message: { content: text }, done: false }) + "\n";
  if (kind === "anthropic")
    return `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })}\n\n`;
  return `data: ${JSON.stringify({ choices: [{ delta: { content: text } }], model: "m" })}\n\n`;
}
function doneFrame(kind: Kind): string {
  if (kind === "native") return JSON.stringify({ message: { content: "" }, done: true, eval_count: 2, prompt_eval_count: 3 }) + "\n";
  if (kind === "anthropic") return `data: ${JSON.stringify({ type: "message_stop" })}\n\n`;
  return "data: [DONE]\n\n";
}
function garbageFrame(kind: Kind): string {
  return kind === "native" ? "not json{\n" : "data: not json{\n\n";
}
function streamOf(chunks: string[], hangAfter = false): Response {
  let i = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(ctrl) {
      if (i < chunks.length) return ctrl.enqueue(enc.encode(chunks[i++]!));
      if (!hangAfter) ctrl.close();
      // hangAfter: silence forever — only a bound returns.
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
}

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      const mode = path.split("/")[1];
      const kind = kindOf(path);
      if (mode === "ok") return streamOf([tokenFrame(kind, "he"), tokenFrame(kind, "llo"), doneFrame(kind)]);
      if (mode === "bigframe") return streamOf(["a".repeat(2 * 1024 * 1024)], true); // never a boundary, never ends
      if (mode === "idle") return streamOf([tokenFrame(kind, "he")], true); // one token, then silence
      if (mode === "total") {
        // ~18MiB of valid small frames: accumulated content must be refused.
        const frame = tokenFrame(kind, "x".repeat(60_000));
        return streamOf(Array.from({ length: 320 }, () => frame));
      }
      if (mode === "garbage") return streamOf([tokenFrame(kind, "he"), garbageFrame(kind), doneFrame(kind)]);
      return new Response("not found", { status: 404 });
    },
  });
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(() => server.stop(true));

const msgs = [{ role: "user" as const, content: "hi" }];
const paths = {
  native: (mode: string, opts = {}) =>
    new OllamaClient({ baseURL: `${base}/${mode}/v1`, apiKey: "ollama", kind: "local" }).nativeChatStream("m", msgs, opts),
  sse: (mode: string, opts = {}) =>
    new OllamaClient({ baseURL: `${base}/${mode}/v1`, apiKey: "k", kind: "cloud" }).chatStream("m", msgs, opts),
  anthropic: (mode: string, opts = {}) =>
    new AnthropicClient({ baseURL: `${base}/${mode}/v1`, apiKey: "sk-ant-test" }).nativeChatStream("claude-sonnet-4-5", msgs, opts),
} as const;
const kinds = Object.keys(paths) as Kind[];

describe("streaming bounds (hostile fixture)", () => {
  test("caps are PROVISIONAL-sized: frame 1MiB, total = chat cap, idle finite", () => {
    expect(PROVIDER_STREAM_FRAME_MAX_CHARS).toBe(1024 * 1024);
    expect(PROVIDER_STREAM_TOTAL_MAX_BYTES).toBe(16 * 1024 * 1024);
    expect(PROVIDER_STREAM_IDLE_MS).toBeGreaterThan(0);
  });

  for (const kind of kinds) {
    test(`${kind}: small valid stream preserved byte-identical`, async () => {
      const tokens: string[] = [];
      const r = await paths[kind]("ok", { onToken: (t: string) => tokens.push(t) });
      expect(r.content).toBe("hello");
      expect(tokens.join("")).toBe("hello");
    });

    test(`${kind}: never-terminating oversize frame refused by name, fast`, async () => {
      const t0 = Date.now();
      await expect(paths[kind]("bigframe", { timeoutMs: 15_000 })).rejects.toThrow(/frame cap/);
      expect(Date.now() - t0).toBeLessThan(4_000);
    });

    test(`${kind}: idle gap refused by name, fast (not total deadline)`, async () => {
      const t0 = Date.now();
      await expect(paths[kind]("idle", { timeoutMs: 15_000, streamIdleMs: 300 })).rejects.toThrow(
        /idle deadline exceeded/,
      );
      expect(Date.now() - t0).toBeLessThan(4_000);
    });

    test(`${kind}: huge accumulated content refused at total cap`, async () => {
      await expect(paths[kind]("total", { timeoutMs: 15_000 })).rejects.toThrow(/total cap/);
    });

    test(`${kind}: malformed mid-stream still named malformed (not a bound)`, async () => {
      await expect(paths[kind]("garbage", { timeoutMs: 15_000 })).rejects.toThrow(/malformed/);
    });
  }
});
