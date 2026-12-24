// W1-m residual (2026-12-24): check-failure.ts guardCheck/
// guardCheckAsync/checkFailureMode raw-threw on junk/hostile shapes
// (null opts/env, non-string env value, hostile getters, throwing
// onAsk/record), a truthy non-true approval GRANTED (fail open),
// and huge check/detail echoed whole (200,051-char label). Now
// unreadable = stop, exact-true only, broken record sink falls
// back to stderr so a proceed is never silent.

import { describe, expect, test } from "bun:test";
import {
  CheckUnavailableError, checkFailureMode, guardCheck, guardCheckAsync,
  CHECK_FAILURE_CHECK_MAX_CHARS, CHECK_FAILURE_DETAIL_MAX_CHARS,
} from "../src/check-failure.ts";

const hostile = (key: string) => Object.defineProperty({}, key, {
  get() { throw new Error(`boom-${key}`); },
});

describe("check-failure entry bounds (W1-m)", () => {
  test("junk/hostile env is stop; exact ask/proceed still honoured", () => {
    for (const junk of [null, 42, "proceed", [], hostile("RA_CHECK_FAILURE")]) {
      expect(checkFailureMode(junk as never)).toBe("stop");
    }
    expect(checkFailureMode({ RA_CHECK_FAILURE: 42 } as never)).toBe("stop");
    expect(checkFailureMode({ RA_CHECK_FAILURE: " Proceed " })).toBe("proceed");
    expect(checkFailureMode({ RA_CHECK_FAILURE: "ask" })).toBe("ask");
    expect(checkFailureMode({})).toBe("stop");
  });

  test("junk/hostile opts stop by name, never raw-throw, never env-proceed", () => {
    for (const junk of [null, 42, "proceed", [], hostile("mode"), hostile("env"),
      { mode: "bogus", env: { RA_CHECK_FAILURE: "proceed" } },
      { env: "proceed" }, { env: null }]) {
      expect(() => guardCheck("x", "y", junk as never)).toThrow(CheckUnavailableError);
    }
    const labels: string[] = [];
    expect(guardCheck("x", "y", { env: { RA_CHECK_FAILURE: "proceed" }, record: (l) => labels.push(l) }))
      .toBe("check-failure:proceed x: y (RA_CHECK_FAILURE=proceed)");
    expect(labels).toHaveLength(1);
  });

  test("only exact-true approval grants; throwing approver stops", async () => {
    for (const junk of ["yes", 1, {}, []]) {
      expect(() => guardCheck("x", "y", { mode: "ask", onAsk: () => junk as never, record: () => {} }))
        .toThrow(CheckUnavailableError);
      await expect(guardCheckAsync("x", "y", { mode: "ask", onAskAsync: async () => junk as never, record: () => {} }))
        .rejects.toThrow(CheckUnavailableError);
    }
    expect(() => guardCheck("x", "y", { mode: "ask", onAsk: () => { throw new Error("boom"); } }))
      .toThrow(CheckUnavailableError);
    await expect(guardCheckAsync("x", "y", { mode: "ask", onAskAsync: async () => { throw new Error("boom"); } }))
      .rejects.toThrow(CheckUnavailableError);
    expect(guardCheck("x", "y", { mode: "ask", onAsk: () => true, record: () => {} }))
      .toBe("check-failure:ask-approved x: y");
    await expect(guardCheckAsync("x", "y", { mode: "ask", onAskAsync: async () => true, record: () => {} }))
      .resolves.toBe("check-failure:ask-approved x: y");
  });

  test("broken/junk record sink falls back to stderr, proceed never silent", () => {
    const errs: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => { errs.push(a.join(" ")); };
    try {
      expect(guardCheck("x", "y", { mode: "proceed", record: () => { throw new Error("boom"); } }))
        .toContain("check-failure:proceed");
      expect(guardCheck("x", "y", { mode: "proceed", record: 42 as never }))
        .toContain("check-failure:proceed");
    } finally { console.error = orig; }
    expect(errs).toHaveLength(2);
    expect(errs[0]).toContain("RA check-failure:proceed x: y");
  });

  test("huge/junk check+detail bounded with named truncation", () => {
    const label = guardCheck("x".repeat(100_000), "y".repeat(100_000), { mode: "proceed", record: () => {} });
    expect(label.length).toBeLessThan(CHECK_FAILURE_CHECK_MAX_CHARS + CHECK_FAILURE_DETAIL_MAX_CHARS + 300);
    expect(label).toContain("truncated in check-failure label");
    let err: unknown;
    try { guardCheck(null as never, 42 as never, { mode: "stop" }); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(CheckUnavailableError);
    expect((err as CheckUnavailableError).check).toBe("check");
    expect((err as CheckUnavailableError).detail).toBe("");
    const direct = new CheckUnavailableError("z".repeat(100_000), "w".repeat(100_000));
    expect(direct.message.length).toBeLessThan(CHECK_FAILURE_CHECK_MAX_CHARS + CHECK_FAILURE_DETAIL_MAX_CHARS + 400);
  });

  test("normal labels byte-identical; fields read once", () => {
    let reads = 0;
    const opts = Object.defineProperty({ record: () => {} }, "mode", {
      get() { reads++; return "proceed"; },
    });
    expect(guardCheck("rule-glob", "malformed", opts as never))
      .toBe("check-failure:proceed rule-glob: malformed (RA_CHECK_FAILURE=proceed)");
    expect(reads).toBe(1);
  });
});
