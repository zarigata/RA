// W1-m thinking-budget entry bounds: junk degrades, caps clamped,
// hostile getters read as absent, source label flattened/capped.
import { describe, expect, test } from "bun:test";
import {
  anthropicSentMaxTokens,
  providerThinkingBudgetTokens,
  thinkingBudgetFor,
  MAX_SENT_MAX_TOKENS,
} from "../src/thinking-budget.ts";

describe("thinking-budget entry bounds (W1-m)", () => {
  test("sent max tokens: junk opts/caps degrade to default/companion", () => {
    expect(anthropicSentMaxTokens(null as never)).toBe(8192);
    expect(anthropicSentMaxTokens({ maxTokens: Infinity })).toBe(8192);
    expect(anthropicSentMaxTokens({ maxTokens: "5000" as never })).toBe(8192);
    expect(anthropicSentMaxTokens({ maxTokens: 0.5 })).toBe(8192);
    expect(anthropicSentMaxTokens({ maxTokens: 0.5, thinkingBudget: 2048 })).toBe(2048 + 8192);
    expect(anthropicSentMaxTokens({ maxTokens: 5000.9 })).toBe(5000);
  });
  test("sent max tokens: absurd explicit cap clamped, normal cap verbatim", () => {
    expect(anthropicSentMaxTokens({ maxTokens: 1e308 })).toBe(MAX_SENT_MAX_TOKENS);
    expect(anthropicSentMaxTokens({ maxTokens: 64000 })).toBe(64000);
  });
  test("budget lookup: hostile getters/inherited entries read as absent, label flattened", () => {
    const hostile = { get models() { throw new Error("boom"); } };
    expect(thinkingBudgetFor("m", hostile as never)).toBeNull();
    expect(thinkingBudgetFor("constructor", { models: {} })).toBeNull();
    expect(thinkingBudgetFor(null as never, null)).toBeNull();
    const got = thinkingBudgetFor("m\nINJECTED" + "x".repeat(500), {
      models: { ["m\nINJECTED" + "x".repeat(500)]: { thinking: 2048 } },
    });
    expect(got?.budgetTokens).toBe(2048);
    expect(got?.source).not.toContain("\n");
    expect((got?.source.length ?? 999)).toBeLessThan(200);
    expect(providerThinkingBudgetTokens({}, null as never)).toBeNull();
    expect(providerThinkingBudgetTokens({ claude: { options: { thinking: 2048 } } }, "claude/m")).toBe(2048);
  });
});
