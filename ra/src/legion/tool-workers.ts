// Zero-token tool workers (P4.11). Deterministic executors the lead
// routes to before any LLM call: grep/glob/read over the project, git
// inspection, scoped test runs, and project-local tools declared in
// config (`legion.tools`). Shell access is allowlist-only — a worker
// can run exactly the commands the project declared, nothing else.

import { statSync } from "node:fs";
import { scanDirBounded } from "../server/bounded-dir.ts";
import { join, relative } from "node:path";
import { errorPreservingTail } from "../tool-output.ts";
import { readProcOutputCapped, resolveProcTimeoutMs } from "../proc-output.ts";
import { readTextFileBounded, readTextFileHead } from "../server/bounded-json.ts";

export const GREP_FILE_MAX_BYTES = 4 * 1024 * 1024;
/** PROVISIONAL per-directory scan cap + walk depth (W1-m residual):
 *  grep/glob walks materialised whole dirs before the file cap
 *  applied, so one huge directory OOM'd the worker. Streaming scan;
 *  a directory past the cap (or depth past the bound, e.g. symlink
 *  cycles) truncates the walk and the summary says so — partial
 *  results are never presented as complete. */
export const TOOL_WALK_DIR_SCAN_MAX = 4096;
export const TOOL_WALK_MAX_DEPTH = 64;
export const READ_WORKER_HEAD_MAX_BYTES = 1024 * 1024;
/** PROVISIONAL grep-worker wall-clock budget (W1-m residual,
 *  2026-12-21): the pattern is model-supplied and tested in-process
 *  per line. JSC's ~1 s regex watchdog caps one hostile line (and
 *  silently returns false), but N hostile lines multiply it — 20
 *  lines of 60×`a`+`b` vs `(a+)+$` hung the worker past 8 s, and
 *  the walk allows 4,000 files. Budget aligned with the main grep
 *  tool's rg timeout (10 s); expiry keeps hits found so far and the
 *  summary names results partial, never a bare no-match. Worst
 *  overshoot is one line's watchdog. Pattern length capped so
 *  compile cost is bounded too. */
export const GREP_WORKER_BUDGET_MS = 10_000;
export const GREP_WORKER_PATTERN_MAX_CHARS = 4096;

export interface ToolOutcome {
  summary: string;
  artifacts: string[];
  testStatus?: "pass" | "fail" | "unknown";
}

export interface LocalToolArgSpec {
  /** Regex (anchored at substitution) the value must match. */
  pattern: string;
  description?: string;
}

export interface LocalToolDef {
  /**
   * argv template, executed without a shell. First element is the
   * binary. "{arg}" placeholders substitute declared args (P4.7
   * bridge generalisation — pack tools keep their allowlists).
   */
  command: string[];
  description?: string;
  timeoutMs?: number;
  /** Output tail cap in lines (default 12). Packs raise it for inventories. */
  outputCapLines?: number;
  /** Working directory relative to the project root (must not escape it). */
  cwd?: string;
  /** Declared template args; undeclared/missing/pattern-failing values are rejected. */
  args?: Record<string, LocalToolArgSpec>;
  /**
   * Whether callers may append raw argv (args.argv). Config-declared
   * tools default to true (legacy); pack-bridged tools set false so
   * the template + patterns are the whole contract.
   */
  allowArgv?: boolean;
}

const TEMPLATE_PLACEHOLDER_RE = /\{([a-zA-Z][a-zA-Z0-9_]*)\}/g;

/**
 * Substitute declared args into an argv template, enforcing patterns.
 * The single substitution path for pack tools (direct + bridged):
 * undeclared placeholders, missing values, undeclared caller args,
 * and pattern failures all throw before anything spawns.
 */
/** PROVISIONAL entry caps (W1-m 2026-12-23): junk shapes refuse by
 *  name (this path already throws named errors), never raw TypeError
 *  and never an unbounded argv/config/walk. Legit templates are a
 *  handful of parts/args; legit concurrency <= 128 (roster cap). */
