// Benchmark task sets (P4.10): Terminal-Bench-style terminal tasks and
// SWE-bench-Pro-style multi-file coding tasks under benchmarks/tasks/.
//
// Layout per task:
//   benchmarks/tasks/<suite>/<id>/meta.json   id, suite, difficulty, timeout, expected files
//   benchmarks/tasks/<suite>/<id>/task.md     the instruction the agent sees
//   benchmarks/tasks/<suite>/<id>/fixture/    starting state (copied to a temp worktree)
//   benchmarks/tasks/<suite>/<id>/solution/   reference solved state (never shown to the agent)
//   benchmarks/tasks/<suite>/<id>/verify.ts   deterministic verifier: `bun verify.ts <dir>`
//                                              prints one JSON line, exit 0 = pass, 1 = fail
//
// Every verify script is proven both ways before a task ships: it passes on
// solution/ and fails on the untouched fixture/ (the negative control).
// runControls() executes both directions; the bench runner records the
// outcome in every summary so a broken task can never silently score.

import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { readDirEntriesOrRefuse } from "../server/bounded-dir.ts";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { RA_ROOT } from "../paths.ts";
import { readProcOutputCapped, resolveProcTimeoutMs } from "../proc-output.ts";
import { readTextFileBounded } from "../server/bounded-json.ts";

export type BenchSuite = "tb" | "pro" | "ownwork";
export const BENCH_SUITES: BenchSuite[] = ["tb", "pro"];

export interface BenchTaskMeta {
  id: string;
  suite: BenchSuite;
  title: string;
  difficulty: "easy" | "medium" | "hard";
  timeoutMs: number;
  expectedFiles: string[];
  /** Mergeability scope extensions (ROADMAP 2026-12-10): extra glob
   * patterns a mergeable patch may touch/delete beyond expectedFiles
   * (e.g. rename tasks delete their sources). New test files are
   * always in scope; existing tests never are. */
  mergeability?: { allowTouch?: string[]; allowDelete?: string[] };
  /** P6.4 harvest provenance (ownwork tasks). */
  provenance?: { repo: string; commit: string; parent: string; harvestedAt: string };
}

export interface BenchTask {
  meta: BenchTaskMeta;
  /** Absolute path of the task directory. */
  dir: string;
  /** The instruction text (task.md). */
  instruction: string;
}

export class BenchTaskError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BenchTaskError";
  }
}

/**
 * Default root for the task sets: anchored at the RA repo root
 * (module location via paths.ts), never process.cwd() — `ra bench`
 * must work from any directory. The parameter is an explicit repo
 * root override (tests, --cwd), not the shell's cwd.
 */
export function defaultTasksRoot(root = RA_ROOT): string {
  return join(root, "benchmarks", "tasks");
}

/** W1-m residual (2026-12-20): stat-first caps, PROVISIONAL. Task
 * meta/instruction were read whole unbounded (fifo blocked suite
 * load, huge file OOM'd); oversize/non-file refuse BY NAME. */
export const BENCH_TASK_META_MAX_BYTES = 256 * 1024;
export const BENCH_TASK_MD_MAX_BYTES = 1024 * 1024;

