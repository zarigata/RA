// W1-m (2026-12-23): workflows/runs.ts entry null/hostile bounds.
// Run records come off disk; only id+workflow were proven strings
// before the startedAt sort. Pre-fix proven live: missing/null/
// number/bool/object startedAt crashed listWorkflowRuns (position-
// dependent), junk string "zzzz" sorted newest, 1 MB id/workflow
// leaked whole, runsDir-as-file threw ENOTDIR; saveRunRecord
// crashed on null, wrote "undefined.json" for a missing id, wrote
// OUTSIDE the runs dir for id "../escape", ENOENT/ENAMETOOLONG
// (id echoed) for slash/huge ids, crashed on cyclic records;
// empty RA_WORKFLOWS_RUNS_DIR became the empty path. Fix
// (PROVISIONAL deny/default): safe single-segment id, identity cap
// 512, saneStartedAt (bounded parseable ISO or ""), junk dir = [],
// named WorkflowRunsError refusals that never echo the id, save
// size cap = the read cap. Normal records identical.

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  defaultRunsDir, listWorkflowRuns, saveRunRecord, WorkflowRunsError,
  WORKFLOW_RUN_IDENTITY_MAX, WORKFLOW_RUN_RECORD_MAX_BYTES,
} from "../src/workflows/runs.ts";

const good = (id: string, t = "2026-12-22T10:00:00.000Z") =>
  ({ id, workflow: "wf", startedAt: t });

const tmpDirs: string[] = [];
afterAll(() => { for (const d of tmpDirs) rmSync(d, { recursive: true, force: true }); });
function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

function dirWith(records: Record<string, unknown>): string {
  const d = tmpDir("ra-runs-bounds-");
  for (const [name, rec] of Object.entries(records)) {
    writeFileSync(join(d, name), JSON.stringify(rec));
  }
  return d;
}

