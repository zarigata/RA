// router-lanes.test.ts — usage-aware routing decisions (P5.1-prep).
// Pins the full decision matrix (work class × lane state), wave
// pacing, Legion spawn routing (queue-until-reset with a fake clock,
// leverage denial), bench pacing refusal, and the fake-gateway
// end-to-end: probe → pace → degrade → deny, all offline.

import { describe, test, expect, beforeEach, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LaneLedger, DEFAULT_LANE_WINDOWS, type LaneWindowConfig } from "../src/usage-lanes.ts";
import { routeWork, paceWave, LanePacingError } from "../src/router-lanes.ts";
import { LegionLead } from "../src/legion/lead.ts";
import { probeProvider } from "../src/provider-probe.ts";
import { startFakeGateway, FAKE_TOKEN } from "./fake-gateway.ts";

const T0 = Date.parse("2026-12-04T12:00:00Z");
const OPUS = "feverdream/claude-opus-5";
const FREE = "feverdream/minimax-m2.5";
const FREE2 = "feverdream/deepseek-v4.1-flash";
const LOCAL = "ollama-lan/qwen3-coder:30b";

function windows(over: Partial<Record<string, Partial<LaneWindowConfig>>> = {}): Record<"leverage" | "volume" | "local", LaneWindowConfig> {
  const base = structuredClone(DEFAULT_LANE_WINDOWS);
  for (const [lane, patch] of Object.entries(over)) Object.assign(base[lane as keyof typeof base], patch);
  return base;
}

let path: string;
beforeEach(() => {
  path = join(tmpTracker.dir("ra-router-"), "usage-lanes.json");
});

function ledger(over: Partial<Record<string, Partial<LaneWindowConfig>>> = {}, clock: () => number = () => T0): LaneLedger {
  return new LaneLedger(path, windows(over), clock);
}

function spend(l: LaneLedger, model: string, tokens: number, now = T0): void {
  l.record(model, { tokensIn: tokens, tokensOut: 0, estimated: false }, now);
}

describe("routeWork decision matrix", () => {
  test("leverage-class routes to the leverage lane when it fits", () => {
    const d = routeWork({ workClass: "leverage", candidates: [OPUS, FREE], ledger: ledger(), estTokens: 1000, now: T0 });
    expect(d.action).toBe("route");
    if (d.action === "route") { expect(d.model).toBe(OPUS); expect(d.lane).toBe("leverage"); expect(d.degraded).toBe(false); }
  });

  test("leverage-class queues until the leverage reset when capped (never downgrades)", () => {
    const l = ledger({ leverage: { tokenCap: 10_000, windowMs: 600_000 } });
    spend(l, OPUS, 10_000);
    const d = routeWork({ workClass: "leverage", candidates: [OPUS, FREE], ledger: l, estTokens: 100, now: T0 });
    expect(d.action).toBe("queue");
    if (d.action === "queue") {
      expect(d.waitUntil).toBe(new Date(T0 + 600_000).toISOString());
      expect(d.waitMs).toBe(600_000);
    }
  });

  test("leverage-class with no leverage candidate denies by name", () => {
    const d = routeWork({ workClass: "leverage", candidates: [FREE, LOCAL], ledger: ledger(), now: T0 });
    expect(d.action).toBe("deny");
    if (d.action === "deny") expect(d.reason).toContain("no leverage-lane candidate");
  });

  test("volume-class never routes to leverage — deny when only leverage is offered", () => {
    const d = routeWork({ workClass: "volume", candidates: [OPUS], ledger: ledger(), now: T0 });
    expect(d.action).toBe("deny");
    if (d.action === "deny") expect(d.reason).toContain("never routes to the leverage lane");
  });

  test("volume-class calm: first volume candidate wins, leverage skipped", () => {
    const d = routeWork({ workClass: "volume", candidates: [OPUS, FREE, LOCAL], ledger: ledger(), estTokens: 100, now: T0 });
    expect(d.action).toBe("route");
    if (d.action === "route") { expect(d.model).toBe(FREE); expect(d.degraded).toBe(false); }
  });

  test("near-cap (≥80%) degrades to the freest lane", () => {
    const l = ledger({ volume: { tokenCap: 10_000, windowMs: 600_000 } });
    spend(l, FREE, 8_500); // 85% of the volume window
    const d = routeWork({ workClass: "volume", candidates: [FREE, LOCAL], ledger: l, estTokens: 100, now: T0 });
    expect(d.action).toBe("route");
    if (d.action === "route") { expect(d.model).toBe(LOCAL); expect(d.lane).toBe("local"); expect(d.degraded).toBe(true); }
  });

  test("volume capped, local fits: routes local; both capped: queues to earliest reset", () => {
    const l = ledger({ volume: { tokenCap: 10_000, windowMs: 600_000 }, local: { tokenCap: 5_000, windowMs: 300_000 } });
    spend(l, FREE, 10_000);
    const d1 = routeWork({ workClass: "volume", candidates: [FREE, LOCAL], ledger: l, estTokens: 100, now: T0 });
    expect(d1.action).toBe("route");
    if (d1.action === "route") expect(d1.model).toBe(LOCAL);
    spend(l, LOCAL, 5_000);
    const d2 = routeWork({ workClass: "volume", candidates: [FREE, LOCAL], ledger: l, estTokens: 100, now: T0 });
    expect(d2.action).toBe("queue");
    if (d2.action === "queue") expect(d2.waitUntil).toBe(new Date(T0 + 300_000).toISOString()); // local resets first
  });

  test("estimate larger than every cap denies (split the work), uncapped local rescues", () => {
    const l = ledger({ volume: { tokenCap: 10_000 }, local: { tokenCap: 20_000 } });
    const d = routeWork({ workClass: "volume", candidates: [FREE, LOCAL], ledger: l, estTokens: 50_000, now: T0 });
    expect(d.action).toBe("deny");
    if (d.action === "deny") expect(d.reason).toContain("split the work");
    const l2 = ledger({ volume: { tokenCap: 10_000 } }); // local uncapped by default
    const d2 = routeWork({ workClass: "volume", candidates: [FREE, LOCAL], ledger: l2, estTokens: 50_000, now: T0 });
    expect(d2.action).toBe("route");
    if (d2.action === "route") expect(d2.model).toBe(LOCAL);
  });

  test("spawn estimate that exceeds remaining (but not cap) queues, never fails mid-flight", () => {
    const l = ledger({ leverage: { tokenCap: 10_000, windowMs: 600_000 } });
    spend(l, OPUS, 9_500);
    const d = routeWork({ workClass: "leverage", candidates: [OPUS], ledger: l, estTokens: 1_000, now: T0 });
    expect(d.action).toBe("queue");
  });
});

