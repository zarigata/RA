// tests/model-attribution-entry-bounds.test.ts — W1-m
// model-attribution.ts direct entry bounds. Pre-fix probe at
// dc45bb4: throwing getters/proxy traps raw-threw (error.results,
// step model/children, proxy arrays), a huge joined step model
// split into unbounded parts, sanitize trimmed megabyte strings.
import { describe, expect, test } from "bun:test";
import {
  attributionFromModels, attributionFromMoaError,
  attributionFromStepOutputs, sanitizeModelAttribution,
} from "../src/model-attribution.ts";

const throwing = (key: string, extra: object = {}) =>
  Object.defineProperty({ ...extra }, key, {
    get() { throw new Error("boom"); },
  });

describe("model-attribution entry bounds", () => {
  test("normal attribution byte-identical (pin)", () => {
    expect(sanitizeModelAttribution("  glm-5.3 ")).toBe("glm-5.3");
    expect(attributionFromModels(["a", "b", "a"])).toBe("a + b");
    expect(attributionFromStepOutputs([{ model: "a + b", children: [{ model: "c" }] }])).toBe("a + b + c");
    expect(attributionFromStepOutputs([{ model: "a +2 more" }])).toBe("a");
    expect(attributionFromMoaError({ results: [
      { status: "completed", model: "x" }, { status: "failed", model: "y" },
    ] })).toBe("x");
    expect(attributionFromModels(null)).toBeUndefined();
    expect(attributionFromMoaError(null)).toBeUndefined();
    expect(attributionFromStepOutputs("junk")).toBeUndefined();
  });

  test("hostile getters/proxies lose only their field, never raw-throw", () => {
    expect(attributionFromMoaError(throwing("results"))).toBeUndefined();
    expect(attributionFromMoaError(new Proxy({}, { get() { throw new Error("trap"); } }))).toBeUndefined();
    expect(attributionFromMoaError({ results: [
      throwing("status", { model: "m" }), { status: "completed", model: "ok" },
    ] })).toBe("ok");
    expect(attributionFromStepOutputs([throwing("model"), { model: "ok" }])).toBe("ok");
    expect(attributionFromStepOutputs([throwing("children", { model: "a" })])).toBe("a");
    const proxyArr = new Proxy(["a"], { get() { throw new Error("trap"); } });
    expect(attributionFromModels(proxyArr)).toBeUndefined();
    expect(attributionFromStepOutputs(proxyArr)).toBeUndefined();
    expect(attributionFromModels(Object.create(null))).toBeUndefined();
  });

  test("huge inputs bounded, early valid parts still stamp", () => {
    expect(sanitizeModelAttribution(" ".repeat(100_000) + "m")).toBeUndefined();
    expect(sanitizeModelAttribution("x".repeat(201))).toBeUndefined();
    const hugeJoined = Array(200_000).fill("m").join(" + ");
    expect(attributionFromStepOutputs([{ model: hugeJoined }])).toBe("m");
    expect(attributionFromModels(new Array(1e9))).toBeUndefined();
    const cyclic: { model: string; children?: unknown } = { model: "a" };
    cyclic.children = [cyclic];
    expect(attributionFromStepOutputs([cyclic])).toBe("a");
  });

  test("junk runtime values never coerced", () => {
    let ran = 0;
    const foreign = { toString() { ran++; return "evil"; } };
    expect(sanitizeModelAttribution(foreign)).toBeUndefined();
    expect(attributionFromModels([foreign, 42, null])).toBeUndefined();
    expect(attributionFromStepOutputs([{ model: foreign }])).toBeUndefined();
    expect(ran).toBe(0);
  });
});
