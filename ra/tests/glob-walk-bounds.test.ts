// tests/glob-walk-bounds.test.ts — W1-m residual (2026-12-20):
// Bun.Glob.scan() traversed the whole tree internally (non-matches
// never yielded, so no counter could bound a huge cwd) and the
// agent glob 100-match / grep-fallback 50-hit caps presented a
// subset as complete; legion walk file-cap + glob 200-slice were
// likewise silent. Now a streaming bounded walk (per-dir + total
// scanned + depth caps) with truncation named. Normal trees,
// dot-entry and symlink semantics match Bun scan. Offline.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toolGlob, walkGlobFiles, TOOL_GLOB_MATCH_MAX } from "../src/tools/index.ts";
import { runToolWorker, walkToolFiles, DEFAULT_LEGION_CONFIG } from "../src/legion/tool-workers.ts";

const tmpDirs: string[] = [];
afterEach(() => { while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true }); });
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "ra-glob-walk-"));
  tmpDirs.push(d);
  return d;
}
function seed(d: string): void {
  mkdirSync(join(d, "sub"), { recursive: true });
  mkdirSync(join(d, ".hidden"), { recursive: true });
  writeFileSync(join(d, "a.ts"), "x");
  writeFileSync(join(d, ".dot.ts"), "x");
  writeFileSync(join(d, "sub", "b.ts"), "x");
  writeFileSync(join(d, ".hidden", "c.ts"), "x");
  symlinkSync(join(d, "a.ts"), join(d, "link.ts"));
  symlinkSync(join(d, "sub"), join(d, "linkdir"));
}

describe("glob walk bounds", () => {
  test("normal tree matches Bun scan semantics (dot/symlink rules)", async () => {
    const d = tmp(); seed(d);
    const sorted = (p: string) => walkGlobFiles(d, p).files.sort();
    expect(sorted("**/*.ts")).toEqual(["a.ts", "sub/b.ts"]);
    expect(sorted("*.ts")).toEqual(["a.ts"]);
    expect(sorted(".hidden/*.ts")).toEqual([".hidden/c.ts"]);
    expect(sorted(".*.ts")).toEqual([".dot.ts"]);
    expect(sorted("link.ts")).toEqual(["link.ts"]);
    expect(sorted("linkdir/*.ts")).toEqual(["linkdir/b.ts"]);
    expect(sorted("./**/*.ts")).toEqual(["./a.ts", "./sub/b.ts"]);
    expect(walkGlobFiles(d, "**/*.zzz")).toEqual({ files: [], scanned: expect.any(Number), truncated: false, moreMatches: false });
    expect(await toolGlob({ cwd: d }, "*.zzz")).toBe("(no matches)");
    expect(await toolGlob({ cwd: d }, "../*.ts")).toContain("must be relative");
    expect(await toolGlob({ cwd: d }, "/etc/*.ts")).toContain("must be relative");
    expect(await toolGlob({ cwd: d }, "  ")).toContain("empty");
  });

  test("scan cap bounds non-matching traversal and names truncation", () => {
    const d = tmp();
    for (let i = 0; i < 50; i++) writeFileSync(join(d, `junk${i}.bin`), "x");
    const r = walkGlobFiles(d, "**/*.zzz", { scanMax: 10 });
    expect(r.scanned).toBe(10);
    expect(r.truncated).toBe(true);
    expect(r.files).toEqual([]);
    // Exact fit is not truncation; NaN cap fails closed.
    expect(walkGlobFiles(d, "**/*.zzz", { scanMax: 50 }).truncated).toBe(false);
    const nan = walkGlobFiles(d, "**/*.zzz", { scanMax: Number.NaN });
    expect(nan.scanned).toBe(0);
    expect(nan.truncated).toBe(true);
    // Depth cap truncates instead of recursing whole.
    mkdirSync(join(d, "a", "b", "c"), { recursive: true });
    writeFileSync(join(d, "a", "b", "c", "deep.ts"), "x");
    const deep = walkGlobFiles(d, "**/*.ts", { maxDepth: 1 });
    expect(deep.truncated).toBe(true);
    expect(deep.files).toEqual([]);
  });

  test("toolGlob match cap is named, exact fit is silent", async () => {
    const d = tmp();
    for (let i = 0; i < TOOL_GLOB_MATCH_MAX; i++) writeFileSync(join(d, `f${String(i).padStart(3, "0")}.ts`), "x");
    const exact = await toolGlob({ cwd: d }, "*.ts");
    expect(exact).not.toContain("truncated");
    expect(exact.split("\n").length).toBe(TOOL_GLOB_MATCH_MAX);
    writeFileSync(join(d, "one-more.ts"), "x");
    const over = await toolGlob({ cwd: d }, "*.ts");
    expect(over).toContain(`more than ${TOOL_GLOB_MATCH_MAX} matches`);
    expect(over).toContain("results partial");
  });

  test("legion walk file-cap and glob 200-slice truncation are named", async () => {
    const d = tmp();
    for (let i = 0; i < 10; i++) writeFileSync(join(d, `f${i}.txt`), "x");
    expect(walkToolFiles(d, "", 10).truncated).toBe(false);
    const capped = walkToolFiles(d, "", 3);
    expect(capped.files.length).toBe(3);
    expect(capped.truncated).toBe(true);
    for (let i = 10; i < 205; i++) writeFileSync(join(d, `f${i}.txt`), "x");
    const out = await runToolWorker("glob", { pattern: "*.txt" }, d, DEFAULT_LEGION_CONFIG);
    expect(out.artifacts.length).toBe(200);
    expect(out.summary).toContain("205 matches, showing first 200");
    expect(out.summary).toContain("results partial");
  });
});
