// tests/board-body-cap.test.ts — P9 Board/daemon request-body size
// cap (2026-12-15): every POST handler used to req.json() unbounded,
// so the 50,000-char prompt limit was only checked after the whole
// body was buffered+parsed and a huge POST was a memory DoS against
// the daemon that owns sessions. Bodies are now buffered centrally
// under MAX_REQUEST_BODY_BYTES (streaming, Content-Length fast-
// refuse + chunked cut-off) before any handler runs; over-cap is
// 413 with advanced message + starter plainMessage + limit, no
// side effects; 403/401/405/OPTIONS/404 precedence unchanged.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { request } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_REQUEST_BODY_BYTES, ROUTE_BODY_CAPS, readBodyCapped, requestBodyCap, startDaemon } from "../src/server/daemon.ts";

const enc = new TextEncoder();

describe("readBodyCapped (unit)", () => {
  test("cap is 1 MiB and under-cap bodies pass byte-identical", async () => {
    expect(MAX_REQUEST_BODY_BYTES).toBe(1_048_576);
    const payload = JSON.stringify({ prompt: "héllo — ünïcode ✓" });
    const req = new Request("http://127.0.0.1/api/promptup", { method: "POST", body: payload });
    const capped = await readBodyCapped(req);
    expect(capped.ok).toBe(true);
    if (capped.ok) expect(new TextDecoder().decode(capped.bytes)).toBe(payload);
  });

  test("exact cap ok, cap+1 refused (small cap)", async () => {
    const exact = new Request("http://127.0.0.1/x", { method: "POST", body: "x".repeat(64) });
    const okRes = await readBodyCapped(exact, 64);
    expect(okRes.ok).toBe(true);
    if (okRes.ok) expect(okRes.bytes.byteLength).toBe(64);
    const over = new Request("http://127.0.0.1/x", { method: "POST", body: "x".repeat(65) });
    expect(await readBodyCapped(over, 64)).toEqual({ ok: false, reason: "too_large" });
  });

  test("declared Content-Length over cap refuses without reading the stream", async () => {
    let pulled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull() {
        pulled = true;
        // Never enqueue/close: if the reader waited on this stream
        // the test would hang instead of refusing fast.
      },
    });
    const req = new Request("http://127.0.0.1/x", {
      method: "POST",
      body: stream,
      headers: { "Content-Length": "999999999" },
      // @ts-expect-error duplex is required by some runtimes for stream bodies
      duplex: "half",
    });
    expect(await readBodyCapped(req, 64)).toEqual({ ok: false, reason: "too_large" });
    expect(pulled).toBe(false);
  });

  test("chunked drip crossing the cap is cut off and the stream cancelled", async () => {
    let cancelled = false;
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent++;
        controller.enqueue(enc.encode("y".repeat(32)));
        if (sent > 1000) controller.close(); // would be 32 KB if fully read
      },
      cancel() {
        cancelled = true;
      },
    });
    const req = new Request("http://127.0.0.1/x", {
      method: "POST",
      body: stream,
      // @ts-expect-error duplex is required by some runtimes for stream bodies
      duplex: "half",
    });
    expect(await readBodyCapped(req, 64)).toEqual({ ok: false, reason: "too_large" });
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThan(10); // stopped at the cap, not after 32 KB
  });

  test("no body and empty body read as empty; binary junk under cap passes through", async () => {
    const none = new Request("http://127.0.0.1/x", { method: "POST" });
    const noneRes = await readBodyCapped(none, 64);
    expect(noneRes.ok).toBe(true);
    if (noneRes.ok) expect(noneRes.bytes.byteLength).toBe(0);
    const junk = new Uint8Array([0, 255, 254, 1, 2, 3]);
    const junkReq = new Request("http://127.0.0.1/x", { method: "POST", body: junk });
    const junkRes = await readBodyCapped(junkReq, 64);
    expect(junkRes.ok).toBe(true);
    if (junkRes.ok) expect([...junkRes.bytes]).toEqual([...junk]);
  });

  test("a stream error is read_error, never misreported as too_large", async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("boom"));
      },
    });
    const req = new Request("http://127.0.0.1/x", {
      method: "POST",
      body: stream,
      // @ts-expect-error duplex is required by some runtimes for stream bodies
      duplex: "half",
    });
    expect(await readBodyCapped(req, 64)).toEqual({ ok: false, reason: "read_error" });
  });
});

