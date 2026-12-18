// tests/stationarity-ablation.test.ts — P11.3 residual: stationarity
// as a one-variable ablation kind (grok-build delta). Planner moves
// exactly its declared fields, resolved-config stamps the bound,
// bench seam carries it, and the agent loop enforces it live via a
// local watchdog when intelligence is unconfigured (no mentor
// escalation, no extra model call). Recorded/mocked lanes only.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { join } from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { runTaskAgent } from "../src/agent.ts";
import {
  resolveStationarity,
  stationarityThreshold,
  STATIONARITY_DEFAULT,
} from "../src/stationarity.ts";
import { StallTracker, toolSignatureOf } from "../src/stall-detector.ts";
import {
  armRunConfig,
  parseAblationValue,
  planAblation,
  validateAblation,
} from "../src/harness/ablation.ts";
import { buildResolvedConfig } from "../src/harness/resolved-config.ts";
import { genericProfile } from "../src/harness/matrix.ts";
import {
  buildScaffold,
  loadBenchMeta,
  recordedLane,
  resolveScaffoldPolicies,
  runBench,
  scaffoldPoliciesFromArmRunConfig,
  scaffoldPolicyRunOptions,
  scaffoldPolicySuffix,
  SCAFFOLD_VERSION,
  type BenchLane,
  type Scaffold,
} from "../src/bench/run.ts";
import { loadSuite } from "../src/bench/tasks.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

const TASKS_ROOT = join(import.meta.dir, "..", "..", "benchmarks", "tasks");
const task = loadSuite("tb", TASKS_ROOT).find((t) => t.meta.id === "tb-dedupe")!;

describe("resolveStationarity", () => {
  test("unset stays unset; bounds and off pass through", () => {
    expect(resolveStationarity(undefined)).toBeUndefined();
    expect(resolveStationarity(2)).toBe(2);
    expect(resolveStationarity(STATIONARITY_DEFAULT)).toBe(8);
    expect(resolveStationarity(256)).toBe(256);
    expect(resolveStationarity("off")).toBe("off");
    expect(stationarityThreshold("off")).toBe(Number.POSITIVE_INFINITY);
    expect(stationarityThreshold(4)).toBe(4);
  });

  test("hostile values refused by name, never clamped/coerced", () => {
    for (const bad of [0, 1, 257, -3, 2.5, NaN, Infinity, "8", "OFF", "", null, true, {}, [4], "x".repeat(10_000)]) {
      expect(() => resolveStationarity(bad)).toThrow(/Invalid stationarity/);
    }
    expect(() => resolveStationarity("banana")).toThrow(/banana.*2\.\.256.*"off"/);
  });

  test("tracker: explicit Infinity is off; hostile finite still falls back", () => {
    const sig = toolSignatureOf("READ", "notes.txt");
    const off = new StallTracker({ maxIdenticalSteps: Number.POSITIVE_INFINITY, maxNoProgressCycles: 99 });
    for (let i = 0; i < 20; i++) {
      expect(off.observe({ step: i, toolSignature: sig, mutations: 1 }).stalled).toBe(false);
    }
    const hostile = new StallTracker({ maxIdenticalSteps: 100000 });
    for (let i = 0; i < 7; i++) hostile.observe({ step: i, toolSignature: sig, mutations: 1 });
    expect(hostile.observe({ step: 8, toolSignature: sig, mutations: 1 }).trigger).toBe("stationarity");
  });
});

