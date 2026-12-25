// P10.4 minimal + bare arms and one-variable ablation scaffolding.
// Recorded/mocked lanes only — no provider is called anywhere here.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ARM_IDS,
  ARM_INSTRUCTION,
  ARM_MAX_STEPS,
  GENERIC_ARM_TOOLS,
  MINIMAL_ARM_TOOLS,
  MINIMAL_TOOL_CATEGORIES,
  armProfile,
  bareProfile,
  formatArm,
  harnessArm,
  isArmId,
  minimalProfile,
  validateArm,
} from "../src/harness/arms.ts";
import {
  ABLATION_VARIABLES,
  ABLATION_VARIABLE_IDS,
  armRunConfig,
  parseAblationValue,
  planAblation,
  planAblationSet,
  profileRunConfig,
  resolvedConfigForRunConfig,
  validateAblation,
  type AblationVariable,
} from "../src/harness/ablation.ts";
import { genericProfile, listHarnessProfiles, validateProfile } from "../src/harness/matrix.ts";
import { resolveForcedHarness, resolveRunHarness } from "../src/harness/wiring.ts";
import { behaviourChanges, diffResolvedConfigs } from "../src/harness/resolved-config.ts";
import {
  BENCH_MAX_STEPS,
  BENCH_TOOLS,
  BenchAbortError,
  buildScaffold,
  recordedLane,
  runBench,
  type BenchLane,
} from "../src/bench/run.ts";
import { cleanupWorktree, loadSuite, materialize, runVerify } from "../src/bench/tasks.ts";
import { evaluateTransition } from "../src/bench/status.ts";

const TASKS_ROOT = join(import.meta.dir, "..", "..", "benchmarks", "tasks");
const REPO_ROOT = join(TASKS_ROOT, "..", "..");

