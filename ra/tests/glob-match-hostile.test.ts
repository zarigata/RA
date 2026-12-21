import { describe, expect, test } from "bun:test";
import { globMatch, globMatchSegments } from "../src/glob-match.ts";
import { assertBash, type AgentCapabilities } from "../src/permission.ts";
import { matcherMatches } from "../src/hooks/config.ts";
import { scopeMatch } from "../src/bench/mergeability.ts";

// W1-m residual (2026-12-21): glob→RegExp (`*` → `.*`) backtracked
// exponentially on many-star patterns and crashed on a leading `?`.

const oldRegex = (pattern: string) =>
  new RegExp("^" + pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");

describe("globMatch hostile bounds", () => {
  test("many-star pattern vs long non-match returns fast (was >10s hang)", () => {
    const t = Date.now();
    expect(globMatch("*a".repeat(24) + "b", "a".repeat(96))).toBe(false);
    expect(globMatch("*a".repeat(24) + "b", "a".repeat(96) + "b")).toBe(true);
    expect(Date.now() - t).toBeLessThan(1000);
  });

  test("permission gate: hostile rule pattern cannot hang or crash assertBash", () => {
    const caps = (pattern: string): AgentCapabilities => ({
      tools: new Set(["bash"]), readOnly: false,
      bashLayers: [{ rules: [{ pattern, level: "allow" }], fallback: "deny" }],
    });
    const t = Date.now();
    expect(() => assertBash(caps("*a".repeat(12) + "b"), "a".repeat(48))).toThrow(/not permitted/);
    expect(Date.now() - t).toBeLessThan(1000);
    // Leading `?` used to throw RegExp SyntaxError inside the gate.
    expect(() => assertBash(caps("?foo"), "?foo")).not.toThrow();
    expect(() => assertBash(caps("?foo"), "foo")).toThrow(/not permitted/);
  });

  test("semantics: star does not cross newline, metachars are literal", () => {
    expect(globMatch("a*b", "a\nb")).toBe(false);
    expect(globMatch("a.b", "aXb")).toBe(false);
    expect(globMatch("a+b(c)[d]", "a+b(c)[d]")).toBe(true);
    expect(globMatch("", "")).toBe(true);
    expect(globMatch("*", "")).toBe(true);
    expect(globMatch("***", "anything")).toBe(true);
    expect(globMatch("git *", "git status --short")).toBe(true);
    expect(globMatch("git *", "git")).toBe(false);
  });

  test("differential fuzz vs old regex semantics (seeded, no `?` patterns)", () => {
    let seed = 0x5eed;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const patChars = "ab.*+|()[]";
    const tgtChars = "ab.+|()[]\n ";
    for (let i = 0; i < 4000; i++) {
      const pat = Array.from({ length: Math.floor(rnd() * 9) }, () => patChars[Math.floor(rnd() * patChars.length)]).join("");
      const tgt = Array.from({ length: Math.floor(rnd() * 9) }, () => tgtChars[Math.floor(rnd() * tgtChars.length)]).join("");
      expect(globMatch(pat, tgt)).toBe(oldRegex(pat).test(tgt));
    }
  });

  test("segment variant: single star stays in segment, double star crosses", () => {
    expect(globMatchSegments("src/*.ts", "src/a/b.ts")).toBe(false);
    expect(globMatchSegments("src/**/*.ts", "src/a/b.ts")).toBe(true);
    expect(globMatchSegments("src/**", "src/a\nb")).toBe(false);
    const t = Date.now();
    expect(scopeMatch("**a".repeat(16) + "b", "a/".repeat(48))).toBe(false);
    expect(Date.now() - t).toBeLessThan(1000);
  });

  test("hook matcher: alternation + case-insensitive, hostile stars bounded", () => {
    expect(matcherMatches("write|EDIT", "edit")).toBe(true);
    expect(matcherMatches("wr*", "WRITE")).toBe(true);
    expect(matcherMatches(undefined, "bash")).toBe(true);
    const t = Date.now();
    expect(matcherMatches("*a".repeat(16) + "b", "a".repeat(64))).toBe(false);
    expect(Date.now() - t).toBeLessThan(1000);
  });
});
