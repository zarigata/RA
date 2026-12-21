// tests/hybrid-resume.test.ts — hybrid bench resumability (2026-12-08).
//
// Live hybrid runs v3/v4/v5 all died mid-run (VM reboots kill
// transient systemd units) with ZERO rows banked — rows were only
// written at the end, and 60 slow cells exceed the ~2h reboot
// cadence. These tests prove the fix:
//   (1) cells checkpoint per row (fsync) under a meta sidecar;
//   (2) a kill mid-run (abortAfterCells hook) + --resume completes
//       with a summary identical to an uninterrupted run;
//   (3) resume refuses config mismatches and missing metas by name;
//   (4) partial summaries are labelled PARTIAL and never selected
//       as measurements;
//   (5) torn trailing rows (kill mid-write) re-run cleanly;
//   (6) the LIVE lane resumes against the fake gateway without
//       re-running checkpointed seed/eval cells.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { appendFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RaConfig } from "../../anubis/src/config.ts";
import {
  HybridAbortError,
  HybridResumeError,
  formatHybridSummary,
  hybridNonMeasurementReason,
  loadHybridMeta,
  loadHybridRows,
  loadHybridSummaryByRun,
  loadHybridTasks,
  runHybridLive,
  runHybridRecorded,
  selectHybridSummary,
} from "../src/bench/hybrid.ts";

const TASK_IDS = ["tb-config-repair", "tb-csv-transform", "tb-dedupe", "tb-env-merge"];
// sorted split: seed = [tb-config-repair, tb-env-merge], eval = [tb-csv-transform, tb-dedupe]
const SEED_IDS = ["tb-config-repair", "tb-env-merge"];

function tempRuns(): string {
  return tmpTracker.dir("ra-hybrid-resume-");
}

