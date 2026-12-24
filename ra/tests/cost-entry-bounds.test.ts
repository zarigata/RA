// tests/cost-entry-bounds.test.ts — W1-m anubis cost.ts entry
// null/hostile bounds. Pre-fix live at 14bc7b5: priceFor
// ("__proto__"/"constructor"/"toString") read the prototype
// chain, estimateCost saturated to MAX_SAFE_INTEGER; hostile
// getters threw in overrides/config/report/session/add/record;
// Symbol price threw in priceOverridesFromConfig;
// estimateTokensFromChars returned NaN/Infinity/negative; frozen
// ledger threw in addUsage; bare-suffix match O(overrides) per
// lookup (50K overrides 1.2s/1000); rows/profile unbounded.
import { describe, expect, test, afterEach, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addUsage, buildReport, clearPriceOverrides, estimateCost,
  estimateTokensFromChars, formatCost, formatReport,
  formatSessionUsage, loadUsageJson, priceFor,
  priceOverridesFromConfig, recordChatUsage, sessionUsage,
  setPriceOverrides, tagModel, writeJsonAtomic,
} from "../../anubis/src/cost.ts";

const homes: string[] = [];
const home = () => { const h = mkdtempSync(join(tmpdir(), "ra-cost-")); homes.push(h); return h; };
process.env.RA_USAGE_PATH = join(home(), "usage.json");
afterAll(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }); });
afterEach(() => clearPriceOverrides());
const boom = () => { throw new Error("boom"); };

