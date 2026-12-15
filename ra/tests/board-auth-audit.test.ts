// tests/board-auth-audit.test.ts — P9 Board/daemon auth-refusal
// audit log (2026-12-15): refusals used to be answered and
// forgotten. Now wrong-token 401s, rate-limit 429s, and drive-by
// 403s land in a bounded in-memory ring + per-kind totals since
// daemon start, secret-free by construction (kind/time/method/
// pathname/client/category — never tokens, headers, or query
// strings), visible auth-gated at GET /api/auth-audit and in the
// Advanced Board "Sign-in guard" section. Missing-token first
// visits and correct tokens are not audited.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import {
  AUTH_AUDIT_CAP,
  AUTH_AUDIT_CAP_CEILING,
  AuthAuditLog,
  driveByRefusal,
  driveByRefusalDetail,
} from "../src/server/auth.ts";
import { startDaemon } from "../src/server/daemon.ts";
import { renderAuthAudit } from "../src/server/web.ts";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

describe("AuthAuditLog (unit)", () => {
  test("empty log: zero totals, no entries, default cap pinned", () => {
    const log = new AuthAuditLog();
    const snap = log.snapshot();
    expect(AUTH_AUDIT_CAP).toBe(200);
    expect(snap.cap).toBe(200);
    expect(snap.total).toBe(0);
    expect(snap.totals).toEqual({ "wrong-token": 0, "rate-limited": 0, "drive-by": 0 });
    expect(snap.entries).toEqual([]);
  });

  test("records newest first with per-kind totals", () => {
    const log = new AuthAuditLog();
    log.record({ kind: "wrong-token", method: "GET", path: "/api/state", client: "1.2.3.4" }, 1000);
    log.record({ kind: "drive-by", category: "cross-origin", method: "POST", path: "/api/run", client: "5.6.7.8" }, 2000);
    log.record({ kind: "rate-limited", method: "GET", path: "/", client: "1.2.3.4" }, 3000);
    const snap = log.snapshot();
    expect(snap.total).toBe(3);
    expect(snap.totals).toEqual({ "wrong-token": 1, "rate-limited": 1, "drive-by": 1 });
    expect(snap.entries.map((e) => e.kind)).toEqual(["rate-limited", "drive-by", "wrong-token"]);
    expect(snap.entries[1]!.category).toBe("cross-origin");
    expect(snap.entries[0]!.category).toBeNull();
    expect(snap.entries[2]!.at).toBe(1000);
  });

  test("ring is bounded; totals survive eviction", () => {
    const log = new AuthAuditLog(3);
    for (let i = 0; i < 10; i++) log.record({ kind: "wrong-token", path: `/p${i}` }, i);
    const snap = log.snapshot();
    expect(snap.entries.length).toBe(3);
    expect(snap.entries.map((e) => e.path)).toEqual(["/p9", "/p8", "/p7"]);
    expect(snap.total).toBe(10);
    expect(snap.totals["wrong-token"]).toBe(10);
  });

  test("hostile cap values fall back/clamp, never unbounded or disabled", () => {
    expect(new AuthAuditLog(0).cap).toBe(AUTH_AUDIT_CAP);
    expect(new AuthAuditLog(-5).cap).toBe(AUTH_AUDIT_CAP);
    expect(new AuthAuditLog(Number.NaN).cap).toBe(AUTH_AUDIT_CAP);
    expect(new AuthAuditLog(2.9).cap).toBe(2);
    expect(new AuthAuditLog(10 ** 9).cap).toBe(AUTH_AUDIT_CAP_CEILING);
  });

  test("secret-bearing input cannot enter: query/fragment stripped, fields sanitised+capped", () => {
    const log = new AuthAuditLog();
    const secret = "super-secret-token-value";
    log.record(
      {
        kind: "wrong-token",
        method: `get\r\nx-injected: ${secret}`,
        path: `/?token=${secret}#${secret}`,
        client: `  1.2.3.4\r\n${"x".repeat(500)}`,
      },
      42,
    );
    log.record({ kind: "drive-by", category: secret as never, path: `/${"a".repeat(5000)}?token=${secret}` }, 43);
    const snap = log.snapshot();
    const blob = JSON.stringify(snap);
    expect(blob).not.toContain(secret);
    expect(blob).not.toContain("token=");
    expect(snap.entries[1]!.path).toBe("/");
    expect(snap.entries[1]!.method).toBe("?"); // non-whitelisted method never stored
    expect(snap.entries[1]!.client.length).toBeLessThanOrEqual(64);
    expect(snap.entries[1]!.client).not.toContain("\r");
    expect(snap.entries[0]!.path.length).toBeLessThanOrEqual(200);
    expect(snap.entries[0]!.category).toBeNull(); // non-whitelisted category dropped
  });

  test("empty/huge/null-ish fields degrade to safe placeholders", () => {
    const log = new AuthAuditLog();
    log.record({ kind: "wrong-token", method: "", path: "", client: null }, Number.NaN);
    log.record({ kind: "bogus" as never, method: null, path: null, client: "   " }, 7);
    const snap = log.snapshot();
    expect(snap.entries[1]!.method).toBe("?");
    expect(snap.entries[1]!.path).toBe("/");
    expect(snap.entries[1]!.client).toBe("unknown");
    expect(Number.isFinite(snap.entries[1]!.at)).toBe(true);
    expect(snap.entries[0]!.kind).toBe("wrong-token"); // unknown kind coerced, still counted
    expect(snap.total).toBe(2);
  });

  test("snapshot is a copy: mutating it cannot reach the ring", () => {
    const log = new AuthAuditLog();
    log.record({ kind: "wrong-token", path: "/api/state" }, 1);
    const snap = log.snapshot();
    snap.entries[0]!.path = "/tampered";
    snap.totals["wrong-token"] = 999;
    const again = log.snapshot();
    expect(again.entries[0]!.path).toBe("/api/state");
    expect(again.totals["wrong-token"]).toBe(1);
    expect(again.total).toBe(1);
  });
});

