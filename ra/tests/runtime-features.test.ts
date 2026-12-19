// tests/runtime-features.test.ts — local degraded-load warning
// (ROADMAP 796, meta-watch 2026-12-18): profiles declare required
// runtime features stock local servers silently drop (Sabi
// Noema-1.5 LoopRes class); doctor discovery + agent bind warn BY
// NAME, operator verification silences by name, no-feature and
// cloud runs are unchanged. Recorded/mocked lanes only.

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendRuntimeFeatureWarning,
  assessRuntimeFeatures,
  runtimeFeatureRequirements,
  verifiedRuntimeFeatures,
} from "../src/harness/runtime-features.ts";
import {
  formatProfile,
  listHarnessProfiles,
  resolveHarness,
  validateProfile,
  type HarnessProfile,
} from "../src/harness/matrix.ts";
import { buildResolvedConfig, formatResolvedConfig } from "../src/harness/resolved-config.ts";
import { runTaskAgent } from "../src/agent.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

const sabi = () => resolveHarness("sabi-noema-1.5");

describe("profile declaration + validation", () => {
  test("sabi-noema-1.5 declares loopres-second-pass; registry validates", () => {
    const p = sabi();
    expect(p.id).toBe("sabi-noema-1.5");
    expect(p.requiredRuntimeFeatures?.map((r) => r.feature)).toEqual(["loopres-second-pass"]);
    expect(p.requiredRuntimeFeatures?.[0]?.degraded).toContain("third of compute");
    expect(p.requiredRuntimeFeatures?.[0]?.verify).toContain("loopres = R=2");
    for (const profile of listHarnessProfiles()) {
      expect(validateProfile(profile)).toEqual([]);
    }
    expect(formatProfile(p)).toContain("requires runtime feature loopres-second-pass");
  });

  test("bare noema-1.5 namesake does not inherit the requirement", () => {
    expect(resolveHarness("noema-1.5").requiredRuntimeFeatures).toBeUndefined();
  });

  test("validateProfile refuses hostile requirement rows by name", () => {
    const base = sabi();
    const bad = (rows: unknown) =>
      validateProfile({ ...base, requiredRuntimeFeatures: rows } as HarnessProfile).join(";");
    expect(bad([])).toContain("1..4");
    expect(bad([{ feature: "LoopRes!", degraded: "x", verify: "y" }])).toContain(".feature");
    expect(bad([{ feature: "ok-slug", degraded: "", verify: "y" }])).toContain(".degraded");
    expect(bad([{ feature: "ok-slug", degraded: "x", verify: " " }])).toContain(".verify");
    expect(bad([
      { feature: "dup", degraded: "x", verify: "y" },
      { feature: "dup", degraded: "x", verify: "y" },
    ])).toContain("duplicates");
    expect(bad(Array.from({ length: 5 }, (_, i) => ({ feature: `f-${i}`, degraded: "x", verify: "y" })))).toContain("1..4");
  });
});

