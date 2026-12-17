// tests/bench-scaffold-policies.test.ts — P11.3 residual: bench
// Scaffold policy wiring. The three opt-in run policies
// (compactionPolicy / reasoningInHistory / toolSet, live-enforced
// in runTaskAgent) now ride the bench Scaffold: validated by the
// existing resolvers (hostile refused by name before any model
// call, never coerced), unset = version/prompt/options/records
// byte-identical, live lane spreads them into run options, meta /
// row / summary stamp only when opted in, and an ablation
// one-variable variant produces a Scaffold carrying exactly its
// one policy. Recorded/mocked lanes only — no live ablation
// runner, no paid runs (director budget gates those).

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { join } from "node:path";
import {
  SCAFFOLD_VERSION,
  buildScaffold,
  liveLane,
  loadBenchMeta,
  recordedLane,
  resolveScaffoldPolicies,
  runBench,
  scaffoldPoliciesFromArmRunConfig,
  scaffoldPolicyRunOptions,
  scaffoldPolicySuffix,
  type BenchLane,
  type Scaffold,
} from "../src/bench/run.ts";
import { loadSuite } from "../src/bench/tasks.ts";
import { genericProfile } from "../src/harness/matrix.ts";
import { bareProfile, minimalProfile } from "../src/harness/arms.ts";
import { armRunConfig, planAblation } from "../src/harness/ablation.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

const TASKS_ROOT = join(import.meta.dir, "..", "..", "benchmarks", "tasks");
const task = loadSuite("tb", TASKS_ROOT).find((t) => t.meta.id === "tb-dedupe")!;

describe("resolveScaffoldPolicies", () => {
  test("unset/empty = not opted in; known values pass through", () => {
    expect(resolveScaffoldPolicies(undefined)).toEqual({});
    expect(resolveScaffoldPolicies({})).toEqual({});
    expect(resolveScaffoldPolicies({ compactionPolicy: undefined })).toEqual({});
    expect(resolveScaffoldPolicies({ compactionPolicy: "prune" })).toEqual({ compactionPolicy: "prune" });
    expect(resolveScaffoldPolicies({ reasoningInHistory: "strip" })).toEqual({ reasoningInHistory: "strip" });
    expect(resolveScaffoldPolicies({ toolSet: "bash-only" })).toEqual({ toolSet: "bash-only" });
    expect(resolveScaffoldPolicies({ compactionPolicy: "none", reasoningInHistory: "keep", toolSet: "generic" }))
      .toEqual({ compactionPolicy: "none", reasoningInHistory: "keep", toolSet: "generic" });
  });

  test("hostile values refused by name, never coerced (incl. huge/empty/wrong-type)", () => {
    for (const bad of ["banana", "", "PRUNE", null, 0, true, {}, ["prune"], "x".repeat(10_000)]) {
      expect(() => resolveScaffoldPolicies({ compactionPolicy: bad })).toThrow(/Invalid compactionPolicy/);
      expect(() => resolveScaffoldPolicies({ reasoningInHistory: bad })).toThrow(/Invalid reasoningInHistory/);
      expect(() => resolveScaffoldPolicies({ toolSet: bad })).toThrow(/Invalid toolSet/);
    }
    expect(() => resolveScaffoldPolicies({ compactionPolicy: "banana" })).toThrow(/banana/);
    for (const bad of [null, "prune", 42, true, [], ["toolSet"]]) {
      expect(() => resolveScaffoldPolicies(bad)).toThrow(/Invalid scaffoldPolicies/);
    }
    expect(() => resolveScaffoldPolicies({ compaction: "prune" })).toThrow(/Invalid scaffoldPolicies key: "compaction"/);
    expect(() => resolveScaffoldPolicies({ ["k".repeat(10_000)]: "prune" })).toThrow(/Invalid scaffoldPolicies key/);
  });

  test("suffix deterministic, empty when unset", () => {
    expect(scaffoldPolicySuffix({})).toBe("");
    expect(scaffoldPolicySuffix({ toolSet: "bash-only", compactionPolicy: "prune" }))
      .toBe("+compaction=prune+toolset=bash-only");
    expect(scaffoldPolicySuffix({ compactionPolicy: "none", reasoningInHistory: "strip", toolSet: "minimal" }))
      .toBe("+compaction=none+reasoning=strip+toolset=minimal");
  });
});

