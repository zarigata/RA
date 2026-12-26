// tests/harness-iterate.test.ts — P5.2: tuned-profile iteration loop.
//
// Pins the loop's laws: the gate judges live summaries only and
// refuses pass@1 drops by name; failure classes map to the profile
// fields that govern them; proposals never tune, never apply stale
// or synthetic evidence to the shipped matrix, and revert restores
// the prior profile call byte-identical. All live-flagged summaries
// here are synthetic fixtures (labelled) — no profile is retuned by
// this suite; apply proofs run against temp matrix copies.

import { describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BenchRow, BenchSummary, ProfileScore } from "../src/bench/run.ts";
import { applyEdits, classifyFailure, proposeEdits } from "../src/harness/failures.ts";
import {
  applyProposal,
  buildProposal,
  countFailures,
  deltaReport,
  evaluateGate,
  IterateError,
  loadGateState,
  profileHash,
  recordGateVerdict,
  revertProposal,
  saveGateState,
} from "../src/harness/iterate.ts";
import { listHarnessProfiles, locateProfileCall, renderProfileCall, type HarnessProfile } from "../src/harness/matrix.ts";

const PROFILE_ID = "qwen3-coder-30b";

function baseProfile(): HarnessProfile {
  const p = listHarnessProfiles().find((x) => x.id === PROFILE_ID);
  if (!p) throw new Error(`fixture profile ${PROFILE_ID} missing`);
  return JSON.parse(JSON.stringify(p)) as HarnessProfile;
}

function score(profileId: string, perTask: Record<string, { n: number; c: number }>, medianTokens = 1000): ProfileScore {
  const ids = Object.keys(perTask);
  const runsPerTask = Math.max(...ids.map((id) => perTask[id]!.n));
  return {
    profileId,
    tasks: ids.length,
    runsPerTask,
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
  };
}

function summary(opts: {
  runId: string;
  live?: boolean;
  scaffoldVersion?: string;
  suite?: "tb" | "pro";
  date?: string;
  scores: ProfileScore[];
}): BenchSummary {
  return {
    runId: opts.runId,
    suite: opts.suite ?? "tb",
    model: "synthetic-model",
    live: opts.live ?? true,
    endpoint: "synthetic",
    scaffoldVersion: opts.scaffoldVersion ?? "ra-bench-scaffold-v1",
    date: opts.date ?? "2026-12-04",
    controls: [],
    scores: opts.scores,
    transitions: [],
    budgetExceeded: false,
    rows: 0,
  };
}

