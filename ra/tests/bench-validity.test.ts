// tests/bench-validity.test.ts — P10.2 gate fix regression suite
// (director order 2026-12-16; docs/muse/HARNESS-REGRESSION-P0.md).
//
// Pins: an invalid / zero-token / zero-call / provider-dead /
// provider-degraded / non-live baseline can never earn tuned,
// promotion, a gate pass, or profile selection — even when the new
// score increases. Required regressions: old zero-token gate PASS
// replay, unmatched fixtures, fake pass, omitted timeout, impossible
// token usage, missing verifier, hidden routing changes. All
// summaries/rows here are synthetic fixtures (labelled); no paid or
// live model runs.

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { judgeLeg, judgeRow, rowPassCounts, MAX_PLAUSIBLE_ROW_TOKENS } from "../src/bench/validity.ts";
import { evaluateTransition, type TransitionInput } from "../src/bench/status.ts";
import { buildBenchSummary, scoreRows, type BenchRow, type BenchSummary, type ProfileScore } from "../src/bench/run.ts";
import { runVerify, type BenchTask } from "../src/bench/tasks.ts";
import { deltaReport, evaluateGate } from "../src/harness/iterate.ts";
import { evidenceFromSummaries, judgeEvidence, loadProfileEvidence, resetProfileEvidenceCache } from "../src/harness/selector.ts";
import { listHarnessProfiles } from "../src/harness/matrix.ts";
import { buildCapabilityRegistry } from "../src/capability-registry.ts";

const PID = "qwen4-35b-a3b";

function score(perTask: Record<string, { n: number; c: number }>, patch: Partial<ProfileScore> = {}): ProfileScore {
  const ids = Object.keys(perTask);
  const passAt1 = ids.reduce((s, id) => s + perTask[id]!.c / perTask[id]!.n, 0) / ids.length;
  return {
    profileId: PID,
    tasks: ids.length,
    runsPerTask: 3,
    passAt1,
    passAtK: passAt1,
    providerErrors: 0,
    checkUnavailable: 0,
    cleanPassAt1: passAt1,
    cleanTasks: ids.length,
    invalidRows: 0,
    unknownUsageRows: 0,
    unexecutable: { total: 0, failed: 0, rate: null },
    unexecutableExact: { total: 0, failed: 0, rate: null },
    medianTokens: 5000,
    medianWallMs: 1000,
    totalCostUsd: 0,
    perTask,
    ...patch,
  };
}

function summary(runId: string, date: string, sc: ProfileScore, patch: Partial<BenchSummary> = {}): BenchSummary {
  return {
    runId, suite: "tb", model: "served-model-a", live: true, endpoint: "synthetic",
    scaffoldVersion: "ra-bench-scaffold-v1", date, controls: [], scores: [sc],
    transitions: [], budgetExceeded: false, rows: 6, ...patch,
  };
}

const FULL = { a: { n: 3, c: 3 }, b: { n: 3, c: 3 } };
const HALF = { a: { n: 3, c: 2 }, b: { n: 3, c: 1 } };
const ZERO = { a: { n: 3, c: 0 }, b: { n: 3, c: 0 } };

