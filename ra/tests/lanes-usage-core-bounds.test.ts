// lanes-usage-core-bounds.test.ts — W1-m: lanes/usage-lanes core
// null/hostile-shape bounds. Hostile shapes must never throw raw
// TypeError, never wipe a pacing window, never exhaust/record the
// wrong lane, and never poison token accounting. Normal behaviour
// pinned byte-identical. Recorded/local only — no model calls.

import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import {
  laneForModel, classForRole, classForBenchTier, eligibleLanes,
  attributeUsage, emptyLaneUsage, type Lane, type LaneUsage,
} from "../src/lanes.ts";
import {
  LaneLedger, LaneConfigError, DEFAULT_LANE_WINDOWS, laneWindowsFromConfig,
  fmtResetIn, formatProviderReported, recordLaneFromChat, recordLaneHintFromError,
} from "../src/usage-lanes.ts";

const T0 = Date.parse("2026-12-04T12:00:00Z");
const N = null as never;
const ledger = (now: () => number = () => T0) =>
  new LaneLedger(join(tmpTracker.dir("ra-lanes-bounds-"), "usage-lanes.json"), structuredClone(DEFAULT_LANE_WINDOWS), now);
const buckets = (): Record<Lane, LaneUsage> => ({ leverage: emptyLaneUsage(), volume: emptyLaneUsage(), local: emptyLaneUsage() });

describe("lanes core bounds", () => {
  test("normal classification unchanged", () => {
    expect(laneForModel("feverdream/claude-opus-5")).toBe("leverage");
    expect(laneForModel("codder-claude-sonnet")).toBe("leverage");
    expect(laneForModel("feverdream/minimax-m2.5")).toBe("volume");
    expect(laneForModel("ollama-lan/qwen3:30b")).toBe("local");
    expect(laneForModel("ollama-cloud/qwen3")).toBe("volume");
    expect(classForRole("planner")).toBe("leverage");
    expect(classForRole("Planner")).toBe("leverage");
    expect(classForRole("builder")).toBe("volume");
    expect(classForBenchTier("frontier-cloud")).toBe("leverage");
    expect(classForBenchTier("free")).toBe("volume");
    expect(eligibleLanes("leverage")).toEqual(["leverage"]);
    expect(eligibleLanes("volume")).toEqual(["volume", "local"]);
  });

  test("hostile model/role/tier/work-class never throw, least-privilege default", () => {
    for (const bad of [N, undefined as never, 42 as never, {} as never, [] as never, Symbol("x") as never,
      { toString() { throw new Error("boom"); } } as never, "x".repeat(100_000)]) {
      expect(laneForModel(bad)).toBe("volume");
      expect(classForRole(bad)).toBe("volume");
      expect(classForBenchTier(bad)).toBe("volume");
    }
    expect(eligibleLanes(N)).toEqual(["volume", "local"]);
    expect(eligibleLanes("LEVERAGE" as never)).toEqual(["volume", "local"]);
  });

  test("attributeUsage: normal exact, hostile never poisons or throws", () => {
    const b = buckets();
    attributeUsage(b, "feverdream/minimax-m2.5", 100, 50, false);
    attributeUsage(b, "claude-opus-5", 10, 5, true);
    expect(b.volume).toEqual({ tokensIn: 100, tokensOut: 50, estimatedTokensIn: 0, estimatedTokensOut: 0 });
    expect(b.leverage).toEqual({ tokensIn: 0, tokensOut: 0, estimatedTokensIn: 10, estimatedTokensOut: 5 });

    attributeUsage(N, "m", 1, 1, false);
    attributeUsage("nope" as never, "m", 1, 1, false);
    const partial = { volume: emptyLaneUsage() } as Record<Lane, LaneUsage>;
    attributeUsage(partial, "claude-opus-5", 7, 3, false); // missing bucket created, not a throw
    expect(partial.leverage.tokensIn).toBe(7);

    const c = buckets();
    attributeUsage(c, "m", NaN, Infinity, false);
    attributeUsage(c, "m", "900" as never, -50, false);
    attributeUsage(c, N, 10, 10, false);
    expect(c.volume).toEqual({ tokensIn: 10, tokensOut: 10, estimatedTokensIn: 0, estimatedTokensOut: 0 });
    const d = buckets();
    d.volume.tokensIn = "5" as never; // pre-poisoned bucket sanitised before add
    attributeUsage(d, "m", 5, 0, false);
    expect(d.volume.tokensIn).toBe(5);
  });
});

