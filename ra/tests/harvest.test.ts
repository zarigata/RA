// tests/harvest.test.ts — P6.4 own-work bench harvest.
//
// Real commits become bench tasks: fixture = parent tree, solution
// = commit tree, verify = the commit's own tests (pristine). A
// commit whose tests already pass on the parent is dropped — the
// controls are the gate, exactly like hand-written tasks.

import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harvestCandidates, harvestTasks } from "../src/bench/harvest.ts";
import { loadSuite } from "../src/bench/tasks.ts";

function git(repo: string, args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
}

function makeRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), "ra-harvest-repo-"));
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.email", "t@t.local"]);
  git(repo, ["config", "user.name", "T"]);
  writeFileSync(join(repo, "calc.ts"), "export const add = (a: number, b: number) => a + b;\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "init calc"]);
  // Feature commit: new behaviour + pinning test.
  writeFileSync(join(repo, "calc.ts"), "export const add = (a: number, b: number) => a + b;\nexport const mul = (a: number, b: number) => a * b;\n");
  writeFileSync(join(repo, "calc.test.ts"), "import { test, expect } from \"bun:test\";\nimport { mul } from \"./calc.ts\";\ntest(\"mul\", () => { expect(mul(3, 4)).toBe(12); });\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "feat: add mul with test"]);
  // Test-only commit: tests already pass on parent → must be dropped.
  writeFileSync(join(repo, "calc2.test.ts"), "import { test, expect } from \"bun:test\";\nimport { add } from \"./calc.ts\";\ntest(\"add\", () => { expect(add(1, 2)).toBe(3); });\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "test: pin add"]);
  return repo;
}

describe("harvest", () => {
  test("candidates: test-touching small commits only", () => {
    const repo = makeRepo();
    try {
      const cands = harvestCandidates(repo);
      expect(cands.length).toBe(2);
      expect(cands.every((c) => c.testFiles.length >= 1)).toBe(true);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("keeps the feature commit, drops the test-only commit with reason", async () => {
    const repo = makeRepo();
    const tasksRoot = mkdtempSync(join(tmpdir(), "ra-harvest-tasks-"));
    try {
      const result = await harvestTasks(repo, { n: 3, tasksRoot });
      expect(result.kept.length).toBe(1);
      expect(result.kept[0]!.subject).toContain("add mul");
      expect(result.dropped.some((d) => d.reason.includes("control failed"))).toBe(true);
      const tasks = loadSuite("ownwork", tasksRoot);
      expect(tasks.length).toBe(1);
      expect(tasks[0]!.meta.provenance?.commit).toBe(result.kept[0]!.commit);
      expect(existsSync(join(tasks[0]!.dir, "fixture", "calc.ts"))).toBe(true);
      expect(tasks[0]!.instruction).toContain("do not edit test files");
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(tasksRoot, { recursive: true, force: true });
    }
  }, 120_000);
});
