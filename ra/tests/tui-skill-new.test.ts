// tui-skill-new.test.ts — P9 TUI parity: "make your own skill".
// Board + CLI could create a skill; the TUI could only list/read/edit.
// `n` / `/skills new`: plain-words form → $EDITOR instructions → the
// exact Board create core (preview → one-time token → confirm).
// Hostile focus: duplicate/bundled/project collisions, invalid/empty
// names, cancel at every step leaving no partial file, huge input,
// editor missing/fails, secrets refused un-echoed, narrow terminal.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createSkillForTui, emptySkillNewForm, parseSkillNewDoc, serializeSkillNewDoc,
  skillNewFormKey, skillNewPreviewDecision, SKILL_NEW_DOC_CAP, SKILL_NEW_FORM_CAPS,
  type SkillNewForm,
} from "../src/tui/native.ts";
import { renderSkillsOverlay, renderSkillNewOverlay, renderSkillNewPreviewOverlay } from "../src/tui/overlays.ts";
import { nativeCommandEntries } from "../src/tui/palette.ts";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());

function fixture() {
  const root = tmpTracker.dir("ra-tui-skill-new-");
  const home = join(root, "home");
  const proj = join(root, "proj");
  const bundled = join(root, "bundled");
  for (const d of [home, proj, bundled]) mkdirSync(d, { recursive: true });
  return { root, home, proj, bundled };
}
type F = ReturnType<typeof fixture>;

