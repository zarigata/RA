// tests/board-p55.test.ts — P5.5 Board round 2: bench score trends,
// workflow run comparison, narrow-viewport Band, seed freshness.
// The director approved the craft; these tests pin the contracts
// underneath the polish (data shapes, diff math, no truncation).

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startDaemon } from "../src/server/daemon.ts";
import {
  AgentTreeStore,
  buildBoardState,
  readBenchTrends,
  renderBoard,
  sparklineSvg,
  type BenchTrendPoint,
} from "../src/server/web.ts";
import { compareWorkflowRuns, WorkflowCompareError } from "../src/server/run-compare.ts";
import { listHarnessProfiles } from "../src/harness/matrix.ts";
import type { StepOutput, WorkflowRunRecord } from "../src/workflows/types.ts";

const PORT = 4323;
let server: ReturnType<typeof startDaemon> | null = null;
let benchCwd = "";
let runsDir = "";
let prevRunsEnv: string | undefined;

function step(partial: Partial<StepOutput> & { stepId: string }): StepOutput {
  return {
    kind: "agent",
    status: "done",
    summary: "",
    artifacts: [],
    tokensIn: 0,
    tokensOut: 0,
    costUsd: 0,
    ms: 0,
    ...partial,
  };
}

function record(partial: Partial<WorkflowRunRecord> & { id: string; workflow: string }): WorkflowRunRecord {
  const steps = partial.steps ?? [];
  return {
    description: "",
    mode: "recorded",
    cwd: "/tmp",
    inputs: {},
    status: "completed",
    startedAt: "2026-12-04T20:00:00.000Z",
    budgetTokens: 100_000,
    steps,
    totals: {
      steps: steps.length,
      done: steps.filter((s) => s.status === "done").length,
      skipped: 0,
      toolSteps: 0,
      llmCalls: steps.length,
      tokensIn: steps.reduce((n, s) => n + s.tokensIn, 0),
      tokensOut: steps.reduce((n, s) => n + s.tokensOut, 0),
      costUsd: steps.reduce((n, s) => n + s.costUsd, 0),
      wallMs: steps.reduce((n, s) => n + s.ms, 0),
      denied: 0,
    },
    annotations: [],
    ...partial,
  };
}

const runA = record({
  id: "wf-a",
  workflow: "pack-inventory",
  steps: [
    step({ stepId: "inventory", kind: "tool", tokensIn: 0, tokensOut: 0, ms: 100 }),
    step({ stepId: "scout-py", tokensIn: 300, tokensOut: 100, ms: 500, costUsd: 0.01 }),
    step({ stepId: "gate", kind: "gate", status: "done", ms: 50 }),
    step({ stepId: "only-a", ms: 10 }),
  ],
});
const runB = record({
  id: "wf-b",
  workflow: "pack-inventory",
  startedAt: "2026-12-04T21:00:00.000Z",
  steps: [
    step({ stepId: "inventory", kind: "tool", tokensIn: 0, tokensOut: 0, ms: 120 }),
    step({ stepId: "scout-py", tokensIn: 200, tokensOut: 50, ms: 300, costUsd: 0.005 }),
    step({ stepId: "gate", kind: "gate", status: "error", ms: 40 }),
    step({ stepId: "only-b", ms: 20 }),
  ],
});
const runOther = record({ id: "wf-c", workflow: "review-change", steps: [step({ stepId: "moa" })] });

function summary(runId: string, live: boolean, scores: Array<{ profileId: string; passAt1: number; medianTokens: number }>) {
  return {
    runId,
    suite: "tb",
    model: "qwen3-coder-30b",
    live,
    scaffoldVersion: "ra-bench-scaffold-v1",
    date: runId.slice(6, 16),
    scores: scores.map((s) => ({ ...s, passAtK: s.passAt1, runsPerTask: 3 })),
  };
}

