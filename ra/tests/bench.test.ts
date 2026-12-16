// P4.10 benchmark programme tests: task-set loading, verify controls
// (solution passes / fixture fails), fixture isolation, constant-scaffold
// invariance, scoring math, and tuned-labelling transition rules.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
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
import { genericProfile } from "../src/harness/matrix.ts";
import { resolveForcedHarness } from "../src/harness/wiring.ts";
import { BENCH_MAX_STEPS, BENCH_TOOLS, buildScaffold, passAtKForTask, recordedLane, runBench, scoreRows, type BenchRow } from "../src/bench/run.ts";
import { applyTransition, effectiveEvalStatus, evaluateTransition, type EvalStatusStore, type TransitionInput } from "../src/bench/status.ts";
import { AgentTreeStore, benchRunTasks, buildBoardState, renderBoard } from "../src/server/web.ts";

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
    const root = tmpTracker.dir("ra-bench-bad-");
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

describe("constant scaffold (P4.10)", () => {
  test("profile swap changes only the profile-derived hint block", () => {
    const task = loadSuite("tb", TASKS_ROOT).find((t) => t.meta.id === "tb-csv-transform")!;
    const a = buildScaffold(task, resolveForcedHarness("qwen3-coder-480b").profile); // diff edits
    const b = buildScaffold(task, resolveForcedHarness("qwen2.5-coder-7b").profile); // whole-file edits
    const g = buildScaffold(task, genericProfile());
    // Same scaffold identity: version, tools, loop limits, user prompt.
    expect(a.version).toBe(b.version);
    expect(a.tools).toEqual([...BENCH_TOOLS]);
    expect(b.tools).toEqual([...BENCH_TOOLS]);
    expect(a.maxSteps).toBe(BENCH_MAX_STEPS);
    expect(b.maxSteps).toBe(BENCH_MAX_STEPS);
    expect(a.user).toBe(b.user);
    expect(a.user).toBe(g.user);
    // System prompt identical once the profile hint block is removed.
    expect(a.system.replace(a.profileHint, "")).toBe(b.system.replace(b.profileHint, ""));
    expect(a.system.replace(a.profileHint, "")).toBe(g.system.replace(g.profileHint, ""));
    // And the hint block really is profile-derived (edit formats differ).
    expect(a.profileHint).not.toBe(b.profileHint);
  });

  test("forced resolution: generic is the untuned baseline, unknown ids throw", () => {
    const g = resolveForcedHarness("generic");
    expect(g.profile.id).toBe("generic");
    expect(g.profile.tier).toBe("mid-cloud");
    expect(g.profile.evalStatus).toBe("provisional");
    expect(() => resolveForcedHarness("no-such-profile")).toThrow(/unknown harness profile/);
  });
});

