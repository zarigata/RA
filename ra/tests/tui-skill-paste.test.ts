// tui-skill-paste.test.ts — P9 TUI parity: "add a skill by pasting".
// Board could add a skill from pasted SKILL.md text; the TUI could
// add from a link but not from text sent in chat/a forum. `p` /
// `/skills paste`: paste capture → the exact Board import core
// (preview kind:"paste" → one-time token → confirm/deny).
// Hostile focus: huge paste cap, escape-sequence paste un-echoed,
// empty paste, secret warning redacted, collision two-step +
// cancel-at-replace, busy, missing core, form keys, narrow render.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  emptySkillPasteForm, pasteSkillForTui, skillImportPreviewDecision,
  skillPasteFormKey, SKILL_PASTE_CAP_BYTES, type SkillImportPreviewView,
} from "../src/tui/native.ts";
import { nativeCommandEntries } from "../src/tui/palette.ts";
import {
  renderSkillImportPreviewOverlay, renderSkillPasteOverlay, renderSkillsOverlay,
} from "../src/tui/overlays.ts";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());

function fixture() {
  const root = tmpTracker.dir("ra-tui-skill-paste-");
  const home = join(root, "home");
  const proj = join(root, "proj");
  const bundled = join(root, "bundled");
  for (const d of [home, proj, bundled]) mkdirSync(d, { recursive: true });
  return { root, home, proj, bundled };
}
type F = ReturnType<typeof fixture>;

function skillMd(name: string, description = `Does ${name} things.`, body = `Body of ${name}.`): string {
  return `---\nname: ${name}\ndescription: ${description}\nwhen-to-use: When ${name} applies.\n---\n\n# ${name}\n\n${body}\n`;
}
const userSkill = (f: F, name: string) => join(f.home, ".ra", "skills", name, "SKILL.md");
const deps = (f: F, decide: (p: SkillImportPreviewView) => Promise<boolean>, extra: Record<string, unknown> = {}) => ({
  decide, home: f.home, bundledDir: f.bundled, ...extra,
});
const yes = async () => true;
const no = async () => false;

describe("paste capture form keys", () => {
  test("bracketed paste appends, tab flips target, backspace deletes", () => {
    let form = emptySkillPasteForm();
    form = skillPasteFormKey(form, { type: "paste", text: skillMd("alpha") }).form;
    expect(form.text).toContain("name: alpha");
    expect(form.target).toBe("user");
    form = skillPasteFormKey(form, { type: "tab" }).form;
    expect(form.target).toBe("project");
    form = skillPasteFormKey(form, { type: "tab" }).form;
    expect(form.target).toBe("user");
    const before = form.text.length;
    form = skillPasteFormKey(form, { type: "backspace" }).form;
    expect(form.text.length).toBe(before - 1);
    expect(emptySkillPasteForm("project").target).toBe("project");
  });
  test("enter on empty/whitespace refuses by name; enter with text is done; esc cancels", () => {
    const empty = skillPasteFormKey(emptySkillPasteForm(), { type: "enter" });
    expect(empty.action).toBe("none");
    expect(empty.form.error).toContain("Paste the whole SKILL.md text");
    const ws = skillPasteFormKey(
      skillPasteFormKey(emptySkillPasteForm(), { type: "paste", text: "  \n\t \n" }).form,
      { type: "enter" },
    );
    expect(ws.action).toBe("none");
    expect(ws.form.error).toContain("Paste the whole SKILL.md text");
    const done = skillPasteFormKey(
      skillPasteFormKey(emptySkillPasteForm(), { type: "paste", text: skillMd("alpha") }).form,
      { type: "enter" },
    );
    expect(done.action).toBe("done");
    expect(skillPasteFormKey(done.form, { type: "escape" }).action).toBe("cancel");
    expect(skillPasteFormKey(done.form, { type: "ctrl", name: "c" }).action).toBe("cancel");
  });
  test("huge paste is refused whole at the core byte cap, never unbounded or truncated", () => {
    const r = skillPasteFormKey(emptySkillPasteForm(), { type: "paste", text: "x".repeat(SKILL_PASTE_CAP_BYTES + 1) });
    expect(r.form.text).toBe("");
    expect(r.form.error).toContain("bigger than a skill file can be");
    // Multibyte text counts bytes, not characters.
    const mb = skillPasteFormKey(emptySkillPasteForm(), { type: "paste", text: "é".repeat(SKILL_PASTE_CAP_BYTES / 2 + 1) });
    expect(mb.form.text).toBe("");
    expect(mb.form.error).toContain("bigger than a skill file can be");
    // A second append that crosses the cap keeps the first paste intact.
    const first = skillPasteFormKey(emptySkillPasteForm(), { type: "paste", text: skillMd("alpha") }).form;
    const second = skillPasteFormKey(first, { type: "paste", text: "y".repeat(SKILL_PASTE_CAP_BYTES) });
    expect(second.form.text).toBe(first.text);
    expect(second.form.error).toContain("bigger than a skill file can be");
  });
  test("escape/control sequences in a paste are stripped, never stored raw", () => {
    const hostile = `\x1b[2J\x1b]0;pwned\x07${skillMd("alpha")}\x1b[31mred\x1b[0m\x00\x07`;
    const form = skillPasteFormKey(emptySkillPasteForm(), { type: "paste", text: hostile }).form;
    expect(form.text).not.toContain("\x1b");
    expect(form.text).not.toContain("pwned");
    expect(form.text).not.toContain("\x00");
    expect(form.text).toContain("name: alpha");
    expect(form.text).toContain("red");
  });
});

