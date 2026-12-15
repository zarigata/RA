// tests/board-options.test.ts — P9 Board/daemon OPTIONS + 405
// (2026-12-15): wrong-verb requests on known routes answered a
// false 404 "not found" and OPTIONS 404'd everywhere (residual
// named in the HEAD slice), so API clients and health-checkers
// could not tell "no such route" from "wrong verb" and no Allow
// header named the fix. OPTIONS on a known route now answers
// 204 + Allow (no CORS headers — Board stays same-origin only),
// a wrong verb answers 405 + Allow without invoking any handler,
// unknown paths stay 404 for every method, and auth + the
// drive-by guard still run first (401/403 never masked).

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { request } from "node:http";
import { allowedMethods, startDaemon } from "../src/server/daemon.ts";
import { BOARD_API_ROUTES, handleBoardApi } from "../src/server/web.ts";

describe("allowedMethods route table", () => {
  test("GET routes list GET, HEAD, OPTIONS; POST-only list POST, OPTIONS", () => {
    expect(allowedMethods("/")).toEqual(["GET", "HEAD", "OPTIONS"]);
    expect(allowedMethods("/api/events")).toEqual(["GET", "HEAD", "OPTIONS"]);
    expect(allowedMethods("/api/promptup")).toEqual(["POST", "OPTIONS"]);
    expect(allowedMethods("/api/tree/event")).toEqual(["POST", "OPTIONS"]);
  });
  test("multi-verb routes list every verb in canonical order", () => {
    expect(allowedMethods("/api/run")).toEqual(["GET", "HEAD", "POST", "OPTIONS"]);
    expect(allowedMethods("/session")).toEqual(["GET", "HEAD", "POST", "DELETE", "OPTIONS"]);
  });
  test("unknown paths return null (stay 404 for every method)", () => {
    expect(allowedMethods("/nope")).toBeNull();
    expect(allowedMethods("/api/run/extra")).toBeNull();
    expect(allowedMethods("")).toBeNull();
  });
  test("BOARD_API_ROUTES is pinned against handleBoardApi's null contract", async () => {
    // Every listed verb must be answered (non-null; a handler error
    // status still counts), every unlisted verb must fall through.
    // Bodies are empty JSON: handlers refuse by name, nothing runs.
    for (const [path, verbs] of Object.entries(BOARD_API_ROUTES)) {
      for (const verb of ["GET", "POST", "DELETE", "PUT"]) {
        const req = new Request(`http://127.0.0.1${path}`, {
          method: verb,
          ...(verb === "GET" ? {} : { body: "{}", headers: { "Content-Type": "application/json" } }),
        });
        const res = await handleBoardApi(req, new URL(req.url));
        if (verbs.includes(verb)) expect(res, `${verb} ${path} listed but unanswered`).not.toBeNull();
        else expect(res, `${verb} ${path} unlisted but answered`).toBeNull();
      }
    }
  });
});

// Live daemon: raw HTTP so no client cache hides the wire behaviour.
const PORT = 4344;
const TOKEN_PORT = 4345;
const TOKEN = "options-test-token-0123456789";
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

