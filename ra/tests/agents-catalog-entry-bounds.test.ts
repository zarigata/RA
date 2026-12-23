// W1-m (2026-12-23): agents/catalog.ts entry null/hostile bounds.
// Pre-fix proven live: junk cwd raw TypeError from path.join in
// agentScopeDirs/listCatalog/formatCatalog; parseAgentFrontmatter
// and estTokens raw TypeError on null; frontmatter description/
// category returned unbounded (1M chars); scaffoldAgent(null)
// created null.md (regex coerced "null") and a newline in
// description injected frontmatter (mode: hidden / category: evil
// won over the scaffold's own); searchAgentCatalog lowercased
// unbounded fields over unbounded entries (~10s at 20k entries x
// 100k-char descriptions); catalog cache grew per-cwd forever.
// Fix (PROVISIONAL named refusal / deny-to-default / caps mirroring
// render caps): junk roots refuse by name, never cwd; scaffold
// description single-line capped; supplied entries/fields/budget
// capped. Normal behaviour identical. No paid runs.

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CATALOG_CATEGORY_MAX_CHARS, CATALOG_DESCRIPTION_MAX_CHARS,
  agentScopeDirs, estTokens, findAgent, formatCatalog, listCatalog,
  parseAgentFrontmatter, refreshCatalog, renderAgentCatalogHint,
  resolveAgentFile, scaffoldAgent, searchAgentCatalog,
} from "../src/agents/catalog.ts";

const entry = (over: any = {}): any => ({
  role: "scout", category: "core", description: "finds things",
  mode: "subagent", scope: "builtin", path: "/x/scout.md", ...over,
});

