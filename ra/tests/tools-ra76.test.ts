// tests/tools-ra76.test.ts — the four ra.76 tools: SKILL, REPOMAP, TEST,
// WEBSEARCH. Pins dispatch wiring, permissions, airgap behavior, and the
// pure cores (repo-map ranking, skill parsing).

import { describe, expect, test } from "bun:test";
import { listSkills, parseSkillFrontmatter, loadSkillBody, toolSkill, skillPermission } from "../src/skills.ts";
import { buildRepoMap, collectRepoEntries, type RepoMapEntry } from "../src/repomap.ts";
import { toolWebSearch } from "../src/tools/index.ts";
import { execToolBlock, buildToolHint } from "../src/agent.ts";
import type { RaConfig } from "../../anubis/src/config.ts";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ctx = { cwd: process.cwd() } as Parameters<typeof execToolBlock>[0];

// W1-m residual: WEBSEARCH tests must never hit the live network in
// the offline list — fake lite-DDG fetch + search keys cleared.
const LITE_FIXTURE = `<a href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com" class='result-link'>Example</a><td class='result-snippet'>Snippet.</td>`;
async function withFakeKeylessSearch<T>(fn: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  const saved = { BRAVE_SEARCH_API_KEY: process.env.BRAVE_SEARCH_API_KEY, TAVILY_API_KEY: process.env.TAVILY_API_KEY };
  delete process.env.BRAVE_SEARCH_API_KEY;
  delete process.env.TAVILY_API_KEY;
  globalThis.fetch = (async () => new Response(LITE_FIXTURE, { status: 200 })) as typeof fetch;
  try { return await fn(); } finally {
    globalThis.fetch = realFetch;
    if (saved.BRAVE_SEARCH_API_KEY !== undefined) process.env.BRAVE_SEARCH_API_KEY = saved.BRAVE_SEARCH_API_KEY;
    if (saved.TAVILY_API_KEY !== undefined) process.env.TAVILY_API_KEY = saved.TAVILY_API_KEY;
  }
}

