// tests/stall-stationarity.test.ts — P11.3 grok-build delta:
// consecutive identical tool steps stall even when each succeeds
// and mutates (RA's other triggers reset on mutation). Recorded/
// pure lane only; no provider calls.
import { describe, expect, test } from "bun:test";
import { DEFAULT_STALL_THRESHOLDS, StallTracker, toolSignatureOf } from "../src/stall-detector.ts";

const sig = toolSignatureOf("WRITE", "app.ts same content");

describe("stationarity guard (P11.3)", () => {
  test("identical mutating steps stall at the default bound, not before", () => {
    const t = new StallTracker();
    for (let i = 0; i < DEFAULT_STALL_THRESHOLDS.maxIdenticalSteps - 1; i++) {
      const v = t.observe({ step: i, toolSignature: sig, mutations: 1 });
      expect(v.stalled).toBe(false);
      expect(v.evidence.identicalSteps).toBe(i + 1);
    }
    const v = t.observe({ step: 99, toolSignature: sig, mutations: 1 });
    expect(v.stalled).toBe(true);
    expect(v.trigger).toBe("stationarity");
    expect(v.evidence.identicalSteps).toBe(DEFAULT_STALL_THRESHOLDS.maxIdenticalSteps);
  });

  test("a different signature or a missing signature breaks the streak", () => {
    const t = new StallTracker({ maxIdenticalSteps: 3, maxNoProgressCycles: 99 });
    t.observe({ step: 0, toolSignature: sig, mutations: 1 });
    t.observe({ step: 1, toolSignature: sig, mutations: 1 });
    const other = t.observe({ step: 2, toolSignature: toolSignatureOf("READ", "app.ts"), mutations: 0 });
    expect(other.stalled).toBe(false);
    expect(other.evidence.identicalSteps).toBe(1);
    const missing = t.observe({ step: 3, mutations: 0 });
    expect(missing.evidence.identicalSteps).toBe(0);
    // Alternating calls never accumulate.
    const t2 = new StallTracker({ maxIdenticalSteps: 3, maxNoProgressCycles: 99 });
    for (let i = 0; i < 12; i++) {
      const v = t2.observe({
        step: i,
        toolSignature: toolSignatureOf(i % 2 ? "READ" : "WRITE", "app.ts"),
        mutations: i % 2 ? 0 : 1,
      });
      expect(v.stalled).toBe(false);
    }
  });

  test("intervention resets the streak; custom bound honoured", () => {
    const t = new StallTracker({ maxIdenticalSteps: 3 });
    t.observe({ step: 0, toolSignature: sig, mutations: 1 });
    t.observe({ step: 1, toolSignature: sig, mutations: 1 });
    expect(t.observe({ step: 2, toolSignature: sig, mutations: 1 }).trigger).toBe("stationarity");
    t.noteIntervention();
    expect(t.observe({ step: 3, toolSignature: sig, mutations: 1 }).stalled).toBe(false);
    expect(t.observe({ step: 4, toolSignature: sig, mutations: 1 }).stalled).toBe(false);
    expect(t.observe({ step: 5, toolSignature: sig, mutations: 1 }).trigger).toBe("stationarity");
  });

  test("hostile bounds fall back to the default, never stall-everything", () => {
    for (const bad of [0, 1, -5, Number.NaN, Number.POSITIVE_INFINITY, 2.5, 100000]) {
      const t = new StallTracker({ maxIdenticalSteps: bad });
      // Two identical steps must not stall under any hostile bound.
      t.observe({ step: 0, toolSignature: sig, mutations: 1 });
      expect(t.observe({ step: 1, toolSignature: sig, mutations: 1 }).stalled).toBe(false);
    }
  });

  test("regression growth still outranks stationarity; huge signatures are safe", () => {
    const t = new StallTracker({ maxIdenticalSteps: 2, regressionGrowthThreshold: 2 });
    const huge = toolSignatureOf("BASH", "x".repeat(100000));
    t.observe({ step: 0, toolSignature: huge, mutations: 1, failingTests: 1 });
    const v = t.observe({ step: 1, toolSignature: huge, mutations: 1, failingTests: 5 });
    expect(v.trigger).toBe("regression-growth");
    expect(v.evidence.identicalSteps).toBe(2);
  });
});