describe("agents/catalog entry bounds", () => {
  test("junk cwd is a named refusal, never cwd, across entries", () => {
    for (const junk of [null, 42, "", "  ", {}, []]) {
      expect(() => agentScopeDirs(junk as any)).toThrow(/agent catalog: cwd/);
      expect(() => listCatalog(junk as any)).toThrow(/agent catalog: cwd/);
      expect(() => formatCatalog(junk as any)).toThrow(/agent catalog: cwd/);
    }
    expect(() => agentScopeDirs("x".repeat(100_000))).toThrow(/agent catalog: cwd/);
    expect(agentScopeDirs("/tmp")[0]).toEqual({ scope: "project", dir: "/tmp/.ra/agents" });
  });

  test("parse/estTokens deny junk to defaults, fields capped", () => {
    expect(parseAgentFrontmatter(null as any)).toEqual({ description: "", mode: "subagent" });
    expect(parseAgentFrontmatter(42 as any)).toEqual({ description: "", mode: "subagent" });
    const huge = parseAgentFrontmatter(
      `---\ndescription: ${"x".repeat(100_000)}\nmode: hidden\n---\nbody`);
    expect(huge.description.length).toBe(CATALOG_DESCRIPTION_MAX_CHARS);
    const hugeCat = parseAgentFrontmatter(
      `---\ncategory: ${"y".repeat(100_000)}\n---\nbody`);
    expect(hugeCat.category!.length).toBe(CATALOG_CATEGORY_MAX_CHARS);
    expect(huge.mode).toBe("hidden");
    expect(parseAgentFrontmatter("---\ndescription: scout things\nmode: primary\n---\n"))
      .toEqual({ description: "scout things", category: undefined, mode: "primary" });
    expect(estTokens(null as any)).toBe(0);
    expect(estTokens("12345678")).toBe(2);
  });

  test("junk role never coerces to a file or a match", () => {
    for (const junk of [null, undefined, true, 42, {}, "x".repeat(100_000)]) {
      expect(resolveAgentFile(junk as any)).toBeNull();
      expect(findAgent(junk as any)).toBeNull();
    }
    expect(resolveAgentFile("../etc/passwd")).toBeNull();
  });

  test("scaffold refuses junk role/opts and cannot inject frontmatter", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-catalog-"));
    try {
      expect(() => scaffoldAgent(null as any, { cwd: dir })).toThrow(/invalid agent name/);
      expect(existsSync(join(dir, ".ra", "agents", "null.md"))).toBe(false);
      expect(() => scaffoldAgent("okrole", null as any)).toThrow(/invalid scaffold options/);
      expect(() => scaffoldAgent("okrole", { cwd: null as any })).toThrow(/agent catalog: cwd/);
      expect(() => scaffoldAgent("okrole", { cwd: dir, description: 42 as any }))
        .toThrow(/invalid agent description/);
      const { path } = scaffoldAgent("injectme", {
        cwd: dir, description: "hi\nmode: hidden\ncategory: evil",
      });
      const text = readFileSync(path, "utf8");
      const parsed = parseAgentFrontmatter(text);
      expect(parsed.mode).toBe("subagent");
      expect(parsed.category).toBe("custom");
      expect(parsed.description).toBe("hi mode: hidden category: evil");
      const long = scaffoldAgent("longdesc", { cwd: dir, description: "z".repeat(100_000) });
      expect(readFileSync(long.path, "utf8").length)
        .toBeLessThan(CATALOG_DESCRIPTION_MAX_CHARS + 1024);
      refreshCatalog();
      expect(listCatalog(dir).map((e) => e.role)).toContain("injectme");
    } finally { refreshCatalog(); rmSync(dir, { recursive: true, force: true }); }
  });

  test("hint/search cap supplied entries, fields and hostile budget", () => {
    const bigDesc = "z".repeat(100_000);
    const many = Array.from({ length: 20_000 }, (_, i) =>
      entry({ role: `r${i}`, category: `c${i}`, description: bigDesc }));
    const hint = renderAgentCatalogHint(many, Number.NaN as any);
    expect(hint.length).toBeLessThan(20_000);
    expect(renderAgentCatalogHint([entry()], Number.NaN as any)).toBe("core: scout");
    expect(renderAgentCatalogHint([entry()], -5 as any)).toContain("…1 agents");
    expect(renderAgentCatalogHint(null as any)).toBe("");
    const noMatch = searchAgentCatalog(many, "nomatchterm");
    expect(noMatch).toContain("8192 agents configured");
    expect(searchAgentCatalog([entry()], null as any)).toContain("needs a query");
    expect(searchAgentCatalog([entry()], "scout")).toContain("scout (core) — finds things");
    // Hostile toString fields render, never throw.
    const evil = entry({ role: { toString() { throw new Error("boom"); } } });
    expect(() => searchAgentCatalog([evil], "scout")).not.toThrow();
    expect(() => renderAgentCatalogHint([evil])).not.toThrow();
  });

  test("parse-cap truncation is named in catalog render, never silent", () => {
    // Regression (2026-12-23): entry slice capped description at
    // parse, so formatCatalog's render bound saw exactly-cap text
    // and truncation went unnamed (agent-profile-prose fail).
    const huge = parseAgentFrontmatter(
      `---\ndescription: ${"x".repeat(100_000)}\ncategory: ${"y".repeat(100_000)}\n---\nbody`);
    expect(huge.description.length).toBe(CATALOG_DESCRIPTION_MAX_CHARS);
    expect(huge.descriptionTruncatedFrom).toBe(100_000);
    expect(huge.categoryTruncatedFrom).toBe(100_000);
    const exact = parseAgentFrontmatter(
      `---\ndescription: ${"x".repeat(CATALOG_DESCRIPTION_MAX_CHARS)}\ncategory: ${"y".repeat(CATALOG_CATEGORY_MAX_CHARS)}\n---\nbody`);
    expect(exact.descriptionTruncatedFrom).toBeUndefined();
    expect(exact.categoryTruncatedFrom).toBeUndefined();
    const dir = mkdtempSync(join(tmpdir(), "ra-catalog-"));
    try {
      mkdirSync(join(dir, ".ra", "agents"), { recursive: true });
      writeFileSync(join(dir, ".ra", "agents", "huge.md"),
        `---\ndescription: ${"x".repeat(100_000)}\ncategory: ${"y".repeat(100_000)}\nmode: subagent\n---\nbody\n`);
      refreshCatalog();
      const out = formatCatalog(dir, {});
      expect(out).toContain("x".repeat(2_048) +
        "… [description truncated in catalog render: 100000 chars exceeds the 2048-char cap]");
      expect(out).toContain("y".repeat(512) +
        "… [category truncated in catalog render: 100000 chars exceeds the 512-char cap]");
      expect(out).not.toContain("x".repeat(2_049));
      expect(out).not.toContain("y".repeat(513));
    } finally { refreshCatalog(); rmSync(dir, { recursive: true, force: true }); }
  });

  test("normal catalog surface unchanged", () => {
    refreshCatalog();
    const entries = listCatalog(process.cwd());
    expect(entries.length).toBeGreaterThan(0);
    expect(formatCatalog(process.cwd(), null as any)).toContain("agents —");
    refreshCatalog();
  });
});
