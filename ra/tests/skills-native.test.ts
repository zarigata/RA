// skills-native.test.ts — P9.4 native skills + P9.6 seed bundled skills.
// Pins: bundled discovery + frontmatter validity, precedence
// project > user > bundled, malformed refusal BY NAME (no crash, no
// silent fallback), when-to-use parsing variants, getSkill body loading,
// $ARGUMENTS substitution, scaffold refusal, and the `ra skills` CLI
// surface (list/show/run/new, --json, exit codes) via real spawns.

import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bundledSkillsDir,
  checkSkillStrict,
  discoverSkills,
  getSkill,
  listSkills,
  loadSkillBody,
  parseSkillFrontmatter,
  scaffoldSkill,
  skillDiagnostics,
  substituteSkillArguments,
  toolSkill,
} from "../src/skills.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const BUNDLED = ["de-slop", "debug-loop", "docs-writer", "perf-hunt", "plan-first", "promptup", "refactor-safe", "release-notes", "review-diff", "ship-it", "test-first"];
const BUNDLED_WAVE2 = ["docs-writer", "perf-hunt", "refactor-safe", "release-notes", "review-diff"];

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function tmp(prefix = "ra-skills-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

/** Hermetic fixture: separate home, project, and bundled dirs. */
function fixture() {
  const root = tmp();
  const home = join(root, "home");
  const proj = join(root, "proj");
  const bundled = join(root, "bundled");
  mkdirSync(home, { recursive: true });
  mkdirSync(proj, { recursive: true });
  mkdirSync(bundled, { recursive: true });
  return { root, home, proj, bundled, opts: { home, bundledDir: bundled } };
}

function skillMd(name: string, description: string, extraFm = "", body = `Body of ${name}.`): string {
  return `---\nname: ${name}\ndescription: ${description}\n${extraFm}---\n\n# ${name}\n\n${body}\n`;
}

/** Write <skillsDir>/<name>/SKILL.md and return its path. */
function writeSkill(skillsDir: string, name: string, content: string): string {
  const dir = join(skillsDir, name);
  mkdirSync(dir, { recursive: true });
  const p = join(dir, "SKILL.md");
  writeFileSync(p, content, "utf-8");
  return p;
}

function runCli(home: string, cwd: string, ...argv: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...argv], {
    encoding: "utf-8",
    timeout: 60_000,
    cwd,
    env: { ...process.env, RA_PLUGIN_HOME: home },
  });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

// ---------------------------------------------------------------- bundled