describe("cost entry bounds", () => {
  test("prototype-chain model names are unpriced, explicit override still works", () => {
    for (const m of ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf"]) {
      expect(priceFor(m)).toEqual({ in: 0, out: 0 });
      expect(estimateCost(m, 1_000_000, 1_000_000)).toBe(0);
    }
    expect(priceFor("anthropic/claude-sonnet-4-5")).toEqual({ in: 3, out: 15 });
    setPriceOverrides(JSON.parse('{"__proto__":{"in":999,"out":999}}'));
    expect(priceFor("__proto__")).toEqual({ in: 999, out: 999 });
    expect(priceFor("in")).toEqual({ in: 0, out: 0 }); // no prototype pollution
    expect(estimateCost("anything", 1_000_000, 0)).toBe(0);
    const cfg = priceOverridesFromConfig({ pricing: JSON.parse('{"__proto__":{"input_per_m":5,"output_per_m":6}}') });
    expect(Object.hasOwn(cfg, "__proto__")).toBe(true);
    expect(({} as Record<string, unknown>).in).toBeUndefined();
  });

  test("hostile getters drop fields/rows, never throw; normal identical", () => {
    expect(() => setPriceOverrides({ a: { get in() { return boom(); }, out: 1 } } as never)).not.toThrow();
    expect(priceFor("a")).toEqual({ in: 0, out: 0 });
    expect(priceOverridesFromConfig({ get provider() { return boom(); } } as never)).toEqual({});
    expect(priceOverridesFromConfig({
      provider: { p: { get options() { return boom(); }, models: { m: { cost: { input: 2, output: 4 } } } } },
    } as never)).toEqual({ "p/m": { in: 2, out: 4 } });
    expect(buildReport({ m: { get inputTokens() { return boom(); }, outputTokens: 5 } } as never))
      .toEqual([{ model: "m", inputTokens: 0, outputTokens: 5, cost: 0 }]);
    expect(sessionUsage({ s: { m: { get inputTokens() { return boom(); } } } } as never)[0]?.inputTokens).toBe(0);
    expect(() => formatReport([{ get model() { return boom(); } }] as never)).not.toThrow();
    expect(() => formatSessionUsage([{ get session() { return boom(); } }] as never)).not.toThrow();
    expect(() => recordChatUsage("m", false, { get prompt_tokens() { return boom(); } } as never)).not.toThrow();
    expect(buildReport({ "anthropic/claude-sonnet-4-5": { model: "x", inputTokens: 1_000_000, outputTokens: 1_000_000, profile: "p1" } }))
      .toEqual([{ model: "anthropic/claude-sonnet-4-5", inputTokens: 1_000_000, outputTokens: 1_000_000, cost: 18, profile: "p1" }]);
  });

  test("junk prices/counters bounded: Symbol, string-numeric kept, tokens sane", () => {
    expect(priceOverridesFromConfig({ pricing: { a: { input_per_m: Symbol("s") as never, output_per_m: 1 } } })).toEqual({});
    expect(priceOverridesFromConfig({ pricing: { a: { input_per_m: 10n as never, output_per_m: 1 } } })).toEqual({});
    expect(priceOverridesFromConfig({ pricing: { a: { input_per_m: "9" as never, output_per_m: 1 } } }))
      .toEqual({ a: { in: 9, out: 1 } });
    for (const bad of [NaN, Infinity, -Infinity, -100, "x", null, undefined]) {
      expect(estimateTokensFromChars(bad as never)).toBe(0);
    }
    expect(estimateTokensFromChars(101)).toBe(26);
    expect(estimateTokensFromChars(0)).toBe(0);
    expect(formatCost("openai/gpt-5", -5)).toBe("cost unknown");
    expect(formatCost("openai/gpt-5", 0.5)).toBe("$0.500000");
    expect(formatReport([{ model: "a", inputTokens: 1, outputTokens: 1, cost: -5 }], 0)).toContain("TOTAL: cost unknown");
  });

  test("frozen/hostile ledger: addUsage degrades to copy, __proto__ row is data", () => {
    const frozen = addUsage("m", 3, 4, Object.freeze({}) as never);
    expect(frozen.m).toEqual({ model: "m", inputTokens: 3, outputTokens: 4 });
    const proto = addUsage("__proto__", 1, 2, {} as never);
    expect(Object.hasOwn(proto, "__proto__")).toBe(true);
    expect(JSON.stringify(proto)).toContain('"__proto__"');
    expect(addUsage("x".repeat(100000), 1, 1, {} as never)).toEqual({});
    expect(tagModel("x".repeat(100000), true)).toBe("");
    expect(tagModel("qwen", true)).toBe("ollama-cloud/qwen");
    const normal = addUsage("m1", 10, 5, {} as never, "p1");
    expect(normal.m1).toEqual({ model: "m1", inputTokens: 10, outputTokens: 5, profile: "p1" });
  });

  test("rows/profile/keys capped, bare match indexed not quadratic", () => {
    const usage: Record<string, unknown> = {};
    const hugeProfile = "x".repeat(100000);
    for (let i = 0; i < 20000; i++) usage[`m${i}`] = { model: "m", inputTokens: 1, outputTokens: 1, profile: hugeProfile };
    const report = buildReport(usage as never);
    expect(report.length).toBeLessThanOrEqual(8192);
    expect(report[0]!.profile!.length).toBeLessThanOrEqual(512);
    const many: Record<string, { in: number; out: number }> = {};
    for (let i = 0; i < 50000; i++) many[`p${i}/model${i}`] = { in: 1, out: 1 };
    setPriceOverrides(many);
    const t0 = Date.now();
    for (let i = 0; i < 1000; i++) priceFor("zzz/nomatch");
    expect(Date.now() - t0).toBeLessThan(500); // pre-fix ~1200ms
    setPriceOverrides({ "a/shared": { in: 1, out: 2 }, "b/shared": { in: 9, out: 9 }, solo: { in: 3, out: 4 } });
    expect(priceFor("zzz/shared")).toEqual({ in: 1, out: 2 }); // first key wins
    expect(priceFor("zzz/solo")).toEqual({ in: 3, out: 4 });
  });

  test("junk paths fail by name / degrade, normal write identical", () => {
    expect(loadUsageJson(null as never)).toEqual({});
    expect(loadUsageJson("" as never)).toEqual({});
    expect(() => writeJsonAtomic(null as never, {})).toThrow("writeJsonAtomic: path");
    expect(() => writeJsonAtomic("/tmp/ra-cost-x.json", undefined)).toThrow("not JSON-serializable");
    const p = join(home(), "a.json");
    writeJsonAtomic(p, { a: 1 });
    expect(loadUsageJson(p)).toEqual({ a: { model: "a", inputTokens: 0, outputTokens: 0 } });
  });
});
