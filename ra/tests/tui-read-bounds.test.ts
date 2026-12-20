// W1-m residual (2026-12-20): TUI read bounds. Explorer preview read
// the selected file whole then sliced 60,000 chars; $EDITOR temp files
// read whole unbounded; buildTree/collectProjectFiles NaN caps
// disabled their walk bounds and hidden names never counted. Prefs/
// history were already stat-capped. Now head/bounded reads via the
// shared helper, caps clamped PROVISIONAL, truncation labelled.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readExplorerPreview, readEditorTempFile, EXPLORER_PREVIEW_CHAR_CAP, EDITOR_TEMP_MAX_BYTES } from "../src/tui/read-bounds.ts";
import { buildTree, sessionExplorerRows } from "../src/tui/explorer.ts";
import { collectProjectFiles, sessionPaletteEntries } from "../src/tui/palette.ts";

function fixture(fn: (cwd: string) => void | Promise<void>) {
  return (async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-tui-bounds-"));
    try { await fn(cwd); } finally { rmSync(cwd, { recursive: true, force: true }); }
  })();
}
const sparse = (path: string, size: number, head = "") => {
  writeFileSync(path, head); const fd = openSync(path, "r+"); truncateSync(fd, size); closeSync(fd);
};

describe("tui read bounds", () => {
  test("huge preview file is a head read, labelled with real size", () => fixture((cwd) => {
    sparse(join(cwd, "big.ts"), 50 * 1024 * 1024, "PREVIEW-HEAD\n");
    const body = readExplorerPreview(cwd, "big.ts");
    expect(body).toContain("PREVIEW-HEAD");
    expect(body.length).toBeLessThan(EXPLORER_PREVIEW_CHAR_CAP + 120);
    expect(body).toContain(`preview truncated at ${EXPLORER_PREVIEW_CHAR_CAP} chars`);
    expect(body).toContain(String(50 * 1024 * 1024));
  }));
  test("fifo preview/editor never opened; missing named unreadable; normal unchanged", () => fixture((cwd) => {
    expect(spawnSync("mkfifo", [join(cwd, "pipe.ts")]).status).toBe(0);
    expect(readExplorerPreview(cwd, "pipe.ts")).toBe("(unreadable: pipe.ts)");
    expect(readEditorTempFile(join(cwd, "pipe.ts"))).toBeNull();
    expect(readExplorerPreview(cwd, "nope.ts")).toBe("(unreadable: nope.ts)");
    writeFileSync(join(cwd, "a.ts"), "hello\nworld\n");
    expect(readExplorerPreview(cwd, "a.ts")).toBe("hello\nworld\n");
    expect(readEditorTempFile(join(cwd, "a.ts"))).toBe("hello\nworld\n");
  }));
  test("oversize editor temp refuses (null), at-cap loads", () => fixture((cwd) => {
    sparse(join(cwd, "edit.md"), EDITOR_TEMP_MAX_BYTES + 1, "x");
    expect(readEditorTempFile(join(cwd, "edit.md"))).toBeNull();
    writeFileSync(join(cwd, "ok.md"), "y".repeat(1000));
    expect(readEditorTempFile(join(cwd, "ok.md"))!.length).toBe(1000);
  }));
  test("buildTree hostile caps clamped; hidden names count toward scan bound", () => fixture((cwd) => {
    for (let i = 0; i < 50; i++) writeFileSync(join(cwd, `.hidden${i}`), "");
    writeFileSync(join(cwd, "visible.ts"), "");
    // maxEntries 10: scan stops inside the dotfiles, labelled "..."
    const capped = buildTree(cwd, { maxEntries: 10 });
    expect(capped.children!.map((n) => n.name)).toEqual(["..."]);
    // NaN/Infinity caps fall back / clamp instead of unbounding
    const nan = buildTree(cwd, { maxDepth: Number.NaN, maxEntries: Number.NaN });
    expect(nan.children!.some((n) => n.name === "visible.ts")).toBe(true);
    const inf = buildTree(cwd, { maxDepth: Number.POSITIVE_INFINITY, maxEntries: 10 ** 12 });
    expect(inf.children!.some((n) => n.name === "visible.ts")).toBe(true);
    const normal = buildTree(cwd);
    expect(normal.children!.map((n) => n.name)).toEqual(["visible.ts"]);
  }));
  test("collectProjectFiles NaN/huge limit clamped; session rows clamped", async () => fixture(async (cwd) => {
    mkdirSync(join(cwd, "sub"));
    for (let i = 0; i < 30; i++) writeFileSync(join(cwd, "sub", `f${i}.ts`), "");
    writeFileSync(join(cwd, "top.ts"), "");
    const nan = await collectProjectFiles(cwd, Number.NaN);
    expect(nan.length).toBeGreaterThan(0);
    expect(nan.length).toBeLessThanOrEqual(400);
    const small = await collectProjectFiles(cwd, 5);
    expect(small.length).toBeLessThanOrEqual(5);
    const sums = Array.from({ length: 500 }, (_, i) => ({ id: `s${i}`, cwd, messageCount: 1 }));
    expect(sessionExplorerRows(sums, cwd, Number.NaN).length).toBe(20);
    expect(sessionExplorerRows(sums, cwd, 10 ** 9).length).toBe(100);
    expect(sessionPaletteEntries(sums, Number.NaN).length).toBe(20);
    expect(sessionPaletteEntries(sums, 10 ** 9).length).toBe(100);
  }));
});
