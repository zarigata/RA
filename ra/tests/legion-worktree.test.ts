// tests/legion-worktree.test.ts — regression for #20 (2026-12-21):
// `ra legion run` plans one fixed task id (`builder`), and makeWorktree
// named every worktree `legion/<taskId>` / `.ra-legion/<taskId>`. The
// first run kept its worktree (nothing removed it), so the second run
// in the same repo failed `git worktree add -b` and fell back to
// the shared tree — silently, exit 0. Names are now unique per run.
// Regression for #28: a run now also prunes the worktrees earlier runs
// left under .ra-legion/ — an empty branch goes, a branch with commits
// stays (`git branch -d` refuses it).
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { LegionLead } from "../src/legion/lead.ts";
import type { LegionTask } from "../src/legion/types.ts";

// The fixed id `ra legion run` plans for its writer (run-cli.ts).
const task: LegionTask = { id: "builder", title: "build the change", role: "builder", write: true, scopes: ["."], prompt: "edit" };
const isolated = expect.stringMatching(/^worktree:legion\/builder/);
/** `worktree:legion/builder-run-…` → `legion/builder-run-…`. */
const branchOf = (artifact: string) => artifact.slice("worktree:".length);

/** A throwaway git repo and a lead whose builder records the cwd it ran in. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "ra-legion-worktree-"));
  writeFileSync(join(dir, "a.ts"), "export const needle = 1;\n");
  const git = (...args: string[]) => spawnSync("git", args, { cwd: dir, encoding: "utf-8" });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
  const builderCwds: string[] = [];
  const lead = new LegionLead({
    project: "t",
    cwd: dir,
    runLlm: async ({ cwd }) => {
      builderCwds.push(cwd);
      return { text: "wrote", tokensIn: 5, tokensOut: 5, costUsd: 0 };
    },
  });
  /** Directory names of every worktree git registers (main checkout first). */
  const worktrees = () =>
    git("worktree", "list", "--porcelain").stdout.split("\n").filter((l) => l.startsWith("worktree ")).map((l) => basename(l.slice("worktree ".length)));
  return { dir, git, lead, builderCwds, worktrees };
}

describe("legion writer worktree per run (#20)", () => {
  test("a second run of the same writer task gets its own worktree, never the shared tree", async () => {
    const { dir, lead, builderCwds, worktrees } = fixture();
    try {
      const first = await lead.run([task]);
      const second = await lead.run([task]);

      // Both runs report an isolated worktree for the task.
      expect(first.results[0]!.status).toBe("done");
      expect(second.results[0]!.status).toBe("done");
      expect(first.results[0]!.artifacts).toEqual([isolated]);
      expect(second.results[0]!.artifacts).toEqual([isolated]);
      // The second builder ran inside .ra-legion — not in the shared
      // tree — and in a different worktree than the first.
      expect(builderCwds).toHaveLength(2);
      expect(builderCwds[1]).toContain(join(".ra-legion", "builder"));
      expect(builderCwds[1]).not.toBe(dir);
      expect(builderCwds[0]).not.toBe(builderCwds[1]);
      // The second run pruned the first run's worktree (#28): git lists
      // the main checkout plus the second run's worktree, which is real.
      expect(worktrees()).toEqual([basename(dir), basename(builderCwds[1]!)]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("legion prunes earlier runs' worktrees (#28)", () => {
  test("removes the earlier run's worktree and empty branch; only the current run's remain", async () => {
    const { dir, git, lead, builderCwds, worktrees } = fixture();
    try {
      const first = await lead.run([task]);
      const earlier = branchOf(first.results[0]!.artifacts[0]!);
      // Uncommitted leftovers of a finished run are disposable.
      writeFileSync(join(builderCwds[0]!, "scratch.txt"), "unfinished\n");
      const second = await lead.run([task]);
      const current = branchOf(second.results[0]!.artifacts[0]!);
      expect(second.results[0]!.status).toBe("done");

      expect(worktrees()).toEqual([basename(dir), basename(builderCwds[1]!)]);
      expect(existsSync(builderCwds[0]!)).toBe(false);
      // The earlier branch never got a commit, so it is gone; the current run's stays.
      expect(git("branch", "--list", earlier).stdout).toBe("");
      expect(git("branch", "--list", current).stdout).not.toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("keeps an earlier branch that carries commits", async () => {
    const { dir, lead, git, builderCwds, worktrees } = fixture();
    try {
      const first = await lead.run([task]);
      const earlier = branchOf(first.results[0]!.artifacts[0]!);
      // A builder that committed its work onto the branch.
      writeFileSync(join(builderCwds[0]!, "built.txt"), "built\n");
      git("-C", builderCwds[0]!, "add", "-A");
      git("-C", builderCwds[0]!, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "builder commit");
      const sha = git("rev-parse", "--verify", earlier).stdout.trim();

      const second = await lead.run([task]);
      expect(second.results[0]!.status).toBe("done");
      expect(worktrees()).toHaveLength(2);
      expect(existsSync(builderCwds[0]!)).toBe(false);
      // The worktree is gone, but the branch and its commit survive.
      expect(git("rev-parse", "--verify", earlier).stdout.trim()).toBe(sha);
      expect(git("log", "-1", "--format=%s", earlier).stdout.trim()).toBe("builder commit");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
