// tests/intent-entry-bounds.test.ts — W1-m anubis intent.ts entry
// bounds. Pre-fix live at 771def5: detectIntent/enhancePrompt/
// isAmbiguousCode threw on null/number/object junk; a keyword at
// the end of a 20MB prompt steered classification (unbounded regex
// scan); exported ENHANCEMENTS was mutable — a caller could poison
// every later enhancePrompt.
import { describe, expect, test } from "bun:test";
import {
  detectIntent, enhancePrompt, isAmbiguousCode, ENHANCEMENTS,
} from "../../anubis/src/intent.ts";

const junk: unknown[] = [null, undefined, 42, true, {}, [], () => "review", new String("review this")];

describe("intent entry bounds", () => {
  test("detectIntent junk degrades to unknown, never throws", () => {
    for (const j of junk) expect(detectIntent(j as string)).toBe("unknown");
    expect(detectIntent({ toString: () => { throw new Error("boom"); } } as never)).toBe("unknown");
  });

  test("enhancePrompt junk returns empty string; blank stays verbatim", () => {
    for (const j of junk) expect(enhancePrompt(j as string)).toBe("");
    expect(enhancePrompt("")).toBe("");
    expect(enhancePrompt("   ")).toBe("   ");
  });

  test("isAmbiguousCode junk is false", () => {
    for (const j of junk) expect(isAmbiguousCode(j as string)).toBe(false);
  });

  test("scan window bounded: keyword past cap does not steer, head keyword does", () => {
    const buried = "x ".repeat(8192) + " review";
    expect(detectIntent(buried)).toBe("unknown");
    expect(detectIntent("review " + "x ".repeat(8192))).toBe("review");
    // language named past cap does not disambiguate
    expect(isAmbiguousCode("build " + "x ".repeat(8192) + " python")).toBe(true);
    expect(isAmbiguousCode("build a python script")).toBe(false);
  });

  test("ENHANCEMENTS frozen: poisoning cannot reach enhancePrompt", () => {
    expect(Object.isFrozen(ENHANCEMENTS)).toBe(true);
    try { (ENHANCEMENTS as Record<string, string>).code = "POISONED"; } catch { /* strict-mode throw ok */ }
    expect(enhancePrompt("build a thing")).not.toContain("POISONED");
    expect(enhancePrompt("build a thing")).toContain("[horus enhancement]");
  });

  test("normal classification unchanged", () => {
    expect(detectIntent("please review this code")).toBe("review");
    expect(detectIntent("fix the crash")).toBe("debug");
    expect(detectIntent("write a readme")).toBe("docs");
    expect(detectIntent("plan the architecture")).toBe("plan");
    expect(detectIntent("implement the feature")).toBe("code");
    expect(detectIntent("why is this slow")).toBe("question");
    expect(detectIntent("hello there")).toBe("unknown");
    expect(enhancePrompt("build a thing").startsWith("build a thing\n[horus enhancement]")).toBe(true);
  });
});