beforeAll(() => {
  benchCwd = mkdtempSync(join(tmpdir(), "ra-p55-bench-"));
  const runs = join(benchCwd, "benchmarks", "runs");
  mkdirSync(runs, { recursive: true });
  writeFileSync(join(runs, "bench-2026-12-01T10-00-00-summary.json"), JSON.stringify(summary("bench-2026-12-01T10-00-00", false, [
    { profileId: "qwen3-coder-30b", passAt1: 0.5, medianTokens: 900 },
  ])));
  writeFileSync(join(runs, "bench-2026-12-02T10-00-00-summary.json"), JSON.stringify(summary("bench-2026-12-02T10-00-00", false, [
    { profileId: "qwen3-coder-30b", passAt1: 0.75, medianTokens: 800 },
  ])));
  // The latest alias must not double-count the newest run.
  writeFileSync(join(runs, "bench-summary-latest.json"), JSON.stringify(summary("bench-2026-12-02T10-00-00", false, [
    { profileId: "qwen3-coder-30b", passAt1: 0.75, medianTokens: 800 },
  ])));
  writeFileSync(join(runs, "bench-2026-12-03T10-00-00-summary.json"), "{corrupt");

  runsDir = mkdtempSync(join(tmpdir(), "ra-p55-runs-"));
  for (const r of [runA, runB, runOther]) writeFileSync(join(runsDir, `${r.id}.json`), JSON.stringify(r));
  prevRunsEnv = process.env.RA_WORKFLOWS_RUNS_DIR;
  process.env.RA_WORKFLOWS_RUNS_DIR = runsDir;
  server = startDaemon({ port: PORT, cwd: benchCwd });
});

afterAll(() => {
  server?.stop(true);
  if (prevRunsEnv === undefined) delete process.env.RA_WORKFLOWS_RUNS_DIR;
  else process.env.RA_WORKFLOWS_RUNS_DIR = prevRunsEnv;
  if (benchCwd) rmSync(benchCwd, { recursive: true });
  if (runsDir) rmSync(runsDir, { recursive: true });
});

describe("bench trends (P5.5)", () => {
  test("reader: ordered points, latest alias not double-counted, corrupt skipped", () => {
    const trends = readBenchTrends(benchCwd);
    const pts = trends.get("qwen3-coder-30b") ?? [];
    expect(pts.length).toBe(2);
    expect(pts[0]!.passAt1).toBe(0.5);
    expect(pts[1]!.passAt1).toBe(0.75);
    expect(pts[1]!.medianTokens).toBe(800);
    expect(pts.every((p) => !p.live)).toBe(true);
  });

  test("sparkline: recorded grey, live brass, single point is a dot", () => {
    const rec: BenchTrendPoint[] = [
      { runId: "r1", date: "2026-12-01", suite: "tb", live: false, passAt1: 0.5, medianTokens: 900 },
      { runId: "r2", date: "2026-12-02", suite: "tb", live: false, passAt1: 0.75, medianTokens: 800 },
    ];
    const svg = sparklineSvg(rec, (p) => p.passAt1, [0, 1]);
    expect(svg).toContain('class="spark-rec"');
    expect(svg).not.toContain("spark-live");
    const mixed = sparklineSvg([...rec, { runId: "r3", date: "2026-12-03", suite: "tb", live: true, passAt1: 1, medianTokens: 700 }], (p) => p.passAt1, [0, 1]);
    expect(mixed).toContain('class="spark-live"');
    expect(mixed).toContain('class="spark-rec"');
    const single = sparklineSvg([rec[0]!], (p) => p.passAt1, [0, 1]);
    expect(single).toContain("<circle");
    expect(single).not.toContain("<polyline");
  });

  test("board state carries trends; recorded-only renders the honest note", () => {
    const state = buildBoardState(new AgentTreeStore(), Date.now(), benchCwd);
    const row = state.harnessRows.find((r) => r.id === "qwen3-coder-30b");
    expect(row?.trend.length).toBe(2);
    const html = renderBoard(state);
    expect(html).toContain("no live runs yet — recorded runs shown greyed");
    expect(html).toContain('class="spark"');
    expect(html).toContain("75% · 800 tok");
    const untrended = state.harnessRows.find((r) => r.trend.length === 0);
    expect(untrended).toBeDefined();
    expect(html).toContain("no bench runs");
  });
});

