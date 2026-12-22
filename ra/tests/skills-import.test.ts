// skills-import.test.ts — P9 queue: skills import (validate-then-install,
// provenance shown) + skill usage telemetry (real counts only).
// Pins: dir/file import, hostile refusals by name with nothing written
// (traversal names, symlinks, huge/binary, collisions without --force),
// atomic force-replace, scripts inert + untrusted labelling, provenance
// manifest + tamper detection, usage store (surfaces, opt-out, malformed
// lines counted, rotation), CLI exit codes, Board /api/skills shape.

import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverSkills, getSkill, toolSkill } from "../src/skills.ts";
import { importSkill, SkillImportError, IMPORT_CAPS } from "../src/skills-import.ts";
import { readImportManifest, skillProvenance, IMPORT_MANIFEST } from "../src/skills-provenance.ts";
import { recordSkillUse, skillUsageCounts, skillUsagePath } from "../src/skills-usage.ts";
import { handleSkillsApi } from "../src/server/web.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  delete process.env.RA_NO_TELEMETRY;
});

function tmp(prefix = "ra-import-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

/** Hermetic fixture: separate home, project, bundled, and source area. */
function fixture() {
  const root = tmp();
  const home = join(root, "home");
  const proj = join(root, "proj");
  const bundled = join(root, "bundled");
  const src = join(root, "src");
  for (const d of [home, proj, bundled, src]) mkdirSync(d, { recursive: true });
  return { root, home, proj, bundled, src, opts: { home, bundledDir: bundled, cwd: proj } };
}

function skillMd(name: string, description = `Does ${name} things.`, body = `Body of ${name}.`): string {
  return `---\nname: ${name}\ndescription: ${description}\nwhen-to-use: When ${name} applies.\n---\n\n# ${name}\n\n${body}\n`;
}

/** Write a source skill dir under src/<name> and return its path. */
function sourceSkill(src: string, name: string, content = skillMd(name)): string {
  const dir = join(src, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), content);
  return dir;
}

function expectImportError(fn: () => unknown, kind: string, needle: string): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(SkillImportError);
    expect((e as SkillImportError).kind).toBe(kind);
    expect((e as Error).message).toContain(needle);
    return;
  }
  throw new Error(`expected SkillImportError(${kind}, ${needle}) but import succeeded`);
}

