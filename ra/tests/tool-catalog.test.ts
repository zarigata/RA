// tests/tool-catalog.test.ts — ROADMAP 516 tool-catalog economy.
//
// Large MCP catalogs pin a head + MCPSEARCH discovery instead of
// silently truncating at 20; small catalogs stay byte-identical.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import {
  CATALOG_INLINE_MAX, CATALOG_PINNED, renderMcpCatalog, searchMcpCatalog,
  type CatalogTool,
} from "../src/tool-catalog.ts";
import { buildToolHint, execToolBlock, splitToolBlocks } from "../src/agent.ts";
import { resolveRunHarness, newRepairRunState } from "../src/harness/wiring.ts";
import { toolSubsetForRole } from "../src/tool-subsets.ts";

const tool = (i: number, extra: Partial<CatalogTool> = {}): CatalogTool => ({
  server: `srv${i % 5}`,
  name: `tool_${i}`,
  description: `does thing ${i} with files and databases`,
  ...extra,
});
const catalog = (n: number) => Array.from({ length: n }, (_, i) => tool(i));

describe("renderMcpCatalog", () => {
  test("empty catalog renders nothing", () => {
    expect(renderMcpCatalog([])).toBeNull();
  });

  test("small catalog is the legacy form verbatim", () => {
    const tools = [
      { server: "fs", name: "read", description: "read a file" },
      { server: "fs", name: "write" },
      { server: "db", name: "query", description: "x".repeat(150) },
    ];
    expect(renderMcpCatalog(tools)).toBe(
      `Or: MCP <server.tool> <json-args>   (configured MCP tools:\n` +
      `  fs.read — read a file\n  fs.write\n  db.query — ${"x".repeat(100)})`,
    );
  });

  test("exactly at the cap stays inline; one over pins + searches", () => {
    const at = renderMcpCatalog(catalog(CATALOG_INLINE_MAX))!;
    expect(at).toContain("tool_19");
    expect(at).not.toContain("MCPSEARCH");
    const over = renderMcpCatalog(catalog(CATALOG_INLINE_MAX + 1))!;
    expect(over).toContain(`${CATALOG_INLINE_MAX + 1} total`);
    expect(over).toContain("MCPSEARCH <query>");
    expect(over).toContain("tool_7");
    expect(over).not.toContain("tool_8");
  });

  test("200-tool catalog stays bounded and names the omitted count", () => {
    const rendered = renderMcpCatalog(catalog(200))!;
    expect(rendered).toContain("200 total");
    expect(rendered).toContain(`${200 - CATALOG_PINNED} more not shown`);
    // Bounded: pinned head only, far below the full-catalog size.
    const full = catalog(200).map((t) => `${t.server}.${t.name} — ${t.description}`).join("\n");
    expect(rendered.length).toBeLessThan(full.length / 5);
  });

  test("hostile huge descriptions are truncated in the pinned head", () => {
    const tools = catalog(30);
    tools[0] = tool(0, { description: "y".repeat(100_000) });
    expect(renderMcpCatalog(tools)!.length).toBeLessThan(2_000);
  });
});

describe("searchMcpCatalog", () => {
  test("every tool in a 200 catalog is reachable by exact name", () => {
    const tools = catalog(200);
    for (const i of [0, 8, 57, 199]) {
      const out = searchMcpCatalog(tools, `tool_${i}`);
      expect(out).toContain(`srv${i % 5}.tool_${i}`);
    }
  });

  test("exact name ranks above substring and description hits", () => {
    const tools: CatalogTool[] = [
      { server: "a", name: "reader_helper", description: "helps" },
      { server: "a", name: "read", description: "reads" },
      { server: "a", name: "other", description: "read things" },
    ];
    const out = searchMcpCatalog(tools, "read");
    expect(out.indexOf("a.read —")).toBeLessThan(out.indexOf("a.reader_helper"));
    expect(out.indexOf("a.reader_helper")).toBeLessThan(out.indexOf("a.other"));
  });

  test("multi-term query requires every term; server term matches", () => {
    const tools = catalog(50);
    const out = searchMcpCatalog(tools, "srv1 databases");
    expect(out).toContain("srv1.tool_1");
    expect(out).not.toContain("srv2.");
    expect(searchMcpCatalog(tools, "srv1 nonexistentterm")).toContain("No MCP tool matches");
  });

  test("result cap names the remainder", () => {
    const out = searchMcpCatalog(catalog(200), "databases");
    expect(out).toContain("200 of 200");
    expect(out).toContain("…and 180 more");
  });

  test("hostile queries: empty, huge, whitespace, no catalog", () => {
    expect(searchMcpCatalog(catalog(3), "   ")).toContain("needs a query");
    expect(searchMcpCatalog([], "read")).toContain("no MCP tools are configured");
    const huge = searchMcpCatalog(catalog(3), "z".repeat(100_000));
    expect(huge).toContain("No MCP tool matches");
    expect(huge.length).toBeLessThan(500);
  });
});