describe("bundled skills (P9.6 seed catalogue)", () => {
  test("all eleven bundled skills are discovered from the real bundled dir", () => {
    const f = fixture();
    const skills = listSkills(f.proj, { home: f.home }); // real bundled dir
    expect(skills.map((s) => s.name)).toEqual(BUNDLED);
    for (const s of skills) {
      expect(s.source).toBe("bundled");
      expect(s.path).toBe(join(bundledSkillsDir(), s.name, "SKILL.md"));
      expect(existsSync(s.path)).toBe(true);
    }
  });

  test("bundled dir resolves relative to the module (ra/skills next to ra/src)", () => {
    expect(bundledSkillsDir()).toBe(join(import.meta.dir, "..", "skills"));
    expect(existsSync(bundledSkillsDir())).toBe(true);
  });

  test("every bundled skill has valid frontmatter: name matches folder, description + when-to-use present", () => {
    const f = fixture();
    for (const s of listSkills(f.proj, { home: f.home })) {
      const fm = parseSkillFrontmatter(readFileSync(s.path, "utf-8"));
      expect(fm.name).toBe(s.name);
      expect(s.description.length).toBeGreaterThan(20);
      expect(s.description.length).toBeLessThanOrEqual(1024);
      expect(s.whenToUse).toBeTruthy();
      expect(s.whenToUse!.length).toBeGreaterThan(20);
    }
  });

  test("bundled skills pass the strict spec with no problems (when-to-use flagged extra, not fatal)", () => {
    const f = fixture();
    for (const s of listSkills(f.proj, { home: f.home })) {
      const finding = checkSkillStrict(s.name, readFileSync(s.path, "utf-8"));
      expect(finding.problems).toEqual([]);
      expect(finding.extraKeys).toContain("when-to-use");
    }
  });

  test("every bundled body has purpose/when/method/anti-patterns/done sections and takes $ARGUMENTS", () => {
    const f = fixture();
    for (const name of BUNDLED) {
      const skill = getSkill(name, f.proj, { home: f.home })!;
      expect(skill).not.toBeNull();
      for (const section of ["## Purpose", "## When to use", "## Method", "## Anti-patterns", "## Done when"]) {
        expect(skill.body).toContain(section);
      }
      expect(skill.body).toContain("$ARGUMENTS");
      expect(skill.body.length).toBeLessThan(8000); // fits the SKILL-tool injection cap whole
      expect(skill.body.startsWith("---")).toBe(false); // frontmatter stripped
    }
  });

  test("de-slop encodes the anti-slop rules by name", () => {
    const f = fixture();
    const body = getSkill("de-slop", f.proj, { home: f.home })!.body.toLowerCase();
    for (const rule of ["purple", "glassmorphism", "emoji", "contrast", "4.5:1", "spacing", "drawn", "empty state", "hierarchy"]) {
      expect(body).toContain(rule);
    }
  });

  test("promptup describes the method and the never-silently-replace rule", () => {
    const f = fixture();
    const body = getSkill("promptup", f.proj, { home: f.home })!.body;
    expect(body.toLowerCase()).toContain("never silently replace");
    expect(body).toContain("before/after");
    expect(body).toContain("acceptance criteria");
    expect(body).toContain("ra promptup");
  });

  // P9 queue: wave-2 bundled skills, each evidence-gated by content pins —
  // the load-bearing rule of each skill must survive edits by name.
  test("wave-2 skills encode their evidence gate by name", () => {
    const f = fixture();
    const body = (n: string) => getSkill(n, f.proj, { home: f.home })!.body.toLowerCase();
    for (const rule of ["characteris", "invariant", "green after every step", "separate commit"]) {
      expect(body("refactor-safe")).toContain(rule);
    }
    for (const rule of ["every hunk", "trigger", "secrets", "severity", "looks good"]) {
      expect(body("review-diff")).toContain(rule);
    }
    for (const rule of ["verify against the source", "examples must run", "same change as the code", "seamless"]) {
      expect(body("docs-writer")).toContain(rule);
    }
    for (const rule of ["breaking", "git log", "known issues", "measured or absent"]) {
      expect(body("release-notes")).toContain(rule);
    }
    for (const rule of ["profile, do not guess", "baseline", "median", "re-measure the same way", "invalidation"]) {
      expect(body("perf-hunt")).toContain(rule);
    }
  });

  test("wave-2 skills are distinct: unique descriptions and when-to-use triggers", () => {
    const f = fixture();
    const skills = listSkills(f.proj, { home: f.home });
    expect(new Set(skills.map((s) => s.description)).size).toBe(skills.length);
    expect(new Set(skills.map((s) => s.whenToUse)).size).toBe(skills.length);
    for (const name of BUNDLED_WAVE2) {
      const s = skills.find((x) => x.name === name)!;
      expect(s.source).toBe("bundled");
      // $ARGUMENTS substitution renders the caller's input into the body
      const rendered = substituteSkillArguments(getSkill(name, f.proj, { home: f.home })!.body, "the parser module");
      expect(rendered).toContain("the parser module");
      expect(rendered).not.toContain("$ARGUMENTS");
    }
  });

  test("a malformed project copy of a wave-2 skill refuses by name, no bundled fallback", () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "perf-hunt", "---\nname: perf-hunt\n---\nno description\n");
    const { skills, diagnostics } = discoverSkills(f.proj, { home: f.home }); // real bundled dir
    expect(skills.map((s) => s.name)).not.toContain("perf-hunt");
    expect(skills).toHaveLength(BUNDLED.length - 1); // neighbours unaffected
    expect(diagnostics.map((d) => d.name)).toEqual(["perf-hunt"]);
    expect(getSkill("perf-hunt", f.proj, { home: f.home })).toBeNull();
  });

  test("a valid project copy shadows the bundled wave-2 skill (duplicate name, precedence wins)", () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "review-diff", skillMd("review-diff", "project review rules", "", "PROJECT REVIEW $ARGUMENTS"));
    const skills = listSkills(f.proj, { home: f.home });
    expect(skills).toHaveLength(BUNDLED.length); // shadowed, not duplicated
    const s = skills.find((x) => x.name === "review-diff")!;
    expect(s.source).toBe("project");
    expect(getSkill("review-diff", f.proj, { home: f.home })!.body).toContain("PROJECT REVIEW");
  });
});

