// W1-m (2026-12-23): daemon wiring / startDaemon options
// null/hostile bounds. Pre-fix proven live: null opts and
// throwing getters crashed raw; NaN/negative/huge/fractional
// port threw a raw Bun.serve RangeError; numeric host crashed
// in resolveAuth, empty host bound Bun's localhost default,
// huge host echoed unbounded into a DNS error; junk cwd flowed
// to Board managers; numeric token "enforced" auth with an
// unmatchable value; huge bodyReadTimeoutMs disabled the
// slowloris guard. Fix: snapshot known fields once (unreadable
// drop), port/host resolvers fail closed to env then defaults
// (loopback, never widen), junk cwd -> process cwd, junk token
// -> no token (env/persisted/minted still enforce non-loopback),
// body-read deadline clamped.

import { afterEach, describe, expect, test } from "bun:test";
import {
  REQUEST_BODY_READ_TIMEOUT_CEILING_MS,
  REQUEST_BODY_READ_TIMEOUT_MS,
  resolveBodyReadTimeoutMs,
  resolveDaemonHost,
  resolveDaemonPort,
  snapshotDaemonOptions,
  startDaemon,
} from "../src/server/daemon.ts";

const ENV_KEYS = ["RA_DAEMON_PORT", "RA_DAEMON_HOST", "RA_WEB_TOKEN"] as const;
const saved = new Map<string, string | undefined>();
for (const k of ENV_KEYS) saved.set(k, process.env[k]);
afterEach(() => {
  for (const k of ENV_KEYS) {
    const v = saved.get(k);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});
function clearEnv() { for (const k of ENV_KEYS) delete process.env[k]; }

type Server = ReturnType<typeof startDaemon> & {
  raAuth: { enforced: boolean; token: string | null };
  raHost: string;
  raShutdown: (r?: string) => Promise<unknown>;
};
async function withDaemon(opts: unknown, fn: (s: Server) => Promise<void> | void) {
  const s = startDaemon(opts as never) as Server;
  try { await fn(s); } finally { await s.raShutdown("test"); }
}

describe("daemon options bounds", () => {
  test("port resolver: valid applies, junk falls to env then default", () => {
    expect(resolveDaemonPort(0)).toBe(0);
    expect(resolveDaemonPort(8791)).toBe(8791);
    expect(resolveDaemonPort("8791")).toBe(8791);
    for (const junk of [NaN, -5, 999999, 8799.7, null, {}, [], "abc", ""]) {
      expect(resolveDaemonPort(junk)).toBe(8080);
    }
    expect(resolveDaemonPort(NaN, "9100")).toBe(9100);
    expect(resolveDaemonPort(undefined, "junk")).toBe(8080);
    expect(resolveDaemonPort(undefined, "999999")).toBe(8080);
  });

  test("host resolver: valid applies, junk fails closed to loopback", () => {
    expect(resolveDaemonHost("0.0.0.0")).toBe("0.0.0.0");
    expect(resolveDaemonHost("::")).toBe("::");
    expect(resolveDaemonHost(" example.local ")).toBe("example.local");
    for (const junk of [12345, "", "  ", "x".repeat(100000), "a b", "a\nb", null, {}]) {
      expect(resolveDaemonHost(junk)).toBe("127.0.0.1");
    }
    expect(resolveDaemonHost("", "0.0.0.0")).toBe("0.0.0.0");
    expect(resolveDaemonHost(undefined, "")).toBe("127.0.0.1");
  });

  test("body-read deadline: invalid defaults, oversized clamps", () => {
    expect(resolveBodyReadTimeoutMs(200)).toBe(200);
    expect(resolveBodyReadTimeoutMs(undefined)).toBe(REQUEST_BODY_READ_TIMEOUT_MS);
    expect(resolveBodyReadTimeoutMs(NaN)).toBe(REQUEST_BODY_READ_TIMEOUT_MS);
    expect(resolveBodyReadTimeoutMs(-1)).toBe(REQUEST_BODY_READ_TIMEOUT_MS);
    expect(resolveBodyReadTimeoutMs("200")).toBe(REQUEST_BODY_READ_TIMEOUT_MS);
    expect(resolveBodyReadTimeoutMs(Number.MAX_SAFE_INTEGER)).toBe(REQUEST_BODY_READ_TIMEOUT_CEILING_MS);
  });

  test("snapshot: null/junk/throwing getters drop, fields read once", () => {
    expect(snapshotDaemonOptions(null)).toEqual({});
    expect(snapshotDaemonOptions("junk")).toEqual({});
    expect(snapshotDaemonOptions(42)).toEqual({});
    let reads = 0;
    const opts = Object.defineProperties({}, {
      port: { enumerable: true, get() { reads++; return 0; } },
      host: { enumerable: true, get() { throw new Error("boom"); } },
      evil: { enumerable: true, get() { throw new Error("boom"); } },
    });
    const snap = snapshotDaemonOptions(opts);
    expect(snap.port).toBe(0);
    expect(snap.host).toBeUndefined();
    expect(reads).toBe(1);
  });

  test("live: null/junk opts start on loopback defaults, health answers", async () => {
    clearEnv();
    await withDaemon({ port: 0, host: "", cwd: 42, token: 123 }, async (s) => {
      expect(s.hostname).toBe("127.0.0.1");
      expect(s.raAuth.enforced).toBe(false);
      const res = await fetch(`http://127.0.0.1:${s.port}/health`);
      expect(res.status).toBe(200);
      await res.text();
    });
    process.env.RA_DAEMON_PORT = "0";
    await withDaemon(null, async (s) => {
      expect(s.raHost).toBe("127.0.0.1");
      expect(s.port).toBeGreaterThan(0);
    });
  });

  test("live: junk token on non-loopback still enforces via env token", async () => {
    clearEnv();
    process.env.RA_WEB_TOKEN = "test-token-123";
    await withDaemon({ port: 0, host: "0.0.0.0", token: 123 }, async (s) => {
      expect(s.raAuth.enforced).toBe(true);
      expect(s.raAuth.token).toBe("test-token-123");
    });
    await withDaemon({ port: 0, host: "0.0.0.0", token: "explicit-456" }, async (s) => {
      expect(s.raAuth.enforced).toBe(true);
      expect(s.raAuth.token).toBe("explicit-456");
    });
  });
});