describe("assessRuntimeFeatures", () => {
  test("stock local serve warns by name (model, feature, degradation, verify step)", () => {
    const a = assessRuntimeFeatures({ profile: sabi(), model: "sabi-noema-1.5", lane: "local" });
    expect(a.verdict).toBe("warn-unverified");
    expect(a.warnings.length).toBe(1);
    expect(a.warnings[0]?.feature).toBe("loopres-second-pass");
    expect(a.warnings[0]?.reason).toContain("local degraded-load warning");
    expect(a.warnings[0]?.reason).toContain("sabi-noema-1.5");
    expect(a.warnings[0]?.reason).toContain("loopres-second-pass");
    expect(a.warnings[0]?.reason).toContain("RA_VERIFIED_RUNTIME_FEATURES=loopres-second-pass");
    expect(a.warnings[0]?.reason).toContain("under-rate");
  });

  test("operator-verified feature silences exactly that warning", () => {
    const a = assessRuntimeFeatures({
      profile: sabi(), model: "sabi-noema-1.5", lane: "local",
      verifiedFeatures: ["loopres-second-pass"],
    });
    expect(a).toEqual({ verdict: "ok", warnings: [], verified: ["loopres-second-pass"] });
  });

  test("no-feature profile and cloud lane are unchanged (no warnings)", () => {
    const plain = resolveHarness("qwen3-coder-30b");
    expect(assessRuntimeFeatures({ profile: plain, model: "qwen3-coder:30b", lane: "local" }))
      .toEqual({ verdict: "ok", warnings: [], verified: [] });
    expect(assessRuntimeFeatures({ profile: sabi(), model: "sabi-noema-1.5", lane: "cloud" }).warnings)
      .toEqual([]);
    expect(assessRuntimeFeatures({ profile: null, model: "x", lane: "local" }).verdict).toBe("ok");
  });

  test("hostile profile rows drop / sanitise, never smuggle escapes", () => {
    const hostile = {
      id: "evil\u001b[31m",
      requiredRuntimeFeatures: [
        { feature: "BAD SLUG", degraded: "x", verify: "y" },
        { feature: "ok-feature", degraded: "gone\u001b[2J" + "x".repeat(900), verify: "check\u0007 log" },
        { feature: "ok-feature", degraded: "dup", verify: "dup" },
        null,
        "nope",
      ],
    } as unknown as HarnessProfile;
    const rows = runtimeFeatureRequirements(hostile);
    expect(rows.length).toBe(1);
    expect(rows[0]?.degraded.length).toBeLessThanOrEqual(500);
    const a = assessRuntimeFeatures({ profile: hostile, model: "m\u001b[31m", lane: "local" });
    expect(a.warnings.length).toBe(1);
    expect(a.warnings[0]?.reason).not.toContain("\u001b");
    expect(a.warnings[0]?.reason).not.toContain("\u0007");
  });

  test("verifiedRuntimeFeatures parses slugs, drops hostile tokens, empty verifies nothing", () => {
    expect(verifiedRuntimeFeatures({})).toEqual([]);
    expect(verifiedRuntimeFeatures({ RA_VERIFIED_RUNTIME_FEATURES: "  " })).toEqual([]);
    expect(verifiedRuntimeFeatures({
      RA_VERIFIED_RUNTIME_FEATURES: "loopres-second-pass, Other-Feature $(evil) loopres-second-pass",
    })).toEqual(["loopres-second-pass", "other-feature"]);
  });
});

describe("resolved-config stamp", () => {
  test("required + unverified stamp; verified input clears unverified", async () => {
    const unverified = buildResolvedConfig({ servedModel: "sabi-noema-1.5", profile: sabi() });
    expect(unverified.context.requiredRuntimeFeatures).toEqual(["loopres-second-pass"]);
    expect(unverified.context.unverifiedRuntimeFeatures).toEqual(["loopres-second-pass"]);
    expect(formatResolvedConfig(unverified)).toContain("runtime features required: loopres-second-pass (unverified:");
    const verified = buildResolvedConfig({
      servedModel: "sabi-noema-1.5", profile: sabi(),
      verifiedRuntimeFeatures: ["loopres-second-pass"],
    });
    expect(verified.context.unverifiedRuntimeFeatures).toEqual([]);
    expect(formatResolvedConfig(verified)).toContain("(operator-verified)");
    // Generic-default selection must not mask the candidate hazard.
    const { resolveRunHarness } = await import("../src/harness/wiring.ts");
    const resolved = resolveRunHarness("sabi-noema-1.5", undefined, { evidence: [] });
    expect(resolved.profile.id).toBe("generic");
    const masked = buildResolvedConfig({
      servedModel: "sabi-noema-1.5", profile: resolved.profile, selection: resolved.selection,
    });
    expect(masked.context.requiredRuntimeFeatures).toEqual(["loopres-second-pass"]);
    expect(masked.context.unverifiedRuntimeFeatures).toEqual(["loopres-second-pass"]);
    const plain = buildResolvedConfig({ servedModel: "tiny", profile: resolveHarness("qwen3-coder-30b") });
    expect(plain.context.requiredRuntimeFeatures).toEqual([]);
    expect(formatResolvedConfig(plain)).not.toContain("runtime features required");
  });
});

// Agent bind against a fake local OpenAI-compat serve (recorded lane):
// the warning must land in the run record even though generic-default
// selection runs the generic harness for this unproven profile.
function startFakeLocal(modelId: string) {
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") {
        return Response.json({ data: [{ id: modelId, max_context_length: 131072 }] });
      }
      if (url.pathname === "/v1/chat/completions") {
        const payload = JSON.stringify({
          model: modelId,
          choices: [{ delta: { content: "DONE runtime feature test finished" } }],
          usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
        });
        return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://localhost:${server.port}/v1` };
}

