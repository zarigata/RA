// W1-m (2026-12-23): remote.ts client entry null/hostile bounds.
// Pre-fix proven live: null opts + throwing getters crashed raw;
// numeric/1 MB/empty URL was fetched verbatim ("123/health");
// hostile fallback made resolveRemoteTimeoutMs return NaN/
// Infinity/1e12/-5 (deadline guard defeated); parseRemoteUrl(null)
// crashed, numeric/1 MB/flag values passed through; loadSession
// (null cwd) crashed in the local fallback; deleteSession(null)
// sent id=null; appendMessage sent numeric role/content and a
// 50 MB body unbounded; a junk/empty-chunk reader looped in the
// microtask queue forever, starving the deadline timer. Fix:
// snapshot options once, junk fails closed to local fallbacks,
// caps PROVISIONAL; normal behaviour identical.

import { afterEach, describe, expect, test } from "bun:test";
import {
  RemoteClient,
  parseRemoteUrl,
  resolveRemoteTimeoutMs,
  REMOTE_TIMEOUT_CEILING_MS,
  REMOTE_TIMEOUT_MS,
} from "../src/server/remote.ts";

const savedEnv = process.env.RA_REMOTE;
afterEach(() => {
  if (savedEnv === undefined) delete process.env.RA_REMOTE;
  else process.env.RA_REMOTE = savedEnv;
});

function recordingFetch(body: unknown = { ok: true, sessions: [] }) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  };
  return { calls, fetchImpl };
}

