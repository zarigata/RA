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


/** PROVISIONAL hostile-entry caps (W1-m 2026-12-26). */
export const LEGION_RUN_TASK_CHARS_MAX = 32_768;
export const LEGION_RUN_PROVIDERS_MAX = 256;
const PATH_CHARS_MAX = 8_192;
const TOKENS_MAX = 1e12;
const COST_USD_MAX = 1e9;

/** Read one field; a throwing getter/Proxy trap reads absent for
 *  that field only, never raw-throws out of the entry point. */
function readField(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== "object") return undefined;
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function isRecordLike(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function boundedString(v: unknown, max: number): string | undefined {
  return typeof v === "string" && v.length > 0 && v.length <= max ? v : undefined;
}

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
  // W1-m: a hostile/junk record or traversal id (`../escape`)
  // previously wrote outside the runs dir; refuse by name, and
  // serialise before touching disk so a hostile getter leaves
  // no partial file.
  if (!isRecordLike(record)) throw new Error("legion run record must be an object");
  const id = readField(record, "id");
  if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) || id.includes("..")) {
    throw new Error("legion run record id must be a safe file name");
  }
  const runsDir = boundedString(dir, PATH_CHARS_MAX);
  if (!runsDir) throw new Error("legion run record dir must be a non-empty string");
  let body: string;
  try {
    body = JSON.stringify(record, null, 2) + "\n";
  } catch {
    throw new Error("legion run record is not serialisable");
  }
  mkdirSync(runsDir, { recursive: true });
  const path = join(runsDir, `${id}.json`);
  writeFileSync(path, body);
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
  // W1-m: snapshot providers through guarded reads — hostile
  // config/entry/options getters deny by name instead of raw
  // throws, junk apiKey/baseURL types read absent, the scan and
  // the missing list are bounded, a throwing probe reads
  // unreachable.
  const rawProviders = readField(config, "provider");
  const providers = isRecordLike(rawProviders) ? rawProviders : {};
  let names: string[] = [];
  try {
    names = Object.keys(providers).slice(0, LEGION_RUN_PROVIDERS_MAX);
  } catch {
    names = [];
  }
  if (!names.length) {
    throw new LegionProviderError("ra legion run --live: no provider configured in ra.json — run `ra setup` or add a provider block (docs/PROVIDERS.md)");
  }
  const probeFn = typeof probe === "function" ? probe : defaultProbe;
  const missing: string[] = [];
  for (const name of names) {
    const label = name.slice(0, 64);
    const optsRaw = readField(readField(providers, name), "options");
    const opts = isRecordLike(optsRaw) ? optsRaw : {};
    const key = boundedString(readField(opts, "apiKey"), PATH_CHARS_MAX) ?? "";
    const m = /^\{env:([A-Z0-9_]+)\}$/.exec(key.trim());
    if (m) {
      if (boundedString(readField(env, m[1]!), PATH_CHARS_MAX)) return;
      missing.push(`${label} needs ${m[1]}`);
      continue;
    }
    if (key.trim()) return; // literal key: usable
    // Keyless: usable only when its baseURL resolves and answers.
    const rawBase = boundedString(readField(opts, "baseURL"), PATH_CHARS_MAX);
    const base = (rawBase ?? "").replace(/\{env:([A-Z0-9_]+)\}/g, (_s, v: string) => boundedString(readField(env, v), PATH_CHARS_MAX) ?? "");
    if (!base || base.includes("{env:")) {
      missing.push(`${label} baseURL unresolved (${(rawBase ?? "none").slice(0, 128)})`);
      continue;
    }
    let up = false;
    try {
      up = (await probeFn(base)) === true;
    } catch {
      up = false;
    }
    if (up) return;
    missing.push(`${label} unreachable at ${base.slice(0, 128)}`);
  }
  const shown = missing.slice(0, 32).join("; ");
  const rest = missing.length > 32 ? `; +${missing.length - 32} more` : "";
  throw new LegionProviderError(
    `ra legion run --live: no usable provider (${shown}${rest}) — enter the gateway token via Secure Vault, then export it for RA (docs/PROVIDERS.md)`,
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
  // W1-m: snapshot through guarded reads — hostile result getters
  // and junk output/prompt/model degrade to the labelled chars/4
  // estimate (never NaN), reported tokens/cost are capped, and a
  // throwing/junk estimator reads 0.
  const rawOutput = readField(result, "output");
  const output = typeof rawOutput === "string" ? rawOutput : "";
  const promptText = typeof prompt === "string" ? prompt : "";
  const modelName = boundedString(model, 512) ?? "";
  const reported = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(Math.ceil(v), TOKENS_MAX) : undefined;
  const price = (i: number, o: number): number => {
    try {
      const c = typeof estimateCost === "function" ? estimateCost(modelName, i, o) : 0;
      return typeof c === "number" && Number.isFinite(c) && c > 0 ? Math.min(c, COST_USD_MAX) : 0;
    } catch {
      return 0;
    }
  };
  const tokensIn = reported(readField(result, "tokensIn"));
  const tokensOut = reported(readField(result, "tokensOut"));
  if (tokensIn !== undefined && tokensOut !== undefined) {
    const rawCost = readField(result, "costUsd");
    const cost = typeof rawCost === "number" && Number.isFinite(rawCost) && rawCost > 0
      ? Math.min(rawCost, COST_USD_MAX)
      : price(tokensIn, tokensOut);
    return { text: output, tokensIn, tokensOut, costUsd: cost, tokensEstimated: readField(result, "tokensEstimated") === true };
  }
  const estIn = Math.ceil(promptText.length / 4);
  const estOut = Math.ceil(output.length / 4);
  return { text: output, tokensIn: estIn, tokensOut: estOut, costUsd: price(estIn, estOut), tokensEstimated: true };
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
  // W1-m: junk/oversize task truncates to the cap (runLegionTask
  // refuses oversize by name before planning); a hostile/junk
  // pack or tool list drops the pack scout, never raw-throws.
  const taskText = (typeof task === "string" ? task : "").slice(0, LEGION_RUN_TASK_CHARS_MAX);
  const tasks: LegionTask[] = [
    {
      id: "scout-glob",
      title: "scout: file inventory",
      role: "scout",
      tool: { name: "glob", args: { pattern: "**/*" } },
    },
  ];
  const scoutDeps = ["scout-glob"];
  const packTools = readField(pack, "tools");
  if (Array.isArray(packTools)) {
    let readToolName: string | undefined;
    try {
      for (const t of packTools.slice(0, 1024)) {
        if (readField(t, "class") !== "read") continue;
        readToolName = boundedString(readField(t, "name"), 256);
        if (readToolName) break;
      }
    } catch {
      readToolName = undefined;
    }
    if (readToolName) {
      tasks.push({
        id: "pack-scout",
        title: `pack scout: ${readToolName}`,
        role: "scout",
        tool: { name: readToolName, args: {} },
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
      prompt: `Plan how to complete this task. Name the files to touch, the change per file, and how to verify it. Keep the plan inside the scouted tree.\n\nTask: ${taskText}`,
      after: scoutDeps,
      budgetTokens: 40_000,
    },
    {
      id: "builder",
      title: "build the change",
      role: "builder",
      workClass: "volume",
      prompt: `Complete this task following the planner's plan (prior results). Make the smallest change that satisfies the task; verify with the project's tests when available.\n\nTask: ${taskText}`,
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
      prompt: `Verify the builder's work against the task (prior results name the worktree branch when one was used). State PASS or FAIL with the single strongest reason; name any test evidence you actually saw — never claim tests you did not run.\n\nTask: ${taskText}`,
      after: ["builder"],
      budgetTokens: 40_000,
    },
  );
  return tasks;
}

export async function runLegionTask(opts: LegionRunOptions): Promise<{ record: LegionRunRecord; exit: number; recordPath?: string }> {
  // W1-m snapshot: each option is read once through a guarded
  // read — required task/cwd refuse by name (oversize task
  // included), junk mode refuses instead of silently recording,
  // a hostile pack refuses by name, junk optional seams drop,
  // and the caller's object is never re-read, so mid-run
  // mutation cannot rewire task/cwd/writeRecord.
  if (!isRecordLike(opts)) throw new Error("legion run: task options must be an object");
  const task = boundedString(readField(opts, "task"), LEGION_RUN_TASK_CHARS_MAX);
  if (!task) throw new Error("legion run: task must be a non-empty string within the size cap");
  const cwd = boundedString(readField(opts, "cwd"), PATH_CHARS_MAX);
  if (!cwd) throw new Error("legion run: cwd must be a non-empty string");
  const rawMode = readField(opts, "mode");
  if (rawMode !== undefined && rawMode !== "recorded" && rawMode !== "live") {
    throw new Error('legion run: mode must be "recorded" or "live"');
  }
  const mode: "recorded" | "live" = rawMode === "live" ? "live" : "recorded";
  const rawPack = readField(opts, "pack");
  let pack: ProjectPack | undefined;
  let packName: string | undefined;
  if (rawPack !== undefined) {
    packName = boundedString(readField(rawPack, "name"), 256);
    if (!isRecordLike(rawPack) || !packName) throw new Error("legion run: pack must be a validated project pack");
    pack = rawPack as ProjectPack;
  }
  const rawBudget = readField(opts, "budgetTokens");
  const budgetTokens = typeof rawBudget === "number" && Number.isFinite(rawBudget) && rawBudget > 0
    ? Math.min(Math.floor(rawBudget), TOKENS_MAX) : undefined;
  const fn = <T,>(v: unknown): T | undefined => (typeof v === "function" ? (v as T) : undefined);
  const emitTree = fn<TreeEmitter>(readField(opts, "emitTree"));
  const runLlm = fn<LlmRunner>(readField(opts, "runLlm"));
  const probeProvider = fn<(url: string) => Promise<boolean>>(readField(opts, "probeProvider"));
  const now = fn<() => number>(readField(opts, "now"));
  const sleep = fn<(ms: number) => Promise<void>>(readField(opts, "sleep"));
  const onEvent = fn<(event: RunEvent) => void>(readField(opts, "onEvent"));
  const runsDir = boundedString(readField(opts, "runsDir"), PATH_CHARS_MAX);
  const writeRecord = readField(opts, "writeRecord") !== false;
  const rawLedger = readField(opts, "ledger");
  const ledger = isRecordLike(rawLedger) ? (rawLedger as LaneLedger) : undefined;
  const rawConfig = readField(opts, "config");
  const config = (isRecordLike(rawConfig) ? rawConfig : loadRaConfig(ANUBIS_HOME)) as RaConfig;
  const rawEnv = readField(opts, "env");
  const env = isRecordLike(rawEnv) ? (rawEnv as Record<string, string | undefined>) : undefined;
  if (mode === "live" && !runLlm) await assertLiveProvider(config, env, probeProvider);

  const runId = newRunId().replace(/^run-/, "legion-");
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const sink = onEvent ? createRunEventSink((line) => onEvent(JSON.parse(line) as RunEvent)) : undefined;
  const tasks = planLegionRun(task, pack);
  sink?.emit({ type: "run.start", runId, at: startedAt, task, cwd, stages: tasks.map((t) => t.id) });

  const configLegion = readField(config, "legion");
  const legionConfig = pack
    ? { ...packToLegionConfig(pack), ...(budgetTokens ? { projectBudgetTokens: budgetTokens } : {}) }
    : { ...(isRecordLike(configLegion) ? configLegion : {}), ...(budgetTokens ? { projectBudgetTokens: budgetTokens } : {}) };

  // P7: arm the provider gateway + evidence routing for this run.
  const intelligence = installIntelligencePolicy(config);
  const lead = new LegionLead({
    project: pack ? `legion-run-${packName}` : "legion-run",
    cwd: pack ? packRoot(pack) : cwd,
    config: legionConfig,
    runLlm: runLlm ?? (mode === "live" ? liveLegionLane(config) : recordedLlmLane()),
    emitTree,
    laneRouter: {
      ledger: ledger ?? sharedLaneLedger(config),
      estimatedTokens: mode === "recorded",
      ...(now ? { now } : {}),
      ...(sleep ? { sleep } : {}),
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
    task,
    mode,
    ...(pack ? { pack: packName } : {}),
    cwd,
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
  const recordPath = writeRecord ? saveLegionRunRecord(record, runsDir) : undefined;
  sink?.emit({
    type: "run.end", runId, at: record.endedAt, status: exit === EXIT.OK ? "completed" : "failed", exit,
    ms: Date.now() - t0, tokensIn: report.totals.tokensIn, tokensOut: report.totals.tokensOut, costUsd: report.totals.costUsd,
    filesWritten: report.results.flatMap((r) => r.artifacts),
    ...(exit === EXIT.OK ? {} : { error: denied ? "budget/lane denial (see step results)" : "subagent error (see step results)" }),
  });
  return { record, exit, recordPath };
}
