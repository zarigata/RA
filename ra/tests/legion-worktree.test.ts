// tests/legion-worktree.test.ts — regression for #20 (2026-12-21):
// `ra legion run` plans one fixed task id (`builder`), and makeWorktree
// named every worktree `legion/<taskId>` / `.ra-legion/<taskId>`. The
// first run keeps its worktree (retention is by design), so the second
// run in the same repo failed `git worktree add -b` and fell back to
// the shared tree — silently, exit 0. Names are now unique per run.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LegionLead } from "../src/legion/lead.ts";
import type { LegionTask } from "../src/legion/types.ts";

describe("legion writer worktree per run (#20)", () => {
  test("a second run of the same writer task gets its own worktree, never the shared tree", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-legion-worktree-"));
    try {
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
      // The fixed id `ra legion run` plans for its writer (run-cli.ts).
      const task: LegionTask = { id: "builder", title: "build the change", role: "builder", write: true, scopes: ["."], prompt: "edit" };
      const first = await lead.run([task]);
      const second = await lead.run([task]);

      // Both runs report an isolated worktree for the task.
      const isolated = expect.stringMatching(/^worktree:legion\/builder/);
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
      // Both worktrees exist: the main checkout plus one per run.
      const listed = git("worktree", "list", "--porcelain").stdout.split("\n").filter((l) => l.startsWith("worktree "));
      expect(listed).toHaveLength(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
