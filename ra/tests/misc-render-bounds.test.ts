import { describe, expect, test } from "bun:test";
import { formatTodos, TODOS_RENDER_TEXT_MAX_CHARS, TODOS_RENDER_ROWS_MAX } from "../src/tools/index.ts";
import { formatBoard, BOARD_RENDER_ID_MAX_CHARS, BOARD_RENDER_MISSION_MAX_CHARS, BOARD_RENDER_ROWS_MAX, type TeamBoardData } from "../src/teams/board.ts";
import { formatOutline, OUTLINE_RENDER_NAME_MAX_CHARS, OUTLINE_RENDER_ROWS_MAX } from "../src/symbols.ts";
import { formatEvalResults, EVAL_RENDER_ID_MAX_CHARS, EVAL_RENDER_ROWS_MAX } from "../src/eval.ts";

// W1-m residual (2026-12-21 2316Z): formatTodos/formatBoard/
// formatOutline/formatEvalResults rendered fields whole. Proven
// live on f7f2eea: hostile todos 10,000,689 chars, board
// 10,601,948, outline 10,001,389, eval 10,054,030; 12,000 normal
// rows 204,889 / 168,945 / 265,779 / 637,577. Offline only.

describe("todos render bounds", () => {
  test("normal list byte-identical, empty unchanged", () => {
    expect(formatTodos([{ id: 1, text: "write tests", done: false }, { id: 2, text: "ship", done: true }]))
      .toBe("☐ #1 write tests\n☑ #2 ship");
    expect(formatTodos([])).toContain("no todos");
  });
  test("hostile text bounded, truncation named, already-marked kept", () => {
    const out = formatTodos(Array.from({ length: 100 }, (_, i) => ({ id: i, text: "x".repeat(100_000), done: false })));
    expect(out).toContain(`[text truncated in todos render: 100000 chars exceeds the ${TODOS_RENDER_TEXT_MAX_CHARS}-char cap]`);
    expect(out.length).toBeLessThan(250_000);
    const marked = `${"x".repeat(TODOS_RENDER_TEXT_MAX_CHARS)}… [text truncated in todos render: 100000 chars exceeds the ${TODOS_RENDER_TEXT_MAX_CHARS}-char cap]`;
    const again = formatTodos([{ id: 1, text: marked, done: false }]);
    expect(again).toContain(marked);
    expect(again.split("truncated in todos render").length - 1).toBe(1);
  });
  test("row cap names omission", () => {
    const out = formatTodos(Array.from({ length: 12_000 }, (_, i) => ({ id: i, text: "do thing", done: false })));
    expect(out).toContain(`Showing ${TODOS_RENDER_ROWS_MAX} of 12000 todos (11000 more omitted in todos render`);
    expect(out.length).toBeLessThan(30_000);
  });
});

function board(over: Partial<TeamBoardData> = {}): TeamBoardData {
  return { name: "alpha", mission: "ship it", status: "active", createdAt: "t0", updatedAt: "t1",
    cards: [{ agent: "scout", task: "look", model: "m1", layer: 1, status: "completed", ms: 1500, note: "done\nmore", updatedAt: "t1" }], ...over };
}
describe("board render bounds", () => {
  test("normal board byte-identical, empty cards unchanged", () => {
    expect(formatBoard(board(), 2)).toBe("BOARD alpha · active · 1 cards · 2 mail\nmission: ship it\n\n  ✓ scout [L1 · m1 · 1.5s]\n      done\n\nupdated t1");
    expect(formatBoard(board({ cards: [], mission: "" }))).toContain("(no cards)");
  });
  test("hostile fields bounded with truncation named", () => {
    const out = formatBoard(board({ name: "n".repeat(50_000), mission: "m".repeat(500_000), updatedAt: "u".repeat(50_000),
      cards: Array.from({ length: 100 }, () => ({ agent: "a".repeat(50_000), task: "t", model: "z".repeat(50_000), status: "pending" as const, updatedAt: "" })) }));
    expect(out).toContain(`[mission truncated in board render: 500000 chars exceeds the ${BOARD_RENDER_MISSION_MAX_CHARS}-char cap]`);
    expect(out).toContain(`[agent truncated in board render: 50000 chars exceeds the ${BOARD_RENDER_ID_MAX_CHARS}-char cap]`);
    expect(out).toContain(`[model truncated in board render: 50000 chars exceeds the ${BOARD_RENDER_ID_MAX_CHARS}-char cap]`);
    expect(out.length).toBeLessThan(200_000);
  });
  test("row cap names omission; hostile shapes do not crash", () => {
    const out = formatBoard(board({ cards: Array.from({ length: 12_000 }, (_, i) => ({ agent: `agent${i}`, task: "t", status: "pending" as const, updatedAt: "" })) }));
    expect(out).toContain(`Showing ${BOARD_RENDER_ROWS_MAX} of 12000 cards (11000 more omitted in board render`);
    const hostile = formatBoard({ name: 42, mission: null, status: "weird", updatedAt: undefined, cards: [{ agent: null, status: "bogus", note: 7, ms: NaN }] } as unknown as TeamBoardData);
    expect(hostile).toContain("BOARD 42");
  });
});

