// tests/board-skills-edit.test.ts — P9 queue: Board "Edit this skill".
// Board could use/read/import/remove/make skills but not edit one.
// Load+save are name-only, winning RA-owned copy only, name fixed,
// hash-bound atomic save, unknown frontmatter preserved. Critical:
// starter never round-trips hidden secret values (locked + crafted
// save refuses, file byte-identical); advanced may preserve/remove
// existing secret-looking text, never introduce a new one. Imported
// edits annotate provenance without re-stamping pristine. Editing
// counts nothing. No network, no models (daemon auth test is
// loopback-only).

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadBoardSkillEdit,
  rebuildSkillMarkdown,
  saveBoardSkillEdit,
} from "../src/server/board-skills-edit.ts";
import { BOARD_API_ROUTES, handleBoardApi, renderPalette, renderSkillsRegistry } from "../src/server/web.ts";
import { ROUTE_BODY_CAPS, startDaemon } from "../src/server/daemon.ts";
import { readImportManifest, sha256Hex, skillProvenance } from "../src/skills-provenance.ts";

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ra-board-skill-edit-"));
  tmpDirs.push(root);
  const home = join(root, "home");
  const proj = join(root, "proj");
  const bundled = join(root, "bundled");
  for (const d of [home, proj, bundled]) mkdirSync(d, { recursive: true });
  return { root, home, proj, bundled };
}
type F = ReturnType<typeof fixture>;
const opts = (f: F) => ({ cwd: f.proj, home: f.home, bundledDir: f.bundled });

