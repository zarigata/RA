// tests/board-gzip.test.ts — P9 Board/daemon gzip compression
// (2026-12-15): the daemon never compressed, so every Board load paid
// full bytes (HTML measured 313,165 B identity, 61,114 B gzipped;
// /api/board 45,121 B -> 5,761 B) — worst on the remote Board.
// GET 200 HTML/JSON >= 1 KiB gzips when the client accepts it;
// SSE, small bodies, errors, and non-GET stay identity.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { request } from "node:http";
import { acceptsGzip, maybeGzip, startDaemon, GZIP_MIN_BYTES } from "../src/server/daemon.ts";

const bigHtml = "<!doctype html><title>RA Board</title>" + "<p>stone and brass</p>".repeat(200);
const bigJson = JSON.stringify({ rows: Array.from({ length: 200 }, (_, i) => ({ i, name: "row" })) });

function req(headers: Record<string, string> = {}, method = "GET"): Request {
  return new Request("http://127.0.0.1/", { method, headers });
}
function res(body: string, type = "text/html; charset=utf-8", status = 200, extra: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { "Content-Type": type, ...extra } });
}
async function gunzipText(r: Response): Promise<string> {
  return new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await r.arrayBuffer())));
}

describe("acceptsGzip", () => {
  test("plain, list, and star forms accept", () => {
    expect(acceptsGzip("gzip")).toBe(true);
    expect(acceptsGzip("gzip, deflate, br")).toBe(true);
    expect(acceptsGzip("deflate, gzip;q=0.5")).toBe(true);
    expect(acceptsGzip("*")).toBe(true);
    expect(acceptsGzip("GZIP")).toBe(true);
  });
  test("refusals and junk do not accept", () => {
    expect(acceptsGzip(null)).toBe(false);
    expect(acceptsGzip("")).toBe(false);
    expect(acceptsGzip("deflate")).toBe(false);
    expect(acceptsGzip("gzip;q=0")).toBe(false);
    expect(acceptsGzip("gzip;q=0, *")).toBe(false); // explicit refusal wins over star
    expect(acceptsGzip("*;q=0")).toBe(false);
    expect(acceptsGzip("gzip;q=banana")).toBe(false);
    expect(acceptsGzip("xgzip")).toBe(false);
  });
});

describe("maybeGzip", () => {
  test("big HTML gzips, round-trips byte-equal, and shrinks", async () => {
    const out = await maybeGzip(req({ "Accept-Encoding": "gzip" }), res(bigHtml));
    expect(out.headers.get("Content-Encoding")).toBe("gzip");
    expect(out.headers.get("Vary")).toContain("Accept-Encoding");
    expect(out.headers.get("Content-Type")).toContain("text/html");
    const wire = await out.clone().arrayBuffer();
    expect(wire.byteLength).toBeLessThan(bigHtml.length / 2);
    expect(await gunzipText(out)).toBe(bigHtml);
  });
  test("big JSON gzips and round-trips", async () => {
    const out = await maybeGzip(req({ "Accept-Encoding": "gzip" }), res(bigJson, "application/json"));
    expect(out.headers.get("Content-Encoding")).toBe("gzip");
    expect(await gunzipText(out)).toBe(bigJson);
  });
  test("unicode body round-trips exactly", async () => {
    const body = "<p>𓂀 brass — ünïcode ✓</p>".repeat(100);
    const out = await maybeGzip(req({ "Accept-Encoding": "gzip" }), res(body));
    expect(await gunzipText(out)).toBe(body);
  });
  test("no Accept-Encoding stays identity, same response object", async () => {
    const original = res(bigHtml);
    expect(await maybeGzip(req(), original)).toBe(original);
    expect(await maybeGzip(req({ "Accept-Encoding": "deflate" }), original)).toBe(original);
    expect(await maybeGzip(req({ "Accept-Encoding": "gzip;q=0" }), original)).toBe(original);
  });
  test("small bodies stay identity (below and at threshold edge)", async () => {
    const small = res('{"ok":true}', "application/json");
    const out = await maybeGzip(req({ "Accept-Encoding": "gzip" }), small);
    expect(out.headers.get("Content-Encoding")).toBeNull();
    expect(await out.text()).toBe('{"ok":true}');
    const justUnder = "x".repeat(GZIP_MIN_BYTES - 1);
    const out2 = await maybeGzip(req({ "Accept-Encoding": "gzip" }), res(justUnder));
    expect(out2.headers.get("Content-Encoding")).toBeNull();
    expect(await out2.text()).toBe(justUnder);
  });
  test("SSE, errors, non-GET, and pre-encoded pass through untouched", async () => {
    const sse = res("event: state\ndata: " + "x".repeat(5000), "text/event-stream");
    expect(await maybeGzip(req({ "Accept-Encoding": "gzip" }), sse)).toBe(sse);
    const err = res(bigHtml, "text/html", 500);
    expect(await maybeGzip(req({ "Accept-Encoding": "gzip" }), err)).toBe(err);
    const post = res(bigJson, "application/json");
    expect(await maybeGzip(req({ "Accept-Encoding": "gzip" }, "POST"), post)).toBe(post);
    const pre = res(bigHtml, "text/html", 200, { "Content-Encoding": "br" });
    expect(await maybeGzip(req({ "Accept-Encoding": "gzip" }), pre)).toBe(pre);
  });
  test("Set-Cookie and other headers survive compression", async () => {
    const out = await maybeGzip(
      req({ "Accept-Encoding": "gzip" }),
      res(bigHtml, "text/html", 200, { "Set-Cookie": "ra_token=abc; HttpOnly", "X-Test": "1" }),
    );
    expect(out.headers.get("Content-Encoding")).toBe("gzip");
    expect(out.headers.get("Set-Cookie")).toContain("ra_token=abc");
    expect(out.headers.get("X-Test")).toBe("1");
  });
  test("huge body compresses and round-trips", async () => {
    const huge = "<div>row</div>".repeat(100_000); // ~1.4 MB
    const out = await maybeGzip(req({ "Accept-Encoding": "gzip" }), res(huge));
    expect(out.headers.get("Content-Encoding")).toBe("gzip");
    expect(await gunzipText(out)).toBe(huge);
  });
});

