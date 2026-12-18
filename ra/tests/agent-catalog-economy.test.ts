// tests/agent-catalog-economy.test.ts — ROADMAP 516 residual:
// deferred agent-catalog indexing. Large catalogs pin the core head
// + category counts + AGENTSEARCH discovery instead of echoing every
// role name every turn; small catalogs stay legacy-verbatim; hidden
// system agents are never surfaced.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import {
  AGENT_INLINE_MAX, estTokens, renderAgentCatalogHint, searchAgentCatalog,
  taskCatalogHint, visibleCatalog, type CatalogEntry,
} from "../src/agents/catalog.ts";
import { buildToolHint, execToolBlock, splitToolBlocks } from "../src/agent.ts";
import { resolveRunHarness, newRepairRunState } from "../src/harness/wiring.ts";
import { toolSubsetForRole } from "../src/tool-subsets.ts";

const entry = (i: number, extra: Partial<CatalogEntry> = {}): CatalogEntry => ({
  role: `agent-${i}`,
  category: i < 8 ? "core" : `cat${i % 4}`,
  description: `does thing ${i} with files and databases`,
  mode: "subagent",
  scope: "builtin",
  path: `/fixture/agent-${i}.md`,
  ...extra,
});
const catalog = (n: number) => Array.from({ length: n }, (_, i) => entry(i));

describe("renderAgentCatalogHint", () => {
  test("small catalog is the legacy grouped form verbatim", () => {
    const entries = [
      entry(0, { role: "alpha", category: "core" }),
      entry(1, { role: "beta", category: "core" }),
      entry(2, { role: "gamma", category: "docs" }),
    ];
    expect(renderAgentCatalogHint(entries)).toBe("core: alpha, beta\ndocs: gamma");
    expect(renderAgentCatalogHint(entries)).not.toContain("AGENTSEARCH");
  });

  test("at the inline cap still legacy; one over pins + counts + search", () => {
    const atCap = renderAgentCatalogHint(catalog(AGENT_INLINE_MAX));
    expect(atCap).not.toContain("AGENTSEARCH");
    const over = renderAgentCatalogHint(catalog(AGENT_INLINE_MAX + 1));
    expect(over).toContain("(pinned)");
    expect(over).toContain("more by category:");
    expect(over).toContain("AGENTSEARCH <query>");
    expect(over).toContain(`search all ${AGENT_INLINE_MAX + 1} agents`);
  });

  test("large hint is a fraction of the full role echo, counts sum to the rest", () => {
    const entries = catalog(200);
    const hint = renderAgentCatalogHint(entries);
    const fullEcho = entries.map((e) => e.role).join(", ");
    expect(hint.length).toBeLessThan(fullEcho.length / 4);
    const counts = [...hint.matchAll(/cat\d (\d+)/g)].map((m) => Number(m[1]));
    expect(counts.reduce((a, b) => a + b, 0)).toBe(200 - 8);
    // Pinned head is the core category, in catalog order.
    expect(hint.startsWith("core: agent-0, agent-1")).toBe(true);
  });

  test("no core category pins the catalog head instead", () => {
    const entries = catalog(50).map((e) => ({ ...e, category: "custom" }));
    const hint = renderAgentCatalogHint(entries);
    expect(hint.startsWith("custom: agent-0")).toBe(true);
    expect(hint).toContain("more by category: custom 42");
  });

  test("tiny budget sheds pinned/counts but always keeps the search verb", () => {
    const hint = renderAgentCatalogHint(catalog(76), 10);
    expect(hint).toContain("AGENTSEARCH <query>");
    expect(hint).not.toContain("(pinned)");
    expect(hint).not.toContain("more by category");
  });

  test("shipped catalog: hint shrinks vs the old full echo, every agent reachable", () => {
    const entries = visibleCatalog();
    const hint = taskCatalogHint();
    expect(entries.length).toBeGreaterThan(AGENT_INLINE_MAX);
    expect(hint).toContain("AGENTSEARCH <query>");
    expect(estTokens(hint)).toBeLessThanOrEqual(120);
    for (const e of entries) {
      expect(searchAgentCatalog(entries, e.role), `${e.role} reachable`).toContain(`${e.role} (`);
    }
  });
});