function writeSkill(
  skillsDir: string,
  name: string,
  o: { description?: string; whenToUse?: string; body?: string; extraFm?: string; manifest?: unknown } = {},
): string {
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
const projSkills = (f: F) => join(f.proj, ".ra", "skills");
const mdOf = (dir: string) => readFileSync(join(dir, "SKILL.md"), "utf-8");

function loadOk(f: F, name: string, mode: "starter" | "advanced" = "starter") {
  const out = loadBoardSkillEdit({ name, mode }, opts(f));
  if (!out.ok) throw new Error(`load failed: ${out.error} ${out.message}`);
  return out.value;
}
function save(f: F, payload: Record<string, unknown>) {
  return saveBoardSkillEdit(payload, opts(f));
}

describe("loadBoardSkillEdit / saveBoardSkillEdit", () => {
  test("user skill: load exact fields, save fixes typo, name + unknown frontmatter preserved", () => {
    const f = fixture();
    const dir = writeSkill(userSkills(f), "spell-check", {
      description: "Checks spellling.",
      whenToUse: "Before publishing.",
      body: "# Spell\n\n1. Reed the text: $ARGUMENTS\n",
      extraFm: "license: MIT\nx-custom: keep-me\n# a comment",
    });
    const v = loadOk(f, "spell-check");
    expect(v.editable).toBe(true);
    expect(v.source).toBe("user");
    expect(v.description).toBe("Checks spellling.");
    expect(v.whenToUse).toBe("Before publishing.");
    expect(v.instructions).toContain("Reed the text");
    expect(v.baseSha256).toBe(sha256Hex(mdOf(dir)));
    const out = save(f, {
      name: "spell-check", mode: "starter", baseSha256: v.baseSha256,
      description: "Checks spelling.", whenToUse: "",
      instructions: "# Spell\n\n1. Read the text: $ARGUMENTS\n2. List fixes.",
    });
    expect(out.ok).toBe(true);
    const md = mdOf(dir);
    expect(md).toContain("name: spell-check");
    expect(md).toContain("description: Checks spelling.");
    expect(md).not.toContain("when-to-use:");
    expect(md).toContain("license: MIT");
    expect(md).toContain("x-custom: keep-me");
    expect(md).toContain("# a comment");
    expect(md).toContain("Read the text");
    if (out.ok) {
      expect(out.value.plainMessage).toContain("Saved");
      expect(out.value.message).toContain("counts as no use");
    }
    // Reload sees the new words (refreshed card/viewer source).
    expect(loadOk(f, "spell-check").description).toBe("Checks spelling.");
  });

  test("precedence: project copy edited, user + bundled copies untouched", () => {
    const f = fixture();
    const bDir = writeSkill(f.bundled, "dup", { body: "bundled body" });
    const uDir = writeSkill(userSkills(f), "dup", { body: "user body" });
    const pDir = writeSkill(projSkills(f), "dup", { body: "project body" });
    const v = loadOk(f, "dup");
    expect(v.source).toBe("project");
    expect(v.instructions).toContain("project body");
    const out = save(f, { name: "dup", mode: "starter", baseSha256: v.baseSha256, description: "Project dup.", instructions: "project body v2" });
    expect(out.ok).toBe(true);
    expect(mdOf(pDir)).toContain("project body v2");
    expect(mdOf(uDir)).toContain("user body");
    expect(mdOf(bDir)).toContain("bundled body");
  });

  test("bundled: load locked with make-your-own guidance; crafted save refuses, file identical", () => {
    const f = fixture();
    const dir = writeSkill(f.bundled, "built-in", { body: "bundled words" });
    const before = mdOf(dir);
    const v = loadOk(f, "built-in");
    expect(v.editable).toBe(false);
    expect(v.plainLockReason).toContain("built into FeverBug");
    expect(v.plainLockReason).toContain("Make your own skill");
    expect(v.instructions).toBeUndefined();
    expect(v.baseSha256).toBeUndefined();
    const out = save(f, { name: "built-in", mode: "advanced", baseSha256: sha256Hex(before), description: "Hacked.", instructions: "hacked" });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toBe("skill_edit_locked");
    expect(mdOf(dir)).toBe(before);
  });

  test("compat + symlink copies refuse by name, never written", () => {
    const f = fixture();
    const compatDir = writeSkill(join(f.home, ".claude", "skills"), "compat-one", { body: "compat words" });
    const v = loadOk(f, "compat-one", "advanced");
    expect(v.editable).toBe(false);
    expect(v.lockReason).toContain("compat folder");
    const before = mdOf(compatDir);
    expect(save(f, { name: "compat-one", mode: "advanced", baseSha256: sha256Hex(before), description: "X.", instructions: "x" }).ok).toBe(false);
    expect(mdOf(compatDir)).toBe(before);

    const realDir = writeSkill(join(f.root, "elsewhere"), "linked-one", { body: "linked words" });
    mkdirSync(userSkills(f), { recursive: true });
    symlinkSync(realDir, join(userSkills(f), "linked-one"));
    const lv = loadOk(f, "linked-one", "advanced");
    expect(lv.editable).toBe(false);
    expect(lv.lockReason).toContain("symlink");
    const lBefore = mdOf(realDir);
    expect(save(f, { name: "linked-one", mode: "advanced", baseSha256: sha256Hex(lBefore), description: "X.", instructions: "x" }).ok).toBe(false);
    expect(mdOf(realDir)).toBe(lBefore);
  });

  test("SECRET critical: starter locks, exact fields withheld, crafted starter save cannot overwrite", () => {
    const f = fixture();
    const secret = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
    const dir = writeSkill(userSkills(f), "leaky", {
      description: "Uses a key.",
      body: `# Leaky\n\nUse ${secret} for the call.\nThe password is hunter2secret.\n`,
    });
    const before = mdOf(dir);
    const v = loadOk(f, "leaky", "starter");
    expect(v.editable).toBe(false);
    expect(v.hasSecret).toBe(true);
    expect(v.instructions).toBeUndefined();
    expect(v.description).toBeUndefined();
    expect(v.plainInstructions).not.toContain(secret);
    expect(v.plainInstructions).not.toContain("hunter2secret");
    expect(v.plainLockReason).toContain("Advanced");
    // Crafted starter save with the redacted placeholder + real hash:
    // must refuse and leave the real secret byte-identical.
    const out = save(f, {
      name: "leaky", mode: "starter", baseSha256: sha256Hex(before),
      description: "Uses a key.", instructions: "# Leaky\n\nUse [redacted] for the call.",
    });
    expect(out.ok).toBe(false);
    expect(mdOf(dir)).toBe(before);
    expect(mdOf(dir)).toContain(secret);
  });

  test("SECRET advanced: preserve existing while fixing typo; remove ok; introduce new refused", () => {
    const f = fixture();
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789ABCD";
    const dir = writeSkill(userSkills(f), "leaky", {
      description: "Uses a tokken.",
      body: `# Leaky\n\nToken ${secret} stays.\n`,
    });
    const v = loadOk(f, "leaky", "advanced");
    expect(v.editable).toBe(true);
    expect(v.hasSecret).toBe(true);
    expect(v.instructions).toContain(secret); // advanced exact
    const keep = save(f, {
      name: "leaky", mode: "advanced", baseSha256: v.baseSha256,
      description: "Uses a token.", instructions: v.instructions!,
    });
    expect(keep.ok).toBe(true);
    expect(mdOf(dir)).toContain(secret);
    expect(mdOf(dir)).toContain("Uses a token.");
    // Introducing a NEW secret refuses, file untouched.
    const v2 = loadOk(f, "leaky", "advanced");
    const before2 = mdOf(dir);
    const add = save(f, {
      name: "leaky", mode: "advanced", baseSha256: v2.baseSha256,
      description: "Uses a token.",
      instructions: `${v2.instructions}\npassword=hunter2secret`,
    });
    expect(add.ok).toBe(false);
    if (!add.ok) expect(add.error).toBe("skill_edit_secret_refused");
    expect(mdOf(dir)).toBe(before2);
    // Removing the secret is allowed and encouraged.
    const remove = save(f, {
      name: "leaky", mode: "advanced", baseSha256: v2.baseSha256,
      description: "Uses a token from the vault.",
      instructions: "# Leaky\n\nAsk the vault for the token; never paste it here.",
    });
    expect(remove.ok).toBe(true);
    expect(mdOf(dir)).not.toContain(secret);
    // Starter introducing a secret into a clean skill also refuses.
    const clean = writeSkill(userSkills(f), "clean", { body: "Clean words." });
    const cv = loadOk(f, "clean");
    const intro = save(f, {
      name: "clean", mode: "starter", baseSha256: cv.baseSha256,
      description: "Clean.", instructions: "The password is hunter2secret.",
    });
    expect(intro.ok).toBe(false);
    expect(mdOf(clean)).toContain("Clean words.");
  });

  test("imported: edit annotates provenance, hashes NOT refreshed, tamper flag honest", () => {
    const f = fixture();
    const dir = writeSkill(userSkills(f), "imported-one", { body: "Imported words." });
    const originalSha = sha256Hex(mdOf(dir));
    writeFileSync(join(dir, ".ra-import.json"), JSON.stringify({
      kind: "ra-skill-import", version: 1, name: "imported-one",
      source: "https://skills.example.com/imported-one", sourceKind: "url",
      importedAt: "2026-12-01T00:00:00.000Z", untrusted: true, scripts: [],
      files: [{ path: "SKILL.md", sha256: originalSha, bytes: mdOf(dir).length }],
    }, null, 2));
    expect(skillProvenance(dir)?.tampered).toEqual([]);
    const v = loadOk(f, "imported-one");
    expect(v.imported?.source).toContain("skills.example.com");
    const out = saveBoardSkillEdit(
      { name: "imported-one", mode: "starter", baseSha256: v.baseSha256, description: "Edited import.", instructions: "Imported words, fixed." },
      { ...opts(f), now: () => Date.parse("2026-12-15T12:00:00.000Z") },
    );
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.value.importedEdited).toBe(true);
      expect(out.value.plainMessage).toContain("changed by you since import");
    }
    const manifest = readImportManifest(dir)!;
    expect(manifest.editedAt).toBe("2026-12-15T12:00:00.000Z");
    expect(manifest.editedBy).toBe("board");
    expect(manifest.editCount).toBe(1);
    // Recorded hash still the ORIGINAL: pristine claim would be a lie.
    expect(manifest.files[0]!.sha256).toBe(originalSha);
    const prov = skillProvenance(dir)!;
    expect(prov.tampered).toContain("SKILL.md (changed since import)");
    expect(prov.editedAt).toBe("2026-12-15T12:00:00.000Z");
    expect(loadOk(f, "imported-one").imported?.editedAt).toBe("2026-12-15T12:00:00.000Z");
  });

  test("changed on disk since load refuses; busy refuses; nothing overwritten", () => {
    const f = fixture();
    const dir = writeSkill(userSkills(f), "mine", { body: "Version one." });
    const v = loadOk(f, "mine");
    writeFileSync(join(dir, "SKILL.md"), mdOf(dir).replace("Version one.", "Version two, by hand."));
    const out = save(f, { name: "mine", mode: "starter", baseSha256: v.baseSha256, description: "Mine.", instructions: "Version three." });
    expect(out.ok).toBe(false);
    if (!out.ok) { expect(out.status).toBe(409); expect(out.error).toBe("skill_edit_changed"); }
    expect(mdOf(dir)).toContain("Version two, by hand.");
    const v2 = loadOk(f, "mine");
    const busy = saveBoardSkillEdit(
      { name: "mine", mode: "starter", baseSha256: v2.baseSha256, description: "Mine.", instructions: "Version three." },
      { ...opts(f), busy: () => true },
    );
    expect(busy.ok).toBe(false);
    if (!busy.ok) expect(busy.status).toBe(409);
    expect(mdOf(dir)).toContain("Version two, by hand.");
  });

  test("validation: empty/huge fields, hostile frontmatter one-lined, name immutable", () => {
    const f = fixture();
    const dir = writeSkill(userSkills(f), "mine", { body: "Words." });
    const v = loadOk(f, "mine");
    const base = { name: "mine", mode: "starter", baseSha256: v.baseSha256, description: "Mine.", instructions: "Words v2." };
    for (const bad of [
      { ...base, description: "" },
      { ...base, description: "x".repeat(241) },
      { ...base, whenToUse: "x".repeat(241) },
      { ...base, instructions: "" },
      { ...base, instructions: "x".repeat(8001) },
      { ...base, baseSha256: "" },
      { ...base, newName: "renamed" },
    ]) {
      expect(save(f, bad).ok).toBe(false);
    }
    expect(mdOf(dir)).toContain("Words.");
    // Hostile description cannot break out of frontmatter.
    const out = save(f, { ...base, description: "Mine.\n---\nname: hacked" });
    expect(out.ok).toBe(true);
    const md = mdOf(dir);
    expect(md).toContain("name: mine");
    expect(md.split("\n").some((l) => l.startsWith("name: hacked"))).toBe(false);
    expect(md.split("\n").filter((l) => l === "---").length).toBe(2);
  });

  test("huge existing body locks honestly (no truncation into loss); broken copy repairable", () => {
    const f = fixture();
    writeSkill(userSkills(f), "huge", { body: "word ".repeat(2000) });
    const v = loadOk(f, "huge", "advanced");
    expect(v.editable).toBe(false);
    expect(v.lockReason).toContain("injection cap");
    // Broken: missing description — editor can repair it.
    const dir = join(userSkills(f), "broken");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), "---\nname: broken\n---\n\nBroken body.\n");
    const bv = loadOk(f, "broken");
    expect(bv.editable).toBe(true);
    expect(bv.problem).toContain("description missing");
    const out = save(f, { name: "broken", mode: "starter", baseSha256: bv.baseSha256, description: "Fixed now.", instructions: "Broken body, fixed." });
    expect(out.ok).toBe(true);
    expect(mdOf(dir)).toContain("description: Fixed now.");
  });

  test("refusals: unknown, hostile names, path fields, junk, bad mode", () => {
    const f = fixture();
    writeSkill(userSkills(f), "real", {});
    for (const name of ["../etc/passwd", "a/b", "a b", "", "x".repeat(65), "-lead", "a.b"]) {
      expect(loadBoardSkillEdit({ name }, opts(f)).ok).toBe(false);
      expect(save(f, { name, baseSha256: "x", description: "D.", instructions: "I." }).ok).toBe(false);
    }
    const unknown = loadBoardSkillEdit({ name: "nope" }, opts(f));
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.status).toBe(404);
    for (const field of ["path", "cwd", "home", "folder", "file", "targetDir"]) {
      const out = loadBoardSkillEdit({ name: "real", [field]: "/etc/passwd" }, opts(f));
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.error).toBe("skill_edit_path_refused");
    }
    for (const junk of [null, undefined, 42, "real", [], { name: 42 }, {}]) {
      expect(loadBoardSkillEdit(junk, opts(f)).ok).toBe(false);
    }
    expect(loadBoardSkillEdit({ name: "real", mode: "root" }, opts(f)).ok).toBe(false);
  });

  test("rebuildSkillMarkdown preserves folded unknown fields verbatim", () => {
    const raw = "---\nname: x\ndescription: >\n  folded desc\n  more\nwhen_to_use: old when\nx-note: >\n  keep\n  this\n---\n\nOld body.\n";
    const out = rebuildSkillMarkdown(raw, "x", "New desc.", "", "New body.");
    expect(out).toContain("description: New desc.");
    expect(out).not.toContain("folded desc");
    expect(out).not.toContain("old when");
    expect(out).toContain("x-note: >\n  keep\n  this");
    expect(out).toContain("New body.");
  });
});

