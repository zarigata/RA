// tests/board-cookie-renewal.test.ts — P9 pairing-cookie sliding
// renewal + plain-words 401 (2026-12-15): the ra_token cookie was
// issued once with a fixed 30-day Max-Age and never renewed, so an
// active Board silently unpaired 30 days after pairing and landed
// on a bare JSON 401. Now the value stamps its issue time, a
// day-old (or legacy/future-dated) cookie earns a fresh 30 days on
// its next authenticated request, fresh cookies are not re-issued
// (ETag/gzip untouched), header auth never sets a cookie, and the
// 401 carries a starter plainMessage naming the recovery.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  TOKEN_COOKIE_CLOCK_SKEW_MS,
  TOKEN_COOKIE_MAX_AGE_SECONDS,
  TOKEN_COOKIE_RENEW_AFTER_MS,
  parseTokenCookie,
  presentedToken,
  presentedTokenDetail,
  shouldRenewTokenCookie,
  tokenCookieHeader,
  type PresentedToken,
} from "../src/server/auth.ts";
import { startDaemon } from "../src/server/daemon.ts";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());

const detail = (over: Partial<PresentedToken>): PresentedToken => ({
  token: "tok",
  source: "cookie",
  cookieIssuedAt: null,
  rawCookie: null,
  ...over,
});

describe("token cookie stamp (unit)", () => {
  test("issued header: stamped value, HttpOnly, SameSite=Strict, 30-day Max-Age", () => {
    const now = 1_800_000_000_000;
    const header = tokenCookieHeader("s3cret token+/=", now);
    expect(header).toContain(`ra_token=ra1.${now}.${encodeURIComponent("s3cret token+/=")}`);
    expect(header).toContain("Path=/");
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Strict");
    expect(header).toContain(`Max-Age=${TOKEN_COOKIE_MAX_AGE_SECONDS}`);
    expect(TOKEN_COOKIE_MAX_AGE_SECONDS).toBe(2_592_000);
    expect(TOKEN_COOKIE_RENEW_AFTER_MS).toBe(86_400_000);
  });

  test("round-trip: stamped value parses back to token + issue time", () => {
    const now = 1_800_000_000_000;
    const value = tokenCookieHeader("tok en", now).split(";")[0]!.split("=").slice(1).join("=");
    expect(parseTokenCookie(value)).toEqual({ token: "tok en", issuedAt: now });
  });

  test("legacy raw-token cookie parses unstamped (encoded and plain)", () => {
    expect(parseTokenCookie(encodeURIComponent("old token"))).toEqual({ token: "old token", issuedAt: null });
    expect(parseTokenCookie("plain-token")).toEqual({ token: "plain-token", issuedAt: null });
  });

  test("hostile shapes degrade to legacy, never throw", () => {
    for (const bad of ["ra1.", "ra1..tok", "ra1.abc.tok", "ra1.123", "ra1.123.%E0%A4%A", "%E0%A4%A", ""]) {
      const parsed = parseTokenCookie(bad);
      expect(typeof parsed.token).toBe("string");
    }
    expect(parseTokenCookie("ra1.abc.tok").issuedAt).toBeNull();
    expect(parseTokenCookie("ra1.123.%E0%A4%A").issuedAt).toBeNull();
  });

  test("invalid issue time falls back to now, never a broken stamp", () => {
    for (const bad of [Number.NaN, 0, -5, Number.POSITIVE_INFINITY]) {
      const header = tokenCookieHeader("tok", bad);
      const value = header.split(";")[0]!.split("=").slice(1).join("=");
      const parsed = parseTokenCookie(value);
      expect(parsed.token).toBe("tok");
      expect(parsed.issuedAt).toBeGreaterThan(0);
    }
  });
});

