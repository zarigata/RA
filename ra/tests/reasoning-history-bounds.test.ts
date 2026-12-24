// W1-m reasoning-history.ts direct entry bounds (2026-12-24 loop
// 2046Z). Pre-fix probe at 3312daa: resolveReasoningInHistory ran
// foreign toString / raw-threw on null-prototype values;
// stripReasoningBlocks raw-threw on junk content and went
// quadratic on many unclosed opens (20k opens 1.9s, `<think ` x20k
// 4.8s); stripReasoningFromHistory raw-threw on null/junk entries
// and hostile getters. Recorded/mocked only, no live model.
import { describe, expect, test } from "bun:test";
import {
  REASONING_STRIPPED_MARKER,
  resolveReasoningInHistory,
  stripReasoningBlocks,
  stripReasoningFromHistory,
} from "../src/reasoning-history.ts";

describe("reasoning-history entry bounds", () => {
  test("resolve never runs foreign code; normal refusal byte-identical", () => {
    let ran = false;
    const hostile = { toString() { ran = true; throw new Error("boom"); } };
    expect(() => resolveReasoningInHistory(hostile)).toThrow(/Invalid reasoningInHistory: <object>/);
    expect(() => resolveReasoningInHistory(Object.create(null))).toThrow(/<object>/);
    expect(() => resolveReasoningInHistory(Symbol("s"))).toThrow(/<symbol>/);
    expect(() => resolveReasoningInHistory(null)).toThrow(/<null>/);
    expect(ran).toBe(false);
    // Negative control / normal pin: exact pre-fix message.
    let msg = "";
    try { resolveReasoningInHistory("banana"); } catch (e) { msg = (e as Error).message; }
    expect(msg).toBe('Invalid reasoningInHistory: "banana" (expected "keep" | "strip")');
    expect(resolveReasoningInHistory("strip")).toBe("strip");
    expect(resolveReasoningInHistory(undefined)).toBeUndefined();
    // Huge invalid string: refusal stays bounded.
    try { resolveReasoningInHistory("x".repeat(5_000_000)); } catch (e) { msg = (e as Error).message; }
    expect(msg.length).toBeLessThan(200);
  });

  test("strip junk content fails closed to marker, never throws", () => {
    for (const junk of [null, undefined, 42, {}, [], true]) {
      const r = stripReasoningBlocks(junk as never);
      expect(r.content).toBe(REASONING_STRIPPED_MARKER);
      expect(r.stripped).toBe(true);
      expect(Number.isFinite(r.charsRemoved)).toBe(true);
    }
  });

  test("many unclosed opens fail closed fast; normal/huge pins identical", () => {
    const t0 = Date.now();
    expect(stripReasoningBlocks("<think>".repeat(20_000) + "hello").content)
      .toBe(REASONING_STRIPPED_MARKER);
    expect(stripReasoningBlocks("<think ".repeat(20_000)).content)
      .toBe(REASONING_STRIPPED_MARKER);
    expect(Date.now() - t0).toBeLessThan(1_000);
    // Oversize markup-bearing content fails closed; markup-free
    // huge text and the 400K normal pin stay byte-identical.
    expect(stripReasoningBlocks("<think>x</think>" + "a".repeat(5_000_000)).content)
      .toBe(REASONING_STRIPPED_MARKER);
    const plain = "a".repeat(5_000_000);
    expect(stripReasoningBlocks(plain)).toMatchObject({ content: plain, stripped: false });
    const huge = "s".repeat(200_000);
    expect(stripReasoningBlocks(`<think>${huge}</think>\nDONE ${huge}`).content)
      .toBe(`DONE ${huge}`);
    expect(stripReasoningBlocks("<think>secret</think>\nREAD a.txt").content).toBe("READ a.txt");
    expect(stripReasoningBlocks("clean turn")).toMatchObject({ content: "clean turn", stripped: false });
  });

  test("history junk/getters degrade, identity kept, list capped", () => {
    expect(stripReasoningFromHistory(null as never))
      .toMatchObject({ messages: [], strippedTurns: 0, charsRemoved: 0 });
    const evil = { get role(): string { throw new Error("g"); }, content: "x" };
    const user = { role: "user", content: "<think>quoted</think> keep" };
    const clean = { role: "assistant", content: "clean" };
    const r = stripReasoningFromHistory([
      null, 42, { role: "assistant" }, { role: "assistant", content: null },
      evil, user, clean,
      { role: "assistant", get content(): string { throw new Error("gc"); } },
    ] as never[]);
    expect(r.messages.length).toBe(8);
    expect(r.messages[4]).toBe(evil as never);
    expect(r.messages[5]).toBe(user as never);
    expect(r.messages[6]).toBe(clean as never);
    expect((r.messages[2] as { content: string }).content).toBe(REASONING_STRIPPED_MARKER);
    expect((r.messages[7] as { content: string }).content).toBe(REASONING_STRIPPED_MARKER);
    expect(Number.isFinite(r.charsRemoved)).toBe(true);
    // Past the cap entries pass through untouched (identity).
    const many = Array.from({ length: 10_001 }, () => ({ role: "assistant", content: "<think>s</think>ok" }));
    const capped = stripReasoningFromHistory(many);
    expect(capped.messages[10_000]).toBe(many[10_000]!);
    expect(capped.messages[0]!.content).toBe("ok");
  });
});