describe("outline render bounds", () => {
  test("normal outline byte-identical, empty unchanged", () => {
    expect(formatOutline([{ kind: "function", name: "main", line: 3 }])).toBe("3: function main");
    expect(formatOutline([])).toBe("(no symbols)");
  });
  test("hostile name bounded; row cap names omission", () => {
    const out = formatOutline(Array.from({ length: 100 }, (_, i) => ({ kind: "function" as const, name: "f".repeat(100_000), line: i })));
    expect(out).toContain(`[name truncated in outline render: 100000 chars exceeds the ${OUTLINE_RENDER_NAME_MAX_CHARS}-char cap]`);
    expect(out.length).toBeLessThan(100_000);
    const rows = formatOutline(Array.from({ length: 12_000 }, (_, i) => ({ kind: "function" as const, name: `fn${i}`, line: i })));
    expect(rows).toContain(`Showing ${OUTLINE_RENDER_ROWS_MAX} of 12000 symbols (11000 more omitted in outline render`);
  });
});

describe("eval render bounds", () => {
  test("normal results unchanged in shape, empty unchanged", () => {
    const out = formatEvalResults([{ model: "m1", task: "t1", passed: true, latencyMs: 12, cost: 0.001 }]);
    expect(out).toContain("m1 | t1 | ✓ | 12ms | $0.001000 | -·0r·0c·0e");
    expect(out).toContain("  m1: 1/1 (100%)");
    expect(out).not.toContain("truncated in eval render");
    expect(formatEvalResults([])).toBe("No eval results.");
  });
  test("hostile model/task bounded in rows and summary", () => {
    const out = formatEvalResults(Array.from({ length: 100 }, () => ({ model: "m".repeat(50_000), task: "t".repeat(50_000), passed: true, latencyMs: 1, cost: 0 })));
    expect(out).toContain(`[model truncated in eval render: 50000 chars exceeds the ${EVAL_RENDER_ID_MAX_CHARS}-char cap]`);
    expect(out).toContain(`[task truncated in eval render: 50000 chars exceeds the ${EVAL_RENDER_ID_MAX_CHARS}-char cap]`);
    expect(out).toContain(": 100/100 (100%)");
    expect(out.length).toBeLessThan(200_000);
  });
  test("row + summary caps name omission, counts aggregate all", () => {
    const out = formatEvalResults(Array.from({ length: 12_000 }, (_, i) => ({ model: `model${i}`, task: `task${i}`, passed: i % 2 === 0, latencyMs: 1, cost: 0 })));
    expect(out).toContain(`Showing ${EVAL_RENDER_ROWS_MAX} of 12000 results (11000 more omitted in eval render`);
    expect(out).toContain(`Showing ${EVAL_RENDER_ROWS_MAX} of 12000 models (11000 more omitted in eval render`);
    expect(out.length).toBeLessThan(120_000);
  });
  test("hostile numeric shapes do not crash", () => {
    const out = formatEvalResults([{ model: "m", task: "t", passed: false, latencyMs: NaN, cost: Infinity, contextWindow: NaN }]);
    expect(out).toContain("0ms | $0.000000 | -·");
  });
});