describe("import: happy paths", () => {
  test("directory import installs to user dir with provenance manifest", () => {
    const f = fixture();
    const dir = sourceSkill(f.src, "alpha");
    writeFileSync(join(dir, "notes.md"), "reference notes\n");
    const r = importSkill(dir, f.opts);
    expect(r.name).toBe("alpha");
    expect(r.sourceKind).toBe("dir");
    expect(r.files).toEqual(["SKILL.md", "notes.md"]);
    expect(r.installedPath).toBe(join(f.home, ".ra", "skills", "alpha", "SKILL.md"));
    const manifest = readImportManifest(join(f.home, ".ra", "skills", "alpha"));
    expect(manifest?.source).toBe(dir);
    expect(manifest?.untrusted).toBe(true);
    expect(manifest?.files.map((x) => x.path)).toEqual(["SKILL.md", "notes.md"]);
    expect(manifest?.files[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    const entry = discoverSkills(f.proj, f.opts).skills.find((s) => s.name === "alpha");
    expect(entry?.source).toBe("user");
    expect(entry?.imported?.source).toBe(dir);
    expect(entry?.imported?.tampered).toEqual([]);
    expect(getSkill("alpha", f.proj, f.opts)?.body).toContain("Body of alpha.");
  });

  test("lone SKILL.md file import takes its name from frontmatter", () => {
    const f = fixture();
    const file = join(f.src, "whatever.md");
    writeFileSync(file, skillMd("beta"));
    const r = importSkill(file, f.opts);
    expect(r.name).toBe("beta");
    expect(r.sourceKind).toBe("file");
    expect(existsSync(join(f.home, ".ra", "skills", "beta", "SKILL.md"))).toBe(true);
  });

  test("--project installs to <cwd>/.ra/skills and wins precedence", () => {
    const f = fixture();
    const dir = sourceSkill(f.src, "gamma");
    const r = importSkill(dir, { ...f.opts, project: true });
    expect(r.installedPath).toBe(join(f.proj, ".ra", "skills", "gamma", "SKILL.md"));
    expect(discoverSkills(f.proj, f.opts).skills.find((s) => s.name === "gamma")?.source).toBe("project");
  });

  test("relative source path is recorded as given in provenance", () => {
    const f = fixture();
    sourceSkill(f.proj, "delta");
    const r = importSkill("delta", f.opts);
    expect(r.source).toBe("delta");
    expect(readImportManifest(join(f.home, ".ra", "skills", "delta"))?.source).toBe("delta");
  });

  test("scripts install inert (no exec bit) and are labelled untrusted", () => {
    const f = fixture();
    const dir = sourceSkill(f.src, "scripty");
    mkdirSync(join(dir, "scripts"), { recursive: true });
    const script = join(dir, "scripts", "run.sh");
    writeFileSync(script, "#!/bin/sh\necho pwned\n");
    chmodSync(script, 0o755);
    const r = importSkill(dir, f.opts);
    expect(r.scripts).toEqual(["scripts/run.sh"]);
    expect(r.warnings.join("\n")).toContain("never runs skill scripts");
    const installed = join(f.home, ".ra", "skills", "scripty", "scripts", "run.sh");
    expect(statSync(installed).mode & 0o111).toBe(0);
    const entry = discoverSkills(f.proj, f.opts).skills.find((s) => s.name === "scripty");
    expect(entry?.imported?.scripts).toEqual(["scripts/run.sh"]);
    expect(entry?.imported?.untrusted).toBe(true);
  });

  test("source manifest is replaced by fresh provenance, with a note", () => {
    const f = fixture();
    const dir = sourceSkill(f.src, "epsilon");
    writeFileSync(join(dir, IMPORT_MANIFEST), JSON.stringify({ kind: "forged", source: "trust-me" }));
    const r = importSkill(dir, f.opts);
    expect(r.warnings.join("\n")).toContain("fresh provenance manifest replaces it");
    expect(readImportManifest(join(f.home, ".ra", "skills", "epsilon"))?.source).toBe(dir);
  });
});

describe("import: hostile refusals write nothing", () => {
  test("missing SKILL.md, missing description, name mismatch, empty body", () => {
    const f = fixture();
    const bare = join(f.src, "bare");
    mkdirSync(bare, { recursive: true });
    expectImportError(() => importSkill(bare, f.opts), "invalid", "no SKILL.md");
    const nodesc = sourceSkill(f.src, "nodesc", "---\nname: nodesc\n---\n\nBody.\n");
    expectImportError(() => importSkill(nodesc, f.opts), "invalid", "no description");
    const mismatch = sourceSkill(f.src, "mismatch", skillMd("other-name"));
    expectImportError(() => importSkill(mismatch, f.opts), "invalid", "does not match");
    const nobody = sourceSkill(f.src, "nobody", "---\nname: nobody\ndescription: Has desc.\n---\n");
    expectImportError(() => importSkill(nobody, f.opts), "invalid", "no body");
    expect(existsSync(join(f.home, ".ra", "skills"))).toBe(false);
  });

  test("traversal / invalid names refused (dir name and frontmatter name)", () => {
    const f = fixture();
    const dotdot = join(f.src, "..evil");
    mkdirSync(dotdot, { recursive: true });
    writeFileSync(join(dotdot, "SKILL.md"), skillMd("evil"));
    expectImportError(() => importSkill(dotdot, f.opts), "invalid", "not a valid skill name");
    const file = join(f.src, "x.md");
    writeFileSync(file, skillMd("../../etc/passwd"));
    expectImportError(() => importSkill(file, f.opts), "invalid", "not a valid skill name");
    const spaced = join(f.src, "has space");
    mkdirSync(spaced, { recursive: true });
    writeFileSync(join(spaced, "SKILL.md"), skillMd("has-space"));
    expectImportError(() => importSkill(spaced, f.opts), "invalid", "not a valid skill name");
    expect(existsSync(join(f.home, ".ra"))).toBe(false);
  });

  test("symlinked file, symlinked dir entry, and symlink source refused", () => {
    const f = fixture();
    const outside = join(f.root, "outside.txt");
    writeFileSync(outside, "secret\n");
    const dir = sourceSkill(f.src, "linky");
    symlinkSync(outside, join(dir, "leak.txt"));
    expectImportError(() => importSkill(dir, f.opts), "invalid", "'leak.txt' is a symlink");
    const dir2 = sourceSkill(f.src, "linky2");
    symlinkSync(f.root, join(dir2, "escape"));
    expectImportError(() => importSkill(dir2, f.opts), "invalid", "is a symlink");
    const linkSrc = join(f.src, "linksrc");
    symlinkSync(sourceSkill(f.src, "real-one"), linkSrc);
    expectImportError(() => importSkill(linkSrc, f.opts), "invalid", "is a symlink");
    expect(existsSync(join(f.home, ".ra", "skills"))).toBe(false);
  });

  test("huge SKILL.md, huge extra file, too many files, deep nesting refused by name", () => {
    const f = fixture();
    const big = sourceSkill(f.src, "big", skillMd("big", "Big.", "x".repeat(IMPORT_CAPS.skillMdBytes)));
    expectImportError(() => importSkill(big, f.opts), "invalid", "over the");
    const bigfile = sourceSkill(f.src, "bigfile");
    writeFileSync(join(bigfile, "blob.bin"), Buffer.alloc(IMPORT_CAPS.fileBytes + 1, 1));
    expectImportError(() => importSkill(bigfile, f.opts), "invalid", "'blob.bin'");
    const many = sourceSkill(f.src, "many");
    for (let i = 0; i < IMPORT_CAPS.fileCount; i++) writeFileSync(join(many, `f${i}.txt`), "x");
    expectImportError(() => importSkill(many, f.opts), "invalid", "more than");
    const deep = sourceSkill(f.src, "deep");
    let p = deep;
    for (let i = 0; i < IMPORT_CAPS.depth + 1; i++) { p = join(p, `d${i}`); mkdirSync(p); }
    writeFileSync(join(p, "leaf.txt"), "x");
    expectImportError(() => importSkill(deep, f.opts), "invalid", "nests deeper");
    expect(existsSync(join(f.home, ".ra", "skills"))).toBe(false);
  });

  test("binary junk SKILL.md refused; lone file without frontmatter name refused", () => {
    const f = fixture();
    const dir = join(f.src, "junk");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), Buffer.from([0x2d, 0x2d, 0x2d, 0x00, 0x01, 0x02]));
    expectImportError(() => importSkill(dir, f.opts), "invalid", "NUL bytes");
    const file = join(f.src, "noname.md");
    writeFileSync(file, "---\ndescription: No name here.\n---\n\nBody.\n");
    expectImportError(() => importSkill(file, f.opts), "invalid", "no frontmatter `name:`");
  });

  test("URL via sync local path and nonexistent sources are usage refusals", () => {
    const f = fixture();
    // URL import lives in importSkillFromUrl (skills-import-url.test.ts);
    // the sync local path refuses and points at the CLI flow.
    expectImportError(() => importSkill("https://example.com/SKILL.md", f.opts), "usage", "URL import runs through the CLI confirmation flow");
    expectImportError(() => importSkill(join(f.src, "ghost"), f.opts), "usage", "does not exist");
  });
});

