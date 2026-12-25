// W1-m tui/history.ts entry bounds: junk at createPromptHistory/add/up
// degrades (never throws/coerces/injects), stored entries are
// control-stripped + capped PROVISIONAL, valid flow byte-identical.
import { describe, expect, test } from "bun:test";
import {
  createPromptHistory, HISTORY_LIMIT,
  HISTORY_ENTRY_MAX_CHARS, HISTORY_DRAFT_MAX_CHARS,
} from "../src/tui/history.ts";

const ESC = "\x1b";
const mem = () => {
  const box: { saved: string[] | null } = { saved: null };
  return { box, store: { read: () => [] as string[], write: (e: string[]) => { box.saved = e; } } };
};

describe("tui history entry bounds", () => {
  test("persisted: junk degrades, never spreads/coerces, count+size capped", () => {
    const { store } = mem();
    expect(createPromptHistory(null as never, store).entries()).toEqual([]);
    expect(createPromptHistory("abc" as never, store).entries()).toEqual([]);
    expect(createPromptHistory([1, null, {}, "ok", ""] as never, store).entries()).toEqual(["ok"]);
    const many = createPromptHistory(Array(100_000).fill("x"), store);
    expect(many.entries().length).toBe(HISTORY_LIMIT);
    const huge = createPromptHistory(["a".repeat(500_000)], store);
    expect(huge.entries()[0]!.length).toBe(HISTORY_ENTRY_MAX_CHARS);
    const trap = new Proxy([], { get() { throw new Error("trap"); } });
    expect(createPromptHistory(trap as never, store).entries()).toEqual([]);
    const evil: unknown[] = ["keep"];
    Object.defineProperty(evil, "1", { enumerable: true, get() { throw new Error("getter"); } });
    evil.length = 2;
    expect(createPromptHistory(evil as never, store).entries()).toEqual(["keep"]);
  });

  test("persisted/read entries: controls stripped, newline+tab kept", () => {
    const { store } = mem();
    const h = createPromptHistory([`${ESC}[31mred${ESC}[0m\nline\t2`], store);
    expect(h.entries()).toEqual([" [31mred [0m\nline\t2"]);
    const fromRead = createPromptHistory([], {
      read: () => Array(100_000).fill("y") as string[], write: () => {},
    });
    expect(fromRead.entries().length).toBe(HISTORY_LIMIT);
    expect(createPromptHistory([], { read: () => ({}) as never, write: () => {} }).entries()).toEqual([]);
    expect(createPromptHistory([], { read: () => { throw new Error("io"); }, write: () => {} }).entries()).toEqual([]);
  });

  test("store: junk store/read/write degrade, no surprise default write", () => {
    expect(createPromptHistory(["a"], null as never).entries()).toEqual(["a"]);
    const h = createPromptHistory([], { read: 42 as never, write: "x" as never });
    h.add("hi");
    expect(h.entries()).toEqual(["hi"]);
    const getterStore: Record<string, unknown> = {};
    Object.defineProperty(getterStore, "read", { get() { throw new Error("getter"); } });
    expect(createPromptHistory(["b"], getterStore as never).entries()).toEqual(["b"]);
  });

  test("add: junk ignored, huge capped, controls stripped, dedup+trim kept", () => {
    const { box, store } = mem();
    const h = createPromptHistory([], store);
    h.add(42 as never); h.add(null as never); h.add("   ");
    expect(h.entries()).toEqual([]);
    expect(box.saved).toBeNull();
    h.add("  hello  ");
    h.add("hello"); // consecutive dedup
    expect(h.entries()).toEqual(["hello"]);
    h.add(`${ESC}[31mred\nnext`);
    expect(h.entries()[1]).toBe("[31mred\nnext"); // ESC stripped, trim eats the space
    h.add("b".repeat(1_000_000));
    expect(h.entries()[2]!.length).toBe(HISTORY_ENTRY_MAX_CHARS);
    expect(JSON.stringify(box.saved).length).toBeLessThan(HISTORY_ENTRY_MAX_CHARS + 1024);
  });

  test("add: throwing/mutating write cannot crash or corrupt state", () => {
    const h = createPromptHistory([], {
      read: () => [], write: () => { throw new Error("disk full"); },
    });
    h.add("hi");
    expect(h.entries()).toEqual(["hi"]);
    const h2 = createPromptHistory([], {
      read: () => [], write: (e: string[]) => { e.length = 0; e.push("injected"); },
    });
    h2.add("real");
    expect(h2.entries()).toEqual(["real"]);
  });

  test("up/down: junk/huge draft bounded, valid navigation byte-identical", () => {
    const { store } = mem();
    const h = createPromptHistory(["one", "two"], store);
    expect(h.up("draft")).toBe("two");
    expect(h.up("draft")).toBe("one");
    expect(h.up("draft")).toBe("one");
    expect(h.browsing()).toBe(true);
    expect(h.down()).toBe("two");
    expect(h.down()).toBe("draft");
    expect(h.down()).toBeNull();
    expect(h.browsing()).toBe(false);
    const j = createPromptHistory(["a"], store);
    expect(j.up(42 as never)).toBe("a");
    expect(j.down()).toBe("");
    const big = createPromptHistory(["a"], store);
    big.up("d".repeat(500_000) + ESC + "[31m");
    const restored = big.down()!;
    expect(restored.length).toBe(HISTORY_DRAFT_MAX_CHARS);
    expect(restored).not.toContain(ESC);
    expect(createPromptHistory([], store).up("x")).toBeNull();
  });

  test("add resets browsing and bounds to HISTORY_LIMIT", () => {
    const { store } = mem();
    const h = createPromptHistory(Array.from({ length: HISTORY_LIMIT }, (_, i) => `p${i}`), store);
    h.up("draft");
    h.add("newest");
    expect(h.browsing()).toBe(false);
    expect(h.entries().length).toBe(HISTORY_LIMIT);
    expect(h.entries()[0]).toBe("p1");
    expect(h.entries()[HISTORY_LIMIT - 1]).toBe("newest");
  });
});
