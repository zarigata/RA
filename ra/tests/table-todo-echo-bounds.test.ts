import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatTable, TABLE_RENDER_CELL_MAX_CHARS, TABLE_RENDER_ROWS_MAX, TABLE_RENDER_COLS_MAX } from "../src/table.ts";
import { toolTodo, TODO_ECHO_ID_MAX_CHARS, TODOS_RENDER_ROWS_MAX, type ToolContext } from "../src/tools/index.ts";

// W1-m residual (2026-12-21 2346Z): formatTable padded every row to
// the widest cell (1 x 100K cell among 1,000 rows = 100,107,006
// chars) with uncapped rows/cols/header; toolTodo echoed text/arg/op
// whole (list 100 x 30K = 3,000,891; add 1M arg = 1,000,015).
// Offline only.

describe("formatTable bounds", () => {
  test("normal table byte-identical, empty rows unchanged", () => {
    expect(formatTable(["ID", "MSGS"], [["a", "1"], ["longer-id", "22"]]))
      .toBe("ID         MSGS\na          1\nlonger-id  22");
    expect(formatTable(["A"], [])).toBe("A");
    expect(formatTable([], [])).toBe("");
  });
  test("hostile wide cell bounded, truncation named, no quadratic pad", () => {
    const rows = Array.from({ length: 1_000 }, (_, i) => [i === 0 ? "x".repeat(100_000) : "a", "b", "c"]);
    const out = formatTable(["A", "B", "C"], rows);
    expect(out).toContain(`[cell truncated in table render: 100000 chars exceeds the ${TABLE_RENDER_CELL_MAX_CHARS}-char cap]`);
    expect(out.length).toBeLessThan(2_200_000);
  });
  test("huge header and many columns bounded with omission named", () => {
    expect(formatTable(["h".repeat(1_000_000)], [["a"]]).length).toBeLessThan(5_000);
    const out = formatTable(Array(10_000).fill("h"), [Array(10_000).fill("x")]);
    expect(out).toContain(`Showing ${TABLE_RENDER_COLS_MAX} of 10000 columns`);
    expect(out.length).toBeLessThan(1_000);
  });
  test("row cap names omission", () => {
    const out = formatTable(["A", "B"], Array.from({ length: 20_000 }, () => ["alpha", "beta"]));
    expect(out).toContain(`Showing ${TABLE_RENDER_ROWS_MAX} of 20000 rows (19000 more omitted in table render`);
    expect(out.length).toBeLessThan(25_000);
  });
  test("already-marked caller cell un-re-truncated; fake marker still bounded; hostile shapes no crash", () => {
    const marked = `${"x".repeat(2_048)}… [cwd truncated in session render: 100000 chars exceeds the 2048-char cap]`;
    expect(formatTable(["CWD"], [[marked]])).toContain(marked);
    const fake = `${"x".repeat(100_000)}… [cwd truncated in session render: 100000 chars exceeds the 2048-char cap]`;
    expect(formatTable(["CWD"], [[fake]]).length).toBeLessThan(5_000);
    const hostile = formatTable([42, null] as unknown as string[], [[null, 7], [undefined]] as unknown as string[][]);
    expect(hostile).toContain("42");
  });
});

const tmpDirs: string[] = [];
afterEach(() => { for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function todoCtx(items?: unknown[]): ToolContext {
  const cwd = mkdtempSync(join(tmpdir(), "ra-todo-bounds-"));
  tmpDirs.push(cwd);
  if (items) {
    mkdirSync(join(cwd, ".ra"), { recursive: true });
    writeFileSync(join(cwd, ".ra/todos.json"), JSON.stringify(items));
  }
  return { cwd } as ToolContext;
}

describe("toolTodo echo bounds", () => {
  test("normal flow byte-identical, empty unchanged", () => {
    const ctx = todoCtx();
    expect(toolTodo(ctx, "list")).toBe("(no todos)");
    expect(toolTodo(ctx, "add write tests")).toBe("Added todo #1: write tests");
    expect(toolTodo(ctx, "list")).toBe("[ ] #1 write tests");
    expect(toolTodo(ctx, "done 1")).toBe("Completed todo #1: write tests");
    expect(toolTodo(ctx, "list")).toBe("[x] #1 write tests");
    expect(toolTodo(ctx, "rm 1")).toBe("Removed todo #1: write tests");
    expect(toolTodo(ctx, "done 9")).toBe("Error: no todo #9");
    expect(toolTodo(ctx, "bogus")).toBe("Error: unknown TODO op 'bogus' (use add/done/rm/list)");
  });
  test("hostile stored text bounded in list/done/rm, stored data untouched by echo", () => {
    const ctx = todoCtx(Array.from({ length: 100 }, (_, i) => ({ id: i + 1, text: "y".repeat(30_000), done: false })));
    const list = toolTodo(ctx, "list");
    expect(list).toContain("[text truncated in todos render: 30000 chars exceeds the 2048-char cap]");
    expect(list.length).toBeLessThan(250_000);
    expect(toolTodo(ctx, "done 1").length).toBeLessThan(2_500);
    expect(toolTodo(ctx, "rm 2").length).toBeLessThan(2_500);
    const stored = JSON.parse(readFileSync(join(ctx.cwd, ".ra/todos.json"), "utf-8"));
    expect(stored[0].text.length).toBe(30_000);
  });
  test("hostile caller arg/op bounded in add/no-such/unknown-op", () => {
    const ctx = todoCtx();
    const added = toolTodo(ctx, `add ${"q".repeat(1_000_000)}`);
    expect(added).toContain("[text truncated in todos render: 1000000 chars exceeds the 2048-char cap]");
    expect(added.length).toBeLessThan(2_500);
    expect(toolTodo(ctx, "list").length).toBeLessThan(2_500);
    const noSuch = toolTodo(ctx, `done ${"9".repeat(100_000)}`);
    expect(noSuch).toContain(`[value truncated in todo echo: 100000 chars exceeds the ${TODO_ECHO_ID_MAX_CHARS}-char cap]`);
    expect(noSuch.length).toBeLessThan(1_000);
    expect(toolTodo(ctx, "z".repeat(100_000)).length).toBeLessThan(1_000);
  });
  test("list row cap names omission; hostile id bounded", () => {
    const ctx = todoCtx(Array.from({ length: 12_000 }, (_, i) => ({ id: i, text: "do thing", done: false })));
    const out = toolTodo(ctx, "list");
    expect(out).toContain(`Showing ${TODOS_RENDER_ROWS_MAX} of 12000 todos (11000 more omitted in todo list`);
    expect(out.length).toBeLessThan(30_000);
    const hostile = todoCtx([{ id: "i".repeat(100_000), text: "t", done: false }]);
    expect(toolTodo(hostile, "list").length).toBeLessThan(1_000);
  });
});
