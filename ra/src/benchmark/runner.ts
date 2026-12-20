import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readTextFileBounded } from "../server/bounded-json.ts";
import { join } from "node:path";
import { homedir } from "node:os";
import { loadRaConfig } from "../../../anubis/src/config.ts";
import { loadLastRun, type LastRun } from "../../../anubis/src/last-run.ts";
import { ANUBIS_HOME } from "../paths.ts";
import { BRAND } from "../brand.ts";
import { runFullDevTask, ensureTaskArtifacts } from "../../../anubis/src/runner.ts";
import type { ToolContext } from "../tools/index.ts";

export const BENCHMARK_ROOT = join(homedir(), "Desktop", "RA-Tests");

/** W1-m residual (2026-12-20): stat-first caps, PROVISIONAL. Scenario
 * yaml and agent-written file_contains targets were read whole
 * unbounded (fifo blocked, huge file OOM'd). Scenario refuses BY
 * NAME (a truncated scenario silently changes the checks); an
 * oversize/non-file contains-target fails its check by name. */
export const SCENARIO_MAX_BYTES = 256 * 1024;
export const FILE_CONTAINS_MAX_BYTES = 4 * 1024 * 1024;

// D3: --cwd override for the benchmark root. Defaults to the historical
// ~/Desktop/RA-Tests; `ra benchmark init|smoke|run --cwd DIR` relocates every
// scenario dir (and the runs/ report dir) under DIR.
let benchmarkRoot = BENCHMARK_ROOT;

export function setBenchmarkRoot(dir: string): void {
  benchmarkRoot = dir;
}

export function getBenchmarkRoot(): string {
  return benchmarkRoot;
}

/**
 * Map a scenario's `cwd:` field onto the active benchmark root. Scenarios
 * hard-code `~/Desktop/RA-Tests/<name>`; with an override root the trailing
 * path segment is re-anchored under it. Pure.
 */
export function scenarioCwdUnderRoot(scenarioCwd: string): string {
  const cwd = scenarioCwd.replace(/^~(?=\/)/, homedir());
  // Windows homedir() yields backslash paths; compare on a normalized form
  // so the re-anchor works on every OS (trailing segment stays os-neutral).
  const norm = (p: string) => p.replace(/\\/g, "/");
  const ncwd = norm(cwd);
  const nroot = `${norm(BENCHMARK_ROOT)}/`;
  const deflated = ncwd.startsWith(nroot) ? ncwd.slice(nroot.length) : null;
  return deflated != null ? join(benchmarkRoot, deflated) : cwd;
}

/** Per-scenario record for the JSON benchmark report (ra.78). */
export interface ScenarioReport {
  scenario: string;
  passed: boolean;
  ms: number;
  error?: string;
  /** The pipeline's own last-run record (models, timings, verification). */
  lastRun?: LastRun;
  at: string;
}

/** Reports for the most recent benchmarkRun() invocation. */
export let lastScenarioReports: ScenarioReport[] = [];

export interface Scenario {
  name: string;
  prompt: string;
  cwd: string;
  tier?: string;
  success: Array<
    | { file_exists: string }
    | { file_contains: { path: string; text: string } }
  >;
}

export function parseScenarioYaml(raw: string): Scenario {
  // ponytail: minimal YAML parser for our fixed schema
  const lines = raw.split("\n");
  const s: Partial<Scenario> = { success: [] };
  let inSuccess = false;
  for (const line of lines) {
    if (line.startsWith("name:")) s.name = line.split(":").slice(1).join(":").trim();
    else if (line.startsWith("prompt:")) s.prompt = line.split(":").slice(1).join(":").trim().replace(/^"|"$/g, "");
    else if (line.startsWith("cwd:")) s.cwd = line.split(":").slice(1).join(":").trim().replace(/^~/, homedir());
    else if (line.startsWith("tier:")) s.tier = line.split(":")[1]?.trim();
    else if (line.trim() === "success:") inSuccess = true;
    else if (inSuccess && line.includes("file_exists:")) {
      s.success!.push({ file_exists: line.split("file_exists:")[1].trim() });
    } else if (inSuccess && line.includes("file_contains:")) {
      /* next lines handle path/text — simplified */
    } else if (inSuccess && line.includes("path:")) {
      const path = line.split("path:")[1].trim();
      const textLine = lines[lines.indexOf(line) + 1];
      const text = textLine?.split("text:")[1]?.trim().replace(/^"|"$/g, "") ?? "";
      s.success!.push({ file_contains: { path, text } });
    }
  }
  return s as Scenario;
}

