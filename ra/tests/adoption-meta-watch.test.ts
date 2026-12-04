// tests/adoption-meta-watch.test.ts — P5.3-prep: fleet adoption
// bundles (docs/adoption/<pack>/) pinned against the shipped packs
// (validation, byte-identity, brief contents, claim-first landing),
// and the meta-watch workflow (validator + recorded runs proving
// both branch routes, gate passes, and run-record persistence).

import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validatePack } from "../src/packs/pack.ts";
import { listWorkflowRuns, loadWorkflows, resolveInputs, runWorkflow, validateWorkflow } from "../src/workflows/index.ts";
import metaWatch from "../../workflows/meta-watch.ts";

const REPO = join(import.meta.dir, "..", "..");
const PROJECTS = ["mmorpg", "zaryville", "fuse-racers", "erathia"];

describe("adoption bundles", () => {
  for (const name of PROJECTS) {
    test(`${name}: pack validates, bundle is byte-identical, brief + landing carry the contract`, () => {
      const shippedPath = join(REPO, "packs", `${name}.json`);
      const bundleDir = join(REPO, "docs", "adoption", name);
      const bundlePackPath = join(bundleDir, "pack.json");

      // Bundle pack.json is a verbatim copy of the shipped pack — no drift.
      expect(readFileSync(bundlePackPath).equals(readFileSync(shippedPath))).toBe(true);

      const { pack, errors } = validatePack(JSON.parse(readFileSync(bundlePackPath, "utf-8")) as unknown);
      expect(errors).toEqual([]);
      expect(pack?.name).toBe(name);

      // RA.md carries the pack's battery + every scoped suite command
      // and the claim record dir + scope rule (renderRaMd output).
      const raMd = readFileSync(join(bundleDir, "RA.md"), "utf-8");
      expect(raMd).toContain(pack!.suites.battery.command.join(" "));
      for (const suite of pack!.suites.scoped) {
        expect(raMd).toContain(suite.command.join(" "));
      }
      expect(raMd).toContain(pack!.claims.recordDir);
      expect(raMd).toContain(pack!.claims.scopeRule);

      // LANDING.md names the claim-first rule and the full landing path.
      const landing = readFileSync(join(bundleDir, "LANDING.md"), "utf-8");
      expect(landing).toContain("Claim the tree first");
      expect(landing).toContain(pack!.claims.recordDir);
      expect(landing).toContain(pack!.root);
      expect(landing).toContain(`ra pack validate ${name}`);
      expect(landing).toContain(`ra pack proof ${name}`);
      expect(landing).toContain("git add RA.md");
      expect(landing).toMatch(/RA never\s+writes/);
    });
  }

  test("PACKS.md adoption-state table lists every bundle as awaiting its fleet crew", () => {
    const packsMd = readFileSync(join(REPO, "docs", "PACKS.md"), "utf-8");
    expect(packsMd).toContain("## Adoption state");
    for (const name of PROJECTS) {
      expect(packsMd).toContain(`docs/adoption/${name}/`);
    }
    expect(packsMd.match(/bundle ready, awaiting fleet crew/g)?.length).toBe(PROJECTS.length);
  });
});