describe("workflow run comparison (P5.5)", () => {
  test("diff math: deltas, outcome change, only-in-one-side steps", () => {
    const d = compareWorkflowRuns(runA, runB);
    expect(d.totals.tokensDelta).toBe(-150); // 400 → 250
    expect(d.totals.wallMsDelta).toBe(-180); // 660 → 480
    const scout = d.steps.find((s) => s.stepId === "scout-py")!;
    expect(scout.tokensDelta).toBe(-150);
    expect(scout.msDelta).toBe(-200);
    expect(scout.outcomeChanged).toBe(false);
    const gate = d.steps.find((s) => s.stepId === "gate")!;
    expect(gate.outcomeChanged).toBe(true);
    expect(gate.statusA).toBe("done");
    expect(gate.statusB).toBe("error");
    expect(d.onlyA).toEqual(["only-a"]);
    expect(d.onlyB).toEqual(["only-b"]);
  });

  test("different workflows refuse by name", () => {
    expect(() => compareWorkflowRuns(runA, runOther)).toThrow(WorkflowCompareError);
    expect(() => compareWorkflowRuns(runA, runOther)).toThrow(/different workflows/);
  });

  test("parallel children flatten under parent keys with occurrence disambiguation", () => {
    const parent = (kids: StepOutput[]) =>
      record({ id: "x", workflow: "w", steps: [step({ stepId: "fan", kind: "parallel", children: kids })] });
    const a = parent([step({ stepId: "scout", tokensIn: 10 }), step({ stepId: "scout", tokensIn: 20 })]);
    const b = parent([step({ stepId: "scout", tokensIn: 5 }), step({ stepId: "scout", tokensIn: 20 })]);
    const d = compareWorkflowRuns(a, b);
    expect(d.steps.map((s) => s.key)).toContain("fan/scout");
    expect(d.steps.map((s) => s.key)).toContain("fan/scout#2");
    expect(d.steps.find((s) => s.key === "fan/scout")!.tokensDelta).toBe(-5);
  });

  test("endpoints: runs list, compare 200/400/404, server-rendered ?compare=", async () => {
    const base = `http://127.0.0.1:${PORT}`;
    const runs = await (await fetch(`${base}/api/workflow-runs`)).json();
    expect(runs.runs.map((r: { id: string }) => r.id).sort()).toEqual(["wf-a", "wf-b", "wf-c"]);

    const ok = await fetch(`${base}/api/workflow-compare?a=wf-a&b=wf-b`);
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.compare.totals.tokensDelta).toBe(-150);

    expect((await fetch(`${base}/api/workflow-compare?a=wf-a`)).status).toBe(400);
    expect((await fetch(`${base}/api/workflow-compare?a=wf-a&b=nope`)).status).toBe(404);
    expect((await fetch(`${base}/api/workflow-compare?a=wf-a&b=wf-c`)).status).toBe(400);

    const html = await (await fetch(`${base}/?compare=wf-a,wf-b`)).text();
    expect(html).toContain("run comparison");
    expect(html).toContain("row-changed");
    expect(html).toContain('id="compare-a"');
    const bad = await (await fetch(`${base}/?compare=wf-a,wf-c`)).text();
    expect(bad).toContain("Comparison unavailable");
  });
});

describe("narrow Band + MoA columns (P5.5)", () => {
  test("seeded render: short labels, titles, narrow CSS removes truncation", () => {
    const store = new AgentTreeStore();
    store.upsert({ id: "r", role: "ptah", task: "a very long active task title that used to truncate at narrow widths", status: "running", model: "qwen3-coder-30b" });
    const html = renderBoard(buildBoardState(store, Date.now(), benchCwd));
    expect(html).toContain('<span class="lbl-short">cost</span>');
    expect(html).toContain('<span class="lbl-short">task</span>');
    expect(html).toContain('title="a very long active task title that used to truncate at narrow widths');
    const narrow = html.slice(html.indexOf("@media(max-width:560px)"));
    expect(narrow).toContain(".stat-lane{grid-column:1/-1}");
    expect(narrow).toContain("white-space:normal");
    expect(narrow).toContain("text-overflow:clip");
    expect(narrow).toContain(".lbl-full{display:none}");
  });

  test("MoA model cells are single-line with full-model titles", () => {
    const state = buildBoardState(new AgentTreeStore(), Date.now(), benchCwd);
    state.moa = [{
      name: "demo",
      mission: "m",
      status: "completed",
      proposals: [{ agent: "thoth", model: "ollama-lan/qwen3-coder-30b-with-a-very-long-name", status: "completed", ms: 10 }],
      critics: [],
      updatedAt: "2026-12-04",
    }];
    const html = renderBoard(state);
    // data-label added by ROADMAP 631 (narrow stacked rows); the
    // desktop single-line ellipsis + full-model title contract stands.
    expect(html).toContain('class="mono model-cell" data-label="Model" title="ollama-lan/qwen3-coder-30b-with-a-very-long-name"');
    expect(html).toContain(".model-cell{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:11.5rem;word-break:normal}");
  });
});

describe("seed freshness (P5.5)", () => {
  test("rendered harness panel count == live matrix count, every profile present", () => {
    const profiles = listHarnessProfiles();
    const state = buildBoardState(new AgentTreeStore(), Date.now(), benchCwd);
    expect(state.harnessRows.length).toBe(profiles.length);
    expect(state.harness.profiles).toBe(profiles.length);
    const html = renderBoard(state);
    expect(html).toContain(`${profiles.length} harness profiles`);
    for (const p of profiles) expect(html).toContain(`<td class="mono" data-label="Profile">${p.id}</td>`);
  });
});
