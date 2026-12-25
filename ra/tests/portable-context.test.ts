// portable-context.test.ts — ROADMAP portable-context conformance
// (2026-12-10 meta-watch): foreign skill/plugin fixtures (Claude Code
// + Codex shapes) import losslessly for mapped fields with unknown /
// unhonoured fields dropped BY NAME; RA skills export in the portable
// folder shape and round-trip. Originals byte-untouched (sha256).
// Session half is pinned by foreign-session-import.test.ts (03a5c77).
// Fixture secrets are fake by construction (fake-* values only).

import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverSkills } from "../src/skills.ts";
import { importSkill } from "../src/skills-import.ts";
import { exportSkill, SkillExportError } from "../src/skills-export.ts";
import { droppedFieldsNote, portableExportSkillMd, portableImportSkillMd } from "../src/skills-portable.ts";
import { readImportManifest } from "../src/skills-provenance.ts";
import { claudeSettingsToImport, importEntry } from "../src/plugins/import.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const tmpDirs: string[] = [];
afterEach(() => { while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true }); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ra-portable-"));
  tmpDirs.push(root);
  const home = join(root, "home"), proj = join(root, "proj"),
    bundled = join(root, "bundled"), src = join(root, "src");
  for (const d of [home, proj, bundled, src]) mkdirSync(d, { recursive: true });
  return { root, home, proj, bundled, src, opts: { home, bundledDir: bundled, cwd: proj } };
}
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
function sourceSkill(src: string, name: string, content: string): string {
  const dir = join(src, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), content);
  return dir;
}

const CLAUDE_SKILL = `---
name: claude-shape
description: Reviews diffs the Claude way.
allowed-tools: Read Grep
argument-hint: "[pr-number]"
disable-model-invocation: true
model: fake-model-1
context: fork
hooks:
  PreToolUse:
    - matcher: Bash
      hooks: [{ type: command, command: "echo fake-hook" }]
mystery-field: zzz
license: MIT
---

# Claude shape

Review $ARGUMENTS carefully.
`;

const CODEX_SKILL = `---
name: codex-shape
description: >
  Folded description
  across two lines.
license: Apache-2.0
compatibility: Requires git.
metadata:
  author: fake-author
  version: "1.0"
---

# Codex shape

Do the Codex thing.
`;

