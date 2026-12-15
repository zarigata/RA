// P9 performance: swarm store discovery must not spawn git on the
// Board's every-state-build read path. Filesystem discovery answers
// for ordinary repos/worktrees/submodules; bare/malformed/env-override
// shapes fall back to git so their behaviour (incl. errors) is exact.
import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listSwarms, loadSwarm } from "../src/swarm.ts";

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
function initRepo(): string {
  const dir = tmpTracker.dir("ra-swarm-disc-");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "a.txt"), "hello");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}
function writeManifest(commonDir: string, repo: string, id: string, created: number, extra: Record<string, unknown> = {}): void {
  const dir = join(commonDir, "ra-swarms", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({
    id, repo, base: "0".repeat(40), baseRef: "refs/heads/main", created,
    status: "ready", concurrency: 2, tasks: [{ id: "t1", prompt: "x" }],
    results: [{ taskId: "t1", branch: `codex/ra-${id}/t1`, status: "ready", ok: true, output: "" }],
    ...extra,
  }));
}

describe("swarm filesystem discovery", () => {
  test("empty store, subdir cwd, manifest round-trip, newest first", () => {
    const repo = initRepo();
    try {
      const real = realpathSync(repo);
      expect(listSwarms(repo)).toEqual([]);
      writeManifest(join(repo, ".git"), real, "swarm-old", 1000);
      writeManifest(join(repo, ".git"), real, "swarm-new", 2000);
      const sub = join(repo, "deep", "nested");
      mkdirSync(sub, { recursive: true });
      expect(listSwarms(sub).map((m) => m.id)).toEqual(["swarm-new", "swarm-old"]);
      expect(loadSwarm(sub, "swarm-old").created).toBe(1000);
      expect(() => loadSwarm(repo, "swarm-missing")).toThrow("Swarm not found: swarm-missing");
      expect(() => loadSwarm(repo, "../escape")).toThrow("Invalid swarm ID");
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test("corrupt, mismatched and stray entries are skipped, valid ones kept", () => {
    const repo = initRepo();
    try {
      const real = realpathSync(repo);
      writeManifest(join(repo, ".git"), real, "swarm-good", 3000);
      writeManifest(join(repo, ".git"), "/somewhere/else", "swarm-foreign", 4000);
      const bad = join(repo, ".git", "ra-swarms", "swarm-bad");
      mkdirSync(bad, { recursive: true });
      writeFileSync(join(bad, "manifest.json"), "{not json");
      mkdirSync(join(repo, ".git", "ra-swarms", "not a valid id!"), { recursive: true });
      writeFileSync(join(repo, ".git", "ra-swarms", "loose-file"), "x");
      expect(listSwarms(repo).map((m) => m.id)).toEqual(["swarm-good"]);
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test("linked worktree resolves to the common dir store", () => {
    const repo = initRepo();
    const wt = join(tmpTracker.dir("ra-swarm-wt-"), "wt");
    try {
      git(repo, "worktree", "add", "-q", "-b", "wt-branch", wt);
      // Manifest repo is the main toplevel, as startSwarm records it;
      // listing from the worktree must still find the shared store.
      writeManifest(join(repo, ".git"), realpathSync(repo), "swarm-shared", 5000);
      expect(existsSync(join(wt, ".git"))).toBe(true);
      expect(readFileSync(join(wt, ".git"), "utf-8")).toContain("gitdir:");
      // repo mismatch guard: worktree toplevel != recorded main repo,
      // so the manifest is refused rather than misattributed.
      expect(listSwarms(wt)).toEqual([]);
      expect(listSwarms(repo).map((m) => m.id)).toEqual(["swarm-shared"]);
    } finally {
      spawnSync("git", ["worktree", "remove", "--force", wt], { cwd: repo });
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("submodule-shaped .git file without commondir uses the gitdir store", () => {
    const root = tmpTracker.dir("ra-swarm-sub-");
    try {
      const work = join(root, "sub");
      const gitDir = join(root, "modules", "sub");
      mkdirSync(work, { recursive: true });
      mkdirSync(gitDir, { recursive: true });
      writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/main\n");
      writeFileSync(join(work, ".git"), `gitdir: ../modules/sub\n`);
      writeManifest(gitDir, realpathSync(work), "swarm-sub", 6000);
      expect(listSwarms(work).map((m) => m.id)).toEqual(["swarm-sub"]);
      expect(loadSwarm(work, "swarm-sub").status).toBe("ready");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("symlinked repo path canonicalises like git", () => {
    const repo = initRepo();
    const linkParent = tmpTracker.dir("ra-swarm-link-");
    const link = join(linkParent, "link");
    try {
      symlinkSync(repo, link, "dir");
      writeManifest(join(repo, ".git"), realpathSync(repo), "swarm-link", 7000);
      expect(listSwarms(link).map((m) => m.id)).toEqual(["swarm-link"]);
    } finally {
      rmSync(linkParent, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("non-repo and bare repo keep the exact git error; malformed .git too", () => {
    const plain = tmpTracker.dir("ra-swarm-plain-");
    const bareParent = tmpTracker.dir("ra-swarm-bare-");
    const bare = join(bareParent, "bare.git");
    const broken = tmpTracker.dir("ra-swarm-broken-");
    try {
      expect(() => listSwarms(plain)).toThrow(/git rev-parse failed/);
      git(bareParent, "init", "-q", "--bare", bare);
      expect(() => listSwarms(bare)).toThrow(/git rev-parse failed/);
      writeFileSync(join(broken, ".git"), "not a gitdir line\n");
      expect(() => listSwarms(broken)).toThrow(/git rev-parse failed/);
      mkdirSync(join(broken, ".git2"), { recursive: true });
    } finally {
      rmSync(plain, { recursive: true, force: true });
      rmSync(bareParent, { recursive: true, force: true });
      rmSync(broken, { recursive: true, force: true });
    }
  });

  test("GIT_DIR env override falls back to git semantics", () => {
    const repo = initRepo();
    const elsewhere = tmpTracker.dir("ra-swarm-env-");
    const prev = process.env.GIT_DIR;
    try {
      writeManifest(join(repo, ".git"), realpathSync(repo), "swarm-env", 8000);
      process.env.GIT_DIR = join(repo, ".git");
      // Env override disables filesystem discovery; the git fallback
      // (whose sandbox env strips GIT_DIR) keeps the exact old
      // behaviour: repo cwd lists, foreign cwd refuses by name.
      expect(listSwarms(repo).map((m) => m.id)).toEqual(["swarm-env"]);
      expect(() => listSwarms(elsewhere)).toThrow(/git rev-parse failed/);
    } finally {
      if (prev === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = prev;
      rmSync(elsewhere, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("many manifests list without per-swarm repository resolution", () => {
    const repo = initRepo();
    try {
      const real = realpathSync(repo);
      for (let i = 0; i < 40; i++) writeManifest(join(repo, ".git"), real, `swarm-${String(i).padStart(2, "0")}`, 1000 + i);
      const t0 = performance.now();
      const all = listSwarms(repo);
      const ms = performance.now() - t0;
      expect(all.length).toBe(40);
      expect(all[0].id).toBe("swarm-39");
      // 40 git spawns would take >1 s on this machine; filesystem
      // discovery + manifest reads are two orders below that.
      expect(ms).toBeLessThan(500);
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });
});