describe("driveByRefusalDetail categories (unit)", () => {
  const mk = (headers: Record<string, string>, method = "GET") =>
    new Request("http://127.0.0.1:8791/api/state", { method, headers });

  test("untrusted Host / cross-origin / cross-site categorised; wrapper unchanged", () => {
    const host = mk({ host: "evil.example" });
    expect(driveByRefusalDetail(host, new URL(host.url), "127.0.0.1")?.category).toBe("untrusted-host");
    expect(driveByRefusal(host, new URL(host.url), "127.0.0.1")).toContain("untrusted Host");

    const origin = mk({ host: "127.0.0.1:8791", origin: "https://evil.example" }, "POST");
    expect(driveByRefusalDetail(origin, new URL(origin.url), "127.0.0.1")?.category).toBe("cross-origin");

    const site = mk({ host: "127.0.0.1:8791", "sec-fetch-site": "cross-site" }, "POST");
    expect(driveByRefusalDetail(site, new URL(site.url), "127.0.0.1")?.category).toBe("cross-site");

    const ok = mk({ host: "127.0.0.1:8791" });
    expect(driveByRefusalDetail(ok, new URL(ok.url), "127.0.0.1")).toBeNull();
    expect(driveByRefusal(ok, new URL(ok.url), "127.0.0.1")).toBeNull();
  });
});

describe("renderAuthAudit (unit)", () => {
  test("null audit is an honest empty state; entries escaped, display capped, totals shown", () => {
    expect(renderAuthAudit(null)).toContain("Audit unavailable");
    const log = new AuthAuditLog();
    for (let i = 0; i < 30; i++) log.record({ kind: "wrong-token", method: "GET", path: "/<script>", client: "1.2.3.4" }, 1_700_000_000_000 + i);
    const html = renderAuthAudit(log.snapshot());
    expect(html).toContain("30 refusal(s) since this daemon started");
    expect(html).toContain("showing newest 25 of 30 kept");
    expect(html).not.toContain("/<script>");
    expect(html).toContain("/&lt;script&gt;");
    expect(html).toContain("Tokens, headers and query strings are never recorded");
  });

  test("zero refusals renders the calm empty row", () => {
    const html = renderAuthAudit(new AuthAuditLog().snapshot());
    expect(html).toContain("0 refusal(s)");
    expect(html).toContain("No refusals recorded.");
  });
});

// ---- live daemon ----

const PORT = 4381; // token + tiny auth-failure limit
const OPEN_PORT = 4382;
const LIMIT_PORT = 4383; // token + tiny limit, short window (429 audit readable after it slides) // no token (loopback default): drive-by still audited
const TOKEN = "audit-test-token";
const WRONG = "wrong-secret-guess-value";
const tmpTracker = makeTmpTracker();
let server: ReturnType<typeof startDaemon> | null = null;
let openServer: ReturnType<typeof startDaemon> | null = null;
let limitServer: ReturnType<typeof startDaemon> | null = null;

beforeAll(() => {
  const workDir = tmpTracker.dir("ra-auth-audit-");
  server = startDaemon({ port: PORT, cwd: workDir, token: TOKEN, authFailureLimit: 5, authFailureWindowMs: 60_000 });
  openServer = startDaemon({ port: OPEN_PORT, cwd: workDir });
  limitServer = startDaemon({ port: LIMIT_PORT, cwd: workDir, token: TOKEN, authFailureLimit: 2, authFailureWindowMs: 400 });
});

afterAll(() => {
  server?.stop(true);
  openServer?.stop(true);
  limitServer?.stop(true);
  tmpTracker.cleanup();
});

const audit = async (port: number, headers: Record<string, string> = {}) => {
  const res = await fetch(`http://127.0.0.1:${port}/api/auth-audit`, { headers });
  return { res, body: (await res.json()) as any };
};
const authed = { authorization: `Bearer ${TOKEN}` };

