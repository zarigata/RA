import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addUsage, clearPriceOverrides, estimateCost, formatReport, formatSessionUsage,
  isFree, priceFor, priceOverridesFromConfig, recordChatUsage, sessionUsage,
  setPriceOverrides, tagModel,
} from "../../anubis/src/cost.ts";
import { formatRaSummary, formatRaTimings, formatTimings } from "../../anubis/src/last-run.ts";

const H = "x".repeat(100_000);
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const homes: string[] = [];
// addUsage/recordChatUsage persist via usagePath(): isolate from the real ledger.
process.env.RA_USAGE_PATH = join(tmpdir(), `ra-stc-usage-${process.pid}.json`);
afterAll(() => { clearPriceOverrides(); for (const h of homes) rmSync(h, { recursive: true, force: true }); });

const run = (o: Record<string, unknown> = {}) => ({
  task: "build it", stages: ["thoth", "ptah"], models: ["m1"], filesWritten: ["a.ts"],
  at: 1_700_000_000_000, ms: 1500, intent: "code", cwd: "/w",
  timings: [{ stage: "thoth", model: "m1", host: "local", ms: 500 }],
  ...o,
}) as never;

describe("cli summary/timings/cost delegate render bounds (W1-m residual)", () => {
  test("summary/timings delegates already bounded (evidence), normal byte-identical", () => {
    const summary = formatRaSummary(run());
    expect(summary).toContain("task: build it");
    expect(summary).toContain("elapsed: 1.5s");
    expect(formatRaTimings(run())).toContain("planner: m1 @local 500ms");
    const hostile = formatRaSummary(run({
      task: H, intent: H, cwd: H, ms: 1e308,
      timings: [{ stage: H, model: H, host: H, ms: 1e308 }],
    }));
    expect(hostile).not.toContain(H);
    expect(hostile.length).toBeLessThan(10_000);
    expect(hostile).toContain("truncated in last-run render: 100000 chars total");
    const timings = formatRaTimings(run({ timings: Array.from({ length: 500 }, () => ({ stage: H, model: H, host: H, ms: -1e308 })) }));
    expect(timings).not.toContain(H);
    expect(timings).toContain("+400 more omitted in last-run render");
    expect(() => formatRaSummary({ task: 1, stages: "x", models: null, filesWritten: 42, at: "x", timings: "x" } as never)).not.toThrow();
    expect(formatTimings([null, 42, "x"] as never)).toBe("");
    expect(formatRaSummary(null)).toContain("no full-dev yet");
    expect(formatRaTimings(null)).toContain("no stage timings yet");
  });

  test("price delegates: hostile model/config/overrides never throw, normal identical", () => {
    expect(priceFor("anthropic/claude-sonnet-4-5")).toEqual({ in: 3, out: 15 });
    expect(isFree("ollama/qwen")).toBe(true);
    expect(isFree("anthropic/claude-sonnet-4-5")).toBe(false);
    for (const bad of [null, undefined, 42, {}, [], ""]) {
      expect(priceFor(bad as never)).toEqual({ in: 0, out: 0 });
      expect(isFree(bad as never)).toBe(false);
      expect(tagModel(bad as never, true)).toBe("");
    }
    expect(tagModel("qwen", true)).toBe("ollama-cloud/qwen");
    expect(tagModel("a/b", false)).toBe("a/b");
    for (const bad of [null, undefined, "x", 42, []]) {
      expect(priceOverridesFromConfig(bad as never)).toEqual({});
    }
    expect(priceOverridesFromConfig({ provider: H, pricing: H } as never)).toEqual({});
    expect(priceOverridesFromConfig({
      provider: { p: { options: { pricing: { input_per_m: 2, output_per_m: 4 } }, models: { m: {} } } },
      pricing: { "x/y": { input_per_m: 1, output_per_m: 1 }, bad: { input_per_m: "9", output_per_m: NaN } },
    } as never)).toEqual({ "p/m": { in: 2, out: 4 }, "x/y": { in: 1, out: 1 } });
    setPriceOverrides(null as never);
    expect(priceFor("m")).toEqual({ in: 0, out: 0 });
    setPriceOverrides({ "a/b": { in: "9", out: Infinity }, "c/d": { in: 2, out: 4 }, e: null } as never);
    expect(priceFor("a/b")).toEqual({ in: 0, out: 0 });
    expect(priceFor("c/d")).toEqual({ in: 2, out: 4 });
    clearPriceOverrides();
  });

  test("estimateCost: hostile counters read 0, absurd saturates finite, normal identical", () => {
    expect(estimateCost("anthropic/claude-sonnet-4-5", 1_000_000, 1_000_000)).toBe(18);
    expect(estimateCost("ollama/qwen", 1_000_000, 1_000_000)).toBe(0);
    for (const bad of [null, undefined, "9", NaN, Infinity, -5, {}]) {
      expect(estimateCost("anthropic/claude-sonnet-4-5", bad as never, bad as never)).toBe(0);
    }
    setPriceOverrides({ "a/b": { in: 1e308, out: 1e308 } });
    const absurd = estimateCost("a/b", Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
    expect(Number.isFinite(absurd)).toBe(true);
    expect(JSON.stringify({ cost: absurd })).not.toContain("null");
    clearPriceOverrides();
  });

  test("cost totals: overflow/non-finite reads unknown, never $Infinity or silent 0", () => {
    const normal = formatReport([{ model: "m1", inputTokens: 10, outputTokens: 5, cost: 0.5 }], 0);
    expect(normal).toContain("m1: 10 in / 5 out — $0.500000");
    expect(normal).toContain("TOTAL: $0.500000");
    const overflow = formatReport([
      { model: "a", inputTokens: 1, outputTokens: 1, cost: 1e308 },
      { model: "b", inputTokens: 1, outputTokens: 1, cost: 1e308 },
    ], 0);
    expect(overflow).toContain("TOTAL: cost unknown");
    expect(overflow).not.toContain("Infinity");
    const nonFinite = formatReport([{ model: "a", inputTokens: 1, outputTokens: 1, cost: NaN }], 0);
    expect(nonFinite).toContain("TOTAL: cost unknown");
    const session = formatSessionUsage([
      { session: H, model: H, inputTokens: "9", outputTokens: NaN, cost: Infinity },
    ] as never, 0);
    expect(session).not.toContain(H);
    expect(session).toContain("TOTAL: cost unknown");
    expect(formatSessionUsage([{ session: "s", model: "m", inputTokens: 1, outputTokens: 2, cost: 0.25 }], 0))
      .toContain("TOTAL: $0.250000");
    expect(sessionUsage([[{ inputTokens: 5 }]] as never)).toEqual([]);
    expect(sessionUsage(null as never)).toEqual([]);
  });

  test("usage writers: hostile shapes degrade, normal accounting identical", () => {
    const usage = addUsage("m1", 10, 5, {} as never, "p1");
    expect(usage.m1).toEqual({ model: "m1", inputTokens: 10, outputTokens: 5, profile: "p1" });
    const hostile = addUsage("m2", 1, 1, null as never);
    expect(hostile.m2.inputTokens).toBe(1);
    expect(addUsage(null as never, 1, 1, {} as never)).toEqual({});
    expect(addUsage("m3", 1, 1, { m3: { inputTokens: H, outputTokens: NaN } } as never).m3)
      .toEqual({ model: "m3", inputTokens: 1, outputTokens: 1 });
    // Hostile recordChatUsage: no throw, no ledger write for bad model.
    expect(() => recordChatUsage(null as never, true, null)).not.toThrow();
    expect(() => recordChatUsage("m", true, { prompt_tokens: H, completion_tokens: NaN } as never,
      { in: H, out: Infinity } as never, 42 as never)).not.toThrow();
  });

  test("spawned summary/timings/cost: hostile stores bounded, --json data whole", () => {
    const h = mkdtempSync(join(tmpdir(), "ra-stc-")); homes.push(h);
    mkdirSync(join(h, ".ra"), { recursive: true });
    writeFileSync(join(h, "ra.json"), JSON.stringify({ pricing: { [H]: { input_per_m: 1, output_per_m: 1 } } }));
    writeFileSync(join(h, ".ra", "last-run.json"), JSON.stringify({
      task: H, stages: [H], models: [H], filesWritten: [H], at: 1_700_000_000_000,
      intent: H, cwd: H, ms: 1500,
      timings: [{ stage: "thoth", model: H, host: H, ms: 500 }],
    }));
    const usagePath = join(h, "usage.json");
    writeFileSync(usagePath, JSON.stringify({ [H]: { model: H, inputTokens: 10, outputTokens: 5 } }));
    const env = { ...process.env, HOME: h, RA_CONFIG: join(h, "ra.json"), RA_HOME: join(h, ".ra"), RA_USAGE_PATH: usagePath };
    for (const cmd of [["summary"], ["timings"], ["cost"], ["cost", "--session"]]) {
      const r = spawnSync("bun", [CLI, ...cmd], { encoding: "utf8", env, cwd: h, timeout: 30_000 });
      expect(r.stdout + r.stderr).not.toContain(H);
      expect((r.stdout + r.stderr).length).toBeLessThan(20_000);
    }
    const json = spawnSync("bun", [CLI, "cost", "--json"], { encoding: "utf8", env, cwd: h, timeout: 30_000 });
    expect(json.stdout).toContain(H); // --json data whole
    // bare-suffix override match prices it; cost finite, never null/Infinity
    expect(Number.isFinite(JSON.parse(json.stdout).models[0].cost)).toBe(true);
  }, 180_000);

  test("wiring: delegate guards present (negative control)", () => {
    const cost = readFileSync(join(import.meta.dir, "..", "..", "anubis", "src", "cost.ts"), "utf8");
    expect(cost).toContain("TOTAL: ${totalKnown");
    expect(cost).not.toContain("return FREE_PREFIXES.some((p) => model.startsWith(p));\n}");
    expect(cost).not.toContain("priceOverrides = map;");
    expect(cost).not.toContain("const cur = usage[model] ??");
  });
});
