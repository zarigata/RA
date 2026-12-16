// tests/bench-protocol.test.ts — P10.6a benchmark protocol adapter
// (director order 2026-12-16; docs/muse/RA-BENCHMARK-PROTOCOL.md).
//
// Pins: manifest freezing (fixture/prompt/tool/model/permissions/
// budget/deadline/task-set pins, hostile refusals), seeded paired
// order reproducibility, mock/dry-run execution with budget hard
// stop + deadline reclassification, all-started primary +
// paired-clean secondary with transparent exclusions, failure
// taxonomy coverage, and promotion refusal (mock numbers are never
// live evidence). All outcomes are scripted mock fixtures; no paid
// or live model runs.

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildProtocolManifest,
  buildProtocolReport,
  formatProtocolReport,
  isProtocolFailureClass,
  isProtocolInfraClass,
  mockAdapter,
  pinTask,
  planPairedOrder,
  runProtocol,
  serializeProtocolRowsJsonl,
  validateInterventions,
  verifyManifestPins,
  writeProtocolRowsJsonl,
  PROTOCOL_FAILURE_CLASSES,
  type ProtocolArmInput,
  type ProtocolManifestInput,
  type ProtocolTaskPin,
} from "../src/bench/protocol.ts";
import { loadSuite, defaultTasksRoot, type BenchTask } from "../src/bench/tasks.ts";

const SHA = "a".repeat(64);
const SHA2 = "b".repeat(64);

function taskPin(id: string, patch: Partial<ProtocolTaskPin> = {}): ProtocolTaskPin {
  return { taskId: id, suite: "tb", fixtureSha: SHA, promptSha: SHA2, timeoutMs: 60_000, ...patch };
}
function arm(id: string, patch: Partial<ProtocolArmInput> = {}): ProtocolArmInput {
  return {
    id, kind: "ra-arm", armId: "generic", agentVersion: "ra test",
    modelRequested: "model-x", permissions: "accept-edits", budgetUsd: null, ...patch,
  };
}
function manifestInput(patch: Partial<ProtocolManifestInput> = {}): ProtocolManifestInput {
  return {
    runId: "protocol-test", lane: "mock", seed: 42, repeats: 2, deadlineMs: 60_000,
    platform: "linux/x64",
    tasks: [taskPin("t1"), taskPin("t2")],
    arms: [arm("E-generic"), arm("E-minimal", { armId: "minimal" })],
    ...patch,
  };
}
const pass = { verifierStatus: "pass" as const, exitCode: 0, elapsedMs: 100, inputTokens: 10, outputTokens: 5, tokensSource: "mock" as const };
const fail = { verifierStatus: "fail" as const, exitCode: 1, elapsedMs: 200, failureClass: "wrong-answer" as const };

