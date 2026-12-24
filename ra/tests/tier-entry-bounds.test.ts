// W1-m tier.ts direct entry bounds (2026-12-24 loop 1946Z).
// Pre-fix: null/numeric text raw-threw, 5 MB text scanned whole,
// junk tier returned prototype functions, hostile getters threw,
// junk/huge/empty model+fallback passed through verbatim.
import { describe, expect, test } from "bun:test";
import {
  classifyTier, tierModel,
  TIER_DEFAULT_MODEL, TIER_MODEL_MAX_CHARS, TIER_SCAN_MAX_CHARS,
} from "../src/tier.ts";

describe("tier entry bounds", () => {
  test("junk text/slash never throw, classify as absent", () => {
    for (const t of [null, undefined, 42, {}, [], { toString() { throw new Error("boom"); } }]) {
      expect(classifyTier(t as never)).toBe("light");
    }
    expect(classifyTier("hi", { toString: () => "plan" } as never)).toBe("light");
    expect(classifyTier(null as never, "plan")).toBe("meta");
  });

  test("heavy scan is head-bounded, normal prompts unchanged", () => {
    expect(classifyTier("architect the rewrite")).toBe("heavy");
    expect(classifyTier("implement fibonacci function")).toBe("code");
    expect(classifyTier("plan the architecture", "plan")).toBe("meta");
    // keyword past the scan window does not steer (mirrors intent)
    expect(classifyTier("x ".repeat(TIER_SCAN_MAX_CHARS) + " architect")).toBe("light");
    expect(classifyTier("architect " + "x ".repeat(2_500_000))).toBe("heavy");
  });

  test("junk tiers never reach prototype members", () => {
    for (const tier of ["toString", "constructor", "__proto__", "", null, 42]) {
      expect(tierModel(tier as never, {})).toBe(TIER_DEFAULT_MODEL);
    }
    // inherited (non-own) configured value is not honoured
    const inherited = Object.create({ meta: "evil/model" });
    expect(tierModel("meta", inherited)).toBe(TIER_DEFAULT_MODEL);
  });

  test("hostile/junk/huge model and fallback degrade to sane model", () => {
    const getter = Object.defineProperty({}, "meta", { get() { throw new Error("boom"); } });
    const proxy = new Proxy({}, { get() { throw new Error("boom"); }, getOwnPropertyDescriptor() { throw new Error("boom"); } });
    for (const models of [getter, proxy, { meta: 42 }, { meta: "" }, { meta: null },
      { meta: "m".repeat(TIER_MODEL_MAX_CHARS + 1) }, null, "x", 42]) {
      expect(tierModel("meta", models as never)).toBe(TIER_DEFAULT_MODEL);
    }
    expect(tierModel("meta", undefined, null as never)).toBe(TIER_DEFAULT_MODEL);
    expect(tierModel("meta", undefined, "f".repeat(1_000_000))).toBe(TIER_DEFAULT_MODEL);
    expect(tierModel("meta", undefined, "custom/fallback:1")).toBe("custom/fallback:1");
    // normal path byte-identical
    expect(tierModel("meta", { meta: "ollama/gemma:latest" })).toBe("ollama/gemma:latest");
    expect(tierModel("code", { code: "ollama-lan/gpt-oss:20b" })).toBe("ollama-lan/gpt-oss:20b");
    expect(tierModel("meta")).toBe("ollama-lan/qwen3.8:latest");
  });
});
