// tests/team-swarm-workflow-read-bounds.test.ts — W1-m residual
// (2026-12-20): teams/swarm/workflows whole-file reads. Verdict real:
// board.json, mailbox.jsonl (append-only, whole history per read),
// board scan, swarm manifest, .git/commondir pointers, user
// TASKS.json, workflow run-record scan, and the file-contains gate
// were all unbounded readFileSync on store/foreign input (huge file
// OOM, fifo block). Now stat-first caps (PROVISIONAL), refuse/skip
// BY NAME, normal sizes unchanged. Oversize board throws and is
// left untouched — it may be valid resumable state, never renamed
// away or overwritten by a fresh board.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync, rmSync, truncateSync, writeFileSync, existsSync,
  closeSync, openSync, mkdirSync, readdirSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  loadBoardData, listTeamBoards, TeamBoard,
  TEAM_BOARD_MAX_BYTES, TEAM_MAILBOX_TAIL_BYTES,
} from "../src/teams/board.ts";
import { loadSwarm, SWARM_MANIFEST_MAX_BYTES } from "../src/swarm.ts";
import { swarmCommand, SWARM_TASKS_MAX_BYTES } from "../src/commands/teams.ts";
import { listWorkflowRuns, WORKFLOW_RUN_RECORD_MAX_BYTES } from "../src/workflows/runs.ts";
import { runWorkflow, WORKFLOW_FILE_CONTAINS_HEAD_BYTES } from "../src/workflows/runner.ts";
import { defineWorkflow } from "../src/workflows/index.ts";
import { readTextFileTail } from "../src/server/bounded-json.ts";

function dir(): string { return mkdtempSync(join(tmpdir(), "ra-tsw-bounds-")); }
function sparse(path: string, bytes: number): void {
  const fd = openSync(path, "w"); truncateSync(path, bytes); closeSync(fd);
}
function mkfifo(path: string): boolean {
  if (process.platform === "win32") return false;
  return spawnSync("mkfifo", [path]).status === 0;
}

