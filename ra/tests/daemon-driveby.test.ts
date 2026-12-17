// tests/daemon-driveby.test.ts — Board/daemon drive-by hardening (P6.4
// audit item): the default loopback bind is unauthenticated, so a website
// the operator merely visits must not reach it — neither by cross-origin
// simple POST (text/plain, no preflight) to state-changing routes nor by
// DNS rebinding (attacker Host resolving to 127.0.0.1). Same-origin Board
// traffic and no-Origin CLI clients must keep working; token pairing on a
// configured-token bind must keep working.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DAEMON_ROUTES, startDaemon } from "../src/server/daemon.ts";
import { BOARD_API_ROUTES } from "../src/server/web.ts";
import { driveByRefusal, isTokenCookieExpired, TOKEN_COOKIE_MAX_AGE_SECONDS, type PresentedToken } from "../src/server/auth.ts";

const PORT = 4331;
const TOKEN_PORT = 4332;
const CENSUS_PORT = 4333;
const TOKEN = "driveby-test-token-0123456789";
const base = `http://127.0.0.1:${PORT}`;
let server: ReturnType<typeof startDaemon> | null = null;
let tokenServer: ReturnType<typeof startDaemon> | null = null;
let censusServer: ReturnType<typeof startDaemon> | null = null;
let cwd = "";

beforeAll(() => {
  cwd = tmpTracker.dir("ra-driveby-");
  server = startDaemon({ port: PORT, cwd });
  tokenServer = startDaemon({ port: TOKEN_PORT, token: TOKEN, cwd });
  // High failure limit: the census presents a wrong token to every route.
  censusServer = startDaemon({ port: CENSUS_PORT, token: TOKEN, cwd, authFailureLimit: 1000 });
});

afterAll(() => {
  server?.stop(true);
  tokenServer?.stop(true);
  censusServer?.stop(true);
});

const EVIL = "https://evil.example";

describe("drive-by guard (pure)", () => {
  const req = (headers: Record<string, string>, method = "GET") =>
    new Request("http://127.0.0.1:4331/api/board", { method, headers });
  const url = new URL("http://127.0.0.1:4331/api/board");

  test("loopback bind: loopback Host spellings pass, attacker Host refused by name", () => {
    for (const host of ["127.0.0.1:4331", "127.5.0.9:4331", "localhost:4331", "app.localhost:4331", "[::1]:4331"]) {
      expect(driveByRefusal(req({ host }), url, "127.0.0.1")).toBeNull();
    }
    for (const host of ["evil.example", "evil.example:4331", "192.168.1.10:4331", "localhost.evil.example:4331", "127.0.0.1.evil.example:4331"]) {
      expect(driveByRefusal(req({ host }), url, "127.0.0.1")).toContain("drive-by refused: untrusted Host");
    }
  });

  test("specific non-loopback bind: bind host + loopback pass, others refused; wildcard relies on token", () => {
    expect(driveByRefusal(req({ host: "192.168.1.10:4331" }), url, "192.168.1.10")).toBeNull();
    expect(driveByRefusal(req({ host: "localhost:4331" }), url, "192.168.1.10")).toBeNull();
    expect(driveByRefusal(req({ host: "evil.example:4331" }), url, "192.168.1.10")).toContain("untrusted Host");
    // Wildcard bind always enforces the token (resolveAuth) — Host is not
    // the gate there, but Origin still is.
    expect(driveByRefusal(req({ host: "mybox.lan:4331" }), url, "0.0.0.0")).toBeNull();
    expect(
      driveByRefusal(req({ host: "mybox.lan:4331", origin: EVIL }, "POST"), url, "0.0.0.0"),
    ).toContain("cross-origin");
  });

  test("Origin must be same-host; malformed/null Origin refused; absent Origin (CLI) passes", () => {
    expect(driveByRefusal(req({ host: "127.0.0.1:4331" }, "POST"), url, "127.0.0.1")).toBeNull();
    expect(
      driveByRefusal(req({ host: "127.0.0.1:4331", origin: "http://127.0.0.1:4331" }, "POST"), url, "127.0.0.1"),
    ).toBeNull();
    for (const origin of [EVIL, "http://127.0.0.1:9999", "http://localhost:4331", "null", "not a url", ""]) {
      expect(driveByRefusal(req({ host: "127.0.0.1:4331", origin }, "POST"), url, "127.0.0.1")).toContain(
        "drive-by refused: cross-origin",
      );
    }
  });

  test("Sec-Fetch-Site cross-site refused on state-changing methods, allowed on GET navigation", () => {
    const h = { host: "127.0.0.1:4331", "sec-fetch-site": "cross-site" };
    expect(driveByRefusal(req(h, "POST"), url, "127.0.0.1")).toContain("Sec-Fetch-Site");
    expect(driveByRefusal(req(h, "DELETE"), url, "127.0.0.1")).toContain("Sec-Fetch-Site");
    expect(driveByRefusal(req(h, "GET"), url, "127.0.0.1")).toBeNull();
    expect(
      driveByRefusal(req({ host: "127.0.0.1:4331", "sec-fetch-site": "same-origin" }, "POST"), url, "127.0.0.1"),
    ).toBeNull();
  });

  test("refusal text never echoes control characters or unbounded input", () => {
    const refusal = driveByRefusal(req({ host: `evil.example/${"x".repeat(500)}` }), url, "127.0.0.1");
    expect(refusal).not.toBeNull();
    expect(refusal!.length).toBeLessThan(220);
    expect(refusal).not.toContain("/");
  });
});

