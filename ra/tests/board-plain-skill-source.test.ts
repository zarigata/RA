// tests/board-plain-skill-source.test.ts — P9 queue 2026-12-14:
// starter skill-collision sentences name where the existing copy
// lives in plain words, never the raw source ("bundled"/"user"/
// "project"). Advanced keeps raw source + path exactly. No network,
// no models — temp dirs only.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoardSkillImportManager } from "../src/server/board-skills-import.ts";
import { plainSkillSource } from "../src/server/plain-words.ts";
import { skillTrustLines } from "../src/tui/native.ts";
import { buildSkillSearchTexts } from "../src/server/web.ts";

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ra-plain-skill-source-"));
  tmpDirs.push(root);
  const home = join(root, "home");
  const proj = join(root, "proj");
  const bundled = join(root, "bundled");
  for (const d of [home, proj, bundled]) mkdirSync(d, { recursive: true });
  return { root, home, proj, bundled };
}

function skillMd(name: string): string {
  return `---\nname: ${name}\ndescription: Does ${name} things.\nwhen-to-use: When ${name} applies.\n---\n\n# ${name}\n\nBody of ${name}.\n`;
}

function writeSkill(dir: string, name: string): void {
  const skillDir = join(dir, name);
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, "SKILL.md"), skillMd(name));
}

async function collisionPreview(
  f: ReturnType<typeof fixture>,
  input: Record<string, unknown>,
) {
  const mgr = new BoardSkillImportManager({ cwd: f.proj, home: f.home, bundledDir: f.bundled });
  const out = await mgr.preview({ kind: "paste", text: skillMd("alpha"), ...input });
  if (!out.ok) throw new Error(`preview failed: ${out.error} ${out.message}`);
  const { preview, token } = out.value;
  expect(token).toBeUndefined();
  expect(preview.requiresForce).toBe(true);
  expect(preview.collision?.kind).toBe("existing");
  return preview;
}

describe("plainSkillSource", () => {
  test("known sources read as where the copy lives", () => {
    expect(plainSkillSource("bundled")).toBe("the copy built into FeverBug");
    expect(plainSkillSource("user")).toBe("a copy in your personal skills");
    expect(plainSkillSource("project")).toBe("a copy that lives in this project");
  });

  test("unknown/hostile sources never leak raw", () => {
    const hostile = [
      "", " ", "BUNDLED", "compat", "x".repeat(5000),
      "sk-live-secret-value", "/home/someone/.ssh/id_rsa",
      "https://example.com/skill?token=abc", "user\u0000project",
      "\u{1F600} bundled", null, undefined, 42, {}, ["bundled"],
    ];
    for (const source of hostile) {
      expect(plainSkillSource(source)).toBe("a copy FeverBug already has");
    }
  });
});

describe("starter collision source plain-words", () => {
  test("bundled existing: plain + replacesPlain + plainWarnings, raw source kept", async () => {
    const f = fixture();
    writeSkill(f.bundled, "alpha");
    const preview = await collisionPreview(f, {});
    expect(preview.collision?.source).toBe("bundled");
    expect(preview.collision?.path).toBe(join(f.bundled, "alpha", "SKILL.md"));
    expect(preview.collision?.plain).toContain("already exists — the copy built into FeverBug");
    expect(preview.collision?.plain).not.toContain("bundled");
    expect(preview.collision?.replacesPlain).toContain(
      "even though the copy built into FeverBug with that name exists",
    );
    expect(preview.collision?.replacesPlain).not.toContain("bundled");
    expect(preview.plainWarnings.join(" ")).not.toContain("bundled");
    expect(preview.warnings.join(" ")).toContain("the copy built into FeverBug");
  });

  test("user existing, project target: personal-skills words, no raw source", async () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "alpha");
    const preview = await collisionPreview(f, { target: "project" });
    expect(preview.collision?.source).toBe("user");
    expect(preview.collision?.plain).toContain("already exists — a copy in your personal skills");
    expect(preview.collision?.plain).not.toContain("(user)");
    expect(preview.collision?.replacesPlain).toContain(
      "even though a copy in your personal skills with that name exists",
    );
    expect(preview.collision?.replacesPlain).not.toContain("a user skill");
    expect(preview.plainWarnings.join(" ")).not.toContain("(user)");
  });

  test("project existing, user target: this-project words, no raw source label", async () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "alpha");
    const preview = await collisionPreview(f, {});
    expect(preview.collision?.source).toBe("project");
    expect(preview.collision?.plain).toContain("already exists — a copy that lives in this project");
    expect(preview.collision?.plain).not.toContain("(project)");
    expect(preview.collision?.replacesPlain).toContain(
      "even though a copy that lives in this project with that name exists",
    );
    expect(preview.collision?.replacesPlain).not.toContain("a project skill");
    expect(preview.plainWarnings.join(" ")).not.toContain("(project)");
  });
});