describe("team board bounds", () => {
  test("oversize board throws by name and is left untouched", () => {
    const d = dir();
    try {
      const p = join(d, "board.json");
      sparse(p, TEAM_BOARD_MAX_BYTES + 1);
      expect(() => loadBoardData(p, "t")).toThrow(/over the .*byte read cap/);
      expect(existsSync(p)).toBe(true);
      expect(readdirSync(d).filter((f) => f.includes("corrupt"))).toEqual([]);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("normal board loads; corrupt board still backs up + fresh", () => {
    const d = dir();
    try {
      const p = join(d, "board.json");
      writeFileSync(p, JSON.stringify({ name: "t", mission: "m", status: "active", cards: [{ agent: "a", task: "x", status: "pending", updatedAt: "now" }] }));
      expect(loadBoardData(p, "t").cards.length).toBe(1);
      writeFileSync(p, "{nope");
      expect(loadBoardData(p, "t").cards).toEqual([]);
      expect(readdirSync(d).some((f) => f.includes("corrupt"))).toBe(true);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("mailbox reads newest tail only; fifo/missing yield empty", () => {
    const d = dir();
    try {
      const board = new TeamBoard("crew", d);
      const line = JSON.stringify({ ts: "t", from: "a", to: "b", text: "x".repeat(1000) }) + "\n";
      const bulk = line.repeat(Math.ceil((TEAM_MAILBOX_TAIL_BYTES + 100_000) / line.length));
      writeFileSync(join(board.dir, "mailbox.jsonl"),
        bulk + JSON.stringify({ ts: "t2", from: "a", to: "b", text: "newest" }) + "\n");
      const mail = board.readMail("b", 5);
      expect(mail[mail.length - 1]?.text).toBe("newest");
      expect(mail.length).toBeLessThanOrEqual(5);
      const fifo = join(d, "fifo.jsonl");
      if (mkfifo(fifo)) expect(readTextFileTail(fifo, 1024)).toMatchObject({ ok: false, reason: "unreadable" });
      expect(readTextFileTail(join(d, "missing.jsonl"), 1024)).toMatchObject({ ok: false, reason: "missing" });
      const empty = join(d, "empty.jsonl");
      writeFileSync(empty, "");
      expect(readTextFileTail(empty, 1024)).toMatchObject({ ok: true, text: "", truncated: false });
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("board scan: oversize row is unknown, normal row intact", () => {
    const d = dir();
    try {
      mkdirSync(join(d, "big"), { recursive: true });
      sparse(join(d, "big", "board.json"), TEAM_BOARD_MAX_BYTES + 1);
      mkdirSync(join(d, "ok"), { recursive: true });
      writeFileSync(join(d, "ok", "board.json"), JSON.stringify({ status: "active", mission: "m", cards: [{}], updatedAt: "2026-01-01" }));
      const rows = listTeamBoards(d);
      expect(rows.find((r) => r.name === "big")?.status).toBe("unknown");
      expect(rows.find((r) => r.name === "ok")?.cards).toBe(1);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});

describe("swarm bounds", () => {
  test("oversize manifest refused by name; tasks file capped", async () => {
    const d = dir();
    try {
      spawnSync("git", ["init", "-q", "-b", "main"], { cwd: d });
      mkdirSync(join(d, ".git", "ra-swarms", "s1"), { recursive: true });
      sparse(join(d, ".git", "ra-swarms", "s1", "manifest.json"), SWARM_MANIFEST_MAX_BYTES + 1);
      expect(() => loadSwarm(d, "s1")).toThrow(/Invalid swarm manifest: .*over the .*byte read cap/);
      sparse(join(d, "tasks.json"), SWARM_TASKS_MAX_BYTES + 1);
      const cfg = {} as Parameters<typeof swarmCommand>[2];
      await expect(swarmCommand(["run", "tasks.json"], d, cfg)).rejects.toThrow(/over the .*byte read cap/);
      await expect(swarmCommand(["run", "missing.json"], d, cfg)).rejects.toThrow(/tasks file not found/);
      mkdirSync(join(d, "dir.json"));
      await expect(swarmCommand(["run", "dir.json"], d, cfg)).rejects.toThrow(/not valid JSON: unreadable/);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("huge .git pointer file: gitdir line still found via head", () => {
    const d = dir();
    try {
      const real = join(d, "realgit");
      mkdirSync(real, { recursive: true });
      writeFileSync(join(real, "HEAD"), "ref: refs/heads/main\n");
      const work = join(d, "work");
      mkdirSync(work, { recursive: true });
      // gitdir line first, then >64KiB of padding the old whole read ate.
      writeFileSync(join(work, ".git"), `gitdir: ${real}\n` + "x".repeat(200_000));
      mkdirSync(join(real, "ra-swarms", "s2"), { recursive: true });
      // Full writer shape: readManifest validates manifest shape whole
      // (W1-m swarm load); this test's subject is the pointer head read.
      writeFileSync(join(real, "ra-swarms", "s2", "manifest.json"),
        JSON.stringify({
          id: "s2", repo: work, base: "0".repeat(40), baseRef: "refs/heads/main",
          created: 1000, status: "ready", concurrency: 1,
          tasks: [{ id: "t1", prompt: "x" }],
          results: [{ taskId: "t1", branch: "b", status: "ready", ok: true, output: "" }],
        }));
      expect(loadSwarm(work, "s2").id).toBe("s2");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});

describe("workflow bounds", () => {
  test("run-record scan skips oversize, keeps normal", () => {
    const d = dir();
    try {
      sparse(join(d, "big.json"), WORKFLOW_RUN_RECORD_MAX_BYTES + 1);
      writeFileSync(join(d, "ok.json"), JSON.stringify({ id: "r1", workflow: "w", startedAt: "2026-01-01" }));
      writeFileSync(join(d, "bad.json"), "{nope");
      expect(listWorkflowRuns(d).map((r) => r.id)).toEqual(["r1"]);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("file-contains gate searches head only and names truncation", async () => {
    const d = dir();
    try {
      writeFileSync(join(d, "big.txt"), "needle-early\n" + "x".repeat(WORKFLOW_FILE_CONTAINS_HEAD_BYTES + 1000) + "\nneedle-late\n");
      const def = defineWorkflow({
        name: "gate-wf", description: "gate", budgetTokens: 10_000,
        steps: [
          { kind: "gate", id: "early", check: { kind: "file-contains", path: "big.txt", pattern: "needle-early" } },
          { kind: "gate", id: "late", check: { kind: "file-contains", path: "big.txt", pattern: "needle-late" } },
        ],
      });
      const rec = await runWorkflow(def, { cwd: d, inputs: {}, runsDir: join(d, "runs") });
      const steps = JSON.stringify(rec);
      expect(steps).toContain("searched first");
      expect(steps).toContain("gate PASS: big.txt matches /needle-early/");
      expect(steps).toContain("gate FAIL: big.txt does not match /needle-late/");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
