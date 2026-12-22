// decision-cache-knee-core-bounds.test.ts — W1-m: decision-lane /
// cache-routing / effort-knee core null/hostile-shape bounds.
// Hostile shapes must never throw raw, never lower a safety lane,
// never count a truthy non-boolean as a cache boundary, never let
// prototype keys pose as reasoning levels, and never poison token
// or $ accounting. Normal behaviour pinned byte-identical.
// Recorded/local only — no model calls.

import { describe, test, expect } from "bun:test";
import {
  parseDecisionAnswer, assessDecision, resolveLaneWithDecision,
  compareDecisionLane, DECISION_THRESHOLDS,
} from "../src/decision-lane.ts";
import {
  assessModelSwitch, prefixFingerprint, prefixTokensEst,
  classifyTurn, turnEffort, compareRoutingPolicies,
} from "../src/cache-routing.ts";
import {
  isKneeLevel, effortKneeTable, compareKneeRouting, kneeLabel,
} from "../src/effort-knee.ts";

const N = null as never;
const SYM = Symbol("x") as never;
const THROWER = { toString() { throw new Error("boom"); } } as never;
const REQ = {
  kind: "routing" as const,
  options: [{ id: "assistant", safetyTier: 0 }, { id: "coding", safetyTier: 1 }],
  baselineOptionId: "coding",
};

describe("decision-lane core bounds", () => {
  test("normal verdicts unchanged", () => {
    expect(parseDecisionAnswer('{"option":"coding","probability":0.9}'))
      .toEqual({ optionId: "coding", probability: 0.9 });
    const ok = assessDecision(REQ, { optionId: "coding", probability: 0.9 });
    expect(ok.accepted).toBe(true);
    expect(ok.reason).toBe("routing decision accepted at probability 0.9 (threshold 0.8)");
    const low = assessDecision(REQ, { optionId: "assistant", probability: 0.99 });
    expect(low.fallback).toBe("safety-lowering");
    expect(resolveLaneWithDecision("fix the bug in a.ts").lane).toBe("coding");
  });

  test("hostile parse/assess never throw, refuse by name", () => {
    expect(parseDecisionAnswer({ get optionId() { throw new Error("boom"); }, probability: 0.9 })).toBeNull();
    expect(parseDecisionAnswer(SYM)).toBeNull();
    expect(assessDecision(N, null).fallback).toBe("invalid-request");
    expect(assessDecision(N, { optionId: "coding", probability: 1 }).accepted).toBe(false);
    expect(assessDecision({ ...REQ, options: N }, null).fallback).toBe("invalid-request");
    expect(assessDecision(REQ, { get optionId() { throw new Error("boom"); }, probability: 1 } as never).fallback)
      .toBe("invalid-answer");
    // Huge option lists / ids / kind echoes are bounded, not scanned/echoed raw.
    const many = Array.from({ length: 100_000 }, (_, i) => ({ id: `o${i}`, safetyTier: 1 }));
    expect(assessDecision({ kind: "routing", options: many, baselineOptionId: "o0" },
      { optionId: "o0", probability: 0.99 }).fallback).toBe("invalid-request");
    const echo = assessDecision({ kind: "x".repeat(5000) as never, options: REQ.options, baselineOptionId: "coding" },
      { optionId: "coding", probability: 0.1 });
    expect(echo.accepted).toBe(false);
    expect(echo.reason.length).toBeLessThan(300);
    expect(assessDecision(REQ, { optionId: "y".repeat(5000), probability: 0.99 }).fallback).toBe("invalid-answer");
  });

  test("thresholds cannot be poisoned via the exported table", () => {
    try { (DECISION_THRESHOLDS as Record<string, number>)["routing"] = 0; } catch { /* frozen */ }
    expect(DECISION_THRESHOLDS.routing).toBe(0.8);
    expect(assessDecision(REQ, { optionId: "coding", probability: 0.01 }).accepted).toBe(false);
    expect(assessDecision({ ...REQ, kind: "toString" as never },
      { optionId: "coding", probability: 0.01 }).threshold).toBe(0.8);
  });

  test("resolveLane/compare hostile shapes degrade, accounting saturates", () => {
    expect(resolveLaneWithDecision(N, { optionId: "coding", probability: 0.99 }).lane).toBe("coding");
    expect(resolveLaneWithDecision(SYM).lane).toBe("assistant");
    expect(compareDecisionLane(N)).toEqual({
      total: 0, accepted: 0, matched: 0,
      fallbacks: { "below-threshold": 0, "safety-lowering": 0, "unknown-option": 0, "invalid-answer": 0, "invalid-request": 0 },
      decisionTokens: 0, fullModelTokens: 0, tokenFraction: 0,
    });
    const fx = { request: REQ, answer: null, fullModelOptionId: "coding", decisionTokens: 1e308, fullModelTokens: 1e308 };
    const c = compareDecisionLane([N, fx, fx] as never);
    expect(c.total).toBe(3);
    expect(c.fallbacks["invalid-request"]).toBe(1);
    expect(Number.isFinite(c.decisionTokens)).toBe(true);
    expect(Number.isFinite(c.tokenFraction)).toBe(true);
  });
});