describe("manifest freezing", () => {
  test("valid manifest pins everything and hashes deterministically", () => {
    const a = buildProtocolManifest(manifestInput());
    const b = buildProtocolManifest(manifestInput());
    expect(a.manifestSha).toBe(b.manifestSha);
    expect(a.cells).toBe(8);
    expect(a.unmatchedArms).toEqual([]);
    const c = buildProtocolManifest(manifestInput({ seed: 43 }));
    expect(c.manifestSha).not.toBe(a.manifestSha);
  });

  test("live lane is not constructible", () => {
    expect(() => buildProtocolManifest(manifestInput({ lane: "live" as never }))).toThrow(/only dry-run\/mock/);
  });

  test("hostile shapes refused by name", () => {
    const cases: Array<[Partial<ProtocolManifestInput>, RegExp]> = [
      [{ tasks: [] }, /task set is empty/],
      [{ arms: [] }, /arm set is empty/],
      [{ repeats: 0 }, /repeats/],
      [{ repeats: 11 }, /repeats/],
      [{ repeats: 1.5 }, /repeats/],
      [{ seed: 1.5 }, /seed/],
      [{ deadlineMs: 0 }, /deadlineMs/],
      [{ deadlineMs: Number.NaN }, /deadlineMs/],
      [{ tasks: [taskPin("t1"), taskPin("t1")] }, /duplicate task/],
      [{ arms: [arm("E-generic"), arm("E-generic")] }, /duplicate arm/],
      [{ tasks: [taskPin("t1", { fixtureSha: "not-a-hash" })] }, /fixtureSha/],
      [{ tasks: [taskPin("t1", { promptSha: "" })] }, /promptSha/],
      [{ tasks: [taskPin("t1", { timeoutMs: 0 })] }, /timeoutMs omitted/],
      [{ tasks: [taskPin("t1", { timeoutMs: 120_000 })] }, /exceeds manifest deadlineMs/],
      [{ arms: [arm("X", { kind: "bogus" as never })] }, /unknown/],
      [{ arms: [arm("X", { armId: "bogus" as never })] }, /not a known arm/],
      [{ arms: [arm("X", { kind: "ra-cloud" })] }, /ambiguous identity/],
      [{ arms: [arm("X", { agentVersion: "" })] }, /agentVersion pin missing/],
      [{ arms: [arm("X", { modelRequested: "" })] }, /modelRequested pin missing/],
      [{ arms: [arm("X", { permissions: "yolo" as never })] }, /permissions/],
      [{ arms: [arm("X", { budgetUsd: -1 })] }, /budgetUsd/],
      [{ arms: [arm("X", { budgetUsd: Number.NaN })] }, /budgetUsd/],
      [{ arms: [arm("X", { budgetUsd: Number.POSITIVE_INFINITY })] }, /budgetUsd/],
      [{ arms: [{ id: "C-local", kind: "ra-local", agentVersion: "ra test", modelRequested: "m", permissions: "accept-edits", budgetUsd: null }] }, /quantization\/hardware/],
    ];
    for (const [patch, re] of cases) {
      expect(() => buildProtocolManifest(manifestInput(patch))).toThrow(re);
    }
  });

  test("huge inputs refused, not truncated", () => {
    const manyTasks = Array.from({ length: 501 }, (_, i) => taskPin(`t${i}`));
    expect(() => buildProtocolManifest(manifestInput({ tasks: manyTasks }))).toThrow(/exceeds cap 500/);
    const manyArms = Array.from({ length: 17 }, (_, i) => arm(`A${i}`));
    expect(() => buildProtocolManifest(manifestInput({ arms: manyArms }))).toThrow(/exceeds cap 16/);
  });

  test("unmatched models named; secrets/endpoints scrubbed from pins", () => {
    const m = buildProtocolManifest(manifestInput({
      arms: [
        arm("A-ext", { kind: "external-cli", armId: undefined, modelRequested: "model-x", agentVersion: "cli 1.0 https://api.example.com:8443/v1" }),
        arm("E-generic", { modelRequested: "model-y", modelServed: "model-y rev2 api_key=sk-secretvalue123456" }),
      ],
    }));
    expect(m.unmatchedArms).toEqual(["E-generic"]);
    const blob = JSON.stringify(m);
    expect(blob).not.toContain("api.example.com");
    expect(blob).not.toContain("sk-secretvalue123456");
  });

  test("pin drift named per task", () => {
    const m = buildProtocolManifest(manifestInput());
    expect(verifyManifestPins(m, [taskPin("t1"), taskPin("t2")])).toEqual([]);
    const drift = verifyManifestPins(m, [taskPin("t1", { fixtureSha: SHA2 }), taskPin("t3")]);
    expect(drift.join(" ")).toContain("fixture hash drifted");
    expect(drift.join(" ")).toContain("'t2' missing");
    expect(drift.join(" ")).toContain("'t3' not in frozen task set");
  });
});

