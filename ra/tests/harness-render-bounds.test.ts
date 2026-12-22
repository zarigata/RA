import { describe, expect, test } from "bun:test";
import { formatAuditReport } from "../src/harness/audit.ts";
import { formatGateVerdict, formatDeltaReport, formatProposal } from "../src/harness/iterate.ts";
import { formatArm, harnessArm } from "../src/harness/arms.ts";
import { formatProfile, formatProfileList, listHarnessProfiles } from "../src/harness/matrix.ts";
import { formatResolvedConfig, formatConfigDiff, formatStageTimings } from "../src/harness/resolved-config.ts";

const big = "x".repeat(10_000);
const marked = `${"y".repeat(512)}… [profile id truncated in render: 10000 chars exceeds the 512-char cap]`;

describe("harness render bounds (W1-m)", () => {
  test("normal audit/gate/delta byte-identical shape, no markers", () => {
    const audit = formatAuditReport({ ok: false, auditedProfiles: 2, maxAgeDays: 90, servedChecked: 3, findings: [{ kind: "stale-evidence", subject: "p1", detail: "old" }], removalWarnings: [], floatingAliases: [], checkpointUnknown: ["p2"] } as never);
    expect(audit).toContain("harness audit: 2 evidence-bearing profiles, evidence cap 90d, 3 served ids checked");
    expect(audit).toContain("  stale-evidence p1: old");
    expect(audit).toContain("checkpoint unknown for 1 audited profile(s): p2");
    const gate = formatGateVerdict({ profileId: "p1", status: "pass", suite: "tb", scaffoldVersion: "1", reason: "held", latestRunId: "r2", previousRunId: "r1", degraded: [], flipped: [], tokenWarning: false } as never);
    expect(gate).toContain("ra harness gate p1: PASS (tb, scaffold 1)");
    expect(gate).toContain("  latest r2 vs previous r1");
    const delta = formatDeltaReport([{ profileId: "p1", suite: "tb", live: true, profilePassAt1: 0.5, genericPassAt1: 0.4, deltaPassAt1: 0.1, deltaMedianTokens: -5, deltaMedianWallMs: 7, reworkFlag: false, valid: true }] as never);
    expect(delta).toContain("p1 · tb · 50.0% vs 40.0% · Δ+10.0% · Δtok -5 · Δms +7");
    for (const out of [audit, gate, delta]) { expect(out).not.toContain("truncated"); expect(out).not.toContain("omitted"); }
  });
  test("hostile audit/gate/delta bounded + named, rows capped", () => {
    const audit = formatAuditReport({ ok: false, auditedProfiles: 1, maxAgeDays: 1, servedChecked: 1, findings: Array(100).fill({ kind: big, subject: big, detail: big }), removalWarnings: Array(100).fill({ kind: big, subject: big, detail: big }), floatingAliases: Array(100).fill(big), checkpointUnknown: Array(100).fill(big) } as never);
    expect(audit.length).toBeLessThan(800_000);
    expect(audit).toContain("[finding subject truncated in render: 10000 chars exceeds the 512-char cap]");
    expect(audit).toContain("[finding detail truncated in render: 10000 chars exceeds the 2048-char cap]");
    const gate = formatGateVerdict({ profileId: big, status: "fail", suite: big, scaffoldVersion: big, reason: big, latestRunId: big, previousRunId: big, degraded: Array(100).fill(big), flipped: [], tokenWarning: false } as never);
    expect(gate.length).toBeLessThan(70_000);
    expect(gate).not.toContain("degraded task(s) omitted"); // 100 == list cap, all shown bounded
    const gateMany = formatGateVerdict({ profileId: "p", status: "fail", reason: "r", degraded: Array(250).fill("t"), flipped: [], tokenWarning: false } as never);
    expect(gateMany).toContain("150 more degraded task(s) omitted in render (100-item cap)");
    const delta = formatDeltaReport(Array(1000).fill({ profileId: big, suite: big, live: true, profilePassAt1: 1, genericPassAt1: 0, deltaPassAt1: 1, deltaMedianTokens: 1, deltaMedianWallMs: 1, reworkFlag: true, valid: false, invalidReason: big }) as never);
    expect(delta.length).toBeLessThan(3_500_000); // 1000-row cap x id/prose caps
    const deltaMany = formatDeltaReport(Array(5000).fill({ profileId: "p", suite: "tb", live: true, profilePassAt1: 1, genericPassAt1: 0, deltaPassAt1: 1, deltaMedianTokens: 1, deltaMedianWallMs: 1, valid: true }) as never);
    expect(deltaMany).toContain("4000 more delta row(s) omitted in render (1000-row cap)");
  });
  test("proposal hostile edits/notes/counts bounded, circular edit no crash", () => {
    const circ: Record<string, unknown> = {}; circ.self = circ;
    const out = formatProposal({ id: big, profileId: big, status: "proposed", sourceRunId: big, suite: "tb", scaffoldVersion: "1", live: true, totalFailures: 3, failureCounts: { [big]: 3 }, edits: Array(100).fill({ field: big, from: big, to: circ, rationale: big }), notes: Array(100).fill(big), benchCommand: big, gateCommand: big } as never);
    expect(out.length).toBeLessThan(1_000_000);
    expect(out).toContain("[unserializable value omitted in render]");
    expect(out).toContain("[proposal note truncated in render");
    const normal = formatProposal({ id: "prop-1", profileId: "p1", status: "proposed", sourceRunId: "r1", suite: "tb", scaffoldVersion: "1", live: false, totalFailures: 2, failureCounts: { syntax: 2 }, edits: [{ field: "temperature", from: 0.7, to: 0.5, rationale: "calmer" }], notes: ["n"], benchCommand: "ra bench", gateCommand: "ra gate" } as never);
    expect(normal).toContain("edit temperature: 0.7 → 0.5 — calmer");
    expect(normal).not.toContain("truncated");
  });
  test("arm/profile/list hostile bounded, normal shape kept", () => {
    const arm = harnessArm("generic") as never as Record<string, unknown>;
    const normalArm = formatArm(arm as never);
    expect(normalArm).toContain("generic:");
    expect(normalArm).not.toContain("truncated");
    const hostileArm = formatArm({ ...arm, id: big, tools: Array(250).fill(big), profile: { ...(arm.profile as object), model: big } } as never);
    expect(hostileArm.length).toBeLessThan(70_000);
    expect(hostileArm).toContain("150 more tool(s) omitted in render (100-item cap)");
    const base = listHarnessProfiles()[0]!;
    const normalProfile = formatProfile(base);
    expect(normalProfile).toContain(`(${base.id})`);
    expect(normalProfile).not.toContain("truncated in render");
    const hostileProfile = formatProfile({ ...base, id: big, model: big, notes: big, adapterEvidence: Array(100).fill({ adapterId: big, trainingHarness: big, date: big, claim: big }), requiredRuntimeFeatures: Array(100).fill({ feature: big, degraded: big, verify: big }) } as never);
    expect(hostileProfile.length).toBeLessThan(1_000_000);
    expect(hostileProfile).toContain("[profile notes truncated in render");
    const list = formatProfileList(Array(1000).fill({ ...base, id: big }), big);
    expect(list.length).toBeLessThan(700_000); // 1000-row cap x id cap
    expect(formatProfileList([base], "RA")).toContain("RA harness matrix — 1 profiles");
    const listMany = formatProfileList(Array(5000).fill(base), "RA");
    expect(listMany).toContain("4000 more profile row(s) omitted in render (1000-row cap)");
  });
  test("resolved/diff/timings hostile bounded, normal shape kept", () => {
    const resolved = { servedModel: big, profileId: big, candidateId: big, selected: "profile", experimental: false, selectionReason: big, fingerprint: big, tier: "t", family: "f", systemPrompt: { source: "measured", chars: 10, estTokens: 3, sha256: big }, context: { windowTokens: 1, budgetTokens: 1, effectiveWindowTokens: null, servedContextTokens: null, outputReserveTokens: 1, pressure: { low: 0.5, critical: 0.9 }, compaction: { thresholdFrac: 0.8, verbatimTail: 4, reinjectFiles: 2 }, toolOutput: { headTailChars: 4000, errorContextLines: 2 }, requiredRuntimeFeatures: Array(100).fill(big), unverifiedRuntimeFeatures: Array(100).fill(big) }, tools: { verbs: Array(100).fill(big), toolCallFormat: "native", repair: "none", maxRepairAttempts: 1, editFormat: "patch", promptStyle: "direct" }, reasoning: { profileLevel: "high", effortLevel: "high", effortLabel: "high", applied: "high", supported: true }, sampling: { temperature: 0.7, source: "profile" }, reviewRetry: { selfReview: "none", maxAttempts: 1, transientRetries: 1, completionRepairBound: 1 }, limits: { maxSteps: 10, maxOutputTokens: null, chatTimeoutMs: null, runTimeoutMs: null, taskTimeoutMs: null }, routing: { pinned: false, fallbackAllowed: true, capabilityRouter: false, endpointClass: "local" }, completion: { criteria: Array(100).fill(big) }, settings: { contextLimits: { windowSource: "profile", givenWindowTokens: null, outputSource: "profile", sentOutputTokens: null }, compactionPolicy: { kind: "auto", trigger: "pressure", summaryModel: null }, samplingExtra: { topP: null, topK: null, seed: null }, reasoningInHistory: "strip", stationarity: "bound", disabledFeatures: [], permissions: { approval: "ask", sandbox: "none", network: "off" }, loopBounds: { maxStepsSource: "profile", capsSource: "profile", tokenCapTokens: null, costCapUsd: null } } };
    const out = formatResolvedConfig(resolved as never);
    expect(out.length).toBeLessThan(400_000);
    expect(out).toContain("[selection reason truncated in render: 10000 chars exceeds the 2048-char cap]");
    expect(out).toContain("limits: max steps 10 · max output tokens —");
    const diff = formatConfigDiff(resolved as never, resolved as never, Array(100).fill({ field: big, from: big, to: Array(100).fill(big) }) as never);
    expect(diff.length).toBeLessThan(6_500_000);
    expect(diff).toContain("[diff field truncated in render");
    expect(formatConfigDiff(resolved as never, resolved as never, [])).toContain("no differences");
    expect(formatStageTimings({ queue: { ms: 5, calls: 1 } } as never)).toBe("queue 5ms×1");
    expect(formatStageTimings({ queue: { ms: big, calls: big } } as never).length).toBeLessThan(1_200);
  });
  test("already-marked not re-truncated; hostile shapes no crash", () => {
    const gate = formatGateVerdict({ profileId: marked, status: "pass", reason: "ok", degraded: [], flipped: [], tokenWarning: false } as never);
    expect(gate).toContain(marked);
    for (const fn of [formatAuditReport, formatGateVerdict, formatDeltaReport, formatProposal, formatArm, formatProfile, formatResolvedConfig, formatStageTimings]) {
      expect(() => (fn as (x: never) => string)(null as never)).not.toThrow();
    }
    expect(() => formatProfileList(null as never, null as never)).not.toThrow();
    expect(() => formatConfigDiff(null as never, null as never)).not.toThrow();
    expect(() => formatDeltaReport([null, { profilePassAt1: "x" }] as never)).not.toThrow();
    expect(() => formatAuditReport({ findings: [null], removalWarnings: "no", floatingAliases: [null], checkpointUnknown: [null] } as never)).not.toThrow();
  });
});
