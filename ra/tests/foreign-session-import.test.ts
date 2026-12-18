// tests/foreign-session-import.test.ts — ROADMAP line 500:
// cross-harness session import. Claude Code + Codex JSONL
// transcripts import into RA sessions read-only, with named field
// mapping and unknown fields dropped by name; original untouched.

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseForeignSession } from "../src/server/foreign-session.ts";
import { deleteSession, findSession, importSessionWithReport } from "../src/server/session.ts";

const CLAUDE_FIXTURE = [
  JSON.stringify({ type: "summary", summary: "Fixing the parser", leafUuid: "u0" }),
  JSON.stringify({
    type: "user", uuid: "u1", parentUuid: null, sessionId: "cc-123", cwd: "/work/proj",
    timestamp: "2026-12-01T10:00:00.000Z", permissionMode: "plan", version: "2.0.0", gitBranch: "main",
    message: { role: "user", content: "please fix the parser" },
  }),
  JSON.stringify({
    type: "assistant", uuid: "u2", parentUuid: "u1", sessionId: "cc-123", cwd: "/work/proj",
    timestamp: "2026-12-01T10:00:05.000Z", requestId: "req-1",
    message: {
      role: "assistant", model: "claude-sonnet-4-5", id: "msg-1", stop_reason: "tool_use",
      usage: { input_tokens: 10, output_tokens: 5 },
      content: [
        { type: "thinking", thinking: "secret chain" },
        { type: "text", text: "Looking at it now." },
        { type: "tool_use", id: "t1", name: "Read", input: { file_path: "/work/proj/a.ts" } },
      ],
    },
  }),
  JSON.stringify({
    type: "user", uuid: "u3", parentUuid: "u2", sessionId: "cc-123", cwd: "/work/proj",
    timestamp: "2026-12-01T10:00:06.000Z",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "file body here" }] },
  }),
  JSON.stringify({
    type: "assistant", uuid: "u4", sessionId: "cc-123", isSidechain: true,
    timestamp: "2026-12-01T10:00:07.000Z",
    message: { role: "assistant", content: "sidechain noise" },
  }),
  JSON.stringify({ type: "file-history-snapshot", snapshot: { trackedFileBackups: {} } }),
  "not json at all",
].join("\n");

const CODEX_FIXTURE = [
  JSON.stringify({
    timestamp: "2026-12-02T09:00:00.000Z", type: "session_meta",
    payload: { id: "cx-9", cwd: "/work/other", originator: "codex_cli", cli_version: "0.1", model_provider: "openai", base_instructions: { text: "be good" } },
  }),
  JSON.stringify({
    timestamp: "2026-12-02T09:00:01.000Z", type: "turn_context",
    payload: { cwd: "/work/other", model: "gpt-5-codex", approval_policy: "never", sandbox_policy: { type: "workspace-write" }, effort: "high" },
  }),
  JSON.stringify({
    timestamp: "2026-12-02T09:00:02.000Z", type: "response_item",
    payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "dev instructions" }] },
  }),
  JSON.stringify({
    timestamp: "2026-12-02T09:00:03.000Z", type: "response_item",
    payload: { type: "message", role: "user", content: [{ type: "input_text", text: "add a test" }, { type: "input_image", image_url: "data:..." }] },
  }),
  JSON.stringify({
    timestamp: "2026-12-02T09:00:04.000Z", type: "response_item",
    payload: { type: "reasoning", summary: [], encrypted_content: "zzz" },
  }),
  JSON.stringify({
    timestamp: "2026-12-02T09:00:05.000Z", type: "response_item",
    payload: { type: "function_call", name: "shell", arguments: "{\"cmd\":\"ls\"}", call_id: "c1" },
  }),
  JSON.stringify({
    timestamp: "2026-12-02T09:00:06.000Z", type: "response_item",
    payload: { type: "function_call_output", call_id: "c1", output: "a.ts b.ts" },
  }),
  JSON.stringify({
    timestamp: "2026-12-02T09:00:07.000Z", type: "response_item",
    payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Done." }] },
  }),
  JSON.stringify({ timestamp: "2026-12-02T09:00:08.000Z", type: "event_msg", payload: { type: "token_count", info: {} } }),
].join("\n");

