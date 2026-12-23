// `ra pack init` (P4.7 remainder): scaffold a pack + RA.md project
// brief from a detected layout. Detectors inspect the tree (Godot,
// Go, TypeScript, Luau/Rojo, Python) and derive tools, suites, and
// the inventory spec from what actually exists — package.json
// scripts/deps decide test/typecheck/lint commands, never assumed.
// Refuses to overwrite an existing pack file or RA.md.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { readDirEntriesBounded } from "../server/bounded-dir.ts";
import { readJsonFileBounded } from "../server/bounded-json.ts";
import { basename, join, resolve } from "node:path";
import { defaultPacksDir, expandHome, validatePack, type ProjectPack } from "./pack.ts";

/** PROVISIONAL cap for project package.json detection reads (W1-m). */
export const PACK_PACKAGE_JSON_MAX_BYTES = 4 * 1024 * 1024;
/** PROVISIONAL per-dir scan cap for layout detection walks (W1-m). */
export const PACK_INIT_DIR_SCAN_MAX = 4096;
/** PROVISIONAL entry bounds (W1-m, 2026-12-23): junk roots silently
 *  resolved to cwd (initPack scaffolded into the caller's tree),
 *  shell-metachar layout dirs interpolated into bash -lc pack
 *  commands, renderRaMd echoed hostile fields unbounded (10MB).
 *  Named refusal / deny-to-default / render caps; normal identical. */
export const PACK_INIT_PATH_MAX_CHARS = 4096;
export const PACK_INIT_NAME_MAX_CHARS = 64;
const LAYOUT_DIR_RE = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$|^\.$/;
function layoutDir(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length > PACK_INIT_PATH_MAX_CHARS || !LAYOUT_DIR_RE.test(value) || value.split("/").includes("..")) {
    throw new Error(`pack init: layout dir ${label} '${String(value).slice(0, 128)}' is not a plain relative path — refusing to interpolate it into pack commands`);
  }
  return value;
}
const strList = (v: unknown, cap: number): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, cap) : [];
const RA_MD_ID_MAX = 512;
const RA_MD_TEXT_MAX = 2_048;
const RA_MD_ROWS_MAX = 100;
function boundRaMd(text: unknown, label: string, cap: number): string {
  const str = typeof text === "string" ? text : text == null ? "" : String(text);
  return str.length <= cap ? str : `${str.slice(0, cap)}… [${label} truncated in render: ${str.length} chars exceeds the ${cap}-char cap]`;
}

export interface DetectedLayout {
  languages: string[];
  godot?: { gameDir: string; testsDir: string | null };
  go?: { moduleDir: string };
  ts?: { runner: "bun" | "npm" | "pnpm" | "yarn"; hasTypeScript: boolean; hasEslint: boolean; testScript: string | null; typecheckScript: string | null; testGlobs: string[] };
  luau?: { rojoProject: string | null; testsDir: string | null };
  python?: { testDir: string };
  notes: string[];
}

function has(root: string, rel: string): boolean {
  return existsSync(join(root, rel));
}

function findFile(root: string, name: string, maxDepth = 2, state?: { truncated: boolean }): string | null {
  const walk = (dir: string, depth: number): string | null => {
    let entries;
    try {
      const r = readDirEntriesBounded(dir, PACK_INIT_DIR_SCAN_MAX);
      entries = r.entries;
      if (r.truncated && state) state.truncated = true;
    } catch {
      return null;
    }
    for (const e of entries) {
      if (e.isFile() && e.name === name) return join(dir, e.name).slice(root.length + 1);
    }
    if (depth >= maxDepth) return null;
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules") {
        const hit = walk(join(dir, e.name), depth + 1);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(root, 0);
}

function countFiles(root: string, pred: (name: string) => boolean, maxDepth = 3, state?: { truncated: boolean }): number {
  let n = 0;
  const walk = (dir: string, depth: number) => {
    let entries;
    try {
      const r = readDirEntriesBounded(dir, PACK_INIT_DIR_SCAN_MAX);
      entries = r.entries;
      if (r.truncated && state) state.truncated = true;
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isFile() && pred(e.name)) n++;
      else if (e.isDirectory() && depth < maxDepth && !e.name.startsWith(".") && e.name !== "node_modules") walk(join(dir, e.name), depth + 1);
    }
  };
  walk(root, 0);
  return n;
}