describe("P10.2 old zero-token gate PASS replay (negative control proven pre-fix)", () => {
  test("zero-token provider-dead baseline at 0% can never earn a gate pass, even at +50pts", () => {
    // Pre-fix this exact pair returned status "pass" exit 0
    // ("pass@1 improved 0.0% → 50.0%") — the Dec-5 qwen4 void PASS.
    const v = evaluateGate(PID, [
      summary("bench-void", "2026-12-05", score(ZERO, { medianTokens: 0, cleanPassAt1: null, cleanTasks: 0, providerErrors: 6 })),
      summary("bench-real", "2026-12-11", score(HALF)),
    ]);
    expect(v.status).toBe("refused");
    expect(v.exitCode).toBe(3);
    expect(v.reason).toContain("invalid baseline can never earn a gate pass");
    expect(v.reason).toContain("zero-token");
  });

  test("zero-token latest leg is refused, never a pass and never a quality fail", () => {
    const v = evaluateGate(PID, [
      summary("bench-a", "2026-12-05", score(HALF)),
      summary("bench-b", "2026-12-11", score(FULL, { medianTokens: 0 })),
    ]);
    expect(v.status).toBe("refused");
    expect(v.reason).toContain("invalid latest");
  });

  test("provider-degraded baseline (degraded share over cap) refuses", () => {
    const v = evaluateGate(PID, [
      summary("bench-a", "2026-12-05", score(HALF, { providerErrors: 4, cleanTasks: 2 })),
      summary("bench-b", "2026-12-11", score(FULL)),
    ]);
    expect(v.status).toBe("refused");
    expect(v.reason).toContain("provider-degraded");
  });

  test("incomplete clean denominator refuses (clean rates not comparable)", () => {
    const v = evaluateGate(PID, [
      summary("bench-a", "2026-12-05", score(HALF, { providerErrors: 1, cleanTasks: 1 })),
      summary("bench-b", "2026-12-11", score(FULL)),
    ]);
    expect(v.status).toBe("refused");
    expect(v.reason).toContain("clean-rate denominator incomplete");
  });

  test("valid pair still passes/fails on merit (gate not blanket-refusing)", () => {
    const pass = evaluateGate(PID, [
      summary("bench-a", "2026-12-05", score(HALF)),
      summary("bench-b", "2026-12-11", score(FULL)),
    ]);
    expect(pass.status).toBe("pass");
    const fail = evaluateGate(PID, [
      summary("bench-a", "2026-12-05", score(FULL)),
      summary("bench-b", "2026-12-11", score(HALF)),
    ]);
    expect(fail.status).toBe("fail");
  });
});

describe("P10.2 unmatched fixtures + hidden routing", () => {
  test("task-set mismatch refuses (unmatched fixtures)", () => {
    const v = evaluateGate(PID, [
      summary("bench-a", "2026-12-05", score({ a: { n: 3, c: 1 }, b: { n: 3, c: 1 } })),
      summary("bench-b", "2026-12-11", score({ a: { n: 3, c: 3 }, c: { n: 3, c: 3 } })),
    ]);
    expect(v.status).toBe("refused");
    expect(v.reason).toContain("unmatched fixtures");
  });

  test("hidden model swap between baseline and latest refuses", () => {
    // Pre-fix this returned "pass" (33.3% → 100%).
    const v = evaluateGate(PID, [
      summary("bench-a", "2026-12-05", score(HALF), { model: "model-a" }),
      summary("bench-b", "2026-12-11", score(FULL), { model: "model-b-secretly" }),
    ]);
    expect(v.status).toBe("refused");
    expect(v.reason).toContain("hidden routing");
  });

  test("summary fingerprint binds evidence to config (retry-budget change voids it)", () => {
    const candidate = listHarnessProfiles().find((p) => p.id === PID)!;
    const generic = score(HALF, { profileId: "generic" });
    const profile = score(FULL);
    const s = summary("bench-fp", "2026-12-15", profile, {
      scores: [profile, generic],
      profileFingerprints: { [PID]: "deadbeefdeadbeef" },
      retryBudgets: { [PID]: 99 },
    });
    const [ev] = evidenceFromSummaries([s]);
    expect(ev!.fingerprint).toBe("deadbeefdeadbeef");
    const verdict = judgeEvidence(ev!, candidate, { now: new Date("2026-12-16T00:00:00Z") });
    expect(verdict.valid).toBe(false);
    if (!verdict.valid) expect(verdict.why).toContain("fingerprint");
  });

  test("transition with no model named is hidden routing, never tuned", () => {
    const input: TransitionInput = {
      profileId: PID, suite: "tb", live: true, model: "", endpoint: "e",
      scaffoldVersion: "v1", suiteTaskIds: ["a", "b"], coveredTaskIds: ["a", "b"],
      passAt1: 1, runsPerTask: 3, date: "2026-12-16", medianTokens: 5000,
      cleanPassAt1: 1, cleanTasks: 2, totalRows: 6, providerErrors: 0, checkUnavailable: 0,
    };
    const d = evaluateTransition(input);
    expect(d.tuned).toBe(false);
    expect(d.reason).toContain("hidden routing");
  });

  test("buildBenchSummary records fingerprints + retry budgets from meta", () => {
    const s = buildBenchSummary(
      {
        runId: "bench-x", suite: "tb", model: "m", profileIds: [PID], runs: 1, live: true,
        endpoint: "e", scaffoldVersion: "v1", taskIds: ["a"], suiteTaskIds: ["a"],
        controls: [], startedAt: "2026-12-16T00:00:00Z", cwd: "/tmp",
        profileFingerprints: { [PID]: "abc123" }, retryBudgets: { [PID]: 3 },
      },
      [],
    );
    expect(s.profileFingerprints?.[PID]).toBe("abc123");
    expect(s.retryBudgets?.[PID]).toBe(3);
  });
});