async function runLocal(modelId: string, env: Record<string, string | undefined>) {
  const { server, url } = startFakeLocal(modelId);
  const cwd = mkdtempSync(join(tmpdir(), "ra-runtime-features-"));
  const prev = process.env.RA_VERIFIED_RUNTIME_FEATURES;
  if (env.RA_VERIFIED_RUNTIME_FEATURES === undefined) delete process.env.RA_VERIFIED_RUNTIME_FEATURES;
  else process.env.RA_VERIFIED_RUNTIME_FEATURES = env.RA_VERIFIED_RUNTIME_FEATURES;
  try {
    const config = {
      model: `fakelan/${modelId}`,
      small_model: `fakelan/${modelId}`,
      agent: { thoth: { model: `fakelan/${modelId}` } },
      provider: { fakelan: { options: { baseURL: url }, models: { [modelId]: { context: 131072 } } } },
      capability_router: { enabled: false },
      context: { adaptive: true, resume_limit: 0 },
    } as RaConfig;
    return await runTaskAgent("thoth", "Summarize the notes", config, { cwd }, {}, 4);
  } finally {
    if (prev === undefined) delete process.env.RA_VERIFIED_RUNTIME_FEATURES;
    else process.env.RA_VERIFIED_RUNTIME_FEATURES = prev;
    server.stop(true);
    rmSync(cwd, { recursive: true, force: true });
  }
}

describe("agent bind (fake local serve)", () => {
  test("sabi serve: run completes, degraded-load warning stamped in record", async () => {
    const result = await runLocal("sabi-noema-1.5", {});
    expect(result.output).toContain("runtime feature test finished");
    expect(result.context?.runtimeFeatureWarnings?.length).toBe(1);
    expect(result.context?.runtimeFeatureWarnings?.[0]).toContain("loopres-second-pass");
    expect(result.context?.runtimeFeatureWarnings?.[0]).toContain("local degraded-load warning");
  }, 20000);

  test("operator-verified env: no warning stamped", async () => {
    const result = await runLocal("sabi-noema-1.5", {
      RA_VERIFIED_RUNTIME_FEATURES: "loopres-second-pass",
    });
    expect(result.output).toContain("runtime feature test finished");
    expect(result.context?.runtimeFeatureWarnings).toBeUndefined();
  }, 20000);

  test("no-feature local model: record unchanged", async () => {
    const result = await runLocal("tiny", {});
    expect(result.output).toContain("runtime feature test finished");
    expect(result.context?.runtimeFeatureWarnings).toBeUndefined();
  }, 20000);
});

describe("fallback bind (fake local serve)", () => {
  // Primary tiny 500s; fallback sabi serves. The degraded-load
  // warning must fire at the fallback bind, not only primary bind.
  function startFailover() {
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/v1/models") {
          return Response.json({ data: [
            { id: "tiny", max_context_length: 131072 },
            { id: "sabi-noema-1.5", max_context_length: 131072 },
          ] });
        }
        if (url.pathname === "/v1/chat/completions") {
          const body = await req.json().catch(() => ({})) as { model?: string };
          if (body.model !== "sabi-noema-1.5") {
            return new Response("boom", { status: 500 });
          }
          const payload = JSON.stringify({
            model: "sabi-noema-1.5",
            choices: [{ delta: { content: "DONE runtime feature test finished" } }],
            usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
          });
          return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, {
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        return new Response("not found", { status: 404 });
      },
    });
    return { server, url: `http://localhost:${server.port}/v1` };
  }

  async function runFailover(env: Record<string, string | undefined>) {
    const { server, url } = startFailover();
    const cwd = mkdtempSync(join(tmpdir(), "ra-runtime-features-fb-"));
    const prev = process.env.RA_VERIFIED_RUNTIME_FEATURES;
    if (env.RA_VERIFIED_RUNTIME_FEATURES === undefined) delete process.env.RA_VERIFIED_RUNTIME_FEATURES;
    else process.env.RA_VERIFIED_RUNTIME_FEATURES = env.RA_VERIFIED_RUNTIME_FEATURES;
    try {
      const config = {
        model: "fakelan/tiny",
        small_model: "fakelan/tiny",
        agent: { thoth: { model: "fakelan/tiny" } },
        provider: { fakelan: { options: { baseURL: url }, models: { tiny: { context: 131072 }, "sabi-noema-1.5": { context: 131072 } } } },
        fallbacks: { models: { "fakelan/tiny": ["fakelan/sabi-noema-1.5"] } },
        capability_router: { enabled: false },
        context: { adaptive: true, resume_limit: 0 },
      } as RaConfig;
      return await runTaskAgent("thoth", "Summarize the notes", config, { cwd }, {}, 4);
    } finally {
      if (prev === undefined) delete process.env.RA_VERIFIED_RUNTIME_FEATURES;
      else process.env.RA_VERIFIED_RUNTIME_FEATURES = prev;
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  }

  test("failover onto degraded-load model warns + stamps record", async () => {
    const result = await runFailover({});
    expect(result.output).toContain("runtime feature test finished");
    expect(result.fallbacks?.length).toBe(1);
    expect(result.context?.runtimeFeatureWarnings?.length).toBe(1);
    expect(result.context?.runtimeFeatureWarnings?.[0]).toContain("loopres-second-pass");
  }, 20000);

  test("operator-verified feature: failover stamps no warning", async () => {
    const result = await runFailover({ RA_VERIFIED_RUNTIME_FEATURES: "loopres-second-pass" });
    expect(result.output).toContain("runtime feature test finished");
    expect(result.context?.runtimeFeatureWarnings).toBeUndefined();
  }, 20000);
});