describe("stationarity ablation planner", () => {
  test("integer bound moves exactly settings.stationarity", () => {
    const plan = planAblation(armRunConfig("generic"), "stationarity", 4);
    if (!plan.ok) throw new Error(plan.errors.join("; "));
    expect(plan.changedFields).toEqual(["settings.stationarity"]);
    expect(plan.variant.stationarity).toBe(4);
    expect(plan.baseConfig.settings.stationarity).toBe("not-recorded");
    expect(plan.variantConfig.settings.stationarity).toBe(4);
    expect(plan.variantConfig.settings.disabledFeatures).not.toContain("stationarity");
    expect(plan.lane).toContain("recorded/mocked only");
  });

  test("off moves stationarity + derived disabledFeatures (declared group)", () => {
    const plan = planAblation(armRunConfig("generic"), "stationarity", "off");
    if (!plan.ok) throw new Error(plan.errors.join("; "));
    expect(plan.changedFields.sort()).toEqual(["settings.disabledFeatures", "settings.stationarity"]);
    expect(plan.variantConfig.settings.stationarity).toBe("off");
    expect(plan.variantConfig.settings.disabledFeatures).toContain("stationarity");
  });

  test("explicit default, bare/minimal arms, and CLI parse", () => {
    // 8 = explicit-default opt-in marker (base is not-recorded).
    expect(planAblation(armRunConfig("generic"), "stationarity", 8).ok).toBe(true);
    expect(planAblation(armRunConfig("bare"), "stationarity", 4).ok).toBe(true);
    expect(planAblation(armRunConfig("minimal"), "stationarity", "off").ok).toBe(true);
    expect(parseAblationValue("stationarity", "4")).toBe(4);
    expect(parseAblationValue("stationarity", "off")).toBe("off");
    expect(parseAblationValue("stationarity", "banana")).toBeNull();
    expect(parseAblationValue("stationarity", "-4")).toBeNull();
    expect(parseAblationValue("stationarity", "4.5")).toBeNull();
  });

  test("hostile / no-op / confounded refused by name", () => {
    for (const bad of [0, 1, 257, 2.5, "banana", "OFF", true] as const) {
      const plan = planAblation(armRunConfig("generic"), "stationarity", bad);
      expect(plan.ok).toBe(false);
      if (!plan.ok) expect(plan.errors.join(" ")).toMatch(/stationarity value must be/);
    }
    const base = { ...armRunConfig("generic"), stationarity: 4 as const };
    const noop = planAblation(base, "stationarity", 4);
    expect(noop.ok).toBe(false);
    if (!noop.ok) expect(noop.errors.join(" ")).toMatch(/no-op/);
    const confounded = { ...armRunConfig("generic"), stationarity: 4 as const, maxSteps: 48 };
    const verdict = validateAblation(armRunConfig("generic"), confounded, "stationarity");
    expect(verdict.ok).toBe(false);
    expect(verdict.violations.join(" ")).toMatch(/limits\.maxSteps/);
  });

  test("resolved-config: hostile input stamps not-recorded, never a bound", () => {
    const cfg = buildResolvedConfig({
      servedModel: "m", profile: genericProfile(),
      stationarity: "banana" as never,
    });
    expect(cfg.settings.stationarity).toBe("not-recorded");
    expect(cfg.settings.disabledFeatures).not.toContain("stationarity");
    const off = buildResolvedConfig({ servedModel: "m", profile: genericProfile(), stationarity: "off" });
    expect(off.settings.disabledFeatures).toContain("stationarity");
  });
});

describe("stationarity bench seam", () => {
  test("policies resolve, suffix, scaffold carry, bridge one-variable", () => {
    expect(resolveScaffoldPolicies({ stationarity: 4 })).toEqual({ stationarity: 4 });
    expect(resolveScaffoldPolicies({ stationarity: "off" })).toEqual({ stationarity: "off" });
    expect(resolveScaffoldPolicies({ stationarity: undefined })).toEqual({});
    for (const bad of [0, 1, 257, "banana", null, true, {}]) {
      expect(() => resolveScaffoldPolicies({ stationarity: bad })).toThrow(/Invalid stationarity/);
    }
    expect(scaffoldPolicySuffix({ stationarity: 4 })).toBe("+stationarity=4");
    expect(scaffoldPolicySuffix({ stationarity: "off" })).toBe("+stationarity=off");
    const scaffold = buildScaffold(task, genericProfile(), { stationarity: 4 });
    expect(scaffold.version).toBe(`${SCAFFOLD_VERSION}+stationarity=4`);
    expect(scaffold.stationarity).toBe(4);
    expect(scaffoldPolicyRunOptions(scaffold)).toEqual({ stationarity: 4 });
    expect(buildScaffold(task, genericProfile()).stationarity).toBeUndefined();
    // Bridge: variant yields exactly its one policy; base yields none.
    const plan = planAblation(armRunConfig("generic"), "stationarity", "off");
    if (!plan.ok) throw new Error(plan.errors.join("; "));
    expect(scaffoldPoliciesFromArmRunConfig(plan.variant)).toEqual({ stationarity: "off" });
    expect(scaffoldPoliciesFromArmRunConfig(armRunConfig("generic"))).toEqual({});
    expect(() => scaffoldPoliciesFromArmRunConfig(
      { ...armRunConfig("generic"), stationarity: "banana" as never },
    )).toThrow(/Invalid stationarity/);
    // Hand-built hostile scaffold refused before any lane/model call.
    expect(() => scaffoldPolicyRunOptions(
      { ...scaffold, stationarity: 0 as never } as Scaffold,
    )).toThrow(/Invalid stationarity/);
  });

  test("runBench recorded: stamps + resolved stationarity; unset not-recorded", async () => {
    async function recordedRun(policies?: { stationarity: number | "off" }) {
      const cwd = tmpTracker.dir("ra-stationarity-bench-");
      const seen: Scaffold[] = [];
      const inner = recordedLane();
      const lane: BenchLane = async (input) => { seen.push(input.scaffold); return inner(input); };
      const { summary, rows } = await runBench({
        suite: "tb", model: "recorded/qwen3-coder-30b", profileIds: ["generic"],
        runs: 1, taskIds: ["tb-dedupe"], lane, cwd, tasksRoot: TASKS_ROOT,
        statusPath: join(cwd, "eval-status.json"),
        now: () => new Date("2026-12-18T21:30:00Z"),
        ...(policies ? { scaffoldPolicies: policies } : {}),
      });
      const meta = loadBenchMeta(summary.runId, join(cwd, "benchmarks", "runs"));
      return { summary, rows, meta, seen };
    }
    const plain = await recordedRun();
    expect(plain.summary.resolvedConfigs!.generic!.settings.stationarity).toBe("not-recorded");
    expect(plain.summary.scaffoldPolicies).toBeUndefined();
    const opted = await recordedRun({ stationarity: "off" });
    expect(opted.summary.scaffoldVersion).toBe(`${SCAFFOLD_VERSION}+stationarity=off`);
    expect(opted.summary.scaffoldPolicies).toEqual({ stationarity: "off" });
    expect(opted.meta?.scaffoldPolicies).toEqual({ stationarity: "off" });
    expect(opted.rows[0]!.scaffoldPolicies).toEqual({ stationarity: "off" });
    expect(opted.seen[0]!.stationarity).toBe("off");
    const cfg = opted.summary.resolvedConfigs!.generic!;
    expect(cfg.settings.stationarity).toBe("off");
    expect(cfg.settings.disabledFeatures).toContain("stationarity");
  }, 60_000);
});