describe("P10.2 tuned transition can never promote an invalid leg", () => {
  const base: TransitionInput = {
    profileId: PID, suite: "tb", live: true, model: "m", endpoint: "e",
    scaffoldVersion: "v1", suiteTaskIds: ["a", "b"], coveredTaskIds: ["a", "b"],
    passAt1: 0.5, runsPerTask: 3, date: "2026-12-16", medianTokens: 5000,
    cleanPassAt1: 0.5, cleanTasks: 2, totalRows: 6, providerErrors: 0, checkUnavailable: 0,
  };
  test("provider-degraded leg (5/6 infra, 1 clean pass) does not tune — pre-fix it did", () => {
    const d = evaluateTransition({ ...base, providerErrors: 5, cleanPassAt1: 1, cleanTasks: 1 });
    expect(d.tuned).toBe(false);
    expect(d.reason).toMatch(/provider-degraded|denominator/);
  });
  test("zero-token leg does not tune even at 100%", () => {
    const d = evaluateTransition({ ...base, passAt1: 1, cleanPassAt1: 1, medianTokens: 0 });
    expect(d.tuned).toBe(false);
    expect(d.reason).toContain("zero-token");
  });
  test("absent median tokens (unrecorded usage) does not tune", () => {
    const { medianTokens: _drop, ...rest } = base;
    expect(evaluateTransition(rest).tuned).toBe(false);
  });
  test("impossible pass@1 (>1) does not tune", () => {
    expect(evaluateTransition({ ...base, passAt1: 1.5 }).tuned).toBe(false);
  });
  test("valid leg still tunes", () => {
    expect(evaluateTransition(base).tuned).toBe(true);
  });
});

function row(patch: Partial<BenchRow> = {}): BenchRow {
  return {
    ts: "2026-12-16T00:00:00Z", runId: "bench-synth", suite: "tb", taskId: "a",
    model: "m", profileId: PID, scaffoldVersion: "v1", live: true, runIndex: 1,
    pass: true, tokensIn: 1000, tokensOut: 100, tokensEstimated: false,
    wallMs: 1000, costUsd: 0, verifierStatus: "pass", timeoutMs: 60_000, ...patch,
  };
}

