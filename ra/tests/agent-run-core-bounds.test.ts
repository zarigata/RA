// agent-run-core-bounds.test.ts — W1-m: runTaskAgent /
// runOrchestratorTurn / aggregateMoa / surfaceDisagreements core
// null/hostile-shape bounds. Hostile shapes must refuse by name
// before any model call or tool execution, never raw-throw, and
// never silently disarm a guard (whitelist, budget cap, step bound,
// permission mode). Normal behaviour pinned. Local only — the
// orchestrator shortcuts and pure MoA helper need no model; hostile
// runTaskAgent shapes must refuse before reaching one.

import { describe, test, expect, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTaskAgent, runOrchestratorTurn, aggregateMoa, surfaceDisagreements } from "../src/agent.ts";

const N = null as never;
const THROWER = { toString() { throw new Error("boom"); } } as never;
const getter = (key: string) => Object.defineProperty({}, key, { get() { throw new Error("getter boom"); } }) as never;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function proj() {
  const cwd = mkdtempSync(join(tmpdir(), "ra-run-core-"));
  dirs.push(cwd);
  writeFileSync(join(cwd, "a.txt"), "hello\n");
  return { cwd, ctx: { cwd } as never, cfg: {} as never, env: {} as never };
}
async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  throw new Error("expected a refusal, run proceeded");
}

describe("runTaskAgent entry bounds", () => {
  test("unreadable role/task/config/ctx/env refuse by name, never reach a model", async () => {
    const { ctx, cfg, env } = proj();
    // null role previously coerced to "null", passed the role regex,
    // and reached the provider; null task did the same.
    for (const [role, task, config, c, e] of [
      [N, "task", cfg, ctx, env], [123, "task", cfg, ctx, env], [THROWER, "task", cfg, ctx, env],
      ["ptah", N, cfg, ctx, env], ["ptah", 123, cfg, ctx, env], ["ptah", THROWER, cfg, ctx, env],
      ["ptah", "task", N, ctx, env], ["ptah", "task", "x", ctx, env], ["ptah", "task", [], ctx, env],
      ["ptah", "task", getter("agent_limits"), ctx, env],
      ["ptah", "task", cfg, N, env], ["ptah", "task", cfg, {}, env],
      ["ptah", "task", cfg, { cwd: 123 }, env], ["ptah", "task", cfg, { cwd: "" }, env],
      ["ptah", "task", cfg, getter("cwd"), env],
      ["ptah", "task", cfg, { cwd: "/tmp", history: "x" }, env],
      ["ptah", "task", cfg, { cwd: "/tmp", history: [{ role: "user", content: 1 }] }, env],
      ["ptah", "task", cfg, { cwd: "/tmp", filesWritten: "a.txt" }, env],
      ["ptah", "task", cfg, { cwd: "/tmp", signal: { throwIfAborted: "x" } }, env],
      ["ptah", "task", cfg, { cwd: "/tmp", capabilities: { tools: "x" } }, env],
      ["ptah", "task", cfg, ctx, N], ["ptah", "task", cfg, ctx, "x"],
      ["ptah", "task", cfg, ctx, { KEY: 123 }], ["ptah", "task", cfg, ctx, getter("KEY")],
    ] as never[][]) {
      const msg = await refusal(runTaskAgent(role, task, config, c, e));
      expect(msg).toContain("unreadable");
      expect(msg).toContain("refused before any model call");
      expect(msg).not.toContain("boom");
    }
    // Normal named errors preserved exactly.
    expect(await refusal(runTaskAgent("bad role!", "task", cfg, ctx, env)))
      .toBe("Invalid agent role: bad role!");
    expect(await refusal(runTaskAgent("ptah", "task", cfg, ctx, env, { compactionPolicy: "bogus" } as never)))
      .toContain("Invalid compactionPolicy");
  });

  test("hostile options refuse by name; guards cannot be silently disarmed", async () => {
    const { ctx, cfg, env } = proj();
    for (const opts of [
      N, "x", [], getter("compactionPolicy"),
      NaN, -1, 0, Infinity,
      { maxSteps: "8" }, { maxSteps: NaN }, { maxSteps: Infinity }, { maxSteps: 0 },
      // string allowedTools substring-matched the whitelist;
      // NaN/string budget disabled the cap entirely.
      { allowedTools: "bash" }, { allowedTools: ["bash", 123] },
      { maxBudgetUsd: "5" }, { maxBudgetUsd: NaN }, { maxBudgetUsd: Infinity },
      { images: "x" }, { images: [{ mime: "image/png" }] }, { images: [N] },
      { onEvent: "x" }, { steerPoll: "x" }, { questionSurface: "x" },
      { mentorTransport: "x" }, { tribunalTransport: "x" },
      { harnessProfileId: 123 }, { toolRole: N }, { modelOverride: 123 },
      { pinModel: "false" }, { softStepLimit: "yes" },
      // bogus permissionMode fell back to "ask", not the intended mode.
      { permissionMode: "readonly" }, { permissionMode: N },
      { editReview: "yolo" }, { effort: "max" },
      { repairTotals: "x" }, { repairTotals: { attempts: "1", failures: 0 } },
      { stageTimings: {} }, { experienceStore: "x" }, { approvals: {} },
      { longHorizon: "x" }, { longHorizon: { checkpointPath: 123 } },
      { longHorizon: { caps: "x" } }, { sharedSurface: "x" },
    ] as never[]) {
      const msg = await refusal(runTaskAgent("ptah", "task", cfg, ctx, env, opts));
      expect(msg).toContain("unreadable");
      expect(msg).toContain("refused before any model call");
      expect(msg).not.toContain("boom");
    }
  });
});