/** Inspect a project tree and report the layout RA can pack. Read-only. */
export function detectLayout(root: string): DetectedLayout {
  if (typeof root !== "string" || !root.trim() || root.length > PACK_INIT_PATH_MAX_CHARS) {
    throw new Error("pack init: layout root must be a non-empty string path (junk roots never scan cwd)");
  }
  const abs = resolve(expandHome(root));
  const layout: DetectedLayout = { languages: [], notes: [] };
  const scanState = { truncated: false };

  const godotProject = findFile(abs, "project.godot", 2, scanState);
  if (godotProject) {
    const gameDir = godotProject.includes("/") ? godotProject.slice(0, godotProject.lastIndexOf("/")) : ".";
    const testsDir = has(abs, join(gameDir, "tests")) ? join(gameDir, "tests") : null;
    layout.godot = { gameDir, testsDir };
    layout.languages.push("gdscript");
    if (!testsDir) layout.notes.push("Godot project has no tests/ dir — scoped suite omitted until suites exist.");
  }

  const goMod = findFile(abs, "go.mod", 2, scanState);
  if (goMod) {
    layout.go = { moduleDir: goMod.includes("/") ? goMod.slice(0, goMod.lastIndexOf("/")) : "." };
    layout.languages.push("go");
  }

  if (has(abs, "package.json")) {
    let pkg: Record<string, unknown> = {};
    const bounded = readJsonFileBounded(join(abs, "package.json"), PACK_PACKAGE_JSON_MAX_BYTES);
    if (bounded.ok && bounded.value && typeof bounded.value === "object" && !Array.isArray(bounded.value)) {
      pkg = bounded.value as Record<string, unknown>;
    } else {
      layout.notes.push(bounded.ok || bounded.reason === "invalid"
        ? "package.json is not valid JSON — TS detection used file presence only."
        : `package.json ${bounded.reason}${bounded.size !== undefined ? ` (${bounded.size} bytes, cap ${PACK_PACKAGE_JSON_MAX_BYTES})` : ""} — TS detection used file presence only.`);
    }
    const deps = { ...((pkg.dependencies as Record<string, unknown>) ?? {}), ...((pkg.devDependencies as Record<string, unknown>) ?? {}) };
    const scripts = (pkg.scripts as Record<string, string>) ?? {};
    const runner = has(abs, "bun.lockb") || has(abs, "bun.lock") ? "bun" : has(abs, "pnpm-lock.yaml") ? "pnpm" : has(abs, "yarn.lock") ? "yarn" : "npm";
    const hasEslint = "eslint" in deps || [".eslintrc.json", ".eslintrc.js", "eslint.config.js", "eslint.config.mjs", "eslint.config.ts"].some((f) => has(abs, f));
    const testGlobs = countFiles(abs, (n) => n.endsWith(".test.ts"), 3, scanState) > 0 ? ["**/*.test.ts"] : countFiles(abs, (n) => n.endsWith(".test.js"), 3, scanState) > 0 ? ["**/*.test.js"] : ["**/*.test.ts"];
    layout.ts = {
      runner,
      hasTypeScript: "typescript" in deps || has(abs, "tsconfig.json"),
      hasEslint,
      testScript: typeof scripts.test === "string" ? scripts.test : null,
      typecheckScript: typeof scripts.typecheck === "string" ? scripts.typecheck : null,
      testGlobs,
    };
    layout.languages.push(layout.ts.hasTypeScript ? "typescript" : "javascript");
  }

  const luauFiles = countFiles(abs, (n) => n.endsWith(".luau"), 3, scanState);
  if (luauFiles > 0 || has(abs, "default.project.json")) {
    layout.luau = {
      rojoProject: has(abs, "default.project.json") ? "default.project.json" : null,
      testsDir: has(abs, "tests") ? "tests" : null,
    };
    layout.languages.push("luau");
    if (!layout.luau.rojoProject) layout.notes.push("Luau files present but no default.project.json — Rojo validation tool omitted.");
  }

  const pyTests = countFiles(abs, (n) => /^test_.*\.py$/.test(n), 3, scanState);
  if (pyTests > 0 || has(abs, "pyproject.toml")) {
    layout.python = { testDir: has(abs, "tests") ? "tests" : "." };
    layout.languages.push("python");
  }

  if (scanState.truncated) layout.notes.push(`directory scan truncated at ${PACK_INIT_DIR_SCAN_MAX} entries/dir — layout detection may be partial.`);
  if (!layout.languages.length) layout.notes.push("No recognised layout detected — pack carries git tools only; add suites by hand.");
  return layout;
}

