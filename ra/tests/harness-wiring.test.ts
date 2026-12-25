// tests/harness-wiring.test.ts — P4.4: harness auto-selection in the
// runtime. Pins the shared wiring layer (harness/wiring.ts): resolution
// sources + longest-match, fallback re-resolution, repair strategy +
// budget enforcement, edit-format enforcement, budget/pressure reaching
// the ContextLedger, MoA/Legion role-fit ordering, self-review gating,
// and the negative control (corrupted profile fails loudly).

import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { genericProfile, listHarnessProfiles, resolveHarness, type HarnessProfile } from "../src/harness/matrix.ts";
import { execToolBlock } from "../src/agent.ts";
import { runLayeredMoa } from "../src/moa/layers.ts";
import type { RaConfig } from "../../anubis/src/config.ts";
import { runWithFallback } from "../../anubis/src/ollama.ts";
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
  completionRepairBound,
  selfReviewDue,
  transientRetriesFor,
  watermarksFor,
  EFFORT_CEILINGS,
  USER_EFFORTS,
  WIRING_MODELS_MAX,

  compactionThresholdTokens,
  effortFor,
  harnessHintLines,
  isEffortCeiling,
  isUserEffort,
  providerEffortParams,
  providerKindForProfile,
  resolveForcedHarness,
  selfReviewDue,
} from "../src/harness/wiring.ts";
import { ContextLedger, outputReserve } from "../../anubis/src/context-limits.ts";

