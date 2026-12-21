// tests/hook-pack-copy-bounds.test.ts — W1-m residual (2026-12-20):
// hook-shim manifest/config, packs/init + init scan package.json/Makefile,
// skill-dir cpSync tree copy, polyglot scratch cpSync, install-policy
// invalid-JSON skip. Verdict real: all whole-file/tree unbounded on
// foreign input (fifo blocked, huge file/tree OOM/disk-fill), and a
// corrupt install-policy config was silently skipped (fail-open).
// Now stat-first caps (PROVISIONAL), refuse/skip BY NAME, normal sizes
// unchanged; install-policy invalid fails closed like oversize already did.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  rmSync, truncateSync, writeFileSync, existsSync,
  closeSync, openSync, mkdirSync, symlinkSync,
} from "node:fs";
import { join } from "node:path";
import {
  loadEnabledHooks, readHooksPolicy,
  HOOK_MANIFEST_MAX_BYTES, HOOK_CONFIG_MAX_BYTES,
} from "../src/plugins/hook-shim.ts";
import { detectLayout, PACK_PACKAGE_JSON_MAX_BYTES } from "../src/packs/init.ts";
import { scanRepo, SCAN_PACKAGE_JSON_MAX_BYTES, SCAN_MAKEFILE_HEAD_BYTES } from "../src/init.ts";
import {
  importEntry, skillTreeCopyRefusal,
  IMPORT_SKILL_TREE_MAX_BYTES, IMPORT_SKILL_TREE_MAX_ENTRIES,
} from "../src/plugins/import.ts";
import { readInstallPolicy } from "../src/plugins/source-policy.ts";
import {
  polyglotCheck, POLYGLOT_COPY_FILE_MAX_BYTES, POLYGLOT_COPY_TOTAL_MAX_BYTES,
} from "../src/benchmark/external/verify.ts";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

// Every temp dir goes through the tracker so afterAll removes the ones
// no test's finally block owns, whether the tests pass or fail (issue #25).
const tmp = makeTmpTracker();
afterAll(() => tmp.cleanup());
function dir(): string { return tmp.dir("ra-hook-pack-bounds-"); }
function sparse(path: string, bytes: number): void {
  const fd = openSync(path, "w"); truncateSync(path, bytes); closeSync(fd);
}
function mkfifo(path: string): boolean {
  if (process.platform === "win32") return false;
  return spawnSync("mkfifo", [path]).status === 0;
}
const hookManifest = JSON.stringify({
  imports: [{ id: "x:p", name: "p", hooksEnabled: true, hookDefs: [{ event: "SessionStart", command: "true" }] }],
});

