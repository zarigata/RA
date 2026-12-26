// W1-m delegate beyond display prefs (2026-12-26): legion/usage.ts
// hostile re-read bounds. Pre-fix proven live: throwing getters on
// report id / inSession / base tokensIn, a Proxy appended array, a
// throwing element getter, an evil Set registry, and a throwing
// err.usage getter all threw raw (messages could carry secrets) out
// of accounting; a 5M-char report id was retained whole in the
// run-wide dedupe registry; control-char ids were accepted.
// Fix (PROVISIONAL): guarded one-read snapshots per figure/report,
// ids capped/control-free, unreadable report/array/registry degrade
// to ignored/fresh — never throw, never double-count. Sane shapes
// unchanged (legion-usage-accounting.test.ts).

import { describe, expect, test } from "bun:test";
import {
  reconcileUsage,
  sanitiseUsage,
  usageFromError,
  USAGE_REPORT_ID_CHARS_MAX,
} from "../src/legion/usage.ts";

const boom = (msg: string) => () => {
  throw new Error(msg);
};

describe("usage hostile re-read bounds", () => {
  test("throwing getters never throw; readable figures survive", () => {
    expect(
      sanitiseUsage({ get tokensIn() { throw new Error("s1"); }, tokensOut: 7, costUsd: 0.5 }),
    ).toEqual({ tokensIn: 0, tokensOut: 7, costUsd: 0.5 });
    const u = reconcileUsage({ tokensIn: 10, tokensOut: 2 }, [
      { get id() { throw new Error("s2"); }, tokensIn: 5, tokensOut: 5 },
      { id: "ok", tokensIn: 3, tokensOut: 1 },
    ] as never);
    expect(u.tokensIn).toBe(13);
    expect(u.reportsAppended).toBe(1);
    expect(u.reportsIgnored).toBe(1);
  });

  test("unreadable inSession ignores the report (no double-count risk) and claims its id", () => {
    const seen = new Set<string>();
    const u = reconcileUsage({ tokensIn: 0, tokensOut: 0 }, [
      { id: "a", tokensIn: 5, tokensOut: 5, get inSession() { throw new Error("s3"); } },
      { id: "a", tokensIn: 5, tokensOut: 5 },
    ] as never, undefined, seen);
    expect(u.reportsAppended).toBe(0);
    expect(u.reportsIgnored).toBe(2);
    expect(u.appendedTokensIn).toBe(0);
  });

  test("oversize/control ids are ignored and never retained", () => {
    const seen = new Set<string>();
    const u = reconcileUsage({ tokensIn: 0, tokensOut: 0 }, [
      { id: "x".repeat(5_000_000), tokensIn: 5, tokensOut: 5 },
      { id: "a\u001b[31m\nb", tokensIn: 5, tokensOut: 5 },
      { id: "y".repeat(USAGE_REPORT_ID_CHARS_MAX), tokensIn: 5, tokensOut: 5 },
    ], undefined, seen);
    expect(u.reportsAppended).toBe(1);
    expect(u.reportsIgnored).toBe(2);
    expect([...seen].every((k) => k.length <= USAGE_REPORT_ID_CHARS_MAX)).toBe(true);
  });

  test("proxy appended array / throwing element degrade to ignored", () => {
    const proxy = new Proxy([], { get: boom("s4") });
    const u = reconcileUsage({ tokensIn: 1, tokensOut: 1 }, proxy as never);
    expect(u.tokensIn).toBe(1);
    expect(u.reportsAppended).toBe(0);
    const arr: unknown[] = [];
    Object.defineProperty(arr, "0", { get: boom("s5") });
    arr[1] = { id: "ok", tokensIn: 4, tokensOut: 1 };
    const v = reconcileUsage({ tokensIn: 1, tokensOut: 1 }, arr as never);
    expect(v.tokensIn).toBe(5);
    expect(v.reportsIgnored).toBe(1);
  });

  test("evil registry falls back to a fresh set, dedupe within call kept", () => {
    class Evil extends Set<string> {
      override has(): boolean { throw new Error("s6"); }
    }
    const u = reconcileUsage({ tokensIn: 0, tokensOut: 0 }, [
      { id: "a", tokensIn: 5, tokensOut: 5 },
      { id: "a", tokensIn: 5, tokensOut: 5 },
    ], undefined, new Evil());
    expect(u.reportsAppended).toBe(1);
    expect(u.reportsIgnored).toBe(1);
    expect(u.appendedTokensIn).toBe(5);
  });

  test("usageFromError guards throwing usage/appendedUsage getters", () => {
    expect(usageFromError({ get usage() { throw new Error("s7"); } }).tokensIn).toBe(0);
    const u = usageFromError({
      usage: { tokensIn: 9, tokensOut: 1 },
      get appendedUsage() { throw new Error("s8"); },
    });
    expect(u.tokensIn).toBe(9);
    expect(u.reportsAppended).toBe(0);
  });

  test("each report field is read exactly once", () => {
    let idReads = 0;
    let tokReads = 0;
    const u = reconcileUsage({ tokensIn: 0, tokensOut: 0 }, [
      {
        get id() { idReads++; return "a"; },
        get tokensIn() { tokReads++; return 5; },
        tokensOut: 2,
      },
    ] as never);
    expect(u.appendedTokensIn).toBe(5);
    expect(idReads).toBe(1);
    expect(tokReads).toBe(1);
  });

  test("sane shapes unchanged: dedupe, inSession, self, cost", () => {
    const u = reconcileUsage({ tokensIn: 100, tokensOut: 20, costUsd: 0.5 }, [
      { id: "nested", tokensIn: 30, tokensOut: 5, costUsd: 0.25 },
      { id: " nested ", tokensIn: 30, tokensOut: 5 },
      { id: "self", tokensIn: 100, tokensOut: 20 },
      { id: "in", tokensIn: 1, tokensOut: 1, inSession: true },
    ], "self");
    expect(u.tokensIn).toBe(130);
    expect(u.costUsd).toBe(0.75);
    expect(u.reportsAppended).toBe(1);
    expect(u.reportsIgnored).toBe(3);
  });
});