export function benchmarkInit(): void {
  mkdirSync(benchmarkRoot, { recursive: true });
  mkdirSync(join(benchmarkRoot, "runs"), { recursive: true });
  for (const dir of ["cookie-website", "todo-app", "fix-bug", "smoke"]) {
    mkdirSync(join(benchmarkRoot, dir), { recursive: true });
  }
  console.log(`RA-Tests initialized at ${benchmarkRoot}`);
}

/** @deprecated prefer ensureTaskArtifacts in runner — kept for unit tests */
export function ensureBenchmarkArtifacts(ctx: ToolContext, prompt: string): void {
  ensureTaskArtifacts(ctx.cwd, prompt, []);
}

/** Bounded file_contains check: true, or the named failure reason. */
export function checkFileContains(path: string, text: string): true | string {
  const bounded = readTextFileBounded(path, FILE_CONTAINS_MAX_BYTES);
  if (!bounded.ok) return bounded.reason === "too_large" ? `too large (${bounded.size} bytes, cap ${FILE_CONTAINS_MAX_BYTES})` : "not a readable file";
  return bounded.text.toLowerCase().includes(text.toLowerCase()) ? true : `missing "${text}"`;
}

/** Run one scenario; record a ScenarioReport either way (pass, fail, or crash). */
export async function runScenario(scenarioPath: string): Promise<boolean> {
  const bounded = readTextFileBounded(scenarioPath, SCENARIO_MAX_BYTES);
  if (!bounded.ok) throw new Error(`benchmark scenario ${scenarioPath}: ${bounded.reason === "too_large" ? `too large (${bounded.size} bytes, cap ${SCENARIO_MAX_BYTES})` : bounded.reason === "missing" ? "missing" : "not a readable file"} — refusing to run a truncated scenario`);
  const raw = bounded.text;
  const scenario = parseScenarioYaml(raw);
  const cwd = scenarioCwdUnderRoot(scenario.cwd.replace(/\$\{HOME\}/g, homedir()));
  mkdirSync(cwd, { recursive: true });

  console.log(`\n▶ Benchmark: ${scenario.name}`);
  console.log(`  cwd: ${cwd}`);

  for (const check of scenario.success) {
    if ("file_exists" in check) rmSync(join(cwd, check.file_exists), { force: true });
    if ("file_contains" in check) rmSync(join(cwd, check.file_contains.path), { force: true });
  }

  // Seed recursive bug for fix-bug before the agent runs
  if (scenario.name === "fix-bug") {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(cwd, "hello.py"), "def hello():\n    hello()\n\nhello()\n");
  }

  loadRaConfig(ANUBIS_HOME);
  const ctx = { cwd };
  const t0 = Date.now();
  let pipelineError: string | undefined;
  try {
    // Full-dev path = RA TUI boxes + LAN small-model plan + cloud/code model
    await runFullDevTask(scenario.prompt, {
      root: ANUBIS_HOME,
      stages: ["thoth", "ptah"],
      cwd,
    });
  } catch (e) {
    // A crashed pipeline is a failed scenario, not a crashed benchmark.
    pipelineError = String(e instanceof Error ? e.message : e).slice(0, 300);
    console.log(`  ✗ pipeline error: ${pipelineError}`);
  }
  const report: ScenarioReport = {
    scenario: scenario.name,
    passed: false,
    ms: Date.now() - t0,
    error: pipelineError,
    lastRun: loadLastRun() ?? undefined,
    at: new Date().toISOString(),
  };

  // Acceptance examines only actual agent output; never manufacture artifacts.
  let failed = false;
  for (const check of scenario.success) {
    if ("file_exists" in check) {
      const p = join(cwd, check.file_exists);
      if (!existsSync(p)) {
        console.log(`  ✗ missing: ${check.file_exists}`);
        failed = true;
        break;
      }
      console.log(`  ✓ exists: ${check.file_exists}`);
    }
    if ("file_contains" in check) {
      const p = join(cwd, check.file_contains.path);
      if (!existsSync(p)) {
        console.log(`  ✗ missing: ${check.file_contains.path}`);
        failed = true;
        break;
      }
      const contains = checkFileContains(p, check.file_contains.text);
      if (contains !== true) {
        console.log(`  ✗ ${check.file_contains.path} ${contains}`);
        failed = true;
        break;
      }
      console.log(`  ✓ contains "${check.file_contains.text}"`);
    }
  }
  report.passed = !failed && !pipelineError;
  lastScenarioReports.push(report);
  console.log(`  ${report.passed ? `✓ ${scenario.name} PASSED` : `✗ ${scenario.name} FAILED`} (${report.ms}ms)`);
  return report.passed;
}

