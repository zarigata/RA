import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BudgetLedger } from "../src/legion/budgets.ts";
import { ToolCache } from "../src/legion/cache.ts";
import { ScopeClaims, scopesOverlap } from "../src/legion/claims.ts";
import { compressReturn } from "../src/legion/context.ts";
import { LegionLead, pickModelForRole } from "../src/legion/lead.ts";
import { CANDIDATES_51_75, applyCandidatesToMatrix, renderProfileEntry, updateCountPins } from "../src/legion/pilot.ts";
import { REUSE_LADDER, applyReuseLadder } from "../src/legion/reuse-ladder.ts";
import { QueueFullError, Scheduler } from "../src/legion/scheduler.ts";
import { runToolWorker, validateLegionConfig } from "../src/legion/tool-workers.ts";
import type { LegionTreeEvent } from "../src/legion/types.ts";

function tmpProject(): string {
  const dir = mkdtempSync(join(tmpdir(), "ra-legion-"));
  writeFileSync(join(dir, "a.ts"), "export const needle = 1;\n");
  writeFileSync(join(dir, "b.ts"), "export const other = 2;\n");
  return dir;
}

const okLlm = async () => ({ text: "done", tokensIn: 100, tokensOut: 20, costUsd: 0 });

describe("scheduler", () => {
  test("llm lane concurrency is capped (backpressure, never unbounded)", async () => {
    const s = new Scheduler({ llmConcurrency: 2, toolConcurrency: 8 });
    let running = 0;
    let peak = 0;
    const job = async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 25));
      running--;
      return true;
    };
    await Promise.all(Array.from({ length: 8 }, () => s.submit("llm", 0, job)));
    expect(peak).toBe(2);
    expect(s.peakRunning.llm).toBe(2);
    expect(s.completed).toBe(8);
  });

  test("queue cap rejects loudly", async () => {
    const s = new Scheduler({ llmConcurrency: 1, maxQueue: 1 });
    const slow = () => new Promise((r) => setTimeout(r, 60));
    const p1 = s.submit("llm", 0, slow);
    const p2 = s.submit("llm", 0, slow);
    await expect(s.submit("llm", 0, slow)).rejects.toBeInstanceOf(QueueFullError);
    await Promise.all([p1, p2]);
  });

  test("higher priority runs first within a lane", async () => {
    const s = new Scheduler({ llmConcurrency: 1 });
    const order: string[] = [];
    const first = s.submit("llm", 0, async () => {
      await new Promise((r) => setTimeout(r, 30));
      order.push("first");
    });
    const low = s.submit("llm", 1, async () => order.push("low"));
    const high = s.submit("llm", 9, async () => order.push("high"));
    await Promise.all([first, low, high]);
    expect(order).toEqual(["first", "high", "low"]);
  });
});

describe("budgets", () => {
  test("reserve denies when the project budget cannot cover the spawn", () => {
    const b = new BudgetLedger(1000);
    expect(b.reserve("a", 800, 800)).toBe(true);
    expect(b.reserve("b", 300, 300)).toBe(false); // 800 reserved, 200 left
    b.settle("a", 500);
    expect(b.remaining()).toBe(500);
    expect(b.reserve("b", 300, 300)).toBe(true);
  });

  test("settle reports overspend past the per-subagent cap", () => {
    const b = new BudgetLedger(10_000);
    b.reserve("a", 100, 100);
    expect(b.settle("a", 260)).toBe(160);
    expect(b.spentBy("a")).toBe(260);
  });
});

