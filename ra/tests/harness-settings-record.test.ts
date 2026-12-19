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
  settingsInputsFromRaConfig,
} from "../src/harness/resolved-config.ts";
import { benchSettingsInputs, recordedLane, runBench } from "../src/bench/run.ts";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
      sentOutputTokens: null,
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
      outputSource: "given", givenOutputTokens: 32_768, sentOutputTokens: 32_768,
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

describe("caller wiring (P11.4 residual)", () => {
  test("settingsInputsFromRaConfig: defaults in force stamp, explicit values win", () => {
    expect(settingsInputsFromRaConfig({})).toEqual({
      permissions: { approval: "ask", sandbox: "workspace-write", network: "deny" },
    });
    expect(settingsInputsFromRaConfig(null)).toEqual(settingsInputsFromRaConfig({}));
    const explicit = settingsInputsFromRaConfig({
      permission: { mode: "auto" },
      sandbox: { mode: "read-only", network: "allow" },
      budget: { session_usd: 12.5 },
      agent_limits: { timeout_ms: 300_000 },
    });
    expect(explicit).toEqual({
      permissions: { approval: "auto", sandbox: "read-only", network: "allow" },
      costCapUsd: 12.5,
      runTimeoutMs: 300_000,
    });
    // Sandbox off allows network by runtime rule; airgap outranks all.
    expect(settingsInputsFromRaConfig({ sandbox: { mode: "off" } }).permissions?.network).toBe("allow");
    expect(settingsInputsFromRaConfig({ airgap: true, sandbox: { network: "allow" } }).permissions?.network).toBe("airgap");
    // RA_SANDBOX env outranks config (sandbox.ts order).
    expect(settingsInputsFromRaConfig({ sandbox: { mode: "off" } }, { RA_SANDBOX: "read-only" }).permissions?.sandbox).toBe("read-only");
  });

  test("settingsInputsFromRaConfig: hostile present-invalid values never stamp", () => {
    const hostile = settingsInputsFromRaConfig({
      permission: { mode: "api_key=supersecretvalue123" },
      sandbox: { mode: "https://evil.example:9999", network: "sometimes" },
      budget: { session_usd: Number.NaN },
      agent_limits: { timeout_ms: -5 },
    } as never);
    // Approval coerces to ask in the broker — that is the mode in force.
    expect(hostile.permissions?.approval).toBe("ask");
    // Invalid sandbox/network stay unknown, never the default.
    expect(hostile.permissions?.sandbox).toBeUndefined();
    expect(hostile.permissions?.network).toBeUndefined();
    expect(hostile.costCapUsd).toBeUndefined();
    expect(hostile.runTimeoutMs).toBeUndefined();
    expect(JSON.stringify(hostile)).not.toContain("supersecretvalue123");
    expect(JSON.stringify(hostile)).not.toContain("evil.example");
    const c = buildResolvedConfig({ servedModel: MODEL, profile: genericProfile(), ...hostile });
    expect(c.settings.permissions).toEqual({ approval: "ask", sandbox: "unknown", network: "unknown" });
    expect(c.settings.loopBounds.capsSource).toBe("not-recorded");
    // Invalid env override also stays unknown.
    expect(settingsInputsFromRaConfig({}, { RA_SANDBOX: "banana" }).permissions?.sandbox).toBeUndefined();
  });

  test("token cap knowing caller: intelligence.budgets.session_tokens stamps, hostile never", () => {
    const capped = settingsInputsFromRaConfig({
      intelligence: { budgets: { session_tokens: 2_000_000, task_tokens: 50_000 } },
    } as never);
    expect(capped.tokenCapTokens).toBe(2_000_000);
    const cfg = buildResolvedConfig({ servedModel: MODEL, profile: genericProfile(), ...capped });
    expect(cfg.settings.loopBounds.tokenCapTokens).toBe(2_000_000);
    expect(cfg.settings.loopBounds.capsSource).toBe("given");
    // Absent / zero / hostile shapes stamp nothing (invalid budgets
    // are refused at run entry, never the cap in force).
    for (const bad of [
      {}, { intelligence: null }, { intelligence: "x" },
      { intelligence: { budgets: null } }, { intelligence: { budgets: [1] } },
      { intelligence: { budgets: { session_tokens: 0 } } },
      { intelligence: { budgets: { session_tokens: -5 } } },
      { intelligence: { budgets: { session_tokens: Number.NaN } } },
      { intelligence: { budgets: { session_tokens: "2000000" } } },
      { intelligence: { budgets: { session_tokens: Number.POSITIVE_INFINITY } } },
    ]) {
      expect(settingsInputsFromRaConfig(bad as never).tokenCapTokens).toBeUndefined();
    }
    // Bench: live lane forwards the cap, recorded lane never stamps it.
    const live = benchSettingsInputs(
      { model: MODEL },
      { config: { intelligence: { budgets: { session_tokens: 750_000 } } } as never, env: {} },
    );
    expect(live.tokenCapTokens).toBe(750_000);
    expect(benchSettingsInputs({ model: MODEL, budgetUsd: 2.5 }).tokenCapTokens).toBeUndefined();
  });

  test("benchSettingsInputs: recorded/custom lane knows budget + scaffold only", () => {
    const recorded = benchSettingsInputs({ model: MODEL, budgetUsd: 2.5 });
    expect(recorded.costCapUsd).toBe(2.5);
    expect(recorded.permissions).toBeUndefined();
    expect(recorded.chatTimeoutMs).toBeUndefined();
    expect(recorded.runTimeoutMs).toBeUndefined();
    expect(recorded.compactionSummaryModel).toBeUndefined();
    expect(recorded.disabledFeatures).toEqual(["mcp", "web-fetch", "web-search"]);
    expect(benchSettingsInputs({ model: MODEL }).costCapUsd).toBeUndefined();
  });

  test("benchSettingsInputs: default live lane stamps config permissions, floors, summary model", () => {
    const live = benchSettingsInputs(
      { model: MODEL },
      { config: { permission: { mode: "auto" }, budget: { session_usd: 9 } } as never, env: {} },
    );
    expect(live.permissions).toEqual({ approval: "auto", sandbox: "workspace-write", network: "deny" });
    expect(live.costCapUsd).toBe(9);
    expect(live.runTimeoutMs).toBe(900_000); // floor over absent config timeout
    expect(live.chatTimeoutMs).toBe(600_000);
    expect(live.compactionSummaryModel).toBe(MODEL);
    // Config timeout above the floor wins; env chat override wins;
    // garbage chat env sends no timeout, so none stamps.
    const raised = benchSettingsInputs(
      { model: MODEL, budgetUsd: 3 },
      { config: { agent_limits: { timeout_ms: 1_800_000 }, budget: { session_usd: 9 } } as never, env: { RA_CHAT_TIMEOUT_MS: "120000" } },
    );
    expect(raised.runTimeoutMs).toBe(1_800_000);
    expect(raised.chatTimeoutMs).toBe(120_000);
    expect(raised.costCapUsd).toBe(3); // bench gate outranks session cap
    const garbage = benchSettingsInputs({ model: MODEL }, { config: {} as never, env: { RA_CHAT_TIMEOUT_MS: "soon" } });
    expect(garbage.chatTimeoutMs).toBeUndefined();
    // Hostile budget never stamps a plausible cap.
    const c = buildResolvedConfig({
      servedModel: MODEL, profile: genericProfile(), maxSteps: 24,
      ...benchSettingsInputs({ model: MODEL, budgetUsd: -1 }),
    });
    expect(c.settings.loopBounds).toEqual({
      maxStepsSource: "given", tokenCapTokens: null, costCapUsd: null, capsSource: "not-recorded",
    });
  });

  test("recorded bench run stamps given cost cap, unknown permissions", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-p114-bench-"));
    try {
      const { summary } = await runBench({
        suite: "tb",
        model: "recorded/qwen3-coder-30b",
        profileIds: ["generic"],
        runs: 1,
        taskIds: ["tb-dedupe"],
        lane: recordedLane(),
        budgetUsd: 2.5,
        cwd,
        tasksRoot: join(import.meta.dir, "..", "..", "benchmarks", "tasks"),
        statusPath: join(cwd, "eval-status.json"),
        now: () => new Date("2026-12-17T12:00:00Z"),
      });
      const cfg = summary.resolvedConfigs!.generic!;
      expect(cfg.settings.loopBounds.costCapUsd).toBe(2.5);
      expect(cfg.settings.loopBounds.capsSource).toBe("given");
      expect(cfg.settings.loopBounds.maxStepsSource).toBe("given");
      // Recorded replay runs under no permissions/timeouts: unknown.
      expect(cfg.settings.permissions).toEqual({ approval: "unknown", sandbox: "unknown", network: "unknown" });
      expect(cfg.limits.chatTimeoutMs).toBeNull();
      expect(cfg.limits.runTimeoutMs).toBeNull();
      expect(cfg.settings.disabledFeatures).toContain("web-search");
      expect(cfg.settings.disabledFeatures).toContain("mcp");
      expect(cfg.settings.disabledFeatures).toContain("delegation");
      expect(cfg.settings.contextLimits.windowSource).toBe("profile-assumed");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 60_000);

  test("temperature ablation still moves exactly one field with settings inputs present", () => {
    const inputs = {
      toolVerbs: ["read"],
      ...settingsInputsFromRaConfig({ permission: { mode: "auto" }, budget: { session_usd: 5 } }),
      givenContextTokens: 131_072,
    };
    const base = buildResolvedConfig({ servedModel: MODEL, profile: genericProfile(), ...inputs });
    const hotter: HarnessProfile = { ...genericProfile(), temperature: genericProfile().temperature + 0.3 };
    const variant = buildResolvedConfig({ servedModel: MODEL, profile: hotter, ...inputs });
    expect(behaviourChanges(diffResolvedConfigs(base, variant))).toEqual([
      { field: "sampling.temperature", from: genericProfile().temperature, to: genericProfile().temperature + 0.3 },
    ]);
  });

  test("CLI config: --context-window stamps given; local permissions recorded", () => {
    const CLI = join(import.meta.dir, "..", "src", "cli.ts");
    const run = (...argv: string[]) => {
      const r = spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf-8", timeout: 60_000 });
      return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
    };
    const json = run("harness", "config", "qwen4-35b-a3b", "--context-window", "131072", "--json");
    expect(json.code).toBe(0);
    const cfg = JSON.parse(json.out).config;
    expect(cfg.settings.contextLimits).toEqual({
      windowSource: "given", givenWindowTokens: 131_072,
      outputSource: "not-sent-provider-default", givenOutputTokens: null, sentOutputTokens: null,
    });
    expect(["ask", "auto", "read-only", "plan"]).toContain(cfg.settings.permissions.approval);
    expect(cfg.settings.permissions.sandbox).not.toBe("unknown");
    const bad = run("harness", "config", "qwen4-35b-a3b", "--context-window", "lots");
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("--context-window needs a token count");
  }, 60_000);
});
