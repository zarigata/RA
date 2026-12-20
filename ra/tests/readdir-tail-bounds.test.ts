// tests/readdir-tail-bounds.test.ts — W1-m residual (2026-12-20):
// last own-store directory scans materialised whole dirs before
// filtering/caps (packs/init detection walks, plugins/stores
// detection, bench/harvest prune, bench/hybrid worktree wipe +
// runs-dir summary scan, anubis user themes). Now streaming per-dir
// scans (cap 4096 PROVISIONAL): pack-init truncation named in layout
// notes, store detection keeps its documented downstream caps,
// harvest prune refuses past its scanned budget, hybrid wipe/runs
// scans refuse a partial subset by name, theme truncation named in
// problems. Normal, exact-fit and missing dirs identical. Offline.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectLayout, PACK_INIT_DIR_SCAN_MAX } from "../src/packs/init.ts";
import { detectStores, STORE_DIR_SCAN_MAX } from "../src/plugins/stores.ts";
import { listHybridSummaries, HYBRID_DIR_SCAN_MAX } from "../src/bench/hybrid.ts";
import { loadUserThemes, USER_THEME_DIR_SCAN_MAX } from "../../anubis/src/ui.ts";

const tmpDirs: string[] = [];
afterEach(() => { while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true }); });
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "ra-readdir-tail-"));
  tmpDirs.push(d);
  return d;
}
function fill(dir: string, n: number, prefix = "junk", ext = ".txt"): void {
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < n; i++) writeFileSync(join(dir, `${prefix}${String(i).padStart(5, "0")}${ext}`), "x");
}

describe("readdir tail bounds (packs/stores/bench/themes)", () => {
  test("caps finite 4096; zero whole-dir reads left in touched files", () => {
    expect(PACK_INIT_DIR_SCAN_MAX).toBe(4096);
    expect(STORE_DIR_SCAN_MAX).toBe(4096);
    expect(HYBRID_DIR_SCAN_MAX).toBe(4096);
    expect(USER_THEME_DIR_SCAN_MAX).toBe(4096);
    for (const f of ["../src/packs/init.ts", "../src/plugins/stores.ts", "../src/bench/harvest.ts", "../src/bench/hybrid.ts", "../../anubis/src/ui.ts"]) {
      expect(readFileSync(join(import.meta.dir, f), "utf-8")).not.toContain("readdirSync");
    }
  });

  test("pack init: normal + exact-fit identical, oversize truncation named in notes", () => {
    const root = tmp();
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "bun test" } }));
    const normal = detectLayout(root);
    expect(normal.languages).toEqual(["javascript"]);
    expect(normal.notes.join(" ")).not.toContain("truncated");
    fill(root, PACK_INIT_DIR_SCAN_MAX - 1); // + package.json = exact fit
    const exact = detectLayout(root);
    expect(exact.languages).toEqual(["javascript"]);
    expect(exact.notes.join(" ")).not.toContain("truncated");
    writeFileSync(join(root, "one-too-many.txt"), "x");
    const over = detectLayout(root);
    expect(over.notes.join(" ")).toContain(`directory scan truncated at ${PACK_INIT_DIR_SCAN_MAX} entries/dir`);
  });

  test("stores: legacy .clinerules file vs dir, oversize dir keeps downstream cap, missing dirs empty", () => {
    const home = tmp(), cwd = tmp();
    expect(detectStores(home, cwd)).toEqual([]);
    writeFileSync(join(cwd, ".clinerules"), "# rule\n");
    const legacy = detectStores(home, cwd).filter((e) => e.source === "cline");
    expect(legacy.map((e) => e.name)).toEqual(["clinerules"]);
    rmSync(join(cwd, ".clinerules"));
    mkdirSync(join(cwd, ".clinerules"), { recursive: true });
    writeFileSync(join(cwd, ".clinerules", "style.md"), "# style\n");
    const dirForm = detectStores(home, cwd).filter((e) => e.source === "cline");
    expect(dirForm.map((e) => e.name)).toEqual(["style"]);
    // Oversize content dir: downstream MAX_ENTRIES (100) still decides.
    const cmdDir = join(home, ".opencode", "command");
    fill(cmdDir, STORE_DIR_SCAN_MAX + 1, "cmd", ".md");
    const cmds = detectStores(home, cwd).filter((e) => e.source === "opencode" && e.kind === "command");
    expect(cmds.length).toBe(100);
  });

  test("hybrid runs scan: normal + exact-fit identical, oversize refuses by name", () => {
    const dir = tmp();
    expect(listHybridSummaries(undefined, join(dir, "missing"))).toEqual([]);
    writeFileSync(join(dir, "hybrid-2026-01-01-summary.json"), JSON.stringify({ runId: "hybrid-2026-01-01" }));
    expect(listHybridSummaries(undefined, dir).map((s) => s.runId)).toEqual(["hybrid-2026-01-01"]);
    fill(dir, HYBRID_DIR_SCAN_MAX - 1); // + summary = exact fit
    expect(listHybridSummaries(undefined, dir).map((s) => s.runId)).toEqual(["hybrid-2026-01-01"]);
    writeFileSync(join(dir, "one-too-many.txt"), "x");
    expect(() => listHybridSummaries(undefined, dir)).toThrow(/refusing a partial summary list/);
  });

  test("anubis themes: normal + exact-fit identical, oversize truncation named in problems", () => {
    const home = tmp();
    const dir = join(home, ".ra", "themes");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "fever.json"), JSON.stringify({
      name: "Fever", foreground: "#ffffff", background: "#101018", accent: "#AC91FF",
      muted: "#9a9ab0", success: "#CAFF16", warning: "#ffcc33", error: "#ff5577",
    }));
    const normal = loadUserThemes({ home });
    expect(normal.themes.map((t) => t.name)).toEqual(["Fever"]);
    expect(normal.problems).toEqual([]);
    fill(dir, USER_THEME_DIR_SCAN_MAX - 1); // + fever.json = exact fit
    const exact = loadUserThemes({ home });
    expect(exact.themes.map((t) => t.name)).toEqual(["Fever"]);
    expect(exact.problems).toEqual([]);
    writeFileSync(join(dir, "one-too-many.txt"), "x");
    const over = loadUserThemes({ home });
    expect(over.problems.some((p) => p.file === "(themes directory)" && p.reason.includes("truncated"))).toBe(true);
    expect(loadUserThemes({ dir: join(home, "nope") })).toEqual({ themes: [], problems: [] });
  });
});
