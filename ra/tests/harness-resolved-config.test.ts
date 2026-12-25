// tests/harness-resolved-config.test.ts — P10.3 resolved-config
// instrumentation + stage timings (director order 2026-12-16;
// docs/muse/HARNESS-REGRESSION-P0.md item 2). Pins: fully resolved
// generic/profile configs at the same served model, secrets and
// endpoints redacted (planted strings never appear), unknown facts
// absent/null never invented, fingerprint stability, diff correctness
// incl. one-variable ablation, stage timings measured-only (absent
// stage ≠ 0), hostile inputs (huge/empty config text, broken clocks,
// garbage timings read back from disk).

import { describe, expect, test } from "bun:test";
import { genericProfile, resolveHarness, type HarnessProfile } from "../src/harness/matrix.ts";
import { profileFingerprint, selectHarness } from "../src/harness/selector.ts";
import {
  behaviourChanges,
  buildFinalTestResult,
  defaultCompletionCriteria,
  RESOLVED_CAP_TOKENS_MAX,
  RESOLVED_STAGE_MS_MAX,
  RESOLVED_TIMEOUT_MS_MAX,
  RESOLVED_TOKENS_MAX,
  settingsInputsFromRaConfig,
  buildResolvedConfig,
  buildUsageProvenance,
  diffResolvedConfigs,
  formatConfigDiff,
  formatResolvedConfig,
  formatStageTimings,
  medianStageTimings,
  sanitizeStageTimings,
  scrubConfigString,
  StageTimer,
} from "../src/harness/resolved-config.ts";
import { buildToolHint } from "../src/agent.ts";
import { BENCH_TOOLS } from "../src/bench/run.ts";

const MODEL = "gateway/qwen4-35b-a3b";
const candidate = resolveHarness("qwen4-35b-a3b");

function configFor(profile: HarnessProfile, patch: Parameters<typeof buildResolvedConfig>[0] extends never ? never : object = {}) {
  return buildResolvedConfig({
    servedModel: MODEL,
    profile,
    systemPromptText: buildToolHint([...BENCH_TOOLS], [], profile),
    systemPromptSource: "tool-hint",
    toolVerbs: [...BENCH_TOOLS],
    maxSteps: 24,
    routing: { pinned: true, fallbackAllowed: false, capabilityRouter: false, endpointClass: "cloud" },
    ...patch,
  });
}

