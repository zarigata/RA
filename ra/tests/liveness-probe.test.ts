// liveness-probe.test.ts — W1-m residual: legion defaultProbe + cli
// health probe body-cancel audit. Mocked lane only: injected fake
// fetch, no real network. Pins: deadline races a signal-ignoring
// fetch, unread body cancelled (unawaited — hostile cancel cannot
// block), redirects manual, any status = up / 2xx = ok, never throws,
// error text never echoed, timeout clamp, callers wired.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  probeLiveness, resolveLivenessTimeoutMs, LIVENESS_TIMEOUT_CEILING_MS,
  type LivenessFetch,
} from "../src/liveness-probe.ts";

function trackedBody(status: number, cancelImpl?: () => Promise<void>) {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode("x".repeat(4096))); },
    cancel() { cancelled = true; return cancelImpl?.(); },
  });
  return { res: new Response(stream, { status }), wasCancelled: () => cancelled };
}

describe("probeLiveness", () => {
  test("2xx is up+ok and the unread body is cancelled", async () => {
    const t = trackedBody(200);
    const fetchImpl: LivenessFetch = async () => t.res;
    const r = await probeLiveness("http://127.0.0.1:9/health", { timeoutMs: 1000, fetchImpl });
    expect(r).toEqual({ up: true, status: 200, ok: true });
    expect(t.wasCancelled()).toBe(true);
  });

  test("non-2xx is up but not ok (legion semantics preserved)", async () => {
    for (const status of [301, 404, 500]) {
      const t = trackedBody(status);
      const r = await probeLiveness("http://host/", { timeoutMs: 1000, fetchImpl: async () => t.res });
      expect(r).toEqual({ up: true, status, ok: false });
      expect(t.wasCancelled()).toBe(true);
    }
  });

  test("redirects are manual — probe never follows to another host", async () => {
    let seen: RequestInit | undefined;
    const fetchImpl: LivenessFetch = async (_u, init) => { seen = init; return new Response(null, { status: 200 }); };
    await probeLiveness("http://host/", { timeoutMs: 1000, fetchImpl });
    expect(seen?.redirect).toBe("manual");
    expect(seen?.signal).toBeDefined();
  });

  test("wedged fetch ignoring the abort signal still times out", async () => {
    const fetchImpl: LivenessFetch = () => new Promise<Response>(() => {});
    const t0 = Date.now();
    const r = await probeLiveness("http://host/", { timeoutMs: 60, fetchImpl });
    expect(r).toEqual({ up: false, status: null, ok: false });
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  test("hostile cancel (rejects / never resolves) cannot block or throw", async () => {
    const rejecting = trackedBody(200, () => Promise.reject(new Error("cancel boom")));
    expect((await probeLiveness("http://h/", { timeoutMs: 1000, fetchImpl: async () => rejecting.res })).ok).toBe(true);
    const hanging = trackedBody(200, () => new Promise<void>(() => {}));
    const t0 = Date.now();
    expect((await probeLiveness("http://h/", { timeoutMs: 1000, fetchImpl: async () => hanging.res })).ok).toBe(true);
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  test("network failure is down, error text (signed URL) never echoed", async () => {
    const fetchImpl: LivenessFetch = async () => { throw new Error("connect https://h/?token=SECRET failed"); };
    const r = await probeLiveness("https://h/?token=SECRET", { timeoutMs: 1000, fetchImpl });
    expect(r).toEqual({ up: false, status: null, ok: false });
    expect(JSON.stringify(r)).not.toContain("SECRET");
  });

  test("hostile response shapes never throw", async () => {
    const noBody = { status: 204, body: null } as unknown as Response;
    expect(await probeLiveness("http://h/", { timeoutMs: 100, fetchImpl: async () => noBody }))
      .toEqual({ up: true, status: 204, ok: true });
    const garbage = { status: "200", body: { cancel: () => { throw new Error("x"); } } } as unknown as Response;
    expect(await probeLiveness("http://h/", { timeoutMs: 100, fetchImpl: async () => garbage }))
      .toEqual({ up: false, status: null, ok: false });
    const nullRes = null as unknown as Response;
    expect((await probeLiveness("http://h/", { timeoutMs: 100, fetchImpl: async () => nullRes })).up).toBe(false);
  });

  test("timeout clamp: invalid falls back, huge capped at ceiling", () => {
    expect(resolveLivenessTimeoutMs(undefined, 1500)).toBe(1500);
    expect(resolveLivenessTimeoutMs(0, 1500)).toBe(1500);
    expect(resolveLivenessTimeoutMs(-5, 1500)).toBe(1500);
    expect(resolveLivenessTimeoutMs(Number.NaN, 1500)).toBe(1500);
    expect(resolveLivenessTimeoutMs(Number.POSITIVE_INFINITY, 1500)).toBe(1500);
    expect(resolveLivenessTimeoutMs(10 ** 12, 1500)).toBe(LIVENESS_TIMEOUT_CEILING_MS);
    expect(resolveLivenessTimeoutMs(250.9, 1500)).toBe(250);
  });

  test("junk opts never throw: null/non-object/non-function fetch degrade", async () => {
    const down = { up: false, status: null, ok: false };
    // Port 9 (discard) on loopback: connection refused, no real service.
    expect(await probeLiveness("http://127.0.0.1:9/", null as never)).toEqual(down);
    expect(await probeLiveness("http://127.0.0.1:9/", "junk" as never)).toEqual(down);
    expect(await probeLiveness("http://127.0.0.1:9/", { timeoutMs: 100, fetchImpl: "nope" as never })).toEqual(down);
  });

  test("junk fallback sanitises: NaN/negative/huge cannot defeat clamp", () => {
    expect(resolveLivenessTimeoutMs(undefined, Number.NaN)).toBe(1500);
    expect(resolveLivenessTimeoutMs(undefined, -5)).toBe(1500);
    expect(resolveLivenessTimeoutMs(undefined, 10 ** 12)).toBe(LIVENESS_TIMEOUT_CEILING_MS);
    expect(resolveLivenessTimeoutMs(undefined, 250.9)).toBe(250);
  });

  test("callers wired: legion defaultProbe + cli health use the shared probe", () => {
    const legion = readFileSync(join(import.meta.dir, "../src/legion/run-cli.ts"), "utf8");
    expect(legion).toContain('probeLiveness(url, { timeoutMs: 1500 })');
    expect(legion).not.toContain("AbortSignal.timeout(1500)");
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf8");
    expect(cli).toContain("probeLiveness(`http://${probeHost}:${port}/health`, { timeoutMs: 600 })");
    expect(cli).not.toContain("AbortSignal.timeout(600)");
  });
});
