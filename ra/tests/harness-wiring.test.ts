// tests/harness-wiring.test.ts — P4.4: harness auto-selection in the
// runtime. Pins the shared wiring layer (harness/wiring.ts): resolution
// sources + longest-match, fallback re-resolution, repair strategy +
// budget enforcement, edit-format enforcement, budget/pressure reaching
// the ContextLedger, MoA/Legion role-fit ordering, self-review gating,
// and the negative control (corrupted profile fails loudly).

import { describe, expect, test } from "bun:test";
import { listHarnessProfiles, resolveHarness, type HarnessProfile } from "../src/harness/matrix.ts";
import {
  HarnessWiringError,
  applyProfileEdit,
  attemptedToolCall,
  editFormatError,
  effectiveWindowTokens,
  newRepairRunState,
  orderModelsByRoleFit,
  pickModelByRoleFit,
  pickProfileForRole,
  profileSummary,
  repairForRun,
  resolveRunHarness,
  scoreProfileForRole,
  selfReviewDue,
  transientRetriesFor,
  watermarksFor,
} from "../src/harness/wiring.ts";
import { ContextLedger, outputReserve } from "../../anubis/src/context-limits.ts";

const strict = resolveRunHarness("gpt-5.6-sol").profile; // openai family: strict
const lenient = resolveRunHarness("claude-opus-5.5").profile; // anthropic: lenient
const aggressive = resolveRunHarness("qwen3-coder-480b").profile; // code-specialized: aggressive + diff
const wholeFile = resolveRunHarness("ollama/llama3.2:3b").profile; // local-small: whole-file

describe("P4.4 resolution", () => {
  test("profile fixtures carry the strategies under test", () => {
    expect(strict.toolCall.repair).toBe("strict");
    expect(lenient.toolCall.repair).toBe("lenient");
    expect(aggressive.toolCall.repair).toBe("aggressive");
    expect(aggressive.editFormat).toBe("diff");
    expect(wholeFile.editFormat).toBe("whole-file");
    expect(lenient.editFormat).toBe("search-replace");
  });

  test("exact, alias, and inferred sources are reported", () => {
    expect(resolveRunHarness("claude-opus-5.5").source).toBe("exact");
    expect(resolveRunHarness("codder/claude-sonnet-5-5").source).toBe("alias");
    const inferred = resolveRunHarness("ollama/acme-9b");
    expect(inferred.source).toBe("inferred");
    expect(inferred.profile.evalStatus).toBe("provisional");
    expect(inferred.profile.editFormat).toBe("whole-file"); // local-small tier defaults
    expect(inferred.profile.notes).toContain("Inferred");
  });

  test("longest alias wins (30B local beats 480B; v4-pro beats v4)", () => {
    expect(resolveRunHarness("qwen3-coder:30b").profile.id).toBe("qwen3-coder-30b");
    expect(resolveRunHarness("qwen3-coder-480b").profile.id).toBe("qwen3-coder-480b");
    expect(resolveRunHarness("deepseek-v4-pro").profile.id).toBe("deepseek-v4-pro");
    expect(resolveRunHarness("ollama-lan/qwen3.8:latest").profile.id).toBe("qwen3.8-27b");
    expect(resolveRunHarness("ollama-cloud/glm-5.2").profile.id).toBe("glm-5.2");
  });

  test("every registry profile resolves + validates through the wiring layer", () => {
    for (const p of listHarnessProfiles()) {
      expect(resolveRunHarness(p.id).profile.id).toBe(p.id);
    }
  });

  test("fallback re-resolution: fallback model gets ITS profile, never the primary's", () => {
    const primary = resolveRunHarness("claude-opus-5.5");
    const fallback = resolveRunHarness("ollama/qwen3-coder:30b");
    expect(fallback.profile.id).not.toBe(primary.profile.id);
    expect(fallback.profile.toolCall.repair).not.toBe(primary.profile.toolCall.repair);
    expect(fallback.profile.contextBudget).not.toBe(primary.profile.contextBudget);
    expect(fallback.profile.temperature).not.toBe(primary.profile.temperature);
    // The profile id recorded per attempt differs per model.
    expect(profileSummary(fallback).profileId).toBe("qwen3-coder-30b");
    expect(profileSummary(primary).profileId).toBe("claude-opus-5.5");
  });

  test("negative control: corrupted profile fails loudly, never silently defaults", () => {
    const corrupt: HarnessProfile = {
      ...resolveHarness("claude-opus-5.5"),
      contextBudget: 2_000_000, // exceeds its 1M window
    };
    expect(() => resolveRunHarness("claude-opus-5.5", [corrupt])).toThrow(HarnessWiringError);
    const inverted: HarnessProfile = {
      ...resolveHarness("claude-opus-5.5"),
      pressure: { low: 0.95, critical: 0.8 },
    };
    expect(() => resolveRunHarness("claude-opus-5.5", [inverted])).toThrow(/pressure/);
  });
});