describe("remote entry bounds (W1-m)", () => {
  test("constructor: null/junk opts and throwing getters never crash, fail closed", async () => {
    for (const bad of [null, undefined, 123, "x", []]) {
      const client = new RemoteClient(bad as never);
      expect(await client.health()).toBe(false);
      expect(await client.deleteSession("abc")).toBe(false);
    }
    const hostile = Object.defineProperty({ url: "http://daemon" }, "timeoutMs", {
      get() { throw new Error("boom"); },
    });
    const { calls, fetchImpl } = recordingFetch();
    Object.defineProperty(hostile, "fetchImpl", { value: fetchImpl });
    expect(await new RemoteClient(hostile as never).health()).toBe(true);
    expect(calls[0]?.url).toBe("http://daemon/health");
  });

  test("url: numeric/oversize/empty/whitespace never fetched; trailing slash normalised", async () => {
    for (const bad of [123, "", "   ", "http://x/" + "a".repeat(100_000), "http://x y", null]) {
      const { calls, fetchImpl } = recordingFetch();
      expect(await new RemoteClient({ url: bad as never, fetchImpl }).health()).toBe(false);
      expect(calls.length).toBe(0);
    }
    const { calls, fetchImpl } = recordingFetch();
    expect(await new RemoteClient({ url: "http://daemon///", fetchImpl }).health()).toBe(true);
    expect(calls[0]?.url).toBe("http://daemon/health");
  });

  test("options snapshotted once: mutating getters cannot redirect later calls", async () => {
    const { calls, fetchImpl } = recordingFetch();
    let reads = 0;
    const opts = {
      get url() { return reads++ === 0 ? "http://good" : "http://evil"; },
      fetchImpl,
    };
    const client = new RemoteClient(opts as never);
    expect(await client.health()).toBe(true);
    expect(await client.health()).toBe(true);
    expect(calls.map((c) => c.url)).toEqual(["http://good/health", "http://good/health"]);
    // Junk fetch seam fails closed instead of falling back to global fetch.
    expect(await new RemoteClient({ url: "http://daemon", fetchImpl: 123 as never }).health()).toBe(false);
  });

  test("resolveRemoteTimeoutMs: hostile fallback sanitised and clamped", () => {
    for (const bad of [NaN, Infinity, -5, 0]) {
      expect(resolveRemoteTimeoutMs(undefined, bad)).toBe(REMOTE_TIMEOUT_MS);
    }
    expect(resolveRemoteTimeoutMs(undefined, 1e12)).toBe(REMOTE_TIMEOUT_CEILING_MS);
    expect(resolveRemoteTimeoutMs(undefined, 1234)).toBe(1234);
    expect(resolveRemoteTimeoutMs(250.9, NaN)).toBe(250);
  });

  test("parseRemoteUrl: junk args/values fail to env-or-null, normal unchanged", () => {
    delete process.env.RA_REMOTE;
    expect(parseRemoteUrl(null as never)).toBe(null);
    expect(parseRemoteUrl(["--remote", 123] as never)).toBe(null);
    expect(parseRemoteUrl(["--remote", "x".repeat(100_000)])).toBe(null);
    expect(parseRemoteUrl(["--remote", "--help"])).toBe(null);
    expect(parseRemoteUrl(["--remote"])).toBe(null);
    expect(parseRemoteUrl(["--remote", "http://localhost:4317"])).toBe("http://localhost:4317");
    process.env.RA_REMOTE = "y".repeat(100_000);
    expect(parseRemoteUrl([])).toBe(null);
    process.env.RA_REMOTE = "http://env-host:4317";
    expect(parseRemoteUrl([])).toBe("http://env-host:4317");
  });

  test("loadSession/deleteSession: junk cwd/id bounded, no crash, no junk fetch", async () => {
    const { calls, fetchImpl } = recordingFetch({ ok: true });
    const client = new RemoteClient({ url: "http://daemon", fetchImpl });
    const session = await client.loadSession(null as never);
    expect(session.cwd).toBe(process.cwd());
    expect(calls[0]?.url).toContain(encodeURIComponent(process.cwd()));
    calls.length = 0;
    for (const bad of [null, 123, "", "x".repeat(100_000)]) {
      expect(await client.deleteSession(bad as never)).toBe(false);
    }
    expect(calls.length).toBe(0);
    expect(await client.deleteSession("abc")).toBe(true);
    expect(calls[0]?.url).toBe("http://daemon/session?id=abc");
  });

  test("appendMessage: junk shapes dropped, oversize body never sent, normal identical", async () => {
    const { calls, fetchImpl } = recordingFetch();
    const client = new RemoteClient({ url: "http://daemon", fetchImpl });
    await client.appendMessage(null as never, "user", "hi");
    await client.appendMessage({ cwd: "/tmp" } as never, 123 as never, "hi");
    await client.appendMessage({ cwd: "/tmp" } as never, "user", 456 as never);
    await client.appendMessage({ cwd: "/tmp" } as never, "user", "x".repeat(2_000_000));
    expect(calls.length).toBe(0);
    await client.appendMessage({ cwd: "/tmp" } as never, "user", "hi", { model: "m1" });
    expect(calls.length).toBe(1);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ cwd: "/tmp", role: "user", content: "hi", model: "m1" });
    // Throwing opts getter: message still lands, junk extra omitted.
    const hostileOpts = Object.defineProperty({}, "model", { get() { throw new Error("boom"); } });
    await client.appendMessage({ cwd: "/tmp" } as never, "assistant", "yo", hostileOpts);
    expect(calls.length).toBe(2);
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({ cwd: "/tmp", role: "assistant", content: "yo" });
  });

  test("junk/empty-chunk reader cannot starve the deadline", async () => {
    const junk = new RemoteClient({
      url: "http://daemon",
      healthTimeoutMs: 200,
      fetchImpl: async () => ({
        ok: true,
        body: { getReader: () => ({ read: async () => ({ done: false, value: "str" }), cancel: async () => {} }) },
      }) as never,
    });
    expect(await junk.health()).toBe(false);
    const empty = new RemoteClient({
      url: "http://daemon",
      healthTimeoutMs: 200,
      fetchImpl: async () => ({
        ok: true,
        body: { getReader: () => ({ read: async () => ({ done: false, value: new Uint8Array(0) }), cancel: async () => {} }) },
      }) as never,
    });
    const started = Date.now();
    expect(await empty.health()).toBe(false);
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});