export const TEMPLATE_MAX_PARTS = 256;
export const TEMPLATE_MAX_PART_CHARS = 8_192;
export const TEMPLATE_MAX_VALUES = 256;
export const LEGION_MAX_TOOLS = 256;
export const LEGION_MAX_CONCURRENCY = 128;
export const LEGION_MAX_PROJECT_BUDGET_TOKENS = 100_000_000;
export const TOOL_ARGV_MAX = 256;
export const READ_WORKER_MAX_LINES = 10_000;
export const GLOB_WORKER_PATTERN_MAX_CHARS = 4_096;

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function saneInt(value: unknown, fallback: number, cap: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(cap, Math.max(0, Math.floor(value)));
}
/** PROVISIONAL hostile re-read caps (W1-m 2026-12-26): entry points
 *  snapshot fields once (guarded) — a throwing/flipping getter or a
 *  post-validation mutation must not raw-throw, bypass a pattern, or
 *  swap a validated command. Error text never echoes unbounded input. */
export const TOOL_PATTERN_CHARS_MAX = 4_096;
export const TOOL_VALUE_CHARS_MAX = 8_192;
export const TOOL_DESCRIPTION_CHARS_MAX = 4_096;
export const TOOL_NAME_CHARS_MAX = 256;
const TOOL_PATH_CHARS_MAX = 8_192;
const TOOL_ERRORS_MAX = 512;
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function readField(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== "object") return undefined;
  try { return (obj as Record<string, unknown>)[key]; } catch { return undefined; }
}
function snapshotArray(v: unknown, max: number): unknown[] | null {
  if (!Array.isArray(v)) return null;
  let len: unknown;
  try { len = v.length; } catch { return null; }
  if (typeof len !== "number" || !Number.isInteger(len) || len < 0 || len > max) return null;
  const out: unknown[] = [];
  for (let i = 0; i < len; i++) {
    try { out.push(v[i]); } catch { return null; }
  }
  return out;
}
function snapshotEntries(v: unknown, max: number): Array<[string, unknown]> | null {
  if (!isPlainRecord(v)) return null;
  let keys: string[];
  try { keys = Object.keys(v); } catch { return null; }
  if (keys.length > max) return null;
  return keys.map((k) => [k, readField(v, k)] as [string, unknown]);
}
function stringArgv(raw: unknown): string[] {
  const snap = snapshotArray(raw, 65_536);
  if (!snap) return [];
  return snap.filter((a): a is string => typeof a === "string" && a.length <= TOOL_VALUE_CHARS_MAX).slice(0, TOOL_ARGV_MAX);
}
/** Model-supplied scalar arg: strings pass, numbers/booleans stringify,
 *  anything else (hostile toString included) reads absent. */
function scalarArg(v: unknown): string {
  if (typeof v === "string") return v.length <= TOOL_VALUE_CHARS_MAX ? v : v.slice(0, TOOL_VALUE_CHARS_MAX + 1);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return "";
}

export function substituteTemplate(
  command: string[],
  specs: Record<string, LocalToolArgSpec> | undefined,
  values: Record<string, string>,
  label: string,
): string[] {
  const safeLabel = typeof label === "string" && label.length <= TOOL_NAME_CHARS_MAX ? label : "tool";
  const cmd = snapshotArray(command, TEMPLATE_MAX_PARTS);
  if (!cmd || !cmd.length || !cmd.every((c) => typeof c === "string" && c.length <= TEMPLATE_MAX_PART_CHARS)) {
    throw new Error(`${safeLabel}: command template must be a non-empty string array (max ${TEMPLATE_MAX_PARTS} parts, ${TEMPLATE_MAX_PART_CHARS} chars each)`);
  }
  const valueEntries = snapshotEntries(values, TEMPLATE_MAX_VALUES);
  if (!valueEntries) {
    throw new Error(`${safeLabel}: arg values must be an object (max ${TEMPLATE_MAX_VALUES} entries)`);
  }
  const valueMap = new Map(valueEntries);
  const declared = isPlainRecord(specs) ? specs : {};
  for (const key of valueMap.keys()) {
    if (readField(declared, key) == null) throw new Error(`${safeLabel}: arg '${key.slice(0, 64)}' is not declared`);
  }
  return (cmd as string[]).map((part) =>
    part.replace(TEMPLATE_PLACEHOLDER_RE, (_m, argName: string) => {
      const spec = readField(declared, argName);
      if (spec == null) throw new Error(`${safeLabel}: placeholder {${argName}} is not declared`);
      if (!valueMap.has(argName)) throw new Error(`${safeLabel}: missing arg '${argName}'`);
      const value = valueMap.get(argName);
      const pattern = readField(spec, "pattern");
      if (typeof value !== "string" || value.length > TOOL_VALUE_CHARS_MAX
        || typeof pattern !== "string" || !pattern || pattern.length > TOOL_PATTERN_CHARS_MAX) {
        throw new Error(`${safeLabel}: arg '${argName}' value and pattern must be bounded strings`);
      }
      let re: RegExp;
      try { re = new RegExp(`^(?:${pattern})$`); } catch {
        throw new Error(`${safeLabel}: arg '${argName}' pattern is not a valid regex`);
      }
      if (!re.test(value)) {
        throw new Error(`${safeLabel}: arg '${argName}' value '${value.slice(0, 160)}' rejected by pattern ${pattern.slice(0, 160)}`);
      }
      return value;
    }),
  );
}

