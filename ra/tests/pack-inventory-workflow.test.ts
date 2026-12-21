// tests/pack-inventory-workflow.test.ts — P5.4: the pack-inventory
// workflow derives its steps from the bound pack's inventory spec
// (any pack), proven recorded against a synthetic zaryville-shaped tree
// that clears the P4.7 pack proof counts (85 suites / 7,776 check()
// sites / 478 gd files).

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { defineWorkflow, expandPackInventory, runWorkflow, validateWorkflow, listWorkflowRuns, type WorkflowDef } from "../src/workflows/index.ts";
import { findPack, packRoot, type ProjectPack } from "../src/packs/pack.ts";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const repoRoot = join(import.meta.dir, "..", "..");

// Both packs' `root` fields point at the author's fleet machines
// (~/workspace/projects/...), which CI and other checkouts do not have.
// Without that tree every tool step fails to spawn and the run records as
// "failed". The recorded runs below therefore bind each pack to a small
// synthetic tree in tmpdir — just enough to clear the count floors they
// assert. Every temp dir goes through the tracker, so afterAll removes
// them whether the tests pass or fail (issue #15).
const tmp = makeTmpTracker();
afterAll(() => tmp.cleanup());

const fixture = tmp.dir("pack-inventory-fixture-");
const write = (root: string, rel: string, text: string): void => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
/** One throwaway suite: `n` lines calling check(), the shape the packs' counters grep for. */
const suite = (n: number): string => Array.from({ length: n }, (_, i) => `check("t${i}", true)\n`).join("");

const zaryville = join(fixture, "zaryville");
for (let i = 0; i < 85; i++) write(zaryville, `godot/game/tests/test_s${i}.gd`, suite(95));
for (let i = 0; i < 400; i++) write(zaryville, `godot/game/scripts/s${i}.gd`, "extends Node\n");

const mmorpg = join(fixture, "mmorpg");
for (let i = 0; i < 46; i++) write(mmorpg, `server/test_s${i}.py`, suite(30));
write(mmorpg, "server/x_test.go", "package main\nfunc TestA(t *testing.T) {}\n");
write(mmorpg, "server/run_battery.py", "# battery\n");
write(mmorpg, "godot/client/c0.gd", "extends Node\n");

// The tree items (git-head, git-log) need a repository with a HEAD commit.
for (const root of [zaryville, mmorpg]) {
  execFileSync("git", ["-C", root, "init", "-q"]);
  execFileSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"]);
}

/** The pack as loaded, with `root` rebound to its synthetic tree. */
const fixturePack = (name: "zaryville" | "mmorpg"): ProjectPack => ({ ...findPack(name), root: join(fixture, name) });

const inventoryDef = (over: Partial<WorkflowDef> = {}): WorkflowDef =>
  defineWorkflow({
    name: "pack-inventory",
    description: "test inventory",
    inputs: { pack: { type: "string", default: "mmorpg" } },
    budgetTokens: 200_000,
    packInventory: true,
    steps: [],
    ...over,
  });