describe("hybrid checkpoint/resume (recorded lane)", () => {
  test("kill mid-run + resume == uninterrupted run (metrics and rows identical)", async () => {
    const fullDir = tempRuns();
    const full = await runHybridRecorded({
      suite: "tb", taskIds: TASK_IDS, runsDir: fullDir, runId: "hybrid-test-full",
      experiencePath: join(fullDir, "exp.jsonl"),
    });
    expect(full.summary.partial).toBe(false);
    expect(full.rows.length).toBe(8);

    const dir = tempRuns();
    await expect(runHybridRecorded({
      suite: "tb", taskIds: TASK_IDS, runsDir: dir, runId: "hybrid-test-killed",
      experiencePath: join(dir, "exp.jsonl"), abortAfterCells: 4,
    })).rejects.toBeInstanceOf(HybridAbortError);

    // Checkpointed: meta sidecar + 4 rows (2 seed + 2 eval), no summary file needed.
    expect(loadHybridMeta("hybrid-test-killed", dir)?.lane).toBe("recorded");
    const banked = loadHybridRows("hybrid-test-killed", dir);
    expect(banked.length).toBe(4);
    expect(banked.filter((r) => r.phase === "seed").length).toBe(2);

    // Partial summary on demand: labelled, never a measurement.
    const partial = loadHybridSummaryByRun("hybrid-test-killed", undefined, dir)!;
    expect(partial.partial).toBe(true);
    expect(partial.completedCells).toBe(2);
    expect(partial.totalCells).toBe(8);
    expect(formatHybridSummary(partial)).toContain("PARTIAL: 2/8");
    expect(hybridNonMeasurementReason(partial)).toContain("partial:");
    const selection = selectHybridSummary(undefined, dir)!;
    expect(hybridNonMeasurementReason(selection.summary)).toContain("partial:");

    const resumed = await runHybridRecorded({
      suite: "tb", taskIds: TASK_IDS, runsDir: dir, resume: "hybrid-test-killed",
      experiencePath: join(dir, "exp.jsonl"),
    });
    expect(resumed.summary.partial).toBe(false);
    expect(resumed.summary.resumed).toBe(true);
    expect(resumed.rows.length).toBe(8);
    // Identical measurement: metrics and per-cell rows match the
    // uninterrupted run exactly (recorded wall time is deterministic).
    expect(resumed.summary.metrics).toEqual(full.summary.metrics);
    const sortRows = (rows: typeof full.rows) => [...rows].sort((a, b) => `${a.arm}|${a.taskId}`.localeCompare(`${b.arm}|${b.taskId}`));
    expect(sortRows(resumed.rows)).toEqual(sortRows(full.rows));
    // No duplicate rows on disk: 2 seed + 8 eval.
    expect(loadHybridRows("hybrid-test-killed", dir).length).toBe(10);
  }, 300_000);

  test("resume refuses config mismatch and missing meta by name", async () => {
    const dir = tempRuns();
    await expect(runHybridRecorded({
      suite: "tb", taskIds: TASK_IDS, runsDir: dir, runId: "hybrid-test-mismatch",
      experiencePath: join(dir, "exp.jsonl"), abortAfterCells: 1,
    })).rejects.toBeInstanceOf(HybridAbortError);

    await expect(runHybridRecorded({
      suite: "tb", taskIds: TASK_IDS, runsDir: dir, resume: "hybrid-test-mismatch",
      cloudModel: "anthropic/claude-opus-4-5", experiencePath: join(dir, "exp.jsonl"),
    })).rejects.toThrow(/hybrid resume config mismatch: cloudModel/);

    await expect(runHybridRecorded({
      suite: "tb", taskIds: TASK_IDS, runsDir: dir, resume: "hybrid-test-mismatch",
      localModel: "recorded/other", experiencePath: join(dir, "exp.jsonl"),
    })).rejects.toThrow(/hybrid resume config mismatch: localModel/);

    await expect(runHybridRecorded({
      suite: "tb", taskIds: TASK_IDS, runsDir: dir, resume: "hybrid-never-existed",
      experiencePath: join(dir, "exp.jsonl"),
    })).rejects.toBeInstanceOf(HybridResumeError);
    await expect(runHybridRecorded({
      suite: "tb", taskIds: TASK_IDS, runsDir: dir, resume: "hybrid-never-existed",
      experiencePath: join(dir, "exp.jsonl"),
    })).rejects.toThrow(/no meta sidecar/);

    // Fresh run reusing a checkpointed run id refuses too.
    await expect(runHybridRecorded({
      suite: "tb", taskIds: TASK_IDS, runsDir: dir, runId: "hybrid-test-mismatch",
      experiencePath: join(dir, "exp.jsonl"),
    })).rejects.toThrow(/already exists/);
  }, 300_000);

  test("torn trailing row (kill mid-write) re-runs cleanly, no duplicates", async () => {
    const dir = tempRuns();
    await expect(runHybridRecorded({
      suite: "tb", taskIds: TASK_IDS, runsDir: dir, runId: "hybrid-test-torn",
      experiencePath: join(dir, "exp.jsonl"), abortAfterCells: 3,
    })).rejects.toBeInstanceOf(HybridAbortError);
    appendFileSync(join(dir, "hybrid-test-torn.jsonl"), '{"arm":"hybrid","taskId":"tb-csv-transfo');
    const resumed = await runHybridRecorded({
      suite: "tb", taskIds: TASK_IDS, runsDir: dir, resume: "hybrid-test-torn",
      experiencePath: join(dir, "exp.jsonl"),
    });
    expect(resumed.summary.partial).toBe(false);
    expect(resumed.rows.length).toBe(8);
    const keys = resumed.rows.map((r) => `${r.arm}|${r.taskId}`);
    expect(new Set(keys).size).toBe(8);
  }, 300_000);
});

// ------------------------------------------------------------ live lane

interface FakeLiveGateway {
  baseURL: string;
  calls: Array<{ model: string; taskId: string }>;
  stop: () => void;
}

/**
 * URL host of the fake gateway (same as hybrid-live-lane.test.ts):
 * URL-external for classifyEndpoint, normalised to 127.0.0.1 by URL
 * parsers — macOS cannot bind other 127/8 addresses.
 */
const GATEWAY_HOST = "127.1";

