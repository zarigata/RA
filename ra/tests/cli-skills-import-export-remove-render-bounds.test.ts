import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  formatSkillExportResultCli,
  formatSkillImportResultCli,
  formatSkillRemovePlanCli,
  formatSkillRemoveResultCli,
} from "../src/cli-output.ts";

const H = "x".repeat(100_000);
const many = (n: number) => Array.from({ length: n }, () => H);

describe("cli skills import/export/remove render bounds (W1-m)", () => {
  test("normal remove plan byte-identical (visible, imported, usage, underneath)", () => {
    const plan = {
      name: "demo", origin: "user", visible: true, fileCount: 2, totalBytes: 123,
      skillMdSha256: "abc123",
      target: {
        description: "Does demo things", dir: "/home/u/.ra/skills/demo", problem: undefined,
        imported: { source: "https://example.com/demo", finalUrl: "https://cdn.example.com/demo", importedAt: "2026-12-01T00:00:00Z", scripts: ["run.sh"], tampered: ["SKILL.md changed since import"] },
      },
      usage: { total: 3, lastAt: "2026-12-20T10:00:00Z" },
      hiddenBy: [],
      underneath: [
        { source: "project", dir: "/proj/.ra/skills/demo", description: "Project copy", problem: undefined },
        { source: "bundled", dir: "/ra/skills/demo" },
      ],
    };
    expect(formatSkillRemovePlanCli("FeverBug", plan)).toBe([
      "skill 'demo' [user] — Does demo things",
      "folder: /home/u/.ra/skills/demo (2 files, 123 bytes)",
      "sha256: abc123",
      "imported (untrusted) from https://example.com/demo (final: https://cdn.example.com/demo) on 2026-12-01T00:00:00Z; scripts inert, deleted with the folder: run.sh",
      "! SKILL.md changed since import",
      "used 3 times (last 2026-12-20); usage history is kept, labelled 'demo', after removal",
      "note: underneath is the project copy (/proj/.ra/skills/demo) — Project copy; removing this copy reveals it and FeverBug will use that one",
      "note: also underneath: bundled copy (/ra/skills/demo)",
    ].join("\n"));
  });

  test("normal remove plan variants: hidden, broken, no-copy, never used", () => {
    const base = { name: "demo", origin: "project", fileCount: 1, totalBytes: 5, skillMdSha256: "ff", usage: null, hiddenBy: [], underneath: [] };
    expect(formatSkillRemovePlanCli("FeverBug", { ...base, visible: false, target: { dir: "/p/demo", problem: "bad frontmatter" }, hiddenBy: [{ source: "user", dir: "/u/demo" }] }))
      .toContain("note: this copy is hidden behind the user copy (/u/demo)");
    expect(formatSkillRemovePlanCli("FeverBug", { ...base, visible: true, target: { dir: "/p/demo", problem: "bad frontmatter" } }))
      .toContain("note: this copy is broken and refused by discovery: bad frontmatter");
    expect(formatSkillRemovePlanCli("FeverBug", { ...base, visible: true, target: { dir: "/p/demo" } }))
      .toContain("note: no other copy underneath — FeverBug will forget 'demo' entirely");
  });

  test("hostile remove plan bounded + omission named", () => {
    const out = formatSkillRemovePlanCli("FeverBug", {
      name: H, origin: H, visible: true, fileCount: 1, totalBytes: 1, skillMdSha256: H,
      target: { description: H, dir: H, problem: H, imported: { source: H, finalUrl: H + "y", importedAt: H, scripts: many(1000), tampered: many(1000) } },
      usage: { total: 1, lastAt: H }, hiddenBy: [],
      underneath: many(1000).map(() => ({ source: H, dir: H, description: H, problem: H })),
    });
    expect(out.length).toBeLessThan(600_000);
    expect(out).toContain("truncated in skills remove render");
    expect(out).toContain("more scripts omitted in skills remove render");
    expect(out).toContain("more omitted in skills remove render");
    expect(out).toContain("Showing 100 of 999 underneath copies");
  });

  test("normal import/export/remove results byte-identical", () => {
    expect(formatSkillImportResultCli({ name: "demo", source: "https://x/demo", installedPath: "/u/demo/SKILL.md", files: ["a", "b"], warnings: ["scripts inert"] }))
      .toBe("skill 'demo' imported (untrusted) from https://x/demo\ninstalled: /u/demo/SKILL.md (2 files)\nnote: scripts inert\ncheck it with: ra skills show demo");
    expect(formatSkillExportResultCli({ name: "demo", source: "user", exportedPath: "/out/demo", files: ["a"], warnings: [] }))
      .toBe("skill 'demo' exported (user) to /out/demo (1 file)");
    expect(formatSkillRemoveResultCli("FeverBug", { name: "demo", removedDir: "/u/demo", fileCount: 1, wasVisible: true, revealed: { source: "project", dir: "/p/demo" }, usageKept: { total: 2 } }))
      .toBe("skill 'demo' removed: /u/demo (1 file)\nrevealed: the project copy (/p/demo) is now the 'demo' FeverBug uses\nusage history kept: 2 past uses stay labelled 'demo'");
    expect(formatSkillRemoveResultCli("FeverBug", { name: "demo", removedDir: "/u/demo", fileCount: 2, wasVisible: false, revealed: { dir: "/p/demo" }, usageKept: null }))
      .toContain("the visible 'demo' is unchanged (/p/demo)");
  });

  test("hostile import/export/remove results bounded, hostile shapes no crash", () => {
    const imp = formatSkillImportResultCli({ name: H, source: H, installedPath: H, files: many(5), warnings: many(1000) });
    expect(imp.length).toBeLessThan(300_000);
    expect(imp).toContain("Showing 100 of 1000 warnings");
    const exp = formatSkillExportResultCli({ name: H, source: H, exportedPath: H, files: [], warnings: many(1000) });
    expect(exp.length).toBeLessThan(300_000);
    expect(exp).toContain("Showing 100 of 1000 warnings");
    const rem = formatSkillRemoveResultCli("FeverBug", { name: H, removedDir: H, fileCount: 1, wasVisible: true, revealed: { source: H, dir: H }, usageKept: { total: 1 } });
    expect(rem.length).toBeLessThan(10_000);
    for (const bad of [null, undefined, {}, { target: null, hiddenBy: "x", underneath: 7 }, { name: 42, target: { imported: { scripts: "x", tampered: null } } }]) {
      expect(() => formatSkillRemovePlanCli("FeverBug", bad)).not.toThrow();
    }
    expect(() => formatSkillImportResultCli(null)).not.toThrow();
    expect(() => formatSkillExportResultCli(undefined)).not.toThrow();
    expect(() => formatSkillRemoveResultCli("FeverBug", null)).not.toThrow();
  });

  test("cli.ts wires formatters, no inline hostile joins left in skills import/export/remove", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
    expect(cli).toContain("formatSkillRemovePlanCli(APP_NAME, plan)");
    expect(cli).toContain("formatSkillImportResultCli(result)");
    expect(cli).toContain("formatSkillExportResultCli(result)");
    expect(cli).toContain("formatSkillRemoveResultCli(APP_NAME, result)");
    expect(cli).not.toContain("t.imported.scripts.join");
    expect(cli).not.toContain("result.warnings.map");
  });
});
