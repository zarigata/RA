// tests/harness-settings-record.test.ts — P11.4 settings-record
// parity (director order 2026-12-16; HF Harness Leaderboard
// docs/harness-settings.md shape). Pins: context/output
// given-vs-assumed labelling, compaction policy kind, sampling
// beyond temperature, disabled features derived only from known
// facts, permissions unknown-never-invented, loop caps, hostile
// inputs (NaN/negative/huge/secret-shaped) never stamp plausible
// values, and one-variable ablation still pins (settings fields
// declared in the review-loop/delegation variables; temperature
// ablation still moves exactly one behaviour field).

import { describe, expect, test } from "bun:test";
import { genericProfile, type HarnessProfile } from "../src/harness/matrix.ts";
import {
  behaviourChanges,
  buildResolvedConfig,
  diffResolvedConfigs,
  formatResolvedConfig,
} from "../src/harness/resolved-config.ts";
import { armRunConfig, parseAblationValue, planAblation } from "../src/harness/ablation.ts";

const MODEL = "gateway/qwen4-35b-a3b";

describe("settings record (P11.4)", () => {
  test("defaults: assumed window, provider-default output, unknowns stay unknown", () => {
    const c = buildResolvedConfig({ servedModel: MODEL, profile: genericProfile() });
    expect(c.settings.contextLimits).toEqual({
      windowSource: "profile-assumed",
      givenWindowTokens: null,
      outputSource: "not-sent-provider-default",
      givenOutputTokens: null,
    });
    expect(c.settings.compactionPolicy.kind).toBe("auto-threshold");
    expect(c.settings.compactionPolicy.trigger).toBe("fraction-of-context-budget");
    expect(c.settings.compactionPolicy.summaryModel).toBeNull();
    expect(c.settings.samplingExtra).toEqual({ topP: null, topK: null, seed: null });
    expect(c.settings.permissions).toEqual({ approval: "unknown", sandbox: "unknown", network: "unknown" });
    expect(c.settings.loopBounds).toEqual({
      maxStepsSource: "not-recorded",
      tokenCapTokens: null,
      costCapUsd: null,
      capsSource: "not-recorded",
    });
    // Unknown verb list derives no delegation claim.
    expect(c.settings.disabledFeatures).not.toContain("delegation");
    expect(formatResolvedConfig(c)).toContain("window profile-assumed");
    expect(formatResolvedConfig(c)).toContain("caps not-recorded");
  });

  test("given limits are labelled given (explicit, probed, or sent cap)", () => {
    const explicit = buildResolvedConfig({
      servedModel: MODEL, profile: genericProfile(),
      givenContextTokens: 131_072, givenOutputTokens: 32_768,
    });
    expect(explicit.settings.contextLimits).toEqual({
      windowSource: "given", givenWindowTokens: 131_072,
      outputSource: "given", givenOutputTokens: 32_768,
    });
    const probed = buildResolvedConfig({
      servedModel: MODEL, profile: genericProfile(),
      usableWindowTokens: 98_000, maxOutputTokens: 8_192,
    });
    expect(probed.settings.contextLimits.windowSource).toBe("given");
    expect(probed.settings.contextLimits.givenWindowTokens).toBe(98_000);
    expect(probed.settings.contextLimits.outputSource).toBe("given");
    expect(probed.settings.contextLimits.givenOutputTokens).toBe(8_192);
  });

  test("sampling extra, permissions, caps, summary model record when supplied", () => {
    const c = buildResolvedConfig({
      servedModel: MODEL, profile: genericProfile(),
      topP: 0.8, topK: 30, seed: 42,
      compactionSummaryModel: "local/small-model",
      permissions: { approval: "ask-on-write", sandbox: "workspace-write", network: "off" },
      maxSteps: 24, tokenCapTokens: 2_000_000, costCapUsd: 1.5,
    });
    expect(c.settings.samplingExtra).toEqual({ topP: 0.8, topK: 30, seed: 42 });
    expect(c.settings.compactionPolicy.summaryModel).toBe("local/small-model");
    expect(c.settings.permissions).toEqual({ approval: "ask-on-write", sandbox: "workspace-write", network: "off" });
    expect(c.settings.loopBounds).toEqual({
      maxStepsSource: "given", tokenCapTokens: 2_000_000, costCapUsd: 1.5, capsSource: "given",
    });
  });

  test("disabled features derive only from known facts, caller list merged+deduped", () => {
    const noTask = buildResolvedConfig({
      servedModel: MODEL, profile: genericProfile(),
      toolVerbs: ["read", "bash"], disabledFeatures: ["web-search", "web-search"],
    });
    expect(noTask.settings.disabledFeatures).toEqual(["delegation", "web-search"]);
    const withTask = buildResolvedConfig({
      servedModel: MODEL, profile: genericProfile(), toolVerbs: ["read", "task"],
    });
    expect(withTask.settings.disabledFeatures).not.toContain("delegation");
    const noReview: HarnessProfile = {
      ...genericProfile(),
      retry: { ...genericProfile().retry, selfReview: "none" },
    };
    const c = buildResolvedConfig({ servedModel: MODEL, profile: noReview, toolVerbs: ["task"] });
    expect(c.settings.disabledFeatures).toContain("self-review");
  });

  test("hostile numerics become null, never plausible stamps", () => {
    const c = buildResolvedConfig({
      servedModel: MODEL, profile: genericProfile(),
      givenContextTokens: Number.NaN,
      givenOutputTokens: -5,
      usableWindowTokens: Number.POSITIVE_INFINITY,
      topP: 7, topK: 0, seed: 1.5,
      tokenCapTokens: -1, costCapUsd: Number.NaN,
    });
    expect(c.settings.contextLimits.windowSource).toBe("profile-assumed");
    expect(c.settings.contextLimits.givenWindowTokens).toBeNull();
    expect(c.settings.contextLimits.givenOutputTokens).toBeNull();
    expect(c.settings.samplingExtra).toEqual({ topP: null, topK: null, seed: null });
    expect(c.settings.loopBounds.capsSource).toBe("not-recorded");
    expect(JSON.stringify(c.settings)).not.toContain("NaN");
    expect(JSON.stringify(c.settings)).not.toContain("Infinity");
  });

  test("secret-shaped permission/feature/summary strings are scrubbed", () => {
    const c = buildResolvedConfig({
      servedModel: MODEL, profile: genericProfile(),
      compactionSummaryModel: "https://secret-gateway.internal.example:8443/v1",
      permissions: { approval: "api_key=supersecretvalue123", sandbox: "10.13.37.99:11434" },
      disabledFeatures: ["https://evil.example:9999/x"],
    });
    const json = JSON.stringify(c);
    for (const leak of ["secret-gateway", "supersecretvalue123", "10.13.37.99", "evil.example"]) {
      expect(json).not.toContain(leak);
    }
    expect(formatResolvedConfig(c)).not.toContain("supersecretvalue123");
  });

  test("huge caller lists are capped, snapshot stays small", () => {
    const c = buildResolvedConfig({
      servedModel: MODEL, profile: genericProfile(),
      disabledFeatures: Array.from({ length: 5_000 }, (_, i) => `feature-${i}`),
    });
    expect(c.settings.disabledFeatures.length).toBeLessThanOrEqual(32);
    expect(JSON.stringify(c).length).toBeLessThan(6_000);
  });

  test("temperature ablation still moves exactly one behaviour field", () => {
    const base = buildResolvedConfig({ servedModel: MODEL, profile: genericProfile(), toolVerbs: ["read"] });
    const hotter: HarnessProfile = { ...genericProfile(), temperature: genericProfile().temperature + 0.3 };
    const variant = buildResolvedConfig({ servedModel: MODEL, profile: hotter, toolVerbs: ["read"] });
    expect(behaviourChanges(diffResolvedConfigs(base, variant))).toEqual([
      { field: "sampling.temperature", from: genericProfile().temperature, to: genericProfile().temperature + 0.3 },
    ]);
  });

  test("review-loop and delegation ablations pin with settings field declared", () => {
    const generic = armRunConfig("generic");
    const review = planAblation(generic, "review-loop", "none");
    expect(review.ok).toBe(true);
    if (review.ok) {
      expect(review.changedFields).toContain("settings.disabledFeatures");
      expect(review.variantConfig.settings.disabledFeatures).toContain("self-review");
    }
    const delegation = planAblation(generic, "delegation", true);
    expect(delegation.ok).toBe(true);
    if (delegation.ok) {
      expect(delegation.changedFields).toContain("tools.verbs");
      expect(delegation.variantConfig.settings.disabledFeatures).not.toContain("delegation");
    }
  });

  test("P11.3 compaction + tool-set variables plan and refuse honestly", () => {
    const generic = armRunConfig("generic");
    const compaction = planAblation(generic, "compaction", 0.8);
    expect(compaction.ok).toBe(true);
    if (compaction.ok) expect(compaction.changedFields).toEqual(["context.compaction.thresholdFrac"]);
    expect(planAblation(generic, "compaction", 0).ok).toBe(false);
    expect(planAblation(generic, "compaction", Number.NaN).ok).toBe(false);
    expect(planAblation(generic, "compaction", "0.8").ok).toBe(false);
    expect(parseAblationValue("compaction", "0.8")).toBe(0.8);
    expect(parseAblationValue("compaction", "soon")).toBeNull();

    const toolSet = planAblation(generic, "tool-set", "minimal");
    expect(toolSet.ok).toBe(true);
    if (toolSet.ok) {
      expect(toolSet.changedFields).toContain("tools.verbs");
      expect(toolSet.variant.tools).toEqual(["read", "grep", "edit", "bash", "test", "done"]);
    }
    expect(planAblation(generic, "tool-set", "everything").ok).toBe(false);
    expect(planAblation(generic, "tool-set", "generic").ok).toBe(false); // no-op
    expect(planAblation(armRunConfig("minimal"), "tool-set", "generic").ok).toBe(false);
    expect(planAblation(armRunConfig("bare"), "tool-set", "generic").ok).toBe(false);
  });

  test("given-vs-assumed diff is visible from snapshots, not assumed", () => {
    const assumed = buildResolvedConfig({ servedModel: MODEL, profile: genericProfile() });
    const given = buildResolvedConfig({
      servedModel: MODEL, profile: genericProfile(), givenContextTokens: 131_072,
    });
    const fields = behaviourChanges(diffResolvedConfigs(assumed, given)).map((c) => c.field);
    expect(fields).toContain("settings.contextLimits.windowSource");
    expect(fields).toContain("settings.contextLimits.givenWindowTokens");
  });
});
