// tests/profile-iterate-workflow.test.ts — P5.2: the profile-iterate
// workflow + meta-watch iterate candidates + Board gate state.
//
// Recorded proof on synthetic live-flagged summaries: the workflow
// reads a summary, classifies failures, drafts a real proposal file
// (deterministic generator), dry-checks the regression gate against
// a planted pass@1 drop, smoke-gates, and reports — applying
// nothing. The shipped matrix hash is pinned unchanged across the
// run. Meta-watch's above-threshold route now also emits
// profile-iterate candidates for movers with dedicated profiles.

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import metaWatch from "../../workflows/meta-watch.ts";
import profileIterate from "../../workflows/profile-iterate.ts";
import type { BenchRow, BenchSummary, ProfileScore } from "../src/bench/run.ts";
import { recordGateVerdict, saveGateState, evaluateGate } from "../src/harness/iterate.ts";
import { AgentTreeStore, buildBoardState, renderBoard } from "../src/server/web.ts";
import { loadWorkflows, resolveInputs, runWorkflow, validateWorkflow } from "../src/workflows/index.ts";

const REPO = join(import.meta.dir, "..", "..");
const PROFILE_ID = "qwen3-coder-30b";

function score(perTask: Record<string, { n: number; c: number }>, medianTokens = 1000): ProfileScore {
  const ids = Object.keys(perTask);
  return {
    profileId: PROFILE_ID,
    tasks: ids.length,
    runsPerTask: Math.max(...ids.map((id) => perTask[id]!.n)),
    passAt1: ids.reduce((s, id) => s + perTask[id]!.c / perTask[id]!.n, 0) / ids.length,
    passAtK: 0,
    providerErrors: 0,
    checkUnavailable: 0,
    cleanPassAt1: ids.reduce((s2, id) => s2 + perTask[id]!.c / perTask[id]!.n, 0) / ids.length,
    cleanTasks: ids.length,
    invalidRows: 0,
    unknownUsageRows: 0,
    medianTokens,
    medianWallMs: 500,
    totalCostUsd: 0,
    perTask,
    mergeability: { graded: 0, passingGraded: 0, passingMergeable: 0, rate: null, violationsByKind: { "scope-creep": 0, "test-weakening": 0, "scope-delete": 0, style: 0 } },
  };
}

function summary(runId: string, date: string, s: ProfileScore): BenchSummary {
  return {
    runId,
    suite: "tb",
    model: "synthetic-model",
    live: true,
    endpoint: "synthetic",
    scaffoldVersion: "ra-bench-scaffold-v1",
    date,
    controls: [],
    scores: [s],
    transitions: [],
    budgetExceeded: false,
    rows: 0,
  };
}

function row(partial: Partial<BenchRow>): BenchRow {
  return {
    ts: "2026-12-04T00:00:00Z",
    runId: "bench-synth-b",
    suite: "tb",
    taskId: "log-count",
    model: "synthetic-model",
    profileId: PROFILE_ID,
    scaffoldVersion: "ra-bench-scaffold-v1",
    live: true,
    runIndex: 1,
    pass: false,
    tokensIn: 100,
    tokensOut: 50,
    tokensEstimated: false,
    wallMs: 100,
    costUsd: 0,
    ...partial,
  };
}

