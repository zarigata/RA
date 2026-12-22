// W1-m residual: intelligence/experience delegate hostile-shape bounds.
// Top renders were already bounded; delegates behind them threw raw
// TypeErrors or rendered NaN/negative/exponent values as fact.
import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { detectHardware, estimateModelFit, fmtBytes, formatHardware } from "../src/hardware.ts";
import { classifyComplexity } from "../src/routing-engine.ts";
import { endpointClassForModel, levelForModel, policyFromIntelligence, resolveIntelligence } from "../src/intelligence-config.ts";
import { ExperienceStore } from "../src/experience-store.ts";
import { buildIntelligenceSnapshot } from "../src/observability.ts";

const N = null as any;
const BIG = "x".repeat(100_000);

describe("W1-m intelligence/experience delegate bounds", () => {
  test("hardware delegates: hostile shapes normalize, normal byte-identical", () => {
    expect(fmtBytes(16 * 1024 ** 3)).toBe("16.0 GiB");
    expect(fmtBytes(512 * 1024 ** 2)).toBe("512 MiB");
    expect(fmtBytes(42)).toBe("42 B");
    expect(fmtBytes(2 * 1024 ** 4)).toBe("2.0 TiB");
    for (const bad of [NaN, -5, N, undefined, Infinity, "9" as any]) expect(fmtBytes(bad)).toBe("unknown");
    expect(fmtBytes(1e308)).toBe(">9999 EiB");
    const hw = detectHardware({ exec: () => { throw new Error("x"); }, totalmemFn: () => 16 * 1024 ** 3, cpusFn: () => [{ model: "T" }] });
    expect(formatHardware(hw)).toContain("RAM 16.0 GiB");
    const hostile = detectHardware({ totalmemFn: () => NaN, cpusFn: () => N, exec: () => { throw new Error("x"); } });
    expect(hostile.ramBytes).toBe(0);
    expect(hostile.cpuCount).toBe(0);
    expect(hostile.cpuModel).toBeNull();
    expect(detectHardware(N).cpuCount).toBeGreaterThanOrEqual(0);
    const fit = estimateModelFit({ paramsB: 7, quantBits: 4, contextTokens: 8192, hardware: hw });
    expect(fit.weightsBytes).toBe(Math.round(7e9 * 0.5));
    for (const bad of [N, {}, { paramsB: NaN, quantBits: NaN }, { paramsB: -7, quantBits: 0, hardware: N }, { paramsB: 1e308, contextTokens: 1e308, concurrency: 1e308, arch: { layers: NaN, kvHeads: 1, headDim: 1 }, hardware: { ramBytes: -1, vram: { status: "detected", bytes: NaN } } }]) {
      const f = estimateModelFit(bad);
      expect(Number.isFinite(f.totalBytes)).toBe(true);
      expect(f.totalBytes).toBeGreaterThanOrEqual(0);
      expect(f.totalBytes).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);
      expect(["fits", "tight", "exceeds"]).toContain(f.verdict);
    }
  });

  test("routing/config delegates: null shapes get honest defaults, no cloud", () => {
    expect(classifyComplexity("fix the parser in a.ts").score).toBeGreaterThan(0);
    expect(classifyComplexity(N).signals.taskChars).toBe(0);
    expect(classifyComplexity("x".repeat(10000), { failures: NaN, contextTokens: 1e308 }).signals.failureHistory).toBe(0);
    expect(classifyComplexity("x", N).score).toBe(0.3);
    expect(resolveIntelligence(N)).toEqual(resolveIntelligence({} as any));
    expect(resolveIntelligence(N).cloudAuthorized).toBe(false);
    expect(endpointClassForModel(N, N)).toBe("local");
    expect(endpointClassForModel("ollama-cloud/m", N)).toBe("external");
    expect(levelForModel(N, N)).toBe("thoth");
    const policy = policyFromIntelligence(N);
    expect(policy.mode).toBe("local-first");
    expect(policy.cloudAuthorized).toBe(false);
  });

  test("experience store: named refusals, hostile search shapes", () => {
    const dir = tmpTracker.dir("ra-exp-bounds-");
    const store = new ExperienceStore(join(dir, "exp.jsonl"));
    expect(store.search(N)).toEqual([]);
    expect(store.search({ text: BIG, limit: 1e308 })).toEqual([]);
    expect(store.search({ category: 7 as any, technology: "x" as any, limit: NaN })).toEqual([]);
    expect(store.list(N)).toEqual([]);
    expect(() => store.recordVerified(N)).toThrow(/refusing to store unverified/);
    expect(() => store.recordVerified({ verification: { testsPassed: true }, evidenceRefs: ["r"], successfulStrategy: 7, verifiedSolution: "s" } as any)).toThrow(/required/);
    expect(() => store.exportTraining(N)).toThrow(/disabled by default/);
  });

  test("observability snapshot: absent delegates render absent", () => {
    for (const bad of [N, {}, { journal: N, registry: N, resolved: N, now: NaN, lanes: "x" }]) {
      const snap = buildIntelligenceSnapshot(bad);
      expect(snap.mode).toBe("local-first");
      expect(snap.cloudAuthorized).toBe(false);
      expect(snap.journalRecords).toBe(0);
      expect(snap.successRates).toEqual([]);
      expect(snap.active).toBeNull();
      expect(Number.isNaN(Date.parse(snap.generatedAt))).toBe(false);
    }
  });
});
