// tests/legion-grep-budget.test.ts — W1-m residual (2026-12-21):
// legion grep worker regex time budget. The pattern is model-supplied
// and tested in-process per line over up to 4,000 files with no
// deadline; JSC's ~1 s regex watchdog caps one hostile line (silently
// returning false) but N hostile lines multiply it — proven live:
// 20 lines of 60×`a`+`b` vs `(a+)+$` hung the worker past 8 s.
// Now: wall-clock budget (PROVISIONAL 10 s, aligned with the main
// grep tool's rg timeout) checked between lines/files; expiry keeps
// hits found and names results partial, never a bare no-match.
// Pattern length capped; invalid regex refused by name.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  runToolWorker, DEFAULT_LEGION_CONFIG,
  GREP_WORKER_BUDGET_MS, GREP_WORKER_PATTERN_MAX_CHARS,
} from "../src/legion/tool-workers.ts";

function dir(): string { return mkdtempSync(join(tmpdir(), "ra-legion-grep-budget-")); }
const HOSTILE_LINE = "a".repeat(60) + "b";

describe("legion grep worker regex time budget (W1-m residual)", () => {
  test("cap pins are literal", () => {
    expect(GREP_WORKER_BUDGET_MS).toBe(10_000);
    expect(GREP_WORKER_PATTERN_MAX_CHARS).toBe(4096);
  });

  test("hostile pattern over many lines stops at budget, partial named", async () => {
    const d = dir();
    try {
      writeFileSync(join(d, "a.txt"), (HOSTILE_LINE + "\n").repeat(30));
      const t0 = Date.now();
      const out = await runToolWorker("grep", { pattern: "(a+)+$" }, d, DEFAULT_LEGION_CONFIG, { grepBudgetMs: 1500 });
      const elapsed = Date.now() - t0;
      // Budget 1.5 s + at most one line's engine watchdog (~1 s) +
      // load slack; pre-fix this ran ~30 s (one watchdog per line).
      expect(elapsed).toBeLessThan(6000);
      expect(out.summary).toContain("[grep truncated: time budget 1500ms exceeded — results partial]");
      expect(out.summary).toContain("no matches for /(a+)+$/");
    } finally { rmSync(d, { recursive: true, force: true }); }
  }, 30_000);

  test("hits found before expiry are kept, still partial", async () => {
    const d = dir();
    try {
      writeFileSync(join(d, "a.txt"), "needle here\n" + (HOSTILE_LINE + "\n").repeat(30));
      const out = await runToolWorker("grep", { pattern: "needle|(a+)+$" }, d, DEFAULT_LEGION_CONFIG, { grepBudgetMs: 1500 });
      expect(out.summary).toContain("a.txt:1: needle here");
      expect(out.summary).toContain("results partial");
    } finally { rmSync(d, { recursive: true, force: true }); }
  }, 30_000);

  test("normal grep unchanged: hits and bare no-match carry no budget note", async () => {
    const d = dir();
    try {
      writeFileSync(join(d, "a.txt"), "hello world\nsecond line\n");
      const hit = await runToolWorker("grep", { pattern: "hello" }, d, DEFAULT_LEGION_CONFIG);
      expect(hit.summary).toBe("a.txt:1: hello world");
      const miss = await runToolWorker("grep", { pattern: "absent" }, d, DEFAULT_LEGION_CONFIG);
      expect(miss.summary).toBe("no matches for /absent/");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("invalid regex refused by name, not raw SyntaxError", async () => {
    const d = dir();
    try {
      await expect(runToolWorker("grep", { pattern: "([" }, d, DEFAULT_LEGION_CONFIG))
        .rejects.toThrow(/grep worker: pattern is not a valid regex/);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("oversize pattern refused by name with cap and size", async () => {
    const d = dir();
    try {
      const huge = "a".repeat(GREP_WORKER_PATTERN_MAX_CHARS + 1);
      await expect(runToolWorker("grep", { pattern: huge }, d, DEFAULT_LEGION_CONFIG))
        .rejects.toThrow(/pattern exceeds 4096 chars \(got 4097\)/);
      // Exactly at cap still runs.
      writeFileSync(join(d, "a.txt"), "xz\n");
      const atCap = "x" + "y?".repeat(2047) + "z";
      expect(atCap.length).toBe(GREP_WORKER_PATTERN_MAX_CHARS);
      const out = await runToolWorker("grep", { pattern: atCap }, d, DEFAULT_LEGION_CONFIG);
      expect(out.summary).toContain("a.txt:1: xz");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("hostile budget values fall back to the default, never zero/infinite", async () => {
    const d = dir();
    try {
      writeFileSync(join(d, "a.txt"), "hello\n");
      for (const grepBudgetMs of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
        const out = await runToolWorker("grep", { pattern: "hello" }, d, DEFAULT_LEGION_CONFIG, { grepBudgetMs });
        expect(out.summary).toBe("a.txt:1: hello");
      }
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
