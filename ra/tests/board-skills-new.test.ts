// tests/board-skills-new.test.ts — P9 queue: Board "Make your own skill".
// Plain-words form -> preview (derived name, shadow/hidden stated,
// secrets refused) -> one-time token writes exactly the previewed
// SKILL.md to personal skills; deny/expire/changed/replay/busy create
// nothing; never overwrites; client never names a path. No network,
// no models.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoardSkillNewManager, skillSlugFromTitle } from "../src/server/board-skills-new.ts";
import { BOARD_API_ROUTES, handleBoardApi, renderSkillNewPanel } from "../src/server/web.ts";
import { discoverSkills, getSkill } from "../src/skills.ts";
import { sha256Hex } from "../src/skills-provenance.ts";

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ra-board-skill-new-"));
  tmpDirs.push(root);
  const home = join(root, "home");
  const proj = join(root, "proj");
  const bundled = join(root, "bundled");
  for (const d of [home, proj, bundled]) mkdirSync(d, { recursive: true });
  return { root, home, proj, bundled };
}

function writeSkill(skillsDir: string, name: string, description = `Does ${name} things.`): string {
  const dir = join(skillsDir, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nBody of ${name}.\n`);
  return dir;
}

const GOOD = {
  title: "Check my spelling",
  description: "Proofreads words and lists every fix.",
  whenToUse: "Before anything is published.",
  instructions: "1. Read the text.\n2. List each spelling fix for: $ARGUMENTS",
};

function manager(f: ReturnType<typeof fixture>, extra: Record<string, unknown> = {}) {
  return new BoardSkillNewManager({ cwd: f.proj, home: f.home, bundledDir: f.bundled, ...extra });
}

function previewOk(mgr: BoardSkillNewManager, input: unknown) {
  const out = mgr.preview(input);
  if (!out.ok) throw new Error(`preview failed: ${out.error} ${out.message}`);
  return out.value;
}

describe("skillSlugFromTitle", () => {
  test("plain words become kebab-case; diacritics fold", () => {
    expect(skillSlugFromTitle("Check my Spelling!")).toBe("check-my-spelling");
    expect(skillSlugFromTitle("Revisão de código")).toBe("revisao-de-codigo");
    expect(skillSlugFromTitle("already-kebab")).toBe("already-kebab");
    expect(skillSlugFromTitle("  --weird__  spacing-- ")).toBe("weird-spacing");
  });
  test("no letters or digits means no name; long titles cap at 64", () => {
    expect(skillSlugFromTitle("!!! ???")).toBe("");
    const slug = skillSlugFromTitle("word ".repeat(30));
    expect(slug.length).toBeLessThanOrEqual(64);
    expect(slug.endsWith("-")).toBe(false);
  });
});

describe("board skill new: happy path", () => {
  test("preview mutates nothing; confirm writes exactly the previewed file, discoverable and usable", () => {
    const f = fixture();
    const mgr = manager(f);
    const { preview, token } = previewOk(mgr, GOOD);
    expect(preview.name).toBe("check-my-spelling");
    expect(preview.plainName).toBe("Check my spelling");
    expect(preview.visibleAfter).toBe(true);
    expect(preview.shadowPlain).toContain("No skill called");
    expect(existsSync(preview.targetPath)).toBe(false);
    const out = mgr.confirm(token);
    if (!out.ok) throw new Error(out.message);
    expect(out.value.visible).toBe(true);
    expect(out.value.plainMessage).toContain("Check my spelling");
    const raw = readFileSync(preview.targetPath, "utf-8");
    expect(sha256Hex(raw)).toBe(preview.sha256);
    expect(Buffer.byteLength(raw)).toBe(preview.bytes);
    const skill = getSkill("check-my-spelling", f.proj, { home: f.home, bundledDir: f.bundled });
    expect(skill?.source).toBe("user");
    expect(skill?.description).toBe(GOOD.description);
    expect(skill?.whenToUse).toBe(GOOD.whenToUse);
    expect(skill?.body).toContain("$ARGUMENTS");
  });

  test("when-to-use is optional; no $ARGUMENTS warns honestly in both modes", () => {
    const f = fixture();
    const { preview } = previewOk(manager(f), { title: "Tidy up", description: "Tidies.", instructions: "Tidy the thing." });
    expect(preview.whenToUse).toBeUndefined();
    expect(preview.plainWarnings.join(" ")).toContain("added at the end");
    expect(preview.warnings.join(" ")).toContain("$ARGUMENTS");
  });

  test("shadowing a bundled skill is stated before confirm and honoured after", () => {
    const f = fixture();
    writeSkill(f.bundled, "tidy-up", "Bundled tidy.");
    const mgr = manager(f);
    const { preview, token } = previewOk(mgr, { title: "Tidy up", description: "My tidy.", instructions: "Tidy my way." });
    expect(preview.visibleAfter).toBe(true);
    expect(preview.shadowPlain).toContain("cover it up");
    const out = mgr.confirm(token);
    if (!out.ok) throw new Error(out.message);
    expect(out.value.visible).toBe(true);
    const { skills } = discoverSkills(f.proj, { home: f.home, bundledDir: f.bundled });
    expect(skills.find((s) => s.name === "tidy-up")?.description).toBe("My tidy.");
  });

  test("a project copy hides the new skill — preview and result both say so", () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "tidy-up", "Project tidy.");
    const mgr = manager(f);
    const { preview, token } = previewOk(mgr, { title: "Tidy up", description: "My tidy.", instructions: "Tidy my way." });
    expect(preview.visibleAfter).toBe(false);
    expect(preview.shadowPlain).toContain("project skills win");
    const out = mgr.confirm(token);
    if (!out.ok) throw new Error(out.message);
    expect(out.value.visible).toBe(false);
    expect(out.value.plainMessage).toContain("keeps using the project one");
    const { skills } = discoverSkills(f.proj, { home: f.home, bundledDir: f.bundled });
    expect(skills.find((s) => s.name === "tidy-up")?.source).toBe("project");
  });
});

describe("board skill new: refusals create nothing", () => {
  test("empty, missing, and oversized fields are refused by name", () => {
    const f = fixture();
    const mgr = manager(f);
    for (const [input, error] of [
      [null, "skill_new_input_required"],
      [{}, "skill_new_title_required"],
      [{ title: "  " }, "skill_new_title_required"],
      [{ title: "x".repeat(121), description: "d", instructions: "i" }, "skill_new_title_too_long"],
      [{ title: "Tidy", instructions: "i" }, "skill_new_description_required"],
      [{ title: "Tidy", description: "d".repeat(241), instructions: "i" }, "skill_new_description_too_long"],
      [{ title: "Tidy", description: "d", whenToUse: "w".repeat(241), instructions: "i" }, "skill_new_when_too_long"],
      [{ title: "Tidy", description: "d" }, "skill_new_instructions_required"],
      [{ title: "Tidy", description: "d", instructions: "i".repeat(8001) }, "skill_new_instructions_too_long"],
      [{ title: "!!!", description: "d", instructions: "i" }, "skill_new_title_invalid"],
    ] as const) {
      const out = mgr.preview(input);
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.error).toBe(error);
    }
    expect(existsSync(join(f.home, ".ra"))).toBe(false);
  });

  test("secret-looking text is refused in every field", () => {
    const f = fixture();
    const mgr = manager(f);
    for (const input of [
      { ...GOOD, instructions: "Use password: hunter2secret to log in." },
      { ...GOOD, description: "Uses api_key=sk-live-1234567890abcdef" },
      { ...GOOD, whenToUse: "When token: abcdef1234567890 is set." },
    ]) {
      const out = mgr.preview(input);
      expect(out.ok).toBe(false);
      if (!out.ok) {
        expect(out.error).toBe("skill_new_secret_refused");
        expect(out.message).not.toContain("hunter2secret");
        expect(out.message).not.toContain("sk-live");
      }
    }
    expect(existsSync(join(f.home, ".ra"))).toBe(false);
  });

  test("client-supplied paths are refused; non-string fields do not crash", () => {
    const f = fixture();
    const mgr = manager(f);
    for (const field of ["path", "cwd", "home", "targetDir", "target"]) {
      const out = mgr.preview({ ...GOOD, [field]: "/tmp/evil" });
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.error).toBe("skill_new_path_refused");
    }
    const out = mgr.preview({ title: 42, description: ["x"], instructions: { a: 1 } });
    expect(out.ok).toBe(false);
  });

  test("an existing personal skill is never overwritten (folder, file, or symlink)", () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "check-my-spelling", "Old one.");
    const mgr = manager(f);
    const out = mgr.preview(GOOD);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toBe("skill_new_exists");
    expect(readFileSync(join(f.home, ".ra", "skills", "check-my-spelling", "SKILL.md"), "utf-8")).toContain("Old one.");

    const f2 = fixture();
    mkdirSync(join(f2.home, ".ra", "skills"), { recursive: true });
    writeFileSync(join(f2.home, ".ra", "skills", "tidy-up"), "a file, not a folder");
    expect(manager(f2).preview({ title: "Tidy up", description: "d", instructions: "i" }).ok).toBe(false);

    const f3 = fixture();
    mkdirSync(join(f3.home, ".ra", "skills"), { recursive: true });
    symlinkSync(f3.proj, join(f3.home, ".ra", "skills", "tidy-up"));
    expect(manager(f3).preview({ title: "Tidy up", description: "d", instructions: "i" }).ok).toBe(false);
    expect(existsSync(join(f3.proj, "SKILL.md"))).toBe(false);
  });

  test("deny, expiry, replay, and unknown tokens create nothing", () => {
    const f = fixture();
    let now = 1_000_000;
    const mgr = manager(f, { now: () => now, tokenTtlMs: 60_000 });
    const a = previewOk(mgr, GOOD);
    expect(mgr.deny(a.token)).toBe(true);
    expect(mgr.confirm(a.token).ok).toBe(false);
    const b = previewOk(mgr, GOOD);
    now += 61_000;
    const expired = mgr.confirm(b.token);
    expect(expired.ok).toBe(false);
    if (!expired.ok) expect(expired.error).toBe("skill_new_expired");
    expect(mgr.confirm("nope").ok).toBe(false);
    expect(mgr.confirm(undefined).ok).toBe(false);
    expect(existsSync(join(f.home, ".ra", "skills", "check-my-spelling"))).toBe(false);
    const c = previewOk(mgr, GOOD);
    expect(mgr.confirm(c.token).ok).toBe(true);
    const replay = mgr.confirm(c.token);
    expect(replay.ok).toBe(false);
  });

  test("changed shadow state between preview and confirm creates nothing", () => {
    const f = fixture();
    const mgr = manager(f);
    const { token } = previewOk(mgr, GOOD);
    writeSkill(join(f.proj, ".ra", "skills"), "check-my-spelling", "Sneaky project copy.");
    const out = mgr.confirm(token);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toBe("skill_new_changed");
    expect(existsSync(join(f.home, ".ra", "skills", "check-my-spelling"))).toBe(false);
  });

  test("busy refuses preview and confirm; confirm keeps its approval", () => {
    const f = fixture();
    let busy = false;
    const mgr = manager(f, { busy: () => busy });
    const { token } = previewOk(mgr, GOOD);
    busy = true;
    expect(mgr.preview(GOOD).ok).toBe(false);
    const held = mgr.confirm(token);
    expect(held.ok).toBe(false);
    if (!held.ok) expect(held.error).toBe("skill_new_busy");
    busy = false;
    expect(mgr.confirm(token).ok).toBe(true);
  });

  test("frontmatter injection via newlines in one-line fields is flattened", () => {
    const f = fixture();
    const mgr = manager(f);
    const { preview, token } = previewOk(mgr, {
      title: "Tidy\nup",
      description: "Tidies.\nname: evil",
      instructions: "Tidy.",
    });
    expect(preview.name).toBe("tidy-up");
    expect(mgr.confirm(token).ok).toBe(true);
    const skill = getSkill("tidy-up", f.proj, { home: f.home, bundledDir: f.bundled });
    expect(skill?.description).toBe("Tidies. name: evil");
  });
});

describe("board skill new: routes + page wiring", () => {
  test("POST preview/confirm/deny through handleBoardApi; wrong verbs fall through", async () => {
    const f = fixture();
    const deps = { cwd: f.proj, home: f.home, boardSkillNew: manager(f) };
    const post = (path: string, body: unknown) =>
      handleBoardApi(new Request(`http://127.0.0.1${path}`, { method: "POST", body: JSON.stringify(body) }), new URL(`http://127.0.0.1${path}`), deps);
    const prev = await post("/api/skills/new/preview", GOOD);
    expect(prev?.status).toBe(200);
    const prevBody = (await prev!.json()) as { token: string; preview: { name: string } };
    expect(prevBody.preview.name).toBe("check-my-spelling");
    const conf = await post("/api/skills/new/confirm", { token: prevBody.token });
    expect(conf?.status).toBe(200);
    const confBody = (await conf!.json()) as { result: { visible: boolean } };
    expect(confBody.result.visible).toBe(true);
    const deny = await post("/api/skills/new/deny", { token: "gone" });
    expect(deny?.status).toBe(404);
    const get = await handleBoardApi(new Request("http://127.0.0.1/api/skills/new/preview"), new URL("http://127.0.0.1/api/skills/new/preview"), deps);
    expect(get).toBeNull();
  });

  test("starter + advanced panels render with labelled fields and plain-words copy", () => {
    // Panel render directly: full renderBoard is >1s alone and flakes
    // past the 5s test timeout under fleet contention; the daemon
    // screenshots prove the assembled page.
    const starter = renderSkillNewPanel(false);
    const advanced = renderSkillNewPanel(true);
    expect(starter).toContain("Make your own skill");
    expect(starter).toContain('id="skill-new-title"');
    expect(starter).toContain('id="skill-new-instructions"');
    expect(starter).toContain('for="skill-new-title"');
    expect(advanced).toContain('id="skill-new-title-adv"');
    expect(advanced).toContain("/api/skills/new/preview");
    expect(advanced).toContain("/api/skills/new/confirm");
    expect(advanced).toContain("/api/skills/new/deny");
    expect(BOARD_API_ROUTES["/api/skills/new/preview"]).toEqual(["POST"]);
    expect(BOARD_API_ROUTES["/api/skills/new/confirm"]).toEqual(["POST"]);
    expect(BOARD_API_ROUTES["/api/skills/new/deny"]).toEqual(["POST"]);
    // No emoji icons in the new surface.
    expect(/[\u{1F000}-\u{1FAFF}]/u.test(starter + advanced)).toBe(false);
  });
});