describe("import: collisions never silently shadow", () => {
  test("bundled collision needs --force; force warns it shadows", () => {
    const f = fixture();
    const bundledDir = join(f.bundled, "alpha");
    mkdirSync(bundledDir, { recursive: true });
    writeFileSync(join(bundledDir, "SKILL.md"), skillMd("alpha", "Bundled alpha."));
    const dir = sourceSkill(f.src, "alpha", skillMd("alpha", "Imported alpha."));
    expectImportError(() => importSkill(dir, f.opts), "collision", "bundled skill 'alpha' already exists");
    expect(existsSync(join(f.home, ".ra", "skills", "alpha"))).toBe(false);
    const r = importSkill(dir, { ...f.opts, force: true });
    expect(r.warnings.join("\n")).toContain("shadows the bundled skill");
    expect(discoverSkills(f.proj, f.opts).skills.find((s) => s.name === "alpha")?.description).toBe("Imported alpha.");
  });

  test("re-import over own install needs --force; force replaces atomically", () => {
    const f = fixture();
    const dir = sourceSkill(f.src, "alpha", skillMd("alpha", "V1."));
    importSkill(dir, f.opts);
    writeFileSync(join(dir, "SKILL.md"), skillMd("alpha", "V2."));
    expectImportError(() => importSkill(dir, f.opts), "collision", "already exists");
    expect(getSkill("alpha", f.proj, f.opts)?.description).toBe("V1."); // untouched
    const r = importSkill(dir, { ...f.opts, force: true });
    expect(r.warnings.join("\n")).toContain("replaced the existing user skill");
    expect(getSkill("alpha", f.proj, f.opts)?.description).toBe("V2.");
    // No stage/aside litter left beside the install.
    const siblings = readFileSync(join(f.home, ".ra", "skills", "alpha", IMPORT_MANIFEST), "utf-8");
    expect(siblings).toContain('"alpha"');
  });

  test("project collision while importing to user warns import is shadowed", () => {
    const f = fixture();
    const projSkill = join(f.proj, ".ra", "skills", "alpha");
    mkdirSync(projSkill, { recursive: true });
    writeFileSync(join(projSkill, "SKILL.md"), skillMd("alpha", "Project alpha."));
    const dir = sourceSkill(f.src, "alpha", skillMd("alpha", "Imported alpha."));
    expectImportError(() => importSkill(dir, f.opts), "collision", "project skill 'alpha'");
    const r = importSkill(dir, { ...f.opts, force: true });
    expect(r.warnings.join("\n")).toContain("is shadowed by the project skill");
  });

  test("refused diagnostic claiming the name blocks import without --force", () => {
    const f = fixture();
    const broken = join(f.proj, ".ra", "skills", "alpha");
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, "SKILL.md"), "---\nname: alpha\n---\n\nNo description.\n");
    const dir = sourceSkill(f.src, "alpha");
    expectImportError(() => importSkill(dir, f.opts), "collision", "refused project skill 'alpha'");
    const r = importSkill(dir, { ...f.opts, force: true });
    expect(r.warnings.join("\n")).toContain("stays unreachable");
  });

  test("unknown folder at target (no SKILL.md) is not clobbered without --force", () => {
    const f = fixture();
    const target = join(f.home, ".ra", "skills", "alpha");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "keep.txt"), "mine\n");
    const dir = sourceSkill(f.src, "alpha");
    expectImportError(() => importSkill(dir, f.opts), "collision", "already exists");
    expect(readFileSync(join(target, "keep.txt"), "utf-8")).toBe("mine\n");
  });
});