// ------------------------------------------------------- frontmatter parse

describe("when-to-use frontmatter parsing", () => {
  const parse = (fm: string) => parseSkillFrontmatter(`---\nname: x\ndescription: d\n${fm}---\nbody`);

  test("canonical when-to-use", () => {
    expect(parse("when-to-use: when it breaks\n").whenToUse).toBe("when it breaks");
  });
  test("whenToUse spelling accepted", () => {
    expect(parse("whenToUse: camel case author\n").whenToUse).toBe("camel case author");
  });
  test("when_to_use spelling accepted", () => {
    expect(parse("when_to_use: snake case author\n").whenToUse).toBe("snake case author");
  });
  test("folded when-to-use joins lines", () => {
    expect(parse("when-to-use: >\n  first line\n  second line\n").whenToUse).toBe("first line second line");
  });
  test("quoted when-to-use is unquoted", () => {
    expect(parse('when-to-use: "quoted hint"\n').whenToUse).toBe("quoted hint");
  });
  test("absent when-to-use is undefined, not empty", () => {
    expect(parse("").whenToUse).toBeUndefined();
  });
  test("CRLF frontmatter parses when-to-use identically", () => {
    const fm = parseSkillFrontmatter("---\r\nname: x\r\ndescription: d\r\nwhen-to-use: crlf hint\r\n---\r\nbody");
    expect(fm.whenToUse).toBe("crlf hint");
    expect(fm.description).toBe("d");
  });
});

// ------------------------------------------------------------- precedence

