// W1-m: swarm.ts startSwarm/runSwarm/validateTasks entry
// null/hostile bounds. No paid models: runAgent is a local stub
// writing one file in a temp git repo.
import { afterAll, describe, expect, test } from "bun:test";
import {
  startSwarm, runSwarm, validateTasks,
  SWARM_OUTPUT_MAX_CHARS, SWARM_ERROR_MAX_CHARS,
} from "../src/swarm.ts";
import { UsageError } from "../src/exit-codes.ts";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmp = makeTmpTracker();
afterAll(() => tmp.cleanup());
const tasks = [{ id: "one", prompt: "p" }];
const junk = [null, 42, "x", [], true] as never[];

function initRepo(): string {
  const dir = tmp.dir("ra-swarm-entry-");
  const g = (a: string[]) => spawnSync("git", a, { cwd: dir });
  g(["init", "-q", "-b", "main"]);
  g(["config", "user.email", "test@example.com"]);
  g(["config", "user.name", "Test"]);
  writeFileSync(join(dir, "a.txt"), "hello");
  g(["add", "a.txt"]);
  g(["commit", "-q", "-m", "init"]);
  return dir;
}
const writeOne = async (wt: string) => { writeFileSync(join(wt, "b.txt"), "x"); return "done"; };

describe("swarm entry bounds", () => {
  test("junk options/repo/base/root/concurrency/runAgent refuse by name before git", async () => {
    for (const j of junk) await expect(startSwarm(j, tasks)).rejects.toThrow(UsageError);
    const base: any = { repo: "/nonexistent", runAgent: writeOne };
    for (const patch of [
      { repo: 42 }, { repo: "" }, { repo: "/".repeat(5_000_000) },
      { baseBranch: 42 }, { baseBranch: "-evil" }, { baseBranch: "b".repeat(5_000_000) },
      { worktreeRoot: 42 }, { worktreeRoot: "/".repeat(5_000_000) },
      { concurrency: "2" }, { concurrency: 0 }, { concurrency: 17 }, { concurrency: NaN },
      { runAgent: "nope" }, { runAgent: undefined },
    ]) {
      await expect(startSwarm({ ...base, ...patch }, tasks)).rejects.toThrow(UsageError);
    }
    const getter: any = { runAgent: writeOne, get repo() { throw new Error("boom"); } };
    await expect(startSwarm(getter, tasks)).rejects.toThrow(/unreadable/);
    await expect(runSwarm({ ...base, mergeBranch: "yes" }, tasks as never)).rejects.toThrow(/mergeBranch/);
  });

  test("junk runAgent refuses with zero side effects in a real repo", async () => {
    const repo = initRepo();
    await expect(startSwarm({ repo, runAgent: "nope" } as never, tasks)).rejects.toThrow(/runAgent/);
    expect(existsSync(join(repo, ".git", "ra-swarms"))).toBe(false);
  });

  test("validateTasks: huge model/files, getter entries refuse; valid copy unaliased", () => {
    expect(() => validateTasks([{ id: "a", prompt: "p", model: "m".repeat(5_000_000) }])).toThrow(UsageError);
    expect(() => validateTasks([{ id: "a", prompt: "p", files: Array.from({ length: 200_000 }, (_, i) => `f${i}`) }])).toThrow(UsageError);
    expect(() => validateTasks([{ id: "a", prompt: "p", files: ["f".repeat(5_000_000)] }])).toThrow(UsageError);
    expect(() => validateTasks([{ get id() { throw new Error("boom"); }, prompt: "p" }])).toThrow(/unreadable/);
    expect(() => validateTasks(["x"])).toThrow(UsageError);
    const files = ["src/a.ts"];
    const out = validateTasks([{ id: "a", prompt: "p", model: "m", files }]);
    expect(out).toEqual([{ id: "a", prompt: "p", model: "m", files: ["src/a.ts"] }]);
    files.push("src/b.ts");
    expect(out[0].files).toEqual(["src/a.ts"]); // copied, not aliased
  });

  test("throwing/junk onProgress never kills the run; valid run unchanged", async () => {
    const repo = initRepo();
    const m = await startSwarm({ repo, onProgress: () => { throw new Error("boom"); }, runAgent: writeOne } as never, tasks);
    expect(m.status).toBe("ready");
    expect(m.results[0].output).toBe("done");
    const repo2 = initRepo();
    const seen: string[] = [];
    const m2 = await startSwarm({ repo: repo2, onProgress: (s: string) => seen.push(s), runAgent: writeOne }, tasks);
    expect(m2.status).toBe("ready");
    expect(seen.length).toBe(2);
    expect(seen[1]).toContain("ready");
  });

  test("huge output/model/error capped with named marker; junk answer fails named", async () => {
    const repo = initRepo();
    const m = await startSwarm({ repo, runAgent: async (wt: string) => {
      writeFileSync(join(wt, "b.txt"), "x");
      return { output: "o".repeat(5_000_000), model: "m".repeat(5_000_000) };
    } } as never, tasks);
    expect(m.status).toBe("ready");
    expect(m.results[0].output.length).toBeLessThan(SWARM_OUTPUT_MAX_CHARS + 100);
    expect(m.results[0].output).toContain("truncated in swarm run");
    expect(m.results[0].model!.length).toBeLessThan(600);
    const repo2 = initRepo();
    const m2 = await startSwarm({ repo: repo2, runAgent: async () => { throw new Error("e".repeat(5_000_000)); } }, tasks);
    expect(m2.results[0].error!.length).toBeLessThan(SWARM_ERROR_MAX_CHARS + 100);
    const repo3 = initRepo();
    const m3 = await startSwarm({ repo: repo3, runAgent: async () => null } as never, tasks);
    expect(m3.status).toBe("failed");
    expect(m3.results[0].error).toContain("invalid result");
  });

  test("runSwarm mergeBranch valid path unchanged", async () => {
    const repo = initRepo();
    const branches: string[] = [];
    const results = await runSwarm({ repo, mergeBranch: (b) => { branches.push(b); return true; }, runAgent: writeOne }, tasks);
    expect(results[0].ok).toBe(true);
    expect(branches).toEqual([results[0].branch]);
  });
});