describe("drive-by guard (live daemon)", () => {
  test("cross-origin simple POSTs to run/session/tree refused by name, no side effect", async () => {
    const marker = `driveby-marker-${Date.now()}`;
    for (const [path, body] of [
      ["/api/run", { prompt: marker }],
      ["/session", { cwd, role: "user", content: marker }],
      ["/api/tree/event", { role: "evil", task: marker }],
      ["/api/workflows/launch", { token: "x" }],
      ["/api/undo", { token: "x" }],
    ] as const) {
      const res = await fetch(`${base}${path}`, {
        method: "POST",
        // text/plain = CORS-simple request: no preflight, body still JSON.
        headers: { "Content-Type": "text/plain", Origin: EVIL },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(403);
      const json = (await res.json()) as { ok: boolean; error: string };
      expect(json.ok).toBe(false);
      expect(json.error).toContain("drive-by refused");
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    }
    // No side effect: the marker never landed in the session or the tree.
    const session = await (await fetch(`${base}/session?cwd=${encodeURIComponent(cwd)}`)).text();
    expect(session).not.toContain(marker);
    const tree = await (await fetch(`${base}/api/tree`)).text();
    expect(tree).not.toContain(marker);
  }, 30000);

  test("DNS-rebinding Host refused on read, write, board and health routes", async () => {
    for (const [method, path] of [
      ["GET", "/"],
      ["GET", "/health"],
      ["GET", "/api/board"],
      ["GET", "/sessions"],
      ["GET", `/session?cwd=${encodeURIComponent(cwd)}`],
      ["POST", "/session"],
      ["DELETE", "/session?id=x"],
    ] as const) {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { Host: "evil.example", "Content-Type": "application/json" },
        ...(method === "POST" ? { body: JSON.stringify({ cwd, role: "user", content: "rebound" }) } : {}),
      });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toContain("untrusted Host");
    }
  }, 30000);

  test("cross-origin preflight gets no CORS grant", async () => {
    const res = await fetch(`${base}/api/run`, {
      method: "OPTIONS",
      headers: { Origin: EVIL, "Access-Control-Request-Method": "POST" },
    });
    expect(res.status).toBe(403);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(res.headers.get("access-control-allow-methods")).toBeNull();
  }, 30000);

  test("same-origin Board traffic and no-Origin CLI clients still work", async () => {
    const board = await fetch(`${base}/`, { headers: { Origin: base } });
    expect(board.status).toBe(200);
    expect(await board.text()).toContain("FEVERBUG");

    const cli = await fetch(`${base}/api/tree/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "cli", task: "legit tree event" }),
    });
    expect(cli.status).toBe(200);

    const sameOrigin = await fetch(`${base}/api/tree/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base, "Sec-Fetch-Site": "same-origin" },
      body: JSON.stringify({ role: "board", task: "legit board event" }),
    });
    expect(sameOrigin.status).toBe(200);

    const health = await fetch(`${base}/health`);
    expect(health.status).toBe(200);
  }, 30000);

  test("token pairing still works; drive-by refused even with a token presented", async () => {
    const tbase = `http://127.0.0.1:${TOKEN_PORT}`;
    const noToken = await fetch(`${tbase}/api/board`);
    expect(noToken.status).toBe(401);

    const paired = await fetch(`${tbase}/?token=${TOKEN}`);
    expect(paired.status).toBe(200);
    expect(paired.headers.get("set-cookie")).toContain("ra_token=");
    expect(paired.headers.get("set-cookie")).toContain("SameSite=Strict");

    const bearer = await fetch(`${tbase}/api/board`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(bearer.status).toBe(200);

    // A cross-origin request that somehow presents the token is still a
    // drive-by shape and refused before the token check.
    const driveBy = await fetch(`${tbase}/api/board`, {
      headers: { Authorization: `Bearer ${TOKEN}`, Origin: EVIL },
    });
    expect(driveBy.status).toBe(403);
  }, 30000);
});

