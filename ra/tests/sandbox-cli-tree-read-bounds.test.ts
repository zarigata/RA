// tests/sandbox-cli-tree-read-bounds.test.ts — W1-m residual
// (2026-12-20): sandbox .git/commondir pointers, copyTree/treeBytes
// walks, cli.ts ad-hoc reads bounded. Hostile: oversize/truncated
// pointers fail closed, fifo refused unopened, tree entry/depth/byte
// caps throw by name, symlink copied verbatim never followed, CLI
// caps refuse oversize candidate/prompt files by name. Offline.
import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitMetadata, SANDBOX_GIT_POINTER_MAX_BYTES } from "../src/sandbox.ts";
import { copyTree, treeBytes } from "../src/bench/tasks.ts";

function dir(): string { return mkdtempSync(join(tmpdir(), "ra-sct-bounds-")); }
function gitDir(root: string): string {
  const g = join(root, "real.git");
  mkdirSync(join(g, "objects"), { recursive: true });
  writeFileSync(join(g, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(g, "config"), "[core]\n");
  return g;
}

describe("sandbox git pointer bounds", () => {
  test("normal .git pointer + commondir resolve; oversize fails closed", () => {
    const d = dir();
    try {
      const g = gitDir(d);
      const wt = join(d, "wt"); mkdirSync(wt);
      writeFileSync(join(wt, ".git"), `gitdir: ${g}\n`);
      // The grant is canonical (sandbox rules match the resolved path; macOS /var → /private/var).
      expect(gitMetadata(wt)).toBe(realpathSync(g));
      // Oversize pointer (valid prefix, huge tail): truncated -> no grant.
      writeFileSync(join(wt, ".git"), `gitdir: ${g}\n`);
      truncateSync(join(wt, ".git"), SANDBOX_GIT_POINTER_MAX_BYTES + 1);
      expect(gitMetadata(wt)).toBeUndefined();
      // Oversize commondir likewise.
      const wt2 = join(d, "wt2"); mkdirSync(join(wt2, ".git"), { recursive: true });
      writeFileSync(join(wt2, ".git", "commondir"), `${g}\n`);
      truncateSync(join(wt2, ".git", "commondir"), SANDBOX_GIT_POINTER_MAX_BYTES + 1);
      expect(gitMetadata(wt2)).toBeUndefined();
      // Normal commondir resolves.
      writeFileSync(join(wt2, ".git", "commondir"), `${g}\n`);
      expect(gitMetadata(wt2)).toBe(realpathSync(g));
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
  test("fifo .git pointer refused without blocking", () => {
    const d = dir();
    try {
      execFileSync("mkfifo", [join(d, ".git")]);
      expect(gitMetadata(d)).toBeUndefined();
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});

describe("tree walk bounds", () => {
  test("normal tree copies faithfully incl. symlink + exec bit; treeBytes exact", () => {
    const d = dir();
    try {
      const src = join(d, "src"); mkdirSync(join(src, "sub"), { recursive: true });
      writeFileSync(join(src, "a.txt"), "hello");
      writeFileSync(join(src, "sub", "b.txt"), "world!");
      symlinkSync("../a.txt", join(src, "sub", "link"));
      symlinkSync("/etc/passwd", join(src, "escape"));
      const dst = join(d, "dst");
      copyTree(src, dst);
      expect(readlinkSync(join(dst, "sub", "link"))).toBe("../a.txt");
      expect(readlinkSync(join(dst, "escape"))).toBe("/etc/passwd");
      expect(lstatSync(join(dst, "escape")).isSymbolicLink()).toBe(true);
      expect(treeBytes(src)).toBe(11); // symlink targets never counted/followed
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
  test("byte cap: sparse oversize file refused by name in copy + measure", () => {
    const d = dir();
    try {
      const src = join(d, "src"); mkdirSync(src);
      writeFileSync(join(src, "big.bin"), "x");
      truncateSync(join(src, "big.bin"), 64 * 1024 * 1024 + 1);
      expect(() => treeBytes(src)).toThrow(/treeBytes: tree bytes exceed/);
      expect(() => copyTree(src, join(d, "dst"))).toThrow(/copyTree: tree bytes exceed/);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
  test("entry + depth caps refused by name", () => {
    const d = dir();
    try {
      const many = join(d, "many"); mkdirSync(many);
      for (let i = 0; i < 10_001; i++) writeFileSync(join(many, `f${i}`), "");
      expect(() => treeBytes(many)).toThrow(/tree entries exceed/);
      let deep = join(d, "deep"); mkdirSync(deep);
      let cur = deep;
      for (let i = 0; i < 40; i++) { cur = join(cur, "x"); mkdirSync(cur); }
      writeFileSync(join(cur, "leaf"), "y");
      expect(() => treeBytes(deep)).toThrow(/tree depth exceeds/);
      expect(() => copyTree(deep, join(d, "out"))).toThrow(/tree depth exceeds/);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});

describe("cli ad-hoc read bounds", () => {
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  test("oversize external-bar candidate refused before parse", () => {
    const d = dir();
    try {
      const f = join(d, "cand.json");
      writeFileSync(f, "{}");
      truncateSync(f, 256 * 1024 + 1);
      const r = spawnSync("bun", [cli, "bench", "external-bar", "--candidate", f], { encoding: "utf-8", timeout: 30_000, env: { ...process.env, HOME: d } });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("candidate file exceeds 262144 bytes");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
  test("fifo prompt file refused without blocking; missing named", () => {
    const d = dir();
    try {
      execFileSync("mkfifo", [join(d, "prompt.txt")]);
      const r = spawnSync("bun", [cli, "run", "--prompt-file", join(d, "prompt.txt")], { encoding: "utf-8", timeout: 30_000, env: { ...process.env, HOME: d } });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("cannot read prompt");
      expect(existsSync(join(d, "prompt.txt"))).toBe(true);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
