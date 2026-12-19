// tests/adapter-provenance-summary.test.ts — ROADMAP 518 residual:
// bench summaries carry adapter provenance. Pins: an opted-in adapter
// leg stamps meta + summary; evidenceFromSummaries reads it back as
// adapter-tier (refused by judgeEvidence, never laundered to
// harness-paired); an adapter generic leg contaminates the pair;
// malformed provenance on disk reads as unnamed adapter; adapter legs
// never tune; hostile opt-ins refuse by name before any cell; resume
// under different provenance refuses; plain runs stamp nothing.
// Recorded lane only — no paid runs.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { join } from "node:path";
import {
  adapterProvenanceKey,
  adapterReadingFromSummary,
  resolveAdapterProvenance,
} from "../src/bench/adapter-provenance.ts";
import { loadBenchMeta, recordedLane, runBench, type BenchSummary } from "../src/bench/run.ts";
import { evaluateTransition } from "../src/bench/status.ts";
import { evidenceFromSummaries, judgeEvidence } from "../src/harness/selector.ts";
import { resolveHarness } from "../src/harness/matrix.ts";

const NOW = new Date("2026-12-19T03:00:00Z");
const inkling = resolveHarness("inkling-2-mini");
const PROV = { [inkling.id]: { adapterId: "inkling-2-mini-codex-adapted", trainingHarness: "codex" } };

function summary(patch: Record<string, unknown> = {}): BenchSummary {
  return {
    runId: "bench-adapter-prov",
    suite: "tb",
    date: "2026-12-18",
    live: true,
    scores: [
      { profileId: "generic", passAt1: 0.4, medianTokens: 4000, cleanPassAt1: 0.4, tasks: 10, runsPerTask: 3 },
      { profileId: inkling.id, passAt1: 0.6, medianTokens: 5000, cleanPassAt1: 0.6, tasks: 10, runsPerTask: 3 },
    ],
    ...patch,
  } as unknown as BenchSummary;
}

describe("resolveAdapterProvenance", () => {
  test("undefined = plain run; well-formed map passes through", () => {
    expect(resolveAdapterProvenance(undefined, ["generic"])).toBeUndefined();
    expect(resolveAdapterProvenance(PROV, ["generic", inkling.id])).toEqual(PROV);
    expect(adapterProvenanceKey(PROV)).toBe(`${inkling.id}=inkling-2-mini-codex-adapted@codex`);
    expect(adapterProvenanceKey(undefined)).toBe("");
  });

  test("hostile shapes refuse by name, raw values not echoed", () => {
    const legs = ["generic", inkling.id];
    for (const bad of [null, "x", 42, [], {}]) {
      expect(() => resolveAdapterProvenance(bad, legs)).toThrow(/adapterProvenance/);
    }
    expect(() => resolveAdapterProvenance({ nope: PROV[inkling.id] }, legs)).toThrow(/not a profile in this run/);
    expect(() => resolveAdapterProvenance({ [inkling.id]: "codex" }, legs)).toThrow(/expected \{adapterId, trainingHarness\}/);
    expect(() => resolveAdapterProvenance({ [inkling.id]: { adapterId: "a" } }, legs)).toThrow(/trainingHarness/);
    expect(() => resolveAdapterProvenance({ [inkling.id]: { adapterId: "", trainingHarness: "codex" } }, legs)).toThrow(/adapterId/);
    expect(() => resolveAdapterProvenance({ [inkling.id]: { adapterId: "a".repeat(129), trainingHarness: "codex" } }, legs)).toThrow(/adapterId/);
    expect(() => resolveAdapterProvenance({ [inkling.id]: { adapterId: "a\nb", trainingHarness: "codex" } }, legs)).toThrow(/adapterId/);
    expect(() => resolveAdapterProvenance({ [inkling.id]: { adapterId: " a", trainingHarness: "codex" } }, legs)).toThrow(/adapterId/);
    expect(() => resolveAdapterProvenance({ [inkling.id]: { adapterId: "a", trainingHarness: "codex", extra: 1 } }, legs)).toThrow(/unknown field/);
    const many = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`p${i}`, { adapterId: "a", trainingHarness: "h" }]));
    expect(() => resolveAdapterProvenance(many, legs)).toThrow(/exceeds cap/);
  });
});

describe("adapterReadingFromSummary (untrusted disk JSON)", () => {
  test("absent field / absent leg = none; named carries labels", () => {
    expect(adapterReadingFromSummary({}, inkling.id)).toEqual({ kind: "none" });
    expect(adapterReadingFromSummary(null, inkling.id)).toEqual({ kind: "none" });
    expect(adapterReadingFromSummary({ adapterProvenance: {} }, inkling.id)).toEqual({ kind: "none" });
    expect(adapterReadingFromSummary({ adapterProvenance: PROV }, inkling.id))
      .toEqual({ kind: "named", adapterId: "inkling-2-mini-codex-adapted", trainingHarness: "codex" });
  });

  test("present-but-malformed reads unnamed adapter, never none", () => {
    for (const bad of [
      { adapterProvenance: "codex" },
      { adapterProvenance: [] },
      { adapterProvenance: { [inkling.id]: "codex" } },
      { adapterProvenance: { [inkling.id]: { adapterId: 7, trainingHarness: "codex" } } },
      { adapterProvenance: { [inkling.id]: { adapterId: "a".repeat(5000), trainingHarness: "codex" } } },
      { adapterProvenance: { [inkling.id]: null } },
    ]) {
      expect(adapterReadingFromSummary(bad, inkling.id)).toEqual({ kind: "unnamed" });
    }
  });
});

