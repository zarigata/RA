// W1-m symbols.ts direct entry bounds (2026-12-24 loop 2116Z).
// Pre-fix probe at 19a7269: outlineSymbols raw-threw on junk
// source and retained 500k symbols from a direct huge source;
// formatOutline raw-threw on junk list/entries and hostile
// getters, and ran a foreign name's toString. Recorded/mocked
// only, no live model.
import { describe, expect, test } from "bun:test";
import {
  OUTLINE_MAX_SOURCE_CHARS,
  OUTLINE_MAX_SYMBOLS,
  formatOutline,
  outlineSymbols,
} from "../src/symbols.ts";

describe("symbols entry bounds", () => {
  test("junk source is absent, never throws or runs foreign code", () => {
    let ran = false;
    const hostile = { toString() { ran = true; throw new Error("boom"); } };
    for (const junk of [null, undefined, 42, true, [], hostile, Object.create(null)]) {
      expect(outlineSymbols(junk as never)).toEqual([]);
    }
    expect(ran).toBe(false);
    expect(outlineSymbols("")).toEqual([]);
  });

  test("symbol retention capped; normal outline byte-identical", () => {
    const many = Array.from({ length: 50_000 }, (_, i) => `function f${i}(){}`).join("\n");
    const capped = outlineSymbols(many);
    expect(capped.length).toBe(OUTLINE_MAX_SYMBOLS);
    expect(capped[0]).toEqual({ kind: "function", name: "f0", line: 1 });
    expect(capped[capped.length - 1].name).toBe(`f${OUTLINE_MAX_SYMBOLS - 1}`);
    // Negative control / normal pin: exact pre-fix output.
    const src = "export function main() {}\nclass Foo {}\nconst x = 1;\n";
    expect(outlineSymbols(src)).toEqual([
      { kind: "function", name: "main", line: 1 },
      { kind: "class", name: "Foo", line: 2 },
      { kind: "const", name: "x", line: 3 },
    ]);
    expect(formatOutline(outlineSymbols(src))).toBe("1: function main\n2: class Foo\n3: const x");
  });

  test("oversize source scan head-bounded at a line boundary", () => {
    const head = "function early(){}\n";
    const filler = "// filler line\n".repeat(Math.ceil(OUTLINE_MAX_SOURCE_CHARS / 15));
    const src = head + filler + "function late(){}\n";
    expect(src.length).toBeGreaterThan(OUTLINE_MAX_SOURCE_CHARS);
    const t0 = Date.now();
    expect(outlineSymbols(src)).toEqual([{ kind: "function", name: "early", line: 1 }]);
    expect(Date.now() - t0).toBeLessThan(2_000);
    // At-cap source still scanned whole (pin).
    const atCap = "function a(){}\n" + "//x\n".repeat(100);
    expect(outlineSymbols(atCap)).toEqual([{ kind: "function", name: "a", line: 1 }]);
  });

  test("junk list/entries skipped; foreign code never runs", () => {
    let ran = false;
    const foreign = { toString() { ran = true; return "evil"; } };
    expect(formatOutline(null as never)).toBe("(no symbols)");
    expect(formatOutline("x" as never)).toBe("(no symbols)");
    expect(formatOutline([null, 42, "x", [], { kind: "function", name: foreign, line: 1 },
      { kind: foreign, name: "f", line: 1 },
      { kind: "function", name: "f", line: Number.NaN },
      { kind: "function", name: "f", line: "1" }] as never)).toBe("(no symbols)");
    expect(formatOutline([{ get kind() { throw new Error("getter"); }, name: "f", line: 1 }] as never))
      .toBe("(no symbols)");
    expect(ran).toBe(false);
    // Mixed junk + valid: valid renders byte-identical.
    expect(formatOutline([null, { kind: "function", name: "main", line: 3 }] as never))
      .toBe("3: function main");
    expect(formatOutline([])).toBe("(no symbols)");
  });
});