describe("daemon auth-refusal audit (live)", () => {
  test("audit route is auth-gated; missing-token visits are not audited", async () => {
    const { res } = await audit(PORT);
    expect(res.status).toBe(401);
    for (let i = 0; i < 3; i++) await (await fetch(`http://127.0.0.1:${PORT}/api/state`)).text();
    const { res: okRes, body } = await audit(PORT, authed);
    expect(okRes.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.audit.total).toBe(0);
    expect(body.audit.entries).toEqual([]);
  });

  test("wrong tokens audited secret-free (header + ?token= forms); correct token not audited", async () => {
    const r1 = await fetch(`http://127.0.0.1:${PORT}/api/state`, { headers: { authorization: `Bearer ${WRONG}` } });
    expect(r1.status).toBe(401);
    await r1.text();
    const r2 = await fetch(`http://127.0.0.1:${PORT}/?token=${WRONG}`);
    expect(r2.status).toBe(401);
    await r2.text();
    const ok = await fetch(`http://127.0.0.1:${PORT}/api/state`, { headers: authed });
    expect(ok.status).toBe(200);
    await ok.text();

    const { body } = await audit(PORT, authed);
    expect(body.audit.total).toBe(2);
    expect(body.audit.totals["wrong-token"]).toBe(2);
    expect(body.audit.entries.map((e: any) => e.path)).toEqual(["/", "/api/state"]);
    const blob = JSON.stringify(body);
    expect(blob).not.toContain(WRONG);
    expect(blob).not.toContain(TOKEN);
    expect(blob).not.toContain("token=");
  });

  test("rate-limited attempts audited as their own kind", async () => {
    for (let i = 0; i < 2; i++) {
      const r = await fetch(`http://127.0.0.1:${LIMIT_PORT}/api/state`, { headers: { authorization: `Bearer ${WRONG}` } });
      expect(r.status).toBe(401);
      await r.text();
    }
    const limited = await fetch(`http://127.0.0.1:${LIMIT_PORT}/api/state`, { headers: { authorization: `Bearer ${WRONG}` } });
    expect(limited.status).toBe(429);
    await limited.text();
    // While limited even the audit route 429s a presented token;
    // after the window slides the audit shows all three refusals.
    const gated = await audit(LIMIT_PORT, authed);
    expect(gated.res.status).toBe(429);
    await new Promise((r) => setTimeout(r, 550));
    const { res, body } = await audit(LIMIT_PORT, authed);
    expect(res.status).toBe(200);
    // The gated audit read above was itself a rate-limited refusal.
    expect(body.audit.totals).toEqual({ "wrong-token": 2, "rate-limited": 2, "drive-by": 0 });
    expect(body.audit.entries[0].kind).toBe("rate-limited");
    expect(body.audit.entries[0].path).toBe("/api/auth-audit");
    expect(JSON.stringify(body)).not.toContain(WRONG);
  });

  test("drive-by refusals audited by category on the open daemon, raw headers never stored", async () => {
    const evil = "evil-audit-probe.example";
    const r1 = await fetch(`http://127.0.0.1:${OPEN_PORT}/api/state`, { headers: { host: evil } });
    expect(r1.status).toBe(403);
    await r1.text();
    const r2 = await fetch(`http://127.0.0.1:${OPEN_PORT}/api/run`, {
      method: "POST",
      headers: { origin: `https://${evil}`, "content-type": "text/plain" },
      body: "x",
    });
    expect(r2.status).toBe(403);
    await r2.text();

    const { res, body } = await audit(OPEN_PORT);
    expect(res.status).toBe(200);
    expect(body.audit.total).toBe(2);
    expect(body.audit.totals["drive-by"]).toBe(2);
    expect(body.audit.entries.map((e: any) => e.category)).toEqual(["cross-origin", "untrusted-host"]);
    expect(JSON.stringify(body)).not.toContain(evil);
  });

  test("Board state + advanced HTML carry the audit; starter surface has no audit jargon section", async () => {
    const stateRes = await fetch(`http://127.0.0.1:${OPEN_PORT}/api/board`);
    const state = (await stateRes.json()) as any;
    expect(state.authAudit.total).toBe(2);
    const adv = await (await fetch(`http://127.0.0.1:${OPEN_PORT}/?mode=advanced`)).text();
    expect(adv).toContain('id="auth-audit-section"');
    expect(adv).toContain("Sign-in guard");
    expect(adv).toContain("2 refusal(s) since this daemon started");
    expect(adv).toContain("Drive-by refused");
    expect(adv).not.toContain("evil-audit-probe");
    // Section lives inside #advanced-mode (CSS-hidden in starter).
    expect(adv.indexOf('id="advanced-mode"')).toBeLessThan(adv.indexOf('id="auth-audit-section"'));
  });

  test("audit route method gate: POST 405 + Allow, OPTIONS 204", async () => {
    const post = await fetch(`http://127.0.0.1:${OPEN_PORT}/api/auth-audit`, { method: "POST" });
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toContain("GET");
    await post.text();
    const opt = await fetch(`http://127.0.0.1:${OPEN_PORT}/api/auth-audit`, { method: "OPTIONS" });
    expect(opt.status).toBe(204);
    await opt.text();
    const head = await fetch(`http://127.0.0.1:${OPEN_PORT}/api/auth-audit`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });
});
