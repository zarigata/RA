// tests/board-head.test.ts — P9 Board/daemon HEAD support
// (2026-12-15): HEAD 404'd on every route, so health-checkers,
// monitors, and caches probing the Board/daemon saw a false
// "not found" and fell back to full GETs. HEAD now mirrors GET —
// same status/headers (ETag, Cache-Control, negotiated gzip,
// Content-Length of the would-be body), empty body; 304 on a
// matching If-None-Match; errors keep their status bodyless;
// HEAD /api/events returns SSE headers without subscribing.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { request } from "node:http";
import { maybeGzip, maybeNotModified, startDaemon, stripBodyForHead } from "../src/server/daemon.ts";

const html = "<!doctype html><title>RA Board</title>" + "<p>stone and brass</p>".repeat(200);

function req(headers: Record<string, string> = {}, method = "HEAD"): Request {
  return new Request("http://127.0.0.1/", { method, headers });
}
function res(body: string, type = "text/html; charset=utf-8", status = 200, extra: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { "Content-Type": type, ...extra } });
}

describe("stripBodyForHead", () => {
  test("HEAD: empty body, Content-Length names the GET body, headers kept", async () => {
    const out = await stripBodyForHead(req(), res(html, "text/html; charset=utf-8", 200, { ETag: 'W/"x"' }));
    expect(out.status).toBe(200);
    expect(out.headers.get("Content-Length")).toBe(String(new TextEncoder().encode(html).byteLength));
    expect(out.headers.get("ETag")).toBe('W/"x"');
    expect(out.headers.get("Content-Type")).toContain("text/html");
    expect(await out.text()).toBe("");
  });
  test("non-HEAD passes through untouched (same object)", async () => {
    const original = res(html);
    expect(await stripBodyForHead(req({}, "GET"), original)).toBe(original);
    expect(await stripBodyForHead(req({}, "POST"), res(html))).not.toBe(original);
  });
  test("304 and 204 stay bodyless with headers, no invented length", async () => {
    const notModified = await stripBodyForHead(req(), new Response(null, { status: 304, headers: { ETag: 'W/"x"' } }));
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get("ETag")).toBe('W/"x"');
    expect(await notModified.text()).toBe("");
    const noContent = await stripBodyForHead(req(), new Response(null, { status: 204 }));
    expect(noContent.status).toBe(204);
    expect(await noContent.text()).toBe("");
  });
  test("error status is kept, body stripped, length honest", async () => {
    const body = JSON.stringify({ error: "not found" });
    const out = await stripBodyForHead(req(), res(body, "application/json", 404));
    expect(out.status).toBe(404);
    expect(out.headers.get("Content-Length")).toBe(String(body.length));
    expect(await out.text()).toBe("");
  });
  test("SSE stream is cancelled, never read (no hang), no Content-Length", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("event: state\ndata: {}\n\n"));
      },
      cancel() {
        cancelled = true;
      },
    });
    const out = await stripBodyForHead(
      req(),
      new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } }),
    );
    expect(out.status).toBe(200);
    expect(out.headers.get("Content-Type")).toContain("text/event-stream");
    expect(out.headers.get("Content-Length")).toBeNull();
    expect(await out.text()).toBe("");
    expect(cancelled).toBe(true);
  });
  test("full chain: HEAD negotiates gzip + ETag like GET, then strips", async () => {
    const r = req({ "Accept-Encoding": "gzip" });
    const out = await stripBodyForHead(r, await maybeGzip(r, await maybeNotModified(r, res(html))));
    expect(out.headers.get("Content-Encoding")).toBe("gzip");
    expect(out.headers.get("ETag")).toMatch(/^W\//);
    expect(out.headers.get("Cache-Control")).toBe("private, no-cache");
    const gzLength = Number(out.headers.get("Content-Length"));
    expect(gzLength).toBeGreaterThan(0);
    expect(gzLength).toBeLessThan(html.length); // compressed length, not identity
    expect(await out.text()).toBe("");
    // Matching If-None-Match on HEAD answers 304 through the chain.
    const r2 = req({ "If-None-Match": out.headers.get("ETag")! });
    const notModified = await stripBodyForHead(r2, await maybeGzip(r2, await maybeNotModified(r2, res(html))));
    expect(notModified.status).toBe(304);
    expect(await notModified.text()).toBe("");
  });
});

