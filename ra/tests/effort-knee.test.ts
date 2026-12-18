// tests/effort-knee.test.ts — ROADMAP 628 effort-aware routing +
// $/task table (2026-12-13 meta-watch).
//
// Pins: per-profile knees only where sweep evidence exists; vendor
// knees labelled vendor and never move routing; recorded/live knees
// cap volume-role defaults only (leverage floor, user --effort and
// org ceiling all outrank the knee); $/task table + run-record /
// resolved-config / Board Band carry the figures with their tier;
// recorded-lane proof: knee routing cuts $/task vs max with zero
// pass@1 regression on the fixture set (recorded, not live).

import { describe, expect, test } from "bun:test";
import { compareKneeRouting, effortKneeTable, kneeLabel, type KneeRoutingFixture } from "../src/effort-knee.ts";
import { listHarnessProfiles, validateProfile, type HarnessProfile } from "../src/harness/matrix.ts";
import { effortFor } from "../src/harness/wiring.ts";
import { buildResolvedConfig } from "../src/harness/resolved-config.ts";
import { buildBand } from "../src/server/web.ts";

function baseProfile(patch: Partial<HarnessProfile> = {}): HarnessProfile {
  const astra = listHarnessProfiles().find((p) => p.id === "gpt-6.3-astra")!;
  return { ...astra, ...patch };
}
const recordedKnee = {
  level: "medium" as const,
  evidence: "recorded" as const,
  source: "recorded fixture sweep (test)",
  points: [
    { level: "medium" as const, passRate: 0.8, usdPerTask: 1.0 },
    { level: "max" as const, passRate: 0.8, usdPerTask: 4.0 },
  ],
};

describe("effort knee routing (effortFor)", () => {
  test("absent knee = byte-identical decision, no knee field", () => {
    const p = baseProfile({ effortKnee: undefined, reasoning: "max" });
    const d = effortFor(p, "builder");
    expect(d.level).toBe("max");
    expect(d.label).toBe("max (volume; profile max)");
    expect(d.knee).toBeUndefined();
  });

  test("vendor knee (Astra) is carried + labelled, routing unchanged", () => {
    const astra = baseProfile();
    expect(astra.effortKnee?.evidence).toBe("vendor");
    const d = effortFor(astra, "builder");
    expect(d.level).toBe("high"); // profile floor, NOT knee medium
    expect(d.knee).toEqual({ level: "medium", evidence: "vendor", applied: false, usdPerTaskAtKnee: 1.31 });
    expect(d.label).toBe("high (volume; profile high)");
  });

  test("recorded knee caps volume default at the knee, named in label", () => {
    const p = baseProfile({ reasoning: "max", effortKnee: recordedKnee });
    const d = effortFor(p, "builder");
    expect(d.level).toBe("medium");
    expect(d.knee?.applied).toBe(true);
    expect(d.knee?.usdPerTaskAtKnee).toBe(1.0);
    expect(d.knee?.usdPerTaskAtRequested).toBe(4.0);
    expect(d.label).toContain("capped at effort knee medium (recorded evidence:");
    expect(d.label).toContain("requested max");
  });

  test("live knee caps; knee above requested never raises effort", () => {
    const live = baseProfile({ reasoning: "high", effortKnee: { ...recordedKnee, evidence: "live" } });
    expect(effortFor(live, "builder").level).toBe("medium");
    const low = baseProfile({ reasoning: "low", effortKnee: recordedKnee });
    const d = effortFor(low, "scout");
    expect(d.level).toBe("medium"); // cloud volume floor, not the knee
    expect(d.knee?.applied).toBe(false);
  });

  test("leverage roles keep the high floor — knee never lowers review-class lanes", () => {
    const p = baseProfile({ reasoning: "max", effortKnee: recordedKnee });
    for (const role of ["planner", "critic", "architect", "synthesis"]) {
      const d = effortFor(p, role);
      expect(d.level).toBe("max");
      expect(d.knee?.applied).toBe(false);
    }
  });

  test("explicit user --effort is honoured untouched by the knee", () => {
    const p = baseProfile({ reasoning: "max", effortKnee: recordedKnee });
    expect(effortFor(p, "builder", "high").level).toBe("high");
    expect(effortFor(p, "builder", "high").knee?.applied).toBe(false);
    expect(effortFor(p, "builder", "low").level).toBe("low");
    // standard = profile default, knee applies
    expect(effortFor(p, "builder", "standard").level).toBe("medium");
  });

  test("org ceiling still caps everything, knee included; both named", () => {
    const p = baseProfile({ reasoning: "max", effortKnee: recordedKnee });
    const d = effortFor(p, "builder", undefined, "low");
    expect(d.level).toBe("low");
    expect(d.clampedByCeiling).toBe(true);
    expect(d.knee?.applied).toBe(true);
    expect(d.label).toContain("effort knee medium");
    expect(d.label).toContain("clamped by intelligence.effort_ceiling=low, requested medium");
    // ceiling above knee: knee decision stands, no clamp
    const under = effortFor(p, "builder", undefined, "high");
    expect(under.level).toBe("medium");
    expect(under.clampedByCeiling).toBe(false);
    expect(under.ceiling).toBe("high");
  });

  test("only Astra carries a knee in the shipped matrix (no invented knees)", () => {
    const withKnee = listHarnessProfiles().filter((p) => p.effortKnee);
    expect(withKnee.map((p) => p.id)).toEqual(["gpt-6.3-astra"]);
    for (const p of listHarnessProfiles()) expect(validateProfile(p)).toEqual([]);
  });
});