describe("usage-lanes config bounds", () => {
  test("normal config resolution unchanged", () => {
    const w = laneWindowsFromConfig({ lanes: { volume: { window_ms: 1000, token_cap: 0, degrade_at: 0.5, confirmed: true } } });
    expect(w.volume).toEqual({ windowMs: 1000, tokenCap: 0, requestCap: 2000, degradeAt: 0.5, queueResetThresholdMs: 900_000, provisional: false });
    expect(w.leverage).toEqual(DEFAULT_LANE_WINDOWS.leverage);
    expect(laneWindowsFromConfig({})).toEqual(DEFAULT_LANE_WINDOWS);
  });

  test("hostile config: defaults or named LaneConfigError, never raw TypeError", () => {
    expect(laneWindowsFromConfig(N)).toEqual(DEFAULT_LANE_WINDOWS);
    expect(laneWindowsFromConfig("x" as never)).toEqual(DEFAULT_LANE_WINDOWS);
    expect(laneWindowsFromConfig({ lanes: "x" as never })).toEqual(DEFAULT_LANE_WINDOWS);
    expect(laneWindowsFromConfig({ lanes: { volume: "x" as never } })).toEqual(DEFAULT_LANE_WINDOWS);
    const circular: Record<string, unknown> = {}; circular.self = circular;
    for (const bad of [circular, Symbol("s"), { valueOf() { throw new Error("boom"); } }, 10n ** 400n]) {
      expect(() => laneWindowsFromConfig({ lanes: { volume: { window_ms: bad as never } } })).toThrow(LaneConfigError);
    }
    expect(() => laneWindowsFromConfig({ lanes: { volume: { degrade_at: circular as never } } })).toThrow(LaneConfigError);
    expect(() => laneWindowsFromConfig({ get lanes() { throw new Error("boom"); } } as never)).toThrow(LaneConfigError);
    // defaults are not shared mutable state
    const w = laneWindowsFromConfig(N);
    w.volume.tokenCap = 1;
    expect(DEFAULT_LANE_WINDOWS.volume.tokenCap).toBe(5_000_000);
  });
});

describe("LaneLedger core bounds", () => {
  test("normal record/state/hint/caps unchanged", () => {
    const l = ledger();
    expect(l.record("feverdream/minimax-m2.5", { tokensIn: 100, tokensOut: 50, estimated: false }, T0)).toBe("volume");
    const s = l.state("volume", T0);
    expect(s.usedTokens).toBe(150);
    expect(s.requests).toBe(1);
    expect(s.capped).toBe(false);
    expect(l.recordHint("feverdream/minimax-m2.5", { retryAfterMs: 60_000 }, T0)).toBe("volume");
    expect(l.state("volume", T0).capped).toBe(true);
    const l2 = ledger();
    l2.recordGatewayCaps("volume", { tokenCap: 1000, remainingTokens: 900 }, T0);
    expect(l2.state("volume", T0).tokenCap).toBe(1000);
    expect(l2.state("volume", T0).providerReported?.remainingTokens).toBe(900);
  });

  test("hostile now never wipes a window or throws RangeError", () => {
    const l = ledger();
    l.record("minimax", { tokensIn: 500, tokensOut: 500, estimated: false }, T0);
    for (const badNow of [NaN, Infinity, -Infinity, -1, 1e16, "x" as never, N]) {
      l.record("minimax", { tokensIn: 1, tokensOut: 1, estimated: false }, badNow);
      expect(l.state("volume", badNow).usedTokens).toBeGreaterThanOrEqual(1000);
    }
    expect(l.state("volume", T0).requests).toBe(8);
  });

  test("hostile lane/model/usage/hints/caps: no throw, no wrong-lane spend", () => {
    const l = ledger();
    expect(() => l.state("bogus" as never, T0)).toThrow(LaneConfigError);
    expect(() => l.state(N, T0)).toThrow(LaneConfigError);
    expect(l.record(N, { tokensIn: 10, tokensOut: 10, estimated: false }, T0)).toBe("volume");
    expect(l.record("", { tokensIn: 10, tokensOut: 10, estimated: false }, T0)).toBe("volume");
    expect(l.record("minimax", N, T0)).toBe("volume");
    expect(l.state("volume", T0).usedTokens).toBe(0);
    expect(l.state("volume", T0).requests).toBe(0);

    expect(l.recordHint(N, { retryAfterMs: 60_000 }, T0)).toBe("volume");
    expect(l.recordHint("minimax", N, T0)).toBe("volume");
    expect(l.recordHint("minimax", { retryAfterMs: NaN }, T0)).toBe("volume");
    expect(l.recordHint("minimax", { retryAfterMs: "60000" as never }, T0)).toBe("volume");
    expect(l.state("volume", T0).capped).toBe(false);

    l.recordGatewayCaps("__proto__" as never, { tokenCap: 5 }, T0);
    l.recordGatewayCaps(N, { tokenCap: 5 }, T0);
    l.recordGatewayCaps("volume", N, T0);
    l.recordGatewayCaps("volume", { tokenCap: 5 }, NaN); // observedAt sanitised, no RangeError
    expect(l.state("volume", T0).tokenCap).toBe(5);
    expect(({} as Record<string, unknown>).tokenCap).toBeUndefined();
  });

  test("hostile constructor args degrade to in-memory defaults", () => {
    const noPath = new LaneLedger(N, N, N, N);
    expect(noPath.state("volume", T0).tokenCap).toBe(DEFAULT_LANE_WINDOWS.volume.tokenCap);
    expect(noPath.record("minimax", { tokensIn: 3, tokensOut: 2, estimated: false }, T0)).toBe("volume");
    expect(noPath.state("volume", T0).usedTokens).toBe(5);
    const nanClock = new LaneLedger(join(tmpTracker.dir("ra-lanes-bounds-"), "u.json"),
      structuredClone(DEFAULT_LANE_WINDOWS), () => NaN);
    expect(Number.isFinite(nanClock.state("volume").resetInMs)).toBe(true);
    const partial = new LaneLedger(join(tmpTracker.dir("ra-lanes-bounds-"), "u.json"),
      { volume: { windowMs: NaN, tokenCap: -5 } } as never, () => T0, "x" as never);
    expect(partial.state("volume", T0).tokenCap).toBe(DEFAULT_LANE_WINDOWS.volume.tokenCap);
    expect(partial.state("leverage", T0).tokenCap).toBe(DEFAULT_LANE_WINDOWS.leverage.tokenCap);
  });
});

