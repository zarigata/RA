import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  formatCatalog,
  refreshCatalog,
  CATALOG_RENDER_CATEGORY_MAX_CHARS,
  CATALOG_RENDER_DESCRIPTION_MAX_CHARS,
  CATALOG_RENDER_ROWS_MAX,
} from "../src/agents/catalog.ts";
import {
  formatSkillsList,
  SKILLS_RENDER_DESCRIPTION_MAX_CHARS,
  SKILLS_RENDER_ROWS_MAX,
  type SkillSummary,
} from "../src/tui/native.ts";

// W1-m residual (2026-12-21 2246Z): directory-listing renders
// unbounded — agent description/category and skill
// description/whenToUse are single frontmatter lines inside
// file-capped markdown, rendered whole. Proven live on 7f27531:
// 20 agents x 200K-char description + 50K-char category =
// 4,059,392 chars; 100 skills x 100K description+whenToUse =
// 20,002,561 chars; 12,000 normal skill rows = 372,960 chars; a
// shared unknown skill source also re-rendered its group once per
// skill (quadratic). Offline only.

const tempDirs: string[] = [];
afterAll(() => {
  for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
  refreshCatalog();
});

function projectWithAgents(agents: Array<{ role: string; description: string; category?: string }>): string {
  const cwd = mkdtempSync(join(tmpdir(), "ra-listing-bounds-"));
  const home = mkdtempSync(join(tmpdir(), "ra-listing-home-"));
  tempDirs.push(cwd, home);
  process.env.RA_PLUGIN_HOME = home;
  mkdirSync(join(cwd, ".ra", "agents"), { recursive: true });
  for (const a of agents) {
    const cat = a.category ? `\ncategory: ${a.category}` : "";
    writeFileSync(join(cwd, ".ra", "agents", `${a.role}.md`), `---\ndescription: ${a.description}${cat}\n---\nbody\n`);
  }
  refreshCatalog();
  return cwd;
}

describe("catalog render bounds", () => {
  test("normal catalog unchanged in shape (grouped, counts, descriptions whole)", () => {
    const cwd = projectWithAgents([{ role: "scout", description: "Looks around", category: "recon" }]);
    const out = formatCatalog(cwd, {});
    expect(out).toContain("recon (1)");
    expect(out).toContain("scout · project — Looks around");
    expect(out).not.toContain("truncated in catalog render");
    expect(out).not.toContain("omitted in catalog render");
  });

  test("hostile description/category bounded (parse cap 2026-12-23 supersedes render marker)", () => {
    const agents = Array.from({ length: 20 }, (_, i) => ({
      role: `agent${i}`,
      description: "x".repeat(200_000),
      category: "c".repeat(50_000),
    }));
    const out = formatCatalog(projectWithAgents(agents), {});
    // Entry bounds cap description/category at parse to the render
    // caps, so the render marker no longer fires for file agents;
    // the bound itself is the pin (no 200k/50k echo).
    expect(out).not.toContain("x".repeat(CATALOG_RENDER_DESCRIPTION_MAX_CHARS + 1));
    expect(out).not.toContain("c".repeat(CATALOG_RENDER_CATEGORY_MAX_CHARS + 1));
    expect(out.length).toBeLessThan(120_000);
  });

  test("row cap names omission with shown/total", () => {
    const agents = Array.from({ length: CATALOG_RENDER_ROWS_MAX + 200 }, (_, i) => ({
      role: `agent${i}`,
      description: "does a thing",
    }));
    const out = formatCatalog(projectWithAgents(agents), {});
    expect(out).toContain(`Showing ${CATALOG_RENDER_ROWS_MAX} of `);
    expect(out).toContain(`omitted in catalog render: exceeds the ${CATALOG_RENDER_ROWS_MAX}-row cap`);
  });
});

function skill(over: Partial<SkillSummary> = {}): SkillSummary {
  return { name: "demo", description: "Does a demo", source: "user", ...over } as SkillSummary;
}

describe("skills render bounds", () => {
  test("normal list byte-identical to pre-bound format", () => {
    const out = formatSkillsList([
      skill({ name: "alpha", description: "First", source: "bundled", whenToUse: "before beta" }),
      skill({ name: "beta", description: "Second", source: "user" }),
    ]);
    expect(out).toBe(
      "Skills (2) — pick one to inject it as /<name> <your task>:\n" +
      "  bundled:\n" +
      "    /alpha — First\n" +
      "      when: before beta\n" +
      "  user:\n" +
      "    /beta — Second",
    );
    expect(formatSkillsList([])).toContain("No skills found");
  });

  test("hostile description/whenToUse bounded with truncation named", () => {
    const skills = Array.from({ length: 100 }, (_, i) =>
      skill({ name: `s${i}`, description: "y".repeat(100_000), whenToUse: "z".repeat(100_000), source: "project" }));
    const out = formatSkillsList(skills);
    expect(out).toContain(`[description truncated in skills render: 100000 chars exceeds the ${SKILLS_RENDER_DESCRIPTION_MAX_CHARS}-char cap]`);
    expect(out).toContain(`[whenToUse truncated in skills render: 100000 chars exceeds the ${SKILLS_RENDER_DESCRIPTION_MAX_CHARS}-char cap]`);
    expect(out.length).toBeLessThan(500_000);
  });

  test("shared unknown source renders its group once, not once per skill", () => {
    const skills = Array.from({ length: 50 }, (_, i) =>
      skill({ name: `s${i}`, description: "does a thing", source: "elsewhere" }));
    const out = formatSkillsList(skills);
    expect(out.split("  elsewhere:").length - 1).toBe(1);
    expect(out.split("/s49 —").length - 1).toBe(1);
  });

  test("row cap names omission with shown/total", () => {
    const skills = Array.from({ length: 12_000 }, (_, i) =>
      skill({ name: `skill-${i}`, description: "does a thing" }));
    const out = formatSkillsList(skills);
    expect(out).toContain(`Showing ${SKILLS_RENDER_ROWS_MAX} of 12000 skills (11000 more omitted in skills render: exceeds the ${SKILLS_RENDER_ROWS_MAX}-row cap`);
    expect(out.length).toBeLessThan(60_000);
  });

  test("already-marked cells are not re-truncated", () => {
    const marked = `${"y".repeat(SKILLS_RENDER_DESCRIPTION_MAX_CHARS)}… [description truncated in skills render: 100000 chars exceeds the ${SKILLS_RENDER_DESCRIPTION_MAX_CHARS}-char cap]`;
    const out = formatSkillsList([skill({ description: marked })]);
    expect(out).toContain(marked);
    expect(out.split("truncated in skills render").length - 1).toBe(1);
  });
});
