// `ra legion run` (live-readiness, 2026-12-05): run one Legion task
// from the CLI — the gap pilot-prep found (Legion was reachable only
// via pilot/workflows). The lead plans a fixed, honest shape for a
// free-text task: tool-first scout (glob + pack read tool when a pack
// is bound) → planner (leverage class) → builder (volume class,
// worktree-isolated, whole-tree scope claim) → verify (reviews the
// builder's return against the task). Usage-paced lane routing
// (router-lanes) decides every LLM spawn before budget reserve;
// scope claims, budgets, cache, and tree events are the lead's.
//
// Modes: recorded = recorded LLM lanes (chars/4 over real prompts,
// labelled; proves scheduling/budgets/claims, never live quality).
// live = the real agent runner per subagent; requires a configured
// provider whose credential env is present — absent, the run fails
// clean BEFORE anything spawns (exit 4, missing env named).
//
// Every run persists a record under ~/.ra/legion/runs/ (Board past
// tasks merge it) and posts tree events to the daemon when one is
// listening. Exit codes: 0 done · 1 subagent error · 4 provider
// missing · 5 budget/lane denial (docs/EXIT_CODES.md).

import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadRaConfig, type RaConfig } from "../../../anubis/src/config.ts";
import { EXIT } from "../exit-codes.ts";
import { probeLiveness } from "../liveness-probe.ts";
import { packRoot, packToLegionConfig, type ProjectPack } from "../packs/pack.ts";
import { ANUBIS_HOME } from "../paths.ts";
import { createRunEventSink, newRunId, type RunEvent } from "../run-events.ts";
import { sharedLaneLedger, type LaneLedger } from "../usage-lanes.ts";
import { sharedCapabilityRegistry } from "../agent.ts";
import { installIntelligencePolicy } from "../intelligence-config.ts";
import { sharedRoutingJournal } from "../routing-journal.ts";
import { LegionLead } from "./lead.ts";
import { recordedLlmLane } from "./recorded.ts";
import type { LegionRunReport, LegionTask, LlmRunner, TreeEmitter } from "./types.ts";

/** Live mode with no usable provider credential — exit 4. */
export class LegionProviderError extends Error {
  readonly exitCode = EXIT.PROVIDER;
  constructor(message: string) {
    super(message);
    this.name = "LegionProviderError";
  }
}

export interface LegionRunRecord {
  id: string;
  task: string;
  mode: "recorded" | "live";
  pack?: string;
  cwd: string;
  startedAt: string;
  endedAt: string;
  status: "completed" | "failed" | "denied";
  exit: number;
  totals: LegionRunReport["totals"];
  results: Array<{
    taskId: string;
    status: string;
    summary: string;
    artifacts: string[];
    tokensIn: number;
    tokensOut: number;
    costUsd: number;
    appendedTokensIn?: number;
    appendedTokensOut?: number;
    usageReportsAppended?: number;
    usageReportsIgnored?: number;
    tokensEstimated?: boolean;
    ms: number;
    model?: string;
    testStatus?: string;
    level?: string;
    routingId?: string;
  }>;
  handoffPath?: string;
}

export function legionRunsDir(): string {
  return join(homedir(), ".ra", "legion", "runs");
}

