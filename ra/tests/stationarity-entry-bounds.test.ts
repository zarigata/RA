// W1-m stationarity direct entry bounds: hostile refusal labels never
// invoke foreign code or materialise unbounded strings; hostile
// thresholds fall back to the default bound, never disable/stall.
// No model calls.
import { describe, expect, test } from "bun:test";
import {
  resolveStationarity,
  stationarityThreshold,
  STATIONARITY_DEFAULT,
} from "../src/stationarity.ts";

describe("stationarity entry bounds", () => {
  test("normal path byte-identical: bounds, off, primitive refusal labels", () => {
    expect(resolveStationarity(undefined)).toBeUndefined();
    expect(resolveStationarity(2)).toBe(2);
    expect(resolveStationarity(8)).toBe(8);
    expect(resolveStationarity(256)).toBe(256);
    expect(resolveStationarity("off")).toBe("off");
    expect(stationarityThreshold("off")).toBe(Number.POSITIVE_INFINITY);
    expect(stationarityThreshold(4)).toBe(4);
    expect(() => resolveStationarity("banana")).toThrow(
      'Invalid stationarity: "banana" (expected an integer identical-step bound in 2..256 or "off")',
    );
    expect(() => resolveStationarity(0)).toThrow('Invalid stationarity: "0"');
    expect(() => resolveStationarity(null)).toThrow('Invalid stationarity: "null"');
    expect(() => resolveStationarity(true)).toThrow('Invalid stationarity: "true"');
    expect(() => resolveStationarity(10n)).toThrow('Invalid stationarity: "10"');
    // Huge primitive string: label capped exactly as before.
    let msg = "";
    try { resolveStationarity("x".repeat(100_000)); } catch (e) { msg = (e as Error).message; }
    expect(msg).toBe(
      `Invalid stationarity: "${"x".repeat(79)} (expected an integer identical-step bound in 2..256 or "off")`,
    );
  });

  test("hostile toString/primitive/proxy: named refusal, foreign code never runs", () => {
    let ran = 0;
    const evil = {
      toString() { ran++; throw new Error("HOSTILE_TOSTRING"); },
      [Symbol.toPrimitive]() { ran++; throw new Error("HOSTILE_PRIMITIVE"); },
    };
    expect(() => resolveStationarity(evil)).toThrow('Invalid stationarity: "<object>"');
    const proxy = new Proxy({}, { get() { ran++; throw new Error("HOSTILE_PROXY"); } });
    expect(() => resolveStationarity(proxy)).toThrow('Invalid stationarity: "<object>"');
    expect(ran).toBe(0);
    expect(() => resolveStationarity(() => 4)).toThrow('Invalid stationarity: "<function>"');
    expect(() => resolveStationarity(Symbol("s".repeat(100_000))))
      .toThrow('Invalid stationarity: "<symbol>"');
  });

  test("huge object/array labels bounded: no unbounded materialisation", () => {
    let ran = 0;
    const huge = { toString() { ran++; return "x".repeat(5_000_000); } };
    let msg = "";
    try { resolveStationarity(huge); } catch (e) { msg = (e as Error).message; }
    expect(ran).toBe(0);
    expect(msg.length).toBeLessThan(160);
    expect(() => resolveStationarity(new Array(200_000).fill("abcdefgh")))
      .toThrow('Invalid stationarity: "<object>"');
    expect(() => resolveStationarity(new Number(4))).toThrow('Invalid stationarity: "<object>"');
    expect(() => resolveStationarity(new String("off"))).toThrow('Invalid stationarity: "<object>"');
  });

  test("hostile threshold falls back to default (no silent disable, no instant stall)", () => {
    for (const bad of [NaN, 0, -5, 1, 257, 2.5, Infinity, -Infinity,
      "banana", "off ", null, undefined, {}, [4], true, 10n] as never[]) {
      expect(stationarityThreshold(bad)).toBe(STATIONARITY_DEFAULT);
    }
    expect(stationarityThreshold(2)).toBe(2);
    expect(stationarityThreshold(256)).toBe(256);
    expect(stationarityThreshold("off")).toBe(Number.POSITIVE_INFINITY);
  });
});