describe("arm definitions (P10.4)", () => {
  test("all three arms validate clean", () => {
    for (const id of ARM_IDS) {
      expect(validateArm(harnessArm(id))).toEqual([]);
      expect(validateProfile(armProfile(id))).toEqual([]);
    }
  });

  test("minimal: one instruction, exactly read/search/edit/execute/test, bounded, no recursion", () => {
    const arm = harnessArm("minimal");
    expect(arm.singleInstruction).toBe(true);
    expect(arm.systemInstruction).toBe(ARM_INSTRUCTION);
    expect(arm.systemInstruction).not.toContain("\n\n");
    expect([...arm.tools]).toEqual([...MINIMAL_ARM_TOOLS]);
    expect(arm.tools.map((t) => MINIMAL_TOOL_CATEGORIES[t])).toEqual(
      ["read", "search", "edit", "execute", "test", "completion"],
    );
    expect(arm.maxSteps).toBe(ARM_MAX_STEPS);
    expect(arm.maxSteps).toBe(BENCH_MAX_STEPS);
    expect(arm.singleModel).toBe(true);
    expect(arm.delegation).toBe(false);
    expect(arm.moa).toBe(false);
    expect(arm.critique).toBe(false);
    expect(arm.verifier).toBe("deterministic-independent");
    // Structural: no delegation/network verbs, no review, single attempt.
    for (const verb of ["task", "mcp", "webfetch", "websearch", "write", "multiedit", "glob", "outline"]) {
      expect(arm.tools).not.toContain(verb);
    }
    expect(arm.profile.retry).toEqual({ maxAttempts: 1, selfReview: "none" });
    expect(arm.profile.promptStyle).toBe("minimal");
    expect(arm.profile.toolCall).toEqual({ format: "native", repair: "strict", maxRepairAttempts: 0 });
  });

  test("bare: same tools and same budget numbers as generic, single instruction", () => {
    const bare = harnessArm("bare");
    const generic = harnessArm("generic");
    expect([...bare.tools]).toEqual([...BENCH_TOOLS]);
    expect([...bare.tools]).toEqual([...generic.tools]);
    expect(bare.maxSteps).toBe(generic.maxSteps);
    const b = bareProfile();
    const g = genericProfile();
    for (const f of ["contextWindow", "contextBudget", "temperature", "reasoning", "editFormat", "promptStyle", "pressure", "toolCall", "retry", "compaction", "toolOutput"] as const) {
      expect(b[f]).toEqual(g[f]);
    }
    expect(bare.singleInstruction).toBe(true);
    expect(generic.singleInstruction).toBe(false);
  });

  test("generic-vs-bare resolved diff isolates overhead: identity + prompt only", () => {
    const generic = resolvedConfigForRunConfig(armRunConfig("generic"), "m");
    const bare = resolvedConfigForRunConfig(armRunConfig("bare"), "m");
    const behaviour = behaviourChanges(diffResolvedConfigs(generic, bare)).map((c) => c.field);
    // Instruction text differs (head vs single instruction); tools,
    // budget, retry, reasoning all pinned — nothing else moves.
    expect(behaviour.sort()).toEqual(["systemPrompt.chars", "systemPrompt.estTokens", "systemPrompt.sha256"]);
    expect(bare.tools.verbs).toEqual(generic.tools.verbs);
    expect(bare.limits.maxSteps).toBe(generic.limits.maxSteps);
    expect(bare.routing).toEqual({ pinned: true, fallbackAllowed: false, capabilityRouter: false, endpointClass: "recorded" });
  });

  test("minimal resolved config stamps the five-tool allowlist + bound + no review", () => {
    const cfg = resolvedConfigForRunConfig(armRunConfig("minimal"), "m");
    expect(cfg.tools.verbs).toEqual([...MINIMAL_ARM_TOOLS]);
    expect(cfg.limits.maxSteps).toBe(ARM_MAX_STEPS);
    expect(cfg.reviewRetry.selfReview).toBe("none");
    expect(cfg.reviewRetry.maxAttempts).toBe(1);
    expect(cfg.systemPrompt.chars).toBe(ARM_INSTRUCTION.length);
    expect(cfg.completion.criteria.join(" ")).toContain("deterministic independent verifier");
  });

  test("arms are not registry profiles and never selected for a model", () => {
    const ids = listHarnessProfiles().map((p) => p.id);
    expect(ids).not.toContain("bare");
    expect(ids).not.toContain("minimal");
    expect(isArmId("minimal")).toBe(true);
    expect(isArmId("qwen4-35b-a3b")).toBe(false);
    expect(isArmId(null)).toBe(false);
    const resolved = resolveRunHarness("some-unknown-model-9000");
    expect(["bare", "minimal"]).not.toContain(resolved.profile.id);
  });

  test("forced resolution labels arms as measurement arms, experimental", () => {
    for (const id of ["bare", "minimal"] as const) {
      const r = resolveForcedHarness(id);
      expect(r.profile.id).toBe(id);
      expect(r.selection.experimental).toBe(true);
      expect(r.selection.reason).toContain("measurement arm");
      expect(r.selection.fingerprint).toHaveLength(16);
    }
    expect(resolveForcedHarness("generic").selection.reason).toContain("generic control");
  });

  test("validateArm catches drift (negative controls)", () => {
    const minimal = harnessArm("minimal");
    expect(validateArm({ ...minimal, tools: [...minimal.tools, "task"] }).join(" ")).toContain("delegation");
    expect(validateArm({ ...minimal, maxSteps: 0 }).join(" ")).toContain("bounded");
    expect(validateArm({ ...minimal, systemInstruction: "other" }).join(" ")).toContain("drifted");
    const bare = harnessArm("bare");
    expect(validateArm({ ...bare, profile: { ...bare.profile, contextBudget: 1 } }).join(" ")).toContain("same budget");
    expect(formatArm(minimal)).toContain("no MoA/critique/delegation");
  });

  test("arm legs can never tune, even live and perfect", () => {
    const base = {
      suite: "tb", live: true, model: "m", endpoint: "e", scaffoldVersion: "v",
      suiteTaskIds: ["a"], coveredTaskIds: ["a"], passAt1: 1, runsPerTask: 3,
      date: "2026-12-16", cleanPassAt1: 1, medianTokens: 1000, cleanTasks: 1,
    };
    for (const profileId of ["bare", "minimal"]) {
      const d = evaluateTransition({ ...base, profileId });
      expect(d.tuned).toBe(false);
      expect(d.reason).toContain("measurement arm");
    }
  });
});