describe("P4.4 context budget + pressure wiring", () => {
  test("profile pressure feeds watermarks; explicit config watermarks win", () => {
    expect(watermarksFor(wholeFile)).toEqual({ lowWatermark: 0.6, criticalWatermark: 0.85 });
    expect(watermarksFor(lenient)).toEqual({ lowWatermark: 0.75, criticalWatermark: 0.92 });
    const explicit = watermarksFor(wholeFile, { context: { low_watermark: 0.5 } });
    expect(explicit.lowWatermark).toBe(0.5);
    expect(explicit.criticalWatermark).toBe(0.85); // profile still supplies the unset one
  });

  test("effective window: usable window caps big budgets; profile budget caps big windows", () => {
    // Frontier budget 400k against a 32k server-clamped usable window.
    expect(effectiveWindowTokens(lenient, 32_768)).toBe(32_768);
    // Local-small budget 24k against a 1M usable window → budget + reserve.
    expect(effectiveWindowTokens(wholeFile, 1_000_000)).toBe(24_000 + outputReserve(24_000));
  });

  test("budget + pressure reach the ContextLedger", () => {
    const ledger = new ContextLedger(
      "llama3.2:3b",
      effectiveWindowTokens(wholeFile, 1_000_000),
      watermarksFor(wholeFile),
    );
    expect(ledger.budgetTokens).toBeLessThanOrEqual(wholeFile.contextBudget);
    expect(ledger.budgetTokens).toBeGreaterThan(wholeFile.contextBudget * 0.9);
    const msg = (tokens: number) => [{ content: "x".repeat(tokens * 4) }];
    expect(ledger.pressure(msg(Math.floor(ledger.budgetTokens * 0.5)))).toBe("ok");
    expect(ledger.pressure(msg(Math.floor(ledger.budgetTokens * 0.65)))).toBe("low");
    expect(ledger.pressure(msg(Math.floor(ledger.budgetTokens * 0.9)))).toBe("critical");
  });
});

describe("P4.4 repair strategy enforcement", () => {
  const trailingComma = '{"name":"READ","args":{"path":"a.txt",}}';
  const singleQuotes = "{'name':'READ','args':{'path':'a.txt'}}";
  const clean = '{"name":"READ","args":{"path":"a.txt"}}';

  test("strict rejects what lenient repairs; lenient rejects what aggressive repairs", () => {
    expect(repairForRun(trailingComma, strict, newRepairRunState()).ok).toBe(false);
    expect(repairForRun(trailingComma, lenient, newRepairRunState()).ok).toBe(true);
    expect(repairForRun(singleQuotes, lenient, newRepairRunState()).ok).toBe(false);
    expect(repairForRun(singleQuotes, aggressive, newRepairRunState()).ok).toBe(true);
    // Clean encodings pass at every level.
    for (const p of [strict, lenient, aggressive]) {
      expect(repairForRun(clean, p, newRepairRunState()).ok).toBe(true);
      expect(repairForRun("READ a.txt", p, newRepairRunState()).ok).toBe(true);
    }
  });

  test("maxRepairAttempts caps a consecutive repair streak; a clean call resets it", () => {
    const state = newRepairRunState();
    const max = lenient.toolCall.maxRepairAttempts;
    for (let i = 0; i < max; i++) {
      expect(repairForRun(trailingComma, lenient, state).ok).toBe(true);
    }
    const exhausted = repairForRun(trailingComma, lenient, state);
    expect(exhausted.ok).toBe(false);
    expect(exhausted.budgetExhausted).toBe(true);
    expect(exhausted.error).toContain("repair budget exhausted");
    // Clean call resets the streak; repairs work again.
    expect(repairForRun(clean, lenient, state).ok).toBe(true);
    expect(repairForRun(trailingComma, lenient, state).ok).toBe(true);
  });

  test("attemptedToolCall separates tool attempts from prose", () => {
    expect(attemptedToolCall('{"name":"READ"}')).toBe(true);
    expect(attemptedToolCall("```json\n{}\n```")).toBe(true);
    expect(attemptedToolCall('<invoke name="READ">x</invoke>')).toBe(true);
    expect(attemptedToolCall("read a.txt")).toBe(true);
    expect(attemptedToolCall("I looked at the file and it seems fine.")).toBe(false);
    expect(attemptedToolCall("")).toBe(false);
  });
});