describe("validateProfile knee rules (hostile)", () => {
  const bad = (effortKnee: unknown) =>
    validateProfile(baseProfile({ effortKnee: effortKnee as HarnessProfile["effortKnee"] }));
  test("unknown level / evidence / empty source refused by name", () => {
    expect(bad({ level: "turbo", evidence: "vendor", source: "x" }).join()).toContain("effortKnee.level");
    expect(bad({ level: "low", evidence: "vibes", source: "x" }).join()).toContain("effortKnee.evidence");
    expect(bad({ level: "low", evidence: "vendor", source: "  " }).join()).toContain("effortKnee.source");
    expect(bad("medium").join()).toContain("effortKnee must be an object");
  });
  test("NaN/negative/huge costs, bad rates, duplicates, knee-not-in-points refused", () => {
    const pts = (points: unknown) => bad({ level: "medium", evidence: "recorded", source: "s", points });
    expect(pts([{ level: "medium", usdPerTask: Number.NaN }]).join()).toContain("usdPerTask");
    expect(pts([{ level: "medium", usdPerTask: -1 }]).join()).toContain("usdPerTask");
    expect(pts([{ level: "medium", usdPerTask: 1e12 }]).join()).toContain("usdPerTask");
    expect(pts([{ level: "medium", passRate: 1.5 }]).join()).toContain("passRate");
    expect(pts([{ level: "medium" }, { level: "medium" }]).join()).toContain("duplicates");
    expect(pts([{ level: "max" }]).join()).toContain("must be one of effortKnee.points");
    expect(pts([]).join()).toContain("1..5 rows");
  });
});

describe("$/task table", () => {
  test("Astra row: vendor label, $1.31 at knee, ~70% saving vs max point, not routing", () => {
    const t = effortKneeTable(listHarnessProfiles());
    expect(t.rejected).toEqual([]);
    expect(t.rows).toHaveLength(1);
    const row = t.rows[0]!;
    expect(row.profileId).toBe("gpt-6.3-astra");
    expect(row.evidence).toBe("vendor");
    expect(row.usdPerTaskAtKnee).toBe(1.31);
    expect(row.usdPerTaskAtTop).toBe(4.4);
    expect(row.savingVsTopFrac!).toBeCloseTo(0.702, 2);
    expect(row.routingActive).toBe(false);
    expect(kneeLabel(row)).toBe("$1.31/task at knee medium (vendor, not routing — awaiting RA bench)");
    expect(row.points.map((p) => p.level)).toEqual(["low", "medium", "max"]);
  });

  test("hostile rows/points dropped by name, never coerced", () => {
    const hostile = baseProfile({
      id: "hostile-1",
      effortKnee: {
        level: "medium", evidence: "recorded", source: "fixture",
        points: [
          { level: "medium", usdPerTask: Number.NaN, passRate: 2 },
          { level: "medium", usdPerTask: 1 },
          { level: "turbo" as never, usdPerTask: 1 },
          { level: "max", usdPerTask: -5 },
        ],
      },
    });
    const noSource = baseProfile({ id: "hostile-2", effortKnee: { level: "low", evidence: "live", source: "" } });
    const t = effortKneeTable([hostile, noSource]);
    expect(t.rows.map((r) => r.profileId)).toEqual(["hostile-1"]);
    expect(t.rows[0]!.usdPerTaskAtKnee).toBeNull();
    expect(t.rows[0]!.savingVsTopFrac).toBeNull();
    expect(t.rejected.join("\n")).toContain("usdPerTask invalid");
    expect(t.rejected.join("\n")).toContain("duplicate knee point medium");
    expect(t.rejected.join("\n")).toContain("unknown level");
    expect(t.rejected.join("\n")).toContain("hostile-2");
  });
});

