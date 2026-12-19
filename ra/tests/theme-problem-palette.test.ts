// tests/theme-problem-palette.test.ts — W1-m residual: refused user
// theme files surface inline in the TUI theme picker (palette rows),
// not only in `ra doctor`. Rows are informational (activation explains,
// never switches), capped with an honest +N summary, scrubbed like
// doctor, and absent entirely when nothing was refused.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { searchPalette, themeProblemEntries, THEME_PROBLEM_ENTRY_CAP } from "../src/tui/palette.ts";
import { loadUserThemes } from "../../anubis/src/ui.ts";

describe("themeProblemEntries", () => {
  test("no problems = no rows (palette byte-identical)", () => {
    expect(themeProblemEntries([])).toEqual([]);
    // hostile shapes never crash the picker
    expect(themeProblemEntries(undefined as never)).toEqual([]);
    expect(themeProblemEntries(null as never)).toEqual([]);
  });

  test("one refused file = one informational theme row naming file + reason", () => {
    const rows = themeProblemEntries([{ file: "mine.json", reason: "malformed JSON" }]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.category).toBe("theme");
    expect(rows[0]!.label).toBe("theme-refused:mine.json");
    expect(rows[0]!.detail).toContain("malformed JSON");
    expect(rows[0]!.detail).toContain("~/.ra/themes");
    expect(rows[0]!.action).toEqual({ type: "theme-problem", file: "mine.json", reason: "malformed JSON" });
  });

  test("findable from the /theme picker query, alongside real themes", () => {
    const entries = [
      { label: "theme:stone", category: "theme" as const, detail: "Stone", action: { type: "theme" as const, theme: "stone" } },
      ...themeProblemEntries([{ file: "mine.json", reason: "bad hex" }]),
    ];
    const hits = searchPalette("theme:", entries, 40).map((r) => r.entry.label);
    expect(hits).toContain("theme:stone");
    expect(hits).toContain("theme-refused:mine.json");
  });

  test("cap: honest +N summary row, count never lies", () => {
    const problems = Array.from({ length: THEME_PROBLEM_ENTRY_CAP + 5 }, (_, i) => ({ file: `f${i}.json`, reason: "refused" }));
    const rows = themeProblemEntries(problems);
    expect(rows).toHaveLength(THEME_PROBLEM_ENTRY_CAP + 1);
    expect(rows.at(-1)!.label).toBe("theme-refused:+5 more");
    expect(rows.at(-1)!.detail).toContain("ra doctor");
  });

  test("hostile: secret-shaped filename/reason scrubbed, control chars stripped, huge capped", () => {
    const fakeKey = "sk-" + "a".repeat(32);
    const rows = themeProblemEntries([{
      file: `${fakeKey}.json`,
      reason: `unexpected field(s): api_key=${fakeKey}\u0007 ${"x".repeat(5000)}`,
    }]);
    const blob = JSON.stringify(rows);
    expect(blob).not.toContain(fakeKey);
    expect(blob).not.toContain("\u0007");
    expect(rows[0]!.detail!.length).toBeLessThan(300);
  });

  test("hostile shapes: missing fields fall back to named placeholders", () => {
    const rows = themeProblemEntries([{} as never, { file: "", reason: "" }]);
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.label.startsWith("theme-refused:")).toBe(true);
      expect(r.action.type).toBe("theme-problem");
    }
  });

  test("integration: real loader refusal becomes a picker row", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-theme-problem-"));
    try {
      writeFileSync(join(dir, "broken.json"), "{not json");
      const { themes, problems } = loadUserThemes({ dir });
      expect(themes).toHaveLength(0);
      const rows = themeProblemEntries(problems);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.label).toBe("theme-refused:broken.json");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
