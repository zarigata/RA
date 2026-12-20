// tests/bench-evidence-readdir-refusal.test.ts — W1-m residual
// (2026-12-20): bench-summary evidence scans (selector/iterate/audit/
// capability) materialised the whole runs dir via readdirSync before
// any filter. Now streaming bounded scans: operator tools (iterate
// gate/proposal, audit) refuse by name past the cap — never a verdict
// from a silent subset; never-crash paths (selector, capability
// registry) drop the evidence sections whole — generic default /
// eval-status only. Normal dirs identical. Offline fixtures only.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProfileEvidence, SELECTOR_RUNS_SCAN_MAX } from "../src/harness/selector.ts";
import {
  buildProposal, loadBenchSummaries, IterateError,
  ITERATE_RUNS_SCAN_MAX, ITERATE_PROPOSALS_SCAN_MAX,
} from "../src/harness/iterate.ts";
import { collectLiveEvidence, AuditError, AUDIT_RUNS_SCAN_MAX } from "../src/harness/audit.ts";
import { buildCapabilityRegistry, CAPABILITY_RUNS_SCAN_MAX } from "../src/capability-registry.ts";
import { listHarnessProfiles } from "../src/harness/matrix.ts";
import type { BenchSummary } from "../src/bench/run.ts";

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "ra-bench-evidence-readdir-"));
  tmpDirs.push(d);
  return d;
}
function fill(d: string, n: number): void {
  mkdirSync(d, { recursive: true });
  for (let i = 0; i < n; i++) writeFileSync(join(d, `junk${String(i).padStart(5, "0")}`), "x");
}
const score = (profileId: string, passAt1: number) => ({
  profileId, passAt1, cleanPassAt1: passAt1, medianTokens: 1000,
  tasks: 2, runsPerTask: 1, cleanTasks: 2,
});
function summary(runId = "bench-x-1"): BenchSummary {
  return {
    runId, suite: "tb", date: "2026-12-19", live: true, model: "fakelan/model-a",
    scores: [score("acme-2.0", 0.5), score("generic", 0.25)],
  } as unknown as BenchSummary;
}
function writeSummary(runsDir: string): void {
  mkdirSync(runsDir, { recursive: true });
  writeFileSync(join(runsDir, "bench-x-1-summary.json"), JSON.stringify(summary()));
}

describe("bench-summary evidence readdir refusal", () => {
  test("caps are finite and above the real runs dir (~104)", () => {
    for (const cap of [SELECTOR_RUNS_SCAN_MAX, ITERATE_RUNS_SCAN_MAX, ITERATE_PROPOSALS_SCAN_MAX, AUDIT_RUNS_SCAN_MAX, CAPABILITY_RUNS_SCAN_MAX]) {
      expect(cap).toBe(4096);
    }
  });

  test("selector: oversize runs dir drops evidence whole (generic default), normal dir identical", () => {
    const root = tmp();
    const runs = join(root, "benchmarks", "runs");
    writeSummary(runs);
    expect(loadProfileEvidence(root).map((e) => e.profileId)).toEqual(["acme-2.0"]);
    fill(runs, SELECTOR_RUNS_SCAN_MAX + 1);
    expect(loadProfileEvidence(root)).toEqual([]);
  });

  test("iterate: oversize runs dir refuses by name; normal + corrupt counted identical", () => {
    const runs = join(tmp(), "runs");
    writeSummary(runs);
    writeFileSync(join(runs, "bench-bad-summary.json"), "{nope");
    const ok = loadBenchSummaries(runs);
    expect(ok.summaries.map((s) => s.runId)).toEqual(["bench-x-1"]);
    expect(ok.corrupt).toBe(1);
    fill(runs, ITERATE_RUNS_SCAN_MAX + 1);
    expect(() => loadBenchSummaries(runs)).toThrow(IterateError);
    expect(() => loadBenchSummaries(runs)).toThrow(/partial summary scan/);
  });

  test("iterate: oversize proposals dir refuses to mint an id from a partial count", () => {
    const dir = join(tmp(), "proposals");
    fill(dir, ITERATE_PROPOSALS_SCAN_MAX + 1);
    const profile = listHarnessProfiles().find((p) => p.id !== "generic")!;
    expect(() => buildProposal(profile, summary(), [], { proposalsDir: dir }))
      .toThrow(/partial count/);
  });

  test("audit: oversize runs dir refuses by name; normal identical", () => {
    const runs = join(tmp(), "runs");
    writeSummary(runs);
    expect(collectLiveEvidence(runs).get("acme-2.0")?.runs).toBe(1);
    fill(runs, AUDIT_RUNS_SCAN_MAX + 1);
    expect(() => collectLiveEvidence(runs)).toThrow(AuditError);
    expect(() => collectLiveEvidence(runs)).toThrow(/partial scan/);
  });

  test("capability: oversize runs dir drops summary/rows sections, never crashes; normal identical", () => {
    const bench = tmp();
    const runs = join(bench, "runs");
    writeSummary(runs);
    writeFileSync(join(runs, "bench-x-1.jsonl"),
      JSON.stringify({ model: "fakelan/model-a", pass: true }) + "\n");
    const ok = buildCapabilityRegistry(bench);
    expect(ok.get("fakelan/model-a")?.bestPassAt1).toBe(0.5);
    fill(runs, CAPABILITY_RUNS_SCAN_MAX + 1);
    const dropped = buildCapabilityRegistry(bench);
    expect(dropped.get("fakelan/model-a")).toBeNull();
    expect(dropped.size).toBe(0);
  });

  test("empty and missing dirs stay empty everywhere", () => {
    const root = tmp();
    expect(loadProfileEvidence(root)).toEqual([]);
    expect(loadBenchSummaries(join(root, "nope"))).toEqual({ summaries: [], corrupt: 0 });
    expect(collectLiveEvidence(join(root, "nope")).size).toBe(0);
    expect(buildCapabilityRegistry(root).size).toBe(0);
  });
});