// Live daemon: raw HTTP so nothing transparently decompresses for us.
const PORT = 4341;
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

describe("daemon gzip (live)", () => {
  test("Board HTML gzips on request and matches identity bytes", async () => {
    const identity = await rawGet("/");
    expect(identity.status).toBe(200);
    expect(identity.headers["content-encoding"]).toBeUndefined();
    expect(identity.body.length).toBeGreaterThan(50_000); // the real Board page
    const gz = await rawGet("/", { "Accept-Encoding": "gzip" });
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expect(gz.headers["vary"]).toContain("Accept-Encoding");
    expect(gz.body.length).toBeLessThan(identity.body.length / 2);
    // Two renders differ (timestamps), so pin shape + size parity here;
    // byte-equal round-trip is pinned in the maybeGzip unit tests.
    const plain = Buffer.from(Bun.gunzipSync(new Uint8Array(gz.body)));
    expect(plain.toString().toLowerCase()).toContain("<!doctype html>");
    expect(Math.abs(plain.length - identity.body.length)).toBeLessThan(identity.body.length / 100);
  });
  test("/api/board JSON gzips on request", async () => {
    const gz = await rawGet("/api/board", { "Accept-Encoding": "gzip" });
    expect(gz.headers["content-encoding"]).toBe("gzip");
    const parsed = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(gz.body))));
    expect(typeof parsed).toBe("object");
  });
  test("gzip;q=0 gets identity; /health stays identity (small)", async () => {
    const refused = await rawGet("/", { "Accept-Encoding": "gzip;q=0" });
    expect(refused.headers["content-encoding"]).toBeUndefined();
    const health = await rawGet("/health", { "Accept-Encoding": "gzip" });
    expect(health.headers["content-encoding"]).toBeUndefined();
    expect(JSON.parse(health.body.toString()).ok).toBe(true);
  });
  test("SSE stream is never compressed", async () => {
    const first = await new Promise<{ headers: Record<string, string | string[] | undefined>; chunk: string }>((resolve, reject) => {
      const r = request({ host: "127.0.0.1", port: PORT, path: "/api/events", headers: { "Accept-Encoding": "gzip" } }, (resp) => {
        resp.once("data", (c) => {
          resolve({ headers: resp.headers, chunk: (c as Buffer).toString() });
          r.destroy();
        });
      });
      r.on("error", reject);
      r.end();
    });
    expect(first.headers["content-type"]).toContain("text/event-stream");
    expect(first.headers["content-encoding"]).toBeUndefined();
    expect(first.chunk).toContain("event: state");
  });
});