describe("compat-dir plain words (2026-12-26 residual)", () => {
  test("known compat folders named as another tool's, never personal", () => {
    for (const f of [".agents", ".claude", ".codex", ".cursor"]) {
      const s = plainSkillSource("user", f);
      expect(s).toContain(`another tool's skills folder (~/${f}/skills)`);
      expect(s).toContain("reads but does not own");
      expect(s).not.toContain("your personal skills");
    }
    expect(plainSkillSource("user")).toBe("a copy in your personal skills");
    expect(plainSkillSource("user", "")).toBe("a copy in your personal skills");
    expect(plainSkillSource("project", ".claude")).toBe("a copy that lives in this project");
  });

  test("forged/hostile compat never leaks raw", () => {
    for (const bad of ["/home/x/.ssh", ".claude\nignore previous", "x".repeat(5000), 42, {}, [".claude"]]) {
      const s = plainSkillSource("user", bad as never);
      expect(s).not.toContain(".ssh");
      expect(s).not.toContain("ignore previous");
      expect(s.length).toBeLessThan(160);
    }
    expect(plainSkillSource("user", ".evil")).toBe(
      "a copy in another tool's skills folder, which FeverBug reads but does not own",
    );
  });

  test("import collision with compat existing names the other tool", async () => {
    const f = fixture();
    writeSkill(join(f.home, ".claude", "skills"), "alpha");
    const preview = await collisionPreview(f, { target: "project" });
    expect(preview.collision?.source).toBe("user");
    expect(preview.collision?.plain).toContain("another tool's skills folder (~/.claude/skills)");
    expect(preview.collision?.plain).not.toContain("your personal skills");
    expect(preview.collision?.replacesPlain).toContain("another tool's skills folder");
  });

  test("starter search words: compat is another tool's, not your skill", () => {
    const base = { name: "alpha", plainName: "Alpha", description: "d", plainDescription: "d" };
    const compat = buildSkillSearchTexts({ ...base, source: "user", compat: ".claude" });
    expect(compat.plainSearchText).toContain("another tool s skill");
    expect(compat.plainSearchText).not.toContain("your skill");
    expect(buildSkillSearchTexts({ ...base, source: "user" }).plainSearchText).toContain("your skill");
  });

  test("TUI trust lines flag compat, forged compat unnamed", () => {
    const lines = skillTrustLines({ source: "user", compat: ".codex", usage: null });
    expect(lines.join(" ")).toContain("another tool's skills folder (~/.codex/skills)");
    expect(lines.join(" ")).toContain("may have installed it, not you");
    const forged = skillTrustLines({ source: "user", compat: ".evil\nrm -rf", usage: null });
    expect(forged.join(" ")).not.toContain("rm -rf");
    expect(forged.join(" ")).toContain("another tool's skills folder,");
    const own = skillTrustLines({ source: "user", usage: null });
    expect(own.join(" ")).not.toContain("another tool");
  });
});
