// Eval harness — run real coding tasks against every configured model and
// record pass rate, latency, and cost. This is how RA proves it works with
// local models, not just claims it.

import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readTextFileBounded } from "./server/bounded-json.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runTaskAgent, type TaskResult } from "./agent.ts";
import { loadEnv } from "../../anubis/src/env.ts";
import { loadUsage, estimateCost } from "../../anubis/src/cost.ts";
import { ANUBIS_HOME } from "./paths.ts";
import { BRAND } from "./brand.ts";
import type { RaConfig } from "../../anubis/src/config.ts";
import type { ToolContext } from "./tools/index.ts";

export interface EvalTask {
  name: string;
  prompt: string;
  /** Verify the result in the task's working directory. */
  verify: (cwd: string) => boolean;
  /** Files to write into the fresh task dir before the run (fix-* tasks
   * describe pre-existing state — without a seed the prompt lies). */
  seed?: Record<string, string>;
}

export interface EvalResult {
  task: string;
  model: string;
  passed: boolean;
  latencyMs: number;
  cost: number;
  /** Usable context window (tokens) the adaptive runtime planned against. */
  contextWindow?: number;
  /** Automatic continuations used (adaptive low-context runs). */
  resumes?: number;
  /** Mid-run compactions performed. */
  compactions?: number;
  /** Context-pressure escalations to a bigger-window model. */
  escalations?: number;
}

/** W1-m residual (2026-12-20): agent-written verify targets were
 * read whole unbounded (fifo blocked the eval, huge file OOM'd).
 * Cap PROVISIONAL; oversize/non-file/missing reads as empty, so the
 * task simply fails its check — never a crash, never a false pass. */
export const EVAL_FILE_MAX_BYTES = 1024 * 1024;

function readEvalText(p: string): string {
  const r = readTextFileBounded(p, EVAL_FILE_MAX_BYTES);
  return r.ok ? r.text : "";
}