describe("arm scaffolds (P10.4)", () => {
  const task = loadSuite("tb", TASKS_ROOT).find((t) => t.meta.id === "tb-dedupe")!;

  test("bare/minimal scaffolds: single instruction, no hint, arm version, same user+bound", () => {
    const generic = buildScaffold(task, genericProfile());
    const bare = buildScaffold(task, bareProfile());
    const minimal = buildScaffold(task, minimalProfile());
    expect(bare.system).toBe(ARM_INSTRUCTION);
    expect(minimal.system).toBe(ARM_INSTRUCTION);
    expect(bare.profileHint).toBe("");
    expect(minimal.profileHint).toBe("");
    expect(bare.tools).toEqual([...BENCH_TOOLS]);
    expect(minimal.tools).toEqual([...MINIMAL_ARM_TOOLS]);
    expect(bare.version).toBe("ra-bench-scaffold-v1+bare");
    expect(minimal.version).toBe("ra-bench-scaffold-v1+minimal");
    expect(generic.version).toBe("ra-bench-scaffold-v1");
    expect(bare.armId).toBe("bare");
    expect(minimal.armId).toBe("minimal");
    expect(generic.armId).toBe("generic");
    // User template + loop bound identical across arms.
    expect(bare.user).toBe(generic.user);
    expect(minimal.user).toBe(generic.user);
    expect(bare.maxSteps).toBe(generic.maxSteps);
    expect(minimal.maxSteps).toBe(generic.maxSteps);
    // The overhead is real and measured: generic system >> bare.
    expect(generic.system.length).toBeGreaterThan(bare.system.length * 4);
  });

  test("deterministic verifier: same worktree, same verdict, twice", async () => {
    const wt = materialize(task, "solution");
    try {
      const a = await runVerify(task, wt);
      const b = await runVerify(task, wt);
      expect(a.pass).toBe(true);
      expect(b).toEqual(a);
    } finally {
      cleanupWorktree(wt);
    }
  }, 60_000);
});