export interface LegionConfig {
  tools: Record<string, LocalToolDef>;
  /** Extra binaries the generic `shell` worker may run (argv[0] match). */
  shellAllowlist: string[];
  maxSubagents: number;
  llmConcurrency: number;
  toolConcurrency: number;
  projectBudgetTokens: number;
}

export const DEFAULT_LEGION_CONFIG: LegionConfig = {
  tools: {},
  shellAllowlist: [],
  maxSubagents: 128,
  llmConcurrency: 4,
  toolConcurrency: 16,
  projectBudgetTokens: 2_000_000,
};

/** Validate a raw `legion` config block. Returns errors (empty = valid). */
export function validateLegionConfig(raw: unknown): { config: LegionConfig; errors: string[] } {
  const errors: string[] = [];
  const pushErr = (e: string) => { if (errors.length < TOOL_ERRORS_MAX) errors.push(e.slice(0, 512)); };
  const config: LegionConfig = { ...DEFAULT_LEGION_CONFIG, tools: {}, shellAllowlist: [] };
  if (raw == null) return { config, errors };
  if (!isPlainRecord(raw)) return { config, errors: ["legion config must be an object"] };
  const rawTools = readField(raw, "tools");
  if (rawTools != null) {
    const toolEntries = snapshotEntries(rawTools, 65_536);
    if (!toolEntries) pushErr("legion.tools must be an object");
    else {
      if (toolEntries.length > LEGION_MAX_TOOLS) pushErr(`legion.tools is capped at ${LEGION_MAX_TOOLS} entries (got ${toolEntries.length}); extras ignored`);
      for (const [name, def] of toolEntries.slice(0, LEGION_MAX_TOOLS)) {
        if (!name || name.length > TOOL_NAME_CHARS_MAX || DANGEROUS_KEYS.has(name)) {
          pushErr(`legion.tools name '${name.slice(0, 64)}' is not a usable tool name; skipped`);
          continue;
        }
        const cmdSnap = snapshotArray(readField(def, "command"), TEMPLATE_MAX_PARTS);
        if (!cmdSnap || !cmdSnap.length || !cmdSnap.every((c) => typeof c === "string" && c.length <= TEMPLATE_MAX_PART_CHARS)) {
          pushErr(`legion.tools.${name}.command must be a non-empty string array`);
          continue;
        }
        const toolArgs: Record<string, LocalToolArgSpec> = {};
        const rawArgs = readField(def, "args");
        if (rawArgs != null) {
          const argEntries = snapshotEntries(rawArgs, 65_536);
          if (!argEntries) pushErr(`legion.tools.${name}.args must be an object`);
          else {
            if (argEntries.length > TEMPLATE_MAX_VALUES) pushErr(`legion.tools.${name}.args is capped at ${TEMPLATE_MAX_VALUES} entries; extras ignored`);
            for (const [argName, argRaw] of argEntries.slice(0, TEMPLATE_MAX_VALUES)) {
              if (!argName || argName.length > TOOL_NAME_CHARS_MAX || DANGEROUS_KEYS.has(argName)) {
                pushErr(`legion.tools.${name}.args name '${argName.slice(0, 64)}' is not usable; skipped`);
                continue;
              }
              const pattern = readField(argRaw, "pattern");
              if (typeof pattern !== "string" || !pattern || pattern.length > TOOL_PATTERN_CHARS_MAX) {
                pushErr(`legion.tools.${name}.args.${argName}.pattern must be a non-empty bounded regex string`);
                continue;
              }
              try {
                new RegExp(pattern);
              } catch {
                pushErr(`legion.tools.${name}.args.${argName}.pattern '${pattern.slice(0, 160)}' is not a valid regex`);
                continue;
              }
              const desc = readField(argRaw, "description");
              toolArgs[argName] = { pattern, description: typeof desc === "string" && desc.length <= TOOL_DESCRIPTION_CHARS_MAX ? desc : undefined };
            }
          }
        }
        const rawCwd = readField(def, "cwd");
        if (rawCwd != null && (typeof rawCwd !== "string" || rawCwd.length > TOOL_PATH_CHARS_MAX || rawCwd.split("/").includes(".."))) {
          pushErr(`legion.tools.${name}.cwd must be a relative path inside the project root`);
        }
        const description = readField(def, "description");
        const timeoutMs = readField(def, "timeoutMs");
        const outputCapLines = readField(def, "outputCapLines");
        const allowArgv = readField(def, "allowArgv");
        config.tools[name] = {
          command: cmdSnap as string[],
          description: typeof description === "string" && description.length <= TOOL_DESCRIPTION_CHARS_MAX ? description : undefined,
          timeoutMs: typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : undefined,
          outputCapLines: typeof outputCapLines === "number" && Number.isFinite(outputCapLines) && outputCapLines > 0 ? Math.min(10_000, Math.floor(outputCapLines)) : undefined,
          cwd: typeof rawCwd === "string" && rawCwd.length <= TOOL_PATH_CHARS_MAX ? rawCwd : undefined,
          args: Object.keys(toolArgs).length ? toolArgs : undefined,
          allowArgv: typeof allowArgv === "boolean" ? allowArgv : undefined,
        };
      }
    }
  }
  const rawAllow = readField(raw, "shellAllowlist");
  if (rawAllow != null) {
    const allowSnap = snapshotArray(rawAllow, 65_536);
    if (!allowSnap || !allowSnap.every((c) => typeof c === "string" && c.length <= 256)) {
      pushErr("legion.shellAllowlist must be a string array");
    } else {
      if (allowSnap.length > LEGION_MAX_TOOLS) pushErr(`legion.shellAllowlist is capped at ${LEGION_MAX_TOOLS} entries; extras ignored`);
      config.shellAllowlist = (allowSnap as string[]).slice(0, LEGION_MAX_TOOLS);
    }
  }
  for (const key of ["maxSubagents", "llmConcurrency", "toolConcurrency", "projectBudgetTokens"] as const) {
    const v = readField(raw, key);
    if (v == null) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) pushErr(`legion.${key} must be a positive number`);
    else config[key] = Math.floor(v);
  }
  if (config.maxSubagents > 128) {
    pushErr("legion.maxSubagents is hard-capped at 128");
    config.maxSubagents = 128;
  }
  for (const key of ["llmConcurrency", "toolConcurrency"] as const) {
    if (config[key] > LEGION_MAX_CONCURRENCY) {
      pushErr(`legion.${key} is capped at ${LEGION_MAX_CONCURRENCY}`);
      config[key] = LEGION_MAX_CONCURRENCY;
    }
  }
  if (config.projectBudgetTokens > LEGION_MAX_PROJECT_BUDGET_TOKENS) {
    pushErr(`legion.projectBudgetTokens is capped at ${LEGION_MAX_PROJECT_BUDGET_TOKENS}`);
    config.projectBudgetTokens = LEGION_MAX_PROJECT_BUDGET_TOKENS;
  }
  return { config, errors };
}

