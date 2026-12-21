import { describe, expect, test } from "bun:test";
import {
  buildAggregatePrompt,
  parseRoleOverride,
  stripRoleOverride,
  DEFAULT_MOA_CONFIG,
  AGGREGATE_ROLE_OUTPUT_MAX_CHARS,
  AGGREGATE_OUTPUTS_MAX_CHARS,
  type RoleResult,
} from "../src/aggregator.ts";

describe("moa aggregation", () => {
  test("aggregate prompt includes all roles", () => {
    const results: RoleResult[] = [
      { role: "thoth", model: "m1", output: "plan" },
      { role: "ptah", model: "m2", output: "code" },
      { role: "maat", model: "m3", output: "review" },
    ];
    const prompt = buildAggregatePrompt("build X", results);
    expect(prompt).toContain("build X");
    expect(prompt).toContain("thoth");
    expect(prompt).toContain("ptah");
    expect(prompt).toContain("maat");
    expect(prompt).toContain("m1");
    expect(prompt).toContain("Aggregation rules");
  });
  test("empty results still produces prompt", () => {
    const prompt = buildAggregatePrompt("task", []);
    expect(prompt).toContain("task");
  });
  test("default config has 4 roles and parallel", () => {
    expect(DEFAULT_MOA_CONFIG.roles).toContain("thoth");
    expect(DEFAULT_MOA_CONFIG.roles).toContain("ptah");
    expect(DEFAULT_MOA_CONFIG.parallel).toBe(true);
  });
  test("normal outputs are byte-identical (no cap artefacts)", () => {
    const prompt = buildAggregatePrompt("build X", [
      { role: "thoth", model: "m1", output: "plan" },
      { role: "ptah", model: "m2", output: "" },
    ]);
    expect(prompt).toBe(
      "Task: build X\n\nThe following role agents worked on this task. Aggregate their outputs into one coherent, correct answer.\n\n## thoth (model: m1)\nplan\n\n## ptah (model: m2)\n\n\nAggregation rules:\n- Resolve conflicts; prefer the most defensible answer.\n- Keep the best of each role's contribution.\n- Flag anything the roles disagreed on.\n- Report which roles ran and which models they used.",
    );
  });
  test("at-cap output is byte-identical; over-cap truncates named", () => {
    const at = "a".repeat(AGGREGATE_ROLE_OUTPUT_MAX_CHARS);
    expect(buildAggregatePrompt("t", [{ role: "r", model: "m", output: at }])).toContain(at);
    expect(buildAggregatePrompt("t", [{ role: "r", model: "m", output: at }])).not.toContain("truncated");
    const over = buildAggregatePrompt("t", [{ role: "r", model: "m", output: "b".repeat(8_000_000) }]);
    expect(over.length).toBeLessThan(AGGREGATE_ROLE_OUTPUT_MAX_CHARS + 1_000);
    expect(over).toContain("[output truncated: 8000000 chars exceeds the 32768-char per-role cap");
  });
  test("total budget bounds many roles; omitted roles still named", () => {
    const results = Array.from({ length: 16 }, (_, i) => ({
      role: `r${i}`, model: "m", output: "x".repeat(8_388_608),
    }));
    const prompt = buildAggregatePrompt("task", results);
    expect(prompt.length).toBeLessThan(AGGREGATE_OUTPUTS_MAX_CHARS + 4_000);
    for (let i = 0; i < 16; i++) expect(prompt).toContain(`## r${i} (model: m)`);
    expect(prompt).toContain("[output omitted: 8388608 chars exceeds the 131072-char aggregate outputs budget]");
  });
  test("budget-boundary role truncates against the total, named", () => {
    const full = "a".repeat(AGGREGATE_ROLE_OUTPUT_MAX_CHARS);
    const results = [0, 1, 2, 3].map((i) => ({ role: `r${i}`, model: "m", output: full }));
    results.push({ role: "r4", model: "m", output: "c".repeat(5_000) });
    const prompt = buildAggregatePrompt("t", results);
    expect(prompt).toContain("## r4 (model: m)\n[output omitted: 5000 chars");
  });
});

describe("role override parsing", () => {
  test("parses @roles", () => {
    expect(parseRoleOverride("task @thoth @ptah")).toEqual(["thoth", "ptah"]);
  });
  test("returns null when no @roles", () => {
    expect(parseRoleOverride("just a task")).toBeNull();
  });
  test("strips roles from task", () => {
    expect(stripRoleOverride("task @thoth @ptah")).toBe("task");
  });
  test("strips nothing when no roles", () => {
    expect(stripRoleOverride("plain task")).toBe("plain task");
  });
});
