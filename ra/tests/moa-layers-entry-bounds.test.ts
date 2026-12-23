// W1-m (2026-12-23): moa/layers.ts entry null/hostile bounds (first
// surface beyond legion/*; env/lanes/providers/models delegates were
// already bounded). Pre-fix proven live: resolveLayerPlan raw
// TypeError on null config/options, NaN layers poisoned the plan,
// fractional layers, junk models/critics/role passed through, models
// as a bare string; budgetUsd NaN silently DISABLED the cost cap in
// runLayeredMoa (est > NaN is false — run completed), negative/1e15
// budgets accepted; agreementMatrix raw TypeError on null/[null]/
// junk output and unbounded outputs x scan (5,000 x 10k chars);
// estimateMoaCost raw TypeError on null plan/task, unbounded
// model/critic loops; shouldSuggestMoa raw TypeError on null config;
// parseMoaArgs raw TypeError on null/junk argv, 1e21 layers/budget
// accepted; withMoaTimeout raw TypeError on null config, 1e12 s ->
// timeout_ms 1e15, junk agent_limits spread into char keys;
// runLayeredMoa raw TypeError on null task/options, NaN concurrency
// reached settledPool. Fix (PROVISIONAL deny/default/clamp, named
// refusal where the path already throws named): plan lists
// string-filtered + capped (models 64, critics 16), layers floored
// 1..3 with junk falling through the precedence chain, budget first
// finite >= 0 in chain capped $1M (NaN explicit falls back to the
// config cap instead of disabling it), agreement capped 64 outputs
// x 64k scan chars, cost loops capped, argv capped 256 text flags
// with numeric ceilings, timeout capped 86,400 s, concurrency
// clamped 1..16. Normal behaviour identical (pinned below +
// moa-layers/moa-args neighbours). Recorded fake runner only — no
// paid model runs.

import { describe, expect, test } from "bun:test";
import {
  agreementMatrix, estimateMoaCost, parseMoaArgs, resolveLayerPlan,
  runLayeredMoa, shouldSuggestMoa, withMoaTimeout, LayeredMoaError,
} from "../src/moa/layers.ts";

const cfg: any = { model: "m-main", small_model: "m-small" };
const fakeRun = async () => ({ output: "ok src/a.ts" }) as any;
const fakeSynth = async () => "syn";

describe("resolveLayerPlan entry bounds", () => {
  test("null config/options deny to defaults, no raw TypeError", () => {
    expect(resolveLayerPlan(null as any).models).toEqual(["ollama-lan/qwen3.8:latest"]);
    expect(resolveLayerPlan(cfg, null as any)).toEqual({
      models: ["m-small", "m-main"], role: "general",
      critics: ["maat", "sekhmet"], layers: 2, budgetUsd: undefined,
    });
    expect(resolveLayerPlan([] as any, "junk" as any).layers).toBe(2);
  });
  test("NaN/fractional layers floor + fall through chain", () => {
    expect(resolveLayerPlan(cfg, { layers: NaN }).layers).toBe(2);
    expect(resolveLayerPlan({ ...cfg, moa: { layers: 3 } }, { layers: NaN }).layers).toBe(3);
    expect(resolveLayerPlan(cfg, { layers: 2.7 }).layers).toBe(2);
    expect(resolveLayerPlan(cfg, { layers: Infinity }).layers).toBe(2);
  });
  test("junk models/critics/role filtered, capped, string-models denied", () => {
    expect(resolveLayerPlan(cfg, { models: [null, 42, ""] as any }).models).toEqual([]);
    expect(resolveLayerPlan(cfg, { models: "abc" as any }).models).toEqual(["m-small", "m-main"]);
    expect(resolveLayerPlan(cfg, { models: Array(500).fill("m") }).models.length).toBe(64);
    expect(resolveLayerPlan(cfg, { critics: [null, "c1"] as any }).critics).toEqual(["c1"]);
    expect(resolveLayerPlan(cfg, { critics: Array(500).fill("c") }).critics.length).toBe(16);
    expect(resolveLayerPlan(cfg, { role: 42 as any }).role).toBe("general");
    expect(resolveLayerPlan(cfg, { role: "x".repeat(500) }).role.length).toBe(128);
  });
  test("budget: NaN/negative fall through, huge capped, valid kept", () => {
    expect(resolveLayerPlan(cfg, { budgetUsd: NaN }).budgetUsd).toBeUndefined();
    expect(resolveLayerPlan({ ...cfg, moa: { budget_usd: 0.5 } }, { budgetUsd: NaN }).budgetUsd).toBe(0.5);
    expect(resolveLayerPlan(cfg, { budgetUsd: -5 }).budgetUsd).toBeUndefined();
    expect(resolveLayerPlan(cfg, { budgetUsd: 1e15 }).budgetUsd).toBe(1_000_000);
    expect(resolveLayerPlan(cfg, { budgetUsd: 2.5 }).budgetUsd).toBe(2.5);
  });
  test("junk preset still refused by name; valid preset unchanged", () => {
    expect(() => resolveLayerPlan({ ...cfg, teams: { x: "junk" } }, { team: "x" })).toThrow(/Unknown team preset/);
    expect(() => resolveLayerPlan(cfg, { team: "nope" })).toThrow(/Unknown team preset/);
    const plan = resolveLayerPlan({ ...cfg, teams: { sec: { critics: ["a"], layers: 3 } } }, { team: "sec" });
    expect(plan.critics).toEqual(["a"]);
    expect(plan.layers).toBe(3);
  });
});

