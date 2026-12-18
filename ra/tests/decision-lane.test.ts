// tests/decision-lane.test.ts — ROADMAP 594 decision-model lane.
// Pins: above-threshold answers accepted; below-threshold falls back
// by name; a decision model NEVER lowers a safety/review lane at any
// probability; hostile answers/requests refused by name, never
// coerced; lane wiring can upgrade assistant→coding but never
// downgrade coding→assistant; recorded-lane fixture arithmetic
// (match/fallback/token fraction) labelled recorded, never live.

import { describe, expect, test } from "bun:test";
import {
  assessDecision, compareDecisionLane, parseDecisionAnswer,
  resolveLaneWithDecision, type DecisionRequest, type RecordedDecision,
} from "../src/decision-lane.ts";

const routing: DecisionRequest = {
  kind: "routing",
  options: [
    { id: "assistant", safetyTier: 0 },
    { id: "coding", safetyTier: 1 },
  ],
  baselineOptionId: "assistant",
};

const review: DecisionRequest = {
  kind: "review-gating",
  options: [
    { id: "skip-review", safetyTier: 0 },
    { id: "review", safetyTier: 1 },
    { id: "review+second-opinion", safetyTier: 2 },
  ],
  baselineOptionId: "review",
};

describe("assessDecision", () => {
  test("above-threshold answer accepted", () => {
    const v = assessDecision(routing, { optionId: "coding", probability: 0.9 });
    expect(v.accepted).toBe(true);
    expect(v.optionId).toBe("coding");
    expect(v.threshold).toBe(0.8);
  });

  test("at-threshold accepted, below falls back by name", () => {
    expect(assessDecision(routing, { optionId: "coding", probability: 0.8 }).accepted).toBe(true);
    const v = assessDecision(routing, { optionId: "coding", probability: 0.79 });
    expect(v.accepted).toBe(false);
    expect(v.fallback).toBe("below-threshold");
    expect(v.reason).toContain("full-model fallback");
  });

  test("per-kind thresholds: review-gating is strictest", () => {
    const v = assessDecision(review, { optionId: "review", probability: 0.9 });
    expect(v.accepted).toBe(false);
    expect(v.fallback).toBe("below-threshold");
    expect(v.threshold).toBe(0.95);
    expect(assessDecision(review, { optionId: "review", probability: 0.96 }).accepted).toBe(true);
  });

  test("HARD RULE: safety-lowering refused at any probability", () => {
    for (const p of [0.5, 0.95, 0.99, 1]) {
      const v = assessDecision(review, { optionId: "skip-review", probability: p });
      expect(v.accepted).toBe(false);
      expect(v.fallback).toBe("safety-lowering");
    }
  });

  test("raising the safety tier is allowed above threshold", () => {
    const v = assessDecision(review, { optionId: "review+second-opinion", probability: 0.97 });
    expect(v.accepted).toBe(true);
    expect(v.optionId).toBe("review+second-opinion");
  });

  test("unknown option refused by name", () => {
    const v = assessDecision(routing, { optionId: "yolo", probability: 0.99 });
    expect(v.fallback).toBe("unknown-option");
  });

  test("hostile answers refused, never coerced", () => {
    for (const bad of [
      null,
      { optionId: "coding", probability: Number.NaN },
      { optionId: "coding", probability: 1.5 },
      { optionId: "coding", probability: -0.1 },
      { optionId: "coding", probability: Infinity },
      { optionId: "", probability: 0.9 },
    ]) {
      expect(assessDecision(routing, bad as never).fallback).toBe("invalid-answer");
    }
  });

  test("malformed requests refused before any decision", () => {
    const cases: DecisionRequest[] = [
      { kind: "routing", options: [], baselineOptionId: "x" },
      { kind: "routing", options: [{ id: "a", safetyTier: 0 }, { id: "a", safetyTier: 1 }], baselineOptionId: "a" },
      { kind: "routing", options: [{ id: "a", safetyTier: 0 }], baselineOptionId: "missing" },
      { kind: "routing", options: [{ id: "a", safetyTier: Number.NaN }], baselineOptionId: "a" },
    ];
    for (const req of cases) {
      expect(assessDecision(req, { optionId: "a", probability: 1 }).fallback).toBe("invalid-request");
    }
  });

  test("threshold override clamps; hostile override keeps default", () => {
    const low = { ...routing, threshold: 0.1 };
    expect(assessDecision(low, { optionId: "coding", probability: 0.49 }).fallback).toBe("below-threshold");
    expect(assessDecision(low, { optionId: "coding", probability: 0.5 }).accepted).toBe(true);
    const hostile = { ...routing, threshold: Number.NaN };
    expect(assessDecision(hostile, { optionId: "coding", probability: 0.7 }).fallback).toBe("below-threshold");
    const over = { ...routing, threshold: 7 };
    expect(assessDecision(over, { optionId: "coding", probability: 0.99 }).fallback).toBe("below-threshold");
  });
});

