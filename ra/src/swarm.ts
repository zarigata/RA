// Coding teams work on isolated branches. Applying results is an explicit, atomic fast-forward.
import { runGitCommand } from "./sandbox.ts";
import { existsSync, mkdirSync, writeFileSync, renameSync, statSync, realpathSync } from "node:fs";
import { readDirNamesOrRefuse } from "./server/bounded-dir.ts";
import { readJsonFileBounded, readTextFileHead } from "./server/bounded-json.ts";
import { join, resolve, relative, isAbsolute, dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { settledPool, checkRun, runSignal } from "./execution.ts";
import { redact, REDACT_MAX_CHARS } from "../../anubis/src/redact.ts";
import { sanitizeToolCalls, toolCallsFromError, type CollectedToolCall } from "./run-events.ts";
import { BRAND } from "./brand.ts";
import { UsageError } from "./exit-codes.ts";

/** PROVISIONAL caps for swarm store/pointer reads (W1-m residual). */
export const SWARM_MANIFEST_MAX_BYTES = 8 * 1024 * 1024;
export const GIT_POINTER_HEAD_BYTES = 64 * 1024;
/** PROVISIONAL scan cap (W1-m residual): swarm stores hold a
 *  handful of runs. A truncated subset would present a partial
 *  swarm list as the whole store — refuse by name instead
 *  (Board readSwarms catches and drops the section whole). */
export const SWARM_DIR_SCAN_MAX = 4096;
export class SwarmDirTooLargeError extends Error {
  constructor(dir: string, cap: number) {
    super(`swarm store directory ${dir} has more than ${cap} entries — too many to scan completely for swarms; trim it or raise the cap deliberately`);
    this.name = "SwarmDirTooLargeError";
  }
}

export interface SwarmTask { id: string; prompt: string; model?: string; files?: string[] }
export interface SwarmResult {
  taskId: string;
  branch: string;
  ok: boolean;
  output: string;
  status: "queued" | "running" | "ready" | "failed" | "cancelled";
  worktree?: string;
  commit?: string;
  model?: string;
  files?: string[];
  error?: string;
  /** P11.2 residual: executed tool calls, sanitized before the
   *  manifest persists. Absent when none ran / not collected. */
  toolCalls?: CollectedToolCall[];
}
export interface SwarmManifest {
  id: string;
  repo: string;
  base: string;
  baseRef: string;
  created: number;
  status: "running" | "ready" | "partial" | "failed" | "cancelled" | "conflict" | "applied";
  concurrency: number;
  tasks: SwarmTask[];
  results: SwarmResult[];
  integrationWorktree?: string;
  integrationBranch?: string;
  conflicts?: string[];
  error?: string;
}
/** PROVISIONAL entry bounds (W1-m swarm run, 2026-12-23): path
 *  4096 / branch+model 512 / output 128Ki / error 8Ki mirror prior
 *  W1-m caps; owned-files 1024 entries and changed-files 4096 keep
 *  a manifest inside its 8MiB read cap. Junk refuses by name
 *  before any git/worktree side effect, or deny-to-default
 *  (progress); never raw-throws, never stores unbounded. */
export const SWARM_PATH_MAX_CHARS = 4_096;
export const SWARM_BRANCH_MAX_CHARS = 512;
export const SWARM_MODEL_MAX_CHARS = 512;
export const SWARM_OUTPUT_MAX_CHARS = 131_072;
export const SWARM_ERROR_MAX_CHARS = 8_192;
export const SWARM_OWNED_FILES_MAX = 1_024;
export const SWARM_CHANGED_FILES_MAX = 4_096;
const SWARM_THREW = Symbol("swarm-threw");
function swarmRec(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function swarmGet(o: Record<string, unknown>, key: string): unknown {
  try { return o[key]; } catch { return SWARM_THREW; }
}
function swarmCap(text: string, cap: number, label: string): string {
  if (text.length <= cap) return text;
  return `${text.slice(0, cap)}… [${label} truncated in swarm run: ${text.length} chars exceeds the ${cap}-char cap]`;
}
function swarmErrorText(reason: unknown): string {
  let text: string;
  try { text = String(reason); } catch { text = "unreadable error"; }
  return swarmCap(redact(text).text, SWARM_ERROR_MAX_CHARS, "error");
}
export interface SwarmOptions {
  repo: string;
  baseBranch?: string;
  worktreeRoot?: string;
  concurrency?: number;
  runAgent: (worktree: string, task: SwarmTask) => Promise<string | { output: string; model: string; toolCalls?: CollectedToolCall[] }>;
  onProgress?: (message: string) => void;
  /** Legacy programmatic hook; the CLI always uses transactional apply. */
  mergeBranch?: (branch: string) => boolean;
}
function git(args: string[], cwd: string): { ok: boolean; out: string } {
  return runGitCommand(args, cwd);
}
function mustGit(args: string[], cwd: string, raw = false): string {
  const result = git(args, cwd);
  if (!result.ok) throw new Error(`git ${args[0]} failed: ${result.out.trim()}`);
  return raw ? result.out : result.out.trim();
}
/**
 * Filesystem repository discovery (P9 performance): the Board reads
 * swarms on every state build, and two `git rev-parse` subprocesses
 * cost ~66 ms here even when no swarm exists. Walking up to `.git`
 * (dir, or file with `gitdir:` + `commondir` for linked worktrees and
 * submodules) answers the same question with stat calls. Anything
 * exotic — bare repo, malformed `.git`, GIT_DIR/GIT_WORK_TREE/
 * GIT_COMMON_DIR env overrides — returns null and the caller falls
 * back to the exact git subprocess path, so behaviour there is
 * unchanged. Paths are realpath'd to match git's canonical toplevel
 * (manifest.repo comparison in loadSwarm depends on it).
 */
function discoverRepository(cwd: string): { repo: string; commonDir: string } | null {
  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE || process.env.GIT_COMMON_DIR) return null;
  let dir = resolve(cwd);
  for (;;) {
    const dotGit = join(dir, ".git");
    let st: ReturnType<typeof statSync> | null = null;
    try { st = statSync(dotGit); } catch { /* keep walking */ }
    if (st?.isDirectory()) {
      if (!existsSync(join(dotGit, "HEAD"))) return null; // corrupt: git gives the exact error
      return { repo: canonical(dir), commonDir: canonical(dotGit) };
    }
    if (st?.isFile()) {
      let gitDir: string;
      try {
        const head = readTextFileHead(dotGit, GIT_POINTER_HEAD_BYTES);
        const m = head.ok ? head.text.match(/^gitdir:\s*(.+?)\s*$/m) : null;
        if (!m) return null;
        gitDir = resolve(dir, m[1]);
        if (!statSync(gitDir).isDirectory()) return null;
      } catch { return null; }
      let commonDir = gitDir;
      try {
        const chead = readTextFileHead(join(gitDir, "commondir"), GIT_POINTER_HEAD_BYTES);
        const common = chead.ok && !chead.truncated ? chead.text.trim() : "";
        if (common) commonDir = resolve(gitDir, common);
      } catch { /* no commondir: gitDir is the common dir (submodule) */ }
      return { repo: canonical(dir), commonDir: canonical(commonDir) };
    }
    // Bare repository (or a git dir itself): git --show-toplevel
    // refuses there even nested inside a work tree — do not walk past.
    if (existsSync(join(dir, "HEAD")) && existsSync(join(dir, "objects")) && existsSync(join(dir, "refs"))) return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
function canonical(p: string): string {
  try { return realpathSync(p); } catch { return resolve(p); }
}
function repository(cwd: string): string {
  return discoverRepository(cwd)?.repo ?? resolve(mustGit(["rev-parse", "--show-toplevel"], cwd));
}
function storeRoot(repo: string): string {
  const found = discoverRepository(repo);
  return join(found?.commonDir ?? resolve(repo, mustGit(["rev-parse", "--git-common-dir"], repo)), "ra-swarms");
}
function clean(repo: string): void {
  if (mustGit(["status", "--porcelain", "--untracked-files=all"], repo)) throw new Error(`Working tree is not clean. Commit or stash your changes before swarm work; ${BRAND.proseName} will not stash them for you.`);
}
function validId(id: unknown): boolean { return typeof id === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id); }
function manifestPath(repo: string, id: string): string {
  if (!validId(id)) throw new Error("Invalid swarm ID");
  return join(storeRoot(repo), id, "manifest.json");
}
const swarmSaveWarned = new Set<string>();
function save(manifest: SwarmManifest): void {
  const path = manifestPath(manifest.repo, manifest.id);
  mkdirSync(join(storeRoot(manifest.repo), manifest.id), { recursive: true });
  // Never write a manifest the loader/redactor would destroy
  // (2026-12-26): per-field caps still sum past the whole-JSON
  // redact budget (16 tasks x 100k prompt + 128k output + tool
  // calls + owned files), so redact() replaced the ENTIRE manifest
  // with "[truncated: N chars]" — swarm unrecoverable, listSwarms
  // silently empty; past 8MiB the bounded loader refused it too.
  // Shed PROVISIONAL, least-loss first, on a clone (in-memory run
  // state untouched): tool-call diagnostics, then output/prompt
  // text halved with named truncation markers, then file/conflict
  // list tails. Warn once per swarm by name; normal manifests
  // byte-identical.
  const budget = Math.min(REDACT_MAX_CHARS, SWARM_MANIFEST_MAX_BYTES) - 1;
  let body = JSON.stringify(manifest, null, 2);
  if (body.length > budget || Buffer.byteLength(body) > SWARM_MANIFEST_MAX_BYTES - 1) {
    const shed: string[] = [];
    const m = JSON.parse(body) as SwarmManifest;
    const fits = () => (body = JSON.stringify(m, null, 2)).length <= budget && Buffer.byteLength(body) <= SWARM_MANIFEST_MAX_BYTES - 1;
    let calls = 0;
    for (const r of m.results) if (r.toolCalls?.length) { calls += r.toolCalls.length; delete r.toolCalls; }
    if (calls) shed.push(`${calls} tool-call record(s)`);
    for (let cap = SWARM_OUTPUT_MAX_CHARS / 2; !fits() && cap >= 512; cap /= 2) {
      let n = 0;
      for (const r of m.results) if (r.output.length > cap) { r.output = swarmCap(r.output, cap, "output"); n++; }
      if (n) shed.push(`${n} output(s) capped at ${cap} chars`);
    }
    for (let cap = 50_000; !fits() && cap >= 512; cap = Math.floor(cap / 2)) {
      let n = 0;
      for (const t of m.tasks) if (t.prompt.length > cap) { t.prompt = swarmCap(t.prompt, cap, "prompt"); n++; }
      if (n) shed.push(`${n} prompt(s) capped at ${cap} chars`);
    }
    for (let keep = 512; !fits() && keep >= 0; keep = keep ? Math.floor(keep / 2) : -1) {
      let dropped = 0;
      for (const t of m.tasks) if (t.files && t.files.length > keep) { dropped += t.files.length - keep; t.files = t.files.slice(0, keep); }
      for (const r of m.results) if (r.files && r.files.length > keep) { dropped += r.files.length - keep; r.files = r.files.slice(0, keep); }
      if (m.conflicts && m.conflicts.length > keep) { dropped += m.conflicts.length - keep; m.conflicts = m.conflicts.slice(0, keep); }
      if (dropped) shed.push(`${dropped} file/conflict record(s)`);
    }
    if (!fits()) {
      // Last resort: cap every remaining string (paths/errors).
      const capStrings = (v: unknown): unknown =>
        typeof v === "string" ? swarmCap(v, 512, "field")
        : Array.isArray(v) ? v.map(capStrings)
        : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, capStrings(x)]))
        : v;
      Object.assign(m, capStrings(m));
      shed.push("remaining fields capped at 512 chars");
      fits();
    }
    if (!swarmSaveWarned.has(manifest.id)) {
      swarmSaveWarned.add(manifest.id);
      console.warn(`${BRAND.proseName} swarm ${manifest.id}: manifest would exceed the ${budget}-char save budget and be destroyed on write — shed ${shed.join(", ")} so it stays loadable; branches/commits unaffected.`);
    }
  }
  writeFileSync(path + ".tmp", redact(body).text + "\n", "utf-8");
  renameSync(path + ".tmp", path);
}
/** PROVISIONAL entry bounds (W1-m swarm load, 2026-12-23): junk
 *  cwd previously raw-threw TypeError/ENAMETOOLONG (huge path echoed
 *  whole) or, when empty, silently resolved to the process repo and
 *  read another project's swarms; a null manifest raw-threw, and a
 *  junk-field manifest (tasks non-array, results [null], created a
 *  string) was accepted — one such file then threw inside the
 *  Board's readSwarms map and dropped the whole swarm section, and
 *  NaN created broke list ordering. Manifest shape is validated
 *  whole on read (writer always emits it), so listSwarms skips junk
 *  per-manifest and loadSwarm refuses by name. A finite scanMax
 *  above the cap clamps to it (1e12 previously defeated the scan
 *  cap); NaN/negative/Infinity keep bounded-dir fail-closed. */
