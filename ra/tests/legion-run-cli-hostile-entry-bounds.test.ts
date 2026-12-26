// W1-m (2026-12-26): legion/run-cli hostile entry bounds. Throwing
// getters/Proxies, junk types, oversize strings and record-id path
// traversal previously raw-threw, produced NaN usage, or wrote
// outside the runs dir; entries now snapshot once through guarded
// reads, refuse/drop by name, and sane shapes are unchanged.
import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  assertLiveProvider, LegionProviderError, planLegionRun,
  runLegionTask, saveLegionRunRecord, usageFromTaskResult,
} from "../src/legion/run-cli.ts";
import { LaneLedger } from "../src/usage-lanes.ts";

const hostile = () => new Proxy({}, { get() { throw new Error("boom"); } });
const asAny = (v: unknown) => v as never;

describe("legion run-cli hostile entry bounds (W1-m)", () => {
  test("assertLiveProvider: hostile/junk config denies by name, never raw-throws", async () => {
    await expect(assertLiveProvider(asAny(hostile()), {}, async () => true)).rejects.toThrow(LegionProviderError);
    await expect(assertLiveProvider(asAny(null), {}, async () => true)).rejects.toThrow(/no provider configured/);
    await expect(assertLiveProvider(asAny({ provider: { a: hostile() } }), {}, async () => true))
      .rejects.toThrow(LegionProviderError);
    await expect(assertLiveProvider(asAny({ provider: { a: { options: { apiKey: 42 } } } }), {}, async () => true))
      .rejects.toThrow(LegionProviderError);
    // Throwing probe reads unreachable, not a raw throw.
    await expect(assertLiveProvider(
      asAny({ provider: { a: { options: { baseURL: "http://127.0.0.1:9" } } } }),
      {}, async () => { throw new Error("probe boom"); },
    )).rejects.toThrow(/unreachable/);
    // Hostile env getter: env ref reads missing, named in the error.
    const env = new Proxy({}, { get() { throw new Error("env boom"); } });
    await expect(assertLiveProvider(
      asAny({ provider: { a: { options: { apiKey: "{env:SOME_TOKEN}" } } } }), asAny(env), async () => true,
    )).rejects.toThrow(/SOME_TOKEN/);
    // Sane shapes unchanged.
    await expect(assertLiveProvider(
      asAny({ provider: { a: { options: { apiKey: "literal" } } } }), {}, async () => false,
    )).resolves.toBeUndefined();
  });

  test("assertLiveProvider: provider scan and error message are bounded", async () => {
    const provider = Object.fromEntries(
      Array.from({ length: 5000 }, (_, i) => [`p${i}-${"x".repeat(200)}`, { options: {} }]),
    );
    try {
      await assertLiveProvider(asAny({ provider }), {}, async () => false);
      throw new Error("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(LegionProviderError);
      expect((e as Error).message.length).toBeLessThan(20_000);
    }
  });

  test("usageFromTaskResult: hostile/junk result degrades to labelled estimate", () => {
    const price = (_m: string, i: number, o: number) => (i + o) / 1e6;
    const u = usageFromTaskResult(asAny(hostile()), "1234", "m", price);
    expect(u).toMatchObject({ text: "", tokensIn: 1, tokensOut: 0, tokensEstimated: true });
    const junk = usageFromTaskResult(asAny({ output: 42 }), asAny(null), asAny(7), price);
    expect(junk.text).toBe("");
    expect(Number.isFinite(junk.tokensOut)).toBe(true);
    const huge = usageFromTaskResult(
      { output: "x", tokensIn: 1e308, tokensOut: 1e308, costUsd: 1e308 }, "p", "m", price,
    );
    expect(huge.tokensIn).toBeLessThanOrEqual(1e12);
    expect(huge.costUsd).toBeLessThanOrEqual(1e9);
    const badPrice = usageFromTaskResult({ output: "12345678" }, "1234", "m", () => { throw new Error("price"); });
    expect(badPrice.costUsd).toBe(0);
    // Sane shape unchanged.
    expect(usageFromTaskResult({ output: "s", tokensIn: 10, tokensOut: 2, costUsd: 0.5 }, "p", "m", price))
      .toMatchObject({ tokensIn: 10, tokensOut: 2, costUsd: 0.5, tokensEstimated: false });
  });

  test("planLegionRun: hostile pack drops pack scout, oversize task truncates", () => {
    expect(planLegionRun("t", asAny(hostile())).some((t) => t.id === "pack-scout")).toBe(false);
    expect(planLegionRun("t", asAny({ tools: "nope" })).some((t) => t.id === "pack-scout")).toBe(false);
    expect(planLegionRun("t", asAny({ tools: [hostile(), { class: "read", name: 42 }] }))
      .some((t) => t.id === "pack-scout")).toBe(false);
    const plan = planLegionRun("x".repeat(200_000));
    for (const t of plan) expect((t.prompt ?? "").length).toBeLessThan(40_000);
    expect(planLegionRun(asAny(null)).length).toBe(4);
  });

  test("saveLegionRunRecord: traversal id refuses, nothing escapes runs dir", () => {
    const dir = join(tmpTracker.dir("ra-runcli-runs-"), "runs");
    const base = {
      task: "t", mode: "recorded" as const, cwd: "/", startedAt: "", endedAt: "",
      status: "completed" as const, exit: 0, totals: {} as never, results: [],
    };
    expect(() => saveLegionRunRecord({ ...base, id: "../escape" }, dir)).toThrow(/record id/);
    expect(existsSync(join(dir, "..", "escape.json"))).toBe(false);
    expect(() => saveLegionRunRecord(asAny(hostile()), dir)).toThrow(/record/);
    const path = saveLegionRunRecord({ ...base, id: "legion-abc123" }, dir);
    expect(path).toBe(join(dir, "legion-abc123.json"));
    expect(existsSync(path)).toBe(true);
  });

  test("runLegionTask: junk required fields refuse by name before spawning", async () => {
    const dir = tmpTracker.dir("ra-runcli-");
    await expect(runLegionTask(asAny(hostile()))).rejects.toThrow(/task/);
    await expect(runLegionTask(asAny({ task: "t", cwd: dir, mode: "junk" }))).rejects.toThrow(/mode/);
    await expect(runLegionTask({ task: "x".repeat(100_000), cwd: dir })).rejects.toThrow(/task/);
    await expect(runLegionTask(asAny({ task: "t", cwd: 42 }))).rejects.toThrow(/cwd/);
    await expect(runLegionTask(asAny({ task: "t", cwd: dir, pack: hostile() }))).rejects.toThrow(/pack/);
  });

  test("runLegionTask: opts snapshot — mid-run mutation cannot rewire record", async () => {
    const dir = tmpTracker.dir("ra-runcli-mut-");
    const opts: Record<string, unknown> = {
      task: "original task", cwd: dir, mode: "recorded", writeRecord: false,
      ledger: new LaneLedger(join(dir, "usage-lanes.json")),
      runLlm: async () => {
        opts.task = "mutated"; opts.cwd = "/elsewhere"; opts.writeRecord = true;
        return { text: "done", tokensIn: 10, tokensOut: 2, costUsd: 0.01 };
      },
    };
    const { record, recordPath } = await runLegionTask(asAny(opts));
    expect(record.task).toBe("original task");
    expect(record.cwd).toBe(dir);
    expect(recordPath).toBeUndefined();
  });
});
