// W1-m tui/fuzzy.ts entry bounds (loop 1646Z): junk shapes raw-threw
// out of the palette matcher, one junk item masked every valid row,
// and query/text/items/indices scans were unbounded. Valid paths
// pinned byte-identical.
import { describe, expect, test } from "bun:test";
import {
  fuzzyMatch, fuzzyFilter, highlightMatches,
  FUZZY_QUERY_MAX_CHARS, FUZZY_TEXT_MAX_CHARS,
  FUZZY_ITEMS_SCAN_MAX, FUZZY_LIMIT_MAX, FUZZY_INDICES_SCAN_MAX,
} from "../src/tui/fuzzy.ts";

const noMatch = { matched: false, indices: [], score: 0 };

describe("fuzzyMatch entry bounds", () => {
  test("valid paths byte-unchanged", () => {
    expect(fuzzyMatch("the", "theme:desert").matched).toBe(true);
    expect(fuzzyMatch("xyz", "theme:desert")).toEqual(noMatch);
    expect(fuzzyMatch("", "anything")).toEqual({ matched: true, indices: [], score: 0 });
    expect(fuzzyMatch("qu", "/quick").indices).toEqual([1, 2]);
  });
  test("non-string query/text is no-match, never a throw or match-all", () => {
    for (const bad of [null, undefined, 42, {}, [], true]) {
      expect(fuzzyMatch(bad as never, "theme")).toEqual(noMatch);
      expect(fuzzyMatch("the", bad as never)).toEqual(noMatch);
    }
  });
  test("oversized query/text refused whole, not truncated into a match", () => {
    const bigQuery = "a".repeat(FUZZY_QUERY_MAX_CHARS + 1);
    expect(fuzzyMatch(bigQuery, "a".repeat(FUZZY_QUERY_MAX_CHARS + 1))).toEqual(noMatch);
    expect(fuzzyMatch("a", "a".repeat(FUZZY_TEXT_MAX_CHARS + 1))).toEqual(noMatch);
    // at-cap still works
    expect(fuzzyMatch("a".repeat(FUZZY_QUERY_MAX_CHARS), "a".repeat(FUZZY_QUERY_MAX_CHARS)).matched).toBe(true);
    expect(fuzzyMatch("a", "a".repeat(FUZZY_TEXT_MAX_CHARS)).matched).toBe(true);
  });
});

describe("fuzzyFilter entry bounds", () => {
  test("valid ranking/order byte-unchanged", () => {
    const items = [{ text: "/quick", value: 1 }, { text: "agent:ptah", value: 2 }];
    expect(fuzzyFilter("qu", items as never)[0]!.item.text).toBe("/quick");
    expect(fuzzyFilter("", items as never)).toHaveLength(2);
  });
  test("non-array items / non-string query yield empty, never throw", () => {
    for (const bad of [null, undefined, 42, {}, "x"]) {
      expect(fuzzyFilter("q", bad as never)).toEqual([]);
    }
    expect(fuzzyFilter(null as never, [{ text: "q", value: 1 }] as never)).toEqual([]);
  });
  test("junk items do not mask valid rows", () => {
    const evil = {};
    Object.defineProperty(evil, "text", { get() { throw new Error("boom"); } });
    const items = [null, undefined, 42, { text: 42, value: 0 }, evil, { text: "/quick", value: 1 }];
    const out = fuzzyFilter("qu", items as never);
    expect(out).toHaveLength(1);
    expect(out[0]!.item.value).toBe(1);
  });
  test("hostile limit falls back / clamps, never unbounded", () => {
    const items = Array.from({ length: 700 }, (_, i) => ({ text: `item${i}`, value: i }));
    expect(fuzzyFilter("item", items as never, Number.NaN)).toHaveLength(60);
    expect(fuzzyFilter("item", items as never, Number.POSITIVE_INFINITY)).toHaveLength(60);
    expect(fuzzyFilter("item", items as never, "x" as never)).toHaveLength(60);
    expect(fuzzyFilter("item", items as never, 10_000)).toHaveLength(FUZZY_LIMIT_MAX);
    expect(fuzzyFilter("item", items as never, -5)).toEqual([]);
    expect(fuzzyFilter("item", items as never, 0)).toEqual([]);
    expect(fuzzyFilter("item", items as never, 2.9)).toHaveLength(2);
  });
  test("items scan capped: match beyond the cap is not reached", () => {
    const items = [
      ...Array.from({ length: FUZZY_ITEMS_SCAN_MAX }, (_, i) => ({ text: `zzz${i}`, value: i })),
      { text: "/quick", value: 999 },
    ];
    expect(fuzzyFilter("qu", items as never)).toEqual([]);
  });
});

describe("highlightMatches entry bounds", () => {
  test("valid path byte-unchanged", () => {
    expect(highlightMatches("theme", [0, 1], "<", ">")).toBe("<th>eme");
    expect(highlightMatches("theme", [], "<", ">")).toBe("theme");
  });
  test("junk shapes never throw or coerce markers", () => {
    expect(highlightMatches(null as never, [0], "<", ">")).toBe("");
    expect(highlightMatches("theme", null as never, "<", ">")).toBe("theme");
    expect(highlightMatches("theme", [0], { toString: () => "\x1b[31m" } as never, ">")).toBe("t>heme");
    expect(highlightMatches("theme", [0], "<", null as never)).toBe("<theme");
  });
  test("junk indices ignored; indices scan capped", () => {
    expect(highlightMatches("theme", [-1, 1.5, Number.NaN, 99, "0" as never], "<", ">")).toBe("theme");
    const many = [...Array.from({ length: FUZZY_INDICES_SCAN_MAX }, () => 99), 0];
    expect(highlightMatches("theme", many, "<", ">")).toBe("theme");
  });
});