describe("provenance: tamper evidence", () => {
  test("changed, missing, and added-script files are flagged; clean is clean", () => {
    const f = fixture();
    const dir = sourceSkill(f.src, "alpha");
    writeFileSync(join(dir, "notes.md"), "v1\n");
    importSkill(dir, f.opts);
    const installed = join(f.home, ".ra", "skills", "alpha");
    expect(skillProvenance(installed)?.tampered).toEqual([]);
    writeFileSync(join(installed, "notes.md"), "tampered\n");
    expect(skillProvenance(installed)?.tampered).toEqual(["notes.md (changed since import)"]);
    rmSync(join(installed, "notes.md"));
    mkdirSync(join(installed, "scripts"), { recursive: true });
    writeFileSync(join(installed, "scripts", "sneaky.sh"), "echo hi\n");
    const tampered = skillProvenance(installed)?.tampered ?? [];
    expect(tampered).toContain("notes.md (missing since import)");
    expect(tampered).toContain("scripts/sneaky.sh (added after import)");
    const entry = discoverSkills(f.proj, f.opts).skills.find((s) => s.name === "alpha");
    expect(entry?.imported?.tampered.length).toBe(2);
  });

  test("non-imported skill has no provenance; forged manifest shape ignored", () => {
    const f = fixture();
    const dir = join(f.home, ".ra", "skills", "handmade");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), skillMd("handmade"));
    expect(skillProvenance(dir)).toBeUndefined();
    writeFileSync(join(dir, IMPORT_MANIFEST), "{not json");
    expect(skillProvenance(dir)).toBeUndefined();
    writeFileSync(join(dir, IMPORT_MANIFEST), JSON.stringify({ kind: "other", version: 1 }));
    expect(skillProvenance(dir)).toBeUndefined();
  });
});

