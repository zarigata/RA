// tests/checkpoint-diff-bounds.test.ts — W1-m residual (2026-12-20):
// checkpoint-store + daemon /api/diff whole-file reads audit.
// Verdict: manifest read unbounded on every list/snapshot/restore/
// diff; snapshot/restore buffered whole files in memory (fifo
// target would block on open); checkpointContent + /api/diff
// current side unbounded into a quadratic LCS (dir threw, fifo
// blocked the daemon). Now: manifest stat-capped 16 MiB via
// readJsonFileBounded (oversize = corrupt contract), snapshot/
// restore kernel-copy byte-identical with non-file refusal, diff
// sides 512 KiB + 4M line-product (board-undo precedent), all
// PROVISIONAL caps, refused by name, normal sizes unchanged.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, truncateSync, writeFileSync, readFileSync, closeSync, openSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readTextFileBounded } from "../src/server/bounded-json.ts";
import {
  checkpointContent, checkpointContentBounded, checkpointDiffLineRefusal,
  checkpointStoreDir, clearCheckpoints, listCheckpoints, restoreCheckpoint,
  restoreLatestDetailed, snapshotFile, snapshotFiles,
  CHECKPOINT_DIFF_MAX_BYTES, CHECKPOINT_MANIFEST_MAX_BYTES,
} from "../src/server/checkpoint.ts";
import { startDaemon } from "../src/server/daemon.ts";

function dir(): string {
  return mkdtempSync(join(tmpdir(), "ra-cpb-"));
}

/** Sparse file of `bytes` — refused by stat, never actually read. */
function sparse(path: string, bytes: number): void {
  const fd = openSync(path, "w");
  truncateSync(path, bytes);
  closeSync(fd);
}