describe("paceWave", () => {
  test("fits → start; near reset → wait; far reset → schedule-after-reset with exact time", () => {
    const l = ledger({ volume: { tokenCap: 10_000, windowMs: 3_600_000, queueResetThresholdMs: 900_000 } });
    expect(paceWave([{ lane: "volume", estTokens: 5_000 }], l, T0).action).toBe("start");
    spend(l, FREE, 8_000);
    const far = paceWave([{ lane: "volume", estTokens: 5_000 }], l, T0);
    expect(far.action).toBe("schedule-after-reset");
    if (far.action === "schedule-after-reset") expect(far.resetAt).toBe(new Date(T0 + 3_600_000).toISOString());
    const near = paceWave([{ lane: "volume", estTokens: 5_000 }], l, T0 + 3_300_000);
    expect(near.action).toBe("wait");
    if (near.action === "wait") expect(near.waitMs).toBe(300_000);
  });

  test("wave larger than the cap itself refuses", () => {
    const l = ledger({ leverage: { tokenCap: 10_000 } });
    const d = paceWave([{ lane: "leverage", estTokens: 20_000 }], l, T0);
    expect(d.action).toBe("refuse");
  });
});

describe("Legion spawn routing", () => {
  test("queued spawn waits for the reset (fake clock) then runs; usage settles into the ledger", async () => {
    let now = T0;
    const l = ledger({ leverage: { tokenCap: 10_000, windowMs: 600_000 } }, () => now);
    spend(l, OPUS, 10_000, now);
    const lead = new LegionLead({
      project: "router-proof",
      cwd: process.cwd(),
      config: { projectBudgetTokens: 1_000_000 },
      runLlm: async () => ({ text: "planned", tokensIn: 100, tokensOut: 50, costUsd: 0 }),
      laneRouter: {
        ledger: l,
        candidates: [OPUS, FREE],
        now: () => now,
        sleep: async (ms) => { now += ms; },
      },
    });
    const report = await lead.run([{ id: "plan", title: "plan the thing", role: "planner", prompt: "plan" }]);
    expect(report.results[0]!.status).toBe("done");
    expect(report.results[0]!.model).toBe(OPUS);
    expect(now).toBe(T0 + 600_000); // slept exactly to the reset
    expect(l.state("leverage", now).usedTokens).toBe(150); // settled into the fresh window
  });

  test("volume task pinned to a leverage model is denied by name, zero spend", async () => {
    const l = ledger();
    const lead = new LegionLead({
      project: "router-proof",
      cwd: process.cwd(),
      config: { projectBudgetTokens: 1_000_000 },
      runLlm: async () => ({ text: "should not run", tokensIn: 1, tokensOut: 1, costUsd: 0 }),
      laneRouter: { ledger: l, now: () => T0, sleep: async () => {} },
    });
    const report = await lead.run([{ id: "scan", title: "scan files", role: "scout", model: OPUS, prompt: "scan" }]);
    expect(report.results[0]!.status).toBe("denied");
    expect(report.results[0]!.summary).toContain("never routes to the leverage lane");
    expect(l.state("leverage", T0).usedTokens).toBe(0);
  });

  test("volume task degrades to local near the volume cap", async () => {
    const l = ledger({ volume: { tokenCap: 10_000, windowMs: 600_000 } });
    spend(l, FREE, 9_000);
    const lead = new LegionLead({
      project: "router-proof",
      cwd: process.cwd(),
      config: { projectBudgetTokens: 1_000_000 },
      runLlm: async ({ model }) => ({ text: `ran on ${model}`, tokensIn: 10, tokensOut: 5, costUsd: 0 }),
      laneRouter: { ledger: l, candidates: [FREE, LOCAL], now: () => T0, sleep: async () => {} },
    });
    const report = await lead.run([{ id: "scan", title: "scan files", role: "scout", prompt: "scan" }]);
    expect(report.results[0]!.status).toBe("done");
    expect(report.results[0]!.model).toBe(LOCAL);
    expect(report.results[0]!.summary).toContain("lane router");
    expect(l.state("local", T0).usedTokens).toBe(15);
  });
});