function loadTask(dir: string, suite: BenchSuite): BenchTask {
  const metaPath = join(dir, "meta.json");
  if (!existsSync(metaPath)) throw new BenchTaskError(`bench task ${dir}: meta.json missing`);
  const boundedMeta = readTextFileBounded(metaPath, BENCH_TASK_META_MAX_BYTES);
  if (!boundedMeta.ok) {
    throw new BenchTaskError(`bench task ${dir}: meta.json ${boundedMeta.reason === "too_large" ? `too large (${boundedMeta.size} bytes, cap ${BENCH_TASK_META_MAX_BYTES})` : "is not a readable file"}`);
  }
  let meta: BenchTaskMeta;
  try {
    meta = JSON.parse(boundedMeta.text) as BenchTaskMeta;
  } catch (e) {
    throw new BenchTaskError(`bench task ${dir}: meta.json is not valid JSON (${String(e)})`);
  }
  const problems: string[] = [];
  if (!meta.id) problems.push("meta.id missing");
  if (meta.suite !== suite) problems.push(`meta.suite '${meta.suite}' != directory suite '${suite}'`);
  if (!meta.title) problems.push("meta.title missing");
  if (!["easy", "medium", "hard"].includes(meta.difficulty)) problems.push(`meta.difficulty '${meta.difficulty}' invalid`);
  if (!(meta.timeoutMs > 0)) problems.push("meta.timeoutMs must be positive");
  if (!Array.isArray(meta.expectedFiles) || !meta.expectedFiles.length) problems.push("meta.expectedFiles must be a non-empty list");
  if (meta.mergeability !== undefined) {
    const m = meta.mergeability as Record<string, unknown>;
    if (!m || typeof m !== "object" || Array.isArray(m)) problems.push("meta.mergeability must be an object");
    else {
      for (const key of Object.keys(m)) {
        if (key !== "allowTouch" && key !== "allowDelete") problems.push(`meta.mergeability.${key} unknown`);
      }
      for (const key of ["allowTouch", "allowDelete"] as const) {
        const v = m[key];
        if (v === undefined) continue;
        if (!Array.isArray(v) || v.some((p) => typeof p !== "string" || !p || p.startsWith("/") || p.split("/").includes(".."))) {
          problems.push(`meta.mergeability.${key} must be relative glob patterns without ..`);
        }
      }
    }
  }
  for (const part of ["task.md", "verify.ts", "fixture", "solution"]) {
    if (!existsSync(join(dir, part))) problems.push(`${part} missing`);
  }
  if (problems.length) throw new BenchTaskError(`bench task ${dir}: ${problems.join("; ")}`);
  const boundedMd = readTextFileBounded(join(dir, "task.md"), BENCH_TASK_MD_MAX_BYTES);
  if (!boundedMd.ok) {
    throw new BenchTaskError(`bench task ${dir}: task.md ${boundedMd.reason === "too_large" ? `too large (${boundedMd.size} bytes, cap ${BENCH_TASK_MD_MAX_BYTES})` : "is not a readable file"}`);
  }
  return { meta, dir, instruction: boundedMd.text };
}

/** Suite-dir scan cap PROVISIONAL: refuse, never load a subset of tasks. */
export const SUITE_MAX_ENTRIES = 4096;

/** Load one suite's tasks, sorted by id. Throws BenchTaskError on any malformed task. */
export function loadSuite(suite: BenchSuite, tasksRoot = defaultTasksRoot()): BenchTask[] {
  const suiteDir = join(tasksRoot, suite);
  if (!existsSync(suiteDir)) throw new BenchTaskError(`bench suite '${suite}' not found at ${suiteDir}`);
  const ids = readDirEntriesOrRefuse(suiteDir, SUITE_MAX_ENTRIES,
    () => new BenchTaskError(`bench suite '${suite}' exceeds ${SUITE_MAX_ENTRIES} entries — refused`))
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  if (!ids.length) throw new BenchTaskError(`bench suite '${suite}' has no tasks`);
  return ids.map((id) => loadTask(join(suiteDir, id), suite));
}

export function loadAllSuites(tasksRoot = defaultTasksRoot()): Record<BenchSuite, BenchTask[]> {
  // ownwork is harvest-populated: absent until `ra bench harvest` runs.
  const ownwork = existsSync(join(tasksRoot, "ownwork")) ? loadSuite("ownwork", tasksRoot) : [];
  return { tb: loadSuite("tb", tasksRoot), pro: loadSuite("pro", tasksRoot), ownwork };
}

// ------------------------------------------------------------------ verify

export interface VerifyCheck {
  name: string;
  pass: boolean;
  detail: string;
}

export interface VerifyResult {
  pass: boolean;
  checks: VerifyCheck[];
  /** Verifier exit code (0 pass, 1 fail, other = verifier error). */
  exitCode: number;
  /** Set when the verifier itself could not run/parse — a task defect, not an agent failure. */
  error?: string;
}

