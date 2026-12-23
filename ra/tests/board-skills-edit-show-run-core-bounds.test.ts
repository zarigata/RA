import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadBoardSkillEdit, looksSecretBearing, rebuildSkillMarkdown,
  saveBoardSkillEdit, secretFingerprints,
} from "../src/server/board-skills-edit.ts";
import { shapeSkillShowUsage, showBoardSkill } from "../src/server/board-skills-show.ts";
import { BoardRunManager, makePendingApproval } from "../src/server/board-run.ts";

// W1-m residual (2026-12-23): board-skills-edit/show + board-run
// delegate cores read opts/input/delegate shapes directly — null
// opts, throwing getters, non-function/throwing busy, hostile
// executor results/stamps and throwing cancel crashed raw (all
// proven live pre-fix). Unusable delegates must fail closed, never
// fall through to the real pipeline/session store. Offline;
// scripted executor only, no network, no models.

const evil = (o: Record<string, unknown>, k: string) => {
  Object.defineProperty(o, k, { enumerable: true, get() { throw new Error("boom-" + k); } });
  return o;
};
const tick = (ms = 25) => new Promise((r) => setTimeout(r, ms));

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ra-bser-bounds-"));
  const home = join(root, "home");
  const proj = join(root, "proj");
  const bundled = join(root, "bundled");
  const dir = join(home, ".ra", "skills", "alpha");
  mkdirSync(dir, { recursive: true });
  mkdirSync(proj, { recursive: true });
  mkdirSync(bundled, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), "---\nname: alpha\ndescription: does alpha\n---\nAlpha body.\n");
  return { root, home, proj, bundled, dir };
}

