// tui-skill-remove.test.ts — P9 TUI parity: "remove this skill".
// Board + CLI could remove a skill with a preview; the TUI could only
// list/read/edit/make. `d` / `/skills remove`: the exact Board remove
// core (preview → one-time token → confirm/deny). Hostile focus:
// bundled lock, unknown/bad/path-like names, origin pick, shadow
// reveal, cancel + enter-never-removes, changed-since-preview, busy,
// missing core, narrow terminal.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  removeSkillForTui, skillRemovePreviewDecision, skillViewDecision,
  type SkillRemovePreviewView,
} from "../src/tui/native.ts";
import { renderSkillsOverlay, renderSkillRemovePreviewOverlay, renderSkillViewOverlay } from "../src/tui/overlays.ts";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());

function fixture() {
  const root = tmpTracker.dir("ra-tui-skill-remove-");
  const home = join(root, "home");
  const proj = join(root, "proj");
  const bundled = join(root, "bundled");
  for (const d of [home, proj, bundled]) mkdirSync(d, { recursive: true });
  return { root, home, proj, bundled };
}
type F = ReturnType<typeof fixture>;

function writeSkill(skillsDir: string, name: string, description = `Does ${name} things.`): string {
  const dir = join(skillsDir, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nBody of ${name}.\n`);
  return dir;
}
const userSkills = (f: F) => join(f.home, ".ra", "skills");
const projSkills = (f: F) => join(f.proj, ".ra", "skills");
const deps = (f: F, decide: (p: SkillRemovePreviewView) => Promise<boolean>, extra: Record<string, unknown> = {}) => ({
  decide, home: f.home, bundledDir: f.bundled, ...extra,
});
const yes = async () => true;
const no = async () => false;

describe("preview decision keys (destructive guard)", () => {
  test("y removes; esc/n/ctrl+c keeps; enter deliberately does nothing", () => {
    expect(skillRemovePreviewDecision({ type: "text", text: "y" })).toBe("remove");
    expect(skillRemovePreviewDecision({ type: "text", text: "Y" })).toBe("remove");
    expect(skillRemovePreviewDecision({ type: "escape" })).toBe("cancel");
    expect(skillRemovePreviewDecision({ type: "text", text: "n" })).toBe("cancel");
    expect(skillRemovePreviewDecision({ type: "ctrl", name: "c" })).toBe("cancel");
    expect(skillRemovePreviewDecision({ type: "enter" })).toBeNull();
    expect(skillRemovePreviewDecision({ type: "text", text: "d" })).toBeNull();
    expect(skillRemovePreviewDecision({ type: "down" })).toBeNull();
  });
  test("viewer d removes (preview first); other keys unchanged", () => {
    expect(skillViewDecision({ type: "text", text: "d" })).toBe("remove");
    expect(skillViewDecision({ type: "text", text: "D" })).toBe("remove");
    expect(skillViewDecision({ type: "enter" })).toBe("inject");
    expect(skillViewDecision({ type: "text", text: "e" })).toBe("edit");
  });
});

describe("removeSkillForTui via the Board core", () => {
  test("preview is plain + exact; y removes exactly that folder, sibling stays", async () => {
    const f = fixture();
    const dir = writeSkill(userSkills(f), "alpha", "Tidies alpha things.");
    const sibling = writeSkill(userSkills(f), "beta");
    let seen: SkillRemovePreviewView | undefined;
    const r = await removeSkillForTui("alpha", f.proj, deps(f, async (p) => { seen = p; return true; }, { origin: "user" }));
    expect(r.ok && r.removed).toBe(true);
    if (r.ok) expect(r.message).toContain("Removed");
    expect(seen?.summary).toContain("Remove this skill?");
    expect(seen?.summary).toContain("press y");
    expect(seen?.summary).not.toContain("button below");
    expect(seen?.livesPlain).toContain("every project");
    expect(seen?.shadowPlain).toContain("no other copy underneath");
    expect(seen?.dir).toBe(dir);
    expect(seen?.fileCount).toBeGreaterThanOrEqual(1);
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(join(sibling, "SKILL.md"))).toBe(true);
  });

  test("cancel removes nothing and says kept; token burned (second run re-previews)", async () => {
    const f = fixture();
    const dir = writeSkill(userSkills(f), "alpha");
    const r = await removeSkillForTui("alpha", f.proj, deps(f, no, { origin: "user" }));
    expect(r).toMatchObject({ ok: true, removed: false });
    if (r.ok) expect(r.message).toContain("Nothing was removed");
    expect(existsSync(join(dir, "SKILL.md"))).toBe(true);
    const r2 = await removeSkillForTui("alpha", f.proj, deps(f, yes, { origin: "user" }));
    expect(r2.ok && r2.removed).toBe(true);
    expect(existsSync(dir)).toBe(false);
  });

  test("origin pick: project copy goes, personal copy underneath is revealed and stays", async () => {
    const f = fixture();
    const proj = writeSkill(projSkills(f), "alpha", "Project alpha.");
    const user = writeSkill(userSkills(f), "alpha", "Personal alpha.");
    let seen: SkillRemovePreviewView | undefined;
    const r = await removeSkillForTui("alpha", f.proj, deps(f, async (p) => { seen = p; return true; }, { origin: "project" }));
    expect(r.ok && r.removed).toBe(true);
    expect(seen?.livesPlain).toContain("this project only");
    expect(seen?.shadowPlain).toContain("reveals it");
    if (r.ok) expect(r.message).toContain("now the one FeverBug uses");
    expect(existsSync(proj)).toBe(false);
    expect(existsSync(join(user, "SKILL.md"))).toBe(true);
  });

  test("bundled refuses by name before any preview; decide never runs", async () => {
    const f = fixture();
    writeSkill(f.bundled, "core-skill");
    let decided = false;
    const r = await removeSkillForTui("core-skill", f.proj, deps(f, async () => { decided = true; return true; }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("built into FeverBug");
    expect(decided).toBe(false);
    expect(existsSync(join(f.bundled, "core-skill", "SKILL.md"))).toBe(true);
  });

  test("unknown, path-like, huge and bad-origin refuse without echoing the input", async () => {
    const f = fixture();
    writeSkill(userSkills(f), "alpha");
    for (const name of ["nope", "../alpha", "/etc/passwd", "a".repeat(500), ""]) {
      const r = await removeSkillForTui(name, f.proj, deps(f, yes));
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.message).toContain("Nothing was removed");
        if (name.length > 3) expect(r.message).not.toContain(name);
      }
    }
    const badOrigin = await removeSkillForTui("alpha", f.proj, deps(f, yes, { origin: "bundled" }));
    expect(badOrigin.ok).toBe(false);
    expect(existsSync(join(userSkills(f), "alpha", "SKILL.md"))).toBe(true);
  });

  test("changed since preview removes nothing (identity-bound confirm)", async () => {
    const f = fixture();
    const dir = writeSkill(userSkills(f), "alpha");
    const r = await removeSkillForTui("alpha", f.proj, deps(f, async () => {
      writeFileSync(join(dir, "SKILL.md"), "---\nname: alpha\ndescription: Changed mid-preview.\n---\n\nNew body.\n");
      return true;
    }, { origin: "user" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("changed since the preview");
    expect(readFileSync(join(dir, "SKILL.md"), "utf8")).toContain("Changed mid-preview");
  });

  test("busy refuses before preview; missing/throwing core names itself, removes nothing", async () => {
    const f = fixture();
    const dir = writeSkill(userSkills(f), "alpha");
    let decided = false;
    const busy = await removeSkillForTui("alpha", f.proj, deps(f, async () => { decided = true; return true; }, { busy: () => true }));
    expect(busy.ok).toBe(false);
    expect(decided).toBe(false);
    const missing = await removeSkillForTui("alpha", f.proj, deps(f, yes, { importer: async () => ({}) }));
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.message).toContain("no BoardSkillRemoveManager export");
    const throwing = await removeSkillForTui("alpha", f.proj, deps(f, yes, {
      importer: async () => { throw new Error("boom"); },
    }));
    expect(throwing.ok).toBe(false);
    if (!throwing.ok) expect(throwing.message).toContain("skills remover unavailable");
    expect(existsSync(join(dir, "SKILL.md"))).toBe(true);
  });

  test("decide throwing keeps the skill (fail-closed)", async () => {
    const f = fixture();
    const dir = writeSkill(userSkills(f), "alpha");
    const r = await removeSkillForTui("alpha", f.proj, deps(f, async () => { throw new Error("ui died"); }, { origin: "user" }));
    expect(r).toMatchObject({ ok: true, removed: false });
    expect(existsSync(join(dir, "SKILL.md"))).toBe(true);
  });
});

describe("renderSkillRemovePreviewOverlay", () => {
  const style = { accent: (s: string) => s, strong: (s: string) => s, muted: (s: string) => s, bar: (s: string) => s };
  const preview = {
    plainName: "Alpha", summary: "Remove this skill? RA will forget how to do this. Nothing is removed until you press y.",
    plainDescription: "Tidies alpha things.", livesPlain: "in your personal skills, for every project",
    shadowPlain: "There is no other copy underneath. Removing this one means RA forgets it entirely.",
    usagePlain: "Never used yet, so there is no usage history to keep.",
    plainWarnings: ["Only this one skill folder is deleted."],
    privateFile: false, dir: "/home/x/.ra/skills/alpha", fileCount: 1, totalBytes: 123,
  };
  test("desktop: summary, shadow, usage, exact folder, y/esc footer", () => {
    const lines = renderSkillRemovePreviewOverlay({ screenW: 100, screenH: 30, style, preview });
    const text = lines.join("\n");
    expect(text).toContain("Remove this skill? — nothing is removed yet");
    expect(text).toContain("no other copy underneath");
    expect(text).toContain("/home/x/.ra/skills/alpha");
    expect(text).toContain("y remove the skill · esc keep it");
    expect(lines.length).toBeLessThanOrEqual(30);
  });
  test("narrow: every line fits, footer pinned, no enter-to-remove wording", () => {
    const lines = renderSkillRemovePreviewOverlay({ screenW: 40, screenH: 20, style, preview });
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(40);
    expect(lines[lines.length - 1]).toContain("y remove · esc keep");
    expect(lines.join("\n")).not.toContain("enter remove");
  });
  test("browser + viewer footers advertise d remove", () => {
    const browser = renderSkillsOverlay({
      screenW: 100, screenH: 24, style, selected: 0,
      skills: [{ name: "alpha", description: "Tidies.", source: "user" }],
    }).lines.join("\n");
    expect(browser).toContain("d remove");
    const view = renderSkillViewOverlay({
      screenW: 100, screenH: 24, style,
      skill: { name: "alpha", description: "Tidies.", source: "user", body: "Body.", bodyChars: 5, bodyTruncated: false },
    }).lines.join("\n");
    expect(view).toContain("d remove");
  });
});
