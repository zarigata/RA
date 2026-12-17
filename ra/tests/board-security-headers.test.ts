// tests/board-security-headers.test.ts — P9 Board/daemon security
// response headers (2026-12-15): no CSP / nosniff / frame /
// referrer / permissions headers existed anywhere in ra/src/server/,
// so the Board could be framed (clickjacking over Run/approval),
// MIME-sniffed, and the token-bearing `?token=` URL could leak via
// Referer. Every daemon response now carries the static set,
// stamped outermost in the fetch chain — errors, HEAD/OPTIONS/304,
// gzip variants, and the SSE stream included; no route can bypass.
// CSP script/style sources are sha256 hashes of the Board's
// inline <script>s (theme init + client) + inline <style> —
// board-csp-hash.test.ts recomputes them from rendered HTML);
// everything else is locked down, no 'unsafe-inline'. No HSTS (loopback http by design),
// no CORS (same-origin only).

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { request } from "node:http";
import { SECURITY_HEADERS, startDaemon, withSecurityHeaders } from "../src/server/daemon.ts";
import { BOARD_CSS, CLIENT_JS, THEME_INIT_JS } from "../src/server/web.ts";

const hashSource = (block: string) =>
  `'sha256-${new Bun.CryptoHasher("sha256").update(block).digest("base64")}'`;

const EXPECTED: Record<string, string> = {
  "content-security-policy":
    `default-src 'none'; script-src ${hashSource(CLIENT_JS)} ${hashSource(THEME_INIT_JS)}; style-src ${hashSource(BOARD_CSS)}; ` +
    "connect-src 'self'; img-src 'self'; object-src 'none'; base-uri 'self'; " +
    "form-action 'self'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "permissions-policy":
    "camera=(), microphone=(), geolocation=(), payment=(), usb=(), " +
    "accelerometer=(), gyroscope=(), magnetometer=()",
  "cross-origin-resource-policy": "same-origin",
};

function expectSecurityHeaders(headers: Record<string, string | string[] | undefined>, label: string) {
  for (const [name, value] of Object.entries(EXPECTED)) {
    expect(headers[name], `${label}: ${name}`).toBe(value);
  }
  // Deliberate absences: HSTS would be wrong on loopback http,
  // CORS would contradict same-origin-only.
  expect(headers["strict-transport-security"], `${label}: no HSTS`).toBeUndefined();
  expect(headers["access-control-allow-origin"], `${label}: no CORS`).toBeUndefined();
}

describe("SECURITY_HEADERS set (unit)", () => {
  test("exact static set, lowercase-normalised", () => {
    const normalised = Object.fromEntries(
      Object.entries(SECURITY_HEADERS).map(([k, v]) => [k.toLowerCase(), v]),
    );
    expect(normalised).toEqual(EXPECTED);
  });
  test("CSP locks down everything except the hashed inline script/style the Board needs", () => {
    const csp = SECURITY_HEADERS["Content-Security-Policy"]!;
    for (const directive of [
      "default-src 'none'",
      "connect-src 'self'",
      "img-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ]) {
      expect(csp).toContain(directive);
    }
    // No wildcard / scheme-wide sources anywhere.
    expect(csp).not.toContain("*");
    expect(csp).not.toContain("http:");
    expect(csp).not.toContain("https:");
    expect(csp).not.toContain("data:");
    expect(csp).not.toContain("blob:");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toContain("'unsafe-inline'");
  });
  test("withSecurityHeaders overwrites handler-set values, preserves status/body/others", async () => {
    const res = withSecurityHeaders(
      new Response("hello", {
        status: 418,
        headers: { "Content-Type": "text/plain", "X-Frame-Options": "SAMEORIGIN", "Content-Security-Policy": "default-src *" },
      }),
    );
    expect(res.status).toBe(418);
    expect(res.headers.get("content-type")).toBe("text/plain");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("content-security-policy")).toBe(EXPECTED["content-security-policy"]);
    expect(await res.text()).toBe("hello");
  });
  test("withSecurityHeaders passes a stream body through unread (SSE shape)", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode("event: state\ndata: {}\n\n"));
        c.close();
      },
    });
    const res = withSecurityHeaders(
      new Response(stream, { headers: { "Content-Type": "text/event-stream" } }),
    );
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.text()).toContain("event: state");
  });
});

// Live daemon: raw HTTP so no client cache hides the wire behaviour.
const PORT = 4346;
const TOKEN_PORT = 4347;
const TOKEN = "security-headers-test-token-0123456789";
let server: ReturnType<typeof startDaemon> | null = null;
let tokenServer: ReturnType<typeof startDaemon> | null = null;
beforeAll(() => {
  server = startDaemon({ port: PORT });
  tokenServer = startDaemon({ port: TOKEN_PORT, token: TOKEN });
});
afterAll(() => {
  server?.stop(true);
  tokenServer?.stop(true);
});

function raw(
  method: string,
  path: string,
  headers: Record<string, string> = {},
  port = PORT,
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, path, method, headers }, (resp) => {
      const chunks: Buffer[] = [];
      resp.on("data", (c) => chunks.push(c as Buffer));
      resp.on("end", () =>
        resolve({ status: resp.statusCode ?? 0, headers: resp.headers, body: Buffer.concat(chunks).toString("utf-8") }),
      );
    });
    r.on("error", reject);
    r.end();
  });
}