/** Run a task's verify.ts against a worktree directory. */
export async function runVerify(task: BenchTask, worktree: string): Promise<VerifyResult> {
  // P10.2: an omitted/invalid timeout is a task defect named here —
  // never an unbounded verifier and never a NaN timer that kills it
  // instantly. A missing verifier likewise can never pass.
  if (!(typeof task.meta.timeoutMs === "number" && Number.isFinite(task.meta.timeoutMs) && task.meta.timeoutMs > 0)) {
    return { pass: false, checks: [], exitCode: 2, error: `verifier timeout omitted/invalid (meta.timeoutMs=${String(task.meta.timeoutMs)}) — task defect, row unjudged` };
  }
  if (!existsSync(join(task.dir, "verify.ts"))) {
    return { pass: false, checks: [], exitCode: 2, error: "verifier missing (verify.ts absent) — row unjudged, never a pass" };
  }
  const proc = Bun.spawn(["bun", join(task.dir, "verify.ts"), resolve(worktree)], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => proc.kill(), resolveProcTimeoutMs(Math.max(30_000, task.meta.timeoutMs)));
  try {
    const [outR, errR] = await Promise.all([readProcOutputCapped(proc.stdout), readProcOutputCapped(proc.stderr)]);
    const out = outR.text;
    const err = errR.text;
    const exitCode = await proc.exited;
    // A spewing verifier's retained head+tail is not its verdict —
    // truncated output is unjudged, never parsed into a pass.
    if (outR.truncated) {
      return { pass: false, checks: [], exitCode, error: `verifier output truncated (${outR.totalBytes} bytes) — row unjudged, never a pass` };
    }
    const line = out.trim().split("\n").filter(Boolean).pop() ?? "";
    try {
      const parsed = JSON.parse(line) as { pass: boolean; checks: VerifyCheck[] };
      if (typeof parsed.pass !== "boolean" || !Array.isArray(parsed.checks)) throw new Error("bad shape");
      // P10.2 fake-pass guard: only the independent verifier's own
      // checks can pass — a headline pass with zero checks, malformed
      // checks, or any failing check is not a pass, whatever the
      // exit code claims.
      const checksWellFormed = parsed.checks.every(
        (c) => c && typeof c.name === "string" && typeof c.pass === "boolean",
      );
      if (!checksWellFormed) throw new Error("malformed checks");
      const pass = parsed.pass && exitCode === 0 && parsed.checks.length > 0 && parsed.checks.every((c) => c.pass);
      return { pass, checks: parsed.checks, exitCode };
    } catch {
      return { pass: false, checks: [], exitCode, error: `verifier output unparseable: ${line.slice(0, 200)} ${err.slice(0, 200)}`.trim() };
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Recursive copy preserving symlink targets verbatim. cpSync rewrites
 * relative link targets to absolute source paths, which would silently
 * "repair" the symlink task's fixture — the copy must be faithful.
 */
/** W1-m residual (2026-12-20): tree-walk caps, PROVISIONAL.
 * copyTree/treeBytes recursed uncapped over fixture/solution trees
 * (harvested ownwork tasks are agent-written): entry count, depth,
 * and total bytes were unbounded, so a hostile tree could fill the
 * disk / blow the stack / stall the runner. Over-cap throws a named
 * BenchTaskError before copying further; normal task trees (a
 * handful of small files) are byte-identical. Symlinks are copied
 * verbatim, never followed, so a link cannot escape the walk. */
export const TREE_WALK_MAX_ENTRIES = 10_000;
export const TREE_WALK_MAX_DEPTH = 32;
export const TREE_WALK_MAX_TOTAL_BYTES = 64 * 1024 * 1024;

interface TreeBudget { entries: number; bytes: number }
function treeEnter(budget: TreeBudget, depth: number, what: string): void {
  if (depth > TREE_WALK_MAX_DEPTH) throw new BenchTaskError(`${what}: tree depth exceeds ${TREE_WALK_MAX_DEPTH} — refused`);
  if (++budget.entries > TREE_WALK_MAX_ENTRIES) throw new BenchTaskError(`${what}: tree entries exceed ${TREE_WALK_MAX_ENTRIES} — refused`);
}
function treeAddBytes(budget: TreeBudget, n: number, what: string): void {
  budget.bytes += n;
  if (budget.bytes > TREE_WALK_MAX_TOTAL_BYTES) throw new BenchTaskError(`${what}: tree bytes exceed ${TREE_WALK_MAX_TOTAL_BYTES} — refused`);
}

export function copyTree(src: string, dst: string, budget: TreeBudget = { entries: 0, bytes: 0 }, depth = 0): void {
  mkdirSync(dst, { recursive: true });
  for (const entry of readDirEntriesOrRefuse(src, TREE_WALK_MAX_ENTRIES - budget.entries,
    () => new BenchTaskError(`copyTree: tree entries exceed ${TREE_WALK_MAX_ENTRIES} — refused`))) {
    treeEnter(budget, depth, "copyTree");
    const s = join(src, entry.name);
    const d = join(dst, entry.name);
    if (entry.isSymbolicLink()) symlinkSync(readlinkSync(s), d);
    else if (entry.isDirectory()) copyTree(s, d, budget, depth + 1);
    else if (entry.isFile()) {
      const st = lstatSync(s);
      treeAddBytes(budget, st.size, "copyTree");
      copyFileSync(s, d);
      chmodSync(d, st.mode); // preserve exec bits (tb-fix-script)
    }
  }
}

/** Total regular-file bytes under a tree, same caps as copyTree. */
export function treeBytes(dir: string, budget: TreeBudget = { entries: 0, bytes: 0 }, depth = 0): number {
  let total = 0;
  for (const entry of readDirEntriesOrRefuse(dir, TREE_WALK_MAX_ENTRIES - budget.entries,
    () => new BenchTaskError(`treeBytes: tree entries exceed ${TREE_WALK_MAX_ENTRIES} — refused`))) {
    treeEnter(budget, depth, "treeBytes");
    const p = join(dir, entry.name);
    if (entry.isDirectory()) total += treeBytes(p, budget, depth + 1);
    else if (entry.isFile()) {
      const size = lstatSync(p).size;
      treeAddBytes(budget, size, "treeBytes");
      total += size;
    }
  }
  return total;
}

/** Copy a task's fixture/ (or solution/) into a fresh temp worktree. */
export function materialize(task: BenchTask, kind: "fixture" | "solution"): string {
  const worktree = mkdtempSync(join(tmpdir(), `ra-bench-${task.meta.id}-`));
  copyTree(join(task.dir, kind), worktree);
  return worktree;
}

export function cleanupWorktree(worktree: string): void {
  rmSync(worktree, { recursive: true, force: true });
}

// ---------------------------------------------------------------- controls

export interface ControlResult {
  taskId: string;
  suite: BenchSuite;
  /** verify(solution/) passed — the reference solution really solves it. */
  solutionPasses: boolean;
  /** verify(fixture/) failed — the untouched start really is unsolved. */
  fixtureFails: boolean;
  ok: boolean;
  detail: string;
}

/** Prove one task's verifier both ways on fresh copies. */
export async function runControl(task: BenchTask): Promise<ControlResult> {
  const solDir = materialize(task, "solution");
  const fixDir = materialize(task, "fixture");
  try {
    const sol = await runVerify(task, solDir);
    const fix = await runVerify(task, fixDir);
    const ok = sol.pass && !fix.pass && !sol.error && !fix.error;
    const detail = ok
      ? "solution passes, fixture fails"
      : `solution pass=${sol.pass}${sol.error ? ` (${sol.error})` : ""}; fixture pass=${fix.pass}${fix.error ? ` (${fix.error})` : ""}`;
    return { taskId: task.meta.id, suite: task.meta.suite, solutionPasses: sol.pass, fixtureFails: !fix.pass, ok, detail };
  } finally {
    cleanupWorktree(solDir);
    cleanupWorktree(fixDir);
  }
}

export async function runControls(tasks: BenchTask[]): Promise<ControlResult[]> {
  const out: ControlResult[] = [];
  for (const t of tasks) out.push(await runControl(t));
  return out;
}
