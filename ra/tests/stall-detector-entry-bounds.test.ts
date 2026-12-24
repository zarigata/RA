// W1-m stall-detector direct entry bounds: hostile thresholds /
// observations / fingerprints degrade to defaults or no-evidence,
// never throw, never stall instantly, never disable a trigger.
// No model calls.
import { describe, expect, test } from "bun:test";
import { StallTracker, toolSignatureOf } from "../src/stall-detector.ts";

describe("stall-detector entry bounds", () => {
  test("null/numeric/huge signature inputs: no throw, verb capped, normal identical", () => {
    expect(toolSignatureOf(null as never, "x")).toMatch(/^:[0-9a-f]{10}$/);
    expect(toolSignatureOf("read", 42 as never)).toMatch(/^read:[0-9a-f]{10}$/);
    expect(toolSignatureOf("v".repeat(100_000), "x").length).toBe(64 + 1 + 10);
    expect(toolSignatureOf("Read", " Foo   Bar ")).toBe("read:fbc1a9f858");
  });

  test("hostile thresholds fall back to defaults (no instant stall, no silent disable)", () => {
    const zero = new StallTracker({ maxNoProgressCycles: 0, maxReasoningWithoutEdits: 0, reasoningCharsThreshold: -5 });
    expect(zero.observe({ step: 1, mutations: 0, reasoningChars: 0 }).stalled).toBe(false);
    const nan = new StallTracker({ maxNoProgressCycles: NaN, similarityThreshold: 7 });
    let v = nan.observe({ step: 1, mutations: 0 });
    v = nan.observe({ step: 2, mutations: 0 });
    expect(v.stalled).toBe(false);
    v = nan.observe({ step: 3, mutations: 0 });
    expect(v.trigger).toBe("no-progress");
    const evil = Object.defineProperty({}, "maxNoProgressCycles", { enumerable: true, get() { throw new Error("boom"); } });
    expect(() => new StallTracker(evil as never)).not.toThrow();
    expect(() => new StallTracker(null as never)).not.toThrow();
    // Documented +Infinity stationarity opt-out preserved.
    const off = new StallTracker({ maxIdenticalSteps: Infinity, maxNoProgressCycles: 99 });
    let ov = off.observe({ step: 1, mutations: 1, toolSignature: "a" });
    for (let i = 2; i <= 12; i++) ov = off.observe({ step: i, mutations: 1, toolSignature: "a" });
    expect(ov.stalled).toBe(false);
  });

  test("null/getter/NaN observation: no throw, finite evidence, no polluted best", () => {
    const t = new StallTracker();
    expect(() => t.observe(null as never)).not.toThrow();
    const evil = Object.defineProperty({}, "mutations", { enumerable: true, get() { throw new Error("boom"); } });
    expect(() => t.observe(evil as never)).not.toThrow();
    const v = t.observe({ step: NaN, mutations: NaN, failingTests: NaN, reasoningChars: Infinity });
    expect(v.evidence.failingTestsNow).toBeNull();
    expect(v.evidence.failingTestsBest).toBeNull();
    expect(Number.isFinite(v.evidence.stepsObserved)).toBe(true);
    // String/negative failing counts are no-evidence, not a fake best.
    const t2 = new StallTracker();
    t2.observe({ step: 1, mutations: 1, failingTests: "0" as never });
    t2.observe({ step: 2, mutations: 1, failingTests: -50 });
    const v2 = t2.observe({ step: 3, mutations: 1, failingTests: 0 });
    expect(v2.stalled).toBe(false);
    expect(v2.evidence.failingTestsBest).toBe(0);
  });

  test("hostile fingerprint/signature dropped or capped; normal verdict identical", () => {
    const t = new StallTracker();
    const fp = { cls: 42, signature: 42, hash: 42 } as never;
    t.observe({ step: 1, mutations: 0, fingerprint: fp, toolSignature: "s".repeat(200_000) });
    const v = t.observe({ step: 2, mutations: 0, fingerprint: fp, toolSignature: "s".repeat(200_000) });
    expect(v.trigger).not.toBe("dead-approach");
    expect(t.fingerprints()).toHaveLength(0);
    expect(t.dominantFingerprint()).toBeNull();
    const normal = new StallTracker();
    let nv = normal.observe({ step: 1, mutations: 0 });
    nv = normal.observe({ step: 2, mutations: 0 });
    nv = normal.observe({ step: 3, mutations: 0 });
    expect(nv).toEqual({
      stalled: true,
      trigger: "no-progress",
      progress: false,
      evidence: {
        fingerprintCount: 0, noProgressCycles: 3, identicalSteps: 0,
        reasoningWithoutEdits: 0, failingTestsNow: null, failingTestsBest: null,
        stepsObserved: 3,
        detail: "3 consecutive steps with no file changes and no test improvement (threshold 3)",
      },
    });
  });
});
