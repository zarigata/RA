// W1-m bench/validity.ts entry bounds (loop 1716Z): hostile shapes
// raw-threw (null leg/row, throwing getters, perTask null, throwing
// toString) or masked a degraded leg as valid promotion evidence
// (NaN/negative/fractional infra counts, Infinity or inflated
// totalRows diluting infra share, NaN/over-claimed cleanTasks).
// Negative control: pre-fix probe returned valid:true for
// providerErrors NaN/-100, totalRows Infinity with 9999 infra rows,
// cleanTasks 999/NaN over 5 tasks, and threw on null/getters.
// Valid legs/rows pinned byte-identical. Synthetic fixtures only.
import { describe, expect, test } from "bun:test";
import {
  judgeLeg, judgeRow, rowPassCounts,
  VALIDITY_LEG_ROWS_MAX, VALIDITY_PER_TASK_SCAN_MAX,
  VALIDITY_LABEL_MAX_CHARS, VALIDITY_ROW_WALL_MS_MAX,
} from "../src/bench/validity.ts";

const good = {
  live: true, passAt1: 0.5, cleanPassAt1: 0.5, medianTokens: 1000,
  totalRows: 10, tasks: 5, runsPerTask: 2, cleanTasks: 5,
  providerErrors: 0, checkUnavailable: 0,
};
const goodRow = {
  pass: true, live: true, tokensIn: 100, tokensOut: 50,
  wallMs: 1000, costUsd: 0.01, verifierStatus: "pass", timeoutMs: 60_000,
};

describe("judgeLeg entry bounds", () => {
  test("valid leg byte-unchanged; fractional median still valid", () => {
    expect(judgeLeg(good)).toEqual({ valid: true, reasons: [], infraShare: 0 });
    expect(judgeLeg({ ...good, medianTokens: 1000.5 }).valid).toBe(true);
    expect(judgeLeg({ ...good, providerErrors: 2, cleanTasks: 5 }).infraShare).toBe(0.2);
  });
  test("null/junk leg judges invalid, never throws", () => {
    for (const bad of [null, undefined, 42, "leg", true]) {
      const v = judgeLeg(bad as never);
      expect(v.valid).toBe(false);
      expect(v.infraShare).toBeNull();
    }
  });
  test("throwing getters judge invalid, never throw", () => {
    const evil = { ...good, get providerErrors() { throw new Error("boom"); } };
    expect(judgeLeg(evil as never).valid).toBe(false);
    const evilLive = { get live() { throw new Error("boom"); } };
    expect(judgeLeg(evilLive as never).valid).toBe(false);
  });
  test("impossible infra counts cannot mask a degraded leg", () => {
    for (const bad of [Number.NaN, -100, 0.5, "9", Infinity, VALIDITY_LEG_ROWS_MAX + 1]) {
      const v = judgeLeg({ ...good, providerErrors: bad } as never);
      expect(v.valid).toBe(false);
      expect(v.infraShare).toBeNull();
    }
    expect(judgeLeg({ ...good, checkUnavailable: Number.NaN } as never).valid).toBe(false);
  });
  test("Infinity/fractional/inflated totalRows cannot dilute infra share", () => {
    expect(judgeLeg({ ...good, totalRows: Infinity, providerErrors: 9999 } as never).valid).toBe(false);
    expect(judgeLeg({ ...good, totalRows: 10.5 } as never).valid).toBe(false);
    // inflated denominator: 100 infra over a claimed 1000 rows, real leg is 5x2
    const v = judgeLeg({ ...good, totalRows: 1000, providerErrors: 100 });
    expect(v.valid).toBe(false);
    expect(v.reasons.join(" ")).toContain("does not equal tasks×runsPerTask");
  });
  test("impossible tasks/cleanTasks cannot prove coverage", () => {
    expect(judgeLeg({ ...good, cleanTasks: 999 }).valid).toBe(false);
    expect(judgeLeg({ ...good, cleanTasks: Number.NaN } as never).valid).toBe(false);
    expect(judgeLeg({ ...good, tasks: Number.NaN, providerErrors: 2 } as never).valid).toBe(false);
    expect(judgeLeg({ ...good, tasks: 0 } as never).valid).toBe(false);
    expect(judgeLeg({ ...good, runsPerTask: 0 } as never).valid).toBe(false);
  });
  test("perTask junk: null/array/throwing/oversized/many-malformed bounded", () => {
    expect(judgeLeg({ ...good, perTask: null } as never).valid).toBe(false);
    expect(judgeLeg({ ...good, perTask: [] } as never).valid).toBe(false);
    const throwing = { a: { get n() { throw new Error("boom"); }, c: 1 } };
    expect(judgeLeg({ ...good, perTask: throwing } as never).valid).toBe(false);
    const many = Object.fromEntries(
      Array.from({ length: 5000 }, (_, i) => [`t${i}`, { n: 0, c: 0 }]),
    );
    const v = judgeLeg({ ...good, tasks: undefined, runsPerTask: undefined, perTask: many } as never);
    expect(v.valid).toBe(false);
    expect(v.reasons.length).toBeLessThanOrEqual(10);
    const huge = Object.fromEntries(
      Array.from({ length: VALIDITY_PER_TASK_SCAN_MAX + 1 }, (_, i) => [`t${i}`, { n: 1, c: 1 }]),
    );
    const hv = judgeLeg({ ...good, perTask: huge } as never);
    expect(hv.valid).toBe(false);
    expect(hv.reasons.join(" ")).toContain("scan cap");
  });
  test("label/reason text bounded, control-stripped, never coerced", () => {
    const v = judgeLeg({ ...good, live: false }, "\x1b[31m" + "x".repeat(100_000));
    expect(v.reasons[0]).not.toContain("\x1b");
    expect(v.reasons[0]!.length).toBeLessThanOrEqual(VALIDITY_LABEL_MAX_CHARS + 60);
    expect(judgeLeg({ ...good, live: false }, 42 as never).reasons[0]).toContain("leg is non-live");
    const evilRate = { toString() { throw new Error("boom"); } };
    expect(judgeLeg({ ...good, passAt1: evilRate } as never).valid).toBe(false);
  });
});

