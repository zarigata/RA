// Ponytail reuse-ladder A/B (P4.11). Measures RA's reuse-first builder
// layer (ra/src/legion/reuse-ladder.ts — own text, ladder concept
// credited to DietrichGebert/ponytail, MIT) on the eval task set:
// lines written, tokens, cost, time, pass rate — layer on vs off.
//
// Live mode needs a reachable model endpoint. When none answers, the
// harness runs dry: it reports the exact prompt-size delta per task
// and parks the live run with its unblock (see RESULTS.md). No paid
// API is ever called from here without the director's word — live
// mode uses only the already-configured RA endpoints.
//
//   bun benchmarks/ponytail-ab.ts [--model <id>] [--limit N] [--json]

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { estimateCost, loadUsage } from "../anubis/src/cost.ts";
import { loadRaConfig, type RaConfig } from "../anubis/src/config.ts";
import { loadEnv } from "../anubis/src/env.ts";
import { runTaskAgent } from "../ra/src/agent.ts";
import { EVAL_TASKS, configuredModels, type EvalTask } from "../ra/src/eval.ts";
import { applyReuseLadder } from "../ra/src/legion/reuse-ladder.ts";

export interface AbTaskVariant {
  task: EvalTask;
  variant: "off" | "on";
  prompt: string;
}

export function buildAbTasks(tasks: EvalTask[]): AbTaskVariant[] {
  const out: AbTaskVariant[] = [];
  for (const task of tasks) {
    out.push({ task, variant: "off", prompt: task.prompt });
    out.push({ task, variant: "on", prompt: applyReuseLadder(task.prompt, { enabled: true }) });
  }
  return out;
}

export interface AbRunResult {
  task: string;
  variant: "off" | "on";
  passed: boolean;
  latencyMs: number;
  lines: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
}

export interface AbSummary {
  variant: "off" | "on";
  tasks: number;
  passed: number;
  passRate: number;
  totalLines: number;
  totalTokens: number;
  totalCostUsd: number;
  totalMs: number;
}

export function summarizeAb(results: AbRunResult[]): AbSummary[] {
  return (["off", "on"] as const).map((variant) => {
    const rs = results.filter((r) => r.variant === variant);
    return {
      variant,
      tasks: rs.length,
      passed: rs.filter((r) => r.passed).length,
      passRate: rs.length ? rs.filter((r) => r.passed).length / rs.length : 0,
      totalLines: rs.reduce((s, r) => s + r.lines, 0),
      totalTokens: rs.reduce((s, r) => s + r.tokensIn + r.tokensOut, 0),
      totalCostUsd: rs.reduce((s, r) => s + r.costUsd, 0),
      totalMs: rs.reduce((s, r) => s + r.latencyMs, 0),
    };
  });
}

function countLines(cwd: string): number {
  let total = 0;
  const walk = (dir: string) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else total += readFileSync(p, "utf-8").split("\n").length;
    }
  };
  walk(cwd);
  return total;
}

async function runVariant(v: AbTaskVariant, model: string, config: RaConfig, env: Record<string, string>): Promise<AbRunResult> {
  const cwd = mkdtempSync(join(tmpdir(), "ra-ab-"));
  for (const [file, body] of Object.entries(v.task.seed ?? {})) writeFileSync(join(cwd, file), body, "utf-8");
  const seedLines = countLines(cwd);
  const before = loadUsage();
  const t0 = Date.now();
  let passed = false;
  try {
    const cfg: RaConfig = {
      ...config,
      agent: { ...config.agent, ptah: { model } },
      capability_router: { ...config.capability_router, enabled: false },
    } as RaConfig;
    (cfg as RaConfig & { tier_models?: Record<string, string> }).tier_models = { meta: model, light: model, heavy: model, code: model };
    await runTaskAgent("ptah", v.prompt, cfg, { cwd }, env, 6);
    passed = v.task.verify(cwd);
  } catch {
    passed = false;
  }
  const after = loadUsage();
  let tokensIn = 0;
  let tokensOut = 0;
  let costUsd = 0;
  for (const [m, u] of Object.entries(after)) {
    const prev = before[m];
    const inD = u.inputTokens - (prev?.inputTokens ?? 0);
    const outD = u.outputTokens - (prev?.outputTokens ?? 0);
    if (inD > 0 || outD > 0) {
      tokensIn += inD;
      tokensOut += outD;
      costUsd += estimateCost(m, inD, outD);
    }
  }
  const lines = Math.max(0, countLines(cwd) - seedLines);
  rmSync(cwd, { recursive: true, force: true });
  return { task: v.task.name, variant: v.variant, passed, latencyMs: Date.now() - t0, lines, tokensIn, tokensOut, costUsd };
}

