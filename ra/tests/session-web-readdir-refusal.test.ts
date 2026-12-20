// tests/session-web-readdir-refusal.test.ts — W1-m residual
// (2026-12-20): session-store + Board own-store scans materialised
// whole dirs before filtering (real sessions ~11,000; teams 4,
// bench runs 109, legion runs 1, benchmarks/runs 104). Now streaming
// bounded scans: sessions cap 100,000 PROVISIONAL, completeness
// scans refuse by name (subset never presents as whole store, index
// never pruned by a partial scan), find/delete stop at match and
// refuse truncated-no-match; Board stores cap 4,096, truncated
// drops the section whole. Normal dirs identical.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SESSION_DIR_SCAN_MAX, SessionStoreTooLargeError, clearSessionSummaryCache,
  deleteSession, findSession, listSessionSummaries, listSessions,
} from "../src/server/session.ts";
import { BOARD_STORE_SCAN_MAX, benchRunTasks, legionRunTasks, readBenchTrends } from "../src/server/web.ts";

const tmpDirs: string[] = [];
afterEach(() => {
  clearSessionSummaryCache();
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "ra-session-web-readdir-"));
  tmpDirs.push(d);
  return d;
}
function sess(dir: string, id: string, updated = 2000): void {
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({
    id, cwd: `/tmp/${id}`, messages: [{ role: "user", content: `hi ${id}`, ts: 1 }],
    simpleMode: false, created: 1000, updated,
  }));
}
function junk(dir: string, n: number): void {
  for (let i = 0; i < n; i++) writeFileSync(join(dir, `junk${i}`), "x");
}

describe("session/web readdir refusal", () => {
  test("caps finite, above real stores", () => {
    expect(SESSION_DIR_SCAN_MAX).toBe(100_000);
    expect(BOARD_STORE_SCAN_MAX).toBe(4096);
  });

  test("list/summaries: normal identical, oversize refuses by name, index unpruned", () => {
    const d = tmp();
    sess(d, "a", 3000); sess(d, "b", 2000); junk(d, 3);
    expect(listSessions(100, d).map((s) => s.id)).toEqual(["a", "b"]);
    expect(listSessionSummaries(d, undefined, { scanMax: 100 }).map((s) => s.id)).toEqual(["a", "b"]);
    const indexBefore = readFileSync(join(d, ".ra-session-index"), "utf-8");
    expect(() => listSessions(2, d)).toThrow(SessionStoreTooLargeError);
    clearSessionSummaryCache();
    expect(() => listSessionSummaries(d, undefined, { scanMax: 2 })).toThrow(/more than 2 entries/);
    // Partial scan must not prune/rewrite the persistent index.
    expect(readFileSync(join(d, ".ra-session-index"), "utf-8")).toBe(indexBefore);
    // NaN cap fails closed, never unbounded.
    expect(() => listSessions(Number.NaN, d)).toThrow(SessionStoreTooLargeError);
    expect(listSessions(100, join(d, "missing"))).toEqual([]);
    expect(listSessionSummaries(join(d, "missing"))).toEqual([]);
  });

  test("find/delete: match stops scan, truncated-no-match refuses, absent is null/false", () => {
    const d = tmp();
    sess(d, "only");
    expect(findSession("only", 100, d)?.id).toBe("only");
    expect(findSession("ghost", 100, d)).toBeNull();
    junk(d, 5);
    // Cap below dir size: no-match must refuse, not claim absence.
    expect(() => findSession("ghost", 1, d)).toThrow(SessionStoreTooLargeError);
    expect(() => deleteSession("ghost", 1, d)).toThrow(SessionStoreTooLargeError);
    expect(existsSync(join(d, "only.json"))).toBe(true);
    expect(deleteSession("ghost", 100, d)).toBe(false);
    expect(deleteSession("only", 100, d)).toBe(true);
    expect(existsSync(join(d, "only.json"))).toBe(false);
    expect(findSession("x", 100, join(d, "missing"))).toBeNull();
    expect(deleteSession("x", 100, join(d, "missing"))).toBe(false);
  });

  test("board stores: normal rows, truncated drops section whole", () => {
    const bench = tmp();
    writeFileSync(join(bench, "r1.json"), JSON.stringify({
      id: "r1", suite: "s", model: "m", live: false, startedAt: "2026-12-20T00:00:00Z",
      tasks: [{ pass: true, wallMs: 5 }],
      totals: { tokensIn: 1, tokensOut: 2, costUsd: 0, passed: 1, total: 1 },
    }));
    expect(benchRunTasks(bench, 100).map((r) => r.id)).toEqual(["r1"]);
    junk(bench, 5);
    expect(benchRunTasks(bench, 2)).toEqual([]);
    expect(benchRunTasks(join(bench, "missing"))).toEqual([]);

    const legion = tmp();
    writeFileSync(join(legion, "l1.json"), JSON.stringify({
      id: "l1", task: "t", mode: "recorded", startedAt: "2026-12-20T00:00:00Z",
      endedAt: "2026-12-20T00:01:00Z", status: "completed",
      totals: { subagents: 1, toolWorkers: 0, llmCalls: 1, tokensIn: 1, tokensOut: 1, costUsd: 0, wallMs: 60000 },
      results: [{ testStatus: "pass" }],
    }));
    expect(legionRunTasks(legion, 100).map((r) => r.id)).toEqual(["l1"]);
    junk(legion, 5);
    expect(legionRunTasks(legion, 2)).toEqual([]);

    const root = tmp();
    const runs = join(root, "benchmarks", "runs");
    mkdirSync(runs, { recursive: true });
    writeFileSync(join(runs, "bench-x-summary.json"), JSON.stringify({
      runId: "x", date: "2026-12-20", suite: "s", live: false,
      scores: [{ profileId: "p", passAt1: 0.5, medianTokens: 10 }],
    }));
    expect(readBenchTrends(root, 100).get("p")?.length).toBe(1);
    junk(runs, 5);
    expect(readBenchTrends(root, 2).size).toBe(0);
  });
});