describe("pairing expiry (unit)", () => {
  const detail = (cookieIssuedAt: number | null, source: PresentedToken["source"] = "cookie"): PresentedToken =>
    ({ token: TOKEN, source, cookieIssuedAt, rawCookie: "x" });
  const maxAgeMs = TOKEN_COOKIE_MAX_AGE_SECONDS * 1000;
  test("stamped cookie expires server-side at Max-Age; fresh/future/legacy/header do not", () => {
    const now = 1_800_000_000_000;
    expect(isTokenCookieExpired(detail(now), now)).toBe(false);
    expect(isTokenCookieExpired(detail(now - maxAgeMs + 1), now)).toBe(false);
    expect(isTokenCookieExpired(detail(now - maxAgeMs), now)).toBe(true);
    expect(isTokenCookieExpired(detail(now - maxAgeMs - 86_400_000), now)).toBe(true);
    // Future stamp: renewal hint only, token still compared; not expired.
    expect(isTokenCookieExpired(detail(now + 365 * 86_400_000), now)).toBe(false);
    // Legacy unstamped renews into stamped form on use (named residual).
    expect(isTokenCookieExpired(detail(null), now)).toBe(false);
    expect(isTokenCookieExpired(detail(now - maxAgeMs - 1, "header"), now)).toBe(false);
    expect(isTokenCookieExpired(detail(now - maxAgeMs - 1, "query"), now)).toBe(false);
  });
  test("huge/malformed Host and Origin refused with bounded message", () => {
    const url = new URL("http://127.0.0.1:4331/api/board");
    const req = (headers: Record<string, string>) => new Request(url, { method: "POST", headers });
    for (const headers of [
      { host: `${"a".repeat(10_000)}.example` },
      { host: "127.0.0.1:4331", origin: `https://${"b".repeat(10_000)}.example` },
      { host: "127.0.0.1:4331", origin: "http://127.0.0.1:4331@evil.example" },
      { host: "127.0.0.1:4331", origin: "//evil.example" },
    ]) {
      const refusal = driveByRefusal(req(headers), url, "127.0.0.1");
      expect(refusal).toContain("drive-by refused");
      expect(refusal!.length).toBeLessThan(260);
    }
  });
});