describe("recorded-lane proof (compareKneeRouting)", () => {
  // Recorded fixture set: 20 tasks, max and knee pass the same 16,
  // knee arm at the vendor-sweep-shaped $1.31 vs $4.40 (fixture
  // arithmetic, labelled recorded — not live quality).
  const fixtures: KneeRoutingFixture[] = Array.from({ length: 20 }, (_, i) => ({
    taskId: `fixture-${i}`,
    maxEffort: { pass: i < 16, usd: 4.4 },
    kneeEffort: { pass: i < 16, usd: 1.31 },
  }));
  test("knee routing cuts $/task vs max with zero pass@1 regression (recorded)", () => {
    const c = compareKneeRouting(fixtures);
    expect(c.evidence).toBe("recorded");
    expect(c.tasks).toBe(20);
    expect(c.maxPassAt1).toBe(0.8);
    expect(c.kneePassAt1).toBe(0.8);
    expect(c.regressions).toBe(0);
    expect(c.maxUsdPerTask).toBeCloseTo(4.4, 6);
    expect(c.kneeUsdPerTask).toBeCloseTo(1.31, 6);
    expect(c.savingFrac!).toBeCloseTo(0.702, 2);
    expect(c.rejected).toEqual([]);
  });
  test("regressions/gains counted; hostile rows rejected by name", () => {
    const c = compareKneeRouting([
      { taskId: "a", maxEffort: { pass: true, usd: 4 }, kneeEffort: { pass: false, usd: 1 } },
      { taskId: "b", maxEffort: { pass: false, usd: 4 }, kneeEffort: { pass: true, usd: 1 } },
      { taskId: "a", maxEffort: { pass: true, usd: 4 }, kneeEffort: { pass: true, usd: 1 } },
      { taskId: "c", maxEffort: { pass: true, usd: Number.NaN }, kneeEffort: { pass: true, usd: 1 } },
      { taskId: "d", maxEffort: { pass: "yes" as never, usd: 4 }, kneeEffort: { pass: true, usd: -1 } },
      { taskId: "", maxEffort: { pass: true, usd: 4 }, kneeEffort: { pass: true, usd: 1 } },
    ]);
    expect(c.tasks).toBe(2);
    expect(c.regressions).toBe(1);
    expect(c.gains).toBe(1);
    expect(c.rejected).toHaveLength(4);
    expect(compareKneeRouting([]).savingFrac).toBeNull();
  });
});

describe("records + Board carry $/task with its tier", () => {
  test("resolved-config reasoning.knee present for Astra, absent without knee", () => {
    const rc = buildResolvedConfig({ servedModel: "gpt-6.3-astra", profile: baseProfile(), role: "builder" });
    expect(rc.reasoning.knee).toEqual({ level: "medium", evidence: "vendor", applied: false, usdPerTaskAtKnee: 1.31 });
    const plain = buildResolvedConfig({ servedModel: "x", profile: baseProfile({ effortKnee: undefined }), role: "builder" });
    expect(plain.reasoning.knee).toBeUndefined();
  });

  test("Board Band carries the $/task table; active effort names knee + tier", () => {
    const band = buildBand([]);
    expect(band.effortKnees.map((r) => r.profileId)).toEqual(["gpt-6.3-astra"]);
    expect(band.effortKnees[0]!.evidence).toBe("vendor");
    const node = [{
      id: "n1", task: "t", role: "builder", model: "gpt-6.3-astra", status: "running",
      startedAt: Date.now(), tokensIn: 0, tokensOut: 0, costUsd: 0, children: [],
    } as never];
    // P10.1 generic-default: unproven profile is not selected, so no
    // knee claim rides the active effort by default.
    expect(buildBand(node).activeEffort).not.toContain("knee");
    process.env.RA_HARNESS_EXPERIMENTAL = "1";
    try {
      expect(buildBand(node).activeEffort).toContain("$1.31/task at knee medium (vendor, not routing — awaiting RA bench)");
    } finally {
      delete process.env.RA_HARNESS_EXPERIMENTAL;
    }
  });
});
