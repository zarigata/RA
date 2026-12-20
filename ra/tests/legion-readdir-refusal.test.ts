// tests/legion-readdir-refusal.test.ts — W1-m residual (2026-12-20):
// legion drafts dir + tool-worker grep/glob walks materialised whole
// dirs before caps applied. Drafts: streaming refusal (partial apply
// never presented/written). Walk: streaming per-dir scan cap +
// depth bound, truncation surfaced in grep/glob summaries. Normal,
// empty and missing dirs identical; NaN caps fail closed.
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DRAFTS_DIR_SCAN_MAX, DraftsDirTooLargeError } from "../src/legion/pilot.ts";
import {
  TOOL_WALK_DIR_SCAN_MAX, TOOL_WALK_MAX_DEPTH, walkToolFiles,
  runToolWorker, DEFAULT_LEGION_CONFIG,
} from "../src/legion/tool-workers.ts";

const tmpDirs: string[] = [];
afterEach(() => { while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true }); });
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "ra-legion-readdir-"));
  tmpDirs.push(d);
  return d;
}

describe("legion drafts + tool-worker walk readdir bounds", () => {
  test("caps finite; zero readdirSync in touched files; named error", () => {
    expect(DRAFTS_DIR_SCAN_MAX).toBe(4096);
    expect(TOOL_WALK_DIR_SCAN_MAX).toBe(4096);
    expect(TOOL_WALK_MAX_DEPTH).toBe(64);
    for (const f of ["../src/legion/apply-profiles-cli.ts", "../src/legion/tool-workers.ts"]) {
      expect(readFileSync(join(import.meta.dir, f), "utf-8")).not.toContain("readdirSync");
    }
    const e = new DraftsDirTooLargeError("/x/drafts", 4096);
    expect(e.name).toBe("DraftsDirTooLargeError");
    expect(e.message).toContain("more than 4096 entries");
  });

  test("walkToolFiles: normal/nested/skip/missing identical, exact-fit ok", () => {
    const d = tmp();
    expect(walkToolFiles(d, "", 100)).toEqual({ files: [], truncated: false });
    expect(walkToolFiles(d, "missing", 100)).toEqual({ files: [], truncated: false });
    writeFileSync(join(d, "a.txt"), "x");
    mkdirSync(join(d, "sub"));
    writeFileSync(join(d, "sub", "b.txt"), "x");
    mkdirSync(join(d, "node_modules"));
    writeFileSync(join(d, "node_modules", "c.txt"), "x");
    const r = walkToolFiles(d, "", 100);
    expect(r.truncated).toBe(false);
    expect(r.files.sort()).toEqual(["a.txt", "sub/b.txt"]);
    // Exact-fit per-dir scan (3 root entries) still complete.
    expect(walkToolFiles(d, "", 100, 3).truncated).toBe(false);
  });

  test("walkToolFiles: oversize dir / NaN scan cap / depth bound truncate honestly", () => {
    const d = tmp();
    for (let i = 0; i < 5; i++) writeFileSync(join(d, `f${i}.txt`), "x");
    const over = walkToolFiles(d, "", 100, 3);
    expect(over.truncated).toBe(true);
    expect(over.files.length).toBe(3);
    const nan = walkToolFiles(d, "", 100, Number.NaN);
    expect(nan).toEqual({ files: [], truncated: true });
    // Depth: a/b/c/file with maxDepth 1 truncates, never recurses whole.
    const d2 = tmp();
    mkdirSync(join(d2, "a", "b", "c"), { recursive: true });
    writeFileSync(join(d2, "a", "b", "c", "deep.txt"), "x");
    writeFileSync(join(d2, "top.txt"), "x");
    const deep = walkToolFiles(d2, "", 100, 4096, 1);
    expect(deep.truncated).toBe(true);
    expect(deep.files).toEqual(["top.txt"]);
    expect(walkToolFiles(d2, "", 100, 4096, Number.NaN).truncated).toBe(true);
    // File cap still bounds output.
    expect(walkToolFiles(d, "", 2).files.length).toBe(2);
  });

  test("glob summary surfaces truncation on huge dir; normal summary unchanged", async () => {
    const d = tmp();
    writeFileSync(join(d, "only.txt"), "hello");
    const ok = await runToolWorker("glob", { pattern: "**/*.txt" }, d, DEFAULT_LEGION_CONFIG);
    expect(ok.summary).toBe("only.txt");
    for (let i = 0; i <= TOOL_WALK_DIR_SCAN_MAX; i++) writeFileSync(join(d, `junk${i}.bin`), "x");
    const big = await runToolWorker("glob", { pattern: "**/*.txt" }, d, DEFAULT_LEGION_CONFIG);
    expect(big.summary).toContain("walk truncated");
    expect(big.summary).toContain("results partial");
  }, 60_000);

  test("apply-profiles: normal inserts; oversize drafts dir refuses, NO writes", () => {
    const d = tmp();
    const matrix = join(d, "matrix.ts"), testF = join(d, "matrix.test.ts"), drafts = join(d, "drafts");
    mkdirSync(drafts);
    writeFileSync(matrix, 'export const P = [\n  profile("a", {\n  }),\n];\n\n/** Bare model id */\n');
    writeFileSync(testF, "expect(HARNESS_PROFILES.length).toBe(1);\n");
    writeFileSync(join(drafts, "group-1.ts"), '  profile("b", {\n  }),');
    const cli = join(import.meta.dir, "../src/legion/apply-profiles-cli.ts");
    const run = () => spawnSync("bun", ["run", cli, matrix, testF, drafts], { encoding: "utf-8", timeout: 30_000 });
    const ok = run();
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("inserted:b");
    const beforeM = readFileSync(matrix, "utf-8"), beforeT = readFileSync(testF, "utf-8");
    // Junk entries count toward the scan: partial draft set must refuse.
    for (let i = 0; i < DRAFTS_DIR_SCAN_MAX; i++) writeFileSync(join(drafts, `junk${i}.txt`), "x");
    const bad = run();
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("more than 4096 entries");
    expect(bad.stderr).toContain("nothing written");
    expect(readFileSync(matrix, "utf-8")).toBe(beforeM);
    expect(readFileSync(testF, "utf-8")).toBe(beforeT);
  }, 60_000);
});
