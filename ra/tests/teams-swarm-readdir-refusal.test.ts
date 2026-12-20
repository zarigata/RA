// tests/teams-swarm-readdir-refusal.test.ts — W1-m residual
// (2026-12-20): teams/board + swarm own-store scans materialised
// whole dirs (real ~/.ra/teams ~4) before filtering. Now streaming
// bounded scans, cap 4,096 PROVISIONAL each: truncated refuses by
// name (partial team/swarm list never presented as whole store;
// Board readSwarms catches and drops the section whole). Normal,
// empty and missing dirs identical; NaN cap fails closed.
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  TEAM_BOARDS_DIR_SCAN_MAX, TeamBoardsDirTooLargeError, listTeamBoards,
} from "../src/teams/board.ts";
import { SWARM_DIR_SCAN_MAX, SwarmDirTooLargeError, listSwarms } from "../src/swarm.ts";

const tmpDirs: string[] = [];
afterEach(() => { while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true }); });
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "ra-teams-swarm-readdir-"));
  tmpDirs.push(d);
  return d;
}
function board(root: string, name: string, updatedAt: string): void {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, "board.json"), JSON.stringify({
    name, mission: `m-${name}`, status: "active", createdAt: updatedAt, updatedAt,
    cards: [{ agent: "a", task: "t", status: "pending", updatedAt }],
  }));
}
function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}
function swarmRepo(): { repo: string; store: string } {
  const repo = tmp();
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");
  writeFileSync(join(repo, "a.txt"), "hello");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "init");
  const store = join(repo, ".git", "ra-swarms");
  const id = "swarm-one";
  mkdirSync(join(store, id), { recursive: true });
  writeFileSync(join(store, id, "manifest.json"), JSON.stringify({
    id, repo: realpathSync(repo), base: "0".repeat(40), baseRef: "refs/heads/main",
    created: 1000, status: "ready", concurrency: 2,
    tasks: [{ id: "t1", prompt: "x" }],
    results: [{ taskId: "t1", branch: "b", status: "ready", ok: true, output: "" }],
  }));
  return { repo, store };
}

describe("teams/board + swarm readdir refusal", () => {
  test("caps finite, above real stores; zero readdirSync in touched files", () => {
    expect(TEAM_BOARDS_DIR_SCAN_MAX).toBe(4096);
    expect(SWARM_DIR_SCAN_MAX).toBe(4096);
    for (const f of ["../src/teams/board.ts", "../src/swarm.ts"]) {
      expect(readFileSync(join(import.meta.dir, f), "utf-8")).not.toContain("readdirSync");
    }
  });

  test("listTeamBoards: normal/empty/missing identical, oversize + NaN refuse by name", () => {
    const root = tmp();
    expect(listTeamBoards(root)).toEqual([]);
    expect(listTeamBoards(join(root, "missing"))).toEqual([]);
    board(root, "alpha", "2026-01-01T00:00:00Z");
    board(root, "beta", "2026-01-02T00:00:00Z");
    writeFileSync(join(root, "stray.txt"), "x");
    const rows = listTeamBoards(root);
    expect(rows.map((r) => r.name)).toEqual(["beta", "alpha"]);
    expect(rows[0]).toMatchObject({ status: "active", mission: "m-beta", cards: 1 });
    // Cap below entry count (3): partial list must never present.
    expect(() => listTeamBoards(root, 2)).toThrow(TeamBoardsDirTooLargeError);
    expect(() => listTeamBoards(root, 0)).toThrow(/more than 0 entries/);
    expect(() => listTeamBoards(root, Number.NaN)).toThrow(TeamBoardsDirTooLargeError);
    // Exact-fit cap still succeeds identically.
    expect(listTeamBoards(root, 3).map((r) => r.name)).toEqual(["beta", "alpha"]);
  });

  test("listSwarms: normal/empty identical, oversize + NaN refuse by name", () => {
    const { repo, store } = swarmRepo();
    expect(existsSync(store)).toBe(true);
    expect(listSwarms(repo).map((m) => m.id)).toEqual(["swarm-one"]);
    expect(listSwarms(repo, 1).map((m) => m.id)).toEqual(["swarm-one"]);
    writeFileSync(join(store, "junk1"), "x");
    writeFileSync(join(store, "junk2"), "x");
    expect(listSwarms(repo).map((m) => m.id)).toEqual(["swarm-one"]);
    expect(() => listSwarms(repo, 2)).toThrow(SwarmDirTooLargeError);
    expect(() => listSwarms(repo, 0)).toThrow(/more than 0 entries/);
    expect(() => listSwarms(repo, Number.NaN)).toThrow(SwarmDirTooLargeError);
  });

  test("huge junk dir refuses at default cap without listing", () => {
    const root = tmp();
    board(root, "alpha", "2026-01-01T00:00:00Z");
    for (let i = 0; i < TEAM_BOARDS_DIR_SCAN_MAX; i++) writeFileSync(join(root, `junk${i}`), "x");
    expect(() => listTeamBoards(root)).toThrow(TeamBoardsDirTooLargeError);
  });
});
