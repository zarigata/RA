// tests/harness-ablation-kinds.test.ts — P11.3 residual ablation
// kinds + P11.4 reasoning-in-history settings field (director order
// 2026-12-16; docs/HARNESS_LENS_AUDIT.md deltas 1/2/5/6). Pins:
// bash-only tool-set preset (mini-swe delta), compaction policy
// kinds none/prune (vs auto-threshold summary), reasoning-in-history
// keep/strip as ablation variable AND settings-record field, and
// max-steps loop bound — each one-variable pinned from
// resolved-config behaviour diffs, hostile/unknown values refused
// by name, no-ops refused. Recorded/mocked scaffolding only: these
// kinds record/plan, they do not claim live-loop enforcement
// (named residual in ROADMAP P11.3).

import { describe, expect, test } from "bun:test";
import { BASH_ONLY_ARM_TOOLS, GENERIC_ARM_TOOLS, MINIMAL_ARM_TOOLS } from "../src/harness/arms.ts";
import {
  ABLATION_VARIABLES,
  armRunConfig,
  isAblationVariable,
  parseAblationValue,
  planAblation,
  planAblationSet,
  profileRunConfig,
  validateAblation,
} from "../src/harness/ablation.ts";
import { genericProfile } from "../src/harness/matrix.ts";
import { buildResolvedConfig, formatResolvedConfig } from "../src/harness/resolved-config.ts";

const generic = () => armRunConfig("generic");

describe("bash-only tool-set preset (P11.3)", () => {
  test("preset is bash + done completion verb, no typed work tools", () => {
    expect([...BASH_ONLY_ARM_TOOLS]).toEqual(["bash", "done"]);
    expect(BASH_ONLY_ARM_TOOLS).not.toContain("task");
    expect(BASH_ONLY_ARM_TOOLS.length).toBeLessThan(MINIMAL_ARM_TOOLS.length);
    expect(MINIMAL_ARM_TOOLS.length).toBeLessThan(GENERIC_ARM_TOOLS.length);
  });

  test("generic -> bash-only moves exactly tools.verbs", () => {
    const plan = planAblation(generic(), "tool-set", "bash-only");
    if (!plan.ok) throw new Error(plan.errors.join("; "));
    expect(plan.changedFields).toEqual(["tools.verbs"]);
    expect(plan.variant.tools).toEqual(["bash", "done"]);
    expect(plan.variantConfig.tools.verbs).toEqual(["bash", "done"]);
    expect(plan.variantConfig.settings.disabledFeatures).toContain("delegation");
    expect(plan.lane).toContain("recorded/mocked only");
  });

  test("minimal -> bash-only also pins (tool-set is the variable under test)", () => {
    const plan = planAblation(armRunConfig("minimal"), "tool-set", "bash-only");
    if (!plan.ok) throw new Error(plan.errors.join("; "));
    expect(plan.changedFields).toEqual(["tools.verbs"]);
  });

  test("unknown presets and arm-breaking generic restore refused by name", () => {
    for (const bad of ["bash", "none", "everything", "", 1, true]) {
      const r = planAblation(generic(), "tool-set", bad as never);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors.join(" ")).toContain("generic|minimal|bash-only");
    }
    expect(planAblation(armRunConfig("minimal"), "tool-set", "generic").ok).toBe(false);
    expect(planAblation(armRunConfig("bare"), "tool-set", "generic").ok).toBe(false);
    // bash-only from a bash-only base is a no-op, not an ablation.
    const base = generic();
    base.tools = [...BASH_ONLY_ARM_TOOLS];
    expect(planAblation(base, "tool-set", "bash-only").ok).toBe(false);
  });
});