describe("judgeRow entry bounds", () => {
  test("valid row byte-unchanged", () => {
    expect(judgeRow(goodRow)).toEqual({ valid: true, usageKnown: true, reasons: [] });
    expect(rowPassCounts(goodRow)).toBe(true);
    expect(judgeRow({ tokensIn: 10, tokensOut: 10 })).toEqual({ valid: true, usageKnown: true, reasons: [] });
  });
  test("null/junk/throwing row never throws, never counts as pass", () => {
    for (const bad of [null, undefined, 42, "row"]) {
      expect(judgeRow(bad as never).valid).toBe(false);
      expect(rowPassCounts(bad as never)).toBe(false);
    }
    const evil = { ...goodRow, get tokensIn() { throw new Error("boom"); } };
    // unreadable usage is marked unknown; outcome retained per the
    // impossible-usage law (same as NaN/huge tokens), never a throw
    expect(judgeRow(evil as never).usageKnown).toBe(false);
  });
  test("impossible cost marks usage unknown, outcome retained, zero-token still caught", () => {
    for (const bad of [Number.NaN, -1, Infinity]) {
      const v = judgeRow({ ...goodRow, costUsd: bad });
      expect(v.usageKnown).toBe(false);
      expect(v.valid).toBe(true);
    }
    const zero = judgeRow({ ...goodRow, tokensIn: 0, tokensOut: 0, costUsd: Number.NaN });
    expect(zero.valid).toBe(false);
    expect(zero.reasons.join(" ")).toContain("zero tokens");
  });
  test("fractional tokens unknown; huge wall/timeout impossible", () => {
    expect(judgeRow({ ...goodRow, tokensIn: 0.5 }).usageKnown).toBe(false);
    expect(judgeRow({ ...goodRow, wallMs: 1e308 }).valid).toBe(false);
    expect(judgeRow({ ...goodRow, wallMs: VALIDITY_ROW_WALL_MS_MAX }).valid).toBe(true);
    expect(judgeRow({ ...goodRow, timeoutMs: Infinity }).valid).toBe(false);
  });
  test("non-boolean pass/live and coerced failure class bounded", () => {
    expect(judgeRow({ ...goodRow, pass: "true" } as never).valid).toBe(false);
    expect(rowPassCounts({ ...goodRow, pass: "true" } as never)).toBe(false);
    expect(judgeRow({ ...goodRow, live: "yes" } as never).valid).toBe(false);
    const evil = { toString: () => "\x1b[31m" + "y".repeat(5000) };
    const v = judgeRow({ ...goodRow, failureClass: evil } as never);
    expect(v.valid).toBe(false);
    expect(v.reasons.join(" ")).not.toContain("\x1b");
    expect(v.reasons.every((r) => r.length < 200)).toBe(true);
  });
});