function writeSkill(skillsDir: string, name: string, body = `# ${name}\n\nBody of ${name}.\n`): string {
  const dir = join(skillsDir, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Does ${name} things.\n---\n\n${body}`);
  return dir;
}
const userSkills = (f: F) => join(f.home, ".ra", "skills");
const FIELDS = { title: "Check my spelling", description: "Checks spelling in my words.", whenToUse: "Before publishing." };
const fillDoc = (doc: string, instructions = "1. Read the text.\n2. List every misspelling.") =>
  doc.replace("# Write the steps FeverBug should follow, in your own words. Delete this line.", instructions);
const deps = (f: F, editor: (doc: string) => Promise<string | null>, extra: Record<string, unknown> = {}) => ({
  editor,
  decide: async () => true,
  home: f.home,
  bundledDir: f.bundled,
  ...extra,
});

describe("plain-words form reducer", () => {
  const type = (form: SkillNewForm, text: string) => skillNewFormKey(form, { type: "text", text }).form;
  const enter = (form: SkillNewForm) => skillNewFormKey(form, { type: "enter" });

  test("name → what it does → when (skippable) → done", () => {
    let form = emptySkillNewForm();
    form = type(form, "Check my spelling");
    let r = enter(form);
    expect(r.action).toBe("none");
    expect(r.form.step).toBe(1);
    form = type(r.form, "Checks spelling.");
    r = enter(form);
    expect(r.form.step).toBe(2);
    r = enter(r.form); // skip when-to-use
    expect(r.action).toBe("done");
    expect(r.form).toMatchObject({ title: "Check my spelling", description: "Checks spelling.", whenToUse: "" });
  });
  test("empty name and empty description refuse in plain words, stay on step", () => {
    const r0 = enter(emptySkillNewForm());
    expect(r0.action).toBe("none");
    expect(r0.form.step).toBe(0);
    expect(r0.form.error).toContain("Give the skill a name");
    const named = enter(type(emptySkillNewForm(), "Bakery rota")).form;
    const r1 = enter(named);
    expect(r1.form.step).toBe(1);
    expect(r1.form.error).toContain("what the skill does");
  });
  test("cancel at every step; backspace edits; prefill skips to step 2", () => {
    for (const step of [0, 1, 2] as const) {
      const form = { ...emptySkillNewForm(), step };
      expect(skillNewFormKey(form, { type: "escape" }).action).toBe("cancel");
      expect(skillNewFormKey(form, { type: "ctrl", name: "c" }).action).toBe("cancel");
    }
    const form = type(emptySkillNewForm(), "abc");
    expect(skillNewFormKey(form, { type: "backspace" }).form.title).toBe("ab");
    expect(emptySkillNewForm("  Bakery   rota ")).toMatchObject({ step: 1, title: "Bakery rota" });
    expect(emptySkillNewForm("").step).toBe(0);
  });
  test("huge paste is capped at the core field cap with a plain error; controls stripped", () => {
    const form = skillNewFormKey(emptySkillNewForm(), { type: "paste", text: "x".repeat(10_000) }).form;
    expect(form.title.length).toBe(SKILL_NEW_FORM_CAPS.title);
    expect(form.error).toContain("as long as this line can be");
    const ctrl = type(emptySkillNewForm(), "a\x1b[31mb\x07c");
    expect(ctrl.title).not.toContain("\x1b");
    expect(ctrl.title).not.toContain("\x07");
  });
});

describe("serialize/parse new-skill doc", () => {
  test("round-trips fields; untouched placeholder is not instructions", () => {
    const doc = serializeSkillNewDoc(FIELDS);
    expect(doc).toContain("Name: Check my spelling");
    const untouched = parseSkillNewDoc(doc);
    expect(untouched.ok && untouched.fields.instructions).toBe("");
    const filled = parseSkillNewDoc(fillDoc(doc, "Step one.\n---\nStep two."));
    expect(filled).toEqual({
      ok: true,
      fields: { ...FIELDS, instructions: "Step one.\n---\nStep two." },
    });
  });
  test("missing separator / Name / Description and unlabelled lines refuse by name", () => {
    expect(parseSkillNewDoc("Name: x\nbody").ok).toBe(false);
    const noName = parseSkillNewDoc("Description: d\n---\nbody");
    expect(noName.ok).toBe(false);
    if (!noName.ok) expect(noName.message).toContain("no Name: line");
    const noDesc = parseSkillNewDoc("Name: x\n---\nbody");
    expect(noDesc.ok).toBe(false);
    if (!noDesc.ok) expect(noDesc.message).toContain("no Description: line");
    const stray = parseSkillNewDoc("Name: x\nDescription: d\nsurprise\n---\nbody");
    expect(stray.ok).toBe(false);
    if (!stray.ok) expect(stray.message).toContain("will not guess");
  });
  test("huge doc refuses before parsing; CRLF parses", () => {
    const huge = parseSkillNewDoc("x".repeat(SKILL_NEW_DOC_CAP + 1));
    expect(huge.ok).toBe(false);
    if (!huge.ok) expect(huge.message).toContain("most FeverBug will read back");
    const crlf = parseSkillNewDoc("Name: x\r\nDescription: d\r\n---\r\nbody\r\n");
    expect(crlf.ok && crlf.fields.instructions).toBe("body");
  });
});

describe("createSkillForTui (real Board core, fixture skills)", () => {
  test("happy path: preview shown first, confirm creates exactly the previewed skill", async () => {
    const f = fixture();
    let preview: Record<string, unknown> | undefined;
    const r = await createSkillForTui(FIELDS, f.proj, deps(f, async (doc) => fillDoc(doc), {
      decide: async (p: Record<string, unknown>) => { preview = p; return true; },
    }));
    expect(preview?.name).toBe("check-my-spelling");
    expect(String(preview?.plainSummary)).toContain("Nothing is created until");
    expect(String(preview?.plainSummary)).toContain("press enter");
    expect(String(preview?.plainSummary)).not.toContain("button");
    expect(String(preview?.shadowPlain)).toContain("No skill called");
    expect(r).toMatchObject({ ok: true, created: true, name: "check-my-spelling" });
    const md = readFileSync(join(userSkills(f), "check-my-spelling", "SKILL.md"), "utf-8");
    expect(md).toContain("name: check-my-spelling");
    expect(md).toContain("description: Checks spelling in my words.");
    expect(md).toContain("when-to-use: Before publishing.");
    expect(md).toContain("2. List every misspelling.");
  });
  test("cancel at preview creates nothing and burns the token", async () => {
    const f = fixture();
    const r = await createSkillForTui(FIELDS, f.proj, deps(f, async (doc) => fillDoc(doc), {
      decide: async () => false,
    }));
    expect(r).toMatchObject({ ok: true, created: false });
    expect(existsSync(join(userSkills(f), "check-my-spelling"))).toBe(false);
    const boom = await createSkillForTui(FIELDS, f.proj, deps(f, async (doc) => fillDoc(doc), {
      decide: async () => { throw new Error("ui died"); },
    }));
    expect(boom).toMatchObject({ ok: true, created: false });
    expect(existsSync(join(userSkills(f), "check-my-spelling"))).toBe(false);
  });
  test("editor cancelled / missing / throws: nothing created", async () => {
    const f = fixture();
    for (const editor of [async () => null, async () => { throw new Error("no editor"); }]) {
      const r = await createSkillForTui(FIELDS, f.proj, deps(f, editor));
      expect(r).toMatchObject({ ok: true, created: false });
      if (r.ok) expect(r.message).toContain("no skill was created");
    }
    expect(existsSync(userSkills(f))).toBe(false);
  });
  test("template saved unchanged: empty instructions refuse, nothing created", async () => {
    const f = fixture();
    let decided = false;
    const r = await createSkillForTui(FIELDS, f.proj, deps(f, async (doc) => doc, {
      decide: async () => { decided = true; return true; },
    }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("instructions");
    expect(decided).toBe(false);
    expect(existsSync(join(userSkills(f), "check-my-spelling"))).toBe(false);
  });
  test("duplicate personal skill refuses, existing file byte-identical", async () => {
    const f = fixture();
    const dir = writeSkill(userSkills(f), "check-my-spelling");
    const before = readFileSync(join(dir, "SKILL.md"), "utf-8");
    let decided = false;
    const r = await createSkillForTui(FIELDS, f.proj, deps(f, async (doc) => fillDoc(doc), {
      decide: async () => { decided = true; return true; },
    }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("never overwrites");
    expect(decided).toBe(false);
    expect(readFileSync(join(dir, "SKILL.md"), "utf-8")).toBe(before);
  });
  test("bundled-name collision: preview says it covers the bundled copy; bundled untouched", async () => {
    const f = fixture();
    const dir = writeSkill(f.bundled, "check-my-spelling");
    const before = readFileSync(join(dir, "SKILL.md"), "utf-8");
    let shadow = "";
    const r = await createSkillForTui(FIELDS, f.proj, deps(f, async (doc) => fillDoc(doc), {
      decide: async (p: { shadowPlain: string }) => { shadow = p.shadowPlain; return true; },
    }));
    expect(shadow).toContain("cover it up");
    expect(r).toMatchObject({ ok: true, created: true, name: "check-my-spelling" });
    expect(readFileSync(join(dir, "SKILL.md"), "utf-8")).toBe(before);
    expect(existsSync(join(userSkills(f), "check-my-spelling", "SKILL.md"))).toBe(true);
  });
  test("project copy still wins: created personal copy is honestly not the one used here", async () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "check-my-spelling");
    let shadow = "";
    const r = await createSkillForTui(FIELDS, f.proj, deps(f, async (doc) => fillDoc(doc), {
      decide: async (p: { shadowPlain: string }) => { shadow = p.shadowPlain; return true; },
    }));
    expect(shadow).toContain("project skills win");
    expect(r).toMatchObject({ ok: true, created: true });
    if (r.ok) expect(r.message).toContain("keeps using the project one");
  });
  test("invalid and empty names refuse by name, nothing created", async () => {
    const f = fixture();
    const invalid = await createSkillForTui({ ...FIELDS, title: "!!!" }, f.proj, deps(f, async (doc) => fillDoc(doc)));
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.message).toContain("could not make a skill name");
    const empty = await createSkillForTui(FIELDS, f.proj, deps(f, async (doc) => fillDoc(doc).replace("Name: Check my spelling", "Name:")));
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.message).toContain("Give the skill a name");
    expect(existsSync(userSkills(f))).toBe(false);
  });
  test("secret in instructions refuses, is never echoed, nothing created", async () => {
    const f = fixture();
    const secret = "sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA";
    let decided = false;
    const r = await createSkillForTui(FIELDS, f.proj, deps(f, async (doc) => fillDoc(doc, `Use ${secret} for calls.`), {
      decide: async () => { decided = true; return true; },
    }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toContain("secret");
      expect(r.message).not.toContain(secret);
    }
    expect(decided).toBe(false);
    expect(existsSync(join(userSkills(f), "check-my-spelling"))).toBe(false);
  });
  test("huge instructions refuse at the core cap; busy refuses before the editor opens", async () => {
    const f = fixture();
    const huge = await createSkillForTui(FIELDS, f.proj, deps(f, async (doc) => fillDoc(doc, "step ".repeat(3_000))));
    expect(huge.ok).toBe(false);
    if (!huge.ok) expect(huge.message).toContain("too long");
    let opened = false;
    const busy = await createSkillForTui(FIELDS, f.proj, deps(f, async (doc) => { opened = true; return fillDoc(doc); }, {
      busy: () => true,
    }));
    expect(busy.ok).toBe(false);
    expect(opened).toBe(false);
    expect(existsSync(join(userSkills(f), "check-my-spelling"))).toBe(false);
  });
  test("raced creation between preview and confirm refuses, other copy untouched", async () => {
    const f = fixture();
    const r = await createSkillForTui(FIELDS, f.proj, deps(f, async (doc) => fillDoc(doc), {
      decide: async () => { writeSkill(userSkills(f), "check-my-spelling", "# theirs\n"); return true; },
    }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("never overwrites");
    expect(readFileSync(join(userSkills(f), "check-my-spelling", "SKILL.md"), "utf-8")).toContain("# theirs");
  });
  test("shadow changed between preview and confirm refuses, nothing created", async () => {
    const f = fixture();
    const r = await createSkillForTui(FIELDS, f.proj, deps(f, async (doc) => fillDoc(doc), {
      decide: async () => { writeSkill(join(f.proj, ".ra", "skills"), "check-my-spelling"); return true; },
    }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("since the preview");
    expect(existsSync(join(userSkills(f), "check-my-spelling"))).toBe(false);
  });
  test("missing core exports degrade to a named unavailable, never a crash", async () => {
    const f = fixture();
    const r = await createSkillForTui(FIELDS, f.proj, deps(f, async (doc) => fillDoc(doc), {
      importer: async () => ({}),
    }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("unavailable");
  });
  test("fields edited in the editor doc are the fields created", async () => {
    const f = fixture();
    const r = await createSkillForTui(FIELDS, f.proj, deps(f, async (doc) =>
      fillDoc(doc.replace("Name: Check my spelling", "Name: Bakery rota").replace("Description: Checks spelling in my words.", "Description: Plans the bakery rota."))));
    expect(r).toMatchObject({ ok: true, created: true, name: "bakery-rota" });
    expect(readFileSync(join(userSkills(f), "bakery-rota", "SKILL.md"), "utf-8")).toContain("Plans the bakery rota.");
  });
});

describe("TUI new-skill affordances", () => {
  const style = { accent: (s: string) => s, strong: (s: string) => s, muted: (s: string) => s, bar: (s: string) => s };
  test("preview decision: enter/y create, esc/n cancel", () => {
    expect(skillNewPreviewDecision({ type: "enter" })).toBe("create");
    expect(skillNewPreviewDecision({ type: "text", text: "y" })).toBe("create");
    expect(skillNewPreviewDecision({ type: "escape" })).toBe("cancel");
    expect(skillNewPreviewDecision({ type: "text", text: "n" })).toBe("cancel");
    expect(skillNewPreviewDecision({ type: "text", text: "x" })).toBeNull();
  });
  test("form + preview render plain words on desktop and narrow; error shown", () => {
    for (const w of [100, 42]) {
      const form = renderSkillNewOverlay({
        screenW: w, screenH: 24, style,
        form: { step: 1, title: "Check my spelling", description: "", whenToUse: "", error: "Say what the skill does in one line." },
      }).join("\n");
      expect(form).toContain("Make your own skill");
      expect(form).toContain("What does it do?");
      expect(form).toContain("esc cancel");
      const preview = renderSkillNewPreviewOverlay({
        screenW: w, screenH: 24, style,
        preview: {
          name: "check-my-spelling",
          plainSummary: "Make the “Check my spelling” skill? Nothing is created until you confirm.",
          shadowPlain: "No skill called “Check my spelling” exists yet.",
          plainWarnings: ["Creating the skill runs nothing."],
          targetPath: "/home/x/.ra/skills/check-my-spelling/SKILL.md",
        },
      }).join("\n");
      expect(preview).toContain(w >= 56 ? "nothing is created yet" : "Make this skill?");
      expect(preview).toContain("enter make");
      expect(preview).toContain("esc cancel");
    }
  });
  test("skills list advertises n new (desktop, narrow, and empty state)", () => {
    const skills = [{ name: "bakery", description: "Rota.", source: "user" }];
    for (const w of [100, 42]) {
      // Narrow footer is the letters tier (v e n i p d) since the
      // / find slice; desktop keeps the words.
      expect(renderSkillsOverlay({ screenW: w, screenH: 24, style, skills, selected: 0 }).lines.join("\n")).toContain(w >= 92 ? "n new" : "v e n i p d");
    }
    const empty = renderSkillsOverlay({ screenW: 100, screenH: 24, style, skills: [], selected: 0 }).lines.join("\n");
    expect(empty).toContain("Press n to make your own skill");
  });
  test("palette + app wiring pins: /skills new, n key, preview modal, viewer landing", () => {
    expect(nativeCommandEntries().map((e) => e.label)).toContain("/skills new");
    const app = readFileSync(join(import.meta.dir, "../src/tui/app.ts"), "utf-8");
    expect(app).toContain('parts[0] === "new"');
    expect(app).toContain("openSkillNew({ skills: modal.skills");
    expect(app).toContain('kind: "skillnewpreview"');
    expect(app).toContain("await openSkillView(r.name");
    expect(app).toContain("busy: () => busy");
  });
});
