// provider-probe.test.ts — `ra provider probe` (P5.1-prep).
// Pins: served-model → profile mapping (exact/alias/inferred),
// leverage-first lane map, gateway-limit folding, map file writing,
// and the clean failures token day depends on: missing token env
// (exit 4), wrong token 401 (exit 4), unconfigured provider (exit 3),
// unreachable host (exit 4). All against the fake gateway, offline.

import { describe, test, expect, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probeProvider, ProbeError, formatProbeResult } from "../src/provider-probe.ts";
import { LaneLedger, DEFAULT_LANE_WINDOWS } from "../src/usage-lanes.ts";
import { startFakeGateway, FAKE_TOKEN } from "./fake-gateway.ts";
import { RA_USER_AGENT } from "../../anubis/src/provider-error.ts";

const T0 = Date.parse("2026-12-04T12:00:00Z");

function configFor(baseURL: string) {
  return { provider: { feverdream: { options: { baseURL, apiKey: "{env:FEVERDREAM_TOKEN}" } } } };
}

describe("probe mapping", () => {
  test("maps served ids exact/alias/inferred, leverage first, writes the map", async () => {
    const gw = startFakeGateway({ models: ["minimax-m2.5", "opus-5", "claude-opus-5", "brand-new-9b"], now: () => T0 });
    const dir = tmpTracker.dir("ra-probe-");
    const mapPath = join(dir, "feverdream-model-map.json");
    try {
      const r = await probeProvider("feverdream", configFor(gw.baseURL), { FEVERDREAM_TOKEN: FAKE_TOKEN }, { mapPath, now: () => T0 });
      expect(r.models.map((m) => m.id)).toEqual(["claude-opus-5", "opus-5", "brand-new-9b", "minimax-m2.5"]);
      const byId = new Map(r.models.map((m) => [m.id, m]));
      expect(byId.get("claude-opus-5")!.source).toBe("exact");
      expect(byId.get("claude-opus-5")!.lane).toBe("leverage");
      expect(byId.get("opus-5")!.profileId).toBe("claude-opus-5");
      expect(byId.get("opus-5")!.source).toBe("alias");
      expect(byId.get("minimax-m2.5")!.source).toBe("exact");
      expect(byId.get("minimax-m2.5")!.lane).toBe("volume");
      expect(byId.get("brand-new-9b")!.source).toBe("inferred");
      expect(r.laneCounts.leverage).toBe(2);
      expect(existsSync(mapPath)).toBe(true);
      const map = JSON.parse(readFileSync(mapPath, "utf-8")) as { models: Array<{ id: string }>; host: string };
      expect(map.models).toHaveLength(4);
      expect(map.host).toContain("127.0.0.1");
      // The token value never lands in outputs.
      expect(JSON.stringify(map)).not.toContain(FAKE_TOKEN);
      expect(formatProbeResult(r)).not.toContain(FAKE_TOKEN);
      expect(formatProbeResult(r)).toContain("leverage:");
      // Cloudflare wiring (captain-verified 403/1010 on bare UAs):
      // the probe must present the browser-like RA user-agent.
      expect(gw.calls.find((c) => c.path === "/v1/models")?.userAgent).toBe(RA_USER_AGENT);
    } finally {
      gw.stop();
    }
  });

  test("gateway limit headers fold into the ledger as gateway caps", async () => {
    const gw = startFakeGateway({ tokenCap: 777_000, requestCap: 222, now: () => T0 });
    const dir = tmpTracker.dir("ra-probe-");
    const ledger = new LaneLedger(join(dir, "usage-lanes.json"), structuredClone(DEFAULT_LANE_WINDOWS), () => T0);
    try {
      const r = await probeProvider("feverdream", configFor(gw.baseURL), { FEVERDREAM_TOKEN: FAKE_TOKEN }, { writeMap: false, ledger, now: () => T0 });
      expect(r.rateLimit.tokenCap).toBe(777_000);
      expect(ledger.state("leverage", T0).tokenCap).toBe(777_000);
      expect(ledger.state("volume", T0).requestCap).toBe(222);
      expect(ledger.state("local", T0).capSource).toBe("default"); // local windows stay RA's own
      // ROADMAP 517: remaining folds provider-reported beside the
      // ledger (fake gateway defaults remaining = cap here), local
      // stays ledger-only, healthy reset does not mark lanes capped.
      expect(r.rateLimit.remainingTokens).toBe(777_000);
      expect(r.rateLimit.remainingRequests).toBe(222);
      expect(ledger.state("leverage", T0).providerReported?.remainingTokens).toBe(777_000);
      expect(ledger.state("volume", T0).providerReported?.remainingRequests).toBe(222);
      expect(ledger.state("local", T0).providerReported).toBeNull();
      expect(ledger.state("leverage", T0).capped).toBe(false);
      expect(formatProbeResult(r)).toContain("provider-reported limits:");
      expect(formatProbeResult(r)).not.toContain(FAKE_TOKEN);
    } finally {
      gw.stop();
    }
  });
});

  test("absent limit headers stay ledger-only; hostile headers dropped (ROADMAP 517)", async () => {
    const dir = tmpTracker.dir("ra-probe-");
    const mk = (headers: Record<string, string>) => (async () =>
      Response.json({ data: [{ id: "opus-5" }] }, { headers })) as unknown as typeof fetch;
    const cfg = configFor("http://127.0.0.1:9/v1");
    const ledger1 = new LaneLedger(join(dir, "a.json"), structuredClone(DEFAULT_LANE_WINDOWS), () => T0);
    const r1 = await probeProvider("feverdream", cfg, { FEVERDREAM_TOKEN: "x" }, { writeMap: false, ledger: ledger1, now: () => T0, fetchFn: mk({}) });
    expect(r1.rateLimit.remainingTokens).toBeUndefined();
    expect(ledger1.state("leverage", T0).providerReported).toBeNull();
    const ledger2 = new LaneLedger(join(dir, "b.json"), structuredClone(DEFAULT_LANE_WINDOWS), () => T0);
    const r2 = await probeProvider("feverdream", cfg, { FEVERDREAM_TOKEN: "x" }, {
      writeMap: false, ledger: ledger2, now: () => T0,
      fetchFn: mk({ "x-ratelimit-remaining-tokens": "-50", "x-ratelimit-remaining-requests": "99999999999999999999", "x-ratelimit-limit-tokens": "abc" }),
    });
    expect(r2.rateLimit.remainingTokens).toBeUndefined();
    expect(r2.rateLimit.remainingRequests).toBeUndefined();
    expect(ledger2.state("leverage", T0).providerReported).toBeNull();
  });