describe("searchAgentCatalog", () => {
  test("exact role ranks above prefix, substring, and description hits", () => {
    const entries = [
      entry(0, { role: "reader-helper", description: "helps" }),
      entry(1, { role: "read", description: "reads" }),
      entry(2, { role: "other", description: "read things" }),
    ];
    const out = searchAgentCatalog(entries, "read");
    expect(out.indexOf("read (")).toBeLessThan(out.indexOf("reader-helper"));
    expect(out.indexOf("reader-helper")).toBeLessThan(out.indexOf("other"));
  });

  test("multi-term query requires every term; category term matches", () => {
    const out = searchAgentCatalog(catalog(50), "cat1 databases");
    expect(out).toContain("agent-9");
    expect(out).not.toContain("(cat2)");
    expect(searchAgentCatalog(catalog(50), "cat1 nonexistentterm")).toContain("No agent matches");
  });

  test("hidden system agents are never surfaced, even when passed in", () => {
    const entries = [...catalog(30), entry(99, { role: "compaction", mode: "hidden", description: "compaction summary" })];
    expect(searchAgentCatalog(entries, "compaction")).toContain("No agent matches");
    expect(searchAgentCatalog(visibleCatalog(), "compaction")).toContain("No agent matches");
  });

  test("result cap names the remainder", () => {
    const out = searchAgentCatalog(catalog(200), "databases");
    expect(out).toContain("200 of 200");
    expect(out).toContain("…and 180 more");
  });

  test("hostile queries: empty, huge, whitespace, no catalog, huge description", () => {
    expect(searchAgentCatalog(catalog(3), "   ")).toContain("needs a query");
    expect(searchAgentCatalog([], "read")).toContain("no agents are configured");
    const huge = searchAgentCatalog(catalog(3), "z".repeat(100_000));
    expect(huge).toContain("No agent matches");
    expect(huge.length).toBeLessThan(600);
    const fat = searchAgentCatalog([entry(0, { description: `needle ${"x ".repeat(50_000)}` })], "needle");
    expect(fat.length).toBeLessThan(500);
  });
});

describe("agent wiring", () => {
  test("tool hint advertises AGENTSEARCH beside TASK", () => {
    const hint = buildToolHint();
    expect(hint).toContain("TASK <role> <task>");
    expect(hint).toContain("AGENTSEARCH <query>");
  });

  test("AGENTSEARCH splits as its own block beside TASK", () => {
    const blocks = splitToolBlocks("AGENTSEARCH security\nTASK scout look around");
    expect(blocks.length).toBe(2);
    expect(blocks[0]).toContain("AGENTSEARCH");
  });

  test("execToolBlock answers AGENTSEARCH from the visible catalog", async () => {
    const cwd = tmpTracker.dir("ra-agent-catalog-");
    const harness = {
      profile: resolveRunHarness("claude-sonnet-5.5").profile,
      repairState: newRepairRunState(),
    };
    const r = await execToolBlock({ cwd }, "AGENTSEARCH security-reviewer", undefined, null, undefined, [], undefined, harness);
    expect(r.done).toBe(false);
    expect(r.note).toContain("security-reviewer (review)");
    const bare = await execToolBlock({ cwd }, "AGENTSEARCH", undefined, null, undefined, [], undefined, harness);
    expect(bare.note).toContain("needs a query");
  });

  test("AGENTSEARCH rides the task subset entry (critic refused, planner allowed)", async () => {
    const cwd = tmpTracker.dir("ra-agent-catalog-");
    const base = {
      profile: resolveRunHarness("claude-sonnet-5.5").profile,
      repairState: newRepairRunState(),
    };
    const critic = await execToolBlock({ cwd }, "AGENTSEARCH scout", undefined, null, undefined, [], undefined,
      { ...base, toolSubset: toolSubsetForRole("critic") });
    expect(critic.note).toContain("outside the critic tool subset");
    const planner = await execToolBlock({ cwd }, "AGENTSEARCH scout", undefined, null, undefined, [], undefined,
      { ...base, toolSubset: toolSubsetForRole("planner") });
    expect(planner.note).toContain("scout (");
  });
});
