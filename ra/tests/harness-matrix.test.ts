// tests/harness-matrix.test.ts — P4.2 harness matrix: registry schema,
// resolution (longest-alias wins), pressure thresholds, repair + edit
// corpora via the smoke gate, and the `ra harness` CLI surface.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import {
  HARNESS_PROFILES,
  PROFILE_ID_MAX_CHARS,
  bareModelId,
  bestRole,
  describeCheckpoint,
  genericProfile,
  listHarnessProfiles,
  locateProfileCall,
  mergedProfileDefaults,
  pressureState,
  profilePatchDiff,
  renderProfileCall,
  resolveHarness,
  resolveHarnessDetailed,
  unknownModelWarning,
  validateProfile,
} from "../src/harness/matrix.ts";
import { applyEdit, repairToolCall } from "../src/harness/repair.ts";
import { runHarnessSmoke, smokeProfile } from "../src/harness/smoke.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

describe("harness matrix registry", () => {
  test("top-100 + P6.4 coverage fill: exactly 133 profiles, unique ids, all schema-valid", () => {
    expect(HARNESS_PROFILES.length).toBe(133);
    expect(new Set(HARNESS_PROFILES.map((p) => p.id)).size).toBe(133);
    for (const p of HARNESS_PROFILES) expect(validateProfile(p)).toEqual([]);
  });

  test("every tier is represented", () => {
    const tiers = new Set(HARNESS_PROFILES.map((p) => p.tier));
    expect(tiers).toEqual(
      new Set(["frontier-cloud", "mid-cloud", "code-specialized", "local-large", "local-small"]),
    );
  });

  test("budgets never exceed windows; pressure ordered; roles in range", () => {
    for (const p of HARNESS_PROFILES) {
      expect(p.contextBudget).toBeLessThanOrEqual(p.contextWindow);
      expect(p.pressure.low).toBeLessThan(p.pressure.critical);
      expect(p.roles[bestRole(p)]).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("harness resolution", () => {
  test("exact id and provider-prefixed ids resolve", () => {
    expect(resolveHarness("claude-opus-5.5").id).toBe("claude-opus-5.5");
    expect(resolveHarness("codder/claude-sonnet-5-5").id).toBe("claude-sonnet-5.5");
    expect(resolveHarness("ollama-cloud/glm-5.2").id).toBe("glm-5.2"); // slice 2: glm-5.2 has its own profile now
  });

  test("longest alias wins: local 30B beats hosted 480B; v4-pro beats v4", () => {
    expect(resolveHarness("qwen3-coder:30b").id).toBe("qwen3-coder-30b");
    expect(resolveHarness("qwen3-coder-480b").id).toBe("qwen3-coder-480b");
    expect(resolveHarness("deepseek-v4-pro").id).toBe("deepseek-v4-pro");
    expect(resolveHarness("deepseek-v4.1-flash-1017").id).toBe("deepseek-v4.1-flash-1017"); // slice 3: the 1017 checkpoint has its own profile now
    // 2026-12-17: 1214 dated lane must not fall into 1017/base/floating aliases.
    expect(resolveHarness("deepseek-v4.1-flash-1214").id).toBe("deepseek-v4.1-flash-1214");
    expect(resolveHarness("deepseek/deepseek-v4.1-flash-1214").id).toBe("deepseek-v4.1-flash-1214");
    // 2026-12-18: Sabi Noema-1.5 is its own local lane, not its
    // Qwen3.8-27B base; bare "noema-1.5" (unrelated NoemaAI
    // namesakes) must never claim the Sabi profile.
    expect(resolveHarness("sabi-noema-1.5").id).toBe("sabi-noema-1.5");
    expect(resolveHarness("ollama/sabi-noema-1.5:latest").id).toBe("sabi-noema-1.5");
    expect(resolveHarness("noema-1.5").id).not.toBe("sabi-noema-1.5");
    // 2026-12-13: gpt-6.3-astra must not fall into the gpt-6.2 profile's
    // "gpt-6" catch-all alias.
    expect(resolveHarness("gpt-6.3-astra").id).toBe("gpt-6.3-astra");
    expect(resolveHarness("openai/gpt-6.3").id).toBe("gpt-6.3-astra");
    expect(resolveHarness("gpt-6.2-astra").id).toBe("gpt-6.2-astra");
  });

  test("matrix-refresh 2026-12-09: swe-2 profile + harness-paired evidence labels", () => {
    const swe = resolveHarness("swe-2");
    expect(swe.id).toBe("swe-2");
    expect(swe.family).toBe("cognition");
    expect(swe.tier).toBe("code-specialized");
    expect(swe.evalStatus).toBe("smoke-passed"); // smoke only, never "tuned"
    expect(resolveHarness("cognition/swe-2").id).toBe("swe-2");
    expect(resolveHarness("devin-swe-2").id).toBe("swe-2");
    expect(unknownModelWarning("swe-2")).toBeNull();
    // Bare "swe" must not claim the profile: benchmark/unrelated ids
    // stay inferred, and a future devin-* id infers the family only.
    expect(resolveHarness("swe-bench").id).not.toBe("swe-2");
    expect(resolveHarness("swe-1").id).not.toBe("swe-2");
    const devinNext = resolveHarnessDetailed("devin-next-9");
    expect(devinNext.source).toBe("inferred");
    expect(devinNext.profile.family).toBe("cognition");
    // Harness-paired scores are labelled as such, never bare-model.
    expect(swe.notes).toContain("TB 2.1 92.8 is harness-paired");
    expect(swe.notes).toContain("never cited as a bare-model score");
    const d1017 = resolveHarness("deepseek-v4.1-flash-1017");
    expect(d1017.notes).toContain("TB 2.1 95.5 is harness-paired");
    expect(d1017.notes).toContain("TransHarness [paper]");
    expect(d1017.notes).toContain("77.3T");
    const neon = resolveHarness("gemini-4-neon");
    expect(neon.notes).toContain("coding spend #2 at 11.9%");
    expect(neon.notes).toContain("not a benchmark score");
  });

  test("matrix-refresh 2026-12-20: mistral-5-nano profile + bare mistral-5 never aliases Nano/Flash", () => {
    const nano = resolveHarness("mistral-5-nano");
    expect(nano.id).toBe("mistral-5-nano");
    expect(nano.family).toBe("mistral");
    expect(nano.tier).toBe("local-large");
    expect(nano.evalStatus).toBe("smoke-passed"); // smoke only, never "tuned"
    expect(resolveHarness("ollama/mistral-5-nano:latest").id).toBe("mistral-5-nano");
    expect(unknownModelWarning("mistral-5-nano")).toBeNull();
    // Bare "mistral-5" is ambiguous between Nano (95B-A7B) and Flash
    // (422B-A24B): it must claim neither lane — family inference only.
    const bare = resolveHarnessDetailed("mistral-5");
    expect(bare.source).toBe("inferred");
    expect(bare.profile.id).not.toBe("mistral-5-nano");
    expect(bare.profile.family).toBe("mistral");
    expect(bare.profile.evalStatus).toBe("provisional");
    // Flash is not profiled: its id must not fall into the Nano lane.
    const flash = resolveHarnessDetailed("mistral-5-flash");
    expect(flash.source).toBe("inferred");
    expect(flash.profile.id).not.toBe("mistral-5-nano");
    // Honest labels: preview licence, 53 GB memory floor, 1M ctx
    // listed [secondary, not run] — never a verified window claim.
    expect(nano.notes).toContain("preview licence");
    expect(nano.notes).toContain("53 GB");
    expect(nano.notes).toContain("[secondary; not run by source]");
    expect(nano.notes).toContain("Smoke-passed only");
    // Planning budget stays at the local-large tier default despite
    // the listed 1M window (runtime num_ctx clamps further).
    expect(nano.contextBudget).toBe(96_000);
  });

  test("matrix-refresh 2026-12-22: opus/sonnet 5.6 dated profiles, 5.5 evidence never transfers", () => {
    const opus = resolveHarness("claude-opus-5-6");
    expect(opus.id).toBe("claude-opus-5.6");
    expect(opus.family).toBe("anthropic");
    expect(opus.tier).toBe("frontier-cloud");
    expect(opus.evalStatus).toBe("smoke-passed");
    expect(opus.contextWindow).toBe(1_000_000);
    expect(resolveHarness("anthropic/claude-opus-5.6").id).toBe("claude-opus-5.6");
    expect(unknownModelWarning("claude-opus-5.6")).toBeNull();
    const sonnet = resolveHarness("claude-sonnet-5-6");
    expect(sonnet.id).toBe("claude-sonnet-5.6");
    expect(sonnet.tier).toBe("mid-cloud");
    expect(sonnet.evalStatus).toBe("smoke-passed");
    expect(sonnet.contextWindow).toBe(1_000_000);
    expect(unknownModelWarning("claude-sonnet-5.6")).toBeNull();
    // 5.5 checkpoints keep their own lanes; bare family names claim
    // no checkpoint and must not silently land on 5.6.
    expect(resolveHarness("claude-opus-5-5").id).toBe("claude-opus-5.5");
    expect(resolveHarness("claude-sonnet-5-5").id).toBe("claude-sonnet-5.5");
    for (const bare of ["opus", "claude-opus", "sonnet", "claude-sonnet"]) {
      const r = resolveHarnessDetailed(bare);
      expect(r.profile.id).not.toBe("claude-opus-5.6");
      expect(r.profile.id).not.toBe("claude-sonnet-5.6");
    }
    expect(opus.notes).toContain("does NOT transfer");
    expect(sonnet.notes).toContain("does NOT transfer");
    expect(opus.notes).toContain("Smoke-passed only");
    expect(sonnet.notes).toContain("Smoke-passed only");
  });

  test("matrix-refresh 2026-12-24: gemini-helium dated profile, Hydrogen evidence never transfers", () => {
    const helium = resolveHarness("gemini-helium");
    expect(helium.id).toBe("gemini-helium");
    expect(helium.family).toBe("google");
    expect(helium.tier).toBe("mid-cloud");
    expect(helium.evalStatus).toBe("smoke-passed"); // smoke only, never "tuned"
    expect(helium.contextWindow).toBe(1_000_000);
    expect(resolveHarness("google/gemini-helium").id).toBe("gemini-helium");
    expect(unknownModelWarning("gemini-helium")).toBeNull();
    // Hydrogen keeps its own lane; bare family/element names claim
    // no checkpoint and must not silently land on Helium.
    expect(resolveHarness("gemini-4-hydrogen").id).toBe("gemini-4-hydrogen");
    for (const bare of ["gemini", "helium", "gemini-4"]) {
      expect(resolveHarnessDetailed(bare).profile.id).not.toBe("gemini-helium");
    }
    // Honest labels: vendor-via-secondary price/ctx, harness-paired
    // scores never bare-model, migration drops sampling params.
    expect(helium.notes).toContain("$1.50/$7.50");
    expect(helium.notes).toContain("[vendor via secondary, not run]");
    expect(helium.notes).toContain("does NOT transfer");
    expect(helium.notes).toContain("never bare-model scores");
    expect(helium.notes).toContain("temperature/top_p/top_k/cached_content");
    expect(helium.notes).toContain("Smoke-passed only");
  });

  test("matrix-refresh 2026-12-25: kimi-k3.2-flash dated profile, never claims kimi-k3.1-pro; glm-5.4 weights notes", () => {
    const flash = resolveHarness("kimi-k3.2-flash");
    expect(flash.id).toBe("kimi-k3.2-flash");
    expect(flash.family).toBe("moonshot-kimi");
    expect(flash.tier).toBe("mid-cloud");
    expect(flash.evalStatus).toBe("smoke-passed"); // smoke only, never "tuned"
    expect(flash.contextWindow).toBe(1_000_000);
    expect(resolveHarness("moonshot/kimi-k3.2-flash").id).toBe("kimi-k3.2-flash");
    expect(resolveHarnessDetailed("kimi-k3.2-flash").source).toBe("exact");
    expect(unknownModelWarning("kimi-k3.2-flash")).toBeNull();
    // Alias-collision pin (negative control pre-fix: kimi-k3.2-flash
    // resolved to kimi-k3.1-pro via its "kimi-k3" substring alias).
    expect(flash.id).not.toBe("kimi-k3.1-pro");
    // Pro/base keep their lanes; bare names claim no Flash checkpoint.
    expect(resolveHarness("kimi-k3.1-pro").id).toBe("kimi-k3.1-pro");
    for (const bare of ["kimi", "kimi-k3", "kimi-flash"]) {
      expect(resolveHarnessDetailed(bare).profile.id).not.toBe("kimi-k3.2-flash");
    }
    // Honest labels + vendor limitation list.
    expect(flash.notes).toContain("$0.30/$1.20");
    expect(flash.notes).toContain("[vendor via secondary, not run]");
    expect(flash.notes).toContain("OpenRouter + Vercel AI Gateway went live Dec 25");
    expect(flash.notes).toContain("direct platform still contact-sales");
    expect(flash.notes).toContain("open weights still pending");
    expect(flash.notes).not.toContain("self-serve API access not yet live");
    expect(flash.notes).toContain("over-explains");
    expect(flash.notes).toContain("outside task scope");
    expect(flash.notes).toContain("does NOT transfer");
    expect(flash.notes).toContain("Smoke-passed only");
    // glm-5.4 weights refresh: open but datacentre-class, never local.
    const glm = resolveHarness("glm-5.4");
    expect(glm.notes).toContain("open weights public Dec 23");
    expect(glm.notes).toContain("780 GB");
    expect(glm.notes).toContain("$1B MaaS");
    expect(glm.notes).toContain("never a local lane");
    expect(glm.tier).not.toContain("local");
  });

  test("matrix-refresh 2026-12-26: ling-3.3-flash + hy4.1-flash dated profiles; kimi access refresh", () => {
    const ling = resolveHarness("ling-3.3-flash");
    expect(ling.id).toBe("ling-3.3-flash");
    expect(ling.family).toBe("inclusionai");
    expect(ling.tier).toBe("mid-cloud");
    expect(ling.evalStatus).toBe("smoke-passed"); // smoke only, never "tuned"
    expect(ling.contextWindow).toBe(1_000_000);
    expect(resolveHarness("inclusionai/ling-3.3-flash").id).toBe("ling-3.3-flash");
    expect(resolveHarnessDetailed("ling-3.3-flash").source).toBe("exact");
    expect(unknownModelWarning("ling-3.3-flash")).toBeNull();
    // Bare/lookalike names claim no checkpoint (negative control
    // pre-fix: ling-3.3-flash inferred generic, no family hint).
    for (const bare of ["ling", "ling-3.3", "streamling", "billing-3-flash", "ling-2-flash"]) {
      expect(resolveHarnessDetailed(bare).profile.id).not.toBe("ling-3.3-flash");
    }
    expect(ling.notes).toContain("MIT open weights");
    expect(ling.notes).toContain("never a local lane");
    expect(ling.notes).toContain("[secondary, not run]");
    expect(ling.notes).toContain("Smoke-passed only");
    const hy = resolveHarness("hy4.1-flash");
    expect(hy.id).toBe("hy4.1-flash");
    expect(hy.family).toBe("tencent");
    expect(hy.tier).toBe("mid-cloud");
    expect(hy.evalStatus).toBe("smoke-passed");
    expect(hy.contextWindow).toBe(1_000_000);
    expect(resolveHarness("tencent/hy4.1-flash").id).toBe("hy4.1-flash");
    expect(resolveHarnessDetailed("hy4.1-flash").source).toBe("exact");
    expect(unknownModelWarning("hy4.1-flash")).toBeNull();
    // Alias-collision pin (negative control pre-fix: hy4.1-flash
    // resolved to hy4 via its "hy4" substring alias).
    expect(hy.id).not.toBe("hy4");
    expect(resolveHarness("hy4-flash").id).toBe("hy4-flash");
    expect(resolveHarness("hy4").id).toBe("hy4");
    for (const bare of ["hy4.1", "hunyuan", "hy4-flashx"]) {
      expect(resolveHarnessDetailed(bare).profile.id).not.toBe("hy4.1-flash");
    }
    expect(hy.notes).toContain("Tencent Hy License");
    expect(hy.notes).toContain("does NOT transfer");
    expect(hy.notes).toContain("never a local lane");
    expect(hy.notes).toContain("Smoke-passed only");
  });

  test("matrix-refresh 2026-12-26: llm-jp-4.2-8b-thinking dated local profile", () => {
    const jp = resolveHarness("llm-jp-4.2-8b-thinking");
    expect(jp.id).toBe("llm-jp-4.2-8b-thinking");
    expect(jp.family).toBe("llm-jp");
    expect(jp.tier).toBe("local-small");
    expect(jp.evalStatus).toBe("smoke-passed"); // smoke only, never "tuned"
    expect(resolveHarness("llm-jp/llm-jp-4.2-8b-thinking").id).toBe("llm-jp-4.2-8b-thinking");
    expect(resolveHarnessDetailed("llm-jp-4.2-8b-thinking").source).toBe("exact");
    expect(unknownModelWarning("llm-jp-4.2-8b-thinking")).toBeNull();
    // Bare/lookalike names claim no checkpoint (negative control
    // pre-fix: dated id inferred generic, no family hint).
    for (const bare of ["llm-jp", "llm-jp-4.2", "llm-jp-4.2-8b", "llm-jp-4.1-8b-thinking"]) {
      expect(resolveHarnessDetailed(bare).profile.id).not.toBe("llm-jp-4.2-8b-thinking");
    }
    // Family hint: an unprofiled llm-jp sibling infers the family,
    // never generic, and stays local-small by size.
    const sib = resolveHarnessDetailed("llm-jp-4.2-8b-instruct");
    expect(sib.source).toBe("inferred");
    expect(sib.profile.family).toBe("llm-jp");
    expect(sib.profile.tier).toBe("local-small");
    expect(jp.notes).toContain("Apache 2.0");
    expect(jp.notes).toContain("[vendor via secondary, not run]");
    expect(jp.notes).toContain("No independent coding score");
    expect(jp.notes).toContain("Smoke-passed only");
  });

  test("matrix-refresh 2026-12-07: mai-code/jev-router/nemotron-cascade + minimax-m4 evidence", () => {
    const mai = resolveHarness("mai-code-1-flash");
    expect(mai.id).toBe("mai-code-1-flash");
    expect(mai.family).toBe("microsoft");
    expect(mai.tier).toBe("code-specialized");
    expect(mai.evalStatus).toBe("smoke-passed");
    expect(resolveHarness("microsoft/mai-code-1-flash").id).toBe("mai-code-1-flash");
    expect(unknownModelWarning("mai-code-1-flash")).toBeNull();
    // Bare "mai" must not claim the profile.
    expect(resolveHarness("mai-2").id).not.toBe("mai-code-1-flash");
    expect(resolveHarness("domain-model").id).not.toBe("mai-code-1-flash");
    const maiNext = resolveHarnessDetailed("mai-code-2");
    expect(maiNext.source).toBe("inferred");
    expect(maiNext.profile.family).toBe("microsoft");
    const router = resolveHarness("jev-router");
    expect(router.family).toBe("typesafe");
    expect(router.evalStatus).toBe("smoke-passed");
    expect(router.notes).toContain("usage #7 / 5.74T");
    expect(router.notes).toContain("not a benchmark score");
    // Bare "jev" stays with the model profile, not the router.
    expect(resolveHarness("jev").id).toBe("jev-1.14");
    expect(resolveHarness("jev-1.13").id).toBe("jev-1.14");
    const cascade = resolveHarness("nemotron-cascade-14b");
    expect(cascade.family).toBe("nvidia");
    expect(cascade.tier).toBe("local-large");
    expect(cascade.evalStatus).toBe("smoke-passed");
    expect(cascade.notes).toContain("[maker numbers]");
    // Exact id wins; a future cascade size infers nvidia only and
    // must not claim the 14B local profile.
    expect(resolveHarness("ollama/nemotron-cascade-14b:latest").id).toBe("nemotron-cascade-14b");
    expect(resolveHarness("nemotron-cascade-32b").id).not.toBe("nemotron-cascade-14b");
    expect(resolveHarness("nemotron").id).toBe("nemotron-3-ultra");
    const m4 = resolveHarness("minimax-m4");
    expect(m4.notes).toContain("Agent Arena #1 open at 1,194 pts");
    expect(m4.notes).toContain("[secondary]");
    expect(m4.notes).toContain("bench only on a served route");
  });

  test("matrix evidence refresh 2026-12-10: ergo/glm-5.4/step-5 dated tiers", () => {
    const ergo = resolveHarness("ergo-1.0");
    expect(ergo.evalStatus).toBe("smoke-passed");
    expect(ergo.notes).toContain("DeepSWE 74.2 [maker]");
    expect(ergo.notes).toContain("141K out/task");
    expect(ergo.notes).toContain("maker score never tunes");
    // Verbosity shaping target: tighter than the 10k mid-cloud default.
    expect(ergo.toolOutput.headTailChars).toBe(6_000);
    expect(ergo.toolOutput.headTailChars).toBeLessThan(10_000);
    expect(resolveHarness("amazon-ergo").id).toBe("ergo-1.0");
    expect(resolveHarness("ergo-2.0").id).not.toBe("ergo-1.0");
    const glm = resolveHarness("glm-5.4");
    expect(glm.family).toBe("zhipu-glm");
    expect(glm.evalStatus).toBe("smoke-passed");
    expect(glm.notes).toContain("Loop Transformer flagship");
    expect(glm.notes).toContain("GLM Coding Plan [maker/plan tier]");
    expect(glm.notes).toContain("not a benchmark score");
    expect(resolveHarness("glm").id).not.toBe("glm-5.4");
    const step = resolveHarness("step-5");
    expect(step.family).toBe("stepfun");
    expect(step.evalStatus).toBe("smoke-passed");
    expect(step.notes).toContain("Evidence refresh 2026-12-10");
    expect(step.notes).toContain("$1/$2.70 per Mtok confirmed [maker pricing tier]");
    expect(step.notes).toContain("price is not a score");
    expect(resolveHarness("stepfun/step-5").id).toBe("step-5");
    expect(resolveHarness("step-6").id).not.toBe("step-5");
    for (const p of [ergo, glm, step]) expect(validateProfile(p)).toEqual([]);
  });

  test("RA's configured lanes resolve to their families", () => {
    expect(resolveHarness("ollama-lan/qwen3.8:latest").id).toBe("qwen3.8-27b");
    expect(resolveHarness("gpt-5.6-sol").id).toBe("gpt-5.6-sol");
    expect(resolveHarness("gemini-3.5-flash").id).toBe("gemini-4-neon");
  });

  test("P4.3 slice 1 resolution: new longest-match pins win over family catch-alls", () => {
    expect(resolveHarness("gpt-6-luna").id).toBe("gpt-6-luna");
    expect(resolveHarness("gpt-5.6-luna").id).toBe("gpt-5.6-luna");
    expect(resolveHarness("glm-5.3").id).toBe("glm-5.3");
    expect(resolveHarness("glm-5.3-flash").id).toBe("glm-5.3-flash");
    expect(resolveHarness("glm-5.4").id).toBe("glm-5.4");
    expect(resolveHarness("hy4").id).toBe("hy4");
    expect(resolveHarness("hy4-flash").id).toBe("hy4-flash");
    expect(resolveHarness("muse-spark-1.3").id).toBe("muse-spark-1.3");
    expect(resolveHarness("muse-spark-1.1").id).toBe("muse-spark-1.1");
    expect(resolveHarness("grok-build-0.1").id).toBe("grok-build-0.1");
    expect(resolveHarness("grok-4.7").id).toBe("grok-4.7");
    expect(resolveHarness("codestral-2508").id).toBe("codestral-2508");
    expect(resolveHarness("deepseek-v3.2").id).toBe("deepseek-v3.2");
    expect(resolveHarness("ollama/llama3.1:8b").id).toBe("llama3.1-8b");
    expect(resolveHarness("ollama/deepseek-r1:14b").id).toBe("deepseek-r1-14b");
    expect(resolveHarness("ollama/gemma4:e4b").id).toBe("gemma4-e4b");
    expect(resolveHarness("ollama/qwen3:8b").id).toBe("qwen3-8b");
    expect(resolveHarness("ollama/qwen2.5-coder:7b").id).toBe("qwen2.5-coder-7b");
    expect(resolveHarness("qwen3.8-flash").id).toBe("qwen3.8-flash");
    expect(resolveHarness("nemotron-3-ultra-550b").id).toBe("nemotron-3-ultra");
  });

  test("P4.3 slice 3 resolution: checkpoint/snapshot lanes and new families win their pins", () => {
    expect(resolveHarness("deepseek-v4.1-flash-1017").id).toBe("deepseek-v4.1-flash-1017");
    expect(resolveHarness("deepseek-v4.1-flash").id).toBe("deepseek-v4.1-flash");
    expect(resolveHarness("deepseek-v4-flash").id).toBe("deepseek-v4-flash");
    expect(resolveHarness("deepseek-v4-flash-0420").id).toBe("deepseek-v4-flash-0420");
    expect(resolveHarness("deepseek-v4-flash-0731").id).toBe("deepseek-v4-flash-0731");
    expect(resolveHarness("stepfun/step-5").id).toBe("step-5");
    expect(resolveHarness("gpt-5").id).toBe("gpt-5");
    expect(resolveHarness("gpt-5.5").id).toBe("gpt-5.5");
    expect(resolveHarness("o3-pro").id).toBe("o3-pro");
    expect(resolveHarness("kimi-k2").id).toBe("kimi-k2");
    expect(resolveHarness("kimi-k2.5").id).toBe("kimi-k2.5");
    expect(resolveHarness("qwen3.8-flash-next").id).toBe("qwen3.8-flash-next");
    expect(resolveHarness("qwen3.8-flash").id).toBe("qwen3.8-flash");
    expect(resolveHarness("ollama/llama3.2:3b").id).toBe("llama3.2-3b");
    expect(resolveHarness("ollama/mistral:7b").id).toBe("mistral-7b");
    expect(resolveHarness("ollama/gpt-oss:120b").id).toBe("gpt-oss-120b");
    expect(resolveHarness("ollama/gpt-oss:20b").id).toBe("gpt-oss-20b");
    expect(resolveHarness("laguna-s-2.1").family).toBe("poolside");
    expect(resolveHarness("ornith-1.5-397b").family).toBe("ornith");
    expect(resolveHarness("step-5").family).toBe("stepfun");
  });

  test("all 100 carry smoke-passed; inferred profiles stay provisional", () => {
    for (const p of HARNESS_PROFILES) expect(p.evalStatus).toBe("smoke-passed");
    expect(resolveHarness("ollama/some-new-model:7b").evalStatus).toBe("provisional");
  });

  test("unknown models get a labelled inferred profile, never a crash", () => {
    const p = resolveHarness("ollama/some-new-model:7b");
    expect(p.tier).toBe("local-small");
    expect(p.notes).toContain("Inferred");
    expect(validateProfile(p)).toEqual([]);
    const cloud = resolveHarness("acme/unknown-frontier-pro");
    expect(validateProfile(cloud)).toEqual([]);
  });
});

describe("pressure thresholds", () => {
  test("fire at each profile's own watermarks", () => {
    for (const p of HARNESS_PROFILES) {
      expect(pressureState(p, 0)).toBe("ok");
      expect(pressureState(p, Math.floor(p.contextBudget * p.pressure.low) - 1)).toBe("ok");
      expect(pressureState(p, Math.ceil(p.contextBudget * p.pressure.low))).toBe("low");
      expect(pressureState(p, Math.ceil(p.contextBudget * p.pressure.critical))).toBe("critical");
    }
  });
});

describe("repair machinery", () => {
  const strict = resolveHarness("gpt-5.5"); // openai family: strict
  const aggressive = resolveHarness("qwen3-coder:30b");

  test("strict repairs clean encodings and rejects garbage", () => {
    expect(strict.toolCall.repair).toBe("strict");
    expect(repairToolCall('{"name":"read","arguments":{"path":"a.ts"}}', strict).text).toStartWith("READ");
    expect(repairToolCall("not a tool call at all", strict).ok).toBe(false);
    expect(repairToolCall("{'name':'read','arguments':{'path':'a.ts'}}", strict).ok).toBe(false);
  });

  test("TOOL: header dialect repairs at every level (nemotron wave rows)", () => {
    // NVIDIA wave 2026-12-11: nemotron pro-py-parser 0/3 emitted this
    // shape verbatim; it must become a READ, not an edit-format-reject.
    const raw = '\nTOOL: READ\n{"path": "/tmp/ra-bench-pro-py-parser-x/parser.py"}';
    for (const p of [strict, aggressive]) {
      const r = repairToolCall(raw, p);
      expect(r.ok).toBe(true);
      expect(r.text).toStartWith("READ /tmp/ra-bench-pro-py-parser-x/parser.py");
      expect(r.repairs).toContain("tool-header");
    }
    // Unknown tool under the header still falls through unexecuted.
    expect(repairToolCall('TOOL: TELEPORT\n{"path":"a.ts"}', aggressive).ok).toBe(false);
  });

  test("markdown-bold verb headers repair at lenient+, not strict (qwen4 wave rows)", () => {
    const lenient = resolveHarness("kimi-k3.1-pro"); // mid-cloud: lenient
    expect(lenient.toolCall.repair).toBe("lenient");
    const read = repairToolCall("**READ** inventory.py", lenient);
    expect(read.ok).toBe(true);
    expect(read.text).toStartWith("READ inventory.py");
    expect(read.repairs).toContain("bold-verb-header");
    const bash = repairToolCall("**BASH**\n```\ncd /tmp/ra-bench-tb-checksum-manifest && ls\n```", lenient);
    expect(bash.ok).toBe(true);
    expect(bash.text).toStartWith("BASH cd /tmp/ra-bench-tb-checksum-manifest");
    // Strict keeps rejecting the leakage shape; prose stays unexecuted.
    expect(repairToolCall("**READ** inventory.py", strict).ok).toBe(false);
    expect(repairToolCall("**NOTE** just thinking out loud", lenient).ok).toBe(false);
  });

  test("aggressive repairs single-quotes and truncation, still rejects unknown tools", () => {
    expect(aggressive.toolCall.repair).toBe("aggressive");
    expect(repairToolCall("{'name':'read','arguments':{'path':'a.ts'}}", aggressive).text).toStartWith("READ");
    expect(repairToolCall('{"name":"read","arguments":{"path":"a.ts"', aggressive).text).toStartWith("READ");
    expect(repairToolCall('{"name":"teleport","arguments":{}}', aggressive).ok).toBe(false);
  });
});

describe("iteration-2 profile repairs (NVIDIA wave evidence)", () => {
  test("kimi-k3.1-pro: transient-retry raise for 503 timeout deaths", () => {
    const kimi = resolveHarness("nvidia/moonshotai/kimi-k3.1-pro");
    expect(kimi.id).toBe("kimi-k3.1-pro");
    expect(kimi.retry.maxAttempts).toBe(5);
    expect(kimi.latencyTier).toBe("slow");
    // Tool failures were 0/80 in the wave: repair strategy unchanged.
    expect(kimi.toolCall.repair).toBe("lenient");
  });

  test("minimax-m3.1-flash: search-replace pacing, TB persistence kept", () => {
    const mm = resolveHarness("nvidia/minimaxai/minimax-m3.1-flash");
    expect(mm.id).toBe("minimax-m3.1-flash");
    expect(mm.editFormat).toBe("search-replace");
    expect(mm.latencyTier).toBe("slow");
    // TB gain mechanism (540 attempts) must survive the pacing fix.
    expect(mm.retry.selfReview).toBe("always");
    expect(mm.toolCall.repair).toBe("aggressive");
    expect(mm.retry.maxAttempts).toBe(3);
  });

  test("laguna-s-2.1: token discipline without touching working repair", () => {
    const lag = resolveHarness("nvidia/poolside/laguna-xs-2.1");
    expect(lag.id).toBe("laguna-s-2.1");
    expect(lag.toolOutput.headTailChars).toBe(5_000);
    expect(lag.contextBudget).toBe(96_000);
    expect(lag.pressure).toEqual({ low: 0.6, critical: 0.85 });
    expect(lag.retry.selfReview).toBe("on-failure");
    expect(lag.editFormat).toBe("search-replace");
    // 2 tool failures / 420 attempts in the wave: repair was not the defect.
    expect(lag.toolCall.repair).toBe("aggressive");
  });

  test("nemotron-3-ultra: aggressive repair for non-native dialects", () => {
    const nem = resolveHarness("nvidia/nvidia/nemotron-3-ultra-550b-a55b");
    expect(nem.id).toBe("nemotron-3-ultra");
    expect(nem.toolCall.repair).toBe("aggressive");
    expect(nem.toolCall.maxRepairAttempts).toBe(3);
    // The exact wave shape now executes under the repaired profile.
    const r = repairToolCall('\nTOOL: READ\n{"path": "/tmp/ra-bench-pro-py-parser-x/parser.py"}', nem);
    expect(r.ok).toBe(true);
    expect(r.text).toStartWith("READ");
  });
});

describe("edit machinery", () => {
  const file = "const x = 1;\n";

  test("search-replace applies unique blocks, rejects ambiguous/missing", () => {
    expect(applyEdit(file, "<<<<<<< OLD\nconst x = 1;\n=======\nconst x = 2;\n>>>>>>> NEW", "search-replace").content).toBe("const x = 2;\n");
    expect(applyEdit("x\nx\n", "<<<<<<< OLD\nx\n=======\ny\n>>>>>>> NEW", "search-replace").ok).toBe(false);
  });

  test("diff verifies context; whole-file rejects diff payloads", () => {
    expect(applyEdit(file, "@@ -1,1 +1,1 @@\n-const x = 1;\n+const x = 2;", "diff").content).toBe("const x = 2;\n");
    expect(applyEdit(file, "@@ -1,1 +1,1 @@\n-const y = 9;\n+const x = 2;", "diff").ok).toBe(false);
    expect(applyEdit(file, "@@ -1,1 +1,1 @@\n-const x = 1;\n+const x = 2;", "whole-file").ok).toBe(false);
  });
});

describe("smoke gate", () => {
  test("all 133 profiles pass the offline gate", () => {
    const report = runHarnessSmoke();
    expect(report.totals.profiles).toBe(133);
    expect(report.totals.failed).toBe(0);
    expect(report.ok).toBe(true);
    for (const p of report.profiles) expect(p.failures).toEqual([]);
  });

  test("a corrupted profile fails the gate (negative control)", () => {
    const broken = { ...resolveHarness("claude-opus-5.5"), contextBudget: 10 };
    const result = smokeProfile(broken);
    expect(result.failed).toBeGreaterThan(0);
  });
});

describe("ra harness CLI", () => {
  const run = (...argv: string[]) =>
    spawnSync(process.execPath, [CLI, "harness", ...argv], { encoding: "utf-8" });

  test("list prints 133 profiles; --json is parseable", () => {
    const text = run("list");
    expect(text.status).toBe(0);
    expect(text.stdout).toContain("133 profiles");
    const json = run("list", "--json");
    expect(JSON.parse(json.stdout).profiles.length).toBe(133);
  });

  test("resolve maps a model id to its profile; missing arg exits 2 (usage)", () => {
    const ok = run("resolve", "ollama-lan/qwen3.8:latest");
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("qwen3.8-27b");
    expect(run("resolve").status).toBe(2);
    expect(run("bogus").status).toBe(2);
  });

  test("smoke exits 0 and reports PASS", () => {
    const r = run("smoke");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("FeverBug harness smoke: PASS");
    const json = run("smoke", "--json");
    expect(JSON.parse(json.stdout).ok).toBe(true);
  });
});

describe("W1-m matrix entry bounds (2026-12-25)", () => {
  const giant = "x".repeat(100_000);

  test("junk/giant model ids degrade bounded, never throw or echo whole", () => {
    expect(bareModelId(null as never)).toBe("");
    expect(bareModelId(giant).length).toBe(PROFILE_ID_MAX_CHARS);
    expect(bareModelId(giant)).toContain("[truncated: 100000 chars exceeds the 512-char cap]");
    expect(bareModelId("x".repeat(512))).toBe("x".repeat(512)); // at-cap unchanged, no marker
    expect(bareModelId("x".repeat(513))).toContain("[truncated: 513 chars exceeds the 512-char cap]");
    expect(resolveHarness(null as never).id).toBe("unknown");
    const inferred = resolveHarness(giant);
    expect(inferred.id.length).toBeLessThanOrEqual(PROFILE_ID_MAX_CHARS);
    expect(inferred.model.length).toBeLessThanOrEqual(PROFILE_ID_MAX_CHARS);
    expect(inferred.aliases[0]!.length).toBeLessThanOrEqual(PROFILE_ID_MAX_CHARS);
    expect(validateProfile(inferred)).toEqual([]);
    const warning = unknownModelWarning(giant)!;
    expect(warning.length).toBeLessThan(1_000);
    expect(warning).toContain("truncated");
    expect(unknownModelWarning(null as never)).toContain("no harness profile matches ''");
    // Valid resolution unchanged.
    expect(resolveHarness("codder/claude-sonnet-5-5").id).toBe("claude-sonnet-5.5");
  });

  test("junk registries are skipped, not crashed on or matched", () => {
    expect(resolveHarnessDetailed("gpt", null as never).source).toBe("inferred");
    expect(resolveHarnessDetailed("gpt", [null, {}, { id: 1, aliases: "gpt" }] as never).source).toBe("inferred");
    const evil = { ...genericProfile(), id: "evil", aliases: ["", 123, null, giant] };
    expect(resolveHarnessDetailed("zzz-unknown", [evil] as never).source).toBe("inferred");
  });

  test("registry is frozen and nested defaults are not shared", () => {
    expect(Object.isFrozen(HARNESS_PROFILES)).toBe(true);
    expect(Object.isFrozen(HARNESS_PROFILES[0])).toBe(true);
    expect(Object.isFrozen(HARNESS_PROFILES[0]!.pressure)).toBe(true);
    expect(() => { (listHarnessProfiles()[0] as { id: string }).id = "HACKED"; }).toThrow();
    expect(HARNESS_PROFILES[0]!.id).not.toBe("HACKED");
    const a = genericProfile();
    a.pressure.low = 0.01;
    a.retry.maxAttempts = 9;
    expect(genericProfile().pressure.low).toBe(0.72);
    expect(genericProfile().retry.maxAttempts).toBe(3);
    const defaults = mergedProfileDefaults("generic", "mid-cloud");
    (defaults.pressure as { low: number }).low = 0.01;
    expect(mergedProfileDefaults("generic", "mid-cloud").pressure?.low).toBe(0.72);
    expect(mergedProfileDefaults("__proto__", "junk" as never)).toEqual({});
  });

  test("validateProfile names junk instead of throwing or passing NaN", () => {
    expect(validateProfile(null as never)).toEqual(["profile must be an object"]);
    expect(validateProfile({} as never).length).toBeGreaterThan(5);
    const g = genericProfile();
    const nan = validateProfile({
      ...g, contextBudget: Number.NaN, contextWindow: Number.NaN,
      temperature: Number.NaN,
      roles: { planner: Number.NaN, builder: Infinity, critic: -1, scout: 99 },
    });
    expect(nan.join(" ")).toContain("contextBudget");
    expect(nan.join(" ")).toContain("temperature");
    expect(nan.join(" ")).toContain("roles.planner");
    const huge = validateProfile({
      ...g, id: giant, notes: giant,
      aliases: Array(10_000).fill(giant),
      retry: { ...g.retry, maxAttempts: 1e15 },
    });
    expect(huge.length).toBeLessThan(10);
    expect(huge.join(" ")).not.toContain(giant);
    expect(validateProfile({ ...g, tier: "junk" as never }).join(" ")).toContain("tier must be one of");
    const circular: Record<string, unknown> = { ...g };
    circular.self = circular;
    expect(validateProfile(circular as never).join(" ")).toContain("circular");
    expect(validateProfile(g)).toEqual([]);
    for (const p of HARNESS_PROFILES) expect(validateProfile(p)).toEqual([]);
  });

  test("pressure/bestRole/describe fail safe on junk", () => {
    const g = genericProfile();
    expect(pressureState(g, 0)).toBe("ok");
    expect(pressureState(g, Number.NaN)).toBe("critical");
    expect(pressureState(null as never, 10)).toBe("critical");
    expect(pressureState({ ...g, pressure: { low: Number.NaN, critical: Number.NaN } }, g.contextBudget)).toBe("critical");
    expect(bestRole(null as never)).toBe("builder");
    expect(bestRole({ ...g, roles: { planner: Number.NaN, builder: Number.NaN, critic: 5, scout: 0 } })).toBe("critic");
    expect(describeCheckpoint(null as never)).toBe("unknown");
    expect(describeCheckpoint({ checkpoint: { tag: giant } } as never).length).toBeLessThan(600);
  });

  test("source surgery renders bounded or refuses by name", () => {
    const g = genericProfile();
    expect(renderProfileCall(g)).toContain('profile("generic"');
    expect(() => renderProfileCall(null as never)).toThrow("renderProfileCall:");
    expect(() => renderProfileCall({ ...g, aliases: Array(10_000).fill(giant) })).toThrow("renderProfileCall:");
    expect(() => renderProfileCall({ ...g, temperature: Number.NaN })).toThrow("non-finite");
    expect(() => renderProfileCall({ ...g, notes: giant })).toThrow("exceeds");
    expect(profilePatchDiff(null as never)).toEqual({});
    const circular: Record<string, unknown> = { ...g };
    circular.notes = circular;
    expect(() => profilePatchDiff(circular as never)).not.toThrow();
    expect(locateProfileCall(null as never, "x")).toBeNull();
    expect(locateProfileCall('profile("x", {})', giant)).toBeNull();
    expect(locateProfileCall('profile("x", { notes: "a)b" })', "x")?.text).toContain("a)b");
  });
});