describe("runOrchestratorTurn entry bounds", () => {
  test("hostile shapes refuse by name; shortcuts identical, failures return Error strings", async () => {
    const { cwd, ctx, cfg } = proj();
    expect(await runOrchestratorTurn("read a.txt", cfg, ctx)).toContain("hello");
    expect(await runOrchestratorTurn("ls", cfg, ctx)).toContain("a.txt");
    const events: unknown[] = [];
    expect(await runOrchestratorTurn("read a.txt", cfg, ctx, { onEvent: (e) => events.push(e) }))
      .toContain("hello");
    expect(events.length).toBe(1);
    // Shortcut tool failure (path escape) returns, never raw-throws.
    const escaped = await runOrchestratorTurn("read ../outside.txt", cfg, ctx);
    expect(escaped.startsWith("Error:")).toBe(true);
    const missing = await runOrchestratorTurn("ls no-such-dir", cfg, ctx);
    expect(missing.startsWith("Error:")).toBe(true);
    for (const [text, config, c, opts] of [
      [N, cfg, ctx, {}], [123, cfg, ctx, {}], [THROWER, cfg, ctx, {}],
      ["read a.txt", N, ctx, {}], ["read a.txt", cfg, N, {}],
      ["read a.txt", cfg, {}, {}], ["read a.txt", cfg, ctx, N],
      ["read a.txt", cfg, ctx, { onEvent: "x" }],
      ["ls", cfg, ctx, { allowedTools: "bash" }],
    ] as never[][]) {
      const msg = await refusal(runOrchestratorTurn(text, config, c, opts));
      expect(msg).toContain("unreadable");
      expect(msg).toContain("refused before any model call");
    }
    expect(cwd.length).toBeGreaterThan(0);
  });
});

describe("MoA core bounds", () => {
  test("surfaceDisagreements: unreadable yields no notes, normal identical", () => {
    expect(surfaceDisagreements([
      { role: "a", model: "m", output: "edit a.ts" },
      { role: "b", model: "m", output: "edit b.ts" },
    ])).toEqual(["a.ts: only a considered it", "b.ts: only b considered it"]);
    expect(surfaceDisagreements([
      { role: "a", model: "m", output: "error: failed" },
      { role: "b", model: "m", output: "done" },
    ])).toEqual(["a reported failures while b succeeded"]);
    for (const bad of [N, "x", 123, {}, [N], [{ role: "a", model: "m", output: N }],
      [{ role: 123, model: "m", output: "see a.ts error" }], [getter("role")]] as never[]) {
      expect(surfaceDisagreements(bad)).toEqual([]);
    }
    // A readable entry beside an unreadable one is still judged.
    expect(surfaceDisagreements([
      { role: "a", model: "m", output: "edit a.ts" },
      N,
      { role: "b", model: "m", output: "edit b.ts" },
    ] as never)).toEqual(["a.ts: only a considered it", "b.ts: only b considered it"]);
  });

  test("aggregateMoa: unreadable shapes refuse by name before any model call", async () => {
    const { cfg } = proj();
    for (const [task, results, config] of [
      [N, [], cfg], [123, [], cfg], ["t", N, cfg], ["t", "x", cfg],
      ["t", [N], cfg], ["t", [{ role: "a", model: "m", output: N }], cfg],
      ["t", [{ role: "a", output: "x" }], cfg], ["t", [getter("role")], cfg],
      ["t", [], N], ["t", [], "x"],
    ] as never[][]) {
      const msg = await refusal(aggregateMoa(task, results, config));
      expect(msg).toContain("unreadable MoA aggregation arguments");
    }
  });
});