// Live daemon: raw HTTP so Content-Length / chunked framing is exact.
const PORT = 4351;
const TOKEN_PORT = 4352;
const TOKEN = "body-cap-test-token-0123456789";
let server: ReturnType<typeof startDaemon> | null = null;
let tokenServer: ReturnType<typeof startDaemon> | null = null;
const workDir = mkdtempSync(join(tmpdir(), "ra-body-cap-"));
beforeAll(() => {
  server = startDaemon({ port: PORT, cwd: workDir });
  tokenServer = startDaemon({ port: TOKEN_PORT, token: TOKEN, cwd: workDir });
});
afterAll(() => {
  server?.stop(true);
  tokenServer?.stop(true);
  rmSync(workDir, { recursive: true, force: true });
});

function raw(
  method: string,
  path: string,
  opts: { headers?: Record<string, string>; body?: string | Buffer; chunked?: boolean; port?: number } = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const headers = { ...(opts.headers ?? {}) };
    if (opts.body !== undefined && !opts.chunked && headers["Content-Length"] === undefined) {
      headers["Content-Length"] = String(Buffer.byteLength(opts.body as string));
    }
    const r = request({ host: "127.0.0.1", port: opts.port ?? PORT, path, method, headers }, (resp) => {
      const chunks: Buffer[] = [];
      resp.on("data", (c) => chunks.push(c as Buffer));
      resp.on("end", () =>
        resolve({ status: resp.statusCode ?? 0, headers: resp.headers, body: Buffer.concat(chunks).toString("utf-8") }),
      );
    });
    r.on("error", (e) => {
      // Server may close the socket after a 413 while we are still
      // writing; the response handler above resolves in that case.
      if ((e as NodeJS.ErrnoException).code !== "ECONNRESET" && (e as NodeJS.ErrnoException).code !== "EPIPE") reject(e);
    });
    if (opts.body !== undefined) {
      if (opts.chunked) {
        const buf = Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(opts.body);
        for (let i = 0; i < buf.length; i += 65_536) r.write(buf.subarray(i, i + 65_536));
      } else {
        r.write(opts.body);
      }
    }
    r.end();
  });
}

const oversized = () => "x".repeat(MAX_REQUEST_BODY_BYTES + 1);