const GIT_TOOLS = [
  { name: "git-head", command: ["git", "rev-parse", "HEAD"], class: "read" as const, description: "Current HEAD sha (read-only; no index refresh)" },
  {
    name: "git-log",
    command: ["git", "log", "--oneline", "-{count}"],
    class: "read" as const,
    description: "Recent commit subjects",
    args: { count: { pattern: "[0-9]{1,3}", description: "How many commits" } },
  },
];

/** Build a valid pack object from a detected layout (not yet written). */
export function buildPackFromLayout(name: string, root: string, layout: DetectedLayout): ProjectPack {
  const rawLayout: any = layout && typeof layout === "object" ? layout : {};
  layout = {
    ...rawLayout,
    languages: strList(rawLayout.languages, 64),
    notes: strList(rawLayout.notes, 512),
    godot: rawLayout.godot && typeof rawLayout.godot === "object"
      ? { gameDir: layoutDir(rawLayout.godot.gameDir, "godot.gameDir"), testsDir: rawLayout.godot.testsDir == null ? null : layoutDir(rawLayout.godot.testsDir, "godot.testsDir") }
      : undefined,
    go: rawLayout.go && typeof rawLayout.go === "object" ? { moduleDir: layoutDir(rawLayout.go.moduleDir, "go.moduleDir") } : undefined,
    ts: rawLayout.ts && typeof rawLayout.ts === "object" ? {
      runner: ["bun", "npm", "pnpm", "yarn"].includes(rawLayout.ts.runner) ? rawLayout.ts.runner : "npm",
      hasTypeScript: rawLayout.ts.hasTypeScript === true,
      hasEslint: rawLayout.ts.hasEslint === true,
      testScript: typeof rawLayout.ts.testScript === "string" ? rawLayout.ts.testScript : null,
      typecheckScript: typeof rawLayout.ts.typecheckScript === "string" ? rawLayout.ts.typecheckScript : null,
      testGlobs: strList(rawLayout.ts.testGlobs, 16).length ? strList(rawLayout.ts.testGlobs, 16) : ["**/*.test.ts"],
    } : undefined,
    luau: rawLayout.luau && typeof rawLayout.luau === "object"
      ? { rojoProject: rawLayout.luau.rojoProject == null ? null : layoutDir(rawLayout.luau.rojoProject, "luau.rojoProject"), testsDir: rawLayout.luau.testsDir == null ? null : layoutDir(rawLayout.luau.testsDir, "luau.testsDir") }
      : undefined,
    python: rawLayout.python && typeof rawLayout.python === "object" ? { testDir: layoutDir(rawLayout.python.testDir, "python.testDir") } : undefined,
  };
  const tools: ProjectPack["tools"] = [...GIT_TOOLS];
  const scoped: ProjectPack["suites"]["scoped"] = [];
  const items: NonNullable<ProjectPack["inventory"]>["items"] = [];
  const batteryParts: string[] = [];

  if (layout.godot) {
    const { gameDir, testsDir } = layout.godot;
    tools.push({
      name: "count-gd-scripts",
      command: ["bash", "-lc", `find ${gameDir} -name '*.gd' | wc -l`],
      class: "read",
      description: "GDScript files in the Godot project",
      outputCapLines: 5,
    });
    items.push({ id: "gd-scripts", label: "GDScript files", group: "client", kind: "tool", tool: "count-gd-scripts", countLabel: "gdscript files" });
    if (testsDir) {
      tools.push(
        { name: "suite-list", command: ["find", testsDir, "-maxdepth", "1", "-name", "test_*.gd"], class: "read", description: "GDScript suite files", outputCapLines: 200 },
        { name: "suite-count", command: ["bash", "-lc", `find ${testsDir} -maxdepth 1 -name 'test_*.gd' | wc -l`], class: "read", description: "GDScript suite file count", outputCapLines: 5 },
        {
          name: "count-check-sites",
          command: ["bash", "-lc", `grep -r 'check(' ${testsDir} --include='test_*.gd' | grep -v 'func check(' | grep -v 'func _check(' | wc -l`],
          class: "read",
          description: "check() assertion call sites (definitions excluded)",
          outputCapLines: 5,
        },
      );
      scoped.push({
        name: "godot-suite",
        command: ["~/workspace/tools/godot/Godot_v4.7.2-stable_linux.x86_64", "--headless", "--path", gameDir, "-s", "res://tests/{suite}"],
        class: "write",
        description: "One headless GDScript suite; verdict is its TESTS: line",
        args: { suite: { pattern: "test_[a-z0-9_]+\\.gd", description: "Suite file under tests/" } },
        pattern: `${testsDir}/test_*.gd`,
        timeoutMs: 600_000,
        outputCapLines: 60,
      });
      batteryParts.push(`for s in ${testsDir}/test_*.gd; do timeout 600 ~/workspace/tools/godot/Godot_v4.7.2-stable_linux.x86_64 --headless --path ${gameDir} -s "res://tests/$(basename $s)" 2>&1 | grep -E '^TESTS:' | tail -1; done`);
      items.push(
        { id: "gd-suites", label: "GDScript suites", group: "suites", kind: "glob", pattern: `${testsDir}/test_*.gd`, countLabel: "suites" },
        { id: "suite-count", label: "Suite count", group: "suites", kind: "tool", tool: "suite-count", countLabel: "suite files" },
        { id: "check-sites", label: "check() sites", group: "suites", kind: "tool", tool: "count-check-sites", countLabel: "check() call sites" },
      );
    }
  }

  if (layout.go) {
    const dir = layout.go.moduleDir;
    tools.push({
      name: "count-go-tests",
      command: ["bash", "-lc", `grep -r '^func Test' ${dir} --include='*_test.go' | wc -l`],
      class: "read",
      description: "Total Go test functions",
      outputCapLines: 5,
    });
    scoped.push({
      name: "go-test",
      command: ["go", "test", "./..."],
      class: "write",
      description: "Go unit tests for the module",
      cwd: dir === "." ? undefined : dir,
      pattern: `${dir === "." ? "" : dir + "/"}**/*_test.go`,
      timeoutMs: 600_000,
    });
    batteryParts.push(dir === "." ? "go test ./..." : `(cd ${dir} && go test ./...)`);
    items.push(
      { id: "go-files", label: "Go test files", group: "go", kind: "glob", pattern: `${dir === "." ? "" : dir + "/"}**/*_test.go`, countLabel: "test files" },
      { id: "go-tests", label: "Go test functions", group: "go", kind: "tool", tool: "count-go-tests", countLabel: "func Test" },
    );
  }

  if (layout.ts) {
    const ts = layout.ts;
    const run = ts.runner === "bun" ? ["bun", "test"] : ts.runner === "npm" ? ["npm", "test", "--"] : [ts.runner, "test"];
    tools.push({
      name: "ts-files",
      command: ["bash", "-lc", "find . -name '*.ts' -not -path './node_modules/*' | wc -l"],
      class: "read",
      description: "TypeScript files (node_modules excluded)",
      outputCapLines: 5,
    });
    if (ts.hasEslint) {
      tools.push({ name: "eslint", command: [ts.runner === "bun" ? "bunx" : "npx", "eslint", "."], class: "write", description: "ESLint over the tree (config detected at init)", timeoutMs: 600_000 });
    }
    scoped.push({
      name: "ts-test",
      command: [...run, "{file}"],
      class: "write",
      description: "One scoped test file",
      args: { file: { pattern: "[A-Za-z0-9_./-]+\\.test\\.(ts|js)", description: "Test file" } },
      pattern: ts.testGlobs[0],
      timeoutMs: 600_000,
    });
    if (ts.hasTypeScript) {
      scoped.push({
        name: "typecheck",
        command: ts.typecheckScript ? [ts.runner, "run", "typecheck"] : [ts.runner === "bun" ? "bunx" : "npx", "tsc", "--noEmit"],
        class: "write",
        description: "Scoped typecheck (tsc --noEmit)",
        timeoutMs: 600_000,
      });
      batteryParts.push(ts.typecheckScript ? `${ts.runner} run typecheck` : `${ts.runner === "bun" ? "bunx" : "npx"} tsc --noEmit`);
    }
    batteryParts.push(ts.testScript ? `${ts.runner === "npm" ? "npm test" : `${ts.runner} test`}` : run.join(" "));
    items.push(
      { id: "ts-files", label: "TypeScript files", group: "code", kind: "tool", tool: "ts-files", countLabel: "ts files" },
      { id: "test-files", label: "Test files", group: "tests", kind: "glob", pattern: ts.testGlobs[0]!, countLabel: "test files" },
      { id: "pkg-read", label: "package.json", group: "config", kind: "read", file: "package.json", maxLines: 80 },
    );
  }

  if (layout.luau) {
    tools.push(
      { name: "luau-files", command: ["bash", "-lc", "find src tests -name '*.luau' 2>/dev/null | wc -l"], class: "read", description: "Luau source + test files", outputCapLines: 5 },
      {
        name: "count-check-sites",
        command: ["bash", "-lc", "grep -r 'check(\\|eq(' tests --include='*.luau' 2>/dev/null | grep -v 'local function' | wc -l"],
        class: "read",
        description: "check()/eq() assertion call sites in tests/ (helper definitions excluded)",
        outputCapLines: 5,
      },
    );
    items.push({ id: "luau-files", label: "Luau files", group: "code", kind: "tool", tool: "luau-files", countLabel: "luau files" });
    if (layout.luau.rojoProject) {
      tools.push({
        name: "rojo-validate",
        command: ["python3", "-c", "import json,os,sys; d=json.load(open('default.project.json')); paths=[]; walk=lambda n: [paths.append(n['$path'])] if isinstance(n,dict) and '$path' in n else [walk(v) for v in n.values()] if isinstance(n,dict) else None; walk(d.get('tree',{})); missing=[p for p in paths if not os.path.exists(p)]; print('rojo project: valid JSON, %d tree paths, %d missing' % (len(paths), len(missing))); sys.exit(1 if missing else 0)"],
        class: "read",
        description: "Validate default.project.json parses and every $path in the Rojo tree exists",
        outputCapLines: 10,
      });
      items.push(
        { id: "rojo-validate", label: "Rojo project valid", group: "config", kind: "tool", tool: "rojo-validate" },
        { id: "project-read", label: "Rojo project file", group: "config", kind: "read", file: "default.project.json", maxLines: 60 },
      );
    }
    if (layout.luau.testsDir) {
      scoped.push({
        name: "luau-tests",
        command: ["~/workspace/tools/luau/luau", "tests/run_tests.luau"],
        class: "write",
        description: "Headless Luau tests (adjust the entry file if the tree names it differently)",
        pattern: "tests/*.luau",
        timeoutMs: 300_000,
      });
      batteryParts.push("~/workspace/tools/luau/luau tests/run_tests.luau");
      items.push(
        { id: "test-files", label: "Luau test files", group: "tests", kind: "glob", pattern: "tests/*.luau", countLabel: "test files" },
        { id: "check-sites", label: "Assertion sites", group: "tests", kind: "tool", tool: "count-check-sites", countLabel: "check()/eq() call sites" },
      );
    }
  }

  if (layout.python) {
    tools.push({
      name: "count-py-tests",
      command: ["bash", "-lc", `grep -r 'def test_' ${layout.python.testDir} --include='test_*.py' 2>/dev/null | wc -l`],
      class: "read",
      description: "Python test functions",
      outputCapLines: 5,
    });
    scoped.push({
      name: "py-test",
      command: ["python3", "-m", "pytest", "{file}", "-q"],
      class: "write",
      description: "One scoped pytest file",
      args: { file: { pattern: "[A-Za-z0-9_./-]+test_[a-z0-9_]+\\.py", description: "Test file" } },
      pattern: `${layout.python.testDir === "." ? "" : layout.python.testDir + "/"}**/test_*.py`,
      timeoutMs: 600_000,
    });
    batteryParts.push("python3 -m pytest -q");
    items.push(
      { id: "py-suites", label: "Python suites", group: "python", kind: "glob", pattern: `${layout.python.testDir === "." ? "" : layout.python.testDir + "/"}**/test_*.py`, countLabel: "suites" },
      { id: "py-tests", label: "Python test functions", group: "python", kind: "tool", tool: "count-py-tests", countLabel: "def test_" },
    );
  }

  items.push(
    { id: "git-head", label: "Tree HEAD", group: "tree", kind: "tool", tool: "git-head" },
    { id: "git-log", label: "Recent commits", group: "tree", kind: "tool", tool: "git-log", args: { count: "5" } },
  );
  if (!scoped.length) {
    scoped.push({ name: "smoke", command: ["git", "status", "--porcelain"], class: "write", description: "Placeholder scoped check — replace with the project's real scoped suite" });
  }
  const batteryCmd = batteryParts.length ? batteryParts.join(" && ") : "git status --porcelain";

  const raw = {
    name,
    version: 1,
    description: `Scaffolded by ra pack init from detected layout (${layout.languages.join(", ") || "unrecognised"}). Edit freely — packs are data.`,
    root,
    languages: layout.languages.length ? layout.languages : ["unknown"],
    lead: {
      roleTiers: { builder: ["code-specialized", "mid-cloud"], critic: ["mid-cloud", "frontier-cloud"], docs: ["local-large", "mid-cloud"], planner: ["mid-cloud", "frontier-cloud"], scout: ["local-large", "mid-cloud"], verify: ["mid-cloud"] },
      projectBudgetTokens: 2_000_000,
      llmConcurrency: 3,
      toolConcurrency: 8,
      maxSubagents: 64,
    },
    tools,
    suites: {
      scoped,
      battery: { name: "battery", command: ["bash", "-lc", batteryCmd], class: "write", description: "Full battery from detected suites (quiet-box gate before firing)", timeoutMs: 3_600_000, outputCapLines: 120 },
    },
    inventory: { items },
    claims: {
      recordDir: "~/workspace/goals/ra-relic-agent-evolution-programme/hidden_files/claims",
      scopeRule: "Claim the tree before editing; disjoint scopes parallel, overlapping serialise; verify no other crew's run landed under you before committing; push per verified batch.",
    },
    conventions: { scopedWhileIterating: true, fullBatteryBeforeClose: true, notes: layout.notes },
  };
  const { pack, errors } = validatePack(raw);
  if (!pack) throw new Error(`pack init generated an invalid pack: ${errors.join("; ")}`);
  return pack;
}

