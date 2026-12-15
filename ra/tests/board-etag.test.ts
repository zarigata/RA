// tests/board-etag.test.ts — P9 Board/daemon conditional requests
// (2026-12-15): no ETag/If-None-Match/304 existed and Board HTML/JSON
// carried no Cache-Control, so every reload re-sent the full body
// (even gzipped, ~61 KB Board / ~5.8 KB /api/board) when nothing had
// changed. GET 200 HTML/JSON now carries a weak ETag +
// `Cache-Control: private, no-cache`; a matching If-None-Match
// answers a bodyless 304. SSE, errors, non-GET, pre-encoded,
// Set-Cookie-bearing, and no-store responses pass through untouched.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { request } from "node:http";
import { ifNoneMatchMatches, maybeGzip, maybeNotModified, startDaemon, weakEtag } from "../src/server/daemon.ts";

const html = "<!doctype html><title>RA Board</title>" + "<p>stone and brass</p>".repeat(200);
const json = JSON.stringify({ rows: Array.from({ length: 200 }, (_, i) => ({ i, name: "row" })) });

function req(headers: Record<string, string> = {}, method = "GET"): Request {
  return new Request("http://127.0.0.1/", { method, headers });
}
function res(body: string, type = "text/html; charset=utf-8", status = 200, extra: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { "Content-Type": type, ...extra } });
}

describe("weakEtag + ifNoneMatchMatches", () => {
  test("etag is weak, length-prefixed, stable, and body-sensitive", () => {
    const a = weakEtag(new TextEncoder().encode("abc"));
    expect(a).toMatch(/^W\/"3-[0-9a-f]{32}"$/);
    expect(weakEtag(new TextEncoder().encode("abc"))).toBe(a);
    expect(weakEtag(new TextEncoder().encode("abd"))).not.toBe(a);
    expect(weakEtag(new Uint8Array(0))).toMatch(/^W\/"0-[0-9a-f]{32}"$/);
  });
  test("exact, strong-form, list, and star match; junk does not", () => {
    const etag = weakEtag(new TextEncoder().encode("abc"));
    expect(ifNoneMatchMatches(etag, etag)).toBe(true);
    expect(ifNoneMatchMatches(etag.slice(2), etag)).toBe(true); // strong form, weak comparison
    expect(ifNoneMatchMatches(`W/"nope", ${etag}`, etag)).toBe(true);
    expect(ifNoneMatchMatches("*", etag)).toBe(true);
    expect(ifNoneMatchMatches('W/"nope"', etag)).toBe(false);
    expect(ifNoneMatchMatches("", etag)).toBe(false);
    expect(ifNoneMatchMatches(null, etag)).toBe(false);
    expect(ifNoneMatchMatches("not a tag at all", etag)).toBe(false);
    expect(ifNoneMatchMatches(",, ,", etag)).toBe(false);
  });
  test("hostile oversized header is ignored whole, even with a match inside", () => {
    const etag = weakEtag(new TextEncoder().encode("abc"));
    expect(ifNoneMatchMatches(`${etag},` + "x".repeat(100_000), etag)).toBe(false);
  });
});

describe("maybeNotModified", () => {
  test("200 HTML gains ETag + private no-cache + Vary, body intact", async () => {
    const out = await maybeNotModified(req(), res(html));
    expect(out.status).toBe(200);
    expect(out.headers.get("ETag")).toMatch(/^W\/"\d+-[0-9a-f]{32}"$/);
    expect(out.headers.get("Cache-Control")).toBe("private, no-cache");
    expect(out.headers.get("Vary")).toContain("Accept-Encoding");
    expect(await out.text()).toBe(html);
  });
  test("matching If-None-Match answers bodyless 304 keeping validators", async () => {
    const first = await maybeNotModified(req(), res(json, "application/json"));
    const etag = first.headers.get("ETag")!;
    const out = await maybeNotModified(req({ "If-None-Match": etag }), res(json, "application/json"));
    expect(out.status).toBe(304);
    expect(await out.text()).toBe("");
    expect(out.headers.get("ETag")).toBe(etag);
    expect(out.headers.get("Cache-Control")).toBe("private, no-cache");
  });
  test("changed body does not match the old etag", async () => {
    const first = await maybeNotModified(req(), res(json, "application/json"));
    const etag = first.headers.get("ETag")!;
    const out = await maybeNotModified(req({ "If-None-Match": etag }), res(json + " ", "application/json"));
    expect(out.status).toBe(200);
    expect(out.headers.get("ETag")).not.toBe(etag);
  });
  test("unicode and huge bodies hash and 304 correctly", async () => {
    for (const body of ["<p>𓂀 brass — ünïcode ✓</p>".repeat(100), "<div>row</div>".repeat(100_000)]) {
      const first = await maybeNotModified(req(), res(body));
      const etag = first.headers.get("ETag")!;
      const out = await maybeNotModified(req({ "If-None-Match": etag }), res(body));
      expect(out.status).toBe(304);
    }
  });
  test("handler-set ETag and Cache-Control are respected", async () => {
    const out = await maybeNotModified(
      req({ "If-None-Match": 'W/"handler-tag"' }),
      res(html, "text/html", 200, { ETag: 'W/"handler-tag"', "Cache-Control": "private, max-age=60" }),
    );
    expect(out.status).toBe(304);
    expect(out.headers.get("Cache-Control")).toBe("private, max-age=60");
  });
  test("SSE, errors, non-GET, pre-encoded, cookie, no-store pass through untouched", async () => {
    const etag = weakEtag(new TextEncoder().encode(html));
    const cases: Array<[Request, Response]> = [
      [req({ "If-None-Match": "*" }), res("event: state\ndata: x", "text/event-stream")],
      [req({ "If-None-Match": "*" }), res(html, "text/html", 401)],
      [req({ "If-None-Match": "*" }), res(html, "text/html", 500)],
      [req({ "If-None-Match": etag }, "POST"), res(json, "application/json")],
      [req({ "If-None-Match": "*" }), res(html, "text/html", 200, { "Content-Encoding": "gzip" })],
      [req({ "If-None-Match": "*" }), res(html, "text/html", 200, { "Set-Cookie": "ra_token=abc; HttpOnly" })],
      [req({ "If-None-Match": "*" }), res(html, "text/html", 200, { "Cache-Control": "no-store" })],
    ];
    for (const [r, original] of cases) {
      expect(await maybeNotModified(r, original)).toBe(original);
    }
  });
  test("gzip chain: ETag survives compression; 304 is never gzipped", async () => {
    const r = req({ "Accept-Encoding": "gzip" });
    const out = await maybeGzip(r, await maybeNotModified(r, res(html)));
    expect(out.headers.get("Content-Encoding")).toBe("gzip");
    expect(out.headers.get("Vary")).toBe("Accept-Encoding"); // never duplicated by the chain
    const etag = out.headers.get("ETag")!;
    expect(etag).toMatch(/^W\//);
    const r2 = req({ "Accept-Encoding": "gzip", "If-None-Match": etag });
    const notModified = await maybeGzip(r2, await maybeNotModified(r2, res(html)));
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get("Content-Encoding")).toBeNull();
    expect(await notModified.text()).toBe("");
  });
});

