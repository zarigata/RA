// tests/skills-meta-watch-readdir.test.ts — W1-m residual
// (2026-12-20): skills discovery + meta-watch (daily snapshot dir,
// loop-health board/file/proposal dirs) materialised whole
// directories before filtering/caps. Now streaming per-dir scans
// (cap 4096 PROVISIONAL): skills truncation named in diagnostics,
// meta-watch daily refuses a partial baseline scan by name,
// loop-health counts a truncated dir corrupt. Normal, exact-fit
// and missing dirs identical. Offline fixtures only.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverSkills, SKILLS_DIR_SCAN_MAX } from "../src/skills.ts";
import { loadPreviousSnapshot, saveSnapshot, META_WATCH_DIR_SCAN_MAX } from "../src/meta-watch/daily.ts";
import { readLoopHealth, LOOP_HEALTH_DIR_SCAN_MAX } from "../src/meta-watch/loop-health.ts";

const tmpDirs: string[] = [];
afterEach(() => { while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true }); });
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "ra-skills-meta-readdir-"));
  tmpDirs.push(d);
  return d;
}
function fill(dir: string, n: number, prefix = "junk"): void {
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < n; i++) writeFileSync(join(dir, `${prefix}${String(i).padStart(5, "0")}.txt`), "x");
}

describe("skills + meta-watch readdir bounds", () => {
  test("caps finite 4096; zero readdirSync in touched files", () => {
    expect(SKILLS_DIR_SCAN_MAX).toBe(4096);
    expect(META_WATCH_DIR_SCAN_MAX).toBe(4096);
    expect(LOOP_HEALTH_DIR_SCAN_MAX).toBe(4096);
    for (const f of ["../src/skills.ts", "../src/meta-watch/daily.ts", "../src/meta-watch/loop-health.ts"]) {
      expect(readFileSync(join(import.meta.dir, f), "utf-8")).not.toContain("readdirSync");
    }
  });

  test("skills: normal + exact-fit identical, oversize named in diagnostics", () => {
    const root = tmp();
    const proj = join(root, "proj"), home = join(root, "home"), bundled = join(root, "bundled");
    const skillsDir = join(proj, ".ra", "skills");
    mkdirSync(join(skillsDir, "alpha"), { recursive: true });
    mkdirSync(home, { recursive: true });
    mkdirSync(bundled, { recursive: true });
    writeFileSync(join(skillsDir, "alpha", "SKILL.md"),
      "---\nname: alpha\ndescription: Does alpha things.\n---\n\n# alpha\n");
    const opts = { home, bundledDir: bundled };
    const normal = discoverSkills(proj, opts);
    expect(normal.skills.map((s) => s.name)).toEqual(["alpha"]);
    expect(normal.diagnostics).toEqual([]);
    // Exact fit: alpha dir + 4095 junk files = 4096 entries, complete.
    fill(skillsDir, SKILLS_DIR_SCAN_MAX - 1);
    const exact = discoverSkills(proj, opts);
    expect(exact.skills.map((s) => s.name)).toEqual(["alpha"]);
    expect(exact.diagnostics).toEqual([]);
    // One past: truncated subset never presented as complete.
    writeFileSync(join(skillsDir, "one-too-many.txt"), "x");
    const over = discoverSkills(proj, opts);
    const diag = over.diagnostics.find((d) => d.name === "(skills directory)");
    expect(diag?.path).toBe(skillsDir);
    expect(diag?.source).toBe("project");
    expect(diag?.problem).toContain("more than 4096 entries");
    expect(diag?.problem).toContain("may be missing");
  }, 60_000);

  test("meta-watch daily: normal + exact-fit baseline, oversize refuses partial scan", () => {
    const store = tmp();
    saveSnapshot(store, {
      board: "usage", date: "2026-12-04", url: "https://example.invalid/x",
      fetchedAt: "2026-12-04T12:00:00.000Z", runId: "wf-1", delta: null,
      verdict: null, note: "fixture", rows: [{ model: "B", rank: 1, source: "s" }],
    });
    expect(loadPreviousSnapshot(store, "usage", "2026-12-05")?.date).toBe("2026-12-04");
    const dir = join(store, "usage");
    fill(dir, META_WATCH_DIR_SCAN_MAX - 1);
    expect(loadPreviousSnapshot(store, "usage", "2026-12-05")?.date).toBe("2026-12-04");
    writeFileSync(join(dir, "one-too-many.txt"), "x");
    const warns: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => { warns.push(a.join(" ")); };
    try {
      expect(loadPreviousSnapshot(store, "usage", "2026-12-05")).toBeNull();
    } finally { console.warn = orig; }
    expect(warns.join("\n")).toContain("more than 4096 entries");
    expect(warns.join("\n")).toContain("no baseline");
    expect(loadPreviousSnapshot(store, "missing-board", "2026-12-05")).toBeNull();
  }, 60_000);

  test("loop-health: normal + exact-fit identical, truncated dirs count corrupt", () => {
    const root = tmp();
    const propDir = join(root, "benchmarks", "proposals");
    mkdirSync(propDir, { recursive: true });
    writeFileSync(join(propDir, "prop-a.json"), JSON.stringify({
      id: "prop-a", profileId: "qwen4", createdAt: "2026-12-18T10:00:00.000Z",
      status: "proposed", live: false, totalFailures: 1,
    }));
    const normal = readLoopHealth(root);
    expect(normal.proposalsTotal).toBe(1);
    expect(normal.corrupt).toBe(0);
    fill(propDir, LOOP_HEALTH_DIR_SCAN_MAX - 1);
    const exact = readLoopHealth(root);
    expect(exact.proposalsTotal).toBe(1);
    expect(exact.corrupt).toBe(0);
    writeFileSync(join(propDir, "one-too-many.txt"), "x");
    expect(readLoopHealth(root).corrupt).toBe(1);

    // Oversize snapshot dir + oversize watch dir: honest corrupt, no throw.
    const root2 = tmp();
    const boardDir = join(root2, "benchmarks", "meta-watch", "usage");
    mkdirSync(boardDir, { recursive: true });
    writeFileSync(join(boardDir, "2026-12-08.json"), JSON.stringify({
      board: "usage", date: "2026-12-08", fetchedAt: "2026-12-08T12:00:00.000Z",
      delta: 1, verdict: "below", runId: "wf-1", rows: [{ model: "m", rank: 1, source: "s" }],
    }));
    fill(boardDir, LOOP_HEALTH_DIR_SCAN_MAX);
    const h2 = readLoopHealth(root2);
    expect(h2.corrupt).toBeGreaterThanOrEqual(1);

    const root3 = tmp();
    const watchDir = join(root3, "benchmarks", "meta-watch");
    fill(watchDir, LOOP_HEALTH_DIR_SCAN_MAX + 1);
    const h3 = readLoopHealth(root3);
    expect(h3.corrupt).toBe(1);
    expect(h3.boardsTotal).toBe(0);
  }, 60_000);
});
