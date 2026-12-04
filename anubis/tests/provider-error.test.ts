// tests/provider-error.test.ts — typed provider errors (P5.6).
// The client layer classifies by status/transport kind; consumers read
// the type. Message patterns survive only as a labelled legacy fallback.

import { describe, expect, test } from "bun:test";
import {
  ProviderError,
  RA_USER_AGENT,
  classifyProviderError,
  isProviderError,
  providerAuthError,
  providerEmptyError,
  providerErrorFromStatus,
  providerKindOf,
  providerTimeoutError,
  wrapTransportError,
} from "../src/provider-error.ts";
import { isAuthError, OllamaClient, runWithFallback } from "../src/ollama.ts";
import { isQuotaError } from "../src/quota.ts";

describe("provider user-agent (Cloudflare wiring)", () => {
  test("RA_USER_AGENT is browser-shaped, not a bare library UA", () => {
    // Captain-verified 2026-12-04: the feverdream gateway sits behind
    // Cloudflare, which 403/1010s bare library user-agents.
    expect(RA_USER_AGENT).toContain("Mozilla/5.0");
    expect(RA_USER_AGENT).toContain("AppleWebKit");
    expect(RA_USER_AGENT).not.toMatch(/^(Bun|node|undici|python)/i);
  });
});

describe("ProviderError kinds", () => {
  test("status mapping: 401/403 auth, 429 rate-limit, 5xx server, other 4xx bad-request", () => {
    expect(providerErrorFromStatus("chat", 401, "bad key").kind).toBe("auth");
    expect(providerErrorFromStatus("chat", 403, "forbidden").kind).toBe("auth");
    expect(providerErrorFromStatus("chat", 429, "slow down").kind).toBe("rate-limit");
    expect(providerErrorFromStatus("chat", 500, "boom").kind).toBe("server");
    expect(providerErrorFromStatus("chat", 503, "down").kind).toBe("server");
    expect(providerErrorFromStatus("chat", 400, "bad input").kind).toBe("bad-request");
    expect(providerErrorFromStatus("chat", 404, "no model").kind).toBe("bad-request");
  });

  test("retryable: rate-limit/unreachable/timeout/server yes; auth/bad-request no", () => {
    expect(providerErrorFromStatus("chat", 429, "").retryable).toBe(true);
    expect(providerErrorFromStatus("chat", 500, "").retryable).toBe(true);
    expect(providerErrorFromStatus("chat", 401, "").retryable).toBe(false);
    expect(providerErrorFromStatus("chat", 400, "").retryable).toBe(false);
    expect(providerTimeoutError("chat", 1000, "m").retryable).toBe(true);
    expect(providerAuthError("no key").retryable).toBe(false);
    expect(providerEmptyError("empty").kind).toBe("server");
  });

  test("status and legacy message shape preserved", () => {
    const e = providerErrorFromStatus("chat", 401, "invalid key");
    expect(e.status).toBe(401);
    expect(e.message).toBe("chat 401: invalid key");
    expect(e.name).toBe("ProviderError");
    expect(isProviderError(e)).toBe(true);
    expect(providerKindOf(e)).toBe("auth");
  });

  test("type wins over misleading message text (the point of P5.6)", () => {
    // A 401 whose body talks about quota/timeouts is still auth.
    const e = providerErrorFromStatus("chat", 401, "quota timeout exceeded your billing capacity");
    expect(isAuthError(e)).toBe(true);
    expect(isQuotaError(e)).toBe(false);
    expect(classifyProviderError(e)).toBe("auth");
    // A typed 429 mentioning "unauthorized" is rate-limit, never auth.
    const q = providerErrorFromStatus("chat", 429, "unauthorized: too many requests");
    expect(isAuthError(q)).toBe(false);
    expect(isQuotaError(q)).toBe(true);
  });

  test("legacy fallback classifies untyped errors by message", () => {
    expect(classifyProviderError(new Error("HTTP 503 service unavailable"))).toBe("server");
    expect(classifyProviderError(new Error("fetch failed"))).toBe("unreachable");
    expect(classifyProviderError(new Error("request timeout"))).toBe("timeout");
    expect(classifyProviderError(new Error("something else entirely"))).toBeUndefined();
    expect(isAuthError(new Error("401 unauthorized"))).toBe(true);
    expect(isQuotaError(new Error("429 too many requests"))).toBe(true);
  });

  test("transport wrap: ECONNREFUSED → unreachable, TimeoutError → timeout, typed passes through", () => {
    const refused = Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    const wrapped = wrapTransportError(refused, "chat");
    expect(isProviderError(wrapped)).toBe(true);
    expect(providerKindOf(wrapped)).toBe("unreachable");

    const timeout = Object.assign(new Error("The operation timed out"), { name: "TimeoutError" });
    expect(providerKindOf(wrapTransportError(timeout, "chat"))).toBe("timeout");

    const typed = providerErrorFromStatus("chat", 500, "x");
    expect(wrapTransportError(typed, "chat")).toBe(typed);

    const plain = new Error("totally unrelated");
    expect(wrapTransportError(plain, "chat")).toBe(plain);
  });
});

