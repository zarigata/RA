// tests/skills-read-bounds.test.ts — W1-m residual (2026-12-20):
// skills discovery/provenance/usage/remove/export whole-file reads.
// Verdict real: discoverSkills read every project/user/compat
// SKILL.md unbounded (huge OOM, fifo hang) on startup paths;
// provenance read the manifest and hash-read listed files unbounded;
// usage counts read the whole JSONL store unbounded; remove
// inventory read each file BEFORE its byte-cap check. Import/export
// support-file walks were already stat-capped + fifo-safe (audited,
// unchanged). Now stat-first caps (PROVISIONAL), oversize refused
// by name, normal sizes unchanged.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  closeSync, mkdirSync, mkdtempSync, openSync, rmSync, truncateSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  discoverSkills, getSkill, SKILL_MD_MAX_BYTES,
} from "../src/skills.ts";
import {
  readImportManifest, skillProvenance, sha256Hex, IMPORT_MANIFEST,
  IMPORT_MANIFEST_MAX_BYTES, PROVENANCE_VERIFY_MAX_BYTES,
} from "../src/skills-provenance.ts";
import {
  recordSkillUse, skillUsageCounts, skillUsagePath, USAGE_READ_MAX_BYTES,
} from "../src/skills-usage.ts";
import { planSkillRemoval } from "../src/skills-remove.ts";

function dir(): string { return mkdtempSync(join(tmpdir(), "ra-skill-bounds-")); }
function sparse(path: string, bytes: number): void {
  const fd = openSync(path, "w"); truncateSync(path, bytes); closeSync(fd);
}
function mkfifo(path: string): boolean {
  if (process.platform === "win32") return false;
  return spawnSync("mkfifo", [path]).status === 0;
}
function skill(home: string, name: string, body = "Do the thing."): string {
  const d = join(home, ".ra", "skills", name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} skill.\n---\n\n${body}\n`);
  return d;
}

describe("skills read bounds", () => {
  test("discovery: oversize SKILL.md refused by name, claims name; fifo refused; normal + just-under-cap load", () => {
    const home = dir(); const cwd = dir();
    try {
      const big = skill(home, "big");
      sparse(join(big, "SKILL.md"), SKILL_MD_MAX_BYTES + 1);
      skill(home, "small");
      const reg = discoverSkills(cwd, { home, bundledDir: join(home, "none") });
      expect(reg.skills.map((s) => s.name)).toEqual(["small"]);
      expect(reg.diagnostics).toHaveLength(1);
      expect(reg.diagnostics[0]!.problem).toContain("over the");
      expect(reg.diagnostics[0]!.problem).toContain(String(SKILL_MD_MAX_BYTES));
      expect(getSkill("big", cwd, { home, bundledDir: join(home, "none") })).toBeNull();
      // fifo SKILL.md: refused, never opened (would hang pre-fix)
      const fifoDir = join(home, ".ra", "skills", "pipey");
      mkdirSync(fifoDir, { recursive: true });
      if (mkfifo(join(fifoDir, "SKILL.md"))) {
        const reg2 = discoverSkills(cwd, { home, bundledDir: join(home, "none") });
        expect(reg2.diagnostics.find((d) => d.name === "pipey")?.problem).toContain("unreadable");
      }
      // valid skill just under the cap still loads whole
      const head = "---\nname: hefty\ndescription: Hefty skill.\n---\n\n";
      skill(home, "hefty", "x".repeat(SKILL_MD_MAX_BYTES - head.length - 100));
      const got = getSkill("hefty", cwd, { home, bundledDir: join(home, "none") });
      expect(got?.body.length).toBeGreaterThan(SKILL_MD_MAX_BYTES - 1000);
    } finally { rmSync(home, { recursive: true, force: true }); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("provenance: oversize/fifo manifest absent; size-mismatch tampered unread; huge listed file not hash-read", () => {
    const home = dir();
    try {
      const d = skill(home, "alpha");
      const md = join(d, "SKILL.md");
      const manifest = {
        kind: "ra-skill-import", version: 1, name: "alpha", source: "alpha",
        sourceKind: "dir", importedAt: "2026-12-20T00:00:00Z", untrusted: true,
        scripts: [], files: [{ path: "SKILL.md", sha256: sha256Hex("nope"), bytes: 999_999 }],
      };
      writeFileSync(join(d, IMPORT_MANIFEST), JSON.stringify(manifest));
      // size differs from record: tampered, decided by stat alone
      expect(skillProvenance(d)?.tampered).toEqual(["SKILL.md (changed since import)"]);
      // recorded size matches a sparse huge file: named too-large, not read
      manifest.files = [{ path: "blob.bin", sha256: "0".repeat(64), bytes: PROVENANCE_VERIFY_MAX_BYTES + 1 }];
      writeFileSync(join(d, IMPORT_MANIFEST), JSON.stringify(manifest));
      sparse(join(d, "blob.bin"), PROVENANCE_VERIFY_MAX_BYTES + 1);
      expect(skillProvenance(d)?.tampered).toEqual(["blob.bin (too large to verify since import)"]);
      // fifo listed file: unreadable, never opened
      manifest.files = [{ path: "pipe", sha256: "0".repeat(64), bytes: 0 }];
      writeFileSync(join(d, IMPORT_MANIFEST), JSON.stringify(manifest));
      if (mkfifo(join(d, "pipe"))) {
        expect(skillProvenance(d)?.tampered).toEqual(["pipe (unreadable since import)"]);
      }
      // oversize manifest: absent, same as invalid
      sparse(join(d, IMPORT_MANIFEST), IMPORT_MANIFEST_MAX_BYTES + 1);
      expect(readImportManifest(d)).toBeNull();
      expect(skillProvenance(d)).toBeUndefined();
      void md;
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  test("usage counts: normal whole, oversize tail-counted + truncated named, fifo empty", () => {
    const home = dir();
    try {
      recordSkillUse("alpha", "cli", { home });
      recordSkillUse("alpha", "agent", { home });
      const normal = skillUsageCounts({ home });
      expect(normal.counts.get("alpha")?.total).toBe(2);
      expect(normal.truncated).toBe(false);
      // pre-seeded store past the read cap: newest line still counted
      const p = skillUsagePath({ home });
      const line = `${JSON.stringify({ skill: "beta", surface: "cli", at: "2026-12-20T00:00:00Z" })}\n`;
      writeFileSync(p, "x".repeat(USAGE_READ_MAX_BYTES) + "\n" + line);
      const tail = skillUsageCounts({ home });
      expect(tail.truncated).toBe(true);
      expect(tail.counts.get("beta")?.total).toBe(1);
      rmSync(p);
      if (mkfifo(p)) {
        const fifo = skillUsageCounts({ home });
        expect(fifo.counts.size).toBe(0);
        expect(fifo.truncated).toBe(false);
      }
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  test("remove plan: oversize SKILL.md copy named as problem, not read whole", () => {
    const home = dir(); const cwd = dir();
    try {
      const d = skill(home, "big");
      sparse(join(d, "SKILL.md"), SKILL_MD_MAX_BYTES + 1);
      const plan = planSkillRemoval("big", { home, cwd, bundledDir: join(home, "none") });
      expect(plan.target.problem).toContain("over the");
    } finally { rmSync(home, { recursive: true, force: true }); rmSync(cwd, { recursive: true, force: true }); }
  });
});