describe("cross-segment dedupe + budget-downshift rebind", () => {
  test("appendRuntimeFeatureWarning: once per run, hostile/cap bounded", () => {
    expect(appendRuntimeFeatureWarning(undefined, "warn A")).toEqual(["warn A"]);
    // Continuation/escalation segment re-bind: same reason, no re-stamp.
    expect(appendRuntimeFeatureWarning(["warn A"], "warn A")).toBeNull();
    // Rebind onto a different degraded model: distinct reason warns.
    expect(appendRuntimeFeatureWarning(["warn A"], "warn B")).toEqual(["warn A", "warn B"]);
    expect(appendRuntimeFeatureWarning([], "")).toBeNull();
    expect(appendRuntimeFeatureWarning([], "   ")).toBeNull();
    expect(appendRuntimeFeatureWarning(["warn A", 42 as never, ""], "warn B"))
      .toEqual(["warn A", "warn B"]);
    const full = Array.from({ length: 16 }, (_, i) => `warn ${i}`);
    expect(appendRuntimeFeatureWarning(full, "warn new")).toBeNull();
    expect(appendRuntimeFeatureWarning(full.slice(0, 15), "warn new")?.length).toBe(16);
  });

  test("budget downshift onto degraded-load local model warns by name", async () => {
    // Primary is a cloud model; session spend already past
    // budget.session_usd, so the run downshifts to small_model
    // (sabi on the fake local serve) before bind — the degraded-load
    // warning must fire for the downshifted serve, exactly once.
    const { server, url } = startFakeLocal("sabi-noema-1.5");
    const cwd = mkdtempSync(join(tmpdir(), "ra-runtime-features-ds-"));
    const home = mkdtempSync(join(tmpdir(), "ra-runtime-features-home-"));
    mkdirSync(join(home, ".ra"), { recursive: true });
    writeFileSync(join(home, ".ra", "usage.json"), JSON.stringify({
      "openai/gpt-5": { inputTokens: 1_000_000, outputTokens: 1_000_000 },
    }));
    const prevUsagePath = process.env.RA_USAGE_PATH;
    const prevVerified = process.env.RA_VERIFIED_RUNTIME_FEATURES;
    // Bun os.homedir() ignores runtime HOME swaps, so isolate the
    // spend ledger via RA_USAGE_PATH (usagePath override), not HOME.
    process.env.RA_USAGE_PATH = join(home, ".ra", "usage.json");
    delete process.env.RA_VERIFIED_RUNTIME_FEATURES;
    try {
      const config = {
        model: "fakecloud/big-cloud",
        small_model: "fakelan/sabi-noema-1.5",
        agent: { thoth: { model: "fakecloud/big-cloud" } },
        provider: {
          fakecloud: { options: { baseURL: "https://cloud.example.invalid/v1" } },
          fakelan: { options: { baseURL: url }, models: { "sabi-noema-1.5": { context: 131072 } } },
        },
        budget: { session_usd: 1 },
        capability_router: { enabled: false },
        context: { adaptive: true, resume_limit: 0 },
      } as RaConfig;
      const result = await runTaskAgent("thoth", "Summarize the notes", config, { cwd }, {}, 4);
      expect(result.output).toContain("runtime feature test finished");
      expect(result.context?.runtimeFeatureWarnings?.length).toBe(1);
      expect(result.context?.runtimeFeatureWarnings?.[0]).toContain("loopres-second-pass");
    } finally {
      if (prevUsagePath === undefined) delete process.env.RA_USAGE_PATH; else process.env.RA_USAGE_PATH = prevUsagePath;
      if (prevVerified === undefined) delete process.env.RA_VERIFIED_RUNTIME_FEATURES;
      else process.env.RA_VERIFIED_RUNTIME_FEATURES = prevVerified;
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }, 20000);
});
