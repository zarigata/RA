// tests/skill-plugin-readdir-refusal.test.ts — W1-m residual
// (2026-12-20): skill/plugin import-export-remove-validate walks
// materialised one whole directory before their total caps fired.
// Now streaming scans refuse by name over per-directory caps — never
// a subset import/export/inventory/validation, never a false
// "no such copy" from a truncated source scan. Normal dirs identical.
// Offline, recorded fixtures only.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importSkill, SkillImportError, IMPORT_CAPS } from "../src/skills-import.ts";
import { exportSkill, SkillExportError, EXPORT_CAPS } from "../src/skills-export.ts";
import {
  enumerateSkillCopies, planSkillRemoval, SkillRemoveError, REMOVE_CAPS,
} from "../src/skills-remove.ts";
import { skillProvenance, PROVENANCE_SCRIPTS_MAX_ENTRIES } from "../src/skills-provenance.ts";
import { validatePluginPath, PLUGIN_DIR_MAX_ENTRIES } from "../src/plugins/validate.ts";
import { skillTreeCopyRefusal } from "../src/plugins/import.ts";

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "ra-skill-plugin-readdir-"));
  tmpDirs.push(d);
  return d;
}
function fill(d: string, n: number, prefix = "f"): void {
  mkdirSync(d, { recursive: true });
  for (let i = 0; i < n; i++) writeFileSync(join(d, `${prefix}${String(i).padStart(5, "0")}`), "x");
}
function fixture() {
  const root = tmp();
  const home = join(root, "home"), proj = join(root, "proj"),
    bundled = join(root, "bundled"), src = join(root, "src");
  for (const d of [home, proj, bundled, src]) mkdirSync(d, { recursive: true });
  return { root, home, proj, bundled, src, opts: { home, bundledDir: bundled, cwd: proj } };
}
const skillMd = (name: string) =>
  `---\nname: ${name}\ndescription: Does ${name} things.\n---\n\n# ${name}\n\nBody of ${name}.\n`;
function writeSkill(skillsDir: string, name: string): string {
  const dir = join(skillsDir, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), skillMd(name));
  return dir;
}

describe("skill import/export per-directory refusal", () => {
  test("import: one oversize directory refuses by name, nothing installed; normal import identical", () => {
    const f = fixture();
    const dir = writeSkill(f.src, "alpha");
    fill(join(dir, "support"), IMPORT_CAPS.dirEntries + 1);
    expect(() => importSkill(dir, f.opts)).toThrow(SkillImportError);
    expect(() => importSkill(dir, f.opts)).toThrow(/more than 512 entries in one directory/);
    expect(existsSync(join(f.home, ".ra", "skills", "alpha"))).toBe(false);
    const ok = writeSkill(f.src, "beta");
    writeFileSync(join(ok, "notes.md"), "notes\n");
    expect(importSkill(ok, f.opts).files).toEqual(["SKILL.md", "notes.md"]);
  });

  test("export: one oversize directory refuses by name, nothing exported; normal export identical", () => {
    const f = fixture();
    const dir = writeSkill(join(f.home, ".ra", "skills"), "alpha");
    fill(join(dir, "support"), EXPORT_CAPS.dirEntries + 1);
    const dest = join(f.root, "out");
    expect(() => exportSkill("alpha", dest, f.opts)).toThrow(SkillExportError);
    expect(() => exportSkill("alpha", dest, f.opts)).toThrow(/more than 512 entries in one directory/);
    expect(existsSync(join(dest, "alpha"))).toBe(false);
    writeSkill(join(f.home, ".ra", "skills"), "beta");
    expect(exportSkill("beta", dest, f.opts).files).toEqual(["SKILL.md"]);
  });
});