/** Probe configured Ollama-style endpoints; returns the first that answers. */
export async function probeEndpoint(env: Record<string, string>): Promise<string | null> {
  const candidates = [env.OLLAMA_LAN_URL, env.OLLAMA_URL, "http://127.0.0.1:11434"].filter(Boolean) as string[];
  for (const base of candidates) {
    try {
      const res = await fetch(`${base.replace(/\/$/, "")}/api/tags`, { signal: AbortSignal.timeout(2500) });
      if (res.ok) return base;
    } catch {
      /* unreachable: try the next */
    }
  }
  return null;
}

export function dryRunReport(tasks: EvalTask[]): { task: string; promptCharsOff: number; promptCharsOn: number; deltaTokensEst: number }[] {
  return buildAbTasks(tasks)
    .filter((v) => v.variant === "on")
    .map((v) => ({
      task: v.task.name,
      promptCharsOff: v.task.prompt.length,
      promptCharsOn: v.prompt.length,
      deltaTokensEst: Math.ceil((v.prompt.length - v.task.prompt.length) / 4),
    }));
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const limitIdx = args.indexOf("--limit");
  const limit = limitIdx >= 0 ? Number(args[limitIdx + 1]) : EVAL_TASKS.length;
  const modelIdx = args.indexOf("--model");
  const env = loadEnv();
  const endpoint = await probeEndpoint(env);
  const tasks = EVAL_TASKS.slice(0, limit);
  if (!endpoint) {
    const dry = dryRunReport(tasks);
    const out = {
      mode: "dry-run",
      reason: "no model endpoint reachable (Ollama probe failed on LAN + localhost)",
      unblock: "make an Ollama endpoint reachable from this VM (OLLAMA_LAN_URL in anubis/.env) or approve the parked paid ask in benchmarks/RESULTS.md, then: bun benchmarks/ponytail-ab.ts",
      ladderPromptDeltaTokensEst: dry[0]?.deltaTokensEst ?? 0,
      tasks: dry,
    };
    console.log(asJson ? JSON.stringify(out, null, 2) : `Ponytail A/B dry-run: no endpoint reachable. Ladder adds ~${out.ladderPromptDeltaTokensEst} prompt tokens/task across ${dry.length} tasks. Live run parked — unblock: ${out.unblock}`);
    process.exit(0);
  }
  const config = loadRaConfig();
  const model = modelIdx >= 0 ? args[modelIdx + 1]! : configuredModels(config)[0]!;
  const results: AbRunResult[] = [];
  for (const v of buildAbTasks(tasks)) {
    results.push(await runVariant(v, model, config, env));
    console.log(`${v.variant} ${v.task.name}: ${results[results.length - 1]!.passed ? "PASS" : "FAIL"}`);
  }
  const summary = summarizeAb(results);
  const verdict =
    summary[1]!.passRate >= summary[0]!.passRate && summary[1]!.totalLines < summary[0]!.totalLines
      ? "ladder earns default-on (pass rate held, fewer lines)"
      : "ladder does not earn default-on yet";
  console.log(asJson ? JSON.stringify({ mode: "live", endpoint, model, results, summary, verdict }, null, 2) : `A/B done: ${JSON.stringify(summary)}\nVerdict: ${verdict}`);
  if (existsSync("benchmarks")) writeFileSync("benchmarks/ponytail-ab-results.json", JSON.stringify({ endpoint, model, results, summary, verdict }, null, 2));
}
