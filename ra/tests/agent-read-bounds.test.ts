// tests/agent-read-bounds.test.ts — W1-m residual (2026-12-20):
// agent file-read tool + repomap/search whole-file reads audit.
// Verdict: READ/OUTLINE/LSP loaded whole files unbounded before
// slicing (fifo blocked, huge file OOM'd); @mention text inlined
// unbounded into the prompt; REPOMAP read 250 sources unbounded;
// search index read every match unbounded, followed symlinked
// dirs (loop = infinite recursion), one bad entry crashed it.
// Now stat-first caps (PROVISIONAL), refused/skipped by name,
// normal sizes unchanged.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync, mkdirSync, rmSync, truncateSync, writeFileSync,
  closeSync, openSync, symlinkSync, existsSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  toolRead, toolOutline, toolLspNav, expandMentionsWithImages,
  AGENT_FILE_READ_MAX_BYTES, MENTION_TEXT_MAX_BYTES,
} from "../src/tools/index.ts";
import { collectRepoEntries, REPOMAP_FILE_MAX_BYTES } from "../src/repomap.ts";
import { indexDirectory, SEARCH_INDEX_FILE_MAX_BYTES } from "../src/search.ts";

function dir(): string {
  return mkdtempSync(join(tmpdir(), "ra-arb-"));
}
function sparse(path: string, bytes: number): void {
  const fd = openSync(path, "w");
  truncateSync(path, bytes);
  closeSync(fd);
}
function mkfifo(path: string): boolean {
  if (process.platform === "win32") return false;
  return spawnSync("mkfifo", [path]).status === 0;
}

describe("agent READ/OUTLINE/LSP bounds", () => {
  test("normal file unchanged; offset/limit clamped hostile values", () => {
    const d = dir();
    try {
      writeFileSync(join(d, "a.txt"), "one\ntwo\nthree\n");
      expect(toolRead({ cwd: d }, "a.txt")).toBe("1|one\n2|two\n3|three\n4|");
      expect(toolRead({ cwd: d }, "a.txt", 2, 1)).toBe("2|two");
      expect(toolRead({ cwd: d }, "a.txt", Number.NaN, Number.NaN)).toContain("1|one");
      expect(toolRead({ cwd: d }, "a.txt", -5, 0)).toBe("1|one");
      writeFileSync(join(d, "b.ts"), "export function foo() {}\n");
      expect(toolOutline({ cwd: d }, "b.ts")).toContain("foo");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("oversize sparse refused by name on READ/OUTLINE/LSP, never read", async () => {
    const d = dir();
    try {
      sparse(join(d, "big.ts"), AGENT_FILE_READ_MAX_BYTES + 1);
      const read = toolRead({ cwd: d }, "big.ts");
      expect(read).toContain("too large to read whole");
      expect(read).toContain(String(AGENT_FILE_READ_MAX_BYTES));
      expect(read).toContain("GREP");
      expect(toolOutline({ cwd: d }, "big.ts")).toContain("too large to read whole");
      expect(await toolLspNav({ cwd: d }, "definition", "big.ts", "foo"))
        .toContain("too large to read whole");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("fifo refused by name, never opened (would block)", async () => {
    const d = dir();
    try {
      if (!mkfifo(join(d, "pipe.ts"))) return;
      expect(toolRead({ cwd: d }, "pipe.ts")).toContain("not a readable regular file");
      expect(toolOutline({ cwd: d }, "pipe.ts")).toContain("not a readable regular file");
      expect(await toolLspNav({ cwd: d }, "references", "pipe.ts", "foo"))
        .toContain("not a readable regular file");
      const m = expandMentionsWithImages("see @pipe.ts", d);
      expect(m.text).toContain("[file not inlined: pipe.ts");
      expect(m.refused.join("\n")).toContain("not a regular file");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});

describe("@mention text inline bounds", () => {
  test("normal mention inlines; oversize refused by name + recorded", () => {
    const d = dir();
    try {
      writeFileSync(join(d, "notes.txt"), "hello notes\n");
      const ok = expandMentionsWithImages("read @notes.txt", d);
      expect(ok.text).toContain("hello notes");
      expect(ok.refused).toEqual([]);
      sparse(join(d, "huge.txt"), MENTION_TEXT_MAX_BYTES + 1);
      const big = expandMentionsWithImages("read @huge.txt", d);
      expect(big.text).toContain("[file not inlined: huge.txt");
      expect(big.text).toContain("mention inline cap");
      expect(big.refused.join("\n")).toContain("huge.txt");
      // Range mention of an oversize file is refused too (whole-file
      // read precedes slicing) — named, not silently literal.
      const ranged = expandMentionsWithImages("read @huge.txt#L1-2", d);
      expect(ranged.text).toContain("[file not inlined: huge.txt");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("per-turn total cap refuses later mentions, earlier ones inline", () => {
    const d = dir();
    try {
      const chunk = "x".repeat(900 * 1024);
      writeFileSync(join(d, "a.txt"), chunk);
      writeFileSync(join(d, "b.txt"), chunk);
      writeFileSync(join(d, "c.txt"), chunk);
      const r = expandMentionsWithImages("@a.txt @b.txt @c.txt", d);
      expect(r.text).toContain("```a.txt");
      expect(r.text).toContain("```b.txt");
      expect(r.text).toContain("[file not inlined: c.txt");
      expect(r.text).toContain("per-turn cap");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});

describe("repomap + search bounds", () => {
  test("repomap: oversize source listed with no symbols, normal scanned", () => {
    const d = dir();
    try {
      writeFileSync(join(d, "small.ts"), "export function smallFn() {}\n");
      sparse(join(d, "big.ts"), REPOMAP_FILE_MAX_BYTES + 1);
      spawnSync("git", ["init", "-q"], { cwd: d });
      spawnSync("git", ["add", "-A"], { cwd: d });
      const entries = collectRepoEntries(d);
      const small = entries.find((e) => e.path === "small.ts");
      const big = entries.find((e) => e.path === "big.ts");
      expect(small?.symbols).toContain("smallFn");
      expect(big).toBeDefined();
      expect(big?.symbols).toEqual([]);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("search: oversize/fifo skipped, symlinked-dir loop terminates, normal indexed", () => {
    const d = dir();
    try {
      writeFileSync(join(d, "a.ts"), "export function alphaBeta() {}");
      sparse(join(d, "big.ts"), SEARCH_INDEX_FILE_MAX_BYTES + 1);
      mkfifo(join(d, "pipe.ts"));
      mkdirSync(join(d, "sub"));
      writeFileSync(join(d, "sub", "b.ts"), "export function gammaDelta() {}");
      try { symlinkSync(d, join(d, "sub", "loop"), "dir"); } catch { /* no symlink perms */ }
      const docs = indexDirectory(d);
      const paths = docs.map((x) => x.path).sort();
      expect(paths).toEqual(["a.ts", join("sub", "b.ts")]);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("search: doc-count + total-byte limits honoured via limits seam", () => {
    const d = dir();
    try {
      for (let i = 0; i < 5; i++) writeFileSync(join(d, `f${i}.ts`), `word${i} content here`);
      expect(indexDirectory(d, { maxDocs: 2 }).length).toBe(2);
      expect(indexDirectory(d, { totalMaxBytes: 10 }).length).toBe(0);
      expect(indexDirectory(d, { fileMaxBytes: 4 }).length).toBe(0);
      expect(existsSync(join(d, "f0.ts"))).toBe(true);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
