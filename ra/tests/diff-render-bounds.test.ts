import { describe, expect, test } from "bun:test";
import {
  DIFF_RENDER_LINE_MAX_CHARS,
  DIFF_RENDER_ROWS_MAX,
  diffLines,
  formatDiff,
  formatDiffWithLines,
  renderDiffStyled,
  type DiffLine,
} from "../src/diff.ts";
import { editDiffPreview } from "../src/approvals.ts";

const add = (n: number, text: string): DiffLine[] =>
  Array.from({ length: n }, () => ({ type: "add" as const, text }));
const plain = { add: (s: string) => s, remove: (s: string) => s, context: (s: string) => s, hunk: (s: string) => s };

describe("diff render bounds (W1-m)", () => {
  test("normal diffs byte-identical in all renderers", () => {
    const d = diffLines("a\nb\nc", "a\nB\nc");
    expect(formatDiff(d)).toBe("  a\n- b\n+ B\n  c");
    expect(formatDiffWithLines(d)).toBe("@@ -1,3 +1,3 @@\n1 1   a\n2   - b\n  2 + B\n3 3   c");
    expect(renderDiffStyled(d, plain)).toEqual(["@@ -1,3 +1,3 @@", "  a", "- b", "+ B", "  c"]);
    expect(formatDiffWithLines(d, { style: "side-by-side" })).toContain("b");
  });

  test("formatDiff bounds hostile line text and names truncation", () => {
    const out = formatDiff(add(100, "x".repeat(100_000)));
    expect(out.length).toBeLessThan(300_000);
    expect(out).toContain("[line truncated in diff render: 100000 chars exceeds the 2048-char cap]");
  });

  test("formatDiff bounds rows and names omission", () => {
    const out = formatDiff(add(20_000, "const x = 1;"));
    expect(out).toContain(`Showing ${DIFF_RENDER_ROWS_MAX} of 20000 diff lines (19000 more omitted in diff render`);
    expect(out.split("\n").length).toBe(DIFF_RENDER_ROWS_MAX + 1);
  });

  test("numbered renderer bounds line text despite maxLines", () => {
    const out = formatDiffWithLines(add(400, "x".repeat(100_000)));
    expect(out.length).toBeLessThan(900_000);
    expect(out).toContain("line truncated in diff render");
  });

  test("styled renderer bounds line text", () => {
    const out = renderDiffStyled(add(400, "x".repeat(100_000)), plain).join("\n");
    expect(out.length).toBeLessThan(900_000);
    expect(out).toContain("line truncated in diff render");
  });

  test("edit approval preview bounds minified-line edits", () => {
    const out = editDiffPreview("a".repeat(1_000_000), "b".repeat(1_000_000));
    expect(out.length).toBeLessThan(5_000);
    expect(out).toContain("1000000 chars exceeds the 2048-char cap");
  });

  test("line exactly at cap untouched; cap+1 truncated", () => {
    const at = "y".repeat(DIFF_RENDER_LINE_MAX_CHARS);
    expect(formatDiff(add(1, at))).toBe(`+ ${at}`);
    expect(formatDiff(add(1, at + "y"))).toContain("line truncated in diff render: 2049 chars");
  });

  test("already-marked line un-re-truncated", () => {
    const marked = `${"z".repeat(2_048)}… [line truncated in diff render: 100000 chars exceeds the 2048-char cap]`;
    expect(formatDiff(add(1, marked))).toBe(`+ ${marked}`);
  });

  test("hostile shapes do not crash", () => {
    const weird = [
      { type: "add", text: undefined },
      { type: "remove", text: null },
      { type: "context", text: 42 },
    ] as unknown as DiffLine[];
    expect(() => formatDiff(weird)).not.toThrow();
    expect(() => formatDiffWithLines(weird)).not.toThrow();
    expect(() => renderDiffStyled(weird, plain)).not.toThrow();
    expect(formatDiff([])).toBe("");
  });
});
