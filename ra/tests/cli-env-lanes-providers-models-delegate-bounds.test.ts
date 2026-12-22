import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatRaEnv } from "../../anubis/src/ra-env.ts";
import { formatLanes } from "../../anubis/src/lanes.ts";
import { candidateModels, formatProviders, pickForJob } from "../../anubis/src/capability.ts";
import {
  assessLocalContextFloor, ContextLedger, contextPolicy, formatContext,
  minContextForJob, modelKind, modelMaxContext, numCtxFor, outputReserve,
  serverCapFor, tableContext, usableContext, CONTEXT_TOKENS_MAX,
} from "../../anubis/src/context-limits.ts";

const H = "x".repeat(100_000);
const CLI = join(import.meta.dir, "..", "src", "cli.ts");

describe("cli env/lanes/providers/models delegate bounds (W1-m residual)", () => {
  test("env/lanes/providers renders already bounded (evidence), normal identical", () => {
    expect(formatRaEnv({})).toContain("OLLAMA_LAN_URL=http://localhost:11434");
    expect(formatRaEnv({ OLLAMA_LAN_URL: H } as never)).not.toContain(H);
    expect(formatRaEnv(null as never)).toContain("RA env");
    const lanes = formatLanes({ model: H, small_model: H }, { OLLAMA_LAN_URL: H } as never);
    expect(lanes).not.toContain(H);
    expect(lanes.length).toBeLessThan(5_000);
    expect(formatLanes(null as never, null as never)).toContain("lanes");
    const prov = formatProviders(
      { model: H, provider: { [H]: { models: { [H]: {} } } }, capability_router: { local_bonus: NaN } } as never,
      null as never,
    );
    expect(prov).not.toContain(H);
    expect(prov).toContain("local_bonus 2");
    expect(formatProviders(null as never, null as never)).toContain("no models configured");
    expect(candidateModels(null as never, null as never)).toEqual([]);
  });

  test("contextPolicy: hostile numbers/maps normalized, normal identical", () => {
    const normal = contextPolicy({ context: {
      resume_limit: 5, low_watermark: 0.6, critical_watermark: 0.95,
      min_context_tokens: 4096, server_cap: { "ollama-lan": 32768 },
      model_overrides: { "a/b": 131072 },
    } } as never);
    expect(normal).toEqual({
      adaptive: true, resumeLimit: 5, lowWatermark: 0.6, criticalWatermark: 0.95,
      minContextTokens: 4096, serverCap: { "ollama-lan": 32768 },
      modelOverrides: { "a/b": 131072 },
    });
    for (const bad of [null, undefined, "x", 42, []]) {
      const p = contextPolicy(bad as never);
      expect(p.resumeLimit).toBe(3);
      expect(p.minContextTokens).toBe(8192);
      expect(p.serverCap).toEqual({});
    }
    const hostile = contextPolicy({ context: {
      resume_limit: Infinity, low_watermark: NaN, critical_watermark: "9",
      min_context_tokens: 1e308, server_cap: { a: "9", b: -1, c: Infinity, d: 1e308, e: 32768.9 },
      model_overrides: "x",
    } } as never);
    expect(Number.isFinite(hostile.resumeLimit)).toBe(true);
    expect(hostile.lowWatermark).toBe(0.7);
    expect(hostile.criticalWatermark).toBeGreaterThan(hostile.lowWatermark);
    expect(hostile.minContextTokens).toBe(CONTEXT_TOKENS_MAX);
    expect(hostile.serverCap).toEqual({ d: CONTEXT_TOKENS_MAX, e: 32768 });
    expect(hostile.modelOverrides).toEqual({});
    expect(contextPolicy({ context: { min_context_tokens: 0, resume_limit: -2 } } as never).minContextTokens).toBe(0);
  });

  test("model context delegates: hostile model/config never throw or go absurd", () => {
    expect(modelMaxContext("ollama-lan/qwen3.8:latest")).toEqual({ windowTokens: 256 * 1024, source: "table" });
    expect(tableContext("qwen")).toBe(32 * 1024);
    expect(modelKind("ollama-cloud/glm")).toBe("cloud");
    for (const bad of [null, undefined, 42, {}, []]) {
      expect(() => modelMaxContext(bad as never, null as never)).not.toThrow();
      expect(tableContext(bad as never)).toBeNull();
      expect(modelKind(bad as never, null as never)).toBe("local");
    }
    const ov = modelMaxContext("a/b", { context: { model_overrides: { "a/b": Infinity } },
      provider: { a: { models: { b: { context: 1e308 } } } } } as never);
    expect(ov.windowTokens).toBe(CONTEXT_TOKENS_MAX);
    const policy = contextPolicy({ context: { server_cap: { a: "9" } } } as never);
    expect(serverCapFor("a/b", "local", policy)).toBe(32768);
    expect(serverCapFor(null as never, "local", null as never)).toBe(32768);
    expect(serverCapFor("a/b", "cloud", policy)).toBeNull();
    const usable = usableContext({ windowTokens: 1e308, source: "probe" }, "a/b", "local", policy);
    expect(usable.windowTokens).toBe(32768);
    expect(usableContext(null as never, null as never, null as never, null as never).windowTokens).toBe(0);
    expect(formatContext({ windowTokens: 131072, source: "table" })).toBe("ctx 128K·table");
    expect(formatContext({ windowTokens: 1e308, source: H } as never)).not.toContain("e+");
    expect(formatContext(null as never)).toContain("ctx 0");
    expect(numCtxFor(32768)).toBe(32768);
    expect(numCtxFor(NaN as never)).toBe(2048);
    expect(numCtxFor(1e308)).toBe(CONTEXT_TOKENS_MAX);
    expect(outputReserve(32768)).toBe(4096);
    expect(outputReserve(NaN as never)).toBe(1024);
    expect(minContextForJob("code", contextPolicy())).toBe(16384);
    expect(minContextForJob(null as never, null as never)).toBe(8192);
  });

  test("ContextLedger + floor assessment: hostile shapes bounded", () => {
    const ledger = new ContextLedger("m", 32768, { lowWatermark: 0.7, criticalWatermark: 0.9 });
    ledger.noteUsage({ prompt_tokens: 1000, completion_tokens: 100 }, 1);
    expect(ledger.usedTokens([{ content: "abcd" }])).toBeGreaterThanOrEqual(1100);
    const hostile = new ContextLedger(null as never, NaN as never, null as never);
    expect(Number.isFinite(hostile.budgetTokens)).toBe(true);
    expect(hostile.usedTokens(null as never)).toBe(0);
    expect(hostile.usedTokens([null, { content: 42 }, { content: "abcd" }] as never)).toBe(1);
    hostile.noteUsage({ prompt_tokens: Infinity, completion_tokens: NaN } as never, NaN as never);
    expect(Number.isFinite(hostile.usedTokens([{ content: "abcd" }]))).toBe(true);
    expect(hostile.pressure(null as never)).toBe("ok");
    expect(hostile.remaining(null as never)).toBeGreaterThanOrEqual(0);

    const bind = assessLocalContextFloor({ model: "m", servedTokens: 131072 });
    expect(bind.verdict).toBe("bind");
    expect(bind.reason).toContain('"m" serves 131072');
    const bad = assessLocalContextFloor(null as never);
    expect(bad.verdict).toBe("warn-unknown");
    const huge = assessLocalContextFloor({
      model: H, servedTokens: 1e308, floorTokens: Infinity, detail: H,
    } as never);
    expect(huge.reason).not.toContain(H);
    expect(huge.reason.length).toBeLessThan(2_000);
    expect(huge.servedTokens).toBe(CONTEXT_TOKENS_MAX);
    expect(Number.isFinite(huge.requiredTokens)).toBe(true);
    const refuse = assessLocalContextFloor({ model: H, servedTokens: 4096, detail: H });
    expect(refuse.verdict).toBe("refuse");
    expect(refuse.reason).not.toContain(H);
  });

  test("pickForJob: hostile config/router/job never throw, scores finite", () => {
    const normal = pickForJob("code", { model: "ollama-cloud/glm-5.2", small_model: "ollama-lan/qwen3.8:latest" } as never, {});
    expect(normal?.primary.model).toBeTruthy();
    expect(Number.isFinite(normal!.primary.score)).toBe(true);
    expect(pickForJob("code", null as never, null as never)).toBeNull();
    const hostile = pickForJob(H as never, {
      model: "a/b", small_model: 42,
      capability_router: { local_bonus: NaN, max_candidates: 1e308, models: H },
    } as never, null as never);
    expect(hostile).not.toBeNull();
    expect(Number.isFinite(hostile!.primary.score)).toBe(true);
    expect(hostile!.job).toBe("chat");
    expect(JSON.stringify(hostile)).not.toContain(H);
    const neg = pickForJob("chat", {
      model: "ollama-cloud/glm-5.2", small_model: "ollama-lan/qwen3.8:latest",
      capability_router: { local_bonus: Infinity, max_candidates: -5, models: [42, null] },
    } as never, {});
    expect(neg?.chain).toEqual([]);
    expect(Number.isFinite(neg!.primary.score)).toBe(true);
  });

  test("spawned env/lanes/providers/models stay bounded offline", () => {
    const home = mkdtempSync(join(tmpdir(), "ra-elpm-"));
    try {
      for (const cmd of ["env", "lanes", "providers"]) {
        const r = spawnSync("bun", [CLI, cmd], {
          encoding: "utf8", timeout: 30_000,
          env: { ...process.env, HOME: home, OLLAMA_LAN_URL: H, OLLAMA_API_KEY: "" },
        });
        expect(r.status).toBe(0);
        expect(r.stdout).not.toContain(H);
        expect(r.stdout.length).toBeLessThan(20_000);
      }
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});
