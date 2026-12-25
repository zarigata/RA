// tests/harness-iterate-repair-bounds.test.ts — W1-m delegate
// beyond smoke (iterate/repair entry, 2026-12-25 loop 1416Z).
// Hostile probe found: pythonic-call comma split was quadratic
// (read(a,a,… 400k chars hung >30 s), unknown repair strategy /
// edit format failed OPEN to aggressive/diff, NaN/Infinity gate
// tolerance PASSed a regression, proposal/run ids traversed out
// of their dirs (read + write), a "__proto__" gate record
// vanished, and junk shapes threw raw TypeErrors. Pins: named
// refusals, fail-closed, caps, valid paths unchanged.

import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  countFailures,
  deltaReport,
  evaluateGate,
  IterateError,
  loadProposal,
  loadSummaryRows,
  profileHash,
  recordGateVerdict,
  saveGateState,
  saveProposal,
} from "../src/harness/iterate.ts";
import { resolveHarness } from "../src/harness/matrix.ts";
import {
  applyEdit,
  EDIT_BLOCKS_MAX,
  looksLikeOtherFormat,
  REPAIR_INPUT_MAX_CHARS,
  repairToolCall,
} from "../src/harness/repair.ts";

const profile = () => resolveHarness("claude-opus-5.5");

function summary(runId: string, c: number) {
  return {
    runId, suite: "tb", model: "m", live: true, endpoint: "synthetic",
    scaffoldVersion: "v1", date: "2026-12-25", controls: [], transitions: [],
    budgetExceeded: false, rows: 3,
    scores: [{
      profileId: "x", tasks: 1, runsPerTask: 3, passAt1: c / 3, passAtK: 0,
      providerErrors: 0, checkUnavailable: 0, cleanPassAt1: c / 3, cleanTasks: 1,
      invalidRows: 0, unknownUsageRows: 0, medianTokens: 100, medianWallMs: 10,
      totalCostUsd: 0, perTask: { t1: { n: 3, c } },
    }],
  } as never;
}

describe("W1-m repair entry bounds", () => {
  test("valid repairs unchanged (RA text, pythonic quoted comma)", () => {
    expect(repairToolCall("READ src/a.ts", profile()).ok).toBe(true);
    const py = repairToolCall('read(path="a,b.ts")', profile());
    expect(py.ok).toBe(true);
    expect(py.repairs).toContain("pythonic-call");
  });

  test("pythonic comma flood is linear, not a hang", () => {
    const start = performance.now();
    const r = repairToolCall(`read(${"a,".repeat(200_000)})`, profile());
    expect(r.ok).toBe(false);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  test("unknown strategy / junk profile fails closed, never aggressive", () => {
    const bogus = { ...profile(), toolCall: { ...profile().toolCall, repair: "bogus" } } as never;
    // Single-quoted JSON is an aggressive-only repair.
    const r = repairToolCall("{'name':'read','arguments':{'path':'x'}}", bogus);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("fail closed");
    expect(repairToolCall("READ x", null as never).ok).toBe(false);
    expect(repairToolCall(42 as never, profile()).error).toContain("not text");
  });

  test("over-cap reply refused by name, never truncated", () => {
    const r = repairToolCall("READ " + "x".repeat(REPAIR_INPUT_MAX_CHARS), profile());
    expect(r.ok).toBe(false);
    expect(r.error).toContain("never truncating");
  });

  test("applyEdit: unknown format / junk / block flood refuse; valid unchanged", () => {
    expect(applyEdit("a\n", "@@ -1 +1 @@\n-a\n+b\n", "bogus" as never).error).toContain("fail closed");
    expect(applyEdit(null as never, "x", "diff").ok).toBe(false);
    expect(looksLikeOtherFormat(null as never, "diff")).toBe(true);
    const blk = "<<<<<<< OLD\na\n=======\nb\n>>>>>>> NEW\n";
    const flood = applyEdit("a\n", blk.repeat(EDIT_BLOCKS_MAX + 1), "search-replace");
    expect(flood.ok).toBe(false);
    expect(flood.error).toContain("cap");
    expect(applyEdit("a\n", blk, "search-replace")).toEqual({ ok: true, content: "b\n" });
  });
});

describe("W1-m iterate entry bounds", () => {
  test("invalid tolerance refuses, never passes a regression", () => {
    for (const tolerance of [NaN, Infinity, -1, 2, "9"]) {
      const v = evaluateGate("x", [summary("r1", 3), summary("r2", 0)], { tolerance: tolerance as never });
      expect(v.status).toBe("refused");
      expect(v.exitCode).toBe(3);
    }
    // Valid tolerance still judges: drop fails at 0.
    expect(evaluateGate("x", [summary("r1", 3), summary("r2", 0)]).status).toBe("fail");
    expect(evaluateGate("x", [summary("r1", 3), summary("r2", 3)]).status).toBe("pass");
  });

  test("junk summaries/rows degrade, never throw", () => {
    expect(evaluateGate("x", null as never).status).toBe("refused");
    expect(evaluateGate("x", [null, { scores: null }, { scores: [null] }] as never).status).toBe("refused");
    expect(deltaReport([null, { suite: "tb", scores: null }] as never)).toEqual([]);
    expect(countFailures([null, 42] as never, "x")).toEqual({ counts: {}, total: 0 });
  });

  test("proposal/run ids cannot traverse (read or write)", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-iterate-bounds-"));
    writeFileSync(join(dir, "secret.json"), JSON.stringify({ id: "evil", profileId: "x", candidate: {} }));
    writeFileSync(join(dir, "rows.jsonl"), "{}\n");
    expect(() => loadProposal("../secret", join(dir, "props"))).toThrow(IterateError);
    expect(() => loadSummaryRows(join(dir, "runs"), "../rows")).toThrow(IterateError);
    expect(() => saveProposal({ id: "../escaped" } as never, join(dir, "props"))).toThrow(IterateError);
    expect(existsSync(join(dir, "escaped.json"))).toBe(false);
    expect(() => loadProposal("a/b", dir)).toThrow("basename");
    rmSync(dir, { recursive: true, force: true });
  });

  test("__proto__ gate record is stored, not swallowed", () => {
    const store = { version: 1 as const, profiles: {} };
    recordGateVerdict(store, {
      profileId: "__proto__", status: "pass", exitCode: 0, reason: "r",
      tolerance: 0, flipped: [], degraded: [], tokenWarning: false,
    }, "2026-12-25");
    expect(Object.keys(store.profiles)).toEqual(["__proto__"]);
    expect(JSON.stringify(store)).toContain('"__proto__"');
  });

  test("circular profile / oversize gate state refuse by name", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => profileHash(circular as never)).toThrow(IterateError);
    const dir = mkdtempSync(join(tmpdir(), "ra-iterate-bounds-"));
    const huge = { version: 1 as const, profiles: { x: { reason: "y".repeat(5_000_000) } } } as never;
    expect(() => saveGateState(huge, join(dir, "gate.json"))).toThrow("cap");
    expect(existsSync(join(dir, "gate.json"))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});
