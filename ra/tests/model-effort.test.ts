// tests/model-effort.test.ts — P8 W1-B5 model/effort surface.
//
// Pins: user effort override wins over profile floors (labelled),
// standard defers to profile+role, effort reaches the provider
// request (fake gateway capture), model override re-resolves the
// harness and pins routing, unknown model names itself.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { effortFor, isEffortCeiling, isUserEffort, providerEffortParams, providerKindForProfile } from "../src/harness/wiring.ts";
import { resolveRunHarness } from "../src/harness/wiring.ts";
import { runTaskAgent } from "../src/agent.ts";
import { resolveIntelligence, validateIntelligenceBlock } from "../src/intelligence-config.ts";
import { validateConfigData } from "../src/config-cli.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

describe("effort mapping (unit)", () => {
  test("explicit low/high win over profile floors and are labelled", () => {
    const profile = resolveRunHarness("claude-sonnet-5.5", undefined, { experimental: true }).profile;
    const low = effortFor(profile, "builder", "low");
    expect(low.level).toBe("low");
    expect(low.label).toContain("user --effort");
    const high = effortFor(profile, "builder", "high");
    expect(high.level).toBe("high");
  });

  test("standard defers to profile+role defaults", () => {
    const profile = resolveRunHarness("claude-sonnet-5.5", undefined, { experimental: true }).profile;
    const std = effortFor(profile, "builder", "standard");
    const plain = effortFor(profile, "builder");
    expect(std.level).toBe(plain.level);
    expect(isUserEffort("low")).toBe(true);
    expect(isUserEffort("turbo")).toBe(false);
  });

  test("org ceiling clamps leverage floors and names the clamp", () => {
    const profile = resolveRunHarness("claude-opus-5.5", undefined, { experimental: true }).profile;
    const clamped = effortFor(profile, "planner", undefined, "medium");
    expect(clamped.level).toBe("medium");
    expect(clamped.clampedByCeiling).toBe(true);
    expect(clamped.requestedLevel).toBe("max");
    expect(clamped.ceiling).toBe("medium");
    expect(clamped.label).toContain("clamped by intelligence.effort_ceiling=medium");
    expect(clamped.label).toContain("requested max");
  });

  test("org ceiling caps user --effort too; under-ceiling runs are untouched", () => {
    const profile = resolveRunHarness("claude-sonnet-5.5", undefined, { experimental: true }).profile;
    const capped = effortFor(profile, "builder", "high", "low");
    expect(capped.level).toBe("low");
    expect(capped.clampedByCeiling).toBe(true);
    expect(capped.requestedLevel).toBe("high");
    const plain = effortFor(profile, "builder");
    const under = effortFor(profile, "builder", undefined, "max");
    expect(under.level).toBe(plain.level);
    expect(under.clampedByCeiling).toBe(false);
    expect(under.label).toBe(plain.label);
    expect(isEffortCeiling("medium")).toBe(true);
    expect(isEffortCeiling("turbo")).toBe(false);
  });

  test("ceiling config: validate names bad values and disagreeing spellings; resolve carries it", () => {
    expect(validateIntelligenceBlock({ effort_ceiling: "turbo" }).join(" ")).toContain("intelligence.effort_ceiling");
    expect(validateIntelligenceBlock({ effort_ceiling: "low", effortCeiling: "high" }).join(" ")).toContain("disagree");
    expect(validateIntelligenceBlock({ effortCeiling: "low" })).toEqual([]);
    const resolved = resolveIntelligence({ intelligence: { effort_ceiling: "low" } } as unknown as RaConfig);
    expect(resolved.effortCeiling).toBe("low");
    const none = resolveIntelligence({} as unknown as RaConfig);
    expect(none.effortCeiling).toBeUndefined();
  });

  test("config validate names profiles that exceed the ceiling", () => {
    const issues = validateConfigData({ intelligence: { effort_ceiling: "low" } }, "ra.json");
    const naming = issues.find((i) => i.key === "intelligence.effort_ceiling" && i.severity === "warning");
    expect(naming).toBeDefined();
    expect(naming!.message).toContain("claude-opus-5.5");
    const quiet = validateConfigData({ intelligence: { effort_ceiling: "max" } }, "ra.json");
    expect(quiet.some((i) => i.key === "intelligence.effort_ceiling")).toBe(false);
  });

  test("provider params carry the mapped effort per provider kind", () => {
    const profile = resolveRunHarness("claude-sonnet-5.5", undefined, { experimental: true }).profile;
    const eff = effortFor(profile, "builder", "high");
    const params = providerEffortParams(eff, providerKindForProfile(profile));
    expect(JSON.stringify(params)).toMatch(/effort|thinking|reasoning/);
  });
});

