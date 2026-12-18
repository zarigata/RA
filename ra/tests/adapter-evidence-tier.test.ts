// tests/adapter-evidence-tier.test.ts — ROADMAP 518 harness-adapter
// evidence tier (meta-watch 2026-12-10). Pins: adapter scores are
// labelled harness-paired with adapter id + training harness, never
// bare-model; the inkling-2-mini adapter row renders in formatProfile
// and docs/HARNESS_MATRIX.md; incomplete adapter rows fail schema
// validation; the selector/tuned gate refuses adapter-tier records
// (named or unnamed) and unknown tiers, while harness-paired RA bench
// evidence still earns selection.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  formatProfile,
  listHarnessProfiles,
  profilePatchDiff,
  renderProfileCall,
  resolveHarness,
  validateProfile,
  type HarnessProfile,
} from "../src/harness/matrix.ts";
import {
  evidenceFromSummaries,
  judgeEvidence,
  selectHarness,
  type ProfileEvidence,
} from "../src/harness/selector.ts";
import type { BenchSummary } from "../src/bench/run.ts";

const NOW = new Date("2026-12-17T12:00:00Z");
const inkling = resolveHarness("inkling-2-mini");

function evidence(patch: Partial<ProfileEvidence> = {}): ProfileEvidence {
  return {
    profileId: inkling.id,
    taskFamily: "tb",
    runId: "bench-adapter-1",
    date: "2026-12-15",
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

describe("ROADMAP 518 adapter evidence tier", () => {
  test("inkling-2-mini carries the codex-adapted row, labelled not bare-model", () => {
    expect(inkling.adapterEvidence).toHaveLength(1);
    const row = inkling.adapterEvidence![0]!;
    expect(row.adapterId).toBe("inkling-2-mini-codex-adapted");
    expect(row.trainingHarness).toBe("codex");
    expect(row.date).toBe("2026-12-03");
    expect(row.claim).toContain("[maker card]");
    expect(row.claim).toContain("not bare-model");
    // Adapter evidence never tunes the profile by itself.
    expect(inkling.evalStatus).not.toBe("live-eval");
  });

  test("formatProfile renders tier + pairing", () => {
    const text = formatProfile(inkling);
    expect(text).toContain("evidence adapter inkling-2-mini-codex-adapted (trained in codex, 2026-12-03)");
    expect(text).toContain("harness-paired, not bare-model");
    const plain = formatProfile(resolveHarness("claude-opus-5.5"));
    expect(plain).not.toContain("evidence adapter");
  });

  test("HARNESS_MATRIX.md renders the adapter row with its tier", () => {
    const doc = readFileSync(join(import.meta.dir, "..", "..", "docs", "HARNESS_MATRIX.md"), "utf8");
    expect(doc).toContain("`inkling-2-mini` | adapter | `inkling-2-mini-codex-adapted` | codex | 2026-12-03");
    expect(doc).toContain("never cited as bare-model");
  });

  test("every registry adapter row is complete (schema-valid)", () => {
    for (const p of listHarnessProfiles()) {
      expect(validateProfile(p)).toEqual([]);
    }
  });

  test("incomplete/hostile adapter rows fail validation by name", () => {
    const bad = (rows: unknown): HarnessProfile =>
      ({ ...inkling, adapterEvidence: rows }) as HarnessProfile;
    const good = inkling.adapterEvidence![0]!;
    expect(validateProfile(bad([])).join(" ")).toContain("adapterEvidence must be an array of 1..8");
    expect(validateProfile(bad([{ ...good, adapterId: " " }])).join(" ")).toContain("adapterId must name the adapter");
    expect(validateProfile(bad([{ ...good, trainingHarness: "" }])).join(" ")).toContain("trainingHarness must name");
    expect(validateProfile(bad([{ ...good, date: "2026-02-30" }])).join(" ")).toContain("date must be a real calendar date");
    expect(validateProfile(bad([{ ...good, claim: "x".repeat(501) }])).join(" ")).toContain("claim must carry");
    expect(validateProfile(bad([null])).join(" ")).toContain("must be an object");
    expect(validateProfile(bad(Array.from({ length: 9 }, () => good))).join(" ")).toContain("1..8 rows");
    expect(validateProfile(bad([{ ...good, adapterId: "a".repeat(129) }])).join(" ")).toContain("adapterId");
  });

  test("proposal round-trip preserves adapter rows (patch diff + render)", () => {
    expect(profilePatchDiff(inkling).adapterEvidence).toEqual(inkling.adapterEvidence);
    expect(renderProfileCall(inkling)).toContain("inkling-2-mini-codex-adapted");
  });

  test("gate refuses named adapter-tier evidence as bare-model/tuned proof", () => {
    const verdict = judgeEvidence(
      evidence({ evidenceTier: "adapter", adapterId: "inkling-2-mini-codex-adapted", trainingHarness: "codex" }),
      inkling,
      { now: NOW },
    );
    expect(verdict.valid).toBe(false);
    if (!verdict.valid) {
      expect(verdict.why).toContain("adapter-tier");
      expect(verdict.why).toContain("inkling-2-mini-codex-adapted");
      expect(verdict.why).toContain("never bare-model");
    }
    const s = selectHarness(inkling, {
      evidence: [evidence({ evidenceTier: "adapter", adapterId: "inkling-2-mini-codex-adapted", trainingHarness: "codex" })],
      now: NOW,
    });
    expect(s.selected).toBe("generic");
  });

  test("gate refuses unnamed adapter evidence and unknown tiers, never coerces", () => {
    const unnamed = judgeEvidence(evidence({ evidenceTier: "adapter" }), inkling, { now: NOW });
    expect(unnamed.valid).toBe(false);
    if (!unnamed.valid) expect(unnamed.why).toContain("without a named adapter id");
    const hostile = judgeEvidence(
      evidence({ evidenceTier: "bare" as ProfileEvidence["evidenceTier"] }),
      inkling,
      { now: NOW },
    );
    expect(hostile.valid).toBe(false);
    if (!hostile.valid) expect(hostile.why).toContain("unknown evidence tier 'bare'");
  });

  test("harness-paired and absent-tier evidence still earn selection", () => {
    expect(judgeEvidence(evidence({ evidenceTier: "harness-paired" }), inkling, { now: NOW }).valid).toBe(true);
    expect(judgeEvidence(evidence(), inkling, { now: NOW }).valid).toBe(true);
    expect(judgeEvidence(evidence({ evidenceTier: "bare-model" }), inkling, { now: NOW }).valid).toBe(true);
  });

  test("evidenceFromSummaries stamps RA bench legs harness-paired", () => {
    const summary = {
      runId: "bench-x", suite: "tb", date: "2026-12-15", live: true,
      scores: [
        { profileId: "generic", passAt1: 0.4, medianTokens: 4000, cleanPassAt1: 0.4, tasks: 10, runsPerTask: 3 },
        { profileId: inkling.id, passAt1: 0.6, medianTokens: 5000, cleanPassAt1: 0.6, tasks: 10, runsPerTask: 3 },
      ],
    } as unknown as BenchSummary;
    const [ev] = evidenceFromSummaries([summary]);
    expect(ev!.evidenceTier).toBe("harness-paired");
    expect(judgeEvidence(ev!, inkling, { now: NOW }).valid).toBe(true);
  });
});