/** SSE: read headers + first event, then destroy — never hang. */
function rawSse(
  path: string,
  port = PORT,
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; firstChunk: string }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, path, method: "GET" }, (resp) => {
      resp.once("data", (c) => {
        resolve({ status: resp.statusCode ?? 0, headers: resp.headers, firstChunk: (c as Buffer).toString("utf-8") });
        r.destroy();
      });
    });
    r.on("error", (e) => {
      // Destroy after resolve also lands here on some runtimes.
      if ((e as NodeJS.ErrnoException).code !== "ECONNRESET") reject(e);
    });
    r.end();
  });
}

describe("daemon security headers (live)", () => {
  test("Board page and API routes carry the full set", async () => {
    const board = await raw("GET", "/");
    expect(board.status).toBe(200);
    expectSecurityHeaders(board.headers, "GET /");
    const api = await raw("GET", "/api/board");
    expect(api.status).toBe(200);
    expectSecurityHeaders(api.headers, "GET /api/board");
    const health = await raw("GET", "/health");
    expect(health.status).toBe(200);
    expectSecurityHeaders(health.headers, "GET /health");
  });
  test("errors carry the set: 404 unknown, 405 wrong verb, 400 bad input", async () => {
    const notFound = await raw("GET", "/no-such-route");
    expect(notFound.status).toBe(404);
    expectSecurityHeaders(notFound.headers, "404");
    const wrongVerb = await raw("GET", "/api/promptup");
    expect(wrongVerb.status).toBe(405);
    expectSecurityHeaders(wrongVerb.headers, "405");
    const bad = await raw("GET", "/api/diff");
    expect(bad.status).toBe(400);
    expectSecurityHeaders(bad.headers, "400");
  });
  test("401 (token server, no token) and 403 (drive-by Origin) carry the set", async () => {
    const unauth = await raw("GET", "/", {}, TOKEN_PORT);
    expect(unauth.status).toBe(401);
    expectSecurityHeaders(unauth.headers, "401");
    const driveBy = await raw("POST", "/api/run", { Origin: "https://evil.example" });
    expect(driveBy.status).toBe(403);
    expectSecurityHeaders(driveBy.headers, "403 drive-by");
    const rebind = await raw("GET", "/", { Host: "evil.example" });
    expect(rebind.status).toBe(403);
    expectSecurityHeaders(rebind.headers, "403 rebind");
  });
  test("OPTIONS 204 and HEAD carry the set; HEAD parity with GET", async () => {
    const options = await raw("OPTIONS", "/");
    expect(options.status).toBe(204);
    expectSecurityHeaders(options.headers, "OPTIONS /");
    const head = await raw("HEAD", "/");
    expect(head.status).toBe(200);
    expect(head.body).toBe("");
    expectSecurityHeaders(head.headers, "HEAD /");
    const headError = await raw("HEAD", "/no-such-route");
    expect(headError.status).toBe(404);
    expectSecurityHeaders(headError.headers, "HEAD 404");
  });
  test("304 conditional and gzip variant carry the set", async () => {
    const first = await raw("GET", "/api/harness");
    expect(first.status).toBe(200);
    const etag = first.headers["etag"];
    expect(typeof etag).toBe("string");
    const conditional = await raw("GET", "/api/harness", { "If-None-Match": etag as string });
    expect(conditional.status).toBe(304);
    expectSecurityHeaders(conditional.headers, "304");
    const gz = await raw("GET", "/", { "Accept-Encoding": "gzip" });
    expect(gz.status).toBe(200);
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expectSecurityHeaders(gz.headers, "gzip /");
  });
  test("SSE stream carries the set and still streams", async () => {
    const sse = await rawSse("/api/events");
    expect(sse.status).toBe(200);
    expect(sse.headers["content-type"]).toContain("text/event-stream");
    expectSecurityHeaders(sse.headers, "SSE /api/events");
    expect(sse.firstChunk).toContain("event: state");
    const headSse = await raw("HEAD", "/api/events");
    expect(headSse.status).toBe(200);
    expectSecurityHeaders(headSse.headers, "HEAD /api/events");
  });
  test("token-in-URL response: cookie still set, referrer policy still no-referrer", async () => {
    const res = await raw("GET", `/?token=${TOKEN}`, {}, TOKEN_PORT);
    expect(res.status).toBe(200);
    expect(String(res.headers["set-cookie"])).toContain("ra_token=");
    expectSecurityHeaders(res.headers, "GET /?token=");
  });
  test("hostile reflected input cannot inject or alter headers", async () => {
    // CRLF / quote junk in path + query + headers: values stay the
    // static set, byte for byte, whatever the route answers.
    const junk = encodeURIComponent('"\r\nX-Injected: yes');
    for (const path of [`/nope?q=${junk}`, `/api/workflow-compare?a=${junk}&b=x`, `/${junk}`]) {
      const res = await raw("GET", path, { "X-Test": junk });
      expect(res.headers["x-injected"], path).toBeUndefined();
      expectSecurityHeaders(res.headers, `hostile ${path}`);
    }
    const post = await raw("POST", `/api/promptup?q=${junk}`, { Origin: `https://evil.example/${junk}` });
    expect(post.headers["x-injected"]).toBeUndefined();
    expectSecurityHeaders(post.headers, "hostile origin");
  });
});