describe("skill remove enumeration + inventory refusal", () => {
  test("inventory: oversize skill folder refuses too-large, nothing removed; normal plan identical", () => {
    const f = fixture();
    const dir = writeSkill(join(f.home, ".ra", "skills"), "alpha");
    fill(dir, REMOVE_CAPS.dirEntries); // + SKILL.md = cap + 1 entries
    expect(() => planSkillRemoval("alpha", f.opts)).toThrow(SkillRemoveError);
    expect(() => planSkillRemoval("alpha", f.opts)).toThrow(/too large to remove safely/);
    expect(existsSync(dir)).toBe(true);
    writeSkill(join(f.home, ".ra", "skills"), "beta");
    expect(planSkillRemoval("beta", f.opts).fileCount).toBe(1);
  });

  test("enumerate: truncated source scan refuses instead of false absence; exact match still found", () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "alpha");
    expect(enumerateSkillCopies("alpha", f.proj, f.opts)).toHaveLength(1);
    expect(enumerateSkillCopies("ghost", f.proj, f.opts)).toEqual([]);
    // Flood the user skills dir past the scan cap with plain folders;
    // a name that cannot be checked completely must refuse by name.
    const userSkills = join(f.home, ".ra", "skills");
    for (let i = 0; i < REMOVE_CAPS.sourceDirEntries + 1; i++) {
      mkdirSync(join(userSkills, `flood${String(i).padStart(5, "0")}`));
    }
    expect(() => enumerateSkillCopies("ghost", f.proj, f.opts)).toThrow(SkillRemoveError);
    expect(() => enumerateSkillCopies("ghost", f.proj, f.opts)).toThrow(/too many to check completely/);
  });
});

describe("plugin validate + import-copy refusal", () => {
  test("validate: oversize skills/ errors by name (no subset check); file-as-subdir named, not thrown; normal ok", () => {
    const root = tmp();
    const plugin = join(root, "plugin");
    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(plugin, "plugin.json"), JSON.stringify({ name: "demo", version: "1.0.0" }));
    fill(join(plugin, "skills"), PLUGIN_DIR_MAX_ENTRIES + 1);
    const v = validatePluginPath(plugin);
    expect(v.ok).toBe(false);
    expect(v.issues.some((i) => i.message.includes("too many to validate completely"))).toBe(true);

    const root2 = tmp();
    const plugin2 = join(root2, "plugin");
    mkdirSync(plugin2, { recursive: true });
    writeFileSync(join(plugin2, "plugin.json"), JSON.stringify({ name: "demo", version: "1.0.0" }));
    writeFileSync(join(plugin2, "skills"), "not a directory");
    const v2 = validatePluginPath(plugin2);
    expect(v2.ok).toBe(false);
    expect(v2.issues.some((i) => i.message.includes("skills/ is not a readable directory"))).toBe(true);

    const root3 = tmp();
    const plugin3 = join(root3, "plugin");
    mkdirSync(join(plugin3, "skills"), { recursive: true });
    writeFileSync(join(plugin3, "plugin.json"), JSON.stringify({ name: "demo", version: "1.0.0" }));
    writeFileSync(join(plugin3, "skills", "a.md"), "# A\n");
    expect(validatePluginPath(plugin3).ok).toBe(true);
  });

  test("skillTreeCopyRefusal: remaining-budget breach and NaN cap refuse; normal tree passes", () => {
    const root = tmp();
    fill(root, 4);
    expect(skillTreeCopyRefusal(root, 1024, 3)).toContain("more than 3 entries");
    expect(skillTreeCopyRefusal(root, 1024, Number.NaN)).toContain("entries");
    expect(skillTreeCopyRefusal(root, 1024, 4)).toBeNull();
    expect(skillTreeCopyRefusal(join(root, "missing"))).toContain("not a readable directory");
  });
});

describe("provenance scripts scan bound", () => {
  test("oversize scripts/ flags unverifiable instead of silent subset; normal provenance clean", () => {
    const f = fixture();
    const dir = writeSkill(f.src, "alpha");
    mkdirSync(join(dir, "scripts"), { recursive: true });
    writeFileSync(join(dir, "scripts", "run.sh"), "echo hi\n");
    const r = importSkill(dir, f.opts);
    const installed = join(f.home, ".ra", "skills", "alpha");
    expect(r.name).toBe("alpha");
    expect(skillProvenance(installed)?.tampered).toEqual([]);
    fill(join(installed, "scripts"), PROVENANCE_SCRIPTS_MAX_ENTRIES + 1, "s");
    const prov = skillProvenance(installed);
    expect(prov?.tampered.some((t) => t.includes("too many to verify"))).toBe(true);
    // Added-after-import flags stay bounded by the scan cap + 1 note.
    expect(prov!.tampered.length).toBeLessThanOrEqual(PROVENANCE_SCRIPTS_MAX_ENTRIES + 1);
  });
});
