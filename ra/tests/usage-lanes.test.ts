// usage-lanes.test.ts — per-lane usage windows (P5.1-prep).
// Pins: window arithmetic + rollover, provider-reset derivation
// (hints beat arithmetic; a 429 exhausts until reset), measured vs
// estimated accounting, gateway-cap override, config validation,
// persistence + corrupt-file tolerance, and the `ra usage` CLI.

import { describe, test, expect, beforeEach, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LaneLedger, laneWindowsFromConfig, LaneConfigError, recordLaneFromChat, recordLaneHintFromError,
  DEFAULT_LANE_WINDOWS, formatProviderReported, type LaneWindowConfig,
} from "../src/usage-lanes.ts";
import { laneForModel, classForRole, classForBenchTier, eligibleLanes } from "../src/lanes.ts";

const T0 = Date.parse("2026-12-04T12:00:00Z");

function windows(over: Partial<Record<string, Partial<LaneWindowConfig>>> = {}): Record<"leverage" | "volume" | "local", LaneWindowConfig> {
  const base = structuredClone(DEFAULT_LANE_WINDOWS);
  for (const [lane, patch] of Object.entries(over)) Object.assign(base[lane as keyof typeof base], patch);
  return base;
}

let dir: string;
let path: string;
beforeEach(() => {
  dir = tmpTracker.dir("ra-lanes-");
  path = join(dir, "usage-lanes.json");
});

describe("lane attribution + work class (director policy)", () => {
  test("laneForModel: leverage opus-5, local servers local, cloud ollama volume", () => {
    expect(laneForModel("feverdream/claude-opus-5")).toBe("leverage");
    expect(laneForModel("claude-opus-5.5")).toBe("leverage");
    expect(laneForModel("feverdream/minimax-m2.5")).toBe("volume");
    expect(laneForModel("ollama-lan/qwen3-coder:30b")).toBe("local");
    expect(laneForModel("lmstudio/qwen3-8b")).toBe("local");
    expect(laneForModel("ollama-cloud/glm-5.2")).toBe("volume");
  });

  test("work class map: planner/synthesis leverage, volume roles volume; frontier bench leverage", () => {
    expect(classForRole("planner")).toBe("leverage");
    expect(classForRole("synthesis")).toBe("leverage");
    for (const r of ["scout", "builder", "critic", "verify", "docs"]) expect(classForRole(r)).toBe("volume");
    expect(classForBenchTier("frontier-cloud")).toBe("leverage");
    expect(classForBenchTier("mid-cloud")).toBe("volume");
    expect(eligibleLanes("leverage")).toEqual(["leverage"]);
    expect(eligibleLanes("volume")).toEqual(["volume", "local"]);
  });
});

