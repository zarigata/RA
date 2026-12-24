// W1-m residual (2026-12-24): globMatch/globMatchSegments raw-threw
// on null pattern/target (crashing the bash permission gate that
// delegates here), coerced non-string targets (`*` matched {} —
// fail open), and did unbounded work on huge pattern/target.
// Now junk/oversize = no match (fail closed); normal matching
// byte-identical.

import { describe, expect, test } from "bun:test";
import {
  globMatch, globMatchSegments,
  GLOB_PATTERN_MAX_CHARS, GLOB_TARGET_MAX_CHARS,
} from "../src/glob-match.ts";
import { assertBash, type AgentCapabilities } from "../src/permission.ts";

describe("glob-match entry bounds (W1-m)", () => {
  test("junk pattern/target never match, never raw-throw", () => {
    for (const junk of [null, undefined, 42, true, {}, [], Symbol("x")]) {
      expect(globMatch(junk as never, "x")).toBe(false);
      expect(globMatch("*", junk as never)).toBe(false);
      expect(globMatchSegments(junk as never, "src/a.ts")).toBe(false);
      expect(globMatchSegments("src/*.ts", junk as never)).toBe(false);
    }
    // The pre-fix fail-open: "*" matched a coerced object target.
    expect(globMatch("*", {} as never)).toBe(false);
    expect(globMatch("", "")).toBe(true);
  });

  test("oversize pattern/target fail closed, at-cap still matches", () => {
    const patAtCap = "a".repeat(GLOB_PATTERN_MAX_CHARS);
    expect(globMatch(patAtCap, patAtCap)).toBe(true);
    expect(globMatch(`${patAtCap}a`, `${patAtCap}a`)).toBe(false);
    expect(globMatch("*a".repeat(GLOB_PATTERN_MAX_CHARS), "a".repeat(200_000))).toBe(false);
    const tgtAtCap = "a".repeat(GLOB_TARGET_MAX_CHARS);
    expect(globMatch("*", tgtAtCap)).toBe(true);
    expect(globMatch("*", `${tgtAtCap}a`)).toBe(false);
    expect(globMatchSegments("src/**", `src/${"a".repeat(GLOB_TARGET_MAX_CHARS)}`)).toBe(false);
    const t = Date.now();
    expect(globMatch("*b", "a".repeat(5_000_000))).toBe(false);
    expect(Date.now() - t).toBeLessThan(1000);
  });

  test("normal semantics unchanged", () => {
    expect(globMatch("git *", "git status --short")).toBe(true);
    expect(globMatch("git *", "git")).toBe(false);
    expect(globMatch("a*b", "a\nb")).toBe(false);
    expect(globMatch("?foo", "?foo")).toBe(true);
    expect(globMatchSegments("src/*.ts", "src/a/b.ts")).toBe(false);
    expect(globMatchSegments("src/**/*.ts", "src/a/b.ts")).toBe(true);
  });

  test("permission gate: junk/oversize rule pattern denies by name, never crashes", () => {
    const caps = (pattern: unknown): AgentCapabilities => ({
      tools: new Set(["bash"]), readOnly: false,
      bashLayers: [{ rules: [{ pattern: pattern as string, level: "allow" }], fallback: "deny" }],
    });
    expect(() => assertBash(caps(null), "git status")).toThrow(/not permitted/);
    expect(() => assertBash(caps("*".repeat(GLOB_PATTERN_MAX_CHARS + 1)), "git status")).toThrow(/not permitted/);
    expect(() => assertBash(caps("git *"), "git status")).not.toThrow();
  });
});
