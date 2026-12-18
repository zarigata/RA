// tests/catalog-economy.test.ts — ROADMAP 516 partial 3.
//
// Recorded token-delta proof: current catalog renders stay bounded
// as catalogs grow, legacy counterfactuals are measured honestly
// (truncation invisibility named), every fixture entry stays
// reachable by exact-name search, and the native verb hint stays
// under its budget pin. Recorded fixtures only — no model run.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import {
  NATIVE_HINT_BUDGET_CHARS, fixtureAgents, fixtureMcpTools,
  formatEconomyReport, measureCatalogEconomy,
} from "../src/catalog-economy.ts";
import { buildToolHint, TOOL_HINT } from "../src/agent.ts";
import { estTokens, renderAgentCatalogHint, visibleCatalog } from "../src/agents/catalog.ts";

const NATIVE_VERBS = [
  "write", "edit", "multiedit", "read", "output", "outline", "diagnose",
  "glob", "grep", "bash", "bash_bg", "bash_poll", "question", "lspdefs",
  "lsprefs", "webfetch", "websearch", "skill", "repomap", "test", "todo",
  "done",
];
const nativeHint = buildToolHint(NATIVE_VERBS);
const report = measureCatalogEconomy(nativeHint);
const rowOf = (name: string) => report.rows.find((r) => r.scenario === name)!;

describe("catalog economy recorded proof (516 partial 3)", () => {
  test("evidence is labelled recorded with the estimator named", () => {
    expect(report.evidence).toBe("recorded");
    expect(report.estimator).toContain("chars/4");
    expect(report.estimator).toContain("no model run");
    const text = formatEconomyReport(report);
    expect(text).toContain("evidence: recorded");
    expect(text).toContain("not task success");
  });

  test("small catalogs: current equals legacy (no economy tax)", () => {
    for (const name of ["mcp-0", "mcp-5", "mcp-20", "agents-5", "agents-20"]) {
      const r = rowOf(name);
      expect(r.currentChars).toBe(r.legacyChars);
      expect(r.legacyInvisible).toBe(0);
    }
  });

  test("MCP current render is bounded as the catalog grows", () => {
    const at21 = rowOf("mcp-21");
    const at512 = rowOf("mcp-512");
    // Only the total/omitted digit counts may grow the render.
    expect(at512.currentChars).toBeLessThanOrEqual(at21.currentChars + 16);
    expect(at512.currentEstTokens).toBeLessThan(at512.legacyEstTokens);
    expect(at512.currentEstTokens * 10).toBeLessThan(at512.fullEchoEstTokens);
  });

  test("legacy MCP truncation invisibility is counted, not hidden", () => {
    expect(rowOf("mcp-21").legacyInvisible).toBe(1);
    expect(rowOf("mcp-200").legacyInvisible).toBe(180);
    expect(rowOf("mcp-512").legacyInvisible).toBe(492);
  });

  test("agent current render is bounded and far below legacy echo", () => {
    const at76 = rowOf("agents-76");
    const at512 = rowOf("agents-512");
    expect(at512.currentChars).toBeLessThanOrEqual(at76.currentChars + 16);
    expect(at512.currentEstTokens * 10).toBeLessThan(at512.legacyEstTokens);
    expect(at76.currentEstTokens).toBeLessThan(at76.legacyEstTokens);
  });

  test("every fixture entry stays reachable by exact-name search", () => {
    for (const r of report.rows) expect(r.reachable).toBe(r.entries);
  });

  test("native verb hint stays under its budget pin", () => {
    expect(report.nativeHint.withinBudget).toBe(true);
    expect(nativeHint.length).toBeLessThanOrEqual(NATIVE_HINT_BUDGET_CHARS);
    // The grammar examples dialect models depend on stay inline.
    expect(nativeHint).toContain("<<<<<<< OLD");
    expect(nativeHint).toContain("WRITE path/to/file");
    // Full default hint (with agent catalog) stays bounded too.
    expect(TOOL_HINT.length).toBeLessThanOrEqual(NATIVE_HINT_BUDGET_CHARS + 600);
  });

  test("shipped agent catalog: current hint beats legacy echo", () => {
    const entries = visibleCatalog();
    expect(entries.length).toBeGreaterThan(20);
    const current = renderAgentCatalogHint(entries);
    const groups = new Map<string, string[]>();
    for (const e of entries) {
      if (!groups.has(e.category)) groups.set(e.category, []);
      groups.get(e.category)!.push(e.role);
    }
    const legacy = [...groups.entries()].map(([c, roles]) => `${c}: ${roles.join(", ")}`).join("\n");
    expect(estTokens(current)).toBeLessThan(estTokens(legacy));
  });

  test("hostile sizes clamp instead of allocating without bound", () => {
    const hostile = measureCatalogEconomy("", [Number.NaN, -5, 1e9, 3.7]);
    expect(hostile.rows.map((r) => r.entries)).toEqual([0, 0, 0, 0, 512, 512, 3, 3]);
    expect(hostile.nativeHint.chars).toBe(0);
    expect(hostile.nativeHint.withinBudget).toBe(true);
    for (const r of hostile.rows) expect(r.reachable).toBe(r.entries);
  });

  test("fixtures are deterministic", () => {
    expect(fixtureMcpTools(50)).toEqual(fixtureMcpTools(50));
    expect(fixtureAgents(50)).toEqual(fixtureAgents(50));
    expect(fixtureMcpTools(0)).toEqual([]);
    expect(fixtureAgents(0)).toEqual([]);
  });
});