describe("P4.4 edit-format enforcement", () => {
  const srBlock = "<<<<<<< OLD\nold line\n=======\nnew line\n>>>>>>> NEW";
  const diffBlock = "@@ -1,3 +1,3 @@\n ctx\n-old line\n+new line\n ctx";

  test("search-replace profile accepts SR, rejects diffs", () => {
    expect(editFormatError(lenient, "EDIT", srBlock)).toBeNull();
    expect(editFormatError(lenient, "EDIT", diffBlock)).toContain("search-replace");
    expect(editFormatError(lenient, "MULTIEDIT", srBlock)).toBeNull();
  });

  test("diff profile accepts diffs, rejects search-replace + MULTIEDIT", () => {
    expect(editFormatError(aggressive, "EDIT", diffBlock)).toBeNull();
    expect(editFormatError(aggressive, "EDIT", srBlock)).toContain("unified diff");
    expect(editFormatError(aggressive, "MULTIEDIT", srBlock)).toContain("unified diff");
  });

  test("whole-file profile rejects EDIT/MULTIEDIT, always allows WRITE", () => {
    expect(editFormatError(wholeFile, "EDIT", srBlock)).toContain("WRITE");
    expect(editFormatError(wholeFile, "MULTIEDIT", srBlock)).toContain("WRITE");
    expect(editFormatError(wholeFile, "WRITE", "anything")).toBeNull();
    expect(editFormatError(aggressive, "WRITE", "anything")).toBeNull();
  });

  test("applyProfileEdit applies in-format and rejects cross-format payloads", () => {
    const content = "ctx\nold line\nctx\n";
    const sr = applyProfileEdit(content, srBlock, lenient);
    expect(sr.ok).toBe(true);
    expect(sr.content).toContain("new line");
    const diff = applyProfileEdit(content, diffBlock, aggressive);
    expect(diff.ok).toBe(true);
    expect(diff.content).toContain("new line");
    expect(applyProfileEdit(content, diffBlock, lenient).ok).toBe(false);
    expect(applyProfileEdit(content, srBlock, aggressive).ok).toBe(false);
  });
});

describe("P4.4 retry + self-review", () => {
  test("transient retries derive from retry.maxAttempts", () => {
    expect(transientRetriesFor(lenient)).toBe(lenient.retry.maxAttempts - 1);
    expect(transientRetriesFor(wholeFile)).toBe(3); // local-small maxAttempts 4
  });

  test("selfReviewDue matrix: always / on-failure / none, capped at one review", () => {
    const always = aggressive; // code-specialized: always
    const onFailure = lenient; // frontier: on-failure
    expect(always.retry.selfReview).toBe("always");
    expect(onFailure.retry.selfReview).toBe("on-failure");
    expect(selfReviewDue(always, { mutations: 1, toolErrors: 0, reviewsDone: 0 })).toBe(true);
    expect(selfReviewDue(always, { mutations: 0, toolErrors: 0, reviewsDone: 0 })).toBe(false);
    expect(selfReviewDue(onFailure, { mutations: 1, toolErrors: 0, reviewsDone: 0 })).toBe(false);
    expect(selfReviewDue(onFailure, { mutations: 0, toolErrors: 1, reviewsDone: 0 })).toBe(true);
    expect(selfReviewDue(always, { mutations: 1, toolErrors: 0, reviewsDone: 1 })).toBe(false);
    const none: HarnessProfile = { ...lenient, retry: { maxAttempts: 3, selfReview: "none" } };
    expect(selfReviewDue(none, { mutations: 2, toolErrors: 2, reviewsDone: 0 })).toBe(false);
  });
});

describe("P4.4 role-fit ordering (MoA + Legion share the scorer)", () => {
  const candidates = ["gpt-5.6-sol", "claude-opus-5.5", "ollama/qwen3-coder:30b"];

  test("critic ordering puts the strongest critic first", () => {
    expect(pickModelByRoleFit(candidates, "critic")).toBe("claude-opus-5.5");
    expect(orderModelsByRoleFit(candidates, "critic")[0]).toBe("claude-opus-5.5");
  });

  test("scout ordering prefers cheap volume models over frontier", () => {
    const ordered = orderModelsByRoleFit(candidates, "scout");
    expect(ordered[0]).toBe("ollama/qwen3-coder:30b"); // free-local volume lane first
    expect(ordered.indexOf("claude-opus-5.5")).toBeGreaterThan(0); // frontier never leads scouting
    // Scores pin the mechanism: coder30 scout 3×10−0 beats opus 4×10−4×3.
    expect(scoreProfileForRole(resolveRunHarness("qwen3-coder:30b").profile, "scout")).toBe(30);
    expect(scoreProfileForRole(resolveRunHarness("claude-opus-5.5").profile, "scout")).toBe(28);
  });

  test("ordering is stable on ties and covers every candidate", () => {
    const ordered = orderModelsByRoleFit(candidates, "builder");
    expect([...ordered].sort()).toEqual([...candidates].sort());
    const again = orderModelsByRoleFit(candidates, "builder");
    expect(again).toEqual(ordered);
  });

  test("pickProfileForRole matches Legion lane expectations", () => {
    expect(pickProfileForRole("scout").roles.scout).toBeGreaterThanOrEqual(4);
    expect(pickProfileForRole("builder").roles.builder).toBe(5);
    expect(pickProfileForRole("verify").id).toBe(pickProfileForRole("critic").id);
    expect(pickProfileForRole("docs").id).toBe(pickProfileForRole("scout").id);
  });

  test("score: fit dominates, cost penalizes volume roles harder", () => {
    const opus = resolveRunHarness("claude-opus-5.5").profile;
    const coder30 = resolveRunHarness("qwen3-coder:30b").profile;
    expect(scoreProfileForRole(opus, "critic")).toBeGreaterThan(scoreProfileForRole(coder30, "critic"));
    expect(scoreProfileForRole(coder30, "scout")).toBeGreaterThan(scoreProfileForRole(opus, "scout"));
  });
});