describe("scoring math (P4.10)", () => {
  test("pass@k unbiased estimator", () => {
    expect(passAtKForTask(3, 0, 3)).toBe(0);
    expect(passAtKForTask(3, 3, 3)).toBe(1);
    expect(passAtKForTask(3, 1, 3)).toBe(1); // any pass in 3 → pass@3 = 1
    expect(passAtKForTask(4, 1, 2)).toBeCloseTo(0.5); // 1 − C(3,2)/C(4,2) = 1 − 3/6
    expect(passAtKForTask(4, 2, 2)).toBeCloseTo(5 / 6); // 1 − C(2,2)/C(4,2)
    expect(passAtKForTask(0, 0, 1)).toBe(0);
  });

  test("scoreRows: pass@1 is mean c/n, medians over rows", () => {
    const mk = (taskId: string, pass: boolean, tokens: number, wallMs: number): BenchRow => ({
      ts: "2026-12-04T00:00:00Z", runId: "bench-test", suite: "tb", taskId, model: "m",
      profileId: "p1", scaffoldVersion: "v", live: false, runIndex: 1, pass,
      tokensIn: tokens, tokensOut: 0, tokensEstimated: true, wallMs, costUsd: 0.5,
    });
    const rows = [mk("t1", true, 100, 10), mk("t1", false, 300, 30), mk("t2", true, 200, 20), mk("t2", true, 400, 40)];
    const [s] = scoreRows(rows);
    expect(s!.passAt1).toBeCloseTo(0.75); // (1/2 + 2/2) / 2
    expect(s!.passAtK).toBeCloseTo(1); // both tasks pass within k=2
    expect(s!.medianTokens).toBe(250);
    expect(s!.medianWallMs).toBe(25);
    expect(s!.totalCostUsd).toBe(2);
    expect(s!.perTask.t1).toEqual({ n: 2, c: 1 });
  });

  test("scoreRows: provider-error rows counted, clean pass@1 excludes them (P5.2 live)", () => {
    const mk = (taskId: string, pass: boolean, failureClass?: BenchRow["failureClass"]): BenchRow => ({
      ts: "2026-12-06T00:00:00Z", runId: "bench-test", suite: "tb", taskId, model: "m",
      profileId: "p1", scaffoldVersion: "v", live: true, runIndex: 1, pass,
      tokensIn: pass ? 100 : 0, tokensOut: 0, tokensEstimated: false, wallMs: 10, costUsd: 0,
      ...(failureClass ? { failureClass } : {}),
    });
    // t1: 1 pass + 1 provider death; t2: provider death only.
    const rows = [mk("t1", true), mk("t1", false, "provider-error"), mk("t2", false, "provider-error")];
    const [s] = scoreRows(rows);
    expect(s!.providerErrors).toBe(2);
    expect(s!.passAt1).toBeCloseTo(0.25); // raw: (1/2 + 0/1) / 2 — deaths still count raw
    expect(s!.cleanPassAt1).toBeCloseTo(1); // clean: t1 1/1, t2 drops out
    const [dead] = scoreRows([mk("t9", false, "provider-error")]);
    expect(dead!.cleanPassAt1).toBeNull(); // nothing clean to judge
  });

  test("scoreRows: check-unavailable counted separately, excluded from clean (2026-12-12)", () => {
    const mk = (taskId: string, pass: boolean, failureClass?: BenchRow["failureClass"]): BenchRow => ({
      ts: "2026-12-12T00:00:00Z", runId: "bench-test", suite: "tb", taskId, model: "m",
      profileId: "p1", scaffoldVersion: "v", live: true, runIndex: 1, pass,
      tokensIn: 100, tokensOut: 0, tokensEstimated: false, wallMs: 10, costUsd: 0,
      ...(failureClass ? { failureClass } : {}),
    });
    const rows = [mk("t1", true), mk("t1", false, "check-unavailable"), mk("t2", false, "timeout")];
    const [s] = scoreRows(rows);
    expect(s!.checkUnavailable).toBe(1);
    expect(s!.providerErrors).toBe(0);
    expect(s!.cleanPassAt1).toBeCloseTo(0.5); // clean: t1 1/1, t2 0/1 (timeout judged)
    const [dead] = scoreRows([mk("t9", false, "check-unavailable")]);
    expect(dead!.cleanPassAt1).toBeNull();
  });
});

