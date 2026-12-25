// tests/harness-failures-bounds.test.ts — W1-m delegate beyond
// iterate/repair (failures.ts entry, 2026-12-25 loop 1446Z).
// Hostile probe found: applyEdits("__proto__") swapped the clone's
// prototype and inherited fields (toString/constructor) passed as
// known; legExactUnexecutableRate minted rates 4.5 / -0.5 / NaN /
// "0x" from impossible counters; proposeEdits failed OPEN on junk
// repair/editFormat, minted edits from NaN temperature/budget, and
// silently dropped unknown classes; classifyFailure threw on null,
// spread a string failedChecks into chars, and called wall 0 a
// timeout against a negative/zero timeoutMs. Pins: named refusals,
// fail-closed, unmeasured-not-fake rates, valid paths unchanged.

import { describe, expect, test } from "bun:test";
import {
  applyEdits,
  classifyFailure,
  legExactUnexecutableRate,
  legUnexecutableRate,
  proposeEdits,
  repairFailureRate,
} from "../src/harness/failures.ts";
import { listHarnessProfiles, type HarnessProfile } from "../src/harness/matrix.ts";

function baseProfile(): HarnessProfile {
  const p = listHarnessProfiles()[0]!;
  return JSON.parse(JSON.stringify(p)) as HarnessProfile;
}
const junk = (v: unknown) => v as never;

describe("classifyFailure bounds", () => {
  test("junk shapes degrade to wrong-answer, never infra, never throw", () => {
    expect(classifyFailure(junk(null))).toBe("wrong-answer");
    expect(classifyFailure(junk("timeout"))).toBe("wrong-answer");
    expect(classifyFailure({ failedChecks: junk("edit") })).toBe("wrong-answer");
    expect(classifyFailure({ failedChecks: junk([null, 42, {}]) })).toBe("wrong-answer");
    expect(classifyFailure({ verifyError: junk(42) })).toBe("wrong-answer");
  });
  test("negative/zero/NaN timeout never classifies timeout", () => {
    expect(classifyFailure({ wallMs: 0, timeoutMs: -5 })).toBe("wrong-answer");
    expect(classifyFailure({ wallMs: 0, timeoutMs: 0 })).toBe("wrong-answer");
    expect(classifyFailure({ wallMs: NaN, timeoutMs: 10 })).toBe("wrong-answer");
    expect(classifyFailure({ wallMs: Infinity, timeoutMs: 10 })).toBe("wrong-answer");
    expect(classifyFailure({ wallMs: 60_000, timeoutMs: 60_000 })).toBe("timeout");
  });
  test("huge haystack is capped, head signals still classify", () => {
    const big = "check unavailable: " + "x".repeat(5_000_000);
    expect(classifyFailure({ verifyError: big })).toBe("check-unavailable");
    const checks = Array.from({ length: 100_000 }, () => "output-matches");
    expect(classifyFailure({ failedChecks: checks })).toBe("wrong-answer");
  });
  test("valid signals unchanged", () => {
    expect(classifyFailure({ failureClass: "timeout", verifyError: "edit" })).toBe("timeout");
    expect(classifyFailure({ tokensIn: 0, tokensOut: 0, failedChecks: [] })).toBe("provider-error");
    expect(classifyFailure({ tokensIn: 0, tokensOut: 0, failedChecks: junk("x") })).toBe("provider-error");
  });
});