describe("SKILL tool", () => {
  test("finds the vendored skills in this repo (22 on disk)", () => {
    const skills = listSkills(process.cwd());
    expect(skills.length).toBeGreaterThanOrEqual(20);
    expect(skills.some((s) => s.name === "caveman")).toBe(true);
    expect(skills.some((s) => s.name === "lean-build")).toBe(true);
  });

  test("parses plain and folded frontmatter descriptions", () => {
    const plain = parseSkillFrontmatter("---\nname: x\ndescription: Does things.\n---\nbody");
    expect(plain.description).toBe("Does things.");
    const folded = parseSkillFrontmatter("---\nname: y\ndescription: >\n  Multi line\n  description here\n---\nbody");
    expect(folded.description).toContain("Multi line");
  });

  test("SKILL list and SKILL <name> inject bodies; unknown skills error", () => {
    const list = toolSkill({ cwd: process.cwd() }, "list");
    expect(list).toContain("Skills (");
    const body = toolSkill({ cwd: process.cwd() }, "caveman");
    expect(body).toContain("Skill 'caveman' loaded");
    const missing = toolSkill({ cwd: process.cwd() }, "nope");
    expect(missing).toMatch(/not found/);
  });

  test("config permission.skill can deny", () => {
    const config: RaConfig = { model: "m", agent: {}, permission: { skill: { "*": "deny" } } };
    expect(skillPermission(config)).toBe("deny");
    expect(toolSkill({ cwd: process.cwd() }, "caveman", config)).toMatch(/not permitted|deny/i);
  });

  test("body loading caps length and strips frontmatter", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-skill-"));
    try {
      const sdir = join(dir, ".agents", "skills", "demo");
      mkdirSync(sdir, { recursive: true });
      writeFileSync(join(sdir, "SKILL.md"), "---\nname: demo\ndescription: Demo skill.\n---\n\nFollow the demo rules.\n");
      const body = loadSkillBody("demo", dir, 100);
      expect(body).not.toBeNull();
      expect(body!.startsWith("---")).toBe(false);
      expect(body!.length).toBeLessThanOrEqual(120); // capped + truncation marker
      expect(loadSkillBody("missing", dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("REPOMAP tool", () => {
  const entries: RepoMapEntry[] = [
    { path: "src/old.ts", symbols: ["a"], score: 1 },
    { path: "src/hot.ts", symbols: ["x", "y", "z", "w"], score: 99 },
    { path: "src/deep/nested/mod.ts", symbols: ["m"], score: 50 },
  ];
  // Mirrors repomap.ts's private SOURCE_RE: what counts as a source file.
  const SOURCE_RE = /\.(ts|tsx|js|jsx|py|go|rs|rb|java|c|h|cpp)$/;

  test("ranks recent + symbol-rich files first", () => {
    const map = buildRepoMap(entries);
    expect(map).toContain("repo map");
    const hot = map.indexOf("src/hot.ts");
    const old = map.indexOf("src/old.ts");
    expect(hot).toBeGreaterThanOrEqual(0);
    expect(hot).toBeLessThan(old);
  });

  test("respects the character budget with a continuation line", () => {
    const map = buildRepoMap(entries, 40);
    expect(map).toMatch(/\+\d+ more files/);
  });

  test("collectRepoEntries ranks tracked sources by mtime before the cap (hermetic temp repo)", () => {
    // #18: a fresh checkout gives every file the same mtime, so ranking the
    // real repo degenerates to git ls-files order and the cap truncates by
    // checkout timing, not by product behavior.
    const dir = mkdtempSync(join(tmpdir(), "ra-repomap-"));
    try {
      const git = (...args: string[]) => {
        expect(spawnSync("git", args, { cwd: dir }).status).toBe(0);
      };
      git("init", "-q");
      git("config", "user.email", "repomap@test.invalid");
      git("config", "user.name", "RepoMap Test");
      // Explicit, strictly ordered mtimes — never sleep. a-oldest.ts sorts
      // first in ls-files order, so only mtime ranking pushes it past the
      // cap; README.md is the newest file but is not a source file.
      const base = Date.UTC(2024, 0, 1);
      const touch = (p: string, ageSec: number) => utimesSync(p, new Date(base + ageSec * 1000), new Date(base + ageSec * 1000));
      const sources: Array<[name: string, ageSec: number]> = [["a-oldest.ts", 0], ["b-middle.ts", 60], ["c-newest.ts", 120]];
      for (const [name, ageSec] of sources) {
        const p = join(dir, name);
        writeFileSync(p, "export const value = 1;\n");
        touch(p, ageSec);
      }
      writeFileSync(join(dir, "README.md"), "not a source file\n");
      touch(join(dir, "README.md"), 180);
      git("add", "-A");
      git("commit", "-qm", "init");

      const paths = collectRepoEntries(dir, 2).map((e) => e.path);
      expect(paths).toEqual(["c-newest.ts", "b-middle.ts"]);
      for (const p of paths) {
        expect(existsSync(join(dir, p))).toBe(true);
        expect(p).toMatch(SOURCE_RE);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("collectRepoEntries finds this repo's tracked sources (environment-independent)", () => {
    const found = collectRepoEntries(process.cwd(), 50);
    expect(found.length).toBeGreaterThan(5);
    for (const e of found) {
      expect(existsSync(join(process.cwd(), e.path))).toBe(true);
      expect(e.path).toMatch(SOURCE_RE);
    }
  });
});

describe("WEBSEARCH tool", () => {
  test("no key → keyless results or clear guidance (M10, fake fetch)", async () => {
    const out = await withFakeKeylessSearch(() => toolWebSearch("q", {}, false));
    expect(out).toContain("websearch (keyless duckduckgo): q");
    expect(out).toContain("https://example.com");
  });

  test("airgap → blocked", async () => {
    const out = await toolWebSearch("q", { BRAVE_SEARCH_API_KEY: "x" }, true);
    expect(out).toMatch(/air-gapped/);
  });

  test("empty query → error", async () => {
    expect(await toolWebSearch("  ", { BRAVE_SEARCH_API_KEY: "x" }, false)).toMatch(/needs a query/);
  });
});

describe("execToolBlock wiring (ra.76 verbs)", () => {
  test("SKILL dispatches through the tool grammar", async () => {
    const note = await execToolBlock(ctx, "SKILL caveman");
    expect(note.note).toContain("Skill 'caveman' loaded");
  });

  test("REPOMAP dispatches and returns a ranked map", async () => {
    const note = await execToolBlock(ctx, "REPOMAP");
    expect(note.note).toContain("repo map");
  });

  test("WEBSEARCH without a key works keyless (M10, fake fetch)", async () => {
    const note = await withFakeKeylessSearch(() => execToolBlock(ctx, "WEBSEARCH ollama docs"));
    expect(note.note).toContain("websearch (keyless duckduckgo): ollama docs");
  });

  test("TEST runs the detected runner (bun test in this repo) and reports exit status", async () => {
    const note = await execToolBlock(ctx, "TEST tests/agents-catalog.test.ts");
    expect(note.note).toMatch(/TEST bun test/);
    expect(note.note).toMatch(/exit \d+/);
  }, 120000);

  test("buildToolHint advertises the new verbs", () => {
    const h = buildToolHint();
    expect(h).toContain("SKILL");
    expect(h).toContain("REPOMAP");
    expect(h).toContain("WEBSEARCH");
    expect(h).toContain("TEST [target]");
  });
});