// P10.1: wiring-mechanics pins use the explicit experimental override —
// these tests pin profile behaviour, not selection (selector.test.ts
// pins selection; without evidence the default is now generic).
const EXP = { experimental: true } as const;
const strict = resolveRunHarness("gpt-5.6-sol", undefined, EXP).profile; // openai family: strict
const lenient = resolveRunHarness("claude-opus-5.5", undefined, EXP).profile; // anthropic: lenient
const aggressive = resolveRunHarness("qwen3-coder-480b", undefined, EXP).profile; // code-specialized: aggressive + diff
const wholeFile = resolveRunHarness("ollama/llama3.2:3b", undefined, EXP).profile; // local-small: whole-file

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
    const inferred = resolveRunHarness("ollama/acme-9b", undefined, EXP);
    expect(inferred.source).toBe("inferred");
    expect(inferred.profile.evalStatus).toBe("provisional");
    expect(inferred.profile.editFormat).toBe("whole-file"); // local-small tier defaults
    expect(inferred.profile.notes).toContain("Inferred");
    // P10.1: without the override the inferred candidate has no live
    // evidence, so the generic harness is in force (candidate named).
    const defaulted = resolveRunHarness("ollama/acme-9b", undefined, { evidence: [] });
    expect(defaulted.profile.id).toBe("generic");
    expect(defaulted.selection.candidateId).toBe("acme-9b");
  });

  test("longest alias wins (30B local beats 480B; v4-pro beats v4)", () => {
    expect(resolveRunHarness("qwen3-coder:30b", undefined, EXP).profile.id).toBe("qwen3-coder-30b");
    expect(resolveRunHarness("qwen3-coder-480b", undefined, EXP).profile.id).toBe("qwen3-coder-480b");
    expect(resolveRunHarness("deepseek-v4-pro", undefined, EXP).profile.id).toBe("deepseek-v4-pro");
    expect(resolveRunHarness("ollama-lan/qwen3.8:latest", undefined, EXP).profile.id).toBe("qwen3.8-27b");
    expect(resolveRunHarness("ollama-cloud/glm-5.2", undefined, EXP).profile.id).toBe("glm-5.2");
  });

  test("every registry profile resolves + validates through the wiring layer", () => {
    for (const p of listHarnessProfiles()) {
      expect(resolveRunHarness(p.id, undefined, EXP).profile.id).toBe(p.id);
      expect(resolveRunHarness(p.id, undefined, { evidence: [] }).selection.candidateId).toBe(p.id);
    }
  });

  test("fallback re-resolution: fallback model gets ITS profile, never the primary's", () => {
    const primary = resolveRunHarness("claude-opus-5.5", undefined, EXP);
    const fallback = resolveRunHarness("ollama/qwen3-coder:30b", undefined, EXP);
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

  test("P6.4 repair totals count attempted calls exactly; prose and streak resets do not move them", () => {
    const totals = { attempts: 0, failures: 0 };
    const state = newRepairRunState(totals);
    // Clean call: attempted, executable.
    expect(repairForRun(clean, strict, state).ok).toBe(true);
    expect(totals).toEqual({ attempts: 1, failures: 0 });
    // Planted dialect failure under strict: attempted, unexecutable.
    expect(repairForRun(trailingComma, strict, state).ok).toBe(false);
    expect(totals).toEqual({ attempts: 2, failures: 1 });
    // Plain prose is not an attempted call — counters untouched.
    repairForRun("Here is my plan for the fix.", strict, state);
    expect(totals).toEqual({ attempts: 2, failures: 1 });
    // Repaired-success counts as an attempt, not a failure. A fresh
    // streak sharing the same totals (continuation shape) keeps counting.
    const state2 = newRepairRunState(totals);
    expect(repairForRun(trailingComma, lenient, state2).ok).toBe(true);
    expect(totals).toEqual({ attempts: 3, failures: 1 });
    // Budget exhaustion is a failure; the clean-call streak reset
    // that follows must not reset the cumulative totals.
    const max = lenient.toolCall.maxRepairAttempts;
    for (let i = 1; i < max; i++) repairForRun(trailingComma, lenient, state2);
    const before = { ...totals };
    expect(repairForRun(trailingComma, lenient, state2).budgetExhausted).toBe(true);
    expect(totals.attempts).toBe(before.attempts + 1);
    expect(totals.failures).toBe(before.failures + 1);
    repairForRun(clean, lenient, state2);
    expect(state2.attempts).toBe(0);
    expect(totals.failures).toBe(before.failures + 1);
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

  test("completionRepairBound rides the profile retry budget (iteration-2)", () => {
    // NVIDIA wave: qwen4 TB 9 prose-stop rejects + laguna false
    // completions survived the old single hardcoded nudge.
    const qwen4 = resolveHarness("tsdata-qwen4");
    expect(qwen4.id).toBe("qwen4-35b-a3b");
    expect(completionRepairBound(qwen4)).toBe(3); // local-large maxAttempts 4
    expect(completionRepairBound(lenient)).toBe(2); // maxAttempts 3
    const minimal: HarnessProfile = { ...lenient, retry: { maxAttempts: 1, selfReview: "none" } };
    expect(completionRepairBound(minimal)).toBe(1); // floor: never below the historical nudge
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
    expect(scoreProfileForRole(resolveHarness("qwen3-coder:30b"), "scout")).toBe(30);
    expect(scoreProfileForRole(resolveHarness("claude-opus-5.5"), "scout")).toBe(28);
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
    const opus = resolveHarness("claude-opus-5.5");
    const coder30 = resolveHarness("qwen3-coder:30b");
    expect(scoreProfileForRole(opus, "critic")).toBeGreaterThan(scoreProfileForRole(coder30, "critic"));
    expect(scoreProfileForRole(coder30, "scout")).toBeGreaterThan(scoreProfileForRole(opus, "scout"));
  });
});

describe("P4.4 runner enforcement through execToolBlock", () => {
  const trailingComma = '{"name":"READ","args":{"path":"a.txt",}}';
  const cleanJson = '{"name":"READ","args":{"path":"a.txt"}}';
  const srEdit = "EDIT a.txt\n<<<<<<< OLD\nold line\n=======\nnew line\n>>>>>>> NEW";
  const diffEdit = "EDIT a.txt\n@@ -1,3 +1,3 @@\n ctx\n-old line\n+new line\n ctx";

  function fixture() {
    const dir = mkdtempSync(join(tmpdir(), "ra-p44-"));
    writeFileSync(join(dir, "a.txt"), "ctx\nold line\nctx\n");
    const ctx = { cwd: dir, mutations: { count: 0 }, filesWritten: [] as string[] };
    return { dir, ctx };
  }
  const h = (p: HarnessProfile) => ({ profile: p, repairState: newRepairRunState() });

  test("strict profile rejects a trailing-comma call; lenient repairs and runs it", async () => {
    const { dir, ctx } = fixture();
    try {
      const bad = await execToolBlock(ctx, trailingComma, undefined, null, undefined, [], undefined, h(strict));
      expect(bad.done).toBe(false);
      expect(bad.note).toContain("strict repair");
      const good = await execToolBlock(ctx, trailingComma, undefined, null, undefined, [], undefined, h(lenient));
      expect(good.note).toContain("old line");
      const clean = await execToolBlock(ctx, cleanJson, undefined, null, undefined, [], undefined, h(strict));
      expect(clean.note).toContain("old line");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("diff profile applies unified diffs and rejects search-replace", async () => {
    const { dir, ctx } = fixture();
    try {
      const rejected = await execToolBlock(ctx, srEdit, undefined, null, undefined, [], undefined, h(aggressive));
      expect(rejected.note).toContain("unified diff");
      expect(readFileSync(join(dir, "a.txt"), "utf-8")).toContain("old line");
      const applied = await execToolBlock(ctx, diffEdit, undefined, null, undefined, [], undefined, h(aggressive));
      expect(applied.note).toContain("Edited a.txt");
      expect(readFileSync(join(dir, "a.txt"), "utf-8")).toContain("new line");
      expect(ctx.mutations.count).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("search-replace profile rejects diff payloads; whole-file profile demands WRITE", async () => {
    const { dir, ctx } = fixture();
    try {
      const diffRejected = await execToolBlock(ctx, diffEdit, undefined, null, undefined, [], undefined, h(lenient));
      expect(diffRejected.note).toContain("search-replace");
      const wfRejected = await execToolBlock(ctx, srEdit, undefined, null, undefined, [], undefined, h(wholeFile));
      expect(wfRejected.note).toContain("WRITE");
      const srApplied = await execToolBlock(ctx, srEdit, undefined, null, undefined, [], undefined, h(lenient));
      expect(srApplied.note).toContain("Edited a.txt");
      expect(readFileSync(join(dir, "a.txt"), "utf-8")).toContain("new line");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("without a harness context, legacy behaviour is unchanged", async () => {
    const { dir, ctx } = fixture();
    try {
      const r = await execToolBlock(ctx, srEdit, undefined, null, undefined, [], undefined);
      expect(r.note).toContain("Edited a.txt");
      const prose = await execToolBlock(ctx, "I have reviewed the file; it looks correct.", undefined, null, undefined, [], undefined, h(lenient));
      expect(prose.done).toBe(false);
      expect(prose.note).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("runWithFallback records each attempt's own profile id", async () => {
    const fakeClient = { baseURL: "http://localhost:11434", kind: "local" } as never;
    const { attempts } = await runWithFallback(
      "claude-opus-5.5",
      {},
      async (_c, model) => {
        if (model.includes("opus")) throw new Error("provider down");
        return { model, content: "ok", usage: null } as never;
      },
      async (candidate) => ({ client: fakeClient, model: candidate }),
      (candidate) => resolveRunHarness(candidate, undefined, EXP).profile.id,
    );
    expect(attempts.length).toBeGreaterThanOrEqual(2);
    expect(attempts[0]!.ok).toBe(false);
    expect(attempts[0]!.profileId).toBe("claude-opus-5.5");
    const winner = attempts[attempts.length - 1]!;
    expect(winner.ok).toBe(true);
    expect(winner.profileId).toBe(resolveRunHarness(winner.configured, undefined, EXP).profile.id);
    expect(winner.profileId).not.toBe(attempts[0]!.profileId);
  });

  test("MoA assigns critics + synthesis by role fit; proposers dispatch in builder-fit order", async () => {
    const models = ["gpt-5.6-sol", "claude-opus-5.5", "qwen3-coder:30b"];
    const config = {
      model: "claude-opus-5.5",
      small_model: "qwen3-coder:30b",
      agent: {},
      moa: { roles: ["thoth", "ptah", "maat", "sekhmet"], parallel: true, layers: 2 },
    } as RaConfig;
    const calls: Array<{ role: string; model: string }> = [];
    let synthModel: string | undefined;
    await runLayeredMoa("design the module", config, { cwd: process.cwd() }, {
      models,
      layers: 2,
      critics: ["maat"],
      concurrency: 1,
      runAgent: async (role, _task, cfg) => {
        const model = cfg.agent?.[role]?.model ?? "tier";
        calls.push({ role, model });
        return { role, model, output: `proposal from ${role} on ${model}: edit src/app.ts` };
      },
      synthesize: async (_task, _results, cfg) => {
        synthModel = cfg.agent?.general?.model;
        return "synthesis";
      },
    });
    const proposers = calls.filter((c) => c.role === "general").map((c) => c.model);
    expect(proposers).toEqual(orderModelsByRoleFit(models, "builder"));
    const criticCalls = calls.filter((c) => c.role === "maat");
    expect(criticCalls.length).toBe(1);
    expect(criticCalls[0]!.model).toBe(pickModelByRoleFit(models, "critic"));
    expect(criticCalls[0]!.model).toBe("claude-opus-5.5"); // strongest critic in the set
    expect(synthModel).toBe(pickModelByRoleFit(models, "planner"));
  });
});

describe("W1-m wiring entry bounds (2026-12-25)", () => {
  const huge = "x".repeat(100_000);
  const g = genericProfile() as any;

  test("effort registries are frozen against caller poisoning", () => {
    expect(Object.isFrozen(EFFORT_CEILINGS)).toBe(true);
    expect(Object.isFrozen(USER_EFFORTS)).toBe(true);
    expect(isEffortCeiling("ultra")).toBe(false);
    expect(isUserEffort(null as any)).toBe(false);
  });

  test("context math never returns NaN/throws on junk profiles or numbers", () => {
    expect(watermarksFor(null as any).lowWatermark).toBe(g.pressure.low);
    const wm = watermarksFor({ ...g, pressure: { low: NaN, critical: Infinity } });
    expect(Number.isFinite(wm.lowWatermark)).toBe(true);
    expect(Number.isFinite(wm.criticalWatermark)).toBe(true);
    expect(effectiveWindowTokens(g, NaN)).toBeGreaterThan(1);
    expect(effectiveWindowTokens({ ...g, contextBudget: NaN }, 100_000)).toBe(100_000);
    expect(compactionThresholdTokens(null as any, NaN, NaN)).toBe(2_000);
    expect(compactionThresholdTokens({ ...g, compaction: { thresholdFrac: NaN } }, 100_000, 100_000)).toBe(40_000);
    // valid input unchanged
    expect(watermarksFor(g)).toEqual({ lowWatermark: g.pressure.low, criticalWatermark: g.pressure.critical });
  });

  test("effort decisions bound junk reasoning/ceiling/knee and never echo huge text", () => {
    const junk = effortFor({ ...g, reasoning: huge }, "builder", undefined, huge as any);
    expect(junk.level).toBe("medium");
    expect(junk.label.length).toBeLessThan(200);
    expect(junk.ceiling).toBeUndefined();
    expect(effortFor(null as any, "builder").level).toBe("medium");
    const knee = effortFor({ ...g, reasoning: "max", effortKnee: { level: "low", evidence: "recorded", source: "s", points: "x" } }, "builder");
    expect(knee.level).toBe("low");
    const nanUsd = effortFor({ ...g, reasoning: "max", effortKnee: { level: "low", evidence: "recorded", source: "s",
      points: [{ level: "low", usdPerTask: NaN }] } }, "builder");
    expect(nanUsd.knee?.usdPerTaskAtKnee).toBeUndefined();
    // valid decision byte-identical shape
    expect(effortFor(g, "builder").label).toBe(`medium (volume; profile ${g.reasoning})`);
  });

  test("provider effort params: junk level is medium not off, junk kind bounded", () => {
    expect(providerEffortParams(null as any, "anthropic").label).toContain("8192");
    expect(providerEffortParams({ level: huge } as any, "anthropic").supported).toBe(true);
    const unknown = providerEffortParams({ level: "low" } as any, huge);
    expect(unknown.supported).toBe(false);
    expect(unknown.label.length).toBeLessThan(700);
    expect(unknown.label).toContain("truncated");
    expect(providerKindForProfile(null as any)).toBe("openai-compat");
    expect(providerEffortParams({ level: "none" } as any, "anthropic").label).toContain("off");
  });

  test("repair budget exhausts under junk caps; totals and state sanitised", () => {
    const st = newRepairRunState({ attempts: NaN, failures: -5 } as any);
    expect(st.totals).toEqual({ attempts: 0, failures: 0 });
    const p = { ...g, toolCall: { ...g.toolCall, maxRepairAttempts: NaN } };
    let r: any;
    for (let i = 0; i < 5; i++) r = repairForRun("{bad json", p, st);
    expect(r.budgetExhausted).toBe(true);
    expect(st.totals!.attempts).toBe(5);
    expect(Number.isFinite(st.totals!.failures)).toBe(true);
    expect(attemptedToolCall(null as any)).toBe(false);
    expect(repairForRun("hello", null as any, null as any).attempted).toBe(false);
    const exhausted = repairForRun("{bad", { ...g, id: huge }, { attempts: 99 } as any);
    expect(exhausted.error!.length).toBeLessThan(700);
    expect(exhausted.error).toContain("truncated");
  });

  test("edit guard, hints, retry and review bound junk without echoing it whole", () => {
    expect(editFormatError(null as any, "EDIT", null as any)).toContain("generic");
    expect(editFormatError({ ...g, id: huge }, "EDIT", "x")!.length).toBeLessThan(700);
    expect(applyProfileEdit(null as any, null as any, null as any).ok).toBe(false);
    const hints = harnessHintLines({ ...g, toolCall: { ...g.toolCall, maxRepairAttempts: NaN, repair: huge } }, null as any);
    expect(hints.join(" ").length).toBeLessThan(900);
    expect(hints.join(" ")).not.toContain("NaN");
    expect(transientRetriesFor({ ...g, retry: { ...g.retry, maxAttempts: 1e15 } })).toBe(9);
    expect(transientRetriesFor(null as any)).toBe(2);
    expect(completionRepairBound({ ...g, retry: { ...g.retry, maxAttempts: NaN } })).toBe(2);
    expect(selfReviewDue(g, null as any)).toBe(false);
    expect(selfReviewDue({ ...g, retry: { ...g.retry, selfReview: huge } }, { mutations: 1, toolErrors: 1, reviewsDone: 0 })).toBe(false);
  });

  test("role fit and candidate lists bound junk and huge inputs", () => {
    expect(Number.isFinite(scoreProfileForRole(null as any, "builder"))).toBe(true);
    expect(scoreProfileForRole({ ...g, roles: { ...g.roles, builder: NaN }, costTier: huge }, "builder")).toBe(-2);
    expect(pickProfileForRole("builder", []).id).toBe("generic");
    expect(pickProfileForRole("builder", [null, {}] as any).id).toBeDefined();
    expect(orderModelsByRoleFit(null as any, "builder")).toEqual([]);
    expect(orderModelsByRoleFit([null, 42, "gpt-5"] as any, "builder")).toEqual(["gpt-5"]);
    expect(orderModelsByRoleFit(Array(20_000).fill("gpt-5"), "builder").length).toBe(WIRING_MODELS_MAX);
    expect(pickModelByRoleFit(null as any, "builder")).toBeNull();
  });

  test("forced resolution names unknown ids bounded, junk registries safe", () => {
    let msg = "";
    try { resolveForcedHarness(huge); } catch (e: any) { msg = e.message; }
    expect(msg).toContain("unknown harness profile");
    expect(msg.length).toBeLessThan(700);
    expect(msg).toContain("truncated");
    expect(resolveForcedHarness("generic", [null, {}] as any).profile.id).toBe("generic");
    expect(() => resolveForcedHarness("no-such-profile")).toThrow(/unknown harness profile 'no-such-profile'/);
  });
});
