// tests/hybrid-live-lane.test.ts — P7 live-lane fix (2026-12-07).
//
// The captain-fired live hybrid run produced 60 silent zero-token
// cells: arm configs inherited the base profile's agent.ptah model
// (ollama-cloud), env never propagated, and runLiveTask swallowed
// the throw in a bare catch. These tests drive the REAL live lane
// against a fake gateway on an external-classified loopback host
// (URL-external by the gateway rule, reachable offline)
// and prove:
//   (a) local-class-via-gateway completes cells in the local-only arm
//   (b) a URL-external local model is denied in OFFLINE with a named
//       policy-denial cellError (test D stays honest)
//   (c) the cloud-only arm actually makes cloud calls and passes
//   (d) a throwing provider surfaces provider cellErrors in rows +
//       summary — no silent catches anywhere in the live lane
// plus arm model pinning (agent.ptah / tier_models / small_model).

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { RaConfig } from "../../anubis/src/config.ts";
import { resolveRoleModel } from "../../anubis/src/router.ts";
import {
  armConfigFor,
  classifyCellError,
  formatHybridSummary,
  loadHybridTasks,
  runHybridLive,
} from "../src/bench/hybrid.ts";
import { ConfigError } from "../../anubis/src/config.ts";
import { PolicyDeniedError } from "../../anubis/src/provider-gateway.ts";
import { providerAuthError } from "../../anubis/src/provider-error.ts";

const TASK_IDS = ["tb-config-repair", "tb-csv-transform", "tb-dedupe", "tb-env-merge"];
const LOCAL_MODEL = "feverdream/local-code";
const CLOUD_MODEL = "feverdream/cloud-code";

/**
 * URL host of the fake gateway. classifyEndpoint matches the raw URL
 * string, so 127.1 stays URL-external (test b), while URL parsers
 * normalise it to 127.0.0.1, the one loopback address every OS assigns
 * (macOS cannot bind 127.0.0.2: EADDRNOTAVAIL, reported as EADDRINUSE).
 */
const GATEWAY_HOST = "127.1";

interface FakeLiveGateway {
  baseURL: string;
  calls: Array<{ model: string; taskId: string }>;
  stop: () => void;
}

/**
 * Fake gateway that solves bench tasks: parses the task id from the
 * scaffold prompt, writes the next unwritten expected file from the
 * task's reference solution, then DONE. Deterministic, offline.
 */
function startFakeLiveGateway(opts: { failChat?: number } = {}): FakeLiveGateway {
  const calls: FakeLiveGateway["calls"] = [];
  const tasks = new Map(loadHybridTasks("tb").map((t) => [t.meta.id, t]));
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") {
        return Response.json({ data: [{ id: "local-code" }, { id: "cloud-code" }] });
      }
      if (url.pathname !== "/v1/chat/completions") return new Response("not found", { status: 404 });
      const body = (await req.json()) as { model: string; messages: Array<{ role: string; content?: string }> };
      const text = body.messages.map((m) => m.content ?? "").join("\n");
      const taskId = /Task (tb-[a-z0-9-]+) /.exec(text)?.[1] ?? "unknown";
      calls.push({ model: body.model, taskId });
      if (opts.failChat) {
        return Response.json({ error: { message: "upstream exploded" } }, { status: opts.failChat });
      }
      const task = tasks.get(taskId);
      let reply = "DONE no task matched";
      if (task) {
        const next = task.meta.expectedFiles.find((f) => !text.includes(`WRITE ${f}`));
        if (next) {
          const content = readFileSync(join(task.dir, "solution", next), "utf-8");
          reply = `WRITE ${next}\n\`\`\`\n${content}\n\`\`\``;
        } else {
          reply = "DONE solution files written";
        }
      }
      const frame = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
      const sse =
        frame({ model: body.model, choices: [{ delta: { content: reply }, finish_reason: null }] }) +
        frame({ model: body.model, choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 200, completion_tokens: 40, total_tokens: 240 } }) +
        "data: [DONE]\n\n";
      return new Response(sse, { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  return { baseURL: `http://${GATEWAY_HOST}:${server.port}/v1`, calls, stop: () => server.stop(true) };
}

function gatewayConfig(baseURL: string): RaConfig {
  const real = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "anubis", "ra.json"), "utf-8")) as RaConfig;
  const cfg = structuredClone(real) as RaConfig & { provider: Record<string, { options: { baseURL: string } }> };
  cfg.provider.feverdream!.options.baseURL = baseURL;
  return cfg as RaConfig;
}

