// Coder-first bench subset (live-readiness 2026-12-05, director
// order "use coder models please to test"): filter correctness,
// fire ordering, plan reconciliation with the full 88-cell plan,
// recorded execution in fire order, pacing refusal.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildCoderPlan,
  buildLivePlan,
  coderProfileIds,
  isCoderProfile,
  LIVE_WAVE_PROFILES,
  orderCellsCoderFirst,
  runCoderFirst,
  type BenchLane,
} from "../src/bench/run.ts";
import { copyTree } from "../src/bench/tasks.ts";
import { resolveForcedHarness } from "../src/harness/wiring.ts";
import { LaneLedger } from "../src/usage-lanes.ts";

const fastLane: BenchLane = async ({ task, worktree, model }) => {
  for (const e of readdirSync(worktree)) rmSync(join(worktree, e), { recursive: true, force: true });
  copyTree(join(task.dir, "solution"), worktree);
  return { tokensIn: 100, tokensOut: 50, costUsd: 0, wallMs: 1, tokensEstimated: true };
};

describe("coder-family filter", () => {
  test("isCoderProfile derives from matrix tier/id, not a hardcoded list", () => {
    const coder = (id: string) => isCoderProfile(resolveForcedHarness(id).profile);
    expect(coder("qwen3-coder-30b")).toBe(true); // local-large tier, coder id
    expect(coder("devstral-24b")).toBe(true);
    expect(coder("codestral-2508")).toBe(true); // code-specialized tier
    expect(coder("minimax-m3.1-flash")).toBe(true); // code-specialized tier
    expect(coder("claude-opus-5")).toBe(false);
    expect(coder("llama3.1-8b")).toBe(false);
    expect(coder("gpt-6.2-astra")).toBe(false);
  });

  test("coderProfileIds filters the live wave; generic never a coder profile", () => {
    const ids = coderProfileIds();
    expect(ids).toContain("qwen3-coder-30b");
    expect(ids).toContain("devstral-24b");
    expect(ids).toContain("qwen2.5-coder-7b");
    expect(ids).not.toContain("generic");
    for (const id of ids) {
      expect(LIVE_WAVE_PROFILES).toContain(id);
      expect(isCoderProfile(resolveForcedHarness(id).profile)).toBe(true);
    }
  });
});