describe("compaction policy kinds (P11.3)", () => {
  test("none moves its declared group and records compaction disabled", () => {
    const plan = planAblation(generic(), "compaction-policy", "none");
    if (!plan.ok) throw new Error(plan.errors.join("; "));
    expect(plan.changedFields.sort()).toEqual([...ABLATION_VARIABLES["compaction-policy"].fields].sort());
    expect(plan.baseConfig.settings.compactionPolicy.kind).toBe("auto-threshold");
    expect(plan.variantConfig.settings.compactionPolicy).toMatchObject({ kind: "none", trigger: "never" });
    expect(plan.variantConfig.settings.disabledFeatures).toContain("compaction");
    // Threshold numbers stay recorded (not duplicated/erased).
    expect(plan.variantConfig.context.compaction.thresholdFrac)
      .toBe(plan.baseConfig.context.compaction.thresholdFrac);
  });

  test("prune moves exactly the policy kind (trigger stays threshold)", () => {
    const plan = planAblation(generic(), "compaction-policy", "prune");
    if (!plan.ok) throw new Error(plan.errors.join("; "));
    expect(plan.changedFields).toEqual(["settings.compactionPolicy.kind"]);
    expect(plan.variantConfig.settings.compactionPolicy.trigger).toBe("fraction-of-context-budget");
    expect(plan.variantConfig.settings.disabledFeatures).not.toContain("compaction");
  });

  test("auto-threshold from generic base is a no-op; from none base it pins", () => {
    expect(planAblation(generic(), "compaction-policy", "auto-threshold").ok).toBe(false);
    const base = generic();
    base.compactionPolicy = "none";
    const plan = planAblation(base, "compaction-policy", "auto-threshold");
    if (!plan.ok) throw new Error(plan.errors.join("; "));
    expect(plan.variantConfig.settings.disabledFeatures).not.toContain("compaction");
  });

  test("unknown/hostile kinds refused by name; threshold variable unchanged", () => {
    for (const bad of ["summary", "off", "NONE", "", 0, false]) {
      const r = planAblation(generic(), "compaction-policy", bad as never);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors.join(" ")).toContain("auto-threshold|none|prune");
    }
    const frac = planAblation(generic(), "compaction", 0.8);
    if (!frac.ok) throw new Error(frac.errors.join("; "));
    expect(frac.changedFields).toEqual(["context.compaction.thresholdFrac"]);
  });

  test("settings record: hostile kind input falls back to derived, never stamps junk", () => {
    const c = buildResolvedConfig({
      servedModel: "m", profile: genericProfile(),
      compactionPolicy: "banana" as never,
    });
    expect(c.settings.compactionPolicy.kind).toBe("auto-threshold");
    const none = buildResolvedConfig({
      servedModel: "m", profile: genericProfile(), compactionPolicy: "none",
    });
    expect(none.settings.compactionPolicy).toMatchObject({ kind: "none", trigger: "never" });
    expect(none.settings.disabledFeatures).toContain("compaction");
    expect(formatResolvedConfig(none)).toContain("compaction none/never");
  });
});

describe("reasoning-in-history knob + settings field (P11.3/P11.4)", () => {
  test("default record is not-recorded, never assumed", () => {
    const c = buildResolvedConfig({ servedModel: "m", profile: genericProfile() });
    expect(c.settings.reasoningInHistory).toBe("not-recorded");
    expect(formatResolvedConfig(c)).toContain("reasoning-in-history not-recorded");
    const hostile = buildResolvedConfig({
      servedModel: "m", profile: genericProfile(),
      reasoningInHistory: "sometimes" as never,
    });
    expect(hostile.settings.reasoningInHistory).toBe("not-recorded");
  });

  test("keep and strip each move exactly settings.reasoningInHistory", () => {
    for (const value of ["keep", "strip"] as const) {
      const plan = planAblation(generic(), "reasoning-in-history", value);
      if (!plan.ok) throw new Error(plan.errors.join("; "));
      expect(plan.changedFields).toEqual(["settings.reasoningInHistory"]);
      expect(plan.baseConfig.settings.reasoningInHistory).toBe("not-recorded");
      expect(plan.variantConfig.settings.reasoningInHistory).toBe(value);
    }
    // keep -> strip from a recorded base also pins to one field.
    const base = generic();
    base.reasoningInHistory = "keep";
    const plan = planAblation(base, "reasoning-in-history", "strip");
    if (!plan.ok) throw new Error(plan.errors.join("; "));
    expect(plan.changedFields).toEqual(["settings.reasoningInHistory"]);
    expect(planAblation(base, "reasoning-in-history", "keep").ok).toBe(false); // no-op
  });

  test("unknown values refused by name", () => {
    for (const bad of ["yes", "KEEP", "", true, 1]) {
      const r = planAblation(generic(), "reasoning-in-history", bad as never);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors.join(" ")).toContain("keep|strip");
    }
  });
});

