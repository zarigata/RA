// tests/bench-external-read-bounds.test.ts — W1-m residual (2026-12-20):
// benchmark/external + benchmark/runner reads, eval.ts agent-file checks,
// legion pilot/apply-profiles own-source reads. Verdict real: dataset
// gz whole + gunzip expansion uncapped, polyglot instr/stub, local
// fixture jsonl/json, agent solution.py, scenario yaml, file_contains
// targets, ~20 eval verify reads, matrix/drafts/test sources all read
// whole unbounded (fifo blocked, huge file OOM'd); apply-profiles read
// the test file AFTER writing the matrix (partial-apply hazard). Now
// stat-first caps (PROVISIONAL): refuse BY NAME where truncation would
// change results or reach a write, skip/fail-check where best-effort,
// normal sizes unchanged.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  rmSync, truncateSync, writeFileSync, readFileSync,
  closeSync, openSync, mkdirSync,
} from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  loadSuite, loadSuiteFromDir, loadPolyglotTasks,
  DATASET_GZ_MAX_BYTES, DATASET_TEXT_MAX_BYTES, POLYGLOT_FILE_MAX_BYTES,
} from "../src/benchmark/external/tasks.ts";
import { verifyExternalTask, SOLUTION_MAX_BYTES } from "../src/benchmark/external/verify.ts";
import {
  runScenario, checkFileContains, parseScenarioYaml,
  SCENARIO_MAX_BYTES, FILE_CONTAINS_MAX_BYTES,
} from "../src/benchmark/runner.ts";
import { EVAL_TASKS, EVAL_FILE_MAX_BYTES } from "../src/eval.ts";
import {
  readMatrixSource, pilotPaths,
  MATRIX_SOURCE_MAX_BYTES, DRAFT_MAX_BYTES, MATRIX_TEST_MAX_BYTES,
} from "../src/legion/pilot.ts";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

// Every temp dir goes through the tracker so afterAll removes the ones
// no test's finally block owns, whether the tests pass or fail (issue #25).
const tmp = makeTmpTracker();
afterAll(() => tmp.cleanup());
function dir(): string { return tmp.dir("ra-bench-ext-bounds-"); }
function sparse(path: string, bytes: number): void {
  const fd = openSync(path, "w"); truncateSync(path, bytes); closeSync(fd);
}
function mkfifo(path: string): boolean {
  if (process.platform === "win32") return false;
  return spawnSync("mkfifo", [path]).status === 0;
}
const heTask = {
  task_id: "HumanEval/900", prompt: "def double(x):\n    pass\n",
  entry_point: "double", test: "def check(c):\n    assert c(3) == 6\n",
};

