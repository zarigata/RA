// P4.10 benchmark programme tests: task-set loading, verify controls
// (solution passes / fixture fails), fixture isolation, constant-scaffold
// invariance, scoring math, and tuned-labelling transition rules.

import { describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BenchTaskError,
  cleanupWorktree,
  loadAllSuites,
  loadSuite,
  materialize,
  runControl,
  runControls,
} from "../src/bench/tasks.ts";

const TASKS_ROOT = join(import.meta.dir, "..", "..", "benchmarks", "tasks");

describe("bench task sets (P4.10)", () => {
  test("tb suite loads 12 tasks, pro suite loads 8, ids sorted and unique", () => {
    const suites = loadAllSuites(TASKS_ROOT);
    expect(suites.tb.length).toBe(12);
    expect(suites.pro.length).toBe(8);
    const ids = [...suites.tb, ...suites.pro].map((t) => t.meta.id);
    expect(new Set(ids).size).toBe(20);
    expect(suites.tb.map((t) => t.meta.id)).toEqual([...suites.tb.map((t) => t.meta.id)].sort());
    for (const t of [...suites.tb, ...suites.pro]) {
      expect(t.instruction.length).toBeGreaterThan(40);
      expect(t.meta.expectedFiles.length).toBeGreaterThan(0);
    }
  });

  test("malformed task fails loudly with a named error", () => {
    const root = mkdtempSync(join(tmpdir(), "ra-bench-bad-"));
    try {
      const dir = join(root, "tb", "tb-broken");
      mkdirSync(join(dir, "fixture"), { recursive: true });
      mkdirSync(join(dir, "solution"), { recursive: true });
      writeFileSync(join(dir, "meta.json"), JSON.stringify({ id: "tb-broken", suite: "pro", title: "x", difficulty: "easy", timeoutMs: 1000, expectedFiles: ["a"] }));
      writeFileSync(join(dir, "task.md"), "do the thing, this instruction is long enough to matter");
      writeFileSync(join(dir, "verify.ts"), "process.exit(1)");
      expect(() => loadSuite("tb", root)).toThrow(BenchTaskError);
      expect(() => loadSuite("tb", root)).toThrow(/meta\.suite/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("missing suite directory fails loudly", () => {
    expect(() => loadSuite("tb", join(tmpdir(), "ra-bench-nope-xyz"))).toThrow(BenchTaskError);
  });

  test("materialize isolates the worktree from the source fixture", () => {
    const task = loadSuite("tb", TASKS_ROOT).find((t) => t.meta.id === "tb-dedupe")!;
    const wt = materialize(task, "fixture");
    try {
      writeFileSync(join(wt, "data.txt"), "MUTATED\n");
      expect(readFileSync(join(task.dir, "fixture", "data.txt"), "utf-8")).not.toContain("MUTATED");
      expect(readFileSync(join(wt, "data.txt"), "utf-8")).toBe("MUTATED\n");
    } finally {
      cleanupWorktree(wt);
    }
    expect(existsSync(wt)).toBe(false);
  });

  test("materialize preserves symlink targets verbatim and exec bits", () => {
    const suites = loadAllSuites(TASKS_ROOT);
    const link = suites.tb.find((t) => t.meta.id === "tb-symlink-repair")!;
    const wt = materialize(link, "fixture");
    try {
      expect(lstatSync(join(wt, "readme.link")).isSymbolicLink()).toBe(true);
      expect(readlinkSync(join(wt, "readme.link"))).toBe("readme.txt"); // broken, as shipped
    } finally {
      cleanupWorktree(wt);
    }
    const script = suites.tb.find((t) => t.meta.id === "tb-fix-script")!;
    const sol = materialize(script, "solution");
    try {
      expect(statSync(join(sol, "run.sh")).mode & 0o111).not.toBe(0);
    } finally {
      cleanupWorktree(sol);
    }
  });

  test("every verify script passes on its solution and fails on its fixture (20/20 controls)", async () => {
    const suites = loadAllSuites(TASKS_ROOT);
    const results = await runControls([...suites.tb, ...suites.pro]);
    const bad = results.filter((r) => !r.ok);
    expect(bad.map((r) => `${r.taskId}: ${r.detail}`)).toEqual([]);
    expect(results.length).toBe(20);
  }, 120_000);

  test("single-task control reports both directions", async () => {
    const task = loadSuite("pro", TASKS_ROOT).find((t) => t.meta.id === "pro-ts-refactor")!;
    const r = await runControl(task);
    expect(r.solutionPasses).toBe(true);
    expect(r.fixtureFails).toBe(true);
    expect(r.ok).toBe(true);
  }, 60_000);
});
