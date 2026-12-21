// W1-m residual: legion ToolCache key bounds. Pre-fix key was
// `${tool}:${JSON.stringify(args)}:${deps}` in an unbounded Map:
// cyclic/BigInt/throwing-getter/toJSON args threw raw out of get()
// (getter messages could carry secrets), huge args retained huge
// keys forever, NaN collided with null and {a:undefined} with {}.
// Contract now: hostile/over-budget args are a plain cache miss
// (tool still runs), keys are bounded hashes, retention is capped.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ToolCache,
  TOOL_CACHE_MAX_ARG_CHARS,
  TOOL_CACHE_MAX_ENTRIES,
} from "../src/legion/cache.ts";

const val = { summary: "hit", artifacts: ["a.ts"] };

describe("legion cache bounds", () => {
  test("hostile args miss instead of throwing, no error text echoed", () => {
    const c = new ToolCache();
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    const hostile: unknown[] = [
      cyclic,
      { n: 1n },
      Object.defineProperty({}, "x", {
        enumerable: true,
        get() {
          throw new Error("sk-secret-do-not-echo");
        },
      }),
      { toJSON: () => { throw new Error("boom"); } },
      { when: new Date(0) },
      { fn: () => 1 },
      { sym: Symbol("s") },
      { [Symbol("k")]: 1 },
      new Proxy({}, { ownKeys() { throw new Error("proxy-secret"); } }),
    ];
    for (const args of hostile) {
      expect(c.key("/tmp", "grep", args as Record<string, unknown>, [])).toBeNull();
      expect(c.get("/tmp", "grep", args as Record<string, unknown>, [])).toBeNull();
      c.set("/tmp", "grep", args as Record<string, unknown>, [], val);
    }
    expect(c.size).toBe(0);
    expect(c.misses).toBe(hostile.length);
  });

  test("canonical key: order-free, type-tagged, bounded length", () => {
    const c = new ToolCache();
    const k1 = c.key("/tmp", "grep", { a: 1, b: [2, "x"] }, []);
    expect(k1).not.toBeNull();
    expect(k1!.length).toBeLessThanOrEqual(80);
    expect(c.key("/tmp", "grep", { b: [2, "x"], a: 1 }, [])).toBe(k1);
    // Pre-fix JSON collisions must now differ or be uncacheable.
    expect(c.key("/tmp", "grep", { a: NaN }, [])).not.toBe(
      c.key("/tmp", "grep", { a: null }, []),
    );
    expect(c.key("/tmp", "grep", { a: -0 }, [])).not.toBe(
      c.key("/tmp", "grep", { a: 0 }, []),
    );
    expect(c.key("/tmp", "grep", { a: undefined }, [])).toBeNull();
    expect(c.key("/tmp", "grep", { a: "1" }, [])).not.toBe(
      c.key("/tmp", "grep", { a: 1 }, []),
    );
    // Shared (DAG) references are legal, only cycles refuse.
    const shared = { x: 1 };
    expect(c.key("/tmp", "grep", { p: shared, q: shared }, [])).not.toBeNull();
    // Array with extra own property / holes: uncacheable, no collision.
    const arr = [1, 2] as unknown[] & { extra?: string };
    arr.extra = "y";
    expect(c.key("/tmp", "grep", { arr }, [])).toBeNull();
    expect(c.key("/tmp", "grep", { arr: [1, , 3] }, [])).toBeNull();
  });

  test("over-budget args/deps are uncacheable, at-budget still caches", () => {
    const c = new ToolCache();
    const huge = { p: "x".repeat(TOOL_CACHE_MAX_ARG_CHARS + 1) };
    expect(c.key("/tmp", "grep", huge, [])).toBeNull();
    c.set("/tmp", "grep", huge, [], val);
    expect(c.size).toBe(0);
    const many: Record<string, unknown> = {};
    for (let i = 0; i < 20_000; i++) many[`k${i}`] = i;
    expect(c.key("/tmp", "grep", many, [])).toBeNull();
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 500; i++) deep = { next: deep };
    expect(c.key("/tmp", "grep", deep, [])).toBeNull();
    expect(c.key("/tmp", "grep", { a: 1 }, Array(2_000).fill("f.ts"))).toBeNull();
    const ok = { p: "x".repeat(100_000) };
    c.set("/tmp", "grep", ok, [], val);
    expect(c.get("/tmp", "grep", ok, [])?.summary).toBe("hit");
  });

  test("retention capped LRU; oversized results not stored; copies handed out", () => {
    const c = new ToolCache();
    for (let i = 0; i < TOOL_CACHE_MAX_ENTRIES + 50; i++) {
      c.set("/tmp", "grep", { i }, [], { summary: `s${i}`, artifacts: [] });
    }
    expect(c.size).toBe(TOOL_CACHE_MAX_ENTRIES);
    expect(c.get("/tmp", "grep", { i: 0 }, [])).toBeNull(); // evicted
    const newest = TOOL_CACHE_MAX_ENTRIES + 49;
    expect(c.get("/tmp", "grep", { i: newest }, [])?.summary).toBe(`s${newest}`);
    // LRU: touching the oldest survivor protects it from next eviction.
    const oldestSurvivor = 50;
    expect(c.get("/tmp", "grep", { i: oldestSurvivor }, [])).not.toBeNull();
    c.set("/tmp", "grep", { i: 999_999 }, [], val);
    expect(c.get("/tmp", "grep", { i: oldestSurvivor }, [])).not.toBeNull();
    expect(c.get("/tmp", "grep", { i: 51 }, [])).toBeNull();
    // Oversized / malformed values refused.
    c.set("/tmp", "grep", { big: 1 }, [], { summary: "x".repeat(300_000), artifacts: [] });
    expect(c.get("/tmp", "grep", { big: 1 }, [])).toBeNull();
    c.set("/tmp", "grep", { big: 2 }, [], { summary: "s", artifacts: Array(2_000).fill("a") });
    expect(c.get("/tmp", "grep", { big: 2 }, [])).toBeNull();
    // Mutation isolation both ways.
    const artifacts = ["one"];
    c.set("/tmp", "grep", { m: 1 }, [], { summary: "s", artifacts });
    artifacts.push("two");
    const got = c.get("/tmp", "grep", { m: 1 }, [])!;
    expect(got.artifacts).toEqual(["one"]);
    got.artifacts.push("three");
    expect(c.get("/tmp", "grep", { m: 1 }, [])!.artifacts).toEqual(["one"]);
  });

  test("dep fingerprint still invalidates; missing dep is stable", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-cache-bounds-"));
    try {
      writeFileSync(join(dir, "a.ts"), "one\n");
      const c = new ToolCache();
      const args = { pattern: "needle" };
      c.set(dir, "grep", args, ["a.ts", "gone.ts"], val);
      expect(c.get(dir, "grep", args, ["a.ts", "gone.ts"])?.summary).toBe("hit");
      writeFileSync(join(dir, "a.ts"), "one two three\n");
      expect(c.get(dir, "grep", args, ["a.ts", "gone.ts"])).toBeNull();
      // Different cwd/tool never collide.
      expect(c.key(dir, "grep", args, [])).not.toBe(c.key("/tmp", "grep", args, []));
      expect(c.key(dir, "grep", args, [])).not.toBe(c.key(dir, "read", args, []));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
