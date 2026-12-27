// tests/pack-inventory-workflow.test.ts — P5.4: the pack-inventory
// workflow derives its steps from the bound pack's inventory spec
// (any pack), proven recorded on zaryville with counts matching the
// P4.7 pack proof (85 suites / 7,776 check() sites / 478 gd files).

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineWorkflow, expandPackInventory, runWorkflow, validateWorkflow, listWorkflowRuns, type WorkflowDef } from "../src/workflows/index.ts";
import { findPack, packRoot, type ProjectPack } from "../src/packs/pack.ts";

const repoRoot = join(import.meta.dir, "..", "..");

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
    const runs = mkdtempSync(join(tmpdir(), "ra-wf-runs-"));
    await expect(runWorkflow(inventoryDef(), { cwd: repoRoot, inputs: { pack: "zaryville" }, runsDir: runs }))
      .rejects.toThrow("--pack <pack>");
    rmSync(runs, { recursive: true, force: true });
  });
});

// The recorded runs below inventory the LIVE fleet trees: pack roots are
// "~/workspace/projects/<game>", expanded against the real home. Under a
// temp HOME (settled offline verification) or on a machine without the
// sibling trees, that root does not exist and the workflow correctly
// reports "failed" — which used to surface as 2 permanent known-fails in
// every temp-HOME full run, masking real regressions. Gate honestly:
// skip (reported as skip, never pass) when the live tree is absent; a
// present-but-broken tree still fails. Same env-gate pattern as the
// gpg-dependent installer tests.
export function livePackTreePresent(pack: ProjectPack): boolean {
  try {
    return statSync(packRoot(pack)).isDirectory();
  } catch {
    return false;
  }
}
const liveTreeTest = (packName: string) =>
  test.skipIf(!livePackTreePresent(findPack(packName)));

describe("pack-inventory live-tree gate", () => {
  test("present dir gates in; missing path and plain file gate out", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-pack-gate-"));
    const file = join(dir, "not-a-tree");
    writeFileSync(file, "x");
    const base = findPack("zaryville");
    expect(livePackTreePresent({ ...base, root: dir })).toBe(true);
    expect(livePackTreePresent({ ...base, root: join(dir, "missing") })).toBe(false);
    expect(livePackTreePresent({ ...base, root: file })).toBe(false);
    expect(livePackTreePresent({ ...base, root: "" })).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("pack-inventory recorded run (zaryville)", () => {
  liveTreeTest("zaryville")("counts match the P4.7 proof and the run record is saved", async () => {
    const pack = findPack("zaryville");
    const runs = mkdtempSync(join(tmpdir(), "ra-wf-runs-"));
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
    // Floors, not exact pins: the inventory runs against the LIVE fleet tree,
    // which grows under its own crews (7776 -> 7777 check() sites at zaryville
    // 9515788 broke the exact pin). Undercounting still fails; growth passes.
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
    rmSync(runs, { recursive: true, force: true });
  }, 120_000);

  liveTreeTest("mmorpg")("mmorpg regression: counts still match the P4.9 workflow run", async () => {
    const pack = findPack("mmorpg");
    const runs = mkdtempSync(join(tmpdir(), "ra-wf-runs-"));
    const record = await runWorkflow(inventoryDef(), {
      cwd: packRoot(pack),
      inputs: { pack: "mmorpg" },
      pack,
      runsDir: runs,
    });
    expect(record.status).toBe("completed");
    const result = record.result ?? "";
    // Live-tree counts: floors, not exact — the mmorpg tree grows
    // between RA runs (46 suites / 1314 sites at P4.9; 47 suites /
    // 1408 sites by 2026-12-10, when the exact "46" pin failed on
    // a healthy tree). A shrink below the P4.9 floor still fails.
    const suites = Number(/Python suites: (\d+) suites/.exec(result)?.[1] ?? 0);
    expect(suites).toBeGreaterThanOrEqual(46);
    const sites = Number(/(\d+) check\(\) call sites/.exec(result)?.[1] ?? 0);
    expect(sites).toBeGreaterThanOrEqual(1314);
    rmSync(runs, { recursive: true, force: true });
  }, 120_000);
});