describe("coder plan", () => {
  test("cells: served coder profiles + generic legs, frontier TB last, served ids on the wire", () => {
    const plan = buildCoderPlan({ runs: 3 });
    const coders = new Set(plan.coderProfileIds);
    // P6.1: coder cells target feverdream served models.
    expect(plan.coderProfileIds).toEqual(["glm-5.3-flash", "glm-5.3", "qwen4-35b-a3b", "bonsai-code-27b"]);
    expect(plan.frontierProfileId).toBe("claude-opus-5.5");
    for (const c of plan.cells) {
      if (c.profileId !== "generic") expect(coders.has(c.profileId) || c.profileId === plan.frontierProfileId).toBe(true);
      // Every command sends a served gateway id, never a canonical profile id.
      expect(c.command).toContain("--model feverdream/");
      expect(c.model.startsWith("feverdream/")).toBe(true);
    }
    // Generic legs: one per coder profile per suite + one frontier TB leg.
    const generic = plan.cells.filter((c) => c.profileId === "generic");
    expect(generic.length).toBe(plan.coderProfileIds.length * 2 + 1);
    expect(plan.cells.length).toBe(plan.coderProfileIds.length * 2 * 2 + 2);
    // Frontier cells: TB only, codder opus served id, fired last.
    const frontier = plan.cells.filter((c) => c.model === "feverdream/codder-claude-opus-5-5");
    expect(frontier.length).toBe(2);
    expect(frontier.every((c) => c.suite === "tb")).toBe(true);
    expect(plan.cells.slice(-2)).toEqual(frontier);
    // Coder fire order: every tb cell before every pro cell; profile
    // legs (est ascending) before generic legs (est ascending).
    const coderCells = plan.cells.slice(0, -2);
    const firstPro = coderCells.findIndex((c) => c.suite === "pro");
    expect(coderCells.slice(0, firstPro).every((c) => c.suite === "tb")).toBe(true);
    for (const suite of ["tb", "pro"] as const) {
      const inSuite = coderCells.filter((c) => c.suite === suite);
      // Profile legs follow served-wave order (fast hosted first).
      const profIds = inSuite.filter((c) => c.profileId !== "generic").map((c) => c.profileId);
      expect(profIds).toEqual(plan.coderProfileIds);
      const genEsts = inSuite.filter((c) => c.profileId === "generic").map((c) => c.estTokens);
      expect([...genEsts].sort((a, b) => a - b)).toEqual(genEsts);
      expect(inSuite.findIndex((c) => c.profileId === "generic")).toBe(profIds.length);
    }
    // First cell is a TB profile leg with the minimum TB estimate (first live smoke).
    expect(plan.cells[0]?.suite).toBe("tb");
    expect(plan.cells[0]?.profileId).not.toBe("generic");
    expect(plan.cells[0]?.command).toContain("--live");
    expect(plan.cells[0]?.command).toContain("feverdream/glm-coding-plan-flash");
  });

  test("totals reconcile with the full plan subset", () => {
    const full = buildLivePlan({ runs: 3 });
    const coder = buildCoderPlan({ runs: 3 });
    const key = (c: { suite: string; profileId: string; model: string }) => `${c.suite}|${c.profileId}|${c.model}`;
    const fullByKey = new Map(full.cells.map((c) => [key(c), c]));
    let subsetTotal = 0;
    for (const c of coder.cells) {
      const f = fullByKey.get(key(c));
      expect(f).toBeDefined();
      expect(f!.estTokens).toBe(c.estTokens);
      subsetTotal += f!.estTokens;
    }
    expect(coder.totalEstTokens).toBe(subsetTotal);
    expect(coder.totalEstTokens).toBeLessThan(full.totalEstTokens);
  });

  test("orderCellsCoderFirst is stable and suite-major", () => {
    const plan = buildLivePlan({ runs: 1, profileIds: ["qwen3-coder-30b"] });
    const ordered = orderCellsCoderFirst(plan.cells);
    expect(ordered[0]?.suite).toBe("tb");
    expect(ordered.length).toBe(plan.cells.length);
  });
});

describe("runCoderFirst", () => {
  test("recorded execution: TB groups first, profile+generic legs together, all rows pass", async () => {
    const dir = tmpTracker.dir("ra-coder-first-");
    const groups: string[] = [];
    const result = await runCoderFirst({
      runs: 1,
      live: false,
      lane: fastLane,
      writeArtifacts: false,
      statusPath: join(dir, "eval-status.json"),
      onGroup: (label) => groups.push(label),
    });
    expect(result.budgetExceeded).toBe(false);
    expect(result.rows.length).toBeGreaterThan(0);
    expect(result.rows.every((r) => r.pass)).toBe(true);
    // Coder TB groups before Pro groups; frontier TB group last (P6.1).
    const suites = result.summaries.map((s) => s.suite);
    const coderSuites = suites.slice(0, -1);
    expect(coderSuites.indexOf("pro")).toBeGreaterThan(coderSuites.lastIndexOf("tb"));
    expect(result.summaries.at(-1)?.model).toBe("feverdream/codder-claude-opus-5-5");
    expect(result.summaries.at(-1)?.suite).toBe("tb");
    // Each group carries its profile leg + generic leg.
    for (const s of result.summaries) {
      const ids = s.scores.map((x) => x.profileId);
      expect(ids).toContain("generic");
      expect(ids.some((id) => id !== "generic")).toBe(true);
    }
    expect(groups.length).toBe(result.summaries.length);
    expect(groups[0]).toStartWith("tb ·");
  }, 180_000);

  test("live pacing refusal: exhausted volume window stops the wave (exit 5 class)", async () => {
    const dir = tmpTracker.dir("ra-coder-pace-");
    const ledger = new LaneLedger(join(dir, "usage-lanes.json"));
    ledger.record("qwen3-coder-30b", { tokensIn: 6_000_000, tokensOut: 0 });
    await expect(
      runCoderFirst({
        runs: 1,
        live: true,
        lane: fastLane,
        writeArtifacts: false,
        statusPath: join(dir, "eval-status.json"),
        pacing: { ledger },
      }),
    ).rejects.toThrow(/paced|refused/);
  }, 60_000);
});
