// tests/harness-runtime-features-bounds.test.ts — W1-m delegate
// beyond identity.ts (runtime-features.ts entry, 2026-12-25 loop
// 1616Z). Hostile probe found: null env / null assess input /
// non-array verifiedFeatures / throwing getters threw raw; the
// verified-features env value split unbounded (megabytes of tokens
// allocated before the 32-token slice, a valid slug past the junk
// silently dropped); a huge verifiedFeatures array built an
// unbounded Set; stamped warning reasons and pre-existing stamped
// entries flowed unbounded with terminal escapes into the run
// record/render; four junk requirement rows masked a valid fifth
// (warning suppressed — fail-open). Pins: hostile shapes resolve
// empty/ok/null, every scan bounded, junk rows never mask valid
// ones, valid paths byte-unchanged.

import { describe, expect, test } from "bun:test";
import {
  appendRuntimeFeatureWarning,
  assessRuntimeFeatures,
  runtimeFeatureRequirements,
  verifiedRuntimeFeatures,
} from "../src/harness/runtime-features.ts";

const ESC = "\u001b";
const ROW = { feature: "loopres-second-pass", degraded: "shallower", verify: "check log" };
const PROFILE = { id: "sabi-noema-1.5", requiredRuntimeFeatures: [ROW] };

describe("runtimeFeatureRequirements entry bounds", () => {
  test("hostile shapes resolve empty, never throw", () => {
    expect(runtimeFeatureRequirements(null)).toEqual([]);
    expect(runtimeFeatureRequirements(undefined)).toEqual([]);
    expect(runtimeFeatureRequirements("x" as never)).toEqual([]);
    expect(runtimeFeatureRequirements({ requiredRuntimeFeatures: "x" as never })).toEqual([]);
    expect(runtimeFeatureRequirements({
      get requiredRuntimeFeatures(): never { throw new Error("boom"); },
    })).toEqual([]);
    expect(runtimeFeatureRequirements({
      requiredRuntimeFeatures: [{ get feature(): never { throw new Error("boom"); } } as never],
    })).toEqual([]);
  });

  test("junk rows never mask a valid row behind them", () => {
    const junk = { feature: "BAD!", degraded: "d", verify: "v" };
    const rows = runtimeFeatureRequirements({
      requiredRuntimeFeatures: [junk, junk, junk, junk, ROW],
    });
    expect(rows).toEqual([ROW]);
  });

  test("scan and output stay bounded on huge row lists", () => {
    const many = Array.from({ length: 100_000 }, (_, i) => ({
      feature: `feat-${i}`, degraded: "d", verify: "v",
    }));
    const rows = runtimeFeatureRequirements({ requiredRuntimeFeatures: many });
    expect(rows.length).toBe(4);
    expect(rows[0]?.feature).toBe("feat-0");
  });

  test("valid rows byte-unchanged, dupes dropped", () => {
    expect(runtimeFeatureRequirements(PROFILE)).toEqual([ROW]);
    expect(runtimeFeatureRequirements({
      requiredRuntimeFeatures: [ROW, ROW],
    })).toEqual([ROW]);
  });
});

describe("verifiedRuntimeFeatures entry bounds", () => {
  test("hostile env resolves empty, never throws", () => {
    expect(verifiedRuntimeFeatures(null as never)).toEqual([]);
    expect(verifiedRuntimeFeatures(42 as never)).toEqual([]);
    expect(verifiedRuntimeFeatures({
      get RA_VERIFIED_RUNTIME_FEATURES(): never { throw new Error("boom"); },
    })).toEqual([]);
    expect(verifiedRuntimeFeatures({ RA_VERIFIED_RUNTIME_FEATURES: 42 as never })).toEqual([]);
  });

  test("huge env value is bounded before tokenising", () => {
    const raw = `${"!! ".repeat(2_000_000)}loopres-second-pass`;
    // Bounded scan: junk past the cap is never tokenised, and the
    // slug buried megabytes deep does not verify (silence/junk is
    // never verification).
    expect(verifiedRuntimeFeatures({ RA_VERIFIED_RUNTIME_FEATURES: raw })).toEqual([]);
  });

  test("valid parse unchanged", () => {
    expect(verifiedRuntimeFeatures({
      RA_VERIFIED_RUNTIME_FEATURES: " LoopRes-Second-Pass, other-feat loopres-second-pass ",
    })).toEqual(["loopres-second-pass", "other-feat"]);
  });
});

describe("assessRuntimeFeatures entry bounds", () => {
  test("hostile input resolves ok, never throws", () => {
    expect(assessRuntimeFeatures(null as never)).toEqual({ verdict: "ok", warnings: [], verified: [] });
    expect(assessRuntimeFeatures(42 as never).verdict).toBe("ok");
    const a = assessRuntimeFeatures({
      profile: PROFILE, model: "m", lane: "local",
      verifiedFeatures: "loopres-second-pass" as never,
    });
    expect(a.verdict).toBe("warn-unverified");
    expect(a.warnings.length).toBe(1);
  });

  test("huge verifiedFeatures list is bounded, valid slug still verifies", () => {
    const junk = Array.from({ length: 100_000 }, () => "junk-slug");
    const a = assessRuntimeFeatures({
      profile: PROFILE, model: "m", lane: "local",
      verifiedFeatures: ["loopres-second-pass", ...junk],
    });
    expect(a).toEqual({ verdict: "ok", warnings: [], verified: ["loopres-second-pass"] });
  });

  test("valid warning reason byte-unchanged", () => {
    const a = assessRuntimeFeatures({ profile: PROFILE, model: "noema-1.5", lane: "local" });
    expect(a.warnings[0]?.reason).toBe(
      'local degraded-load warning: noema-1.5 (profile sabi-noema-1.5) requires runtime feature ' +
      '"loopres-second-pass" that RA cannot verify on this local runtime — shallower. ' +
      "Verify: check log Bench numbers from this serve may under-rate the model until verified.",
    );
  });
});

describe("appendRuntimeFeatureWarning entry bounds", () => {
  test("huge / escape-carrying reasons are cleaned and capped", () => {
    const out = appendRuntimeFeatureWarning([], `warn${ESC}[31mRED ${"x".repeat(100_000)}`);
    expect(out?.length).toBe(1);
    expect(out?.[0]).not.toContain(ESC);
    expect(out?.[0]?.length).toBeLessThanOrEqual(2048);
  });

  test("pre-existing stamped entries are cleaned, capped, scan-bounded", () => {
    const existing = [`old${ESC}[31m${"y".repeat(100_000)}`, ...Array(100_000).fill("filler")];
    const out = appendRuntimeFeatureWarning(existing, "warn new");
    expect(out).not.toBeNull();
    for (const entry of out ?? []) {
      expect(entry).not.toContain(ESC);
      expect(entry.length).toBeLessThanOrEqual(2048);
    }
    expect(out?.length).toBeLessThanOrEqual(16);
  });

  test("valid append/dedupe byte-unchanged", () => {
    const reason = assessRuntimeFeatures({ profile: PROFILE, model: "m", lane: "local" })
      .warnings[0]?.reason as string;
    expect(appendRuntimeFeatureWarning(undefined, reason)).toEqual([reason]);
    expect(appendRuntimeFeatureWarning([reason], reason)).toBeNull();
    expect(appendRuntimeFeatureWarning(["warn A"], "warn B")).toEqual(["warn A", "warn B"]);
  });
});
