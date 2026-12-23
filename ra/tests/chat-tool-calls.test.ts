// tests/chat-tool-calls.test.ts — P11.2 residual (2026-12-18):
// CLI/TUI chat turns record executed tool calls like Board runs do.
// Scripted fake provider only — no model, no paid API.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectToolCallEvent, type CollectedToolCall } from "../src/run-events.ts";
import { runOrchestratorTurn } from "../src/agent.ts";
import { appendMessage, type Session } from "../src/server/session.ts";
import { raHandlers } from "../src/ide.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

describe("collectToolCallEvent (shared runner/chat collector)", () => {
  test("step.tool appends, step.edit merges files into its call", () => {
    const list: CollectedToolCall[] = [];
    collectToolCallEvent(list, { type: "step.tool", step: 0, tool: "write", status: "done", observation: "wrote" });
    collectToolCallEvent(list, { type: "step.edit", step: 0, tool: "write", files: ["a.ts"] });
    collectToolCallEvent(list, { type: "step.tool", step: 1, tool: "bash", status: "error" });
    collectToolCallEvent(list, { type: "step.edit", step: 1, tool: "edit", files: ["orphan.ts"] });
    expect(list).toEqual([
      { tool: "write", status: "done", observation: "wrote", files: ["a.ts"] },
      { tool: "bash", status: "error" },
    ]);
  });
  test("edit with no prior call is dropped, never invented", () => {
    const list: CollectedToolCall[] = [];
    collectToolCallEvent(list, { type: "step.edit", step: 0, tool: "write", files: ["x.ts"] });
    expect(list).toEqual([]);
  });
});

function startFake(script: string[]) {
  let n = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "tiny" }] });
      if (url.pathname === "/v1/chat/completions") {
        await req.json();
        const step = script[Math.min(n, script.length - 1)]!;
        n++;
        const payload = JSON.stringify({ model: "tiny", choices: [{ delta: { content: step } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
        return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://localhost:${server.port}/v1` };
}
const cfg = (url: string): RaConfig => ({
  model: "fakelan/tiny", small_model: "fakelan/tiny",
  provider: { fakelan: { options: { baseURL: url }, models: { tiny: { context: 8192 } } } },
  capability_router: { enabled: false },
} as RaConfig);

describe("chat turn tool-call recording (fake provider)", () => {
  test("assistant-lane READ records tool/status/observation; DONE does not", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-chat-tc-"));
    writeFileSync(join(cwd, "note.txt"), "hello from note\n");
    const { server, url } = startFake(["READ note.txt", "DONE The note says hello."]);
    try {
      const list: CollectedToolCall[] = [];
      const out = await runOrchestratorTurn("What does the note say?", cfg(url), { cwd, filesWritten: [] },
        { onEvent: (e) => collectToolCallEvent(list, e) });
      expect(out).toContain("hello");
      expect(list.length).toBe(1);
      expect(list[0]!.tool).toBe("read");
      expect(list[0]!.status).toBe("done");
      expect(list[0]!.observation).toContain("hello from note");
      // and it lands sanitized on the session turn
      const session: Session = { id: cwd, cwd, messages: [], simpleMode: false, created: 1 };
      appendMessage(session, "assistant", out, { model: "tiny", toolCalls: list });
      expect(session.messages[0]!.toolCalls![0]!.tool).toBe("read");
    } finally { server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("plain answer records nothing (never invented)", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-chat-tc-"));
    const { server, url } = startFake(["Paris."]);
    try {
      const list: CollectedToolCall[] = [];
      await runOrchestratorTurn("What is the capital of France?", cfg(url), { cwd, filesWritten: [] },
        { onEvent: (e) => collectToolCallEvent(list, e) });
      expect(list).toEqual([]);
    } finally { server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("direct read/ls shortcuts record as executed tools, no model call", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-chat-tc-"));
    writeFileSync(join(cwd, "a.txt"), "alpha\n");
    try {
      const list: CollectedToolCall[] = [];
      const out = await runOrchestratorTurn("read a.txt", cfg("http://127.0.0.1:1/v1"), { cwd, filesWritten: [] },
        { onEvent: (e) => collectToolCallEvent(list, e) });
      expect(out).toContain("alpha");
      expect(list.map((t) => t.tool)).toEqual(["read"]);
      const list2: CollectedToolCall[] = [];
      await runOrchestratorTurn("ls", cfg("http://127.0.0.1:1/v1"), { cwd, filesWritten: [] },
        { onEvent: (e) => collectToolCallEvent(list2, e) });
      expect(list2.map((t) => t.tool)).toEqual(["list"]);
      expect(list2[0]!.observation).toContain("a.txt");
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });
});

describe("external append surfaces sanitize toolCalls", () => {
  test("ide ra/message keeps valid, drops hostile, redacts secret", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-chat-tc-"));
    const secret = "sk-" + "B".repeat(32);
    try {
      const r = await raHandlers()["ra/message"]!({
        cwd, role: "assistant", content: "done", model: "m1",
        toolCalls: [
          { tool: "bash", status: "done", observation: `ran with ${secret}` },
          { tool: "bad tool!", status: "done" },
          "nope", null,
        ],
      }) as { session: Session };
      const msg = r.session.messages.at(-1)!;
      expect(msg.toolCalls).toEqual([{ tool: "bash", status: "done", observation: "ran with [redacted]" }]);
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });
});

describe("surface wiring pins", () => {
  const read = (p: string) => readFileSync(join(import.meta.dir, "..", p), "utf-8");
  test("CLI run + TUI app/legacy + remote/daemon stamp toolCalls", () => {
    expect(read("src/cli.ts")).toContain("result.toolCalls?.length ? { toolCalls: result.toolCalls }");
    expect(read("src/tui/app.ts")).toContain("reply(out, turnToolCalls)");
    expect(read("src/tui/app.ts")).toContain("reply(result.output, turnToolCalls)");
    expect(read("src/tui/legacy.ts")).toContain("reply(out, turnToolCalls)");
    expect(read("src/server/remote.ts")).toContain("safeGet(opts, \"toolCalls\")"); // W1-m remote bounds: snapshot, not direct opts read
    expect(read("src/server/daemon.ts")).toContain("toolCalls: body.toolCalls");
  });
});