describe("daemon OPTIONS + 405 (live)", () => {
  test("OPTIONS on known routes answers 204 + Allow, empty body, no CORS", async () => {
    const board = await raw("OPTIONS", "/");
    expect(board.status).toBe(204);
    expect(board.headers["allow"]).toBe("GET, HEAD, OPTIONS");
    expect(board.body).toBe("");
    expect(board.headers["access-control-allow-origin"]).toBeUndefined();
    const promptup = await raw("OPTIONS", "/api/promptup");
    expect(promptup.status).toBe(204);
    expect(promptup.headers["allow"]).toBe("POST, OPTIONS");
    const session = await raw("OPTIONS", "/session");
    expect(session.headers["allow"]).toBe("GET, HEAD, POST, DELETE, OPTIONS");
    const health = await raw("OPTIONS", "/health");
    expect(health.status).toBe(204);
    expect(health.headers["allow"]).toBe("GET, HEAD, OPTIONS");
  });
  test("wrong verb on a known route answers 405 + Allow naming the fix", async () => {
    const get = await raw("GET", "/api/promptup");
    expect(get.status).toBe(405);
    expect(get.headers["allow"]).toBe("POST, OPTIONS");
    expect(JSON.parse(get.body).error).toContain("allowed: POST, OPTIONS");
    const post = await raw("POST", "/");
    expect(post.status).toBe(405);
    expect(post.headers["allow"]).toBe("GET, HEAD, OPTIONS");
    const put = await raw("PUT", "/api/run");
    expect(put.status).toBe(405);
    expect(put.headers["allow"]).toBe("GET, HEAD, POST, OPTIONS");
    const del = await raw("DELETE", "/api/skills");
    expect(del.status).toBe(405);
    expect(del.headers["allow"]).toBe("GET, HEAD, OPTIONS");
    const healthPost = await raw("POST", "/health");
    expect(healthPost.status).toBe(405);
    expect(healthPost.headers["allow"]).toBe("GET, HEAD, OPTIONS");
  });
  test("HEAD on a POST-only route is bodyless 405 (was false 404)", async () => {
    const head = await raw("HEAD", "/api/promptup");
    expect(head.status).toBe(405);
    expect(head.headers["allow"]).toBe("POST, OPTIONS");
    expect(head.body).toBe("");
    expect(Number(head.headers["content-length"])).toBeGreaterThan(0);
  });
  test("unknown paths stay 404 for every method incl. OPTIONS", async () => {
    for (const method of ["GET", "POST", "OPTIONS", "PUT", "DELETE"]) {
      const res = await raw(method, "/no-such-route");
      expect(res.status, `${method} /no-such-route`).toBe(404);
      expect(res.headers["allow"]).toBeUndefined();
    }
  });
  test("405 never invokes the handler: refused verbs have no side effect", async () => {
    // GET /api/run/stop would stop a run if it reached the handler;
    // it must be refused at the gate and a following status read
    // must still answer normally.
    const refused = await raw("GET", "/api/run/stop");
    expect(refused.status).toBe(405);
    const status = await raw("GET", "/api/run");
    expect(status.status).toBe(200);
    // DELETE /session without id is a real route (400); PUT is not.
    const put = await raw("PUT", "/session");
    expect(put.status).toBe(405);
  });
  test("auth runs before the method gate: no route map unauthenticated", async () => {
    const options = await raw("OPTIONS", "/api/promptup", {}, TOKEN_PORT);
    expect(options.status).toBe(401);
    expect(options.headers["allow"]).toBeUndefined();
    const wrong = await raw("GET", "/api/promptup", {}, TOKEN_PORT);
    expect(wrong.status).toBe(401);
    expect(wrong.headers["allow"]).toBeUndefined();
    // Health stays public, Allow included.
    const health = await raw("OPTIONS", "/health", {}, TOKEN_PORT);
    expect(health.status).toBe(204);
    // With the token, the gate answers normally.
    const authed = await raw("OPTIONS", "/api/promptup", { Authorization: `Bearer ${TOKEN}` }, TOKEN_PORT);
    expect(authed.status).toBe(204);
    expect(authed.headers["allow"]).toBe("POST, OPTIONS");
  });
  test("drive-by guard still refuses cross-origin OPTIONS preflight", async () => {
    const preflight = await raw("OPTIONS", "/api/run", {
      Origin: "https://evil.example",
      "Access-Control-Request-Method": "POST",
    });
    expect(preflight.status).toBe(403);
    expect(preflight.headers["access-control-allow-origin"]).toBeUndefined();
  });
  test("normal verbs are untouched: GET /health and GET /api/run still 200", async () => {
    expect((await raw("GET", "/health")).status).toBe(200);
    expect((await raw("GET", "/api/run")).status).toBe(200);
    expect((await raw("GET", "/api/skills")).status).toBe(200);
  });
});