describe("bench wave pacing", () => {
  test("live wave that would blow the window refuses with the exact reset (exit-5 class)", async () => {
    const { runBench } = await import("../src/bench/run.ts");
    // Cap must exceed the wave estimate (which follows recorded medians
    // and grows as bench data lands — 404k tok on 2026-12-13) while the
    // remaining window must not: that is the schedule-after-reset shape.
    // A cap below the estimate is the refuse shape, pinned separately.
    const l = ledger({ volume: { tokenCap: 10_000_000, windowMs: 3_600_000 } });
    spend(l, FREE, 9_999_900); // 100 tok left; the wave estimate cannot fit
    const fakeLane = async () => ({ tokensIn: 1, tokensOut: 1, costUsd: 0, wallMs: 1, tokensEstimated: false });
    await expect(runBench({
      suite: "tb", model: FREE, profileIds: ["minimax-m2.5"], runs: 1, live: true,
      lane: fakeLane, writeArtifacts: false,
      pacing: { ledger: l, now: () => T0, sleep: async () => {} },
    })).rejects.toBeInstanceOf(LanePacingError);
    try {
      await runBench({
        suite: "tb", model: FREE, profileIds: ["minimax-m2.5"], runs: 1, live: true,
        lane: fakeLane, writeArtifacts: false,
        pacing: { ledger: l, now: () => T0, sleep: async () => {} },
      });
      expect.unreachable();
    } catch (e) {
      expect((e as LanePacingError).exitCode).toBe(5);
      expect((e as LanePacingError).resetAt).toBe(new Date(T0 + 3_600_000).toISOString());
    }
  });

  test("live wave exceeding the whole window cap refuses by name, no reset promised", async () => {
    const { runBench } = await import("../src/bench/run.ts");
    const l = ledger({ volume: { tokenCap: 1_000, windowMs: 3_600_000 } });
    const fakeLane = async () => ({ tokensIn: 1, tokensOut: 1, costUsd: 0, wallMs: 1, tokensEstimated: false });
    try {
      await runBench({
        suite: "tb", model: FREE, profileIds: ["minimax-m2.5"], runs: 1, live: true,
        lane: fakeLane, writeArtifacts: false,
        pacing: { ledger: l, now: () => T0, sleep: async () => {} },
      });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(LanePacingError);
      expect((e as LanePacingError).exitCode).toBe(5);
      // Refuse = cannot fit even after reset, so no reset time is promised.
      expect((e as LanePacingError).resetAt).toBeUndefined();
      expect((e as Error).message).toContain("split the wave");
    }
  });

  test("recorded waves never pace (no window consumed)", async () => {
    const { runBench } = await import("../src/bench/run.ts");
    const l = ledger({ volume: { tokenCap: 1, windowMs: 3_600_000 } });
    spend(l, FREE, 1);
    const { summary } = await runBench({
      suite: "tb", model: FREE, profileIds: ["minimax-m2.5"], runs: 1, live: false,
      taskIds: ["tb-log-count"], writeArtifacts: false,
      pacing: { ledger: l, now: () => T0 },
    });
    expect(summary.rows).toBe(1);
  });
});

