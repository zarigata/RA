// tests/provider-errors.test.ts — P5.6 consumer pins: the exit-code
// contract and the retry decision read the ProviderError TYPE, never
// the message text. A 401 whose body mentions timeouts is still auth
// (exit 4, no retry); a typed 503 is retried even with a bland body.

import { describe, expect, test } from "bun:test";
import { EXIT, classifyError } from "../src/exit-codes.ts";
import { isTransientError, withRetry } from "../src/agent.ts";
import { ProviderError } from "../../anubis/src/provider-error.ts";
import { ProviderError, providerErrorFromStatus } from "../../anubis/src/provider-error.ts";

describe("classifyError × ProviderError (P5.6)", () => {
  test("every typed kind maps to EXIT.PROVIDER", () => {
    for (const status of [400, 401, 403, 404, 429, 500, 503]) {
      expect(classifyError(providerErrorFromStatus("chat", status, "x"))).toBe(EXIT.PROVIDER);
    }
    expect(classifyError(new ProviderError("unreachable", "down"))).toBe(EXIT.PROVIDER);
    expect(classifyError(new ProviderError("timeout", "slow"))).toBe(EXIT.PROVIDER);
  });

  test("typed provider error wins over misleading message patterns", () => {
    // Body would match BUDGET_PATTERNS ("exceeds budget") and timeout
    // heuristics — the type still decides: provider class.
    const e = providerErrorFromStatus("chat", 401, "exceeds budget; request timeout; usage: nope");
    expect(classifyError(e)).toBe(EXIT.PROVIDER);
  });

  test("untyped legacy provider messages still classify provider (demoted fallback)", () => {
    expect(classifyError(new Error("chat 401: unauthorized"))).toBe(EXIT.PROVIDER);
    expect(classifyError(new Error("fetch failed"))).toBe(EXIT.PROVIDER);
  });
});

describe("isTransientError × ProviderError (P5.6)", () => {
  test("retryable kinds retry; auth/bad-request never do", () => {
    expect(isTransientError(providerErrorFromStatus("chat", 429, ""))).toBe(true);
    expect(isTransientError(providerErrorFromStatus("chat", 503, ""))).toBe(true);
    expect(isTransientError(new ProviderError("unreachable", "x"))).toBe(true);
    expect(isTransientError(new ProviderError("timeout", "x"))).toBe(true);
    expect(isTransientError(providerErrorFromStatus("chat", 401, "timeout quota 503"))).toBe(false);
    expect(isTransientError(providerErrorFromStatus("chat", 400, "gateway timeout"))).toBe(false);
  });

  test("withRetry retries typed server errors and passes typed auth straight through", async () => {
    let calls = 0;
    const ok = await withRetry(async () => {
      calls++;
      if (calls === 1) throw providerErrorFromStatus("chat", 503, "down");
      return "recovered";
    }, 1, 1);
    expect(ok).toBe("recovered");
    expect(calls).toBe(2);

    let authCalls = 0;
    await expect(withRetry(async () => {
      authCalls++;
      throw providerErrorFromStatus("chat", 401, "timeout");
    }, 3, 1)).rejects.toThrow("chat 401");
    expect(authCalls).toBe(1);
  });
  test("withRetry honours the rate-limit retry-after hint (never retries sooner)", async () => {
    let calls = 0;
    const t0 = Date.now();
    const ok = await withRetry(async () => {
      calls++;
      if (calls === 1) throw new ProviderError("rate-limit", "chat 429: slow", { status: 429, retryAfterMs: 120 });
      return "ok";
    }, 1, 5);
    expect(ok).toBe("ok");
    expect(calls).toBe(2);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(110);
  });
});
