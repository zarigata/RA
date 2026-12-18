// tests/board-skill-run.test.ts — P9 native skills: Board
// "Use this skill" skill-run surface (2026-12-15, captain priority:
// native skills above the secret-grammar tail). Audit: the Board
// listed/searched/imported/removed skills but could not use one —
// its own copy admitted "the Board has no skill-run surface to
// count" — while CLI (`ra skills run`) and TUI slash both invoke
// with $ARGUMENTS substitution and record a real use.
//
// Contract pinned here: the client names a skill only (never a body
// or path); the server resolves it from the daemon-cwd registry,
// caps the body at 8,000 chars with the truncation labelled in the
// prompt, renders the task into $ARGUMENTS, and runs through the
// ask-mode BoardRunManager. Usage surface "board" is recorded only
// when the run actually starts — never on busy/validation refusal,
// and arming the composer chip is not a use. Executors are scripted
// (recorded lane — no model, no paid API, labelled).

import { afterAll, describe, expect, test } from "bun:test";
import { BoardRunManager, type BoardRunExecutor } from "../src/server/board-run.ts";
import {
  AgentTreeStore,
  BOARD_SKILL_BODY_MAX_CHARS,
  buildBoardState,
  CLIENT_JS,
  handleRunApi,
  renderBoard,
  resolveBoardSkillRun,
  type BoardState,
} from "../src/server/web.ts";
import { skillUsageCounts } from "../src/skills-usage.ts";
import { substituteSkillArguments } from "../src/skills.ts";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 2000): Promise<void> {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error("until() timed out");
    await tick(5);
  }
}

const REGISTRY = {
  skills: [
    { name: "plan-first", source: "bundled", body: "Plan before coding.\n\nTask: $ARGUMENTS" },
    { name: "no-placeholder", source: "user", body: "Just do the method." },
    { name: "huge", source: "project", body: "x".repeat(BOARD_SKILL_BODY_MAX_CHARS + 500) },
  ],
  diagnostics: [{ name: "broken-one", problem: "description missing" }],
};

function fakeSkillsModule() {
  return async () => ({
    discoverSkills: () => ({
      skills: REGISTRY.skills.map((s) => ({ name: s.name, source: s.source })),
      diagnostics: REGISTRY.diagnostics,
    }),
    getSkill: (name: string) => REGISTRY.skills.find((s) => s.name === name) ?? null,
    substituteSkillArguments,
  });
}

function manager(executor: BoardRunExecutor) {
  const recorded: Array<[string, string]> = [];
  const prompts: string[] = [];
  const m = new BoardRunManager({
    cwd: "/tmp",
    executor: async (ctx) => {
      prompts.push(ctx.prompt);
      return executor(ctx);
    },
    recordSession: (role, content) => recorded.push([role, content]),
    cancelActive: () => true,
  });
  return { m, recorded, prompts };
}

