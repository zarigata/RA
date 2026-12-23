// W1-m: swarm.ts loadSwarm/listSwarms entry null/hostile bounds +
// manifest shape validation on read. No paid models: temp git repos.
import { afterAll, describe, expect, test } from "bun:test";
import { loadSwarm, listSwarms, startSwarm, SwarmDirTooLargeError, SWARM_DIR_SCAN_MAX } from "../src/swarm.ts";
import { UsageError } from "../src/exit-codes.ts";
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmp = makeTmpTracker();
afterAll(() => tmp.cleanup());
const huge = "x".repeat(5_000_000);

function initRepo(): string {
  const dir = tmp.dir("ra-swarm-load-");
  const g = (a: string[]) => spawnSync("git", a, { cwd: dir, encoding: "utf8" });
  g(["init", "-q", "-b", "main"]);
  g(["config", "user.email", "test@example.com"]);
  g(["config", "user.name", "Test"]);
  writeFileSync(join(dir, "a.txt"), "hello");
  g(["add", "a.txt"]);
  g(["commit", "-q", "-m", "init"]);
  return dir;
}
function writeRaw(repo: string, id: string, body: string): void {
  const dir = join(repo, ".git", "ra-swarms", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "manifest.json"), body);
}
function validManifest(repo: string, id: string, created: number, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id, repo: realpathSync(repo), base: "0".repeat(40), baseRef: "refs/heads/main",
    created, status: "ready", concurrency: 2,
    tasks: [{ id: "t1", prompt: "x" }],
    results: [{ taskId: "t1", branch: `codex/ra-${id}/t1`, status: "ready", ok: true, output: "" }],
    ...extra,
  });
}

describe("swarm load/list entry bounds", () => {
  test("loadSwarm junk cwd refuses by name, never raw TypeError/ENAMETOOLONG", () => {
    const repo = initRepo();
    writeRaw(repo, "swarm-one", validManifest(repo, "swarm-one", 1000));
    for (const cwd of [null, 42, "", "   ", huge, repo + "\x00", repo + "\n"]) {
      expect(() => loadSwarm(cwd as never, "swarm-one")).toThrow(UsageError);
    }
    expect(loadSwarm(repo, "swarm-one").id).toBe("swarm-one"); // valid unchanged
    expect(() => loadSwarm(repo, "../escape")).toThrow("Invalid swarm ID");
    expect(() => loadSwarm(repo, null as never)).toThrow("Invalid swarm ID");
    expect(() => loadSwarm(repo, "swarm-missing")).toThrow("Swarm not found: swarm-missing");
  });

  test("listSwarms junk cwd refuses by name; empty cwd never falls back to process repo", () => {
    const repo = initRepo();
    writeRaw(repo, "swarm-one", validManifest(repo, "swarm-one", 1000));
    for (const cwd of [null, 42, "", "   ", huge, repo + "\x00"]) {
      expect(() => listSwarms(cwd as never)).toThrow(UsageError);
    }
    expect(listSwarms(repo).map((m) => m.id)).toEqual(["swarm-one"]);
  });

  test("null/primitive/array manifest refuses by name; list skips it, valid kept", () => {
    const repo = initRepo();
    writeRaw(repo, "swarm-good", validManifest(repo, "swarm-good", 3000));
    for (const [id, body] of [["swarm-null", "null"], ["swarm-prim", "42"], ["swarm-arr", "[]"], ["swarm-str", '"x"']] as const) {
      writeRaw(repo, id, body);
      expect(() => loadSwarm(repo, id)).toThrow("Invalid swarm manifest");
    }
    expect(listSwarms(repo).map((m) => m.id)).toEqual(["swarm-good"]);
  });

  test("junk-field manifest refuses by name; one junk manifest cannot kill the list", () => {
    const repo = initRepo();
    writeRaw(repo, "swarm-good", validManifest(repo, "swarm-good", 3000));
    const junk: Record<string, unknown>[] = [
      { tasks: "nope" }, { tasks: [] }, { tasks: [null] }, { tasks: [{ id: "t1" }] },
      { results: "nope" }, { results: [] }, { results: [null, 42] },
      { results: [{ taskId: "t1", branch: "b", status: "ready", ok: "yes", output: "" }] },
      { created: "yesterday" }, { created: null }, { status: 42 }, { status: "bogus" },
      { concurrency: "many" }, { concurrency: 0 }, { concurrency: 999 },
      { base: 42 }, { baseRef: null },
    ];
    junk.forEach((extra, i) => {
      const id = `swarm-junk-${i}`;
      writeRaw(repo, id, validManifest(repo, id, 4000 + i, extra));
      expect(() => loadSwarm(repo, id)).toThrow("Invalid swarm manifest");
    });
    // Board readSwarms maps tasks.length / results[].status: junk must
    // be skipped per-manifest, never throw the whole section away.
    expect(listSwarms(repo).map((m) => m.id)).toEqual(["swarm-good"]);
  });

  test("scanMax above the cap is clamped to it; NaN still fails closed", () => {
    const repo = initRepo();
    const store = join(repo, ".git", "ra-swarms");
    for (let i = 0; i <= SWARM_DIR_SCAN_MAX; i++) mkdirSync(join(store, `s${i}`), { recursive: true });
    expect(() => listSwarms(repo, 1e12)).toThrow(SwarmDirTooLargeError);
    expect(() => listSwarms(repo, Number.NaN)).toThrow(SwarmDirTooLargeError);
    expect(() => listSwarms(repo)).toThrow(SwarmDirTooLargeError);
  });

  test("real startSwarm manifest round-trips through load/list unchanged", async () => {
    const repo = initRepo();
    const m = await startSwarm(
      { repo, runAgent: async (wt: string) => { writeFileSync(join(wt, "b.txt"), "x"); return "done"; } },
      [{ id: "one", prompt: "p" }],
    );
    const loaded = loadSwarm(repo, m.id);
    expect(loaded.id).toBe(m.id);
    expect(loaded.status).toBe("ready");
    expect(loaded.tasks).toEqual(m.tasks);
    expect(loaded.results[0].taskId).toBe("one");
    expect(listSwarms(repo).map((x) => x.id)).toEqual([m.id]);
  });
});