describe("tuned-labelling transitions (P4.10)", () => {
  const base: TransitionInput = {
    profileId: "qwen3-coder-30b", suite: "tb", live: true, model: "qwen3-coder-30b",
    endpoint: "ia.feverdream.cloud", scaffoldVersion: "ra-bench-scaffold-v1",
    suiteTaskIds: ["t1", "t2"], coveredTaskIds: ["t1", "t2"], passAt1: 0.9, runsPerTask: 3, date: "2026-12-05",
    medianTokens: 5000, cleanPassAt1: 0.9, cleanTasks: 2, totalRows: 6, providerErrors: 0, checkUnavailable: 0,
  };

  test("live full-suite summary tunes with provenance", () => {
    const store: EvalStatusStore = { version: 1, tuned: {} };
    const d = applyTransition(store, base);
    expect(d.tuned).toBe(true);
    expect(store.tuned["qwen3-coder-30b"]?.status).toBe("live-eval");
    expect(store.tuned["qwen3-coder-30b"]?.endpoint).toBe("ia.feverdream.cloud");
    const profile = resolveForcedHarness("qwen3-coder-30b").profile;
    expect(effectiveEvalStatus(profile, store)).toBe("live-eval");
    expect(effectiveEvalStatus(profile, { version: 1, tuned: {} })).toBe("smoke-passed");
  });

  test("partial suite does not tune", () => {
    const d = evaluateTransition({ ...base, coveredTaskIds: ["t1"] });
    expect(d.tuned).toBe(false);
    expect(d.reason).toMatch(/partial suite/);
  });

  test("recorded-lane runs do not tune", () => {
    const d = evaluateTransition({ ...base, live: false });
    expect(d.tuned).toBe(false);
    expect(d.reason).toMatch(/recorded-lane/);
  });

  test("generic baseline never tunes", () => {
    const d = evaluateTransition({ ...base, profileId: "generic" });
    expect(d.tuned).toBe(false);
    expect(d.reason).toMatch(/generic/);
  });

  test("missing scaffold version does not tune (no bare numbers)", () => {
    const d = evaluateTransition({ ...base, scaffoldVersion: "" });
    expect(d.tuned).toBe(false);
    expect(d.reason).toMatch(/scaffold/);
  });

  test("all-provider-error leg does not tune (provider-death guard, 2026-12-06)", () => {
    const d = evaluateTransition({ ...base, passAt1: 0, providerErrors: 6, totalRows: 6, cleanPassAt1: null });
    expect(d.tuned).toBe(false);
    expect(d.reason).toMatch(/infra errors/);
    const store: EvalStatusStore = { version: 1, tuned: {} };
    expect(applyTransition(store, { ...base, passAt1: 0, providerErrors: 6, totalRows: 6, cleanPassAt1: null }).tuned).toBe(false);
    expect(store.tuned["qwen3-coder-30b"]).toBeUndefined();
  });

  test("all-check-unavailable leg does not tune (verifier death, 2026-12-12)", () => {
    const d = evaluateTransition({ ...base, passAt1: 0, providerErrors: 0, checkUnavailable: 6, totalRows: 6, cleanPassAt1: null });
    expect(d.tuned).toBe(false);
    expect(d.reason).toMatch(/infra errors/);
  });

  test("partial provider errors with clean rows still tune", () => {
    const d = evaluateTransition({ ...base, providerErrors: 1, totalRows: 6, cleanPassAt1: 1, cleanTasks: 2 });
    expect(d.tuned).toBe(true);
  });
});

