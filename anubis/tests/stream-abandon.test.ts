// tests/stream-abandon.test.ts — W1-m residual: apply-side throw
// teardown. Localhost Bun.serve fixture only (mocked lane, no
// external network, no paid runs): when the consume loop throws
// outside a read — provider error frame, caller onToken throw —
// the reader must be cancelled and the socket torn down NOW, not
// held open until the 180s total deadline. The fixture hangs
// after the throwing frame and records whether the client
// actually disconnected; a client that merely throws locally
// leaves the server-side stream open and fails these pins.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { OllamaClient, parseOllamaStreamLine } from "../src/ollama.ts";
import { AnthropicClient } from "../src/anthropic.ts";

let server: ReturnType<typeof Bun.serve>;
let base = "";
const enc = new TextEncoder();
const disconnected = new Set<string>();
let seq = 0;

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
function errorFrame(kind: Kind): string {
  if (kind === "native") return JSON.stringify({ error: "boom" }) + "\n";
  if (kind === "anthropic")
    return `data: ${JSON.stringify({ type: "error", error: { message: "boom" } })}\n\n`;
  return `data: ${JSON.stringify({ error: "boom" })}\n\n`;
}
function doneFrame(kind: Kind): string {
  if (kind === "native") return JSON.stringify({ message: { content: "" }, done: true }) + "\n";
  if (kind === "anthropic") return `data: ${JSON.stringify({ type: "message_stop" })}\n\n`;
  return "data: [DONE]\n\n";
}
// Hangs forever after its chunks; records client disconnect under key.
function hangOf(key: string, chunks: string[]): Response {
  let i = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(ctrl) {
      if (i < chunks.length) return ctrl.enqueue(enc.encode(chunks[i++]!));
      // silence forever — only client teardown ends this.
    },
    cancel() {
      disconnected.add(key);
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
}

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      const mode = path.split("/")[1] ?? "";
      const kind = kindOf(path);
      req.signal.addEventListener("abort", () => disconnected.add(mode), { once: true });
      if (mode.startsWith("errhang")) return hangOf(mode, [tokenFrame(kind, "he"), errorFrame(kind)]);
      if (mode.startsWith("tokhang")) return hangOf(mode, [tokenFrame(kind, "he"), tokenFrame(kind, "llo")]);
      if (mode.startsWith("ok")) {
        const chunks = [tokenFrame(kind, "he"), tokenFrame(kind, "llo"), doneFrame(kind)];
        let i = 0;
        return new Response(
          new ReadableStream<Uint8Array>({
            pull(ctrl) {
              if (i < chunks.length) return ctrl.enqueue(enc.encode(chunks[i++]!));
              ctrl.close();
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        );
      }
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

async function waitDisconnect(key: string, ms = 3_000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (disconnected.has(key)) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return disconnected.has(key);
}

describe("stream apply-throw teardown (hostile fixture)", () => {
  test("native error line throws at parse (parity with SSE/anthropic)", () => {
    expect(() => parseOllamaStreamLine('{"error":"boom"}')).toThrow(/Provider stream error: boom/);
    expect(parseOllamaStreamLine('{"message":{"content":"x"},"done":false}')?.token).toBe("x");
  });

  for (const kind of kinds) {
    test(`${kind}: error frame mid-stream rejects AND disconnects fast`, async () => {
      const mode = `errhang-${kind}-${seq++}`;
      const t0 = Date.now();
      await expect(paths[kind](mode, { timeoutMs: 30_000 })).rejects.toThrow(/Provider stream error: boom/);
      expect(Date.now() - t0).toBeLessThan(4_000);
      expect(await waitDisconnect(mode)).toBe(true);
    });

    test(`${kind}: onToken throw rejects AND disconnects fast`, async () => {
      const mode = `tokhang-${kind}-${seq++}`;
      const t0 = Date.now();
      await expect(
        paths[kind](mode, {
          timeoutMs: 30_000,
          onToken: () => {
            throw new Error("caller boom");
          },
        }),
      ).rejects.toThrow(/caller boom/);
      expect(Date.now() - t0).toBeLessThan(4_000);
      expect(await waitDisconnect(mode)).toBe(true);
    });

    test(`${kind}: well-behaved stream unaffected (control)`, async () => {
      const mode = `ok-${kind}-${seq++}`;
      const r = await paths[kind](mode, {});
      expect(r.content).toBe("hello");
    });
  }
});
