// pilot-fix workflow (live-readiness 2026-12-05, runbook step 2a):
// recorded proof on a synthetic mini-repo — planted bug + pin test
// fixed inside the fence; fence-violation fixture caught by the
// gate; packRootOverride keeps writes in the pilot worktree.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pilotFix from "../../workflows/pilot-fix.ts";
import type { ProjectPack } from "../src/packs/pack.ts";
import { resolveInputs, runWorkflow, validateWorkflow } from "../src/workflows/index.ts";

function fixtureRepo(): string {
  const dir = tmpTracker.dir("ra-pilot-fix-");
  writeFileSync(join(dir, "calc.ts"), "export function add(a: number, b: number): number {\n  return a - b;\n}\n");
  writeFileSync(join(dir, "outside.ts"), "export const label = \"a - b\";\n");
  writeFileSync(
    join(dir, "calc.test.ts"),
    'import { expect, test } from "bun:test";\nimport { add } from "./calc.ts";\ntest("add adds", () => { expect(add(2, 3)).toBe(5); });\n',
  );
  spawnSync("git", ["init", "-q"], { cwd: dir });
  spawnSync("git", ["add", "-A"], { cwd: dir });
  spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "fixture"], { cwd: dir });
  return dir;
}

/** Synthetic pack named mmorpg (requiresPack) bound to the fixture. */
function fixturePack(root: string): ProjectPack {
  return {
    name: "mmorpg",
    version: 1,
    description: "synthetic pilot-fix fixture pack",
    root,
    languages: ["typescript"],
    lead: { projectBudgetTokens: 3_000_000 },
    tools: [{ name: "git-head", class: "read", command: ["git", "rev-parse", "HEAD"] }],
    suites: {
      scoped: [{ name: "go-test", class: "write", command: ["bun", "test", "calc.test.ts"], description: "fixture pin test" }],
      battery: { name: "battery", class: "write", command: ["bun", "test"], description: "fixture battery" },
    },
  } as ProjectPack;
}

function inputs(over: Record<string, string> = {}) {
  return resolveInputs(pilotFix, {
    task: "add() subtracts instead of adding; make add(2,3) === 5 without weakening the pin test",
    fence: JSON.stringify(["calc.ts"]),
    fixFile: "calc.ts",
    fixFrom: "a - b",
    fixTo: "a + b",
    ...over,
  });
}

describe("pilot-fix workflow", () => {
  test("validates with pack tools deferred at discovery, strict with the pack bound", () => {
    expect(validateWorkflow(pilotFix).errors).toEqual([]);
    expect(validateWorkflow(pilotFix, { knownTools: ["go-test", "git-head"], strictTools: true }).errors).toEqual([]);
    expect(pilotFix.requiresPack).toBe("mmorpg");
    const stepBudgets = pilotFix.steps.reduce((s, st) => s + ("budgetTokens" in st ? (st.budgetTokens ?? 0) : 0), 0);
    expect(stepBudgets).toBeLessThanOrEqual(pilotFix.budgetTokens);
  });

  test("recorded proof: pin fails pre-fix, builder fixes inside fence, post-fix passes", async () => {
    const repo = fixtureRepo();
    const record = await runWorkflow(pilotFix, {
      cwd: repo,
      inputs: inputs(),
      mode: "recorded",
      pack: fixturePack(repo),
      runsDir: tmpTracker.dir("ra-pilot-runs-"),
    });
    expect(record.status).toBe("completed");
    const byId = new Map(record.steps.map((s) => [s.stepId, s]));
    expect(byId.get("test-pre")?.testStatus).toBe("fail"); // pin evidence: red before the fix
    expect(byId.get("builder")?.status).toBe("done");
    expect(byId.get("fence-gate")?.status).toBe("done");
    expect(byId.get("fence-gate")?.summary).toContain("fence OK");
    expect(byId.get("test-post")?.testStatus).toBe("pass");
    expect(byId.get("reviewer")?.status).toBe("done");
    expect(byId.get("report")?.status).toBe("done");
    expect(byId.get("report-fail")?.status).toBe("skipped");
    expect(readFileSync(join(repo, "calc.ts"), "utf-8")).toContain("a + b");
    expect(record.totals.tokensIn + record.totals.tokensOut).toBeGreaterThan(0);
  }, 120_000);

  test("fence violation: edit outside the fence fails the gate and stops the run", async () => {
    const repo = fixtureRepo();
    const record = await runWorkflow(pilotFix, {
      cwd: repo,
      inputs: inputs({ fixFile: "outside.ts" }), // fence stays ["calc.ts"]
      mode: "recorded",
      pack: fixturePack(repo),
      runsDir: tmpTracker.dir("ra-pilot-runs-"),
    });
    expect(record.status).toBe("failed");
    const byId = new Map(record.steps.map((s) => [s.stepId, s]));
    expect(byId.get("fence-gate")?.status).toBe("error");
    expect(byId.get("fence-gate")?.summary).toContain("fence violation: outside.ts");
    expect(byId.get("test-post")?.status).toBe("skipped");
    expect(byId.get("report")?.status).toBe("skipped");
  }, 120_000);

  test("packRootOverride: writes land in the pilot worktree, pack root untouched", async () => {
    const packTree = fixtureRepo();
    const worktree = fixtureRepo();
    const record = await runWorkflow(pilotFix, {
      cwd: worktree,
      inputs: inputs(),
      mode: "recorded",
      pack: fixturePack(packTree),
      packRootOverride: worktree,
      runsDir: tmpTracker.dir("ra-pilot-runs-"),
    });
    expect(record.status).toBe("completed");
    expect(readFileSync(join(worktree, "calc.ts"), "utf-8")).toContain("a + b");
    expect(readFileSync(join(packTree, "calc.ts"), "utf-8")).toContain("a - b");
  }, 120_000);
});
