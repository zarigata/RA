// tests/quota-error-classification.test.ts — ROADMAP quota-error
// classification (2026-12-11 meta-watch): plan/quota provider errors
// are NOT transient — zero retries, reset time named in the error
// (run record / fallback reason) and folded into the lane ledger
// (Board Band reset surface). Unknown/transient 429s keep bounded
// backoff. Fake-gateway shapes only; no provider is called.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isTransientError, withRetry } from "../src/agent.ts";
import { providerErrorFromStatus } from "../../anubis/src/provider-error.ts";
import { isQuotaError } from "../../anubis/src/quota.ts";
import { LaneLedger, recordLaneHintFromError } from "../src/usage-lanes.ts";

const inHour = () => new Date(Date.now() + 3600_000).toISOString();
const quotaBody = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ error: { code: "insufficient_quota", message: "You exceeded your current quota, plan limit reached", ...extra } });

describe("quota vs transient classification", () => {
  test("quota 429: typed quota, not retryable, reset named in message", () => {
    const reset = inHour();
    const e = providerErrorFromStatus("chatStream", 429, quotaBody({ resets_at: reset }));
    expect(e.kind).toBe("rate-limit");
    expect(e.endpointClass).toBe("quota-exhausted");
    expect(e.quota).toBe(true);
    expect(e.retryable).toBe(false);
    expect(e.resetAt).toBe(reset);
    expect(e.message).toContain("quota exhausted");
    expect(e.message).toContain(reset);
    expect(isTransientError(e)).toBe(false);
    expect(isQuotaError(e)).toBe(true);
  });

  test("fake gateway quota response: zero retries through withRetry", async () => {
    let calls = 0;
    await expect(withRetry(async () => {
      calls++;
      throw providerErrorFromStatus("chatStream", 429, quotaBody({ resets_at: inHour() }));
    }, 3, 1)).rejects.toThrow("quota exhausted");
    expect(calls).toBe(1);
  });

  test("transient 429 (rate_limit_exceeded, reset header only) still retries within budget", async () => {
    const e = providerErrorFromStatus("chatStream", 429,
      JSON.stringify({ error: { code: "rate_limit_exceeded", message: "Rate limit reached, slow down" } }),
      undefined, { "retry-after": "0" });
    expect(e.quota).toBeFalsy();
    expect(e.retryable).toBe(true);
    expect(isTransientError(e)).toBe(true);
    let calls = 0;
    const ok = await withRetry(async () => {
      calls++;
      if (calls < 3) throw providerErrorFromStatus("chatStream", 429, "too many requests", undefined, { "retry-after": "0" });
      return "recovered";
    }, 2, 1);
    expect(ok).toBe("recovered");
    expect(calls).toBe(3);
  });

  test("unknown bare 429 stays transient (conservative)", () => {
    const e = providerErrorFromStatus("chatStream", 429, "");
    expect(e.quota).toBeFalsy();
    expect(e.retryable).toBe(true);
  });

  test("plan-limit wording and 402 classify quota; 402 fails over as rate-limit kind", () => {
    const plan = providerErrorFromStatus("chatStream", 429,
      JSON.stringify({ error: { type: "usage_limit_reached", message: "Usage limit reached for this plan" } }));
    expect(plan.quota).toBe(true);
    expect(plan.retryable).toBe(false);
    const paid = providerErrorFromStatus("chatStream", 402, "payment required");
    expect(paid.quota).toBe(true);
    expect(paid.kind).toBe("rate-limit");
    expect(paid.retryable).toBe(false);
    expect(isQuotaError(paid)).toBe(true);
  });

  test("quota reset folds into lane ledger (Board Band reset surface)", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-quota-lane-"));
    try {
      const ledger = new LaneLedger(join(dir, "lanes.json"));
      const reset = inHour();
      const e = providerErrorFromStatus("chatStream", 429, quotaBody({ resets_at: reset }));
      recordLaneHintFromError(e, "some-cloud-model", ledger);
      const hit = Object.values(ledger.states()).find((s) => s.resetSource === "provider");
      expect(hit).toBeDefined();
      expect(Math.abs(Date.parse(hit!.resetAt) - Date.parse(reset))).toBeLessThan(2000);
      expect(hit!.capped).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("hostile shapes: malformed/huge/past reset ignored, quota still named, no throw", () => {
    for (const bad of ["not-a-date", "99999999999999999999", -5, null, { x: 1 }, "2020-01-01T00:00:00Z"]) {
      const e = providerErrorFromStatus("chatStream", 429, quotaBody({ resets_at: bad }));
      expect(e.quota).toBe(true);
      expect(e.retryable).toBe(false);
      expect(e.resetAt).toBeUndefined();
      expect(e.message).toContain("quota exhausted");
    }
    const huge = quotaBody({ resets_at: inHour() }) + "x".repeat(2_000_000);
    const e = providerErrorFromStatus("chatStream", 429, huge);
    expect(e.quota).toBe(true);
    expect(e.message.length).toBeLessThan(600);
    // Quota wording on a non-429/402 is not quota (typed status wins).
    const bad400 = providerErrorFromStatus("chatStream", 400, quotaBody({ resets_at: inHour() }));
    expect(bad400.quota).toBeFalsy();
    expect(bad400.kind).toBe("bad-request");
    const auth = providerErrorFromStatus("chatStream", 401, quotaBody());
    expect(auth.quota).toBeFalsy();
    expect(isQuotaError(auth)).toBe(false);
  });

  test("body retry_after seconds and resets-in duration name a reset", () => {
    const a = providerErrorFromStatus("chatStream", 429, quotaBody({ retry_after_seconds: 7200 }));
    expect(a.retryAfterMs).toBe(7200_000);
    expect(a.resetAt).toBeDefined();
    const b = providerErrorFromStatus("chatStream", 429,
      JSON.stringify({ error: { message: "Plan limit reached. Your quota resets in 2h 30m." } }));
    expect(b.quota).toBe(true);
    expect(b.retryAfterMs).toBe(2.5 * 3600_000);
    expect(b.message).toContain(b.resetAt!);
  });
});
