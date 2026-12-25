// tests/harness-capability-read-bounds.test.ts — W1-m residual
// (2026-12-20): harness stores + capability-registry whole-file
// reads. Verdict real: defaults snapshot, audit/selector/iterate
// summary scans, selector/iterate/capability JSONL rows, gate
// state, proposals, matrix source + changelog (apply/revert), and
// capability eval-status/summaries were all unbounded readFileSync
// (huge file OOM, fifo block) — selector/capability run on hot
// routing/Board paths. Now stat-first caps (PROVISIONAL), scan
// oversize skipped like corrupt (never partial evidence), named
// stores refused by name and left untouched, normal unchanged.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync, rmSync, truncateSync, writeFileSync, existsSync,
  closeSync, openSync, mkdirSync, statSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readDefaultsSnapshot, DEFAULTS_SNAPSHOT_MAX_BYTES } from "../src/harness/defaults.ts";
import { collectLiveEvidence, AUDIT_SUMMARY_MAX_BYTES } from "../src/harness/audit.ts";
import { loadProfileEvidence, resetProfileEvidenceCache, SELECTOR_ROWS_MAX_BYTES } from "../src/harness/selector.ts";
import {
  loadBenchSummaries, loadSummaryRows, loadGateState, loadProposal,
  IterateError, GATE_STATE_MAX_BYTES, PROPOSAL_MAX_BYTES,
} from "../src/harness/iterate.ts";
import { buildCapabilityRegistry, CAPABILITY_ROWS_MAX_BYTES } from "../src/capability-registry.ts";

function dir(): string { return mkdtempSync(join(tmpdir(), "ra-hcap-bounds-")); }
function sparse(path: string, bytes: number): void {
  const fd = openSync(path, "w"); truncateSync(path, bytes); closeSync(fd);
}
function mkfifo(path: string): boolean {
  if (process.platform === "win32") return false;
  return spawnSync("mkfifo", [path]).status === 0;
}
const summary = (runId: string) => JSON.stringify({
  runId, suite: "tb", date: "2026-12-20", live: true, model: "fakelan/model-a",
  scaffoldVersion: "1", runsPerTask: 1,
  scores: [{ profileId: "some-profile", passAt1: 0.5, tasks: 2, runsPerTask: 1, medianTokens: 10 }],
});

