import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoardSkillImportManager } from "../src/server/board-skills-import.ts";
import { BoardSkillRemoveManager } from "../src/server/board-skills-remove.ts";
import { BoardSkillNewManager, skillSlugFromTitle } from "../src/server/board-skills-new.ts";
import {
  BoardWorkflowManager, shapeWorkflowPreview, summarizeWorkflow,
} from "../src/server/board-workflow.ts";

// W1-m residual (2026-12-23): board-skills-import/remove/new +
// board-workflow delegate cores read opts/input/loader/executor
// shapes directly — null opts, throwing getters/clock, non-function
// or throwing busy, hostile input getters, string failures and
// throwing cancel crashed raw; Infinity ttl never expired; a
// non-function fetcher/executor must fail closed, never fall back to
// real fetching/running (all proven live pre-fix). Offline; scripted
// loader/executor only, no network, no models.

const evil = (o: Record<string, unknown>, k: string) => {
  Object.defineProperty(o, k, { enumerable: true, get() { throw new Error("boom-" + k); } });
  return o;
};
const MD = "---\nname: ok-skill\ndescription: does a thing\n---\nbody\n";
const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ra-bsw-bounds-"));
  const home = join(root, "home");
  const proj = join(root, "proj");
  const bundled = join(root, "bundled");
  for (const d of [home, proj, bundled]) mkdirSync(d, { recursive: true });
  return { root, home, proj, bundled };
}