describe("foreign skill import — dropped by name, mapped lossless", () => {
  test("Claude Code shape: unhonoured+unknown dropped by name, body/license kept, original untouched", () => {
    const f = fixture();
    const dir = sourceSkill(f.src, "claude-shape", CLAUDE_SKILL);
    const before = sha(join(dir, "SKILL.md"));
    const r = importSkill(dir, f.opts);
    expect(r.droppedFields.map((d) => d.field)).toEqual([
      "allowed-tools", "argument-hint", "disable-model-invocation",
      "model", "context", "hooks", "mystery-field",
    ]);
    expect(r.warnings.join("\n")).toContain("disable-model-invocation");
    expect(r.warnings.join("\n")).toContain("mystery-field");
    const installed = readFileSync(r.installedPath, "utf-8");
    expect(installed).toContain("license: MIT");
    expect(installed).toContain("Review $ARGUMENTS carefully.");
    for (const gone of ["allowed-tools", "disable-model-invocation", "fake-model-1", "fake-hook", "mystery-field"]) {
      expect(installed).not.toContain(gone);
    }
    expect(sha(join(dir, "SKILL.md"))).toBe(before);
    const manifest = readImportManifest(join(f.home, ".ra", "skills", "claude-shape"));
    expect(manifest?.droppedFields?.map((d) => d.field)).toContain("hooks");
    const found = discoverSkills(f.proj, f.opts).skills.find((s) => s.name === "claude-shape");
    expect(found?.description).toBe("Reviews diffs the Claude way.");
  });

  test("Codex shape: folded description + nested metadata kept verbatim, sidecar named, nothing dropped", () => {
    const f = fixture();
    const dir = sourceSkill(f.src, "codex-shape", CODEX_SKILL);
    mkdirSync(join(dir, "agents"), { recursive: true });
    writeFileSync(join(dir, "agents", "openai.yaml"), "interface:\n  display_name: Fake\npolicy:\n  allow_implicit_invocation: false\n");
    const before = sha(join(dir, "SKILL.md"));
    const r = importSkill(dir, f.opts);
    expect(r.droppedFields).toEqual([]);
    expect(r.warnings.join("\n")).toContain("agents/openai.yaml");
    const installed = readFileSync(r.installedPath, "utf-8");
    expect(installed).toBe(CODEX_SKILL);
    expect(existsSync(join(f.home, ".ra", "skills", "codex-shape", "agents", "openai.yaml"))).toBe(true);
    expect(sha(join(dir, "SKILL.md"))).toBe(before);
    const found = discoverSkills(f.proj, f.opts).skills.find((s) => s.name === "codex-shape");
    expect(found?.description).toBe("Folded description across two lines.");
  });

  test("duplicate keys: first kept, duplicate dropped by name; CRLF preserved", () => {
    const raw = "---\r\nname: dup-skill\r\ndescription: First.\r\ndescription: Second.\r\n---\r\n\r\nBody.\r\n";
    const out = portableImportSkillMd(raw);
    expect(out.droppedFields).toEqual([
      { field: "description", reason: "duplicate frontmatter key (first occurrence kept)" },
    ]);
    expect(out.text).toContain("description: First.\r\n");
    expect(out.text).not.toContain("Second.");
    expect(out.text.endsWith("Body.\r\n")).toBe(true);
  });

  test("no frontmatter / empty input: import rewrite is identity, never crashes", () => {
    expect(portableImportSkillMd("").text).toBe("");
    expect(portableImportSkillMd("# Just a body\n").droppedFields).toEqual([]);
    const exp = portableExportSkillMd("# Just a body\n", "body-only");
    expect(exp.nameSynthesized).toBe(true);
    expect(exp.text).toContain("name: body-only");
    expect(exp.text).toContain("# Just a body");
  });

  test("plugin-store skill import applies the same rule; settings unknown keys dropped by name", () => {
    const f = fixture();
    const dir = sourceSkill(f.src, "claude-shape", CLAUDE_SKILL);
    const before = sha(join(dir, "SKILL.md"));
    const r = importEntry(
      { source: "claude-code", kind: "skill", name: "claude-shape", path: dir } as never,
      f.home,
    );
    expect(r.status).toBe("imported");
    expect(r.report.join("\n")).toContain("dropped on import");
    expect(r.report.join("\n")).toContain("allowed-tools");
    expect(readFileSync(join(f.home, ".ra", "skills", "claude-shape", "SKILL.md"), "utf-8"))
      .not.toContain("disable-model-invocation");
    expect(sha(join(dir, "SKILL.md"))).toBe(before);

    const settings = claudeSettingsToImport({
      permissions: { allow: ["Read"] }, env: { FAKE_KEY: "fake-value" },
      model: "fake-model-1", statusLine: { type: "command" }, mystery: true,
    });
    expect(settings.notes.join("\n")).toContain("dropped by name: statusLine, mystery");
    expect(settings.notes.join("\n")).not.toContain("fake-value");
  });
});