describe("precedence: project > user > bundled", () => {
  test("bundled is the floor when nothing local exists", () => {
    const f = fixture();
    writeSkill(f.bundled, "alpha", skillMd("alpha", "bundled alpha"));
    const [s] = listSkills(f.proj, f.opts);
    expect(s!.source).toBe("bundled");
    expect(s!.description).toBe("bundled alpha");
  });

  test("user skill shadows bundled of the same name", () => {
    const f = fixture();
    writeSkill(f.bundled, "alpha", skillMd("alpha", "bundled alpha"));
    writeSkill(join(f.home, ".ra", "skills"), "alpha", skillMd("alpha", "user alpha"));
    const [s] = listSkills(f.proj, f.opts);
    expect(s!.source).toBe("user");
    expect(s!.description).toBe("user alpha");
    expect(getSkill("alpha", f.proj, f.opts)!.body).toContain("Body of alpha");
  });

  test("project skill shadows user and bundled", () => {
    const f = fixture();
    writeSkill(f.bundled, "alpha", skillMd("alpha", "bundled alpha"));
    writeSkill(join(f.home, ".ra", "skills"), "alpha", skillMd("alpha", "user alpha"));
    writeSkill(join(f.proj, ".agents", "skills"), "alpha", skillMd("alpha", "project alpha"));
    const [s] = listSkills(f.proj, f.opts);
    expect(s!.source).toBe("project");
    expect(s!.description).toBe("project alpha");
  });

  test("project .ra/skills wins over .agents/skills at the same level", () => {
    const f = fixture();
    writeSkill(join(f.proj, ".agents", "skills"), "alpha", skillMd("alpha", "agents alpha"));
    writeSkill(join(f.proj, ".ra", "skills"), "alpha", skillMd("alpha", "ra alpha"));
    expect(listSkills(f.proj, f.opts)[0]!.description).toBe("ra alpha");
  });

  test("nearest ancestor wins when walking up", () => {
    const f = fixture();
    const sub = join(f.proj, "packages", "app");
    mkdirSync(sub, { recursive: true });
    writeSkill(join(f.proj, ".ra", "skills"), "alpha", skillMd("alpha", "outer alpha"));
    writeSkill(join(sub, ".ra", "skills"), "alpha", skillMd("alpha", "inner alpha"));
    expect(listSkills(sub, f.opts)[0]!.description).toBe("inner alpha");
    expect(listSkills(f.proj, f.opts)[0]!.description).toBe("outer alpha");
  });

  test("user compat dirs are read, but ~/.ra/skills wins over them", () => {
    const f = fixture();
    writeSkill(join(f.home, ".claude", "skills"), "alpha", skillMd("alpha", "claude alpha"));
    writeSkill(join(f.home, ".cursor", "skills"), "beta", skillMd("beta", "cursor beta"));
    let skills = listSkills(f.proj, f.opts);
    expect(skills.map((s) => [s.name, s.source])).toEqual([["alpha", "user"], ["beta", "user"]]);
    writeSkill(join(f.home, ".ra", "skills"), "alpha", skillMd("alpha", "ra alpha"));
    skills = listSkills(f.proj, f.opts);
    expect(skills[0]!.description).toBe("ra alpha");
  });

  test("registry is sorted by name across sources", () => {
    const f = fixture();
    writeSkill(f.bundled, "zeta", skillMd("zeta", "z"));
    writeSkill(join(f.home, ".ra", "skills"), "mid", skillMd("mid", "m"));
    writeSkill(join(f.proj, ".ra", "skills"), "alpha", skillMd("alpha", "a"));
    expect(listSkills(f.proj, f.opts).map((s) => s.name)).toEqual(["alpha", "mid", "zeta"]);
  });
});

// ------------------------------------------------------- malformed refusal