describe("shouldRenewTokenCookie (unit)", () => {
  const now = 1_800_000_000_000;

  test("fresh cookie does not renew; exactly one day old does", () => {
    expect(shouldRenewTokenCookie(detail({ cookieIssuedAt: now }), now)).toBe(false);
    expect(shouldRenewTokenCookie(detail({ cookieIssuedAt: now - TOKEN_COOKIE_RENEW_AFTER_MS + 1 }), now)).toBe(false);
    expect(shouldRenewTokenCookie(detail({ cookieIssuedAt: now - TOKEN_COOKIE_RENEW_AFTER_MS }), now)).toBe(true);
    expect(shouldRenewTokenCookie(detail({ cookieIssuedAt: now - 29 * TOKEN_COOKIE_RENEW_AFTER_MS }), now)).toBe(true);
  });

  test("legacy unstamped cookie renews immediately", () => {
    expect(shouldRenewTokenCookie(detail({ cookieIssuedAt: null }), now)).toBe(true);
  });

  test("future stamp beyond clock skew renews; small skew tolerated", () => {
    expect(shouldRenewTokenCookie(detail({ cookieIssuedAt: now + TOKEN_COOKIE_CLOCK_SKEW_MS }), now)).toBe(false);
    expect(shouldRenewTokenCookie(detail({ cookieIssuedAt: now + TOKEN_COOKIE_CLOCK_SKEW_MS + 1 }), now)).toBe(true);
    expect(shouldRenewTokenCookie(detail({ cookieIssuedAt: now + 365 * TOKEN_COOKIE_RENEW_AFTER_MS }), now)).toBe(true);
  });

  test("only cookie auth renews — header/query/missing never do", () => {
    const stale = now - 10 * TOKEN_COOKIE_RENEW_AFTER_MS;
    expect(shouldRenewTokenCookie(detail({ source: "header", cookieIssuedAt: stale }), now)).toBe(false);
    expect(shouldRenewTokenCookie(detail({ source: "query", cookieIssuedAt: stale }), now)).toBe(false);
    expect(shouldRenewTokenCookie(detail({ source: null, token: null }), now)).toBe(false);
    expect(shouldRenewTokenCookie(detail({ token: null }), now)).toBe(false);
  });
});

describe("presentedTokenDetail (unit)", () => {
  const url = new URL("http://127.0.0.1:8791/api/state?token=query-tok");

  test("header beats cookie beats query; sources named", () => {
    const all = new Request(url, {
      headers: { authorization: "Bearer head-tok", cookie: "ra_token=ra1.123.cookie-tok" },
    });
    expect(presentedTokenDetail(all, url)).toMatchObject({ token: "head-tok", source: "header" });
    const cookieOnly = new Request(url, { headers: { cookie: "other=1; ra_token=ra1.123.cookie-tok" } });
    expect(presentedTokenDetail(cookieOnly, url)).toMatchObject({
      token: "cookie-tok",
      source: "cookie",
      cookieIssuedAt: 123,
    });
    const bare = new Request(url);
    expect(presentedTokenDetail(bare, url)).toMatchObject({ token: "query-tok", source: "query" });
    const none = new Request("http://127.0.0.1:8791/api/state");
    expect(presentedTokenDetail(none, new URL(none.url))).toMatchObject({ token: null, source: null });
  });

  test("presentedToken wrapper unchanged for existing callers", () => {
    const req = new Request(url, { headers: { cookie: "ra_token=ra1.123.cookie-tok" } });
    expect(presentedToken(req, url)).toBe("cookie-tok");
  });
});

// ---- live daemon ----

const PORT = 4411;
const TOKEN = "cookie-renewal-test-token";
let server: ReturnType<typeof startDaemon> | null = null;

beforeAll(() => {
  server = startDaemon({ port: PORT, cwd: tmpTracker.dir("ra-cookie-"), token: TOKEN });
});

afterAll(() => {
  server?.stop(true);
});

const get = (path: string, headers: Record<string, string> = {}) =>
  fetch(`http://127.0.0.1:${PORT}${path}`, { headers });

const cookieValue = (res: Response): string | null => {
  const set = res.headers.get("set-cookie");
  if (!set) return null;
  return set.split(";")[0]!.split("=").slice(1).join("=");
};