describe("paste round-trip (exact Board core, kind paste)", () => {
  test("preview describes plainly, installs nothing until y, then exact text lands with TUI provenance", async () => {
    const f = fixture();
    const seen: SkillImportPreviewView[] = [];
    const r = await pasteSkillForTui(skillMd("alpha", "Tidies alpha things."), f.proj, deps(f, async (p) => {
      seen.push(p);
      expect(existsSync(userSkill(f, "alpha"))).toBe(false);
      return true;
    }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.added).toBe(true);
    expect(r.name).toBe("alpha");
    expect(seen).toHaveLength(1);
    expect(seen[0]!.plainSummary).toContain("press y");
    expect(seen[0]!.plainSummary).not.toContain("button");
    expect(seen[0]!.sourcePlain).toContain("pasted by you just now");
    expect(seen[0]!.plainWarnings.join(" ")).toContain("untrusted");
    expect(readFileSync(userSkill(f, "alpha"), "utf-8")).toContain("Tidies alpha things.");
    const manifest = readFileSync(join(f.home, ".ra", "skills", "alpha", ".ra-import.json"), "utf-8");
    expect(manifest).toContain("pasted in the TUI");
    expect(manifest).not.toContain("pasted in the Board");
  });

  test("cancel at preview installs nothing and burns the token path", async () => {
    const f = fixture();
    const r = await pasteSkillForTui(skillMd("alpha"), f.proj, deps(f, no));
    expect(r.ok && !r.added).toBe(true);
    expect(existsSync(userSkill(f, "alpha"))).toBe(false);
  });

  test("project target lands in the project, not personal skills", async () => {
    const f = fixture();
    const r = await pasteSkillForTui(skillMd("alpha"), f.proj, deps(f, yes, { target: "project" }));
    expect(r.ok && r.added).toBe(true);
    expect(existsSync(join(f.proj, ".ra", "skills", "alpha", "SKILL.md"))).toBe(true);
    expect(existsSync(userSkill(f, "alpha"))).toBe(false);
  });

  test("collision needs the second replace preview; cancel there keeps the old skill", async () => {
    const f = fixture();
    const dir = join(f.home, ".ra", "skills", "alpha");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), skillMd("alpha", "The old alpha."));
    const seen: SkillImportPreviewView[] = [];
    let calls = 0;
    const r = await pasteSkillForTui(skillMd("alpha", "The new alpha."), f.proj, deps(f, async (p) => {
      seen.push(p);
      calls++;
      return calls === 1; // agree to replace preview, then cancel
    }));
    expect(r.ok && !r.added).toBe(true);
    expect(seen).toHaveLength(2);
    expect(seen[0]!.requiresForce).toBe(true);
    expect(seen[0]!.replacesPlain).toContain("replace");
    expect(seen[0]!.plainSummary).toContain("press y only if replacing");
    expect(seen[1]!.requiresForce).toBe(false);
    expect(readFileSync(userSkill(f, "alpha"), "utf-8")).toContain("The old alpha.");
  });

  test("collision replace confirmed twice installs the new skill; cancel at collision never force-previews", async () => {
    const f = fixture();
    const dir = join(f.home, ".ra", "skills", "alpha");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), skillMd("alpha", "The old alpha."));
    let calls = 0;
    const cancelled = await pasteSkillForTui(skillMd("alpha", "The new alpha."), f.proj, deps(f, async () => { calls++; return false; }));
    expect(cancelled.ok && !cancelled.added).toBe(true);
    expect(calls).toBe(1);
    expect(readFileSync(userSkill(f, "alpha"), "utf-8")).toContain("The old alpha.");
    const r = await pasteSkillForTui(skillMd("alpha", "The new alpha."), f.proj, deps(f, yes));
    expect(r.ok && r.added).toBe(true);
    expect(readFileSync(userSkill(f, "alpha"), "utf-8")).toContain("The new alpha.");
  });

  test("secret in pasted skill: preview warns and never shows the value", async () => {
    const f = fixture();
    const secret = "sk-" + "A".repeat(32);
    const seen: SkillImportPreviewView[] = [];
    const r = await pasteSkillForTui(
      skillMd("alpha", "Does alpha things.", `Use key ${secret} here.`),
      f.proj,
      deps(f, async (p) => { seen.push(p); return false; }),
    );
    expect(r.ok && !r.added).toBe(true);
    expect(seen[0]!.secretCount).toBeGreaterThan(0);
    expect(JSON.stringify(seen[0])).not.toContain(secret);
  });

  test("escape sequences are stripped before the core and never installed or echoed", async () => {
    const f = fixture();
    const hostile = `\x1b[2J${skillMd("alpha")}\x1b]8;;https://evil.test\x07link\x1b]8;;\x07\n`;
    const seen: SkillImportPreviewView[] = [];
    const r = await pasteSkillForTui(hostile, f.proj, deps(f, async (p) => { seen.push(p); return true; }));
    expect(r.ok && r.added).toBe(true);
    expect(JSON.stringify(seen[0])).not.toContain("\x1b");
    expect(JSON.stringify(seen[0])).not.toContain("evil.test");
    const installed = readFileSync(userSkill(f, "alpha"), "utf-8");
    expect(installed).not.toContain("\x1b");
    expect(installed).not.toContain("evil.test");
  });
});