function runReq(body: unknown): Request {
  return new Request("http://127.0.0.1/api/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("resolveBoardSkillRun (pure)", () => {
  test("renders the task into $ARGUMENTS and names the skill in plain words", () => {
    const r = resolveBoardSkillRun("plan-first", "tidy the bakery page", REGISTRY, substituteSkillArguments);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.prompt).toContain("Plan before coding.");
    expect(r.prompt).toContain("Task: tidy the bakery page");
    expect(r.skill).toEqual({ name: "plan-first", source: "bundled", plainName: "Plan first" });
    expect(r.truncated).toBe(false);
  });

  test("args with no placeholder are appended under a label, never dropped", () => {
    const r = resolveBoardSkillRun("no-placeholder", "the job", REGISTRY, substituteSkillArguments);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.prompt).toContain("Just do the method.");
    expect(r.prompt).toContain("Arguments: the job");
  });

  test("huge body is capped at 8,000 with the truncation labelled in-prompt", () => {
    const r = resolveBoardSkillRun("huge", "go", REGISTRY, substituteSkillArguments);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.truncated).toBe(true);
    expect(r.prompt).toContain("… (skill truncated)");
    expect(r.prompt.length).toBeLessThan(BOARD_SKILL_BODY_MAX_CHARS + 200);
  });

  test("unknown / refused / invalid / missing names refuse by name, plain words", () => {
    const unknown = resolveBoardSkillRun("gone-skill", "x", REGISTRY, substituteSkillArguments);
    expect(unknown).toMatchObject({ ok: false, status: 404, error: "skill_unknown" });
    const refused = resolveBoardSkillRun("broken-one", "x", REGISTRY, substituteSkillArguments);
    expect(refused).toMatchObject({ ok: false, status: 422, error: "skill_refused" });
    if (!refused.ok) expect(refused.message).toContain("description missing");
    for (const bad of ["../etc/passwd", "a/b", "has space", "x".repeat(65), "-leading", "semi;colon"]) {
      const r = resolveBoardSkillRun(bad, "x", REGISTRY, substituteSkillArguments);
      expect(r).toMatchObject({ ok: false, status: 400, error: "skill_invalid" });
    }
    for (const missing of ["", "   ", null, 42, {}, []]) {
      const r = resolveBoardSkillRun(missing, "x", REGISTRY, substituteSkillArguments);
      expect(r).toMatchObject({ ok: false, status: 400, error: "skill_required" });
    }
  });

  test("refusal messages never echo a hostile name verbatim", () => {
    const r = resolveBoardSkillRun("gone-skill", "x", REGISTRY, substituteSkillArguments);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).not.toContain("gone-skill");
      expect(r.message).toContain("Nothing was started.");
    }
  });
});

describe("POST /api/run with skill", () => {
  test("starts through the manager: executor gets rendered body, title/record name skill+task, use counted as board", async () => {
    const home = tmpTracker.dir("ra-skill-run-home-");
    const { m, recorded, prompts } = manager(async () => ({ summary: "Planned it.", filesWritten: [] }));
    const res = await handleRunApi(runReq({ prompt: "tidy the bakery page", skill: "plan-first" }), {
      boardRun: m,
      loadSkillsModule: fakeSkillsModule(),
      home,
      cwd: "/tmp",
    });
    expect(res.status).toBe(202);
    const body = (await res.json()) as { ok: boolean; run: { skill: unknown; title: string } };
    expect(body.ok).toBe(true);
    expect(body.run.skill).toEqual({ name: "plan-first", source: "bundled", plainName: "Plan first" });
    expect(body.run.title).toBe("tidy the bakery page");
    await until(() => m.snapshot().status === "done");
    expect(prompts[0]).toContain("Plan before coding.");
    expect(prompts[0]).toContain("Task: tidy the bakery page");
    // Session record names the skill + the user's words — never the body.
    expect(recorded[0]).toEqual(["user", "Using the plan-first skill: tidy the bakery page"]);
    const counts = skillUsageCounts({ home });
    expect(counts.counts.get("plan-first")?.bySurface).toEqual({ board: 1 });
  });

  test("unknown skill: 404, nothing started, no use recorded", async () => {
    const home = tmpTracker.dir("ra-skill-run-home-");
    const { m, prompts } = manager(async () => ({ summary: "no", filesWritten: [] }));
    const res = await handleRunApi(runReq({ prompt: "go", skill: "gone-skill" }), {
      boardRun: m,
      loadSkillsModule: fakeSkillsModule(),
      home,
      cwd: "/tmp",
    });
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe("skill_unknown");
    expect(m.snapshot().status).toBe("idle");
    expect(prompts).toEqual([]);
    expect(skillUsageCounts({ home }).counts.size).toBe(0);
  });

  test("busy manager: 409 and the refused start records no use", async () => {
    const home = tmpTracker.dir("ra-skill-run-home-");
    let release!: () => void;
    const { m } = manager(() => new Promise((res) => { release = () => res({ summary: "ok", filesWritten: [] }); }));
    const first = await handleRunApi(runReq({ prompt: "first", skill: "plan-first" }), {
      boardRun: m, loadSkillsModule: fakeSkillsModule(), home, cwd: "/tmp",
    });
    expect(first.status).toBe(202);
    const second = await handleRunApi(runReq({ prompt: "second", skill: "plan-first" }), {
      boardRun: m, loadSkillsModule: fakeSkillsModule(), home, cwd: "/tmp",
    });
    expect(second.status).toBe(409);
    release();
    await until(() => m.snapshot().status === "done");
    expect(skillUsageCounts({ home }).counts.get("plan-first")?.total).toBe(1);
  });

  test("no skill field: plain run unchanged, snapshot skill null, no use recorded", async () => {
    const home = tmpTracker.dir("ra-skill-run-home-");
    const { m, prompts } = manager(async () => ({ summary: "Done.", filesWritten: [] }));
    const res = await handleRunApi(runReq({ prompt: "just build it" }), {
      boardRun: m, loadSkillsModule: fakeSkillsModule(), home, cwd: "/tmp",
    });
    expect(res.status).toBe(202);
    await until(() => m.snapshot().status === "done");
    expect(prompts).toEqual(["just build it"]);
    expect(m.snapshot().skill).toBeNull();
    expect(skillUsageCounts({ home }).counts.size).toBe(0);
  });

  test("skills module unavailable: 503 plain words, nothing started", async () => {
    const { m, prompts } = manager(async () => ({ summary: "no", filesWritten: [] }));
    const res = await handleRunApi(runReq({ prompt: "go", skill: "plan-first" }), {
      boardRun: m,
      loadSkillsModule: async () => ({}),
      cwd: "/tmp",
    });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe("skill_unavailable");
    expect(body.message).toContain("Nothing was started.");
    expect(m.snapshot().status).toBe("idle");
    expect(prompts).toEqual([]);
  });
});

