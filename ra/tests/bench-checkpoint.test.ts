// Bench-run checkpointing: per-cell fsync rows + meta sidecar +
// --resume (same pattern as the hybrid bench). Live cells take
// 30–70 min and VM reboots kill whole cells; a reboot must lose at
// most the in-flight cell, and a resumed summary must be identical
// to an uninterrupted run's.

import { describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BenchAbortError,
  BenchResumeError,
  loadBenchMeta,
  loadBenchRows,
  recordedLane,
  runBench,
  summarizeBenchRun,
  type BenchLane,
} from "../src/bench/run.ts";

const TASKS_ROOT = join(import.meta.dir, "..", "..", "benchmarks", "tasks");
const NOW = () => new Date("2026-12-09T01:02:03Z");
const RUN_ID = "bench-2026-12-09T01-02-03";

function countingLane(counter: { calls: number }): BenchLane {
  const inner = recordedLane();
  return async (input) => {
    counter.calls++;
    return inner(input);
  };
}

function baseOpts(cwd: string, lane: BenchLane) {
  return {
    suite: "tb" as const,
    model: "recorded/qwen3-coder-30b",
    profileIds: ["generic"],
    runs: 2,
    taskIds: ["tb-dedupe", "tb-log-count"],
    lane,
    cwd,
    tasksRoot: TASKS_ROOT,
    statusPath: join(cwd, "eval-status.json"),
    now: NOW,
  };
}

describe("bench-run checkpointing + resume", () => {
  test("kill mid-run → resume → summary identical to uninterrupted, no cell re-run", async () => {
    const cwdA = mkdtempSync(join(tmpdir(), "ra-bench-ckpt-a-"));
    const cwdB = mkdtempSync(join(tmpdir(), "ra-bench-ckpt-b-"));
    try {
      // Uninterrupted reference run.
      const refCounter = { calls: 0 };
      const ref = await runBench(baseOpts(cwdB, countingLane(refCounter)));
      expect(refCounter.calls).toBe(4); // 1 profile × 2 tasks × 2 runs
      expect(ref.summary.partial).toBe(false);
      expect(ref.summary.completedCells).toBe(4);
      expect(ref.summary.totalCells).toBe(4);

      // Killed after 2 checkpointed cells: rows survive, no summary.
      const counter = { calls: 0 };
      await expect(runBench({ ...baseOpts(cwdA, countingLane(counter)), abortAfterCells: 2 })).rejects.toThrow(BenchAbortError);
      expect(counter.calls).toBe(2);
      const runsDirA = join(cwdA, "benchmarks", "runs");
      expect(loadBenchMeta(RUN_ID, runsDirA)?.model).toBe("recorded/qwen3-coder-30b");
      expect(loadBenchRows(RUN_ID, runsDirA)).toHaveLength(2);
      expect(existsSync(join(runsDirA, `${RUN_ID}-summary.json`))).toBe(false);

      // On-demand summary: PARTIAL 2/4, never tunes.
      const partial = summarizeBenchRun(RUN_ID, cwdA);
      expect(partial?.partial).toBe(true);
      expect(partial?.completedCells).toBe(2);
      expect(partial?.totalCells).toBe(4);
      expect(partial?.transitions.every((t) => !t.tuned && /partial run 2\/4/.test(t.reason))).toBe(true);

      // Resume completes only the missing cells.
      const resumed = await runBench({ ...baseOpts(cwdA, countingLane(counter)), resume: RUN_ID });
      expect(counter.calls).toBe(4); // checkpointed cells were not re-run
      expect(resumed.rows).toHaveLength(4);
      expect(resumed.summary.partial).toBe(false);
      expect(resumed.summary.resumed).toBe(true);

      // Identical measurement: scores and per-cell outcomes match the
      // uninterrupted run (wallMs is the only nondeterministic field).
      const strip = (s: typeof ref.summary) =>
        s.scores.map(({ medianWallMs: _w, ...rest }) => rest);
      expect(strip(resumed.summary)).toEqual(strip(ref.summary));
      const cells = (rows: typeof ref.rows) =>
        rows.map((r) => `${r.profileId}|${r.taskId}|${r.runIndex}|${r.pass}|${r.tokensIn}|${r.tokensOut}`).sort();
      expect(cells(resumed.rows)).toEqual(cells(ref.rows));
      expect(resumed.summary.transitions).toEqual(ref.summary.transitions);
    } finally {
      rmSync(cwdA, { recursive: true, force: true });
      rmSync(cwdB, { recursive: true, force: true });
    }
  }, 120_000);

  test("resume refuses config mismatch and missing meta by name", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-bench-ckpt-mismatch-"));
    try {
      const counter = { calls: 0 };
      await expect(runBench({ ...baseOpts(cwd, countingLane(counter)), abortAfterCells: 1 })).rejects.toThrow(BenchAbortError);
      await expect(
        runBench({ ...baseOpts(cwd, countingLane(counter)), model: "recorded/other", resume: RUN_ID }),
      ).rejects.toThrow(/bench resume config mismatch: model/);
      await expect(
        runBench({ ...baseOpts(cwd, countingLane(counter)), runs: 3, resume: RUN_ID }),
      ).rejects.toThrow(/bench resume config mismatch: runs/);
      await expect(
        runBench({ ...baseOpts(cwd, countingLane(counter)), resume: "bench-1999-01-01T00-00-00" }),
      ).rejects.toThrow(BenchResumeError);
      await expect(
        runBench({ ...baseOpts(cwd, countingLane(counter)), resume: "bench-1999-01-01T00-00-00" }),
      ).rejects.toThrow(/no meta sidecar/);
      expect(counter.calls).toBe(1); // refusals ran no cells
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 120_000);

  test("torn trailing row is skipped and its cell re-runs on resume", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-bench-ckpt-torn-"));
    try {
      const counter = { calls: 0 };
      await expect(runBench({ ...baseOpts(cwd, countingLane(counter)), abortAfterCells: 2 })).rejects.toThrow(BenchAbortError);
      // Simulate a kill mid-write: truncated JSON line at the tail.
      appendFileSync(join(cwd, "benchmarks", "runs", `${RUN_ID}.jsonl`), '{"ts":"2026-12-09T01:02:04Z","runId":"bench-2026');
      expect(loadBenchRows(RUN_ID, join(cwd, "benchmarks", "runs"))).toHaveLength(2);
      const resumed = await runBench({ ...baseOpts(cwd, countingLane(counter)), resume: RUN_ID });
      expect(resumed.rows).toHaveLength(4);
      expect(counter.calls).toBe(4);
      // Final rows file is clean JSONL (torn line normalised away).
      const lines = readFileSync(join(cwd, "benchmarks", "runs", `${RUN_ID}.jsonl`), "utf-8").trim().split("\n");
      expect(lines).toHaveLength(4);
      for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 120_000);
});