describe("malformed skills refused by name, never crash discovery", () => {
  test("missing description: refused, named, not listed", () => {
    const f = fixture();
    const p = writeSkill(join(f.proj, ".ra", "skills"), "nodesc", "---\nname: nodesc\n---\nbody\n");
    const { skills, diagnostics } = discoverSkills(f.proj, f.opts);
    expect(skills).toEqual([]);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]!.name).toBe("nodesc");
    expect(diagnostics[0]!.source).toBe("project");
    expect(diagnostics[0]!.path).toBe(p);
    expect(diagnostics[0]!.problem).toContain("description missing");
  });

  test("bad folder name: refused by that name", () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "Bad Name!", skillMd("Bad Name!", "d"));
    const { skills, diagnostics } = discoverSkills(f.proj, f.opts);
    expect(skills).toEqual([]);
    expect(diagnostics[0]!.name).toBe("Bad Name!");
    expect(diagnostics[0]!.problem).toContain("not a valid skill name");
  });

  test("frontmatter name mismatch with folder: refused naming both", () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "alpha", skillMd("beta", "d"));
    const { skills, diagnostics } = discoverSkills(f.proj, f.opts);
    expect(skills).toEqual([]);
    expect(diagnostics[0]!.problem).toContain("'beta'");
    expect(diagnostics[0]!.problem).toContain("'alpha'");
  });

  test("unreadable SKILL.md (a directory in its place): refused, no crash", () => {
    const f = fixture();
    mkdirSync(join(f.proj, ".ra", "skills", "broken", "SKILL.md"), { recursive: true });
    const { skills, diagnostics } = discoverSkills(f.proj, f.opts);
    expect(skills).toEqual([]);
    expect(diagnostics[0]!.name).toBe("broken");
    expect(diagnostics[0]!.problem).toContain("unreadable");
  });

  test("malformed project skill does NOT silently fall back to bundled", () => {
    const f = fixture();
    writeSkill(f.bundled, "alpha", skillMd("alpha", "bundled alpha"));
    writeSkill(join(f.proj, ".ra", "skills"), "alpha", "---\nname: alpha\n---\nno description\n");
    const { skills, diagnostics } = discoverSkills(f.proj, f.opts);
    expect(skills).toEqual([]); // bundled alpha is claimed by the broken project copy
    expect(diagnostics.map((d) => d.name)).toEqual(["alpha"]);
    expect(getSkill("alpha", f.proj, f.opts)).toBeNull();
  });

  test("folder without SKILL.md is ignored without a diagnostic", () => {
    const f = fixture();
    mkdirSync(join(f.proj, ".ra", "skills", "not-a-skill"), { recursive: true });
    writeFileSync(join(f.proj, ".ra", "skills", "not-a-skill", "README.md"), "hi");
    const { skills, diagnostics } = discoverSkills(f.proj, f.opts);
    expect(skills).toEqual([]);
    expect(diagnostics).toEqual([]);
  });

  test("one good skill survives a pile of malformed neighbours", () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "good", skillMd("good", "the good one"));
    writeSkill(join(f.proj, ".ra", "skills"), "nodesc", "---\nname: nodesc\n---\nbody\n");
    writeSkill(join(f.home, ".ra", "skills"), "mismatch", skillMd("other", "d"));
    const { skills, diagnostics } = discoverSkills(f.proj, f.opts);
    expect(skills.map((s) => s.name)).toEqual(["good"]);
    expect(diagnostics.map((d) => d.name).sort()).toEqual(["mismatch", "nodesc"]);
    expect(skillDiagnostics(f.proj, f.opts)).toEqual(diagnostics);
  });
});

// ------------------------------------------------------------ body loading

describe("getSkill / loadSkillBody / substitution", () => {
  test("getSkill returns entry + body with provenance", () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "alpha", skillMd("alpha", "user alpha", "when-to-use: when testing\n", "Do the alpha thing."));
    const s = getSkill("alpha", f.proj, f.opts)!;
    expect(s.source).toBe("user");
    expect(s.whenToUse).toBe("when testing");
    expect(s.path).toEndWith(join(".ra", "skills", "alpha", "SKILL.md"));
    expect(s.body).toContain("Do the alpha thing.");
    expect(s.body).not.toContain("description:");
  });

  test("unknown and traversal-shaped names return null", () => {
    const f = fixture();
    expect(getSkill("nope", f.proj, f.opts)).toBeNull();
    expect(getSkill("../escape", f.proj, f.opts)).toBeNull();
    expect(getSkill("a/b", f.proj, f.opts)).toBeNull();
    expect(loadSkillBody("nope", f.proj)).toBeNull();
  });

  test("CRLF skill body strips frontmatter cleanly", () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "crlf", "---\r\nname: crlf\r\ndescription: d\r\n---\r\n\r\nCRLF body.\r\n");
    const s = getSkill("crlf", f.proj, f.opts)!;
    expect(s.body).toContain("CRLF body.");
    expect(s.body).not.toContain("description:");
  });

  test("$ARGUMENTS and $1..$N substitution (slash-skill semantics)", () => {
    expect(substituteSkillArguments("Fix $ARGUMENTS now", "the parser bug")).toBe("Fix the parser bug now");
    expect(substituteSkillArguments("$1 then $2 then $3", "one two")).toBe("one then two then ");
    expect(substituteSkillArguments("all: $ARGUMENTS / first: $1", "a b c")).toBe("all: a b c / first: a");
    expect(substituteSkillArguments("Fix $ARGUMENTS", "")).toBe("Fix ");
  });

  test("arguments with no placeholder are appended labelled, never dropped", () => {
    expect(substituteSkillArguments("Do it.", "the thing")).toBe("Do it.\n\nArguments: the thing");
    expect(substituteSkillArguments("Do it.", "")).toBe("Do it.");
    expect(substituteSkillArguments("Do it.", "   ")).toBe("Do it.");
  });
});