describe("agent wiring", () => {
  test("hint advertises MCPSEARCH only for large catalogs", () => {
    expect(buildToolHint(undefined, catalog(3))).not.toContain("MCPSEARCH");
    const hint = buildToolHint(undefined, catalog(50));
    expect(hint).toContain("MCPSEARCH <query>");
    expect(hint).toContain("50 total");
  });

  test("MCPSEARCH splits as its own block beside MCP", () => {
    const blocks = splitToolBlocks("MCPSEARCH database\nMCP srv1.tool_1 {}");
    expect(blocks.length).toBe(2);
    expect(blocks[0]).toContain("MCPSEARCH");
  });

  test("execToolBlock answers MCPSEARCH from the harness catalog", async () => {
    const cwd = tmpTracker.dir("ra-catalog-");
    const harness = {
      profile: resolveRunHarness("claude-sonnet-5.5").profile,
      repairState: newRepairRunState(),
      mcpTools: catalog(50),
    };
    const r = await execToolBlock({ cwd }, "MCPSEARCH tool_42", undefined, null, undefined, [], undefined, harness);
    expect(r.done).toBe(false);
    expect(r.note).toContain("srv2.tool_42");
    const bare = await execToolBlock({ cwd }, "MCPSEARCH", undefined, null, undefined, [], undefined, harness);
    expect(bare.note).toContain("needs a query");
  });

  test("MCPSEARCH rides the mcp subset entry (critic refused, scout allowed)", async () => {
    const cwd = tmpTracker.dir("ra-catalog-");
    const base = {
      profile: resolveRunHarness("claude-sonnet-5.5").profile,
      repairState: newRepairRunState(),
      mcpTools: catalog(50),
    };
    const critic = await execToolBlock({ cwd }, "MCPSEARCH tool_1", undefined, null, undefined, [], undefined,
      { ...base, toolSubset: toolSubsetForRole("critic") });
    expect(critic.note).toContain("outside the critic tool subset");
    const scout = await execToolBlock({ cwd }, "MCPSEARCH tool_1", undefined, null, undefined, [], undefined,
      { ...base, toolSubset: toolSubsetForRole("scout") });
    expect(scout.note).toContain("srv1.tool_1");
  });
});

describe("tool-catalog hostile entry bounds (W1-m)", () => {
  test("junk list/entries degrade, never throw; names bounded, no newline injection", () => {
    expect(renderMcpCatalog(null as never)).toBeNull();
    expect(renderMcpCatalog("nope" as never)).toBeNull();
    expect(renderMcpCatalog([null, 42, {}, { server: "s" }] as never)).toBeNull();
    const evil = { get server() { throw new Error("boom"); }, name: "x" };
    const out = renderMcpCatalog([evil, { server: "s\nINJECT", name: "n".repeat(100_000), description: 5 }] as never)!;
    expect(out).not.toContain("\nINJECT");
    expect(out.length).toBeLessThan(400);
    const normal = renderMcpCatalog([{ server: "a", name: "read", description: "reads files" }]);
    expect(normal).toContain("a.read — reads files");
  });

  test("junk query/catalog named, never throws; search still ranks normal hits", () => {
    expect(searchMcpCatalog(null as never, "x")).toContain("no MCP tools are configured");
    expect(searchMcpCatalog([null, { server: "a", name: "read" }] as never, null as never)).toContain("needs a query");
    expect(searchMcpCatalog(catalog(3), Symbol("q") as never)).toContain("needs a query");
    expect(searchMcpCatalog([null, { server: "a", name: "read", description: "files" }] as never, "read")).toContain("a.read");
  });
});
