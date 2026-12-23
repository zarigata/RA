// W1-m: swarm.ts createWorktree/removeWorktree/applySwarm entry
// null/hostile bounds. No paid models: local stub in temp git repos.
import { afterAll, describe, expect, test } from "bun:test";
import { createWorktree, removeWorktree, applySwarm, startSwarm } from "../src/swarm.ts";
import { UsageError } from "../src/exit-codes.ts";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmp = makeTmpTracker();
afterAll(() => tmp.cleanup());
const huge = "x".repeat(5_000_000);

function initRepo(): string {
  const dir = tmp.dir("ra-swarm-apply-");
  const g = (a: string[]) => spawnSync("git", a, { cwd: dir, encoding: "utf8" });
  g(["init", "-q", "-b", "main"]);
  g(["config", "user.email", "test@example.com"]);
  g(["config", "user.name", "Test"]);
  writeFileSync(join(dir, "a.txt"), "hello");
  g(["add", "a.txt"]);
  g(["commit", "-q", "-m", "init"]);
  return dir;
}
const branchList = (repo: string) =>
  spawnSync("git", ["branch", "--list"], { cwd: repo, encoding: "utf8" }).stdout;

async function readySwarm(repo: string) {
  const m = await startSwarm(
    { repo, runAgent: async (wt: string) => { writeFileSync(join(wt, "b.txt"), "x"); return "done"; } },
    [{ id: "one", prompt: "p" }],
  );
  const mp = join(repo, ".git", "ra-swarms", m.id, "manifest.json");
  return { m, mp, orig: readFileSync(mp, "utf8") };
}

describe("swarm worktree/apply entry bounds", () => {
  test("createWorktree junk refuses by name before mkdir/git side effects", () => {
    const repo = initRepo();
    const root = join(repo, "wt-root");
    for (const args of [
      [null, "b", root], [42, "b", root], [huge, "b", root],
      [repo, null, root], [repo, 42, root], [repo, "", root],
      [repo, huge, root], [repo, "--force", root], [repo, "-b", root],
      [repo, "a b", root], [repo, "../escape", root], [repo, "/abs", root],
      [repo, "a..b", root], [repo, "a.lock", root],
      [repo, "b", null], [repo, "b", 42], [repo, "b", huge],
      [repo, "b", root, null], [repo, "b", root, 42],
      [repo, "b", root, "--help"], [repo, "b", root, huge],
    ] as never[][]) {
      expect(() => createWorktree(...(args as [string, string, string]))).toThrow(UsageError);
    }
    expect(existsSync(root)).toBe(false); // no mkdir before validation
  });

  test("createWorktree + removeWorktree valid path unchanged", () => {
    const repo = initRepo();
    const root = join(repo, "wt-root");
    const path = createWorktree(repo, "feature/one", root);
    expect(path).toBe(join(root, "feature/one"));
    expect(existsSync(join(path, "a.txt"))).toBe(true);
    removeWorktree(repo, "feature/one", path);
    expect(existsSync(path)).toBe(false);
    expect(branchList(repo)).not.toContain("feature/one");
  });

  test("removeWorktree junk refuses by name; worktree+branch intact", () => {
    const repo = initRepo();
    const path = createWorktree(repo, "keep/me", join(repo, "wt-root"));
    for (const args of [
      [null, "keep/me", path], [huge, "keep/me", path],
      [repo, null, path], [repo, "--force", path], [repo, huge, path],
      [repo, "keep/me", null], [repo, "keep/me", 42], [repo, "keep/me", huge],
      [repo, "keep/me", "--force"],
    ] as never[][]) {
      expect(() => removeWorktree(...(args as [string, string, string]))).toThrow(UsageError);
    }
    expect(existsSync(join(path, "a.txt"))).toBe(true);
    expect(branchList(repo)).toContain("keep/me");
  });

  test("applySwarm junk cwd/id refuses by name, no raw TypeError", () => {
    const repo = initRepo();
    for (const args of [
      [null, "x"], [42, "x"], [huge, "x"], ["", "x"],
      [repo, null], [repo, 123], [repo, huge], [repo, "../x"],
    ] as never[][]) {
      expect(() => applySwarm(...(args as [string, string]))).toThrow(/Invalid swarm|applySwarm|swarm/i);
      expect(() => applySwarm(...(args as [string, string]))).not.toThrow(TypeError);
    }
  });

  test("tampered manifest refuses before integration side effects", async () => {
    const repo = initRepo();
    const { m, mp, orig } = await readySwarm(repo);
    const integrationBranch = `codex/ra-${m.id}/integration`;
    const tamper = (fn: (man: any) => void) => {
      const man = JSON.parse(orig); fn(man); writeFileSync(mp, JSON.stringify(man));
    };
    tamper((man) => { man.results = [null]; });
    expect(() => applySwarm(repo, m.id)).toThrow(/Invalid swarm manifest/);
    tamper((man) => { man.results[0].commit = "not-a-sha"; });
    expect(() => applySwarm(repo, m.id)).toThrow(/Invalid task commit/);
    tamper((man) => { man.results = Array.from({ length: 100 }, () => man.results[0]); });
    expect(() => applySwarm(repo, m.id)).toThrow(/Invalid swarm manifest/);
    tamper((man) => { man.integrationWorktree = repo; man.integrationBranch = integrationBranch; });
    expect(() => applySwarm(repo, m.id)).toThrow(/integration/i);
    tamper((man) => { man.integrationWorktree = 42; });
    // Non-string integrationWorktree now refuses in readManifest shape
    // validation (W1-m swarm load), before apply's integration check.
    expect(() => applySwarm(repo, m.id)).toThrow(/Invalid swarm manifest|integration/i);
    tamper((man) => { man.integrationWorktree = huge; });
    expect(() => applySwarm(repo, m.id)).toThrow(/integration/i);
    // Nothing was created or merged by any refused apply.
    expect(branchList(repo)).not.toContain(integrationBranch);
    expect(existsSync(join(repo, "b.txt"))).toBe(false);
    expect(JSON.parse(readFileSync(mp, "utf8")).status).toBe("ready");
  });

  test("valid apply unchanged + idempotent re-apply", async () => {
    const repo = initRepo();
    const { m } = await readySwarm(repo);
    const applied = applySwarm(repo, m.id);
    expect(applied.status).toBe("applied");
    expect(existsSync(join(repo, "b.txt"))).toBe(true);
    expect(applySwarm(repo, m.id).status).toBe("applied");
  });
});