/** RA.md project brief for the Legion lead (scaffolded, then human-owned). */
export function renderRaMd(pack: ProjectPack, layout: DetectedLayout): string {
  const p: any = pack && typeof pack === "object" ? pack : {};
  const lay: any = layout && typeof layout === "object" ? layout : {};
  const cmd = (c: unknown): string => boundRaMd(Array.isArray(c) ? c.filter((x) => typeof x === "string").join(" ") : "", "command", RA_MD_TEXT_MAX);
  const scopedRows = (Array.isArray(p.suites?.scoped) ? p.suites.scoped : []).slice(0, RA_MD_ROWS_MAX)
    .map((s: any) => `- \`${boundRaMd(s?.name, "suite", RA_MD_ID_MAX)}\`: \`${cmd(s?.command)}\`${s?.description ? ` — ${boundRaMd(s.description, "description", RA_MD_TEXT_MAX)}` : ""}`);
  const scoped = scopedRows.join("\n");
  const tools = (Array.isArray(p.tools) ? p.tools : []).slice(0, RA_MD_ROWS_MAX)
    .map((t: any) => `- \`${boundRaMd(t?.name, "tool", RA_MD_ID_MAX)}\` (${boundRaMd(t?.class, "class", RA_MD_ID_MAX)})${t?.description ? ` — ${boundRaMd(t.description, "description", RA_MD_TEXT_MAX)}` : ""}`).join("\n");
  const noteList = strList(p.conventions?.notes, 50);
  const notes = noteList.length ? noteList.map((n) => `- ${boundRaMd(n, "note", RA_MD_ID_MAX)}`).join("\n") : "- (none yet — add project-specific laws here)";
  pack = {
    ...p,
    name: boundRaMd(p.name, "name", RA_MD_ID_MAX),
    description: boundRaMd(p.description, "description", RA_MD_TEXT_MAX),
    root: boundRaMd(p.root, "root", RA_MD_ID_MAX),
    languages: strList(p.languages, 64),
    suites: { scoped: [], battery: { command: [] } },
    claims: {
      recordDir: boundRaMd(p.claims?.recordDir, "recordDir", RA_MD_ID_MAX),
      scopeRule: boundRaMd(p.claims?.scopeRule, "scopeRule", RA_MD_TEXT_MAX),
    },
  };
  layout = { ...lay, languages: strList(lay.languages, 64), notes: [] };
  return `# ${pack.name} — RA project brief

Generated by \`ra pack init\` from the detected layout (${layout.languages.join(", ") || "unrecognised"}).
This file is the Legion lead's brief for this project: edit it as the
project's laws become clear. If the tree also carries an AGENTS.md,
that file stays the human/crew brief — keep the two consistent.

## What this is

${pack.description}

- Root: \`${pack.root}\`
- Languages: ${pack.languages.join(", ")}

## Test commands

Scoped suites (run while iterating):

${scoped}

Full battery (before any close-out; needs a quiet box):

- \`${cmd(p.suites?.battery?.command)}\`

## Tool workers

${tools}

Read-class tools are pure inspection; write-class tools may produce
artifacts. Test execution is always write-class. Read-only proof
runs refuse write-class tools by name.

## Claim + coordination rules

- Claim record dir: \`${pack.claims.recordDir}\` (outside the tree)
- ${pack.claims.scopeRule}
- Small commits by explicit path; tests green before every commit.
- Visual proof on every report: screenshots at real use distance,
  graded harshly — a weak read is not a pass.

## Project notes

${notes}
`;
}

