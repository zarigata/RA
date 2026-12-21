// W1-m residual (2026-12-21): the last six raw readFileSync( sites in
// ra/src + anubis/src (skills-import x2, skills-export, skills-remove,
// write-guard, tribunal) stat-capped then read whole — a lying-size
// file (procfs stat 0) or one growing between stat and read loaded
// past the cap before any refusal. Proven live pre-fix on f93e438:
// tribunal collectGitDiff retained an untracked symlink ->
// /proc/kallsyms as 10,148,337 chars / 228,708 addedLines past its
// 200,000 cap; write-guard fingerprintFile read the same 10.1 MB
// past its 8 MiB cap before emitting the oversize marker. All six
// now ride fd-capped readFileBounded; this file pins zero raw
// readFileSync( call sites returning.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectGitDiff } from "../src/tribunal.ts";
import { FINGERPRINT_MAX_BYTES, fingerprintContent, fingerprintFile } from "../src/write-guard.ts";
import { importSkill, SkillImportError } from "../src/skills-import.ts";

function withDir(run: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "ra-bounded-last-"));
  try { run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

describe("last stat-then-whole-read sites on bounded helper (W1-m)", () => {
  test("tribunal: lying-size untracked symlink excluded, normal kept", () => {
    withDir((dir) => {
      const git = (...a: string[]) =>
        spawnSync("git", a, { cwd: dir, encoding: "utf-8" });
      git("init", "-q");
      writeFileSync(join(dir, "a.txt"), "hi\n");
      git("add", ".");
      git("-c", "user.email=a@b", "-c", "user.name=a", "commit", "-qm", "x");
      writeFileSync(join(dir, "new.txt"), "fresh\nline\n");
      if (existsSync("/proc/kallsyms")) symlinkSync("/proc/kallsyms", join(dir, "big.txt"));
      writeFileSync(join(dir, "huge.txt"), "x".repeat(200_001));
      const files = collectGitDiff(dir) ?? [];
      expect(files.map((f) => f.path)).toEqual(["new.txt"]);
      expect(files[0]!.after).toBe("fresh\nline\n");
      expect(files[0]!.addedLines).toEqual(["fresh", "line", ""]);
    });
  });

  test("write-guard: lying-size marker at cap+1, normal hash, absent null", () => {
    withDir((dir) => {
      const p = join(dir, "f.txt");
      writeFileSync(p, "content\n");
      expect(fingerprintFile(p)).toBe(fingerprintContent("content\n"));
      expect(fingerprintFile(join(dir, "nope"))).toBeNull();
      if (existsSync("/proc/kallsyms")) {
        const fp = fingerprintFile("/proc/kallsyms")!;
        const m = fp.match(/^oversize:(\d+):/);
        expect(m).not.toBeNull();
        // fd-capped: never reports (or reads) past cap+1 bytes seen.
        expect(Number(m![1])).toBeLessThanOrEqual(FINGERPRINT_MAX_BYTES + 1);
      }
    });
  });

  test("skills import: normal dir installs, oversize support file refused by name", () => {
    withDir((root) => {
      const home = join(root, "home"), proj = join(root, "proj"),
        bundled = join(root, "bundled"), src = join(root, "src");
      for (const d of [home, proj, bundled, src]) mkdirSync(d, { recursive: true });
      const opts = { home, bundledDir: bundled, cwd: proj };
      const md = (name: string) =>
        `---\nname: ${name}\ndescription: Does ${name} things.\n---\n\n# ${name}\n\nBody.\n`;
      const ok = join(src, "alpha");
      mkdirSync(ok); writeFileSync(join(ok, "SKILL.md"), md("alpha"));
      writeFileSync(join(ok, "notes.md"), "notes\n");
      expect(importSkill(ok, opts).files).toEqual(["SKILL.md", "notes.md"]);
      const big = join(src, "beta");
      mkdirSync(big); writeFileSync(join(big, "SKILL.md"), md("beta"));
      writeFileSync(join(big, "blob.bin"), Buffer.alloc(1024 * 1024 + 1));
      try {
        importSkill(big, opts);
        throw new Error("import should have refused");
      } catch (e) {
        expect(e).toBeInstanceOf(SkillImportError);
        expect((e as Error).message).toContain("over the 1048576-byte cap");
        expect((e as Error).message).toContain("nothing installed");
      }
      expect(existsSync(join(home, ".ra", "skills", "beta"))).toBe(false);
    });
  });

  test("no raw readFileSync( call sites remain in ra/src or anubis/src", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith(".ts") && readFileSync(p, "utf-8").includes("readFileSync("))
          offenders.push(p);
      }
    };
    walk(join(import.meta.dir, "..", "src"));
    walk(join(import.meta.dir, "..", "..", "anubis", "src"));
    expect(offenders).toEqual([]);
  });
});