export function saveLegionRunRecord(record: LegionRunRecord, dir = legionRunsDir()): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${record.id}.json`);
  writeFileSync(path, JSON.stringify(record, null, 2) + "\n");
  return path;
}

/**
 * Live-mode provider gate: a configured provider is usable when its
 * apiKey is a literal, its `{env:VAR}` reference resolves, or it is
 * keyless with a loopback baseURL that actually answers (a keyless
 * ollama block pointing at a dead port is not a provider). Throws
 * LegionProviderError (exit 4) naming what is missing — the
 * feverdream token day state — before any spawn.
 */
export async function assertLiveProvider(
  config: RaConfig,
  env: Record<string, string | undefined> = process.env,
  probe: (url: string) => Promise<boolean> = defaultProbe,
): Promise<void> {
  const providers = (config as unknown as { provider?: Record<string, { options?: { apiKey?: string; baseURL?: string } }> }).provider ?? {};
  const names = Object.keys(providers);
  if (!names.length) {
    throw new LegionProviderError("ra legion run --live: no provider configured in ra.json — run `ra setup` or add a provider block (docs/PROVIDERS.md)");
  }
  const missing: string[] = [];
  for (const name of names) {
    const opts = providers[name]?.options ?? {};
    const key = opts.apiKey ?? "";
    const m = /^\{env:([A-Z0-9_]+)\}$/.exec(key.trim());
    if (m) {
      if (env[m[1]!]) return;
      missing.push(`${name} needs ${m[1]}`);
      continue;
    }
    if (key.trim()) return; // literal key: usable
    // Keyless: usable only when its baseURL resolves and answers.
    const base = (opts.baseURL ?? "").replace(/\{env:([A-Z0-9_]+)\}/g, (_s, v: string) => env[v] ?? "");
    if (!base || base.includes("{env:")) {
      missing.push(`${name} baseURL unresolved (${opts.baseURL ?? "none"})`);
      continue;
    }
    if (await probe(base)) return;
    missing.push(`${name} unreachable at ${base}`);
  }
  throw new LegionProviderError(
    `ra legion run --live: no usable provider (${missing.join("; ")}) — enter the gateway token via Secure Vault, then export it for RA (docs/PROVIDERS.md)`,
  );
}

async function defaultProbe(url: string): Promise<boolean> {
  // Any HTTP answer means something is listening; the shared probe
  // bounds the exchange and cancels the unread body (W1-m residual).
  return (await probeLiveness(url, { timeoutMs: 1500 })).up;
}

/**
 * Usage for one live subagent run (ROADMAP 509): the agent runner's
 * own reconciled totals (every chat + nested subagents appended)
 * win; chars/4 over prompt+output is only the fallback when the
 * runner reported nothing, and is labelled estimated. The old lane
 * always used chars/4, so intermediate and nested spend was
 * invisible in Legion run totals.
 */
export function usageFromTaskResult(
  result: { output: string; tokensIn?: number; tokensOut?: number; costUsd?: number; tokensEstimated?: boolean },
  prompt: string,
  model: string,
  estimateCost: (model: string, tokensIn: number, tokensOut: number) => number,
): { text: string; tokensIn: number; tokensOut: number; costUsd: number; tokensEstimated: boolean } {
  const reported = (v: number | undefined) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.ceil(v) : undefined);
  const tokensIn = reported(result.tokensIn);
  const tokensOut = reported(result.tokensOut);
  if (tokensIn !== undefined && tokensOut !== undefined) {
    const cost = typeof result.costUsd === "number" && Number.isFinite(result.costUsd) && result.costUsd > 0
      ? result.costUsd
      : estimateCost(model, tokensIn, tokensOut);
    return { text: result.output, tokensIn, tokensOut, costUsd: cost, tokensEstimated: result.tokensEstimated ?? false };
  }
  const estIn = Math.ceil(prompt.length / 4);
  const estOut = Math.ceil(result.output.length / 4);
  return { text: result.output, tokensIn: estIn, tokensOut: estOut, costUsd: estimateCost(model, estIn, estOut), tokensEstimated: true };
}

/** Live LLM lane: Legion tasks through the real agent runner. */
function liveLegionLane(config: RaConfig): LlmRunner {
  const roleMap: Record<string, string> = { scout: "scout", builder: "general", critic: "general", verify: "general", docs: "general", planner: "general" };
  return async ({ task, model, prompt, cwd }) => {
    const { runTaskAgent } = await import("../agent.ts");
    const { loadEnv } = await import("../../../anubis/src/env.ts");
    const role = roleMap[task.role] ?? "general";
    const cfg: RaConfig = { ...config, agent: { ...config.agent, [role]: { ...config.agent?.[role], model } } };
    const result = await runTaskAgent(role, prompt, cfg, { cwd }, loadEnv(ANUBIS_HOME), { toolRole: task.role });
    const { estimateCost } = await import("../../../anubis/src/cost.ts");
    return usageFromTaskResult(result, prompt, model, estimateCost);
  };
}

export interface LegionRunOptions {
  task: string;
  cwd: string;
  pack?: ProjectPack;
  mode?: "recorded" | "live";
  budgetTokens?: number;
  emitTree?: TreeEmitter;
  runsDir?: string;
  /** Test seams. */
  runLlm?: LlmRunner;
  ledger?: LaneLedger;
  config?: RaConfig;
  env?: Record<string, string | undefined>;
  /** Keyless-provider reachability probe seam (tests). */
  probeProvider?: (url: string) => Promise<boolean>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** NDJSON event sink (CLI --format ndjson). */
  onEvent?: (event: RunEvent) => void;
  writeRecord?: boolean;
}

/** The fixed plan for a free-text task (tool-first, then leverage→volume). */
export function planLegionRun(task: string, pack?: ProjectPack): LegionTask[] {
  const tasks: LegionTask[] = [
    {
      id: "scout-glob",
      title: "scout: file inventory",
      role: "scout",
      tool: { name: "glob", args: { pattern: "**/*" } },
    },
  ];
  const scoutDeps = ["scout-glob"];
  if (pack) {
    const readTool = pack.tools.find((t) => t.class === "read");
    if (readTool) {
      tasks.push({
        id: "pack-scout",
        title: `pack scout: ${readTool.name}`,
        role: "scout",
        tool: { name: readTool.name, args: {} },
      });
      scoutDeps.push("pack-scout");
    }
  }
  tasks.push(
    {
      id: "planner",
      title: "plan the task",
      role: "planner",
      workClass: "leverage",
      prompt: `Plan how to complete this task. Name the files to touch, the change per file, and how to verify it. Keep the plan inside the scouted tree.\n\nTask: ${task}`,
      after: scoutDeps,
      budgetTokens: 40_000,
    },
    {
      id: "builder",
      title: "build the change",
      role: "builder",
      workClass: "volume",
      prompt: `Complete this task following the planner's plan (prior results). Make the smallest change that satisfies the task; verify with the project's tests when available.\n\nTask: ${task}`,
      scopes: ["."],
      write: true,
      after: ["planner"],
      budgetTokens: 120_000,
    },
    {
      id: "verify",
      title: "verify against the task",
      role: "verify",
      workClass: "volume",
      prompt: `Verify the builder's work against the task (prior results name the worktree branch when one was used). State PASS or FAIL with the single strongest reason; name any test evidence you actually saw — never claim tests you did not run.\n\nTask: ${task}`,
      after: ["builder"],
      budgetTokens: 40_000,
    },
  );
  return tasks;
}

