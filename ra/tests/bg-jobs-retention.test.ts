// tests/bg-jobs-retention.test.ts — W1-m residual (2026-12-21):
// background-job registry unbounded growth. BG_MAX_JOBS capped only
// RUNNING jobs; finished jobs (up to 64k output chars each) were
// retained forever, so a model loop starting batches of trivial jobs
// grew the Map without limit — proven live on 02687fe: 4 batches of
// 16 jobs with 60k output retained 64 jobs / 3,840,000 output chars,
// and the unknown-id poll listed every id into model context.
// Now: newest BG_MAX_DONE_JOBS finished jobs retained (PROVISIONAL),
// notice-delivered evicted first, stored command capped, unknown-id
// known-list bounded and eviction named honestly.

import { describe, expect, test } from "bun:test";
import {
  BG_COMMAND_CAP, BG_MAX_DONE_JOBS, BG_MAX_JOBS,
  listBgJobs, resetBgJobs, toolBashBackground, toolBashPoll,
} from "../src/tools/index.ts";

async function waitAllDone(): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (listBgJobs().every((j) => j.done)) return;
    await Bun.sleep(50);
  }
  throw new Error("bg jobs did not finish");
}

async function batch(n: number, cmd = "echo hi"): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const started = await toolBashBackground({ cwd: "/tmp" }, cmd);
    ids.push(/bg-\d+/.exec(started)![0]);
  }
  await waitAllDone();
  return ids;
}

describe("bg job retention bounds (W1-m residual)", () => {
  test("cap pins are literal", () => {
    expect(BG_MAX_JOBS).toBe(16);
    expect(BG_MAX_DONE_JOBS).toBe(16);
    expect(BG_COMMAND_CAP).toBe(2_000);
  });

  test("finished jobs retained newest-only across batches; oldest evicted by name", async () => {
    resetBgJobs();
    try {
      const first = await batch(BG_MAX_JOBS);
      expect(listBgJobs().length).toBe(BG_MAX_DONE_JOBS);
      const second = await batch(BG_MAX_JOBS);
      const third = await batch(BG_MAX_JOBS);
      // 48 finished, only the newest 16 retained — no growth per batch.
      expect(listBgJobs().length).toBe(BG_MAX_DONE_JOBS);
      expect(listBgJobs().map((j) => j.id)).toEqual(third);
      const evicted = toolBashPoll(first[0]!);
      expect(evicted).toContain("unknown background job");
      expect(evicted).toContain("evicted");
      expect(toolBashPoll(second[0]!)).toContain("unknown background job");
      // Newest still polls with its output.
      expect(toolBashPoll(third[third.length - 1]!)).toContain("hi");
      // Unknown-id reply stays bounded however many jobs ever ran.
      expect(toolBashPoll("bg-99999").length).toBeLessThan(600);
    } finally {
      resetBgJobs();
    }
  }, 60_000);

  test("eviction prefers notice-delivered jobs, unpolled finish survives", async () => {
    resetBgJobs();
    try {
      const ids = await batch(BG_MAX_JOBS);
      // Poll the NEWEST: its notice is delivered, the rest are not.
      expect(toolBashPoll(ids[ids.length - 1]!)).toContain("finished");
      await batch(1);
      const retained = listBgJobs().map((j) => j.id);
      expect(retained.length).toBe(BG_MAX_DONE_JOBS);
      expect(retained).not.toContain(ids[ids.length - 1]);
      expect(retained).toContain(ids[0]);
    } finally {
      resetBgJobs();
    }
  }, 60_000);

  test("stored command capped, full command still runs", async () => {
    resetBgJobs();
    try {
      const started = await toolBashBackground(
        { cwd: "/tmp" }, `echo capped-ok # ${"x".repeat(5_000)}`);
      expect(started.length).toBeLessThan(BG_COMMAND_CAP + 300);
      expect(started).toContain("command truncated for display");
      const id = /bg-\d+/.exec(started)![0];
      await waitAllDone();
      const job = listBgJobs().find((j) => j.id === id)!;
      expect(job.command.length).toBeLessThan(BG_COMMAND_CAP + 200);
      expect(toolBashPoll(id)).toContain("capped-ok");
    } finally {
      resetBgJobs();
    }
  }, 60_000);
});