describe("route census: every route drive-by + auth covered (live)", () => {
  const routes: [string, readonly string[]][] = [
    ...Object.entries(DAEMON_ROUTES),
    ...Object.entries(BOARD_API_ROUTES),
  ];
  test("route tables are disjoint and complete-sized", () => {
    const paths = routes.map(([p]) => p);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths.length).toBeGreaterThanOrEqual(45);
    expect(paths).toContain("/api/diff");
    expect(paths).toContain("/api/session-transcript");
  });

  test("drive-by file-read fixture refused by name on every route; no CORS grant", async () => {
    const secret = `driveby-secret-${Date.now()}`;
    writeFileSync(join(cwd, "secret.txt"), secret);
    await fetch(`${base}/session`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd, role: "user", content: secret }),
    });
    for (const [path, verbs] of routes) {
      const method = verbs[0]!;
      for (const headers of [
        { Host: "evil.example" },
        { Origin: EVIL },
        { Origin: EVIL, "Sec-Fetch-Site": "cross-site" },
      ]) {
        const res = await fetch(`${base}${path}?cwd=${encodeURIComponent(cwd)}&file=secret.txt`, {
          method, headers: { "Content-Type": "text/plain", ...headers },
          ...(method === "POST" ? { body: "{}" } : {}),
        });
        const text = await res.text();
        expect(`${method} ${path} ${res.status}`).toBe(`${method} ${path} 403`);
        expect(text).toContain("drive-by refused");
        expect(text).not.toContain(secret);
        expect(res.headers.get("access-control-allow-origin")).toBeNull();
      }
    }
    // Private-Network-Access preflight shape gets no grant either.
    const pna = await fetch(`${base}/api/board`, {
      method: "OPTIONS",
      headers: { Origin: EVIL, "Access-Control-Request-Method": "GET", "Access-Control-Request-Private-Network": "true" },
    });
    expect(pna.status).toBe(403);
    expect(pna.headers.get("access-control-allow-private-network")).toBeNull();
    expect(pna.headers.get("access-control-allow-origin")).toBeNull();
  }, 60000);

  test("token bind: missing/wrong token refused on every route except named /health; paired session works on every route", async () => {
    const cbase = `http://127.0.0.1:${CENSUS_PORT}`;
    for (const [path, verbs] of routes) {
      const method = verbs[0]!;
      for (const headers of [{}, { Authorization: "Bearer wrong-token-0123456789" }]) {
        const res = await fetch(`${cbase}${path}`, {
          method, headers: { "Content-Type": "application/json", ...headers },
          ...(method === "POST" ? { body: "{}" } : {}),
        });
        await res.text();
        // /health is the one named token exemption (pid only); the
        // drive-by guard above still covers it.
        expect(`${method} ${path} ${res.status}`).toBe(`${method} ${path} ${path === "/health" ? 200 : 401}`);
        expect(res.headers.get("access-control-allow-origin")).toBeNull();
      }
    }
    // Pair once via ?token=, then the cookie session reaches every
    // route (handler-level 400/404/409 for empty fixtures is fine;
    // 401/403 would mean auth/drive-by wrongly refused the pairing).
    const paired = await fetch(`${cbase}/?token=${TOKEN}`);
    expect(paired.status).toBe(200);
    const cookie = (paired.headers.get("set-cookie") ?? "").split(";")[0]!;
    expect(cookie).toContain("ra_token=ra1.");
    await paired.text();
    for (const [path, verbs] of routes) {
      const method = path === "/api/events" ? "HEAD" : verbs[0]!;
      const res = await fetch(`${cbase}${path}`, {
        method, headers: { "Content-Type": "application/json", Cookie: cookie, Origin: cbase },
        ...(method === "POST" ? { body: "{}" } : {}),
      });
      await res.text();
      expect([401, 403]).not.toContain(res.status);
    }
  }, 60000);

  test("expired pairing refused by name; re-pair link overrides; wrong-token expired stamp stays generic", async () => {
    const tbase = `http://127.0.0.1:${TOKEN_PORT}`;
    const expiredAt = Date.now() - TOKEN_COOKIE_MAX_AGE_SECONDS * 1000 - 86_400_000;
    const expiredCookie = `ra_token=ra1.${expiredAt}.${encodeURIComponent(TOKEN)}`;
    for (const path of ["/", "/api/board", "/session", "/api/diff?file=secret.txt"]) {
      const res = await fetch(`${tbase}${path}`, { headers: { Cookie: expiredCookie } });
      const json = (await res.json()) as { error: string; plainMessage?: string };
      expect(`${path} ${res.status}`).toBe(`${path} 401`);
      expect(json.error).toBe("pairing_expired");
      expect(json.plainMessage).toContain("pair this browser again");
      expect(res.headers.get("set-cookie")).toBeNull();
    }
    // The printed re-pair link still works even while the browser
    // presents the expired cookie, and issues a fresh pairing.
    const repair = await fetch(`${tbase}/?token=${TOKEN}`, { headers: { Cookie: expiredCookie } });
    expect(repair.status).toBe(200);
    expect(repair.headers.get("set-cookie")).toContain("ra_token=ra1.");
    await repair.text();
    // Fresh stamped cookie works.
    const fresh = await fetch(`${tbase}/api/board`, {
      headers: { Cookie: `ra_token=ra1.${Date.now()}.${encodeURIComponent(TOKEN)}` },
    });
    expect(fresh.status).toBe(200);
    await fresh.text();
    // Expired stamp + wrong token: generic 401, expiry not leaked
    // as an oracle for token validity.
    const wrong = await fetch(`${tbase}/api/board`, {
      headers: { Cookie: `ra_token=ra1.${expiredAt}.wrong-token-0123456789` },
    });
    expect(wrong.status).toBe(401);
    expect(((await wrong.json()) as { error: string }).error).toBe("unauthorized: web token required");
  }, 30000);
});