describe("profile-iterate workflow", () => {
  test("validator accepts the definition and discovery finds it", async () => {
    expect(validateWorkflow(profileIterate).errors).toEqual([]);
    const { workflows, failures } = await loadWorkflows(REPO);
    expect(failures).toEqual([]);
    expect(workflows.map((w) => w.def.name)).toContain("profile-iterate");
  });

  test("recorded run: proposal drafted, planted drop caught by gate-dry, nothing applied", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-iterate-"));
    const runs = mkdtempSync(join(tmpdir(), "ra-iterate-runs-"));
    const matrixPath = join(REPO, "ra", "src", "harness", "matrix.ts");
    const matrixHashBefore = createHash("sha256").update(readFileSync(matrixPath)).digest("hex");
    try {
      // Seed synthetic live-flagged summaries: A full-pass, B dropped
      // (dedupe flipped) with a known failure mix.
      const runsDir = join(cwd, "benchmarks", "runs");
      mkdirSync(runsDir, { recursive: true });
      const a = summary("bench-synth-a", "2026-12-01", score({ "log-count": { n: 3, c: 3 }, dedupe: { n: 3, c: 3 } }));
      const b = summary("bench-synth-b", "2026-12-02", score({ "log-count": { n: 3, c: 2 }, dedupe: { n: 3, c: 0 } }));
      writeFileSync(join(runsDir, "bench-synth-a-summary.json"), JSON.stringify(a, null, 2));
      writeFileSync(join(runsDir, "bench-synth-b-summary.json"), JSON.stringify(b, null, 2));
      const rowsB = [
        row({ taskId: "log-count", failureClass: "tool-call-malformed" }),
        row({ taskId: "log-count", runIndex: 2, pass: true }),
        row({ taskId: "log-count", runIndex: 3, pass: true }),
        row({ taskId: "dedupe", failureClass: "wrong-answer" }),
        row({ taskId: "dedupe", runIndex: 2, failureClass: "wrong-answer" }),
        row({ taskId: "dedupe", runIndex: 3, failureClass: "edit-format-reject" }),
      ];
      writeFileSync(join(runsDir, "bench-synth-b.jsonl"), rowsB.map((r) => JSON.stringify(r)).join("\n") + "\n");
      // Tool steps run `bun run ra/src/cli.ts ...` from the run root.
      symlinkSync(join(REPO, "ra"), join(cwd, "ra"));

      const inputs = resolveInputs(profileIterate, { profile: PROFILE_ID, runId: "bench-synth-b", date: "2026-12-04" });
      const record = await runWorkflow(profileIterate, { cwd, inputs, runsDir: runs });
      expect(record.status).toBe("completed");

      const read = record.steps.find((s) => s.stepId === "read-summary")!;
      expect(read.status).toBe("done");
      expect(read.tokensIn + read.tokensOut).toBe(0);

      const scout = record.steps.find((s) => s.stepId === "scout")!;
      expect(scout.summary).toContain("failures=4");
      expect(scout.summary).toContain("dominant=wrong-answer");
      expect(scout.summary).toContain("tool-call-malformed");

      const builder = record.steps.find((s) => s.stepId === "builder")!;
      expect(builder.status).toBe("done");
      const proposalId = builder.summary.match(/proposal=(\S+)/)?.[1] ?? "";
      expect(proposalId).toStartWith(`prop-${PROFILE_ID}-`);
      const proposalPath = join(cwd, "benchmarks", "proposals", `${proposalId}.json`);
      expect(existsSync(proposalPath)).toBe(true);
      const proposal = JSON.parse(readFileSync(proposalPath, "utf-8")) as {
        status: string;
        edits: Array<{ field: string; cls: string }>;
        candidate: { evalStatus: string };
      };
      expect(proposal.status).toBe("proposed");
      // Field-level mapping: malformed→repair ladder, wrong-answer→temperature/selfReview, edit-reject→editFormat.
      const fields = proposal.edits.map((e) => e.field);
      expect(fields).toContain("editFormat");
      expect(fields.some((f) => f === "temperature" || f === "retry.selfReview")).toBe(true);
      expect(proposal.candidate.evalStatus).toBe("smoke-passed");

      const gateDry = record.steps.find((s) => s.stepId === "gate-dry")!;
      expect(gateDry.status).toBe("done");
      expect(gateDry.summary).toContain("gate-dry: fail");
      expect(gateDry.summary).toContain("dedupe");

      expect(record.steps.find((s) => s.stepId === "smoke-gate")?.status).toBe("done");

      const report = record.steps.find((s) => s.stepId === "report")!;
      expect(report.summary).toContain("profile-iterate:");
      expect(report.summary).toContain("Nothing was applied");

      // The shipped matrix is untouched by the whole run.
      const matrixHashAfter = createHash("sha256").update(readFileSync(matrixPath)).digest("hex");
      expect(matrixHashAfter).toBe(matrixHashBefore);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
      rmSync(runs, { recursive: true, force: true });
    }
  });
});

describe("meta-watch profile-iterate candidates", () => {
  test("above-threshold mover with a dedicated profile emits an iterate candidate", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-meta-iterate-"));
    const runs = mkdtempSync(join(tmpdir(), "ra-meta-iterate-runs-"));
    try {
      const inputs = resolveInputs(metaWatch, {
        snapshot: JSON.stringify([
          { model: "Claude Opus 4.5", rank: 3, source: "BenchLeader" },
          { model: "Gemini 3 Pro", rank: 2, source: "BenchLeader" },
        ]),
        previous: JSON.stringify([
          { model: "Claude Opus 4.5", rank: 8, source: "BenchLeader" },
          { model: "Gemini 3 Pro", rank: 2, source: "BenchLeader" },
        ]),
        threshold: "3",
        date: "2026-12-04",
      });
      const record = await runWorkflow(metaWatch, { cwd, inputs, runsDir: runs });
      const draft = record.steps.find((s) => s.stepId === "draft-entry")!;
      expect(draft.summary).toContain("Profile-iterate candidates");
      expect(draft.summary).toContain("ra harness iterate claude-opus-4.8");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
      rmSync(runs, { recursive: true, force: true });
    }
  });
});

describe("Board gate state", () => {
  test("harness rows carry the last gate verdict and the table renders it", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-board-gate-"));
    try {
      mkdirSync(join(cwd, "benchmarks", "runs"), { recursive: true });
      const verdict = evaluateGate(PROFILE_ID, [
        summary("bench-a", "2026-12-01", score({ "log-count": { n: 3, c: 3 } })),
        summary("bench-b", "2026-12-02", score({ "log-count": { n: 3, c: 1 } })),
      ]);
      expect(verdict.status).toBe("fail");
      saveGateState(recordGateVerdict({ version: 1, profiles: {} }, verdict, "2026-12-02"), join(cwd, "benchmarks", "gate-state.json"));

      const state = buildBoardState(new AgentTreeStore(), Date.now(), cwd);
      const rowFor = state.harnessRows.find((r) => r.id === PROFILE_ID)!;
      expect(rowFor.gate?.verdict).toBe("fail");
      expect(rowFor.gate?.deltaPassAt1).toBeLessThan(0);
      const ungated = state.harnessRows.find((r) => r.id !== PROFILE_ID)!;
      expect(ungated.gate).toBeNull();

      const html = renderBoard(state);
      expect(html).toContain("gate-fail");
      expect(html).toContain("FAIL");
      expect(html).toContain("not gated");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
