// W1-m residual (2026-12-24): failure-fingerprint exports raw-threw
// on null/non-string evidence (agent loop delegates via tool.note),
// junk cls passed verbatim into the recorded fingerprint, a
// 400-digit failing count parsed to Infinity, and multi-MiB
// evidence ran unbounded regex/Set work. Junk degrades honestly,
// scan bounded head+tail, normal input byte-identical.
import { describe, expect, test } from "bun:test";
import {
  classifyRunFailure, fingerprintFailure, normalizeFailureText,
  parseFailingTestCount, signatureSimilarity,
  FAILURE_TEXT_MAX_CHARS, FAILING_TEST_COUNT_MAX,
} from "../src/failure-fingerprint.ts";

describe("failure-fingerprint entry bounds (W1-m)", () => {
  test("junk evidence degrades, never raw-throws; normal unchanged", () => {
    for (const junk of [null, undefined, 42, true, {}, [], Symbol("x")]) {
      expect(classifyRunFailure(junk as never)).toBe("wrong-answer");
      expect(normalizeFailureText(junk as never)).toBe("");
      expect(fingerprintFailure(junk as never).signature).toBe("");
      expect(signatureSimilarity(junk as never, "alpha beta")).toBe(0);
      expect(signatureSimilarity("alpha beta", junk as never)).toBe(0);
      expect(parseFailingTestCount(junk as never)).toBeNull();
    }
    expect(classifyRunFailure("3 tests failed")).toBe("test-failure");
    expect(normalizeFailureText("Error at /home/x/app.ts:42:7 pid 123 in 5ms"))
      .toBe("error at <path>/app.ts:<line> pid <n> in <dur>");
    expect(fingerprintFailure("3 tests failed"))
      .toEqual({ cls: "test-failure", signature: "3 tests failed", hash: "fc0f601a99c5ef7c" });
    expect(signatureSimilarity("alpha beta gamma", "alpha beta delta")).toBe(0.5);
    expect(parseFailingTestCount("1358 pass\n3 fail")).toBe(3);
  });

  test("junk cls reclassifies from text; valid cls honoured", () => {
    for (const junk of ["__proto__", "constructor", "", "x".repeat(100_000), 42, null, {}]) {
      expect(fingerprintFailure("3 tests failed", junk as never).cls).toBe("test-failure");
    }
    expect(fingerprintFailure("boom", "timeout").cls).toBe("timeout");
    expect(fingerprintFailure("boom", "no-progress").cls).toBe("no-progress");
  });

  test("absurd counts are null, never Infinity; at-cap counts parse", () => {
    expect(parseFailingTestCount("9".repeat(400) + " fail")).toBeNull();
    expect(parseFailingTestCount("99999999999999999999 fail")).toBeNull();
    expect(parseFailingTestCount(`${FAILING_TEST_COUNT_MAX} fail`)).toBe(FAILING_TEST_COUNT_MAX);
    expect(parseFailingTestCount(`${FAILING_TEST_COUNT_MAX + 1} fail`)).toBeNull();
    expect(parseFailingTestCount("0 fail")).toBe(0);
  });

  test("huge evidence bounded head+tail: tail summary still counts", () => {
    const huge = "x".repeat(FAILURE_TEXT_MAX_CHARS * 4) + "\n7 fail";
    expect(parseFailingTestCount(huge)).toBe(7);
    expect(classifyRunFailure("error TS2304 cannot find name " + "x".repeat(FAILURE_TEXT_MAX_CHARS * 4)))
      .toBe("compile-error");
    const sig = normalizeFailureText("/a".repeat(FAILURE_TEXT_MAX_CHARS * 2));
    expect(sig.length).toBeLessThanOrEqual(400);
    expect(signatureSimilarity("word ".repeat(500_000), "word ".repeat(500_000))).toBe(1);
    // Lone high surrogate never ends a signature.
    const s = normalizeFailureText("z".repeat(399) + "\u{1F600} tail");
    const last = s.charCodeAt(s.length - 1);
    expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
  });
});