describe("cross-harness session import (ROADMAP 500)", () => {
  test("claude-code fixture: transcript + settings mapped, unknown dropped by name", () => {
    const got = parseForeignSession(CLAUDE_FIXTURE, "/fallback");
    expect(got).not.toBeNull();
    const { session, report } = got!;
    expect(report.source).toBe("claude-code");
    expect(session.id).toBe("imported-claude-code-cc-123");
    expect(session.cwd).toBe("/work/proj");
    expect(session.modelOverride).toBe("claude-sonnet-4-5");
    expect(session.permissionMode).toBe("plan");
    expect(session.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(session.messages[1]!.content).toBe("please fix the parser");
    expect(session.messages[2]!.content).toContain("Looking at it now.");
    expect(session.messages[2]!.content).toContain("[tool call: Read]");
    expect(session.messages[2]!.content).not.toContain("secret chain");
    expect(session.messages[3]!.content).toContain("[tool result] file body here");
    expect(session.messages.some((m) => m.content.includes("sidechain noise"))).toBe(false);
    expect(session.messages[1]!.ts).toBe(Date.parse("2026-12-01T10:00:00.000Z"));
    // Unknown fields dropped BY NAME, mapped fields named too.
    for (const name of ["version", "gitBranch", "requestId", "leafUuid", "message.content.thinking", "line:file-history-snapshot", "isSidechain(line)"]) {
      expect(report.droppedFields).toContain(name);
    }
    for (const name of ["cwd", "sessionId", "permissionMode", "message.model", "message.content"]) {
      expect(report.mappedFields).toContain(name);
    }
    expect(report.droppedLines).toBe(1);
    expect(report.messages).toBe(4);
  });

  test("codex fixture: transcript + settings mapped, unknown dropped by name", () => {
    const got = parseForeignSession(CODEX_FIXTURE, "/fallback");
    expect(got).not.toBeNull();
    const { session, report } = got!;
    expect(report.source).toBe("codex");
    expect(session.id).toBe("imported-codex-cx-9");
    expect(session.cwd).toBe("/work/other");
    expect(session.modelOverride).toBe("gpt-5-codex");
    expect(session.permissionMode).toBe("auto"); // approval_policy never
    expect(session.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user", "assistant"]);
    expect(session.messages[1]!.content).toBe("add a test");
    expect(session.messages[2]!.content).toBe("[tool call: shell]");
    expect(session.messages[3]!.content).toContain("[tool result] a.ts b.ts");
    for (const name of ["session_meta.originator", "session_meta.model_provider", "turn_context.sandbox_policy", "response_item.reasoning", "response_item.content.input_image", "line:event_msg"]) {
      expect(report.droppedFields).toContain(name);
    }
    for (const name of ["session_meta.id", "turn_context.model", "turn_context.approval_policy"]) {
      expect(report.mappedFields).toContain(name);
    }
  });

  test("import through session store: original file byte-identical, session resumable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-foreign-"));
    const file = join(dir, "transcript.jsonl");
    writeFileSync(file, CLAUDE_FIXTURE, "utf-8");
    const before = createHash("sha256").update(readFileSync(file)).digest("hex");
    try {
      const { session, foreign } = await importSessionWithReport(readFileSync(file, "utf-8"), dir);
      expect(foreign?.source).toBe("claude-code");
      const after = createHash("sha256").update(readFileSync(file)).digest("hex");
      expect(after).toBe(before);
      const found = findSession(session.id);
      expect(found?.messages.length).toBe(4);
      deleteSession(session.id);
      // Re-import of the same transcript never overwrites: fresh id.
      const again = await importSessionWithReport(CLAUDE_FIXTURE, dir);
      const third = await importSessionWithReport(CLAUDE_FIXTURE, dir);
      expect(third.session.id).not.toBe(again.session.id);
      deleteSession(again.session.id);
      deleteSession(third.session.id);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // findSession scans the real session store; volume varies.
  }, 30_000);

  test("RA export still imports as RA (no foreign report)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-foreign-ra-"));
    try {
      const json = JSON.stringify({ id: "sess-ra-export-1", cwd: dir, messages: [{ role: "user", content: "hi", ts: 1 }], simpleMode: false, created: 1 });
      const { session, foreign } = await importSessionWithReport(json, dir);
      expect(foreign).toBeNull();
      expect(session.messages.length).toBe(1);
      deleteSession(session.id);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("hostile shapes refuse by name, never crash", async () => {
    expect(parseForeignSession("", "/x")).toBeNull();
    expect(parseForeignSession("   \n\n", "/x")).toBeNull();
    expect(parseForeignSession("hello world", "/x")).toBeNull();
    expect(parseForeignSession(JSON.stringify({ foo: 1 }), "/x")).toBeNull();
    expect(parseForeignSession("[1,2,3]", "/x")).toBeNull();
    // Transcript lines but zero usable messages.
    expect(parseForeignSession(JSON.stringify({ type: "user", message: { role: "user", content: "  " } }), "/x")).toBeNull();
    await expect(importSessionWithReport("garbage{{{", "/x")).rejects.toThrow(/not a recognized foreign transcript/);
    await expect(importSessionWithReport(CLAUDE_FIXTURE, "/x", "codex")).rejects.toThrow(/not a recognized foreign transcript/);
  });

  test("secrets in foreign content are redacted before landing", () => {
    const secret = "sk-" + "a".repeat(40);
    const text = JSON.stringify({
      type: "user", sessionId: "cc-sec", cwd: "/w", timestamp: "2026-12-01T10:00:00.000Z",
      message: { role: "user", content: `my key is ${secret} ok` },
    });
    const got = parseForeignSession(text, "/x");
    expect(got).not.toBeNull();
    expect(got!.session.messages[0]!.content).not.toContain(secret);
  });

  test("huge transcript: message cap truncates oldest by name, content cap holds", () => {
    const lines: string[] = [];
    for (let i = 0; i < 500; i++) {
      lines.push(JSON.stringify({
        type: "user", sessionId: "cc-big", cwd: "/w",
        timestamp: "2026-12-01T10:00:00.000Z",
        message: { role: "user", content: `msg ${i}` },
      }));
    }
    lines.push(JSON.stringify({
      type: "assistant", sessionId: "cc-big", cwd: "/w",
      timestamp: "2026-12-01T10:01:00.000Z",
      message: { role: "assistant", content: "x".repeat(300_000) },
    }));
    const got = parseForeignSession(lines.join("\n"), "/x");
    expect(got).not.toBeNull();
    expect(got!.session.messages.length).toBe(200);
    expect(got!.report.truncatedMessages).toBe(301);
    expect(got!.session.messages[199]!.content.length).toBeLessThanOrEqual(100_000);
    expect(got!.report.droppedFields).toContain("content(over-cap-truncated)");
  });

  test("unknown permission values drop by name, never guessed", () => {
    const text = JSON.stringify({
      type: "user", sessionId: "cc-p", cwd: "/w", permissionMode: "yolo-max",
      timestamp: "2026-12-01T10:00:00.000Z",
      message: { role: "user", content: "hi" },
    });
    const got = parseForeignSession(text, "/x");
    expect(got!.session.permissionMode).toBeUndefined();
    expect(got!.report.droppedFields).toContain("permissionMode:yolo-max");
  });
});
