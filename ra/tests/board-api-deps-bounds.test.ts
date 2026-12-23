// W1-m (2026-12-23): web.ts board API handler delegate deps
// null/hostile bounds. Pre-fix proven live: null deps crashed
// run-status/transcript/ui-settings raw, junk managers crashed
// snapshot/preview, non-function findSessionById crashed,
// handleBoardApi null req/url crashed. Fix: snapshot known deps
// fields once (unreadable drop, present-but-unusable dirs become
// an impossible sentinel so bounded cores fail closed, junk
// managers/loaders drop to daemon defaults), sync handlers refuse
// by name on throwing delegates, dispatch guard + named 503.

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  handleBoardApi,
  handleRunStatusApi,
  handleRunStopApi,
  handleSkillsApi,
  handleTranscriptApi,
  handleUiSettingsApi,
  handleUndoPreviewApi,
  handleWorkflowRunStatusApi,
  handleWorkflowsApi,
} from "../src/server/web.ts";

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "ra-board-api-deps-"));
  dirs.push(d);
  return d;
}
const throwing = (k: string) =>
  Object.defineProperty({}, k, { enumerable: true, get() { throw new Error("boom"); } });
const json = async (r: Response) => JSON.parse(await r.text()) as Record<string, unknown>;

describe("board API handler deps bounds", () => {
  test("null/non-object/throwing-getter deps never crash sync handlers", async () => {
    const cwd = tmp();
    for (const deps of [null, "x", 42, throwing("boardRun"), throwing("cwd")]) {
      const r = handleRunStatusApi(deps as never);
      expect(r.status).toBe(200);
      expect((await json(r)).ok).toBe(true);
    }
    expect(handleWorkflowRunStatusApi(null as never).status).toBe(200);
    expect(handleUndoPreviewApi({ cwd, boardUndo: {} } as never).status).toBe(200);
    expect(handleUiSettingsApi(null as never).status).toBe(200);
    expect(handleRunStopApi(null as never).status).toBe(409); // nothing running
  });

  test("junk managers drop to defaults; full-shape throwing managers refuse by name", async () => {
    const cwd = tmp();
    expect(handleRunStatusApi({ cwd, boardRun: {} } as never).status).toBe(200);
    const throwingRun = {
      snapshot() { throw new Error("snap"); }, stop: () => false,
      decide: () => false, start: () => ({ ok: false }),
    };
    const r = handleRunStatusApi({ cwd, boardRun: throwingRun } as never);
    expect(r.status).toBe(503);
    expect((await json(r)).error).toBe("run_unavailable");
    const throwingUndo = {
      preview() { throw new Error("prev"); }, confirm: () => ({ ok: false }), deny: () => false,
    };
    const u = handleUndoPreviewApi({ cwd, boardUndo: throwingUndo } as never);
    expect(u.status).toBe(503);
    expect((await json(u)).error).toBe("undo_unavailable");
    const w = await handleWorkflowsApi({ cwd, boardWorkflow: {} } as never);
    expect(w.status).toBe(200);
  });

  test("transcript: null deps/url and non-function/throwing finder bounded", async () => {
    const url = new URL("http://x/api/session-transcript?id=abc");
    // No-id paths prove null/junk deps never crash without scanning
    // the real session store (default finder) from a unit test.
    const noId = new URL("http://x/api/session-transcript");
    expect(handleTranscriptApi(noId, null as never).status).toBe(400);
    expect(handleTranscriptApi(noId, { findSessionById: 42 } as never).status).toBe(400);
    expect(handleTranscriptApi(url, { findSessionById: () => null }).status).toBe(404);
    const t = handleTranscriptApi(url, {
      findSessionById: () => { throw new Error("find"); },
    } as never);
    expect(t.status).toBe(503);
    expect((await json(t)).error).toBe("transcript_unavailable");
    expect(handleTranscriptApi(null as never, {}).status).toBe(400);
  });

  test("present-but-unusable cwd fails closed, never the real project", async () => {
    // Wrong-type cwd + a loader that echoes what it received: the
    // sentinel dir must reach the delegate, not process.cwd().
    let seen: unknown = "unset";
    const r = await handleSkillsApi({
      cwd: 42,
      loadSkillsModule: async () => ({
        listSkills: (c: unknown) => { seen = c; return []; },
      }),
    } as never);
    expect(r.status).toBe(200);
    expect(typeof seen).toBe("string");
    expect(seen).not.toBe(process.cwd());
    expect(String(seen)).toContain("\0");
    // Throwing cwd getter: same fail-closed sentinel.
    seen = "unset";
    const deps = Object.defineProperty(
      { loadSkillsModule: async () => ({ listSkills: (c: unknown) => { seen = c; return []; } }) },
      "cwd", { enumerable: true, get() { throw new Error("boom"); } },
    );
    await handleSkillsApi(deps as never);
    expect(String(seen)).toContain("\0");
    // Valid cwd passes through untouched (normal behaviour identical).
    const cwd = tmp();
    seen = "unset";
    await handleSkillsApi({
      cwd,
      loadSkillsModule: async () => ({ listSkills: (c: unknown) => { seen = c; return []; } }),
    } as never);
    expect(seen).toBe(cwd);
  });

  test("handleBoardApi: null/hostile req/url return null; throwing delegate 503 by name", async () => {
    const cwd = tmp();
    expect(await handleBoardApi(null as never, new URL("http://x/api/skills"), { cwd })).toBeNull();
    expect(await handleBoardApi(new Request("http://x/api/skills"), null as never, { cwd })).toBeNull();
    expect(await handleBoardApi(throwing("method") as never, new URL("http://x/api/skills"), { cwd })).toBeNull();
    // Unknown path still falls through untouched.
    expect(await handleBoardApi(
      new Request("http://x/api/nope"), new URL("http://x/api/nope"), { cwd },
    )).toBeNull();
    // Async delegate throw inside dispatch -> named 503, never raw.
    const throwingWorkflow = {
      list: async () => { throw new Error("list"); },
      preview: async () => ({ ok: false }), launch: async () => ({ ok: false }),
      deny: () => false, snapshot: () => ({}), stop: () => false, decide: () => false,
    };
    const r = await handleBoardApi(
      new Request("http://x/api/workflows"), new URL("http://x/api/workflows"),
      { cwd, boardWorkflow: throwingWorkflow } as never,
    );
    expect(r?.status).toBe(503); // workflows handler's own named refusal
    expect((await json(r!)).error).toBe("workflows_unavailable");
    // Normal route still answers.
    const ok = await handleBoardApi(
      new Request("http://x/api/run"), new URL("http://x/api/run"), { cwd },
    );
    expect(ok?.status).toBe(200);
  });

  test("hostile busy getter cannot crash skill-edit busy read path", async () => {
    const cwd = tmp();
    const run = {
      snapshot: () => ({}), stop: () => false, decide: () => false,
      start: () => ({ ok: false }),
      get busy(): boolean { throw new Error("busy"); },
    };
    const req = new Request("http://x/api/skills/edit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "nope", body: "x" }),
    });
    const r = await handleBoardApi(req, new URL("http://x/api/skills/edit"),
      { cwd, home: cwd, boardRun: run } as never);
    expect(r).not.toBeNull();
    expect(r!.status).not.toBe(503);
  });
});