describe("cache-routing core bounds", () => {
  test("normal switch/effort verdicts unchanged", () => {
    expect(assessModelSwitch({ currentModel: "a", candidateModel: "a", prefixTokensEst: 100 }).boundary)
      .toBe("same-model");
    const refused = assessModelSwitch({ currentModel: "a", candidateModel: "b", prefixTokensEst: 100 });
    expect(refused.allowed).toBe(false);
    expect(refused.cacheRepayTokensEst).toBe(100);
    expect(classifyTurn({ step: 0 }).kind).toBe("planning");
    expect(classifyTurn({ step: 2, prevVerb: "todo", prevNote: "ok" }).kind).toBe("mechanical");
    expect(turnEffort({ baseLevel: "high", kind: "mechanical", why: "echo" }).level).toBe("low");
    expect(prefixTokensEst([{ content: "12345678" }])).toBe(2);
    expect(prefixFingerprint([{ role: "user", content: "hi" }])).toHaveLength(16);
  });

  test("hostile switch input never throws, truthy is not a boundary", () => {
    expect(assessModelSwitch(N).allowed).toBe(false);
    expect(assessModelSwitch({ currentModel: SYM, candidateModel: "b", prefixTokensEst: 100 }).allowed).toBe(false);
    expect(assessModelSwitch({ currentModel: "a", candidateModel: SYM, prefixTokensEst: 100 }).allowed).toBe(false);
    // "false"/1 must not wave a mid-prefix switch through as a boundary.
    for (const fake of ["false", 1, {}] as never[]) {
      const v = assessModelSwitch({ currentModel: "a", candidateModel: "b", prefixTokensEst: 100, atCacheBoundary: fake });
      expect(v.allowed).toBe(false);
      expect(v.boundary).toBe("mid-prefix");
    }
    const huge = assessModelSwitch({ currentModel: "a".repeat(5000), candidateModel: "b", prefixTokensEst: 1e308 });
    expect(huge.cacheRepayTokensEst).toBeLessThanOrEqual(100_000_000);
    expect(huge.reason.length).toBeLessThan(600);
  });

  test("fingerprint/tokens hostile shapes never throw or NaN", () => {
    expect(prefixFingerprint(N)).toBe(prefixFingerprint([]));
    expect(prefixFingerprint([N, { role: SYM, content: 42 } as never])).toHaveLength(16);
    expect(prefixFingerprint([{ role: "user", content: "hi" }]))
      .not.toBe(prefixFingerprint([{ role: "user", content: "bye" }]));
    expect(prefixTokensEst(N)).toBe(0);
    expect(prefixTokensEst([N, { content: 42 } as never, { content: "1234" }])).toBe(1);
  });

  test("classify/turnEffort hostile shapes default standard, never cap on junk", () => {
    expect(classifyTurn(N).kind).toBe("standard");
    expect(classifyTurn({ step: Number.NaN, prevVerb: "todo" }).kind).toBe("standard");
    expect(classifyTurn({ step: 1, prevVerb: 42 as never, prevNote: 42 as never }).kind).toBe("standard");
    expect(classifyTurn({ step: 1, prevVerb: "todo", prevNote: "Error: x" }).kind).toBe("standard");
    expect(turnEffort(N).capped).toBe(false);
    const bogus = turnEffort({ baseLevel: "bogus" as never, kind: "mechanical", why: "x" });
    expect(bogus.capped).toBe(false);
    expect(["none", "low", "medium", "high", "max"]).toContain(bogus.level);
    expect(turnEffort({ baseLevel: "high", kind: "standard", why: SYM }).label.length).toBeLessThan(300);
    // Truthy non-boolean must not defeat the mechanical cap either way:
    // explicit-user protection requires a real boolean true.
    expect(turnEffort({ baseLevel: "high", kind: "mechanical", why: "x", explicitUserEffort: "yes" as never }).level)
      .toBe("low");
  });

  test("compareRoutingPolicies hostile turns skipped, sums finite", () => {
    expect(compareRoutingPolicies(N).turns).toBe(0);
    const c = compareRoutingPolicies([
      N,
      { model: "a", prefixTokensEst: 1e308, passed: "yes" },
      { model: "b", prefixTokensEst: 1e308, passed: true },
    ] as never);
    expect(Number.isFinite(c.cacheRepayTokensEst.spawnGranularity)).toBe(true);
    expect(c.passed).toBe(1);
  });
});