describe("benchmark/external+runner, eval, pilot read bounds (W1-m residual)", () => {
  test("cap pins are literal", () => {
    expect(DATASET_GZ_MAX_BYTES).toBe(64 * 1024 * 1024);
    expect(DATASET_TEXT_MAX_BYTES).toBe(256 * 1024 * 1024);
    expect(POLYGLOT_FILE_MAX_BYTES).toBe(1024 * 1024);
    expect(SOLUTION_MAX_BYTES).toBe(1024 * 1024);
    expect(SCENARIO_MAX_BYTES).toBe(256 * 1024);
    expect(FILE_CONTAINS_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(EVAL_FILE_MAX_BYTES).toBe(1024 * 1024);
    expect(MATRIX_SOURCE_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(DRAFT_MAX_BYTES).toBe(1024 * 1024);
    expect(MATRIX_TEST_MAX_BYTES).toBe(4 * 1024 * 1024);
  });

  test("local fixture normal unchanged; oversize/fifo dataset refuses by name", () => {
    const d = dir();
    try {
      writeFileSync(join(d, "humanevalplus.jsonl"), JSON.stringify(heTask) + "\n");
      expect(loadSuiteFromDir("humanevalplus", d).length).toBe(1);
      sparse(join(d, "humanevalplus.jsonl"), DATASET_TEXT_MAX_BYTES + 1);
      expect(() => loadSuiteFromDir("humanevalplus", d)).toThrow(/too large/);
      rmSync(join(d, "humanevalplus.jsonl"));
      if (mkfifo(join(d, "humanevalplus.jsonl"))) {
        expect(() => loadSuiteFromDir("humanevalplus", d)).toThrow(/not a readable file/);
      }
      sparse(join(d, "mbppplus.json"), DATASET_TEXT_MAX_BYTES + 1);
      expect(() => loadSuiteFromDir("mbppplus", d)).toThrow(/too large/);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("cached gz normal loads; oversize/corrupt gz refuses by name", async () => {
    const d = dir();
    try {
      const cache = join(d, "cache"); mkdirSync(cache);
      const gz = join(cache, "HumanEvalPlus-OriginFmt.jsonl.gz");
      writeFileSync(gz, gzipSync(JSON.stringify(heTask) + "\n"));
      expect((await loadSuite("humanevalplus", cache)).length).toBe(1);
      writeFileSync(gz, "not gzip at all");
      await expect(loadSuite("humanevalplus", cache)).rejects.toThrow(/gunzip failed/);
      sparse(gz, DATASET_GZ_MAX_BYTES + 1);
      await expect(loadSuite("humanevalplus", cache)).rejects.toThrow(/too large/);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("polyglot normal unchanged; oversize instr / fifo stub skips exercise", () => {
    const d = dir();
    try {
      const ex = join(d, "mini"); mkdirSync(join(ex, ".docs"), { recursive: true });
      writeFileSync(join(ex, ".docs", "instructions.md"), "# Mini\nImplement rot(s).");
      writeFileSync(join(ex, "mini.py"), "def rot(s):\n    pass\n");
      expect(loadPolyglotTasks(d).length).toBe(1);
      sparse(join(ex, ".docs", "instructions.md"), POLYGLOT_FILE_MAX_BYTES + 1);
      expect(loadPolyglotTasks(d).length).toBe(0);
      writeFileSync(join(ex, ".docs", "instructions.md"), "# Mini\nImplement rot(s).");
      rmSync(join(ex, "mini.py"));
      if (mkfifo(join(ex, "mini.py"))) expect(loadPolyglotTasks(d).length).toBe(0);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("solution.py normal passes; oversize/fifo named harness fail; missing fallback kept", async () => {
    const d = dir();
    try {
      const task = loadSuiteFromDir("humanevalplus", (() => {
        const f = dir(); writeFileSync(join(f, "humanevalplus.jsonl"), JSON.stringify(heTask) + "\n"); return f;
      })())[0];
      writeFileSync(join(d, "solution.py"), "def double(x):\n    return x * 2\n");
      expect((await verifyExternalTask(task, d)).passed).toBe(true);
      sparse(join(d, "solution.py"), SOLUTION_MAX_BYTES + 1);
      const big = await verifyExternalTask(task, d, "```python\ndef double(x):\n    return x * 2\n```");
      expect(big.passed).toBe(false);
      expect(big.reason).toContain("too large");
      rmSync(join(d, "solution.py"));
      if (mkfifo(join(d, "solution.py"))) {
        const fifo = await verifyExternalTask(task, d);
        expect(fifo.passed).toBe(false);
        expect(fifo.reason).toContain("not a readable file");
        rmSync(join(d, "solution.py"));
      }
      const fallback = await verifyExternalTask(task, d, "```python\ndef double(x):\n    return x * 2\n```");
      expect(fallback.passed).toBe(true);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("scenario normal parses; oversize/fifo scenario refuses by name", async () => {
    const d = dir();
    try {
      expect(parseScenarioYaml("name: smoke\nprompt: hi\ncwd: ~/x\n").name).toBe("smoke");
      const p = join(d, "scenario.yaml");
      sparse(p, SCENARIO_MAX_BYTES + 1);
      await expect(runScenario(p)).rejects.toThrow(/too large/);
      rmSync(p);
      if (mkfifo(p)) await expect(runScenario(p)).rejects.toThrow(/not a readable file/);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("file_contains normal/missing-text unchanged; oversize/fifo named fail", () => {
    const d = dir();
    try {
      const p = join(d, "out.html");
      writeFileSync(p, "<h1>Hello</h1>");
      expect(checkFileContains(p, "hello")).toBe(true);
      expect(checkFileContains(p, "bye")).toContain("missing");
      sparse(p, FILE_CONTAINS_MAX_BYTES + 1);
      expect(checkFileContains(p, "hello")).toContain("too large");
      rmSync(p);
      if (mkfifo(p)) expect(checkFileContains(p, "hello")).toContain("not a readable file");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("eval verify normal passes; oversize/fifo agent file fails, never blocks/passes", () => {
    const d = dir();
    try {
      const sum = EVAL_TASKS.find((t) => t.name === "sum-function")!;
      writeFileSync(join(d, "add.py"), "def add(a, b):\n    return a + b\n");
      expect(sum.verify(d)).toBe(true);
      // Pattern present at head but file oversize: must not false-pass.
      writeFileSync(join(d, "add.py"), "def add(a, b):\n");
      const fd = openSync(join(d, "add.py"), "r+"); truncateSync(fd, EVAL_FILE_MAX_BYTES + 1); closeSync(fd);
      expect(sum.verify(d)).toBe(false);
      rmSync(join(d, "add.py"));
      if (mkfifo(join(d, "add.py"))) expect(sum.verify(d)).toBe(false);
      const json = EVAL_TASKS.find((t) => t.name === "json-config")!;
      sparse(join(d, "config.json"), EVAL_FILE_MAX_BYTES + 1);
      expect(json.verify(d)).toBe(false);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("pilot matrix normal unchanged; oversize/fifo refuses by name", () => {
    const d = dir();
    try {
      const p = join(d, pilotPaths(d).matrixRel);
      mkdirSync(join(d, "ra/src/harness"), { recursive: true });
      writeFileSync(p, "// matrix\n");
      expect(readMatrixSource(d)).toBe("// matrix\n");
      sparse(p, MATRIX_SOURCE_MAX_BYTES + 1);
      expect(() => readMatrixSource(d)).toThrow(/too large/);
      rmSync(p);
      if (mkfifo(p)) expect(() => readMatrixSource(d)).toThrow(/not a readable file/);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("apply-profiles normal inserts; oversize draft/test refuses with NO writes", () => {
    const d = dir();
    try {
      const matrix = join(d, "matrix.ts"), testF = join(d, "matrix.test.ts"), drafts = join(d, "drafts");
      mkdirSync(drafts);
      const matrixSrc = 'export const P = [\n  profile("a", {\n  }),\n];\n\n/** Bare model id */\n';
      writeFileSync(matrix, matrixSrc);
      writeFileSync(testF, "expect(HARNESS_PROFILES.length).toBe(1);\n");
      writeFileSync(join(drafts, "group-1.ts"), '  profile("b", {\n  }),');
      const cli = join(import.meta.dir, "../src/legion/apply-profiles-cli.ts");
      const run = () => spawnSync("bun", ["run", cli, matrix, testF, drafts], { encoding: "utf-8", timeout: 30_000 });
      const ok = run();
      expect(ok.status).toBe(0);
      expect(ok.stdout).toContain("inserted:b");
      expect(readFileSync(matrix, "utf-8")).toContain('profile("b"');
      expect(readFileSync(testF, "utf-8")).toContain("toBe(2)");
      // Oversize draft: refuse, matrix byte-identical.
      const before = readFileSync(matrix, "utf-8");
      sparse(join(drafts, "group-2.ts"), DRAFT_MAX_BYTES + 1);
      const badDraft = run();
      expect(badDraft.status).toBe(1);
      expect(badDraft.stderr).toContain("too large");
      expect(readFileSync(matrix, "utf-8")).toBe(before);
      rmSync(join(drafts, "group-2.ts"));
      // Oversize test file: refuse BEFORE matrix write (no partial apply).
      writeFileSync(join(drafts, "group-2.ts"), '  profile("c", {\n  }),');
      sparse(testF, MATRIX_TEST_MAX_BYTES + 1);
      const badTest = run();
      expect(badTest.status).toBe(1);
      expect(badTest.stderr).toContain("too large");
      expect(readFileSync(matrix, "utf-8")).toBe(before);
      expect(readFileSync(matrix, "utf-8")).not.toContain('profile("c"');
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
