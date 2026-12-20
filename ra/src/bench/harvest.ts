// Own-work bench harvest (P6.4 video lessons).
//
// The video's own-work testing: revert a real commit, hand the
// harness fresh copies, run ×3, read the logs. `ra bench harvest`
// turns a repo's own history into bench tasks: pick small
// single-concern commits that touch tests, fixture = parent tree,
// solution = commit tree, verify = the commit's own test files
// (pristine copies from solution/) must pass. Controls re-run both
// ways; a task whose tests already pass on the parent (test-only
// or refactor commit) is dropped with the reason recorded.
//
// Harvest reads git history only — it never writes to the source
// repo. Output lands in benchmarks/tasks/ownwork/ with provenance.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readDirEntriesBounded } from "../server/bounded-dir.ts";
import { join } from "node:path";
import { readTextFileBounded } from "../server/bounded-json.ts";
import { BENCH_TASK_MD_MAX_BYTES, runControl, type BenchTask } from "./tasks.ts";

export interface HarvestCandidate {
  commit: string;
  parent: string;
  subject: string;
  files: string[];
  testFiles: string[];
  diffLines: number;
}

export interface HarvestResult {
  kept: Array<{ id: string; commit: string; subject: string }>;
  dropped: Array<{ commit: string; subject: string; reason: string }>;
  considered: number;
}

/** Paths excluded from fixture/solution copies (heavy or volatile). */
const EXCLUDE_PREFIXES = ["docs/assets/", "benchmarks/runs/", "benchmarks/tasks/", "benchmarks/meta-watch/", "node_modules/", ".git/"];
const TEST_FILE_RE = /\.(test|spec)\.(ts|tsx|js|jsx|py)$|(^|\/)test_[^/]+\.py$/;

/** W1-m residual (2026-12-20): harvest bounds, PROVISIONAL.
 * scan/n were unclamped (NaN/Infinity reached git -n / the keep
 * loop), the extract prune walk had no entry/depth cap, and the
 * generated task.md was read back whole unbounded. Git subprocess
 * buffers were already capped (64/256 MiB). */
export const HARVEST_MAX_SCAN = 5_000;
export const HARVEST_MAX_N = 50;
export const HARVEST_PRUNE_MAX_SCANNED = 100_000;
export const HARVEST_PRUNE_MAX_DEPTH = 64;

function clampCount(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(0, Math.floor(value)));
}

function git(repo: string, args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
}

/** Small single-concern commits with tests, newest first. */
export function harvestCandidates(repo: string, scan = 200): HarvestCandidate[] {
  const boundedScan = clampCount(scan, 200, HARVEST_MAX_SCAN);
  if (boundedScan === 0) return [];
  const log = git(repo, ["log", "--no-merges", `--format=%H%x00%s%x00%P`, "-n", String(boundedScan)]);
  const out: HarvestCandidate[] = [];
  for (const line of log.split("\n").filter(Boolean)) {
    const [commit, subject, parents] = line.split("\x00");
    const parent = (parents ?? "").split(" ")[0];
    if (!commit || !parent) continue;
    const files = git(repo, ["diff-tree", "--no-commit-id", "--name-only", "-r", commit]).split("\n").filter(Boolean);
    if (files.length < 1 || files.length > 10) continue;
    const testFiles = files.filter((f) => TEST_FILE_RE.test(f));
    if (!testFiles.length) continue;
    if (files.some((f) => EXCLUDE_PREFIXES.some((p) => f.startsWith(p)))) continue;
    const stat = git(repo, ["diff", "--shortstat", `${parent}..${commit}`]);
    const diffLines = Number(stat.match(/(\d+) insertion/)?.[1] ?? 0) + Number(stat.match(/(\d+) deletion/)?.[1] ?? 0);
    if (diffLines > 800) continue;
    out.push({ commit, parent, subject: subject ?? "", files, testFiles, diffLines });
  }
  return out;
}

function extractTree(repo: string, rev: string, dest: string, keepTestFiles: string[]): void {
  mkdirSync(dest, { recursive: true });
  const tar = execFileSync("git", ["-C", repo, "archive", rev], { timeout: 300_000, maxBuffer: 256 * 1024 * 1024 });
  execFileSync("tar", ["-x", "-C", dest], { input: tar, timeout: 300_000, maxBuffer: 16 * 1024 * 1024 });
  for (const p of EXCLUDE_PREFIXES) rmSync(join(dest, p), { recursive: true, force: true });
  // Verify runs only the harvested tests: other test files and
  // binary assets are dead weight in the worktree (and in the repo).
  const keep = new Set(keepTestFiles);
  let scanned = 0;
  const prune = (dir: string, rel: string, depth: number): void => {
    if (depth > HARVEST_PRUNE_MAX_DEPTH) throw new Error(`harvest prune depth exceeds ${HARVEST_PRUNE_MAX_DEPTH} at ${rel}`);
    // Streaming per-dir scan bounded by the remaining prune budget:
    // a truncated dir means the walk would exceed the scanned cap.
    const { entries, truncated } = readDirEntriesBounded(dir, HARVEST_PRUNE_MAX_SCANNED - scanned);
    if (truncated) throw new Error(`harvest prune exceeds ${HARVEST_PRUNE_MAX_SCANNED} scanned entries`);
    for (const entry of entries) {
      if (++scanned > HARVEST_PRUNE_MAX_SCANNED) throw new Error(`harvest prune exceeds ${HARVEST_PRUNE_MAX_SCANNED} scanned entries`);
      const r = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) prune(join(dir, entry.name), r, depth + 1);
      else if (/\.(png|jpe?g|gif|zip|ico|woff2?)$/i.test(entry.name)) rmSync(join(dir, entry.name), { force: true });
      else if (TEST_FILE_RE.test(r) && !keep.has(r)) rmSync(join(dir, entry.name), { force: true });
    }
  };
  prune(dest, "", 0);
}