// ---------------------------------------------------------------- scaffold

describe("scaffoldSkill (ra skills new core)", () => {
  test("writes a valid, discoverable template under ~/.ra/skills", () => {
    const f = fixture();
    const p = scaffoldSkill("review-diff", { home: f.home });
    expect(p).toBe(join(f.home, ".ra", "skills", "review-diff", "SKILL.md"));
    const fm = parseSkillFrontmatter(readFileSync(p, "utf-8"));
    expect(fm.name).toBe("review-diff");
    expect(fm.description).toBeTruthy();
    expect(fm.whenToUse).toBeTruthy();
    const s = getSkill("review-diff", f.proj, f.opts)!;
    expect(s.source).toBe("user");
    for (const section of ["## Purpose", "## When to use", "## Method", "## Anti-patterns", "## Done when"]) {
      expect(s.body).toContain(section);
    }
  });

  test("refuses to overwrite an existing skill, by name, file untouched", () => {
    const f = fixture();
    const p = scaffoldSkill("mine", { home: f.home });
    const before = readFileSync(p, "utf-8");
    expect(() => scaffoldSkill("mine", { home: f.home })).toThrow(/'mine' already exists/);
    expect(readFileSync(p, "utf-8")).toBe(before);
  });

  test("invalid names refused by name", () => {
    const f = fixture();
    for (const bad of ["../escape", "Upper", "has space", "-leading", "trailing-", "under_score", "a".repeat(65), ""]) {
      expect(() => scaffoldSkill(bad, { home: f.home })).toThrow(/not a valid skill name/);
    }
    expect(existsSync(join(f.home, ".ra", "skills"))).toBe(false);
  });
});

// ---------------------------------------------------------------- SKILL tool

describe("SKILL tool surface", () => {
  test("list shows bundled skills; invoking one injects its body", () => {
    const f = fixture();
    const prev = process.env.RA_PLUGIN_HOME;
    process.env.RA_PLUGIN_HOME = f.home;
    try {
      const list = toolSkill({ cwd: f.proj }, "list");
      expect(list).toContain("de-slop [bundled]");
      expect(list).toContain("promptup [bundled]");
      const body = toolSkill({ cwd: f.proj }, "ship-it");
      expect(body).toContain("Skill 'ship-it' loaded");
      expect(body).toContain("## Done when");
    } finally {
      if (prev === undefined) delete process.env.RA_PLUGIN_HOME;
      else process.env.RA_PLUGIN_HOME = prev;
    }
  });

  test("refused skill is named with its problem; unknown skill errors with the known list", () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "nodesc", "---\nname: nodesc\n---\nbody\n");
    const prev = process.env.RA_PLUGIN_HOME;
    process.env.RA_PLUGIN_HOME = f.home;
    try {
      expect(toolSkill({ cwd: f.proj }, "list")).toContain("! nodesc [project] refused: description missing");
      expect(toolSkill({ cwd: f.proj }, "nodesc")).toContain("skill 'nodesc' refused: description missing");
      const missing = toolSkill({ cwd: f.proj }, "nope-xyz");
      expect(missing).toContain("skill 'nope-xyz' not found");
      expect(missing).toContain("de-slop");
    } finally {
      if (prev === undefined) delete process.env.RA_PLUGIN_HOME;
      else process.env.RA_PLUGIN_HOME = prev;
    }
  });
});

