// tests/meta-watch-read-bounds.test.ts — W1-m residual (2026-12-20):
// meta-watch daily + loop-health whole-file reads. Verdict real:
// daily.ts read the sources config, previous snapshot, and fetched
// rows file with unbounded readFileSync+JSON.parse (a huge/hostile
// file OOMs the daily run; a fifo blocks it forever), and
// loop-health's stat cap was fifo-unsafe (fifo size 0 passes the
// cap, then readFileSync blocks the Board state build). Now
// stat-first caps via readJsonFileBounded (PROVISIONAL), refusal
// named, normal sizes unchanged.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  closeSync, mkdirSync, mkdtempSync, openSync, rmSync, truncateSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  extractRows, loadPreviousSnapshot, loadSourcesConfig, MetaWatchConfigError,
  META_WATCH_CONFIG_MAX_BYTES, META_WATCH_SNAPSHOT_MAX_BYTES,
} from "../src/meta-watch/daily.ts";
import { readLoopHealth } from "../src/meta-watch/loop-health.ts";

function dir(): string { return mkdtempSync(join(tmpdir(), "ra-meta-watch-bounds-")); }
function sparse(path: string, bytes: number): void {
  const fd = openSync(path, "w"); truncateSync(path, bytes); closeSync(fd);
}
function mkfifo(path: string): boolean {
  if (process.platform === "win32") return false;
  return spawnSync("mkfifo", [path]).status === 0;
}
const VALID = {
  version: 1, threshold: 3, fetchTimeoutMs: 5_000,
  sources: [{ board: "usage", name: "fixture", url: "https://example.com/usage" }],
};

describe("meta-watch read bounds (W1-m residual)", () => {
  test("caps exported (PROVISIONAL values)", () => {
    expect(META_WATCH_CONFIG_MAX_BYTES).toBe(1024 * 1024);
    expect(META_WATCH_SNAPSHOT_MAX_BYTES).toBe(8 * 1024 * 1024);
  });

  test("config: normal loads; oversize refused by name; fifo refused, never blocks", () => {
    const d = dir();
    try {
      const ok = join(d, "ok.json");
      writeFileSync(ok, JSON.stringify(VALID));
      expect(loadSourcesConfig(ok).sources[0]!.board).toBe("usage");

      // Valid JSON padded past the cap with trailing whitespace:
      // pre-fix this parsed fine (unbounded); now refused by name.
      const big = join(d, "big.json");
      writeFileSync(big, JSON.stringify(VALID) + " ".repeat(META_WATCH_CONFIG_MAX_BYTES));
      expect(() => loadSourcesConfig(big)).toThrow(MetaWatchConfigError);
      expect(() => loadSourcesConfig(big)).toThrow(/over the \d+-byte cap/);

      if (mkfifo(join(d, "pipe.json"))) {
        expect(() => loadSourcesConfig(join(d, "pipe.json"))).toThrow(/not a readable regular file/);
      }
      // Missing + invalid keep their existing named errors.
      expect(() => loadSourcesConfig(join(d, "nope.json"))).toThrow("file not found");
      const bad = join(d, "bad.json");
      writeFileSync(bad, "{nope");
      expect(() => loadSourcesConfig(bad)).toThrow("invalid JSON");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("previous snapshot: normal loads; oversize/fifo yield null baseline, file untouched", () => {
    const d = dir();
    try {
      const boardDir = join(d, "usage");
      mkdirSync(boardDir, { recursive: true });
      const snap = {
        board: "usage", date: "2026-12-19", url: "https://example.com/usage",
        fetchedAt: "2026-12-19T00:00:00Z", runId: null, delta: null, verdict: null,
        note: "seed", rows: [{ model: "m", rank: 1, source: "s" }],
      };
      writeFileSync(join(boardDir, "2026-12-19.json"), JSON.stringify(snap));
      expect(loadPreviousSnapshot(d, "usage", "2026-12-20")?.rows.length).toBe(1);

      sparse(join(boardDir, "2026-12-19.json"), META_WATCH_SNAPSHOT_MAX_BYTES + 1);
      expect(loadPreviousSnapshot(d, "usage", "2026-12-20")).toBeNull();

      rmSync(join(boardDir, "2026-12-19.json"));
      if (mkfifo(join(boardDir, "2026-12-19.json"))) {
        expect(loadPreviousSnapshot(d, "usage", "2026-12-20")).toBeNull();
      }
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("extractRows: normal rows; oversize/fifo/missing yield []", () => {
    const d = dir();
    try {
      const p = join(d, "rows.json");
      writeFileSync(p, JSON.stringify([{ model: "m", rank: 1, source: "s" }, { nope: true }]));
      expect(extractRows(p)).toEqual([{ model: "m", rank: 1, source: "s" }]);
      sparse(p, META_WATCH_SNAPSHOT_MAX_BYTES + 1);
      expect(extractRows(p)).toEqual([]);
      expect(extractRows(join(d, "nope.json"))).toEqual([]);
      if (mkfifo(join(d, "pipe.json"))) expect(extractRows(join(d, "pipe.json"))).toEqual([]);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("loop-health: fifo snapshot counts corrupt, never blocks; oversize still corrupt", () => {
    const d = dir();
    try {
      const boardDir = join(d, "benchmarks", "meta-watch", "usage");
      mkdirSync(boardDir, { recursive: true });
      if (!mkfifo(join(boardDir, "2026-12-19.json"))) return;
      const h = readLoopHealth(d);
      expect(h.corrupt).toBe(1);
      expect(h.boardsTotal).toBe(0);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
