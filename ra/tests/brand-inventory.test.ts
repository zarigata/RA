// P12.3 — FEVERBUG brand inventory pins.
// The inventory separates brand labels (P12.5 may restyle) from
// protocol/internal identifiers (must stay compatible), historical rows
// (untouched), and gated items (director's final tap). These tests pin
// the classifier on canonical examples, prove historical benchmark rows
// are flagged historical, prove no mass-replace / visible-label change
// happened in this slice, and pin the checked-in doc to a fresh scan.
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CATEGORIES,
  EXCLUDED_PATHS,
  SURFACES,
  classifyFilename,
  classifyLine,
  renderMarkdown,
  scanRepo,
  surfaceFor,
} from "../../scripts/brand-inventory.ts";

const root = join(import.meta.dir, "..", "..");
const report = scanRepo(root);
const doc = readFileSync(join(root, "docs", "FEVERBUG-BRAND-INVENTORY.md"), "utf8");

describe("brand inventory categories and surfaces", () => {
  test("all four categories present with real occurrences", () => {
    expect(CATEGORIES).toEqual(["brand-label", "internal-id", "historical", "gated"]);
    for (const c of CATEGORIES) expect(report.byCategory[c]).toBeGreaterThan(0);
    const sum = CATEGORIES.reduce((n, c) => n + report.byCategory[c], 0);
    expect(sum).toBe(report.totalOccurrences);
  });

  test("every checklist surface is represented", () => {
    // Migration-doc checklist surfaces: README/docs, CLI help/version/
    // startup, prompts, Board/browser, session export, theme, install/
    // update, package metadata, social/release, logs, tests, i18n.
    for (const s of SURFACES) {
      const total = CATEGORIES.reduce((n, c) => n + report.bySurface[s][c], 0);
      expect(total, `surface ${s} must have occurrences`).toBeGreaterThan(0);
    }
    expect(surfaceFor("README.md")).toBe("readme-docs-wiki");
    expect(surfaceFor("ra/src/cli-help.ts")).toBe("cli-help-version-startup");
    expect(surfaceFor("ra/src/server/web.ts")).toBe("board-browser");
    expect(surfaceFor("ra/src/server/session.ts")).toBe("session-export-logs");
    expect(surfaceFor("ra/src/tui/theme.ts")).toBe("theme");
    expect(surfaceFor("install-ra.sh")).toBe("install-update-release");
    expect(surfaceFor("anubis/package.json")).toBe("package-metadata");
    expect(surfaceFor("docs/assets/ra-hero.svg")).toBe("social-release-assets");
    expect(surfaceFor("ra/src/i18n.ts")).toBe("i18n");
    expect(surfaceFor("ra/tests/board.test.ts")).toBe("tests");
    expect(surfaceFor("benchmarks/RESULTS.md")).toBe("benchmarks-historical");
  });
});

