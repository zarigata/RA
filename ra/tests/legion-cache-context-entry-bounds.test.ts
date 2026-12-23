// W1-m (2026-12-23): legion/cache.ts set() + legion/context.ts entry
// bounds. Pre-fix proven live: a throwing summary/artifacts getter
// propagated raw out of ToolCache.set() (message could carry
// secrets), junk testStatus was stored and handed back verbatim;
// buildContextPacket crashed on null files / junk entries / null
// cwd, NaN or Infinity maxChars unbound the packet (whole files),
// a 200k-entry file list was processed unbounded; compressReturn
// crashed on null raw and a NaN/negative cap bypassed the cap
// entirely (5,026 / 4,957 chars out), tiny caps produced a marker
// claiming more compressed chars than the input held.
// Fix (PROVISIONAL deny/default/clamp): set() never throws, fields
// read once, testStatus whitelist-only; packet junk cwd/files deny
// to empty, file list capped 1,024, path capped 8,192 chars, cap
// junk/non-finite = default and clamped [0, 1 Mi]; compress junk
// raw = "", junk cap = default, sub-80 caps hard-slice. Normal
// cache/packet/compress behaviour identical (pinned below +
// legion.test.ts, legion-cache-bounds.test.ts).

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolCache } from "../src/legion/cache.ts";
import { buildContextPacket, compressReturn } from "../src/legion/context.ts";

const dir = mkdtempSync(join(tmpdir(), "ra-ctx-"));
writeFileSync(join(dir, "a.txt"), "hello packet");
writeFileSync(join(dir, "big.txt"), "y".repeat(100_000));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("cache set entry bounds", () => {
  test("throwing getters are a plain no-store, never propagate", () => {
    const c = new ToolCache();
    const evil = { get summary() { throw new Error("secret-leak"); }, artifacts: [] };
    expect(() => c.set(dir, "t", {}, [], evil as any)).not.toThrow();
    const evil2 = { summary: "s", get artifacts() { throw new Error("boom"); } };
    expect(() => c.set(dir, "t2", {}, [], evil2 as any)).not.toThrow();
    const evil3 = { summary: "s", artifacts: [], get testStatus() { throw new Error("boom"); } };
    expect(() => c.set(dir, "t3", {}, [], evil3 as any)).not.toThrow();
    expect(c.size).toBe(0);
  });

  test("junk testStatus reads absent, legit values survive", () => {
    const c = new ToolCache();
    c.set(dir, "t", {}, [], { summary: "s", artifacts: ["a"], testStatus: { evil: 1 } as any });
    expect(c.get(dir, "t", {}, [])).toEqual({ summary: "s", artifacts: ["a"], testStatus: undefined });
    c.set(dir, "t", {}, [], { summary: "s", artifacts: [], testStatus: "pass" });
    expect(c.get(dir, "t", {}, [])?.testStatus).toBe("pass");
  });

  test("junk values no-store; normal round-trip identical", () => {
    const c = new ToolCache();
    for (const junk of [null, undefined, 42, "x", [], { summary: 1, artifacts: [] }, { summary: "s", artifacts: [1] }]) {
      expect(() => c.set(dir, "t", {}, [], junk as any)).not.toThrow();
    }
    expect(c.size).toBe(0);
    c.set(dir, "t", { a: 1 }, [], { summary: "ok", artifacts: ["x"], testStatus: "fail" });
    expect(c.get(dir, "t", { a: 1 }, [])).toEqual({ summary: "ok", artifacts: ["x"], testStatus: "fail" });
  });
});

describe("context packet entry bounds", () => {
  test("junk cwd/files deny to empty packet, never throw", () => {
    for (const junk of [null, undefined, 42, "a.txt", {}]) {
      const p = buildContextPacket(dir, junk as any);
      expect(p.files).toEqual([]);
      expect(p.text).toBe("");
    }
    expect(() => buildContextPacket(null as any, ["a.txt"])).not.toThrow();
  });

  test("junk entries read unreadable, legit entries identical", () => {
    const p = buildContextPacket(dir, [42, "", "x".repeat(9000), "a.txt"] as any);
    expect(p.files.map((f) => f.path)).toEqual(["(invalid)", "(invalid)", "(invalid)", "a.txt"]);
    expect(p.text).toContain("--- a.txt ---\nhello packet");
    expect(p.estTokens).toBe(Math.ceil(p.text.length / 4));
  });

  test("NaN/Infinity/string caps cannot unbound the packet", () => {
    for (const junk of [NaN, Infinity, -Infinity, "10", null]) {
      const p = buildContextPacket(dir, ["big.txt"], junk as any);
      expect(p.files[0]!.truncated).toBe(true);
      expect(p.text.length).toBeLessThan(30_000);
    }
    const neg = buildContextPacket(dir, ["big.txt"], -100);
    expect(neg.files[0]!.truncated).toBe(true);
    expect(neg.text.length).toBeLessThan(2_000);
  });

  test("file list is capped", () => {
    const p = buildContextPacket(dir, Array(200_000).fill("nope.txt"));
    expect(p.files.length).toBe(1_024);
  });
});

describe("compressReturn entry bounds", () => {
  test("junk raw reads empty, junk cap falls back to default", () => {
    for (const junk of [null, undefined, 42, {}, []]) {
      expect(compressReturn(junk as any)).toBe("");
    }
    const long = "x".repeat(5_000);
    for (const junk of [NaN, Infinity, "10", null]) {
      const out = compressReturn(long, junk as any);
      expect(out.length).toBeLessThanOrEqual(1_200);
      expect(out).toContain("chars compressed");
    }
  });

  test("negative and tiny caps hard-bound the output", () => {
    const long = "x".repeat(5_000);
    expect(compressReturn(long, -100)).toBe("");
    expect(compressReturn(long, 0)).toBe("");
    expect(compressReturn(long, 10)).toBe("x".repeat(10));
    expect(compressReturn(long, 79).length).toBe(79);
  });

  test("normal compression identical", () => {
    expect(compressReturn("  short  ")).toBe("short");
    const out = compressReturn("a".repeat(2_000) + "b".repeat(2_000), 280);
    expect(out.startsWith("a".repeat(196))).toBe(true);
    expect(out.endsWith("b".repeat(44))).toBe(true);
    expect(out).toContain("chars compressed");
  });
});