describe("workflow runs entry bounds", () => {
  test("junk startedAt never crashes the sort, sorts oldest, normalises to empty", () => {
    for (const startedAt of [undefined, null, 1766484000000, true, { t: 1 }, ["2026"], "", "zzzz", "9".repeat(1_000_000), "2026-13-45T99:99:99Z"]) {
      const junk: Record<string, unknown> = { id: "junk", workflow: "wf" };
      if (startedAt !== undefined) junk.startedAt = startedAt;
      // junk in the slot that crashed pre-fix, plus all-junk dirs
      const d = dirWith({
        "a.json": good("g1", "2026-12-20T00:00:00.000Z"),
        "b.json": good("g2", "2026-12-21T00:00:00.000Z"),
        "z.json": junk,
      });
      const listed = listWorkflowRuns(d);
      expect(listed.map((r) => r.id)).toEqual(["g2", "g1", "junk"]);
      expect(listed[2]!.startedAt).toBe("");
    }
    const allJunk = dirWith({
      "a.json": { id: "j1", workflow: "wf" },
      "b.json": { id: "j2", workflow: "wf", startedAt: null },
      "c.json": { id: "j3", workflow: "wf", startedAt: 42 },
    });
    expect(listWorkflowRuns(allJunk)).toHaveLength(3);
  });

  test("normal ISO records list newest-first, byte-identical fields", () => {
    const d = dirWith({
      "a.json": good("old", "2026-12-20T00:00:00.000Z"),
      "b.json": good("new", "2026-12-23T00:00:00.000Z"),
      "c.json": good("mid", "2026-12-21T00:00:00.000Z"),
    });
    const listed = listWorkflowRuns(d);
    expect(listed.map((r) => r.id)).toEqual(["new", "mid", "old"]);
    expect(listed[0]).toEqual(good("new", "2026-12-23T00:00:00.000Z"));
  });

  test("junk record shapes and over-cap identity are skipped, good records kept", () => {
    const d = dirWith({
      "a.json": null, "b.json": 42, "c.json": "x", "d.json": [1, 2],
      "e.json": { ...good("n"), id: 7 },
      "f.json": { ...good("n"), workflow: null },
      "g.json": { ...good("n"), id: "i".repeat(WORKFLOW_RUN_IDENTITY_MAX + 1) },
      "h.json": { ...good("n"), workflow: "w".repeat(WORKFLOW_RUN_IDENTITY_MAX + 1) },
      "i.json": { ...good("n"), id: "../escape" },
      "z.json": good("kept"),
    });
    expect(listWorkflowRuns(d).map((r) => r.id)).toEqual(["kept"]);
  });

  test("junk runsDir lists empty, never throws", () => {
    const d = dirWith({ "a.json": good("r1") });
    for (const junk of [null, undefined, 42, {}, [], ""]) {
      // undefined means "use default" — only assert the rest here
      if (junk === undefined) continue;
      expect(listWorkflowRuns(junk as never)).toEqual([]);
    }
    expect(listWorkflowRuns(join(d, "a.json"))).toEqual([]); // file, not dir
    expect(listWorkflowRuns(join(d, "missing"))).toEqual([]);
  });

  test("save refuses junk records and unsafe ids by name, writes nothing", () => {
    const d = tmpDir("ra-runs-save-");
    for (const rec of [null, undefined, 42, "x", []]) {
      expect(() => saveRunRecord(rec as never, d)).toThrow(WorkflowRunsError);
    }
    for (const id of [undefined, null, 7, "", ".", "..", "../escape", "a/b", "a\\b", "i".repeat(WORKFLOW_RUN_IDENTITY_MAX + 1)]) {
      let message = "";
      try { saveRunRecord({ ...good("x"), id } as never, d); } catch (e) { message = (e as Error).message; }
      expect(message).toContain("refusing to save");
      if (typeof id === "string" && id.length > 2) expect(message).not.toContain(id);
    }
    expect(existsSync(join(d, "undefined.json"))).toBe(false);
    expect(existsSync(join(d, "..", "escape.json"))).toBe(false);
    expect(listWorkflowRuns(d)).toEqual([]);
  });

  test("save refuses junk runsDir, cyclic and over-cap records by name", () => {
    const d = tmpDir("ra-runs-save2-");
    for (const junk of [null, 42, ""]) {
      expect(() => saveRunRecord(good("r1") as never, junk as never)).toThrow(WorkflowRunsError);
    }
    const cyclic: Record<string, unknown> = { ...good("r1") };
    cyclic.self = cyclic;
    expect(() => saveRunRecord(cyclic as never, d)).toThrow(WorkflowRunsError);
    const huge = { ...good("r1"), blob: "x".repeat(WORKFLOW_RUN_RECORD_MAX_BYTES) };
    expect(() => saveRunRecord(huge as never, d)).toThrow(WorkflowRunsError);
    expect(listWorkflowRuns(d)).toEqual([]);
  });

  test("cyclic records refuse fast by name; shared refs stay legal", () => {
    // Bun 1.4.4 JSON.stringify on a root-self-referential object took
    // 1.6-7.8 s before throwing (2026-12-24) — save must pre-check.
    const d = tmpDir("ra-runs-cycle-");
    const root: Record<string, unknown> = { ...good("r1") };
    root.self = root;
    const nested: Record<string, unknown> = { ...good("r2"), steps: [{ ok: true }] };
    (nested.steps as unknown[]).push(nested);
    for (const rec of [root, nested]) {
      expect(() => saveRunRecord(rec as never, d)).toThrow(WorkflowRunsError);
    }
    const shared = { note: "same object twice is legal JSON" };
    const legal = { ...good("r3"), a: shared, b: shared };
    expect(saveRunRecord(legal as never, d)).toBe(join(d, "r3.json"));
    expect(listWorkflowRuns(d).map((r) => r.id)).toEqual(["r3"]);
  });

  test("normal save round-trips byte-identical through list", () => {
    const d = tmpDir("ra-runs-save3-");
    const record = { ...good("wf-abc123-my-flow"), status: "done", steps: [] };
    const path = saveRunRecord(record as never, d);
    expect(path).toBe(join(d, "wf-abc123-my-flow.json"));
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(record);
    expect(listWorkflowRuns(d)).toEqual([record] as never);
  });

  test("empty RA_WORKFLOWS_RUNS_DIR means unset, real override kept", () => {
    const prev = process.env.RA_WORKFLOWS_RUNS_DIR;
    try {
      process.env.RA_WORKFLOWS_RUNS_DIR = "";
      expect(defaultRunsDir().endsWith(join(".ra", "workflows", "runs"))).toBe(true);
      process.env.RA_WORKFLOWS_RUNS_DIR = "/tmp/somewhere";
      expect(defaultRunsDir()).toBe("/tmp/somewhere");
    } finally {
      if (prev === undefined) delete process.env.RA_WORKFLOWS_RUNS_DIR;
      else process.env.RA_WORKFLOWS_RUNS_DIR = prev;
    }
  });
});