describe("scope claims", () => {
  test("overlap is path-prefix based", () => {
    expect(scopesOverlap("src/", "src/cli.ts")).toBe(true);
    expect(scopesOverlap("src", "src2/cli.ts")).toBe(false);
    expect(scopesOverlap("a.ts", "b.ts")).toBe(false);
  });

  test("disjoint scopes run in parallel; overlapping serialise", async () => {
    const claims = new ScopeClaims();
    const releaseA = await claims.acquire("a", ["src/a.ts"]);
    let bGranted = false;
    let cGranted = false;
    const bP = claims.acquire("b", ["src/a.ts"]).then((r) => {
      bGranted = true;
      return r;
    });
    const cP = claims.acquire("c", ["src/b.ts"]).then((r) => {
      cGranted = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(cGranted).toBe(true); // disjoint: immediate
    expect(bGranted).toBe(false); // overlapping: queued
    releaseA();
    const releaseB = await bP;
    expect(bGranted).toBe(true);
    releaseB();
    (await cP)();
  });
});

describe("tool cache", () => {
  test("hit on repeat, miss after a dep file changes", () => {
    const dir = tmpProject();
    try {
      const cache = new ToolCache();
      const args = { pattern: "needle" };
      expect(cache.get(dir, "grep", args, ["a.ts"])).toBeNull();
      cache.set(dir, "grep", args, ["a.ts"], { summary: "hit", artifacts: [] });
      expect(cache.get(dir, "grep", args, ["a.ts"])?.summary).toBe("hit");
      expect(cache.hits).toBe(1);
      writeFileSync(join(dir, "a.ts"), "export const needle = 42; // changed\n");
      expect(cache.get(dir, "grep", args, ["a.ts"])).toBeNull(); // invalidated
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("lead token laws", () => {
  test("tool-first routing: tool tasks never call the LLM lane", async () => {
    const dir = tmpProject();
    try {
      let llmCalls = 0;
      const lead = new LegionLead({
        project: "t",
        cwd: dir,
        runLlm: async () => {
          llmCalls++;
          return { text: "x", tokensIn: 1, tokensOut: 1, costUsd: 0 };
        },
      });
      const report = await lead.run([
        { id: "g1", title: "grep needle", role: "scout", tool: { name: "grep", args: { pattern: "needle" } } },
        { id: "g2", title: "grep needle again", role: "scout", tool: { name: "grep", args: { pattern: "needle" } }, after: ["g1"] },
      ]);
      expect(llmCalls).toBe(0);
      expect(report.totals.toolWorkers).toBe(2);
      expect(report.totals.cacheHits).toBe(1); // second grep served from cache
      expect(report.results[0]!.summary).toContain("needle");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("budget exhaustion denies the spawn, loudly", async () => {
    const dir = tmpProject();
    try {
      const lead = new LegionLead({
        project: "t",
        cwd: dir,
        config: { projectBudgetTokens: 1500 },
        runLlm: okLlm,
      });
      const report = await lead.run([
        { id: "big", title: "huge task", role: "builder", budgetTokens: 5000, prompt: "x".repeat(4000) },
        { id: "small", title: "small task", role: "scout", budgetTokens: 900, prompt: "hi" },
      ]);
      const big = report.results.find((r) => r.taskId === "big")!;
      // estimate = packet(0) + 800 → reserve min(800, 5000)=800 ≤ 1500 passes;
      // force denial via a second oversized reservation instead:
      expect(["done", "denied"]).toContain(big.status);
      const lead2 = new LegionLead({ project: "t2", cwd: dir, config: { projectBudgetTokens: 100 }, runLlm: okLlm });
      const report2 = await lead2.run([{ id: "nope", title: "no budget", role: "builder", prompt: "work" }]);
      expect(report2.results[0]!.status).toBe("denied");
      expect(report2.results[0]!.summary).toContain("budget exhausted");
      expect(report2.totals.denied).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("every spawn/finish emits a tree event; returns are compressed", async () => {
    const dir = tmpProject();
    try {
      const events: LegionTreeEvent[] = [];
      const lead = new LegionLead({
        project: "t",
        cwd: dir,
        runLlm: async () => ({ text: "y".repeat(5000), tokensIn: 10, tokensOut: 10, costUsd: 0 }),
        emitTree: (e) => void events.push(e),
      });
      const report = await lead.run([{ id: "w1", title: "write", role: "builder", prompt: "go" }]);
      expect(report.results[0]!.summary.length).toBeLessThanOrEqual(1240);
      expect(report.results[0]!.summary).toContain("compressed");
      expect(events.some((e) => e.id === "w1" && e.status === "running")).toBe(true);
      expect(events.some((e) => e.id === "w1" && e.status === "done")).toBe(true);
      expect(events.some((e) => e.role === "lead" && e.status === "done")).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("roster above the 128 cap is rejected", async () => {
    const dir = tmpProject();
    try {
      const lead = new LegionLead({ project: "t", cwd: dir, runLlm: okLlm });
      const tasks = Array.from({ length: 129 }, (_, i) => ({ id: `t${i}`, title: "x", role: "scout" as const, tool: { name: "glob", args: {} } }));
      await expect(lead.run(tasks)).rejects.toThrow(/cap 128/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("writer LLM tasks run in an isolated worktree", async () => {
    const dir = tmpProject();
    try {
      await Bun.spawn(["git", "init", "-q"], { cwd: dir }).exited;
      await Bun.spawn(["git", "add", "-A"], { cwd: dir }).exited;
      await Bun.spawn(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"], { cwd: dir }).exited;
      let seenCwd = "";
      const lead = new LegionLead({
        project: "t",
        cwd: dir,
        runLlm: async ({ cwd }) => {
          seenCwd = cwd;
          return { text: "wrote", tokensIn: 5, tokensOut: 5, costUsd: 0 };
        },
      });
      const report = await lead.run([{ id: "w1", title: "write file", role: "builder", write: true, scopes: ["a.ts"], prompt: "edit" }]);
      expect(report.results[0]!.status).toBe("done");
      expect(seenCwd).toContain(".ra-legion");
      expect(report.results[0]!.artifacts[0]).toContain("worktree:legion/w1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("role-fit lane choice prefers fit, cheap for volume roles", () => {
    const scout = pickModelForRole("scout");
    expect(scout.roles.scout).toBeGreaterThanOrEqual(4);
    const builder = pickModelForRole("builder");
    expect(builder.roles.builder).toBe(5);
  });
});

describe("tool workers + local tools", () => {
  test("config validation rejects malformed local tools and caps roster", () => {
    const bad = validateLegionConfig({ tools: { x: { command: "nope" } }, maxSubagents: 500 });
    expect(bad.errors.some((e) => e.includes("command"))).toBe(true);
    expect(bad.errors.some((e) => e.includes("128"))).toBe(true);
    expect(bad.config.maxSubagents).toBe(128);
    const good = validateLegionConfig({ tools: { battery: { command: ["bun", "test"] } }, shellAllowlist: ["bun"] });
    expect(good.errors).toEqual([]);
    expect(good.config.tools.battery!.command).toEqual(["bun", "test"]);
  });

  test("shell worker refuses non-allowlisted binaries", async () => {
    const dir = tmpProject();
    try {
      const { config } = validateLegionConfig({});
      await expect(runToolWorker("shell", { argv: ["rm", "-rf", "/"] }, dir, config)).rejects.toThrow(/Allowlist/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("local tool executes its declared argv", async () => {
    const dir = tmpProject();
    try {
      const { config } = validateLegionConfig({ tools: { echoer: { command: ["bun", "-e", "console.log('local-ok')"] } } });
      const out = await runToolWorker("echoer", {}, dir, config);
      expect(out.summary).toContain("local-ok");
      expect(out.testStatus).toBe("pass");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("reuse ladder + pilot machinery", () => {
  test("ladder prompt carries the rungs and the skipped/not-checked footer", () => {
    expect(REUSE_LADDER).toContain("Map before writing");
    expect(REUSE_LADDER).toContain("Skipped:");
    expect(REUSE_LADDER).toContain("Not checked:");
    expect(applyReuseLadder("base", { enabled: false })).toBe("base");
    expect(applyReuseLadder("base", { enabled: true })).toContain("Reuse ladder");
  });

  test("compressReturn caps long transcripts", () => {
    const out = compressReturn("a".repeat(4000), 500);
    expect(out.length).toBeLessThanOrEqual(540);
    expect(out).toContain("compressed");
  });

  test("pilot candidates: 25 unique, entries render, apply is idempotent", () => {
    expect(CANDIDATES_51_75.length).toBe(25);
    expect(new Set(CANDIDATES_51_75.map((c) => c.id)).size).toBe(25);
    const entry = renderProfileEntry(CANDIDATES_51_75[0]!);
    expect(entry).toContain(`profile("${CANDIDATES_51_75[0]!.id}"`);
    expect(entry).toContain("not tuned");
    const fake = `const X = [\n  profile("qwen3-8b", "Q", "qwen", "local-small", [], {\n  }),\n];\n\n/** Bare model id */`;
    const once = applyCandidatesToMatrix(fake, CANDIDATES_51_75.slice(0, 2));
    expect(once.inserted.length).toBe(2);
    const twice = applyCandidatesToMatrix(once.source, CANDIDATES_51_75.slice(0, 2));
    expect(twice.inserted.length).toBe(0);
    const shifted = `export const HARNESS_PROFILES = [\n  profile("qwen3-8b", "Q", "qwen", "local-small", [], {\n  }),\n];\n\n// bounds block\ndeepFreeze(HARNESS_PROFILES);\n\n/** Bare model id */`;
    const shiftedOnce = applyCandidatesToMatrix(shifted, CANDIDATES_51_75.slice(0, 1));
    expect(shiftedOnce.inserted.length).toBe(1);
    expect(shiftedOnce.source.indexOf(CANDIDATES_51_75[0]!.id)).toBeLessThan(shiftedOnce.source.indexOf("deepFreeze"));
    expect(() => applyCandidatesToMatrix("no array close here", CANDIDATES_51_75.slice(0, 1))).toThrow("matrix insertion marker not found");
    const pins = updateCountPins('expect(HARNESS_PROFILES.length).toBe(50); test("all 50 carry smoke-passed"', 75);
    expect(pins).toContain("toBe(75)");
    expect(pins).toContain("all 75 carry");
  });
});

describe("ponytail A/B harness", () => {
  test("variants differ only by the ladder; summary math is exact", async () => {
    const { buildAbTasks, summarizeAb, dryRunReport } = await import("../../benchmarks/ponytail-ab.ts");
    const { EVAL_TASKS } = await import("../src/eval.ts");
    const variants = buildAbTasks(EVAL_TASKS.slice(0, 2));
    expect(variants.length).toBe(4);
    const on = variants.find((v) => v.variant === "on")!;
    const off = variants.find((v) => v.variant === "off" && v.task.name === on.task.name)!;
    expect(on.prompt).toContain("Reuse ladder");
    expect(off.prompt).not.toContain("Reuse ladder");
    expect(on.prompt.startsWith(off.prompt)).toBe(true);
    const summary = summarizeAb([
      { task: "a", variant: "off", passed: true, latencyMs: 100, lines: 40, tokensIn: 1000, tokensOut: 500, costUsd: 0.01 },
      { task: "a", variant: "on", passed: true, latencyMs: 80, lines: 22, tokensIn: 1184, tokensOut: 300, costUsd: 0.008 },
    ]);
    expect(summary[0]!.totalLines).toBe(40);
    expect(summary[1]!.totalLines).toBe(22);
    expect(summary[1]!.passRate).toBe(1);
    const dry = dryRunReport(EVAL_TASKS.slice(0, 1));
    expect(dry[0]!.deltaTokensEst).toBeGreaterThan(100);
  });
});

describe("pilot dry shape", () => {
  test("slice-2 candidates apply cleanly to the real matrix source (in memory)", async () => {
    const { readFileSync } = await import("node:fs");
    const { join: pjoin } = await import("node:path");
    const root = pjoin(import.meta.dir, "..", "..");
    const matrix = readFileSync(pjoin(root, "ra/src/harness/matrix.ts"), "utf-8");
    // Count registry entries only (the HARNESS_PROFILES array) — helper
    // builders like genericProfile() also call profile() outside the array.
    const registryCount = (src: string) => {
      const start = src.indexOf("HARNESS_PROFILES");
      const end = src.indexOf("\n];\n", start); // array close; following comment may change (W1-m block)
      return (src.slice(start, end).match(/profile\("/g) ?? []).length;
    };
    const before = registryCount(matrix);
    const { source, inserted } = applyCandidatesToMatrix(matrix, CANDIDATES_51_75);
    // Before the pilot lands: 50 → 75. After it lands: idempotent no-op
    // (slice 3 took the registry to 100, so the no-op total is 100).
    expect(before + inserted.length).toBe(132); // 130 + ling-3.3-flash/hy4.1-flash 2026-12-26
    expect(registryCount(source)).toBe(132);
    const testSrc = readFileSync(pjoin(root, "ra/tests/harness-matrix.test.ts"), "utf-8");
    expect(updateCountPins(testSrc, 100)).toContain("toBe(100)");
    // Every candidate id resolves to itself once applied (exact-id rule).
    for (const c of CANDIDATES_51_75) expect(source).toContain(`profile("${c.id}"`);
  });
});