describe("pairing-cookie renewal (live)", () => {
  test("?token= pairing sets a stamped cookie; the fresh cookie is not re-issued", async () => {
    const pair = await get(`/api/state?token=${TOKEN}`);
    expect(pair.status).toBe(200);
    const value = cookieValue(pair);
    expect(value).not.toBeNull();
    const parsed = parseTokenCookie(value!);
    expect(parsed.token).toBe(TOKEN);
    expect(Math.abs(Date.now() - (parsed.issuedAt ?? 0))).toBeLessThan(60_000);
    await pair.text();

    const again = await get("/api/state", { cookie: `ra_token=${value}` });
    expect(again.status).toBe(200);
    expect(again.headers.get("set-cookie")).toBeNull();
    await again.text();
  });

  test("day-old cookie authenticates and earns a fresh stamped cookie", async () => {
    const stale = `ra1.${Date.now() - TOKEN_COOKIE_RENEW_AFTER_MS - 1000}.${TOKEN}`;
    const res = await get("/api/state", { cookie: `ra_token=${stale}` });
    expect(res.status).toBe(200);
    const renewed = cookieValue(res);
    expect(renewed).not.toBeNull();
    const parsed = parseTokenCookie(renewed!);
    expect(parsed.token).toBe(TOKEN);
    expect(Math.abs(Date.now() - (parsed.issuedAt ?? 0))).toBeLessThan(60_000);
    await res.text();
  });

  test("legacy raw-token cookie authenticates and renews into stamped form", async () => {
    const res = await get("/api/state", { cookie: `ra_token=${TOKEN}` });
    expect(res.status).toBe(200);
    const renewed = cookieValue(res);
    expect(renewed).not.toBeNull();
    expect(parseTokenCookie(renewed!).issuedAt).not.toBeNull();
    await res.text();
  });

  test("future-dated stamp authenticates (token still compared) and renews honestly", async () => {
    const future = `ra1.${Date.now() + 365 * TOKEN_COOKIE_RENEW_AFTER_MS}.${TOKEN}`;
    const res = await get("/api/state", { cookie: `ra_token=${future}` });
    expect(res.status).toBe(200);
    expect(cookieValue(res)).not.toBeNull();
    await res.text();
  });

  test("wrong token inside a fresh stamp is still 401, no cookie issued", async () => {
    const forged = `ra1.${Date.now()}.wrong-token`;
    const res = await get("/api/state", { cookie: `ra_token=${forged}` });
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toBeNull();
    await res.text();
  });

  test("401 carries starter plainMessage naming the recovery; error code unchanged", async () => {
    const res = await get("/api/state");
    expect(res.status).toBe(401);
    const body = (await res.json()) as { ok: boolean; error: string; plainMessage: string };
    expect(body.ok).toBe(false);
    expect(body.error).toBe("unauthorized: web token required");
    expect(body.plainMessage).toContain("not paired");
    expect(body.plainMessage).toContain("Board link FeverBug printed");
    expect(body.plainMessage).not.toContain(TOKEN);
  });

  test("header auth never sets a cookie", async () => {
    const res = await get("/api/state", { authorization: `Bearer ${TOKEN}` });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toBeNull();
    await res.text();
  });

  test("legacy cookie whose token itself looks stamped still authenticates whole", async () => {
    const oddToken = "ra1.123.abc";
    const odd = startDaemon({ port: 4412, cwd: tmpTracker.dir("ra-cookie-odd-"), token: oddToken });
    try {
      const res = await fetch("http://127.0.0.1:4412/api/state", {
        headers: { cookie: `ra_token=${oddToken}` },
      });
      expect(res.status).toBe(200);
      // Renewed into stamped form carrying the whole odd token.
      const renewed = cookieValue(res);
      expect(renewed).not.toBeNull();
      expect(parseTokenCookie(renewed!).token).toBe(oddToken);
      await res.text();
    } finally {
      odd.stop(true);
    }
  });

  test("Board page load with a stale cookie renews too (starter surface)", async () => {
    const stale = `ra1.${Date.now() - 2 * TOKEN_COOKIE_RENEW_AFTER_MS}.${TOKEN}`;
    const res = await get("/", { cookie: `ra_token=${stale}` });
    expect(res.status).toBe(200);
    expect(cookieValue(res)).not.toBeNull();
    const html = await res.text();
    expect(html).toContain("<html");
  });
});
