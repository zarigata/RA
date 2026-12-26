// Fix (2026-12-26): swarm save() wrote redact(JSON.stringify(manifest))
// whole; per-field caps sum past REDACT_MAX_CHARS, so redact replaced
// the ENTIRE manifest with "[truncated: N chars]" — swarm destroyed,
// listSwarms silently empty. Save now sheds least-loss first on a
// clone and warns once by name; normal manifests byte-identical.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listSwarms, loadSwarm, startSwarm, SWARM_MANIFEST_MAX_BYTES } from "../src/swarm.ts";
import { REDACT_MAX_CHARS } from "../../anubis/src/redact.ts";

function initRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "ra-swarm-cap-"));
  const git = (...a: string[]) => spawnSync("git", a, { cwd: dir });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  writeFileSync(join(dir, "a.txt"), "hello");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  return dir;
}

describe("swarm manifest save cap", () => {
  test("max-size swarm stays loadable, warns once, truncation named", async () => {
    const repo = initRepo();
    const warns: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => { warns.push(a.join(" ")); };
    try {
      const tasks = Array.from({ length: 16 }, (_, i) => ({
        id: `t${i}`,
        prompt: "p".repeat(100_000),
        files: Array.from({ length: 1024 }, (_, j) => `src/${"d".repeat(180)}/f${j}.ts`),
      }));
      const manifest = await startSwarm({
        repo, worktreeRoot: join(repo, "ra-swarms", "wt"), concurrency: 16,
        runAgent: async () => ({
          output: "o".repeat(131_072), model: "m",
          toolCalls: Array.from({ length: 64 }, () => ({ tool: "read", status: "done" as const, observation: "x".repeat(2000) })),
        }),
      }, tasks);
      const path = join(repo, ".git", "ra-swarms", manifest.id, "manifest.json");
      const size = statSync(path).size;
      expect(size).toBeLessThanOrEqual(Math.min(REDACT_MAX_CHARS, SWARM_MANIFEST_MAX_BYTES));
      expect(readFileSync(path, "utf-8")).not.toContain("[truncated:");
      const loaded = loadSwarm(repo, manifest.id);
      expect(loaded.id).toBe(manifest.id);
      expect(loaded.tasks.length).toBe(16);
      expect(loaded.results.length).toBe(16);
      expect(loaded.results.every((r) => r.branch.includes(manifest.id))).toBe(true);
      expect(listSwarms(repo).map((m) => m.id)).toEqual([manifest.id]);
      // Shed text carries the named truncation marker, never silent.
      const shedText = JSON.stringify(loaded.tasks) + JSON.stringify(loaded.results);
      expect(shedText).toContain("truncated in swarm run");
      const mine = warns.filter((w) => w.includes(manifest.id));
      expect(mine.length).toBe(1);
      expect(mine[0]).toContain("shed");
      // In-memory manifest untouched by clone shedding.
      expect(manifest.tasks[0]!.prompt.length).toBe(100_000);
    } finally {
      console.warn = orig;
      rmSync(repo, { recursive: true, force: true });
    }
  }, 60_000);

  test("normal swarm manifest unchanged, no warn", async () => {
    const repo = initRepo();
    const warns: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => { warns.push(a.join(" ")); };
    try {
      const manifest = await startSwarm({
        repo, worktreeRoot: join(repo, "ra-swarms", "wt"),
        runAgent: async (wt, task) => { writeFileSync(join(wt, `${task.id}.txt`), task.prompt); return `did ${task.id}`; },
      }, [{ id: "one", prompt: "task one" }]);
      const loaded = loadSwarm(repo, manifest.id);
      expect(loaded.tasks).toEqual([{ id: "one", prompt: "task one" }]);
      expect(loaded.results[0]!.output).toBe("did one");
      expect(loaded.status).toBe("ready");
      expect(warns.filter((w) => w.includes(manifest.id))).toEqual([]);
    } finally {
      console.warn = orig;
      rmSync(repo, { recursive: true, force: true });
    }
  }, 60_000);
});