describe("P10.2 fake pass / missing verifier / impossible usage (rows)", () => {
  test("claimed pass with verifier error or failure class never counts", () => {
    expect(rowPassCounts(row({ verifyError: "boom" }))).toBe(false);
    expect(rowPassCounts(row({ failureClass: "wrong-answer" }))).toBe(false);
    const [s] = scoreRows([row({ verifyError: "boom" }), row({ taskId: "b" })]);
    expect(s!.passAt1).toBe(0.5);
    expect(s!.invalidRows).toBe(1);
  });
  test("missing/failed verifier stamp can never pass", () => {
    expect(rowPassCounts(row({ verifierStatus: "missing" }))).toBe(false);
    expect(rowPassCounts(row({ verifierStatus: "unavailable" }))).toBe(false);
    expect(rowPassCounts(row({ verifierStatus: "not-run" }))).toBe(false);
    expect(judgeRow(row({ verifierStatus: "missing", pass: false })).valid).toBe(false);
  });
  test("live zero-token pass is impossible and never counts", () => {
    expect(rowPassCounts(row({ tokensIn: 0, tokensOut: 0 }))).toBe(false);
  });
  test("impossible usage marked unknown: outcome retained, median excludes it", () => {
    const huge = row({ taskId: "b", tokensIn: 60_000_000, tokensOut: 0 });
    const verdict = judgeRow(huge);
    expect(verdict.usageKnown).toBe(false);
    expect(verdict.valid).toBe(true); // outcome retained
    const [s] = scoreRows([row(), huge]);
    expect(s!.unknownUsageRows).toBe(1);
    expect(s!.medianTokens).toBe(1100); // not ~30M
    expect(s!.passAt1).toBe(1); // passes retained
    expect(judgeRow(row({ tokensIn: -5 })).usageKnown).toBe(false);
    expect(judgeRow(row({ tokensIn: Number.NaN })).usageKnown).toBe(false);
    expect(judgeLeg({ live: true, passAt1: 1, cleanPassAt1: 1, medianTokens: MAX_PLAUSIBLE_ROW_TOKENS + 1, totalRows: 6, tasks: 2, cleanTasks: 2 }).valid).toBe(false);
  });
  test("omitted/invalid timeout stamp invalidates the row", () => {
    expect(judgeRow(row({ timeoutMs: 0 })).valid).toBe(false);
    expect(judgeRow(row({ timeoutMs: Number.NaN })).valid).toBe(false);
  });
  test("summary pass@1 that does not recompute from per-task counts is rejected", () => {
    const v = judgeLeg({
      live: true, passAt1: 1, cleanPassAt1: 1, medianTokens: 5000,
      totalRows: 6, tasks: 2, cleanTasks: 2, perTask: HALF,
    });
    expect(v.valid).toBe(false);
    expect(v.reasons.join(" ")).toContain("does not recompute");
  });
});

