// tests/remote-timeout.test.ts — P9 RemoteClient client-side
// timeouts (2026-12-15): every daemon-client fetch was unbounded,
// and health()/loadSession() are awaited on the TUI startup path —
// a wedged daemon (accepts TCP, never answers) hung the TUI before
// it opened and the local-session fallbacks were never reached.
// All requests are now AbortSignal-bounded (health shorter than
// data calls); timeouts land in the existing catch-fallbacks.

import { describe, expect, test, afterAll } from "bun:test";
import {
  REMOTE_HEALTH_TIMEOUT_MS,
  REMOTE_TIMEOUT_CEILING_MS,
  REMOTE_TIMEOUT_MS,
  RemoteClient,
  resolveRemoteTimeoutMs,
} from "../src/server/remote.ts";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Server that accepts and never answers (wedged daemon). */
function wedgedServer() {
  return Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) });
}

describe("remote timeout resolution (unit)", () => {
  test("defaults: health shorter than data calls, both finite and sane", () => {
    expect(REMOTE_HEALTH_TIMEOUT_MS).toBe(3_000);
    expect(REMOTE_TIMEOUT_MS).toBe(10_000);
    expect(REMOTE_HEALTH_TIMEOUT_MS).toBeLessThan(REMOTE_TIMEOUT_MS);
    expect(REMOTE_TIMEOUT_MS).toBeLessThanOrEqual(REMOTE_TIMEOUT_CEILING_MS);
  });

  test("invalid injected values fall back; oversized clamp; valid pass through", () => {
    expect(resolveRemoteTimeoutMs(undefined, 1234)).toBe(1234);
    expect(resolveRemoteTimeoutMs(NaN, 1234)).toBe(1234);
    expect(resolveRemoteTimeoutMs(Infinity, 1234)).toBe(1234);
    expect(resolveRemoteTimeoutMs(0, 1234)).toBe(1234);
    expect(resolveRemoteTimeoutMs(-50, 1234)).toBe(1234);
    expect(resolveRemoteTimeoutMs(250.9, 1234)).toBe(250);
    expect(resolveRemoteTimeoutMs(REMOTE_TIMEOUT_CEILING_MS + 1, 1234)).toBe(REMOTE_TIMEOUT_CEILING_MS);
    expect(resolveRemoteTimeoutMs(Number.MAX_SAFE_INTEGER, 1234)).toBe(REMOTE_TIMEOUT_CEILING_MS);
  });
});

describe("wedged daemon (accepts, never answers)", () => {
  test("health() returns false inside the bound instead of hanging startup", async () => {
    const server = wedgedServer();
    try {
      const client = new RemoteClient({ url: `http://127.0.0.1:${server.port}`, healthTimeoutMs: 200 });
      const t0 = Date.now();
      expect(await client.health()).toBe(false);
      expect(Date.now() - t0).toBeLessThan(2_000);
    } finally {
      server.stop(true);
    }
  });

  test("loadSession() falls back to local inside the bound", async () => {
    const server = wedgedServer();
    const cwd = tmpTracker.dir("ra-remote-timeout-");
    try {
      const client = new RemoteClient({ url: `http://127.0.0.1:${server.port}`, timeoutMs: 200 });
      const t0 = Date.now();
      const session = await client.loadSession(cwd);
      expect(session.cwd).toBe(cwd);
      expect(session.messages).toEqual([]);
      expect(Date.now() - t0).toBeLessThan(2_000);
    } finally {
      server.stop(true);
    }
  });

  test("listSessions() falls back to local inside the bound", async () => {
    const server = wedgedServer();
    try {
      const client = new RemoteClient({ url: `http://127.0.0.1:${server.port}`, timeoutMs: 200 });
      const t0 = Date.now();
      const sessions = await client.listSessions();
      expect(Array.isArray(sessions)).toBe(true);
      expect(Date.now() - t0).toBeLessThan(2_000);
    } finally {
      server.stop(true);
    }
  });

  test("deleteSession() returns false and appendMessage() resolves inside the bound", async () => {
    const server = wedgedServer();
    const cwd = tmpTracker.dir("ra-remote-timeout-del-");
    try {
      const client = new RemoteClient({ url: `http://127.0.0.1:${server.port}`, timeoutMs: 200 });
      const t0 = Date.now();
      expect(await client.deleteSession("nope")).toBe(false);
      await client.appendMessage(
        { id: cwd, cwd, messages: [], simpleMode: false, created: Date.now() },
        "user",
        "hello wedged daemon",
      );
      expect(Date.now() - t0).toBeLessThan(2_000);
    } finally {
      server.stop(true);
    }
  });
});

describe("slow daemon", () => {
  test("headers fast, body stalls: signal covers the body read", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"ok":tr'));
              // never close — body stalls mid-JSON
            },
          }),
          { headers: { "Content-Type": "application/json" } },
        ),
    });
    try {
      const client = new RemoteClient({ url: `http://127.0.0.1:${server.port}`, healthTimeoutMs: 200 });
      const t0 = Date.now();
      expect(await client.health()).toBe(false);
      expect(Date.now() - t0).toBeLessThan(2_000);
    } finally {
      server.stop(true);
    }
  });

  test("slow-but-answering daemon still succeeds (bound is not a hair trigger)", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: async () => {
        await sleep(300);
        return Response.json({ ok: true });
      },
    });
    try {
      const client = new RemoteClient({ url: `http://127.0.0.1:${server.port}`, healthTimeoutMs: 2_000 });
      expect(await client.health()).toBe(true);
    } finally {
      server.stop(true);
    }
  });

  test("invalid injected timeout cannot disable the guard (falls back, still bounded)", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: async () => {
        await sleep(300);
        return Response.json({ ok: true });
      },
    });
    try {
      // 0 would mean "no timeout" in some clients; here it falls back
      // to the 3 s health default, so a 300 ms answer still succeeds
      // and the request is never unbounded.
      const client = new RemoteClient({ url: `http://127.0.0.1:${server.port}`, healthTimeoutMs: 0 });
      expect(await client.health()).toBe(true);
    } finally {
      server.stop(true);
    }
  });
});
