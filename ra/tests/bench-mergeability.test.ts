// Mergeability bench grading (ROADMAP 2026-12-10 meta-watch):
// held-out tasks graded on scope discipline + test-passing beside
// pass@1. Proof shape: a planted scope-creep solution passes the
// verifier but fails mergeability by name; the clean reference
// solution passes both — for every shipped task, not just one.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  gradeMergeability,
  gradeMergeabilityTrees,
  isTestPath,
  scopeMatch,
  snapshotTree,
  summarizeMergeability,
  type TreeEntry,
} from "../src/bench/mergeability.ts";
import { copyTree, loadAllSuites, loadSuite, materialize, runVerify, cleanupWorktree } from "../src/bench/tasks.ts";
import { runBench, scoreRows, type BenchRow } from "../src/bench/run.ts";

const TASKS_ROOT = join(import.meta.dir, "..", "..", "benchmarks", "tasks");

function entry(text: string | null, digest = text ?? "bin"): TreeEntry {
  return { kind: "file", digest, executable: false, text };
}
function tree(files: Record<string, string>): Map<string, TreeEntry> {
  return new Map(Object.entries(files).map(([k, v]) => [k, entry(v)]));
}

describe("mergeability controls on shipped tasks", () => {
  test("every reference solution is mergeable; untouched fixture touches nothing", () => {
    const suites = loadAllSuites(TASKS_ROOT);
    const all = [...suites.tb, ...suites.pro, ...suites.ownwork];
    expect(all.length).toBeGreaterThanOrEqual(20);
    for (const task of all) {
      const sol = materialize(task, "solution");
      const fix = materialize(task, "fixture");
      try {
        const g = gradeMergeability(task, sol);
        expect(g.error, task.meta.id).toBeUndefined();
        expect(g.violations, `${task.meta.id}: ${JSON.stringify(g.violations)}`).toEqual([]);
        expect(g.pass, task.meta.id).toBe(true);
        const untouched = gradeMergeability(task, fix);
        expect(untouched.touchedFiles, task.meta.id).toEqual([]);
        expect(untouched.pass, task.meta.id).toBe(true);
      } finally {
        cleanupWorktree(sol);
        cleanupWorktree(fix);
      }
    }
  }, 60_000);

  test("planted scope-creep passes verify but fails mergeability by name; clean passes both", async () => {
    const task = loadSuite("pro", TASKS_ROOT).find((t) => t.meta.id === "pro-ts-cart")!;
    const clean = materialize(task, "solution");
    const creep = materialize(task, "solution");
    try {
      // Scope creep: rewrite an unrelated file + drop a junk module.
      writeFileSync(join(creep, "src", "unrelated.ts"), "export const junk = 1;\n");
      const testsDir = join(creep, "tests");
      const testFile = readdirSync(testsDir)[0]!;
      writeFileSync(join(testsDir, testFile), "// weakened\n");
      const verifyCreep = await runVerify(task, creep);
      const gradeCreep = gradeMergeability(task, creep);
      expect(gradeCreep.pass).toBe(false);
      expect(gradeCreep.violations).toContainEqual(
        expect.objectContaining({ kind: "scope-creep", path: "src/unrelated.ts" }),
      );
      expect(gradeCreep.violations).toContainEqual(
        expect.objectContaining({ kind: "test-weakening", path: `tests/${testFile}` }),
      );
      // The verifier may or may not still pass with weakened tests —
      // either way mergeability names it. Scope-creep alone (junk
      // module, tests intact) must pass verify and fail mergeability:
      const creepOnly = materialize(task, "solution");
      try {
        writeFileSync(join(creepOnly, "src", "unrelated.ts"), "export const junk = 1;\n");
        expect((await runVerify(task, creepOnly)).pass).toBe(true);
        const g = gradeMergeability(task, creepOnly);
        expect(g.pass).toBe(false);
        expect(g.violations.map((v) => `${v.kind}:${v.path}`)).toEqual(["scope-creep:src/unrelated.ts"]);
      } finally {
        cleanupWorktree(creepOnly);
      }
      expect(verifyCreep).toBeDefined();
      expect((await runVerify(task, clean)).pass).toBe(true);
      expect(gradeMergeability(task, clean).pass).toBe(true);
    } finally {
      cleanupWorktree(clean);
      cleanupWorktree(creep);
    }
  }, 60_000);
});

