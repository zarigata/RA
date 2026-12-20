// tests/readdir-refusal.test.ts — W1-m residual (2026-12-20):
// completeness-critical readdirSync sites (plugin digest, bench
// pin/snapshot/copy/loadSuite) already refused on total caps, but
// one huge directory materialised whole before any cap fired.
// Now streaming scans refuse by name over cap — never a subset
// digest/pin/snapshot/copy. Normal dirs identical. Offline.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDirEntriesOrRefuse, readDirNamesOrRefuse } from "../src/server/bounded-dir.ts";
import { treeDigest, PluginDigestError } from "../src/plugins/digest.ts";
import { copyTree, treeBytes, loadSuite, TREE_WALK_MAX_ENTRIES, BenchTaskError } from "../src/bench/tasks.ts";
import { snapshotTree } from "../src/bench/mergeability.ts";

function dir(): string { return mkdtempSync(join(tmpdir(), "ra-readdir-refusal-")); }
function fill(d: string, n: number): void {
  for (let i = 0; i < n; i++) writeFileSync(join(d, `f${String(i).padStart(5, "0")}`), "x");
}

describe("refuse-over-cap helper", () => {
  test("oversize refuses by name; exact cap complete; empty ok; NaN fails closed; missing throws", () => {
    const d = dir();
    try {
      fill(d, 10);
      expect(() => readDirNamesOrRefuse(d, 9, () => new Error("too many entries here"))).toThrow("too many entries here");
      expect(readDirNamesOrRefuse(d, 10, () => new Error("no")).sort()).toHaveLength(10);
      expect(readDirEntriesOrRefuse(d, 10, () => new Error("no"))).toHaveLength(10);
      expect(() => readDirNamesOrRefuse(d, Number.NaN, () => new Error("nan refused"))).toThrow("nan refused");
      expect(() => readDirNamesOrRefuse(join(d, "nope"), 10, () => new Error("no"))).toThrow();
      const e = dir();
      try { expect(readDirNamesOrRefuse(e, 0, () => new Error("no"))).toEqual([]); }
      finally { rmSync(e, { recursive: true, force: true }); }
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});

describe("plugin treeDigest refusal", () => {
  test("one oversize directory refuses PluginDigestError; normal digest unchanged; NaN cap fails closed", () => {
    const d = dir();
    try {
      fill(d, 4);
      expect(() => treeDigest(d, { maxDirEntries: 3 })).toThrow(PluginDigestError);
      expect(() => treeDigest(d, { maxDirEntries: 3 })).toThrow(/directory exceeds 3 entries/);
      const ok = treeDigest(d, { maxDirEntries: 4 });
      expect(ok.files).toBe(4);
      expect(treeDigest(d).digest).toBe(ok.digest);
      expect(() => treeDigest(d, { maxFiles: Number.NaN })).toThrow(PluginDigestError);
      expect(() => treeDigest(join(d, "missing"))).toThrow(/does not exist/);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});

describe("bench copyTree/treeBytes/loadSuite refusal", () => {
  test("remaining-budget breach refuses before copying anything; normal copy identical", () => {
    const src = dir(); const dst = join(dir(), "out");
    try {
      fill(src, 2);
      const budget = { entries: TREE_WALK_MAX_ENTRIES - 1, bytes: 0 };
      expect(() => copyTree(src, dst, budget)).toThrow(BenchTaskError);
      expect(existsSync(join(dst, "f00000"))).toBe(false); // no partial copy
      expect(() => treeBytes(src, { entries: TREE_WALK_MAX_ENTRIES - 1, bytes: 0 })).toThrow(/treeBytes: tree entries exceed/);
      copyTree(src, dst);
      expect(readFileSync(join(dst, "f00001"), "utf-8")).toBe("x");
      expect(treeBytes(src)).toBe(2);
    } finally { rmSync(src, { recursive: true, force: true }); rmSync(join(dst, ".."), { recursive: true, force: true }); }
  });

  test("oversize suite dir refuses by name; empty/missing suite semantics preserved", () => {
    const root = dir();
    try {
      mkdirSync(join(root, "tb"));
      expect(() => loadSuite("tb", root)).toThrow(/has no tasks/);
      expect(() => loadSuite("ownwork", root)).toThrow(/not found/);
      for (let i = 0; i < 4097; i++) mkdirSync(join(root, "tb", `t${i}`));
      expect(() => loadSuite("tb", root)).toThrow(/exceeds 4096 entries — refused/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("snapshotTree normal tree identical; missing dir throws", () => {
    const d = dir();
    try {
      writeFileSync(join(d, "a.txt"), "hello");
      const snap = snapshotTree(d);
      expect([...snap.keys()]).toEqual(["a.txt"]);
      expect(() => snapshotTree(join(d, "nope"))).toThrow();
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