describe("P10.2 verifier hardening (runVerify)", () => {
  function fakeTask(verifySource: string | null, timeoutMs = 60_000): { task: BenchTask; dir: string } {
    const dir = mkdtempSync(join(tmpdir(), "ra-verify-"));
    if (verifySource !== null) writeFileSync(join(dir, "verify.ts"), verifySource);
    return {
      dir,
      task: {
        meta: { id: "fake", suite: "tb", title: "fake", difficulty: "easy", timeoutMs, expectedFiles: ["x"] },
        dir, instruction: "fake",
      },
    };
  }
  test("headline pass with zero checks is not a pass (fake pass)", async () => {
    const { task, dir } = fakeTask(`console.log(JSON.stringify({pass:true,checks:[]}));`);
    try {
      const r = await runVerify(task, dir);
      expect(r.pass).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test("headline pass with a failing check is not a pass", async () => {
    const { task, dir } = fakeTask(`console.log(JSON.stringify({pass:true,checks:[{name:"a",pass:false,detail:"no"}]}));`);
    try {
      expect((await runVerify(task, dir)).pass).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test("real verifier pass with all checks green passes", async () => {
    const { task, dir } = fakeTask(`console.log(JSON.stringify({pass:true,checks:[{name:"a",pass:true,detail:"ok"}]}));`);
    try {
      expect((await runVerify(task, dir)).pass).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test("missing verifier can never pass and is named", async () => {
    const { task, dir } = fakeTask(null);
    try {
      const r = await runVerify(task, dir);
      expect(r.pass).toBe(false);
      expect(r.error).toContain("verifier missing");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test("omitted timeout is a named task defect, never unbounded/NaN-killed", async () => {
    const { task, dir } = fakeTask(`console.log(JSON.stringify({pass:true,checks:[{name:"a",pass:true,detail:"ok"}]}));`, Number.NaN);
    try {
      const r = await runVerify(task, dir);
      expect(r.pass).toBe(false);
      expect(r.error).toContain("timeout omitted/invalid");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("P10.2 selector + delta + capability consume the same judge", () => {
  test("provider-degraded paired evidence cannot keep a profile selected", () => {
    const candidate = listHarnessProfiles().find((p) => p.id === PID)!;
    const generic = score(HALF, { profileId: "generic" });
    const profile = score(FULL, { providerErrors: 4, cleanTasks: 1 });
    const [ev] = evidenceFromSummaries([summary("bench-deg", "2026-12-15", profile, { scores: [profile, generic] })]);
    const verdict = judgeEvidence(ev!, candidate, { now: new Date("2026-12-16T00:00:00Z") });
    expect(verdict.valid).toBe(false);
    if (!verdict.valid) expect(verdict.why).toMatch(/provider-degraded|denominator/);
  });

  test("summary-vs-raw-rows mismatch voids evidence (rows are truth)", () => {
    const root = mkdtempSync(join(tmpdir(), "ra-evidence-"));
    try {
      mkdirSync(join(root, "benchmarks", "runs"), { recursive: true });
      const generic = score(HALF, { profileId: "generic" });
      const profile = score(FULL);
      const s = summary("bench-mismatch", "2026-12-15", profile, { scores: [profile, generic] });
      // Legacy summary shape: no cleanTasks recorded.
      const legacy = JSON.parse(JSON.stringify(s)) as BenchSummary;
      for (const sc of legacy.scores) delete (sc as Partial<ProfileScore>).cleanTasks;
      writeFileSync(join(root, "benchmarks", "runs", "bench-mismatch-summary.json"), JSON.stringify(legacy));
      const rows = [
        { profileId: PID, taskId: "a", pass: false }, { profileId: PID, taskId: "b", pass: false },
        { profileId: "generic", taskId: "a", pass: true }, { profileId: "generic", taskId: "b", pass: false },
      ];
      writeFileSync(join(root, "benchmarks", "runs", "bench-mismatch.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n"));
      resetProfileEvidenceCache();
      const [ev] = loadProfileEvidence(root);
      expect(ev!.rowsMismatch).toContain("summary pass@1");
      const candidate = listHarnessProfiles().find((p) => p.id === PID)!;
      expect(judgeEvidence(ev!, candidate, { now: new Date("2026-12-16T00:00:00Z") }).valid).toBe(false);
    } finally {
      resetProfileEvidenceCache();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("delta report flags invalid legs and never rework-flags on them", () => {
    const generic = score(FULL, { profileId: "generic" });
    const profile = score(ZERO, { medianTokens: 0, cleanPassAt1: null, cleanTasks: 0, providerErrors: 6 });
    const rows = deltaReport([summary("bench-d", "2026-12-15", profile, { scores: [profile, generic] })]);
    expect(rows[0]!.valid).toBe(false);
    expect(rows[0]!.invalidReason).toContain("zero-token");
    expect(rows[0]!.reworkFlag).toBe(false);
  });

  test("capability registry: invalid leg never feeds bestPassAt1", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-cap-validity-"));
    try {
      mkdirSync(join(dir, "runs"), { recursive: true });
      writeFileSync(join(dir, "runs", "bench-void-summary.json"), JSON.stringify({
        runId: "bench-void", suite: "tb", model: "fakelan/void", live: true, date: "2026-12-15",
        scores: [{ profileId: PID, tasks: 12, runsPerTask: 3, passAt1: 0.99, cleanPassAt1: null, providerErrors: 36, checkUnavailable: 0, cleanTasks: 0, medianTokens: 0 }],
      }));
      const rec = buildCapabilityRegistry(dir).get("fakelan/void")!;
      expect(rec.suites.tb!.valid).toBe(false);
      expect(rec.bestPassAt1).toBeNull();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