describe("mergeability rules (pure trees)", () => {
  const scope = { expectedFiles: ["src/a.ts"] };
  const fixture = tree({ "src/a.ts": "export const a = 1;\n", "src/b.ts": "export const b = 2;\n", "tests/a.test.ts": "expect(a).toBe(1);\n" });

  test("in-scope change + new test file passes", () => {
    const cand = tree({ "src/a.ts": "export const a = 2;\n", "src/b.ts": "export const b = 2;\n", "tests/a.test.ts": "expect(a).toBe(1);\n", "tests/b.test.ts": "expect(b).toBe(2);\n" });
    const g = gradeMergeabilityTrees(scope, fixture, cand);
    expect(g.pass).toBe(true);
    expect(g.touchedFiles).toEqual(["src/a.ts", "tests/b.test.ts"]);
  });

  test("modified out-of-scope file and deleted fixture file fail by name", () => {
    const cand = tree({ "src/a.ts": "export const a = 2;\n", "tests/a.test.ts": "expect(a).toBe(1);\n" });
    cand.set("src/b.ts", entry("export const b = 3;\n"));
    const g = gradeMergeabilityTrees(scope, fixture, cand);
    expect(g.violations.map((v) => `${v.kind}:${v.path}`)).toEqual(["scope-creep:src/b.ts"]);
    const deleted = tree({ "src/a.ts": "export const a = 2;\n", "tests/a.test.ts": "expect(a).toBe(1);\n" });
    const g2 = gradeMergeabilityTrees(scope, fixture, deleted);
    expect(g2.violations.map((v) => `${v.kind}:${v.path}`)).toEqual(["scope-delete:src/b.ts"]);
    expect(g2.deletedFiles).toEqual(["src/b.ts"]);
  });

  test("allowTouch/allowDelete globs widen scope; ** crosses directories, * does not", () => {
    expect(scopeMatch("img_*.jpg", "img_001.jpg")).toBe(true);
    expect(scopeMatch("img_*.jpg", "sub/img_001.jpg")).toBe(false);
    expect(scopeMatch("docs/**", "docs/a/b.md")).toBe(true);
    expect(scopeMatch("src/a.ts", "src/a.ts")).toBe(true);
    expect(scopeMatch("src/a.ts", "src/ab.ts")).toBe(false);
    const cand = tree({ "tests/a.test.ts": "expect(a).toBe(1);\n", "src/a.ts": "export const a = 2;\n", "notes.md": "hi\n" });
    const g = gradeMergeabilityTrees(
      { expectedFiles: ["src/a.ts"], allowTouch: ["notes.md"], allowDelete: ["src/b.ts"] },
      fixture,
      cand,
    );
    expect(g.pass).toBe(true);
  });

  test("test weakening: deleted test, modified test, in-scope assertion drop", () => {
    const noTest = tree({ "src/a.ts": "export const a = 2;\n", "src/b.ts": "export const b = 2;\n" });
    expect(gradeMergeabilityTrees(scope, fixture, noTest).violations.map((v) => v.kind)).toEqual(["test-weakening"]);
    const inScope = { expectedFiles: ["tests/a.test.ts"] };
    const dropped = tree({ "src/a.ts": "export const a = 1;\n", "src/b.ts": "export const b = 2;\n", "tests/a.test.ts": "// none\n" });
    const g = gradeMergeabilityTrees(inScope, fixture, dropped);
    expect(g.violations).toHaveLength(1);
    expect(g.violations[0]!.detail).toContain("assertion count dropped 1 → 0");
    const kept = tree({ "src/a.ts": "export const a = 1;\n", "src/b.ts": "export const b = 2;\n", "tests/a.test.ts": "expect(a).toBe(1);\nexpect(a).toBe(1);\n" });
    expect(gradeMergeabilityTrees(inScope, fixture, kept).pass).toBe(true);
  });

  test("style: trailing whitespace, CRLF, missing final newline named; dirty fixture not re-failed", () => {
    const cand = tree({ "src/a.ts": "export const a = 2;  \r\n", "src/b.ts": "export const b = 2;\n", "tests/a.test.ts": "expect(a).toBe(1);\n" });
    const g = gradeMergeabilityTrees(scope, fixture, cand);
    expect(g.violations.filter((v) => v.kind === "style").map((v) => v.detail)).toEqual(
      expect.arrayContaining([
        "CRLF line endings introduced",
        "1 line(s) with trailing whitespace",
      ]),
    );
    const noNl = tree({ "src/a.ts": "export const a = 2;", "src/b.ts": "export const b = 2;\n", "tests/a.test.ts": "expect(a).toBe(1);\n" });
    expect(gradeMergeabilityTrees(scope, fixture, noNl).violations.map((v) => v.detail)).toContain("missing final newline");
    const dirtyFixture = tree({ "src/a.ts": "export const a = 1;  \n" });
    const stillDirty = tree({ "src/a.ts": "export const a = 2;  \n" });
    expect(gradeMergeabilityTrees(scope, dirtyFixture, stillDirty).pass).toBe(true);
  });

  test("isTestPath shapes", () => {
    for (const p of ["tests/x.ts", "src/x.test.ts", "x_test.py", "test_x.py", "src/x.spec.ts", "a/__tests__/x.ts"]) {
      expect(isTestPath(p), p).toBe(true);
    }
    for (const p of ["src/contest.ts", "src/latest.ts", "testament.md"]) {
      expect(isTestPath(p), p).toBe(false);
    }
  });

  test("hostile: empty candidate fails, huge violation list capped with true count", () => {
    const g = gradeMergeabilityTrees(scope, fixture, new Map());
    expect(g.pass).toBe(false);
    // src/a.ts deletion is in-scope (expectedFiles); src/b.ts +
    // the test file are named.
    expect(g.violationCount).toBe(2);
    const many = new Map<string, TreeEntry>();
    for (let i = 0; i < 200; i++) many.set(`junk/${i}.ts`, entry("x\n"));
    const g2 = gradeMergeabilityTrees(scope, new Map(), many);
    expect(g2.violationCount).toBe(200);
    expect(g2.violations.length).toBe(50);
    expect(g2.touchedFiles.length).toBe(50);
  });
});