// ---- agent loop against a scripted fake provider ----

interface ChatBody { messages?: Array<{ role: string; content: string }> }

function startFake(script: string[]) {
  const bodies: ChatBody[] = [];
  let n = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "tiny" }] });
      if (url.pathname === "/v1/chat/completions") {
        bodies.push((await req.json()) as ChatBody);
        const step = script[Math.min(n, script.length - 1)]!;
        n++;
        const payload = JSON.stringify({
          model: "tiny",
          choices: [{ delta: { content: step } }],
          usage: { prompt_tokens: 800, completion_tokens: 100, total_tokens: 900 },
        });
        return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://localhost:${server.port}/v1`, bodies };
}

function config(url: string): RaConfig {
  return {
    model: "fakelan/tiny",
    small_model: "fakelan/tiny",
    agent: { thoth: { model: "fakelan/tiny" } },
    provider: { fakelan: { options: { baseURL: url }, models: { tiny: { context: 8192 } } } },
    capability_router: { enabled: false },
    context: { adaptive: true, resume_limit: 2, low_watermark: 0.5, critical_watermark: 0.8 },
  } as RaConfig;
}

const SCRIPT = ["READ notes.txt", "READ notes.txt", "READ notes.txt", "DONE summarized"];
const joined = (b: ChatBody) => b.messages!.map((m) => m.content).join("\n");

async function runLoop(opts: { stationarity?: number | "off" }) {
  const { server, url, bodies } = startFake(SCRIPT);
  const cwd = mkdtempSync(join(tmpdir(), "ra-stationarity-"));
  writeFileSync(join(cwd, "notes.txt"), "migration notes body");
  try {
    const result = await runTaskAgent("thoth", "Read the migration notes and summarize",
      config(url), { cwd }, {}, { maxSteps: 6, ...opts });
    return { result, bodies };
  } finally { server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
}

describe("agent loop stationarity (fake provider)", () => {
  test("opt-in bound 3: local watchdog nudge after 3rd identical step; record stamps", async () => {
    const { result, bodies } = await runLoop({ stationarity: 3 });
    expect(result.output).toContain("summarized");
    expect(bodies.length).toBe(4);
    expect(joined(bodies[3]!)).toContain("Watchdog: stationarity guard");
    expect(joined(bodies[3]!)).toContain("3 consecutive identical tool steps");
    expect(result.context?.stationarity).toBe(3);
  });

  test("unset: no watchdog at 3 identical steps; record unstamped", async () => {
    const { result, bodies } = await runLoop({});
    expect(result.output).toContain("summarized");
    expect(joined(bodies[3]!)).not.toContain("stationarity guard");
    expect(result.context?.stationarity).toBeUndefined();
  });

  test("off: no watchdog; record stamps off", async () => {
    const { result, bodies } = await runLoop({ stationarity: "off" });
    expect(joined(bodies[3]!)).not.toContain("stationarity guard");
    expect(result.context?.stationarity).toBe("off");
  });

  test("hostile value refused by name before any model call", async () => {
    const { server, url, bodies } = startFake(["DONE never"]);
    const cwd = mkdtempSync(join(tmpdir(), "ra-stationarity-"));
    try {
      await expect(runTaskAgent("thoth", "Read notes", config(url),
        { cwd }, {}, { maxSteps: 4, stationarity: "banana" as never }))
        .rejects.toThrow(/Invalid stationarity.*banana/);
      expect(bodies.length).toBe(0);
    } finally { server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });
});