describe("classifier canonical examples", () => {
  test("internal identifiers classify internal-id", () => {
    expect(classifyLine("ra/src/paths.ts", "const home = process.env.RA_HOME;")).toBe("internal-id");
    expect(classifyLine("docs/INSTALL.md", "State lives in ~/.ra and project RA.md")).toBe("internal-id");
    expect(classifyLine("ra/src/config-cli.ts", "reads ra.json / anubis.json / .anubis/agents")).toBe("internal-id");
    expect(classifyLine("docs/ra.schema.json", '"ra.model": { "type": "string" }')).toBe("internal-id");
    expect(classifyLine("ra/src/agents/catalog.ts", 'id: "anubis", role: "planner"')).toBe("internal-id");
    expect(classifyLine("ra/src/cli.ts", 'import { x } from "anubis/src/ui.ts"; // ra/src path')).toBe("internal-id");
    expect(classifyFilename("ra/bin/ra")).toBe("internal-id"); // legacy launcher
    expect(classifyFilename("ra/src/scarab.ts")).toBe("internal-id"); // code module id
  });

  test("brand labels classify brand-label", () => {
    expect(classifyLine("README.md", "RA — Relic Agent, describe the program.")).toBe("brand-label");
    expect(classifyLine("ra/src/server/web.ts", "<title>RA Board</title>")).toBe("brand-label");
    expect(classifyLine("ra/src/tui/theme.ts", "// Pharaonic identity, hieroglyph accents")).toBe("brand-label");
    expect(classifyFilename("docs/assets/ra-hero.svg")).toBe("brand-label");
  });

  test("historical rows classify historical and are never restyle targets", () => {
    expect(classifyLine("benchmarks/RESULTS.md", "RA tuned row: Anubis harness PASS")).toBe("historical");
    expect(classifyLine("benchmarks/tasks/x/fixture/ra/src/cli.ts", "RA_HOME=...")).toBe("historical");
    expect(classifyLine("CHANGELOG.md", "RA 1.0 shipped")).toBe("historical");
    expect(classifyFilename("docs/assets/ra-board-starter-2026-12-15.png")).toBe("historical");
    // In the real scan, the benchmarks surface is historical-only.
    const bench = report.bySurface["benchmarks-historical"];
    expect(bench.historical).toBeGreaterThan(0);
    expect(bench["brand-label"]).toBe(0);
    expect(bench["internal-id"]).toBe(0);
    expect(bench.gated).toBe(0);
  });

  test("gated items classify gated", () => {
    expect(classifyLine("anubis/package.json", '"name": "anubis",')).toBe("gated");
    expect(classifyLine("anubis/package.json", '"ra": "./bin/ra"')).toBe("gated");
    expect(classifyLine("README.md", "[![verify](https://github.com/zarigata/RA/actions)]")).toBe("gated");
  });

  test("hostile inputs do not crash the classifier", () => {
    expect(classifyLine("README.md", "")).toBe("brand-label");
    expect(classifyLine("README.md", "RA ".repeat(100_000))).toBe("brand-label");
    expect(classifyLine("", "\0\0 RA_HOME")).toBe("internal-id");
    expect(classifyFilename("")).toBeNull();
    expect(classifyFilename("src/parser.ts")).toBeNull();
  });
});

describe("no mass-replace, no visible-label change this slice", () => {
  test("scanner writes only the inventory doc", () => {
    const src = readFileSync(join(root, "scripts", "brand-inventory.ts"), "utf8");
    expect(src.match(/writeFileSync\(/g)).toHaveLength(1); // one call site; import is not a call
    expect(src).toContain('"FEVERBUG-BRAND-INVENTORY.md"');
    expect(src).not.toMatch(/\.replace(All)?\(/);
  });

  test("current visible labels are untouched (restyle is P12.5)", () => {
    const readme = readFileSync(join(root, "README.md"), "utf8");
    expect(readme).toContain("Relic Agent");
    const help = readFileSync(join(root, "ra", "src", "cli-help.ts"), "utf8");
    expect(help).toContain("RA");
    expect(help).not.toContain("FEVERBUG");
  });

  test("inventory artifacts and ROADMAP are excluded from the scan", () => {
    expect(EXCLUDED_PATHS.has("docs/FEVERBUG-BRAND-INVENTORY.md")).toBe(true);
    expect(EXCLUDED_PATHS.has("ROADMAP.md")).toBe(true);
    for (const c of CATEGORIES) {
      for (const f of report.topFiles[c]) expect(EXCLUDED_PATHS.has(f.path)).toBe(false);
    }
  });
});

describe("checked-in inventory doc", () => {
  test("doc matches a fresh scan exactly (regen: bun scripts/brand-inventory.ts --write)", () => {
    expect(doc).toBe(renderMarkdown(report));
  });

  test("doc lists internal compat, gated items, and formerly-RA rule", () => {
    for (const needle of [
      "RA_*",
      "~/.ra",
      "RA.md",
      "formerly RA",
      "Repo rename",
      "Package publish",
      "Legacy removal",
      "historical benchmark rows are evidence",
      "no** search-replace",
    ]) {
      expect(doc).toContain(needle);
    }
  });
});

describe("symlink determinism (2026-12-25 defect)", () => {
  test("scan never follows symlinks: broken or repaired fixture links scan identically", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-brand-symlink-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: dir });
      writeFileSync(join(dir, "real.txt"), "RA real file\n");
      symlinkSync("missing.txt", join(dir, "broken.link"));
      symlinkSync("real.txt", join(dir, "good.link"));
      execFileSync("git", ["add", "-A"], { cwd: dir });
      const r = scanRepo(dir);
      // Only real.txt is scanned; both links skipped whether their
      // target exists or not (pre-fix count flipped with target state).
      expect(r.filesScanned).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