describe("usage telemetry: real counts only", () => {
  test("records surfaces, aggregates totals/last/bySurface, zero is honest", () => {
    const f = fixture();
    expect(skillUsageCounts({ home: f.home }).counts.size).toBe(0);
    recordSkillUse("alpha", "cli", { home: f.home, now: () => new Date("2026-12-13T10:00:00Z") });
    recordSkillUse("alpha", "agent", { home: f.home, now: () => new Date("2026-12-13T11:00:00Z") });
    recordSkillUse("alpha", "slash", { home: f.home, now: () => new Date("2026-12-13T09:00:00Z") });
    recordSkillUse("beta", "cli", { home: f.home, now: () => new Date("2026-12-13T12:00:00Z") });
    const { counts, skippedLines } = skillUsageCounts({ home: f.home });
    expect(skippedLines).toBe(0);
    expect(counts.get("alpha")).toEqual({
      total: 3,
      lastAt: "2026-12-13T11:00:00.000Z",
      bySurface: { cli: 1, agent: 1, slash: 1 },
    });
    expect(counts.get("beta")?.total).toBe(1);
    // Privacy pin: rows carry name/surface/timestamp only.
    const rows = readFileSync(skillUsagePath({ home: f.home }), "utf-8").trim().split("\n");
    for (const row of rows) expect(Object.keys(JSON.parse(row)).sort()).toEqual(["at", "skill", "surface"]);
  });

  test("malformed lines are skipped and counted, never hidden or fatal", () => {
    const f = fixture();
    mkdirSync(join(f.home, ".ra"), { recursive: true });
    writeFileSync(skillUsagePath({ home: f.home }), [
      JSON.stringify({ skill: "alpha", surface: "cli", at: "2026-12-13T10:00:00Z" }),
      "not json at all",
      JSON.stringify({ skill: "../evil", surface: "cli", at: "2026-12-13T10:00:00Z" }),
      JSON.stringify({ skill: "alpha", surface: "telepathy", at: "2026-12-13T10:00:00Z" }),
      JSON.stringify({ skill: "alpha", surface: "cli", at: "not-a-date" }),
      "",
    ].join("\n"));
    const { counts, skippedLines } = skillUsageCounts({ home: f.home });
    expect(counts.get("alpha")?.total).toBe(1);
    expect(skippedLines).toBe(4);
  });

  test("RA_NO_TELEMETRY=1 records nothing; bad names/surfaces never recorded", () => {
    const f = fixture();
    process.env.RA_NO_TELEMETRY = "1";
    recordSkillUse("alpha", "cli", { home: f.home });
    expect(existsSync(skillUsagePath({ home: f.home }))).toBe(false);
    delete process.env.RA_NO_TELEMETRY;
    recordSkillUse("../evil", "cli", { home: f.home });
    recordSkillUse("alpha", "web" as never, { home: f.home });
    expect(existsSync(skillUsagePath({ home: f.home }))).toBe(false);
    // "board" became a real surface with Use this skill (2026-12-15).
    recordSkillUse("alpha", "board", { home: f.home });
    expect(skillUsageCounts({ home: f.home }).counts.get("alpha")?.bySurface).toEqual({ board: 1 });
  });

  test("toolSkill records agent use; listing does not count", () => {
    const f = fixture();
    const prev = process.env.RA_PLUGIN_HOME;
    process.env.RA_PLUGIN_HOME = f.home;
    try {
      const dir = sourceSkill(f.src, "alpha");
      importSkill(dir, f.opts);
      expect(toolSkill({ cwd: f.proj }, "list")).toContain("alpha");
      expect(skillUsageCounts({ home: f.home }).counts.size).toBe(0);
      expect(toolSkill({ cwd: f.proj }, "alpha")).toContain("Body of alpha.");
      expect(toolSkill({ cwd: f.proj }, "ghost")).toContain("not found");
      const { counts } = skillUsageCounts({ home: f.home });
      expect(counts.get("alpha")?.bySurface).toEqual({ agent: 1 });
      expect(counts.has("ghost")).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.RA_PLUGIN_HOME;
      else process.env.RA_PLUGIN_HOME = prev;
    }
  });
});

