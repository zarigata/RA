// tests/board-skills-show.test.ts — P9 queue: Board "Read this skill".
// The Board could use/import/remove/make skills but not read one
// (`ra skills show` was CLI-only). Show takes a name only, resolves
// the winning copy, starter fields hide secret values/paths/signed
// URLs, advanced fields are exact, body capped at the injection cap
// with honest totals. Reading counts nothing. No network, no models.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shapeSkillShowUsage, showBoardSkill, SKILL_SHOW_BODY_CAP } from "../src/server/board-skills-show.ts";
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
    expect(v.sourcePlain).toBe("the copy built into FeverBug");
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

describe("usage parity (ROADMAP 626)", () => {
  const NOW = Date.parse("2026-12-16T15:00:00.000Z");
  function writeUsage(f: ReturnType<typeof fixture>, lines: string[]) {
    mkdirSync(join(f.home, ".ra"), { recursive: true });
    writeFileSync(join(f.home, ".ra", "skill-usage.jsonl"), lines.join("\n") + "\n");
  }
  function showAt(f: ReturnType<typeof fixture>, name: string, extra: object = {}) {
    const out = showBoardSkill({ name }, { cwd: f.proj, home: f.home, bundledDir: f.bundled, now: () => NOW, ...extra });
    if (!out.ok) throw new Error(`show failed: ${out.error}`);
    return out.value;
  }

  test("tampered imported + used: real count, plain date words, exact surfaces", () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "imported-one", {
      manifest: {
        kind: "ra-skill-import", version: 1, name: "imported-one",
        source: "https://skills.example.com/packs/imported-one?token=abc",
        importedAt: "2026-12-01T00:00:00.000Z",
        files: [{ path: "SKILL.md", sha256: "0".repeat(64) }], scripts: ["run.sh"],
      },
    });
    writeUsage(f, [
      JSON.stringify({ skill: "imported-one", surface: "board", at: "2026-12-10T15:00:00.000Z" }),
      JSON.stringify({ skill: "imported-one", surface: "cli", at: "2026-12-15T15:00:00.000Z" }),
      JSON.stringify({ skill: "imported-one", surface: "board", at: "2026-12-12T15:00:00.000Z" }),
      JSON.stringify({ skill: "other-skill", surface: "board", at: "2026-12-15T15:00:00.000Z" }),
    ]);
    const v = showAt(f, "imported-one");
    expect(v.imported?.plainTampered[0]).toContain("changed since you imported it");
    expect(v.usageAvailable).toBe(true);
    expect(v.usage).toEqual({ total: 3, lastAt: "2026-12-15T15:00:00.000Z", bySurface: { board: 2, cli: 1 } });
    expect(v.usagePlain).toBe("Used 3 times so far (last used yesterday).");
    expect(v.usagePlain).not.toContain("2026-");
  });

  test("bundled never-used teaches; reading counts nothing and creates no store", () => {
    const f = fixture();
    writeSkill(f.bundled, "tidy-up", {});
    const v = showAt(f, "tidy-up");
    expect(v.source).toBe("bundled");
    expect(v.usage).toBeNull();
    expect(v.usageAvailable).toBe(true);
    expect(v.usagePlain).toBe("Never used yet — reading it here does not count as a use.");
    expect(existsSync(join(f.home, ".ra", "skill-usage.jsonl"))).toBe(false);
    expect(showAt(f, "tidy-up").usage).toBeNull(); // second read still no use
    expect(existsSync(join(f.home, ".ra", "skill-usage.jsonl"))).toBe(false);
  });

  test("singular + today wording; reading a used skill adds no count", () => {
    const f = fixture();
    writeSkill(f.bundled, "once", {});
    writeUsage(f, [JSON.stringify({ skill: "once", surface: "slash", at: "2026-12-16T14:00:00.000Z" })]);
    const before = readFileSync(join(f.home, ".ra", "skill-usage.jsonl"), "utf-8");
    const v = showAt(f, "once");
    expect(v.usagePlain).toBe("Used 1 time so far (last used today).");
    expect(readFileSync(join(f.home, ".ra", "skill-usage.jsonl"), "utf-8")).toBe(before);
  });

  test("counts unavailable (null or throwing loader) never faked as never-used", () => {
    const f = fixture();
    writeSkill(f.bundled, "tidy-up", {});
    for (const usageCounts of [() => null, () => { throw new Error("store gone"); }]) {
      const v = showAt(f, "tidy-up", { usageCounts });
      expect(v.usage).toBeNull();
      expect(v.usageAvailable).toBe(false);
      expect(v.usagePlain).toBe("Usage counts are unavailable right now.");
      expect(v.usagePlain).not.toContain("Never used");
    }
  });

  test("hostile usage shapes un-echoed: huge/control totals, stamps, surfaces", () => {
    const secret = "hunter2secret";
    for (const raw of [
      { total: 1e21, lastAt: "2026-12-15T15:00:00.000Z", bySurface: { board: 1 } },
      { total: Number.NaN, lastAt: secret, bySurface: {} },
      { total: -3, lastAt: secret, bySurface: {} },
      { total: 1.5, lastAt: secret, bySurface: {} },
      { total: "3", lastAt: secret, bySurface: {} },
      { total: 0, lastAt: secret, bySurface: {} },
      "junk", 42, [],
    ]) {
      const shaped = shapeSkillShowUsage(raw, NOW);
      expect(shaped.usageAvailable).toBe(false);
      expect(JSON.stringify(shaped)).not.toContain(secret);
    }
    // Valid total, hostile stamp + surface keys: count stays, junk goes.
    const shaped = shapeSkillShowUsage({
      total: 2,
      lastAt: `2026-12-15\u0007${secret}${"x".repeat(500)}`,
      bySurface: { board: 2, [secret]: 99, cli: -1, agent: 1.5, slash: "x" },
    }, NOW);
    expect(shaped.usage).toEqual({ total: 2, lastAt: "", bySurface: { board: 2 } });
    expect(shaped.usagePlain).toBe("Used 2 times so far.");
    expect(JSON.stringify(shaped)).not.toContain(secret);
    expect(JSON.stringify(shaped)).not.toContain("\u0007");
  });

  test("hostile store lines skipped, never echoed; valid lines still count", () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "mine", {});
    writeUsage(f, [
      JSON.stringify({ skill: "mine", surface: "board", at: "2026-12-15T15:00:00.000Z" }),
      JSON.stringify({ skill: "mine\u0007hunter2secret", surface: "board", at: "2026-12-15T15:00:00.000Z" }),
      JSON.stringify({ skill: "mine", surface: "hunter2secret", at: "2026-12-15T15:00:00.000Z" }),
      JSON.stringify({ skill: "mine", surface: "cli", at: "not-a-date-hunter2secret" }),
      `{"skill":"mine","surface":"cli","at":"2026-12-15T15:00:00.000Z","pad":"${"x".repeat(100_000)}"}`,
      "not json at all hunter2secret",
    ]);
    const v = showAt(f, "mine");
    // The padded-but-valid line is a real recorded use; junk is not.
    expect(v.usage?.total).toBe(2);
    expect(v.usagePlain).not.toContain("hunter2secret");
    expect(JSON.stringify(v.usage)).not.toContain("hunter2secret");
  });

  test("API round-trip carries usage; client renders both modes, narrow facts wrap", async () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "mine", {});
    writeUsage(f, [JSON.stringify({ skill: "mine", surface: "board", at: "2026-12-15T15:00:00.000Z" })]);
    const req = new Request("http://127.0.0.1/api/skills/show", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "mine" }),
    });
    const res = await handleBoardApi(req, new URL(req.url), { cwd: f.proj, home: f.home });
    const json = (await res!.json()) as Record<string, unknown>;
    expect(json.usageAvailable).toBe(true);
    expect((json.usage as { total: number }).total).toBe(1);
    expect(String(json.usagePlain)).toContain("Used 1 time so far");
    const src = readFileSync(join(import.meta.dir, "..", "src", "server", "web.ts"), "utf-8");
    expect(src).toContain("fact('Used so far', body.usagePlain");
    expect(src).toContain("fact('Usage', 'counts unavailable')");
    expect(src).toContain("fact('Usage', 'never yet — reading does not count')");
    expect(src).toContain("['cli', 'agent', 'slash', 'board']");
    // Client JS lives in a template literal: the date regex must stay
    // double-escaped or it silently becomes /^d{4}-.../ in the page.
    expect(src).toContain("const last = /^\\\\d{4}-\\\\d{2}-\\\\d{2}/");
    // Narrow: fact labels take their own row, values wrap anywhere.
    expect(src).toContain(".skill-import-fact-label{flex-basis:100%}");
    expect(src).toContain(".skill-import-fact-value{color:var(--text);flex:1 1 16rem;overflow-wrap:anywhere}");
  });
});