describe("recordLane* + fmt bounds", () => {
  test("recordLaneFromChat: normal exact, hostile sanitised/no-throw", () => {
    const l = ledger();
    recordLaneFromChat("minimax", true, { prompt_tokens: 100, completion_tokens: 50 }, undefined, l);
    expect(l.state("volume", T0).usedTokens).toBe(150);
    recordLaneFromChat(N, true, { prompt_tokens: 100 }, undefined, l);
    recordLaneFromChat("minimax", true, { prompt_tokens: "900" as never, completion_tokens: NaN }, undefined, l);
    recordLaneFromChat("minimax", true, { prompt_tokens: -5, completion_tokens: Infinity }, undefined, l);
    recordLaneFromChat("minimax", true, N, { in: NaN, out: "x" as never }, l);
    recordLaneFromChat("minimax", true, { prompt_tokens: 10 }, undefined, N);
    recordLaneFromChat("minimax", true, { prompt_tokens: 10 }, undefined, {} as never);
    expect(l.state("volume", T0).usedTokens).toBe(150);
    expect(l.state("volume", T0).requests).toBe(1);
    // estimate path still works with sane approxChars
    recordLaneFromChat("minimax", true, null, { in: 400, out: 80 }, l);
    expect(l.state("volume", T0).estimatedTokens).toBe(120);
  });

  test("recordLaneHintFromError + fmtResetIn + formatProviderReported hostile", () => {
    const l = ledger();
    recordLaneHintFromError({ name: "ProviderError", kind: "rate-limit", retryAfterMs: 60_000 }, "minimax", l, T0);
    expect(l.state("volume", T0).capped).toBe(true);
    const l2 = ledger();
    recordLaneHintFromError({ get name() { throw new Error("boom"); } }, "minimax", l2, T0);
    recordLaneHintFromError(N, "minimax", l2, T0);
    recordLaneHintFromError({ name: "ProviderError", kind: "rate-limit", retryAfterMs: 60_000 }, "minimax", N, T0);
    expect(l2.state("volume", T0).capped).toBe(false);

    expect(fmtResetIn(0)).toBe("now");
    expect(fmtResetIn(45_000)).toBe("45s");
    expect(fmtResetIn(5 * 60_000)).toBe("5m");
    expect(fmtResetIn(90 * 60_000)).toBe("1h 30m");
    for (const bad of [NaN, Infinity, -Infinity, "x" as never, N]) expect(fmtResetIn(bad)).toBe("now");

    expect(formatProviderReported(N)).toBeNull();
    expect(formatProviderReported({ get providerReported() { throw new Error("boom"); } } as never)).toBeNull();
  });
});