describe("RA skill export — portable folder shape", () => {
  function raSkill(f: ReturnType<typeof fixture>, name = "ra-shape") {
    const dir = join(f.home, ".ra", "skills", name);
    mkdirSync(join(dir, "scripts"), { recursive: true });
    writeFileSync(join(dir, "SKILL.md"),
      `---\nname: ${name}\ndescription: RA native skill.\nwhen-to-use: When RA applies.\nlicense: MIT\n---\n\n# ${name}\n\nBody stays exact.\n`);
    writeFileSync(join(dir, "scripts", "run.sh"), "echo fake\n");
    writeFileSync(join(dir, ".ra-import.json"), "{}\n");
    return dir;
  }

  test("export drops when-to-use by name, excludes provenance, original untouched, round-trips", () => {
    const f = fixture();
    const dir = raSkill(f);
    const before = sha(join(dir, "SKILL.md"));
    const dest = join(f.root, "out");
    const r = exportSkill("ra-shape", dest, f.opts);
    expect(r.droppedFields.map((d) => d.field)).toEqual(["when-to-use"]);
    expect(r.excludedFiles).toEqual([".ra-import.json"]);
    expect(r.files).toEqual(["SKILL.md", "scripts/run.sh"]);
    const exported = readFileSync(r.exportedPath, "utf-8");
    expect(exported).toContain("name: ra-shape");
    expect(exported).toContain("license: MIT");
    expect(exported).toContain("Body stays exact.");
    expect(exported).not.toContain("when-to-use");
    expect(existsSync(join(dest, "ra-shape", ".ra-import.json"))).toBe(false);
    expect(statSync(join(dest, "ra-shape", "scripts", "run.sh")).mode & 0o111).toBe(0);
    expect(sha(join(dir, "SKILL.md"))).toBe(before);

    // Round-trip: the exported folder imports into a fresh home losslessly.
    const g = fixture();
    const back = importSkill(join(dest, "ra-shape"), g.opts);
    expect(back.droppedFields).toEqual([]);
    expect(readFileSync(back.installedPath, "utf-8")).toBe(exported);
  });

  test("collision refuses without --force, replaces with it; own dir refused", () => {
    const f = fixture();
    const dir = raSkill(f);
    const dest = join(f.root, "out");
    exportSkill("ra-shape", dest, f.opts);
    expect(() => exportSkill("ra-shape", dest, f.opts)).toThrow(/already exists/);
    const again = exportSkill("ra-shape", dest, { ...f.opts, force: true });
    expect(again.warnings.join("\n")).toContain("replaced the existing folder");
    expect(() => exportSkill("ra-shape", join(f.home, ".ra", "skills"), { ...f.opts, force: true }))
      .toThrow(/own directory/);
    expect(existsSync(join(dir, "SKILL.md"))).toBe(true);
  });

  test("hostile: traversal/unknown names, dest-is-file, symlink support file refused by name", () => {
    const f = fixture();
    raSkill(f);
    for (const bad of ["../evil", "a/b", "", "x".repeat(65)]) {
      expect(() => exportSkill(bad, join(f.root, "out"), f.opts)).toThrow(SkillExportError);
    }
    expect(() => exportSkill("nope-skill", join(f.root, "out"), f.opts)).toThrow(/unknown skill/);
    const fileDest = join(f.root, "afile");
    writeFileSync(fileDest, "x");
    expect(() => exportSkill("ra-shape", fileDest, f.opts)).toThrow(/not a directory/);
    symlinkSync("/etc/hostname", join(f.home, ".ra", "skills", "ra-shape", "scripts", "link.sh"));
    expect(() => exportSkill("ra-shape", join(f.root, "out2"), f.opts)).toThrow(/symlink/);
    expect(existsSync(join(f.root, "out2", "ra-shape"))).toBe(false);
  });

  test("folder-named skill without frontmatter name: name synthesized + named in warnings", () => {
    const f = fixture();
    const dir = join(f.home, ".ra", "skills", "nameless");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), "---\ndescription: No name here.\n---\n\nBody.\n");
    const r = exportSkill("nameless", join(f.root, "out"), f.opts);
    expect(readFileSync(r.exportedPath, "utf-8")).toContain("name: nameless");
    expect(r.warnings.join("\n")).toContain("synthesized");
  });
});

