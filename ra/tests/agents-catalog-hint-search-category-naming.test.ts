// W1-m (2026-12-23): hint/search category naming for parse-capped
// categories. Pre-fix proven live at 78fc431: a 100,000-char category
// parse-capped to exactly 512 rendered in renderAgentCatalogHint,
// searchAgentCatalog hit rows and the no-match category list with NO
// truncation marker (519/606/635 chars, no "100000") — silent
// truncation, while formatCatalog already named it. Fix: hint/search
// category labels carry categoryTruncatedFrom (largest original among
// merged same-base categories, mirroring formatCatalog); junk
// originals ignored, hostile getter degrades, normal output identical.
// No paid runs.

import { describe, expect, test } from "bun:test";
import {
  parseAgentFrontmatter, renderAgentCatalogHint, searchAgentCatalog,
} from "../src/agents/catalog.ts";

const entry = (over: any = {}): any => ({
  role: "scout", category: "core", description: "finds things",
  mode: "subagent", scope: "builtin", path: "/x/scout.md", ...over,
});
const capped = (from = 100_000): any => {
  const p = parseAgentFrontmatter(
    `---\ndescription: finds things\ncategory: ${"y".repeat(from)}\n---\nbody`);
  return entry({ category: p.category, categoryTruncatedFrom: p.categoryTruncatedFrom });
};
const MARKER = "… [category truncated in render: 100000 chars exceeds the 512-char cap]";

describe("hint/search parse-capped category naming", () => {
  test("inline hint names the parse-cap truncation", () => {
    const hint = renderAgentCatalogHint([capped()]);
    expect(hint).toBe(`${"y".repeat(512)}${MARKER}: scout`);
    expect(hint).not.toContain("y".repeat(513));
  });

  test("search hit row and no-match list name it", () => {
    expect(searchAgentCatalog([capped()], "scout"))
      .toContain(`scout (${"y".repeat(512)}${MARKER}) — finds things`);
    expect(searchAgentCatalog([capped()], "nomatchterm"))
      .toContain(`categories: ${"y".repeat(512)}${MARKER})`);
  });

  test("large-catalog pinned + counts lines name it, merged max wins", () => {
    const many = [
      capped(600),
      entry({ role: "alpha", category: "y".repeat(512), categoryTruncatedFrom: 100_000 }),
      ...Array.from({ length: 25 }, (_, i) =>
        entry({ role: `r${i}`, category: `cat${i}` })),
    ];
    const hint = renderAgentCatalogHint(many, 100_000);
    expect(hint).toContain(`${"y".repeat(512)}${MARKER}: scout, alpha, r0, r1, r2, r3, r4, r5 (pinned)`);
    expect(hint).not.toContain("600 chars");
    // Counts path: capped category outside the pinned head.
    const counts = renderAgentCatalogHint([
      ...Array.from({ length: 25 }, (_, i) =>
        entry({ role: `r${i}`, category: "core" })),
      capped(),
    ], 100_000);
    expect(counts).toContain(`${"y".repeat(512)}${MARKER} 1`);
  });

  test("exactly-cap and normal categories carry no marker", () => {
    const exact = entry({ category: "y".repeat(512) });
    expect(renderAgentCatalogHint([exact])).toBe(`${"y".repeat(512)}: scout`);
    expect(renderAgentCatalogHint([entry()])).toBe("core: scout");
    expect(searchAgentCatalog([entry()], "scout"))
      .toContain("scout (core) — finds things");
    expect(searchAgentCatalog([entry()], "nomatchterm"))
      .toContain("categories: core)");
  });

  test("junk originals ignored; huge supplied text names its own length", () => {
    for (const junk of [null, "100000", Number.NaN, Number.POSITIVE_INFINITY, -5, 512, {}]) {
      const e = entry({ category: "y".repeat(512), categoryTruncatedFrom: junk });
      expect(renderAgentCatalogHint([e])).toBe(`${"y".repeat(512)}: scout`);
    }
    const huge = entry({ category: "y".repeat(100_000), categoryTruncatedFrom: 200_000 });
    expect(renderAgentCatalogHint([huge])).toContain(
      "… [category truncated in render: 200000 chars exceeds the 512-char cap]");
    const hugeNoFrom = entry({ category: "y".repeat(100_000) });
    expect(searchAgentCatalog([hugeNoFrom], "scout")).toContain(MARKER);
  });

  test("hostile getter / null / already-marked degrade, never throw", () => {
    const evil = entry({ category: "y".repeat(512) });
    Object.defineProperty(evil, "categoryTruncatedFrom", {
      get() { throw new Error("boom"); },
    });
    expect(renderAgentCatalogHint([evil])).toBe(`${"y".repeat(512)}: scout`);
    expect(searchAgentCatalog([evil], "scout")).toContain("scout (");
    expect(searchAgentCatalog([evil], "nomatchterm")).toContain("categories:");
    expect(renderAgentCatalogHint(null as any)).toBe("");
    const marked = entry({
      category: `${"y".repeat(512)}${MARKER}`, categoryTruncatedFrom: 100_000,
    });
    const hint = renderAgentCatalogHint([marked]);
    expect(hint).toBe(`${"y".repeat(512)}${MARKER}: scout`);
    expect(hint.match(/truncated/g)).toHaveLength(1);
  });
});
