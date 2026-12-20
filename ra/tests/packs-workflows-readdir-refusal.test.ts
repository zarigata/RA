// tests/packs-workflows-readdir-refusal.test.ts — W1-m residual
// (2026-12-20): packs/workflows own-store scans materialised the
// whole directory via readdirSync before filtering. Now streaming
// bounded scans (cap 4096, real packs 5 / workflows 7 / runs 16):
// loadPacks/loadWorkflows report a named failure (subset never
// silent, no further workflow modules imported); listWorkflowRuns
// refuses by name (partial history never presents as whole; Board
// drops the section, daemon 500s named). Normal dirs identical.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPacks, PACKS_DIR_SCAN_MAX } from "../src/packs/pack.ts";
import { loadWorkflows, scaffoldWorkflow, WORKFLOW_DIR_SCAN_MAX } from "../src/workflows/load.ts";
import { listWorkflowRuns, WorkflowRunsError, WORKFLOW_RUNS_SCAN_MAX } from "../src/workflows/runs.ts";
import { workflowRunTasks } from "../src/server/web.ts";

const tmpDirs: string[] = [];
afterEach(() => {
  delete process.env.RA_WORKFLOWS_DIR;
  delete process.env.RA_WORKFLOWS_RUNS_DIR;
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "ra-packs-workflows-readdir-"));
  tmpDirs.push(d);
  return d;
}
function fill(d: string, n: number): void {
  mkdirSync(d, { recursive: true });
  for (let i = 0; i < n; i++) writeFileSync(join(d, `junk${String(i).padStart(5, "0")}`), "x");
}

describe("packs/workflows readdir refusal", () => {
  test("caps finite, above real stores", () => {
    expect([PACKS_DIR_SCAN_MAX, WORKFLOW_DIR_SCAN_MAX, WORKFLOW_RUNS_SCAN_MAX]).toEqual([4096, 4096, 4096]);
  });

  test("packs: oversize dir named failure, normal/missing identical", () => {
    const d = tmp();
    writeFileSync(join(d, "bad.json"), "{nope");
    const normal = loadPacks(d);
    expect(normal.packs).toEqual([]);
    expect(normal.failures.map((f) => f.file)).toEqual(["bad.json"]);
    fill(d, PACKS_DIR_SCAN_MAX + 1);
    const over = loadPacks(d);
    expect(over.failures.some((f) => f.file === d && f.errors.join(" ").includes("more than 4096 entries"))).toBe(true);
    expect(loadPacks(join(d, "missing")).failures[0]!.errors).toEqual(["packs directory does not exist"]);
    const empty = tmp();
    expect(loadPacks(empty)).toEqual({ packs: [], failures: [] });
  });

  test("workflows: oversize dir named failure, normal identical", async () => {
    const d = tmp();
    process.env.RA_WORKFLOWS_DIR = d;
    scaffoldWorkflow("my-flow", d);
    const normal = await loadWorkflows(d);
    expect(normal.failures).toEqual([]);
    expect(normal.workflows.map((w) => w.def.name)).toEqual(["my-flow"]);
    fill(d, WORKFLOW_DIR_SCAN_MAX + 1);
    const over = await loadWorkflows(d);
    expect(over.failures.some((f) => f.file === d && f.errors.join(" ").includes("more than 4096 entries"))).toBe(true);
    expect(over.workflows.length).toBeLessThanOrEqual(1);
  });

  test("runs: oversize dir refuses by name; Board drops section; normal/missing identical", () => {
    const d = tmp();
    const rec = { id: "r1", workflow: "w", status: "completed", startedAt: "2026-12-20T00:00:00Z", steps: [], totals: { tokensIn: 1, tokensOut: 2, costUsd: 0, wallMs: 3 } };
    writeFileSync(join(d, "r1.json"), JSON.stringify(rec));
    expect(listWorkflowRuns(d).map((r) => r.id)).toEqual(["r1"]);
    expect(listWorkflowRuns(join(d, "missing"))).toEqual([]);
    fill(d, WORKFLOW_RUNS_SCAN_MAX + 1);
    expect(() => listWorkflowRuns(d)).toThrow(WorkflowRunsError);
    expect(() => listWorkflowRuns(d)).toThrow("more than 4096 entries");
    process.env.RA_WORKFLOWS_RUNS_DIR = d;
    expect(workflowRunTasks()).toEqual([]);
  });
});
