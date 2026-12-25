// tests/harness-identity-bounds.test.ts — W1-m delegate beyond
// defaults.ts (identity.ts entry, 2026-12-25 loop 1546Z).
// Hostile probe found: a served id "constructor"/"toString"/
// "__proto__" with ANY identity config (even an empty assume map)
// returned the inherited prototype member as the assumed model;
// gateway owned_by/provider text flowed unbounded + with terminal
// escapes into the suspicion label; NaN/Infinity/negative/string
// context windows manufactured a strong suspicion (1e308 rendered
// a 611-char label); non-string assume values / array / string
// assume maps resolved junk; hostile shapes threw raw. Pins:
// own-key lookup only, bounded clean signals, junk context ignored,
// valid paths byte-unchanged.

import { describe, expect, test } from "bun:test";
import { assumedModelFor, suspectIdentity } from "../src/harness/identity.ts";

const ESC = "\u001b";

describe("assumedModelFor entry bounds", () => {
  test("prototype members never resolve as an assumed model", () => {
    for (const id of ["constructor", "toString", "hasOwnProperty", "__proto__", "gw/constructor", "gw/toString"]) {
      expect(assumedModelFor(id, { assume: {} }), id).toBeUndefined();
      expect(assumedModelFor(id, { assume: { other: "qwen3-coder-30b" } }), id).toBeUndefined();
    }
  });

  test("explicit user mapping for a prototype-named id still wins", () => {
    expect(assumedModelFor("constructor", { assume: { constructor: "qwen3-coder-30b" } })).toBe("qwen3-coder-30b");
  });

  test("junk assume shapes resolve nothing, never throw", () => {
    expect(assumedModelFor("0", { assume: ["qwen"] as never })).toBeUndefined();
    expect(assumedModelFor("length", { assume: "abc" as never })).toBeUndefined();
    expect(assumedModelFor("claude-x", { assume: null as never })).toBeUndefined();
    expect(assumedModelFor("claude-x", null as never)).toBeUndefined();
    expect(assumedModelFor(null as never, { assume: {} })).toBeUndefined();
    expect(assumedModelFor(42 as never, { assume: {} })).toBeUndefined();
    expect(assumedModelFor("", { assume: { "": "qwen" } })).toBeUndefined();
  });

  test("junk assume values resolve nothing", () => {
    for (const v of [42, null, {}, [], "", "   ", "A".repeat(513), `qwen${ESC}[31m`]) {
      expect(assumedModelFor("claude-x", { assume: { "claude-x": v as never } }), String(v).slice(0, 20)).toBeUndefined();
    }
  });

  test("valid lookup unchanged: full id beats bare, trim tolerated", () => {
    const cfg = { assume: { "claude-sonnet-5.5": "qwen3-coder-30b", "gw/claude-sonnet-5.5": "deepseek-v4" } };
    expect(assumedModelFor("gw/claude-sonnet-5.5", cfg)).toBe("deepseek-v4");
    expect(assumedModelFor("other/claude-sonnet-5.5", cfg)).toBe("qwen3-coder-30b");
    expect(assumedModelFor("claude-sonnet-5.5", { assume: { "claude-sonnet-5.5": " qwen3-coder-30b " } })).toBe("qwen3-coder-30b");
  });
});

describe("suspectIdentity entry bounds", () => {
  test("hostile shapes return null, never throw", () => {
    expect(suspectIdentity(null as never)).toBeNull();
    expect(suspectIdentity(42 as never)).toBeNull();
    expect(suspectIdentity("")).toBeNull();
    expect(suspectIdentity("claude-x", null as never)).toBeNull();
    expect(suspectIdentity("claude-x", { ownedBy: 42 as never })).toBeNull();
    expect(suspectIdentity("claude-x", { ownedBy: {} as never, providerName: [] as never })).toBeNull();
  });

  test("gateway text is capped and escape-stripped in the label", () => {
    const s = suspectIdentity("claude-x", { ownedBy: `qwen${ESC}[31m${"A".repeat(100_000)}` })!;
    expect(s.suspectedFamily).toBe("qwen");
    expect(s.label).not.toContain(ESC);
    expect(s.label.length).toBeLessThan(400);
    const p = suspectIdentity("claude-x", { providerName: `${ESC}[31m${"B".repeat(100_000)}` })!;
    expect(p.label).not.toContain(ESC);
    expect(p.label.length).toBeLessThan(450);
  });

  test("junk context windows manufacture no suspicion", () => {
    for (const ctx of [Number.NaN, Number.POSITIVE_INFINITY, -5, 0, 1e308, "131072", null]) {
      expect(suspectIdentity("claude-opus-5.5", { contextWindow: ctx as never }), String(ctx)).toBeNull();
    }
  });

  test("real contradicting window still fires strong, bounded label", () => {
    const s = suspectIdentity("claude-opus-5.5", { contextWindow: 131_072 })!;
    expect(s.strength).toBe("strong");
    expect(s.reasons.join(" ")).toContain("131,072");
    expect(suspectIdentity("claude-opus-5.5", { contextWindow: 200_000 })).toBeNull();
  });

  test("valid suspicion paths byte-unchanged", () => {
    const s = suspectIdentity("claude-sonnet-5.5", { ownedBy: "alibaba-qwen", providerName: "fakegw" })!;
    expect(s.label).toBe(
      'suspected: qwen (inferred, strong) — gateway reports owned_by "alibaba-qwen" (qwen) for a Claude-declared id. ' +
        "Declare the real model with --assume-model or provider identity config to resolve its profile.",
    );
    const w = suspectIdentity("claude-sonnet-5.5", { providerName: "feverdream" })!;
    expect(w.strength).toBe("weak");
    expect(w.suspectedFamily).toBe("unverifiable");
    expect(suspectIdentity("qwen3-coder-30b", { ownedBy: "alibaba-qwen" })).toBeNull();
  });

  test("empty/junk owned_by falls through to weak provider check", () => {
    const s = suspectIdentity("claude-x", { ownedBy: "   ", providerName: "feverdream" })!;
    expect(s.suspectedFamily).toBe("unverifiable");
    expect(suspectIdentity("claude-x", { ownedBy: "anthropic", providerName: "feverdream" })).toBeNull();
  });
});
