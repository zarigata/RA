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
import { armRunConfig, planAblation, profileRunConfig } from "../src/harness/ablation.ts";
import { ARM_INSTRUCTION, GENERIC_SCAFFOLD_HEAD } from "../src/harness/arms.ts";
import { systemInstructionFingerprint } from "../src/system-instruction.ts";
import { createHash } from "node:crypto";

const PROMPT_VARIANT = "VARIANT HEAD: solve it like a lighthouse keeper.";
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
    expect(resolveScaffoldPolicies({ maxSteps: 1 })).toEqual({ maxSteps: 1 });
    expect(resolveScaffoldPolicies({ maxSteps: 256 })).toEqual({ maxSteps: 256 });
    expect(resolveScaffoldPolicies({ maxSteps: undefined })).toEqual({});
    expect(resolveScaffoldPolicies({ systemInstruction: PROMPT_VARIANT })).toEqual({ systemInstruction: PROMPT_VARIANT });
    expect(resolveScaffoldPolicies({ systemInstruction: undefined })).toEqual({});
    expect(resolveScaffoldPolicies({ delegation: true })).toEqual({ delegation: true });
    expect(resolveScaffoldPolicies({ delegation: false })).toEqual({ delegation: false });
    expect(resolveScaffoldPolicies({ delegation: undefined })).toEqual({});
    // delegation=false strips nothing, so a toolSet may combine;
    // other policies combine with delegation=true freely.
    expect(resolveScaffoldPolicies({ delegation: false, toolSet: "bash-only" }))
      .toEqual({ delegation: false, toolSet: "bash-only" });
    expect(resolveScaffoldPolicies({ delegation: true, compactionPolicy: "prune", maxSteps: 8 }))
      .toEqual({ delegation: true, compactionPolicy: "prune", maxSteps: 8 });
    expect(resolveScaffoldPolicies({ profileOverrides: { editFormat: "diff" } }))
      .toEqual({ profileOverrides: { editFormat: "diff" } });
    expect(resolveScaffoldPolicies({ profileOverrides: undefined })).toEqual({});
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
    for (const bad of [0, -1, 257, 1.5, NaN, Infinity, "8", "", null, true, {}, [8]]) {
      expect(() => resolveScaffoldPolicies({ maxSteps: bad })).toThrow(/Invalid maxSteps/);
    }
    expect(() => resolveScaffoldPolicies({ maxSteps: 0 })).toThrow(/Invalid maxSteps: "0"/);
    for (const bad of ["", "   ", "x".repeat(8_001), null, 0, true, {}, ["head"]]) {
      expect(() => resolveScaffoldPolicies({ systemInstruction: bad })).toThrow(/Invalid systemInstruction/);
    }
    // Secret-shaped over-cap text: length named, raw text absent.
    try {
      resolveScaffoldPolicies({ systemInstruction: `sk-${"a".repeat(8_100)}` });
      throw new Error("must refuse");
    } catch (e) {
      expect(String(e)).toContain("8103 chars");
      expect(String(e)).not.toContain("sk-aaa");
    }
    for (const bad of ["true", "on", "", 1, 0, null, {}, [true], "x".repeat(10_000)]) {
      expect(() => resolveScaffoldPolicies({ delegation: bad })).toThrow(/Invalid delegation/);
    }
    expect(() => resolveScaffoldPolicies({ delegation: "yes" })).toThrow(/Invalid delegation: "yes"/);
    for (const bad of ["diff", null, 42, true, [], {}, { temperature: 1 }, { reasoning: "banana" }, { retryMaxAttempts: 99 }]) {
      expect(() => resolveScaffoldPolicies({ profileOverrides: bad })).toThrow(/Invalid profileOverrides/);
    }
    // Every preset excludes the task verb; the agent intersection
    // would strip it, so delegation=true + toolSet refuses by name.
    for (const preset of ["generic", "minimal", "bash-only"] as const) {
      expect(() => resolveScaffoldPolicies({ delegation: true, toolSet: preset }))
        .toThrow(new RegExp(`delegation=true cannot combine with toolSet=${preset}`));
    }
  });

  test("suffix deterministic, empty when unset", () => {
    expect(scaffoldPolicySuffix({})).toBe("");
    expect(scaffoldPolicySuffix({ toolSet: "bash-only", compactionPolicy: "prune" }))
      .toBe("+compaction=prune+toolset=bash-only");
    expect(scaffoldPolicySuffix({ compactionPolicy: "none", reasoningInHistory: "strip", toolSet: "minimal" }))
      .toBe("+compaction=none+reasoning=strip+toolset=minimal");
    expect(scaffoldPolicySuffix({ maxSteps: 8 })).toBe("+maxsteps=8");
    expect(scaffoldPolicySuffix({ profileOverrides: { retryMaxAttempts: 5, toolCallFormat: "xml-invoke" } }))
      .toBe("+profile=tool-dialect:xml-invoke,retry-backoff:5");
    // Prompt suffix: deterministic sha256-16 after maxsteps, no raw text.
    const hash = createHash("sha256").update(PROMPT_VARIANT).digest("hex").slice(0, 16);
    expect(hash).toBe(systemInstructionFingerprint(PROMPT_VARIANT).sha256);
    expect(scaffoldPolicySuffix({ systemInstruction: PROMPT_VARIANT })).toBe(`+prompt=${hash}`);
    expect(scaffoldPolicySuffix({ maxSteps: 8, systemInstruction: PROMPT_VARIANT }))
      .toBe(`+maxsteps=8+prompt=${hash}`);
    expect(scaffoldPolicySuffix({ systemInstruction: PROMPT_VARIANT })).not.toContain("lighthouse");
    expect(scaffoldPolicySuffix({ delegation: true })).toBe("+delegation=on");
    expect(scaffoldPolicySuffix({ delegation: false })).toBe("+delegation=off");
    expect(scaffoldPolicySuffix({ systemInstruction: PROMPT_VARIANT, delegation: true }))
      .toBe(`+prompt=${hash}+delegation=on`);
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
    expect("systemInstruction" in plain).toBe(false);
    expect("delegation" in plain).toBe(false);
    expect(plain.tools).not.toContain("task");
    expect(plain.profileHint).not.toContain("TASK <role>");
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

  test("maxSteps policy: scaffold bound carries it, prompt/tools untouched, default explicit = plain bound", () => {
    const plain = buildScaffold(task, genericProfile());
    const sc = buildScaffold(task, genericProfile(), { maxSteps: 8 });
    expect(sc.maxSteps).toBe(8);
    expect(sc.version).toBe(`${SCAFFOLD_VERSION}+maxsteps=8`);
    expect(sc.system).toBe(plain.system);
    expect(sc.tools).toEqual(plain.tools);
    expect(scaffoldPolicyRunOptions(sc)).toEqual({ maxSteps: 8 });
    const arm = buildScaffold(task, minimalProfile(), { maxSteps: 256 });
    expect(arm.maxSteps).toBe(256);
    expect(arm.version).toBe(`${SCAFFOLD_VERSION}+minimal+maxsteps=256`);
    // Explicit pinned bound: same behaviour as unset, suffix still
    // marks the opt-in so the record cannot pass as a plain row.
    const explicit = buildScaffold(task, genericProfile(), { maxSteps: plain.maxSteps });
    expect(explicit.maxSteps).toBe(plain.maxSteps);
    expect(explicit.version).toBe(`${SCAFFOLD_VERSION}+maxsteps=${plain.maxSteps}`);
    expect(scaffoldPolicyRunOptions(explicit)).toEqual({});
  });

  test("systemInstruction policy: head replaced, hint pinned; bare/minimal whole; explicit default carried", () => {
    const plain = buildScaffold(task, genericProfile());
    const hash = systemInstructionFingerprint(PROMPT_VARIANT).sha256;
    const sc = buildScaffold(task, genericProfile(), { systemInstruction: PROMPT_VARIANT });
    expect(sc.system).toBe(PROMPT_VARIANT + plain.profileHint);
    expect(sc.system).not.toContain(GENERIC_SCAFFOLD_HEAD);
    expect(sc.profileHint).toBe(plain.profileHint);
    expect(sc.version).toBe(`${SCAFFOLD_VERSION}+prompt=${hash}`);
    expect(sc.version).not.toContain("lighthouse");
    expect(scaffoldPolicyRunOptions(sc)).toEqual({ systemInstruction: PROMPT_VARIANT });
    for (const [profile, arm] of [[bareProfile(), "bare"], [minimalProfile(), "minimal"]] as const) {
      const armSc = buildScaffold(task, profile, { systemInstruction: PROMPT_VARIANT });
      expect(armSc.system).toBe(PROMPT_VARIANT);
      expect(armSc.version).toBe(`${SCAFFOLD_VERSION}+${arm}+prompt=${hash}`);
      expect(scaffoldPolicyRunOptions(armSc)).toEqual({ systemInstruction: PROMPT_VARIANT });
    }
    // Explicit arm default via direct policy: suffix marks opt-in
    // and run options always carry it (scaffold cannot know which
    // arm default it was built against; behaviour identical).
    const explicit = buildScaffold(task, genericProfile(), { systemInstruction: GENERIC_SCAFFOLD_HEAD });
    expect(explicit.system).toBe(plain.system);
    expect(explicit.version).toBe(`${SCAFFOLD_VERSION}+prompt=${systemInstructionFingerprint(GENERIC_SCAFFOLD_HEAD).sha256}`);
    expect(scaffoldPolicyRunOptions(explicit)).toEqual({ systemInstruction: GENERIC_SCAFFOLD_HEAD });
  });

  test("delegation policy: task verb + TASK hint on generic/profile; false = marker only; bare/minimal true refuses", () => {
    const plain = buildScaffold(task, genericProfile());
    const sc = buildScaffold(task, genericProfile(), { delegation: true });
    expect(sc.tools).toEqual([...plain.tools, "task"]);
    expect(sc.profileHint).toContain("TASK <role> <task>");
    expect(sc.system).toBe(GENERIC_SCAFFOLD_HEAD + sc.profileHint);
    expect(sc.version).toBe(`${SCAFFOLD_VERSION}+delegation=on`);
    expect(sc.delegation).toBe(true);
    expect(scaffoldPolicyRunOptions(sc)).toEqual({ delegation: true });
    // Profile leg (non-generic id) delegates the same way.
    const profileLeg = buildScaffold(task, { ...genericProfile(), id: "profile-leg" }, { delegation: true });
    expect(profileLeg.armId).toBe("profile");
    expect(profileLeg.tools).toContain("task");
    expect(profileLeg.profileHint).toContain("TASK <role> <task>");
    // Explicit false: behaviour = plain, suffix + marker carry.
    const off = buildScaffold(task, genericProfile(), { delegation: false });
    expect(off.tools).toEqual(plain.tools);
    expect(off.system).toBe(plain.system);
    expect(off.profileHint).toBe(plain.profileHint);
    expect(off.version).toBe(`${SCAFFOLD_VERSION}+delegation=off`);
    expect(scaffoldPolicyRunOptions(off)).toEqual({ delegation: false });
    for (const [profile, arm] of [[bareProfile(), "bare"], [minimalProfile(), "minimal"]] as const) {
      expect(() => buildScaffold(task, profile, { delegation: true }))
        .toThrow(new RegExp(`Invalid delegation: ${arm} arm forbids delegation`));
      // Explicit-off on an arm: allowed, tools byte-identical.
      const armPlain = buildScaffold(task, profile);
      const armOff = buildScaffold(task, profile, { delegation: false });
      expect(armOff.tools).toEqual(armPlain.tools);
      expect(armOff.system).toBe(armPlain.system);
      expect(armOff.version).toBe(`${SCAFFOLD_VERSION}+${arm}+delegation=off`);
      expect(scaffoldPolicyRunOptions(armOff)).toEqual({ delegation: false });
    }
    // Prompt + delegation combine: head replaced, TASK hint pinned.
    const both = buildScaffold(task, genericProfile(), { systemInstruction: PROMPT_VARIANT, delegation: true });
    expect(both.system).toBe(PROMPT_VARIANT + both.profileHint);
    expect(both.profileHint).toContain("TASK <role> <task>");
    expect(scaffoldPolicyRunOptions(both)).toEqual({ systemInstruction: PROMPT_VARIANT, delegation: true });
  });

  test("hostile policies throw at build time (before any lane/model call)", () => {
    expect(() => buildScaffold(task, genericProfile(), { maxSteps: 0 })).toThrow(/Invalid maxSteps/);
    expect(() => buildScaffold(task, genericProfile(), { maxSteps: "8" } as never)).toThrow(/Invalid maxSteps/);
    expect(() => buildScaffold(task, genericProfile(), { toolSet: "banana" } as never)).toThrow(/Invalid toolSet.*banana/);
    expect(() => buildScaffold(task, genericProfile(), { compactionPolicy: "x".repeat(10_000) } as never))
      .toThrow(/Invalid compactionPolicy/);
    expect(() => buildScaffold(task, genericProfile(), { systemInstruction: "  " }))
      .toThrow(/Invalid systemInstruction/);
    expect(() => buildScaffold(task, genericProfile(), { delegation: "on" } as never))
      .toThrow(/Invalid delegation/);
    expect(() => buildScaffold(task, genericProfile(), { delegation: true, toolSet: "minimal" }))
      .toThrow(/delegation=true cannot combine with toolSet=minimal/);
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
    const hostilePrompt = { ...buildScaffold(task, genericProfile()), systemInstruction: "x".repeat(8_001) } as unknown as Scaffold;
    await expect(recordedLane()({ ...input, scaffold: hostilePrompt })).rejects.toThrow(/Invalid systemInstruction/);
    await expect(liveLane({} as RaConfig, {})({ ...input, scaffold: hostilePrompt })).rejects.toThrow(/Invalid systemInstruction/);
    for (const bound of [0, -3, 257, NaN, Infinity, "8"]) {
      const hostileBound = { ...buildScaffold(task, genericProfile()), maxSteps: bound } as unknown as Scaffold;
      await expect(recordedLane()({ ...input, scaffold: hostileBound })).rejects.toThrow(/Invalid maxSteps/);
      await expect(liveLane({} as RaConfig, {})({ ...input, scaffold: hostileBound })).rejects.toThrow(/Invalid maxSteps/);
    }
  });

  test("delegation label/tools mismatch refused by both lanes before replay/model call", async () => {
    const plain = buildScaffold(task, genericProfile());
    const input = { task, worktree: tmpTracker.dir("ra-scaffold-deleg-"), scaffold: plain, profile: genericProfile(), model: "recorded/x" };
    // Labelled delegation, no task verb: would run plain mislabelled.
    const labelledNoVerb = { ...plain, delegation: true } as Scaffold;
    await expect(recordedLane()({ ...input, scaffold: labelledNoVerb }))
      .rejects.toThrow(/delegation=true but tools lacks "task"/);
    await expect(liveLane({} as RaConfig, {})({ ...input, scaffold: labelledNoVerb }))
      .rejects.toThrow(/delegation=true but tools lacks "task"/);
    // Task verb unmarked (unset and explicit-off): would delegate
    // under a plain/off label.
    for (const marker of [{}, { delegation: false }]) {
      const unmarked = { ...plain, ...marker, tools: [...plain.tools, "task"] } as Scaffold;
      await expect(recordedLane()({ ...input, scaffold: unmarked }))
        .rejects.toThrow(/tools includes "task" but delegation is not true/);
      await expect(liveLane({} as RaConfig, {})({ ...input, scaffold: unmarked }))
        .rejects.toThrow(/tools includes "task" but delegation is not true/);
    }
    // Hostile delegation value / tools shape refused by name.
    const hostileValue = { ...plain, delegation: "on" } as unknown as Scaffold;
    await expect(recordedLane()({ ...input, scaffold: hostileValue })).rejects.toThrow(/Invalid delegation/);
    await expect(liveLane({} as RaConfig, {})({ ...input, scaffold: hostileValue })).rejects.toThrow(/Invalid delegation/);
    for (const tools of ["task", null, [42], ["x".repeat(10_000)], Array.from({ length: 10_000 }, () => "read")]) {
      const hostileTools = { ...plain, tools } as unknown as Scaffold;
      await expect(recordedLane()({ ...input, scaffold: hostileTools })).rejects.toThrow(/Invalid scaffold tools/);
    }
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
    // Max-steps variant: exactly its bound, and the scaffold runs it.
    const plan = planAblation(armRunConfig("generic"), "max-steps", 8);
    if (!plan.ok) throw new Error(`plan refused: ${plan.errors.join("; ")}`);
    expect(plan.changedFields).toEqual(["limits.maxSteps"]);
    const policies = scaffoldPoliciesFromArmRunConfig(plan.variant);
    expect(policies).toEqual({ maxSteps: 8 });
    const sc = buildScaffold(task, plan.variant.profile, policies);
    expect(sc.maxSteps).toBe(8);
    expect(scaffoldPolicyRunOptions(sc)).toEqual({ maxSteps: 8 });
    // Hostile hand-built bound refuses at the bridge, never coerced.
    expect(() => scaffoldPoliciesFromArmRunConfig({ ...armRunConfig("generic"), maxSteps: 0 }))
      .toThrow(/Invalid maxSteps/);
    // Prompt variant: exactly its instruction, scaffold head carries it.
    const promptPlan = planAblation(armRunConfig("generic"), "prompt", PROMPT_VARIANT);
    if (!promptPlan.ok) throw new Error(`plan refused: ${promptPlan.errors.join("; ")}`);
    const promptPolicies = scaffoldPoliciesFromArmRunConfig(promptPlan.variant);
    expect(promptPolicies).toEqual({ systemInstruction: PROMPT_VARIANT });
    const promptSc = buildScaffold(task, promptPlan.variant.profile, promptPolicies);
    expect(promptSc.system.startsWith(PROMPT_VARIANT)).toBe(true);
    expect(scaffoldPolicyRunOptions(promptSc)).toEqual({ systemInstruction: PROMPT_VARIANT });
    // Base arms + bare base carry no prompt policy.
    expect(scaffoldPoliciesFromArmRunConfig(armRunConfig("bare"))).toEqual({});
    // Bare/minimal variant carries; profile custom head carries
    // (dropping it would run the generic head under its label).
    const barePlan = planAblation(armRunConfig("bare"), "prompt", PROMPT_VARIANT);
    if (!barePlan.ok) throw new Error(`plan refused: ${barePlan.errors.join("; ")}`);
    expect(scaffoldPoliciesFromArmRunConfig(barePlan.variant)).toEqual({ systemInstruction: PROMPT_VARIANT });
    expect(scaffoldPoliciesFromArmRunConfig(profileRunConfig(genericProfile(), PROMPT_VARIANT)))
      .toEqual({ systemInstruction: PROMPT_VARIANT });
    expect(scaffoldPoliciesFromArmRunConfig(profileRunConfig(genericProfile(), GENERIC_SCAFFOLD_HEAD))).toEqual({});
    expect(armRunConfig("minimal").systemInstruction).toBe(ARM_INSTRUCTION);
    // Hostile hand-built instruction refuses at the bridge.
    for (const bad of ["", "  ", "x".repeat(8_001), null, 42]) {
      expect(() => scaffoldPoliciesFromArmRunConfig(
        { ...armRunConfig("generic"), systemInstruction: bad } as never,
      )).toThrow(/Invalid systemInstruction/);
    }
  });

  test("delegation variant: cfg.tools task verb bridges to exactly {delegation:true}", () => {
    const plan = planAblation(armRunConfig("generic"), "delegation", true);
    if (!plan.ok) throw new Error(`plan refused: ${plan.errors.join("; ")}`);
    expect(plan.changedFields).toEqual(["tools.verbs", "settings.disabledFeatures"]);
    expect(plan.variant.tools).toContain("task");
    const policies = scaffoldPoliciesFromArmRunConfig(plan.variant);
    expect(policies).toEqual({ delegation: true });
    const sc = buildScaffold(task, plan.variant.profile, policies);
    expect(sc.tools).toContain("task");
    expect(sc.profileHint).toContain("TASK <role> <task>");
    expect(scaffoldPolicyRunOptions(sc)).toEqual({ delegation: true });
    // Profile base delegates too; base arms carry no policy.
    const profilePlan = planAblation(profileRunConfig(genericProfile(), GENERIC_SCAFFOLD_HEAD), "delegation", true);
    if (!profilePlan.ok) throw new Error(`plan refused: ${profilePlan.errors.join("; ")}`);
    expect(scaffoldPoliciesFromArmRunConfig(profilePlan.variant)).toEqual({ delegation: true });
    // Planner no-ops delegation=false on a task-less base; the
    // bridge sees only final tools and invents no off marker.
    const noop = planAblation(armRunConfig("generic"), "delegation", false);
    expect(noop.ok).toBe(false);
    expect(scaffoldPoliciesFromArmRunConfig(armRunConfig("generic"))).toEqual({});
    // Hand-built bare/minimal config carrying task refuses at bridge.
    for (const arm of ["bare", "minimal"] as const) {
      const cfg = armRunConfig(arm);
      expect(() => scaffoldPoliciesFromArmRunConfig({ ...cfg, tools: [...cfg.tools, "task"] }))
        .toThrow(new RegExp(`Invalid tools: ${arm} arm forbids delegation`));
    }
    // Task verb beside a toolSet preset: resolver combo refusal.
    const generic = armRunConfig("generic");
    expect(() => scaffoldPoliciesFromArmRunConfig({ ...generic, tools: [...generic.tools, "task"], toolSet: "minimal" }))
      .toThrow(/delegation=true cannot combine with toolSet=minimal/);
    // Hostile hand-built tools refuse by name, raw content not echoed.
    for (const tools of ["task", null, undefined, [42], [null], ["x".repeat(10_000)], Array.from({ length: 10_000 }, () => "read")]) {
      expect(() => scaffoldPoliciesFromArmRunConfig({ ...generic, tools } as never))
        .toThrow(/Invalid tools: expected an array of at most 64/);
    }
    try {
      scaffoldPoliciesFromArmRunConfig({ ...generic, tools: [`sk-${"a".repeat(10_000)}`] } as never);
      throw new Error("must refuse");
    } catch (e) {
      expect(String(e)).not.toContain("sk-aaa");
    }
  });

  test("profile-field variants: cfg.profile diff bridges to exactly its one override", () => {
    const cases = [
      ["tool-dialect", "xml-invoke", { toolCallFormat: "xml-invoke" }],
      ["edit-protocol", "diff", { editFormat: "diff" }],
      ["reasoning-effort", "high", { reasoning: "high" }],
      ["truncation", 2000, { toolOutputHeadTailChars: 2000 }],
      ["review-loop", "always", { selfReview: "always" }],
      ["retry-backoff", 7, { retryMaxAttempts: 7 }],
      ["compaction", 0.3, { compactionThresholdFrac: 0.3 }],
    ] as const;
    for (const [variable, value, expected] of cases) {
      const plan = planAblation(armRunConfig("generic"), variable, value);
      if (!plan.ok) throw new Error(`plan refused: ${plan.errors.join("; ")}`);
      const policies = scaffoldPoliciesFromArmRunConfig(plan.variant);
      expect(policies).toEqual({ profileOverrides: expected });
      // Scaffold from the REGISTRY profile + policies (the live
      // flow) carries the override into lane options.
      const sc = buildScaffold(task, genericProfile(), policies);
      expect(sc.profileOverrides).toEqual(expected);
      expect(scaffoldPolicyRunOptions(sc)).toEqual({ profileOverrides: expected });
      expect(sc.version).toContain("+profile=");
    }
    // Dialect/edit hint sections follow the effective profile.
    const dialect = buildScaffold(task, genericProfile(),
      { profileOverrides: { toolCallFormat: "xml-invoke", editFormat: "diff" } });
    expect(dialect.profileHint).toContain('XML <invoke name="READ">');
    expect(dialect.profileHint).toContain("EDIT takes a unified diff");
    const plain = buildScaffold(task, genericProfile());
    expect(plain.profileHint).toContain("native function calls");
    expect(dialect.version).toBe(`${SCAFFOLD_VERSION}+profile=tool-dialect:xml-invoke,edit-protocol:diff`);
    // Profile base variant bridges the same way; base arms carry none.
    const profilePlan = planAblation(
      profileRunConfig(genericProfile(), GENERIC_SCAFFOLD_HEAD), "retry-backoff", 5);
    if (!profilePlan.ok) throw new Error(`plan refused: ${profilePlan.errors.join("; ")}`);
    expect(scaffoldPoliciesFromArmRunConfig(profilePlan.variant))
      .toEqual({ profileOverrides: { retryMaxAttempts: 5 } });
    expect(scaffoldPoliciesFromArmRunConfig(armRunConfig("bare"))).toEqual({});
    // Difference outside the seven fields refuses by name (the seam
    // cannot carry it; dropping it would mislabel the variant).
    const confounded = armRunConfig("generic");
    const confoundedProfile = JSON.parse(JSON.stringify(confounded.profile));
    confoundedProfile.temperature = 1.9;
    confoundedProfile.editFormat = "diff";
    expect(() => scaffoldPoliciesFromArmRunConfig({ ...confounded, profile: confoundedProfile }))
      .toThrow(/outside the seven ablatable profile fields \(temperature\)/);
    // Unknown profile id / arm-profile mismatch: no provable base.
    const unknown = JSON.parse(JSON.stringify(genericProfile()));
    unknown.id = "no-such-profile";
    expect(() => scaffoldPoliciesFromArmRunConfig(
      profileRunConfig(unknown, GENERIC_SCAFFOLD_HEAD))).toThrow(/not a registry\/arm profile/);
    expect(() => scaffoldPoliciesFromArmRunConfig({ ...armRunConfig("generic"), profile: unknown }))
      .toThrow(/arm\/profile mismatch/);
    expect(() => scaffoldPoliciesFromArmRunConfig({ ...armRunConfig("generic"), profile: null } as never))
      .toThrow(/Invalid profile/);
    // Hostile ablatable value in a hand-built variant refuses.
    const hostile = JSON.parse(JSON.stringify(genericProfile()));
    hostile.reasoning = "banana";
    expect(() => scaffoldPoliciesFromArmRunConfig({ ...armRunConfig("generic"), profile: hostile }))
      .toThrow(/Invalid profileOverrides\.reasoning/);
    // Minimal invariants: planner refuses review/retry variants;
    // a hand-built minimal variant carrying them refuses at bridge.
    expect(planAblation(armRunConfig("minimal"), "review-loop", "always").ok).toBe(false);
    expect(planAblation(armRunConfig("minimal"), "retry-backoff", 3).ok).toBe(false);
    for (const mutate of [
      (pr: { retry: { selfReview: string } }) => { pr.retry.selfReview = "always"; },
      (pr: { retry: { maxAttempts: number } }) => { pr.retry.maxAttempts = 3; },
    ]) {
      const cfg = armRunConfig("minimal");
      const pr = JSON.parse(JSON.stringify(cfg.profile));
      mutate(pr);
      expect(() => scaffoldPoliciesFromArmRunConfig({ ...cfg, profile: pr }))
        .toThrow(/Invalid profileOverrides: minimal arm/);
    }
    // Other profile fields may ablate from minimal (planner allows).
    const minPlan = planAblation(armRunConfig("minimal"), "edit-protocol", "diff");
    if (!minPlan.ok) throw new Error(`plan refused: ${minPlan.errors.join("; ")}`);
    expect(scaffoldPoliciesFromArmRunConfig(minPlan.variant))
      .toEqual({ profileOverrides: { editFormat: "diff" } });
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

  test("maxSteps opted in: scaffold bound, stamps, resolved-config limit all carry it", async () => {
    const { summary, rows, meta, seen } = await recordedRun({ maxSteps: 8 });
    const version = `${SCAFFOLD_VERSION}+maxsteps=8`;
    expect(summary.scaffoldVersion).toBe(version);
    expect(summary.scaffoldPolicies).toEqual({ maxSteps: 8 });
    expect(meta?.scaffoldPolicies).toEqual({ maxSteps: 8 });
    expect(rows[0]!.scaffoldPolicies).toEqual({ maxSteps: 8 });
    expect(seen[0]!.maxSteps).toBe(8);
    expect(summary.resolvedConfigs!.generic!.limits.maxSteps).toBe(8);
  }, 60_000);

  test("systemInstruction opted in: stamps, scaffold head, resolved prompt hash/chars", async () => {
    const { summary, rows, meta, seen } = await recordedRun({ systemInstruction: PROMPT_VARIANT });
    const hash = systemInstructionFingerprint(PROMPT_VARIANT).sha256;
    const version = `${SCAFFOLD_VERSION}+prompt=${hash}`;
    expect(summary.scaffoldVersion).toBe(version);
    expect(summary.scaffoldPolicies).toEqual({ systemInstruction: PROMPT_VARIANT });
    expect(meta?.scaffoldPolicies).toEqual({ systemInstruction: PROMPT_VARIANT });
    expect(rows[0]!.scaffoldVersion).toBe(version);
    expect(rows[0]!.scaffoldPolicies).toEqual({ systemInstruction: PROMPT_VARIANT });
    expect(seen[0]!.system.startsWith(PROMPT_VARIANT)).toBe(true);
    expect(scaffoldPolicyRunOptions(seen[0]!)).toEqual({ systemInstruction: PROMPT_VARIANT });
    // Resolved-config: instruction+hint measured, source provided,
    // hash/chars only — raw variant text absent from the snapshot.
    const cfg = summary.resolvedConfigs!.generic!;
    const measured = PROMPT_VARIANT + seen[0]!.profileHint;
    expect(cfg.systemPrompt.source).toBe("provided");
    expect(cfg.systemPrompt.chars).toBe(measured.length);
    expect(cfg.systemPrompt.sha256)
      .toBe(createHash("sha256").update(measured).digest("hex").slice(0, 16));
    expect(JSON.stringify(cfg)).not.toContain("lighthouse");
  }, 60_000);

  test("delegation opted in: stamps, scaffold task verb, resolved verbs/disabledFeatures truthful", async () => {
    const { summary, rows, meta, seen } = await recordedRun({ delegation: true });
    const version = `${SCAFFOLD_VERSION}+delegation=on`;
    expect(summary.scaffoldVersion).toBe(version);
    expect(summary.scaffoldPolicies).toEqual({ delegation: true });
    expect(meta?.scaffoldVersion).toBe(version);
    expect(meta?.scaffoldPolicies).toEqual({ delegation: true });
    expect(rows[0]!.scaffoldVersion).toBe(version);
    expect(rows[0]!.scaffoldPolicies).toEqual({ delegation: true });
    expect(seen[0]!.tools).toContain("task");
    expect(seen[0]!.profileHint).toContain("TASK <role> <task>");
    expect(scaffoldPolicyRunOptions(seen[0]!)).toEqual({ delegation: true });
    const cfg = summary.resolvedConfigs!.generic!;
    expect(cfg.tools.verbs).toContain("task");
    expect(cfg.settings.disabledFeatures).not.toContain("delegation");
    // Measured prompt is the task-inclusive hint the lane offers.
    expect(cfg.systemPrompt.chars).toBe(seen[0]!.profileHint.length);
    expect(cfg.systemPrompt.sha256)
      .toBe(createHash("sha256").update(seen[0]!.profileHint).digest("hex").slice(0, 16));
  }, 60_000);

  test("delegation explicit-off + plain: no task verb, disabledFeatures names delegation", async () => {
    const off = await recordedRun({ delegation: false });
    expect(off.summary.scaffoldVersion).toBe(`${SCAFFOLD_VERSION}+delegation=off`);
    expect(off.summary.scaffoldPolicies).toEqual({ delegation: false });
    expect(off.seen[0]!.tools).not.toContain("task");
    const offCfg = off.summary.resolvedConfigs!.generic!;
    expect(offCfg.tools.verbs).not.toContain("task");
    expect(offCfg.settings.disabledFeatures).toContain("delegation");
    const plain = await recordedRun();
    expect(plain.summary.resolvedConfigs!.generic!.settings.disabledFeatures).toContain("delegation");
    expect(plain.summary.resolvedConfigs!.generic!.tools.verbs).toEqual(offCfg.tools.verbs);
  }, 60_000);

  test("delegation=true on bare/minimal leg refuses before lane (zero lane calls)", async () => {
    for (const arm of ["bare", "minimal"]) {
      let laneCalls = 0;
      const lane: BenchLane = async () => { laneCalls++; throw new Error("lane must not run"); };
      await expect(runBench({
        suite: "tb",
        model: "recorded/x",
        profileIds: [arm],
        taskIds: ["tb-dedupe"],
        lane,
        cwd: tmpTracker.dir("ra-scaffold-deleg-arm-"),
        tasksRoot: TASKS_ROOT,
        scaffoldPolicies: { delegation: true },
      })).rejects.toThrow(new RegExp(`Invalid delegation: ${arm} arm forbids delegation`));
      expect(laneCalls).toBe(0);
    }
  }, 60_000);

  test("resume under different delegation refuses; same delegation resumes", async () => {
    const policies = { delegation: true } as const;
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
    await expect(runBench({ ...base, scaffoldPolicies: { delegation: false } }))
      .rejects.toThrow(/scaffoldVersion|scaffoldPolicies/);
    const resumed = await runBench({ ...base, scaffoldPolicies: policies });
    expect(resumed.summary.scaffoldPolicies).toEqual(policies);
    expect(resumed.rows.length).toBe(1);
  }, 60_000);

  test("resume under different prompt refuses; same prompt resumes", async () => {
    const policies = { systemInstruction: PROMPT_VARIANT };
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
    await expect(runBench({ ...base, scaffoldPolicies: { systemInstruction: "A different head entirely." } }))
      .rejects.toThrow(/scaffoldVersion|scaffoldPolicies/);
    const resumed = await runBench({ ...base, scaffoldPolicies: policies });
    expect(resumed.summary.scaffoldPolicies).toEqual(policies);
    expect(resumed.rows.length).toBe(1);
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

  test("profileOverrides opted in: stamps, scaffold hint, resolved effective profile", async () => {
    const policies = { profileOverrides: {
      toolCallFormat: "xml-invoke", editFormat: "diff", reasoning: "high",
      toolOutputHeadTailChars: 2000, selfReview: "always", retryMaxAttempts: 7,
      compactionThresholdFrac: 0.3,
    } } as const;
    const { summary, rows, meta, seen } = await recordedRun(policies);
    const version = `${SCAFFOLD_VERSION}+profile=tool-dialect:xml-invoke,edit-protocol:diff,reasoning-effort:high,truncation:2000,review-loop:always,retry-backoff:7,compaction-threshold:0.3`;
    expect(summary.scaffoldVersion).toBe(version);
    expect(summary.scaffoldPolicies).toEqual(policies);
    expect(meta?.scaffoldVersion).toBe(version);
    expect(meta?.scaffoldPolicies).toEqual(policies);
    expect(meta?.retryBudgets?.generic).toBe(7);
    expect(rows[0]!.scaffoldVersion).toBe(version);
    expect(rows[0]!.scaffoldPolicies).toEqual(policies);
    expect(seen[0]!.profileHint).toContain('XML <invoke name="READ">');
    expect(seen[0]!.profileHint).toContain("EDIT takes a unified diff");
    expect(scaffoldPolicyRunOptions(seen[0]!)).toEqual(policies);
    // Resolved-config stamps the EFFECTIVE profile, not registry.
    const cfg = summary.resolvedConfigs!.generic!;
    expect(cfg.tools.toolCallFormat).toBe("xml-invoke");
    expect(cfg.tools.editFormat).toBe("diff");
    expect(cfg.reasoning.profileLevel).toBe("high");
    expect(cfg.context.toolOutput.headTailChars).toBe(2000);
    expect(cfg.context.compaction.thresholdFrac).toBe(0.3);
    expect(cfg.reviewRetry.selfReview).toBe("always");
    expect(cfg.reviewRetry.maxAttempts).toBe(7);
    expect(cfg.systemPrompt.chars).toBe(seen[0]!.profileHint.length);
  }, 60_000);

  test("profileOverrides minimal-leg invariants refuse before lane (zero lane calls)", async () => {
    for (const profileOverrides of [{ selfReview: "always" }, { retryMaxAttempts: 3 }] as const) {
      let laneCalls = 0;
      const lane: BenchLane = async () => { laneCalls++; throw new Error("lane must not run"); };
      await expect(runBench({
        suite: "tb",
        model: "recorded/x",
        profileIds: ["minimal"],
        taskIds: ["tb-dedupe"],
        lane,
        cwd: tmpTracker.dir("ra-scaffold-profover-min-"),
        tasksRoot: TASKS_ROOT,
        scaffoldPolicies: { profileOverrides },
      })).rejects.toThrow(/Invalid profileOverrides: minimal arm/);
      expect(laneCalls).toBe(0);
    }
    // buildScaffold refuses the same hand-built policy directly.
    expect(() => buildScaffold(task, minimalProfile(), { profileOverrides: { selfReview: "always" } }))
      .toThrow(/minimal arm has no critique\/review loop/);
    expect(() => buildScaffold(task, minimalProfile(), { profileOverrides: { retryMaxAttempts: 3 } }))
      .toThrow(/minimal arm is single-attempt/);
  }, 60_000);

  test("hostile profileOverrides on hand-built scaffold refused in both lanes", async () => {
    const plain = buildScaffold(task, genericProfile());
    const input = { task, worktree: tmpTracker.dir("ra-scaffold-profover-lane-"),
      profile: genericProfile(), model: "recorded/x" };
    for (const bad of [{ reasoning: "banana" }, {}, { temperature: 1 }, "diff", null]) {
      const hostile = { ...plain, profileOverrides: bad } as unknown as Scaffold;
      await expect(recordedLane()({ ...input, scaffold: hostile })).rejects.toThrow(/Invalid profileOverrides/);
      await expect(liveLane({} as RaConfig, {})({ ...input, scaffold: hostile })).rejects.toThrow(/Invalid profileOverrides/);
    }
  }, 60_000);

  test("resume under different profileOverrides refuses; same overrides resume", async () => {
    const policies = { profileOverrides: { editFormat: "diff" } } as const;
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
    await expect(runBench({ ...base, scaffoldPolicies: { profileOverrides: { editFormat: "whole-file" } } }))
      .rejects.toThrow(/scaffoldVersion|scaffoldPolicies/);
    const resumed = await runBench({ ...base, scaffoldPolicies: policies });
    expect(resumed.summary.scaffoldPolicies).toEqual(policies);
    expect(resumed.rows.length).toBe(1);
  }, 60_000);
});