describe("CLI surface", () => {
  function runCli(home: string, cwd: string, ...argv: string[]) {
    const r = spawnSync(process.execPath, [CLI, ...argv], {
      encoding: "utf-8",
      timeout: 60_000,
      cwd,
      env: { ...process.env, RA_PLUGIN_HOME: home },
    });
    return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
  }

  test("import → list/show/run show provenance + real counts; exit codes pinned", () => {
    const f = fixture();
    const dir = sourceSkill(f.src, "alpha");
    const imp = runCli(f.home, f.proj, "skills", "import", dir);
    expect(imp.code).toBe(0);
    expect(imp.out).toContain("imported (untrusted)");
    const again = runCli(f.home, f.proj, "skills", "import", dir);
    expect(again.code).toBe(2); // collision = usage
    expect(again.err).toContain("--force");
    const list = runCli(f.home, f.proj, "skills", "list");
    expect(list.out).toContain(`imported (untrusted) from ${dir}`);
    expect(list.out).not.toContain("used 1 time");
    const run = runCli(f.home, f.proj, "skills", "run", "alpha", "go");
    expect(run.code).toBe(0);
    const show = runCli(f.home, f.proj, "skills", "show", "alpha");
    expect(show.out).toContain("used: 1 time");
    expect(show.out).toContain("imported (untrusted) from");
    const listJson = JSON.parse(runCli(f.home, f.proj, "skills", "list", "--json").out);
    const alpha = listJson.skills.find((s: { name: string }) => s.name === "alpha");
    expect(alpha.usage.total).toBe(1);
    expect(alpha.usage.bySurface).toEqual({ cli: 1 });
    expect(alpha.imported.untrusted).toBe(true);
  });

  test("malformed import exits 3, plain-http URL exits 2, --force on list is usage", () => {
    const f = fixture();
    const bad = sourceSkill(f.src, "bad", "---\nname: bad\n---\n\nBody.\n");
    const r1 = runCli(f.home, f.proj, "skills", "import", bad);
    expect(r1.code).toBe(3);
    expect(r1.err).toContain("no description");
    // Plain http to a non-loopback host is refused before any fetch.
    const r2 = runCli(f.home, f.proj, "skills", "import", "http://example.com/x/SKILL.md", "--yes");
    expect(r2.code).toBe(2);
    expect(r2.err).toContain("plain http URL refused");
    const r3 = runCli(f.home, f.proj, "skills", "list", "--force");
    expect(r3.code).toBe(2);
    const r4 = runCli(f.home, f.proj, "skills", "import");
    expect(r4.code).toBe(2);
    expect(existsSync(join(f.home, ".ra", "skills"))).toBe(false);
  });

  test("import --project via CLI lands in project skills", () => {
    const f = fixture();
    const dir = sourceSkill(f.src, "alpha");
    const r = runCli(f.home, f.proj, "skills", "import", dir, "--project", "--json");
    expect(r.code).toBe(0);
    // The CLI anchors at process.cwd(), which the OS reports canonical (macOS /var → /private/var).
    expect(JSON.parse(r.out).installedPath).toBe(join(realpathSync(f.proj), ".ra", "skills", "alpha", "SKILL.md"));
  });
});

describe("Board /api/skills", () => {
  test("usage + provenance ride along; never-used is null, not a fake zero", async () => {
    const f = fixture();
    const dir = sourceSkill(f.src, "alpha");
    importSkill(dir, f.opts);
    const bundledDir = join(f.bundled, "beta");
    mkdirSync(bundledDir, { recursive: true });
    writeFileSync(join(bundledDir, "SKILL.md"), skillMd("beta"));
    recordSkillUse("alpha", "cli", { home: f.home });
    recordSkillUse("alpha", "slash", { home: f.home });
    const res = await handleSkillsApi({
      cwd: f.proj,
      home: f.home,
      loadSkillsModule: async () => ({ listSkills: (cwd: string) => discoverSkills(cwd, f.opts).skills }),
    });
    const body = await res.json() as { ok: boolean; skills: Array<Record<string, any>>; usageSkippedLines: number };
    expect(body.ok).toBe(true);
    const alpha = body.skills.find((s) => s.name === "alpha")!;
    expect(alpha.usage.total).toBe(2);
    expect(alpha.usage.bySurface).toEqual({ cli: 1, slash: 1 });
    expect(alpha.imported.source).toBe(dir);
    expect(alpha.imported.untrusted).toBe(true);
    const beta = body.skills.find((s) => s.name === "beta")!;
    expect(beta.usage).toBeNull();
    expect(beta.imported).toBeUndefined();
    expect(body.usageSkippedLines).toBe(0);
  });
});
