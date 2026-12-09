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
import { effortFor, isUserEffort, providerEffortParams, providerKindForProfile } from "../src/harness/wiring.ts";
import { resolveRunHarness } from "../src/harness/wiring.ts";
import { runTaskAgent } from "../src/agent.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

describe("effort mapping (unit)", () => {
  test("explicit low/high win over profile floors and are labelled", () => {
    const profile = resolveRunHarness("claude-sonnet-5.5").profile;
    const low = effortFor(profile, "builder", "low");
    expect(low.level).toBe("low");
    expect(low.label).toContain("user --effort");
    const high = effortFor(profile, "builder", "high");
    expect(high.level).toBe("high");
  });

  test("standard defers to profile+role defaults", () => {
    const profile = resolveRunHarness("claude-sonnet-5.5").profile;
    const std = effortFor(profile, "builder", "standard");
    const plain = effortFor(profile, "builder");
    expect(std.level).toBe(plain.level);
    expect(isUserEffort("low")).toBe(true);
    expect(isUserEffort("turbo")).toBe(false);
  });

  test("provider params carry the mapped effort per provider kind", () => {
    const profile = resolveRunHarness("claude-sonnet-5.5").profile;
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