describe("one-variable ablation planner (P10.4)", () => {
  const cases: Array<[AblationVariable, string | number | boolean]> = [
    ["prompt", "Fix the failing test with the smallest possible change, then stop."],
    ["tool-dialect", "ra-text"],
    ["edit-protocol", "diff"],
    ["reasoning-effort", "high"],
    ["truncation", 4000],
    ["review-loop", "always"],
    ["retry-backoff", 5],
    ["delegation", true],
    ["compaction", 0.8],
    ["tool-set", "minimal"],
    ["compaction-policy", "none"],
    ["reasoning-in-history", "keep"],
    ["max-steps", 48],
    ["stationarity", 4],
  ];

  test("every variable kind plans from generic with only its declared fields moved", () => {
    expect(ABLATION_VARIABLE_IDS.sort()).toEqual(cases.map(([v]) => v).sort());
    for (const [variable, value] of cases) {
      const plan = planAblation(armRunConfig("generic"), variable, value);
      if (!plan.ok) throw new Error(`${variable}: ${plan.errors.join("; ")}`);
      expect(plan.changedFields.length).toBeGreaterThan(0);
      for (const f of plan.changedFields) {
        expect(ABLATION_VARIABLES[variable].fields).toContain(f as never);
      }
      expect(plan.lane).toContain("recorded/mocked only");
      expect(plan.baseConfig.routing.endpointClass).toBe("recorded");
    }
  });

  test("single-field variables move exactly one behaviour field", () => {
    for (const [variable, value] of cases) {
      // delegation also moves settings.disabledFeatures (P11.4 derived
      // record), so it is a declared group like review-loop.
      if (["prompt", "reasoning-effort", "review-loop", "retry-backoff", "delegation", "compaction-policy"].includes(variable)) continue;
      const plan = planAblation(armRunConfig("generic"), variable, value);
      if (!plan.ok) throw new Error(plan.errors.join("; "));
      expect(plan.changedFields).toHaveLength(1);
    }
  });

  test("ablation from bare and from a registry profile also pins", () => {
    const barePlan = planAblation(armRunConfig("bare"), "edit-protocol", "whole-file");
    expect(barePlan.ok).toBe(true);
    const profile = resolveForcedHarness("qwen3-coder-480b").profile;
    const plan = planAblation(profileRunConfig(profile, "head"), "reasoning-effort", "low");
    if (!plan.ok) throw new Error(plan.errors.join("; "));
    expect(plan.changedFields.every((f) => f.startsWith("reasoning."))).toBe(true);
  });

  test("multi-variable ablations are refused however constructed", () => {
    const base = armRunConfig("generic");
    // Change list with two variables.
    const set = planAblationSet(base, [
      { variable: "edit-protocol", value: "diff" },
      { variable: "reasoning-effort", value: "high" },
    ]);
    expect(set.ok).toBe(false);
    if (!set.ok) expect(set.errors.join(" ")).toContain("exactly one variable");
    // Variable passed as a list.
    const list = planAblation(base, ["edit-protocol", "reasoning-effort"], "diff");
    expect(list.ok).toBe(false);
    // Hand-built variant that secretly moves two variables.
    const variant = armRunConfig("generic");
    variant.profile = JSON.parse(JSON.stringify(variant.profile));
    variant.profile.editFormat = "diff";
    variant.profile.reasoning = "high";
    const verdict = validateAblation(base, variant, "edit-protocol");
    expect(verdict.ok).toBe(false);
    expect(verdict.violations.join(" ")).toContain("reasoning.profileLevel");
    expect(verdict.violations.join(" ")).toContain("multi-variable ablation refused");
    // Empty change list.
    expect(planAblationSet(base, []).ok).toBe(false);
  });

  test("no-op, unknown, and wrong-typed changes are refused by name", () => {
    const base = armRunConfig("generic");
    expect(planAblation(base, "edit-protocol", "search-replace").ok).toBe(false); // already generic's
    expect(planAblation(base, "delegation", false).ok).toBe(false); // already off
    const unknown = planAblation(base, "temperature", 0.9);
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.errors.join(" ")).toContain("unknown ablation variable");
    expect(planAblation(base, "truncation", "lots").ok).toBe(false);
    expect(planAblation(base, "truncation", 10).ok).toBe(false);
    expect(planAblation(base, "retry-backoff", 0).ok).toBe(false);
    expect(planAblation(base, "retry-backoff", 2.5).ok).toBe(false);
    expect(planAblation(base, "delegation", "yes").ok).toBe(false);
    expect(planAblation(base, "prompt", "").ok).toBe(false);
    expect(planAblation(base, "prompt", "x".repeat(8001)).ok).toBe(false);
    expect(planAblation(base, "tool-dialect", "smoke-signals").ok).toBe(false);
    expect(planAblation(base, null, "x").ok).toBe(false);
    expect(planAblation(base, undefined, "x").ok).toBe(false);
  });

  test("arm invariants guard the planner: minimal/bare cannot gain recursion", () => {
    expect(planAblation(armRunConfig("minimal"), "delegation", true).ok).toBe(false);
    expect(planAblation(armRunConfig("bare"), "delegation", true).ok).toBe(false);
    expect(planAblation(armRunConfig("minimal"), "review-loop", "always").ok).toBe(false);
    expect(planAblation(armRunConfig("minimal"), "retry-backoff", 3).ok).toBe(false);
    expect(planAblation(armRunConfig("minimal"), "prompt", "para one\n\npara two").ok).toBe(false);
    // But minimal can ablate within its contract.
    expect(planAblation(armRunConfig("minimal"), "tool-dialect", "ra-text").ok).toBe(true);
    expect(planAblation(armRunConfig("minimal"), "truncation", 2000).ok).toBe(true);
    expect(planAblation(armRunConfig("minimal"), "prompt", "One short instruction.").ok).toBe(true);
  });

  test("secret-looking prompt values never stamp into configs or labels", () => {
    const secret = "Use api_key=sk-live-1234567890abcdef at https://internal.example:8443/v1 please";
    const plan = planAblation(armRunConfig("generic"), "prompt", secret);
    if (!plan.ok) throw new Error(plan.errors.join("; "));
    const stamped = JSON.stringify({ label: plan.label, base: plan.baseConfig, variant: plan.variantConfig });
    expect(stamped).not.toContain("sk-live");
    expect(stamped).not.toContain("internal.example");
    expect(plan.label).toContain("[redacted]");
  });

  test("CLI value parsing is typed, never silently coerced", () => {
    expect(parseAblationValue("truncation", "4000")).toBe(4000);
    expect(parseAblationValue("truncation", "4k")).toBeNull();
    expect(parseAblationValue("retry-backoff", "-1")).toBeNull();
    expect(parseAblationValue("delegation", "on")).toBe(true);
    expect(parseAblationValue("delegation", "maybe")).toBeNull();
    expect(parseAblationValue("edit-protocol", "diff")).toBe("diff");
  });
});

