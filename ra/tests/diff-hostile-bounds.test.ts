// W1-m hostile diff bounds: diffLines is fed whole files by the
// approval preview (old/new) and tribunal with no line cap; the raw
// LCS table is O(n·m) memory (8k×8k lines ≈ 0.5 GB RSS measured
// 2026-12-21, 20k lines OOMs before the approval prompt renders).
// Prefix/suffix trim keeps small edits in huge files exact and
// linear; a middle above DIFF_MAX_LINE_PRODUCT degrades to a coarse
// remove-all/add-all transform instead of a quadratic allocation.
import { describe, expect, test } from "bun:test";
import { DIFF_MAX_LINE_PRODUCT, diffLines, diffStats } from "../src/diff.ts";
import { editDiffPreview } from "../src/approvals.ts";

const lines = (n: number, tag: string) =>
  Array.from({ length: n }, (_, i) => `${tag} line ${i}`);

describe("diffLines hostile bounds", () => {
  test("cap matches the checkpoint/board-undo precedent", () => {
    expect(DIFF_MAX_LINE_PRODUCT).toBe(4_000_000);
  });

  test("huge file, one changed line: exact counts, no quadratic table", () => {
    const a = lines(20_000, "same");
    const b = [...a];
    b[10_000] = "changed line";
    const d = diffLines(a.join("\n"), b.join("\n"));
    expect(diffStats(d)).toEqual({ added: 1, removed: 1 });
    expect(d.filter((l) => l.type === "context")).toHaveLength(19_999);
    expect(d.find((l) => l.type === "add")?.text).toBe("changed line");
  });

  test("huge identical files are all context", () => {
    const text = lines(20_000, "same").join("\n");
    const d = diffLines(text, text);
    expect(diffStats(d)).toEqual({ added: 0, removed: 0 });
    expect(d).toHaveLength(20_000);
  });

  test("middle above cap degrades coarse: valid transform, no LCS context hunt", () => {
    // Shared lines every 100 would be LCS context pre-fix; above the
    // cap the middle must come back remove-all/add-all (bounded).
    const mk = (tag: string) => {
      const out: string[] = [];
      for (let i = 0; i < 3_000; i++) {
        out.push(`${tag} line ${i}`);
        if (i % 100 === 0) out.push("shared anchor");
      }
      return out;
    };
    const a = mk("old");
    const b = mk("new");
    expect(a.length * b.length).toBeGreaterThan(DIFF_MAX_LINE_PRODUCT);
    const d = diffLines(a.join("\n"), b.join("\n"));
    expect(d.filter((l) => l.type === "context")).toHaveLength(0);
    expect(diffStats(d)).toEqual({ added: b.length, removed: a.length });
    // Still a valid old→new transform: context+add rebuilds b,
    // context+remove rebuilds a.
    expect(d.filter((l) => l.type !== "remove").map((l) => l.text)).toEqual(b);
    expect(d.filter((l) => l.type !== "add").map((l) => l.text)).toEqual(a);
  });

  test("common prefix/suffix survive a coarse middle", () => {
    const head = lines(50, "head");
    const tail = lines(50, "tail");
    const a = [...head, ...lines(3_000, "old"), ...tail];
    const b = [...head, ...lines(3_000, "new"), ...tail];
    const d = diffLines(a.join("\n"), b.join("\n"));
    expect(diffStats(d)).toEqual({ added: 3_000, removed: 3_000 });
    expect(d.filter((l) => l.type === "context")).toHaveLength(100);
    expect(d[0]).toEqual({ type: "context", text: "head line 0" });
    expect(d[d.length - 1]).toEqual({ type: "context", text: "tail line 49" });
  });

  test("approval preview of a huge-file edit stays bounded and shows the change", () => {
    const a = lines(20_000, "same");
    const b = [...a];
    b[10_000] = "changed line";
    const preview = editDiffPreview(a.join("\n"), b.join("\n"));
    expect(preview.split("\n").length).toBeLessThanOrEqual(41);
    expect(preview).toContain("changed line");
  });

  test("empty and single-line edges unchanged", () => {
    expect(diffLines("", "")).toEqual([{ type: "context", text: "" }]);
    expect(diffStats(diffLines("", "x"))).toEqual({ added: 1, removed: 1 });
    expect(diffStats(diffLines("x", ""))).toEqual({ added: 1, removed: 1 });
  });
});
