import { describe, expect, test } from "bun:test";
import { formatRaEnv } from "../../anubis/src/ra-env.ts";
import { formatLanes } from "../../anubis/src/lanes.ts";
import {
  candidateModels, pickForJob, providerExhausted, formatProviders,
  CANDIDATE_POOL_MAX, MODEL_ID_MAX_CHARS,
} from "../../anubis/src/capability.ts";
import {
  assessLocalContextFloor, ContextLedger, contextPolicy, formatContext,
  modelKind, modelMaxContext, modelMaxContextLive, resetContextProbeCache,
  tableContext, usableContext, CONTEXT_TOKENS_MAX, CONTEXT_TABLE,
} from "../../anubis/src/context-limits.ts";
import { safeEntries, safeGet } from "../../anubis/src/truncate.ts";

// W1-m residual (2026-12-23): env/lanes/providers/models delegate
// CORE null/hostile shapes. Throwing getters crashed every core
// raw, a 100k-model provider block built a 100k pool + 50k
// skipped list, CONTEXT_TABLE was poisonable to Infinity, a
// throwing probe rejected modelMaxContextLive (all proven live
// pre-fix). Unreadable = absent, sizes saturate, normal identical.
const boom = (key: string) =>
  Object.defineProperty({}, key, { get() { throw new Error("getter boom"); } });
const H = "x".repeat(100_000);

