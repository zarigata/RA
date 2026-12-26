// tests/provider-error-entry-bounds.test.ts — W1-m entry bounds for
// provider-error.ts (PROVISIONAL, 2026-12-26). Hostile probe pre-fix:
// Symbol/null/throwing-getter inputs raw-threw from the constructor and
// factories, junk kind/status/provider/retry/reset/endpointClass were
// stored verbatim, quota:"false"/blankBoundExceeded:"false" disabled
// retry, fake duck-typed kind:"bogus" classified as that kind,
// Symbol/object-toString messages were coerced into classification,
// bodyResetHints junk `now` threw RangeError, and huge messages /
// contexts were stored unbounded. Deny/default: unreadable = absent,
// only exact booleans / real strings / known kinds+classes count,
// numbers never coerced, scans+messages capped. Sane input unchanged.

import { describe, expect, test } from "bun:test";
import {
  ProviderError,
  blankReplyError,
  bodyResetHints,
  classifyProviderError,
  classifyProviderErrorLegacy,
  isBlankReplyError,
  isProviderError,
  isQuotaProviderError,
  providerAuthError,
  providerEmptyError,
  providerErrorFromStatus,
  providerKindOf,
  providerTimeoutError,
  wrapTransportError,
} from "../src/provider-error.ts";
import * as mod from "../src/provider-error.ts";

const evil = <T extends object>(o: T, k: string): T =>
  Object.defineProperty(o, k, { get() { throw new Error(`boom-${k}`); } });