/** The fake gateway must bypass the VM egress proxy: NO_PROXY is matched against the parsed hostname (127.1 → 127.0.0.1). */
async function withNoProxy<T>(fn: () => Promise<T>): Promise<T> {
  const saved = { no_proxy: process.env.no_proxy, NO_PROXY: process.env.NO_PROXY };
  process.env.no_proxy = `${saved.no_proxy ?? ""},127.0.0.1`;
  process.env.NO_PROXY = `${saved.NO_PROXY ?? ""},127.0.0.1`;
  try {
    return await fn();
  } finally {
    if (saved.no_proxy === undefined) delete process.env.no_proxy; else process.env.no_proxy = saved.no_proxy;
    if (saved.NO_PROXY === undefined) delete process.env.NO_PROXY; else process.env.NO_PROXY = saved.NO_PROXY;
  }
}

describe("arm model pinning (live-lane root cause)", () => {
  test("arm config pins agent.ptah + tier_models + small_model over the inherited profile", () => {
    // Base config shaped like the captain's: active profile pins
    // agent.ptah to ollama-cloud — resolveRoleModel prefers it.
    const base = {
      model: "ollama-cloud/glm-5.2",
      small_model: "ollama-lan/qwen3:4b",
      agent: { ptah: { model: "ollama-cloud/glm-5.2" } },
      tier_models: { heavy: "ollama-cloud/glm-5.2", code: "ollama-cloud/glm-5.2" },
    } as unknown as RaConfig;
    for (const arm of ["local-only", "hybrid", "hybrid+experience"] as const) {
      const cfg = armConfigFor(arm, base, { localModel: LOCAL_MODEL, cloudModel: CLOUD_MODEL, verifyCommand: "true", experiencePath: "/tmp/exp.jsonl" });
      expect(resolveRoleModel("ptah", cfg as never).model).toBe(LOCAL_MODEL);
      expect(cfg.small_model).toBe(LOCAL_MODEL);
      expect((cfg as RaConfig & { tier_models: Record<string, string> }).tier_models.code).toBe(LOCAL_MODEL);
    }
    const cloudCfg = armConfigFor("cloud-only", base, { localModel: LOCAL_MODEL, cloudModel: CLOUD_MODEL, verifyCommand: "true", experiencePath: "/tmp/exp.jsonl" });
    expect(resolveRoleModel("ptah", cloudCfg as never).model).toBe(CLOUD_MODEL);
    expect(cloudCfg.small_model).toBe(CLOUD_MODEL);
    expect((cloudCfg as RaConfig & { tier_models: Record<string, string> }).tier_models.code).toBe(CLOUD_MODEL);
  });

  test("classifyCellError names the class by error type", () => {
    expect(classifyCellError(new PolicyDeniedError("offline mode: external provider call denied", "offline", "external")).class).toBe("policy-denial");
    expect(classifyCellError(providerAuthError("OLLAMA_API_KEY not set", "ollama-cloud")).class).toBe("provider");
    expect(classifyCellError(new ConfigError("bad config")).class).toBe("config");
    expect(classifyCellError(new Error("boom")).class).toBe("other");
    expect(classifyCellError("string failure").message).toBe("string failure");
  });
});