export interface PackInitResult {
  packPath: string;
  raMdPath: string;
  pack: ProjectPack;
  layout: DetectedLayout;
}

/**
 * Scaffold packs/<name>.json + <dir>/RA.md. Refuses to overwrite
 * either file — a scaffold never clobbers human edits.
 */
export function initPack(opts: { dir: string; name?: string; packsDir?: string }): PackInitResult {
  if (!opts || typeof opts !== "object" || typeof opts.dir !== "string" || !opts.dir.trim() || opts.dir.length > PACK_INIT_PATH_MAX_CHARS) {
    throw new Error("pack init: dir must be a non-empty string path (junk dirs never scaffold into cwd)");
  }
  if (opts.name !== undefined && (typeof opts.name !== "string" || opts.name.length > PACK_INIT_NAME_MAX_CHARS)) {
    throw new Error(`pack init: name must be a string of at most ${PACK_INIT_NAME_MAX_CHARS} chars (pass --name)`);
  }
  if (opts.packsDir !== undefined && (typeof opts.packsDir !== "string" || !opts.packsDir.trim() || opts.packsDir.length > PACK_INIT_PATH_MAX_CHARS)) {
    throw new Error("pack init: packsDir must be a non-empty string path");
  }
  const dir = resolve(expandHome(opts.dir));
  if (!existsSync(dir)) throw new Error(`pack init: directory ${dir.slice(0, 512)} does not exist`);
  const name = (opts.name ?? basename(dir)).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(`pack init: name '${name}' must match ^[a-z0-9][a-z0-9-]*$ (pass --name)`);
  const packsDir = opts.packsDir ?? defaultPacksDir();
  const packPath = join(packsDir, `${name}.json`);
  const raMdPath = join(dir, "RA.md");
  if (existsSync(packPath)) throw new Error(`pack init: ${packPath} already exists — refusing to overwrite (edit it, or pass --name)`);
  if (existsSync(raMdPath)) throw new Error(`pack init: ${raMdPath} already exists — refusing to overwrite the project brief`);
  const layout = detectLayout(dir);
  const rootLabel = dir.startsWith(expandHome("~")) ? `~${dir.slice(expandHome("~").length)}` : dir;
  const pack = buildPackFromLayout(name, rootLabel, layout);
  mkdirSync(packsDir, { recursive: true });
  writeFileSync(packPath, JSON.stringify(pack, null, 2) + "\n");
  writeFileSync(raMdPath, renderRaMd(pack, layout));
  return { packPath, raMdPath, pack, layout };
}
