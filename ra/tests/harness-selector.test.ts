// tests/harness-selector.test.ts — P10.1 generic-default selector
// (director order 2026-12-16; docs/muse/HARNESS-REGRESSION-P0.md).
// Pins: generic default without current valid live evidence of
// benefit, proven profiles kept on valid evidence (not blanket-
// replaced), explicit experimental override labelled, selection
// reason + profile fingerprint recorded, and hostile evidence
// (zero-token baseline, provider-dead leg, recorded lane, stale,
// future-dated, fingerprint drift, wrong task-family, no benefit).

import { describe, expect, test } from "bun:test";
import { genericProfile, resolveHarness, type HarnessProfile } from "../src/harness/matrix.ts";
import {
  EVIDENCE_FRESHNESS_DAYS,
  evidenceFromSummaries,
  experimentalOverrideFromEnv,
  judgeEvidence,
  profileFingerprint,
  selectHarness,
  type ProfileEvidence,
} from "../src/harness/selector.ts";
import { profileSummary, resolveForcedHarness, resolveRunHarness } from "../src/harness/wiring.ts";
import type { BenchSummary } from "../src/bench/run.ts";

const NOW = new Date("2026-12-16T12:00:00Z");
const candidate = resolveHarness("claude-opus-5.5");

function evidence(patch: Partial<ProfileEvidence> = {}): ProfileEvidence {
  return {
    profileId: candidate.id,
    taskFamily: "tb",
    runId: "bench-test-1",
    date: "2026-12-10",
    live: true,
    profilePassAt1: 0.6,
    genericPassAt1: 0.4,
    profileMedianTokens: 5000,
    genericMedianTokens: 4000,
    profileCleanPassAt1: 0.6,
    genericCleanPassAt1: 0.4,
    ...patch,
  };
}

describe("P10.1 generic-default selector", () => {
  test("no evidence -> generic default, candidate + fingerprint + reason recorded", () => {
    const s = selectHarness(candidate, { evidence: [], now: NOW });
    expect(s.selected).toBe("generic");
    expect(s.profile.id).toBe("generic");
    expect(s.candidateId).toBe(candidate.id);
    expect(s.experimental).toBe(false);
    expect(s.fingerprint).toBe(profileFingerprint(candidate));
    expect(s.reason).toContain("generic default");
    expect(s.reason).toContain(candidate.id);
  });

  test("current valid live evidence of benefit keeps the profile (not blanket-replaced)", () => {
    const s = selectHarness(candidate, { evidence: [evidence()], now: NOW });
    expect(s.selected).toBe("profile");
    expect(s.profile.id).toBe(candidate.id);
    expect(s.experimental).toBe(false);
    expect(s.evidenceRunId).toBe("bench-test-1");
    expect(s.reason).toContain("60.0% vs generic 40.0%");
  });

  test("explicit experimental override selects the profile and is labelled", () => {
    const s = selectHarness(candidate, { evidence: [], experimental: true, now: NOW });
    expect(s.selected).toBe("profile");
    expect(s.experimental).toBe(true);
    expect(s.reason).toContain("EXPERIMENTAL override");
  });

  test("env override is explicit-only (RA_HARNESS_EXPERIMENTAL=1)", () => {
    expect(experimentalOverrideFromEnv({ RA_HARNESS_EXPERIMENTAL: "1" })).toBe(true);
    expect(experimentalOverrideFromEnv({ RA_HARNESS_EXPERIMENTAL: "0" })).toBe(false);
    expect(experimentalOverrideFromEnv({ RA_HARNESS_EXPERIMENTAL: "yes" })).toBe(false);
    expect(experimentalOverrideFromEnv({})).toBe(false);
  });

  test("generic candidate stays generic", () => {
    const s = selectHarness(genericProfile(), { evidence: [], now: NOW });
    expect(s.selected).toBe("generic");
    expect(s.experimental).toBe(false);
  });

  test("unknown/inferred model defaults to generic with candidate named", () => {
    const r = resolveRunHarness("ollama/acme-9b", undefined, { evidence: [], now: NOW });
    expect(r.profile.id).toBe("generic");
    expect(r.selection.candidateId).toBe("acme-9b");
    expect(r.source).toBe("inferred");
  });

  test("resolveRunHarness wires the selector; profileSummary carries the record", () => {
    const r = resolveRunHarness("claude-opus-5.5", undefined, { evidence: [], now: NOW });
    expect(r.profile.id).toBe("generic");
    const summary = profileSummary(r);
    expect(summary.profileId).toBe("generic");
    expect(summary.candidateId).toBe("claude-opus-5.5");
    expect(summary.experimental).toBe(false);
    expect(summary.selectionReason).toContain("generic default");
    expect(summary.fingerprint).toBe(profileFingerprint(candidate));
  });

  test("forced profile by id is the explicit override (bench cells run what they claim)", () => {
    const forced = resolveForcedHarness("claude-opus-5.5");
    expect(forced.profile.id).toBe("claude-opus-5.5");
    expect(forced.selection.experimental).toBe(true);
    expect(forced.selection.reason).toContain("forced by id");
    const forcedGeneric = resolveForcedHarness("generic");
    expect(forcedGeneric.selection.selected).toBe("generic");
    expect(forcedGeneric.selection.experimental).toBe(false);
  });
});