function sanitiseSubject(subject: string): string {
  return subject
    .replace(/\b[0-9a-f]{7,40}\b/g, "<sha>")
    .replace(/https?:\/\/\S+/g, "<url>")
    .trim();
}

function verifySource(testFiles: string[]): string {
  return `// Generated by ra bench harvest — verify = the harvested commit's
// own test files (pristine copies from solution/) must pass here.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
const dir = process.argv[2];
const taskDir = import.meta.dir;
const checks = [];
function check(name, pass, detail = "") { checks.push({ name, pass: !!pass, detail: String(detail).slice(0, 400) }); }
const testFiles = ${JSON.stringify(testFiles)};
// Restore pristine tests (the agent may not edit the goalposts).
for (const f of testFiles) {
  const src = join(taskDir, "solution", f);
  const dst = join(dir, f);
  if (existsSync(src)) { mkdirSync(dirname(dst), { recursive: true }); copyFileSync(src, dst); }
}
const r = spawnSync("bun", ["test", ...testFiles], { cwd: dir, encoding: "utf-8", timeout: 240000, maxBuffer: 16 * 1024 * 1024 });
const out = (r.stdout ?? "") + (r.stderr ?? "");
const passCount = Number(out.match(/(\\d+) pass/)?.[1] ?? 0);
const failCount = Number(out.match(/(\\d+) fail/)?.[1] ?? 0);
check("harvested tests pass", r.status === 0 && failCount === 0 && passCount > 0, (r.error ? "spawn error: " + r.error.message + "; " : "") + out.slice(-400));
console.log(JSON.stringify({ pass: checks.every((c) => c.pass), checks }));
process.exit(checks.every((c) => c.pass) ? 0 : 1);
`;
}

/**
 * Harvest up to `n` tasks from `repo` into `<tasksRoot>/ownwork/`.
 * Each candidate is control-proven before it is kept; failures are
 * dropped with reasons (the harvest report is the audit trail).
 */
export async function harvestTasks(
  repo: string,
  opts: { n?: number; tasksRoot: string; scan?: number },
): Promise<HarvestResult> {
  const n = clampCount(opts.n, 3, HARVEST_MAX_N);
  const candidates = harvestCandidates(repo, opts.scan ?? 200);
  const kept: HarvestResult["kept"] = [];
  const dropped: HarvestResult["dropped"] = [];
  const ownworkDir = join(opts.tasksRoot, "ownwork");
  mkdirSync(ownworkDir, { recursive: true });
  for (const c of candidates) {
    if (kept.length >= n) break;
    const id = `ow-${c.commit.slice(0, 8)}`;
    const dir = join(ownworkDir, id);
    if (existsSync(dir)) {
      dropped.push({ commit: c.commit, subject: c.subject, reason: "already harvested" });
      continue;
    }
    try {
      extractTree(repo, c.parent, join(dir, "fixture"), c.testFiles);
      extractTree(repo, c.commit, join(dir, "solution"), c.testFiles);
      const nonTest = c.files.filter((f) => !TEST_FILE_RE.test(f));
      const meta = {
        id,
        suite: "ownwork",
        title: sanitiseSubject(c.subject).slice(0, 90),
        difficulty: c.diffLines > 400 ? "hard" : c.diffLines > 150 ? "medium" : "easy",
        timeoutMs: 300_000,
        expectedFiles: nonTest.length ? nonTest : c.files,
        provenance: { repo, commit: c.commit, parent: c.parent, harvestedAt: new Date().toISOString() },
      };
      writeFileSync(join(dir, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
      writeFileSync(
        join(dir, "task.md"),
        `# Own-work task (harvested from ${repo.split("/").pop()} history)\n\n${sanitiseSubject(c.subject)}\n\nA previous change to this codebase implemented the work above and added tests pinning it. Those tests currently fail against this tree. Re-implement the change so the tests pass.\n\nFiles the original change touched (tests excluded):\n${nonTest.map((f) => `- ${f}`).join("\n") || "- (test-only change)"}\n\nRules: do not edit test files — the verifier restores pristine copies. Run the relevant tests to confirm before finishing.\n`,
      );
      writeFileSync(join(dir, "verify.ts"), verifySource(c.testFiles));
      const boundedMd = readTextFileBounded(join(dir, "task.md"), BENCH_TASK_MD_MAX_BYTES);
      if (!boundedMd.ok) throw new Error(`generated task.md ${boundedMd.reason} (cap ${BENCH_TASK_MD_MAX_BYTES})`);
      const task: BenchTask = { meta: meta as BenchTask["meta"], dir, instruction: boundedMd.text };
      const control = await runControl(task);
      if (!control.ok) {
        rmSync(dir, { recursive: true, force: true });
        dropped.push({ commit: c.commit, subject: c.subject, reason: `control failed: ${control.detail}` });
        continue;
      }
      kept.push({ id, commit: c.commit, subject: c.subject });
    } catch (e) {
      rmSync(dir, { recursive: true, force: true });
      dropped.push({ commit: c.commit, subject: c.subject, reason: `harvest error: ${String(e).slice(0, 200)}` });
    }
  }
  return { kept, dropped, considered: candidates.length };
}