describe("client throw sites are typed", () => {
  test("OllamaClient.fromEnv without key throws typed auth", () => {
    try {
      OllamaClient.fromEnv({});
      throw new Error("should have thrown");
    } catch (e) {
      expect(providerKindOf(e)).toBe("auth");
    }
  });

  test("chat against a dead port throws typed unreachable", async () => {
    const client = OllamaClient.fromOpenAI("http://127.0.0.1:9");
    try {
      await client.chat("m", [{ role: "user", content: "hi" }], { timeoutMs: 2000 });
      throw new Error("should have thrown");
    } catch (e) {
      expect(providerKindOf(e)).toBe("unreachable");
    }
  });

  test("runWithFallback records errorKind per failed attempt", async () => {
    const fakeClient = { baseURL: "http://localhost:11434", kind: "local" } as never;
    const { attempts } = await runWithFallback(
      "m1",
      {},
      async (_client, model) => {
        if (model === "m1") throw providerErrorFromStatus("chat", 429, "slow down");
        return { content: "ok", model, usage: null };
      },
      async (candidate) => ({ client: fakeClient, model: candidate }),
    );
    expect(attempts[0]!.ok).toBe(false);
    expect(attempts[0]!.errorKind).toBe("rate-limit");
    expect(attempts[1]!.ok).toBe(true);
    expect(attempts[1]!.errorKind).toBeUndefined();
  });

  test("rate-limit hints parse from headers (retry-after seconds, HTTP-date, reset epoch)", () => {
    const secs = providerErrorFromStatus("chat", 429, "slow", "gw", new Headers({ "retry-after": "30" }));
    expect(secs.kind).toBe("rate-limit");
    expect(secs.retryAfterMs).toBe(30_000);

    const future = new Date(Date.now() + 90_000);
    const dated = providerErrorFromStatus("chat", 429, "slow", "gw", new Headers({ "retry-after": future.toUTCString() }));
    expect(dated.resetAt).toBe(future.toISOString().replace(/\.\d{3}Z$/, ".000Z"));
    expect(dated.retryAfterMs!).toBeGreaterThan(80_000);
    expect(dated.retryAfterMs!).toBeLessThanOrEqual(90_000);

    const resetEpoch = Math.floor((Date.now() + 3_600_000) / 1000);
    const reset = providerErrorFromStatus("chat", 429, "slow", "gw", { "x-ratelimit-reset": String(resetEpoch) });
    expect(reset.resetAt).toBe(new Date(resetEpoch * 1000).toISOString());
    expect(reset.retryAfterMs!).toBeGreaterThan(3_500_000);

    const ms = providerErrorFromStatus("chat", 429, "slow", "gw", { "retry-after-ms": "2500" });
    expect(ms.retryAfterMs).toBe(2500);

    // Non-rate-limit errors carry no pacing hints even with headers present.
    const auth = providerErrorFromStatus("chat", 401, "no", "gw", new Headers({ "retry-after": "30" }));
    expect(auth.retryAfterMs).toBeUndefined();
    expect(auth.resetAt).toBeUndefined();

    // No headers at all: hints absent, kind still typed.
    const bare = providerErrorFromStatus("chat", 429, "slow");
    expect(bare.kind).toBe("rate-limit");
    expect(bare.retryAfterMs).toBeUndefined();
  });
});