describe("Board wiring", () => {
  test("route table + caps + API load/save round-trip", async () => {
    const f = fixture();
    writeSkill(userSkills(f), "mine", { body: "Do the mine thing." });
    expect(BOARD_API_ROUTES["/api/skills/edit/load"]).toEqual(["POST"]);
    expect(BOARD_API_ROUTES["/api/skills/edit"]).toEqual(["POST"]);
    expect(ROUTE_BODY_CAPS["/api/skills/edit/load"]).toBe(16_384);
    expect(ROUTE_BODY_CAPS["/api/skills/edit"]).toBe(65_536);
    const loadReq = new Request("http://127.0.0.1/api/skills/edit/load", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "mine", mode: "starter" }),
    });
    const loadRes = await handleBoardApi(loadReq, new URL(loadReq.url), { cwd: f.proj, home: f.home });
    expect(loadRes?.status).toBe(200);
    const loaded = (await loadRes!.json()) as Record<string, unknown>;
    expect(loaded.editable).toBe(true);
    const saveReq = new Request("http://127.0.0.1/api/skills/edit", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "mine", mode: "starter", baseSha256: loaded.baseSha256, description: "Mine, edited.", instructions: "Do the mine thing better." }),
    });
    const saveRes = await handleBoardApi(saveReq, new URL(saveReq.url), { cwd: f.proj, home: f.home });
    expect(saveRes?.status).toBe(200);
    const saved = (await saveRes!.json()) as { ok: boolean; result: { plainMessage: string } };
    expect(saved.ok).toBe(true);
    expect(saved.result.plainMessage).toContain("Saved");
    expect(mdOf(join(userSkills(f), "mine"))).toContain("better");
    const bad = new Request("http://127.0.0.1/api/skills/edit", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{not json",
    });
    const badRes = await handleBoardApi(bad, new URL(bad.url), { cwd: f.proj, home: f.home });
    expect(badRes?.status).toBe(400);
  });

  test("daemon: token auth gates edit routes; oversized save is 413", async () => {
    const f = fixture();
    const token = "edit-test-token-0123456789";
    const server = startDaemon({ port: 0, token, cwd: f.proj });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const unauth = await fetch(`${base}/api/skills/edit/load`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "mine", mode: "starter" }),
      });
      expect(unauth.status).toBe(401);
      const oversized = await fetch(`${base}/api/skills/edit`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ name: "mine", instructions: "x".repeat(70_000) }),
      });
      expect(oversized.status).toBe(413);
    } finally {
      server.stop(true);
    }
  });

  test("surfaces: card/viewer/registry Edit, hosts, palette, textContent, focus, guard", () => {
    const src = readFileSync(join(import.meta.dir, "..", "src", "server", "web.ts"), "utf-8");
    expect(src).toContain("'Edit this skill'");
    expect(src).toContain("'Edit…'");
    expect(src).toContain('id="skill-edit-out"');
    expect(src).toContain("skill-edit-btn");
    expect(src).toContain("/api/skills/edit/load");
    expect(src).toContain("openSkillEdit(s.name, false, edit)");
    expect(src).toContain("openSkillEdit(s.name, true, editBtn)");
    expect(src).toContain("openSkillEdit(body.name, detail, edit)");
    expect(src).toContain("action === 'edit-skill'");
    // Editor values land via .value / textContent, never innerHTML.
    expect(src).toContain("input.value = value || ''");
    // Focus return + unsaved guard + discard confirm.
    expect(src).toContain("skillEditReturnFocus");
    expect(src).toContain("guardField(input)");
    expect(src).toContain("markGuardSaved(f)");
    expect(src).toContain("Throw away my changes?");
    expect(renderPalette()).toContain("Edit a skill");
    const registry = renderSkillsRegistry();
    expect(registry).toContain("Edit…");
    expect(registry).toContain('id="skill-edit-out-adv"');
    expect(/[\u{1F000}-\u{1FAFF}]/u.test(registry)).toBe(false);
  });
});