describe("env/lanes/providers/models core bounds (W1-m residual)", () => {
  test("safeGet/safeEntries: hostile shapes read as absent, normal identical", () => {
    expect(safeGet({ a: 1 }, "a")).toBe(1);
    expect(safeGet(boom("a"), "a")).toBeUndefined();
    expect(safeGet(null, "a")).toBeUndefined();
    expect(safeGet("str", "length")).toBeUndefined();
    expect(safeEntries({ a: 1 })).toEqual([["a", 1]]);
    expect(safeEntries([1, 2])).toEqual([]);
    expect(safeEntries(null)).toEqual([]);
    const proxy = new Proxy({}, { ownKeys() { throw new Error("proxy boom"); } });
    expect(safeEntries(proxy)).toEqual([]);
  });

  test("env/lanes renders survive throwing getters, normal identical", () => {
    expect(formatRaEnv(boom("OLLAMA_LAN_URL") as never)).toContain("OLLAMA_LAN_URL=http://localhost:11434");
    expect(formatRaEnv({ OLLAMA_LAN_URL: "http://192.168.1.5:11434" })).toContain("OLLAMA_LAN_URL=http://192.168.1.5:11434");
    expect(formatLanes(boom("model") as never, boom("OLLAMA_LAN_URL") as never)).toContain("lanes");
    const normal = formatLanes({ model: "ollama-cloud/glm-5.2", small_model: "ollama-lan/qwen3.8:latest" }, {});
    expect(normal).toContain("BIG    ollama-cloud/glm-5.2");
    expect(normal).toContain("small  ollama-lan/qwen3.8:latest");
  });

  test("candidateModels: getters degrade, pool/id caps saturate, lanes first", () => {
    expect(candidateModels(boom("small_model") as never, {})).toEqual([]);
    expect(candidateModels({ provider: boom("x") } as never, {})).toEqual([]);
    const envBoom = candidateModels(
      { provider: { p: { options: { apiKey: "{env:FOO}" }, models: { m: {} } } } } as never,
      boom("FOO") as never,
    );
    expect(envBoom).toEqual([{ model: "p/m", provider: "p", kind: "cloud", hasKey: false }]);
    const models: Record<string, object> = {};
    for (let i = 0; i < 20_000; i++) models[`m${i}`] = {};
    models[H] = {};
    const pool = candidateModels(
      { model: "ollama-lan/qwen3.8:latest", provider: { p: { models } } } as never, {},
    );
    expect(pool.length).toBe(CANDIDATE_POOL_MAX);
    expect(pool[0].model).toBe("ollama-lan/qwen3.8:latest");
    expect(pool.every((c) => c.model.length <= MODEL_ID_MAX_CHARS)).toBe(true);
    const normal = candidateModels(
      { small_model: "ollama-lan/qwen3.8:latest", model: "ollama-cloud/glm-5.2" } as never, {},
    );
    expect(normal.map((c) => c.model)).toEqual(["ollama-lan/qwen3.8:latest", "ollama-cloud/glm-5.2"]);
  });

  test("pickForJob: router getters + hostile now degrade, skipped bounded", () => {
    const cfg = { model: "ollama-lan/qwen3.8:latest" } as never;
    expect(pickForJob("code", cfg, {}, NaN)?.primary.model).toBe("ollama-lan/qwen3.8:latest");
    expect(pickForJob("code", cfg, {}, Infinity)?.primary.model).toBe("ollama-lan/qwen3.8:latest");
    const routerBoom = { model: "ollama-lan/qwen3.8:latest", capability_router: boom("local_bonus") } as never;
    expect(pickForJob("code", routerBoom, {})?.primary.model).toBe("ollama-lan/qwen3.8:latest");
    const models: Record<string, object> = {};
    for (let i = 0; i < 20_000; i++) models[`m${i}`] = {};
    const routed = pickForJob("code", {
      model: "ollama-lan/qwen3.8:latest",
      provider: { p: { options: { baseURL: "https://x.example", apiKey: "{env:NOPE_X}" }, models } },
    } as never, {});
    expect(routed?.primary.model).toBe("ollama-lan/qwen3.8:latest");
    expect(routed!.skipped.length).toBeLessThanOrEqual(CANDIDATE_POOL_MAX);
    expect(providerExhausted(null as never, NaN)).toBe(false);
    expect(providerExhausted("" as never)).toBe(false);
    expect(formatProviders({ capability_router: boom("enabled") } as never, {})).toContain("capability router on");
  });

  test("contextPolicy/maps: getters degrade, entry cap saturates, normal identical", () => {
    expect(contextPolicy(boom("context") as never).minContextTokens).toBe(8192);
    const big: Record<string, number> = {};
    for (let i = 0; i < 20_000; i++) big[`k${i}`] = 32768;
    big[H] = 32768;
    const policy = contextPolicy({ context: { server_cap: big } } as never);
    expect(Object.keys(policy.serverCap).length).toBeLessThanOrEqual(4096);
    expect(policy.serverCap[H]).toBeUndefined();
    const normal = contextPolicy({ context: { server_cap: { "ollama-lan": 32768 }, resume_limit: 5 } });
    expect(normal.serverCap).toEqual({ "ollama-lan": 32768 });
    expect(normal.resumeLimit).toBe(5);
  });

  test("CONTEXT_TABLE frozen; table/kind/max survive hostile config", () => {
    expect(Object.isFrozen(CONTEXT_TABLE)).toBe(true);
    expect(() => (CONTEXT_TABLE as never[]).push({} as never)).toThrow();
    expect(tableContext("qwen3.8:latest")).toBe(262144);
    expect(tableContext(null as never)).toBeNull();
    expect(modelKind("ollama-cloud/glm-5.2", boom("provider") as never)).toBe("cloud");
    expect(modelMaxContext("qwen3.8", { provider: boom("qwen3") } as never).windowTokens).toBe(262144);
    expect(modelMaxContext("custom/mystery", {
      provider: { custom: { models: { mystery: boom("context") } } },
    } as never).source).toBe("default");
  });

  test("usable/format/assess: getters degrade, bogus source normalized", () => {
    expect(usableContext(boom("windowTokens") as never, "m", "local", contextPolicy()))
      .toEqual({ windowTokens: 0, source: "default" });
    expect(usableContext({ windowTokens: 262144, source: "table" }, "ollama-lan/qwen3.8", "local", contextPolicy()))
      .toEqual({ windowTokens: 32768, source: "table", cap: 32768 });
    expect(formatContext(boom("windowTokens") as never)).toBe("ctx 0·");
    expect(formatContext({ windowTokens: 131072, source: "table" })).toBe("ctx 128K·table");
    const assessed = assessLocalContextFloor(boom("model") as never);
    expect(assessed.verdict).toBe("warn-unknown");
    // truthy non-boolean raCanRaise must not raise
    const refused = assessLocalContextFloor({
      model: "m", servedTokens: 4096, archTokens: 262144, raCanRaise: "yes" as never,
    });
    expect(refused.verdict).toBe("refuse");
  });

  test("ContextLedger: getter messages/policy degrade, scan saturates", () => {
    const ledger = new ContextLedger("m", 32768, boom("lowWatermark") as never);
    expect(ledger.budgetTokens).toBeGreaterThan(0);
    expect(ledger.usedTokens([boom("content")] as never)).toBe(0);
    ledger.noteUsage(boom("prompt_tokens") as never, 1);
    expect(ledger.usedTokens([{ content: "x".repeat(400) }])).toBe(100);
    const huge = Array.from({ length: 300_000 }, () => ({ content: "x" }));
    expect(ledger.usedTokens(huge)).toBe(CONTEXT_TOKENS_MAX);
    expect(ledger.pressure(huge)).toBe("critical");
    expect(ledger.remaining(huge)).toBe(0);
  });

  test("modelMaxContextLive: throwing client/probe degrades to table info", async () => {
    resetContextProbeCache();
    expect((await modelMaxContextLive(boom("showContext") as never, "qwen3.8", {} as never)).source).toBe("table");
    const throwing = { baseURL: "http://x", showContext: async () => { throw new Error("probe boom"); } };
    expect((await modelMaxContextLive(throwing as never, "qwen3.8", {} as never)).windowTokens).toBe(262144);
    let probed = false;
    const ok = { baseURL: "http://y", showContext: async () => { probed = true; return 65536; } };
    expect((await modelMaxContextLive(ok as never, H, {} as never)).source).toBe("default");
    expect(probed).toBe(false); // hostile-length id never probed/cached
    expect((await modelMaxContextLive(ok as never, "mystery-model", {} as never)))
      .toEqual({ windowTokens: 65536, source: "probe" });
    resetContextProbeCache();
  });
});