// Live daemon: raw HTTP so no client cache hides the wire behaviour.
const PORT = 4343;
let server: ReturnType<typeof startDaemon> | null = null;
beforeAll(() => {
  server = startDaemon({ port: PORT });
});
afterAll(() => {
  server?.stop(true);
});

function raw(method: string, path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port: PORT, path, method, headers }, (resp) => {
      const chunks: Buffer[] = [];
      resp.on("data", (c) => chunks.push(c as Buffer));
      resp.on("end", () => resolve({ status: resp.statusCode ?? 0, headers: resp.headers, body: Buffer.concat(chunks) }));
    });
    r.on("error", reject);
    r.end();
  });
}

describe("daemon HEAD (live)", () => {
  test("HEAD /api/harness mirrors GET headers, empty body, honest length", async () => {
    const get = await raw("GET", "/api/harness");
    const head = await raw("HEAD", "/api/harness");
    expect(head.status).toBe(200);
    expect(head.body.length).toBe(0);
    expect(head.headers["content-type"]).toBe(get.headers["content-type"]);
    expect(head.headers["etag"]).toBe(get.headers["etag"]);
    expect(head.headers["cache-control"]).toBe("private, no-cache");
    expect(Number(head.headers["content-length"])).toBe(get.body.length);
  });
  test("HEAD / (Board HTML) and HEAD /health answer 200 bodyless", async () => {
    const board = await raw("HEAD", "/");
    expect(board.status).toBe(200);
    expect(board.headers["content-type"]).toContain("text/html");
    expect(board.headers["etag"]).toMatch(/^W\//);
    expect(Number(board.headers["content-length"])).toBeGreaterThan(1000);
    expect(board.body.length).toBe(0);
    const health = await raw("HEAD", "/health");
    expect(health.status).toBe(200);
    expect(health.body.length).toBe(0);
    expect(Number(health.headers["content-length"])).toBeGreaterThan(0);
  });
  test("HEAD negotiates gzip and revalidates to 304", async () => {
    const gzHead = await raw("HEAD", "/api/harness", { "Accept-Encoding": "gzip" });
    const gzGet = await raw("GET", "/api/harness", { "Accept-Encoding": "gzip" });
    expect(gzHead.headers["content-encoding"]).toBe("gzip");
    expect(Number(gzHead.headers["content-length"])).toBe(gzGet.body.length);
    expect(gzHead.body.length).toBe(0);
    const revalidated = await raw("HEAD", "/api/harness", { "If-None-Match": gzHead.headers["etag"] as string });
    expect(revalidated.status).toBe(304);
    expect(revalidated.body.length).toBe(0);
  });
  test("HEAD errors keep status bodyless; POST-only routes stay unreachable", async () => {
    const missing = await raw("HEAD", "/no-such-route");
    expect(missing.status).toBe(404);
    expect(missing.body.length).toBe(0);
    // /api/run is GET status + POST launch; HEAD reads status only.
    const runStatus = await raw("HEAD", "/api/run");
    expect(runStatus.status).toBe(200);
    expect(runStatus.body.length).toBe(0);
    // PromptUp is POST-only: HEAD must not invoke it (405 + Allow
    // since the OPTIONS/405 slice; was a false 404 before).
    const promptup = await raw("HEAD", "/api/promptup");
    expect(promptup.status).toBe(405);
    expect(promptup.headers["allow"]).toBe("POST, OPTIONS");
    expect(promptup.body.length).toBe(0);
  });
  test("HEAD /api/events returns SSE headers promptly, no subscription hang", async () => {
    const started = Date.now();
    const head = await raw("HEAD", "/api/events");
    expect(Date.now() - started).toBeLessThan(2000);
    expect(head.status).toBe(200);
    expect(head.headers["content-type"]).toContain("text/event-stream");
    expect(head.body.length).toBe(0);
  });
});