describe("daemon body cap (live)", () => {
  test("oversized POSTs answer 413 JSON with limit + plainMessage + security headers", async () => {
    for (const path of ["/api/run", "/api/promptup", "/api/tree/event", "/session", "/api/skills/import/preview"]) {
      // Per-route oversized: /api/run's cap is picture-sized (W1-M4
      // composer uploads), the rest are at/below the global cap.
      const res = await raw("POST", path, { body: "x".repeat(requestBodyCap(path, "POST") + 1), headers: { "Content-Type": "application/json" } });
      expect(res.status, path).toBe(413);
      const parsed = JSON.parse(res.body);
      expect(parsed.ok).toBe(false);
      expect(parsed.error).toBe("body_too_large");
      expect(parsed.limit).toBe(requestBodyCap(path, "POST"));
      expect(typeof parsed.message).toBe("string");
      expect(typeof parsed.plainMessage).toBe("string");
      expect(parsed.plainMessage).not.toContain("413");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["x-frame-options"]).toBe("DENY");
    }
  });

  test("chunked oversized body (no Content-Length) is also 413", async () => {
    const res = await raw("POST", "/api/promptup", { body: oversized(), chunked: true, headers: { "Content-Type": "application/json" } });
    expect(res.status).toBe(413);
    expect(JSON.parse(res.body).error).toBe("body_too_large");
  });

  test("oversized POST has no side effect (session append never lands)", async () => {
    const marker = "body-cap-marker-should-never-land";
    const body = JSON.stringify({ cwd: workDir, role: "user", content: marker + "x".repeat(MAX_REQUEST_BODY_BYTES) });
    const res = await raw("POST", "/session", { body, headers: { "Content-Type": "application/json" } });
    expect(res.status).toBe(413);
    const session = await raw("GET", `/session?cwd=${encodeURIComponent(workDir)}`);
    expect(session.status).toBe(200);
    expect(session.body).not.toContain(marker);
    expect(JSON.parse(session.body).session.messages).toEqual([]);
  });

  test("exact-cap body reaches the handler (prompt char limit, not 413); cap+1 is 413", async () => {
    const cap = requestBodyCap("/api/promptup", "POST");
    const frame = JSON.stringify({ prompt: "" });
    const exactBody = JSON.stringify({ prompt: "x".repeat(cap - frame.length) });
    expect(Buffer.byteLength(exactBody)).toBe(cap);
    const exact = await raw("POST", "/api/promptup", { body: exactBody, headers: { "Content-Type": "application/json" } });
    expect(exact.status).toBe(400);
    expect(JSON.parse(exact.body).error).toBe("prompt_too_large");
    const over = await raw("POST", "/api/promptup", { body: exactBody + " ", headers: { "Content-Type": "application/json" } });
    expect(over.status).toBe(413);
  });

  test("under-cap behaviour unchanged: valid tree event, empty prompt, junk, no-body stop", async () => {
    const tree = await raw("POST", "/api/tree/event", {
      body: JSON.stringify({ role: "probe", task: "body-cap under-cap probe" }),
      headers: { "Content-Type": "application/json" },
    });
    expect(tree.status).toBe(200);
    expect(JSON.parse(tree.body).ok).toBe(true);
    const empty = await raw("POST", "/api/promptup", { body: JSON.stringify({ prompt: "  " }), headers: { "Content-Type": "application/json" } });
    expect(empty.status).toBe(400);
    expect(JSON.parse(empty.body).error).toBe("prompt_empty");
    const junk = await raw("POST", "/api/promptup", { body: Buffer.from([0, 255, 254, 123]), headers: { "Content-Type": "application/json" } });
    expect(junk.status).toBe(400);
    expect(JSON.parse(junk.body).error).toBe("invalid_json");
    const stop = await raw("POST", "/api/run/stop");
    expect(stop.status).toBe(409);
    expect(JSON.parse(stop.body).error).toBe("nothing_running");
  });

  test("precedence: 401 / 403 / 405 / 404 / OPTIONS all beat 413", async () => {
    const unauth = await raw("POST", "/api/promptup", { body: oversized(), port: TOKEN_PORT, headers: { "Content-Type": "application/json" } });
    expect(unauth.status).toBe(401);
    const driveBy = await raw("POST", "/api/promptup", {
      body: oversized(),
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
    });
    expect(driveBy.status).toBe(403);
    const wrongVerb = await raw("PUT", "/api/promptup", { body: oversized(), headers: { "Content-Type": "application/json" } });
    expect(wrongVerb.status).toBe(405);
    const unknown = await raw("POST", "/no-such-route", { body: oversized(), headers: { "Content-Type": "application/json" } });
    expect(unknown.status).toBe(404);
    const options = await raw("OPTIONS", "/api/promptup");
    expect(options.status).toBe(204);
  });

  test("authenticated oversized POST on token server is 413 (cap after auth, not instead of it)", async () => {
    const res = await raw("POST", "/api/promptup", {
      body: oversized(),
      port: TOKEN_PORT,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(413);
  });
});

describe("per-route body caps (2026-12-15)", () => {
  test("cap table: control < tree < prompt < skill-import < workflow < global; /api/run picture-sized exception; fallback is global, never uncapped", () => {
    for (const p of ["/api/run/stop", "/api/run/approval", "/api/undo", "/api/skills/import/confirm", "/api/skills/remove/confirm", "/api/workflows/approval"]) {
      expect(requestBodyCap(p, "POST"), p).toBe(16_384);
    }
    expect(requestBodyCap("/api/tree/event", "POST")).toBe(65_536);
    // W1-M4 residual: composer picture uploads (4 x 5 MiB base64).
    expect(requestBodyCap("/api/run", "POST")).toBe(29_360_128);
    expect(requestBodyCap("/api/promptup", "POST")).toBe(393_216);
    expect(requestBodyCap("/api/skills/import/preview", "POST")).toBe(655_360);
    expect(requestBodyCap("/api/workflows/launch", "POST")).toBe(819_200);
    expect(requestBodyCap("/session", "POST")).toBe(MAX_REQUEST_BODY_BYTES);
    expect(requestBodyCap("/session", "DELETE")).toBe(16_384);
    expect(requestBodyCap("/no-such-route", "POST")).toBe(MAX_REQUEST_BODY_BYTES);
    expect(requestBodyCap("", "POST")).toBe(MAX_REQUEST_BODY_BYTES);
    for (const [path, cap] of Object.entries(ROUTE_BODY_CAPS)) {
      expect(cap, path).toBeGreaterThan(0);
      if (path !== "/api/run") expect(cap, path).toBeLessThan(MAX_REQUEST_BODY_BYTES);
    }
  });

  test("worst legitimate payloads fit their route caps", () => {
    // 50k-char prompt, worst JSON: control chars escape to 6 bytes each.
    const promptBody = JSON.stringify({ prompt: "\u0001".repeat(50_000) });
    expect(Buffer.byteLength(promptBody)).toBeLessThanOrEqual(requestBodyCap("/api/run", "POST"));
    // 32 workflow inputs x 4,000 chars, same worst-case escaping.
    const inputs: Record<string, string> = {};
    for (let i = 0; i < 32; i++) inputs[`input_${i}`] = "\u0001".repeat(4_000);
    const wfBody = JSON.stringify({ name: "x".repeat(120), inputs });
    expect(Buffer.byteLength(wfBody)).toBeLessThanOrEqual(requestBodyCap("/api/workflows/launch", "POST"));
    // 256 KiB skill paste of pure quotes doubles under JSON escaping.
    const skillBody = JSON.stringify({ text: '"'.repeat(256 * 1024) });
    expect(Buffer.byteLength(skillBody)).toBeLessThanOrEqual(requestBodyCap("/api/skills/import/preview", "POST"));
  });

  test("control routes 413 at 16 KiB + 1 and name their own limit; exact cap reaches handler", async () => {
    for (const path of ["/api/run/approval", "/api/undo", "/api/skills/remove/confirm", "/api/workflows/stop"]) {
      const res = await raw("POST", path, { body: "x".repeat(16_385), headers: { "Content-Type": "application/json" } });
      expect(res.status, path).toBe(413);
      const parsed = JSON.parse(res.body);
      expect(parsed.limit, path).toBe(16_384);
      expect(parsed.message, path).toContain(path);
      expect(parsed.plainMessage, path).not.toContain("16");
    }
    // Exact-cap junk JSON reaches the approval handler's own 400.
    const exact = await raw("POST", "/api/run/approval", { body: "x".repeat(16_384), headers: { "Content-Type": "application/json" } });
    expect(exact.status).toBe(400);
    expect(JSON.parse(exact.body).error).not.toBe("body_too_large");
  });

  test("chunked body crossing a small route cap is 413 (streaming cut-off, not just Content-Length)", async () => {
    const res = await raw("POST", "/api/run/stop", { body: "x".repeat(100_000), chunked: true, headers: { "Content-Type": "application/json" } });
    expect(res.status).toBe(413);
    expect(JSON.parse(res.body).limit).toBe(16_384);
  });

  test("prompt route: body between route cap and global cap is 413; max-size legit prompt still reaches handler", async () => {
    const between = await raw("POST", "/api/promptup", { body: "x".repeat(500_000), headers: { "Content-Type": "application/json" } });
    expect(between.status).toBe(413);
    expect(JSON.parse(between.body).limit).toBe(393_216);
    const legit = await raw("POST", "/api/promptup", {
      body: JSON.stringify({ prompt: "word ".repeat(10_000) }), // 50,000 chars = the char limit
      headers: { "Content-Type": "application/json" },
    });
    expect(legit.status).not.toBe(413);
  });

  test("tree event cap 64 KiB; /session POST keeps 1 MiB; DELETE /session is control-capped", async () => {
    const tree = await raw("POST", "/api/tree/event", { body: "x".repeat(65_537), headers: { "Content-Type": "application/json" } });
    expect(tree.status).toBe(413);
    expect(JSON.parse(tree.body).limit).toBe(65_536);
    const session = await raw("POST", "/session", {
      body: JSON.stringify({ cwd: workDir, role: "user", content: "y".repeat(500_000) }),
      headers: { "Content-Type": "application/json" },
    });
    expect(session.status).toBe(200);
    const del = await raw("DELETE", "/session?id=nope", { body: "x".repeat(16_385), headers: { "Content-Type": "application/json" } });
    expect(del.status).toBe(413);
    expect(JSON.parse(del.body).limit).toBe(16_384);
  });

  test("oversized control POST has no side effect (approval never decided, run still stoppable state unchanged)", async () => {
    const res = await raw("POST", "/api/run/stop", { body: "x".repeat(16_385), headers: { "Content-Type": "application/json" } });
    expect(res.status).toBe(413);
    const status = await raw("GET", "/api/run");
    expect(status.status).toBe(200);
    expect(JSON.parse(status.body).ok).toBe(true);
  });
});
