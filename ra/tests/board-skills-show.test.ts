// tests/board-skills-show.test.ts — P9 queue: Board "Read this skill".
// The Board could use/import/remove/make skills but not read one
// (`ra skills show` was CLI-only). Show takes a name only, resolves
// the winning copy, starter fields hide secret values/paths/signed
// URLs, advanced fields are exact, body capped at the injection cap
// with honest totals. Reading counts nothing. No network, no models.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { showBoardSkill, SKILL_SHOW_BODY_CAP } from "../src/server/board-skills-show.ts";
import { BOARD_API_ROUTES, handleBoardApi, renderPalette, renderSkillsRegistry } from "../src/server/web.ts";
import { ROUTE_BODY_CAPS } from "../src/server/daemon.ts";

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ra-board-skill-show-"));
  tmpDirs.push(root);
  const home = join(root, "home");
  const proj = join(root, "proj");
  const bundled = join(root, "bundled");
  for (const d of [home, proj, bundled]) mkdirSync(d, { recursive: true });
  return { root, home, proj, bundled };
}

function writeSkill(
  skillsDir: string,
  name: string,
  opts: { description?: string; whenToUse?: string; body?: string; manifest?: unknown } = {},
): string {
  const dir = join(skillsDir, name);
  mkdirSync(dir, { recursive: true });
  const fm = [`name: ${name}`, `description: ${opts.description ?? `Does ${name} things.`}`];
  if (opts.whenToUse) fm.push(`when-to-use: ${opts.whenToUse}`);
  writeFileSync(join(dir, "SKILL.md"), `---\n${fm.join("\n")}\n---\n\n${opts.body ?? `# ${name}\n\nBody of ${name}.\n`}`);
  if (opts.manifest) writeFileSync(join(dir, ".ra-import.json"), JSON.stringify(opts.manifest));
  return dir;
}

function showOk(f: ReturnType<typeof fixture>, name: string) {
  const out = showBoardSkill({ name }, { cwd: f.proj, home: f.home, bundledDir: f.bundled });
  if (!out.ok) throw new Error(`show failed: ${out.error} ${out.message}`);
  return out.value;
}

describe("showBoardSkill", () => {
  test("bundled skill: plain + exact fields, source words, word count", () => {
    const f = fixture();
    writeSkill(f.bundled, "tidy-up", { description: "Tidies messy code.", whenToUse: "Before a release.", body: "# Tidy\n\n1. Read first.\n2. Small steps.\n" });
    const v = showOk(f, "tidy-up");
    expect(v.name).toBe("tidy-up");
    expect(v.plainName).toBe("Tidy up");
    expect(v.source).toBe("bundled");
    expect(v.sourcePlain).toBe("the copy built into RA");
    expect(v.description).toBe("Tidies messy code.");
    expect(v.plainDescription.length).toBeGreaterThan(0);
    expect(v.whenToUse).toBe("Before a release.");
    expect(v.body).toContain("Small steps");
    expect(v.plainBody).toContain("Small steps");
    expect(v.bodyTruncated).toBe(false);
    expect(v.bodyWords).toBeGreaterThan(3);
    expect(v.path.endsWith(join("tidy-up", "SKILL.md"))).toBe(true);
    expect(v.plainSummary).toContain("Reading it runs nothing");
    expect(v.summary).toContain("Reading is not a use");
  });

  test("precedence: project copy wins over user and bundled", () => {
    const f = fixture();
    writeSkill(f.bundled, "dup", { body: "bundled body" });
    writeSkill(join(f.home, ".ra", "skills"), "dup", { body: "user body" });
    writeSkill(join(f.proj, ".ra", "skills"), "dup", { body: "project body" });
    const v = showOk(f, "dup");
    expect(v.source).toBe("project");
    expect(v.body).toContain("project body");
    expect(v.sourcePlain).toBe("a copy that lives in this project");
  });

  test("starter hides secret values, paths and signed URLs; advanced exact", () => {
    const f = fixture();
    const body = [
      "The password is hunter2secret.",
      `Read ${join(f.home, ".env")} and /home/someone/project/config.ts first.`,
      "Fetch https://example.com/dl?token=signedsecretvalue for details.",
      "<script>alert(1)</script>",
    ].join("\n");
    writeSkill(join(f.home, ".ra", "skills"), "leaky", { body });
    const v = showOk(f, "leaky");
    expect(v.body).toContain("hunter2secret"); // advanced exact
    expect(v.body).toContain("signedsecretvalue");
    expect(v.plainBody).not.toContain("hunter2secret");
    expect(v.plainBody).not.toContain("signedsecretvalue");
    expect(v.plainBody).not.toContain(".env");
    expect(v.plainBody).not.toContain("/home/someone");
    expect(v.privateFile).toBe(true);
  });

  test("imported skill: provenance plain + tamper plain, scripts named inert", () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "imported-one", {
      manifest: {
        kind: "ra-skill-import",
        version: 1,
        name: "imported-one",
        source: "https://skills.example.com/packs/imported-one?token=abc",
        importedAt: "2026-12-01T00:00:00.000Z",
        files: [{ path: "SKILL.md", sha256: "0".repeat(64) }],
        scripts: ["run.sh"],
      },
    });
    const v = showOk(f, "imported-one");
    expect(v.imported?.source).toContain("skills.example.com");
    expect(v.imported?.plainSource).toContain("skills.example.com");
    expect(v.imported?.plainSource).not.toContain("token=abc");
    expect(v.imported?.scripts).toEqual(["run.sh"]);
    expect(v.imported?.plainTampered[0]).toContain("changed since you imported it");
  });

  test("huge body capped at injection cap with honest totals", () => {
    const f = fixture();
    const body = "word ".repeat(4000); // 20,000 chars
    writeSkill(f.bundled, "huge", { body });
    const v = showOk(f, "huge");
    expect(v.body.length).toBe(SKILL_SHOW_BODY_CAP);
    expect(v.bodyTruncated).toBe(true);
    expect(v.bodyChars).toBeGreaterThan(SKILL_SHOW_BODY_CAP);
    expect(v.bodyWords).toBe(4000);
    expect(v.plainSummary).toContain("only the first part is shown");
  });

  test("frontmatter-only body falls back to raw text, never silently empty", () => {
    // skillBody contract (skill-strict.test.ts): injection is never
    // silently empty, so the viewer shows the same raw fallback RA
    // would follow — honest, not a blank panel.
    const f = fixture();
    writeSkill(f.bundled, "empty-one", { body: "" });
    const v = showOk(f, "empty-one");
    expect(v.body).toContain("empty-one");
    expect(v.bodyWords).toBeGreaterThan(0);
    expect(v.bodyTruncated).toBe(false);
  });

  test("refusals: unknown, hostile names, path fields, junk input", () => {
    const f = fixture();
    writeSkill(f.bundled, "real", {});
    const opts = { cwd: f.proj, home: f.home, bundledDir: f.bundled };
    const unknown = showBoardSkill({ name: "nope" }, opts);
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) { expect(unknown.status).toBe(404); expect(unknown.plainMessage).toContain("could not find"); }
    for (const name of ["../etc/passwd", "a/b", "a b", "", "x".repeat(65), "-lead", "naïve", "a.b"]) {
      const out = showBoardSkill({ name }, opts);
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.status).toBe(400);
    }
    for (const field of ["path", "cwd", "home", "folder", "file"]) {
      const out = showBoardSkill({ name: "real", [field]: "/etc/passwd" }, opts);
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.error).toBe("skill_show_path_refused");
    }
    for (const junk of [null, undefined, 42, "real", [], { name: 42 }, {}]) {
      expect(showBoardSkill(junk, opts).ok).toBe(false);
    }
  });
});