const SKIP_DIRS = new Set(["node_modules", ".git", ".ra", ".ra-legion", "dist", ".godot"]);

export function walkToolFiles(
  cwd: string,
  dir: string,
  cap: number,
  dirScanMax: number = TOOL_WALK_DIR_SCAN_MAX,
  maxDepth: number = TOOL_WALK_MAX_DEPTH,
): { files: string[]; truncated: boolean } {
  const files: string[] = [];
  let truncated = false;
  // Junk cap used to unbound the walk (files.length >= NaN is false).
  const fileCap = saneInt(cap, 0, 1_000_000);
  const scanMax = saneInt(dirScanMax, 0, 65_536); // junk scan cap truncates honestly (pinned)
  if (typeof cwd !== "string" || typeof dir !== "string" || cwd.length > TOOL_PATH_CHARS_MAX || dir.length > TOOL_PATH_CHARS_MAX) return { files, truncated: true };
  cap = fileCap;
  const depthCap = Number.isFinite(maxDepth) ? Math.max(0, Math.floor(maxDepth)) : 0;
  const walk = (d: string, depth: number): void => {
    if (files.length >= cap) return;
    if (depth > depthCap) { truncated = true; return; }
    let result;
    try {
      result = scanDirBounded(join(cwd, d), scanMax, (e) => {
        // File cap reached with entries still unvisited: the subset
        // is partial and must say so (was silent when cap < dir size
        // but dir itself fit the per-dir scan cap).
        if (files.length >= cap) { truncated = true; return false; }
        const rel = d ? `${d}/${e}` : e;
        let st;
        try {
          st = statSync(join(cwd, rel));
        } catch {
          return;
        }
        if (st.isDirectory()) {
          if (!SKIP_DIRS.has(e)) walk(rel, depth + 1);
        } else files.push(rel);
        // Keep visiting: the next entry (if any) is what proves
        // the file cap truncated the walk; exact fit stays silent.
      });
    } catch {
      return; // missing/unreadable dir: same skip as before
    }
    if (result.truncated) truncated = true;
  };
  walk(dir, 0);
  return { files, truncated };
}