describe("evidenceFromSummaries adapter legs", () => {
  test("plain summary still harness-paired and judgeable", () => {
    const [ev] = evidenceFromSummaries([summary()]);
    expect(ev!.evidenceTier).toBe("harness-paired");
    expect(judgeEvidence(ev!, inkling, { now: NOW }).valid).toBe(true);
  });

  test("adapter profile leg = adapter-tier, refused by name", () => {
    const [ev] = evidenceFromSummaries([summary({ adapterProvenance: PROV })]);
    expect(ev!.evidenceTier).toBe("adapter");
    expect(ev!.adapterId).toBe("inkling-2-mini-codex-adapted");
    expect(ev!.trainingHarness).toBe("codex");
    const verdict = judgeEvidence(ev!, inkling, { now: NOW });
    expect(verdict.valid).toBe(false);
    if (!verdict.valid) expect(verdict.why).toContain("adapter-tier");
  });

  test("adapter generic leg contaminates the pair", () => {
    const [ev] = evidenceFromSummaries([summary({
      adapterProvenance: { generic: { adapterId: "gen-adapted", trainingHarness: "pi" } },
    })]);
    expect(ev!.evidenceTier).toBe("adapter");
    expect(ev!.adapterId).toBe("gen-adapted");
    expect(judgeEvidence(ev!, inkling, { now: NOW }).valid).toBe(false);
  });

  test("malformed provenance on disk = unnamed adapter, refused", () => {
    const [ev] = evidenceFromSummaries([summary({ adapterProvenance: { [inkling.id]: "yes" } })]);
    expect(ev!.evidenceTier).toBe("adapter");
    expect(ev!.adapterId).toBeUndefined();
    const verdict = judgeEvidence(ev!, inkling, { now: NOW });
    expect(verdict.valid).toBe(false);
    if (!verdict.valid) expect(verdict.why).toContain("without a named adapter id");
  });
});

describe("evaluateTransition adapter leg", () => {
  const base = {
    profileId: inkling.id, suite: "tb" as const, live: true, model: "m",
    endpoint: "configured", scaffoldVersion: "v1", suiteTaskIds: ["t1"],
    coveredTaskIds: ["t1"], passAt1: 0.9, runsPerTask: 3, date: "2026-12-18",
    providerErrors: 0, checkUnavailable: 0, totalRows: 3,
    cleanPassAt1: 0.9, medianTokens: 5000, cleanTasks: 1,
  };
  test("otherwise-qualifying leg tunes; adapter leg never does", () => {
    expect(evaluateTransition(base).tuned).toBe(true);
    const d = evaluateTransition({ ...base, adapterProvenance: PROV[inkling.id] });
    expect(d.tuned).toBe(false);
    expect(d.reason).toContain("adapter-tier leg");
    expect(d.reason).toContain("codex");
  });
});

describe("runBench stamping (recorded lane)", () => {
  const TASKS_ROOT = join(import.meta.dir, "..", "..", "benchmarks", "tasks");
  async function recordedRun(adapterProvenance?: typeof PROV, cwd = tmpTracker.dir("ra-adapter-prov-")) {
    const { summary: s, rows } = await runBench({
      suite: "tb",
      model: "recorded/inkling-2-mini",
      profileIds: ["generic", inkling.id],
      runs: 1,
      taskIds: ["tb-dedupe"],
      lane: recordedLane(),
      cwd,
      tasksRoot: TASKS_ROOT,
      statusPath: join(cwd, "eval-status.json"),
      now: () => new Date("2026-12-19T03:00:00Z"),
      ...(adapterProvenance ? { adapterProvenance } : {}),
    });
    const meta = loadBenchMeta(s.runId, join(cwd, "benchmarks", "runs"));
    return { summary: s, rows, meta, cwd };
  }

  test("plain run stamps nothing", async () => {
    const { summary: s, meta } = await recordedRun();
    expect(s.adapterProvenance).toBeUndefined();
    expect(meta?.adapterProvenance).toBeUndefined();
  }, 60_000);

  test("adapter leg stamps meta + summary; transition names it", async () => {
    const { summary: s, meta } = await recordedRun(PROV);
    expect(s.adapterProvenance).toEqual(PROV);
    expect(meta?.adapterProvenance).toEqual(PROV);
    const t = s.transitions.find((x) => x.profileId === inkling.id)!;
    expect(t.tuned).toBe(false);
    expect(t.reason).toContain("adapter-tier leg");
    // And the stamped summary reads back as adapter evidence.
    const [ev] = evidenceFromSummaries([{ ...s, live: true }]);
    expect(ev!.evidenceTier).toBe("adapter");
  }, 60_000);

  test("hostile provenance refuses before any cell; resume mismatch refuses", async () => {
    const cwd = tmpTracker.dir("ra-adapter-prov-");
    await expect(recordedRun({ nope: { adapterId: "a", trainingHarness: "h" } } as typeof PROV, cwd))
      .rejects.toThrow(/not a profile in this run/);
    const { summary: s } = await recordedRun(PROV, cwd);
    const resumeBase = {
      suite: "tb" as const, model: "recorded/inkling-2-mini",
      profileIds: ["generic", inkling.id], runs: 1, taskIds: ["tb-dedupe"],
      lane: recordedLane(), cwd, tasksRoot: TASKS_ROOT,
      statusPath: join(cwd, "eval-status.json"), resume: s.runId,
    };
    // Resuming as plain (dropping provenance) refuses by name.
    await expect(runBench(resumeBase)).rejects.toThrow(/adapterProvenance/);
    // Resuming with the same provenance stands.
    const resumed = await runBench({ ...resumeBase, adapterProvenance: PROV });
    expect(resumed.summary.adapterProvenance).toEqual(PROV);
  }, 60_000);
});