describe("meta-watch workflow", () => {
  test("validator accepts the definition and discovery finds it", async () => {
    expect(validateWorkflow(metaWatch).errors).toEqual([]);
    const { workflows, failures } = await loadWorkflows(REPO);
    expect(failures).toEqual([]);
    expect(workflows.map((w) => w.def.name)).toContain("meta-watch");
  });

  test("inputs: threshold defaults to 3, date is required, snapshots coerce from JSON", () => {
    const resolved = resolveInputs(metaWatch, { date: "2026-12-04", snapshot: '[{"model":"m","rank":1,"source":"s"}]' });
    expect(resolved.threshold).toBe(3);
    expect(resolved.snapshot).toEqual([{ model: "m", rank: 1, source: "s" }]);
    expect(resolved.previous).toEqual([]);
    expect(() => resolveInputs(metaWatch, {})).toThrow("missing required input 'date'");
  });

  async function runMetaWatch(snapshot: unknown[], previous: unknown[]) {
    const cwd = mkdtempSync(join(tmpdir(), "ra-meta-watch-"));
    const runs = mkdtempSync(join(tmpdir(), "ra-meta-watch-runs-"));
    process.env.RA_WORKFLOWS_RUNS_DIR = runs;
    try {
      const inputs = resolveInputs(metaWatch, {
        snapshot: JSON.stringify(snapshot),
        previous: JSON.stringify(previous),
        threshold: "3",
        date: "2026-12-04",
      });
      const record = await runWorkflow(metaWatch, { cwd, inputs, runsDir: runs });
      return { record, cwd, runs };
    } finally {
      delete process.env.RA_WORKFLOWS_RUNS_DIR;
    }
  }

  const previous = [
    { model: "Claude Opus 4.5", rank: 8, source: "BenchLeader" },
    { model: "Gemini 3 Pro", rank: 2, source: "BenchLeader" },
    { model: "GPT-5.5", rank: 5, source: "OpenRouter" },
  ];

  test("recorded run: a 5-rank jump routes to the docs draft and the gate passes", async () => {
    const snapshot = [
      { model: "Claude Opus 4.5", rank: 3, source: "BenchLeader" },
      { model: "Gemini 3 Pro", rank: 2, source: "BenchLeader" },
      { model: "GPT-5.5", rank: 6, source: "OpenRouter" },
    ];
    const { record, cwd, runs } = await runMetaWatch(snapshot, previous);
    try {
      expect(record.status).toBe("completed");

      const readSources = record.steps.find((s) => s.stepId === "read-sources")!;
      expect(readSources.status).toBe("done");
      expect(readSources.tokensIn + readSources.tokensOut).toBe(0); // zero-token tool step
      expect(readSources.summary).toContain("Claude Opus 4.5");

      const scout = record.steps.find((s) => s.stepId === "scout")!;
      expect(scout.status).toBe("done");
      expect(scout.summary).toContain("delta=5");
      expect(scout.summary).toContain("verdict=above");
      expect(scout.summary).toContain("top-mover: Claude Opus 4.5");

      const route = record.steps.find((s) => s.stepId === "route")!;
      expect(route.status).toBe("done");
      expect(route.summary).toContain("draft-entry");

      const draft = record.steps.find((s) => s.stepId === "draft-entry")!;
      expect(draft.status).toBe("done");
      expect(draft.summary).toContain("2026-12-04");
      expect(draft.summary).toContain("CONFIRMED");
      expect(draft.summary).toContain("CORRECTED");
      expect(draft.summary).toContain("Matrix-refresh candidates");
      expect(draft.summary).toContain("Claude Opus 4.5");
      expect(draft.summary).toContain("BenchLeader");

      expect(record.steps.find((s) => s.stepId === "no-change")?.status).toBe("skipped");
      const gate = record.steps.find((s) => s.stepId === "entry-gate")!;
      expect(gate.status).toBe("done");
      expect(gate.summary).toContain("gate PASS");
      expect(record.steps.find((s) => s.stepId === "quiet-gate")?.status).toBe("skipped");
      expect(record.result).toContain("gate PASS");
      expect(record.totals.tokensIn + record.totals.tokensOut).toBeGreaterThan(0);

      // Run record persisted under RA_WORKFLOWS_RUNS_DIR.
      const listed = listWorkflowRuns(runs);
      expect(listed.length).toBe(1);
      expect(listed[0]!.id).toBe(record.id);
      expect(listed[0]!.workflow).toBe("meta-watch");
      expect(existsSync(join(runs, `${record.id}.json`))).toBe(true);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
      rmSync(runs, { recursive: true, force: true });
    }
  });

  test("recorded run: max movement 1 routes to the no-change note and its gate passes", async () => {
    const snapshot = [
      { model: "Claude Opus 4.5", rank: 7, source: "BenchLeader" },
      { model: "Gemini 3 Pro", rank: 2, source: "BenchLeader" },
      { model: "GPT-5.5", rank: 5, source: "OpenRouter" },
    ];
    const { record, cwd, runs } = await runMetaWatch(snapshot, previous);
    try {
      expect(record.status).toBe("completed");

      const scout = record.steps.find((s) => s.stepId === "scout")!;
      expect(scout.summary).toContain("delta=1");
      expect(scout.summary).toContain("verdict=below");

      const route = record.steps.find((s) => s.stepId === "route")!;
      expect(route.summary).toContain("no-change");

      const note = record.steps.find((s) => s.stepId === "no-change")!;
      expect(note.status).toBe("done");
      expect(note.summary).toContain("2026-12-04");
      expect(note.summary).toContain("no ranking change above threshold");

      expect(record.steps.find((s) => s.stepId === "draft-entry")?.status).toBe("skipped");
      expect(record.steps.find((s) => s.stepId === "entry-gate")?.status).toBe("skipped");
      const gate = record.steps.find((s) => s.stepId === "quiet-gate")!;
      expect(gate.status).toBe("done");
      expect(gate.summary).toContain("gate PASS");
      expect(record.result).toContain("gate PASS");

      const listed = listWorkflowRuns(runs);
      expect(listed.length).toBe(1);
      expect(listed[0]!.status).toBe("completed");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
      rmSync(runs, { recursive: true, force: true });
    }
  });
});
