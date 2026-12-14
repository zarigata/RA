// tests/skills-remove.test.ts — P9 queue: skill removal core + CLI.
// Exact-match enumeration (hostile names never paths), bundled/compat/
// symlink refusals by name, shadow reveal, provenance + usage-kept,
// content-identity drift removes nothing, exactly one folder deleted.
// CLI via real spawns with RA_PLUGIN_HOME fixture home.

import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverSkills } from "../src/skills.ts";
import { importSkill } from "../src/skills-import.ts";
import {
  enumerateSkillCopies,
  executeSkillRemoval,
  planSkillRemoval,
  SkillRemoveError,
  type SkillRemoveErrorKind,
} from "../src/skills-remove.ts";
import { recordSkillUse, skillUsageCounts, skillUsagePath } from "../src/skills-usage.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const posixOnly = process.platform === "win32" ? test.skip : test;

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ra-skills-remove-"));
  tmpDirs.push(root);
  const home = join(root, "home");
  const proj = join(root, "proj");
  const bundled = join(root, "bundled");
  for (const d of [home, proj, bundled]) mkdirSync(d, { recursive: true });
  return { root, home, proj, bundled, opts: { cwd: proj, home, bundledDir: bundled } };
}

function skillMd(name: string, description = `Does ${name} things.`): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nBody of ${name}.\n`;
}

function writeSkill(skillsDir: string, name: string, content = skillMd(name)): string {
  const dir = join(skillsDir, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), content);
  return dir;
}

const userDir = (f: ReturnType<typeof fixture>, name: string) => join(f.home, ".ra", "skills", name);
const projDir = (f: ReturnType<typeof fixture>, name: string) => join(f.proj, ".ra", "skills", name);
const bundledDir = (f: ReturnType<typeof fixture>, name: string) => join(f.bundled, name);

function expectRemoveError(fn: () => unknown, kind: SkillRemoveErrorKind, needle: string): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(SkillRemoveError);
    expect((e as SkillRemoveError).kind).toBe(kind);
    expect((e as Error).message).toContain(needle);
    expect((e as Error).message).toContain("nothing removed");
    return;
  }
  throw new Error(`expected SkillRemoveError(${kind}, ${needle}) but removal planned fine`);
}

describe("skills remove: happy paths", () => {
  test("user skill: plan mutates nothing, execute deletes exactly that folder", () => {
    const f = fixture();
    const dir = writeSkill(join(f.home, ".ra", "skills"), "alpha");
    writeFileSync(join(dir, "notes.md"), "keep? no — same folder\n");
    const sibling = writeSkill(join(f.home, ".ra", "skills"), "beta");
    const plan = planSkillRemoval("alpha", f.opts);
    expect(plan.origin).toBe("user");
    expect(plan.visible).toBe(true);
    expect(plan.fileCount).toBe(2);
    expect(plan.underneath).toEqual([]);
    expect(plan.revealed).toBeNull();
    expect(existsSync(dir)).toBe(true);
    const result = executeSkillRemoval(plan, f.opts);
    expect(result.removedDir).toBe(dir);
    expect(result.wasVisible).toBe(true);
    expect(result.revealed).toBeNull();
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(join(sibling, "SKILL.md"))).toBe(true);
    expect(existsSync(join(f.home, ".ra", "skills"))).toBe(true);
    expect(discoverSkills(f.proj, f.opts).skills.map((s) => s.name)).toEqual(["beta"]);
  });

  test("project copy is the default target when it shadows user+bundled; reveal named", () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "alpha", skillMd("alpha", "Project alpha."));
    writeSkill(join(f.home, ".ra", "skills"), "alpha", skillMd("alpha", "User alpha."));
    writeSkill(f.bundled, "alpha", skillMd("alpha", "Bundled alpha."));
    const plan = planSkillRemoval("alpha", f.opts);
    expect(plan.origin).toBe("project");
    expect(plan.underneath.map((c) => c.source)).toEqual(["user", "bundled"]);
    expect(plan.revealed?.source).toBe("user");
    const result = executeSkillRemoval(plan, f.opts);
    expect(result.revealed?.source).toBe("user");
    expect(existsSync(projDir(f, "alpha"))).toBe(false);
    const now = discoverSkills(f.proj, f.opts).skills.find((s) => s.name === "alpha");
    expect(now?.source).toBe("user");
    expect(now?.description).toBe("User alpha.");
  });

  test("origin user removes the hidden copy; visible project copy unchanged", () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "alpha", skillMd("alpha", "Project alpha."));
    writeSkill(join(f.home, ".ra", "skills"), "alpha", skillMd("alpha", "User alpha."));
    const plan = planSkillRemoval("alpha", { ...f.opts, origin: "user" });
    expect(plan.visible).toBe(false);
    expect(plan.hiddenBy.map((c) => c.source)).toEqual(["project"]);
    const result = executeSkillRemoval(plan, f.opts);
    expect(result.wasVisible).toBe(false);
    expect(existsSync(userDir(f, "alpha"))).toBe(false);
    expect(discoverSkills(f.proj, f.opts).skills.find((s) => s.name === "alpha")?.description).toBe("Project alpha.");
  });

  test("removing user copy reveals bundled underneath", () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "alpha", skillMd("alpha", "User alpha."));
    writeSkill(f.bundled, "alpha", skillMd("alpha", "Bundled alpha."));
    const result = executeSkillRemoval(planSkillRemoval("alpha", f.opts), f.opts);
    expect(result.revealed?.source).toBe("bundled");
    expect(discoverSkills(f.proj, f.opts).skills.find((s) => s.name === "alpha")?.source).toBe("bundled");
  });

  test("broken RA-owned copy is removable and the problem is named in the plan", () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "broken", "no frontmatter at all\n");
    writeSkill(f.bundled, "broken", skillMd("broken", "Bundled broken."));
    const plan = planSkillRemoval("broken", f.opts);
    expect(plan.target.problem).toContain("description missing");
    expect(plan.revealed?.source).toBe("bundled");
    executeSkillRemoval(plan, f.opts);
    expect(existsSync(userDir(f, "broken"))).toBe(false);
    expect(discoverSkills(f.proj, f.opts).skills.find((s) => s.name === "broken")?.source).toBe("bundled");
  });

  test("imported skill: provenance + tamper flags ride the plan", () => {
    const f = fixture();
    const src = join(f.root, "src");
    writeSkill(src, "gamma");
    importSkill(join(src, "gamma"), { cwd: f.proj, home: f.home, bundledDir: f.bundled });
    writeFileSync(join(userDir(f, "gamma"), "SKILL.md"), skillMd("gamma", "Edited after import."));
    const plan = planSkillRemoval("gamma", f.opts);
    expect(plan.target.imported?.source).toBe(join(src, "gamma"));
    expect(plan.target.imported?.tampered.join(" ")).toContain("changed since import");
    executeSkillRemoval(plan, f.opts);
    expect(existsSync(userDir(f, "gamma"))).toBe(false);
  });

  test("usage history is kept and labelled, never deleted with the skill", () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "alpha");
    recordSkillUse("alpha", "cli", { home: f.home });
    recordSkillUse("alpha", "agent", { home: f.home });
    const plan = planSkillRemoval("alpha", f.opts);
    expect(plan.usage?.total).toBe(2);
    const result = executeSkillRemoval(plan, f.opts);
    expect(result.usageKept?.total).toBe(2);
    expect(existsSync(skillUsagePath({ home: f.home }))).toBe(true);
    expect(skillUsageCounts({ home: f.home }).counts.get("alpha")?.total).toBe(2);
    expect(readFileSync(skillUsagePath({ home: f.home }), "utf-8")).toContain('"skill":"alpha"');
  });
});

describe("skills remove: refusals by name", () => {
  test("bundled-only skill refused by name", () => {
    const f = fixture();
    writeSkill(f.bundled, "alpha");
    expectRemoveError(() => planSkillRemoval("alpha", f.opts), "bundled", "built into RA");
    expect(existsSync(bundledDir(f, "alpha"))).toBe(true);
  });

  test("compat folders refused by name with path (user .claude, project .agents)", () => {
    const f = fixture();
    writeSkill(join(f.home, ".claude", "skills"), "alpha");
    expectRemoveError(() => planSkillRemoval("alpha", f.opts), "compat", join(f.home, ".claude", "skills", "alpha"));
    writeSkill(join(f.proj, ".agents", "skills"), "beta");
    expectRemoveError(() => planSkillRemoval("beta", { ...f.opts, origin: "project" }), "compat", ".agents");
    expect(existsSync(join(f.home, ".claude", "skills", "alpha"))).toBe(true);
    expect(existsSync(join(f.proj, ".agents", "skills", "beta"))).toBe(true);
  });

  test("unknown name and wrong origin refused with copies named", () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "alpha");
    expectRemoveError(() => planSkillRemoval("nope", f.opts), "not-found", "no skill named 'nope'");
    expectRemoveError(() => planSkillRemoval("alpha", { ...f.opts, origin: "user" }), "not-found", "--project");
  });

  test("hostile names are never treated as paths", () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "alpha");
    for (const hostile of ["../alpha", "..\\alpha", "/etc/passwd", "alpha/SKILL.md", "alpha\\SKILL.md", ".", "..", " alpha", "alpha ", "ALPHA"]) {
      expectRemoveError(() => planSkillRemoval(hostile, f.opts), "not-found", "never treated as paths");
    }
    expect(existsSync(userDir(f, "alpha"))).toBe(true);
    expect(enumerateSkillCopies("../alpha", f.proj, f.opts)).toEqual([]);
  });

  test("empty and huge names refused as usage", () => {
    const f = fixture();
    expectRemoveError(() => planSkillRemoval("", f.opts), "usage", "give the skill name");
    expectRemoveError(() => planSkillRemoval("   ", f.opts), "usage", "give the skill name");
    expectRemoveError(() => planSkillRemoval("a".repeat(10_000), f.opts), "usage", "never treated as paths");
    expectRemoveError(() => planSkillRemoval(undefined, f.opts), "usage", "give the skill name");
  });

  posixOnly("symlinked skill folder refused by name, target untouched", () => {
    const f = fixture();
    const real = writeSkill(join(f.root, "elsewhere"), "alpha");
    mkdirSync(join(f.home, ".ra", "skills"), { recursive: true });
    symlinkSync(real, userDir(f, "alpha"));
    expectRemoveError(() => planSkillRemoval("alpha", f.opts), "symlink", "never follows");
    expect(existsSync(join(real, "SKILL.md"))).toBe(true);
    expect(existsSync(userDir(f, "alpha"))).toBe(true);
  });

  posixOnly("symlinked SKILL.md refused; nested symlink inventoried, never chased", () => {
    const f = fixture();
    const dir = join(f.home, ".ra", "skills", "alpha");
    mkdirSync(dir, { recursive: true });
    const outside = join(f.root, "outside.md");
    writeFileSync(outside, skillMd("alpha"));
    symlinkSync(outside, join(dir, "SKILL.md"));
    expectRemoveError(() => planSkillRemoval("alpha", f.opts), "symlink", "symlink");
    expect(existsSync(outside)).toBe(true);

    const dir2 = writeSkill(join(f.home, ".ra", "skills"), "beta");
    const secret = join(f.root, "secret.txt");
    writeFileSync(secret, "do not delete\n");
    symlinkSync(secret, join(dir2, "link.txt"));
    const plan = planSkillRemoval("beta", f.opts);
    expect(plan.fileCount).toBe(2);
    executeSkillRemoval(plan, f.opts);
    expect(existsSync(dir2)).toBe(false);
    expect(readFileSync(secret, "utf-8")).toBe("do not delete\n");
  });

  test("content changed between plan and execute removes nothing", () => {
    const f = fixture();
    const dir = writeSkill(join(f.home, ".ra", "skills"), "alpha");
    const plan = planSkillRemoval("alpha", f.opts);
    writeFileSync(join(dir, "SKILL.md"), skillMd("alpha", "Changed after plan."));
    expectRemoveError(() => executeSkillRemoval(plan, f.opts), "changed", "changed since it was checked");
    expect(existsSync(join(dir, "SKILL.md"))).toBe(true);
    // A new file appearing also drifts the identity.
    const plan2 = planSkillRemoval("alpha", f.opts);
    writeFileSync(join(dir, "extra.md"), "new\n");
    expectRemoveError(() => executeSkillRemoval(plan2, f.opts), "changed", "changed since it was checked");
    expect(existsSync(dir)).toBe(true);
  });
});

describe("skills remove: CLI", () => {
  function cli(f: ReturnType<typeof fixture>, argv: string[]) {
    return spawnSync(process.execPath, [CLI, ...argv], {
      cwd: f.proj,
      encoding: "utf-8",
      env: { ...process.env, RA_PLUGIN_HOME: f.home },
    });
  }

  test("remove --yes deletes, names reveal + usage kept; exit 0", () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "alpha", skillMd("alpha", "Project alpha."));
    writeSkill(join(f.home, ".ra", "skills"), "alpha", skillMd("alpha", "User alpha."));
    recordSkillUse("alpha", "cli", { home: f.home });
    const r = cli(f, ["skills", "remove", "alpha", "--yes"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("underneath is the user copy");
    expect(r.stdout).toContain("usage history is kept");
    expect(r.stdout).toContain("revealed: the user copy");
    expect(existsSync(projDir(f, "alpha"))).toBe(false);
    expect(existsSync(userDir(f, "alpha"))).toBe(true);
  });

  test("non-TTY without --yes removes nothing, exit 2", () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "alpha");
    const r = cli(f, ["skills", "remove", "alpha"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("nothing removed");
    expect(existsSync(userDir(f, "alpha"))).toBe(true);
  });

  test("--project picks the hidden project copy; --json result shape", () => {
    const f = fixture();
    // Project copy at parent level is hidden by nearer project copy? No:
    // nearer wins. Use origin project vs visible user impossible (project
    // outranks user) — pin --project selection + json instead.
    writeSkill(join(f.proj, ".ra", "skills"), "alpha", skillMd("alpha", "Project alpha."));
    writeSkill(join(f.home, ".ra", "skills"), "alpha", skillMd("alpha", "User alpha."));
    const r = cli(f, ["skills", "remove", "alpha", "--project", "--yes", "--json"]);
    expect(r.status).toBe(0);
    const result = JSON.parse(r.stdout) as { name: string; origin: string; revealed: { source: string } };
    expect(result.name).toBe("alpha");
    expect(result.origin).toBe("project");
    expect(result.revealed.source).toBe("user");
    expect(r.stderr).toContain("underneath is the user copy"); // plan on stderr in json mode
  });

  test("bundled, hostile and unknown names exit 2 and remove nothing", () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "alpha");
    for (const argv of [
      ["skills", "remove", "plan-first", "--yes"], // real bundled skill
      ["skills", "remove", "../alpha", "--yes"],
      ["skills", "remove", "nope", "--yes"],
      ["skills", "remove", "alpha", "--force", "--yes"],
      ["skills", "remove"],
    ]) {
      const r = cli(f, argv);
      expect(r.status).toBe(2);
    }
    expect(existsSync(userDir(f, "alpha"))).toBe(true);
    const bundled = cli(f, ["skills", "remove", "plan-first", "--yes"]);
    expect(bundled.stderr).toContain("built into RA");
  });
});