describe("fake-gateway end-to-end (probe → pace → degrade → deny)", () => {
  test("probe maps lanes, pacing schedules after reset, clock advance frees the wave", async () => {
    const gw = startFakeGateway({ now: () => T0, tokenCap: 500_000, resetInMs: 3_600_000 });
    try {
      const l = ledger({ volume: { tokenCap: 10_000, windowMs: 3_600_000 } });
      const config = { provider: { feverdream: { options: { baseURL: gw.baseURL, apiKey: "{env:FEVERDREAM_TOKEN}" } } } };
      const env = { FEVERDREAM_TOKEN: FAKE_TOKEN };
      const probe = await probeProvider("feverdream", config, env, { writeMap: false, ledger: l, now: () => T0 });
      expect(probe.models[0]!.id).toBe("opus-5"); // leverage first
      expect(probe.laneCounts).toEqual({ leverage: 1, volume: 2, local: 0 });
      // Gateway caps folded into the ledger (500k beats the 10k config).
      expect(l.state("volume", T0).tokenCap).toBe(500_000);
      expect(l.state("volume", T0).capSource).toBe("gateway");

      // Spend the volume window down via the fake gateway's usage shape.
      spend(l, FREE, 499_000);
      const paced = paceWave([{ lane: "volume", estTokens: 5_000, label: "bench tb" }], l, T0);
      expect(paced.action).toBe("schedule-after-reset");
      // After the reset the same wave starts.
      const freed = paceWave([{ lane: "volume", estTokens: 5_000, label: "bench tb" }], l, T0 + 3_600_000);
      expect(freed.action).toBe("start");

      // A scripted 429 folds its reset into the ledger via the hint seam.
      gw.rateLimitNext("minimax-m2.5", 600_000);
      const res = await fetch(`${gw.baseURL}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${FAKE_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "minimax-m2.5", messages: [{ role: "user", content: "hi" }] }),
      });
      expect(res.status).toBe(429);
      const { rateLimitHints } = await import("../../anubis/src/provider-error.ts");
      const { recordLaneHintFromError } = await import("../src/usage-lanes.ts");
      const { providerErrorFromStatus } = await import("../../anubis/src/provider-error.ts");
      const err = providerErrorFromStatus("chat", res.status, await res.text(), "feverdream", res.headers);
      recordLaneHintFromError(err, FREE, l, T0 + 3_600_000);
      const capped = l.state("volume", T0 + 3_600_000);
      expect(capped.capped).toBe(true);
      expect(capped.resetSource).toBe("provider");
      expect(rateLimitHints(res.headers).retryAfterMs).toBe(600_000);

      // Volume work with the gateway lane capped degrades to local.
      const d = routeWork({ workClass: "volume", candidates: [FREE, LOCAL], ledger: l, estTokens: 100, now: T0 + 3_600_000 });
      expect(d.action).toBe("route");
      if (d.action === "route") expect(d.model).toBe(LOCAL);
    } finally {
      gw.stop();
    }
  });
});

describe("hostile pacing waits (W1-m residual)", () => {
  test("paceWave schedules instead of arming a timer-overflow wait", () => {
    // 30-day window + 30-day inline threshold: reset wait > 2^31-1
    // would collapse setTimeout to ~1ms and start into a spent window.
    const l = ledger({ volume: { windowMs: 2_592_000_000, queueResetThresholdMs: 2_592_000_000, tokenCap: 100 } });
    spend(l, FREE, 100);
    const d = paceWave([{ lane: "volume", estTokens: 50 }], l, T0);
    expect(d.action).toBe("schedule-after-reset");
  });
  test("paceWave still waits inline for a near reset under a huge threshold", () => {
    const l = ledger({ volume: { windowMs: 60_000, queueResetThresholdMs: 2_592_000_000, tokenCap: 100 } });
    spend(l, FREE, 100);
    const d = paceWave([{ lane: "volume", estTokens: 50 }], l, T0);
    expect(d.action).toBe("wait");
    if (d.action === "wait") expect(d.waitMs).toBe(60_000);
  });
});