describe("buildScaffold policies", () => {
  test("unset scaffold unchanged: version, prompt, tools, no policy keys", () => {
    const plain = buildScaffold(task, genericProfile());
    const empty = buildScaffold(task, genericProfile(), {});
    expect(empty).toEqual(plain);
    expect(plain.version).toBe(SCAFFOLD_VERSION);
    expect("compactionPolicy" in plain).toBe(false);
    expect("reasoningInHistory" in plain).toBe(false);
    expect("toolSet" in plain).toBe(false);
    expect(buildScaffold(task, bareProfile()).version).toBe(`${SCAFFOLD_VERSION}+bare`);
    expect(buildScaffold(task, minimalProfile()).version).toBe(`${SCAFFOLD_VERSION}+minimal`);
    expect(scaffoldPolicyRunOptions(plain)).toEqual({});
  });

  test("each policy set: carried exactly, version suffixed, prompt/tools untouched", () => {
    const plain = buildScaffold(task, genericProfile());
    const cases = [
      [{ compactionPolicy: "prune" }, `${SCAFFOLD_VERSION}+compaction=prune`],
      [{ reasoningInHistory: "strip" }, `${SCAFFOLD_VERSION}+reasoning=strip`],
      [{ toolSet: "bash-only" }, `${SCAFFOLD_VERSION}+toolset=bash-only`],
    ] as const;
    for (const [policies, version] of cases) {
      const sc = buildScaffold(task, genericProfile(), policies);
      expect(sc.version).toBe(version);
      expect(sc.system).toBe(plain.system);
      expect(sc.user).toBe(plain.user);
      expect(sc.tools).toEqual(plain.tools);
      expect(sc.maxSteps).toBe(plain.maxSteps);
      expect(scaffoldPolicyRunOptions(sc)).toEqual(policies);
    }
    const all = buildScaffold(task, minimalProfile(), { compactionPolicy: "none", reasoningInHistory: "keep", toolSet: "generic" });
    expect(all.version).toBe(`${SCAFFOLD_VERSION}+minimal+compaction=none+reasoning=keep+toolset=generic`);
    expect(scaffoldPolicyRunOptions(all)).toEqual({ compactionPolicy: "none", reasoningInHistory: "keep", toolSet: "generic" });
  });

  test("hostile policies throw at build time (before any lane/model call)", () => {
    expect(() => buildScaffold(task, genericProfile(), { toolSet: "banana" } as never)).toThrow(/Invalid toolSet.*banana/);
    expect(() => buildScaffold(task, genericProfile(), { compactionPolicy: "x".repeat(10_000) } as never))
      .toThrow(/Invalid compactionPolicy/);
  });
});

describe("lane seams", () => {
  test("hostile hand-built scaffold refused by both lanes, zero model calls", async () => {
    const hostile = { ...buildScaffold(task, genericProfile()), toolSet: "banana" } as unknown as Scaffold;
    const input = { task, worktree: tmpTracker.dir("ra-scaffold-pol-"), scaffold: hostile, profile: genericProfile(), model: "recorded/x" };
    await expect(recordedLane()(input)).rejects.toThrow(/Invalid toolSet.*banana/);
    // Live lane refuses before config/model work — a bare config
    // object suffices because validation precedes any model call.
    await expect(liveLane({} as RaConfig, {})(input)).rejects.toThrow(/Invalid toolSet.*banana/);
    const hostile2 = { ...buildScaffold(task, genericProfile()), compactionPolicy: null } as unknown as Scaffold;
    await expect(liveLane({} as RaConfig, {})({ ...input, scaffold: hostile2 })).rejects.toThrow(/Invalid compactionPolicy/);
  });
});

describe("ablation bridge (record-only)", () => {
  test("one-variable variant scaffold carries exactly its one policy", () => {
    const cases = [
      ["compaction-policy", "prune", { compactionPolicy: "prune" }],
      ["reasoning-in-history", "strip", { reasoningInHistory: "strip" }],
      ["tool-set", "bash-only", { toolSet: "bash-only" }],
    ] as const;
    for (const [variable, value, expected] of cases) {
      const plan = planAblation(armRunConfig("generic"), variable, value);
      if (!plan.ok) throw new Error(`plan refused: ${plan.errors.join("; ")}`);
      const policies = scaffoldPoliciesFromArmRunConfig(plan.variant);
      expect(policies).toEqual(expected);
      const sc = buildScaffold(task, plan.variant.profile, policies);
      expect(scaffoldPolicyRunOptions(sc)).toEqual(expected);
    }
    // Base arm carries no policies.
    expect(scaffoldPoliciesFromArmRunConfig(armRunConfig("generic"))).toEqual({});
    expect(scaffoldPoliciesFromArmRunConfig(armRunConfig("minimal"))).toEqual({});
  });
});