describe("hybrid live lane vs fake gateway (external-classified URL)", () => {
  test("(a)+(c) local-class-via-gateway completes local-only; cloud-only makes cloud calls", async () => {
    const gw = startFakeLiveGateway();
    try {
      const { summary, rows } = await withNoProxy(() =>
        runHybridLive({
          suite: "tb",
          localModel: LOCAL_MODEL,
          cloudModel: CLOUD_MODEL,
          config: gatewayConfig(gw.baseURL),
          env: { FEVERDREAM_TOKEN: "fake-token-for-tests" },
          taskIds: TASK_IDS,
          writeArtifacts: false,
          localEndpointClass: "local",
        }),
      );
      expect(summary.localEndpointClass).toBe("local");
      expect(summary.honesty.join(" ")).toContain("local-class-via-gateway");
      const byArm = (arm: string) => rows.filter((r) => r.arm === arm);
      // (a) local-only: cells ran, passed, no cell errors, gateway saw local model.
      for (const r of byArm("local-only")) {
        expect(r.cellError).toBeUndefined();
        expect(r.pass).toBe(true);
        expect(r.tokensIn).toBeGreaterThan(0);
        expect(r.localCalls).toBeGreaterThan(0);
        expect(r.cloudCalls).toBe(0);
      }
      expect(gw.calls.some((c) => c.model === "local-code")).toBe(true);
      // (c) cloud-only: cloud model actually called, cells pass, no local calls.
      for (const r of byArm("cloud-only")) {
        expect(r.cellError).toBeUndefined();
        expect(r.pass).toBe(true);
        expect(r.cloudCalls).toBeGreaterThan(0);
        expect(r.localCalls).toBe(0);
      }
      expect(gw.calls.some((c) => c.model === "cloud-code")).toBe(true);
      // Hybrid arms complete too.
      for (const r of [...byArm("hybrid"), ...byArm("hybrid+experience")]) {
        expect(r.cellError).toBeUndefined();
        expect(r.pass).toBe(true);
      }
      expect(formatHybridSummary(summary)).toContain("local-class-via-gateway");
    } finally {
      gw.stop();
    }
  }, 300_000);

  test("(b) URL-external local model is denied in OFFLINE with named policy-denial cellError", async () => {
    const gw = startFakeLiveGateway();
    try {
      const { summary, rows } = await withNoProxy(() =>
        runHybridLive({
          suite: "tb",
          localModel: LOCAL_MODEL,
          cloudModel: CLOUD_MODEL,
          config: gatewayConfig(gw.baseURL),
          env: { FEVERDREAM_TOKEN: "fake-token-for-tests" },
          taskIds: TASK_IDS,
          writeArtifacts: false,
          // no localEndpointClass: URL-derived → 127.1 is external
        }),
      );
      expect(summary.localEndpointClass).toBe("url-derived");
      const localOnly = rows.filter((r) => r.arm === "local-only");
      expect(localOnly.length).toBeGreaterThan(0);
      for (const r of localOnly) {
        expect(r.pass).toBe(false);
        expect(r.cellError?.class).toBe("policy-denial");
        expect(r.cellError?.message).toContain("offline");
        expect(r.deniedCloud).toBe(1);
        expect(r.externalCalls).toBe(0);
        expect(r.tokensIn).toBe(0);
      }
      const metrics = summary.metrics.find((m) => m.arm === "local-only")!;
      expect(metrics.cellErrors["policy-denial"]).toBe(localOnly.length);
      expect(formatHybridSummary(summary)).toContain("policy-denial×");
      // Hybrid arm (external allowed) still completes — denial is mode policy, not breakage.
      for (const r of rows.filter((r) => r.arm === "hybrid")) expect(r.pass).toBe(true);
    } finally {
      gw.stop();
    }
  }, 300_000);

  test("(d) throwing provider surfaces provider cellErrors in rows + summary", async () => {
    const gw = startFakeLiveGateway({ failChat: 500 });
    try {
      const { summary, rows } = await withNoProxy(() =>
        runHybridLive({
          suite: "tb",
          localModel: LOCAL_MODEL,
          cloudModel: CLOUD_MODEL,
          config: gatewayConfig(gw.baseURL),
          env: { FEVERDREAM_TOKEN: "fake-token-for-tests" },
          // 2 tasks (1 seed + 1 eval): provider-500 retry backoff makes
          // each cell slow; the class assertion needs only a few cells.
          taskIds: TASK_IDS.slice(0, 2),
          writeArtifacts: false,
          localEndpointClass: "local",
        }),
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) {
        expect(r.pass).toBe(false);
        expect(r.cellError?.class).toBe("provider");
        expect(r.cellError?.message.length).toBeGreaterThan(0);
      }
      for (const m of summary.metrics) {
        expect(m.cellErrors.provider).toBe(m.tasks);
        expect(m.firstCellError).toBeTruthy();
      }
      expect(formatHybridSummary(summary)).toContain("provider×");
    } finally {
      gw.stop();
    }
  }, 300_000);
});
