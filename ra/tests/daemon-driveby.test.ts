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
import { startDaemon } from "../src/server/daemon.ts";
import { driveByRefusal } from "../src/server/auth.ts";

const PORT = 4331;
const TOKEN_PORT = 4332;
const TOKEN = "driveby-test-token-0123456789";
const base = `http://127.0.0.1:${PORT}`;
let server: ReturnType<typeof startDaemon> | null = null;
let tokenServer: ReturnType<typeof startDaemon> | null = null;
let cwd = "";

beforeAll(() => {
  cwd = tmpTracker.dir("ra-driveby-");
  server = startDaemon({ port: PORT, cwd });
  tokenServer = startDaemon({ port: TOKEN_PORT, token: TOKEN, cwd });
});

afterAll(() => {
  server?.stop(true);
  tokenServer?.stop(true);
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
    expect(await board.text()).toContain("RA Board");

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
