// W1-m (2026-12-23): auth.ts entry null/hostile bounds.
// Pre-fix proven live: null/numeric host, token, cookie, req/url
// and detail crashed raw; a numeric token "enforced" auth with
// an unmatchable value; a 1 MB token was stored unbounded; the
// failure limiter's client cap had no ceiling (1e9 accepted); a
// NaN clock pruned limiter buckets (fail-open guessing) and an
// Infinity clock locked a client out permanently with an
// Infinity retry-after; audit record(null) crashed. Fix: hostile
// shapes fail closed (non-loopback, no match, refusal,
// sanitised defaults, bounded clocks/caps); normal behaviour
// identical.

import { afterEach, describe, expect, test } from "bun:test";
import {
  AUTH_FAILURE_MAX_CLIENTS_CEILING,
  AUTH_TOKEN_MAX_CHARS,
  AuthAuditLog,
  AuthFailureLimiter,
  driveByRefusalDetail,
  isLoopbackHost,
  isTokenCookieExpired,
  parseTokenCookie,
  presentedTokenDetail,
  resolveAuth,
  shouldRenewTokenCookie,
  tokenCookieHeader,
  tokenMatches,
} from "../src/server/auth.ts";

const savedEnv = process.env.RA_WEB_TOKEN;
afterEach(() => {
  if (savedEnv === undefined) delete process.env.RA_WEB_TOKEN;
  else process.env.RA_WEB_TOKEN = savedEnv;
});