// ---------------------------------------------------------------------- CLI

describe("ra skills CLI", () => {
  test("list groups bundled skills with when-to-use, exit 0", () => {
    const f = fixture();
    const r = runCli(f.home, f.proj, "skills", "list");
    expect(r.code).toBe(0);
    expect(r.out).toContain("bundled skills (11):");
    expect(r.out).toContain("de-slop —");
    expect(r.out).toContain("when:");
    expect(r.out).toContain("promptup —");
  });

  test("bare `ra skills` is list", () => {
    const f = fixture();
    const r = runCli(f.home, f.proj, "skills");
    expect(r.code).toBe(0);
    expect(r.out).toContain("bundled skills (11):");
  });

  test("list --json is the registry + diagnostics", () => {
    const f = fixture();
    const r = runCli(f.home, f.proj, "skills", "list", "--json");
    expect(r.code).toBe(0);
    const body = JSON.parse(r.out);
    expect(body.skills.map((s: { name: string }) => s.name)).toEqual(BUNDLED);
    expect(body.skills[0].source).toBe("bundled");
    expect(body.skills[0].whenToUse).toBeTruthy();
    expect(body.diagnostics).toEqual([]);
  });

  test("list shows project group first and diagnostics for malformed skills", () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "mine", skillMd("mine", "my project skill", "when-to-use: when mine applies\n"));
    writeSkill(join(f.proj, ".ra", "skills"), "nodesc", "---\nname: nodesc\n---\nbody\n");
    const r = runCli(f.home, f.proj, "skills", "list");
    expect(r.code).toBe(0);
    expect(r.out.indexOf("project skills (1):")).toBeLessThan(r.out.indexOf("bundled skills (11):"));
    expect(r.out).toContain("mine — my project skill");
    expect(r.out).toContain("when: when mine applies");
    expect(r.out).toContain("! nodesc [project] refused: description missing");
  });

  test("show prints provenance, when-to-use, and body; --json carries the entry", () => {
    const f = fixture();
    const r = runCli(f.home, f.proj, "skills", "show", "de-slop");
    expect(r.code).toBe(0);
    expect(r.out).toContain("de-slop [bundled] —");
    expect(r.out).toContain(join("ra", "skills", "de-slop", "SKILL.md"));
    expect(r.out).toContain("when:");
    expect(r.out).toContain("## Anti-patterns");
    const j = runCli(f.home, f.proj, "skills", "show", "de-slop", "--json");
    const body = JSON.parse(j.out);
    expect(body.name).toBe("de-slop");
    expect(body.source).toBe("bundled");
    expect(body.body).toContain("glassmorphism");
  });

  test("run substitutes $ARGUMENTS and labels provenance", () => {
    const f = fixture();
    const r = runCli(f.home, f.proj, "skills", "run", "plan-first", "migrate", "the", "config", "loader");
    expect(r.code).toBe(0);
    expect(r.out).toContain("Skill 'plan-first' [bundled] (");
    expect(r.out).toContain("The task to plan: migrate the config loader");
    expect(r.out).not.toContain("$ARGUMENTS");
  });

  test("run --json carries name/source/path/arguments/rendered body", () => {
    const f = fixture();
    const r = runCli(f.home, f.proj, "skills", "run", "debug-loop", "the flaky test", "--json");
    expect(r.code).toBe(0);
    const body = JSON.parse(r.out);
    expect(body.name).toBe("debug-loop");
    expect(body.source).toBe("bundled");
    expect(body.arguments).toBe("the flaky test");
    expect(body.body).toContain("The failure to chase: the flaky test");
  });

  test("run renders a wave-2 bundled skill with arguments substituted", () => {
    const f = fixture();
    const r = runCli(f.home, f.proj, "skills", "run", "perf-hunt", "startup takes 4s");
    expect(r.code).toBe(0);
    expect(r.out).toContain("Skill 'perf-hunt' [bundled] (");
    expect(r.out).toContain("The slowness to hunt: startup takes 4s");
    expect(r.out).not.toContain("$ARGUMENTS");
    const show = runCli(f.home, f.proj, "skills", "show", "release-notes", "--json");
    expect(show.code).toBe(0);
    const body = JSON.parse(show.out);
    expect(body.name).toBe("release-notes");
    expect(body.whenToUse).toBeTruthy();
  });

  test("run resolves the project copy over bundled (precedence end-to-end)", () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "de-slop", skillMd("de-slop", "project de-slop", "", "PROJECT BODY $ARGUMENTS"));
    const r = runCli(f.home, f.proj, "skills", "run", "de-slop", "this screen");
    expect(r.code).toBe(0);
    expect(r.out).toContain("Skill 'de-slop' [project]");
    expect(r.out).toContain("PROJECT BODY this screen");
  });

  test("unknown skill: named error, exit 2 (show and run)", () => {
    const f = fixture();
    for (const sub of ["show", "run"]) {
      const r = runCli(f.home, f.proj, "skills", sub, "nope-xyz");
      expect(r.code).toBe(2);
      expect(r.err).toContain("unknown skill 'nope-xyz'");
      expect(r.err).toContain("de-slop");
    }
  });

  test("malformed named skill: refused by name, exit 3", () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "nodesc", "---\nname: nodesc\n---\nbody\n");
    const r = runCli(f.home, f.proj, "skills", "run", "nodesc");
    expect(r.code).toBe(3);
    expect(r.err).toContain("skill 'nodesc' refused: description missing");
  });

  test("new scaffolds into RA_PLUGIN_HOME ~/.ra/skills; second new refuses overwrite exit 2", () => {
    const f = fixture();
    const r = runCli(f.home, f.proj, "skills", "new", "review-diff");
    expect(r.code).toBe(0);
    const p = join(f.home, ".ra", "skills", "review-diff", "SKILL.md");
    expect(r.out).toContain(p);
    expect(existsSync(p)).toBe(true);
    const again = runCli(f.home, f.proj, "skills", "new", "review-diff");
    expect(again.code).toBe(2);
    expect(again.err).toContain("'review-diff' already exists");
    // and the scaffolded skill is immediately listable as a user skill
    const list = runCli(f.home, f.proj, "skills", "list");
    expect(list.out).toContain("user skills (1):");
    expect(list.out).toContain("review-diff —");
  });

  test("new with an invalid name exits 2 naming it; new shadowing bundled says so", () => {
    const f = fixture();
    const bad = runCli(f.home, f.proj, "skills", "new", "Bad_Name");
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("'Bad_Name' is not a valid skill name");
    const shadow = runCli(f.home, f.proj, "skills", "new", "de-slop");
    expect(shadow.code).toBe(0);
    expect(shadow.out).toContain("shadows the bundled skill 'de-slop'");
  });

  test("usage errors exit 2: unknown subcommand, missing name, stray arg, unknown flag", () => {
    const f = fixture();
    expect(runCli(f.home, f.proj, "skills", "bogus").code).toBe(2);
    expect(runCli(f.home, f.proj, "skills", "show").code).toBe(2);
    expect(runCli(f.home, f.proj, "skills", "new").code).toBe(2);
    expect(runCli(f.home, f.proj, "skills", "list", "extra").code).toBe(2);
    const flag = runCli(f.home, f.proj, "skills", "list", "--bogus");
    expect(flag.code).toBe(2);
    expect(flag.err).toContain("unknown flag '--bogus'");
  });

  test("ra help skills renders the registry topic", () => {
    const f = fixture();
    const r = runCli(f.home, f.proj, "help", "skills");
    expect(r.code).toBe(0);
    expect(r.out).toContain("ra skills —");
    expect(r.out).toContain("list|show <name>|run <name>");
    expect(r.out).toContain("docs/SKILLS.md");
  });
});
