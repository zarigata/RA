// tests/bench-legion-read-bounds.test.ts — W1-m residual (2026-12-20):
// benchmark/eval/legion store whole-file reads. Verdict real: eval-status
// store, bench meta/rows/summary scans, hybrid meta/rows/summaries, bench
// task meta/task.md, legion context packets and grep/read tool workers all
// read whole unbounded (fifo blocked, huge file OOM'd); rows read as empty
// would silently re-run cells and append duplicates. Now stat-first caps
// (PROVISIONAL): refuse BY NAME where a save/resume would clobber, skip
// like malformed where reads are best-effort, normal sizes unchanged.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync, rmSync, truncateSync, writeFileSync,
  closeSync, openSync, mkdirSync, statSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadEvalStatusStore, saveEvalStatusStore, EVAL_STATUS_MAX_BYTES } from "../src/bench/status.ts";
import {
  loadBenchMeta, loadBenchRows, benchMetaPath, benchRowsPath,
  BENCH_META_MAX_BYTES, BENCH_ROWS_MAX_BYTES, BENCH_SUMMARY_MAX_BYTES,
} from "../src/bench/run.ts";
import {
  loadHybridMeta, loadHybridRows, loadLatestHybridSummary, listHybridSummaries,
  loadHybridSummaryByRun, hybridMetaPath, hybridRowsPath, hybridRunsDir,
} from "../src/bench/hybrid.ts";
import { loadSuite, BenchTaskError, BENCH_TASK_META_MAX_BYTES, BENCH_TASK_MD_MAX_BYTES } from "../src/bench/tasks.ts";
import { buildContextPacket, PACKET_FILE_HEAD_MAX_BYTES } from "../src/legion/context.ts";
import { runToolWorker, DEFAULT_LEGION_CONFIG, GREP_FILE_MAX_BYTES, READ_WORKER_HEAD_MAX_BYTES } from "../src/legion/tool-workers.ts";

function dir(): string { return mkdtempSync(join(tmpdir(), "ra-bench-legion-bounds-")); }
function sparse(path: string, bytes: number): void {
  const fd = openSync(path, "w"); truncateSync(path, bytes); closeSync(fd);
}
function mkfifo(path: string): boolean {
  if (process.platform === "win32") return false;
  return spawnSync("mkfifo", [path]).status === 0;
}

