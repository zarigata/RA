// tui-skill-edit.test.ts — P9 TUI parity: "edit this skill".
// Board could edit a skill in place; the TUI could only read/inject.
// `e` / `/skills edit <name>` open $EDITOR on a labelled doc and save
// through the same core as Board (hash-bound, bundled/compat refusal,
// new secrets refuse un-echoed, imported annotated editedBy "tui").
// Hostile focus: cancel/unchanged/malformed/huge docs and every
// refusal leave the file byte-identical; editing runs/counts nothing.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  editSkillForTui, parseSkillEditDoc, serializeSkillEditDoc, skillViewDecision,
  SKILL_EDIT_DOC_CAP,
} from "../src/tui/native.ts";
import { renderSkillsOverlay, renderSkillViewOverlay } from "../src/tui/overlays.ts";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());

function fixture() {
  const root = tmpTracker.dir("ra-tui-skill-edit-");
  const home = join(root, "home");
  const proj = join(root, "proj");
  const bundled = join(root, "bundled");
  for (const d of [home, proj, bundled]) mkdirSync(d, { recursive: true });
  return { root, home, proj, bundled };
}
type F = ReturnType<typeof fixture>;

function writeSkill(skillsDir: string, name: string, o: { description?: string; whenToUse?: string; body?: string; extraFm?: string; manifest?: unknown } = {}): string {
  const dir = join(skillsDir, name);
  mkdirSync(dir, { recursive: true });
  const fm = [`name: ${name}`, `description: ${o.description ?? `Does ${name} things.`}`];
  if (o.whenToUse) fm.push(`when-to-use: ${o.whenToUse}`);
  if (o.extraFm) fm.push(o.extraFm);
  writeFileSync(join(dir, "SKILL.md"), `---\n${fm.join("\n")}\n---\n\n${o.body ?? `# ${name}\n\nBody of ${name}.\n`}`);
  if (o.manifest) writeFileSync(join(dir, ".ra-import.json"), JSON.stringify(o.manifest, null, 2));
  return dir;
}
const userSkills = (f: F) => join(f.home, ".ra", "skills");
const mdOf = (dir: string) => readFileSync(join(dir, "SKILL.md"), "utf-8");
const deps = (f: F, editor: (doc: string) => Promise<string | null>, extra: Record<string, unknown> = {}) => ({
  editor, home: f.home, bundledDir: f.bundled, ...extra,
});

describe("serialize/parse skill edit doc", () => {
  test("round-trips description, when, and a body containing --- lines", () => {
    const doc = serializeSkillEditDoc("bakery", {
      description: "Runs the rota.", whenToUse: "when planning",
      instructions: "Step one.\n---\nStep two.",
    });
    expect(doc).toContain("# Editing skill: bakery");
    const parsed = parseSkillEditDoc(doc);
    expect(parsed).toEqual({ ok: true, fields: { description: "Runs the rota.", whenToUse: "when planning", instructions: "Step one.\n---\nStep two." } });
  });
  test("empty when-to-use round-trips as cleared", () => {
    const parsed = parseSkillEditDoc(serializeSkillEditDoc("x", { description: "d", whenToUse: "", instructions: "i" }));
    expect(parsed.ok && parsed.fields.whenToUse).toBe("");
  });
  test("missing separator refuses by name", () => {
    const r = parseSkillEditDoc("Description: d\njust body\n");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("no --- line");
  });
  test("unlabelled line above separator refuses, never guesses", () => {
    const r = parseSkillEditDoc("Description: d\nsurprise line\n---\nbody");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("will not guess");
  });
  test("missing Description refuses; CRLF docs parse", () => {
    expect(parseSkillEditDoc("When to use: w\n---\nbody").ok).toBe(false);
    const r = parseSkillEditDoc("Description: d\r\nWhen to use: w\r\n---\r\nbody\r\n");
    expect(r).toEqual({ ok: true, fields: { description: "d", whenToUse: "w", instructions: "body" } });
  });
  test("huge doc refuses before parsing", () => {
    const r = parseSkillEditDoc("x".repeat(SKILL_EDIT_DOC_CAP + 1));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("most FeverBug will read back");
  });
});

describe("editSkillForTui (real core, fixture skills)", () => {
  test("user skill: editor fix saves, name + unknown frontmatter preserved", async () => {
    const f = fixture();
    const dir = writeSkill(userSkills(f), "spell-check", {
      description: "Checks spellling.", whenToUse: "Before publishing.",
      body: "# Spell\n\n1. Reed the text.\n", extraFm: "license: MIT",
    });
    let seen = "";
    const r = await editSkillForTui("spell-check", f.proj, deps(f, async (doc) => {
      seen = doc;
      return doc.replace("spellling", "spelling").replace("Reed", "Read");
    }));
    expect(seen).toContain("Description: Checks spellling.");
    expect(r).toMatchObject({ ok: true, changed: true });
    const md = mdOf(dir);
    expect(md).toContain("name: spell-check");
    expect(md).toContain("description: Checks spelling.");
    expect(md).toContain("license: MIT");
    expect(md).toContain("1. Read the text.");
  });

  test("bundled skill refuses before the editor ever opens", async () => {
    const f = fixture();
    const dir = writeSkill(f.bundled, "built-in", {});
    const before = mdOf(dir);
    let opened = false;
    const r = await editSkillForTui("built-in", f.proj, deps(f, async (doc) => { opened = true; return doc; }));
    expect(opened).toBe(false);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("bundled");
    expect(mdOf(dir)).toBe(before);
  });

  test("cancel (editor null) and editor throw change nothing", async () => {
    const f = fixture();
    const dir = writeSkill(userSkills(f), "keep-me", {});
    const before = mdOf(dir);
    const cancel = await editSkillForTui("keep-me", f.proj, deps(f, async () => null));
    expect(cancel).toMatchObject({ ok: true, changed: false });
    const boom = await editSkillForTui("keep-me", f.proj, deps(f, async () => { throw new Error("no editor"); }));
    expect(boom).toMatchObject({ ok: true, changed: false });
    expect(mdOf(dir)).toBe(before);
  });

  test("unchanged doc (verbatim and whitespace-only) saves nothing", async () => {
    const f = fixture();
    const dir = writeSkill(userSkills(f), "same", {});
    const before = mdOf(dir);
    const verbatim = await editSkillForTui("same", f.proj, deps(f, async (doc) => doc));
    expect(verbatim).toMatchObject({ ok: true, changed: false });
    const padded = await editSkillForTui("same", f.proj, deps(f, async (doc) => `${doc}\n\n`));
    expect(padded).toMatchObject({ ok: true, changed: false });
    expect(mdOf(dir)).toBe(before);
  });

  test("malformed edited doc changes nothing", async () => {
    const f = fixture();
    const dir = writeSkill(userSkills(f), "fragile", {});
    const before = mdOf(dir);
    const r = await editSkillForTui("fragile", f.proj, deps(f, async () => "no separator here"));
    expect(r.ok).toBe(false);
    expect(mdOf(dir)).toBe(before);
  });

  test("new secret value refuses, is never echoed, file byte-identical", async () => {
    const f = fixture();
    const dir = writeSkill(userSkills(f), "leaky", {});
    const before = mdOf(dir);
    const secret = "sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA";
    const r = await editSkillForTui("leaky", f.proj, deps(f, async (doc) => `${doc}\nUse ${secret} for calls.\n`));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toContain("secret");
      expect(r.message).not.toContain(secret);
    }
    expect(mdOf(dir)).toBe(before);
  });

  test("file changed on disk while editing: hash-bound save refuses", async () => {
    const f = fixture();
    const dir = writeSkill(userSkills(f), "raced", {});
    const r = await editSkillForTui("raced", f.proj, deps(f, async (doc) => {
      writeFileSync(join(dir, "SKILL.md"), mdOf(dir).replace("Body of raced.", "Someone else edited."));
      return doc.replace("Body of raced.", "My edit.");
    }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("changed on disk");
    expect(mdOf(dir)).toContain("Someone else edited.");
    expect(mdOf(dir)).not.toContain("My edit.");
  });

  test("busy turn refuses the save, file byte-identical", async () => {
    const f = fixture();
    const dir = writeSkill(userSkills(f), "busy-one", {});
    const before = mdOf(dir);
    const r = await editSkillForTui("busy-one", f.proj, deps(f, async (doc) => doc.replace("Body", "New body"), { busy: () => true }));
    expect(r.ok).toBe(false);
    expect(mdOf(dir)).toBe(before);
  });

  test("unknown and malformed names refuse without opening the editor", async () => {
    const f = fixture();
    let opened = false;
    const editor = async (doc: string) => { opened = true; return doc; };
    expect((await editSkillForTui("nope", f.proj, deps(f, editor))).ok).toBe(false);
    expect((await editSkillForTui("../etc/passwd", f.proj, deps(f, editor))).ok).toBe(false);
    expect((await editSkillForTui("x".repeat(65), f.proj, deps(f, editor))).ok).toBe(false);
    expect(opened).toBe(false);
  });

  test("imported skill edit annotates editedBy tui, hashes not re-stamped", async () => {
    const f = fixture();
    const manifest = {
      kind: "ra-skill-import", version: 1, name: "imported-one",
      source: "https://skills.example.com/imported-one", sourceKind: "url",
      importedAt: "2026-12-01T00:00:00.000Z", untrusted: true, scripts: [],
      files: [{ path: "SKILL.md", sha256: "deadbeef", bytes: 1 }],
    };
    const dir = writeSkill(userSkills(f), "imported-one", { manifest });
    const r = await editSkillForTui("imported-one", f.proj, deps(f, async (doc) => doc.replace("Body", "Edited body")));
    expect(r).toMatchObject({ ok: true, changed: true });
    const after = JSON.parse(readFileSync(join(dir, ".ra-import.json"), "utf-8"));
    expect(after.editedBy).toBe("tui");
    expect(after.editCount).toBe(1);
    expect(after.files[0].sha256).toBe("deadbeef");
  });

  test("missing core exports degrade to a named unavailable, never a crash", async () => {
    const f = fixture();
    const r = await editSkillForTui("whatever", f.proj, deps(f, async (doc) => doc, { importer: async () => ({}) }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("unavailable");
  });
});

describe("TUI edit affordances", () => {
  const style = { accent: (s: string) => s, strong: (s: string) => s, muted: (s: string) => s, bar: (s: string) => s };
  test("viewer decision: e edits, enter/q/esc unchanged", () => {
    expect(skillViewDecision({ type: "text", text: "e" })).toBe("edit");
    expect(skillViewDecision({ type: "text", text: "E" })).toBe("edit");
    expect(skillViewDecision({ type: "enter" })).toBe("inject");
    expect(skillViewDecision({ type: "text", text: "q" })).toBe("back");
    expect(skillViewDecision({ type: "text", text: "x" })).toBeNull();
  });
  test("skills list + viewer footers advertise e edit (desktop and narrow)", () => {
    const skills = [{ name: "bakery", description: "Rota.", source: "user" }];
    for (const w of [100, 42]) {
      const list = renderSkillsOverlay({ screenW: w, screenH: 24, style, skills, selected: 0 });
      // Narrow footer is the letters tier (v e n i p d) since the
      // / find slice; desktop keeps the words.
      expect(list.lines.join("\n")).toContain(w >= 92 ? "e edit" : "v e n i p d");
      const view = renderSkillViewOverlay({
        screenW: w, screenH: 24, style,
        skill: { name: "bakery", description: "Rota.", source: "user", body: "Step.", bodyChars: 5, bodyTruncated: false },
      });
      expect(view.lines.join("\n")).toContain("e edit");
    }
  });
  test("app wiring pins: e in list, edit in viewer, /skills edit command", () => {
    const app = readFileSync(join(import.meta.dir, "../src/tui/app.ts"), "utf-8");
    expect(app).toContain('parts[0] === "edit"');
    expect(app).toContain('d === "edit"');
    expect(app).toContain('editSkill(sk.name, { kind: "list"');
    expect(app).toContain("busy: () => busy");
  });
});
