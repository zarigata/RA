// tests/truncate-entry-bounds.test.ts — W1-m anubis truncate.ts
// entry null/hostile bounds. Pre-fix live at 739eee5: junk text
// raw-threw, NaN threshold kept 100K chars whole ("NaN chars
// elided"), negative head/tail kept ~all, circular/BigInt/
// hostile-toJSON threw, huge separator made a 9.9M-char list
// render, hostile element getters threw, safeEntries
// materialised 100K entries, safeErrText echoed 100K.
import { describe, expect, test } from "bun:test";
import {
  truncate, truncateJson, capRenderField, capRenderList,
  renderArr, renderOmitted, safeEntries, safeKeys, safeErrText,
} from "../../anubis/src/truncate.ts";

describe("truncate entry bounds", () => {
  test("junk text reads as absent, invalid bounds fall back, normal identical", () => {
    for (const junk of [null, undefined, 42, {}, ["x"]]) {
      expect(truncate(junk as never)).toBe("");
    }
    expect(truncate("short")).toBe("short");
    const long = "x".repeat(100000);
    for (const bad of [NaN, Infinity, -Infinity, "9" as never]) {
      const out = truncate(long, bad);
      expect(out.length).toBeLessThan(4000);
      expect(out).not.toContain("NaN");
    }
    expect(truncate(long, -5).length).toBeLessThan(100);
    expect(truncate("x".repeat(5000), 100, -50, -50).length).toBeLessThan(100);
    expect(truncate("x".repeat(5000), 100, NaN, NaN)).not.toContain("NaN");
    expect(truncate("x".repeat(5000), 100.9, 10.9, 10.9)).toContain("4980 chars elided");
  });

  test("truncateJson: unserializable named, never throws", () => {
    const circ: Record<string, unknown> = {}; circ.self = circ;
    for (const v of [circ, 10n, undefined, () => 1, Symbol("s"),
      { toJSON() { throw new Error("boom"); } }]) {
      expect(truncateJson(v)).toBe("[unserializable value]");
    }
    expect(truncateJson({ a: 1 })).toBe('{"a":1}');
    expect(truncateJson("plain")).toBe("plain");
    expect(truncateJson({ a: "x".repeat(100000) }).length).toBeLessThan(4000);
  });

  test("capRenderField/capRenderList: junk caps and separator bounded", () => {
    expect(capRenderField("x".repeat(5000), NaN).length).toBeLessThan(600);
    expect(capRenderField("x".repeat(5000), Infinity).length).toBeLessThan(600);
    expect(capRenderField("hello world", -1)).toContain("11 chars total");
    expect(capRenderField("hello", 512)).toBe("hello");
    expect(capRenderList(["a", "b"], null as never)).toBe("a, b");
    expect(capRenderList(["a", "b", "c"], ",", -1)).toBe("… [+3 more omitted in render]");
    const nanList = capRenderList(Array(500).fill("x"), ",", NaN);
    expect(nanList).toContain("+400 more omitted");
    expect(nanList).not.toContain("NaN");
    expect(capRenderList(Array(100).fill("x"), "y".repeat(100000)).length).toBeLessThan(7000);
    expect(capRenderList(["a", "b"], ", ")).toBe("a, b");
  });

  test("hostile element getters read as absent rows, never throw", () => {
    const a: unknown[] = [{ x: 1 }];
    Object.defineProperty(a, "1", { get() { throw new Error("g"); } });
    a.length = 3; a[2] = { y: 2 };
    expect(renderArr(a)).toEqual([{ x: 1 }, { y: 2 }]);
    const b: unknown[] = ["a"];
    Object.defineProperty(b, "1", { get() { throw new Error("g"); } });
    b.length = 2;
    expect(capRenderList(b, ",")).toBe("a,");
    expect(renderArr(null)).toEqual([]);
    expect(renderArr([{ a: 1 }, null, "s", 7])).toEqual([{ a: 1 }]);
  });

  test("renderOmitted/safeKeys: junk counts bounded, normal identical", () => {
    expect(renderOmitted(NaN, 0, "rows")).toBe("");
    expect(renderOmitted(Infinity, 0, "rows")).toBe("");
    expect(renderOmitted(10, 1, "n".repeat(100000)).length).toBeLessThan(200);
    expect(renderOmitted(10, 3, "rows")).toBe("… [+7 more rows omitted in render]");
    expect(renderOmitted(3, 3, "rows")).toBe("");
    expect(safeKeys({ a: 1, b: 2, c: 3 }, -1)).toEqual([]);
    expect(safeKeys({ a: 1, b: 2 }, NaN)).toEqual(["a", "b"]);
  });

  test("safeEntries capped per-entry hostile-safe; safeErrText capped", () => {
    const big = Object.fromEntries(Array.from({ length: 100000 }, (_, i) => ["k" + i, i]));
    expect(safeEntries(big).length).toBe(4096);
    const hostile: Record<string, unknown> = { good: 1 };
    Object.defineProperty(hostile, "bad", { enumerable: true, get() { throw new Error("g"); } });
    expect(safeEntries(hostile)).toEqual([["good", 1]]);
    expect(safeEntries({ a: 1 })).toEqual([["a", 1]]);
    expect(safeEntries(null)).toEqual([]);
    const err = safeErrText(new Error("e".repeat(100000)));
    expect(err.length).toBeLessThan(8300);
    expect(err).toContain("100000 chars total");
    expect(safeErrText(new Error("plain failure"))).toBe("plain failure");
    expect(safeErrText(null)).toBe("null"); // pre-existing normal path
  });
});