describe("arm legs in the recorded bench lane (P10.4)", () => {
  test("generic vs bare vs minimal recorded run: rows, versions, stamps, honesty", async () => {
    const statusPath = join(tmpTracker.dir("ra-arms-status-"), "eval-status.json");
    const { summary, rows } = await runBench({
      suite: "tb",
      model: "recorded/arms-test",
      profileIds: ["generic", "bare", "minimal"],
      runs: 1,
      taskIds: ["tb-dedupe"],
      writeArtifacts: false,
      statusPath,
      cwd: REPO_ROOT,
    });
    expect(rows).toHaveLength(3);
    expect(summary.live).toBe(false);
    expect(rows.every((r) => r.pass && r.tokensEstimated && !r.live)).toBe(true);
    const byId = Object.fromEntries(rows.map((r) => [r.profileId, r]));
    expect(byId.generic!.scaffoldVersion).toBe("ra-bench-scaffold-v1");
    expect(byId.bare!.scaffoldVersion).toBe("ra-bench-scaffold-v1+bare");
    expect(byId.minimal!.scaffoldVersion).toBe("ra-bench-scaffold-v1+minimal");
    // Recorded tokens measure the scaffold: generic overhead is visible.
    expect(byId.generic!.tokensIn).toBeGreaterThan(byId.bare!.tokensIn);
    expect(byId.bare!.tokensIn).toBe(byId.minimal!.tokensIn);
    // Arm transitions never tune.
    for (const t of summary.transitions) expect(t.tuned).toBe(false);
    // Resolved-config stamps per leg.
    const configs = summary.resolvedConfigs!;
    expect(configs.minimal!.tools.verbs).toEqual([...MINIMAL_ARM_TOOLS]);
    expect(configs.bare!.tools.verbs).toEqual([...GENERIC_ARM_TOOLS]);
    expect(configs.bare!.systemPrompt.source).toBe("provided");
    expect(configs.generic!.systemPrompt.source).toBe("tool-hint");
    expect(configs.minimal!.limits.maxSteps).toBe(BENCH_MAX_STEPS);
    expect(configs.minimal!.routing.endpointClass).toBe("recorded");
  }, 60_000);

  test("budget policy respected: zero budget stops arm legs before any cell", async () => {
    const { summary, rows } = await runBench({
      suite: "tb",
      model: "recorded/arms-test",
      profileIds: ["minimal", "bare"],
      taskIds: ["tb-dedupe"],
      budgetUsd: 0,
      writeArtifacts: false,
      cwd: REPO_ROOT,
    });
    expect(summary.budgetExceeded).toBe(true);
    expect(rows).toHaveLength(0);
  }, 60_000);

  test("cancel propagation: abort between cells keeps checkpointed rows, partial+cancelled", async () => {
    const controller = new AbortController();
    const inner = recordedLane();
    let cells = 0;
    const lane: BenchLane = async (input) => {
      const result = await inner(input);
      cells++;
      if (cells === 1) controller.abort();
      return result;
    };
    const { summary, rows } = await runBench({
      suite: "tb",
      model: "recorded/arms-test",
      profileIds: ["minimal"],
      taskIds: ["tb-dedupe", "tb-log-count"],
      lane,
      signal: controller.signal,
      writeArtifacts: false,
      cwd: REPO_ROOT,
    });
    expect(rows).toHaveLength(1);
    expect(summary.cancelled).toBe(true);
    expect(summary.partial).toBe(true);
    expect(summary.budgetExceeded).toBe(false);
  }, 60_000);

  test("pre-aborted signal runs zero cells and scores nothing", async () => {
    const controller = new AbortController();
    controller.abort();
    const { summary, rows } = await runBench({
      suite: "tb",
      model: "recorded/arms-test",
      profileIds: ["bare"],
      taskIds: ["tb-dedupe"],
      signal: controller.signal,
      writeArtifacts: false,
      cwd: REPO_ROOT,
    });
    expect(rows).toHaveLength(0);
    expect(summary.cancelled).toBe(true);
  }, 60_000);

  test("checkpoints kept: killed arm run resumes from fsync rows", async () => {
    const cwd = tmpTracker.dir("ra-arms-ckpt-");
    const opts = {
      suite: "tb" as const,
      model: "recorded/arms-test",
      profileIds: ["minimal"],
      taskIds: ["tb-dedupe", "tb-log-count"],
      tasksRoot: TASKS_ROOT,
      cwd,
      statusPath: join(cwd, "eval-status.json"),
    };
    await expect(runBench({ ...opts, abortAfterCells: 1 })).rejects.toThrow(BenchAbortError);
    const runsDir = join(cwd, "benchmarks", "runs");
    expect(existsSync(runsDir)).toBe(true);
    const { readdirSync } = await import("node:fs");
    const rowsFile = readdirSync(runsDir).find((f) => f.endsWith(".jsonl"))!;
    const runId = rowsFile.replace(/\.jsonl$/, "");
    const checkpointed = readFileSync(join(runsDir, rowsFile), "utf-8").trim().split("\n");
    expect(checkpointed).toHaveLength(1);
    const { summary, rows } = await runBench({ ...opts, resume: runId });
    expect(rows).toHaveLength(2);
    expect(summary.resumed).toBe(true);
    expect(rows.every((r) => r.profileId === "minimal" && r.pass)).toBe(true);
  }, 60_000);
});