describe("CLI surface", () => {
  test("skills export --json + usage errors exit 2; import names dropped fields", () => {
    const f = fixture();
    const dir = join(f.home, ".ra", "skills", "cli-skill");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"),
      "---\nname: cli-skill\ndescription: CLI skill.\nwhen-to-use: When CLI.\n---\n\nBody.\n");
    const env = { ...process.env, HOME: f.home, RA_PLUGIN_HOME: f.home };
    const run = (args: string[]) =>
      spawnSync("bun", ["run", CLI, ...args], { encoding: "utf-8", env, cwd: f.proj });

    const ok = run(["skills", "export", "cli-skill", join(f.root, "out"), "--json"]);
    expect(ok.status).toBe(0);
    const parsed = JSON.parse(ok.stdout);
    expect(parsed.droppedFields.map((d: { field: string }) => d.field)).toEqual(["when-to-use"]);
    expect(existsSync(join(f.root, "out", "cli-skill", "SKILL.md"))).toBe(true);

    expect(run(["skills", "export", "cli-skill"]).status).toBe(2);
    expect(run(["skills", "export", "cli-skill", join(f.root, "o2"), "--project"]).status).toBe(2);
    expect(run(["skills", "export", "ghost", join(f.root, "o3")]).status).toBe(2);

    const srcDir = sourceSkill(f.src, "claude-shape", CLAUDE_SKILL);
    const imp = run(["skills", "import", srcDir]);
    expect(imp.status).toBe(0);
    expect(imp.stdout).toContain("dropped on import");
    expect(imp.stdout).toContain("mystery-field");
  });
});

describe("skills-portable hostile bounds (W1-m)", () => {
  test("synthesized name cannot inject frontmatter keys or break the fence", () => {
    const out = portableExportSkillMd("# body\n", "evil\nallowed-tools: Bash\n---\nPWNED");
    expect(out.text).toBe("---\nname: evil-allowed-tools-Bash-----PWNED\n---\n\n# body\n");
    expect(out.text).not.toContain("\nallowed-tools:");
    const fm = portableExportSkillMd("---\ndescription: d\n---\nBody\n", "x\nhooks: evil");
    expect(fm.text).not.toContain("\nhooks:");
    expect(portableExportSkillMd("# b\n", "x".repeat(100_000)).text.length).toBeLessThan(200);
    // Junk / unusable names synthesize nothing rather than fabricate.
    for (const bad of [null, 42, {}, "", "---", "\n\n"] as never[]) {
      const r = portableExportSkillMd("# b\n", bad);
      expect(r.nameSynthesized).toBe(false);
      expect(r.text).toBe("# b\n");
    }
    // Normal name byte-identical.
    expect(portableExportSkillMd("# b\n", "body-only").text).toBe("---\nname: body-only\n---\n\n# b\n");
  });

  test("dropped-field report is capped with the omission named", () => {
    let fm = "---\nname: x\n";
    for (let i = 0; i < 20_000; i++) fm += `unk${i}: v\n`;
    fm += "---\nbody\n";
    const r = portableImportSkillMd(fm);
    expect(r.droppedFields.length).toBe(51);
    expect(r.droppedFields[50]).toEqual({
      field: "+19950 more",
      reason: "further dropped fields omitted from this report (count named, list capped)",
    });
    expect(droppedFieldsNote(r.droppedFields)!.length).toBeLessThan(5_000);
    let dup = "---\nname: x\n";
    for (let i = 0; i < 20_000; i++) dup += "name: y\n";
    dup += "---\nbody\n";
    expect(portableImportSkillMd(dup).droppedFields.length).toBe(51);
  });

  test("junk input shapes never throw; normal note byte-identical", () => {
    for (const bad of [null, 42, {}, []] as never[]) {
      expect(portableImportSkillMd(bad)).toEqual({ text: "", keptFields: [], droppedFields: [], nameSynthesized: false });
    }
    expect(droppedFieldsNote(null as never)).toBeNull();
    expect(droppedFieldsNote([])).toBeNull();
    const huge = droppedFieldsNote(
      Array.from({ length: 5_000 }, (_, i) => ({ field: `f${i}`, reason: "r".repeat(500) })),
    )!;
    expect(huge.length).toBeLessThan(15_000);
    expect(huge).toContain("+4949 more");
    expect(droppedFieldsNote([{ field: "allowed-tools", reason: "tool restriction RA does not enforce per-skill" }]))
      .toBe("frontmatter fields dropped on import (named, not silently kept — RA does not honour them): allowed-tools (tool restriction RA does not enforce per-skill)");
  });
});
