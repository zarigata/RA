// tests/chat-body-cap.test.ts — W1-m residual: chat non-streaming +
// warm body-cap audit. Localhost Bun.serve fixture only (mocked lane,
// no external network, no paid runs): a hostile/wedged endpoint must
// not balloon memory via unbounded res.json()/res.text() on chat
// paths, and an error body that never ends must not hang the caller
// past its prefix cap.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { readFileSync } from "node:fs";
import { OllamaClient } from "../src/ollama.ts";
import { AnthropicClient } from "../src/anthropic.ts";
import { PROVIDER_CHAT_MAX_BYTES } from "../src/provider-body.ts";

let server: ReturnType<typeof Bun.serve>;
let base = "";

const MiB = 1024 * 1024;

function hugeBody(): Response {
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(ctrl) {
      if (sent >= 40 * MiB) return ctrl.close();
      sent += MiB;
      ctrl.enqueue(new Uint8Array(MiB).fill(0x61));
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/json" } });
}

function hangingErrorBody(): Response {
  // 128KiB of error text, then silence forever: only a prefix-capped
  // reader returns; res.text() waits for an end that never comes.
  let sent = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(ctrl) {
      if (!sent) {
        sent = true;
        ctrl.enqueue(new TextEncoder().encode("boom ".repeat(26_000)));
      }
      // never enqueue again, never close
    },
  });
  return new Response(stream, { status: 500, headers: { "Content-Type": "text/plain" } });
}

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      const mode = path.split("/")[1];
      if (mode === "huge") return hugeBody();
      if (mode === "errhang") return hangingErrorBody();
      if (mode === "bad") return new Response("not json{", { headers: { "Content-Type": "application/json" } });
      if (path.endsWith("/chat/completions")) {
        return Response.json({ choices: [{ message: { content: "hi" } }], model: "m" });
      }
      if (path.endsWith("/api/chat")) {
        return Response.json({ message: { content: "hi" }, model: "m" });
      }
      if (path.endsWith("/messages")) {
        return Response.json({ content: [{ type: "text", text: "hi" }], model: "m", usage: { input_tokens: 1, output_tokens: 1 } });
      }
      return new Response("not found", { status: 404 });
    },
  });
  base = `http://127.0.0.1:${server.port}`;
});

afterAll(() => server.stop(true));

const msgs = [{ role: "user" as const, content: "hi" }];
const cloud = (mode: string) => new OllamaClient({ baseURL: `${base}/${mode}/v1`, apiKey: "k", kind: "cloud" });
const native = (mode: string) => new OllamaClient({ baseURL: `${base}/${mode}/v1`, apiKey: "ollama", kind: "local" });
const anthropic = (mode: string) => new AnthropicClient({ baseURL: `${base}/${mode}/v1`, apiKey: "sk-ant-test" });

describe("chat body caps (hostile fixture)", () => {
  test("cap is chat-sized, above the metadata cap", () => {
    expect(PROVIDER_CHAT_MAX_BYTES).toBeGreaterThan(1024 * 1024);
  });

  test("ollama chat: oversize success body named, not buffered whole", async () => {
    await expect(cloud("huge").chat("m", msgs, { timeoutMs: 15_000 })).rejects.toThrow(/exceeded the chat body cap/);
  });

  test("ollama nativeChat: oversize success body named", async () => {
    await expect(native("huge").nativeChat("m", msgs, { timeoutMs: 15_000 })).rejects.toThrow(/exceeded the chat body cap/);
  });

  test("anthropic chat: oversize success body named", async () => {
    await expect(anthropic("huge").chat("claude-sonnet-4-5", msgs, { timeoutMs: 15_000 })).rejects.toThrow(/exceeded the chat body cap/);
  });

  test("ollama chat: hanging error body returns at prefix cap, fast", async () => {
    const t0 = Date.now();
    await expect(cloud("errhang").chat("m", msgs, { timeoutMs: 15_000 })).rejects.toThrow(/500|boom/);
    expect(Date.now() - t0).toBeLessThan(4_000);
  });

  test("anthropic chat: hanging error body returns at prefix cap, fast", async () => {
    const t0 = Date.now();
    await expect(anthropic("errhang").chat("claude-sonnet-4-5", msgs, { timeoutMs: 15_000 })).rejects.toThrow(/500|boom/);
    expect(Date.now() - t0).toBeLessThan(4_000);
  });

  test("ollama chatStream: hanging error body returns at prefix cap, fast", async () => {
    const t0 = Date.now();
    await expect(cloud("errhang").chatStream("m", msgs, { timeoutMs: 15_000 })).rejects.toThrow(/500|boom/);
    expect(Date.now() - t0).toBeLessThan(4_000);
  });

  test("malformed small body still named malformed (not oversize)", async () => {
    await expect(cloud("bad").chat("m", msgs, { timeoutMs: 15_000 })).rejects.toThrow(/malformed JSON/);
    await expect(anthropic("bad").chat("claude-sonnet-4-5", msgs, { timeoutMs: 15_000 })).rejects.toThrow(/malformed JSON/);
  });

  test("small valid replies still parse on all three paths", async () => {
    expect((await cloud("ok").chat("m", msgs)).content).toBe("hi");
    expect((await native("ok").nativeChat("m", msgs)).content).toBe("hi");
    expect((await anthropic("ok").chat("claude-sonnet-4-5", msgs)).content).toBe("hi");
  });

  test("warm path carries a deadline + capped read (source pin)", () => {
    const src = readFileSync(new URL("../src/ollama.ts", import.meta.url), "utf8");
    const warm = src.slice(src.indexOf("export async function warmOllama"));
    expect(warm).toContain("AbortSignal.timeout(180_000)");
    expect(warm).toContain("readCappedBodyJson(res)");
    expect(warm).not.toContain("res.json()");
    expect(warm).not.toContain("res.text()");
  });

  test("no unbounded res.text()/res.json() left in chat clients (source pin)", () => {
    for (const f of ["../src/ollama.ts", "../src/anthropic.ts"]) {
      const src = readFileSync(new URL(f, import.meta.url), "utf8")
        .split("\n")
        .filter((l) => !l.trimStart().startsWith("//"))
        .join("\n");
      expect(src).not.toContain("await res.text()");
      expect(src).not.toContain("await res.json()");
    }
  });
});