describe("bench/eval/legion store whole-file read bounds (W1-m residual)", () => {
  test("cap pins are literal", () => {
    expect(EVAL_STATUS_MAX_BYTES).toBe(1024 * 1024);
    expect(BENCH_META_MAX_BYTES).toBe(1024 * 1024);
    expect(BENCH_ROWS_MAX_BYTES).toBe(16 * 1024 * 1024);
    expect(BENCH_SUMMARY_MAX_BYTES).toBe(8 * 1024 * 1024);
    expect(BENCH_TASK_META_MAX_BYTES).toBe(256 * 1024);
    expect(BENCH_TASK_MD_MAX_BYTES).toBe(1024 * 1024);
    expect(PACKET_FILE_HEAD_MAX_BYTES).toBe(1024 * 1024);
    expect(GREP_FILE_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(READ_WORKER_HEAD_MAX_BYTES).toBe(1024 * 1024);
  });

  test("eval-status normal + missing unchanged; oversize refuses by name, no wipe", () => {
    const d = dir();
    try {
      const p = join(d, "eval-status.json");
      expect(loadEvalStatusStore(p)).toEqual({ version: 1, tuned: {} });
      saveEvalStatusStore({ version: 1, tuned: {} }, p);
      expect(loadEvalStatusStore(p)).toEqual({ version: 1, tuned: {} });
      sparse(p, EVAL_STATUS_MAX_BYTES + 1);
      expect(() => loadEvalStatusStore(p)).toThrow(/too large/);
      // No-wipe pin: the refused load left the file byte-identical size.
      expect(statSync(p).size).toBe(EVAL_STATUS_MAX_BYTES + 1);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("eval-status fifo refuses by name instead of blocking", () => {
    const d = dir();
    try {
      const p = join(d, "eval-status.json");
      if (!mkfifo(p)) return;
      expect(() => loadEvalStatusStore(p)).toThrow(/not a readable file/);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("bench meta normal unchanged; oversize/fifo read as null like malformed", () => {
    const d = dir();
    try {
      writeFileSync(benchMetaPath("r1", d), JSON.stringify({ runId: "r1" }));
      expect((loadBenchMeta("r1", d) as { runId: string }).runId).toBe("r1");
      sparse(benchMetaPath("r2", d), BENCH_META_MAX_BYTES + 1);
      expect(loadBenchMeta("r2", d)).toBeNull();
      if (mkfifo(benchMetaPath("r3", d))) expect(loadBenchMeta("r3", d)).toBeNull();
      expect(loadBenchMeta("nope", d)).toBeNull();
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("bench rows normal + torn line unchanged; oversize refuses by name", () => {
    const d = dir();
    try {
      expect(loadBenchRows("nope", d)).toEqual([]);
      const row = { profileId: "generic", taskId: "t1", runIndex: 0 };
      writeFileSync(benchRowsPath("r1", d), JSON.stringify(row) + "\n{\"torn\"\n");
      expect(loadBenchRows("r1", d)).toHaveLength(1);
      sparse(benchRowsPath("r2", d), BENCH_ROWS_MAX_BYTES + 1);
      expect(() => loadBenchRows("r2", d)).toThrow(/too large.*refusing to treat checkpointed rows as empty/s);
      expect(statSync(benchRowsPath("r2", d)).size).toBe(BENCH_ROWS_MAX_BYTES + 1);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("bench rows fifo refuses by name instead of blocking resume", () => {
    const d = dir();
    try {
      if (!mkfifo(benchRowsPath("r1", d))) return;
      expect(() => loadBenchRows("r1", d)).toThrow(/not a readable file/);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("hybrid meta/rows/summaries bounded; oversize summary skipped like malformed", () => {
    const d = dir();
    try {
      writeFileSync(hybridMetaPath("hybrid-1", d), JSON.stringify({ runId: "hybrid-1" }));
      expect((loadHybridMeta("hybrid-1", d) as { runId: string }).runId).toBe("hybrid-1");
      sparse(hybridMetaPath("hybrid-2", d), BENCH_META_MAX_BYTES + 1);
      expect(loadHybridMeta("hybrid-2", d)).toBeNull();
      writeFileSync(hybridRowsPath("hybrid-1", d), JSON.stringify({ taskId: "t1" }) + "\n");
      expect(loadHybridRows("hybrid-1", d)).toHaveLength(1);
      sparse(hybridRowsPath("hybrid-2", d), BENCH_ROWS_MAX_BYTES + 1);
      expect(() => loadHybridRows("hybrid-2", d)).toThrow(/too large/);
      // Summary scan (fresh dir: no meta sidecars to compute from):
      // one good, one oversize — oversize skipped, good kept.
      const d2 = dir();
      writeFileSync(join(d2, "hybrid-5-summary.json"), JSON.stringify({ runId: "hybrid-5" }));
      sparse(join(d2, "hybrid-9-summary.json"), BENCH_SUMMARY_MAX_BYTES + 1);
      const listed = listHybridSummaries(d2, d2);
      expect(listed.map((s) => s.runId)).toContain("hybrid-5");
      expect(listed.map((s) => s.runId)).not.toContain("hybrid-9");
      expect((loadHybridSummaryByRun("hybrid-5", d2, d2) as { runId: string }).runId).toBe("hybrid-5");
      rmSync(d2, { recursive: true, force: true });
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("hybrid latest summary oversize/fifo read as null; rows fifo refuses", () => {
    const d = dir();
    try {
      const runs = hybridRunsDir(d);
      mkdirSync(runs, { recursive: true });
      writeFileSync(join(runs, "hybrid-summary-latest.json"), JSON.stringify({ runId: "hybrid-1" }));
      expect((loadLatestHybridSummary(d) as { runId: string }).runId).toBe("hybrid-1");
      sparse(join(runs, "hybrid-summary-latest.json"), BENCH_SUMMARY_MAX_BYTES + 1);
      expect(loadLatestHybridSummary(d)).toBeNull();
      if (mkfifo(hybridRowsPath("hybrid-3", runs))) {
        expect(() => loadHybridRows("hybrid-3", runs)).toThrow(/not a readable file/);
      }
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("bench task normal unchanged; oversize task.md / fifo meta refuse by name", () => {
    const d = dir();
    try {
      const taskDir = join(d, "tb", "t1");
      mkdirSync(join(taskDir, "fixture"), { recursive: true });
      mkdirSync(join(taskDir, "solution"), { recursive: true });
      writeFileSync(join(taskDir, "meta.json"), JSON.stringify({
        id: "t1", suite: "tb", title: "T", difficulty: "easy",
        timeoutMs: 1000, expectedFiles: ["a.txt"],
      }));
      writeFileSync(join(taskDir, "task.md"), "do the thing");
      writeFileSync(join(taskDir, "verify.ts"), "process.exit(0)");
      const tasks = loadSuite("tb", d);
      expect(tasks).toHaveLength(1);
      expect(tasks[0].instruction).toBe("do the thing");
      sparse(join(taskDir, "task.md"), BENCH_TASK_MD_MAX_BYTES + 1);
      expect(() => loadSuite("tb", d)).toThrow(BenchTaskError);
      expect(() => loadSuite("tb", d)).toThrow(/task\.md too large/);
      writeFileSync(join(taskDir, "task.md"), "do the thing");
      sparse(join(taskDir, "meta.json"), BENCH_TASK_META_MAX_BYTES + 1);
      expect(() => loadSuite("tb", d)).toThrow(/meta\.json too large/);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("legion packet normal exact; oversize head-sliced labelled; fifo unreadable", () => {
    const d = dir();
    try {
      writeFileSync(join(d, "a.txt"), "hello");
      const p1 = buildContextPacket(d, ["a.txt", "gone.txt"]);
      expect(p1.text).toContain("--- a.txt ---\nhello");
      expect(p1.text).toContain("--- gone.txt (missing) ---");
      // Small-but-over-perFile file keeps the exact char-count marker.
      writeFileSync(join(d, "b.txt"), "x".repeat(5000));
      const p2 = buildContextPacket(d, ["b.txt"], 1000);
      expect(p2.text).toContain("[…truncated 4000 chars]");
      sparse(join(d, "big.bin"), PACKET_FILE_HEAD_MAX_BYTES + 4096);
      const p3 = buildContextPacket(d, ["big.bin"], 1000);
      expect(p3.files[0].truncated).toBe(true);
      expect(p3.text).toContain("head-read cap");
      expect(p3.text.length).toBeLessThan(2000);
      if (mkfifo(join(d, "pipe"))) {
        const p4 = buildContextPacket(d, ["pipe"]);
        expect(p4.text).toContain("--- pipe (unreadable) ---");
      }
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("tool workers: read normal/fifo, grep skips fifo+oversize, finds hit", async () => {
    const d = dir();
    try {
      writeFileSync(join(d, "hit.txt"), "alpha\nneedle here\nomega\n");
      const read = await runToolWorker("read", { file: "hit.txt" }, d, DEFAULT_LEGION_CONFIG);
      expect(read.summary).toContain("needle here");
      sparse(join(d, "big.bin"), GREP_FILE_MAX_BYTES + 1);
      if (mkfifo(join(d, "pipe"))) {
        const readPipe = await runToolWorker("read", { file: "pipe" }, d, DEFAULT_LEGION_CONFIG);
        expect(readPipe.summary).toBe("pipe: unreadable");
      }
      const grep = await runToolWorker("grep", { pattern: "needle" }, d, DEFAULT_LEGION_CONFIG);
      expect(grep.summary).toContain("hit.txt:2:");
      const missing = await runToolWorker("read", { file: "gone.txt" }, d, DEFAULT_LEGION_CONFIG);
      expect(missing.summary).toBe("gone.txt: missing");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