function row(partial: Partial<BenchRow>): BenchRow {
  return {
    ts: "2026-12-04T00:00:00Z",
    runId: "bench-synth",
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

describe("failure classification", () => {
  test("explicit class wins over heuristics", () => {
    expect(classifyFailure({ failureClass: "timeout", verifyError: "edit patch rejected" })).toBe("timeout");
  });
  test("wall-clock at the task timeout classifies as timeout", () => {
    expect(classifyFailure({ wallMs: 60_000, timeoutMs: 60_000 })).toBe("timeout");
  });
  test("verifier signals map to their classes", () => {
    expect(classifyFailure({ verifyError: "context window exceeded" })).toBe("context-overflow");
    expect(classifyFailure({ failedChecks: ["edit-applies"] })).toBe("edit-format-reject");
    expect(classifyFailure({ verifyError: "tool call unparseable" })).toBe("tool-call-malformed");
  });
  test("unknown failures are wrong-answer", () => {
    expect(classifyFailure({ failedChecks: ["output-matches"] })).toBe("wrong-answer");
  });
  test("provider death classifies as provider-error, never wrong-answer (P5.2 live)", () => {
    // Live 2026-12-05: qwen4 route 502'd all night — 120/120 rows were
    // provider death mislabelled wrong-answer.
    expect(classifyFailure({ verifyError: "chatStream 502: <!DOCTYPE html><html>Bad Gateway</html>" })).toBe("provider-error");
    expect(classifyFailure({ verifyError: "gateway upstream connect error" })).toBe("provider-error");
    // Zero-token death: nothing consumed, no verifier check ran.
    expect(classifyFailure({ verifyError: "Agent ptah ended without output", tokensIn: 0, tokensOut: 0, failedChecks: [] })).toBe("provider-error");
    // Pattern priority: an edit rejection at 0 tokens stays edit-format-reject.
    expect(classifyFailure({ verifyError: "Agent ptah ended without applying the requested edits", tokensIn: 0, tokensOut: 0 })).toBe("edit-format-reject");
    // A genuine wrong answer consumed tokens and ran checks.
    expect(classifyFailure({ failedChecks: ["output-matches"], tokensIn: 4000, tokensOut: 900 })).toBe("wrong-answer");
  });
});

describe("failure-class → field mapping", () => {
  test("tool-call-malformed steps repair up and adds an attempt", () => {
    const p = baseProfile();
    p.toolCall = { format: "native", repair: "strict", maxRepairAttempts: 2 };
    const { edits } = proposeEdits(p, { "tool-call-malformed": 3 }, 3);
    expect(edits.find((e) => e.field === "toolCall.repair")?.to).toBe("lenient");
    expect(edits.find((e) => e.field === "toolCall.maxRepairAttempts")?.to).toBe(3);
  });
  test("edit-format-reject moves diff → search-replace", () => {
    const p = baseProfile();
    p.editFormat = "diff";
    const { edits } = proposeEdits(p, { "edit-format-reject": 2 }, 2);
    expect(edits.find((e) => e.field === "editFormat")?.to).toBe("search-replace");
  });
  test("context-overflow shrinks budget and lowers pressure watermarks", () => {
    const p = baseProfile();
    const { edits } = proposeEdits(p, { "context-overflow": 4 }, 4);
    const budget = edits.find((e) => e.field === "contextBudget");
    expect(budget?.to).toBe(Math.max(8192, Math.floor((p.contextBudget * 0.8) / 1000) * 1000));
    expect(edits.find((e) => e.field === "pressure.low")?.to).toBeLessThan(p.pressure.low);
    expect(edits.find((e) => e.field === "pressure.critical")?.to).toBeLessThan(p.pressure.critical);
  });
  test("timeout adds a retry and steps reasoning down", () => {
    const p = baseProfile();
    p.retry = { maxAttempts: 3, selfReview: "on-failure" };
    p.reasoning = "high";
    const { edits } = proposeEdits(p, { timeout: 2 }, 2);
    expect(edits.find((e) => e.field === "retry.maxAttempts")?.to).toBe(4);
    expect(edits.find((e) => e.field === "reasoning")?.to).toBe("medium");
  });
  test("wrong-answer cools temperature and raises self-review", () => {
    const p = baseProfile();
    p.temperature = 0.2;
    p.retry = { maxAttempts: 3, selfReview: "none" };
    const { edits } = proposeEdits(p, { "wrong-answer": 5 }, 5);
    expect(edits.find((e) => e.field === "temperature")?.to).toBe(0.15);
    expect(edits.find((e) => e.field === "retry.selfReview")?.to).toBe("on-failure");
  });
  test("exhausted ladders produce notes, not fake edits", () => {
    const p = baseProfile();
    p.toolCall = { format: "native", repair: "aggressive", maxRepairAttempts: 4 };
    const { edits, notes } = proposeEdits(p, { "tool-call-malformed": 2 }, 2);
    expect(edits).toEqual([]);
    expect(notes.join(" ")).toContain("exhausted");
  });
  test("step-limit ends are timeout, never provider-error (iteration-2 B5)", () => {
    // Real B5 row shape: sandbox banner "network=shared" tripped the
    // bare /network/ provider pattern; 10 such rows across 5 live runs
    // were excluded from clean pass@1 as infra. Agent behaviour.
    const ve = "Agent ptah reached its 24-step limit before finishing. Last tool result: $ tail -c 1 data.clean.txt | od -c\n[Linux bubblewrap/workspace-write; network=shared (netns unavailable)]\nexit 0";
    expect(classifyFailure({ verifyError: ve, tokensIn: 45043, tokensOut: 1430, failedChecks: [] })).toBe("timeout");
    // Bare infra words in tool output are not provider death.
    expect(classifyFailure({ verifyError: "output mentions the gateway and network config", tokensIn: 100, tokensOut: 10 })).toBe("wrong-answer");
    // Real provider death still classifies.
    expect(classifyFailure({ verifyError: "network error: connection reset" })).toBe("provider-error");
  });
  test("check-unavailable is its own infra class (iteration-2 B5)", () => {
    const ve = 'check unavailable: bash-policy could not run (command cannot be checked segment-wise (substitution or unbalanced quotes): ls -la dist/ 2>&1 || echo "dist directory does not exist") — refusing to proceed unchecked. Fix the check';
    expect(classifyFailure({ verifyError: ve, tokensIn: 9000, tokensOut: 400 })).toBe("check-unavailable");
    const { edits, notes } = proposeEdits(baseProfile(), { "check-unavailable": 8 }, 8);
    expect(edits).toHaveLength(0);
    expect(notes.some((n) => n.includes("check-unavailable") && n.includes("not capability"))).toBe(true);
  });
  test("provider-error produces a note, never a profile edit (P5.2 live)", () => {
    const { edits, notes } = proposeEdits(baseProfile(), { "provider-error": 12 }, 12);
    expect(edits).toHaveLength(0);
    expect(notes.some((n) => n.includes("provider-error") && n.includes("not capability"))).toBe(true);
  });

  test("applyEdits resolves dotted fields and rejects unknown ones", () => {
    const p = baseProfile();
    const out = applyEdits(p, [{ field: "toolCall.repair", from: p.toolCall.repair, to: "strict", cls: "tool-call-malformed", rationale: "t" }]);
    expect(out.toolCall.repair).toBe("strict");
    expect(() => applyEdits(p, [{ field: "nope.field", from: 1, to: 2, cls: "timeout", rationale: "t" }])).toThrow("does not resolve");
  });
});

describe("regression gate", () => {
  const full = { "log-count": { n: 3, c: 3 }, dedupe: { n: 3, c: 3 } };
  const dropped = { "log-count": { n: 3, c: 3 }, dedupe: { n: 3, c: 0 } };

  test("pass@1 drop fails and names flipped tasks", () => {
    const v = evaluateGate(PROFILE_ID, [
      summary({ runId: "bench-a", date: "2026-12-01", scores: [score(PROFILE_ID, full)] }),
      summary({ runId: "bench-b", date: "2026-12-02", scores: [score(PROFILE_ID, dropped)] }),
    ]);
    expect(v.status).toBe("fail");
    expect(v.exitCode).toBe(1);
    expect(v.flipped).toEqual(["dedupe"]);
    expect(v.deltaPassAt1).toBeLessThan(0);
  });
  test("equal pass@1 passes; token growth >20% warns without failing", () => {
    const v = evaluateGate(PROFILE_ID, [
      summary({ runId: "bench-a", scores: [score(PROFILE_ID, full, 1000)] }),
      summary({ runId: "bench-b", date: "2026-12-05", scores: [score(PROFILE_ID, full, 1400)] }),
    ]);
    expect(v.status).toBe("pass");
    expect(v.exitCode).toBe(0);
    expect(v.tokenWarning).toBe(true);
  });
  test("improvement passes; tolerance absorbs a small drop", () => {
    const slight = { "log-count": { n: 3, c: 3 }, dedupe: { n: 3, c: 2 } };
    const pair = [
      summary({ runId: "bench-a", scores: [score(PROFILE_ID, full)] }),
      summary({ runId: "bench-b", date: "2026-12-05", scores: [score(PROFILE_ID, slight)] }),
    ];
    expect(evaluateGate(PROFILE_ID, pair).status).toBe("fail");
    expect(evaluateGate(PROFILE_ID, pair, { tolerance: 0.2 }).status).toBe("pass");
  });
  test("recorded-only summaries are refused (exit 3)", () => {
    const v = evaluateGate(PROFILE_ID, [
      summary({ runId: "bench-a", live: false, scores: [score(PROFILE_ID, full)] }),
      summary({ runId: "bench-b", live: false, scores: [score(PROFILE_ID, dropped)] }),
    ]);
    expect(v.status).toBe("refused");
    expect(v.exitCode).toBe(3);
    expect(v.reason).toContain("recorded");
  });
  test("scaffold mismatch and runs mismatch are named refusals", () => {
    const scaffold = evaluateGate(PROFILE_ID, [
      summary({ runId: "bench-a", scores: [score(PROFILE_ID, full)] }),
      summary({ runId: "bench-b", date: "2026-12-05", scaffoldVersion: "ra-bench-scaffold-v2", scores: [score(PROFILE_ID, full)] }),
    ]);
    expect(scaffold.status).toBe("refused");
    expect(scaffold.reason).toContain("scaffold changed");
    const runs = evaluateGate(PROFILE_ID, [
      summary({ runId: "bench-a", scores: [score(PROFILE_ID, full)] }),
      summary({ runId: "bench-b", date: "2026-12-05", scores: [score(PROFILE_ID, { "log-count": { n: 1, c: 1 }, dedupe: { n: 1, c: 1 } })] }),
    ]);
    expect(runs.status).toBe("refused");
    expect(runs.reason).toContain("runs-per-task");
  });
  test("single live summary and missing profile refuse with reasons", () => {
    expect(evaluateGate(PROFILE_ID, [summary({ runId: "bench-a", scores: [score(PROFILE_ID, full)] })]).reason).toContain("only one live");
    expect(evaluateGate("no-such-profile", []).reason).toContain("no bench summaries");
  });
  test("gate state round-trips through the store", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-gate-"));
    try {
      const path = join(dir, "gate-state.json");
      const v = evaluateGate(PROFILE_ID, [
        summary({ runId: "bench-a", scores: [score(PROFILE_ID, full)] }),
        summary({ runId: "bench-b", date: "2026-12-05", scores: [score(PROFILE_ID, dropped)] }),
      ]);
      saveGateState(recordGateVerdict(loadGateState(path), v, "2026-12-05"), path);
      const loaded = loadGateState(path);
      expect(loaded.profiles[PROFILE_ID]?.verdict).toBe("fail");
      expect(loaded.profiles[PROFILE_ID]?.deltaPassAt1).toBeLessThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("delta report", () => {
  test("profile-vs-generic deltas; ≤0 on both suites flags rework", () => {
    const tb = summary({
      runId: "bench-tb",
      scores: [
        score(PROFILE_ID, { a: { n: 3, c: 3 } }, 900),
        score("generic", { a: { n: 3, c: 3 } }, 1000),
      ],
    });
    const pro = summary({
      runId: "bench-pro",
      suite: "pro",
      scores: [
        score(PROFILE_ID, { a: { n: 3, c: 1 } }, 900),
        score("generic", { a: { n: 3, c: 2 } }, 1000),
      ],
    });
    const rows = deltaReport([tb, pro]);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.reworkFlag)).toBe(true);
    const better = deltaReport([
      summary({
        runId: "bench-tb2",
        scores: [score(PROFILE_ID, { a: { n: 3, c: 3 } }), score("generic", { a: { n: 3, c: 1 } })],
      }),
      pro,
    ]);
    expect(better.every((r) => !r.reworkFlag)).toBe(true);
  });

  test("latest paired summary is per (profile, suite), not per suite (P5.2 live)", () => {
    // Live 2026-12-06: the newest tb summary was opus-only — per-suite
    // selection hid glm/bonsai rows entirely.
    const glmTb = summary({
      runId: "bench-glm-tb",
      scores: [score("glm-5.3", { a: { n: 3, c: 1 } }), score("generic", { a: { n: 3, c: 2 } })],
    });
    const opusTb = summary({
      runId: "bench-opus-tb",
      scores: [score("claude-opus-5.5", { a: { n: 1, c: 0 } }), score("generic", { a: { n: 1, c: 0 } })],
    });
    const rows = deltaReport([glmTb, opusTb]);
    expect(rows.map((r) => r.profileId).sort()).toEqual(["claude-opus-5.5", "glm-5.3"]);
    expect(rows.find((r) => r.profileId === "glm-5.3")!.runId).toBe("bench-glm-tb");
    expect(rows.find((r) => r.profileId === "glm-5.3")!.deltaPassAt1).toBeLessThan(0);
  });
});

describe("proposal build / apply / revert", () => {
  function syntheticLiveSummary(): { s: BenchSummary; rows: BenchRow[] } {
    const s = summary({
      runId: "bench-synth-live",
      scores: [score(PROFILE_ID, { "log-count": { n: 3, c: 0 }, dedupe: { n: 3, c: 1 } })],
    });
    const rows = [
      row({ taskId: "log-count", failureClass: "tool-call-malformed" }),
      row({ taskId: "log-count", runIndex: 2, failureClass: "tool-call-malformed" }),
      row({ taskId: "dedupe", failureClass: "wrong-answer" }),
      row({ taskId: "dedupe", runIndex: 2, failureClass: "wrong-answer" }),
      row({ taskId: "dedupe", runIndex: 3, pass: true }),
    ];
    return { s, rows };
  }

  test("buildProposal maps failure classes to edits and never changes evalStatus", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-prop-"));
    try {
      const { s, rows } = syntheticLiveSummary();
      const p = baseProfile();
      const { counts, total } = countFailures(rows, PROFILE_ID);
      expect(total).toBe(4);
      expect(counts["tool-call-malformed"]).toBe(2);
      const proposal = buildProposal(p, s, rows, { proposalsDir: dir });
      expect(proposal.live).toBe(true);
      expect(proposal.candidate.evalStatus).toBe(p.evalStatus);
      expect(proposal.edits.length).toBeGreaterThan(0);
      expect(proposal.benchCommand).toContain("--live");
      expect(existsSync(join(dir, `${proposal.id}.json`))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("apply smoke-gates, rewrites the temp matrix, revert restores byte-identical; shipped matrix untouched", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-apply-"));
    try {
      const realMatrix = join(import.meta.dir, "..", "src", "harness", "matrix.ts");
      const shippedBefore = readFileSync(realMatrix, "utf-8");
      const tempMatrix = join(dir, "matrix.ts");
      copyFileSync(realMatrix, tempMatrix);
      const originalBytes = readFileSync(tempMatrix, "utf-8");
      const changelog = join(dir, "HARNESS_MATRIX.md");

      const { s, rows } = syntheticLiveSummary();
      const proposal = buildProposal(baseProfile(), s, rows, { proposalsDir: dir });
      const applied = applyProposal(proposal.id, { proposalsDir: dir, matrixPath: tempMatrix, changelogPath: changelog });
      expect(applied.status).toBe("applied");
      const afterApply = readFileSync(tempMatrix, "utf-8");
      expect(afterApply).not.toBe(originalBytes);
      expect(locateProfileCall(afterApply, PROFILE_ID)?.text).toBe(applied.newCallText);
      expect(readFileSync(changelog, "utf-8")).toContain(proposal.id);
      expect(readFileSync(realMatrix, "utf-8")).toBe(shippedBefore);

      const reverted = revertProposal(proposal.id, { proposalsDir: dir, matrixPath: tempMatrix, changelogPath: changelog });
      expect(reverted.status).toBe("reverted");
      expect(readFileSync(tempMatrix, "utf-8")).toBe(originalBytes);
      expect(readFileSync(realMatrix, "utf-8")).toBe(shippedBefore);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("synthetic proposals refuse apply without --allow-synthetic; stale proposals refuse", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-refuse-"));
    try {
      const { s, rows } = syntheticLiveSummary();
      const recorded = { ...s, live: false };
      const proposal = buildProposal(baseProfile(), recorded, rows, { proposalsDir: dir });
      expect(proposal.live).toBe(false);
      expect(() => applyProposal(proposal.id, { proposalsDir: dir, matrixPath: join(dir, "m.ts") })).toThrow("synthetic");

      const liveProposal = buildProposal(baseProfile(), s, rows, { proposalsDir: dir });
      const drifted = listHarnessProfiles().map((p) => (p.id === PROFILE_ID ? { ...p, temperature: 0.99 } : p));
      expect(() => applyProposal(liveProposal.id, { proposalsDir: dir, profiles: drifted })).toThrow("stale");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("smoke-failing candidate is refused with exit 1 and no write", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-smoke-"));
    try {
      const { s, rows } = syntheticLiveSummary();
      const proposal = buildProposal(baseProfile(), s, rows, { proposalsDir: dir });
      // Corrupt the candidate below the smoke budget floor (validateProfile
      // alone would pass it; the smoke gate must not).
      const file = join(dir, `${proposal.id}.json`);
      const stored = JSON.parse(readFileSync(file, "utf-8")) as typeof proposal;
      stored.candidate.contextBudget = 1000;
      writeFileSync(file, JSON.stringify(stored, null, 2));
      const tempMatrix = join(dir, "matrix.ts");
      copyFileSync(join(import.meta.dir, "..", "src", "harness", "matrix.ts"), tempMatrix);
      const before = readFileSync(tempMatrix, "utf-8");
      let caught: unknown;
      try {
        applyProposal(proposal.id, { proposalsDir: dir, matrixPath: tempMatrix, changelogPath: join(dir, "C.md") });
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(IterateError);
      expect((caught as IterateError).exitCode).toBe(1);
      expect(readFileSync(tempMatrix, "utf-8")).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("renderProfileCall round-trips through a real module import", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-render-"));
    try {
      const realMatrix = join(import.meta.dir, "..", "src", "harness", "matrix.ts");
      const source = readFileSync(realMatrix, "utf-8");
      // claude-opus-5.5 notes contain parentheses — the locator must not
      // be fooled by them.
      const target = listHarnessProfiles().find((p) => p.id === "claude-opus-5.5")!;
      const span = locateProfileCall(source, target.id);
      expect(span).not.toBeNull();
      const rendered = renderProfileCall(target);
      const next = source.slice(0, span!.start) + rendered + source.slice(span!.end);
      const tempPath = join(dir, "matrix.ts");
      writeFileSync(tempPath, next);
      const mod = (await import(tempPath)) as typeof import("../src/harness/matrix.ts");
      const reloaded = mod.listHarnessProfiles().find((p) => p.id === target.id)!;
      expect(profileHash(reloaded)).toBe(profileHash(target));
      expect(mod.listHarnessProfiles()).toHaveLength(132) // 130 + ling-3.3-flash/hy4.1-flash 2026-12-26;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