describe("resolved config snapshot", () => {
  test("generic and profile resolve at the same served model with trace-derived fields", () => {
    const g = configFor(genericProfile());
    const p = configFor(candidate);
    expect(g.servedModel).toBe(MODEL);
    expect(p.servedModel).toBe(MODEL);
    expect(g.profileId).toBe("generic");
    expect(p.profileId).toBe(candidate.id);
    // System-prompt section measured from the real hint text, hashed not stored.
    expect(g.systemPrompt.source).toBe("tool-hint");
    expect(g.systemPrompt.chars).toBe(buildToolHint([...BENCH_TOOLS], [], genericProfile()).length);
    expect(g.systemPrompt.estTokens).toBe(Math.ceil(g.systemPrompt.chars! / 4));
    expect(g.systemPrompt.sha256).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(g)).not.toContain("You may call tools");
    // Context allocation + dialect + effort + sampling + review/retry all resolved.
    expect(p.context.budgetTokens).toBe(candidate.contextBudget);
    expect(p.context.outputReserveTokens).toBeGreaterThan(0);
    expect(p.tools.editFormat).toBe(candidate.editFormat);
    expect(p.tools.toolCallFormat).toBe(candidate.toolCall.format);
    expect(p.reasoning.profileLevel).toBe(candidate.reasoning);
    expect(p.reasoning.applied.length).toBeGreaterThan(0);
    expect(p.sampling.temperature).toBe(candidate.temperature);
    expect(p.sampling.source).toBe("profile");
    expect(p.reviewRetry.maxAttempts).toBe(candidate.retry.maxAttempts);
    expect(p.reviewRetry.transientRetries).toBe(Math.max(0, candidate.retry.maxAttempts - 1));
    expect(p.limits.maxSteps).toBe(24);
    expect(p.routing.pinned).toBe(true);
    expect(p.completion.criteria.length).toBeGreaterThan(0);
  });

  test("unknown facts stay null/absent, never invented", () => {
    const c = buildResolvedConfig({ servedModel: MODEL, profile: genericProfile() });
    expect(c.systemPrompt).toEqual({ source: "absent", chars: null, estTokens: null, sha256: null });
    expect(c.context.effectiveWindowTokens).toBeNull();
    expect(c.context.servedContextTokens).toBeNull();
    expect(c.context.servedContextSource).toBeNull();
    expect(c.context.localFloorVerdict).toBeNull();
    expect(c.limits).toEqual({ maxSteps: null, maxOutputTokens: null, chatTimeoutMs: null, runTimeoutMs: null, taskTimeoutMs: null });
    expect(c.tools.verbs).toEqual([]);
    expect(c.routing.endpointClass).toBe("unknown");
    expect(formatResolvedConfig(c)).toContain("system prompt: not measured");
  });

  test("served context + local floor verdict stamp when read at bind", () => {
    const c = buildResolvedConfig({
      servedModel: MODEL, profile: genericProfile(),
      servedContextTokens: 65536, servedContextSource: "ollama-parameters", localFloorVerdict: "bind",
    });
    expect(c.context.servedContextTokens).toBe(65536);
    expect(c.context.servedContextSource).toBe("ollama-parameters");
    expect(c.context.localFloorVerdict).toBe("bind");
    expect(formatResolvedConfig(c)).toContain("served 65536 (ollama-parameters) · local floor bind");
    // Hostile served values never stamp as a window.
    const hostile = buildResolvedConfig({
      servedModel: MODEL, profile: genericProfile(), servedContextTokens: -4096,
    });
    expect(hostile.context.servedContextTokens).toBeNull();
  });

  test("fingerprint is the selector fingerprint and stable across builds", () => {
    const a = configFor(candidate);
    const b = configFor(candidate);
    expect(a.fingerprint).toBe(profileFingerprint(candidate));
    expect(a).toEqual(b);
    expect(diffResolvedConfigs(a, b)).toEqual([]);
    expect(formatConfigDiff(a, b)).toContain("no differences");
  });

  test("selection record rides along; candidate fingerprint shown when generic wins", () => {
    const selection = selectHarness(candidate, { evidence: [] });
    expect(selection.selected).toBe("generic");
    const c = buildResolvedConfig({ servedModel: MODEL, profile: selection.profile, selection });
    expect(c.profileId).toBe("generic");
    expect(c.candidateId).toBe(candidate.id);
    expect(c.candidateFingerprint).toBe(profileFingerprint(candidate));
    expect(c.selectionReason).toContain("generic default");
  });

  test("effort ceiling clamp is named in the snapshot, never silent", () => {
    const c = buildResolvedConfig({ servedModel: MODEL, profile: candidate, role: "planner", effortCeiling: "low" });
    expect(c.reasoning.effortLevel).toBe("low");
    expect(c.reasoning.clampedByCeiling).toBe(true);
    expect(c.reasoning.effortLabel).toContain("clamped");
  });

  test("empty and huge prompt text are measured, not stored", () => {
    const empty = buildResolvedConfig({ servedModel: MODEL, profile: genericProfile(), systemPromptText: "" });
    expect(empty.systemPrompt.chars).toBe(0);
    expect(empty.systemPrompt.estTokens).toBe(0);
    const huge = buildResolvedConfig({ servedModel: MODEL, profile: genericProfile(), systemPromptText: "x".repeat(4_000_000) });
    expect(huge.systemPrompt.chars).toBe(4_000_000);
    expect(JSON.stringify(huge).length).toBeLessThan(4_000);
  });
});