describe("hook/pack/copy bounds (W1-m residual)", () => {
  test("cap pins are literal", () => {
    expect(HOOK_MANIFEST_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(HOOK_CONFIG_MAX_BYTES).toBe(1024 * 1024);
    expect(PACK_PACKAGE_JSON_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(SCAN_PACKAGE_JSON_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(SCAN_MAKEFILE_HEAD_BYTES).toBe(1024 * 1024);
    expect(IMPORT_SKILL_TREE_MAX_BYTES).toBe(64 * 1024 * 1024);
    expect(IMPORT_SKILL_TREE_MAX_ENTRIES).toBe(4096);
    expect(POLYGLOT_COPY_FILE_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(POLYGLOT_COPY_TOTAL_MAX_BYTES).toBe(16 * 1024 * 1024);
  });

  test("loadEnabledHooks: normal manifest loads; oversize/corrupt/fifo refuse by name, no hooks", () => {
    const home = dir();
    try {
      mkdirSync(join(home, ".ra"), { recursive: true });
      const mp = join(home, ".ra", "imports.json");
      writeFileSync(mp, hookManifest);
      expect(loadEnabledHooks(home).length).toBe(1);
      const refused: string[] = [];
      sparse(mp, HOOK_MANIFEST_MAX_BYTES + 1);
      expect(loadEnabledHooks(home, { onRefuse: (id, why) => refused.push(`${id}: ${why}`) }).length).toBe(0);
      expect(refused.join(" ")).toContain("too_large");
      writeFileSync(mp, "{corrupt");
      expect(loadEnabledHooks(home, { onRefuse: (id, why) => refused.push(`${id}: ${why}`) }).length).toBe(0);
      expect(refused.join(" ")).toContain("invalid");
      if (mkfifo(join(home, ".ra", "fifo.json"))) {
        rmSync(mp); symlinkSync(join(home, ".ra", "fifo.json"), mp);
        // stat follows symlink to fifo: non-file, refused without opening.
        expect(loadEnabledHooks(home).length).toBe(0);
      }
      rmSync(mp);
      expect(loadEnabledHooks(home).length).toBe(0); // missing = quiet
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  test("readHooksPolicy: normal on reads; oversize/corrupt never enables", () => {
    const cwd = dir();
    const prev = process.env.RA_CONFIG;
    delete process.env.RA_CONFIG;
    try {
      writeFileSync(join(cwd, "ra.json"), JSON.stringify({ plugin_runtime: { hooks: "on" } }));
      expect(readHooksPolicy(cwd).hooks).toBe("on");
      sparse(join(cwd, "ra.json"), HOOK_CONFIG_MAX_BYTES + 1);
      expect(readHooksPolicy(cwd).hooks).toBeUndefined();
      writeFileSync(join(cwd, "ra.json"), "{corrupt");
      expect(readHooksPolicy(cwd).hooks).toBeUndefined();
    } finally {
      if (prev !== undefined) process.env.RA_CONFIG = prev;
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("detectLayout/scanRepo: normal package.json; oversize named/skipped, scan continues", () => {
    const root = dir();
    try {
      writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "bun test" }, devDependencies: { typescript: "5" } }));
      expect(detectLayout(root).ts?.hasTypeScript).toBe(true);
      expect(scanRepo(root).testCommands.join(" ")).toContain("test");
      sparse(join(root, "package.json"), PACK_PACKAGE_JSON_MAX_BYTES + 1);
      const layout = detectLayout(root);
      expect(layout.ts).toBeTruthy(); // presence-only detection survives
      expect(layout.notes.join(" ")).toContain("too_large");
      expect(scanRepo(root).languages).toContain("JavaScript/TypeScript");
      writeFileSync(join(root, "package.json"), "{corrupt");
      expect(detectLayout(root).notes.join(" ")).toContain("not valid JSON");
      // Makefile head bound: targets inside head found, huge tail not read whole.
      writeFileSync(join(root, "Makefile"), "build:\n\techo ok\ntest:\n\techo ok\n");
      expect(scanRepo(root).buildCommands).toContain("make build");
      sparse(join(root, "Makefile"), SCAN_MAKEFILE_HEAD_BYTES * 4);
      expect(() => scanRepo(root)).not.toThrow();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("skillTreeCopyRefusal: normal null; byte/entry caps and unreadable refuse; symlink not followed", () => {
    const root = dir();
    try {
      writeFileSync(join(root, "SKILL.md"), "# s\n");
      mkdirSync(join(root, "assets"));
      writeFileSync(join(root, "assets", "a.txt"), "hi");
      expect(skillTreeCopyRefusal(root)).toBeNull();
      sparse(join(root, "assets", "big.bin"), 2048);
      expect(skillTreeCopyRefusal(root, 1024)).toContain("exceeds 1024 bytes");
      expect(skillTreeCopyRefusal(root, IMPORT_SKILL_TREE_MAX_BYTES, 2)).toContain("more than 2 entries");
      expect(skillTreeCopyRefusal(join(root, "nope"))).toContain("not a readable directory");
      // Symlink to a huge file outside: counted by lstat size, never followed.
      const outside = join(dir(), "huge.bin"); sparse(outside, 10 * 1024 * 1024);
      symlinkSync(outside, join(root, "link.bin"));
      // 10MiB target not followed: only lstat size counts, under 1MiB cap.
      expect(skillTreeCopyRefusal(root, 1024 * 1024)).toBeNull();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("importEntry skill: oversize tree refused before copy, nothing installed", () => {
    const home = dir(); const src = dir();
    try {
      const skill = join(src, "bigskill"); mkdirSync(skill);
      writeFileSync(join(skill, "SKILL.md"), "---\nname: bigskill\ndescription: x\n---\nbody\n");
      sparse(join(skill, "blob.bin"), IMPORT_SKILL_TREE_MAX_BYTES + 1);
      const r = importEntry(
        { source: "claude", kind: "skill", name: "bigskill", path: skill } as never, home);
      expect(r.status).toBe("refused");
      expect(r.report.join(" ")).toContain("exceeds");
      expect(existsSync(join(home, ".ra", "skills", "bigskill"))).toBe(false);
      // Normal skill still imports.
      rmSync(join(skill, "blob.bin"));
      const ok = importEntry(
        { source: "claude", kind: "skill", name: "bigskill", path: skill } as never, home);
      expect(ok.status).not.toBe("refused");
      expect(existsSync(join(home, ".ra", "skills", "bigskill", "SKILL.md"))).toBe(true);
    } finally { rmSync(home, { recursive: true, force: true }); rmSync(src, { recursive: true, force: true }); }
  });

  test("readInstallPolicy: corrupt config fails closed (legacy skip retired); normal/absent unchanged", () => {
    const home = dir(); const cwd = dir();
    const prev = process.env.RA_CONFIG;
    delete process.env.RA_CONFIG;
    try {
      expect(readInstallPolicy(home, cwd)).toEqual({});
      writeFileSync(join(cwd, "ra.json"), "{corrupt");
      const bad = readInstallPolicy(home, cwd);
      expect(bad.error).toContain("invalid");
      expect(bad.error).toContain("fail-closed");
      expect(bad.rules).toBeUndefined();
      writeFileSync(join(cwd, "ra.json"), JSON.stringify({ plugin_runtime: { install_allow: ["*"] } }));
      expect(readInstallPolicy(home, cwd).rules).toEqual(["*"]);
      writeFileSync(join(cwd, "ra.json"), JSON.stringify({ plugin_runtime: {} }));
      expect(readInstallPolicy(home, cwd)).toEqual({});
    } finally {
      if (prev !== undefined) process.env.RA_CONFIG = prev;
      rmSync(home, { recursive: true, force: true }); rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("polyglotCheck: normal pass; oversize scratch refused by name; dir/fifo never copied", async () => {
    const practice = dir(); const scratch = dir();
    try {
      const ex = join(practice, "ex1"); mkdirSync(ex);
      writeFileSync(join(ex, "ex1_test.py"), "import sol\nassert sol.f() == 1\nprint('ok')\n");
      writeFileSync(join(scratch, "sol.py"), "def f():\n    return 1\n");
      mkdirSync(join(scratch, "subdir"));
      writeFileSync(join(scratch, "subdir", "junk.bin"), "x");
      if (mkfifo(join(scratch, "pipe"))) { /* must not block copy */ }
      const ok = await polyglotCheck(practice, "ex1", scratch);
      expect(ok.passed).toBe(true);
      sparse(join(scratch, "blob.bin"), POLYGLOT_COPY_FILE_MAX_BYTES + 1);
      const bad = await polyglotCheck(practice, "ex1", scratch);
      expect(bad.passed).toBe(false);
      expect(bad.failure).toBe("harness");
      expect(bad.reason).toContain("too large");
    } finally { rmSync(practice, { recursive: true, force: true }); rmSync(scratch, { recursive: true, force: true }); }
  });
});