describe("hostile pastes refuse by name, install nothing", () => {
  test("empty/whitespace and huge pastes refuse before any preview", async () => {
    const f = fixture();
    let calls = 0;
    const decide = async () => { calls++; return true; };
    expect((await pasteSkillForTui("   \n\t", f.proj, deps(f, decide))).ok).toBe(false);
    const huge = await pasteSkillForTui("x".repeat(SKILL_PASTE_CAP_BYTES + 1), f.proj, deps(f, decide));
    expect(huge.ok).toBe(false);
    expect(huge.message).toContain("a skill file can be at most");
    expect(calls).toBe(0);
  });
  test("non-skill text refuses via core validation", async () => {
    const f = fixture();
    const r = await pasteSkillForTui("just some words, no header at all", f.proj, deps(f, yes));
    expect(r.ok).toBe(false);
    expect(existsSync(userSkill(f, "alpha"))).toBe(false);
  });
  test("busy turn refuses before preview; missing core refuses by name", async () => {
    const f = fixture();
    let calls = 0;
    const busy = await pasteSkillForTui(skillMd("alpha"), f.proj, deps(f, async () => { calls++; return true; }, {
      busy: () => true,
    }));
    expect(busy.ok).toBe(false);
    expect(busy.message).toContain("working on something");
    expect(calls).toBe(0);
    const missing = await pasteSkillForTui(skillMd("alpha"), f.proj, deps(f, yes, {
      importer: async () => ({}),
    }));
    expect(missing.ok).toBe(false);
    expect(missing.message).toContain("BoardSkillImportManager");
    const throwing = await pasteSkillForTui(skillMd("alpha"), f.proj, deps(f, yes, {
      importer: async () => { throw new Error("boom"); },
    }));
    expect(throwing.ok).toBe(false);
    expect(throwing.message).toContain("skills importer unavailable");
  });
  test("decide throwing cancels and installs nothing; bad target refuses", async () => {
    const f = fixture();
    const r = await pasteSkillForTui(skillMd("alpha"), f.proj, deps(f, async () => { throw new Error("boom"); }));
    expect(r.ok && !r.added).toBe(true);
    expect(existsSync(userSkill(f, "alpha"))).toBe(false);
    const bad = await pasteSkillForTui(skillMd("alpha"), f.proj, deps(f, yes, { target: "everywhere" }));
    expect(bad.ok).toBe(false);
  });
  test("preview keys: y adds, enter never adds (shared untrusted guard)", () => {
    expect(skillImportPreviewDecision({ type: "text", text: "y" })).toBe("add");
    expect(skillImportPreviewDecision({ type: "enter" })).toBeNull();
    expect(skillImportPreviewDecision({ type: "escape" })).toBe("cancel");
  });
});