describe("redaction (planted secrets/endpoints never appear)", () => {
  const PLANTED = [
    "sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "sk-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "ghp_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "https://secret-gateway.internal.example:8443/v1/chat?key=abc123",
    "10.13.37.99:11434",
    "myhost.lan:8080",
    "api_key=supersecretvalue123",
    "Bearer abcdefghijklmnopqrstuvwxyz0123456789",
    "password: hunter2hunter2",
  ];

  test("scrubConfigString removes every planted shape", () => {
    for (const planted of PLANTED) {
      const scrubbed = scrubConfigString(`prefix ${planted} suffix`);
      expect(scrubbed).not.toContain("secret-gateway");
      expect(scrubbed).not.toContain("10.13.37.99");
      expect(scrubbed).not.toContain("myhost.lan");
      expect(scrubbed).not.toContain("supersecretvalue123");
      expect(scrubbed).not.toContain("hunter2hunter2");
      expect(scrubbed).not.toContain("AAAAAAAAAAAAAAAA");
      expect(scrubbed).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
    }
  });

  test("hostile served-model / reason / criteria fields cannot smuggle secrets into a snapshot", () => {
    const selection = selectHarness(candidate, { evidence: [], experimental: true });
    const c = buildResolvedConfig({
      servedModel: "https://secret-gateway.internal.example:8443/v1",
      profile: candidate,
      selection: { ...selection, reason: `forced via api_key=supersecretvalue123 at 10.13.37.99:11434` },
      completionCriteria: ["pass sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA check"],
      toolVerbs: ["read", "https://evil.example:9999/x"],
    });
    const json = JSON.stringify(c);
    for (const leak of ["secret-gateway", "supersecretvalue123", "10.13.37.99", "AAAAAAAAAAAAAAAA", "evil.example"]) {
      expect(json).not.toContain(leak);
    }
    expect(formatResolvedConfig(c)).not.toContain("secret-gateway");
  });

  test("ordinary model ids and prose pass through untouched", () => {
    expect(scrubConfigString("ollama-lan/qwen3.8:latest")).toBe("ollama-lan/qwen3.8:latest");
    expect(scrubConfigString("generic default: no evidence")).toBe("generic default: no evidence");
  });
});

describe("config diff", () => {
  test("generic → profile diff names the behaviour fields that actually differ", () => {
    const changes = diffResolvedConfigs(configFor(genericProfile()), configFor(candidate));
    const fields = changes.map((c) => c.field);
    expect(fields).toContain("profileId");
    expect(fields).toContain("fingerprint");
    // At least one real behaviour difference must be visible from the
    // trace (context/tools/reasoning/sampling/review), not assumed.
    expect(behaviourChanges(changes).length).toBeGreaterThan(0);
    const text = formatConfigDiff(configFor(genericProfile()), configFor(candidate));
    expect(text).toContain("config diff: generic →");
  });

  test("one-variable ablation shows exactly one behaviour change", () => {
    const base = configFor(candidate);
    const ablated: HarnessProfile = { ...candidate, temperature: candidate.temperature + 0.3 };
    const changes = diffResolvedConfigs(base, configFor(ablated));
    const behaviour = behaviourChanges(changes);
    expect(behaviour).toEqual([
      { field: "sampling.temperature", from: candidate.temperature, to: candidate.temperature + 0.3 },
    ]);
    // The fingerprint still moves (identity), so evidence cannot be
    // silently reused across the ablation.
    expect(changes.map((c) => c.field)).toContain("fingerprint");
  });

  test("diff is antisymmetric in from/to", () => {
    const a = configFor(genericProfile());
    const b = configFor(candidate);
    const ab = diffResolvedConfigs(a, b);
    const ba = diffResolvedConfigs(b, a);
    expect(ba.length).toBe(ab.length);
    for (const c of ab) {
      const mirror = ba.find((x) => x.field === c.field)!;
      expect(mirror.from).toEqual(c.to);
      expect(mirror.to).toEqual(c.from);
    }
  });
});

