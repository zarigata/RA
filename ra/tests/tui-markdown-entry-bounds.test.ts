import { describe, expect, test } from "bun:test";
import {
  renderMarkdown, renderTable, wrap, truncateVisible,
  MD_CELL_MAX_CHARS, MD_TABLE_ROWS_MAX,
} from "../src/tui/markdown.ts";

// W1-m delegate beyond tui/history (loop 2246Z): markdown render
// bounds (2026-12-22) capped widths/shapes, but entry delegates
// leaked — partial style raw-threw ("st.strong is not a function"),
// throwing style getter threw, junk style returns coerced to
// "[object Object]", model text echoed ANSI/OSC/control verbatim
// (OSC-8 link, CSI clear in code fence, BEL, NUL), renderTable
// split/validated all 200k rows before its 200-row cap (285ms).
// Offline only; valid markdown/style byte-identical (pinned below).

const plain = { accent: (s: string) => s, muted: (s: string) => s, strong: (s: string) => s, error: (s: string) => s };

describe("tui markdown entry bounds (W1-m)", () => {
  test("partial/junk/throwing style degrades per-fn, never throws or coerces", () => {
    const partial = renderMarkdown("# hi\n- x\n> q", { accent: (s: string) => s } as never);
    expect(partial.join("\n")).toContain("hi");
    expect(partial.join("\n")).toContain("· x");
    const getter = Object.defineProperty({}, "accent", { get() { throw new Error("getter"); } });
    expect(() => renderMarkdown("# hi\n- x", getter as never)).not.toThrow();
    const junk = renderMarkdown("# hi\nplain **b** `c`", {
      accent: () => 42, muted: () => null, strong: () => ({}), error: (s: string) => s,
    } as never);
    expect(junk.join("\n")).not.toContain("[object Object]");
    expect(junk.join("\n")).toContain("plain b c");
    const throwing = renderMarkdown("# hi\n- x\n> q\n```\ncode\n```", {
      accent: () => { throw new Error("boom"); },
      muted: () => { throw new Error("boom"); },
      strong: () => { throw new Error("boom"); },
      error: (s: string) => s,
    });
    expect(throwing.join("\n")).toContain("hi");
    expect(throwing.join("\n")).toContain("code");
    expect(renderTable(["|a|", "|--|", "|b|"], { accent: (s: string) => s } as never, 100)).not.toBeNull();
    expect(() => renderMarkdown("# hi", null as never)).not.toThrow();
    expect(() => renderMarkdown("# hi", "junk" as never)).not.toThrow();
  });

  test("source ANSI/OSC/control sequences never reach the terminal", () => {
    const out = renderMarkdown(
      "hi \x1b]8;;http://evil.example\x07click\x1b]8;;\x07 \x1b[31mRED\x1b[0m \x07bell\x00nul\x7f",
      plain,
    ).join("\n");
    expect(out).not.toContain("\x1b");
    expect(out).not.toContain("\x07");
    expect(out).not.toContain("\x00");
    expect(out).not.toContain("evil.example");
    expect(out).toContain("hi click RED");
    const code = renderMarkdown("```\n\x1b[2Jclear\x1b]0;title\x07\n```", plain).join("\n");
    expect(code).not.toContain("\x1b");
    expect(code).toContain("clear");
    const table = renderTable(["|\x1b[31ma\x1b[0m|", "|--|", "|\x07b|"], plain, 100)!.join("\n");
    expect(table).not.toContain("\x1b");
    expect(table).not.toContain("\x07");
    // Tab and newline survive; lone CR is a line ending, not a control echo.
    expect(renderMarkdown("a\tb\rc", plain)).toEqual(["a\tb", "c"]);
  });

  test("renderTable scans only renderable rows; omission count stays exact", () => {
    const rows = ["|a|", "|--|", ...Array.from({ length: 200_000 }, () => "|x|")];
    const out = renderTable(rows, plain, 100)!;
    expect(out.length).toBe(MD_TABLE_ROWS_MAX + 5);
    expect(out[out.length - 1]).toBe(
      `… [+${200_001 - (MD_TABLE_ROWS_MAX + 1)} more table rows omitted in render]`,
    );
    // Junk past the scan cap is counted, not split/validated.
    const junkTail = ["|a|", "|--|", ...Array.from({ length: MD_TABLE_ROWS_MAX }, () => "|x|"), 42, null];
    expect(renderTable(junkTail as never, plain, 100)).not.toBeNull();
    // Junk inside the scan still refuses; throwing row getter refuses.
    expect(renderTable(["|a|", "|--|", 42] as never, plain, 100)).toBeNull();
    const evil = ["|a|", "|--|"];
    Object.defineProperty(evil, "2", { get() { throw new Error("row"); } });
    evil.length = 3;
    expect(renderTable(evil, plain, 100)).toBeNull();
    // Huge cell is pre-cut before width math; display unchanged.
    const bigCell = renderTable(["|" + "x".repeat(1_000_000) + "|", "|--|", "|y|"], plain, 100)!;
    expect(bigCell.join("\n").length).toBeLessThan(500);
    expect(MD_CELL_MAX_CHARS).toBe(1024);
  });

  test("valid markdown and style render byte-identical", () => {
    const md = "# Title\n\n- one\n- two **bold** `code`\n\n> quote\n\n```python\nprint(1)\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nplain *em* text";
    expect(renderMarkdown(md, plain, 60)).toEqual([
      "Title",
      "───────",
      "",
      "  · one",
      "  · two bold code",
      "",
      "│ quote",
      "",
      "╭─ python " + "─".repeat(50),
      "│ print(1)",
      "╰" + "─".repeat(58),
      "",
      "┌─────┬─────┐",
      "│ a   │ b   │",
      "├─────┼─────┤",
      "│ 1   │ 2   │",
      "└─────┴─────┘",
      "",
      "plain em text",
    ]);
    // wrap/truncateVisible stay ANSI-aware for already-styled strings.
    expect(wrap("\x1b[31mhello world\x1b[0m", 10)).toEqual(["\x1b[31mhello", "world\x1b[0m"]);
    expect(truncateVisible("\x1b[31mhello world\x1b[0m", 5)).toBe("\x1b[31mhell…");
  });
});
