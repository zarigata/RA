// tests/board-plain-message.test.ts — P9 queue (2026-12-14):
// starter message sentences still quoted raw slug names ("Running
// meta-watch…", Added "perf-hunt", Removed "de-slop", refusal/error
// quotes) while headings were already plain. Server now precomputes
// plainMessage beside the raw message; starter reads plain, Advanced
// keeps the exact sentence. Hostile names must not leak in starter.
// Scripted/recorded lanes only — no models, no network.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoardSkillImportManager } from "../src/server/board-skills-import.ts";
import { BoardSkillRemoveManager } from "../src/server/board-skills-remove.ts";
import { BoardWorkflowManager } from "../src/server/board-workflow.ts";
import { plainQuotedSlugs } from "../src/server/plain-words.ts";
import { AgentTreeStore, buildBoardState, renderBoard } from "../src/server/web.ts";
import type { WorkflowDef } from "../src/workflows/types.ts";

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ra-board-plain-message-"));
  tmpDirs.push(root);
  const home = join(root, "home");
  const proj = join(root, "proj");
  const bundled = join(root, "bundled");
  for (const d of [home, proj, bundled]) mkdirSync(d, { recursive: true });
  return { root, home, proj, bundled };
}

const skillMd = (name: string) =>
  `---\nname: ${name}\ndescription: Does ${name} things.\nwhen-to-use: When ${name} applies.\n---\n\n# ${name}\n\nBody.\n`;

describe("plainQuotedSlugs", () => {
  test("quoted slugs become plain words, sentence otherwise exact", () => {
    expect(plainQuotedSlugs("Skill 'perf-hunt' already exists; re-run to replace it."))
      .toBe("Skill “Speed hunt” already exists; re-run to replace it.");
    expect(plainQuotedSlugs('Input "retry_count" and `fetchTimeout` are wrong.'))
      .toBe("Input “Retry count” and “Fetch timeout” are wrong.");
    expect(plainQuotedSlugs("Removed “de-slop” today.")).toBe("Removed “De-slop” today.");
  });

  test("single plain words and unquoted text untouched", () => {
    expect(plainQuotedSlugs("Mode must be 'recorded' or 'live'; set its 'pack' input."))
      .toBe("Mode must be 'recorded' or 'live'; set its 'pack' input.");
    expect(plainQuotedSlugs("meta-watch is not quoted here")).toBe("meta-watch is not quoted here");
    expect(plainQuotedSlugs("")).toBe("");
    expect(plainQuotedSlugs(null)).toBe("");
    expect(plainQuotedSlugs(42)).toBe("");
  });

  test("hostile quoted slugs never leak", () => {
    const secret = "api-key-helper";
    const out = plainQuotedSlugs(`Skill '${secret}' refused.`, "a saved skill");
    expect(out).not.toContain(secret);
    expect(out).toContain("“a saved skill”");
    const huge = plainQuotedSlugs(`'${"word-".repeat(60)}x'`);
    expect(huge.length).toBeLessThan(80);
  });
});

const metaDef: WorkflowDef = {
  name: "meta-watch",
  description: "Watch things",
  budgetTokens: 10_000,
  inputs: { retry_count: { type: "number", default: 5 } },
  steps: [{ kind: "agent", id: "look", title: "look", role: "scout", prompt: "Look", budgetTokens: 5_000 }],
};

function wfManager(extra: object = {}) {
  return new BoardWorkflowManager({
    cwd: "/tmp",
    loadWorkflows: async () => ({ workflows: [{ def: metaDef, file: "/w/meta-watch.ts" }], failures: [] }),
    executor: async () => new Promise(() => {}), // never settles: running state
    recordSession: () => {},
    cancelActive: () => true,
    ...extra,
  });
}

describe("workflow plainMessage", () => {
  test("idle snapshot: plain equals raw honest sentence", () => {
    const s = wfManager().snapshot();
    expect(s.plainMessage).toBe(s.message);
    expect(s.plainMessage).toContain("No workflow is running");
  });

  test("running snapshot: starter plain name, advanced exact slug", async () => {
    const m = wfManager();
    const prev = await m.preview("meta-watch", {}, undefined);
    if (!prev.ok) throw new Error(prev.message);
    const launched = await m.launch(prev.token);
    expect(launched.ok).toBe(true);
    const s = m.snapshot();
    expect(s.message).toContain("Running meta-watch");
    expect(s.plainMessage).toContain("Running “Meta watch”");
    expect(s.plainMessage).not.toContain("meta-watch");
    expect(s.workflow).toBe("meta-watch"); // identity untouched
  });

  test("unknown workflow: plain error lists plain names only", async () => {
    const m = wfManager();
    const out = await m.preview("no-such-thing", {}, undefined);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.message).toContain("no-such-thing");
    expect(out.message).toContain("meta-watch");
    expect(out.plainMessage).toContain("“No such thing”");
    expect(out.plainMessage).toContain("Meta watch");
    expect(out.plainMessage).not.toContain("meta-watch");
    expect(out.plainMessage).toContain("Nothing was run");
  });

  test("hostile unknown name does not leak in plain error", async () => {
    const m = wfManager();
    for (const bad of ["api-key-helper", "/etc/passwd", "https://evil.example/x", "x".repeat(500)]) {
      const out = await m.preview(bad, {}, undefined);
      expect(out.ok).toBe(false);
      if (out.ok) continue;
      expect(out.plainMessage).toBeTruthy();
      expect(out.plainMessage).not.toContain(bad);
      expect(out.plainMessage!.length).toBeLessThan(220);
    }
  });

  test("bad input value: plain setting name, raw kept for advanced", async () => {
    const m = wfManager();
    const out = await m.preview("meta-watch", { retry_count: { nested: true } }, undefined);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.message).toContain("'retry_count'");
    expect(out.plainMessage).toContain("“Retry count”");
    expect(out.plainMessage).not.toContain("retry_count");
  });

  test("broken workflow: plain error hides raw problem, advanced keeps it", async () => {
    const m = wfManager({
      loadWorkflows: async () => ({
        workflows: [],
        failures: [{ file: "/w/meta-watch.ts", errors: ["steps[0].lane: unknown lane 'turbo-lane'"] }],
      }),
    });
    const out = await m.preview("meta-watch", {}, undefined);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.message).toContain("turbo-lane");
    expect(out.plainMessage).toContain("“Meta watch”");
    expect(out.plainMessage).not.toContain("turbo-lane");
    expect(out.plainMessage).not.toContain("meta-watch");
  });
});