describe("stage timings (measured only)", () => {
  test("absent stage is absent, not zero; spans sum with call counts", () => {
    let t = 1_000;
    const timer = new StageTimer(() => t);
    expect(timer.snapshot()).toEqual({});
    expect(timer.measured).toBe(false);
    const done = timer.start("generation");
    t += 250;
    done();
    done(); // double-close is a no-op
    timer.add("generation", 50);
    timer.add("tool", 30);
    const snap = timer.snapshot();
    expect(snap).toEqual({ generation: { ms: 300, calls: 2 }, tool: { ms: 30, calls: 1 } });
    expect(snap.ttft).toBeUndefined();
    expect(snap.queue).toBeUndefined();
    expect(formatStageTimings(snap)).toBe("generation 300ms×2 · tool 30ms×1");
    expect(formatStageTimings({})).toBe("no stages measured");
  });

  test("time/timeSync record even when the span throws", async () => {
    let t = 0;
    const timer = new StageTimer(() => t);
    await expect(timer.time("verification", async () => { t += 40; throw new Error("boom"); })).rejects.toThrow("boom");
    expect(() => timer.timeSync("tool", () => { t += 5; throw new Error("x"); })).toThrow("x");
    expect(timer.snapshot()).toEqual({ tool: { ms: 5, calls: 1 }, verification: { ms: 40, calls: 1 } });
  });

  test("broken clocks and hostile spans never mint negative/NaN stages", () => {
    let t = 500;
    const timer = new StageTimer(() => t);
    const done = timer.start("queue");
    t = 100; // clock went backwards
    done();
    timer.add("retry", Number.NaN);
    timer.add("retry", -50);
    timer.add("retry", Number.POSITIVE_INFINITY);
    expect(timer.snapshot()).toEqual({});
  });

  test("sanitizeStageTimings drops garbage read back from disk", () => {
    expect(sanitizeStageTimings(null)).toEqual({});
    expect(sanitizeStageTimings("nope")).toEqual({});
    expect(sanitizeStageTimings({
      generation: { ms: 120.6, calls: 3 },
      tool: { ms: -5, calls: 1 },
      ttft: { ms: 10, calls: 0 },
      retry: { ms: "50", calls: 1 },
      bogus: { ms: 1, calls: 1 },
      queue: null,
    })).toEqual({ generation: { ms: 121, calls: 3 } });
  });

  test("medianStageTimings only over rows that measured the stage", () => {
    const rows = [
      { stageTimings: { generation: { ms: 100, calls: 1 }, tool: { ms: 10, calls: 2 } } },
      { stageTimings: { generation: { ms: 300, calls: 1 } } },
      {},
      { stageTimings: { generation: { ms: 200, calls: 1 }, tool: { ms: 30, calls: 1 } } },
    ];
    expect(medianStageTimings(rows)).toEqual({ generation: 200, tool: 20 });
    expect(medianStageTimings([{}, {}])).toEqual({});
  });
});