describe("runBench stamping (recorded lane)", () => {
  async function recordedRun(scaffoldPolicies?: Parameters<typeof runBench>[0]["scaffoldPolicies"]) {
    const cwd = tmpTracker.dir("ra-scaffold-pol-bench-");
    const seen: Scaffold[] = [];
    const inner = recordedLane();
    const lane: BenchLane = async (input) => { seen.push(input.scaffold); return inner(input); };
    const { summary, rows } = await runBench({
      suite: "tb",
      model: "recorded/qwen3-coder-30b",
      profileIds: ["generic"],
      runs: 1,
      taskIds: ["tb-dedupe"],
      lane,
      cwd,
      tasksRoot: TASKS_ROOT,
      statusPath: join(cwd, "eval-status.json"),
      now: () => new Date("2026-12-17T13:46:00Z"),
      ...(scaffoldPolicies !== undefined ? { scaffoldPolicies } : {}),
    });
    const meta = loadBenchMeta(summary.runId, join(cwd, "benchmarks", "runs"));
    return { summary, rows, meta, seen, cwd };
  }

  test("unset: no policy stamp anywhere, plain version", async () => {
    const { summary, rows, meta, seen } = await recordedRun();
    expect(summary.scaffoldVersion).toBe(SCAFFOLD_VERSION);
    expect(summary.scaffoldPolicies).toBeUndefined();
    expect(meta?.scaffoldPolicies).toBeUndefined();
    expect(rows[0]!.scaffoldVersion).toBe(SCAFFOLD_VERSION);
    expect(rows[0]!.scaffoldPolicies).toBeUndefined();
    expect(scaffoldPolicyRunOptions(seen[0]!)).toEqual({});
    expect(summary.resolvedConfigs!.generic!.settings.reasoningInHistory).toBe("not-recorded");
  }, 60_000);

  test("opted in: scaffold, row, meta, summary, resolved config all stamp; lane sees policies", async () => {
    const policies = { compactionPolicy: "prune", reasoningInHistory: "strip", toolSet: "bash-only" } as const;
    const { summary, rows, meta, seen } = await recordedRun(policies);
    const version = `${SCAFFOLD_VERSION}+compaction=prune+reasoning=strip+toolset=bash-only`;
    expect(summary.scaffoldVersion).toBe(version);
    expect(summary.scaffoldPolicies).toEqual(policies);
    expect(meta?.scaffoldVersion).toBe(version);
    expect(meta?.scaffoldPolicies).toEqual(policies);
    expect(rows[0]!.scaffoldVersion).toBe(version);
    expect(rows[0]!.scaffoldPolicies).toEqual(policies);
    expect(scaffoldPolicyRunOptions(seen[0]!)).toEqual(policies);
    const cfg = summary.resolvedConfigs!.generic!;
    expect(cfg.settings.compactionPolicy.kind).toBe("prune");
    expect(cfg.settings.reasoningInHistory).toBe("strip");
    expect(cfg.tools.verbs).toEqual(["bash", "done"]);
  }, 60_000);

  test("hostile run policies refused before controls/lane (zero lane calls)", async () => {
    let laneCalls = 0;
    const lane: BenchLane = async () => { laneCalls++; throw new Error("lane must not run"); };
    await expect(runBench({
      suite: "tb",
      model: "recorded/x",
      profileIds: ["generic"],
      taskIds: ["tb-dedupe"],
      lane,
      cwd: tmpTracker.dir("ra-scaffold-pol-hostile-"),
      tasksRoot: TASKS_ROOT,
      scaffoldPolicies: { toolSet: "banana" } as never,
    })).rejects.toThrow(/Invalid toolSet.*banana/);
    expect(laneCalls).toBe(0);
  }, 60_000);

  test("resume under different policies refuses by name; same policies resume", async () => {
    const policies = { compactionPolicy: "none" } as const;
    const { summary, cwd } = await recordedRun(policies);
    const base = {
      suite: "tb" as const,
      model: "recorded/qwen3-coder-30b",
      profileIds: ["generic"],
      runs: 1,
      taskIds: ["tb-dedupe"],
      lane: recordedLane(),
      cwd,
      tasksRoot: TASKS_ROOT,
      statusPath: join(cwd, "eval-status.json"),
      resume: summary.runId,
    };
    await expect(runBench({ ...base })).rejects.toThrow(/scaffoldVersion|scaffoldPolicies/);
    await expect(runBench({ ...base, scaffoldPolicies: { compactionPolicy: "prune" } }))
      .rejects.toThrow(/scaffoldVersion|scaffoldPolicies/);
    const resumed = await runBench({ ...base, scaffoldPolicies: policies });
    expect(resumed.summary.scaffoldPolicies).toEqual(policies);
    expect(resumed.rows.length).toBe(1);
  }, 60_000);
});