describe("pack-inventory expansion", () => {
  test("zaryville spec derives tool steps per item, one scout per group, cross-check + gate + report", () => {
    const pack = findPack("zaryville");
    const expanded = expandPackInventory(inventoryDef(), pack);
    expect(expanded.packInventory).toBeUndefined();
    expect(expanded.requiresPack).toBe("zaryville");
    const ids = expanded.steps.map((s) => s.id);
    expect(ids).toEqual([
      "inv-gd-suites", "inv-suite-count", "inv-check-sites", "inv-gd-scripts", "inv-git-head", "inv-git-log",
      "scouts", "cross-check", "cross-check-gate", "report",
    ]);
    const scouts = expanded.steps.find((s) => s.id === "scouts")!;
    if (scouts.kind === "parallel") {
      expect(scouts.steps?.map((s) => s.id)).toEqual(["scout-suites", "scout-client", "scout-tree"]);
    }
    // expanded definition validates strictly against the pack's tools
    const { errors } = validateWorkflow(expanded, { knownTools: pack.tools.map((t) => t.name), strictTools: true });
    expect(errors).toEqual([]);
  });

  test("mmorpg spec derives its own shape (not zaryville's)", () => {
    const expanded = expandPackInventory(inventoryDef(), findPack("mmorpg"));
    const ids = expanded.steps.map((s) => s.id);
    expect(ids).toContain("inv-py-suites");
    expect(ids).not.toContain("inv-gd-suites");
    expect(expanded.requiresPack).toBe("mmorpg");
  });

  test("refusals: template pack, pack without inventory, budget too small", () => {
    const template = findPack("ts-saas-template");
    expect(() => expandPackInventory(inventoryDef(), template)).toThrow("template");
    const noInventory: ProjectPack = { ...findPack("zaryville"), inventory: undefined };
    expect(() => expandPackInventory(inventoryDef(), noInventory)).toThrow("no inventory spec");
    expect(() => expandPackInventory(inventoryDef({ budgetTokens: 1_000 }), findPack("zaryville"))).toThrow("above the workflow budget");
  });

  test("validation: packInventory envelope rules", () => {
    expect(validateWorkflow(inventoryDef()).errors).toEqual([]);
    expect(validateWorkflow(inventoryDef({ requiresPack: "mmorpg" })).errors.join("\n")).toContain("conflicts with requiresPack");
    expect(
      validateWorkflow(inventoryDef({ steps: [{ kind: "tool", id: "t", tool: "glob" }] })).errors.join("\n"),
    ).toContain("steps are derived");
  });

  test("runWorkflow refuses packInventory without a bound pack", async () => {
    const runs = tmp.dir("ra-wf-runs-");
    await expect(runWorkflow(inventoryDef(), { cwd: repoRoot, inputs: { pack: "zaryville" }, runsDir: runs }))
      .rejects.toThrow("--pack <pack>");
  });
});

describe("pack-inventory recorded run (zaryville)", () => {
  test("counts match the P4.7 proof and the run record is saved", async () => {
    const pack = fixturePack("zaryville");
    const runs = tmp.dir("ra-wf-runs-");
    const record = await runWorkflow(inventoryDef(), {
      cwd: packRoot(pack),
      inputs: { pack: "zaryville" },
      pack,
      runsDir: runs,
    });
    expect(record.status).toBe("completed");
    expect(record.pack).toBe("zaryville");
    const result = record.result ?? "";
    // P4.7 proof numbers (benchmarks/RESULTS.md, generalised pack proof).
    // Floors, not exact pins, kept from the live-tree days (7776 -> 7777
    // check() sites once broke an exact pin). The synthetic tree clears
    // them with margin (85 suites / 8,075 sites / 485 gd files).
    const count = (re: RegExp): number => Number(result.match(re)?.[1] ?? -1);
    expect(count(/(\d+) suites/)).toBeGreaterThanOrEqual(85);
    expect(count(/(\d+) check\(\) call sites/)).toBeGreaterThanOrEqual(7776);
    expect(count(/(\d+) gdscript files/)).toBeGreaterThanOrEqual(478);
    const crossCheck = record.steps.find((s) => s.stepId === "cross-check");
    expect(crossCheck?.summary).toContain("PASS");
    // run record persisted and listable
    const saved = listWorkflowRuns(runs);
    expect(saved.some((r) => r.id === record.id)).toBe(true);
    const onDisk = JSON.parse(readFileSync(join(runs, `${record.id}.json`), "utf-8")) as { status: string };
    expect(onDisk.status).toBe("completed");
    expect(existsSync(join(runs, `${record.id}.json`))).toBe(true);
  }, 120_000);

  test("mmorpg regression: counts still match the P4.9 workflow run", async () => {
    const pack = fixturePack("mmorpg");
    const runs = tmp.dir("ra-wf-runs-");
    const record = await runWorkflow(inventoryDef(), {
      cwd: packRoot(pack),
      inputs: { pack: "mmorpg" },
      pack,
      runsDir: runs,
    });
    expect(record.status).toBe("completed");
    const result = record.result ?? "";
    // Floors, not exact, kept from the live-tree days — the mmorpg tree
    // grows between RA runs (46 suites / 1314 sites at P4.9; 47 suites /
    // 1408 sites by 2026-12-10, when the exact "46" pin failed on
    // a healthy tree). The synthetic tree clears them (46 suites / 1,380 sites).
    const suites = Number(/Python suites: (\d+) suites/.exec(result)?.[1] ?? 0);
    expect(suites).toBeGreaterThanOrEqual(46);
    const sites = Number(/(\d+) check\(\) call sites/.exec(result)?.[1] ?? 0);
    expect(sites).toBeGreaterThanOrEqual(1314);
  }, 120_000);
});