describe("max-steps variable (P11.3)", () => {
  test("bound change moves exactly limits.maxSteps", () => {
    const plan = planAblation(generic(), "max-steps", 48);
    if (!plan.ok) throw new Error(plan.errors.join("; "));
    expect(plan.changedFields).toEqual(["limits.maxSteps"]);
    expect(plan.baseConfig.limits.maxSteps).toBe(24);
    expect(plan.variantConfig.limits.maxSteps).toBe(48);
    expect(plan.variant.maxSteps).toBe(48);
    // Edges of the bounded range plan.
    expect(planAblation(generic(), "max-steps", 1).ok).toBe(true);
    expect(planAblation(generic(), "max-steps", 256).ok).toBe(true);
    // Minimal arm bound is the variable under test, so it may move.
    expect(planAblation(armRunConfig("minimal"), "max-steps", 12).ok).toBe(true);
  });

  test("no-op, out-of-range, uncapped and wrong-typed values refused by name", () => {
    expect(planAblation(generic(), "max-steps", 24).ok).toBe(false); // already the bound
    for (const bad of [0, -1, 257, 10_000, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const r = planAblation(generic(), "max-steps", bad);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors.join(" ")).toContain("1..256");
    }
    for (const bad of ["uncapped", "48", true]) {
      expect(planAblation(generic(), "max-steps", bad as never).ok).toBe(false);
    }
  });

  test("CLI parsing is typed for the new kinds", () => {
    expect(parseAblationValue("max-steps", "48")).toBe(48);
    expect(parseAblationValue("max-steps", "-1")).toBeNull();
    expect(parseAblationValue("max-steps", "uncapped")).toBeNull();
    expect(parseAblationValue("compaction-policy", "prune")).toBe("prune");
    expect(parseAblationValue("reasoning-in-history", "keep")).toBe("keep");
    expect(parseAblationValue("tool-set", "bash-only")).toBe("bash-only");
  });
});

describe("cross-kind honesty", () => {
  test("hand-built variant moving two new kinds is refused as multi-variable", () => {
    const base = generic();
    const variant = generic();
    variant.compactionPolicy = "none";
    variant.maxSteps = 48;
    const verdict = validateAblation(base, variant, "max-steps");
    expect(verdict.ok).toBe(false);
    expect(verdict.violations.join(" ")).toContain("settings.compactionPolicy.kind");
  });

  test("profile base plans the new kinds too", () => {
    const base = profileRunConfig(genericProfile(), "head");
    expect(planAblation(base, "tool-set", "bash-only").ok).toBe(true);
    expect(planAblation(base, "compaction-policy", "prune").ok).toBe(true);
    expect(planAblation(base, "reasoning-in-history", "strip").ok).toBe(true);
    expect(planAblation(base, "max-steps", 8).ok).toBe(true);
  });

  test("labels name the kind/value and carry the recorded lane", () => {
    const plan = planAblation(generic(), "compaction-policy", "none");
    if (!plan.ok) throw new Error(plan.errors.join("; "));
    expect(plan.label).toContain("compaction-policy = none");
    expect(plan.lane).toContain("no live result claimed");
  });
});

describe("ablation entry bounds (W1-m 0516Z)", () => {
  test("prototype keys are not variables; planner refuses by name, never crashes", () => {
    for (const v of ["toString", "constructor", "__proto__", "hasOwnProperty", "valueOf"]) {
      expect(isAblationVariable(v)).toBe(false);
      const plan = planAblation(generic(), v, "x");
      expect(plan.ok).toBe(false);
      if (!plan.ok) expect(plan.errors[0]).toContain("unknown ablation variable");
    }
    expect(isAblationVariable("prompt")).toBe(true);
    expect(isAblationVariable(null)).toBe(false);
    const verdict = validateAblation(generic(), generic(), "toString" as never);
    expect(verdict.ok).toBe(false);
    expect(verdict.violations[0]).toContain("unknown ablation variable");
  });

  test("hostile change lists and values are bounded refusals", () => {
    const many = planAblation(generic(), Array(20_000).fill("x".repeat(100)), "x");
    expect(many.ok).toBe(false);
    if (!many.ok) {
      expect(many.errors[0]!.length).toBeLessThan(400);
      expect(many.errors[0]).toContain("+19995 more");
    }
    const two = planAblation(generic(), ["prompt", "max-steps"], "x");
    if (!two.ok) expect(two.errors[0]).toBe(
      "ablation varies exactly one variable at a time (got 2: prompt, max-steps)");
    expect(planAblationSet(generic(), [null as never]).ok).toBe(false);
    expect(planAblationSet(generic(), ["prompt" as never]).ok).toBe(false);
    expect(parseAblationValue("max-steps", null as never)).toBeNull();
    expect(parseAblationValue("max-steps", "9".repeat(400))).toBeNull();
    expect(parseAblationValue("compaction", "9".repeat(400))).toBeNull();
    expect(parseAblationValue("max-steps", "8")).toBe(8);
    expect(parseAblationValue("compaction", "0.5")).toBe(0.5);
  });
});