function sse(content: string, model?: string): Response {
  const payload = JSON.stringify({
    model,
    choices: [{ delta: { content } }],
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
  });
  return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
}

describe("effort + model on the wire (fake gateway)", () => {
  test("effort high appears in the provider request body", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "claude-sonnet-5.5" }] });
        const body = (await req.json()) as Record<string, unknown>;
        bodies.push(body);
        return sse("DONE ok", String(body.model ?? ""));
      },
    });
    const cwd = mkdtempSync(join(tmpdir(), "ra-effort-"));
    const config = {
      model: "fakelan/claude-sonnet-5.5",
      small_model: "fakelan/claude-sonnet-5.5",
      agent: { ptah: { model: "fakelan/claude-sonnet-5.5" } },
      provider: { fakelan: { options: { baseURL: `http://localhost:${server.port}/v1` }, models: { "claude-sonnet-5.5": { context: 200_000 } } } },
      capability_router: { enabled: false },
      context: { adaptive: false },
    } as unknown as RaConfig;
    try {
      await runTaskAgent("ptah", "say done", config, { cwd }, {}, { maxSteps: 2, effort: "high" });
      expect(bodies.length).toBeGreaterThan(0);
      expect(JSON.stringify(bodies[0])).toMatch(/reasoning_effort|thinking/);
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("org ceiling reaches the wire and the run record names the clamp", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "claude-sonnet-5.5" }] });
        const body = (await req.json()) as Record<string, unknown>;
        bodies.push(body);
        return sse("DONE ok", String(body.model ?? ""));
      },
    });
    const cwd = mkdtempSync(join(tmpdir(), "ra-ceiling-"));
    const config = {
      model: "fakelan/claude-sonnet-5.5",
      small_model: "fakelan/claude-sonnet-5.5",
      agent: { ptah: { model: "fakelan/claude-sonnet-5.5" } },
      provider: { fakelan: { options: { baseURL: `http://localhost:${server.port}/v1` }, models: { "claude-sonnet-5.5": { context: 200_000 } } } },
      capability_router: { enabled: false },
      context: { adaptive: false },
      intelligence: { effort_ceiling: "low" },
    } as unknown as RaConfig;
    try {
      const result = await runTaskAgent("ptah", "say done", config, { cwd }, {}, { maxSteps: 2, effort: "high" });
      expect(bodies.length).toBeGreaterThan(0);
      expect(JSON.stringify(bodies[0])).toContain("reasoning_effort");
      expect(JSON.stringify(bodies[0])).not.toContain('"reasoning_effort":"high"');
      expect(result.effort?.level).toBe("low");
      expect(result.effort?.clampedByCeiling).toBe(true);
      expect(result.effort?.requestedLevel).toBe("high");
      expect(result.effort?.ceiling).toBe("low");
      expect(result.effort?.decision).toContain("clamped by intelligence.effort_ceiling=low");
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("modelOverride pins the wire model and re-resolves the harness", async () => {
    const models: string[] = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "claude-sonnet-5.5" }, { id: "minimax-m2.5" }] });
        const body = (await req.json()) as { model?: string };
        models.push(String(body.model ?? ""));
        return sse("DONE ok", body.model);
      },
    });
    const cwd = mkdtempSync(join(tmpdir(), "ra-model-"));
    const config = {
      model: "fakelan/claude-sonnet-5.5",
      small_model: "fakelan/claude-sonnet-5.5",
      agent: { ptah: { model: "fakelan/claude-sonnet-5.5" } },
      provider: { fakelan: { options: { baseURL: `http://localhost:${server.port}/v1` }, models: { "claude-sonnet-5.5": { context: 200_000 }, "minimax-m2.5": { context: 200_000 } } } },
      capability_router: { enabled: false },
      context: { adaptive: false },
    } as unknown as RaConfig;
    try {
      const result = await runTaskAgent("ptah", "say done", config, { cwd }, {}, { maxSteps: 2, modelOverride: "fakelan/minimax-m2.5" });
      expect(models.every((m) => m === "minimax-m2.5")).toBe(true);
      expect(result.model).toContain("minimax");
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