describe("W1-m arms entry bounds", () => {
  test("junk id degrades to generic honestly labelled, never undefined/mislabelled", () => {
    for (const bad of ["evil", null, undefined, 42, {}, [], "x".repeat(100_000)]) {
      expect(armProfile(bad as never).id).toBe("generic");
      const arm = harnessArm(bad as never);
      expect(arm.id).toBe("generic");
      expect(arm.profile.id).toBe("generic");
      expect(validateArm(arm)).toEqual([]);
    }
    expect(armRunConfig("evil" as never).armId).toBe("generic");
  });

  test("junk opts / impossible maxSteps degrade to bounded default, valid kept", () => {
    for (const bad of [null, "x", 42, []]) {
      expect(harnessArm("bare", bad as never).maxSteps).toBe(ARM_MAX_STEPS);
    }
    for (const bad of [NaN, Infinity, -Infinity, -5, 0, 257, 1e15, 2.5, "24", {}, [], null]) {
      expect(harnessArm("bare", { maxSteps: bad as never }).maxSteps).toBe(ARM_MAX_STEPS);
    }
    expect(harnessArm("bare", { maxSteps: 1 }).maxSteps).toBe(1);
    expect(harnessArm("bare", { maxSteps: 256 }).maxSteps).toBe(256);
  });

  test("validateArm returns named errors on hostile shapes, never throws/echoes unbounded", () => {
    for (const bad of [null, undefined, "x", 42, [], {}]) {
      const errs = validateArm(bad as never);
      expect(errs.length).toBeGreaterThan(0);
      expect(errs.join(" ").length).toBeLessThan(2_000);
    }
    const minimal = harnessArm("minimal");
    expect(validateArm({ ...minimal, tools: null as never }).join(" ")).toContain("tools must be an array");
    expect(validateArm({ ...minimal, tools: "read" as never }).join(" ")).toContain("tools must be an array");
    const giant = validateArm({ ...minimal, tools: Array(5_000).fill("x".repeat(1_000)) });
    expect(giant.join(" ")).toContain("exceeds the 100-item cap");
    expect(giant.join(" ").length).toBeLessThan(2_000);
    const bare = harnessArm("bare");
    const circ: Record<string, unknown> = {}; circ.self = circ;
    expect(validateArm({ ...bare, profile: { ...bare.profile, pressure: circ } } as never).join(" "))
      .toContain("same budget");
    expect(validateArm({ ...minimal, profile: { ...minimal.profile, retry: null } } as never).length)
      .toBeGreaterThan(0);
    const giantId = validateArm({ ...bare, profile: { ...bare.profile, id: "y".repeat(100_000) } });
    expect(giantId.join(" ").length).toBeLessThan(2_000);
    expect(giantId.join(" ")).toContain("truncated: 100000 chars");
  });

  test("validateArm catches flag/tool/instruction drift on every arm", () => {
    const generic = harnessArm("generic");
    expect(validateArm({ ...generic, tools: ["webfetch"] }).join(" ")).toContain("generic tools");
    expect(validateArm({ ...generic, delegation: true } as never).join(" ")).toContain("must not delegate");
    expect(validateArm({ ...generic, moa: true } as never).join(" ")).toContain("must not run MoA");
    expect(validateArm({ ...generic, critique: true } as never).join(" ")).toContain("must not critique");
    expect(validateArm({ ...generic, singleModel: false } as never).join(" ")).toContain("single model");
    expect(validateArm({ ...generic, verifier: "self" } as never).join(" ")).toContain("deterministic-independent");
    const bare = harnessArm("bare");
    expect(validateArm({ ...bare, systemInstruction: "other" }).join(" ")).toContain("drifted");
    expect(validateArm({ ...bare, id: "evil" } as never).join(" ")).toContain("unknown arm id");
  });

  test("registries frozen: pushed poison never widens an arm", () => {
    expect(Object.isFrozen(ARM_IDS)).toBe(true);
    expect(Object.isFrozen(MINIMAL_TOOL_CATEGORIES)).toBe(true);
    const { DELEGATION_VERBS } = require("../src/harness/arms.ts") as typeof import("../src/harness/arms.ts");
    expect(Object.isFrozen(DELEGATION_VERBS)).toBe(true);
  });
});