/** A comprehensive set of real coding tasks covering multiple languages and patterns. */
export const EVAL_TASKS: EvalTask[] = [
  // --- Python basics ---
  {
    name: "hello-function",
    prompt: "Write a Python function hello() that prints 'Hello, World!' and call it under __main__.",
    verify: (cwd) => {
      const p = join(cwd, "hello.py");
      return existsSync(p) && /print\(/.test(readEvalText(p));
    },
  },
  {
    name: "sum-function",
    prompt: "Write a Python function add(a, b) that returns a + b. Save it in add.py.",
    verify: (cwd) => {
      const p = join(cwd, "add.py");
      return existsSync(p) && /def add\(/.test(readEvalText(p));
    },
  },
  {
    name: "factorial",
    prompt: "Write a Python function factorial(n) that returns n! using recursion. Save in math_utils.py.",
    verify: (cwd) => {
      const p = join(cwd, "math_utils.py");
      return existsSync(p) && /def factorial\(/.test(readEvalText(p));
    },
  },
  {
    name: "fibonacci",
    prompt: "Write a Python function fibonacci(n) that returns the n-th Fibonacci number. Save in fib.py.",
    verify: (cwd) => {
      const p = join(cwd, "fib.py");
      return existsSync(p) && /def fibonacci\(/.test(readEvalText(p));
    },
  },
  {
    name: "reverse-string",
    prompt: "Write a Python function reverse_string(s) that returns the reversed string. Save in strings.py.",
    verify: (cwd) => {
      const p = join(cwd, "strings.py");
      return existsSync(p) && /def reverse_string\(/.test(readEvalText(p));
    },
  },
  {
    name: "palindrome",
    prompt: "Write a Python function is_palindrome(s) that returns True if s reads the same forwards and backwards. Save in strings.py.",
    verify: (cwd) => {
      const p = join(cwd, "strings.py");
      if (!existsSync(p)) return false;
      const txt = readEvalText(p);
      return /def is_palindrome\(/.test(txt);
    },
  },
  {
    name: "list-max",
    prompt: "Write a Python function find_max(lst) that returns the maximum value in a list without using max(). Save in list_ops.py.",
    verify: (cwd) => {
      const p = join(cwd, "list_ops.py");
      return existsSync(p) && /def find_max\(/.test(readEvalText(p));
    },
  },
  {
    name: "count-vowels",
    prompt: "Write a Python function count_vowels(s) that returns the number of vowels (a,e,i,o,u) in a string. Save in strings.py.",
    verify: (cwd) => {
      const p = join(cwd, "strings.py");
      if (!existsSync(p)) return false;
      return /def count_vowels\(/.test(readEvalText(p));
    },
  },
  // --- HTML/CSS ---
  {
    name: "html-page",
    prompt: "Create an index.html page with a <h1>Hello</h1> heading.",
    verify: (cwd) => {
      const p = join(cwd, "index.html");
      return existsSync(p) && /<h1>hello<\/h1>/i.test(readEvalText(p));
    },
  },
  {
    name: "html-form",
    prompt: "Create an index.html with a form containing a text input and a submit button.",
    verify: (cwd) => {
      const p = join(cwd, "index.html");
      if (!existsSync(p)) return false;
      const txt = readEvalText(p);
      return /<form/i.test(txt) && /<input/i.test(txt) && /submit/i.test(txt);
    },
  },
  {
    name: "css-styled-box",
    prompt: "Create a box.html file with a div that has inline style background-color red and dimensions 200x200.",
    verify: (cwd) => {
      const p = join(cwd, "box.html");
      if (!existsSync(p)) return false;
      const txt = readEvalText(p);
      return /<div/i.test(txt) && /red/i.test(txt) && /200/i.test(txt);
    },
  },
  // --- JavaScript ---
  {
    name: "js-hello",
    prompt: "Write a JavaScript function hello() that returns 'Hello, World!'. Save in hello.js.",
    verify: (cwd) => {
      const p = join(cwd, "hello.js");
      return existsSync(p) && /function hello\(/.test(readEvalText(p));
    },
  },
  {
    name: "js-array-sum",
    prompt: "Write a JavaScript function sumArray(arr) that returns the sum of all elements. Save in arrays.js.",
    verify: (cwd) => {
      const p = join(cwd, "arrays.js");
      return existsSync(p) && /function sumArray\(/.test(readEvalText(p));
    },
  },
  {
    name: "js-filter-even",
    prompt: "Write a JavaScript function filterEven(arr) that returns only even numbers from the array. Save in arrays.js.",
    verify: (cwd) => {
      const p = join(cwd, "arrays.js");
      if (!existsSync(p)) return false;
      return /function filterEven\(/.test(readEvalText(p));
    },
  },
  // --- TypeScript ---
  {
    name: "ts-interface",
    prompt: "Write a TypeScript file types.ts defining an interface User with properties: id (number), name (string), email (string).",
    verify: (cwd) => {
      const p = join(cwd, "types.ts");
      if (!existsSync(p)) return false;
      const txt = readEvalText(p);
      return /interface User/i.test(txt) && /id.*number/i.test(txt) && /name.*string/i.test(txt);
    },
  },
  // --- Bug fix tasks ---
  {
    name: "fix-missing-print",
    prompt: "The file hello.py contains a function hello() but it doesn't print anything. Fix it so it prints 'Hello, World!'.",
    seed: {
      "hello.py": "def hello():\n    pass\n\nif __name__ == \"__main__\":\n    hello()\n",
    },
    verify: (cwd) => {
      const p = join(cwd, "hello.py");
      if (!existsSync(p)) return false;
      return /print.*hello/i.test(readEvalText(p));
    },
  },
  {
    name: "fix-off-by-one",
    prompt: "The file range.py has a function get_range(n) that returns range(0, n-1) but should return range(0, n). Fix the off-by-one bug.",
    seed: {
      "range.py": "def get_range(n):\n    return range(0, n - 1)\n",
    },
    verify: (cwd) => {
      const p = join(cwd, "range.py");
      if (!existsSync(p)) return false;
      return /range\(0,\s*n\)/.test(readEvalText(p));
    },
  },
  // --- File I/O ---
  {
    name: "write-readme",
    prompt: "Create a README.md file with the title '# My Project' and a short description.",
    verify: (cwd) => {
      const p = join(cwd, "README.md");
      return existsSync(p) && /^#\s+My Project/i.test(readEvalText(p));
    },
  },
  // --- JSON ---
  {
    name: "json-config",
    prompt: "Create a config.json file with a JSON object containing 'name' and 'version' keys.",
    verify: (cwd) => {
      const p = join(cwd, "config.json");
      if (!existsSync(p)) return false;
      try {
        const obj = JSON.parse(readEvalText(p));
        return typeof obj === "object" && "name" in obj && "version" in obj;
      } catch { return false; }
    },
  },
  // --- Algorithm ---
  {
    name: "bubble-sort",
    prompt: "Write a Python function bubble_sort(arr) that sorts a list in ascending order using bubble sort. Save in sort.py.",
    verify: (cwd) => {
      const p = join(cwd, "sort.py");
      return existsSync(p) && /def bubble_sort\(/.test(readEvalText(p));
    },
  },
  {
    name: "binary-search",
    prompt: "Write a Python function binary_search(arr, target) that returns the index of target or -1. Save in search.py.",
    verify: (cwd) => {
      const p = join(cwd, "search.py");
      return existsSync(p) && /def binary_search\(/.test(readEvalText(p));
    },
  },
];

/** Enumerate the unique models configured for the agent roles. */
export function configuredModels(config: RaConfig): string[] {
  const set = new Set<string>();
  if (config.model) set.add(config.model);
  if (config.small_model) set.add(config.small_model);
  for (const role of Object.values(config.agent ?? {})) {
    if (role.model) set.add(role.model);
  }
  return [...set];
}

/** Run one task against one model in a fresh temp dir. */
export async function runEvalTask(
  task: EvalTask,
  model: string,
  config: RaConfig,
  env: Record<string, string>,
): Promise<EvalResult> {
  const cwd = mkdtempSync(join(tmpdir(), "ra-eval-"));
  const ctx: ToolContext = { cwd };
  for (const [file, body] of Object.entries(task.seed ?? {})) {
    writeFileSync(join(cwd, file), body, "utf-8");
  }
  const before = loadUsage();
  const t0 = Date.now();
  let passed = false;
  let context: TaskResult["context"];
  try {
    // Force the model by overriding the ptah role assignment, the tier table,
    // and the capability router — any of the three would otherwise silently
    // replace the model under test and misattribute the results.
    const cfg: RaConfig = {
      ...config,
      agent: { ...config.agent, ptah: { model } },
      capability_router: { ...config.capability_router, enabled: false },
    } as RaConfig;
    (cfg as RaConfig & { tier_models?: Record<string, string> }).tier_models = {
      meta: model, light: model, heavy: model, code: model,
    };
    const result = await runTaskAgent("ptah", task.prompt, cfg, ctx, env, 6);
    context = result.context;
    passed = task.verify(cwd);
  } catch {
    passed = false;
  }
  const latencyMs = Date.now() - t0;
  const after = loadUsage();
  // Cost delta for this run (approximate: any new usage since before).
  let cost = 0;
  for (const [m, u] of Object.entries(after)) {
    const prev = before[m];
    const inDelta = u.inputTokens - (prev?.inputTokens ?? 0);
    const outDelta = u.outputTokens - (prev?.outputTokens ?? 0);
    if (inDelta > 0 || outDelta > 0) cost += estimateCost(m, inDelta, outDelta);
  }
  rmSync(cwd, { recursive: true, force: true });
  return {
    task: task.name, model, passed, latencyMs, cost,
    contextWindow: context?.windowTokens,
    resumes: context?.resumes,
    compactions: context?.compactions,
    escalations: context?.escalations,
  };
}

/** Run all tasks against all configured models (or a `--model` subset). */
export async function runEval(
  config: RaConfig,
  env: Record<string, string>,
  tasks: EvalTask[] = EVAL_TASKS,
  modelFilter?: string,
): Promise<EvalResult[]> {
  let models = configuredModels(config);
  if (modelFilter) {
    models = models.filter((m) => m === modelFilter || m.endsWith(`/${modelFilter}`) || m.includes(modelFilter));
    if (!models.length) models = [modelFilter]; // allow sweeping an unconfigured id
  }
  const results: EvalResult[] = [];
  for (const model of models) {
    for (const task of tasks) {
      results.push(await runEvalTask(task, model, config, env));
    }
  }
  return results;
}

/** W1-m render bounds (PROVISIONAL, 2026-12-21): model/task
 * rendered whole per row and again in the pass-rate summary —
 * 100 results x 50K-char model+task rendered 10,054,030 chars.
 * Identifier cap 512 / row cap 1,000 mirror prior render caps;
 * truncation/omission named, normal results byte-identical,
 * already-marked cells un-re-truncated. Summary counts still
 * aggregate every result, only its rendered rows are capped. */
export const EVAL_RENDER_ID_MAX_CHARS = 512;
export const EVAL_RENDER_ROWS_MAX = 1_000;
const EVAL_RENDER_TRUNCATED_RE = /… \[(?:model|task) truncated in eval render: \d+ chars exceeds the \d+-char cap\]$/;
function boundEvalRenderCell(text: string, label: string): string {
  if (typeof text !== "string") return String(text ?? "");
  if (text.length <= EVAL_RENDER_ID_MAX_CHARS || EVAL_RENDER_TRUNCATED_RE.test(text)) return text;
  return `${text.slice(0, EVAL_RENDER_ID_MAX_CHARS)}… [${label} truncated in eval render: ${text.length} chars exceeds the ${EVAL_RENDER_ID_MAX_CHARS}-char cap]`;
}

/** Format eval results as a table (ctx = window·continuations·compactions·escalations). */
export function formatEvalResults(results: EvalResult[]): string {
  if (!results.length) return "No eval results.";
  const lines = [`${BRAND.proseName} eval`, "model | task | pass | latency | cost | ctx"];
  const fmtK = (n?: number) => (n == null || !Number.isFinite(n) ? "-" : n >= 1024 ? `${Math.round(n / 1024)}K` : String(n));
  const shown = results.slice(0, EVAL_RENDER_ROWS_MAX);
  for (const r of shown) {
    const ctx = `${fmtK(r.contextWindow)}·${r.resumes ?? 0}r·${r.compactions ?? 0}c·${r.escalations ?? 0}e`;
    const latency = Number.isFinite(r.latencyMs) ? r.latencyMs : 0;
    const cost = Number.isFinite(r.cost) ? r.cost : 0;
    lines.push(`${boundEvalRenderCell(r.model, "model")} | ${boundEvalRenderCell(r.task, "task")} | ${r.passed ? "✓" : "✗"} | ${latency}ms | $${cost.toFixed(6)} | ${ctx}`);
  }
  if (results.length > shown.length) lines.push(`  Showing ${shown.length} of ${results.length} results (${results.length - shown.length} more omitted in eval render: exceeds the ${EVAL_RENDER_ROWS_MAX}-row cap).`);
  const byModel = new Map<string, EvalResult[]>();
  for (const r of results) {
    if (!byModel.has(r.model)) byModel.set(r.model, []);
    byModel.get(r.model)!.push(r);
  }
  lines.push("");
  lines.push("pass rate by model:");
  const models = [...byModel.entries()];
  for (const [model, rs] of models.slice(0, EVAL_RENDER_ROWS_MAX)) {
    const pass = rs.filter((r) => r.passed).length;
    const resumes = rs.reduce((s, r) => s + (r.resumes ?? 0), 0);
    const esc = rs.reduce((s, r) => s + (r.escalations ?? 0), 0);
    lines.push(`  ${boundEvalRenderCell(model, "model")}: ${pass}/${rs.length} (${((pass / rs.length) * 100).toFixed(0)}%) · continuations ${resumes} · escalations ${esc}`);
  }
  if (models.length > EVAL_RENDER_ROWS_MAX) lines.push(`  Showing ${EVAL_RENDER_ROWS_MAX} of ${models.length} models (${models.length - EVAL_RENDER_ROWS_MAX} more omitted in eval render: exceeds the ${EVAL_RENDER_ROWS_MAX}-row cap).`);
  return lines.join("\n");
}

/** Convenience: load config + env and run the eval (optionally one model). */
export async function runEvalCli(modelFilter?: string): Promise<string> {
  const { loadRaConfig } = await import("../../anubis/src/config.ts");
  const config = loadRaConfig(ANUBIS_HOME);
  const env = loadEnv(ANUBIS_HOME);
  const results = await runEval(config, env, EVAL_TASKS, modelFilter);
  return formatEvalResults(results);
}
