// W1-m: team.ts runMoaTeam entry null/hostile bounds.
// No model calls: valid-shape runs use an unreadable ctx (cwd junk)
// so every role refuses before any provider dispatch.
import { describe, expect, test } from "bun:test";
import {
  runMoaTeam, MOA_TEAM_TASK_MAX_CHARS, MOA_TEAM_MODEL_MAX_CHARS,
} from "../src/team.ts";
import { UsageError } from "../src/exit-codes.ts";

const cfg = (): any => ({ model: "m", agent: { thoth: { model: "m1" } }, permission: { tool: {} } });
const badCtx = (): any => ({ cwd: 123 });
const junk = [null, 42, "x", [], true] as never[];

describe("runMoaTeam entry bounds", () => {
  test("junk task/config/ctx/options refuse by name, never raw TypeError", async () => {
    for (const j of junk) {
      if (typeof j !== "string") await expect(runMoaTeam(j, cfg(), badCtx())).rejects.toThrow(UsageError);
      await expect(runMoaTeam("x", j, badCtx())).rejects.toThrow(UsageError);
      await expect(runMoaTeam("x", cfg(), j)).rejects.toThrow(UsageError);
      await expect(runMoaTeam("x", cfg(), badCtx(), j)).rejects.toThrow(UsageError);
    }
    await expect(runMoaTeam("   ", cfg(), badCtx())).rejects.toThrow("MoA needs a task");
    await expect(runMoaTeam(null as never, cfg(), badCtx())).rejects.toThrow(/MoA needs a task/);
  });

  test("roles junk/huge/alias-dup refuse; valid aliases + custom casing unchanged", async () => {
    for (const roles of ["thoth", [null], [42], [{}], [], ["a".repeat(5_000_000)],
      Array.from({ length: 200_000 }, (_, i) => `r${i}`), ["planner", "thoth"], ["thoth", "THOTH"]]) {
      await expect(runMoaTeam("x", cfg(), badCtx(), { roles: roles as never }))
        .rejects.toThrow("MoA needs 1–16 unique valid role names");
    }
    const r = await runMoaTeam("hello", cfg(), badCtx(), { roles: ["planner", "builder"] });
    expect(r.status).toBe("failed");
    expect(r.results.map((x) => x.role)).toEqual(["thoth", "ptah"]);
    expect(r.results[0].error).toContain("unreadable tool context");
    const c = cfg(); c.agent = { Planner: { model: "mx" } };
    const r2 = await runMoaTeam("hello", c, badCtx(), { roles: ["planner"] });
    expect(r2.results[0].role).toBe("Planner"); // exact known role wins over alias
  });

  test("config.moa junk + throwing getters refuse by name before any dispatch", async () => {
    for (const moa of [42, "x", [], { roles: "thoth" }, { roles: [null] }, { concurrency: NaN }]) {
      await expect(runMoaTeam("x", { ...cfg(), moa } as never, badCtx())).rejects.toThrow(UsageError);
    }
    const boom = (key: string) => ({ ...cfg(), get [key]() { throw new Error(`boom-${key}`); } });
    for (const key of ["moa", "agent", "permission", "agent_limits"]) {
      await expect(runMoaTeam("x", boom(key) as never, badCtx(), { roles: ["thoth"] }))
        .rejects.toThrow(/unreadable/);
    }
    await expect(runMoaTeam("x", cfg(), badCtx(),
      { get roles() { throw new Error("boom-roles"); } } as never)).rejects.toThrow(/unreadable/);
    await expect(runMoaTeam("x", cfg(), { cwd: "/tmp", get signal() { throw new Error("boom-sig"); } } as never,
      { roles: ["thoth"] })).rejects.toThrow(/unreadable/);
    // Junk permission/tool deny-to-default (readonly overrides still forced).
    const r = await runMoaTeam("x", { ...cfg(), permission: "junk" } as never, badCtx(), { roles: ["thoth"] });
    expect(r.status).toBe("failed");
  });

  test("concurrency junk refuses early; onProgress junk/throwing never kills the run", async () => {
    for (const concurrency of [NaN, Infinity, 0, -1, 17, 1e9, 2.5, "2", {}]) {
      let progressed = false;
      await expect(runMoaTeam("x", cfg(), badCtx(),
        { roles: ["thoth"], concurrency: concurrency as never, onProgress: () => { progressed = true; } }))
        .rejects.toThrow(/concurrency must be an integer from 1 to 16/);
      expect(progressed).toBe(false);
    }
    const ok = await runMoaTeam("x", cfg(), badCtx(), { roles: ["thoth"], concurrency: 1 });
    expect(ok.status).toBe("failed");
    for (const onProgress of [42, "x", () => { throw new Error("boom-progress"); }]) {
      const r = await runMoaTeam("x", cfg(), badCtx(),
        { roles: ["thoth"], onProgress: onProgress as never });
      expect(r.status).toBe("failed");
      expect(r.results).toHaveLength(1);
    }
  });

  test("huge task capped with named marker; at-cap task byte-identical", async () => {
    const huge = await runMoaTeam("x".repeat(5_000_000), cfg(), badCtx(), { roles: ["thoth"] });
    expect(huge.task.length).toBeLessThanOrEqual(MOA_TEAM_TASK_MAX_CHARS + 120);
    expect(huge.task).toContain("truncated in MoA team run");
    expect(huge.task).toContain("5000000 chars");
    const atCap = "y".repeat(MOA_TEAM_TASK_MAX_CHARS);
    const r = await runMoaTeam(atCap, cfg(), badCtx(), { roles: ["thoth"] });
    expect(r.task).toBe(atCap);
  });

  test("hostile failure fields capped/getter-safe; huge agent table + junk signal refuse", async () => {
    const c = cfg();
    c.agent = { thoth: { get model() { throw new Error("boom-model"); } } };
    c.model = "m".repeat(100_000);
    const r = await runMoaTeam("x", c, badCtx(), { roles: ["thoth"] });
    expect(r.results[0].model.length).toBe(MOA_TEAM_MODEL_MAX_CHARS);
    expect(r.results[0].error!.length).toBeLessThanOrEqual(8_192 + 120);
    const big = cfg();
    big.agent = Object.fromEntries(Array.from({ length: 100_000 }, (_, i) => [`k${i}`, {}]));
    await expect(runMoaTeam("x", big, badCtx(), { roles: ["thoth"] })).rejects.toThrow(/agent table/);
    await expect(runMoaTeam("x", cfg(), { cwd: "/tmp", signal: 42 } as never, { roles: ["thoth"] }))
      .rejects.toThrow(/signal must be an AbortSignal/);
  });
});