describe("auth entry bounds (W1-m)", () => {
  test("isLoopbackHost: junk is never loopback, normal names unchanged", () => {
    for (const bad of [null, undefined, 123, {}, [], "x".repeat(10_000)]) {
      expect(isLoopbackHost(bad as never)).toBe(false);
    }
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost(" localhost ")).toBe(true);
    expect(isLoopbackHost("[::1]")).toBe(true);
    expect(isLoopbackHost("127.0.0.1.evil.example")).toBe(false);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
  });

  test("resolveAuth: junk/oversize/blank token is no token, valid still enforces", () => {
    delete process.env.RA_WEB_TOKEN;
    for (const bad of [123, {}, "x".repeat(AUTH_TOKEN_MAX_CHARS + 1), "   ", ""]) {
      expect(resolveAuth("127.0.0.1", bad as never)).toEqual({
        enforced: false, token: null, generated: false,
      });
    }
    expect(resolveAuth("127.0.0.1", "good-token-123")).toEqual({
      enforced: true, token: "good-token-123", generated: false,
    });
    // Junk host is non-loopback: explicit token still enforces.
    expect(resolveAuth(null as never, "good-token-123").enforced).toBe(true);
    // Oversize env token ignored the same way.
    process.env.RA_WEB_TOKEN = "y".repeat(AUTH_TOKEN_MAX_CHARS + 1);
    expect(resolveAuth("127.0.0.1").enforced).toBe(false);
    process.env.RA_WEB_TOKEN = "env-token-123";
    expect(resolveAuth("127.0.0.1").token).toBe("env-token-123");
  });

  test("tokenMatches / parseTokenCookie / tokenCookieHeader: junk never matches or throws", () => {
    expect(tokenMatches(null as never, "a")).toBe(false);
    expect(tokenMatches("a", 123 as never)).toBe(false);
    expect(tokenMatches("a", "x".repeat(AUTH_TOKEN_MAX_CHARS + 1))).toBe(false);
    expect(tokenMatches("secret", "secret")).toBe(true);
    expect(tokenMatches("secret", "secreT")).toBe(false);
    expect(parseTokenCookie(null as never)).toEqual({ token: "", issuedAt: null });
    expect(parseTokenCookie("x".repeat(100_000))).toEqual({ token: "", issuedAt: null });
    expect(parseTokenCookie("plain-token")).toEqual({ token: "plain-token", issuedAt: null });
    expect(tokenCookieHeader(null as never)).toContain("ra_token=ra1.");
    expect(tokenCookieHeader("x".repeat(100_000)).length).toBeLessThan(500);
    expect(tokenCookieHeader("tok", 1_700_000_000_000)).toContain("ra1.1700000000000.tok");
  });

  test("presentedTokenDetail: hostile req/url present no token; oversize keeps source", () => {
    const none = { token: null, source: null, cookieIssuedAt: null, rawCookie: null };
    expect(presentedTokenDetail(null as never, null as never)).toEqual(none);
    expect(presentedTokenDetail({} as never, {} as never)).toEqual(none);
    const throwing = { headers: { get() { throw new Error("boom"); } } };
    expect(presentedTokenDetail(throwing as never, null as never)).toEqual(none);
    const req = new Request("http://127.0.0.1/", {
      headers: { authorization: `Bearer ${"x".repeat(100_000)}` },
    });
    const detail = presentedTokenDetail(req, new URL("http://127.0.0.1/"));
    expect(detail.source).toBe("header");
    expect(detail.token!.length).toBeLessThanOrEqual(AUTH_TOKEN_MAX_CHARS + 1);
    expect(tokenMatches("secret", detail.token)).toBe(false);
    const ok = new Request("http://127.0.0.1/?token=abc", {
      headers: { cookie: "ra_token=ra1.1700000000000.cookie-tok" },
    });
    expect(presentedTokenDetail(ok, new URL(ok.url))).toEqual({
      token: "cookie-tok", source: "cookie",
      cookieIssuedAt: 1_700_000_000_000, rawCookie: "ra1.1700000000000.cookie-tok",
    });
  });

  test("renewal/expiry: junk detail/stamp/clock fail closed, normal stamps unchanged", () => {
    expect(shouldRenewTokenCookie(null as never)).toBe(false);
    expect(isTokenCookieExpired(null as never)).toBe(false);
    const legacy = { token: "t", source: "cookie" as const, cookieIssuedAt: null, rawCookie: "t" };
    expect(shouldRenewTokenCookie(legacy)).toBe(true);
    expect(isTokenCookieExpired(legacy)).toBe(false);
    const junkStamp = { ...legacy, cookieIssuedAt: Number.NaN };
    expect(shouldRenewTokenCookie(junkStamp)).toBe(true);
    expect(isTokenCookieExpired(junkStamp)).toBe(true);
    const old = { ...legacy, cookieIssuedAt: 0 };
    expect(isTokenCookieExpired(old, Number.NaN)).toBe(true); // junk clock -> real clock
    const fresh = { ...legacy, cookieIssuedAt: 1_700_000_000_000 };
    expect(isTokenCookieExpired(fresh, 1_700_000_000_000 + 1000)).toBe(false);
    expect(shouldRenewTokenCookie(fresh, 1_700_000_000_000 + 1000)).toBe(false);
  });

  test("driveByRefusalDetail: hostile shapes refuse, normal loopback passes", () => {
    expect(driveByRefusalDetail(null as never, null as never, null as never)?.category)
      .toBe("untrusted-host");
    expect(driveByRefusalDetail(null as never, null as never, "127.0.0.1")?.category)
      .toBe("untrusted-host");
    const req = new Request("http://127.0.0.1:7788/health", { headers: { host: "127.0.0.1:7788" } });
    expect(driveByRefusalDetail(req, new URL(req.url), "127.0.0.1")).toBeNull();
    expect(driveByRefusalDetail(req, new URL(req.url), 123 as never)?.category)
      .toBe("untrusted-host");
    const evil = new Request("http://evil.example/", { headers: { host: "evil.example" } });
    expect(driveByRefusalDetail(evil, new URL(evil.url), "127.0.0.1")?.category)
      .toBe("untrusted-host");
  });

  test("limiter: client cap ceiling, junk client/clock cannot fail open or lock out", () => {
    expect(new AuthFailureLimiter(undefined, undefined, 1e9).maxClients)
      .toBe(AUTH_FAILURE_MAX_CLIENTS_CEILING);
    expect(new AuthFailureLimiter(undefined, undefined, "x" as never).maxClients).toBe(1024);
    const lim = new AuthFailureLimiter(2, 60_000);
    lim.recordFailure("1.2.3.4");
    lim.recordFailure("1.2.3.4");
    expect(lim.check("1.2.3.4").limited).toBe(true);
    // NaN clock used to prune the bucket and fail open.
    const nan = lim.check("1.2.3.4", Number.NaN);
    expect(nan.limited).toBe(true);
    expect(nan.retryAfterMs).toBeLessThanOrEqual(60_000);
    expect(lim.check(123 as never).limited).toBe(false); // junk client -> unknown bucket
    const lim2 = new AuthFailureLimiter(1, 60_000);
    lim2.recordFailure("5.6.7.8", Number.POSITIVE_INFINITY);
    const gate = lim2.check("5.6.7.8");
    expect(gate.limited).toBe(true);
    expect(Number.isFinite(gate.retryAfterMs)).toBe(true);
    expect(gate.retryAfterMs).toBeLessThanOrEqual(60_000);
    // Synthetic clocks still work (existing suite convention).
    const lim3 = new AuthFailureLimiter(1, 60_000);
    lim3.recordFailure("9.9.9.9", 1_000_000);
    expect(lim3.check("9.9.9.9", 1_000_001).limited).toBe(true);
    expect(lim3.check("9.9.9.9", 1_000_000 + 60_001).limited).toBe(false);
  });

  test("audit log: hostile record input sanitises, never throws", () => {
    const log = new AuthAuditLog();
    log.record(null as never);
    log.record({ kind: "wrong-token", method: 123 as never, path: {} as never, client: [] as never }, -5);
    const throwing = { get kind() { throw new Error("boom"); } };
    log.record(throwing as never);
    const snap = log.snapshot();
    expect(snap.total).toBe(3);
    for (const e of snap.entries) {
      expect(e.method).toBe("?");
      expect(e.path).toBe("/");
      expect(e.client).toBe("unknown");
      expect(e.at).toBeGreaterThan(0);
    }
    log.record({ kind: "drive-by", category: "cross-origin", method: "POST", path: "/api/run", client: "1.2.3.4" }, 2000);
    expect(log.snapshot().entries[0]).toEqual({
      at: 2000, kind: "drive-by", category: "cross-origin",
      method: "POST", path: "/api/run", client: "1.2.3.4",
    });
  });
});