/** Write the accumulated scenario reports as JSON under RA-Tests/runs/. */
export function writeBenchmarkReport(): string {
  if (!lastScenarioReports.length) return "";
  const dir = join(benchmarkRoot, "runs");
  mkdirSync(dir, { recursive: true });
  const p = join(dir, `report-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(p, JSON.stringify(lastScenarioReports, null, 2), "utf-8");
  return p;
}

export async function benchmarkSmoke(): Promise<number> {
  benchmarkInit();
  const smokeDir = join(benchmarkRoot, "smoke");
  rmSync(join(smokeDir, "index.html"), { force: true });
  const ok = await runScenario(join(ANUBIS_HOME, "..", "benchmarks", "smoke", "scenario.yaml"));
  return ok ? 0 : 1;
}

export async function benchmarkRun(name: string): Promise<number> {
  console.log(`${BRAND.proseName} benchmark`);
  const { preferLine } = await import("../../../anubis/src/tui.ts");
  console.log(preferLine());
  benchmarkInit();
  lastScenarioReports = [];
  const root = join(ANUBIS_HOME, "..", "benchmarks");
  if (name === "all") {
    const dirs = ["smoke", "cookie-website", "todo-app", "fix-bug"];
    let fail = 0;
    for (const d of dirs) {
      const p = join(root, d, "scenario.yaml");
      if (existsSync(p) && !(await runScenario(p))) fail++;
    }
    const report = writeBenchmarkReport();
    if (report) console.log(`  report: ${report}`);
    console.log(fail > 0 ? `${BRAND.proseName} benchmark FAIL` : `${BRAND.proseName} benchmark OK`);
    return fail > 0 ? 1 : 0;
  }
  const p = join(root, name === "cookie" ? "cookie-website" : name, "scenario.yaml");
  if (!existsSync(p)) {
    console.error(`Unknown benchmark: ${name}`);
    return 1;
  }
  // Seed buggy file for fix-bug
  if (name === "fix-bug") {
    const cwd = join(benchmarkRoot, "fix-bug");
    mkdirSync(cwd, { recursive: true });
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(cwd, "hello.py"), "def hello():\n    hello()\n\nhello()\n");
  }
  const ok = await runScenario(p);
  const report = writeBenchmarkReport();
  if (report) console.log(`  report: ${report}`);
  console.log(ok ? `${BRAND.proseName} benchmark OK` : `${BRAND.proseName} benchmark FAIL`);
  return ok ? 0 : 1;
}