const SWARM_STATUSES = new Set(["running", "ready", "partial", "failed", "cancelled", "conflict", "applied"]);
function validManifestShape(m: unknown): m is SwarmManifest {
  if (!swarmRec(m)) return false;
  if (typeof m.base !== "string" || typeof m.baseRef !== "string") return false;
  if (typeof m.created !== "number" || !Number.isFinite(m.created)) return false;
  if (typeof m.status !== "string" || !SWARM_STATUSES.has(m.status)) return false;
  if (!Number.isInteger(m.concurrency) || (m.concurrency as number) < 1 || (m.concurrency as number) > 16) return false;
  if (!Array.isArray(m.tasks) || !m.tasks.length || m.tasks.length > 16) return false;
  for (const t of m.tasks) {
    if (!swarmRec(t) || !validId(t.id) || typeof t.prompt !== "string") return false;
    if (t.model !== undefined && typeof t.model !== "string") return false;
    if (t.files !== undefined && (!Array.isArray(t.files) || t.files.some(f => typeof f !== "string"))) return false;
  }
  if (!Array.isArray(m.results) || !m.results.length || m.results.length > 16) return false;
  for (const r of m.results) {
    if (!swarmRec(r) || typeof r.taskId !== "string" || !r.taskId || typeof r.branch !== "string"
      || typeof r.status !== "string" || typeof r.ok !== "boolean" || typeof r.output !== "string") return false;
    for (const k of ["worktree", "commit", "model", "error"] as const) {
      if (r[k] !== undefined && typeof r[k] !== "string") return false;
    }
    if (r.files !== undefined && (!Array.isArray(r.files) || r.files.some(f => typeof f !== "string"))) return false;
  }
  for (const k of ["integrationWorktree", "integrationBranch", "error"] as const) {
    if (m[k] !== undefined && typeof m[k] !== "string") return false;
  }
  if (m.conflicts !== undefined && (!Array.isArray(m.conflicts) || m.conflicts.some(c => typeof c !== "string"))) return false;
  return true;
}
function readManifest(repo: string, root: string, id: string): SwarmManifest {
  const path = join(root, id, "manifest.json");
  if (!existsSync(path)) throw new Error(`Swarm not found: ${id}`);
  const bounded = readJsonFileBounded(path, SWARM_MANIFEST_MAX_BYTES);
  if (!bounded.ok) throw new Error(`Invalid swarm manifest${bounded.reason === "too_large" ? `: ${bounded.size} bytes, over the ${SWARM_MANIFEST_MAX_BYTES}-byte read cap` : ` (${bounded.reason})`}`);
  const manifest = bounded.value as SwarmManifest;
  if (!validManifestShape(manifest) || manifest.id !== id || manifest.repo !== repo) throw new Error("Invalid swarm manifest");
  return manifest;
}
export function loadSwarm(cwd: string, id: string): SwarmManifest {
  const cwdArg = swarmPathArg(cwd, "loadSwarm cwd");
  if (!validId(id)) throw new Error("Invalid swarm ID");
  const repo = repository(cwdArg);
  return readManifest(repo, storeRoot(repo), id);
}
export function listSwarms(cwd: string, scanMax: number = SWARM_DIR_SCAN_MAX): SwarmManifest[] {
  const cwdArg = swarmPathArg(cwd, "listSwarms cwd");
  const cap = Number.isFinite(scanMax) ? Math.min(scanMax, SWARM_DIR_SCAN_MAX) : scanMax;
  const repo = repository(cwdArg), root = storeRoot(repo);
  if (!existsSync(root)) return [];
  return readDirNamesOrRefuse(root, cap, () => new SwarmDirTooLargeError(root, cap)).filter(validId).flatMap(id => {
    try { return [readManifest(repo, root, id)]; } catch { return []; }
  }).sort((a, b) => b.created - a.created);
}
export function validateTasks(value: unknown): SwarmTask[] {
  if (!Array.isArray(value) || !value.length || value.length > 16) throw new UsageError("Swarm needs an array of 1–16 tasks");
  const ids = new Set<string>();
  const tasks: SwarmTask[] = [];
  for (let i = 0; i < value.length; i++) {
    let task: unknown;
    try { task = value[i]; } catch { throw new UsageError("Swarm task entry is unreadable; run refused (fix: pass plain task objects)"); }
    if (!swarmRec(task)) throw new UsageError("Task IDs must be unique letters, numbers, underscores or hyphens (max 64)");
    const id = swarmGet(task, "id"), prompt = swarmGet(task, "prompt");
    const model = swarmGet(task, "model"), files = swarmGet(task, "files");
    if (id === SWARM_THREW || prompt === SWARM_THREW || model === SWARM_THREW || files === SWARM_THREW) {
      throw new UsageError("Swarm task entry is unreadable; run refused (fix: pass plain task objects)");
    }
    if (typeof id !== "string" || !validId(id) || ids.has(id)) throw new UsageError("Task IDs must be unique letters, numbers, underscores or hyphens (max 64)");
    if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 100_000) throw new UsageError(`Task ${id} needs a nonempty prompt (max 100000 characters)`);
    if (model !== undefined && (typeof model !== "string" || !model.trim() || model.length > SWARM_MODEL_MAX_CHARS)) throw new UsageError(`Invalid model for ${id}`);
    let owned: string[] | undefined;
    if (files !== undefined) {
      if (!Array.isArray(files) || !files.length || files.length > SWARM_OWNED_FILES_MAX) throw new UsageError(`Invalid file ownership for ${id}`);
      owned = [];
      for (let j = 0; j < files.length; j++) {
        let p: unknown;
        try { p = files[j]; } catch { throw new UsageError(`Invalid file ownership for ${id}`); }
        if (typeof p !== "string" || !p || p.length > SWARM_PATH_MAX_CHARS || isAbsolute(p) || p.split(/[\\/]/).some(x => x === ".." || x === ".git")) throw new UsageError(`Invalid file ownership for ${id}`);
        owned.push(p);
      }
    }
    ids.add(id);
    tasks.push({ id, prompt, model: model as string | undefined, files: owned });
  }
  return tasks;
}
/** PROVISIONAL entry bounds (W1-m swarm apply, 2026-12-23):
 *  create/remove/apply arguments are validated by name before any
 *  mkdir/git side effect — junk previously raw-threw, E2BIG'd, or
 *  created the root then failed; a tampered manifest could point
 *  integration at the user's own checkout and merge there before
 *  commit validation. Branch shape mirrors git check-ref-format
 *  essentials; caps mirror the swarm-run slice (path 4096/branch
 *  512). Valid inputs behave byte-identically. */
