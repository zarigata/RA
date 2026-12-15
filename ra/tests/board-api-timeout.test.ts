// tests/board-api-timeout.test.ts — P9 Board web-client request
// timeouts (2026-12-15): every browser fetch in CLIENT_JS goes
// through apiFetch, so a wedged daemon (accepts, never answers)
// cannot leave starter buttons disabled forever or pile up
// overlapping status polls. The default bound must stay above the
// daemon's slow-handler deadline so the server's plain-words 504
// is never pre-empted. The helper is extracted from the served
// client JS and hostile-tested directly, so the pins cover the
// exact code the browser runs.

import { describe, expect, test } from "bun:test";
import { CLIENT_JS } from "../src/server/web.ts";
import { HANDLER_TIMEOUT_MS } from "../src/server/daemon.ts";

function apiFetchBlock(): string {
  const start = CLIENT_JS.indexOf("// api-fetch:start");
  const end = CLIENT_JS.indexOf("// api-fetch:end", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return CLIENT_JS.slice(start, end);
}

type Api = {
  API_TIMEOUT_MS: number;
  API_POLL_TIMEOUT_MS: number;
  API_TIMEOUT_CEILING_MS: number;
  resolveApiTimeoutMs: (value: unknown, fallback?: unknown) => number;
  apiFetch: (url: string, init?: unknown, timeoutMs?: unknown) => Promise<unknown>;
};

function loadApi(fakeFetch: unknown, abortSignal: unknown = AbortSignal): Api {
  const factory = new Function(
    "fetch",
    "AbortSignal",
    `${apiFetchBlock()}\nreturn { API_TIMEOUT_MS, API_POLL_TIMEOUT_MS, API_TIMEOUT_CEILING_MS, resolveApiTimeoutMs, apiFetch };`,
  );
  return factory(fakeFetch, abortSignal) as Api;
}

/** A wedged peer: never answers; only the abort signal ends it. */
function wedgedFetch(_url: string, opts: { signal: AbortSignal }): Promise<never> {
  return new Promise((_resolve, reject) => {
    opts.signal.addEventListener("abort", () => reject(new Error("aborted")));
  });
}

describe("apiFetch timeout resolution", () => {
  const api = loadApi(wedgedFetch);

  test("default bound stays above the daemon slow-handler deadline", () => {
    // Coupling pin: if HANDLER_TIMEOUT_MS is retuned upward past
    // the client default, this fails instead of the page silently
    // pre-empting the server's plain-words 504.
    expect(api.API_TIMEOUT_MS).toBeGreaterThan(HANDLER_TIMEOUT_MS);
    expect(api.API_POLL_TIMEOUT_MS).toBeLessThan(api.API_TIMEOUT_MS);
    expect(api.API_POLL_TIMEOUT_MS).toBeGreaterThan(0);
  });

  test("invalid values fall back; valid floor; oversized clamp", () => {
    for (const bad of [undefined, null, NaN, Infinity, -Infinity, 0, -5, "1000", {}, []]) {
      expect(api.resolveApiTimeoutMs(bad, 1234)).toBe(1234);
    }
    expect(api.resolveApiTimeoutMs(1500.9, 1234)).toBe(1500);
    expect(api.resolveApiTimeoutMs(10 ** 12, 1234)).toBe(api.API_TIMEOUT_CEILING_MS);
  });

  test("invalid or oversized fallback cannot disable the guard", () => {
    for (const badFallback of [undefined, null, NaN, 0, -1, "x"]) {
      expect(api.resolveApiTimeoutMs(undefined, badFallback)).toBe(api.API_TIMEOUT_MS);
    }
    expect(api.resolveApiTimeoutMs(undefined, 10 ** 12)).toBe(api.API_TIMEOUT_CEILING_MS);
  });
});

describe("apiFetch against hostile peers", () => {
  test("wedged daemon: request rejects inside the bound, signal attached", async () => {
    let seenSignal: unknown;
    const api = loadApi((_url: string, opts: { signal: AbortSignal }) => {
      seenSignal = opts.signal;
      return wedgedFetch(_url, opts);
    });
    const started = Date.now();
    await expect(api.apiFetch("/api/run", { method: "POST" }, 40)).rejects.toThrow("aborted");
    expect(Date.now() - started).toBeLessThan(2000);
    expect(seenSignal).toBeInstanceOf(AbortSignal);
  });

  test("slow body: headers fast, body stalls — json() still bounded", async () => {
    const api = loadApi((_url: string, opts: { signal: AbortSignal }) =>
      Promise.resolve({
        ok: true,
        json: () =>
          new Promise((_resolve, reject) => {
            opts.signal.addEventListener("abort", () => reject(new Error("body aborted")));
          }),
      }),
    );
    const res = (await api.apiFetch("/api/skills", null, 40)) as { json: () => Promise<unknown> };
    const started = Date.now();
    await expect(res.json()).rejects.toThrow("body aborted");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test("slow-but-answering peer succeeds; init preserved, not mutated", async () => {
    let seen: Record<string, unknown> = {};
    const api = loadApi((_url: string, opts: Record<string, unknown>) => {
      seen = opts;
      return new Promise((resolve) => setTimeout(() => resolve({ ok: true }), 20));
    });
    const init: Record<string, unknown> = { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" };
    const res = (await api.apiFetch("/api/promptup", init, 5000)) as { ok: boolean };
    expect(res.ok).toBe(true);
    expect(seen.method).toBe("POST");
    expect(seen.body).toBe("{}");
    expect(seen.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal).toBeUndefined();
  });

  test("no AbortSignal.timeout (older browser): controller fallback still bounds", async () => {
    const api = loadApi(wedgedFetch, {});
    const started = Date.now();
    await expect(api.apiFetch("/api/run", null, 40)).rejects.toThrow("aborted");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test("default/poll/invalid/oversized bounds reach the signal exactly", async () => {
    const captured: number[] = [];
    const fakeSignal = {
      timeout: (ms: number) => {
        captured.push(ms);
        return AbortSignal.timeout(60_000);
      },
    };
    const api = loadApi(() => Promise.resolve({ ok: true }), fakeSignal);
    await api.apiFetch("/api/skills");
    await api.apiFetch("/api/run", null, api.API_POLL_TIMEOUT_MS);
    await api.apiFetch("/api/run", null, 0);
    await api.apiFetch("/api/run", null, NaN);
    await api.apiFetch("/api/run", null, 10 ** 12);
    expect(captured).toEqual([
      api.API_TIMEOUT_MS,
      api.API_POLL_TIMEOUT_MS,
      api.API_TIMEOUT_MS,
      api.API_TIMEOUT_MS,
      api.API_TIMEOUT_CEILING_MS,
    ]);
  });
});

describe("CLIENT_JS wiring", () => {
  test("no raw fetch( outside the apiFetch helper; every /api call bounded", () => {
    const outside = CLIENT_JS.replace(apiFetchBlock(), "");
    expect(outside).not.toContain("fetch(");
    const calls = CLIENT_JS.match(/apiFetch\('\/api\//g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(27);
  });

  test("status polls use the short bound and in-flight guards", () => {
    expect(CLIENT_JS).toContain("apiFetch('/api/run', null, API_POLL_TIMEOUT_MS)");
    expect(CLIENT_JS).toContain("apiFetch('/api/workflows/run', null, API_POLL_TIMEOUT_MS)");
    expect(CLIENT_JS).toContain("if (runPollInFlight) return;");
    expect(CLIENT_JS).toContain("finally { runPollInFlight = false; }");
    expect(CLIENT_JS).toContain("if (wfPollInFlight) return;");
    expect(CLIENT_JS).toContain("finally { wfPollInFlight = false; }");
  });
});
