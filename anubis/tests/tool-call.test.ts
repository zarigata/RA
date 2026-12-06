// tests/tool-call.test.ts — P5.2 live iteration (2026-12-06).
//
// GLM served live emits its native <tool_call> wrapper around RA verb
// text (65/96 glm-5.3 live failures were this shape, misclassified as
// edit rejects). normalizeToolText must resolve the wrapper dialect —
// verb form, arg_key/arg_value pairs, JSON form — while unresolvable
// bodies stay visible and unexecuted.

import { describe, expect, test } from "bun:test";
import { normalizeToolText, toolCallText } from "../src/tool-call.ts";

describe("normalizeToolText <tool_call> wrapper (P5.2)", () => {
  test("live degraded shape: verb + bare arg + orphan </arg_value>", () => {
    expect(normalizeToolText("<tool_call>GLOB tests/**/*.py</arg_value></tool_call>")).toBe("GLOB tests/**/*.py");
    expect(normalizeToolText("<tool_call>READ ledger.py</arg_value></tool_call>")).toBe("READ ledger.py");
  });

  test("GLM native arg_key/arg_value pairs", () => {
    expect(
      normalizeToolText("<tool_call>glob<arg_key>pattern</arg_key><arg_value>**/*.ts</arg_value></tool_call>"),
    ).toBe("GLOB **/*.ts");
    expect(
      normalizeToolText("<tool_call>edit<arg_key>path</arg_key><arg_value>a.ts</arg_value><arg_key>old</arg_key><arg_value>x</arg_value><arg_key>new</arg_key><arg_value>y</arg_value></tool_call>"),
    ).toBe("EDIT a.ts\n<<<<<<< OLD\nx\n=======\ny\n>>>>>>> NEW");
  });

  test("Qwen JSON form", () => {
    expect(normalizeToolText('<tool_call>{"name":"read","arguments":{"path":"src/h.ts"}}</tool_call>')).toBe("READ src/h.ts");
    expect(normalizeToolText('<tool_call>{"name":"bash","arguments":"{\\"command\\":\\"bun test\\"}"}</tool_call>')).toBe("BASH bun test");
  });

  test("unterminated wrapper still resolves a clean verb body", () => {
    expect(normalizeToolText("<tool_call>BASH bun test")).toBe("BASH bun test");
  });

  test("WRITE fenced body survives verbatim (arg tags inside fences untouched)", () => {
    const raw = "<tool_call>WRITE a.md\n```\nsee </arg_value> docs\n```</tool_call>";
    expect(normalizeToolText(raw)).toBe("WRITE a.md\n```\nsee </arg_value> docs\n```");
  });

  test("unknown tool stays visible, never normalized into an executable call", () => {
    const raw = "<tool_call>TELEPORT mars</tool_call>";
    expect(normalizeToolText(raw)).toBe(raw);
    const jsonRaw = '<tool_call>{"name":"teleport","arguments":{"where":"mars"}}</tool_call>';
    expect(normalizeToolText(jsonRaw)).toBe(jsonRaw);
  });

  test("broken JSON inside wrapper returns the original content", () => {
    const raw = "<tool_call>{not json</tool_call>";
    expect(normalizeToolText(raw)).toBe(raw);
  });

  test("invoke form unchanged (regression)", () => {
    expect(normalizeToolText('<invoke name="read"><parameter name="path">src/b.ts</parameter></invoke>')).toBe("READ src/b.ts");
  });

  test("plain RA text passes through untouched", () => {
    expect(normalizeToolText("GREP TODO src")).toBe("GREP TODO src");
    expect(toolCallText("read", { path: "x.ts" })).toBe("READ x.ts");
  });
});