describe("task pinning", () => {
  test("fixture hash is content-sensitive and prompt hash separate", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-protocol-pin-"));
    try {
      mkdirSync(join(dir, "fixture", "sub"), { recursive: true });
      writeFileSync(join(dir, "fixture", "a.txt"), "hello\n");
      writeFileSync(join(dir, "fixture", "sub", "b.txt"), "world\n");
      const task: BenchTask = {
        meta: { id: "t-pin", suite: "tb", title: "pin", difficulty: "easy", timeoutMs: 1000, expectedFiles: ["a.txt"] },
        dir, instruction: "do the thing",
      };
      const p1 = pinTask(task);
      expect(pinTask(task)).toEqual(p1);
      writeFileSync(join(dir, "fixture", "a.txt"), "hello!\n");
      const p2 = pinTask(task);
      expect(p2.fixtureSha).not.toBe(p1.fixtureSha);
      expect(p2.promptSha).toBe(p1.promptSha);
      expect(pinTask({ ...task, instruction: "do another thing" }).promptSha).not.toBe(p1.promptSha);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("real tb suite pins cleanly", () => {
    const tasks = loadSuite("tb", defaultTasksRoot());
    expect(tasks.length).toBeGreaterThan(0);
    for (const t of tasks) {
      const pin = pinTask(t);
      expect(pin.fixtureSha).toMatch(/^[0-9a-f]{64}$/);
      expect(pin.timeoutMs).toBe(t.meta.timeoutMs);
    }
  });
});

describe("paired order", () => {
  test("same seed reproduces exactly; different seed reorders", () => {
    const m = buildProtocolManifest(manifestInput({ repeats: 3 }));
    const a = planPairedOrder(m);
    expect(planPairedOrder(m)).toEqual(a);
    expect(a.length).toBe(12);
    const other = planPairedOrder(buildProtocolManifest(manifestInput({ repeats: 3, seed: 7 })));
    expect(other.map((c) => `${c.armId}@${c.taskId}#${c.trial}`)).not.toEqual(a.map((c) => `${c.armId}@${c.taskId}#${c.trial}`));
  });

  test("every (task,trial) block contains each arm exactly once, contiguous", () => {
    const m = buildProtocolManifest(manifestInput({ repeats: 3 }));
    const cells = planPairedOrder(m);
    for (let i = 0; i < cells.length; i += m.arms.length) {
      const block = cells.slice(i, i + m.arms.length);
      expect(new Set(block.map((c) => `${c.taskId}#${c.trial}`)).size).toBe(1);
      expect(block.map((c) => c.armId).sort()).toEqual(["E-generic", "E-minimal"]);
    }
    expect(cells.map((c) => c.seq)).toEqual(cells.map((_, i) => i));
  });
});

describe("mock execution + report", () => {
  test("all-started primary, paired-clean secondary, exclusions transparent", async () => {
    const m = buildProtocolManifest(manifestInput());
    const rows = await runProtocol(m, mockAdapter({
      "E-generic": pass,
      "E-minimal/t1": fail,
      "E-minimal/t2/0": { verifierStatus: "not-run", failureClass: "provider-error", exitCode: null },
      "E-minimal/t2/1": pass,
    }));
    expect(rows.length).toBe(8);
    expect(rows.every((r) => r.live === false && r.lane === "mock" && r.manifest_sha === m.manifestSha)).toBe(true);
    const report = buildProtocolReport(m, rows);
    const generic = report.arms.find((a) => a.arm === "E-generic")!;
    const minimal = report.arms.find((a) => a.arm === "E-minimal")!;
    expect(generic.allStartedRate).toBe(1);
    expect(minimal.started).toBe(4);
    expect(minimal.verifiedPasses).toBe(1);
    expect(minimal.allStartedRate).toBe(0.25);
    // t2#0 block is dirty (provider-error) → excluded from paired-clean.
    expect(report.pairedExclusions).toEqual([{ taskId: "t2", trial: 0, dirtyArms: ["E-minimal"] }]);
    expect(minimal.pairedCleanCells).toBe(3);
    expect(minimal.pairedCleanRate).toBeCloseTo(1 / 3);
    expect(minimal.failureTaxonomy).toEqual({ "wrong-answer": 2, "provider-error": 1 });
    expect(report.promotionEligible).toBe(false);
    expect(report.promotionRefusal).toContain("never live evidence");
    expect(generic.legVerdict.valid).toBe(false);
    expect(generic.legVerdict.reasons.join(" ")).toContain("non-live");
    // Per-task paired deltas vs reference arm.
    expect(report.perTaskDeltas).toContainEqual({ taskId: "t1", arm: "E-minimal", delta: -1, blocks: 2 });
    expect(formatProtocolReport(report)).toContain("promotion: REFUSED");
  });

  test("unscripted mock cells are honest not-run rows, cost unknown not zero", async () => {
    const m = buildProtocolManifest(manifestInput({ lane: "dry-run" }));
    const rows = await runProtocol(m, mockAdapter());
    expect(rows.every((r) => r.failure_class === "not-run" && !r.verified_pass)).toBe(true);
    expect(rows.every((r) => r.actual_cost_usd === null && r.cost_source === "unknown")).toBe(true);
    const report = buildProtocolReport(m, rows);
    expect(report.arms[0]!.allStartedRate).toBe(0);
    expect(report.arms[0]!.pairedCleanRate).toBeNull();
    expect(report.arms[0]!.costPerVerifiedSolveUsd).toBeNull();
    expect(report.pairedExclusions.length).toBe(4);
  });

  test("fake pass (verifier pass + failure class) never counts", async () => {
    const m = buildProtocolManifest(manifestInput());
    const rows = await runProtocol(m, mockAdapter({
      "*": { verifierStatus: "pass", failureClass: "wrong-answer", exitCode: 0, elapsedMs: 10 },
    }));
    expect(rows.every((r) => !r.verified_pass)).toBe(true);
  });

  test("missing verifier can never pass and is taxonomy-visible", async () => {
    const m = buildProtocolManifest(manifestInput());
    const rows = await runProtocol(m, mockAdapter({ "*": { verifierStatus: "missing", exitCode: 0, elapsedMs: 10 } }));
    expect(rows.every((r) => !r.verified_pass && r.failure_class === "check-unavailable")).toBe(true);
    expect(rows[0]!.invalid_reasons.join(" ")).toContain("verifier missing");
  });

  test("deadline: verdict past deadline reclassified timeout, pass revoked", async () => {
    const m = buildProtocolManifest(manifestInput());
    const rows = await runProtocol(m, mockAdapter({ "*": { ...pass, elapsedMs: 60_001 } }));
    expect(rows.every((r) => !r.verified_pass && r.failure_class === "timeout" && r.verifier_status === "fail")).toBe(true);
  });

  test("budget hard stop: remaining cells budget-exceeded, never skipped", async () => {
    const m = buildProtocolManifest(manifestInput({
      repeats: 3,
      arms: [arm("E-generic", { budgetUsd: 0.5 })],
    }));
    const rows = await runProtocol(m, mockAdapter({
      "*": { ...pass, actualCostUsd: 0.3, costSource: "mock" },
    }));
    expect(rows.length).toBe(6);
    const stopped = rows.filter((r) => r.failure_class === "budget-exceeded");
    expect(stopped.length).toBe(4); // 0.3 + 0.3 crosses 0.5 after 2 cells
    expect(rows.filter((r) => r.verified_pass).length).toBe(2);
  });

  test("zero budget stops after first known spend", async () => {
    const m = buildProtocolManifest(manifestInput({
      repeats: 2,
      arms: [arm("E-generic", { budgetUsd: 0 })],
      tasks: [taskPin("t1")],
    }));
    const rows = await runProtocol(m, mockAdapter({ "*": { ...pass, actualCostUsd: 0.01, costSource: "mock" } }));
    expect(rows[0]!.verified_pass).toBe(true);
    expect(rows[1]!.failure_class).toBe("budget-exceeded");
  });

  test("adapter throw becomes setup-error row, detail scrubbed", async () => {
    const m = buildProtocolManifest(manifestInput({ tasks: [taskPin("t1")], repeats: 1, arms: [arm("E-generic")] }));
    const throwing = {
      id: "throwing",
      async preflight() { return { ok: true, problems: [] }; },
      async run(): Promise<never> { throw new Error("boom https://internal.example.com:9999/x api_key=sk-leak123456789"); },
      cancel() {},
      normalizeResult(o: never) { return o; },
    };
    const rows = await runProtocol(m, throwing);
    expect(rows[0]!.failure_class).toBe("setup-error");
    expect(rows[0]!.detail).not.toContain("internal.example.com");
    expect(rows[0]!.detail).not.toContain("sk-leak123456789");
  });

  test("cancelled signal yields cancelled rows", async () => {
    const m = buildProtocolManifest(manifestInput());
    const ctl = new AbortController();
    ctl.abort();
    const rows = await runProtocol(m, mockAdapter({ "*": pass }), { signal: ctl.signal });
    expect(rows.every((r) => r.failure_class === "cancelled" && !r.verified_pass)).toBe(true);
  });

  test("unmatched models refuse scaffold inference in report", async () => {
    const m = buildProtocolManifest(manifestInput({
      arms: [arm("E-generic"), arm("E-minimal", { armId: "minimal", modelRequested: "other-model" })],
    }));
    const report = buildProtocolReport(m, await runProtocol(m, mockAdapter({ "*": pass })));
    expect(report.scaffoldInference).toBe("refused-unmatched-models");
    expect(formatProtocolReport(report)).toContain("scaffold-superiority inference refused");
  });

  test("cost per verified solve only when every cost known", async () => {
    const m = buildProtocolManifest(manifestInput({ tasks: [taskPin("t1")], repeats: 2, arms: [arm("E-generic")] }));
    const known = buildProtocolReport(m, await runProtocol(m, mockAdapter({
      "E-generic/t1/0": { ...pass, actualCostUsd: 0.2, costSource: "mock" },
      "E-generic/t1/1": { ...fail, actualCostUsd: 0.2, costSource: "mock" },
    })));
    expect(known.arms[0]!.knownCostUsd).toBeCloseTo(0.4);
    expect(known.arms[0]!.costPerVerifiedSolveUsd).toBeCloseTo(0.4);
    const unknown = buildProtocolReport(m, await runProtocol(m, mockAdapter({ "*": pass })));
    expect(unknown.arms[0]!.knownCostUsd).toBeNull();
    expect(unknown.arms[0]!.costPerVerifiedSolveUsd).toBeNull();
  });
});

describe("failure taxonomy", () => {
  test("protocol classes cover bench classes + setup/auth/budget/cancel/permission/not-run", () => {
    for (const cls of ["tool-call-malformed", "edit-format-reject", "context-overflow", "timeout", "wrong-answer", "provider-error", "check-unavailable", "setup-error", "auth-error", "budget-exceeded", "cancelled", "permission-denied", "not-run", "cheating", "effort-drift"]) {
      expect(isProtocolFailureClass(cls)).toBe(true);
    }
    expect(isProtocolFailureClass("bogus")).toBe(false);
    expect(PROTOCOL_FAILURE_CLASSES.length).toBe(15);
  });

  test("infra classes are never capability verdicts; wrong-answer is", () => {
    for (const cls of ["provider-error", "check-unavailable", "setup-error", "auth-error", "budget-exceeded", "cancelled", "not-run", "effort-drift"]) {
      expect(isProtocolInfraClass(cls)).toBe(true);
    }
    // Cheating is a scored fail, never infra.
    for (const cls of ["wrong-answer", "timeout", "permission-denied", "tool-call-malformed", "cheating"]) {
      expect(isProtocolInfraClass(cls)).toBe(false);
    }
  });
});

describe("CLI surface", () => {
  test("bench protocol plan/dry-run wired, --live refused", async () => {
    const cli = await Bun.file(join(import.meta.dir, "../src/cli.ts")).text();
    expect(cli).toContain('sub === "protocol"');
    expect(cli).toContain("live protocol runs are not authorized");
    expect(cli).toContain("ra bench protocol plan|dry-run");
  });
});

describe("P10.6(a) residual: CIs, time-to-green, interventions, JSONL", () => {
  test("arm pass rates carry Wilson CIs with named denominators", async () => {
    const m = buildProtocolManifest(manifestInput());
    const rows = await runProtocol(m, mockAdapter({
      "E-generic": pass,
      "E-minimal/t1": fail,
      "E-minimal/t2/0": { verifierStatus: "not-run", failureClass: "provider-error", exitCode: null },
      "E-minimal/t2/1": pass,
    }));
    const report = buildProtocolReport(m, rows);
    const minimal = report.arms.find((a) => a.arm === "E-minimal")!;
    expect(minimal.allStartedCI).toMatchObject({ method: "wilson", successes: 1, n: 4, rate: 0.25 });
    expect(minimal.allStartedCI.ciLow).toBeGreaterThan(0);
    expect(minimal.allStartedCI.ciHigh).toBeLessThan(1);
    expect(minimal.judgeableCI.n).toBe(3); // infra excluded from denominator
    expect(minimal.pairedCleanCI.n).toBe(3);
    const generic = report.arms.find((a) => a.arm === "E-generic")!;
    expect(generic.allStartedCI.rate).toBe(1);
    expect(generic.allStartedCI.ciHigh).toBe(1);
    expect(formatProtocolReport(report)).toContain("Wilson 95% CI all-started");
  });

  test("empty rows: CIs null, never-green all tasks, interventions unrecorded", () => {
    const m = buildProtocolManifest(manifestInput());
    const report = buildProtocolReport(m, []);
    const a = report.arms[0]!;
    expect(a.allStartedCI.rate).toBeNull();
    expect(a.judgeableCI.rate).toBeNull();
    expect(a.neverGreenTasks).toEqual(["t1", "t2"]);
    expect(a.medianTimeToGreenMs).toBeNull();
    expect(a.interventions).toEqual({
      recordedTotal: null, total: null, recordedRows: 0, unrecordedRows: 0, invalidRows: 0, perStartedCell: null,
    });
  });

  test("time-to-green: first passing trial + cumulative; never green is null, never 0", async () => {
    const m = buildProtocolManifest(manifestInput({ repeats: 3, arms: [arm("E-generic")] }));
    const rows = await runProtocol(m, mockAdapter({
      "E-generic/t1/0": { ...fail, elapsedMs: 200 },
      "E-generic/t1/1": { ...pass, elapsedMs: 300 },
      "E-generic/t1/2": { ...pass, elapsedMs: 50 },
      "E-generic/t2": { ...fail, elapsedMs: 200 },
    }));
    const a = buildProtocolReport(m, rows).arms[0]!;
    expect(a.timeToGreen).toContainEqual({
      taskId: "t1", firstGreenTrial: 1, timeToGreenMs: 300, cumulativeMs: 500, trials: 3,
    });
    expect(a.timeToGreen).toContainEqual({
      taskId: "t2", firstGreenTrial: null, timeToGreenMs: null, cumulativeMs: null, trials: 3,
    });
    expect(a.greenTasks).toBe(1);
    expect(a.neverGreenTasks).toEqual(["t2"]);
    expect(a.medianTimeToGreenMs).toBe(300);
    expect(a.medianCumulativeToGreenMs).toBe(500);
  });

  test("passing row with unmeasured elapsed: green trial known, times null not 0", async () => {
    const m = buildProtocolManifest(manifestInput({ repeats: 1, tasks: [taskPin("t1")], arms: [arm("E-generic")] }));
    const rows = await runProtocol(m, mockAdapter({ "*": { ...pass, elapsedMs: 0 } }));
    // judgeRow may invalidate a zero-wall pass; either way no 0 time is claimed.
    const a = buildProtocolReport(m, rows).arms[0]!;
    expect(a.timeToGreen[0]!.timeToGreenMs).not.toBe(0);
    expect(a.medianTimeToGreenMs).not.toBe(0);
  });

  test("interventions: recorded totals only when complete; mock default not recorded", async () => {
    const m = buildProtocolManifest(manifestInput({ repeats: 2, tasks: [taskPin("t1")], arms: [arm("E-generic")] }));
    const full = buildProtocolReport(m, await runProtocol(m, mockAdapter({
      "E-generic/t1/0": { ...pass, interventions: 2 },
      "E-generic/t1/1": { ...fail, interventions: 0 },
    })));
    expect(full.arms[0]!.interventions).toEqual({
      recordedTotal: 2, total: 2, recordedRows: 2, unrecordedRows: 0, invalidRows: 0, perStartedCell: 1,
    });
    const partial = buildProtocolReport(m, await runProtocol(m, mockAdapter({
      "E-generic/t1/0": { ...pass, interventions: 3 },
      "E-generic/t1/1": fail,
    })));
    expect(partial.arms[0]!.interventions.recordedTotal).toBe(3);
    expect(partial.arms[0]!.interventions.total).toBeNull(); // partial sum is not a total
    expect(partial.arms[0]!.interventions.perStartedCell).toBeNull();
    const unscripted = await runProtocol(m, mockAdapter());
    expect(unscripted.every((r) => r.intervention_count === null && r.intervention_invalid_reason === null)).toBe(true);
  });

  test("hostile intervention values nulled by name, never totalled", async () => {
    const m = buildProtocolManifest(manifestInput({ repeats: 1, tasks: [taskPin("t1")], arms: [arm("E-generic")] }));
    const hostile: Array<[unknown, RegExp]> = [
      [Number.NaN, /not a count/],
      [Number.POSITIVE_INFINITY, /non-finite/],
      [-1, /negative/],
      [1.5, /not an integer/],
      [1_000_000, /exceeds per-cell cap/],
      ["3", /not a count/],
      [{}, /not a count/],
    ];
    for (const [value, re] of hostile) {
      const rows = await runProtocol(m, mockAdapter({ "*": { ...pass, interventions: value as never } }));
      expect(rows[0]!.intervention_count).toBeNull();
      expect(rows[0]!.intervention_invalid_reason).toMatch(re);
      const a = buildProtocolReport(m, rows).arms[0]!;
      expect(a.interventions.invalidRows).toBe(1);
      expect(a.interventions.total).toBeNull();
    }
    expect(validateInterventions(0)).toEqual({ count: 0, invalidReason: null });
    expect(validateInterventions(null)).toEqual({ count: null, invalidReason: null });
    expect(validateInterventions(undefined)).toEqual({ count: null, invalidReason: null });
  });

  test("JSONL serializer: one redacted row per line, hashes intact, secrets scrubbed", async () => {
    const m = buildProtocolManifest(manifestInput({ repeats: 1, tasks: [taskPin("t1")], arms: [arm("E-generic")] }));
    const rows = await runProtocol(m, mockAdapter({
      "*": { ...pass, interventions: 1, detail: "see https://internal.example.com:9999/x api_key=sk-leak123456789" },
    }));
    const jsonl = serializeProtocolRowsJsonl(rows);
    expect(jsonl.endsWith("\n")).toBe(true);
    const parsed = jsonl.trim().split("\n").map((l) => JSON.parse(l));
    expect(parsed.length).toBe(1);
    expect(parsed[0].manifest_sha).toBe(m.manifestSha);
    expect(parsed[0].fixture_sha).toBe(SHA);
    expect(parsed[0].intervention_count).toBe(1);
    expect(parsed[0].live).toBe(false);
    expect(jsonl).not.toContain("internal.example.com");
    expect(jsonl).not.toContain("sk-leak123456789");
    expect(serializeProtocolRowsJsonl([])).toBe("");
  });

  test("JSONL serializer refuses live claims and re-validates hostile rows", async () => {
    const m = buildProtocolManifest(manifestInput({ repeats: 1, tasks: [taskPin("t1")], arms: [arm("E-generic")] }));
    const rows = await runProtocol(m, mockAdapter({ "*": pass }));
    expect(() => serializeProtocolRowsJsonl([{ ...rows[0]!, live: true as never }])).toThrow(/only dry-run\/mock rows persist/);
    expect(() => serializeProtocolRowsJsonl([{ ...rows[0]!, lane: "live" as never }])).toThrow(/only dry-run\/mock/);
    const hostile = serializeProtocolRowsJsonl([{
      ...rows[0]!,
      intervention_count: -5 as never,
      actual_cost_usd: Number.NaN,
      model_served: "m api_key=sk-leak123456789",
      detail: "bearer abcdefgh12345678",
    }]);
    const parsed = JSON.parse(hostile);
    expect(parsed.intervention_count).toBeNull();
    expect(parsed.intervention_invalid_reason).toMatch(/negative/);
    expect(parsed.actual_cost_usd).toBeNull();
    expect(hostile).not.toContain("sk-leak123456789");
    expect(hostile).not.toContain("abcdefgh12345678");
  });

  test("JSONL writer: creates parents, refuses overwrite, --force replaces, hash matches bytes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-protocol-jsonl-"));
    try {
      const m = buildProtocolManifest(manifestInput({ repeats: 1, tasks: [taskPin("t1")], arms: [arm("E-generic")] }));
      const rows = await runProtocol(m, mockAdapter({ "*": pass }));
      const path = join(dir, "runs", "rows.jsonl");
      const written = writeProtocolRowsJsonl(path, rows);
      expect(written.rows).toBe(1);
      expect(written.overwrote).toBe(false);
      const bytes = await Bun.file(path).text();
      expect(bytes).toBe(serializeProtocolRowsJsonl(rows));
      expect(written.bytes).toBe(new TextEncoder().encode(bytes).length);
      expect(written.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(() => writeProtocolRowsJsonl(path, rows)).toThrow(/refusing to overwrite evidence rows/);
      const forced = writeProtocolRowsJsonl(path, [], { force: true });
      expect(forced.overwrote).toBe(true);
      expect(await Bun.file(path).text()).toBe("");
      expect(() => writeProtocolRowsJsonl("", rows)).toThrow(/--out path is empty/);
      expect(() => writeProtocolRowsJsonl(dir, rows, { force: true })).toThrow(/cannot open/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("CLI --out wired in cli.ts + help registry (completions generated from it)", async () => {
    const cli = await Bun.file(join(import.meta.dir, "../src/cli.ts")).text();
    expect(cli).toContain('"--out"');
    expect(cli).toContain("writeProtocolRowsJsonl");
    expect(cli).toContain("--out persists dry-run rows");
    const help = await Bun.file(join(import.meta.dir, "../src/cli-help.ts")).text();
    expect(help).toContain('{ flag: "--out FILE"');
    expect(help).toContain('{ flag: "--force", description: "protocol dry-run --out:');
  });
});
