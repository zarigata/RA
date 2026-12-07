// tests/hybrid-bench.test.ts — P7 M5: §18 hybrid bench.
// Arm enforcement through the M2 gateway choke point (offline arm =
// zero external calls), held-out split disjointness, experience
// seeding only from seed tasks, §18 metrics from real verifiers.
// Recorded lane: scripted fake providers, labelled; no live cells.

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ARM_SPECS,
  armConfigFor,
  buildHybridPlan,
  HYBRID_ARMS,
  hybridNonMeasurementReason,
  loadHybridSummaryByRun,
  loadHybridTasks,
  selectHybridSummary,
  profileForTask,
  runHybridRecorded,
  scoreHybridRows,
  splitHeldOut,
} from "../src/bench/hybrid.ts";
import { resolveIntelligence, policyFromIntelligence } from "../src/intelligence-config.ts";
import { assertProviderCallAllowed, clearProviderPolicy, installProviderPolicy, isPolicyDenial } from "../../anubis/src/provider-gateway.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe("held-out discipline (§18)", () => {
  test("split is disjoint, deterministic, and covers all tasks", () => {
    const tasks = loadHybridTasks("all");
    const { seed, eval: evalTasks } = splitHeldOut(tasks);
    const seedIds = new Set(seed.map((t) => t.meta.id));
    const evalIds = new Set(evalTasks.map((t) => t.meta.id));
    expect(seed.length).toBeGreaterThan(0);
    expect(evalTasks.length).toBeGreaterThan(0);
    for (const id of seedIds) expect(evalIds.has(id)).toBe(false);
    expect(seedIds.size + evalIds.size).toBe(tasks.length);
    const again = splitHeldOut(tasks);
    expect(again.seed.map((t) => t.meta.id)).toEqual(seed.map((t) => t.meta.id));
  });

  test("plan names the split + arms; cells = arms × eval tasks", () => {
    const plan = buildHybridPlan("all");
    expect(plan.arms.map((a) => a.arm)).toEqual(HYBRID_ARMS);
    expect(plan.cells).toBe(4 * plan.evalTaskIds.length);
    expect(plan.seedTaskIds.length + plan.evalTaskIds.length).toBe(loadHybridTasks("all").length);
  });
});

describe("arm enforcement through the gateway choke point (M2)", () => {
  test("arm configs resolve to the arm modes; memory only on hybrid+experience", () => {
    for (const arm of HYBRID_ARMS) {
      const cfg = armConfigFor(arm, { model: "x" } as RaConfig, {
        localModel: "fakelan/tiny", cloudModel: "cloudgw/big", verifyCommand: "true", experiencePath: "/tmp/exp.jsonl",
      });
      const resolved = resolveIntelligence(cfg);
      expect(resolved.mode).toBe(ARM_SPECS[arm].mode);
      expect(resolved.memory.enabled).toBe(ARM_SPECS[arm].memoryEnabled);
      expect(resolved.tiers.horus.model).toBe("fakelan/tiny");
      expect(resolved.tiers.thoth.model).toBe("cloudgw/big");
    }
  });

  test("offline arm policy denies cloud at the gateway; cloud-only denies local", () => {
    try {
      const localCfg = armConfigFor("local-only", { model: "x" } as RaConfig, {
        localModel: "fakelan/tiny", cloudModel: "cloudgw/big", verifyCommand: "true", experiencePath: "/tmp/exp.jsonl",
      });
      installProviderPolicy(policyFromIntelligence(resolveIntelligence(localCfg)));
      expect(() => assertProviderCallAllowed({ baseURL: "https://gw.invalid/v1", kind: "cloud", model: "cloudgw/big", estTokensIn: 10, estTokensOut: 10 })).toThrow();
      try {
        assertProviderCallAllowed({ baseURL: "https://gw.invalid/v1", kind: "cloud", model: "cloudgw/big" });
        expect.unreachable();
      } catch (e) {
        expect(isPolicyDenial(e)).toBe(true);
      }
      expect(assertProviderCallAllowed({ baseURL: "http://localhost:11434/v1", kind: "local", model: "fakelan/tiny" })).toBe("local");

      const cloudCfg = armConfigFor("cloud-only", { model: "x" } as RaConfig, {
        localModel: "fakelan/tiny", cloudModel: "cloudgw/big", verifyCommand: "true", experiencePath: "/tmp/exp.jsonl",
      });
      installProviderPolicy(policyFromIntelligence(resolveIntelligence(cloudCfg)));
      expect(() => assertProviderCallAllowed({ baseURL: "http://localhost:11434/v1", kind: "local", model: "fakelan/tiny" })).toThrow();
      expect(assertProviderCallAllowed({ baseURL: "https://gw.invalid/v1", kind: "cloud", model: "cloudgw/big" })).toBe("external");
    } finally {
      clearProviderPolicy();
    }
  });
});

