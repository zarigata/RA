// W1-m harness/ablation.ts entry bounds (loop 0416Z): planner
// claimed refusal-by-name, but probe pre-fix raw-threw on null/junk
// base, cyclic/BigInt profile, null opts, missing profile sub-object,
// throwing getters; and minted ok:true plans from junk bases (null
// profile, string tools, NaN maxSteps, numeric instruction) — a
// pinning proof over a config that is not a config. Valid inputs
// pinned unchanged by harness-ablation-kinds/harness-arms tests.
// Synthetic fixtures only, recorded lane.
import { describe, expect, test } from "bun:test";
import {
  armRunConfig, parseAblationValue, planAblation, planAblationSet,
  profileRunConfig, resolvedConfigForRunConfig, validateAblation,
} from "../src/harness/ablation.ts";

const base = armRunConfig("generic");
const junk = [null, undefined, 42, "nope", true, Symbol("x"), []] as unknown[];

describe("ablation entry bounds: base config gate", () => {
  test("junk bases refuse by name, never throw, never ok", () => {
    for (const j of junk) {
      const r = planAblation(j as never, "max-steps", 5);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors.join(" ")).toContain("base");
    }
    expect(planAblation({} as never, "max-steps", 5).ok).toBe(false);
  });
  test("junk fields inside a shaped base refuse (no false pinning proof)", () => {
    const bad = [
      { ...base, profile: null },
      { ...base, tools: "read" },
      { ...base, tools: Array(1_000).fill("read") },
      { ...base, tools: ["read", 42] },
      { ...base, maxSteps: Number.NaN },
      { ...base, maxSteps: 0 },
      { ...base, maxSteps: 10_000 },
      { ...base, systemInstruction: 42 },
      { ...base, systemInstruction: "x".repeat(100_000) },
      { ...base, armId: "nope" },
      { ...base, compactionPolicy: "bogus" },
      { ...base, stationarity: "bogus" },
      { ...base, profile: { ...base.profile, toolCall: undefined } },
      { ...base, profile: { ...base.profile, retry: null } },
    ];
    for (const b of bad) expect(planAblation(b as never, "max-steps", 5).ok).toBe(false);
  });
  test("cyclic/BigInt/throwing-getter profiles refuse, never raw-throw", () => {
    const cyclic: Record<string, unknown> = { ...base.profile };
    cyclic.self = cyclic;
    expect(planAblation({ ...base, profile: cyclic } as never, "max-steps", 5).ok).toBe(false);
    expect(planAblation(
      { ...base, profile: { ...base.profile, x: 1n } } as never, "max-steps", 5).ok).toBe(false);
    const evil = { ...base };
    Object.defineProperty(evil, "armId", { get() { throw new Error("boom"); } });
    expect(planAblation(evil as never, "max-steps", 5).ok).toBe(false);
  });
  test("sane base still plans; plan.base is a snapshot, mutation-safe", () => {
    const r = planAblation(base, "max-steps", 48);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.base).toEqual(base);
      expect(r.variant.maxSteps).toBe(48);
      r.base.tools.push("task");
      expect(base.tools).not.toContain("task");
    }
  });
});

describe("ablation entry bounds: validate/resolved/parse/set", () => {
  test("validateAblation junk configs -> violations, never throw", () => {
    for (const j of junk) {
      const v = validateAblation(j as never, base, "max-steps");
      expect(v.ok).toBe(false);
      expect(v.violations.length).toBeGreaterThan(0);
    }
    expect(validateAblation(base, { ...base, profile: null } as never, "max-steps").ok).toBe(false);
    expect(validateAblation(base, base, Symbol("x") as never).ok).toBe(false);
  });
  test("resolvedConfigForRunConfig junk -> generic snapshot, never throw", () => {
    for (const j of junk) {
      const c = resolvedConfigForRunConfig(j as never, "m");
      expect(c.routing.endpointClass).toBe("recorded");
    }
    const sane = resolvedConfigForRunConfig(base, "m");
    expect(sane.limits.maxSteps).toBe(24);
  });
  test("opts/servedModel junk degrade to defaults", () => {
    expect(planAblation(base, "max-steps", 5, null as never).ok).toBe(true);
    expect(planAblation(base, "max-steps", 5,
      { servedModel: { toString() { throw new Error("evil"); } } } as never).ok).toBe(true);
    expect(planAblation(base, "max-steps", 5,
      { servedModel: "x".repeat(100_000) } as never).ok).toBe(true);
  });
  test("hostile variable echoes are bounded and getter-safe", () => {
    const evil = { toString() { throw new Error("evil"); } };
    expect(planAblation(base, evil as never, 5).ok).toBe(false);
    expect(planAblation(base, [evil, "prompt"] as never, 5).ok).toBe(false);
    const change = { get variable() { throw new Error("boom"); }, value: 1 };
    expect(planAblationSet(base, [change] as never).ok).toBe(false);
    expect(planAblationSet(base, "nope" as never).ok).toBe(false);
  });
  test("parseAblationValue: unknown variable / oversize raw -> null", () => {
    expect(parseAblationValue("nope" as never, "x")).toBeNull();
    expect(parseAblationValue("prompt", "x".repeat(100_000))).toBeNull();
    expect(parseAblationValue("max-steps", "48")).toBe(48);
    expect(parseAblationValue("prompt", "hello")).toBe("hello");
  });
  test("profileRunConfig sanitizes instruction; planner still gates profile", () => {
    const c = profileRunConfig(base.profile, null as never);
    expect(c.systemInstruction).toBe("");
    expect(profileRunConfig(base.profile, "x".repeat(100_000)).systemInstruction.length)
      .toBeLessThanOrEqual(20_000);
    expect(planAblation(profileRunConfig(null as never, "hi"), "max-steps", 5).ok).toBe(false);
  });
});