function swarmPathArg(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > SWARM_PATH_MAX_CHARS || /[\x00-\x1f\x7f]/.test(value)) {
    throw new UsageError(`${label} must be a path of at most ${SWARM_PATH_MAX_CHARS} characters; refused before any git work (fix: pass a plain directory path)`);
  }
  return value;
}
function swarmBranchArg(value: unknown, label: string): string {
  if (typeof value !== "string" || !value || value.length > SWARM_BRANCH_MAX_CHARS
    || value.startsWith("-") || value.startsWith("/") || value.startsWith(".")
    || value.endsWith("/") || value.endsWith(".") || value.endsWith(".lock")
    || value.includes("..") || value.includes("//") || value.includes("@{")
    || /[\s\x00-\x1f\x7f~^:?*[\\]/.test(value)
    || value === "@" || value.split("/").some(part => !part || part.startsWith(".") || part.endsWith(".lock"))) {
    throw new UsageError(`${label} must be a valid branch name of at most ${SWARM_BRANCH_MAX_CHARS} characters; refused before any git work (fix: pass a plain branch name)`);
  }
  return value;
}
export function createWorktree(repo: string, branch: string, root: string, base = "HEAD"): string {
  const repoArg = swarmPathArg(repo, "createWorktree repo");
  const branchArg = swarmBranchArg(branch, "createWorktree branch");
  const rootArg = swarmPathArg(root, "createWorktree root");
  if (typeof base !== "string" || !base.trim() || base.length > SWARM_BRANCH_MAX_CHARS || base.startsWith("-") || /[\s\x00-\x1f\x7f]/.test(base)) {
    throw new UsageError(`createWorktree base must be a commit-ish of at most ${SWARM_BRANCH_MAX_CHARS} characters; refused before any git work (fix: pass a plain ref or sha, or omit it)`);
  }
  const path = resolve(rootArg, branchArg);
  const rel = relative(resolve(rootArg), path);
  if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) throw new UsageError("Worktree path escapes root; refused before any git work");
  mkdirSync(rootArg, { recursive: true });
  mustGit(["worktree", "add", "-b", branchArg, path, base], repoArg);
  return path;
}
/** Explicit cleanup only; never called automatically on failed or conflicted work. */
export function removeWorktree(repo: string, branch: string, path: string): void {
  const repoArg = swarmPathArg(repo, "removeWorktree repo");
  const branchArg = swarmBranchArg(branch, "removeWorktree branch");
  const pathArg = swarmPathArg(path, "removeWorktree path");
  if (pathArg.startsWith("-")) throw new UsageError("removeWorktree path must be a directory path; refused before any git work");
  mustGit(["worktree", "remove", pathArg], repoArg);
  mustGit(["branch", "-d", branchArg], repoArg);
}

