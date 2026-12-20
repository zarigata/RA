// tests/bench-external-run-readdir-refusal.test.ts — W1-m residual
// (2026-12-20): benchmark/external + bench/run summary scans
// materialised whole dirs (real benchmarks/runs ~104, polyglot
// practice ~225). Now streaming bounded scans, cap 4,096
// PROVISIONAL each: truncated completeness scans refuse by name
// (partial suite / partial test seed / stale "latest" summary
// never presented as whole), verify truncated scans are named
// harness failures. Normal dirs identical.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  POLYGLOT_DIR_SCAN_MAX, PolyglotDirTooLargeError, loadPolyglotTasks, makeScratch,
} from "../src/benchmark/external/tasks.ts";
import { POLYGLOT_VERIFY_SCAN_MAX, polyglotCheck } from "../src/benchmark/external/verify.ts";
import { BENCH_RUNS_DIR_SCAN_MAX, BenchRunsDirTooLargeError, buildLivePlan } from "../src/bench/run.ts";

const tmpDirs: string[] = [];
afterEach(() => { while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true }); });
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "ra-bench-readdir-"));
  tmpDirs.push(d);
  return d;
}
function junk(dir: string, n: number): void {
  for (let i = 0; i < n; i++) writeFileSync(join(dir, `junk${i}`), "x");
}
function polyFixture(): string {
  const dir = tmp();
  const ex = join(dir, "mini");
  mkdirSync(join(ex, ".docs"), { recursive: true });
  writeFileSync(join(ex, ".docs", "instructions.md"), "Implement f().");
  writeFileSync(join(ex, "mini.py"), "def f():\n    return 1\n");
  writeFileSync(join(ex, "mini_test.py"),
    "import unittest\nfrom mini import f\nclass T(unittest.TestCase):\n    def test_f(self):\n        self.assertEqual(f(), 1)\nif __name__ == '__main__':\n    unittest.main()\n");
  return dir;
}

describe("benchmark/external + bench/run readdir refusal", () => {
  test("caps finite, above real stores", () => {
    expect(POLYGLOT_DIR_SCAN_MAX).toBe(4096);
    expect(POLYGLOT_VERIFY_SCAN_MAX).toBe(4096);
    expect(BENCH_RUNS_DIR_SCAN_MAX).toBe(4096);
  });

  test("loadPolyglotTasks: normal identical, oversize practice refuses, NaN fails closed", () => {
    const dir = polyFixture();
    expect(loadPolyglotTasks(dir).map((t) => t.id)).toEqual(["mini"]);
    expect(() => loadPolyglotTasks(dir, 0)).toThrow(PolyglotDirTooLargeError);
    expect(() => loadPolyglotTasks(dir, Number.NaN)).toThrow(/more than NaN entries/);
    expect(loadPolyglotTasks(tmp())).toEqual([]);
  });

  test("makeScratch: normal seeds test, oversize exercise refuses before creating scratch", () => {
    const dir = polyFixture();
    const task = loadPolyglotTasks(dir)[0];
    const root = tmp();
    const c = makeScratch(task, root, dir);
    expect(readFileSync(join(c, "mini_test.py"), "utf-8")).toContain("test_f");
    const root2 = tmp();
    expect(() => makeScratch(task, root2, dir, 1)).toThrow(PolyglotDirTooLargeError);
    expect(existsSync(join(root2, "polyglot-py"))).toBe(false);
  });

  test("polyglotCheck: normal pass, truncated scratch/exercise are named harness failures", async () => {
    const dir = polyFixture();
    const scratch = tmp();
    writeFileSync(join(scratch, "mini.py"), "def f():\n    return 1\n");
    expect((await polyglotCheck(dir, "mini", scratch)).passed).toBe(true);
    junk(scratch, 3);
    const trunc = await polyglotCheck(dir, "mini", scratch, 2);
    expect(trunc.passed).toBe(false);
    expect(trunc.failure).toBe("harness");
    expect(trunc.reason).toContain("more than 2 entries");
    // Exercise dir truncated before any _test.py found: not "no test".
    const bare = tmp();
    const ex = join(bare, "mini");
    mkdirSync(ex, { recursive: true });
    junk(ex, 3);
    const noTest = await polyglotCheck(bare, "mini", scratch, 2);
    expect(noTest.reason).toContain("more than 2 entries");
    expect((await polyglotCheck(bare, "mini", scratch, 100)).reason).toBe("no _test.py for exercise");
  });

  test("buildLivePlan: oversize runs dir refuses instead of stale latest summary", () => {
    const cwd = tmp();
    const runs = join(cwd, "benchmarks", "runs");
    mkdirSync(runs, { recursive: true });
    junk(runs, 3);
    expect(() => buildLivePlan({ cwd, runsScanMax: 2, tasksRoot: join(process.cwd(), "benchmarks", "tasks") }))
      .toThrow(BenchRunsDirTooLargeError);
    expect(() => buildLivePlan({ cwd, runsScanMax: Number.NaN, tasksRoot: join(process.cwd(), "benchmarks", "tasks") }))
      .toThrow(/more than NaN entries/);
  });
});
