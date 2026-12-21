// tests/foreign-session-bounds.test.ts — W1-m residual (2026-12-21):
// foreign-session parser-internal bounds. The CLI caps the import
// file at 32 MiB, but inside that budget nested tool_result blocks
// threw RangeError, huge cwd/model strings were retained verbatim,
// dropped-field names could be megabytes, and every message was
// built before the 200-message cap. Caps are PROVISIONAL; refusals
// and truncations are named in the import report.

import { describe, expect, test } from "bun:test";
import {
  FOREIGN_MAX_BLOCK_DEPTH,
  FOREIGN_MAX_BLOCKS_PER_MESSAGE,
  FOREIGN_MAX_CWD_CHARS,
  FOREIGN_MAX_MODEL_CHARS,
  FOREIGN_MAX_REPORT_NAME_CHARS,
  FOREIGN_MAX_TOOL_NAME_CHARS,
  parseForeignSession,
} from "../src/server/foreign-session.ts";

function ccLine(content: unknown, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "user", sessionId: "cc-b", cwd: "/w",
    timestamp: "2026-12-01T10:00:00.000Z",
    message: { role: "user", content },
    ...extra,
  });
}

describe("foreign-session parser bounds (W1-m)", () => {
  test("50k-deep tool_result nesting: no RangeError, named over-depth drop", () => {
    const n = 50_000;
    const line =
      '{"type":"user","message":{"role":"user","content":[' +
      '{"type":"tool_result","content":['.repeat(n) +
      '{"type":"text","text":"hi"}' +
      "]}".repeat(n) +
      "]}}";
    const got = parseForeignSession(line, "/x");
    expect(got).not.toBeNull();
    expect(got!.report.droppedFields).toContain("message.content.tool_result(over-depth)");
    // Depth-capped placeholder chain stays tiny.
    expect(got!.session.messages[0]!.content.length).toBeLessThan(1000);
  });

  test("nesting at the depth cap still imports inner text", () => {
    let inner: unknown = { type: "text", text: "deep hi" };
    for (let i = 0; i < FOREIGN_MAX_BLOCK_DEPTH - 1; i++) {
      inner = { type: "tool_result", content: [inner] };
    }
    const got = parseForeignSession(ccLine([inner]), "/x");
    expect(got!.session.messages[0]!.content).toContain("deep hi");
    expect(got!.report.droppedFields).not.toContain("message.content.tool_result(over-depth)");
  });

  test("block flood per message is capped and named (claude + codex)", () => {
    const blocks = Array.from({ length: FOREIGN_MAX_BLOCKS_PER_MESSAGE + 500 }, () => ({ type: "text", text: "0123456789" }));
    const got = parseForeignSession(ccLine(blocks), "/x");
    expect(got!.report.droppedFields).toContain("message.content.blocks(over-cap)");
    expect(got!.session.messages[0]!.content.length).toBeLessThanOrEqual(100_000);

    const codex = JSON.stringify({
      timestamp: "2026-12-02T09:00:00.000Z", type: "response_item",
      payload: { type: "message", role: "user", content: blocks.map((b) => ({ type: "input_text", text: b.text })) },
    });
    const gotCx = parseForeignSession(codex, "/x");
    expect(gotCx!.report.droppedFields).toContain("response_item.content.blocks(over-cap)");
  });

  test("huge cwd/model refused by name, fallback used, never retained", () => {
    const line = JSON.stringify({
      type: "assistant", cwd: "/".repeat(FOREIGN_MAX_CWD_CHARS + 1),
      message: { role: "assistant", model: "m".repeat(FOREIGN_MAX_MODEL_CHARS + 1), content: "hi" },
    });
    const got = parseForeignSession(line, "/fallback");
    expect(got!.session.cwd).toBe("/fallback");
    expect(got!.session.modelOverride).toBeUndefined();
    expect(got!.report.droppedFields).toContain("cwd(over-cap)");
    expect(got!.report.droppedFields).toContain("message.model(over-cap)");
  });

  test("cwd/model exactly at cap are kept", () => {
    const cwd = "/" + "a".repeat(FOREIGN_MAX_CWD_CHARS - 1);
    const model = "m".repeat(FOREIGN_MAX_MODEL_CHARS);
    const line = JSON.stringify({
      type: "assistant", cwd,
      message: { role: "assistant", model, content: "hi" },
    });
    const got = parseForeignSession(line, "/fallback");
    expect(got!.session.cwd).toBe(cwd);
    expect(got!.session.modelOverride).toBe(model);
  });

  test("dropped-field names are length-capped", () => {
    const line = ccLine([{ type: "text", text: "hi" }, { type: "z".repeat(100_000) }]);
    const got = parseForeignSession(line, "/x");
    expect(got).not.toBeNull();
    for (const name of got!.report.droppedFields) {
      expect(name.length).toBeLessThanOrEqual(FOREIGN_MAX_REPORT_NAME_CHARS);
    }
  });

  test("unknown-key flood: sweep capped, named, report stays bounded", () => {
    const obj: Record<string, unknown> = JSON.parse(ccLine("hi"));
    for (let i = 0; i < 20_000; i++) obj[`k${i}`] = 1;
    const got = parseForeignSession(JSON.stringify(obj), "/x");
    expect(got!.report.droppedFields).toContain("fields(over-cap)");
    expect(got!.report.droppedFields.length).toBeLessThanOrEqual(64);
  });

  test("tool-call name is capped in the imported label", () => {
    const line = ccLine([{ type: "tool_use", name: "T".repeat(100_000) }]);
    const got = parseForeignSession(line, "/x");
    expect(got!.session.messages[0]!.content.length).toBeLessThanOrEqual(FOREIGN_MAX_TOOL_NAME_CHARS + 16);
  });

  test("message ring: newest 200 kept, truncated count exact at scale", () => {
    const lines: string[] = [];
    for (let i = 0; i < 5_000; i++) lines.push(ccLine(`msg ${i}`));
    const got = parseForeignSession(lines.join("\n"), "/x");
    expect(got!.session.messages.length).toBe(200);
    expect(got!.report.truncatedMessages).toBe(4_800);
    expect(got!.session.messages[0]!.content).toBe("msg 4800");
    expect(got!.session.messages[199]!.content).toBe("msg 4999");
  });

  test("empty/junk still refuse as null, never throw", () => {
    expect(parseForeignSession("", "/x")).toBeNull();
    expect(parseForeignSession("{".repeat(100_000), "/x")).toBeNull();
    expect(parseForeignSession(ccLine([]), "/x")).toBeNull();
  });
});