describe("P10.1 evidence validity (hostile)", () => {
  const invalid: Array<[string, Partial<ProfileEvidence>, string]> = [
    ["zero-token generic baseline (historical Qwen4 TB gate bug)", { genericMedianTokens: 0 }, "zero-token"],
    ["zero-token profile leg", { profileMedianTokens: 0 }, "profile leg is invalid"],
    ["negative tokens", { genericMedianTokens: -5 }, "zero-token"],
    ["provider-dead generic leg", { genericCleanPassAt1: null }, "provider-dead"],
    ["provider-dead profile leg", { profileCleanPassAt1: null }, "provider-dead"],
    ["recorded lane", { live: false }, "recorded-lane"],
    ["no benefit (equal)", { profilePassAt1: 0.4 }, "no benefit"],
    ["worse than generic (Kimi TB shape)", { profilePassAt1: 0.11, genericPassAt1: 0.22 }, "no benefit"],
    ["stale evidence", { date: "2026-01-01" }, "stale"],
    ["future-dated evidence", { date: "2027-06-01" }, "future"],
    ["unparseable date", { date: "not-a-date" }, "unparseable"],
    ["evidence for another profile", { profileId: "someone-else" }, "not 'claude-opus-5.5'"],
    ["non-finite pass@1", { profilePassAt1: Number.NaN }, "non-finite"],
    ["fingerprint drift (config changed since evidence)", { fingerprint: "deadbeefdeadbeef" }, "fingerprint"],
  ];
  for (const [name, patch, needle] of invalid) {
    test(`invalid: ${name}`, () => {
      const verdict = judgeEvidence(evidence(patch), candidate, { now: NOW });
      expect(verdict.valid).toBe(false);
      if (!verdict.valid) expect(verdict.why).toContain(needle);
      const s = selectHarness(candidate, { evidence: [evidence(patch)], now: NOW });
      expect(s.selected).toBe("generic");
    });
  }

  test("matching fingerprint evidence is valid; legacy unfingerprinted accepted but named", () => {
    const fingerprinted = selectHarness(candidate, {
      evidence: [evidence({ fingerprint: profileFingerprint(candidate) })],
      now: NOW,
    });
    expect(fingerprinted.selected).toBe("profile");
    expect(fingerprinted.reason).not.toContain("legacy");
    const legacy = selectHarness(candidate, { evidence: [evidence()], now: NOW });
    expect(legacy.reason).toContain("legacy summary, no config fingerprint");
  });

  test("task-family must match when requested; any family counts otherwise", () => {
    const ev = [evidence({ taskFamily: "pro" })];
    expect(selectHarness(candidate, { evidence: ev, taskFamily: "tb", now: NOW }).selected).toBe("generic");
    expect(selectHarness(candidate, { evidence: ev, taskFamily: "pro", now: NOW }).selected).toBe("profile");
    expect(selectHarness(candidate, { evidence: ev, now: NOW }).selected).toBe("profile");
  });

  test("freshness boundary: exactly at the limit counts, beyond does not", () => {
    const atLimit = new Date(NOW.getTime() - EVIDENCE_FRESHNESS_DAYS * 86_400_000).toISOString();
    const beyond = new Date(NOW.getTime() - (EVIDENCE_FRESHNESS_DAYS + 2) * 86_400_000).toISOString();
    expect(judgeEvidence(evidence({ date: atLimit }), candidate, { now: NOW }).valid).toBe(true);
    expect(judgeEvidence(evidence({ date: beyond }), candidate, { now: NOW }).valid).toBe(false);
  });

  test("latest valid evidence wins even when a newer invalid record exists", () => {
    const s = selectHarness(candidate, {
      evidence: [
        evidence({ runId: "bench-old-valid", date: "2026-12-01" }),
        evidence({ runId: "bench-new-invalid", date: "2026-12-15", genericMedianTokens: 0 }),
      ],
      now: NOW,
    });
    // A newer invalid run does not void older valid evidence, but the
    // valid run is the one cited.
    expect(s.selected).toBe("profile");
    expect(s.evidenceRunId).toBe("bench-old-valid");
  });
});

describe("P10.1 fingerprint", () => {
  test("stable for identical config; behaviour edits change it; notes do not", () => {
    const a = profileFingerprint(candidate);
    expect(profileFingerprint({ ...candidate })).toBe(a);
    expect(profileFingerprint({ ...candidate, notes: "edited note" })).toBe(a);
    expect(profileFingerprint({ ...candidate, aliases: ["x"] })).toBe(a);
    const behaviourEdit: HarnessProfile = { ...candidate, retry: { ...candidate.retry, maxAttempts: 9 } };
    expect(profileFingerprint(behaviourEdit)).not.toBe(a);
    const editFormat: HarnessProfile = { ...candidate, editFormat: "diff" };
    expect(profileFingerprint(editFormat)).not.toBe(a);
  });
});