describe("skill import/remove plainMessage", () => {
  test("import result: starter Added plain, advanced exact", async () => {
    const f = fixture();
    const mgr = new BoardSkillImportManager({ cwd: f.proj, home: f.home, bundledDir: f.bundled });
    const prev = await mgr.preview({ kind: "paste", text: skillMd("perf-hunt") });
    if (!prev.ok) throw new Error(prev.message);
    const out = mgr.confirm(prev.value.token);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.name).toBe("perf-hunt");
    expect(out.value.message).toContain("Added “perf-hunt”");
    expect(out.value.plainMessage).toContain("Added “Speed hunt”");
    expect(out.value.plainMessage).not.toContain("perf-hunt");
  });

  test("remove result + refusal: starter plain, exact name still identity", async () => {
    const f = fixture();
    const dir = join(f.home, ".ra", "skills", "de-slop");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), skillMd("de-slop"));
    const mgr = new BoardSkillRemoveManager({ cwd: f.proj, home: f.home, bundledDir: f.bundled });
    const prev = mgr.preview({ name: "de-slop", origin: "user" });
    if (!prev.ok) throw new Error(prev.message);
    const out = mgr.confirm(prev.value.token);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.message).toContain("Removed “de-slop”");
    expect(out.value.plainMessage).toContain("Removed “De-slop”");

    const missing = mgr.preview({ name: "perf-hunt", origin: "user" });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.message).toContain("“Speed hunt”");
      expect(missing.message).not.toContain("perf-hunt");
      expect(missing.detail).toBeTruthy(); // advanced exact detail kept
    }
  });

  test("hostile skill name in refusal reads as fallback, never raw", () => {
    const f = fixture();
    const mgr = new BoardSkillRemoveManager({ cwd: f.proj, home: f.home, bundledDir: f.bundled });
    const out = mgr.preview({ name: "api-key-helper", origin: "user" });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.message).not.toContain("api-key-helper");
  });
});

  test("import preview summary + collision plain, advanced exact", async () => {
    const f = fixture();
    const mgr = new BoardSkillImportManager({ cwd: f.proj, home: f.home, bundledDir: f.bundled });
    const first = await mgr.preview({ kind: "paste", text: skillMd("perf-hunt") });
    if (!first.ok) throw new Error(first.message);
    expect(first.value.preview.summary).toContain("Adding \u201cperf-hunt\u201d");
    expect(first.value.preview.plainSummary).toContain("Adding \u201cSpeed hunt\u201d");
    expect(first.value.preview.plainSummary).not.toContain("perf-hunt");
    const done = mgr.confirm(first.value.token);
    expect(done.ok).toBe(true);
    const again = await mgr.preview({ kind: "paste", text: skillMd("perf-hunt") });
    if (!again.ok) throw new Error(again.message);
    expect(again.value.preview.plainSummary).toContain("\u201cSpeed hunt\u201d is ready to check");
    expect(again.value.preview.collision?.plain).toContain("called \u201cSpeed hunt\u201d");
    expect(again.value.preview.collision?.plain).not.toContain("perf-hunt");
    expect(again.value.preview.collision?.replacesPlain).not.toContain("perf-hunt");
    expect(again.value.preview.plainWarnings.join(" ")).not.toContain("perf-hunt");
  });

  test("remove shadow sentence plain name", () => {
    const f = fixture();
    const dir = join(f.home, ".ra", "skills", "de-slop");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), skillMd("de-slop"));
    const mgr = new BoardSkillRemoveManager({ cwd: f.proj, home: f.home, bundledDir: f.bundled });
    const prev = mgr.preview({ name: "de-slop", origin: "user" });
    if (!prev.ok) throw new Error(prev.message);
    expect(prev.value.preview.shadowPlain).toContain("\u201cDe-slop\u201d");
    expect(prev.value.preview.shadowPlain).not.toContain("de-slop");
  });

describe("client wiring pins", () => {
  const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"));

  test("starter reads plainMessage/plainNote, advanced exact", () => {
    expect(html).toContain("detail ? run.message : (run.plainMessage || run.message)");
    expect(html).toContain("wfState.plainNote = body.plainMessage || wfState.note");
    expect(html).toContain("detail ? wfState.note : (wfState.plainNote || wfState.note)");
    expect(html).toContain("detail ? body.result.message : (body.result.plainMessage || body.result.message)");
    expect(html).toContain("detail ? p.summary : (p.plainSummary || p.summary)");
  });
});