describe("readTextFileBounded", () => {
  test("normal / at-cap exact; oversize, dir, missing refuse by name", () => {
    const d = dir();
    try {
      const p = join(d, "a.txt");
      writeFileSync(p, "hello\nworld\n");
      expect(readTextFileBounded(p, 12)).toEqual({ ok: true, text: "hello\nworld\n", bytes: 12 });
      expect(readTextFileBounded(p, 11)).toEqual({ ok: false, reason: "too_large", size: 12 });
      sparse(join(d, "big.txt"), 10 * 1024 * 1024);
      expect(readTextFileBounded(join(d, "big.txt"), 1024)).toMatchObject({ ok: false, reason: "too_large" });
      mkdirSync(join(d, "dir.txt"));
      expect(readTextFileBounded(join(d, "dir.txt"), 1024)).toMatchObject({ ok: false, reason: "unreadable" });
      expect(readTextFileBounded(join(d, "nope.txt"), 1024)).toMatchObject({ ok: false, reason: "missing" });
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});

describe("checkpoint manifest bound", () => {
  test("oversize sparse manifest ignored like corrupt; normal loads", () => {
    const cwd = dir();
    const warnings: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => { warnings.push(a.join(" ")); };
    try {
      writeFileSync(join(cwd, "a.txt"), "one");
      expect(snapshotFile(cwd, "a.txt")).not.toBeNull();
      expect(listCheckpoints(cwd).length).toBe(1);
      sparse(join(checkpointStoreDir(cwd), "manifest.json"), CHECKPOINT_MANIFEST_MAX_BYTES + 1);
      expect(listCheckpoints(cwd)).toEqual([]);
      expect(warnings.join("\n")).toContain("too large to load");
      // Snapshot files left untouched by the refusal.
      expect(existsSync(checkpointStoreDir(cwd))).toBe(true);
    } finally {
      console.warn = orig;
      clearCheckpoints(cwd);
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("directory manifest refused, never throws", () => {
    const cwd = dir();
    try {
      mkdirSync(join(checkpointStoreDir(cwd), "manifest.json"), { recursive: true });
      expect(listCheckpoints(cwd)).toEqual([]);
    } finally { clearCheckpoints(cwd); rmSync(cwd, { recursive: true, force: true }); }
  });
});

describe("snapshot/restore copy path", () => {
  test("multi-MiB binary round-trips byte-identical", () => {
    const cwd = dir();
    try {
      const buf = Buffer.alloc(3 * 1024 * 1024);
      for (let i = 0; i < buf.length; i++) buf[i] = (i * 31 + 7) % 256;
      writeFileSync(join(cwd, "bin.dat"), buf);
      snapshotFiles(cwd, ["bin.dat"], "t");
      writeFileSync(join(cwd, "bin.dat"), "clobbered");
      const cp = listCheckpoints(cwd)[0]!;
      const r = restoreCheckpoint(cwd, cp.id);
      expect(r?.restored).toContain("bin.dat");
      expect(readFileSync(join(cwd, "bin.dat")).equals(buf)).toBe(true);
    } finally { clearCheckpoints(cwd); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("fifo target never opened: snapshotFile null, snapshotFiles skips", () => {
    const cwd = dir();
    try {
      const mk = spawnSync("mkfifo", [join(cwd, "pipe.txt")]);
      if (mk.status !== 0) return; // platform without mkfifo: nothing to pin
      expect(snapshotFile(cwd, "pipe.txt")).toBeNull();
      const cp = snapshotFiles(cwd, ["pipe.txt"], "t");
      expect(cp.files).toEqual([]);
      expect(cp.absent).toEqual([]);
    } finally { clearCheckpoints(cwd); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("non-file saved copy refused by name on restore, target untouched", () => {
    const cwd = dir();
    try {
      writeFileSync(join(cwd, "a.txt"), "original");
      snapshotFile(cwd, "a.txt");
      const cp = listCheckpoints(cwd)[0]!;
      const store = join(checkpointStoreDir(cwd), cp.id, "a.txt");
      rmSync(store);
      mkdirSync(store);
      writeFileSync(join(cwd, "a.txt"), "current");
      const r = restoreLatestDetailed(cwd);
      expect(r.restored).toEqual([]);
      expect(r.refused[0]?.file).toBe("a.txt");
      expect(r.refused[0]?.reason).toContain("not a plain file");
      expect(readFileSync(join(cwd, "a.txt"), "utf-8")).toBe("current");
    } finally { clearCheckpoints(cwd); rmSync(cwd, { recursive: true, force: true }); }
  });
});

describe("checkpointContentBounded + line refusal", () => {
  test("normal exact; oversize snapshot too_large; missing no_checkpoint", () => {
    const cwd = dir();
    try {
      writeFileSync(join(cwd, "a.txt"), "one\ntwo\n");
      snapshotFile(cwd, "a.txt");
      expect(checkpointContentBounded(cwd, "a.txt")).toEqual({ ok: true, text: "one\ntwo\n" });
      expect(checkpointContent(cwd, "a.txt")).toBe("one\ntwo\n");
      expect(checkpointContentBounded(cwd, "nope.txt")).toMatchObject({ ok: false, reason: "no_checkpoint" });
      const cp = listCheckpoints(cwd)[0]!;
      sparse(join(checkpointStoreDir(cwd), cp.id, "a.txt"), CHECKPOINT_DIFF_MAX_BYTES + 1);
      expect(checkpointContentBounded(cwd, "a.txt")).toMatchObject({ ok: false, reason: "too_large" });
      expect(checkpointContent(cwd, "a.txt")).toBeNull();
    } finally { clearCheckpoints(cwd); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("line-product cap refuses quadratic diffs, normal passes", () => {
    expect(checkpointDiffLineRefusal("a\nb", "a\nc")).toBeNull();
    const many = "x\n".repeat(3000); // 3001 lines; 3001^2 > 4M
    expect(checkpointDiffLineRefusal(many, many)).toContain("too many lines");
  });
});

const PORT = 4421;
let server: ReturnType<typeof startDaemon> | null = null;
beforeAll(() => { server = startDaemon({ port: PORT }); });
afterAll(() => { server?.stop(true); });

describe("GET /api/diff bounds", () => {
  test("normal diff 200; oversize current 413; dir current 400; deleted 200", async () => {
    const cwd = dir();
    try {
      writeFileSync(join(cwd, "a.txt"), "one\ntwo\n");
      snapshotFile(cwd, "a.txt");
      const url = `http://127.0.0.1:${PORT}/api/diff?file=a.txt&cwd=${encodeURIComponent(cwd)}`;
      writeFileSync(join(cwd, "a.txt"), "one\nTWO\n");
      const ok = await fetch(url);
      expect(ok.status).toBe(200);
      const body = await ok.json();
      expect(body.diff.map((l: { type: string; text: string }) => `${l.type}:${l.text}`)).toContain("add:TWO");

      sparse(join(cwd, "a.txt"), CHECKPOINT_DIFF_MAX_BYTES + 1);
      const big = await fetch(url);
      expect(big.status).toBe(413);
      expect((await big.json()).error).toContain("too large to diff");

      rmSync(join(cwd, "a.txt"));
      mkdirSync(join(cwd, "a.txt"));
      const dirRes = await fetch(url);
      expect(dirRes.status).toBe(400);

      rmSync(join(cwd, "a.txt"), { recursive: true });
      const gone = await fetch(url);
      expect(gone.status).toBe(200); // deleted current diffs vs "" as before
    } finally { clearCheckpoints(cwd); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("oversize checkpoint copy 413 by name", async () => {
    const cwd = dir();
    try {
      writeFileSync(join(cwd, "b.txt"), "x\n");
      snapshotFile(cwd, "b.txt");
      const cp = listCheckpoints(cwd)[0]!;
      sparse(join(checkpointStoreDir(cwd), cp.id, "b.txt"), CHECKPOINT_DIFF_MAX_BYTES + 1);
      const res = await fetch(`http://127.0.0.1:${PORT}/api/diff?file=b.txt&cwd=${encodeURIComponent(cwd)}`);
      expect(res.status).toBe(413);
      expect((await res.json()).error).toContain("checkpoint copy too large");
    } finally { clearCheckpoints(cwd); rmSync(cwd, { recursive: true, force: true }); }
  });
});