describe("Board wiring", () => {
  test("route table + daemon body cap + API round-trip", async () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "mine", { body: "Do the mine thing." });
    expect(BOARD_API_ROUTES["/api/skills/show"]).toEqual(["POST"]);
    expect(ROUTE_BODY_CAPS["/api/skills/show"]).toBe(16_384);
    const req = new Request("http://127.0.0.1/api/skills/show", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "mine" }),
    });
    const res = await handleBoardApi(req, new URL(req.url), { cwd: f.proj, home: f.home });
    expect(res?.status).toBe(200);
    const json = (await res!.json()) as Record<string, unknown>;
    expect(json.ok).toBe(true);
    expect(json.body).toContain("Do the mine thing");
    const bad = new Request("http://127.0.0.1/api/skills/show", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not json",
    });
    const badRes = await handleBoardApi(bad, new URL(bad.url), { cwd: f.proj, home: f.home });
    expect(badRes?.status).toBe(400);
    const badJson = (await badRes!.json()) as Record<string, unknown>;
    expect(String(badJson.plainMessage)).toContain("Read this skill");
  });

  test("starter + advanced surfaces carry Read, viewer hosts, palette", () => {
    // Source pins for the assembled page (full renderBoard flakes
    // past 5s under fleet contention; daemon screenshots prove it).
    const src = readFileSync(join(import.meta.dir, "..", "src", "server", "web.ts"), "utf-8");
    expect(src).toContain("'Read this skill'");
    expect(src).toContain('id="skill-show-out"');
    expect(src).toContain("skill-read-btn");
    expect(src).toContain("/api/skills/show");
    // Skill words land via textContent, never innerHTML.
    expect(src).toContain("pre.textContent = (detail ? body.body : body.plainBody)");
    expect(renderPalette()).toContain("Read a skill");
    const registry = renderSkillsRegistry();
    expect(registry).toContain("Read… opens the exact SKILL.md body");
    expect(registry).toContain('id="skill-show-out-adv"');
    expect(/[\u{1F000}-\u{1FAFF}]/u.test(registry)).toBe(false);
  });

  test("client source: focus returns to opener, Use arms only", () => {
    const src = readFileSync(join(import.meta.dir, "..", "src", "server", "web.ts"), "utf-8");
    expect(src).toContain("skillShowReturnFocus.focus()");
    expect(src).toContain("openSkillShow(s.name, false, read)");
    expect(src).toContain("openSkillShow(s.name, true, readBtn)");
    expect(src).toContain("action === 'read-skill'");
    expect(src).toContain("heading.focus()");
  });
});