// Live daemon: raw HTTP so no client cache hides the wire behaviour.
const PORT = 4342;
let server: ReturnType<typeof startDaemon> | null = null;
beforeAll(() => {
  server = startDaemon({ port: PORT });
});
afterAll(() => {
  server?.stop(true);
});

function rawGet(path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port: PORT, path, headers }, (resp) => {
      const chunks: Buffer[] = [];
      resp.on("data", (c) => chunks.push(c as Buffer));
      resp.on("end", () => resolve({ status: resp.statusCode ?? 0, headers: resp.headers, body: Buffer.concat(chunks) }));
    });
    r.on("error", reject);
    r.end();
  });
}

describe("daemon conditional requests (live)", () => {
  test("stable /api/harness revalidates to a bodyless 304", async () => {
    const first = await rawGet("/api/harness");
    expect(first.status).toBe(200);
    expect(first.body.length).toBeGreaterThan(1000);
    const etag = first.headers["etag"] as string;
    expect(etag).toMatch(/^W\//);
    expect(first.headers["cache-control"]).toBe("private, no-cache");
    const second = await rawGet("/api/harness", { "If-None-Match": etag });
    expect(second.status).toBe(304);
    expect(second.body.length).toBe(0);
    expect(second.headers["etag"]).toBe(etag);
    const stale = await rawGet("/api/harness", { "If-None-Match": 'W/"0-deadbeef"' });
    expect(stale.status).toBe(200);
    expect(stale.body.length).toBe(first.body.length);
  });
  test("Board HTML carries validators; gzip keeps the same weak ETag", async () => {
    const identity = await rawGet("/");
    expect(identity.status).toBe(200);
    expect(identity.headers["etag"]).toMatch(/^W\//);
    expect(identity.headers["cache-control"]).toBe("private, no-cache");
    const gz = await rawGet("/api/harness", { "Accept-Encoding": "gzip" });
    expect(gz.headers["content-encoding"]).toBe("gzip");
    const plain = await rawGet("/api/harness");
    expect(gz.headers["etag"]).toBe(plain.headers["etag"]); // weak tag shared across encodings
    const revalidated = await rawGet("/api/harness", { "Accept-Encoding": "gzip", "If-None-Match": gz.headers["etag"] as string });
    expect(revalidated.status).toBe(304);
    expect(revalidated.body.length).toBe(0);
  });
  test("errors and SSE never 304", async () => {
    const missing = await rawGet("/no-such-route", { "If-None-Match": "*" });
    expect(missing.status).toBe(404);
    const first = await new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; chunk: string }>((resolve, reject) => {
      const r = request({ host: "127.0.0.1", port: PORT, path: "/api/events", headers: { "If-None-Match": "*" } }, (resp) => {
        resp.once("data", (c) => {
          resolve({ status: resp.statusCode ?? 0, headers: resp.headers, chunk: (c as Buffer).toString() });
          r.destroy();
        });
      });
      r.on("error", reject);
      r.end();
    });
    expect(first.status).toBe(200);
    expect(first.headers["content-type"]).toContain("text/event-stream");
    expect(first.headers["etag"]).toBeUndefined();
    expect(first.chunk).toContain("event: state");
  });
});
