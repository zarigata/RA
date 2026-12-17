// tests/tui-native-feverbug.test.ts — P12.5 slice 6: native TUI skill
// prose (ra/src/tui/native.ts) says FeverBug sourced from the BRAND
// registry, while compat stays byte-stable: ~/.ra + .ra/skills paths,
// skill doc format (Name:/Description:/When to use:/---), command
// names (/skills), and the pre-rebrand editor placeholder is still
// recognised on parse (never shown, never becomes instructions).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "../src/brand.ts";
import {
  createSkillForTui,
  emptySkillImportForm,
  emptySkillPasteForm,
  formatSkillsList,
  importSkillForTui,
  parseSkillEditDoc,
  parseSkillNewDoc,
  removeSkillForTui,
  serializeSkillEditDoc,
  serializeSkillNewDoc,
  skillImportFormKey,
  skillPasteFormKey,
  skillTrustLines,
  SKILL_EDIT_DOC_CAP,
  SKILL_IMPORT_URL_CAP,
  SKILL_NEW_DOC_CAP,
} from "../src/tui/native.ts";

const P = BRAND.proseName;
const STANDALONE_RA = /\bRA\b/;
const busy = () => true;
const decideNo = async () => false;

describe("P12.5 slice 6 native TUI prose", () => {
  test("prose is sourced from the BRAND registry, not hardcoded", () => {
    const src = readFileSync(join(import.meta.dir, "..", "src", "tui", "native.ts"), "utf8");
    expect(src).toContain('import { BRAND } from "../brand.ts"');
    expect(src).toContain("${BRAND.proseName}");
    // The only standalone-RA string literal left is the legacy
    // placeholder compat constant (recognised on parse, never shown).
    const literals = src.split("\n").filter((l) => STANDALONE_RA.test(l) && !l.trimStart().startsWith("//"));
    expect(literals).toHaveLength(1);
    expect(literals[0]).toContain("SKILL_NEW_PLACEHOLDER_LEGACY");
  });

  test("skills empty state says FeverBug, compat paths verbatim", () => {
    const out = formatSkillsList([]);
    expect(out).toContain(`Bundled skills ship with ${P};`);
    expect(out).toContain("~/.ra/skills/<name>/SKILL.md");
    expect(out).toContain("<project>/.ra/skills/<name>/SKILL.md");
    expect(out).not.toMatch(STANDALONE_RA);
  });

  test("trust lines say FeverBug (bundled / no record / imported+scripts)", () => {
    const bundled = skillTrustLines({ source: "bundled", usage: null }).join("\n");
    expect(bundled).toContain(`Built into ${P} — it shipped with ${P}`);
    const noRecord = skillTrustLines({ source: "user", usage: null }).join("\n");
    expect(noRecord).toContain(`not added through ${P}'s import`);
    const imported = skillTrustLines(
      {
        source: "user",
        imported: { source: "https://example.com/SKILL.md", importedAt: "2026-12-01T00:00:00Z", scripts: ["run.sh"] },
        usage: null,
      },
      { now: Date.parse("2026-12-17T00:00:00Z") },
    ).join("\n");
    expect(imported).toContain(`${P} never ran its scripts`);
    expect(imported).toContain(`${P} never ran them`);
    for (const out of [bundled, noRecord, imported]) expect(out).not.toMatch(STANDALONE_RA);
  });

  test("editor templates say FeverBug, doc format unchanged, round-trip parses", () => {
    const edit = serializeSkillEditDoc("demo", { description: "Does a thing", whenToUse: "When needed", instructions: "Step one." });
    expect(edit).toContain(`cancel — ${P} changes`);
    expect(edit).toContain("Description: Does a thing\nWhen to use: When needed\n---\nStep one.");
    expect(edit).not.toMatch(STANDALONE_RA);
    expect(parseSkillEditDoc(edit)).toEqual({
      ok: true,
      fields: { description: "Does a thing", whenToUse: "When needed", instructions: "Step one." },
    });

    const fresh = serializeSkillNewDoc({ title: "Demo", description: "Does a thing", whenToUse: "When needed" });
    expect(fresh).toContain(`cancel — ${P}\n`);
    expect(fresh).toContain(`# Write the steps ${P} should follow`);
    expect(fresh).toContain("Name: Demo\nDescription: Does a thing\nWhen to use: When needed\n---");
    expect(fresh).not.toMatch(STANDALONE_RA);
    // Untouched template creates nothing: placeholder is not instructions.
    const parsed = parseSkillNewDoc(fresh);
    expect(parsed.ok && parsed.fields.instructions).toBe("");
    // Pre-rebrand placeholder in an old saved template is still
    // recognised (compat) and likewise never becomes instructions.
    const legacy = fresh.replace(
      `# Write the steps ${P} should follow, in your own words. Delete this line.`,
      "# Write the steps RA should follow, in your own words. Delete this line.",
    );
    const parsedLegacy = parseSkillNewDoc(legacy);
    expect(parsedLegacy.ok && parsedLegacy.fields.instructions).toBe("");
  });

  test("edit/new parse refusals say FeverBug (hostile huge + malformed)", () => {
    const refusals = [
      parseSkillEditDoc("x".repeat(SKILL_EDIT_DOC_CAP + 1)),
      parseSkillEditDoc("Description: x"),
      parseSkillEditDoc("bogus line\n---\nbody"),
      parseSkillNewDoc("x".repeat(SKILL_NEW_DOC_CAP + 1)),
      parseSkillNewDoc("Name: x"),
      parseSkillNewDoc("bogus line\n---\nbody"),
    ];
    for (const r of refusals) {
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.message).toContain(P);
        expect(r.message).not.toMatch(STANDALONE_RA);
      }
    }
  });

  test("busy / invalid-name messages say FeverBug", async () => {
    const created = await createSkillForTui(
      { title: "Demo", description: "d", whenToUse: "" },
      "/tmp",
      { busy, editor: async () => null, decide: decideNo } as never,
    );
    expect(created.message).toContain(`${P} is working on something right now`);
    expect(created.message).toContain("then make the skill. Nothing was created.");

    const removedBusy = await removeSkillForTui("demo", "/tmp", { busy, decide: decideNo } as never);
    expect(removedBusy.message).toContain(`${P} is working on something right now`);
    const removedBad = await removeSkillForTui("!!bad name!!", "/tmp", { decide: decideNo } as never);
    expect(removedBad.message).toContain(`not a skill name ${P} can match — /skills lists them`);
    // Hostile name is never echoed back.
    expect(removedBad.message).not.toContain("!!bad");

    const importBusy = await importSkillForTui("https://example.com/SKILL.md", "/tmp", { busy, decide: decideNo } as never);
    expect(importBusy.message).toContain(`${P} is working on something right now`);
    for (const m of [created.message, removedBusy.message, removedBad.message, importBusy.message]) {
      expect(m).not.toMatch(STANDALONE_RA);
    }
  });

  test("import/paste form + refusal messages say FeverBug", async () => {
    const formEmpty = skillImportFormKey(emptySkillImportForm(), { type: "enter" });
    expect(formEmpty.form.error).toContain(`${P} checks it`);
    const formLong = skillImportFormKey(emptySkillImportForm("x".repeat(SKILL_IMPORT_URL_CAP)), { type: "text", text: "y" });
    expect(formLong.form.error).toContain(`longer than ${P} will follow (${SKILL_IMPORT_URL_CAP} characters)`);

    const empty = await importSkillForTui("", "/tmp", { decide: decideNo } as never);
    expect(empty.message).toContain(`${P} checks it`);
    const long = await importSkillForTui("x".repeat(SKILL_IMPORT_URL_CAP + 1), "/tmp", { decide: decideNo } as never);
    expect(long.message).toContain(`longer than ${P} will follow`);
    expect(long.message).not.toContain("xxxx");

    const pasteEmpty = skillPasteFormKey(emptySkillPasteForm(), { type: "enter" });
    expect(pasteEmpty.form.error).toContain(`${P} checks it`);

    for (const m of [formEmpty.form.error!, formLong.form.error!, empty.message, long.message, pasteEmpty.form.error!]) {
      expect(m).not.toMatch(STANDALONE_RA);
    }
  });
});
