// W1-m residual (2026-12-20): bench/harvest read bounds. Fixture
// pinning (protocol.pinTask) and mergeability snapshots hashed
// files whole unbounded — a huge fixture file or agent-written
// candidate file OOM'd the pinner/grader; both walks had no
// entry/depth cap. Harvest scan/n were unclamped (NaN/Infinity
// reached git), its prune walk uncapped, generated task.md read
// back whole. Bench JSON/meta/task.md reads were already bounded
// (audited, unchanged). Now streaming hash (digest byte-identical),
// named cap refusals, clamped counts.
import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARVEST_MAX_N, HARVEST_MAX_SCAN, harvestCandidates, harvestTasks } from "../src/bench/harvest.ts";
import { SNAPSHOT_MAX_DEPTH, snapshotTree } from "../src/bench/mergeability.ts";
import { PIN_MAX_DEPTH, pinTask } from "../src/bench/protocol.ts";
import type { BenchTask } from "../src/bench/tasks.ts";
import { streamFileIntoHash } from "../src/server/bounded-json.ts";

function fixture(fn: (cwd: string) => void | Promise<void>) {
  return (async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-bench-bounds-"));
    try { await fn(cwd); } finally { rmSync(cwd, { recursive: true, force: true }); }
  })();
}
const sparse = (path: string, size: number, head = "") => {
  writeFileSync(path, head); const fd = openSync(path, "r+"); truncateSync(fd, size); closeSync(fd);
};
const zerosSha = (size: number) => {
  const h = createHash("sha256"); const z = Buffer.alloc(1024 * 1024);
  for (let left = size; left > 0; left -= z.byteLength) h.update(z.subarray(0, Math.min(left, z.byteLength)));
  return h.digest("hex");
};
const taskAt = (dir: string): BenchTask => ({
  meta: { id: "t-bounds", suite: "tb", title: "bounds", difficulty: "easy", timeoutMs: 1000, expectedFiles: ["a.txt"] },
  dir, instruction: "do it",
});

describe("bench/harvest read bounds", () => {
  test("streamFileIntoHash: digest identical, retain cap drops, fifo refused", () => fixture((cwd) => {
    writeFileSync(join(cwd, "a.txt"), "hello\n");
    const h1 = createHash("sha256");
    const r1 = streamFileIntoHash(h1, join(cwd, "a.txt"), 1024);
    expect(h1.digest("hex")).toBe(createHash("sha256").update("hello\n").digest("hex"));
    expect(r1.bytes).toBe(6);
    expect(r1.retained?.toString()).toBe("hello\n");
    sparse(join(cwd, "big.bin"), 20 * 1024 * 1024);
    const h2 = createHash("sha256");
    const r2 = streamFileIntoHash(h2, join(cwd, "big.bin"), 1024);
    expect(h2.digest("hex")).toBe(zerosSha(20 * 1024 * 1024));
    expect(r2.retained).toBeNull();
    expect(spawnSync("mkfifo", [join(cwd, "pipe")]).status).toBe(0);
    expect(() => streamFileIntoHash(createHash("sha256"), join(cwd, "pipe"))).toThrow(/not a regular file/);
    expect(() => streamFileIntoHash(createHash("sha256"), cwd)).toThrow(/not a regular file/);
  }));

  test("pinTask: huge fixture streams, digest matches old whole-read algorithm; depth refuses by name", () => fixture((cwd) => {
    mkdirSync(join(cwd, "fixture"), { recursive: true });
    sparse(join(cwd, "fixture", "big.bin"), 20 * 1024 * 1024);
    writeFileSync(join(cwd, "fixture", "a.txt"), "hello\n");
    const pin = pinTask(taskAt(cwd));
    // Old algorithm: sorted entries, `file <rel> <mode> ` + raw bytes + \n.
    const h = createHash("sha256");
    h.update("file a.txt - "); h.update("hello\n"); h.update("\n");
    h.update("file big.bin - ");
    const z = Buffer.alloc(1024 * 1024);
    for (let i = 0; i < 20; i++) h.update(z);
    h.update("\n");
    expect(pin.fixtureSha).toBe(h.digest("hex"));
    // Depth breach: named ProtocolError, never a truncated pin.
    let deep = join(cwd, "fixture");
    for (let i = 0; i < PIN_MAX_DEPTH + 2; i++) deep = join(deep, "d");
    mkdirSync(deep, { recursive: true });
    expect(() => pinTask(taskAt(cwd))).toThrow(/depth exceeds/);
  }));

  test("snapshotTree: huge candidate streams (text null), small/empty/binary text semantics kept, depth refuses", () => fixture((cwd) => {
    sparse(join(cwd, "big.bin"), 5 * 1024 * 1024);
    writeFileSync(join(cwd, "small.txt"), "hi\n");
    writeFileSync(join(cwd, "empty.txt"), "");
    writeFileSync(join(cwd, "bin.dat"), Buffer.from([1, 0, 2]));
    const snap = snapshotTree(cwd);
    expect(snap.get("big.bin")?.digest).toBe(zerosSha(5 * 1024 * 1024));
    expect(snap.get("big.bin")?.text).toBeNull();
    expect(snap.get("small.txt")?.text).toBe("hi\n");
    expect(snap.get("empty.txt")?.text).toBe("");
    expect(snap.get("bin.dat")?.text).toBeNull();
    let deep = cwd;
    for (let i = 0; i < SNAPSHOT_MAX_DEPTH + 2; i++) deep = join(deep, "d");
    mkdirSync(deep, { recursive: true });
    expect(() => snapshotTree(cwd)).toThrow(/depth exceeds/);
  }));

  test("harvest counts clamped: NaN/Infinity/negative scan and n never reach git unbounded", () => fixture(async (cwd) => {
    const repo = join(cwd, "repo"); mkdirSync(repo);
    const git = (args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
    git(["init", "-q"]); git(["config", "user.email", "t@t.local"]); git(["config", "user.name", "T"]);
    writeFileSync(join(repo, "a.ts"), "export const a = 1;\n");
    git(["add", "."]); git(["commit", "-qm", "init"]);
    writeFileSync(join(repo, "a.ts"), "export const a = 1;\nexport const b = 2;\n");
    writeFileSync(join(repo, "a.test.ts"), "import { test, expect } from \"bun:test\";\ntest(\"b\", () => expect(2).toBe(2));\n");
    git(["add", "."]); git(["commit", "-qm", "feat b"]);
    expect(harvestCandidates(repo, 0)).toEqual([]);
    expect(harvestCandidates(repo, -5)).toEqual([]);
    expect(harvestCandidates(repo, Number.NaN).length).toBe(1); // falls back to 200
    expect(harvestCandidates(repo, Number.POSITIVE_INFINITY).length).toBe(1); // clamped to max
    expect(HARVEST_MAX_SCAN).toBeGreaterThan(0);
    expect(HARVEST_MAX_N).toBeGreaterThan(0);
    // n=0 keeps nothing; NaN n falls back to the default path safely.
    const root0 = join(cwd, "tasks0"); mkdirSync(root0);
    const r0 = await harvestTasks(repo, { n: 0, tasksRoot: root0 });
    expect(r0.kept).toEqual([]);
    const rootNaN = join(cwd, "tasksNaN"); mkdirSync(rootNaN);
    const rNaN = await harvestTasks(repo, { n: Number.NaN, tasksRoot: rootNaN });
    expect(rNaN.kept.length + rNaN.dropped.length).toBeGreaterThan(0);
  }));
});
