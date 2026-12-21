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
export function substituteTemplate(
  command: string[],
  specs: Record<string, LocalToolArgSpec> | undefined,
  values: Record<string, string>,
  label: string,
): string[] {
  const declared = specs ?? {};
  for (const key of Object.keys(values)) {
    if (!declared[key]) throw new Error(`${label}: arg '${key}' is not declared`);
  }
  return command.map((part) =>
    part.replace(TEMPLATE_PLACEHOLDER_RE, (_m, argName: string) => {
      const spec = declared[argName];
      const value = values[argName];
      if (!spec) throw new Error(`${label}: placeholder {${argName}} is not declared`);
      if (value == null) throw new Error(`${label}: missing arg '${argName}'`);
      if (!new RegExp(`^(?:${spec.pattern})$`).test(value)) {
        throw new Error(`${label}: arg '${argName}' value '${value}' rejected by pattern ${spec.pattern}`);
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
  const config: LegionConfig = { ...DEFAULT_LEGION_CONFIG, tools: {} };
  if (raw == null) return { config, errors };
  if (typeof raw !== "object") return { config, errors: ["legion config must be an object"] };
  const r = raw as Record<string, unknown>;
  if (r.tools != null) {
    if (typeof r.tools !== "object") errors.push("legion.tools must be an object");
    else {
      for (const [name, def] of Object.entries(r.tools as Record<string, unknown>)) {
        const d = def as Record<string, unknown>;
        if (!Array.isArray(d?.command) || !d.command.length || !d.command.every((c) => typeof c === "string")) {
          errors.push(`legion.tools.${name}.command must be a non-empty string array`);
          continue;
        }
        const toolArgs: Record<string, LocalToolArgSpec> = {};
        if (d.args != null && typeof d.args === "object" && !Array.isArray(d.args)) {
          for (const [argName, argRaw] of Object.entries(d.args as Record<string, unknown>)) {
            const a = argRaw as Record<string, unknown>;
            if (typeof a?.pattern !== "string" || !a.pattern) {
              errors.push(`legion.tools.${name}.args.${argName}.pattern must be a non-empty regex string`);
              continue;
            }
            try {
              new RegExp(a.pattern);
            } catch {
              errors.push(`legion.tools.${name}.args.${argName}.pattern '${a.pattern}' is not a valid regex`);
              continue;
            }
            toolArgs[argName] = { pattern: a.pattern, description: typeof a.description === "string" ? a.description : undefined };
          }
        } else if (d.args != null) {
          errors.push(`legion.tools.${name}.args must be an object`);
        }
        if (d.cwd != null && (typeof d.cwd !== "string" || d.cwd.split("/").includes(".."))) {
          errors.push(`legion.tools.${name}.cwd must be a relative path inside the project root`);
        }
        config.tools[name] = {
          command: d.command as string[],
          description: typeof d.description === "string" ? d.description : undefined,
          timeoutMs: typeof d.timeoutMs === "number" ? d.timeoutMs : undefined,
          outputCapLines: typeof d.outputCapLines === "number" ? d.outputCapLines : undefined,
          cwd: typeof d.cwd === "string" ? d.cwd : undefined,
          args: Object.keys(toolArgs).length ? toolArgs : undefined,
          allowArgv: typeof d.allowArgv === "boolean" ? d.allowArgv : undefined,
        };
      }
    }
  }
  if (r.shellAllowlist != null) {
    if (!Array.isArray(r.shellAllowlist) || !r.shellAllowlist.every((c) => typeof c === "string")) {
      errors.push("legion.shellAllowlist must be a string array");
    } else config.shellAllowlist = r.shellAllowlist as string[];
  }
  for (const key of ["maxSubagents", "llmConcurrency", "toolConcurrency", "projectBudgetTokens"] as const) {
    const v = r[key];
    if (v == null) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) errors.push(`legion.${key} must be a positive number`);
    else config[key] = Math.floor(v);
  }
  if (config.maxSubagents > 128) {
    errors.push("legion.maxSubagents is hard-capped at 128");
    config.maxSubagents = 128;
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
  const depthCap = Number.isFinite(maxDepth) ? Math.max(0, Math.floor(maxDepth)) : 0;
  const walk = (d: string, depth: number): void => {
    if (files.length >= cap) return;
    if (depth > depthCap) { truncated = true; return; }
    let result;
    try {
      result = scanDirBounded(join(cwd, d), dirScanMax, (e) => {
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
  const local = config.tools[name];
  if (local) {
    // Pack-bridged tools (allowArgv:false) accept ONLY declared template
    // args — raw argv appending would bypass their allowlists.
    if (local.allowArgv === false && args.argv !== undefined) {
      throw new Error(`tool '${name}': raw argv is not accepted (declared template args only)`);
    }
    const values: Record<string, string> = {};
    for (const [k, v] of Object.entries(args)) {
      if (k === "argv") continue;
      values[k] = String(v);
    }
    const argv = substituteTemplate(local.command, local.args, values, `tool '${name}'`);
    const extra = local.allowArgv === false ? [] : Array.isArray(args.argv) ? (args.argv as string[]) : [];
    let toolCwd = cwd;
    if (local.cwd && local.cwd !== ".") {
      const resolved = join(cwd, local.cwd);
      if (!resolved.startsWith(cwd.endsWith("/") ? cwd : cwd + "/") && resolved !== cwd) {
        throw new Error(`tool '${name}': cwd '${local.cwd}' escapes the project root`);
      }
      toolCwd = resolved;
    }
    const { out, code } = await runArgv([...argv, ...extra], toolCwd, local.timeoutMs ?? 120_000);
    return { summary: tail(out, local.outputCapLines ?? 12), artifacts: [], testStatus: code === 0 ? "pass" : "fail" };
  }
  switch (name) {
    case "grep": {
      const pattern = String(args.pattern ?? "");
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
      const budgetMs =
        typeof opts?.grepBudgetMs === "number" && Number.isFinite(opts.grepBudgetMs) && opts.grepBudgetMs > 0
          ? Math.floor(opts.grepBudgetMs)
          : GREP_WORKER_BUDGET_MS;
      const deadline = Date.now() + budgetMs;
      const { files, truncated } = walkToolFiles(cwd, String(args.dir ?? ""), 4000);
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
      const pattern = String(args.pattern ?? "**/*");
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
      const file = String(args.file ?? "");
      if (!file || file.includes("..")) throw new Error("read worker needs a safe args.file");
      const full = join(cwd, file);
      const maxLines = typeof args.maxLines === "number" ? args.maxLines : 200;
      // W1-m residual: head-read cap (PROVISIONAL); fifo/dir named
      // unreadable instead of blocking or throwing out of the worker.
      const head = readTextFileHead(full, READ_WORKER_HEAD_MAX_BYTES);
      if (!head.ok) return { summary: `${file}: ${head.reason === "missing" ? "missing" : "unreadable"}`, artifacts: [] };
      const lines = head.text.split("\n").slice(0, maxLines);
      return { summary: lines.join("\n"), artifacts: [file] };
    }
    case "git": {
      const sub = String(args.sub ?? "status");
      if (!["status", "diff", "log", "rev-parse"].includes(sub)) {
        throw new Error(`git worker: subcommand '${sub}' not allowed (status|diff|log|rev-parse)`);
      }
      const extra = Array.isArray(args.argv) ? (args.argv as string[]) : [];
      const { out } = await runArgv(["git", sub, ...extra], cwd, 30_000);
      return { summary: tail(out, 40) || "(clean)", artifacts: [] };
    }
    case "test": {
      const files = Array.isArray(args.files) ? (args.files as string[]) : [];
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
      const argv = Array.isArray(args.argv) ? (args.argv as string[]) : [];
      if (!argv.length) throw new Error("shell worker needs args.argv");
      if (!config.shellAllowlist.includes(argv[0]!)) {
        throw new Error(`shell worker: '${argv[0]}' is not in legion.shellAllowlist`);
      }
      const { out, code } = await runArgv(argv, cwd, 120_000);
      return { summary: tail(out), artifacts: [], testStatus: code === 0 ? "pass" : "fail" };
    }
    default:
      throw new Error(`unknown tool worker '${name}' (global: ${globalToolNames().join(", ")}; local: ${Object.keys(config.tools).join(", ") || "none"})`);
  }
}

export function relFrom(cwd: string, p: string): string {
  return relative(cwd, p).replace(/\\/g, "/");
}