function controlledState(): BoardState {
  const state = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp");
  state.intelligence = null;
  state.hybridBench = null;
  state.sessions = [];
  state.tree = [];
  state.moa = [];
  state.swarm = [];
  state.providers = { configured: [], rows: [] };
  state.workflowRuns = [];
  state.compare = null;
  state.compareError = null;
  state.tasks = [];
  state.checkpoints = [];
  return state;
}

describe("Board surface", () => {
  const starterHtml = renderBoard(controlledState());
  const advancedHtml = renderBoard(controlledState(), { mode: "advanced" });

  test("composer carries the hidden skill chip + remove, aria-live", () => {
    expect(starterHtml).toContain('id="composer-skill" hidden aria-live="polite"');
    expect(starterHtml).toContain('id="composer-skill-remove"');
    expect(starterHtml).toContain("Remove skill");
  });

  test("starter lede teaches Use this skill; palette carries it in both modes", () => {
    expect(starterHtml).toContain("Press Read this skill to see the exact instructions first, or Use this skill");
    expect(starterHtml).toContain("Use a skill");
    expect(advancedHtml).toContain("Use a skill");
    expect(starterHtml).toContain('data-action="use-skill"');
  });

  test("client: card + registry buttons arm the chip; Run posts the skill name only", () => {
    expect(CLIENT_JS).toContain("'Use this skill'");
    expect(CLIENT_JS).toContain("skill-use-btn");
    expect(CLIENT_JS).toContain("useSkill(s.name, s.plainName || s.name)");
    // Run posts the skill NAME only (never a body/path); picture
    // attachments ride the same body when present (W1-M4 residual).
    expect(CLIENT_JS).toContain("if (composerSkill) runBody.skill = composerSkill.name;");
    // Arming announces and focuses; it never posts anything itself.
    const useFn = CLIENT_JS.slice(CLIENT_JS.indexOf("function useSkill"), CLIENT_JS.indexOf("function clearComposerSkill"));
    expect(useFn).toContain("composer.focus()");
    expect(useFn).not.toContain("apiFetch");
    // Accepted run consumes the chip and refreshes real counts;
    // a skill refusal clears the stale chip.
    expect(CLIENT_JS).toContain("if (composerSkill) { clearComposerSkill(); loadSkills(); }");
    expect(CLIENT_JS).toContain("body.error.indexOf('skill_') === 0");
  });

  test("stale no-skill-run copy is gone from the client", () => {
    expect(CLIENT_JS).not.toContain("has no skill-run surface");
    expect(CLIENT_JS).toContain("Board Use this skill + Run");
    expect(CLIENT_JS).toContain("arming the composer chip is not a use");
  });
});
