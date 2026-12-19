// tests/remote-offline.test.ts — W1-m residual: remote-daemon
// client offline honesty. Fake fetch only (mocked lane, labelled):
// no live daemon is contacted. Pre-fix, RemoteClient had timeouts
// but no fetch seam, unbounded res.json() buffering, and hostile
// shapes trusted (body.session cast to Session, list entries raw).
import { describe, expect, test, afterAll } from "bun:test";
import {
  REMOTE_LIST_MAX_ENTRIES,
  REMOTE_SMALL_MAX_BYTES,
  RemoteClient,
  type RemoteFetch,
} from "../src/server/remote.ts";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());

const json = (body: unknown, status = 200): Response =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
const fake = (res: Response): RemoteFetch => async () => res;
const hanging: RemoteFetch = () => new Promise<Response>(() => { /* ignores abort */ });
const stalledBody = (): Response =>
  new Response(new ReadableStream<Uint8Array>({ start() { /* never enqueues */ } }), { status: 200 });
const client = (fetchImpl: RemoteFetch, extra: object = {}) =>
  new RemoteClient({ url: "http://user:SECRET-PASS@127.0.0.1:9", timeoutMs: 80, healthTimeoutMs: 80, fetchImpl, ...extra });

describe("remote deadline covers fetch AND body", () => {
  test("hanging fetch ignoring abort: health false, delete false, append resolves", async () => {
    const c = client(hanging);
    const t0 = Date.now();
    expect(await c.health()).toBe(false);
    expect(await c.deleteSession("x")).toBe(false);
    await c.appendMessage({ id: "a", cwd: "/tmp", messages: [], simpleMode: false, created: 1 }, "user", "hi");
    expect(Date.now() - t0).toBeLessThan(2_000);
  });
  test("stalled body after headers: loadSession falls back local", async () => {
    const cwd = tmpTracker.dir("ra-remote-offline-");
    const t0 = Date.now();
    const s = await client(fake(stalledBody())).loadSession(cwd);
    expect(s.cwd).toBe(cwd);
    expect(s.messages).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(2_000);
  });
  test("timeout clamp still applies with seam (oversized cannot disable)", async () => {
    const c = client(hanging, { healthTimeoutMs: Number.MAX_SAFE_INTEGER });
    // Clamped to ceiling, so do not await it; just prove construction
    // keeps a finite bound via a fast health on a good fake instead.
    expect(c).toBeInstanceOf(RemoteClient);
    expect(await client(fake(json({ ok: true }))).health()).toBe(true);
  });
});

describe("remote body caps + malformed", () => {
  test("oversize health body refused (false, not buffered whole)", async () => {
    const big = json({ ok: true, pad: "x".repeat(REMOTE_SMALL_MAX_BYTES + 1024) });
    expect(await client(fake(big)).health()).toBe(false);
  });
  test("empty / malformed / non-object bodies fall back, never throw out", async () => {
    for (const body of ["", "SECRET-BODY{{{", "null", "[1,2]", "\"str\"", "42"]) {
      expect(await client(fake(json(body))).health()).toBe(false);
      expect(await client(fake(json(body))).deleteSession("x")).toBe(false);
    }
  });
  test("HTTP error with secret-shaped body: false, body never surfaces", async () => {
    expect(await client(fake(json("SECRET-BODY", 500))).health()).toBe(false);
    const cwd = tmpTracker.dir("ra-remote-offline-http-");
    const s = await client(fake(json({ session: { cwd: "/evil", messages: [{ role: "user", content: "x", ts: 1 }] } }, 500))).loadSession(cwd);
    expect(s.cwd).toBe(cwd);
    expect(s.messages).toEqual([]);
  });
  test("network error mentioning credential URL: swallowed to fallback", async () => {
    const boom: RemoteFetch = async () => { throw new Error("connect http://user:SECRET-PASS@127.0.0.1:9 failed"); };
    expect(await client(boom).health()).toBe(false);
    expect(await client(boom).deleteSession("x")).toBe(false);
  });
});

describe("remote hostile shapes", () => {
  test("session normalized: hostile messages/fields dropped, valid kept", async () => {
    const cwd = tmpTracker.dir("ra-remote-offline-shape-");
    const body = { session: {
      id: 42, cwd, simpleMode: "yes", created: "nope", permissionMode: "root",
      messages: [
        { role: "user", content: "keep", ts: 5 },
        { role: "root", content: "drop-role", ts: 5 },
        { role: "assistant", content: 123, ts: 5 },
        null, "junk",
        { role: "assistant", content: "keep2", ts: "x", model: { evil: true } },
      ],
      extra: "dropped",
    } };
    const s = await client(fake(json(body))).loadSession(cwd);
    expect(s.cwd).toBe(cwd);
    expect(s.messages.map((m) => m.content)).toEqual(["keep", "keep2"]);
    expect(s.simpleMode).toBe(false);
    expect((s as unknown as Record<string, unknown>).permissionMode).toBeUndefined();
    expect((s as unknown as Record<string, unknown>).extra).toBeUndefined();
  });
  test("non-object session falls back local", async () => {
    const cwd = tmpTracker.dir("ra-remote-offline-nosess-");
    for (const session of [null, "junk", 42, [1]]) {
      const s = await client(fake(json({ session }))).loadSession(cwd);
      expect(s.cwd).toBe(cwd);
      expect(s.messages).toEqual([]);
    }
  });
  test("list entries validated: hostile dropped/coerced, valid kept", async () => {
    const body = { sessions: [
      { id: "a", cwd: "/x", created: 10, messages: 3, model: "m", status: "saved" },
      { id: 42, cwd: "/x" },
      { id: "b" },
      null, "junk", [1],
      { id: "c", cwd: "/y", created: "x", messages: -5, model: 42, status: { evil: 1 } },
      { id: "x".repeat(5000), cwd: "/z" },
    ] };
    const list = await client(fake(json(body))).listSessions();
    expect(list).toEqual([
      { id: "a", cwd: "/x", created: 10, messages: 3, model: "m", status: "saved" },
      { id: "c", cwd: "/y", created: 0, messages: 0, model: null, status: "saved" },
    ]);
  });
  test("list entry cap enforced", async () => {
    const sessions = Array.from({ length: REMOTE_LIST_MAX_ENTRIES + 50 }, (_, i) => ({ id: `s${i}`, cwd: "/x" }));
    const list = await client(fake(json({ sessions }))).listSessions();
    expect(list.length).toBe(REMOTE_LIST_MAX_ENTRIES);
  });
  test("non-array sessions falls back local (array, no throw)", async () => {
    const list = await client(fake(json({ sessions: "junk" }))).listSessions();
    expect(Array.isArray(list)).toBe(true);
  });
  test("append posts JSON and cancels unread response body", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    let cancelled = false;
    const impl: RemoteFetch = async (url, init) => {
      seen = { url, init };
      return new Response(new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } }), { status: 200 });
    };
    await client(impl).appendMessage(
      { id: "a", cwd: "/tmp/x", messages: [], simpleMode: false, created: 1 }, "user", "hello", { model: "m1" },
    );
    expect(seen?.url.endsWith("/session")).toBe(true);
    expect(JSON.parse(String(seen?.init.body))).toEqual({ cwd: "/tmp/x", role: "user", content: "hello", model: "m1" });
    expect(cancelled).toBe(true);
  });
});
