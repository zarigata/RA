// Zero-token tool workers (P4.11). Deterministic executors the lead
// routes to before any LLM call: grep/glob/read over the project, git
// inspection, scoped test runs, and project-local tools declared in
// config (`legion.tools`). Shell access is allowlist-only — a worker
// can run exactly the commands the project declared, nothing else.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

export interface ToolOutcome {
  summary: string;
  artifacts: string[];
  testStatus?: "pass" | "fail" | "unknown";
}

export interface LocalToolDef {
  /** argv, executed without a shell. First element is the binary. */
  command: string[];
  description?: string;
  timeoutMs?: number;
  /** Output tail cap in lines (default 12). Packs raise it for inventories. */
  outputCapLines?: number;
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
        config.tools[name] = {
          command: d.command as string[],
          description: typeof d.description === "string" ? d.description : undefined,
          timeoutMs: typeof d.timeoutMs === "number" ? d.timeoutMs : undefined,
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

function walk(cwd: string, dir: string, out: string[], cap: number): void {
  if (out.length >= cap) return;
  let entries: string[] = [];
  try {
    entries = readdirSync(join(cwd, dir));
  } catch {
    return;
  }
  for (const e of entries) {
    if (out.length >= cap) return;
    const rel = dir ? `${dir}/${e}` : e;
    let st;
    try {
      st = statSync(join(cwd, rel));
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (!SKIP_DIRS.has(e)) walk(cwd, rel, out, cap);
    } else out.push(rel);
  }
}

async function runArgv(argv: string[], cwd: string, timeoutMs = 120_000): Promise<{ out: string; code: number }> {
  const proc = Bun.spawn(argv, { cwd, stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  try {
    const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    const code = await proc.exited;
    return { out: `${out}${err ? `\n${err}` : ""}`.trim(), code };
  } finally {
    clearTimeout(timer);
  }
}

function tail(text: string, lines = 12): string {
  const ls = text.split("\n");
  return ls.length <= lines ? text : `…\n${ls.slice(-lines).join("\n")}`;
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
): Promise<ToolOutcome> {
  const local = config.tools[name];
  if (local) {
    const extra = Array.isArray(args.argv) ? (args.argv as string[]) : [];
    const { out, code } = await runArgv([...local.command, ...extra], cwd, local.timeoutMs ?? 120_000);
    return { summary: tail(out, local.outputCapLines ?? 12), artifacts: [], testStatus: code === 0 ? "pass" : "fail" };
  }
  switch (name) {
    case "grep": {
      const pattern = String(args.pattern ?? "");
      if (!pattern) throw new Error("grep worker needs args.pattern");
      const re = new RegExp(pattern);
      const files: string[] = [];
      walk(cwd, String(args.dir ?? ""), files, 4000);
      const hits: string[] = [];
      for (const f of files) {
        if (hits.length >= 60) break;
        try {
          const lines = readFileSync(join(cwd, f), "utf-8").split("\n");
          lines.forEach((line, i) => {
            if (re.test(line) && hits.length < 60) hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 160)}`);
          });
        } catch {
          /* binary/unreadable: skip */
        }
      }
      return { summary: hits.length ? hits.join("\n") : `no matches for /${pattern}/`, artifacts: [] };
    }
    case "glob": {
      const pattern = String(args.pattern ?? "**/*");
      const files: string[] = [];
      walk(cwd, "", files, 8000);
      const glob = new Bun.Glob(pattern);
      const matched = files.filter((f) => glob.match(f)).slice(0, 200);
      return { summary: matched.length ? matched.join("\n") : `no files match ${pattern}`, artifacts: matched };
    }
    case "read": {
      const file = String(args.file ?? "");
      if (!file || file.includes("..")) throw new Error("read worker needs a safe args.file");
      const full = join(cwd, file);
      if (!existsSync(full)) return { summary: `${file}: missing`, artifacts: [] };
      const maxLines = typeof args.maxLines === "number" ? args.maxLines : 200;
      const lines = readFileSync(full, "utf-8").split("\n").slice(0, maxLines);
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