describe("proposeEdits bounds", () => {
  test("junk evidence refuses by name, never silently dropped", () => {
    const p = baseProfile();
    expect(() => proposeEdits(p, junk({ "bogus-class": 5 }), 5)).toThrow("unknown failure class");
    expect(() => proposeEdits(p, { timeout: NaN }, 1)).toThrow("refusing");
    expect(() => proposeEdits(p, { timeout: Infinity }, 1)).toThrow("refusing");
    expect(() => proposeEdits(p, junk({ timeout: "3" }), 3)).toThrow("refusing");
    expect(() => proposeEdits(p, { timeout: -1 }, 1)).toThrow("refusing");
    expect(() => proposeEdits(p, { timeout: 1 }, NaN)).toThrow("refusing");
    expect(() => proposeEdits(p, junk(null), 0)).toThrow("refusing");
  });
  test("junk profile fields refuse, never fail open or mint NaN edits", () => {
    const p = baseProfile();
    expect(() => proposeEdits({ ...p, temperature: NaN }, { "wrong-answer": 1 }, 1)).toThrow("junk ladder/numeric");
    expect(() => proposeEdits({ ...p, contextBudget: NaN }, { "context-overflow": 1 }, 1)).toThrow("junk ladder/numeric");
    expect(() => proposeEdits(junk({ ...p, editFormat: "bogus" }), { "edit-format-reject": 1 }, 1)).toThrow("junk ladder/numeric");
    const q = baseProfile();
    (q.toolCall as { repair: string }).repair = "bogus";
    expect(() => proposeEdits(q, { "tool-call-malformed": 1 }, 1)).toThrow("junk ladder/numeric");
    const circ = baseProfile() as unknown as Record<string, unknown>;
    circ.self = circ;
    expect(() => proposeEdits(junk(circ), { timeout: 1 }, 1)).toThrow("not serializable");
  });
  test("valid proposal unchanged", () => {
    const { edits } = proposeEdits(baseProfile(), { "provider-error": 3 }, 3);
    expect(edits).toEqual([]);
  });
});

describe("unexecutable-rate bounds", () => {
  test("impossible counters are unmeasured, rate never outside [0,1]", () => {
    expect(legExactUnexecutableRate([{ toolCallAttempts: NaN, toolCallFailures: 1 }]).rate).toBeNull();
    expect(legExactUnexecutableRate([{ toolCallAttempts: -10, toolCallFailures: 5 }]).rate).toBeNull();
    expect(legExactUnexecutableRate([{ toolCallAttempts: 2, toolCallFailures: 9 }]).rate).toBeNull();
    expect(legExactUnexecutableRate([{ toolCallAttempts: Infinity, toolCallFailures: 1 }]).rate).toBeNull();
    expect(legExactUnexecutableRate(junk([{ toolCallAttempts: 2, toolCallFailures: "x" }])).rate).toBeNull();
    expect(legExactUnexecutableRate([
      { toolCallAttempts: 10, toolCallFailures: 1 },
      { toolCallAttempts: NaN, toolCallFailures: 99 },
    ])).toEqual({ total: 10, failed: 1, rate: 0.1 });
  });
  test("junk entries degrade, never throw", () => {
    expect(repairFailureRate(junk([null, { attempted: true, ok: false }]))).toEqual({ total: 1, failed: 1, rate: 1 });
    expect(repairFailureRate(junk("x")).rate).toBeNull();
    expect(legUnexecutableRate(junk([null, { failureClass: "timeout" }]))).toEqual({ total: 1, failed: 0, rate: 0 });
    expect(legExactUnexecutableRate(junk(null)).rate).toBeNull();
  });
});

describe("applyEdits bounds", () => {
  const edit = (field: unknown) => junk([{ field, from: 1, to: { polluted: 1 }, cls: "timeout", rationale: "t" }]);
  test("prototype and inherited fields refused, clone unpolluted", () => {
    const p = baseProfile();
    for (const f of ["__proto__", "__proto__.polluted", "constructor", "constructor.prototype", "toString", "toolCall.__proto__", "toolCall.toString"]) {
      expect(() => applyEdits(p, edit(f))).toThrow("does not resolve");
    }
    expect(() => applyEdits(p, edit(""))).toThrow("refusing");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(p)).toBe(Object.prototype);
  });
  test("junk edits refuse by name", () => {
    const p = baseProfile();
    expect(() => applyEdits(p, junk("x"))).toThrow("refusing");
    expect(() => applyEdits(p, edit(42))).toThrow("refusing");
    expect(() => applyEdits(p, junk([null]))).toThrow("refusing");
  });
  test("valid dotted edit unchanged", () => {
    const p = baseProfile();
    const out = applyEdits(p, [{ field: "temperature", from: p.temperature, to: 0.1, cls: "wrong-answer", rationale: "t" }]);
    expect(out.temperature).toBe(0.1);
    expect(p.temperature).not.toBe(0.1);
  });
});