describe("agreementMatrix / estimateMoaCost / shouldSuggestMoa bounds", () => {
  test("agreement junk denies to empty report", () => {
    expect(agreementMatrix(null as any)).toEqual({ files: [], consensus: 1, notes: [] });
    expect(agreementMatrix([null] as any).files).toEqual([]);
    expect(agreementMatrix([{ source: 1, output: null }] as any).files).toEqual([]);
  });
  test("agreement huge input capped (64 outputs, bounded mentionedBy)", () => {
    const r = agreementMatrix(Array.from({ length: 5000 }, (_, i) => ({ source: "s" + i, output: "a.ts ".repeat(2000) })));
    expect(r.files[0]!.mentionedBy.length).toBeLessThanOrEqual(64);
    expect(r.consensus).toBeGreaterThan(0);
    const normal = agreementMatrix([
      { source: "a", output: "edit src/x.ts" }, { source: "b", output: "edit src/x.ts and src/y.ts" },
    ]);
    expect(normal.files.length).toBe(2);
  });
  test("cost junk denies to 0, loops capped, normal estimate finite", () => {
    expect(estimateMoaCost(null as any, "x")).toBe(0);
    expect(estimateMoaCost({ models: ["m"], role: "g", critics: [], layers: 1 }, null as any)).toBeGreaterThanOrEqual(0);
    const huge = estimateMoaCost({ models: Array(100_000).fill("m"), role: "g", critics: Array(100_000).fill("c"), layers: 2 }, "x");
    expect(Number.isFinite(huge)).toBe(true);
    expect(estimateMoaCost({ models: ["m"], role: "g", critics: ["c"], layers: NaN }, "x")).toBeGreaterThanOrEqual(0);
  });
  test("suggest junk task/config denies to null", () => {
    expect(shouldSuggestMoa(null as any, cfg)).toBeNull();
    expect(shouldSuggestMoa("redesign everything", null as any)).toBeNull();
    expect(shouldSuggestMoa("fix typo", cfg)).toBeNull();
  });
});

describe("parseMoaArgs / withMoaTimeout bounds", () => {
  test("argv junk refused by name (UsageError, not TypeError)", () => {
    expect(() => parseMoaArgs(null as any)).toThrow(/text flags/);
    expect(() => parseMoaArgs([null] as any)).toThrow(/text flags/);
    expect(() => parseMoaArgs(Array(300).fill("--json"))).toThrow(/text flags/);
    expect(parseMoaArgs(["--layers", "3"])).toEqual({ layers: "3" });
  });
  test("huge numeric flags refused by name", () => {
    expect(() => parseMoaArgs(["--layers", "999999999999999999999"])).toThrow(/positive integer/);
    expect(() => parseMoaArgs(["--concurrency", "1000"])).toThrow(/positive integer/);
    expect(() => parseMoaArgs(["--budget", "999999999999999999999"])).toThrow(/USD amount/);
    expect(parseMoaArgs(["--budget", "0.50"])).toEqual({ budget: "0.50" });
  });
  test("timeout junk config/seconds refused by name, junk limits denied", () => {
    expect(() => withMoaTimeout(null as any, "5")).toThrow(/loaded config/);
    expect(() => withMoaTimeout({}, "1e12")).toThrow(/seconds > 0/);
    expect(withMoaTimeout({ agent_limits: "junk" } as any, "5")).toEqual({ agent_limits: { timeout_ms: 5000 } });
    expect(withMoaTimeout({ agent_limits: { timeout_ms: 1 } }, undefined)).toEqual({ agent_limits: { timeout_ms: 1 } });
    expect(withMoaTimeout({}, "120")).toEqual({ agent_limits: { timeout_ms: 120_000 } });
  });
});

describe("runLayeredMoa entry bounds (recorded fake runner)", () => {
  test("null task refused by name; junk options/hooks deny to defaults", async () => {
    await expect(runLayeredMoa(null as any, cfg, { cwd: "/tmp" } as any)).rejects.toThrow(/needs a task/);
    const r = await runLayeredMoa("task", cfg, null as any, {
      models: ["m1"], layers: 1, runAgent: fakeRun, synthesize: fakeSynth,
      onProgress: "junk", boardName: 42,
    } as any);
    expect(r.status).toBe("completed");
    expect(r.synthesis).toBe("syn");
  });
  test("NaN budget no longer disables the config cost cap", async () => {
    await expect(runLayeredMoa("task", { ...cfg, moa: { budget_usd: 0.0001 } }, { cwd: "/tmp" } as any, {
      models: ["cloud/big"], layers: 1, budgetUsd: NaN, runAgent: fakeRun, synthesize: fakeSynth,
    })).rejects.toThrow(/exceeds budget|Unknown model/);
  });
  test("NaN/huge concurrency clamped, run completes", async () => {
    for (const concurrency of [NaN, 1e9, -3, 2.7]) {
      const r = await runLayeredMoa("task", cfg, { cwd: "/tmp" } as any, {
        models: ["m1", "m2"], layers: 1, concurrency, runAgent: fakeRun, synthesize: fakeSynth,
      });
      expect(r.status).toBe("completed");
      expect(r.results.length).toBe(2);
    }
  });
  test("LayeredMoaError junk message/results denied", () => {
    const e = new LayeredMoaError(null as any, null as any);
    expect(e.message).toBe("Layered MoA failed");
    expect(e.results).toEqual([]);
  });
});