describe("parseDecisionAnswer", () => {
  test("accepts object and JSON string shapes", () => {
    expect(parseDecisionAnswer({ option: "coding", probability: 0.9 }))
      .toEqual({ optionId: "coding", probability: 0.9 });
    expect(parseDecisionAnswer('{"optionId":"coding","probability":0.9}'))
      .toEqual({ optionId: "coding", probability: 0.9 });
  });

  test("hostile shapes parse to null", () => {
    for (const bad of [
      null, undefined, 42, [], "not json", "",
      { option: "coding", probability: "0.9" },
      { option: "coding", probability: 2 },
      { option: 7, probability: 0.9 },
      { probability: 0.9 },
      { option: "x".repeat(500), probability: 0.9 },
      "x".repeat(5000),
    ]) {
      expect(parseDecisionAnswer(bad)).toBeNull();
    }
  });
});

describe("resolveLaneWithDecision", () => {
  test("no answer = heuristic unchanged", () => {
    expect(resolveLaneWithDecision("fix the bug in parser.ts").lane).toBe("coding");
    expect(resolveLaneWithDecision("what is a monad?").lane).toBe("assistant");
  });

  test("decision model may upgrade assistant to coding", () => {
    const r = resolveLaneWithDecision("what is a monad?", { optionId: "coding", probability: 0.92 });
    expect(r.lane).toBe("coding");
    expect(r.verdict?.accepted).toBe(true);
  });

  test("decision model can NEVER downgrade coding to assistant", () => {
    const r = resolveLaneWithDecision("fix the bug in parser.ts", { optionId: "assistant", probability: 1 });
    expect(r.lane).toBe("coding");
    expect(r.verdict?.fallback).toBe("safety-lowering");
  });

  test("below-threshold upgrade falls back to heuristic", () => {
    const r = resolveLaneWithDecision("what is a monad?", { optionId: "coding", probability: 0.6 });
    expect(r.lane).toBe("assistant");
    expect(r.verdict?.fallback).toBe("below-threshold");
  });

  test("endpoint failure (null answer) keeps heuristic", () => {
    const r = resolveLaneWithDecision("fix the bug in parser.ts", null);
    expect(r.lane).toBe("coding");
    expect(r.verdict?.fallback).toBe("invalid-answer");
  });
});

describe("compareDecisionLane (recorded fixture arithmetic)", () => {
  // Recorded-lane fixture: supplied answers vs supplied full-model
  // choices. Proves accounting identities only — not live quality.
  const fixtures: RecordedDecision[] = [
    ...Array.from({ length: 8 }, (_, i): RecordedDecision => ({
      request: routing,
      answer: { optionId: i % 2 ? "coding" : "assistant", probability: 0.9 },
      fullModelOptionId: i % 2 ? "coding" : "assistant",
      decisionTokens: 40,
      fullModelTokens: 800,
    })),
    { // below threshold → fallback, full model still decides
      request: routing,
      answer: { optionId: "coding", probability: 0.55 },
      fullModelOptionId: "coding",
      decisionTokens: 40, fullModelTokens: 800,
    },
    { // safety-lowering attempt → refused by name
      request: review,
      answer: { optionId: "skip-review", probability: 0.99 },
      fullModelOptionId: "review",
      decisionTokens: 40, fullModelTokens: 800,
    },
    { // endpoint failure
      request: routing, answer: null,
      fullModelOptionId: "assistant",
      decisionTokens: 0, fullModelTokens: 800,
    },
  ];

  test("match, fallback and token-fraction identities hold", () => {
    const c = compareDecisionLane(fixtures);
    expect(c.total).toBe(11);
    expect(c.accepted).toBe(8);
    expect(c.matched).toBe(8); // accepted decisions match full-model router
    expect(c.fallbacks["below-threshold"]).toBe(1);
    expect(c.fallbacks["safety-lowering"]).toBe(1);
    expect(c.fallbacks["invalid-answer"]).toBe(1);
    expect(c.decisionTokens).toBe(400);
    expect(c.fullModelTokens).toBe(8800);
    expect(c.tokenFraction).toBeCloseTo(400 / 8800, 10);
    expect(c.tokenFraction).toBeLessThan(0.05); // fraction of full-model tokens
  });

  test("empty fixture set is a recorded no-op, not a crash", () => {
    const c = compareDecisionLane([]);
    expect(c.total).toBe(0);
    expect(c.tokenFraction).toBe(0);
  });

  test("hostile token numbers excluded from accounting", () => {
    const c = compareDecisionLane([{
      request: routing,
      answer: { optionId: "coding", probability: 0.9 },
      fullModelOptionId: "coding",
      decisionTokens: Number.NaN, fullModelTokens: -5,
    }]);
    expect(c.decisionTokens).toBe(0);
    expect(c.fullModelTokens).toBe(0);
    expect(c.tokenFraction).toBe(0);
  });
});
