// W1-m side-call-usage direct entry bounds: hostile totals/call shapes
// degrade honestly, never throw into the agent loop, never poison the
// budget ledger with NaN/Infinity. Mocked/recorded only, no model calls.
import { describe, expect, test } from "bun:test";
import { appendSideCallUsage, budgetBreachMessage, type UsageTotals } from "../src/side-call-usage.ts";
const fresh = (): UsageTotals => ({ tokensIn: 0, tokensOut: 0, costUsd: 0, estimated: false });
describe("side-call-usage entry bounds", () => {
  test("null/throwing-getter call degrades to estimated zero, no throw", () => {
    expect(appendSideCallUsage(fresh(), null as never)).toEqual({ tokensIn: 0, tokensOut: 0, costUsd: 0, estimated: true });
    const evil = Object.defineProperty({}, "model", { get() { throw new Error("boom"); } });
    expect(() => appendSideCallUsage(fresh(), evil as never)).not.toThrow();
    const t = fresh();
    appendSideCallUsage(t, { model: "m", get usage() { throw new Error("boom"); }, promptChars: 40, contentChars: 40 } as never);
    expect(t.tokensIn).toBe(10); expect(t.estimated).toBe(true);
  });
  test("junk totals are cleaned, not propagated (NaN/Infinity/negative)", () => {
    const t = { tokensIn: NaN, tokensOut: -5, costUsd: Infinity, estimated: false } as UsageTotals;
    appendSideCallUsage(t, { model: "anthropic/claude-sonnet-4-5", usage: { prompt_tokens: 1000, completion_tokens: 500 }, promptChars: 0, contentChars: 0 });
    expect(t.tokensIn).toBe(1000); expect(t.tokensOut).toBe(500);
    expect(Number.isFinite(t.costUsd)).toBe(true); expect(t.costUsd).toBeGreaterThan(0);
    expect(budgetBreachMessage(t, 0)).toContain("budget exceeded");
  });
  test("frozen sink does not throw; append still reported", () => {
    const r = appendSideCallUsage(Object.freeze(fresh()), { model: "m", usage: { prompt_tokens: 1, completion_tokens: 1 }, promptChars: 0, contentChars: 0 });
    expect(r).toMatchObject({ tokensIn: 1, tokensOut: 1 });
  });
  test("budgetBreachMessage: junk/negative cap, throwing totals, huge context bounded", () => {
    const t = { ...fresh(), costUsd: 2 };
    expect(budgetBreachMessage(t, -1)).toBeNull();
    expect(budgetBreachMessage(Object.defineProperty({}, "costUsd", { get() { throw new Error("x"); } }) as never, 1)).toBeNull();
    const msg = budgetBreachMessage({ tokensIn: NaN, tokensOut: undefined, costUsd: 1e308, estimated: false } as never, 1, "y".repeat(100000))!;
    expect(msg.length).toBeLessThan(400);
    expect(msg).not.toContain("NaN"); expect(msg).not.toContain("undefined");
    // normal message byte-identical
    expect(budgetBreachMessage({ tokensIn: 10, tokensOut: 5, costUsd: 1.5, estimated: false }, 1, "tribunal side call"))
      .toBe("budget exceeded during tribunal side call: run cost $1.5000 exceeds --max-budget-usd $1 (tokens in 10, out 5). Next: raise the cap, or narrow the task.");
  });
});