function walkTruncationNote(): string {
  return `[walk truncated: file cap, a directory over ${TOOL_WALK_DIR_SCAN_MAX} entries, or depth past ${TOOL_WALK_MAX_DEPTH} — results partial]`;
}

async function runArgv(argv: string[], cwd: string, timeoutMs = 120_000): Promise<{ out: string; code: number }> {
  const proc = Bun.spawn(argv, { cwd, stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => proc.kill(), resolveProcTimeoutMs(timeoutMs, 120_000));
  try {
    const [out, err] = await Promise.all([readProcOutputCapped(proc.stdout).then((o) => o.text), readProcOutputCapped(proc.stderr).then((o) => o.text)]);
    const code = await proc.exited;
    return { out: `${out}${err ? `\n${err}` : ""}`.trim(), code };
  } finally {
    clearTimeout(timer);
  }
}

function tail(text: string, lines = 12): string {
  // P6.4: error lines from before the tail ride along — a failing
  // suite's first error is usually the informative one.
  return errorPreservingTail(text, lines);
}

/** Global registry: name → executor. Local tools merge in per project. */
export function globalToolNames(): string[] {
  return ["grep", "glob", "read", "git", "test", "shell"];
}

export async function runToolWorker(
  name: string,
  args: Record<string, unknown>,
  cwd: string,
  config: LegionConfig,
  opts?: { grepBudgetMs?: number },
): Promise<ToolOutcome> {
  if (typeof name !== "string" || !name || name.length > TOOL_NAME_CHARS_MAX) {
    throw new Error("tool worker name must be a non-empty string (bounded)");
  }
  if (typeof cwd !== "string" || !cwd || cwd.length > TOOL_PATH_CHARS_MAX) {
    throw new Error("tool worker cwd must be a non-empty string (bounded)");
  }
  // One guarded snapshot of args + config: hostile getters read
  // absent for that field, never raw-throw or flip mid-dispatch.
  const argEntries = snapshotEntries(args, TEMPLATE_MAX_VALUES) ?? [];
  const argMap = new Map(argEntries);
  const arg = (k: string) => argMap.get(k);
  const rawTools = readField(config, "tools");
  const rawAllow = readField(config, "shellAllowlist");
  const toolsRecord = isPlainRecord(rawTools) ? rawTools : {};
  const allowSnap = snapshotArray(rawAllow, LEGION_MAX_TOOLS);
  const shellAllowlist = allowSnap && allowSnap.every((c) => typeof c === "string") ? (allowSnap as string[]) : [];
  const localRaw = DANGEROUS_KEYS.has(name) ? undefined : readField(toolsRecord, name);
  if (isPlainRecord(localRaw)) {
    const allowArgv = readField(localRaw, "allowArgv");
    // Pack-bridged tools (allowArgv:false) accept ONLY declared template
    // args — raw argv appending would bypass their allowlists.
    if (allowArgv === false && argMap.has("argv")) {
      throw new Error(`tool '${name}': raw argv is not accepted (declared template args only)`);
    }
    const values: Record<string, string> = {};
    for (const [k, v] of argEntries) {
      if (k === "argv" || DANGEROUS_KEYS.has(k)) continue;
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") values[k] = String(v);
      else throw new Error(`tool '${name}': arg '${k.slice(0, 64)}' must be a string`);
    }
    const localCommand = readField(localRaw, "command");
    const localArgs = readField(localRaw, "args");
    const argv = substituteTemplate(
      Array.isArray(localCommand) ? (localCommand as string[]) : [],
      isPlainRecord(localArgs) ? (localArgs as Record<string, LocalToolArgSpec>) : undefined,
      values,
      `tool '${name}'`,
    );
    const extra = allowArgv === false ? [] : stringArgv(arg("argv"));
    let toolCwd = cwd;
    const localCwd = readField(localRaw, "cwd");
    if (typeof localCwd === "string" && localCwd && localCwd !== ".") {
      if (localCwd.length > TOOL_PATH_CHARS_MAX) throw new Error(`tool '${name}': cwd is too long`);
      const resolved = join(cwd, localCwd);
      if (!resolved.startsWith(cwd.endsWith("/") ? cwd : cwd + "/") && resolved !== cwd) {
        throw new Error(`tool '${name}': cwd '${localCwd.slice(0, 160)}' escapes the project root`);
      }
      toolCwd = resolved;
    }
    const timeoutMs = readField(localRaw, "timeoutMs");
    const outputCapLines = readField(localRaw, "outputCapLines");
    const { out, code } = await runArgv([...argv, ...extra], toolCwd, typeof timeoutMs === "number" ? timeoutMs : 120_000);
    return { summary: tail(out, typeof outputCapLines === "number" && Number.isFinite(outputCapLines) ? Math.min(10_000, Math.max(1, Math.floor(outputCapLines))) : 12), artifacts: [], testStatus: code === 0 ? "pass" : "fail" };
  }
  switch (name) {
    case "grep": {
      const pattern = scalarArg(arg("pattern"));
      if (!pattern) throw new Error("grep worker needs args.pattern");
      if (pattern.length > GREP_WORKER_PATTERN_MAX_CHARS) {
        throw new Error(`grep worker: pattern exceeds ${GREP_WORKER_PATTERN_MAX_CHARS} chars (got ${pattern.length})`);
      }
      let re: RegExp;
      try {
        re = new RegExp(pattern);
      } catch {
        throw new Error(`grep worker: pattern is not a valid regex: /${pattern.slice(0, 160)}/`);
      }
      const rawBudget = readField(opts, "grepBudgetMs");
      const budgetMs =
        typeof rawBudget === "number" && Number.isFinite(rawBudget) && rawBudget > 0
          ? Math.min(3_600_000, Math.floor(rawBudget))
          : GREP_WORKER_BUDGET_MS;
      const deadline = Date.now() + budgetMs;
      const { files, truncated } = walkToolFiles(cwd, scalarArg(arg("dir")).slice(0, TOOL_PATH_CHARS_MAX), 4000);
      const hits: string[] = [];
      let budgetExceeded = false;
      for (const f of files) {
        if (hits.length >= 60) break;
        if (Date.now() >= deadline) { budgetExceeded = true; break; }
        try {
          // W1-m residual: bounded per file; oversize/non-file skip
          // like unreadable instead of blocking/OOMing the worker.
          const bounded = readTextFileBounded(join(cwd, f), GREP_FILE_MAX_BYTES);
          if (!bounded.ok) continue;
          const lines = bounded.text.split("\n");
          for (let i = 0; i < lines.length; i++) {
            if (hits.length >= 60) break;
            // W1-m residual: budget checked between lines — one
            // hostile line costs at most the engine watchdog (~1 s),
            // never an unbounded worker hang.
            if (Date.now() >= deadline) { budgetExceeded = true; break; }
            const line = lines[i]!;
            if (re.test(line)) hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 160)}`);
          }
        } catch {
          /* binary/unreadable: skip */
        }
        if (budgetExceeded) break;
      }
      const base = hits.length ? hits.join("\n") : `no matches for /${pattern}/`;
      const notes = [
        ...(budgetExceeded ? [`[grep truncated: time budget ${budgetMs}ms exceeded — results partial]`] : []),
        ...(truncated ? [walkTruncationNote()] : []),
      ];
      return { summary: notes.length ? `${base}\n${notes.join("\n")}` : base, artifacts: [] };
    }
    case "glob": {
      const pattern = arg("pattern") == null ? "**/*" : scalarArg(arg("pattern"));
      if (pattern.length > GLOB_WORKER_PATTERN_MAX_CHARS) {
        throw new Error(`glob worker: pattern exceeds ${GLOB_WORKER_PATTERN_MAX_CHARS} chars (got ${pattern.length})`);
      }
      const { files, truncated } = walkToolFiles(cwd, "", 8000);
      const glob = new Bun.Glob(pattern);
      const allMatched = files.filter((f) => glob.match(f));
      const matched = allMatched.slice(0, 200);
      const base = matched.length ? matched.join("\n") : `no files match ${pattern}`;
      const notes = [
        ...(allMatched.length > matched.length ? [`[glob truncated: ${allMatched.length} matches, showing first 200 — results partial]`] : []),
        ...(truncated ? [walkTruncationNote()] : []),
      ];
      return { summary: notes.length ? `${base}\n${notes.join("\n")}` : base, artifacts: matched };
    }
    case "read": {
      const file = scalarArg(arg("file"));
      if (!file || file.length > TOOL_PATH_CHARS_MAX || file.includes("..")) throw new Error("read worker needs a safe args.file");
      const full = join(cwd, file);
      // Negative/NaN maxLines used to slice the whole head back out.
      const maxLines = saneInt(arg("maxLines"), 200, READ_WORKER_MAX_LINES);
      // W1-m residual: head-read cap (PROVISIONAL); fifo/dir named
      // unreadable instead of blocking or throwing out of the worker.
      const head = readTextFileHead(full, READ_WORKER_HEAD_MAX_BYTES);
      if (!head.ok) return { summary: `${file}: ${head.reason === "missing" ? "missing" : "unreadable"}`, artifacts: [] };
      const lines = head.text.split("\n").slice(0, maxLines);
      return { summary: lines.join("\n"), artifacts: [file] };
    }
    case "git": {
      const sub = arg("sub") == null ? "status" : scalarArg(arg("sub"));
      if (!["status", "diff", "log", "rev-parse"].includes(sub)) {
        throw new Error(`git worker: subcommand '${sub.slice(0, 64)}' not allowed (status|diff|log|rev-parse)`);
      }
      const extra = stringArgv(arg("argv"));
      const { out } = await runArgv(["git", sub, ...extra], cwd, 30_000);
      return { summary: tail(out, 40) || "(clean)", artifacts: [] };
    }
    case "test": {
      const files = stringArgv(arg("files"));
      const argv = files.length ? ["bun", "test", ...files] : ["bun", "test"];
      const { out, code } = await runArgv(argv, cwd, 300_000);
      const counts = out.match(/(\d+) pass[\s\S]*?(\d+) fail/);
      return {
        summary: counts ? `bun test: ${counts[1]} pass / ${counts[2]} fail` : tail(out),
        artifacts: [],
        testStatus: code === 0 ? "pass" : "fail",
      };
    }
    case "shell": {
      const argv = stringArgv(arg("argv"));
      if (!argv.length) throw new Error("shell worker needs args.argv");
      if (!shellAllowlist.includes(argv[0]!)) {
        throw new Error(`shell worker: '${argv[0]!.slice(0, 64)}' is not in legion.shellAllowlist`);
      }
      const { out, code } = await runArgv(argv, cwd, 120_000);
      return { summary: tail(out), artifacts: [], testStatus: code === 0 ? "pass" : "fail" };
    }
    default:
      throw new Error(`unknown tool worker '${name}' (global: ${globalToolNames().join(", ")}; local: ${(snapshotEntries(toolsRecord, 65_536) ?? []).map(([k]) => k.slice(0, 64)).slice(0, 32).join(", ") || "none"})`);
  }
}

export function relFrom(cwd: string, p: string): string {
  if (typeof cwd !== "string" || typeof p !== "string" || cwd.length > TOOL_PATH_CHARS_MAX || p.length > TOOL_PATH_CHARS_MAX) return "";
  return relative(cwd, p).replace(/\\/g, "/");
}
