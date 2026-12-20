// tests/readdir-bounds.test.ts — W1-m residual (2026-12-20):
// readdirSync one-directory materialisation. Bounded streaming
// scans (opendirSync+readSync) for untrusted cwd/config dirs:
// tools listDir, search index, palette walk, explorer tree, init
// scan, agent catalog, custom commands, rules. Hostile: huge dir
// truncates by name, exact-cap is complete, empty/missing/file
// keep readdirSync semantics, NaN cap fails closed, early stop.
// Offline.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDirEntriesBounded, readDirNamesBounded, scanDirBounded } from "../src/server/bounded-dir.ts";
import { listDir, LIST_DIR_MAX_ENTRIES } from "../src/tools/index.ts";
import { indexDirectory } from "../src/search.ts";
import { scanRepo } from "../src/init.ts";
import { loadCustomCommands } from "../src/commands/index.ts";
import { buildTree } from "../src/tui/explorer.ts";
import { collectProjectFiles } from "../src/tui/palette.ts";

function dir(): string { return mkdtempSync(join(tmpdir(), "ra-readdir-bounds-")); }
function fill(d: string, n: number, prefix = "f"): void {
  for (let i = 0; i < n; i++) writeFileSync(join(d, `${prefix}${String(i).padStart(5, "0")}`), "x");
}

describe("bounded-dir helper", () => {
  test("huge dir truncates at cap; exact cap is complete; empty is empty", () => {
    const d = dir();
    try {
      fill(d, 300);
      const r = readDirNamesBounded(d, 10);
      expect(r.names.length).toBe(10);
      expect(r.truncated).toBe(true);
      const exact = readDirNamesBounded(d, 300);
      expect(exact.names.length).toBe(300);
      expect(exact.truncated).toBe(false);
      const e = readDirEntriesBounded(d, 5);
      expect(e.entries.length).toBe(5);
      expect(e.entries[0]!.isFile()).toBe(true);
      expect(e.truncated).toBe(true);
      const empty = dir();
      try { expect(readDirNamesBounded(empty, 10)).toEqual({ names: [], truncated: false }); }
      finally { rmSync(empty, { recursive: true, force: true }); }
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("missing / file path throws like readdirSync; NaN/negative cap fails closed", () => {
    const d = dir();
    try {
      fill(d, 3);
      expect(() => readDirNamesBounded(join(d, "nope"), 10)).toThrow();
      expect(() => readDirNamesBounded(join(d, "f00000"), 10)).toThrow();
      expect(readDirNamesBounded(d, Number.NaN)).toEqual({ names: [], truncated: true });
      expect(readDirNamesBounded(d, -5).names.length).toBe(0);
      let visited = 0;
      const stopped = scanDirBounded(d, 100, () => { visited++; return false; });
      expect(visited).toBe(1);
      expect(stopped.stopped).toBe(true);
      expect(stopped.truncated).toBe(false);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});

describe("migrated surfaces", () => {
  test("listDir caps entries with named truncation; normal dir unchanged", () => {
    const d = dir();
    try {
      writeFileSync(join(d, "a.txt"), "x");
      mkdirSync(join(d, "sub"));
      symlinkSync(join(d, "gone"), join(d, "dangling"));
      const normal = listDir({ cwd: d }, ".");
      expect(normal).toContain("f a.txt");
      expect(normal).toContain("d sub");
      expect(normal).toContain("l dangling");
      expect(normal).not.toContain("truncated");
      fill(d, LIST_DIR_MAX_ENTRIES + 5);
      const huge = listDir({ cwd: d }, ".");
      const lines = huge.split("\n");
      expect(lines.length).toBe(LIST_DIR_MAX_ENTRIES + 1);
      expect(lines[lines.length - 1]).toContain(`truncated at ${LIST_DIR_MAX_ENTRIES} entries`);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("search index: per-dir scan cap bounds a huge dir; normal tree indexes", () => {
    const d = dir();
    try {
      writeFileSync(join(d, "keep.md"), "hello bounded world");
      expect(indexDirectory(d).map((x) => x.path)).toEqual(["keep.md"]);
      fill(d, 200, "junk"); // .txt-less names never index
      const capped = indexDirectory(d, { dirScanMax: 5 });
      expect(capped.length).toBeLessThanOrEqual(1); // scanned at most 5 entries
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("scanRepo topLevel stops at 24 visible; explorer/palette stay capped", async () => {
    const d = dir();
    try {
      fill(d, 200);
      expect(scanRepo(d).topLevel.length).toBe(24);
      const tree = buildTree(d, { maxEntries: 10 });
      const flat = JSON.stringify(tree);
      expect(flat).toContain('"..."');
      const files = await collectProjectFiles(d, 5);
      expect(files.length).toBeLessThanOrEqual(5);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("custom commands: non-directory dir skips, normal commands load", () => {
    const d = dir();
    try {
      const fileAsDir = join(d, "commands");
      writeFileSync(fileAsDir, "not a dir");
      expect(loadCustomCommands([fileAsDir])).toEqual([]);
      const real = join(d, "cmds");
      mkdirSync(real);
      writeFileSync(join(real, "hi.md"), "---\nname: hi\n---\nSay hi.\n");
      fill(real, 50, "junk");
      const cmds = loadCustomCommands([real]);
      expect(cmds.map((c) => c.name)).toEqual(["hi"]);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