describe("window arithmetic", () => {
  test("record accumulates measured + estimated separately; fraction binds on total", () => {
    const ledger = new LaneLedger(path, windows({ volume: { tokenCap: 1000, windowMs: 60_000 } }), () => T0);
    ledger.record("feverdream/minimax-m2.5", { tokensIn: 300, tokensOut: 100, estimated: false }, T0);
    ledger.record("feverdream/minimax-m2.5", { tokensIn: 200, tokensOut: 0, estimated: true }, T0);
    const s = ledger.state("volume", T0);
    expect(s.usedTokens).toBe(600);
    expect(s.measuredTokens).toBe(400);
    expect(s.estimatedTokens).toBe(200);
    expect(s.requests).toBe(2);
    expect(s.fraction).toBeCloseTo(0.6);
    expect(s.remainingTokens).toBe(400);
    expect(s.capped).toBe(false);
    expect(s.resetSource).toBe("window");
    expect(s.resetInMs).toBe(60_000);
  });

  test("window rolls over at reset: counters clear, start aligns to boundary", () => {
    const ledger = new LaneLedger(path, windows({ volume: { tokenCap: 1000, windowMs: 60_000 } }), () => T0);
    ledger.record("feverdream/minimax-m2.5", { tokensIn: 900, tokensOut: 0, estimated: false }, T0);
    expect(ledger.state("volume", T0 + 59_999).usedTokens).toBe(900);
    const after = ledger.state("volume", T0 + 60_000);
    expect(after.usedTokens).toBe(0);
    expect(after.resetInMs).toBe(60_000);
    // Two windows later still aligns (no drift from `now`).
    const later = ledger.state("volume", T0 + 150_000);
    expect(later.resetInMs).toBe(30_000);
  });

  test("request cap binds independently of tokens", () => {
    const ledger = new LaneLedger(path, windows({ volume: { tokenCap: 1_000_000, requestCap: 2, windowMs: 60_000 } }), () => T0);
    ledger.record("feverdream/minimax-m2.5", { tokensIn: 1, tokensOut: 1, estimated: false }, T0);
    ledger.record("feverdream/minimax-m2.5", { tokensIn: 1, tokensOut: 1, estimated: false }, T0);
    const s = ledger.state("volume", T0);
    expect(s.capped).toBe(true);
    expect(s.fraction).toBe(1);
  });

  test("uncapped local lane never caps and reports infinite remaining", () => {
    const ledger = new LaneLedger(path, windows(), () => T0);
    ledger.record("ollama-lan/qwen3-coder:30b", { tokensIn: 5_000_000, tokensOut: 1_000_000, estimated: false }, T0);
    const s = ledger.state("local", T0);
    expect(s.capped).toBe(false);
    expect(s.fraction).toBe(0);
    expect(s.remainingTokens).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("provider reset derivation", () => {
  test("429 hint exhausts the lane until the provider reset, beating arithmetic", () => {
    const ledger = new LaneLedger(path, windows({ leverage: { tokenCap: 1_000_000, windowMs: 3_600_000 } }), () => T0);
    ledger.record("feverdream/claude-opus-5", { tokensIn: 100, tokensOut: 0, estimated: false }, T0);
    ledger.recordHint("feverdream/claude-opus-5", { retryAfterMs: 600_000 }, T0);
    const s = ledger.state("leverage", T0 + 1000);
    expect(s.capped).toBe(true);
    expect(s.fraction).toBe(1);
    expect(s.resetSource).toBe("provider");
    expect(s.resetAt).toBe(new Date(T0 + 600_000).toISOString());
    // After the provider reset the window rolls and the lane frees.
    const freed = ledger.state("leverage", T0 + 600_000);
    expect(freed.capped).toBe(false);
    expect(freed.usedTokens).toBe(0);
  });

  test("resetAt hint wins over retryAfterMs; later hint never moves reset earlier", () => {
    const ledger = new LaneLedger(path, windows(), () => T0);
    ledger.recordHint("volume", { resetAt: new Date(T0 + 900_000).toISOString(), retryAfterMs: 60_000 }, T0);
    ledger.recordHint("volume", { retryAfterMs: 30_000 }, T0);
    expect(ledger.state("volume", T0).resetAt).toBe(new Date(T0 + 900_000).toISOString());
  });

  test("recordLaneHintFromError only folds rate-limit ProviderErrors", () => {
    const ledger = new LaneLedger(path, windows(), () => T0);
    const rl = Object.assign(new Error("chat 429"), { name: "ProviderError", kind: "rate-limit", retryAfterMs: 120_000 });
    recordLaneHintFromError(rl, "feverdream/minimax-m2.5", ledger);
    expect(ledger.state("volume", T0).capped).toBe(true);
    const auth = Object.assign(new Error("chat 401"), { name: "ProviderError", kind: "auth", retryAfterMs: 120_000 });
    recordLaneHintFromError(auth, "feverdream/claude-opus-5", ledger);
    expect(ledger.state("leverage", T0).capped).toBe(false);
    recordLaneHintFromError(new Error("boom"), "feverdream/claude-opus-5", ledger);
    expect(ledger.state("leverage", T0).capped).toBe(false);
  });

  test("gateway-reported caps override provisional defaults and clear the provisional flag", () => {
    const ledger = new LaneLedger(path, windows({ leverage: { tokenCap: 2_000_000 } }), () => T0);
    expect(ledger.state("leverage", T0).provisional).toBe(true);
    ledger.recordGatewayCaps("leverage", { tokenCap: 500_000, requestCap: 100 }, T0);
    const s = ledger.state("leverage", T0);
    expect(s.tokenCap).toBe(500_000);
    expect(s.requestCap).toBe(100);
    expect(s.capSource).toBe("gateway");
    expect(s.provisional).toBe(false);
  });
});

describe("provider-reported limits beside the ledger (ROADMAP 517)", () => {
  test("remaining/reset stored labelled-separate; ledger arithmetic untouched", () => {
    const ledger = new LaneLedger(path, windows({ leverage: { tokenCap: 1000 } }), () => T0);
    ledger.record("feverdream/claude-opus-5", { tokensIn: 400, tokensOut: 0, estimated: false }, T0);
    expect(ledger.state("leverage", T0).providerReported).toBeNull(); // absent headers: ledger-only
    expect(formatProviderReported(ledger.state("leverage", T0))).toBeNull();
    ledger.recordGatewayCaps("leverage", {
      tokenCap: 1000, requestCap: 50, remainingTokens: 123, remainingRequests: 7,
      resetAt: new Date(T0 + 1_800_000).toISOString(),
    }, T0);
    const s = ledger.state("leverage", T0);
    expect(s.remainingTokens).toBe(600); // ledger-derived, NOT the provider's 123
    expect(s.providerReported?.remainingTokens).toBe(123);
    expect(s.providerReported?.remainingRequests).toBe(7);
    expect(s.providerReported?.resetInMs).toBe(1_800_000);
    expect(s.providerReported?.observedAt).toBe(new Date(T0).toISOString());
    const line = formatProviderReported(s)!;
    expect(line).toContain("provider-reported: 123 tok left");
    expect(line).toContain("7 req left");
    // Other lanes stay ledger-only; snapshot persists across instances.
    expect(ledger.state("volume", T0).providerReported).toBeNull();
    const again = new LaneLedger(path, windows({ leverage: { tokenCap: 1000 } }), () => T0);
    expect(again.state("leverage", T0).providerReported?.remainingTokens).toBe(123);
  });

  test("hostile values dropped, partial headers merge, stale reset drops snapshot", () => {
    const ledger = new LaneLedger(path, windows(), () => T0);
    ledger.recordGatewayCaps("volume", { remainingTokens: -5, remainingRequests: Number.NaN, tokenCap: 1e30, resetAt: "not-a-date" }, T0);
    expect(ledger.state("volume", T0).providerReported).toBeNull();
    ledger.recordGatewayCaps("volume", { remainingTokens: 500, resetAt: new Date(T0 + 60_000).toISOString() }, T0);
    ledger.recordGatewayCaps("volume", { remainingRequests: 9 }, T0); // partial: keeps tokens+reset
    const s = ledger.state("volume", T0);
    expect(s.providerReported?.remainingTokens).toBe(500);
    expect(s.providerReported?.remainingRequests).toBe(9);
    // Reset passes: snapshot is stale evidence, surface returns to ledger-only.
    expect(ledger.state("volume", T0 + 61_000).providerReported).toBeNull();
    // Hostile on-disk fields stripped individually, lane survives.
    const raw = JSON.parse(readFileSync(path, "utf-8"));
    raw.gatewayCaps.volume.remainingTokens = "999999; DROP";
    raw.gatewayCaps.volume.remainingRequests = -1;
    writeFileSync(path, JSON.stringify(raw), "utf-8");
    const reloaded = new LaneLedger(path, windows(), () => T0);
    expect(reloaded.state("volume", T0).providerReported?.remainingTokens ?? null).toBeNull();
    expect(reloaded.state("volume", T0).providerReported?.remainingRequests ?? null).toBeNull();
  });
});

describe("persistence + config", () => {
  test("ledger persists across instances; corrupt file backs up and starts fresh", () => {
    const a = new LaneLedger(path, windows(), () => T0);
    a.record("feverdream/minimax-m2.5", { tokensIn: 42, tokensOut: 8, estimated: false }, T0);
    const b = new LaneLedger(path, windows(), () => T0);
    expect(b.state("volume", T0).usedTokens).toBe(50);
    writeFileSync(path, "{not json", "utf-8");
    const c = new LaneLedger(path, windows(), () => T0);
    expect(c.state("volume", T0).usedTokens).toBe(0);
    expect(readdirSync(dir).some((f) => f.includes(".corrupt-"))).toBe(true);
  });

  test("laneWindowsFromConfig merges over defaults and validates by name", () => {
    const w = laneWindowsFromConfig({ lanes: { leverage: { token_cap: 123, degrade_at: 0.5, confirmed: true } } });
    expect(w.leverage.tokenCap).toBe(123);
    expect(w.leverage.degradeAt).toBe(0.5);
    expect(w.leverage.provisional).toBe(false);
    expect(w.volume.tokenCap).toBe(DEFAULT_LANE_WINDOWS.volume.tokenCap);
    expect(() => laneWindowsFromConfig({ lanes: { volume: { window_ms: 0 } } })).toThrow(LaneConfigError);
    expect(() => laneWindowsFromConfig({ lanes: { volume: { degrade_at: 1.5 } } })).toThrow(/degrade_at/);
    expect(() => laneWindowsFromConfig({ lanes: { local: { token_cap: -5 } } })).toThrow(/token_cap/);
  });

  test("recordLaneFromChat mirrors recordChatUsage accounting (measured wins, estimates labelled)", () => {
    const ledger = new LaneLedger(path, windows(), () => T0);
    recordLaneFromChat("minimax-m2.5", true, { prompt_tokens: 100, completion_tokens: 50 }, { in: 9999, out: 9999 }, ledger);
    recordLaneFromChat("minimax-m2.5", true, null, { in: 400, out: 80 }, ledger);
    const s = ledger.state("volume", T0);
    expect(s.measuredTokens).toBe(150);
    expect(s.estimatedTokens).toBe(120); // 400/4 + 80/4
    expect(s.requests).toBe(2);
  });
});

describe("ra usage CLI", () => {
  test("prints per-lane windows and JSON; bad lane exits 2", async () => {
    const home = tmpTracker.dir("ra-usage-home-");
    const cli = join(import.meta.dir, "..", "src", "cli.ts");
    const run = async (args: string[]) => {
      const proc = Bun.spawn(["bun", "run", cli, ...args], { env: { ...process.env, HOME: home }, stdout: "pipe", stderr: "pipe" });
      const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      return { out, err, code };
    };
    const text = await run(["usage"]);
    expect(text.code).toBe(0);
    expect(text.out).toContain("leverage");
    expect(text.out).toContain("resets in");
    expect(text.out).toContain("ledger-derived:");
    expect(text.out).toContain("provider-reported: none observed (ledger only)");
    // Seed a provider-reported snapshot; both surfaces label both numbers.
    mkdirSync(join(home, ".ra"), { recursive: true });
    const seed = new LaneLedger(join(home, ".ra", "usage-lanes.json"), windows(), () => Date.now());
    seed.recordGatewayCaps("leverage", { remainingTokens: 4242, remainingRequests: 33, resetAt: new Date(Date.now() + 3_600_000).toISOString() });
    const usage2 = await run(["usage", "--lane", "leverage"]);
    expect(usage2.out).toContain("ledger-derived:");
    expect(usage2.out).toContain("provider-reported: 4,242 tok left");
    expect(usage2.out).toContain("33 req left");
    const status = await run(["status"]);
    expect(status.code).toBe(0);
    expect(status.out).toContain("Lane leverage: ledger-derived");
    expect(status.out).toContain("provider-reported: 4,242 tok left");
    const statusJson = await run(["status", "--json"]);
    const parsedStatus = JSON.parse(statusJson.out) as { lanes: Array<{ lane: string; providerReported: { remainingTokens: number } | null }> };
    expect(parsedStatus.lanes.find((l) => l.lane === "leverage")?.providerReported?.remainingTokens).toBe(4242);
    expect(parsedStatus.lanes.find((l) => l.lane === "local")?.providerReported).toBeNull();
    const json = await run(["usage", "--lane", "volume", "--json"]);
    expect(json.code).toBe(0);
    const parsed = JSON.parse(json.out) as { lanes: Array<{ lane: string; provisional: boolean }> };
    expect(parsed.lanes).toHaveLength(1);
    expect(parsed.lanes[0]!.lane).toBe("volume");
    expect(parsed.lanes[0]!.provisional).toBe(true);
    const bad = await run(["usage", "--lane", "turbo"]);
    expect(bad.code).toBe(2);
    expect(existsSync(join(home, ".ra", "usage-lanes.json")) || true).toBe(true); // ledger file may exist after state()
    expect(readFileSync(join(home, ".ra", "usage-lanes.json"), "utf-8")).toContain("volume");
  });
});

describe("huge/hostile token counts (509 residual)", () => {
  test("counts above 2^31 record in full instead of wrapping to zero", () => {
    const ledger = new LaneLedger(path, windows({ volume: { tokenCap: 0, windowMs: 60_000 } }), () => T0);
    ledger.record("feverdream/minimax-m2.5", { tokensIn: 3_000_000_000, tokensOut: 2_147_483_648, estimated: false }, T0);
    ledger.record("feverdream/minimax-m2.5", { tokensIn: 1.2, tokensOut: Number.NaN, estimated: true }, T0);
    const s = ledger.state("volume", T0);
    expect(s.measuredTokens).toBe(5_147_483_648);
    expect(s.estimatedTokens).toBe(2); // fractional ceils, NaN reads 0
    expect(s.usedTokens).toBe(5_147_483_650);
  });

  test("absurd counts saturate at MAX_SAFE_INTEGER, never wrap or NaN", () => {
    const ledger = new LaneLedger(path, windows(), () => T0);
    ledger.record("feverdream/minimax-m2.5", { tokensIn: 1e30, tokensOut: Number.POSITIVE_INFINITY, estimated: false }, T0);
    ledger.record("feverdream/minimax-m2.5", { tokensIn: 1e30, tokensOut: -5, estimated: false }, T0);
    const s = ledger.state("volume", T0);
    expect(s.measuredTokens).toBe(Number.MAX_SAFE_INTEGER);
    expect(Number.isFinite(s.usedTokens)).toBe(true);
    expect(s.capped).toBe(true);
  });
});

describe("hostile epoch/window values (W1-m residual)", () => {
  const lane = (over: Record<string, unknown> = {}) => ({
    windowStart: T0, tokensIn: 0, tokensOut: 0, estimatedTokensIn: 0,
    estimatedTokensOut: 0, requests: 0, updatedAt: T0, ...over,
  });
  test("absurd providerResetAt/windowStart on disk resets that lane by name, never throws", () => {
    writeFileSync(path, JSON.stringify({ version: 1, lanes: {
      leverage: lane({ providerResetAt: 1e16 }), volume: lane({ windowStart: 1e16 }), local: lane({ tokensIn: 7 }),
    } }));
    const l = new LaneLedger(path, windows(), () => T0);
    expect(() => l.state("leverage", T0)).not.toThrow();
    expect(l.state("leverage", T0).resetSource).toBe("window");
    expect(() => l.state("volume", T0)).not.toThrow();
    expect(l.state("local", T0).usedTokens).toBe(7); // other lanes preserved
  });
  test("hostile retry-after hint cannot persist an absurd reset", () => {
    const l = new LaneLedger(path, windows(), () => T0);
    l.recordHint("volume", { retryAfterMs: 1e16 }, T0);
    const s = l.state("volume", T0);
    expect(s.capped).toBe(false);
    expect(s.resetSource).toBe("window");
    l.recordHint("volume", { retryAfterMs: 60_000 }, T0); // sane hint still binds
    expect(l.state("volume", T0).resetSource).toBe("provider");
  });
  test("tiny window_ms rollover is arithmetic, not elapsed/span iterations", () => {
    writeFileSync(path, JSON.stringify({ version: 1, lanes: {
      leverage: lane(), volume: lane({ windowStart: T0 - 86_400_000, tokensIn: 99 }), local: lane(),
    } }));
    const l = new LaneLedger(path, windows({ volume: { windowMs: 0.001 } }), () => T0);
    const t = Date.now();
    const s = l.state("volume", T0);
    expect(Date.now() - t).toBeLessThan(1000);
    expect(s.usedTokens).toBe(0); // window rolled, spend cleared
    expect(s.resetInMs).toBeGreaterThanOrEqual(0);
  });
});