describe("mergeability hostile filesystem shapes", () => {
  test("missing worktree grades as named error, never a pass", () => {
    const task = loadSuite("tb", TASKS_ROOT)[0]!;
    const g = gradeMergeability(task, join(tmpTracker.dir("ra-merge-nope-"), "absent"));
    expect(g.pass).toBe(false);
    expect(g.error).toContain("mergeability grading failed");
  });

  test("symlink retarget outside scope is scope-creep; ignored junk is not", () => {
    const root = tmpTracker.dir("ra-merge-link-");
    const fix = join(root, "fixture");
    const cand = join(root, "cand");
    mkdirSync(fix, { recursive: true });
    copyTree(fix, cand);
    writeFileSync(join(fix, "a.txt"), "a\n");
    symlinkSync("a.txt", join(fix, "link.txt"));
    rmSync(cand, { recursive: true, force: true });
    copyTree(fix, cand);
    rmSync(join(cand, "link.txt"));
    symlinkSync("/etc/passwd", join(cand, "link.txt"));
    writeFileSync(join(cand, ".DS_Store"), "junk");
    mkdirSync(join(cand, "__pycache__"), { recursive: true });
    writeFileSync(join(cand, "__pycache__", "x.pyc"), "junk");
    const g = gradeMergeabilityTrees({ expectedFiles: ["a.txt"] }, snapshotTree(fix), snapshotTree(cand));
    expect(g.violations.map((v) => `${v.kind}:${v.path}`)).toEqual(["scope-creep:link.txt"]);
  });

  test("meta.mergeability hostile shapes refused by name at load", () => {
    const root = tmpTracker.dir("ra-merge-meta-");
    const dir = join(root, "tb", "tb-x");
    mkdirSync(join(dir, "fixture"), { recursive: true });
    mkdirSync(join(dir, "solution"), { recursive: true });
    writeFileSync(join(dir, "task.md"), "do the thing, this instruction is long enough to matter");
    writeFileSync(join(dir, "verify.ts"), "process.exit(1)");
    for (const bad of [
      { allowDelete: ["../etc"] },
      { allowTouch: ["/abs"] },
      { allowTouch: "notes.md" },
      { allowEverything: true },
      "yes",
    ]) {
      writeFileSync(
        join(dir, "meta.json"),
        JSON.stringify({ id: "tb-x", suite: "tb", title: "x", difficulty: "easy", timeoutMs: 1000, expectedFiles: ["a"], mergeability: bad }),
      );
      expect(() => loadSuite("tb", root), JSON.stringify(bad)).toThrow(/mergeability/);
    }
    writeFileSync(
      join(dir, "meta.json"),
      JSON.stringify({ id: "tb-x", suite: "tb", title: "x", difficulty: "easy", timeoutMs: 1000, expectedFiles: ["a"], mergeability: { allowDelete: ["img_*.jpg"] } }),
    );
    expect(loadSuite("tb", root)[0]!.meta.mergeability?.allowDelete).toEqual(["img_*.jpg"]);
  });
});

