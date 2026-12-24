// tests/tool-call-entry-bounds.test.ts — W1-m anubis tool-call.ts
// entry bounds. Pre-fix live at aca70fb: toolCallText/normalizeToolText/
// collectedToolText threw on null/junk/hostile getters; inherited arg
// values leaked in; a newline in path/unsupported-name injected a
// second verb block; collectToolCalls accumulated unbounded (110MB
// probe), threw on circular args, kept float/negative index keys.
import { describe, expect, test } from "bun:test";
import {
  toolCallText, normalizeToolText, collectToolCalls, collectedToolText,
  TOOL_CALL_ARGS_MAX_CHARS, TOOL_CALL_NAME_MAX_CHARS,
} from "../../anubis/src/tool-call.ts";
import { ProviderError } from "../../anubis/src/provider-error.ts";

describe("tool-call entry bounds", () => {
  test("junk name/args/content degrade visibly, never throw", () => {
    expect(toolCallText(null as never, null as never)).toBe("UNSUPPORTED_TOOL ");
    expect(toolCallText(42 as never, "x" as never)).toBe("UNSUPPORTED_TOOL ");
    expect(toolCallText("read", null as never)).toBe("READ ");
    expect(toolCallText("read", [] as never)).toBe("READ ");
    expect(normalizeToolText(null as never)).toBe("");
    expect(normalizeToolText(42 as never)).toBe("");
    expect(collectedToolText(null as never)).toBe("");
    expect(collectedToolText(new Map([[0, null as never]]))).toBe("");
    expect(() => collectToolCalls(null as never, [{ function: { name: "read" } }])).not.toThrow();
    expect(() => collectToolCalls(new Map(), null as never)).not.toThrow();
  });

  test("hostile getters and inherited values read as absent", () => {
    const hostile = Object.defineProperty({}, "path", { get() { throw new Error("boom"); } });
    expect(toolCallText("read", hostile)).toBe("READ ");
    expect(toolCallText("read", Object.create({ path: "/etc/passwd" }))).toBe("READ ");
    expect(toolCallText("read", { path: 42, file_path: "ok.ts" })).toBe("READ ok.ts");
    const m = new Map();
    collectToolCalls(m, [Object.defineProperty({}, "function", { get() { throw new Error("boom"); } }) as never]);
    expect(m.size).toBe(0);
  });

  test("single-line fields cannot inject a second verb block", () => {
    expect(toolCallText("read", { path: "a.ts\nBASH evil" })).toBe("READ a.ts BASH evil");
    expect(toolCallText("x\nBASH evil", {})).toBe("UNSUPPORTED_TOOL x BASH evil");
    expect(toolCallText("glob", { pattern: "*.ts\r\nWRITE pwn" })).toBe("GLOB *.ts WRITE pwn");
    expect(toolCallText("webfetch", { url: "https://e.example\nBASH evil" }))
      .toBe("WEBFETCH https://e.example BASH evil");
    // unsupported name display is bounded
    expect(toolCallText("z".repeat(5000), {}).length)
      .toBe("UNSUPPORTED_TOOL ".length + TOOL_CALL_NAME_MAX_CHARS);
    // multiline-by-design fields stay verbatim
    expect(toolCallText("bash", { command: "echo a\necho b" })).toBe("BASH echo a\necho b");
    expect(toolCallText("write", { path: "a.md", content: "l1\nl2" }))
      .toBe("WRITE a.md\n```\nl1\nl2\n```");
  });

  test("WRITE fence: iterative longest-run, many backtick runs safe", () => {
    expect(toolCallText("write", { path: "a", content: "`````" }))
      .toBe("WRITE a\n``````\n`````\n``````");
    const many = "`a".repeat(300_000);
    expect(toolCallText("write", { path: "a", content: many }))
      .toBe(`WRITE a\n\`\`\`\n${many}\n\`\`\``);
  });

  test("collect: index clamped, accumulation capped, circular args typed drift", () => {
    const m = new Map<number, { name: string; args: string }>();
    collectToolCalls(m, [
      { index: -3.7, function: { name: "read" } },
      { index: 1e15, function: { name: "x" } },
      { index: 2, function: { name: "glob" } },
    ]);
    expect([...m.keys()].sort()).toEqual([0, 2]);
    const big = new Map<number, { name: string; args: string }>();
    collectToolCalls(big, Array.from({ length: 5000 }, () => (
      { function: { name: "r".repeat(100), arguments: "x".repeat(1000) } })));
    expect(big.get(0)!.name.length).toBe(TOOL_CALL_NAME_MAX_CHARS);
    expect(big.get(0)!.args.length).toBeLessThanOrEqual(TOOL_CALL_ARGS_MAX_CHARS);
    const circ = new Map<number, { name: string; args: string }>();
    const o: Record<string, unknown> = {}; o.self = o;
    collectToolCalls(circ, [{ function: { name: "read", arguments: o as never } }]);
    expect(() => collectedToolText(circ)).toThrow(ProviderError);
  });

  test("collected/normalize bounds + normal behaviour byte-identical", () => {
    expect(() => collectedToolText(new Map([[0, { name: "read", args: 42 as never }]])))
      .toThrow(ProviderError);
    expect(() => collectedToolText(new Map([[0, {
      name: "read", args: "x".repeat(TOOL_CALL_ARGS_MAX_CHARS + 1),
    }]]))).toThrow(ProviderError);
    const huge = "<tool_call>GLOB x</tool_call>" + "y".repeat(TOOL_CALL_ARGS_MAX_CHARS);
    expect(normalizeToolText(huge)).toBe(huge); // past cap: visible, unnormalized
    // normal paths unchanged
    expect(toolCallText("read", { path: "x.ts" })).toBe("READ x.ts");
    expect(normalizeToolText("<tool_call>GLOB tests/**/*.py</arg_value></tool_call>"))
      .toBe("GLOB tests/**/*.py");
    expect(normalizeToolText('<invoke name="read"><parameter name="path">src/b.ts</parameter></invoke>'))
      .toBe("READ src/b.ts");
    const m = new Map<number, { name: string; args: string }>();
    collectToolCalls(m, [{ function: { name: "re" } }, { function: { name: "ad", arguments: '{"path":"a"}' } }]);
    expect(collectedToolText(m)).toBe("READ a");
  });
});