describe("provider-error entry bounds (W1-m)", () => {
  test("constructor: junk kind/message/opts degrade, never throw, never coerce", () => {
    const e = new ProviderError("bogus" as never, Symbol("x") as never, null as never);
    expect(e.kind).toBe("bad-request");
    expect(e.message).toBe("");
    expect(e.retryable).toBe(false);
    const t = new ProviderError("server", "m", evil({}, "status") as never);
    expect(t.kind).toBe("server");
    expect(t.status).toBeUndefined();
    const c = new ProviderError("server", "m", evil({}, "cause") as never);
    expect((c as { cause?: unknown }).cause).toBeUndefined();
    const j = new ProviderError("server", "m", {
      status: "500", provider: { toString: () => "evil" }, retryAfterMs: -5,
      resetAt: "not-a-date", endpointClass: "bogus",
    } as never);
    expect(j.status).toBeUndefined();
    expect(j.provider).toBeUndefined();
    expect(j.retryAfterMs).toBeUndefined();
    expect(j.resetAt).toBeUndefined();
    expect(j.endpointClass).toBeUndefined();
    // Exact booleans only: "false" strings must not disable retry.
    expect(new ProviderError("rate-limit", "m", { quota: "false" } as never).retryable).toBe(true);
    expect(new ProviderError("rate-limit", "m", { quota: "false" } as never).quota).toBeUndefined();
    expect(new ProviderError("blank-reply", "m", { blankBoundExceeded: "false" } as never).retryable).toBe(true);
    expect(new ProviderError("rate-limit", "m", { quota: true }).retryable).toBe(false);
    // Huge message capped with labelled truncation.
    const huge = new ProviderError("server", "x".repeat(1_000_000));
    expect(huge.message.length).toBeLessThan(9_000);
    expect(huge.message).toContain("[truncated, 1000000 chars]");
    expect(Object.isFrozen((mod as { PROVIDER_ERROR_KINDS?: readonly string[] }).PROVIDER_ERROR_KINDS)).toBe(true);
    expect([...((mod as { PROVIDER_ERROR_KINDS?: readonly string[] }).PROVIDER_ERROR_KINDS ?? [])]).toContain("blank-reply");
  });

  test("duck-typing: throwing getters and bogus kinds never classify", () => {
    expect(isProviderError(evil(new Error("x"), "name"))).toBe(false);
    const fake = new Error("x"); fake.name = "ProviderError";
    (fake as { kind?: unknown }).kind = "bogus";
    expect(isProviderError(fake)).toBe(false);
    expect(providerKindOf(fake)).toBeUndefined();
    expect(classifyProviderError(fake)).toBeUndefined();
    const throwing = new Error("x"); throwing.name = "ProviderError";
    evil(throwing, "kind");
    expect(isProviderError(throwing)).toBe(false);
    const quota = new Error("x"); quota.name = "ProviderError";
    (quota as { kind?: unknown }).kind = "rate-limit";
    (quota as { quota?: unknown }).quota = "true";
    expect(isQuotaProviderError(quota)).toBe(false);
    (quota as { quota?: unknown }).quota = true;
    expect(isQuotaProviderError(quota)).toBe(true);
    const real = new ProviderError("auth", "no");
    expect(isProviderError(real)).toBe(true);
    expect(providerKindOf(real)).toBe("auth");
  });

  test("message classification: real strings only, bounded scan, no coercion", () => {
    expect(isBlankReplyError(Symbol("blank reply"))).toBe(false);
    expect(isBlankReplyError({ toString: () => "blank reply" })).toBe(false);
    expect(isBlankReplyError(evil(new Error("x"), "message"))).toBe(false);
    expect(isBlankReplyError(new Error("x".repeat(1_000_000) + " blank reply"))).toBe(false);
    expect(isBlankReplyError(new Error("Blank reply from m"))).toBe(true);
    expect(classifyProviderErrorLegacy(Symbol("401"))).toBeUndefined();
    expect(classifyProviderErrorLegacy({ toString: () => "401 unauthorized" })).toBeUndefined();
    expect(classifyProviderErrorLegacy(evil(new Error("x"), "message"))).toBeUndefined();
    expect(classifyProviderErrorLegacy(new Error("x".repeat(1_000_000) + " 401"))).toBeUndefined();
    expect(classifyProviderErrorLegacy("401 unauthorized")).toBe("auth");
    expect(classifyProviderErrorLegacy(null)).toBeUndefined();
  });

  test("bodyResetHints: junk body/now degrade, sane hints unchanged", () => {
    expect(bodyResetHints(Symbol("x") as never)).toEqual({});
    expect(bodyResetHints({ toString: () => '{"retry_after":60}' } as never)).toEqual({});
    const now = Date.parse("2026-12-26T00:00:00Z");
    expect(bodyResetHints('{"retry_after_seconds":90}', now))
      .toEqual({ retryAfterMs: 90_000, resetAt: "2026-12-26T00:01:30.000Z" });
    // Junk now falls back to wall clock instead of RangeError.
    const junk = bodyResetHints('{"retry_after":60}', Number.NaN);
    expect(junk.retryAfterMs).toBe(60_000);
    expect(bodyResetHints('{"retry_after":60}', "now" as never).retryAfterMs).toBe(60_000);
    expect(bodyResetHints("resets in " + "9".repeat(100_000) + "h", now)).toEqual({});
  });

  test("factories: junk status/context/numbers degrade, sane byte-identical", () => {
    const sym = providerErrorFromStatus(Symbol("c") as never, 500, Symbol("b") as never);
    expect(sym.kind).toBe("server");
    expect(sym.message).toBe(" 500: ");
    for (const s of [Number.NaN, 99_999, -1, 401.5, "429"]) {
      const e = providerErrorFromStatus("chat", s as never, "x");
      expect(e.kind).toBe("bad-request");
      expect(e.status).toBeUndefined();
      expect(e.message).toBe("chat unknown: x");
    }
    expect(providerErrorFromStatus("c".repeat(1_000_000), 500, "x").message.length).toBeLessThan(1_000);
    expect(providerErrorFromStatus("chat", 401, "invalid key").message).toBe("chat 401: invalid key");
    expect(providerAuthError(Symbol("x") as never).kind).toBe("auth");
    expect(providerAuthError("x".repeat(1_000_000)).message.length).toBeLessThan(9_000);
    expect(providerEmptyError(Symbol("x") as never).kind).toBe("server");
    expect(providerTimeoutError("chat", Number.NaN, Symbol("m") as never).message)
      .toBe("chat timeout after 0ms model=");
    expect(providerTimeoutError("chat", -5, "m").message).toBe("chat timeout after 0ms model=m");
    expect(providerTimeoutError("chat", 1500, "model-a").message)
      .toBe("chat timeout after 1500ms model=model-a");
    const blank = blankReplyError(Symbol("m") as never, Number.NaN, Number.NaN);
    expect(blank.message).toContain("Blank reply from : provider returned an empty completion (0/1");
    expect(blank.retryable).toBe(true);
    expect(blankReplyError("m", -5, -1).message).toContain("(0/1 consecutive");
    expect(blankReplyError("m", 3, 3).retryable).toBe(false);
  });

  test("wrapTransportError: hostile shapes degrade, passthrough preserved", () => {
    expect(typeof wrapTransportError(Symbol("fetch failed"), "chat")).toBe("symbol");
    expect(isProviderError(wrapTransportError({ toString: () => "fetch failed" }, "chat"))).toBe(false);
    const throwing = evil(new Error("fetch failed"), "message");
    expect(wrapTransportError(throwing, "chat")).toBe(throwing);
    const codeThrow = evil(evil(new Error("fetch failed"), "code"), "cause");
    expect(providerKindOf(wrapTransportError(codeThrow, "chat"))).toBe("unreachable");
    expect(wrapTransportError(null, "chat")).toBeNull();
    const plain = new Error("totally unrelated");
    expect(wrapTransportError(plain, "chat")).toBe(plain);
    const refused = Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    expect(providerKindOf(wrapTransportError(refused, "chat"))).toBe("unreachable");
    expect(providerKindOf(wrapTransportError(new Error("fetch failed"), "chat", undefined, "bogus" as never)))
      .toBe("unreachable");
  });
});