describe("recorded bench run end-to-end (P4.10)", () => {
  test("recorded run: rows, scores, controls recorded, no tuning from recorded lanes", async () => {
    const statusPath = join(tmpTracker.dir("ra-bench-status-"), "eval-status.json");
    const { summary, rows } = await runBench({
      suite: "tb",
      model: "recorded/qwen3-coder-30b",
      profileIds: ["qwen3-coder-30b", "generic"],
      runs: 2,
      taskIds: ["tb-dedupe", "tb-log-count"],
      lane: recordedLane({ skipTasks: ["tb-log-count"] }),
      writeArtifacts: false,
      statusPath,
      cwd: join(TASKS_ROOT, "..", ".."),
    });
    expect(rows.length).toBe(8); // 2 profiles × 2 tasks × 2 runs
    expect(summary.controls.every((c) => c.ok)).toBe(true);
    const dedupe = rows.filter((r) => r.taskId === "tb-dedupe");
    expect(dedupe.every((r) => r.pass)).toBe(true);
    const logCount = rows.filter((r) => r.taskId === "tb-log-count");
    expect(logCount.every((r) => !r.pass)).toBe(true); // skipped replay → verify fails, recorded honestly
    expect(rows.every((r) => r.tokensEstimated && !r.live)).toBe(true);
    for (const s of summary.scores) {
      expect(s.passAt1).toBeCloseTo(0.5);
      expect(s.passAtK).toBeCloseTo(0.5);
    }
    // Recorded + partial: nobody tunes.
    expect(summary.transitions.every((t) => !t.tuned)).toBe(true);
    expect(existsSync(statusPath)).toBe(false); // writeArtifacts false → store untouched
  }, 120_000);

  test("budget denial stops the run and flags the summary", async () => {
    const { summary, rows } = await runBench({
      suite: "tb",
      model: "recorded/qwen3-coder-30b",
      profileIds: ["qwen3-coder-30b"],
      runs: 1,
      taskIds: ["tb-dedupe", "tb-log-count", "tb-env-merge"],
      budgetUsd: 0,
      writeArtifacts: false,
      cwd: join(TASKS_ROOT, "..", ".."),
    });
    expect(summary.budgetExceeded).toBe(true);
    expect(rows.length).toBe(0);
  }, 60_000);

  test("lane throw with partial usage: row records real tokens/wall + provider-error class (P5.2 live)", async () => {
    const lane = async () => {
      const err = new Error("chatStream 502: <!DOCTYPE html><html>Bad Gateway</html>") as Error & {
        laneResult?: { tokensIn: number; tokensOut: number; costUsd: number; wallMs: number; tokensEstimated: boolean };
      };
      err.laneResult = { tokensIn: 1200, tokensOut: 40, costUsd: 0, wallMs: 3100, tokensEstimated: false };
      throw err;
    };
    const { summary, rows } = await runBench({
      suite: "tb",
      model: "feverdream/qwen4",
      profileIds: ["generic"],
      runs: 1,
      taskIds: ["tb-dedupe"],
      lane,
      live: true,
      writeArtifacts: false,
      cwd: join(TASKS_ROOT, "..", ".."),
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.pass).toBe(false);
    expect(rows[0]!.tokensIn).toBe(1200); // partial usage, not a dishonest 0
    expect(rows[0]!.wallMs).toBe(3100);
    expect(rows[0]!.failureClass).toBe("provider-error");
    expect(summary.scores[0]!.providerErrors).toBe(1);
    expect(summary.scores[0]!.cleanPassAt1).toBeNull();
  }, 60_000);

  test("unknown profile id fails before any cell runs", async () => {
    await expect(
      runBench({ suite: "tb", model: "m", profileIds: ["nope-9000"], writeArtifacts: false, cwd: join(TASKS_ROOT, "..", "..") }),
    ).rejects.toThrow(/unknown harness profile/);
  }, 60_000);
});

describe("Board bench surface (P4.10)", () => {
  test("harness rows show bench scores + earned live-eval status; bench runs merge as tasks", () => {
    const cwd = tmpTracker.dir("ra-bench-board-");
    try {
      mkdirSync(join(cwd, "benchmarks", "runs"), { recursive: true });
      writeFileSync(join(cwd, "benchmarks", "runs", "bench-summary-latest.json"), JSON.stringify({
        runId: "bench-test", suite: "tb", model: "qwen3-coder-30b", live: true,
        scaffoldVersion: "ra-bench-scaffold-v1", date: "2026-12-05",
        scores: [{ profileId: "qwen3-coder-30b", passAt1: 0.75, passAtK: 0.9, runsPerTask: 3 }],
      }));
      writeFileSync(join(cwd, "benchmarks", "eval-status.json"), JSON.stringify({
        version: 1,
        tuned: { "qwen3-coder-30b": { profileId: "qwen3-coder-30b", status: "live-eval", suite: "tb", date: "2026-12-05", model: "qwen3-coder-30b", endpoint: "ia.feverdream.cloud", scaffoldVersion: "ra-bench-scaffold-v1", passAt1: 0.75, runsPerTask: 3, tasksCovered: 12 } },
      }));
      const state = buildBoardState(new AgentTreeStore(), Date.now(), cwd);
      const row = state.harnessRows.find((r) => r.id === "qwen3-coder-30b")!;
      expect(row.evalStatus).toBe("live-eval");
      expect(row.bench?.passAt1).toBe(0.75);
      expect(row.bench?.live).toBe(true);
      expect(state.bench?.tuned).toEqual(["qwen3-coder-30b"]);
      const other = state.harnessRows.find((r) => r.id === "claude-opus-5.5")!;
      expect(other.bench).toBeNull();
      expect(other.evalStatus).toBe("smoke-passed");
      const html = renderBoard(state);
      expect(html).toContain("Bench pass@1");
      expect(html).toContain("75%");
      expect(html).toContain("tuned: qwen3-coder-30b");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("benchRunTasks reads run records; unreadable records are skipped", () => {
    const dir = tmpTracker.dir("ra-bench-runs-");
    try {
      writeFileSync(join(dir, "bench-1.json"), JSON.stringify({
        id: "bench-1", suite: "tb", model: "m", live: false, startedAt: "2026-12-04T00:00:00Z",
        tasks: [{ pass: true, wallMs: 100 }, { pass: false, wallMs: 50 }],
        totals: { tokensIn: 10, tokensOut: 5, costUsd: 0, passed: 1, total: 2 },
      }));
      writeFileSync(join(dir, "broken.json"), "{nope");
      const rows = benchRunTasks(dir);
      expect(rows.length).toBe(1);
      expect(rows[0]!.title).toContain("bench tb");
      expect(rows[0]!.tests).toBe("fail");
      expect(rows[0]!.nodes).toBe(3);
      expect(rows[0]!.reuse).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("bench CLI surface (P4.10)", () => {
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  const repoRoot = join(TASKS_ROOT, "..", "..");

  test("ra bench list --json lists 23 tasks (12 tb + 8 pro + 3 ownwork)", async () => {
    const proc = Bun.spawn(["bun", cli, "bench", "list", "--json"], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" });
    const out = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(0);
    const parsed = JSON.parse(out) as { id: string }[];
    expect(parsed.length).toBe(23);
  }, 60_000);

  test("ra bench controls works from a nested cwd (paths anchor at repo root, not process.cwd())", async () => {
    const nested = join(repoRoot, "ra", "src", "bench");
    const proc = Bun.spawn(["bun", cli, "bench", "controls", "--json"], { cwd: nested, stdout: "pipe", stderr: "pipe" });
    const out = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(0);
    const parsed = JSON.parse(out) as { ok: boolean; controls: unknown[] };
    expect(parsed.ok).toBe(true);
    expect(parsed.controls.length).toBe(23);
  }, 120_000);

  test("ra bench list works from outside the repo entirely", async () => {
    const proc = Bun.spawn(["bun", cli, "bench", "list", "--json"], { cwd: tmpdir(), stdout: "pipe", stderr: "pipe" });
    const out = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(0);
    expect((JSON.parse(out) as unknown[]).length).toBe(23);
  }, 60_000);

  test("ra bench run without --model is a usage error (exit 2)", async () => {
    const proc = Bun.spawn(["bun", cli, "bench", "run", "--suite", "tb"], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" });
    await new Response(proc.stderr).text();
    expect(await proc.exited).toBe(2);
  }, 60_000);

  test("ra bench plan --json emits cells with commands", async () => {
    const proc = Bun.spawn(["bun", cli, "bench", "plan", "--json", "--profiles", "qwen3-coder-30b"], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" });
    const out = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(0);
    const plan = JSON.parse(out) as { cells: { command: string; profileId: string; model: string }[]; instructions: string[] };
    expect(plan.cells.length).toBe(4); // 2 suites × (profile leg + generic leg)
    expect(plan.cells.every((c) => c.command.startsWith("ra bench run --suite"))).toBe(true);
    // The generic control runs the SAME model as its profile leg.
    const genericCells = plan.cells.filter((c) => c.profileId === "generic");
    expect(genericCells.length).toBe(2);
    expect(genericCells.every((c) => c.model === "qwen3-coder-30b" && c.command.includes("--generic"))).toBe(true);
    expect(plan.instructions.join(" ")).toContain("feverdream");
  }, 60_000);
});