describe("usage provenance + final test result", () => {
  test("provenance is never upgraded; hostile numbers are clamped", () => {
    expect(buildUsageProvenance({ source: "recorded-estimate", tokensIn: 100, tokensOut: 50 }))
      .toEqual({ source: "recorded-estimate", tokensIn: 100, tokensOut: 50 });
    expect(buildUsageProvenance({ source: "provider", tokensIn: -5, tokensOut: Number.NaN, calls: 2.5 }))
      .toEqual({ source: "provider", tokensIn: 0, tokensOut: 0 });
  });

  test("final test result counts checks and scrubs failed names", () => {
    const r = buildFinalTestResult({
      status: "fail",
      checks: [
        { name: "compiles", pass: true },
        { name: "hits https://secret.example:8443/health", pass: false },
      ],
    });
    expect(r.checksPassed).toBe(1);
    expect(r.checksTotal).toBe(2);
    expect(JSON.stringify(r)).not.toContain("secret.example");
    expect(buildFinalTestResult({ status: "not-run" })).toEqual({ status: "not-run", checksPassed: 0, checksTotal: 0, failedChecks: [] });
  });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadBenchMeta, recordedLane, runBench, type BenchLane } from "../src/bench/run.ts";
import { withRetry } from "../src/agent.ts";

const TASKS_ROOT = join(import.meta.dir, "..", "..", "benchmarks", "tasks");

describe("bench stamping (P10.3 consumer)", () => {
  test("recorded run stamps resolved configs, stage timings, provenance, final test", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-p103-bench-"));
    try {
      const { summary, rows } = await runBench({
        suite: "tb",
        model: "recorded/qwen3-coder-30b",
        profileIds: ["qwen3-coder-30b", "generic"],
        runs: 1,
        taskIds: ["tb-dedupe"],
        lane: recordedLane(),
        cwd,
        tasksRoot: TASKS_ROOT,
        statusPath: join(cwd, "eval-status.json"),
        now: () => new Date("2026-12-16T13:40:00Z"),
      });
      expect(rows.length).toBe(2);
      // Resolved configs for both legs at the same served model.
      const configs = summary.resolvedConfigs!;
      expect(Object.keys(configs).sort()).toEqual(["generic", "qwen3-coder-30b"]);
      expect(configs.generic!.servedModel).toBe("recorded/qwen3-coder-30b");
      expect(configs["qwen3-coder-30b"]!.servedModel).toBe("recorded/qwen3-coder-30b");
      expect(configs.generic!.systemPrompt.source).toBe("tool-hint");
      expect(configs.generic!.routing).toEqual({ pinned: true, fallbackAllowed: false, capabilityRouter: false, endpointClass: "recorded" });
      expect(configs.generic!.limits.maxSteps).toBe(24);
      expect(configs.generic!.limits.chatTimeoutMs).toBeNull();
      // Meta sidecar carries the same snapshots (resume truth).
      const meta = loadBenchMeta(summary.runId, join(cwd, "benchmarks", "runs"));
      expect(meta?.resolvedConfigs?.generic?.fingerprint).toBe(configs.generic!.fingerprint);
      // Rows: measured stages only — recorded lane has no generation/ttft.
      for (const row of rows) {
        expect(row.stageTimings?.queue?.calls).toBe(1);
        expect(row.stageTimings?.verification?.calls).toBe(1);
        expect(row.stageTimings?.tool?.calls).toBe(1);
        expect(row.stageTimings?.generation).toBeUndefined();
        expect(row.stageTimings?.ttft).toBeUndefined();
        expect(row.usageProvenance?.source).toBe("recorded-estimate");
        expect(row.usageProvenance?.tokensIn).toBe(row.tokensIn);
        expect(row.finalTest?.status).toBe(row.verifierStatus);
        expect(row.finalTest!.checksTotal).toBeGreaterThan(0);
        expect(row.finalTest!.checksPassed).toBe(row.finalTest!.checksTotal);
      }
      // Summary medians: measured stages present, generation absent.
      expect(summary.stageTimingMedians?.generic?.queue).toBeGreaterThanOrEqual(0);
      expect(summary.stageTimingMedians?.generic?.generation).toBeUndefined();
      // No endpoint/secret shapes anywhere in the stamped summary.
      expect(JSON.stringify(summary)).not.toMatch(/https?:\/\//);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 60_000);

  test("lane stage timings merge with queue + bench verification (verification sums)", async () => {
    const lane: BenchLane = async () => ({
      tokensIn: 10, tokensOut: 5, costUsd: 0, wallMs: 7, tokensEstimated: false,
      stageTimings: { generation: { ms: 100, calls: 2 }, ttft: { ms: 40, calls: 2 }, verification: { ms: 3, calls: 1 } },
      usageProvenance: { source: "provider", tokensIn: 10, tokensOut: 5, calls: 2 },
    });
    const cwd = mkdtempSync(join(tmpdir(), "ra-p103-merge-"));
    try {
      const { rows } = await runBench({
        suite: "tb",
        model: "recorded/qwen3-coder-30b",
        profileIds: ["generic"],
        runs: 1,
        taskIds: ["tb-dedupe"],
        lane,
        cwd,
        tasksRoot: TASKS_ROOT,
        statusPath: join(cwd, "eval-status.json"),
        now: () => new Date("2026-12-16T13:41:00Z"),
      });
      const row = rows[0]!;
      expect(row.stageTimings?.generation).toEqual({ ms: 100, calls: 2 });
      expect(row.stageTimings?.ttft).toEqual({ ms: 40, calls: 2 });
      // Agent-internal verification (3ms×1) + bench verifier span sum.
      expect(row.stageTimings?.verification?.calls).toBe(2);
      expect(row.stageTimings!.verification!.ms).toBeGreaterThanOrEqual(3);
      expect(row.usageProvenance?.source).toBe("provider");
      // Lane did no work: verifier fails the untouched fixture, honestly.
      expect(row.finalTest?.status).toBe("fail");
      expect(row.finalTest!.failedChecks.length).toBeGreaterThan(0);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 60_000);

  test("withRetry reports measured backoff waits (retry stage source)", async () => {
    const waits: number[] = [];
    let attempts = 0;
    const transient = Object.assign(new Error("503 upstream"), { status: 503 });
    const out = await withRetry(async () => {
      attempts++;
      if (attempts < 3) throw transient;
      return "ok";
    }, 3, 5, { onWait: (ms) => waits.push(ms) });
    expect(out).toBe("ok");
    expect(waits.length).toBe(2);
    expect(waits.every((ms) => ms >= 0)).toBe(true);
  });
});

import { spawnSync } from "node:child_process";

describe("CLI ra harness config / config-diff (P10.3 consumer)", () => {
  const CLI = join(import.meta.dir, "..", "src", "cli.ts");
  function run(...argv: string[]) {
    const r = spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf-8", timeout: 60_000 });
    return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
  }

  test("config prints the resolved redacted config; --json parses", () => {
    const text = run("harness", "config", "qwen4-35b-a3b");
    expect(text.code).toBe(0);
    expect(text.out).toContain("resolved config: qwen4-35b-a3b");
    expect(text.out).toContain("system prompt (tool-hint):");
    expect(text.out).toContain("fingerprint:");
    expect(text.out).not.toMatch(/https?:\/\//);
    const json = run("harness", "config", "qwen4-35b-a3b", "--json");
    expect(json.code).toBe(0);
    const parsed = JSON.parse(json.out);
    expect(parsed.config.profileId).toBe("qwen4-35b-a3b");
    expect(parsed.config.limits.maxOutputTokens).toBeNull();
  }, 60_000);

  test("config-diff shows generic → candidate behaviour differences", () => {
    const r = run("harness", "config-diff", "qwen4-35b-a3b");
    expect(r.code).toBe(0);
    expect(r.out).toContain("config diff: generic → qwen4-35b-a3b");
    expect(r.out).toContain("behaviour fields differing:");
    const json = run("harness", "config-diff", "qwen4-35b-a3b", "--profile", "generic", "--json");
    const parsed = JSON.parse(json.out);
    expect(parsed.behaviourChanges).toEqual([]);
  }, 60_000);

  test("usage errors exit 2 by name", () => {
    expect(run("harness", "config").code).toBe(2);
    const bad = run("harness", "config", "qwen4-35b-a3b", "--profile", "nope-not-real");
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("unknown harness profile");
  }, 60_000);
});

describe("W1-m resolved-config entry bounds", () => {
  const huge = "x".repeat(100_000);
  test("scrub: long blob/dotted junk is linear-time, hostile toString degrades", () => {
    const t0 = Date.now();
    expect(scrubConfigString(huge)).toBe("[redacted]");
    expect(scrubConfigString("a.".repeat(50_000)).length).toBeLessThan(400);
    expect(Date.now() - t0).toBeLessThan(2_000); // pre-fix URL regex: ~5s+ here
    expect(scrubConfigString({ toString() { throw new Error("boom"); } })).toBe("");
    expect(scrubConfigString("see https://api.example.com:8080/v1 now")).toBe("see [endpoint redacted] now");
    expect(scrubConfigString("host api.example.com:8080")).toBe("host [endpoint redacted]");
  });
  test("build: null input/profile and string lists degrade bounded, never throw", () => {
    const c = buildResolvedConfig(null as any);
    expect(c.profileId).toBe("generic");
    expect(buildResolvedConfig({ servedModel: "m", profile: null } as any).profileId).toBe("generic");
    const d = buildResolvedConfig({
      servedModel: "m", profile: genericProfile(), systemPromptText: 42,
      toolVerbs: "task", completionCriteria: "done", disabledFeatures: "compaction",
      verifiedRuntimeFeatures: "x", permissions: "ask",
    } as any);
    expect(d.systemPrompt.source).toBe("absent");
    expect(d.tools.verbs).toEqual([]);
    expect(d.completion.criteria.length).toBeGreaterThan(0);
    expect(d.settings.disabledFeatures).toEqual([]);
    expect(d.settings.permissions.approval).toBe("unknown");
  });
  test("build: junk profile/input numerics clamp to validator ranges", () => {
    const p: any = { ...genericProfile(), contextWindow: NaN, contextBudget: 1e308, temperature: NaN,
      pressure: { low: NaN, critical: Infinity }, compaction: { thresholdFrac: NaN, verbatimTail: -5, reinjectFiles: 1e9 },
      toolOutput: { headTailChars: 1e308, errorContextLines: NaN },
      toolCall: { format: huge, repair: "x", maxRepairAttempts: NaN }, editFormat: huge, promptStyle: 42,
      reasoning: huge, retry: { selfReview: huge, maxAttempts: 1e9 }, checkpoint: { tag: huge } };
    const c = buildResolvedConfig({ servedModel: "m", profile: p, temperature: 1e308,
      maxSteps: -5, maxOutputTokens: 1e308, chatTimeoutMs: -1, runTimeoutMs: 1e308,
      topK: 1e308, seed: 1e308, tokenCapTokens: 1e308, costCapUsd: 1e308, givenContextTokens: 1e308 } as any);
    expect(JSON.stringify(c).length).toBeLessThan(10_000);
    expect(c.context.windowTokens).toBe(256_000);
    expect(c.context.budgetTokens).toBe(RESOLVED_TOKENS_MAX);
    expect(c.sampling.temperature).toBe(2);
    expect(c.limits.maxSteps).toBeNull();
    expect(c.limits.maxOutputTokens).toBe(RESOLVED_TOKENS_MAX);
    expect(c.limits.chatTimeoutMs).toBeNull();
    expect(c.limits.runTimeoutMs).toBe(RESOLVED_TIMEOUT_MS_MAX);
    expect(c.settings.samplingExtra.seed).toBeNull();
    expect(c.settings.loopBounds.tokenCapTokens).toBe(RESOLVED_CAP_TOKENS_MAX);
    expect(c.reviewRetry.maxAttempts).toBe(10);
  });
  test("build: hostile routing/selection enums never ride whole", () => {
    const c = buildResolvedConfig({ servedModel: "m", profile: genericProfile(),
      routing: { pinned: "yes", fallbackAllowed: 0, capabilityRouter: {}, endpointClass: huge },
      selection: { candidateId: huge, selected: huge, experimental: "yes", reason: huge, fingerprint: huge, candidate: null },
    } as any);
    expect(c.routing).toEqual({ pinned: false, fallbackAllowed: true, capabilityRouter: false, endpointClass: "unknown" });
    expect(c.selected).toBe("generic");
    expect(c.experimental).toBe(false);
    expect(JSON.stringify(c).length).toBeLessThan(10_000);
  });
  test("settingsInputsFromRaConfig: null env/config and huge caps bounded", () => {
    expect(settingsInputsFromRaConfig(null as any, null as any).permissions?.approval).toBe("ask");
    const r = settingsInputsFromRaConfig({ budget: { session_usd: 1e308 },
      intelligence: { budgets: { session_tokens: 1e308 } }, agent_limits: { timeout_ms: 1e308 } } as any, {}, 42 as any);
    expect(r.runTimeoutMs).toBe(RESOLVED_TIMEOUT_MS_MAX);
    expect(r.tokenCapTokens).toBe(RESOLVED_CAP_TOKENS_MAX);
  });
  test("diff/behaviour: cyclic, deep and junk shapes bounded, never throw", () => {
    const a: any = { x: 1 }; a.self = a;
    const b: any = { x: 2 }; b.self = b;
    expect(diffResolvedConfigs(a, b).length).toBeGreaterThan(0);
    let deepA: any = {}, deepB: any = {}, x = deepA, y = deepB;
    for (let i = 0; i < 10_000; i++) { x.n = {}; y.n = {}; x = x.n; y = y.n; }
    expect(diffResolvedConfigs(deepA, deepB).length).toBeLessThanOrEqual(1_000);
    expect(diffResolvedConfigs(null as any, null as any)).toEqual([]);
    expect(behaviourChanges([{ field: 42 }, null, "x"] as any)).toEqual([]);
    expect(behaviourChanges(null as any)).toEqual([]);
  });
  test("stage timings: junk stage, overflow and hostile clock bounded", () => {
    const t = new StageTimer(() => { throw new Error("clock"); });
    t.add("evil" as any, 5);
    t.add("tool", 1e308); t.add("tool", 1e308);
    expect(t.snapshot().tool).toEqual({ ms: RESOLVED_STAGE_MS_MAX, calls: 2 });
    expect(() => t.start("tool")()).not.toThrow();
    expect(sanitizeStageTimings({ tool: { ms: 1e308, calls: 1e308 } }).tool)
      .toEqual({ ms: RESOLVED_STAGE_MS_MAX, calls: 1_000_000 });
    expect(medianStageTimings(null as any)).toEqual({});
    expect(medianStageTimings([{ stageTimings: { tool: { ms: 1e308, calls: 1 } } },
      { stageTimings: { tool: { ms: 1e308, calls: 1 } } }]).tool).toBe(RESOLVED_STAGE_MS_MAX);
  });
  test("usage/final/criteria: junk shapes degrade to honest unknowns", () => {
    expect(buildUsageProvenance(null as any)).toEqual({ source: "unknown", tokensIn: 0, tokensOut: 0 });
    const u = buildUsageProvenance({ source: huge, tokensIn: 1e308, tokensOut: -5, calls: 1e308 } as any);
    expect(u.source).toBe("unknown");
    expect(u.tokensIn).toBe(RESOLVED_CAP_TOKENS_MAX);
    expect(buildFinalTestResult(null as any).status).toBe("missing");
    const fin = buildFinalTestResult({ status: huge, checks: [null, { name: huge, pass: false }, "x"] } as any);
    expect(fin.status).toBe("missing");
    expect(fin.checksTotal).toBe(3);
    expect(JSON.stringify(fin).length).toBeLessThan(2_000);
    expect(defaultCompletionCriteria(null as any).length).toBeGreaterThan(0);
    expect(defaultCompletionCriteria({ ...genericProfile(), retry: null } as any).length).toBeGreaterThan(0);
  });
});