describe("P10.1 evidence from summaries", () => {
  function summary(patch: Partial<BenchSummary> = {}): BenchSummary {
    const score = (profileId: string, passAt1: number, medianTokens: number) => ({
      profileId,
      tasks: 12,
      runsPerTask: 3,
      passAt1,
      passAtK: passAt1,
      providerErrors: 0,
      checkUnavailable: 0,
      cleanPassAt1: passAt1,
      unexecutable: { total: 36, failed: 0, rate: 0 },
      unexecutableExact: { total: 36, failed: 0, rate: 0 },
      medianTokens,
      medianWallMs: 1000,
      totalCostUsd: 0,
      perTask: {},
    });
    return {
      runId: "bench-sum-1",
      suite: "tb",
      model: "m",
      live: true,
      endpoint: "configured",
      scaffoldVersion: "v1",
      date: "2026-12-10",
      controls: [],
      scores: [score(candidate.id, 0.6, 5000), score("generic", 0.4, 4000)],
      transitions: [],
      budgetExceeded: false,
      rows: 72,
      ...patch,
    } as BenchSummary;
  }

  test("paired summary yields evidence; unpaired yields none", () => {
    const paired = evidenceFromSummaries([summary()]);
    expect(paired.length).toBe(1);
    expect(paired[0]!.profileId).toBe(candidate.id);
    expect(paired[0]!.genericPassAt1).toBe(0.4);
    const unpaired = summary();
    unpaired.scores = unpaired.scores.filter((s) => s.profileId !== "generic");
    expect(evidenceFromSummaries([unpaired]).length).toBe(0);
    expect(evidenceFromSummaries([]).length).toBe(0);
  });

  test("recorded summary evidence never selects the profile", () => {
    const ev = evidenceFromSummaries([summary({ live: false })]);
    expect(selectHarness(candidate, { evidence: ev, now: NOW }).selected).toBe("generic");
  });
});

describe("W1-m selector entry bounds (2026-12-25)", () => {
  const impossible: Array<[string, Partial<ProfileEvidence>, string]> = [
    ["pass@1 above 1", { profilePassAt1: 2.5 }, "impossible pass@1"],
    ["negative pass@1", { genericPassAt1: -0.1 }, "impossible pass@1"],
    ["clean pass@1 NaN", { profileCleanPassAt1: Number.NaN }, "impossible clean pass@1"],
    ["clean pass@1 above 1", { genericCleanPassAt1: 7 }, "impossible clean pass@1"],
    ["median tokens Infinity", { profileMedianTokens: Number.POSITIVE_INFINITY }, "profile leg is invalid"],
    ["median tokens implausible", { genericMedianTokens: 1e15 }, "generic leg is invalid"],
  ];
  for (const [name, patch, needle] of impossible) {
    test(`impossible evidence never selects: ${name}`, () => {
      const verdict = judgeEvidence(evidence(patch), candidate, { now: NOW });
      expect(verdict.valid).toBe(false);
      if (!verdict.valid) expect(verdict.why).toContain(needle);
      expect(selectHarness(candidate, { evidence: [evidence(patch)], now: NOW }).selected).toBe("generic");
    });
  }

  test("invalid selection time cannot prove evidence current", () => {
    expect(judgeEvidence(evidence(), candidate, { now: new Date("junk") }).valid).toBe(false);
    expect(judgeEvidence(evidence(), candidate, { now: "2026-12-16" as never }).valid).toBe(false);
    expect(selectHarness(candidate, { evidence: [evidence()], now: new Date("junk") }).selected).toBe("generic");
  });

  test("junk shapes degrade to generic default, never throw", () => {
    expect(judgeEvidence(null as never, candidate, { now: NOW }).valid).toBe(false);
    expect(selectHarness(candidate, { evidence: {} as never, now: NOW }).selected).toBe("generic");
    expect(selectHarness(candidate, {
      evidence: [evidence({ date: 12345 as never }), null as never],
      now: NOW,
    }).selected).toBe("generic");
    expect(evidenceFromSummaries(null as never)).toEqual([]);
    expect(evidenceFromSummaries([{ scores: [null, { profileId: "generic" }] }] as never)).toEqual([]);
    expect(profileFingerprint(null as never)).toHaveLength(16);
    const circular: any = { ...candidate, pressure: {} };
    circular.pressure.self = circular.pressure;
    expect(profileFingerprint(circular)).toHaveLength(16);
    // Normal fingerprint unchanged by the hostile-shape guard.
    expect(profileFingerprint(candidate)).toBe(profileFingerprint({ ...candidate }));
  });

  test("huge identifiers are truncated in reasons, evidence scan capped and named", () => {
    const verdict = judgeEvidence(evidence({ runId: "x".repeat(100_000), live: false }), candidate, { now: NOW });
    expect(verdict.valid).toBe(false);
    if (!verdict.valid) expect(verdict.why.length).toBeLessThan(700);
    const many = Array.from({ length: 5000 }, (_, i) => evidence({ runId: `r${i}`, live: false }));
    const s = selectHarness(candidate, { evidence: many, now: NOW });
    expect(s.selected).toBe("generic");
    expect(s.reason).toContain("omitted");
    expect(s.reason.length).toBeLessThan(1000);
  });
});