export async function startSwarm(options: SwarmOptions, input: unknown): Promise<SwarmManifest> {
  const tasks = validateTasks(input);
  if (!swarmRec(options)) throw new UsageError("Swarm needs an options object");
  const optRepo = swarmGet(options, "repo"), optBase = swarmGet(options, "baseBranch");
  const optRoot = swarmGet(options, "worktreeRoot"), optConcurrency = swarmGet(options, "concurrency");
  const optRunAgent = swarmGet(options, "runAgent"), optProgress = swarmGet(options, "onProgress");
  if ([optRepo, optBase, optRoot, optConcurrency, optRunAgent, optProgress].includes(SWARM_THREW)) {
    throw new UsageError("Swarm options are unreadable; run refused before any git work (fix: pass a plain options object)");
  }
  if (typeof optRepo !== "string" || !optRepo.trim() || optRepo.length > SWARM_PATH_MAX_CHARS) {
    throw new UsageError("Swarm needs a repo path (fix: pass options.repo as a directory path)");
  }
  if (optBase !== undefined && (typeof optBase !== "string" || !optBase.trim() || optBase.length > SWARM_BRANCH_MAX_CHARS || optBase.startsWith("-") || /[\s\x00-\x1f\x7f]/.test(optBase))) {
    throw new UsageError("Swarm baseBranch must be a branch name (fix: pass options.baseBranch as a plain branch name, or omit it)");
  }
  if (optRoot !== undefined && (typeof optRoot !== "string" || !optRoot.trim() || optRoot.length > SWARM_PATH_MAX_CHARS)) {
    throw new UsageError("Swarm worktreeRoot must be a directory path (fix: pass options.worktreeRoot as a path, or omit it)");
  }
  const concurrency = (optConcurrency ?? 4) as number;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new UsageError("concurrency must be an integer from 1 to 16");
  if (typeof optRunAgent !== "function") {
    throw new UsageError("Swarm needs a runAgent function; run refused before any git work (fix: pass options.runAgent)");
  }
  const runAgent = optRunAgent as SwarmOptions["runAgent"];
  // Progress is observability: junk/throwing callbacks never kill
  // or mask the run (mirrors team.ts W1-m handling).
  const progress = typeof optProgress === "function"
    ? (message: string) => { try { (optProgress as (m: string) => void)(message); } catch { /* observability only */ } }
    : (_message: string) => {};
  const repo = repository(optRepo);
  clean(repo);
  const base = mustGit(["rev-parse", "--verify", `${(optBase as string | undefined) ?? "HEAD"}^{commit}`], repo);
  const baseRef = mustGit(["symbolic-ref", "HEAD"], repo);
  if (base !== mustGit(["rev-parse", "HEAD"], repo)) throw new Error("Swarm base must match the checked-out commit");
  const id = `swarm-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  const manifest: SwarmManifest = {
    id, repo, base, baseRef, created: Date.now(), status: "running", concurrency, tasks,
    results: tasks.map(task => ({ taskId: task.id, branch: `codex/ra-${id}/${task.id}`, status: "queued", ok: false, output: "" })),
  };
  save(manifest);
  const root = (optRoot as string | undefined) ?? join(storeRoot(repo), id, "worktrees");
  const settled = await settledPool(tasks, concurrency, async (task, i) => {
    const result = manifest.results[i];
    try {
      checkRun();
      result.worktree = createWorktree(repo, result.branch, root, base);
      result.status = "running";
      save(manifest);
      progress(`${boundSwarmRender(task.id, "task id", SWARM_RENDER_ID_MAX_CHARS)}: started in ${boundSwarmRender(result.worktree, "worktree", SWARM_RENDER_ID_MAX_CHARS)}`);
      const answer: unknown = await runAgent(result.worktree, task);
      checkRun();
      if (typeof answer === "string") {
        result.output = swarmCap(answer, SWARM_OUTPUT_MAX_CHARS, "output");
      } else if (swarmRec(answer)) {
        const out = swarmGet(answer, "output"), model = swarmGet(answer, "model"), calls = swarmGet(answer, "toolCalls");
        if (out === SWARM_THREW || model === SWARM_THREW || calls === SWARM_THREW) throw new Error("Agent returned an unreadable result; task failed without a commit");
        if (typeof out !== "string") throw new Error("Agent returned an invalid result (output must be a string); task failed without a commit");
        result.output = swarmCap(out, SWARM_OUTPUT_MAX_CHARS, "output");
        result.model = typeof model === "string" ? swarmCap(model, SWARM_MODEL_MAX_CHARS, "model") : undefined;
        const answerCalls = sanitizeToolCalls(calls as CollectedToolCall[] | undefined);
        if (answerCalls.length) result.toolCalls = answerCalls;
      } else {
        throw new Error("Agent returned an invalid result (expected a string or {output, model}); task failed without a commit");
      }
      mustGit(["add", "--all"], result.worktree);
      const files = mustGit(["diff", "--cached", "--name-only", "-z"], result.worktree, true).split("\0").filter(Boolean);
      if (!files.length) throw new Error("Agent produced no changed files; no commit was created");
      if (files.length > SWARM_CHANGED_FILES_MAX) throw new Error(`Agent changed ${files.length} files, over the ${SWARM_CHANGED_FILES_MAX}-file swarm cap; no commit was created (worktree retained)`);
      if (task.files) {
        const outside = files.filter(file => !task.files!.some(owned => owned.endsWith("/") ? file.startsWith(owned) : file === owned));
        if (outside.length) throw new Error(`Task changed files outside its ownership: ${outside.join(", ")}`);
      }
      mustGit(["-c", "user.name=RA", "-c", "user.email=ra@localhost", "-c", "commit.gpgsign=false", "commit", "-m", `feat: add swarm task ${task.id}`.slice(0, 50)], result.worktree);
      result.commit = mustGit(["rev-parse", "HEAD"], result.worktree);
      result.files = files;
      result.status = "ready";
      result.ok = true;
      progress(`${boundSwarmRender(task.id, "task id", SWARM_RENDER_ID_MAX_CHARS)}: ready [${boundSwarmRender(result.model ?? "agent", "model", SWARM_RENDER_ID_MAX_CHARS)}] · ${files.length} files`);
    } catch (e) {
      result.status = runSignal()?.aborted ? "cancelled" : "failed";
      result.error = swarmErrorText(e);
      const salvaged = toolCallsFromError(e);
      if (salvaged && !result.toolCalls) result.toolCalls = salvaged;
      progress(`${boundSwarmRender(task.id, "task id", SWARM_RENDER_ID_MAX_CHARS)}: ${boundSwarmRender(result.status, "status", SWARM_RENDER_ID_MAX_CHARS)} · ${boundSwarmRender(result.error, "error", SWARM_RENDER_PROSE_MAX_CHARS)}`);
    }
    save(manifest);
    return result;
  });
  settled.forEach((result, i) => {
    if (result.status === "rejected") Object.assign(manifest.results[i], { status: runSignal()?.aborted ? "cancelled" : "failed", error: swarmErrorText(result.reason) });
  });
  const ready = manifest.results.filter(r => r.ok).length;
  manifest.status = runSignal()?.aborted ? "cancelled" : ready === tasks.length ? "ready" : ready ? "partial" : "failed";
  save(manifest);
  return manifest;
}

/** All merges occur in a retained integration worktree. The user's branch changes only on success. */
export function applySwarm(cwd: string, id: string): SwarmManifest {
  swarmPathArg(cwd, "applySwarm cwd");
  if (!validId(id)) throw new Error("Invalid swarm ID");
  const manifest = loadSwarm(cwd, id), repo = manifest.repo;
  if (manifest.status === "applied") return manifest;
  // Manifest shape is validated whole before any clean/merge/
  // worktree side effect: a tampered manifest previously created
  // the integration branch+worktree before commit validation, or
  // pointed integration at the user's checkout and merged there.
  if (!Array.isArray(manifest.results) || !manifest.results.length || manifest.results.length > 16
    || typeof manifest.base !== "string" || !/^[0-9a-f]{40,64}$/.test(manifest.base)
    || typeof manifest.baseRef !== "string" || !manifest.baseRef || manifest.baseRef.length > SWARM_BRANCH_MAX_CHARS
    || /[\s\x00-\x1f\x7f]/.test(manifest.baseRef)) {
    throw new Error("Invalid swarm manifest");
  }
  for (const r of manifest.results) {
    if (!swarmRec(r) || typeof r.taskId !== "string" || !r.taskId || r.taskId.length > SWARM_BRANCH_MAX_CHARS) {
      throw new Error("Invalid swarm manifest");
    }
    if (r.status === "ready" && (typeof r.commit !== "string" || !/^[0-9a-f]{40,64}$/.test(r.commit))) {
      throw new Error("Invalid task commit");
    }
  }
  const expectedBranch = `codex/ra-${id}/integration`;
  const expectedWorktree = join(storeRoot(repo), id, "integration", expectedBranch);
  if ((manifest.integrationWorktree !== undefined && manifest.integrationWorktree !== expectedWorktree)
    || (manifest.integrationBranch !== undefined && manifest.integrationBranch !== expectedBranch)) {
    throw new Error(`Invalid swarm manifest: integration worktree/branch does not match the swarm store (${expectedWorktree}); refusing to merge anywhere else`);
  }
  if (!manifest.results.every(r => r.status === "ready" && r.commit)) throw new Error("All swarm tasks must be ready before apply. Failed worktrees are preserved for inspection.");
  clean(repo);
  if (mustGit(["rev-parse", "HEAD"], repo) !== manifest.base || mustGit(["symbolic-ref", "HEAD"], repo) !== manifest.baseRef) throw new Error("The target branch moved since this swarm started. Nothing was applied.");
  if (!manifest.integrationWorktree) {
    manifest.integrationBranch = `codex/ra-${id}/integration`;
    manifest.integrationWorktree = createWorktree(repo, manifest.integrationBranch, join(storeRoot(repo), id, "integration"), manifest.base);
    save(manifest);
  }
  const integration = manifest.integrationWorktree;
  clean(integration);
  for (const result of manifest.results) {
    if (!result.commit || !/^[0-9a-f]{40,64}$/.test(result.commit)) throw new Error("Invalid task commit");
    if (git(["merge-base", "--is-ancestor", result.commit, "HEAD"], integration).ok) continue;
    const merged = git(["-c", "user.name=RA", "-c", "user.email=ra@localhost", "-c", "commit.gpgsign=false", "merge", "--no-ff", "--no-edit", result.commit], integration);
    if (!merged.ok) {
      manifest.status = "conflict";
      manifest.conflicts = mustGit(["diff", "--name-only", "--diff-filter=U"], integration).split("\n").filter(Boolean);
      manifest.error = `Merge failed for ${result.taskId}. Resolve and commit in ${integration}, then run ra swarm apply ${id}. ${merged.out.trim()}`;
      save(manifest);
      return manifest;
    }
  }
  clean(repo);
  if (mustGit(["rev-parse", "HEAD"], repo) !== manifest.base || mustGit(["symbolic-ref", "HEAD"], repo) !== manifest.baseRef) throw new Error("Target changed during integration; nothing applied");
  const integratedCommit = mustGit(["rev-parse", "HEAD"], integration);
  mustGit(["merge", "--ff-only", "--no-overwrite-ignore", integratedCommit], repo);
  manifest.status = "applied";
  manifest.error = undefined;
  manifest.conflicts = [];
  save(manifest);
  return manifest;
}
/* W1-m render bounds (2026-12-22): manifest/result fields echoed
 * whole, rows uncapped, threw on null — 10K-char fields x 10K rows
 * rendered 600,510,118 chars. Identifier 512 / prose 2,048 / rows
 * 100 PROVISIONAL mirror prior W1-m slices; truncation/omission
 * named, normal output byte-identical, already-marked text
 * un-re-truncated, hostile shapes render. */
export const SWARM_RENDER_ID_MAX_CHARS = 512;
export const SWARM_RENDER_PROSE_MAX_CHARS = 2_048;
export const SWARM_RENDER_ROWS_MAX = 100;
const SWARM_RENDER_MARKED_RE = /… \[[^\]]* truncated(?: in render)?: \d+ chars exceeds the \d+-char (?:render )?cap\]$/;
function boundSwarmRender(text: unknown, label: string, cap: number): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  if (s.length <= cap || SWARM_RENDER_MARKED_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${label} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
export function formatSwarm(manifest: SwarmManifest): string {
  const m: any = manifest ?? {};
  const results: any[] = Array.isArray(m.results) ? m.results : [];
  const id = (t: unknown, l: string) => boundSwarmRender(t, l, SWARM_RENDER_ID_MAX_CHARS);
  const prose = (t: unknown, l: string) => boundSwarmRender(t, l, SWARM_RENDER_PROSE_MAX_CHARS);
  const swarmId = id(m.id, "swarm id");
  return [
    `${BRAND.proseName} swarm ${swarmId} · ${id(m.status, "status")} · concurrency ${typeof m.concurrency === "number" && Number.isFinite(m.concurrency) ? m.concurrency : id(m.concurrency, "concurrency")}`,
    ...results.slice(0, SWARM_RENDER_ROWS_MAX).map((r: any) => `  ${id(r?.status, "status")}: ${id(r?.taskId, "task id")}${r?.model ? ` [${id(r.model, "model")}]` : ""}\n    branch: ${id(r?.branch, "branch")}${r?.worktree ? `\n    worktree: ${id(r.worktree, "worktree")}` : ""}${r?.error ? `\n    error: ${prose(r.error, "error")}` : ""}`),
    ...(results.length > SWARM_RENDER_ROWS_MAX ? [`  ${results.length - SWARM_RENDER_ROWS_MAX} more result(s) omitted in render (${SWARM_RENDER_ROWS_MAX}-row cap)`] : []),
    m.error ? prose(m.error, "error") : "",
    m.status === "ready" ? `Review the branches, then: ra swarm apply ${swarmId}` : "",
    "Task branches and worktrees are retained. No automatic force-cleanup is performed.",
  ].filter(Boolean).join("\n");
}
/** Programmatic compatibility; callers opt into merge behavior explicitly. */
export async function runSwarm(options: SwarmOptions, tasks: SwarmTask[]): Promise<SwarmResult[]> {
  if (!swarmRec(options)) throw new UsageError("Swarm needs an options object");
  const mergeBranch = swarmGet(options, "mergeBranch");
  if (mergeBranch === SWARM_THREW) throw new UsageError("Swarm options are unreadable; run refused before any git work (fix: pass a plain options object)");
  if (mergeBranch !== undefined && typeof mergeBranch !== "function") {
    throw new UsageError("Swarm mergeBranch must be a function; run refused before any git work (fix: pass options.mergeBranch as a function, or omit it)");
  }
  const result = await startSwarm(options, tasks);
  if (mergeBranch) for (const task of result.results) if (task.ok) task.ok = (mergeBranch as (branch: string) => boolean)(task.branch) === true;
  return result.results;
}