describe("board-skills-edit/show + board-run core bounds", () => {
  test("skill edit snapshots hostile opts/input; busy fails closed; normal identical", () => {
    const f = fixture();
    try {
      const base = { cwd: f.proj, home: f.home, bundledDir: f.bundled };
      expect(loadBoardSkillEdit(evil({}, "name"), base)).toMatchObject({ ok: false, status: 400, error: "skill_edit_input_unreadable" });
      expect(loadBoardSkillEdit({ name: "alpha" }, evil({ ...base }, "cwd") as never).ok).toBe(true);
      const loaded = loadBoardSkillEdit({ name: "alpha", mode: "advanced" }, base);
      if (!loaded.ok || !loaded.value.baseSha256) throw new Error("load failed");
      const saveInput = {
        name: "alpha", mode: "advanced", baseSha256: loaded.value.baseSha256,
        description: "does alpha better", instructions: "Alpha body v2.",
      };
      expect(saveBoardSkillEdit(saveInput, { ...base, busy: () => { throw new Error("x"); } }))
        .toMatchObject({ ok: false, status: 409, error: "skill_edit_busy" });
      expect(saveBoardSkillEdit(evil({ ...saveInput }, "description"), base))
        .toMatchObject({ ok: false, status: 400, error: "skill_edit_input_unreadable" });
      expect(saveBoardSkillEdit(saveInput, { ...base, busy: "yes" as never }).ok).toBe(true);
      expect(readFileSync(join(f.dir, "SKILL.md"), "utf-8")).toContain("Alpha body v2.");
      expect(secretFingerprints(null as never)).toEqual([]);
      expect(looksSecretBearing(null as never)).toBe(false);
      expect(rebuildSkillMarkdown(null as never, null as never, null as never, null as never, null as never))
        .toContain("name: ");
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test("skill show snapshots hostile opts/input/usage; normal identical", () => {
    const f = fixture();
    try {
      const base = { cwd: f.proj, home: f.home, bundledDir: f.bundled };
      expect(showBoardSkill(evil({}, "name"), base)).toMatchObject({ ok: false, status: 400, error: "skill_show_input_unreadable" });
      const shown = showBoardSkill({ name: "alpha" }, { ...base, usageCounts: () => new Map([["alpha", { total: 2, lastAt: new Date().toISOString(), bySurface: { cli: 2 } }]]) });
      if (!shown.ok) throw new Error("show failed");
      expect(shown.value.usage?.total).toBe(2);
      expect(shown.value.body).toContain("Alpha body.");
      // Unusable usage delegate: unavailable, never real store / never-used.
      const badDelegate = showBoardSkill({ name: "alpha" }, { ...base, usageCounts: "x" as never });
      if (!badDelegate.ok) throw new Error("show failed");
      expect(badDelegate.value.usageAvailable).toBe(false);
      const hostileCounts = showBoardSkill({ name: "alpha" }, { ...base, usageCounts: () => ({ get: () => { throw new Error("x"); } }) as never });
      if (!hostileCounts.ok) throw new Error("show failed");
      expect(hostileCounts.value.usageAvailable).toBe(false);
      expect(shapeSkillShowUsage(evil({ total: 3 }, "bySurface"), Date.now()).usage?.total).toBe(3);
      expect(shapeSkillShowUsage(evil({}, "total"), Date.now()).usageAvailable).toBe(false);
      expect(shapeSkillShowUsage({ total: 1, lastAt: new Date().toISOString(), bySurface: {} }, NaN).usagePlain)
        .toContain("Used 1 time");
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test("board run manager snapshots hostile opts; busy fails closed", async () => {
    expect(new BoardRunManager(null as never).snapshot().status).toBe("idle");
    expect(new BoardRunManager(evil({}, "sharedSurface") as never).snapshot().serviceIdentity).toBeNull();
    const busyThrow = new BoardRunManager({
      cwd: "/tmp", busyElsewhere: () => { throw new Error("x"); },
      executor: async () => ({ summary: "ok", filesWritten: [] }), recordSession: () => {},
    });
    expect(busyThrow.start("hi")).toBeNull();
    const mgr = new BoardRunManager({
      cwd: "/tmp", busyElsewhere: "yes" as never,
      executor: async () => ({ summary: "done ok", filesWritten: ["a.ts"] }), recordSession: () => {},
    });
    expect(mgr.start(null as never)).toBeNull();
    expect(mgr.start("hi", evil({}, "title") as never)?.status).toBe("running");
    await tick();
    expect(mgr.snapshot()).toMatchObject({ status: "done", summary: "done ok", filesWritten: ["a.ts"] });
  });

  test("unusable executor/cancel fail closed; hostile results sanitized", async () => {
    const badExecutor = new BoardRunManager({ cwd: "/tmp", executor: "nope" as never, recordSession: () => {} });
    badExecutor.start("hi");
    await tick();
    expect(badExecutor.snapshot()).toMatchObject({ status: "failed" });
    expect(badExecutor.snapshot().error).toContain("executor is unavailable");

    const nullResult = new BoardRunManager({ cwd: "/tmp", executor: async () => null as never, recordSession: () => {} });
    nullResult.start("hi");
    await tick();
    expect(nullResult.snapshot().status).toBe("failed");

    const hostile = new BoardRunManager({
      cwd: "/tmp", recordSession: () => {},
      executor: async () => ({
        summary: "ok", filesWritten: ["a.ts", 42, null] as never,
        sharedSurface: evil({ steering: [{ steerer: "ana", ts: 5 }, { steerer: 9, ts: "x" }], personalSecretEnvRemoved: ["KEY_A", 7] }, "identity") as never,
      }),
    });
    hostile.start("hi");
    await tick();
    const snap = hostile.snapshot();
    expect(snap.status).toBe("done");
    expect(snap.filesWritten).toEqual(["a.ts"]);
    expect(snap.personalSecretEnvRemoved).toEqual(["KEY_A"]);
    expect(snap.steeringAttribution).toEqual([{ steerer: "ana", ts: 5 }]);

    const stringThrow = new BoardRunManager({
      cwd: "/tmp", recordSession: () => {},
      executor: async () => { throw "stringfail"; },
    });
    stringThrow.start("hi");
    await tick();
    expect(stringThrow.snapshot()).toMatchObject({ status: "failed", error: "stringfail" });

    const cancelThrow = new BoardRunManager({
      cwd: "/tmp", recordSession: () => {},
      executor: () => new Promise(() => {}),
      cancelActive: () => { throw new Error("cancelboom"); },
    });
    cancelThrow.start("hi");
    expect(cancelThrow.stop()).toBe(true);
  });

  test("pending approval shaping + decide bounds; Infinity timeout does not deny instantly", async () => {
    expect(makePendingApproval(null as never, null as never)).toMatchObject({
      id: "ap-unknown", tool: "?", reason: "permission-ask",
    });
    expect(makePendingApproval("ap-1", evil({ tool: "bash", reason: "bogus" }, "summary") as never))
      .toMatchObject({ tool: "bash", reason: "permission-ask", summary: "unreadable approval request" });
    const normal = makePendingApproval("ap-2", { tool: "bash", summary: "ls", bashPrefix: "ls", reason: "permission-ask" });
    expect(normal).toMatchObject({ tool: "bash", summary: "ls", bashPrefix: "ls" });

    let decided: unknown = "";
    const mgr = new BoardRunManager({
      cwd: "/tmp", recordSession: () => {}, approvalTimeoutMs: Infinity,
      executor: async ({ approvals }) => {
        decided = await approvals.ask({ tool: "bash", summary: "ls", reason: "permission-ask" });
        return { summary: "ok", filesWritten: [] };
      },
    });
    mgr.start("hi");
    await tick(60);
    const pending = mgr.snapshot().pendingApprovals;
    expect(pending.length).toBe(1); // not instantly denied by Infinity
    expect(mgr.decide(pending[0]!.id, "bogus" as never)).toBe(false);
    expect(mgr.snapshot().pendingApprovals.length).toBe(1);
    expect(mgr.decide(pending[0]!.id, "allow-once")).toBe(true);
    await tick();
    expect(decided).toBe(true); // broker ask() resolves boolean
    expect(mgr.snapshot().status).toBe("done");
  });
});