describe("recorded hybrid run (§18, scripted providers)", () => {
  test("four arms on identical eval tasks; offline = zero external; experience avoids cloud on repeats", async () => {
    const dir = tempDir("ra-hybrid-");
    try {
      const { summary, rows } = await runHybridRecorded({
        suite: "all",
        experiencePath: join(dir, "experience.jsonl"),
        writeArtifacts: false,
      });
      expect(summary.lane).toBe("recorded");
      expect(summary.controls.every((c) => c.ok)).toBe(true);
      // Held-out: no eval row is a seed task; seeding touched seed ids only.
      const seedIds = new Set(summary.seedTaskIds);
      for (const r of rows) expect(seedIds.has(r.taskId)).toBe(false);
      expect(rows.length).toBe(4 * summary.evalTaskIds.length);

      const byArm = (arm: string) => rows.filter((r) => r.arm === arm);
      // Offline arm: gateway denied every cloud attempt; zero external calls.
      for (const r of byArm("local-only")) {
        expect(r.externalCalls).toBe(0);
        expect(r.cloudCalls).toBe(0);
      }
      expect(byArm("local-only").some((r) => r.deniedCloud > 0)).toBe(true);
      // Cloud-only arm: no local calls.
      for (const r of byArm("cloud-only")) expect(r.localCalls).toBe(0);
      // Hybrid completes at least everything local-only completes.
      const metrics = Object.fromEntries(summary.metrics.map((m) => [m.arm, m]));
      expect(metrics["hybrid"]!.verifiedCompletionRate).toBeGreaterThanOrEqual(metrics["local-only"]!.verifiedCompletionRate);
      expect(metrics["hybrid+experience"]!.verifiedCompletionRate).toBe(metrics["hybrid"]!.verifiedCompletionRate);
      // Experience arm: repeat problems resolved without cloud; plain hybrid spends cloud on them.
      const repeats = byArm("hybrid+experience").filter((r) => r.repeatProblem);
      expect(repeats.length).toBeGreaterThan(0);
      expect(repeats.every((r) => r.memoryHit)).toBe(true);
      expect(metrics["hybrid+experience"]!.repeatedProblemResolution).toBe(1);
      expect(metrics["hybrid"]!.repeatedProblemResolution).toBe(0);
      expect(metrics["hybrid+experience"]!.cloudCallsPerCompleted!).toBeLessThan(metrics["hybrid"]!.cloudCallsPerCompleted!);
      // Local execution share measured (not assumed): hybrid arms mostly local.
      expect(metrics["local-only"]!.localExecutionShare).toBe(1);
      expect(metrics["cloud-only"]!.localExecutionShare).toBe(0);
      expect(metrics["hybrid+experience"]!.localExecutionShare).toBeGreaterThan(metrics["hybrid"]!.localExecutionShare);
      // §18 metric surface complete.
      for (const m of summary.metrics) {
        expect(m.meanContextUtilization).toBeGreaterThan(0);
        expect(m.meanWallMs).toBeGreaterThan(0);
        expect(m.regressions).toBe(0);
      }
      expect(metrics["hybrid+experience"]!.memoryUsefulness).toBe(1);
      expect(metrics["hybrid"]!.memoryUsefulness).toBeNull();
      // Honesty labels present.
      expect(summary.honesty.join(" ")).toContain("recorded lane");
      expect(summary.honesty.join(" ")).toContain("held-out");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  test("scoreHybridRows computes §18 metrics from rows (unit)", () => {
    const metrics = scoreHybridRows([
      { arm: "local-only", taskId: "t1", suite: "tb", pass: true, localCalls: 1, cloudCalls: 0, externalCalls: 0, deniedCloud: 0, tokensIn: 100, tokensOut: 50, cloudTokens: 0, costUsd: 0, wallMs: 200, retries: 0, memoryHit: false, memoryUseful: false, repeatProblem: false, contextUtilization: 0.01 },
      { arm: "hybrid", taskId: "t1", suite: "tb", pass: false, localCalls: 2, cloudCalls: 1, externalCalls: 1, deniedCloud: 0, tokensIn: 300, tokensOut: 100, cloudTokens: 100, costUsd: 0.01, wallMs: 400, retries: 2, memoryHit: false, memoryUseful: false, repeatProblem: true, contextUtilization: 0.02 },
    ]);
    const hybrid = metrics.find((m) => m.arm === "hybrid")!;
    expect(hybrid.regressions).toBe(1);
    expect(hybrid.verifiedCompletionRate).toBe(0);
    expect(hybrid.cloudCallsPerCompleted).toBeNull();
    expect(hybrid.localExecutionShare).toBeCloseTo(2 / 3, 5);
  });

  test("summary selection skips provider-dead runs and names them (never scores)", () => {
    const dir = tempDir("ra-hybrid-select-");
    try {
      const runs = join(dir, "benchmarks", "runs");
      mkdirSync(runs, { recursive: true });
      const metric = (over: Record<string, unknown>) => ({
        arm: "hybrid", tasks: 15, verifiedCompletionRate: 0.5, localOnlyCompletion: 0.5,
        cloudAssistedCompletion: 0, localExecutionShare: 0.9, cloudCallsPerCompleted: 1,
        cloudTokensPerCompleted: 100, costPerCompletedUsd: 0.01, meanWallMs: 100,
        totalRetries: 0, regressions: 0, memoryUsefulness: null,
        repeatedProblemResolution: null, meanContextUtilization: 0.05,
        externalCalls: 1, deniedCloud: 0, cellErrors: {}, ...over,
      });
      const summary = (runId: string, lane: string, metrics: unknown[]) => ({
        runId, date: "2026-12-07", lane, suite: "all", localModel: "l", cloudModel: "c",
        localEndpointClass: "url-derived", scaffoldVersion: "ra-bench-scaffold-v1",
        seedTaskIds: [], evalTaskIds: [], controls: [], metrics, rows: 60, honesty: [],
      });
      const measurable = summary("hybrid-2026-12-07T04-57-50", "recorded", [metric({})]);
      const dead = summary("hybrid-2026-12-07T12-14-02", "live", [metric({
        verifiedCompletionRate: 0, cloudTokensPerCompleted: null, costPerCompletedUsd: null,
        meanContextUtilization: 0, externalCalls: 0, cellErrors: { provider: 15 },
      })]);
      const silentZero = summary("hybrid-2026-12-07T13-00-00", "live", [metric({
        verifiedCompletionRate: 0, cloudTokensPerCompleted: null, costPerCompletedUsd: null,
        meanContextUtilization: 0, externalCalls: 0, cellErrors: {},
      })]);
      writeFileSync(join(runs, "hybrid-2026-12-07T04-57-50-summary.json"), JSON.stringify(measurable));
      writeFileSync(join(runs, "hybrid-2026-12-07T12-14-02-summary.json"), JSON.stringify(dead));
      writeFileSync(join(runs, "hybrid-2026-12-07T13-00-00-summary.json"), JSON.stringify(silentZero));
      expect(hybridNonMeasurementReason(measurable as never)).toBeNull();
      expect(hybridNonMeasurementReason(dead as never)).toContain("provider-dead");
      expect(hybridNonMeasurementReason(silentZero as never)).toContain("no inference");
      const selection = selectHybridSummary(dir)!;
      expect(selection.summary.runId).toBe("hybrid-2026-12-07T04-57-50");
      expect(selection.skipped.map((s) => s.runId)).toEqual([
        "hybrid-2026-12-07T13-00-00",
        "hybrid-2026-12-07T12-14-02",
      ]);
      expect(loadHybridSummaryByRun("hybrid-2026-12-07T12-14-02", dir)?.runId).toBe("hybrid-2026-12-07T12-14-02");
      expect(loadHybridSummaryByRun("hybrid-nope", dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("task profiles: easy local-solvable, categories shared for repeats", () => {
    const tasks = loadHybridTasks("tb");
    const easy = tasks.find((t) => t.meta.difficulty === "easy")!;
    expect(profileForTask(easy).localSolvable).toBe(true);
    const medium = tasks.find((t) => t.meta.difficulty === "medium")!;
    expect(profileForTask(medium).localSolvable).toBe(false);
    expect(profileForTask(medium).category).toBe("tb-medium");
  });
});