describe("probe failures (token-day contract)", () => {
  test("missing token env → exit 4 naming the variable", async () => {
    const gw = startFakeGateway();
    try {
      await expect(probeProvider("feverdream", configFor(gw.baseURL), {}, { writeMap: false })).rejects.toMatchObject({ exitCode: 4 });
      try {
        await probeProvider("feverdream", configFor(gw.baseURL), {}, { writeMap: false });
        expect.unreachable();
      } catch (e) {
        expect(e).toBeInstanceOf(ProbeError);
        expect((e as Error).message).toContain("FEVERDREAM_TOKEN");
        expect((e as Error).message).toContain("Secure Vault");
      }
    } finally {
      gw.stop();
    }
  });

  test("wrong token → 401 exit 4; unconfigured provider → exit 3; unreachable → exit 4", async () => {
    const gw = startFakeGateway();
    try {
      await expect(probeProvider("feverdream", configFor(gw.baseURL), { FEVERDREAM_TOKEN: "wrong-token" }, { writeMap: false })).rejects.toMatchObject({ exitCode: 4 });
      await expect(probeProvider("nope", configFor(gw.baseURL), { FEVERDREAM_TOKEN: FAKE_TOKEN }, { writeMap: false })).rejects.toMatchObject({ exitCode: 3 });
      await expect(probeProvider("feverdream", configFor("http://127.0.0.1:1/v1"), { FEVERDREAM_TOKEN: FAKE_TOKEN }, { writeMap: false })).rejects.toMatchObject({ exitCode: 4 });
    } finally {
      gw.stop();
    }
  });

  test("CLI: probe with no token env exits 4 (today's expected state)", async () => {
    const cli = join(import.meta.dir, "..", "src", "cli.ts");
    const env = { ...process.env };
    delete env.FEVERDREAM_TOKEN;
    const proc = Bun.spawn(["bun", "run", cli, "provider", "probe", "feverdream", "--no-write"], { env, stdout: "pipe", stderr: "pipe" });
    const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
    expect(code).toBe(4);
    expect(err).toContain("FEVERDREAM_TOKEN");
    const badSub = Bun.spawn(["bun", "run", cli, "provider", "list"], { env, stdout: "pipe", stderr: "pipe" });
    expect(await badSub.exited).toBe(2);
  });
});