describe("effort-knee core bounds", () => {
  test("prototype keys are not reasoning levels", () => {
    for (const k of ["toString", "__proto__", "constructor", "hasOwnProperty"]) {
      expect(isKneeLevel(k)).toBe(false);
    }
    expect(isKneeLevel("medium")).toBe(true);
    const t = effortKneeTable([{ id: "p1", effortKnee: {
      level: "toString", evidence: "recorded", source: "s",
      points: [{ level: "toString", usdPerTask: 1 }],
    } }] as never);
    expect(t.rows).toHaveLength(0);
    expect(t.rejected.length).toBeGreaterThan(0);
  });

  test("table hostile profiles rejected by name, never throw", () => {
    expect(effortKneeTable(N)).toEqual({ rows: [], rejected: ["profiles input is not a list"] });
    const t = effortKneeTable([
      N,
      { id: 42, effortKnee: { level: "low", evidence: "recorded", source: "s", points: [] } },
      { id: "ok", effortKnee: { level: "low", evidence: "vendor", source: "s".repeat(5000),
        points: [{ level: "low", usdPerTask: 1.31 }, { level: "max", usdPerTask: 4.4 }] } },
    ] as never);
    expect(t.rows).toHaveLength(1);
    expect(t.rows[0]!.profileId).toBe("ok");
    expect(t.rows[0]!.source.length).toBeLessThanOrEqual(512);
    expect(t.rows[0]!.usdPerTaskAtKnee).toBe(1.31);
    expect(t.rejected.length).toBe(2);
  });

  test("compareKneeRouting/kneeLabel hostile shapes degrade by name", () => {
    expect(compareKneeRouting(N).tasks).toBe(0);
    const c = compareKneeRouting([
      { taskId: "t1", maxEffort: { pass: true, usd: 4 }, kneeEffort: { pass: true, usd: 1 } },
      { taskId: "x".repeat(5000), maxEffort: { pass: true, usd: 4 }, kneeEffort: { pass: true, usd: 1 } },
    ] as never);
    expect(c.tasks).toBe(1);
    expect(c.rejected.join(" ").length).toBeLessThan(300);
    expect(kneeLabel(N)).toContain("not recorded");
    expect(kneeLabel({ profileId: "p", kneeLevel: SYM, evidence: SYM, source: "s", points: [],
      usdPerTaskAtKnee: "1.5", usdPerTaskAtTop: null, savingVsTopFrac: null, routingActive: "yes" } as never))
      .toContain("not recorded");
    expect(kneeLabel({ profileId: "p", kneeLevel: "medium", evidence: "vendor", source: "s", points: [],
      usdPerTaskAtKnee: 1.31, usdPerTaskAtTop: 4.4, savingVsTopFrac: 0.7, routingActive: false }))
      .toBe("$1.31/task at knee medium (vendor, not routing — awaiting RA bench)");
  });
});