function startFakeLiveGateway(): FakeLiveGateway {
  const calls: FakeLiveGateway["calls"] = [];
  const tasks = new Map(loadHybridTasks("tb").map((t) => [t.meta.id, t]));
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "local-code" }, { id: "cloud-code" }] });
      if (url.pathname !== "/v1/chat/completions") return new Response("not found", { status: 404 });
      const body = (await req.json()) as { model: string; messages: Array<{ role: string; content?: string }> };
      const text = body.messages.map((m) => m.content ?? "").join("\n");
      const taskId = /Task (tb-[a-z0-9-]+) /.exec(text)?.[1] ?? "unknown";
      calls.push({ model: body.model, taskId });
      const task = tasks.get(taskId);
      let reply = "DONE no task matched";
      if (task) {
        const next = task.meta.expectedFiles.find((f) => !text.includes(`WRITE ${f}`));
        reply = next ? `WRITE ${next}\n\`\`\`\n${readFileSync(join(task.dir, "solution", next), "utf-8")}\n\`\`\`` : "DONE solution files written";
      }
      const frame = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
      const sse =
        frame({ model: body.model, choices: [{ delta: { content: reply }, finish_reason: null }] }) +
        frame({ model: body.model, choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 200, completion_tokens: 40, total_tokens: 240 } }) +
        "data: [DONE]\n\n";
      return new Response(sse, { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  return { baseURL: `http://${GATEWAY_HOST}:${server.port}/v1`, calls, stop: () => server.stop(true) };
}

function gatewayConfig(baseURL: string): RaConfig {
  const real = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "anubis", "ra.json"), "utf-8")) as RaConfig;
  const cfg = structuredClone(real) as RaConfig & { provider: Record<string, { options: { baseURL: string } }> };
  cfg.provider.feverdream!.options.baseURL = baseURL;
  return cfg as RaConfig;
}

/** NO_PROXY is matched against the parsed hostname (127.1 → 127.0.0.1). */
async function withNoProxy<T>(fn: () => Promise<T>): Promise<T> {
  const saved = { no_proxy: process.env.no_proxy, NO_PROXY: process.env.NO_PROXY };
  process.env.no_proxy = `${saved.no_proxy ?? ""},127.0.0.1`;
  process.env.NO_PROXY = `${saved.NO_PROXY ?? ""},127.0.0.1`;
  try {
    return await fn();
  } finally {
    if (saved.no_proxy === undefined) delete process.env.no_proxy; else process.env.no_proxy = saved.no_proxy;
    if (saved.NO_PROXY === undefined) delete process.env.NO_PROXY; else process.env.NO_PROXY = saved.NO_PROXY;
  }
}

describe("hybrid checkpoint/resume (live lane, fake gateway)", () => {
  test("kill after 3 cells + resume completes; checkpointed seed cells not re-run", async () => {
    const gw = startFakeLiveGateway();
    const dir = tempRuns();
    const liveOpts = {
      suite: "tb" as const,
      localModel: "feverdream/local-code",
      cloudModel: "feverdream/cloud-code",
      config: gatewayConfig(gw.baseURL),
      env: { FEVERDREAM_TOKEN: "fake-token-for-tests" },
      taskIds: TASK_IDS,
      runsDir: dir,
      experiencePath: join(dir, "exp.jsonl"),
      localEndpointClass: "local" as const,
    };
    try {
      await expect(withNoProxy(() => runHybridLive({ ...liveOpts, runId: "hybrid-test-live-killed", abortAfterCells: 3 })))
        .rejects.toBeInstanceOf(HybridAbortError);
      const banked = loadHybridRows("hybrid-test-live-killed", dir);
      expect(banked.length).toBe(3);
      expect(banked.filter((r) => r.phase === "seed").length).toBe(2);
      const seedCallsBefore = gw.calls.filter((c) => SEED_IDS.includes(c.taskId)).length;
      expect(seedCallsBefore).toBeGreaterThan(0);

      const partial = loadHybridSummaryByRun("hybrid-test-live-killed", undefined, dir)!;
      expect(partial.lane).toBe("live");
      expect(partial.partial).toBe(true);
      expect(formatHybridSummary(partial)).toContain("PARTIAL");

      const resumed = await withNoProxy(() => runHybridLive({ ...liveOpts, resume: "hybrid-test-live-killed" }));
      expect(resumed.summary.partial).toBe(false);
      expect(resumed.summary.resumed).toBe(true);
      expect(resumed.rows.length).toBe(8);
      for (const r of resumed.rows) {
        expect(r.cellError).toBeUndefined();
        expect(r.pass).toBe(true);
      }
      // Seed cells were checkpointed: resume made zero new seed-task calls.
      expect(gw.calls.filter((c) => SEED_IDS.includes(c.taskId)).length).toBe(seedCallsBefore);
      // Live resume with a different cloud model refuses by name.
      await expect(withNoProxy(() => runHybridLive({ ...liveOpts, resume: "hybrid-test-live-killed", cloudModel: "feverdream/other" })))
        .rejects.toThrow(/hybrid resume config mismatch: cloudModel/);
    } finally {
      gw.stop();
    }
  }, 300_000);
});