describe("rendering", () => {
  const style = { accent: (s: string) => s, strong: (s: string) => s, muted: (s: string) => s, bar: (s: string) => s };
  test("capture step renders desktop and narrow, counts pasted bytes/lines", () => {
    const form = skillPasteFormKey(emptySkillPasteForm(), { type: "paste", text: skillMd("alpha", "Tidies alpha things.") }).form;
    const wide = renderSkillPasteOverlay({ screenW: 100, screenH: 30, style, form }).join("\n");
    expect(wide).toContain("Add a skill by pasting");
    expect(wide).toContain("your personal skills");
    expect(wide).toContain("enter check it");
    expect(wide).toContain("bytes");
    expect(wide).toContain("name: alpha");
    const narrow = renderSkillPasteOverlay({ screenW: 44, screenH: 24, style, form: { ...form, target: "project" } });
    for (const line of narrow) expect(line.length).toBeLessThanOrEqual(44);
    expect(narrow.join("\n")).toContain("only this project");
    const empty = renderSkillPasteOverlay({ screenW: 100, screenH: 30, style, form: emptySkillPasteForm() }).join("\n");
    expect(empty).toContain("nothing pasted yet");
  });
  test("hostile form text renders without raw escapes", () => {
    const text = renderSkillPasteOverlay({
      screenW: 100, screenH: 30, style,
      form: { text: `\x1b[2J\x1b]0;pwned\x07${skillMd("alpha")}`, target: "user" },
    }).join("\n");
    expect(text).not.toContain("\x1b");
    expect(text).not.toContain("pwned");
  });
  test("paste preview reuses the import preview: pasted-by-you source, y/esc footer, narrow fits", () => {
    const preview: SkillImportPreviewView = {
      name: "alpha", plainName: "Alpha", plainSummary: "Adding “Alpha” to your personal skills — nothing is added until you press y.",
      plainDescription: "Tidies alpha things.", plainWhenToUse: "When alpha applies.",
      sourcePlain: "pasted by you just now", targetPlain: "your personal skills, for every project",
      target: "user", plainWarnings: ["RA did not write this skill and cannot vouch for it."],
      privateFile: false, secretCount: 0, requiresForce: false,
      sha256Short: "0123456789ab", bytes: 321, plainBodyPreview: "# alpha\n\nBody of alpha.", bodyTruncated: false,
      targetDir: "/home/someone/.ra/skills/alpha",
    };
    const wide = renderSkillImportPreviewOverlay({ screenW: 100, screenH: 36, style, preview }).join("\n");
    expect(wide).toContain("Came from: pasted by you just now.");
    expect(wide).toContain("y add the skill");
    const narrow = renderSkillImportPreviewOverlay({ screenW: 44, screenH: 24, style, preview });
    for (const line of narrow) expect(line.length).toBeLessThanOrEqual(44);
    expect(narrow.join("\n")).toContain("y add");
  });
  test("browser footer + palette advertise p paste / /skills paste", () => {
    const browser = renderSkillsOverlay({
      screenW: 120, screenH: 24, style,
      skills: [{ name: "alpha", description: "Does alpha things.", source: "user" }],
      selected: 0,
    }).lines.join("\n");
    expect(browser).toContain("p add by pasting");
    expect(browser).toContain("i add from link");
    expect(nativeCommandEntries().map((e) => e.label)).toContain("/skills paste");
  });
});
