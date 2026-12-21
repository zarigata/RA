// W1-m residual: parseMcpTaskResult stringify-before-1MiB-cap +
// entries-slice-after-materialise. Pre-fix JSON.stringify built the
// whole hostile result before the cap could refuse, the scrub's
// Object.entries().slice(512) materialised every entry, and array
// .map walked every element past the node budget. Now: bounded
// measure (exact JSON bytes, aborts past cap, never serialises),
// for-in scrub with kept/scanned caps, array walk stops at budget.
import { describe, expect, test } from "bun:test";
import {
  MCP_TASK_RESULT_MAX_BYTES, MCP_TASK_RESULT_MAX_KEYS_SCANNED,
  McpTaskError, parseMcpTaskResult,
} from "../src/mcp-tasks.ts";

describe("parseMcpTaskResult bounds", () => {
  test("exact bytes match JSON.stringify length on ordinary shapes", () => {
    for (const v of [null, 42, "héllo \"x\"\n", [1, "a", null, true],
      { a: 1, b: [2, { c: "d" }], drop: undefined }, "x".repeat(1000)]) {
      const { bytes } = parseMcpTaskResult(v, "hero");
      expect(bytes).toBe(Buffer.byteLength(JSON.stringify(v), "utf8"));
    }
  });

  test("oversize refuses by name without serialising (huge string, huge array)", () => {
    expect(() => parseMcpTaskResult("x".repeat(MCP_TASK_RESULT_MAX_BYTES + 1), "hero"))
      .toThrow(/over the 1 MiB limit.*measured without serialising/);
    // Commas alone cross the cap: refused before walking elements.
    expect(() => parseMcpTaskResult(new Array(2_000_000).fill(null), "hero"))
      .toThrow(/1 MiB/);
    expect(() => parseMcpTaskResult({ blob: "y".repeat(600_000), blob2: "z".repeat(600_000) }, "hero"))
      .toThrow(/1 MiB/);
  });

  test("cyclic / BigInt / throwing getter refuse by name, raw error never echoed", () => {
    const cyc: Record<string, unknown> = {}; cyc.self = cyc;
    expect(() => parseMcpTaskResult(cyc, "hero")).toThrow(/not JSON-serialisable/);
    expect(() => parseMcpTaskResult({ n: 10n }, "hero")).toThrow(/not JSON-serialisable/);
    const evil = {};
    Object.defineProperty(evil, "boom", {
      enumerable: true,
      get() { throw new Error("secret-bearing getter text"); },
    });
    try {
      parseMcpTaskResult(evil, "hero");
      throw new Error("should have refused");
    } catch (e) {
      expect(e).toBeInstanceOf(McpTaskError);
      expect((e as Error).message).not.toContain("secret-bearing");
    }
  });

  test("stateful getter passing measure, throwing on scrub re-read, refuses by name", () => {
    let reads = 0;
    const flip = {};
    Object.defineProperty(flip, "v", {
      enumerable: true,
      get() { if (++reads > 1) throw new Error("second-read secret"); return 1; },
    });
    try {
      parseMcpTaskResult(flip, "hero");
      throw new Error("should have refused");
    } catch (e) {
      expect(e).toBeInstanceOf(McpTaskError);
      expect((e as Error).message).not.toContain("second-read secret");
    }
  });

  test("droppable-key bulk past scanned cap refuses by name (no bytes to trip cap)", () => {
    const bulk: Record<string, unknown> = {};
    for (let i = 0; i <= MCP_TASK_RESULT_MAX_KEYS_SCANNED; i++) bulk[`k${i}`] = undefined;
    expect(() => parseMcpTaskResult(bulk, "hero")).toThrow(/keys to scan/);
  }, 30_000);

  test("scrub keeps <=512 keys, stops array walk at node budget with marker", () => {
    const wide: Record<string, unknown> = {};
    for (let i = 0; i < 5000; i++) wide[`k${i}`] = i;
    const { result } = parseMcpTaskResult(wide, "hero");
    expect(Object.keys(result as object).length).toBe(512);

    const long = parseMcpTaskResult(new Array(50_000).fill(1), "hero");
    const arr = long.result as unknown[];
    expect(arr.length).toBeLessThan(50_000);
    expect(arr[arr.length - 1]).toBe("[truncated by cap]");
  });

  test("deep nesting truncates in scrub, does not refuse or overflow", () => {
    let deep: unknown = "leaf";
    for (let i = 0; i < 5000; i++) deep = [deep];
    const { result, bytes } = parseMcpTaskResult(deep, "hero");
    expect(bytes).toBe(5000 * 2 + 6);
    expect(JSON.stringify(result)).toContain("[truncated by cap]");
  });

  test("secret scrub + string cap unchanged", () => {
    const { result } = parseMcpTaskResult({ note: "api_key=placeholdervalue" }, "hero");
    expect(JSON.stringify(result)).not.toContain("placeholdervalue");
  });
});