describe("board-skills/workflow core bounds", () => {
  test("skill import manager snapshots hostile opts/input; busy fails closed; ttl bounded", async () => {
    const f = fixture();
    try {
      const base = { cwd: f.proj, home: f.home, bundledDir: f.bundled };
      expect((await new BoardSkillImportManager(null as never).preview({ kind: "paste", text: "x" })).ok).toBe(false);
      expect((await new BoardSkillImportManager(evil({}, "cwd") as never).preview({ kind: "paste", text: MD })).ok).toBe(true);
      const busyThrow = new BoardSkillImportManager({ ...base, busy: () => { throw new Error("x"); } });
      expect(await busyThrow.preview({ kind: "paste", text: MD })).toMatchObject({ ok: false, status: 409 });
      const busyBad = new BoardSkillImportManager({ ...base, busy: "yes" as never });
      expect((await busyBad.preview({ kind: "paste", text: MD })).ok).toBe(true);
      const inf = new BoardSkillImportManager({ ...base, tokenTtlMs: Infinity, now: () => 1_000_000 });
      const out = await inf.preview({ kind: "paste", text: MD });
      if (!out.ok) throw new Error("preview failed");
      expect(out.value.expiresAt).toBe(1_000_000 + 600_000);
      expect(await inf.preview(evil({}, "kind"))).toMatchObject({ ok: false, status: 400, error: "skill_import_input_unreadable" });
      expect(inf.confirm("x".repeat(100_000))).toMatchObject({ ok: false, status: 400 });
      expect(inf.deny(null as never)).toBe(false);
      // Unusable fetcher refuses by name — never real fetching.
      const badFetcher = new BoardSkillImportManager({ ...base, fetcher: "x" as never, timeoutMs: NaN });
      expect(await badFetcher.preview({ kind: "url", url: "https://h.example/SKILL.md" }))
        .toMatchObject({ ok: false, status: 400 });
      const badPaste = new BoardSkillImportManager({ ...base, pasteSource: 123 as never });
      expect((await badPaste.preview({ kind: "paste", text: MD })).ok).toBe(true);
      // Normal round-trip identical.
      const mgr = new BoardSkillImportManager(base);
      const p = await mgr.preview({ kind: "paste", text: MD });
      if (!p.ok || !p.value.token) throw new Error("no token");
      expect(mgr.confirm(p.value.token).ok).toBe(true);
      expect(existsSync(join(f.home, ".ra", "skills", "ok-skill", "SKILL.md"))).toBe(true);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test("skill remove manager snapshots hostile opts/input; normal identical", () => {
    const f = fixture();
    try {
      const dir = join(f.home, ".ra", "skills", "alpha");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "SKILL.md"), "---\nname: alpha\ndescription: d\n---\nbody\n");
      const base = { cwd: f.proj, home: f.home, bundledDir: f.bundled };
      expect(new BoardSkillRemoveManager(null as never).preview({ name: "alpha" }).ok).toBe(false);
      const busyThrow = new BoardSkillRemoveManager({ ...base, busy: () => { throw new Error("x"); } });
      expect(busyThrow.preview({ name: "alpha" })).toMatchObject({ ok: false, status: 409 });
      const mgr = new BoardSkillRemoveManager({ ...base, tokenTtlMs: Infinity, now: () => 2_000_000 });
      expect(mgr.preview(evil({}, "name"))).toMatchObject({ ok: false, status: 400, error: "skill_remove_input_unreadable" });
      const huge = mgr.preview({ name: "x".repeat(100_000) });
      if (huge.ok) throw new Error("should refuse");
      expect(huge.message.length).toBeLessThan(300);
      const p = mgr.preview({ name: "alpha", origin: "user" });
      if (!p.ok) throw new Error("preview failed");
      expect(p.value.expiresAt).toBe(2_000_000 + 600_000);
      expect(mgr.confirm("x".repeat(100_000))).toMatchObject({ ok: false, status: 400 });
      expect(mgr.confirm(p.value.token).ok).toBe(true);
      expect(existsSync(dir)).toBe(false);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test("skill new manager + slug snapshot hostile shapes; normal identical", () => {
    const f = fixture();
    try {
      const base = { cwd: f.proj, home: f.home, bundledDir: f.bundled };
      const good = { title: "Check my spelling", description: "Proofreads.", instructions: "Fix: $ARGUMENTS" };
      expect(skillSlugFromTitle(null as never)).toBe("");
      expect(skillSlugFromTitle("Check my Spelling!")).toBe("check-my-spelling");
      expect(skillSlugFromTitle("a ".repeat(100_000)).length).toBeLessThanOrEqual(64);
      const busyThrow = new BoardSkillNewManager({ ...base, busy: () => { throw new Error("x"); } });
      expect(busyThrow.preview(good)).toMatchObject({ ok: false, status: 409 });
      const mgr = new BoardSkillNewManager({ ...base, tokenTtlMs: NaN, now: () => { throw new Error("clock"); } });
      expect(mgr.preview(evil({}, "title"))).toMatchObject({ ok: false, status: 400, error: "skill_new_input_unreadable" });
      const p = mgr.preview(good);
      if (!p.ok) throw new Error("preview failed");
      expect(Number.isFinite(p.value.expiresAt)).toBe(true);
      expect(mgr.confirm(p.value.token).ok).toBe(true);
      expect(existsSync(join(f.home, ".ra", "skills", "check-my-spelling", "SKILL.md"))).toBe(true);
      expect(new BoardSkillNewManager(null as never).preview(good).ok).toBe(true);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test("workflow manager snapshots hostile opts; loader shapes bounded", async () => {
    expect(new BoardWorkflowManager(null as never).snapshot().status).toBe("idle");
    expect(new BoardWorkflowManager({ cwd: "/tmp", now: () => { throw new Error("n"); } }).snapshot().status).toBe("idle");
    expect(new BoardWorkflowManager({ cwd: "/tmp", now: () => NaN }).snapshot().status).toBe("idle");
    const hostile = new BoardWorkflowManager({
      cwd: "/tmp",
      loadWorkflows: (async () => null) as never,
    });
    expect(await hostile.list()).toEqual({ workflows: [], failures: [] });
    const stringFailures = new BoardWorkflowManager({
      cwd: "/tmp",
      loadWorkflows: (async () => ({ workflows: [null, { def: null }], failures: [{ file: "f", errors: "oops" }] })) as never,
    });
    const listed = await stringFailures.list();
    expect(listed.workflows).toEqual([]);
    expect(listed.failures[0]!.errors).toEqual(["workflow file could not be read"]);
    const throwingLoader = new BoardWorkflowManager({
      cwd: "/tmp",
      loadWorkflows: (async () => { throw new Error("boom"); }) as never,
    });
    expect((await throwingLoader.list()).failures[0]!.errors[0]).toContain("could not be read");
    const badLoader = new BoardWorkflowManager({ cwd: "/tmp", loadWorkflows: "x" as never });
    expect((await badLoader.list()).workflows).toEqual([]);
    expect(await hostile.preview({ toString() { throw new Error("ts"); } }, {}, "recorded"))
      .toMatchObject({ ok: false, status: 404 });
    expect(await hostile.preview("ok-name", evil({}, "a"), "recorded"))
      .toMatchObject({ ok: false, status: 400, error: "inputs_invalid" });
    expect(hostile.deny("x".repeat(100_000))).toBe(false);
    expect(hostile.decide(null as never, "deny")).toBe(false);
    expect(hostile.decide("wf-ap-1", "bogus" as never)).toBe(false);
  });

  test("summarize/shape bound hostile defs; normal identical", () => {
    expect(summarizeWorkflow(null as never).name).toBe("unknown-workflow");
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const summary = summarizeWorkflow({
      def: {
        name: "ok-flow", description: "d", budgetTokens: Infinity,
        inputs: { a: null, b: { type: "json", default: circular } },
        steps: "nope",
      },
      file: "/w/ok-flow.ts",
    } as never);
    expect(summary.name).toBe("ok-flow");
    expect(summary.budgetTokens).toBe(0);
    expect(summary.steps).toBe(0);
    expect(summary.inputs.length).toBe(2);
    expect(shapeWorkflowPreview(null as never, null as never, null as never, "bogus" as never).name).toBe("");
    const def = {
      name: "ok-flow", description: "d", budgetTokens: 10_000,
      steps: [{ kind: "tool", id: "s1", title: "t", tool: "glob", args: {} }],
    };
    const preview = shapeWorkflowPreview(def as never, "/w/ok-flow.ts", {}, "recorded");
    expect(preview.name).toBe("ok-flow");
    expect(preview.stepCount).toBe(1);
  });

  test("workflow launch bounds busyElsewhere/executor outcome/cancel; normal identical", async () => {
    const def = {
      name: "ok-flow", description: "d", budgetTokens: 10_000,
      steps: [{ kind: "tool", id: "s1", title: "t", tool: "glob", args: {} }],
    };
    const loadWorkflows = async () => ({ workflows: [{ def, file: "/w/ok-flow.ts" }], failures: [] });
    // Throwing busyElsewhere fails closed, approval kept.
    const busy = new BoardWorkflowManager({
      cwd: "/tmp", loadWorkflows: loadWorkflows as never,
      busyElsewhere: () => { throw new Error("be"); },
      executor: async () => ({ status: "completed", stepsDone: 1, stepsTotal: 1, tokensIn: 0, tokensOut: 0, costUsd: 0 }),
    });
    const bp = await busy.preview("ok-flow", {}, "recorded");
    if (!bp.ok) throw new Error("preview failed");
    expect(await busy.launch(bp.token)).toMatchObject({ ok: false, status: 409 });
    // Hostile executor outcome sanitized in snapshot.
    const hostile = new BoardWorkflowManager({
      cwd: "/tmp", loadWorkflows: loadWorkflows as never,
      recordSession: () => { throw new Error("rec"); },
      executor: (async (ctx: { onProgress: (m: unknown) => void }) => {
        ctx.onProgress({ toString() { throw new Error("ts"); } });
        ctx.onProgress("x".repeat(100_000));
        return {
          recordId: 42, status: "completed", result: "done",
          stepsDone: Infinity, stepsTotal: NaN, tokensIn: -5, tokensOut: 10, costUsd: Infinity,
        };
      }) as never,
    });
    const hp = await hostile.preview("ok-flow", {}, "recorded");
    if (!hp.ok) throw new Error("preview failed");
    expect(Number.isFinite(hp.expiresAt)).toBe(true);
    expect((await hostile.launch(hp.token)).ok).toBe(true);
    await tick(30);
    const snap = hostile.snapshot();
    expect(snap.status).toBe("done");
    expect(snap.stepsDone).toBe(0);
    expect(snap.costUsd).toBe(0);
    expect(snap.progress.every((line) => line.length <= 300)).toBe(true);
    // Null executor outcome -> failed, not a raw crash.
    const nullOutcome = new BoardWorkflowManager({
      cwd: "/tmp", loadWorkflows: loadWorkflows as never,
      executor: (async () => null) as never,
    });
    const np = await nullOutcome.preview("ok-flow", {}, "recorded");
    if (!np.ok) throw new Error("preview failed");
    expect((await nullOutcome.launch(np.token)).ok).toBe(true);
    await tick(30);
    expect(nullOutcome.snapshot().status).toBe("failed");
    // Throwing cancel: stop still stands.
    const stopper = new BoardWorkflowManager({
      cwd: "/tmp", loadWorkflows: loadWorkflows as never,
      cancelActive: () => { throw new Error("c"); },
      executor: () => new Promise(() => {}),
    });
    const sp = await stopper.preview("ok-flow", {}, "recorded");
    if (!sp.ok) throw new Error("preview failed");
    expect((await stopper.launch(sp.token)).ok).toBe(true);
    expect(stopper.stop()).toBe(true);
    // Normal round-trip identical.
    const normal = new BoardWorkflowManager({
      cwd: "/tmp", loadWorkflows: loadWorkflows as never,
      executor: async () => ({
        recordId: "wf-1", status: "completed", result: "All good.",
        stepsDone: 1, stepsTotal: 1, tokensIn: 10, tokensOut: 5, costUsd: 0,
      }),
    });
    const p = await normal.preview("ok-flow", {}, "recorded");
    if (!p.ok) throw new Error("preview failed");
    expect((await normal.launch(p.token)).ok).toBe(true);
    await tick(30);
    expect(normal.snapshot()).toMatchObject({ status: "done", stepsDone: 1, result: "All good." });
  });
});
