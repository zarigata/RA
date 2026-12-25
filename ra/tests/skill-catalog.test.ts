// tests/skill-catalog.test.ts — ROADMAP 516 skills residual.
//
// Skills were invisible in the system prompt (only `SKILL name|list`);
// now the hint carries a bounded catalog and SKILLSEARCH discovers
// the rest. No catalog supplied = legacy hint byte-identical.

import { describe, expect, test, afterAll } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { CATALOG_INLINE_MAX, CATALOG_PINNED } from "../src/tool-catalog.ts";
import { renderSkillCatalog, searchSkillCatalog, type CatalogSkill } from "../src/skill-catalog.ts";
import { buildToolHint, execToolBlock, splitToolBlocks } from "../src/agent.ts";
import { toolSkill } from "../src/skills.ts";
import { resolveRunHarness, newRepairRunState } from "../src/harness/wiring.ts";
import { toolSubsetForRole } from "../src/tool-subsets.ts";

const skill = (i: number, extra: Partial<CatalogSkill> = {}): CatalogSkill => ({
  name: `skill-${i}`,
  description: `does workflow ${i} with spreadsheets and reports`,
  ...extra,
});
const catalog = (n: number) => Array.from({ length: n }, (_, i) => skill(i));

function fixtureSkills(n: number): string {
  const cwd = tmpTracker.dir("ra-skill-catalog-");
  for (let i = 0; i < n; i++) {
    const dir = join(cwd, ".ra", "skills", `skill-${i}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"),
      `---\nname: skill-${i}\ndescription: does workflow ${i} with spreadsheets\n---\nBody ${i}.\n`);
  }
  return cwd;
}

describe("renderSkillCatalog", () => {
  test("empty catalog renders nothing", () => {
    expect(renderSkillCatalog([])).toBeNull();
  });

  test("small catalog names every skill with description + when-to-use", () => {
    const out = renderSkillCatalog([
      skill(1, { whenToUse: "the user asks for a report" }),
      skill(2),
    ])!;
    expect(out).toContain("2 available");
    expect(out).toContain("skill-1 — does workflow 1");
    expect(out).toContain("Use when: the user asks for a report");
    expect(out).toContain("skill-2");
    expect(out).not.toContain("SKILLSEARCH");
  });

  test("cap boundary: inline max all named, one more pins head + search", () => {
    const atCap = renderSkillCatalog(catalog(CATALOG_INLINE_MAX))!;
    expect(atCap).toContain(`skill-${CATALOG_INLINE_MAX - 1}`);
    expect(atCap).not.toContain("SKILLSEARCH");
    const over = renderSkillCatalog(catalog(CATALOG_INLINE_MAX + 1))!;
    expect(over).toContain(`${CATALOG_INLINE_MAX + 1} available`);
    expect(over).toContain(`${CATALOG_INLINE_MAX + 1 - CATALOG_PINNED} more not shown`);
    expect(over).toContain("SKILLSEARCH <query>");
    expect(over).not.toContain(`skill-${CATALOG_INLINE_MAX} —`);
  });

  test("200-skill render stays bounded, every skill reachable by exact-name search", () => {
    const skills = catalog(200);
    const out = renderSkillCatalog(skills)!;
    const fullEcho = skills.map((s) => `  ${s.name} — ${s.description}`).join("\n");
    expect(out.length).toBeLessThan(fullEcho.length / 5);
    for (const i of [0, 57, 199]) {
      expect(searchSkillCatalog(skills, `skill-${i}`)).toContain(`skill-${i} —`);
    }
  });

  test("hostile descriptions collapse whitespace and truncate", () => {
    const out = renderSkillCatalog([skill(1, { description: `a\n\n  b ${"x".repeat(500)}` })])!;
    expect(out).not.toContain("\n\n");
    expect(out.length).toBeLessThan(300);
  });
});

describe("searchSkillCatalog", () => {
  test("ranking: exact name > prefix > description; every term must match", () => {
    const skills = [
      skill(1, { name: "report", description: "generic" }),
      skill(2, { name: "report-builder", description: "generic" }),
      skill(3, { name: "other", description: "makes a report" }),
      skill(4, { name: "unrelated", description: "nothing" }),
    ];
    const out = searchSkillCatalog(skills, "report");
    const order = ["report —", "report-builder", "other —"].map((n) => out.indexOf(n));
    expect(order[0]).toBeGreaterThan(-1);
    expect(order[0]).toBeLessThan(order[1]!);
    expect(order[1]).toBeLessThan(order[2]!);
    expect(out).not.toContain("unrelated");
    expect(searchSkillCatalog(skills, "report spreadsheets")).toContain("No skill matches");
  });

  test("when-to-use is searchable", () => {
    const skills = [skill(1, { whenToUse: "deploying to production" })];
    expect(searchSkillCatalog(skills, "deploying")).toContain("skill-1");
  });

  test("hostile: empty/huge query and empty catalog named, results capped", () => {
    expect(searchSkillCatalog([], "x")).toContain("no skills are available");
    expect(searchSkillCatalog(catalog(3), "   ")).toContain("needs a query");
    expect(searchSkillCatalog(catalog(3), "z".repeat(5000))).toContain("No skill matches");
    const many = searchSkillCatalog(catalog(100), "spreadsheets");
    expect(many).toContain("100 of 100");
    expect(many).toContain("…and 80 more");
  });
});

describe("hint + dispatch wiring", () => {
  test("no catalog supplied keeps the legacy SKILL line; catalog replaces it", () => {
    expect(buildToolHint()).toContain("Or: SKILL name|list");
    const withSkills = buildToolHint(undefined, undefined, undefined, undefined, { skills: catalog(3) });
    expect(withSkills).toContain("skill-2 —");
    expect(withSkills).not.toContain("SKILL name|list");
    const empty = buildToolHint(undefined, undefined, undefined, undefined, { skills: [] });
    expect(empty).toContain("Or: SKILL name|list");
  });

  test("SKILLSEARCH is its own verb block, not swallowed by SKILL", () => {
    const blocks = splitToolBlocks("SKILLSEARCH report\nSKILL skill-1");
    expect(blocks.length).toBe(2);
  });

  test("execToolBlock answers SKILLSEARCH from discovered skills", async () => {
    const cwd = fixtureSkills(30);
    const harness = { profile: resolveRunHarness("claude-sonnet-5.5").profile, repairState: newRepairRunState() };
    const r = await execToolBlock({ cwd }, "SKILLSEARCH skill-27", undefined, null, undefined, [], undefined, harness);
    expect(r.done).toBe(false);
    expect(r.note).toContain("skill-27 —");
    const bare = await execToolBlock({ cwd }, "SKILLSEARCH", undefined, null, undefined, [], undefined, harness);
    expect(bare.note).toContain("needs a query");
  });

  test("SKILLSEARCH rides the skill subset entry (critic refused, scout allowed)", async () => {
    const cwd = fixtureSkills(3);
    const base = { profile: resolveRunHarness("claude-sonnet-5.5").profile, repairState: newRepairRunState() };
    const critic = await execToolBlock({ cwd }, "SKILLSEARCH skill-1", undefined, null, undefined, [], undefined,
      { ...base, toolSubset: toolSubsetForRole("critic") });
    expect(critic.note).toContain("outside the critic tool subset");
    const scout = await execToolBlock({ cwd }, "SKILLSEARCH skill-1", undefined, null, undefined, [], undefined,
      { ...base, toolSubset: toolSubsetForRole("scout") });
    expect(scout.note).toContain("skill-1 —");
  });

  test("SKILL list echo is bounded with the remainder named", () => {
    const cwd = fixtureSkills(80);
    const out = toolSkill({ cwd }, "list");
    // Bundled skills may add to the count; the bound is on lines shown.
    expect(out.split("\n").length).toBeLessThan(60);
    expect(out).toContain("more — find one with SKILLSEARCH");
  });
});

describe("skill-catalog hostile entry bounds (W1-m)", () => {
  test("junk list/entries degrade, never throw; names bounded, missing desc blank", () => {
    expect(renderSkillCatalog(null as never)).toBeNull();
    expect(renderSkillCatalog([null, 42, {}, { name: "  " }] as never)).toBeNull();
    const evil = { name: "x", get description() { throw new Error("boom"); } };
    const out = renderSkillCatalog([evil, { name: "n".repeat(100_000) }] as never)!;
    expect(out.length).toBeLessThan(500);
    expect(renderSkillCatalog([{ name: "deploy", description: "ships it" }])).toContain("deploy — ships it");
  });

  test("junk query/catalog named, never throws; search still ranks normal hits", () => {
    expect(searchSkillCatalog(null as never, "x")).toContain("no skills are available");
    expect(searchSkillCatalog([null, { name: "deploy", description: "ships" }] as never, 42 as never)).toContain("needs a query");
    expect(searchSkillCatalog([null, { name: "deploy", description: "ships" }] as never, "deploy")).toContain("deploy — ships");
  });
});
