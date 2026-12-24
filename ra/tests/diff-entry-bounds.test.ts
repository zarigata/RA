import { describe, expect, test } from "bun:test";
import {
  DIFF_ENTRY_LINES_MAX,
  diffLines,
  diffStats,
  formatDiff,
  formatDiffWithLines,
  intoHunks,
  renderDiffStyled,
  type DiffLine,
} from "../src/diff.ts";

const plain = { add: (s: string) => s, remove: (s: string) => s, context: (s: string) => s, hunk: (s: string) => s };
const junk = (v: unknown) => v as never;

describe("diff direct entry bounds (W1-m)", () => {
  test("normal diffs byte-identical in every export", () => {
    const d = diffLines("a\nb\nc", "a\nB\nc");
    expect(formatDiff(d)).toBe("  a\n- b\n+ B\n  c");
    expect(formatDiffWithLines(d)).toBe("@@ -1,3 +1,3 @@\n1 1   a\n2   - b\n  2 + B\n3 3   c");
    expect(formatDiffWithLines(d, { style: "side-by-side" })).toContain("b");
    expect(renderDiffStyled(d, plain)).toEqual(["@@ -1,3 +1,3 @@", "  a", "- b", "+ B", "  c"]);
    expect(intoHunks(d)).toEqual([{ header: "@@ -1,3 +1,3 @@", lines: d }]);
    expect(diffStats(d)).toEqual({ added: 1, removed: 1 });
    // Pinned legacy primitive coercion still renders.
    expect(formatDiff(junk([{ type: "add", text: 42 }, { type: "remove", text: true }]))).toBe("+ 42\n- true");
  });

  test("junk containers/entries degrade isolated, positions preserved", () => {
    expect(diffLines(junk(null), "x")).toEqual([
      { type: "remove", text: "" },
      { type: "add", text: "x" },
    ]);
    expect(formatDiff(junk(null))).toBe("");
    expect(formatDiff(junk("nope"))).toBe("");
    expect(formatDiff(junk([null, { type: "add", text: "x" }, 7, { type: "bogus", text: "y" }]))).toBe(
      "  \n+ x\n  \n  y",
    );
    expect(intoHunks(junk(null))).toEqual([]);
    expect(intoHunks(junk([null, { type: "add", text: "x" }]))).toEqual([
      { header: "@@ -1,1 +1,2 @@", lines: [{ type: "context", text: "" }, { type: "add", text: "x" }] },
    ]);
    expect(diffStats(junk(null))).toEqual({ added: 0, removed: 0 });
    expect(diffStats(junk([null, { type: "add", text: "x" }, { type: "remove", text: "y" }]))).toEqual({
      added: 1,
      removed: 1,
    });
    expect(formatDiffWithLines(junk(null))).toBe("(no changes)");
    expect(renderDiffStyled(junk(null), plain)).toEqual([]);
  });

  test("foreign code never runs: toString, getters, proxy traps", () => {
    let runs = 0;
    const evil = { toString() { runs++; return "EVIL"; } };
    expect(formatDiff(junk([{ type: "add", text: evil }]))).toBe("+ ");
    expect(formatDiffWithLines(junk([{ type: "add", text: evil }]))).not.toContain("EVIL");
    expect(formatDiffWithLines(junk([{ type: "add", text: evil }]), { style: "side-by-side" })).not.toContain("EVIL");
    // Accessor reads are isolated: a throwing getter/trap degrades
    // its entry, never escapes, and its value is never coerced.
    const getter = { get type(): string { throw new Error("g"); }, text: "x" };
    expect(formatDiff(junk([getter]))).toBe("  x");
    const proxy = new Proxy([], { get() { throw new Error("p"); } });
    expect(formatDiff(junk(proxy))).toBe("");
    expect(diffStats(junk(proxy))).toEqual({ added: 0, removed: 0 });
    expect(diffLines(junk(evil), junk(evil))).toEqual([{ type: "context", text: "" }]);
    expect(runs).toBe(0);
  });

  test("hostile style/opts/context/maxLines fall back honestly", () => {
    const d: DiffLine[] = [{ type: "add", text: "x" }];
    expect(renderDiffStyled(d, junk(null))).toEqual(["@@ -1,0 +1,1 @@", "+ x"]);
    const throwing = { add() { throw new Error("s"); }, remove: plain.remove, context: plain.context, hunk: plain.hunk };
    expect(renderDiffStyled(d, junk(throwing))).toEqual(["@@ -1,0 +1,1 @@", "+ x"]);
    const junkResult = { add: () => ({ toString: () => "EVIL" }), remove: plain.remove, context: plain.context, hunk: plain.hunk };
    expect(renderDiffStyled(d, junk(junkResult))).toEqual(["@@ -1,0 +1,1 @@", "+ x"]);
    expect(renderDiffStyled(d, plain, NaN)).toEqual(["@@ -1,0 +1,1 @@", "+ x"]);
    expect(formatDiffWithLines(d, junk(null))).toBe("@@ -1,0 +1,1 @@\n  1 + x");
    expect(formatDiffWithLines(d, junk({ get maxLines() { throw new Error("o"); } }))).toBe("@@ -1,0 +1,1 @@\n  1 + x");
    expect(intoHunks(d, NaN)).toEqual([{ header: "@@ -1,0 +1,1 @@", lines: d }]);
    expect(intoHunks(d, -5)).toEqual([{ header: "@@ -1,0 +1,1 @@", lines: d }]);
    // Scan cap: stats count only the bounded head, formatDiff names
    // omissions from the declared length.
    const huge: DiffLine[] = Array.from({ length: DIFF_ENTRY_LINES_MAX + 5 }, () => ({ type: "add", text: "x" }));
    expect(diffStats(huge).added).toBe(DIFF_ENTRY_LINES_MAX);
    expect(formatDiff(huge)).toContain(`Showing 1000 of ${DIFF_ENTRY_LINES_MAX + 5} diff lines`);
  });
});
