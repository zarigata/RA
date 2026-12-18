// tests/session-tool-calls.test.ts — P11.2 residual (2026-12-18):
// assistant turns record executed tool calls (tool/status/files/
// redacted+capped observation) so ATIF trajectories carry more than
// messages. Recorded/scripted lanes only — no model, no paid API.

import { describe, expect, test } from "bun:test";
import {
  sanitizeToolCalls, normalizeSession, exportSession,
  SESSION_TOOL_CALLS_MAX, SESSION_TOOL_OBSERVATION_MAX,
  type Session,
} from "../src/server/session.ts";
import { sessionToAtif, validateAtif } from "../src/bench/manifest.ts";
import { BoardRunManager } from "../src/server/board-run.ts";

const SECRET = "sk-" + "A".repeat(32);

function session(messages: Session["messages"]): Session {
  return { id: "/home/someone/secret-project", cwd: "/home/someone/secret-project", messages, simpleMode: false, created: 1_700_000_000_000 };
}

describe("sanitizeToolCalls", () => {
  test("keeps valid entries, lowercases tool, redacts observation secrets", () => {
    const out = sanitizeToolCalls([
      { tool: "WRITE", status: "done", files: ["a.ts"], observation: `wrote with ${SECRET}` },
      { tool: "bash", status: "error", observation: "exit 1" },
    ]);
    expect(out).toEqual([
      { tool: "write", status: "done", files: ["a.ts"], observation: "wrote with [redacted]" },
      { tool: "bash", status: "error", observation: "exit 1" },
    ]);
  });

  test("hostile shapes drop, never coerce; caps hold", () => {
    expect(sanitizeToolCalls(undefined)).toEqual([]);
    expect(sanitizeToolCalls("write")).toEqual([]);
    expect(sanitizeToolCalls([null, 42, [], { tool: "a b", status: "done" },
      { tool: "write", status: "ok" }, { status: "done" }, { tool: "x".repeat(200), status: "done" },
    ])).toEqual([]);
    const many = sanitizeToolCalls(Array.from({ length: 500 }, () => ({ tool: "read", status: "done" })));
    expect(many.length).toBe(SESSION_TOOL_CALLS_MAX);
    const huge = sanitizeToolCalls([{ tool: "bash", status: "done", observation: "y".repeat(100_000), files: Array.from({ length: 100 }, (_, i) => `f${i}`) }]);
    expect(huge[0]!.observation!.length).toBeLessThanOrEqual(SESSION_TOOL_OBSERVATION_MAX + 40);
    expect(huge[0]!.observation).toContain("truncated");
    expect(huge[0]!.files!.length).toBe(32);
  });
});

describe("session persistence shape", () => {
  test("normalizeSession keeps valid toolCalls, drops hostile, old sessions unchanged", () => {
    const s = normalizeSession({
      id: "s1", cwd: "/tmp/p", created: 5,
      messages: [
        { role: "user", content: "hi", ts: 1 },
        { role: "assistant", content: "done", ts: 2, toolCalls: [
          { tool: "edit", status: "done", files: ["x.ts"], observation: `ok ${SECRET}` },
          { tool: "bad tool!", status: "done" },
        ] },
      ],
      redoStack: [{ checkpointId: "c1", ts: 3, messages: [
        { role: "assistant", content: "r", ts: 2, toolCalls: [{ tool: "read", status: "error" }] },
      ] }],
    }, "/tmp/p");
    expect(s!.messages[0]!.toolCalls).toBeUndefined();
    expect(s!.messages[1]!.toolCalls).toEqual([{ tool: "edit", status: "done", files: ["x.ts"], observation: "ok [redacted]" }]);
    expect(s!.redoStack![0]!.messages[0]!.toolCalls).toEqual([{ tool: "read", status: "error" }]);
  });

  test("exportSession lists tool calls redacted", () => {
    const md = exportSession(session([
      { role: "assistant", content: "done", ts: 2, toolCalls: [{ tool: "write", status: "done", files: ["a.ts"], observation: `used ${SECRET}` }] },
    ]));
    expect(md).toContain("- write [done] (a.ts)");
    expect(md).not.toContain(SECRET);
  });
});

describe("ATIF carries recorded tool calls", () => {
  test("tool_calls + observation exported scrubbed; absent stays null", () => {
    const a = sessionToAtif(session([
      { role: "user", content: "fix it", ts: 1 },
      { role: "assistant", content: "fixed", ts: 2, toolCalls: [
        { tool: "edit", status: "done", files: ["src/x.ts"], observation: `patched, key ${SECRET} at https://internal.example.com:8443/v1` },
        { tool: "bash", status: "error", observation: "tests: 1 fail" },
      ] },
    ]), { version: "0.0.0-test" });
    expect(validateAtif(a)).toEqual([]);
    expect(a.steps[0]!.tool_calls).toBeNull();
    expect(a.steps[0]!.observation).toBeNull();
    expect(a.steps[1]!.tool_calls).toEqual([
      { tool: "edit", status: "done", files: ["src/x.ts"] },
      { tool: "bash", status: "error" },
    ]);
    expect(a.steps[1]!.observation).toContain("patched");
    expect(a.steps[1]!.observation).toContain("tests: 1 fail");
    const blob = JSON.stringify(a);
    expect(blob).not.toContain(SECRET);
    expect(blob).not.toContain("internal.example.com");
  });

  test("validator names secret-bearing observation / malformed tool_calls", () => {
    const a = JSON.parse(JSON.stringify(sessionToAtif(session([
      { role: "assistant", content: "x", ts: 1, toolCalls: [{ tool: "bash", status: "done", observation: "ok" }] },
    ]), { version: "0.0.0-test" })));
    a.steps[0].observation = `key ${SECRET}`;
    a.steps[0].tool_calls = [{ tool: "", status: "ok" }];
    const errors = validateAtif(a).join(" ");
    expect(errors).toContain("observation: contains a secret-shaped");
    expect(errors).toContain("tool_calls[0].tool");
    expect(errors).toContain("tool_calls[0].status");
  });
});

describe("Board run records tool calls on the assistant turn", () => {
  test("executor toolCalls reach recordSession; user turn gets none", async () => {
    const recorded: Array<{ role: string; toolCalls?: unknown }> = [];
    const m = new BoardRunManager({
      cwd: "/tmp",
      executor: async () => ({
        summary: "Built it.",
        filesWritten: ["a.ts"],
        model: "model-x",
        toolCalls: [{ tool: "write", status: "done" as const, files: ["a.ts"], observation: "wrote a.ts" }],
      }),
      recordSession: (role, _content, _model, toolCalls) => recorded.push({ role, toolCalls }),
      cancelActive: () => true,
    });
    m.start("build it");
    const t0 = Date.now();
    while (m.snapshot().status !== "done") {
      if (Date.now() - t0 > 2000) throw new Error("timeout");
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(recorded.map((r) => r.role)).toEqual(["user", "assistant"]);
    expect(recorded[0]!.toolCalls).toBeUndefined();
    expect(recorded[1]!.toolCalls).toEqual([{ tool: "write", status: "done", files: ["a.ts"], observation: "wrote a.ts" }]);
  });
});