describe("harness store bounds", () => {
  test("oversize/fifo defaults snapshot = null like corrupt, untouched; normal loads", () => {
    const d = dir();
    try {
      mkdirSync(join(d, "benchmarks"), { recursive: true });
      const p = join(d, "benchmarks", "defaults-snapshot.json");
      sparse(p, DEFAULTS_SNAPSHOT_MAX_BYTES + 1);
      expect(readDefaultsSnapshot(d)).toBeNull();
      expect(statSync(p).size).toBe(DEFAULTS_SNAPSHOT_MAX_BYTES + 1);
      rmSync(p);
      if (mkfifo(p)) expect(readDefaultsSnapshot(d)).toBeNull();
      rmSync(p, { force: true });
      // Valid shape required since loop 1516Z: {takenAt:"t",profiles:{}}
      // was the fail-open shape that diffed 0/0 past the drift gate.
      writeFileSync(p, JSON.stringify({ takenAt: "2026-12-20T00:00:00.000Z", rationale: "r", profiles: { "some-profile": {} } }));
      expect(readDefaultsSnapshot(d)?.rationale).toBe("r");
      writeFileSync(p, "{nope");
      expect(readDefaultsSnapshot(d)).toBeNull();
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("audit: oversize/fifo summary is not evidence; normal live summary counts", () => {
    const d = dir();
    try {
      sparse(join(d, "bench-a-summary.json"), AUDIT_SUMMARY_MAX_BYTES + 1);
      if (mkfifo(join(d, "bench-b-summary.json"))) { /* fifo named like a summary */ }
      writeFileSync(join(d, "bench-c-summary.json"), summary("bench-c"));
      const ev = collectLiveEvidence(d);
      expect(ev.get("some-profile")?.runs).toBe(1);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("iterate: oversize summary counted corrupt; oversize rows refused by name; missing rows empty", () => {
    const d = dir();
    try {
      sparse(join(d, "bench-a-summary.json"), 8 * 1024 * 1024 + 1);
      writeFileSync(join(d, "bench-b-summary.json"), summary("bench-b"));
      const { summaries, corrupt } = loadBenchSummaries(d);
      expect(summaries.length).toBe(1);
      expect(corrupt).toBe(1);
      sparse(join(d, "bench-b.jsonl"), 16 * 1024 * 1024 + 1);
      expect(() => loadSummaryRows(d, "bench-b")).toThrow(/over the .*byte read cap/);
      expect(loadSummaryRows(d, "bench-absent")).toEqual([]);
      writeFileSync(join(d, "bench-c.jsonl"), '{"pass":true}\n{torn\n');
      expect(loadSummaryRows(d, "bench-c").length).toBe(1);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("gate state + proposal: oversize refused by name, untouched; missing/corrupt honest", () => {
    const d = dir();
    try {
      const g = join(d, "gate-state.json");
      expect(loadGateState(g)).toEqual({ version: 1, profiles: {} });
      sparse(g, GATE_STATE_MAX_BYTES + 1);
      expect(() => loadGateState(g)).toThrow(IterateError);
      expect(() => loadGateState(g)).toThrow(/over the .*byte read cap/);
      expect(statSync(g).size).toBe(GATE_STATE_MAX_BYTES + 1);
      writeFileSync(g, JSON.stringify({ version: 1, profiles: {} }));
      expect(loadGateState(g).version).toBe(1);
      const pd = join(d, "proposals"); mkdirSync(pd);
      expect(() => loadProposal("nope", pd)).toThrow(/not found/);
      sparse(join(pd, "big.json"), PROPOSAL_MAX_BYTES + 1);
      expect(() => loadProposal("big", pd)).toThrow(/over the .*byte read cap/);
      expect(existsSync(join(pd, "big.json"))).toBe(true);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("selector: oversize rows skipped (no partial truth), summary evidence still loads", () => {
    const d = dir();
    try {
      const runs = join(d, "benchmarks", "runs"); mkdirSync(runs, { recursive: true });
      // Paired generic+profile summary so evidence exists; rows would
      // normally derive cleanTasks — oversize rows must not be read.
      writeFileSync(join(runs, "bench-x-summary.json"), JSON.stringify({
        runId: "bench-x", suite: "tb", date: "2026-12-20", live: true, scaffoldVersion: "1",
        scores: [
          { profileId: "generic", passAt1: 0.5, tasks: 2, runsPerTask: 1, medianTokens: 10 },
          { profileId: "some-profile", passAt1: 0.5, tasks: 2, runsPerTask: 1, medianTokens: 10 },
        ],
      }));
      sparse(join(runs, "bench-x.jsonl"), SELECTOR_ROWS_MAX_BYTES + 1);
      resetProfileEvidenceCache();
      const ev = loadProfileEvidence(d);
      expect(ev.length).toBe(1);
      expect(ev[0]!.profileCleanTasks).toBeUndefined();
      expect(ev[0]!.rowsMismatch).toBeUndefined();
    } finally { resetProfileEvidenceCache(); rmSync(d, { recursive: true, force: true }); }
  });

  test("capability: oversize eval-status/summary/rows skipped whole, normal evidence intact", () => {
    const d = dir();
    try {
      const runs = join(d, "runs"); mkdirSync(runs, { recursive: true });
      sparse(join(d, "eval-status.json"), 8 * 1024 * 1024 + 1);
      sparse(join(runs, "bench-big-summary.json"), 8 * 1024 * 1024 + 1);
      writeFileSync(join(runs, "bench-ok-summary.json"), summary("bench-ok"));
      sparse(join(runs, "bench-ok.jsonl"), CAPABILITY_ROWS_MAX_BYTES + 1);
      const reg = buildCapabilityRegistry(d);
      const rec = reg.get("fakelan/model-a");
      expect(rec).not.toBeNull();
      expect(rec!.suites["tb"]?.passAt1).toBe(0.5);
      expect(rec!.toolCall).toBeNull(); // oversize rows skipped whole, no partial aggregate
      expect(reg.size).toBe(1);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