export async function runLegionTask(opts: LegionRunOptions): Promise<{ record: LegionRunRecord; exit: number; recordPath?: string }> {
  const mode = opts.mode ?? "recorded";
  const config = opts.config ?? loadRaConfig(ANUBIS_HOME);
  if (mode === "live" && !opts.runLlm) await assertLiveProvider(config, opts.env, opts.probeProvider);

  const runId = newRunId().replace(/^run-/, "legion-");
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const sink = opts.onEvent ? createRunEventSink((line) => opts.onEvent!(JSON.parse(line) as RunEvent)) : undefined;
  const tasks = planLegionRun(opts.task, opts.pack);
  sink?.emit({ type: "run.start", runId, at: startedAt, task: opts.task, cwd: opts.cwd, stages: tasks.map((t) => t.id) });

  const legionConfig = opts.pack
    ? { ...packToLegionConfig(opts.pack), ...(opts.budgetTokens ? { projectBudgetTokens: opts.budgetTokens } : {}) }
    : { ...(((config as unknown as Record<string, unknown>).legion as Record<string, unknown> | undefined) ?? {}), ...(opts.budgetTokens ? { projectBudgetTokens: opts.budgetTokens } : {}) };

  // P7: arm the provider gateway + evidence routing for this run.
  const intelligence = installIntelligencePolicy(config);
  const lead = new LegionLead({
    project: opts.pack ? `legion-run-${opts.pack.name}` : "legion-run",
    cwd: opts.pack ? packRoot(opts.pack) : opts.cwd,
    config: legionConfig,
    runLlm: opts.runLlm ?? (mode === "live" ? liveLegionLane(config) : recordedLlmLane()),
    emitTree: opts.emitTree,
    laneRouter: {
      ledger: opts.ledger ?? sharedLaneLedger(config),
      estimatedTokens: mode === "recorded",
      ...(opts.now ? { now: opts.now } : {}),
      ...(opts.sleep ? { sleep: opts.sleep } : {}),
    },
    intelligence: {
      resolved: intelligence,
      config,
      registry: sharedCapabilityRegistry(),
      journal: sharedRoutingJournal(),
    },
  });

  const report = await lead.run(tasks);
  const denied = report.totals.denied > 0;
  const errored = report.results.some((r) => r.status === "error");
  const exit = denied ? EXIT.BUDGET : errored ? EXIT.RUNTIME : EXIT.OK;
  const status = denied ? "denied" : errored ? "failed" : "completed";

  for (const r of report.results) {
    const t = tasks.find((x) => x.id === r.taskId);
    if (t?.tool) sink?.emit({ type: "step.tool", runId, at: new Date().toISOString(), stage: r.taskId, step: 0, tool: t.tool.name, status: r.status === "done" ? "done" : "error" });
    sink?.emit({
      type: "step.done", runId, at: new Date().toISOString(), stage: r.taskId, model: r.model ?? (t?.tool ? `tool:${t.tool.name}` : "recorded"),
      status: r.status === "done" ? "done" : "failed", ms: r.ms, tokensIn: r.tokensIn, tokensOut: r.tokensOut, costUsd: r.costUsd,
    });
  }

  const record: LegionRunRecord = {
    id: runId,
    task: opts.task,
    mode,
    ...(opts.pack ? { pack: opts.pack.name } : {}),
    cwd: opts.cwd,
    startedAt,
    endedAt: new Date().toISOString(),
    status,
    exit,
    totals: report.totals,
    results: report.results.map((r) => ({
      taskId: r.taskId, status: r.status, summary: r.summary, artifacts: r.artifacts,
      tokensIn: r.tokensIn, tokensOut: r.tokensOut, costUsd: r.costUsd, ms: r.ms,
      ...(r.appendedTokensIn !== undefined ? { appendedTokensIn: r.appendedTokensIn, appendedTokensOut: r.appendedTokensOut, usageReportsAppended: r.usageReportsAppended, usageReportsIgnored: r.usageReportsIgnored } : {}),
      ...(r.tokensEstimated ? { tokensEstimated: true } : {}),
      ...(r.model ? { model: r.model } : {}), ...(r.testStatus ? { testStatus: r.testStatus } : {}),
      ...(r.level ? { level: r.level } : {}), ...(r.routingId ? { routingId: r.routingId } : {}),
    })),
    ...(report.handoffPath ? { handoffPath: report.handoffPath } : {}),
  };
  const recordPath = opts.writeRecord === false ? undefined : saveLegionRunRecord(record, opts.runsDir);
  sink?.emit({
    type: "run.end", runId, at: record.endedAt, status: exit === EXIT.OK ? "completed" : "failed", exit,
    ms: Date.now() - t0, tokensIn: report.totals.tokensIn, tokensOut: report.totals.tokensOut, costUsd: report.totals.costUsd,
    filesWritten: report.results.flatMap((r) => r.artifacts),
    ...(exit === EXIT.OK ? {} : { error: denied ? "budget/lane denial (see step results)" : "subagent error (see step results)" }),
  });
  return { record, exit, recordPath };
}