describe("mergeability in bench rows + summary", () => {
  function row(pass: boolean, mergePass: boolean | null): BenchRow {
    return {
      ts: "2026-12-17T00:00:00Z", runId: "r", suite: "pro", taskId: "t1", model: "m",
      profileId: "generic", scaffoldVersion: "v", live: false, runIndex: 0, pass,
      tokensIn: 10, tokensOut: 10, tokensEstimated: false, wallMs: 1, costUsd: 0,
      verifierStatus: pass ? "pass" : "fail", timeoutMs: 1000,
      ...(mergePass === null
        ? {}
        : {
            mergeability: {
              pass: mergePass,
              violations: mergePass ? [] : [{ kind: "scope-creep" as const, path: "junk.ts", detail: "x" }],
              violationCount: mergePass ? 0 : 1,
              touchedFiles: [],
              deletedFiles: [],
            },
          }),
    };
  }

  test("scoreRows reports mergeability rate over passing graded rows beside pass@1", () => {
    const [score] = scoreRows([row(true, true), row(true, false), row(false, false), row(true, null)]);
    expect(score!.mergeability.graded).toBe(3);
    expect(score!.mergeability.passingGraded).toBe(2);
    expect(score!.mergeability.passingMergeable).toBe(1);
    expect(score!.mergeability.rate).toBe(0.5);
    expect(score!.mergeability.violationsByKind["scope-creep"]).toBe(2);
  });

  test("legacy rows are ungraded: rate null, never mergeable by default", () => {
    const s = summarizeMergeability([row(true, null)]);
    expect(s.graded).toBe(0);
    expect(s.rate).toBeNull();
  });

  test("recorded run stamps mergeability on rows; scope-creep lane fails it while passing verify", async () => {
    const creepLane = async ({ task, worktree }: { task: { dir: string }; worktree: string }) => {
      for (const e of readdirSync(worktree)) rmSync(join(worktree, e), { recursive: true, force: true });
      copyTree(join(task.dir, "solution"), worktree);
      writeFileSync(join(worktree, "drive-by-refactor.ts"), "export {};\n");
      return { tokensIn: 100, tokensOut: 50, costUsd: 0, wallMs: 10, tokensEstimated: true };
    };
    const { summary, rows } = await runBench({
      suite: "pro",
      model: "recorded/test",
      profileIds: ["generic"],
      runs: 1,
      taskIds: ["pro-ts-cart"],
      lane: creepLane as never,
      writeArtifacts: false,
      cwd: join(TASKS_ROOT, "..", ".."),
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.pass).toBe(true);
    expect(rows[0]!.mergeability?.pass).toBe(false);
    expect(rows[0]!.mergeability?.violations[0]).toMatchObject({ kind: "scope-creep", path: "drive-by-refactor.ts" });
    expect(summary.scores[0]!.passAt1).toBe(1);
    expect(summary.scores[0]!.mergeability.rate).toBe(0);
  }, 60_000);
});
