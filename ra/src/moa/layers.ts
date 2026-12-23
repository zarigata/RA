// moa/layers.ts — Mixture-of-Agents 2.0 (ra.76).
// Layered fan-out per arXiv 2406.04692: layer 1 runs diverse PROPOSERS
// (cross-model: the same prompt on small-lan + cloud + local models), layer 2
// runs CRITICS that see every layer-1 output, then a synthesizer merges all.
// Cost-guarded: an estimate above the budget aborts before any tokens burn.

import { runTaskAgent, aggregateMoa, getActiveSubagentTracker, type TaskResult, type MoAResult } from "../agent.ts";
import { attributeUsage, emptyLaneUsage, laneForModel, type Lane, type LaneUsage } from "../lanes.ts";
import { withAgentRun, settledPool, currentScope, runSignal, runStats } from "../execution.ts";
import { estimateCost, isFree } from "../../../anubis/src/cost.ts";
import type { RaConfig } from "../../../anubis/src/config.ts";
import type { ToolContext } from "../tools/index.ts";
import { loadEnv } from "../../../anubis/src/env.ts";
import { candidateModels } from "../../../anubis/src/capability.ts";
import { ANUBIS_HOME } from "../paths.ts";
import { roleDisplayName } from "../../../anubis/src/ui.ts";
import { redact } from "../../../anubis/src/redact.ts";
import { TeamBoard } from "../teams/board.ts";
import { orderModelsByRoleFit, pickModelByRoleFit, resolveRunHarness } from "../harness/wiring.ts";
import { UsageError } from "../exit-codes.ts";
import { buildHookRuntime, daemonHookTreeEmitter, newHookSessionId, summarize } from "../hooks/index.ts";
import { attachToolCalls, collectToolCallEvent, sanitizeToolCalls, toolCallsFromError, type CollectedToolCall } from "../run-events.ts";
import { boundMoaProposals, boundMoaRenderId, boundMoaRenderLine, boundMoaRenderList, boundMoaRenderText, moaRenderArr, moaRenderNum, MOA_RENDER_ERROR_MAX_CHARS, MOA_RENDER_NOTE_MAX_CHARS, MOA_RENDER_NOTES_MAX, MOA_RENDER_ROWS_MAX, MOA_RENDER_SYNTHESIS_MAX_CHARS } from "../team.ts";

/** Rough token estimate (~4 chars/token) — same heuristic as cost.ts. */
const estTokens = (text: string): number => Math.ceil(text.length / 4);

// W1-m entry bounds (PROVISIONAL): every exported entry denies junk to
// defaults / clamps hostile numbers instead of raw TypeErrors or a
// silently disabled guard (NaN budget used to switch the cost cap off,
// NaN layers poisoned the plan). Named refusal stays where the path
// already throws named (unknown preset, usage errors, empty task).
const MOA_MODELS_MAX = 64;
const MOA_CRITICS_MAX = 16;
const MOA_BUDGET_USD_MAX = 1_000_000;
const MOA_AGREEMENT_OUTPUTS_MAX = 64;
const MOA_AGREEMENT_SCAN_CHARS_MAX = 65_536;
const MOA_ARGV_MAX = 256;
const MOA_TIMEOUT_SECONDS_MAX = 86_400;
const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const strList = (v: unknown, max: number): string[] | undefined =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0).slice(0, max) : undefined;
const finiteIn = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= min ? Math.min(v, max) : undefined;

export interface LayeredMoaOptions {
  layers?: number;
  /** Cross-model fan-out for layer 1 (overrides config/preset). */
  models?: string[];
  /** Layer-1 proposer agent role (default: general). */
  role?: string;
  /** Critic roles for layer 2 (default: maat, sekhmet). */
  critics?: string[];
  /** Hard cost ceiling in USD for the whole mixture run. */
  budgetUsd?: number;
  concurrency?: number;
  /** Named team preset from config (`teams:` in ra.json). */
  team?: string;
  /** Persist to a team board under ~/.ra/teams/<name>/ when set. */
  boardName?: string;
  /** Board storage root override (tests). */
  boardRoot?: string;
  onProgress?: (message: string) => void;
  /** Test seam: inject a fake synthesis. */
  synthesize?: (task: string, results: ProposalResult[], config: RaConfig) => Promise<string>;
  /** Test seam: inject a fake agent runner. */
  runAgent?: (role: string, task: string, config: RaConfig, ctx: ToolContext, env: Record<string, string>) => Promise<TaskResult>;
}

export interface ProposalResult extends MoAResult {
  layer: number;
  status: "completed" | "failed" | "cancelled";
  ms: number;
  /** Token counts for this card's run (P5.6): provider-reported usage
   *  when the run carried it, chars/4 estimate otherwise. */
  tokensIn: number;
  tokensOut: number;
  /** True when tokensIn/tokensOut are chars/4 estimates, not provider usage. */
  estimated: boolean;
  /** Feverdream lane this card ran on (P5.6 lane policy). */
  lane: Lane;
  /** Back-compat aliases of tokensIn/tokensOut (pre-P5.6 readers). */
  estTokensIn: number;
  estTokensOut: number;
  /** Cost derived from the token counts above (price-table estimate). */
  estCostUsd: number;
  error?: string;
  /** P11.2 residual: tool calls this card's agent actually executed,
   *  sanitized (redacted/capped). Absent when none ran — recorded
   *  lanes, hook-blocked cards and plain answers record none. */
  toolCalls?: CollectedToolCall[];
}

export interface LayeredMoaResult {
  status: "completed" | "partial" | "failed" | "cancelled";
  task: string;
  models: string[];
  critics: string[];
  layers: number;
  results: ProposalResult[];
  synthesis: string;
  agreement: AgreementReport;
  estimatedCostUsd: number;
  actualCostUsd: number;
  /** Token totals split by provenance (P5.6): measured = provider usage. */
  usage: { tokensIn: number; tokensOut: number; estimatedTokensIn: number; estimatedTokensOut: number; byLane: Record<Lane, LaneUsage> };
  error?: string;
  stats: ReturnType<typeof runStats>;
  boardPath?: string;
}

/** Hard error after partial MoA work (ROADMAP 803): carries the
 *  results completed before the throw so callers can attribute the
 *  models that actually ran. Pre-flight refusals (validation,
 *  budget, unknown model) stay plain Errors — no model ran. */
export class LayeredMoaError extends Error {
  readonly results: ProposalResult[];
  constructor(message: string, results: ProposalResult[]) {
    super(typeof message === "string" ? message : "Layered MoA failed");
    this.name = "LayeredMoaError";
    this.results = Array.isArray(results) ? results : [];
  }
}

// ---- pure planning + analysis ----

export interface LayerPlan {
  models: string[];
  role: string;
  critics: string[];
  layers: number;
  budgetUsd?: number;
}

/** Resolve the effective layer plan: flags > preset > moa config > defaults. */
export function resolveLayerPlan(config: RaConfig, options: LayeredMoaOptions = {}): LayerPlan {
  const cfg: Record<string, any> = isObj(config) ? config : {};
  const opts: Record<string, any> = isObj(options) ? options : {};
  const team = typeof opts.team === "string" && opts.team ? opts.team : undefined;
  const presetRaw = team && isObj(cfg.teams) ? cfg.teams[team] : undefined;
  if (team && !isObj(presetRaw)) throw new Error(`Unknown team preset: ${team} (configure it under teams: in ra.json)`);
  const preset: Record<string, any> = isObj(presetRaw) ? presetRaw : {};
  const moaCfg: Record<string, any> = isObj(cfg.moa) ? cfg.moa : {};
  const defaultModels = [...new Set([cfg.small_model ?? "ollama-lan/qwen3.8:latest", cfg.model]
    .filter((m): m is string => typeof m === "string" && m.length > 0))];
  const layersRaw = [opts.layers, preset.layers, moaCfg.layers].find((v) => typeof v === "number" && Number.isFinite(v));
  const budgetRaw = [opts.budgetUsd, preset.budget_usd, moaCfg.budget_usd]
    .map((v) => finiteIn(v, 0, MOA_BUDGET_USD_MAX)).find((v) => v !== undefined);
  const roleRaw = [opts.role, preset.role].find((v) => typeof v === "string" && v.length > 0);
  return {
    models: strList(opts.models, MOA_MODELS_MAX) ?? strList(preset.models, MOA_MODELS_MAX) ?? strList(moaCfg.models, MOA_MODELS_MAX) ?? defaultModels,
    role: (roleRaw ?? "general").slice(0, 128),
    critics: strList(opts.critics, MOA_CRITICS_MAX) ?? strList(preset.critics, MOA_CRITICS_MAX) ?? ["maat", "sekhmet"],
    layers: Math.max(1, Math.min(3, Math.floor(layersRaw ?? 2))),
    budgetUsd: budgetRaw,
  };
}

const FILE_RE = /(?:[\w.-]+\/)*[\w.-]+\.(?:ts|tsx|js|jsx|py|go|rs|md|json|html|css|ya?ml)\b/g;

export interface FileAgreement {
  file: string;
  mentionedBy: string[];
  agreement: number;
}

export interface AgreementReport {
  files: FileAgreement[];
  consensus: number;
  notes: string[];
}

/**
 * Pure: per-file agreement across mixture outputs. agreement = fraction of
 * outputs that mention the file; consensus = mean agreement over mentioned
 * files. High disagreement on a hot file is the signal to escalate or
 * re-run — this is what the balanced router consumes.
 */
export function agreementMatrix(outputs: Array<{ source: string; output: string }>): AgreementReport {
  const entries = (Array.isArray(outputs) ? outputs : []).slice(0, MOA_AGREEMENT_OUTPUTS_MAX);
  const sources = entries.map((o: any) => {
    const text = typeof o?.output === "string" ? o.output.slice(0, MOA_AGREEMENT_SCAN_CHARS_MAX) : "";
    return {
      source: (typeof o?.source === "string" ? o.source : "").slice(0, 128),
      files: [...new Set((text.match(FILE_RE) ?? []).map((f) => f.replace(/^\.\//, "")))],
      errored: /\b(error|failed|cannot|unable)\b/i.test(text),
    };
  });
  const all = new Map<string, string[]>();
  for (const s of sources) for (const f of s.files) {
    if (!all.has(f)) all.set(f, []);
    all.get(f)!.push(s.source);
  }
  const n = sources.length || 1;
  const files: FileAgreement[] = [...all.entries()]
    .map(([file, mentionedBy]) => ({ file, mentionedBy, agreement: mentionedBy.length / n }))
    .sort((a, b) => a.agreement - b.agreement || b.mentionedBy.length - a.mentionedBy.length)
    .slice(0, 12);
  const consensus = files.length ? files.reduce((s, f) => s + f.agreement, 0) / files.length : 1;
  const notes: string[] = [];
  for (const f of files.filter((f) => f.agreement > 0 && f.agreement < 0.5).slice(0, 4)) {
    notes.push(`${f.file}: split — only ${f.mentionedBy.join(", ")} considered it`);
  }
  const errored = sources.filter((s) => s.errored).map((s) => s.source);
  if (errored.length && errored.length < sources.length) {
    notes.push(`${errored.join(", ")} reported failures while others succeeded`);
  }
  return { files, consensus, notes };
}

/** Pure: pre-flight cost estimate for a layered run (USD). Subscription lanes
 *  (0/0 priced, like Ollama Cloud glm-5.2) legitimately estimate ~$0. */
export function estimateMoaCost(plan: LayerPlan, task: string): number {
  const p: Record<string, any> = isObj(plan) ? plan : {};
  const models = strList(p.models, MOA_MODELS_MAX) ?? [];
  const critics = strList(p.critics, MOA_CRITICS_MAX) ?? [];
  const taskTokens = estTokens(typeof task === "string" ? task : "");
  let total = 0;
  for (const model of models) {
    total += estimateCost(model, taskTokens + 500, 1500);
  }
  if (typeof p.layers === "number" && Number.isFinite(p.layers) && p.layers >= 2) {
    const layer1Out = 1500 * models.length;
    // P4.4: critics run on the highest critic-fit model — price that model
    // (falls back to the priciest proposer only for an empty model list).
    const criticModel = pickModelByRoleFit(models, "critic") ?? "cloud";
    for (const _critic of critics) total += estimateCost(criticModel, taskTokens + layer1Out, 1000);
  }
  return Number.isFinite(total) && total > 0 ? Number(total.toFixed(4)) : 0;
}

/** Pure: should the orchestrator offer a mixture for this task? */
export function shouldSuggestMoa(task: string, config: RaConfig): { suggest: boolean; plan: LayerPlan; estCostUsd: number } | null {
  if (typeof task !== "string") return null;
  const heavy = /\b(architect|redesign|migrate|refactor|overhaul|rewrite|security|audit|evaluat\w*|design)\b/i.test(task);
  if (!heavy) return null;
  const plan = resolveLayerPlan(config);
  if (plan.models.length < 2) return null;
  return { suggest: true, plan, estCostUsd: estimateMoaCost(plan, task) };
}

// ---- execution ----

/** CLI flags accepted by `ra moa` (D5: --timeout <seconds> maps to agent_limits.timeout_ms). */
export interface MoaCliFlags {
  roles?: string;
  concurrency?: string;
  layers?: string;
  models?: string;
  budget?: string;
  team?: string;
  timeout?: string;
}

/**
 * Parse `ra moa` argv after the task argument (pure). Throws on unknown flags
 * or missing values — the same errors the CLI printed inline before.
 */
export function parseMoaArgs(argv: string[]): MoaCliFlags {
  if (!Array.isArray(argv) || argv.length > MOA_ARGV_MAX || argv.some((a) => typeof a !== "string")) {
    throw new UsageError(`moa arguments must be at most ${MOA_ARGV_MAX} text flags (fix: ra moa "task" --layers 2)`);
  }
  const flags: MoaCliFlags = {};
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--(roles|concurrency|layers|models|budget|team|timeout)$/);
    if (m) { flags[m[1] as keyof MoaCliFlags] = argv[++i]; continue; }
    if (argv[i] !== "--cwd" && argv[i] !== "--json") throw new Error(`Unexpected moa argument: ${argv[i]}`);
    if (argv[i] === "--cwd") i++;
  }
  for (const [flag, value] of Object.entries(flags)) {
    if (value === undefined || value.startsWith("--")) throw new UsageError(`--${flag} needs a value (fix: ra moa "task" --${flag} <value>)`);
  }
  // Numeric flags validate here, before any model call: a garbage
  // budget/concurrency/layers must be a usage error, never a silent
  // NaN that disables the cap or clamps the fan-out (W2 sweep).
  for (const flag of ["concurrency", "layers"] as const) {
    const v = flags[flag];
    if (v !== undefined && (!/^\d+$/.test(v) || Number(v) < 1 || Number(v) > 999)) {
      throw new UsageError(`--${flag} needs a positive integer (got "${v}"; fix: e.g. --${flag} 2)`);
    }
  }
  if (flags.budget !== undefined && (!/^\d+(\.\d+)?$/.test(flags.budget) || Number(flags.budget) > MOA_BUDGET_USD_MAX)) {
    throw new UsageError(`--budget needs a USD amount (got "${flags.budget}"; fix: e.g. --budget 0.50)`);
  }
  return flags;
}

/**
 * Apply a `--timeout <seconds>` flag to a config's agent limits (pure).
 * Returns a new config with agent_limits.timeout_ms set; invalid seconds
 * throw. This is the existing config override path (execution.ts default
 * 180 s) — the flag just surfaces it per-run.
 */
export function withMoaTimeout<T extends { agent_limits?: { timeout_ms?: number } }>(config: T, timeoutSeconds: string | undefined): T {
  if (timeoutSeconds === undefined) return config;
  if (!isObj(config)) throw new UsageError(`--timeout needs a loaded config (fix: run ra setup, then retry)`);
  const n = Number(timeoutSeconds);
  if (!Number.isFinite(n) || n <= 0 || n > MOA_TIMEOUT_SECONDS_MAX) throw new UsageError(`--timeout needs seconds > 0 (got "${timeoutSeconds}"; fix: e.g. --timeout 120)`);
  const limits = isObj((config as Record<string, any>).agent_limits) ? (config as Record<string, any>).agent_limits : {};
  return { ...config, agent_limits: { ...limits, timeout_ms: Math.round(n * 1000) } };
}

/** Force a model for one agent run (mirrors the swarm override pattern). */
function forceModel(config: RaConfig, role: string, model: string): RaConfig {
  const base: Record<string, any> = isObj(config) ? config : {}; const agents: Record<string, any> = isObj(base.agent) ? base.agent : {}; const cfg: RaConfig = { ...base, agent: { ...agents, [role]: { ...(isObj(agents[role]) ? agents[role] : {}), model } } } as RaConfig;
  if ("tier_models" in cfg) Object.assign(cfg, { tier_models: undefined });
  return cfg;
}

export async function runLayeredMoa(
  task: string,
  config: RaConfig,
  ctx: ToolContext,
  options: LayeredMoaOptions = {},
): Promise<LayeredMoaResult> {
  if (typeof task !== "string" || !task.trim()) throw new Error("Layered MoA needs a task");
  if (!isObj(options)) options = {};
  if (!isObj(ctx)) ctx = { cwd: process.cwd() } as ToolContext;
  const plan = resolveLayerPlan(config, options);
  if (!plan.models.length || plan.models.length > 8 || new Set(plan.models).size !== plan.models.length) {
    throw new Error("Layered MoA needs 1–8 unique models");
  }
  const estCostUsd = estimateMoaCost(plan, task);
  if (plan.budgetUsd !== undefined && estCostUsd > plan.budgetUsd) {
    throw new Error(`Mixture estimate $${estCostUsd.toFixed(4)} exceeds budget $${plan.budgetUsd.toFixed(4)} (${plan.models.length} models × ${plan.layers} layers). Raise --budget or narrow --models.`);
  }
  // An explicit --models id must exist in the registry — a typo would
  // otherwise "complete" on whatever the endpoint aliases it to (or the
  // router re-picks), reporting the typo'd id with estCostUsd 0 (live
  // finding W3B: codder/claude-sonnet-5-30 silently served as sonnet-5-5).
  // Provider-prefixed ids are checkable offline via candidateModels; bare
  // ids (test fakes like "m1") pass through — they resolve per-provider.
  const known = new Set(candidateModels(config).map((c) => c.model));
  const unknown = plan.models.filter((m) => m.includes("/") && !known.has(m));
  if (unknown.length) {
    throw new Error(`Unknown model(s) in --models: ${unknown.join(", ")}. Configured: ${[...known].join(", ")}`);
  }
  const concurrencyRaw = [options.concurrency, isObj(config) && isObj((config as Record<string, any>).moa) ? (config as Record<string, any>).moa.concurrency : undefined]
    .find((v) => typeof v === "number" && Number.isFinite(v));
  const concurrency = Math.max(1, Math.min(16, Math.floor(concurrencyRaw ?? 4)));
  // P11.2 residual: the live runner collects each card's executed
  // tool calls via onEvent (salvaged onto the throw on failure).
  // An injected runAgent (recorded/test seam) may return toolCalls
  // on its TaskResult; recorded handlers return none — honest.
  const run = (typeof options.runAgent === "function" ? options.runAgent : undefined) ?? (async (role: string, task: string, cfg: RaConfig, ctx: ToolContext, env: Record<string, string>) => {
    const calls: CollectedToolCall[] = [];
    try {
      const r = await runTaskAgent(role, task, cfg, ctx, env, { onEvent: (e) => collectToolCallEvent(calls, e) });
      return calls.length ? { ...r, toolCalls: calls } : r;
    } catch (e) {
      attachToolCalls(e, calls);
      throw e;
    }
  });
  // Hoisted so a hard throw after partial work can carry the results
  // that actually ran (ROADMAP 803) instead of losing them.
  const results: ProposalResult[] = [];

  return withAgentRun({ label: "moa", task, limits: isObj(config) ? config.agent_limits : undefined, tree: getActiveSubagentTracker(), signal: ctx.signal, parallel: true }, async () => {
    const env = loadEnv(ANUBIS_HOME);
    const board = typeof options.boardName === "string" && options.boardName ? new TeamBoard(options.boardName, typeof options.boardRoot === "string" ? options.boardRoot : undefined) : null;
    if (board) {
      board.begin(task, `layered mixture · ${plan.models.length} models × ${plan.layers} layers · est $${estCostUsd.toFixed(4)}`);
    }
    // Native lifecycle hooks (P4.8): every MoA agent (proposer, critic,
    // synthesis) is a subagent — SubagentStart gates it, SubagentStop
    // observes it. The agents themselves run through runTaskAgent, so
    // their tool calls already pass the runner gates.
    const hooks = buildHookRuntime(config, {
      sessionId: currentScope()?.node?.id ?? newHookSessionId(),
      projectRoot: ctx.cwd,
      emitTree: daemonHookTreeEmitter(),
    });
    const track = async (
      layer: number, source: string, model: string, work: () => Promise<TaskResult>,
    ): Promise<ProposalResult> => {
      const t0 = Date.now();
      if (hooks.hasHooks("SubagentStart")) {
        const start = await hooks.fire("SubagentStart", {
          subagent: { role: source, kind: "llm", model, harnessProfile: resolveRunHarness(model).profile.id, taskId: source },
          nodeId: currentScope()?.node?.id,
        });
        if (start.blocked) {
          const err = `hook '${start.blockedBy}' blocked subagent start: ${start.reason ?? "denied"}`;
          board?.failCard(source, err);
          (typeof options.onProgress === "function" ? options.onProgress : undefined)?.(`${source}: blocked [${model}]`);
          return { layer, role: source, model, output: "", status: "failed", ms: Date.now() - t0, tokensIn: 0, tokensOut: 0, estimated: false, lane: laneForModel(model), estTokensIn: 0, estTokensOut: 0, estCostUsd: 0, error: err };
        }
      }
      try {
        const r = await work();
        if (hooks.hasHooks("SubagentStop")) {
          await hooks.fire("SubagentStop", {
            subagent: { role: source, kind: "llm", model, harnessProfile: r.harness, taskId: source },
            result: { status: "completed", summary: summarize(r.output) },
            nodeId: currentScope()?.node?.id,
          });
        }
        // P5.6: provider-reported usage wins; chars/4 only as the
        // labelled fallback (run records + Board distinguish the two).
        const measured = r.tokensIn != null && r.tokensOut != null && !r.tokensEstimated;
        const tokensIn = r.tokensIn ?? estTokens(task) + 500;
        const tokensOut = r.tokensOut ?? estTokens(r.output);
        const estimated = !measured;
        const cardCalls = sanitizeToolCalls(r.toolCalls);
        const card: ProposalResult = {
          layer, role: source, model, output: r.output,
          status: "completed", ms: Date.now() - t0,
          tokensIn, tokensOut, estimated, lane: laneForModel(model),
          estTokensIn: tokensIn, estTokensOut: tokensOut,
          estCostUsd: isFree(model) ? 0 : Number(estimateCost(model, tokensIn, tokensOut).toFixed(4)),
          ...(cardCalls.length ? { toolCalls: cardCalls } : {}),
        };
        board?.completeCard(source, { model, ms: card.ms, note: r.output.slice(0, 300), tokensIn, tokensOut, tokensEstimated: estimated, lane: card.lane });
        (typeof options.onProgress === "function" ? options.onProgress : undefined)?.(`${source}: completed [${model}] ${(card.ms / 1000).toFixed(1)}s`);
        return card;
      } catch (e) {
        const err = redact(String(e)).text;
        board?.failCard(source, err);
        (typeof options.onProgress === "function" ? options.onProgress : undefined)?.(`${source}: failed — ${err.slice(0, 120)}`);
        const salvaged = toolCallsFromError(e);
        return { layer, role: source, model, output: "", status: runSignal()?.aborted ? "cancelled" : "failed", ms: Date.now() - t0, tokensIn: 0, tokensOut: 0, estimated: false, lane: laneForModel(model), estTokensIn: 0, estTokensOut: 0, estCostUsd: 0, error: err, ...(salvaged ? { toolCalls: salvaged } : {}) };
      }
    };

    // ---- layer 1: cross-model proposers ----
    // P4.4: proposers are ordered by builder role-fit (all models still run
    // — diversity is the point of the mixture; fit decides dispatch order).
    const proposerModels = orderModelsByRoleFit(plan.models, "builder");
    (typeof options.onProgress === "function" ? options.onProgress : undefined)?.(`MOA layer 1 · proposers on ${proposerModels.length} models (builder-fit order): ${proposerModels.join(", ")}`);
    board?.logMission(`layer 1 fan-out: ${proposerModels.join(", ")}`);
    const settled = await settledPool(proposerModels, concurrency, async model => {
      // Card agent id must match track()'s source id, or completeCard
      // never finds the running card (pre-P5.6 bug: cards stuck running).
      board?.addCard(`${roleDisplayName(plan.role)}@${model.split("/").pop()}`, `propose on ${model}`, model, 1);
      board?.postMail("coordinator", plan.role, `Propose an answer for: ${task.slice(0, 200)} (running on ${model})`);
      return track(1, `${plan.role}@${model.split("/").pop()}`, model, () =>
        run(plan.role, `Provide an independent proposal for this goal. This is read-only; do not implement it.\n\nGoal: ${task}`, forceModel(config, plan.role, model), ctx, env));
    });
    results.push(...settled.filter((s): s is PromiseFulfilledResult<ProposalResult> => s.status === "fulfilled").map((s) => s.value));

    // ---- layer 2: critics see every layer-1 output ----
    if (plan.layers >= 2 && !runSignal()?.aborted && results.some((r) => r.status === "completed")) {
      const digest = results
        .filter((r) => r.status === "completed")
        .map((r) => `## ${r.role} (${r.model})\n${r.output.slice(0, 3000)}`)
        .join("\n\n")
        .slice(0, 12_000);
      // P4.4: critics run on the highest critic-fit model from the plan
      // (previously an unpinned tier default), forced per critic role.
      const criticModel = pickModelByRoleFit(plan.models, "critic") ?? plan.models[0]!;
      (typeof options.onProgress === "function" ? options.onProgress : undefined)?.(`MOA layer 2 · critics: ${plan.critics.join(", ")} on ${criticModel} (critic-fit)`);
      board?.logMission(`layer 2 critics: ${plan.critics.join(", ")} on ${criticModel}`);
      const criticSettled = await settledPool(plan.critics, concurrency, async critic => {
        board?.addCard(`critic:${critic}`, `critique all layer-1 proposals`, criticModel, 2);
        return track(2, `critic:${critic}`, criticModel, () =>
          run(critic, `Several agents independently proposed answers. Critique them: find flaws, risks, and the strongest elements. Then say which proposal (or combination) should win and why.\n\nGoal: ${task}\n\nProposals:\n${digest}`, forceModel(config, critic, criticModel), ctx, env));
      });
      results.push(...criticSettled.filter((s): s is PromiseFulfilledResult<ProposalResult> => s.status === "fulfilled").map((s) => s.value));
    }

    // ---- synthesis + agreement ----
    const successful = results.filter((r) => r.status === "completed");
    let synthesis = "", error: string | undefined;
    if (successful.length && !runSignal()?.aborted) {
      (typeof options.onProgress === "function" ? options.onProgress : undefined)?.("synthesis: started");
      board?.logMission("synthesis");
      const synth = (typeof options.synthesize === "function" ? options.synthesize : undefined) ?? ((t, rs, cfg) => aggregateMoa(t, rs.map((r) => ({ role: `${r.role} (layer ${r.layer})`, model: r.model, output: r.output })), cfg));
      // P4.4: synthesis runs on the highest planner-fit model (aggregateMoa
      // resolves the assistant/general model — force it via agent.general).
      const synthModel = pickModelByRoleFit(plan.models, "planner");
      const synthConfig = synthModel ? forceModel(config, "general", synthModel) : config;
      // Native SubagentStart/Stop (P4.8) around synthesis: a blocking
      // start hook skips synthesis (partial result, reason recorded).
      const synthStart = hooks.hasHooks("SubagentStart")
        ? await hooks.fire("SubagentStart", {
            subagent: { role: "synthesis", kind: "llm", model: synthModel, harnessProfile: synthModel ? resolveRunHarness(synthModel).profile.id : undefined, taskId: "synthesis" },
            nodeId: currentScope()?.node?.id,
          })
        : null;
      if (synthStart?.blocked) {
        error = `hook '${synthStart.blockedBy}' blocked synthesis: ${synthStart.reason ?? "denied"}`;
      } else {
        try {
          synthesis = await synth(task, successful, synthConfig);
        } catch (e) { error = redact(String(e)).text; }
        if (hooks.hasHooks("SubagentStop")) {
          await hooks.fire("SubagentStop", {
            subagent: { role: "synthesis", kind: "llm", model: synthModel, taskId: "synthesis" },
            result: { status: error ? "error" : "completed", summary: summarize(synthesis || error || "") },
            nodeId: currentScope()?.node?.id,
          });
        }
      }
    }
    const agreement = agreementMatrix(successful.map((r) => ({ source: `${r.role}`, output: r.output })));
    const actualCostUsd = Number(results.reduce((s, r) => s + r.estCostUsd, 0).toFixed(4));
    const byLane: Record<Lane, LaneUsage> = { leverage: emptyLaneUsage(), volume: emptyLaneUsage(), local: emptyLaneUsage() };
    for (const r of results) attributeUsage(byLane, r.model, r.tokensIn, r.tokensOut, r.estimated);
    const usage = {
      tokensIn: results.filter((r) => !r.estimated).reduce((s, r) => s + r.tokensIn, 0),
      tokensOut: results.filter((r) => !r.estimated).reduce((s, r) => s + r.tokensOut, 0),
      estimatedTokensIn: results.filter((r) => r.estimated).reduce((s, r) => s + r.tokensIn, 0),
      estimatedTokensOut: results.filter((r) => r.estimated).reduce((s, r) => s + r.tokensOut, 0),
      byLane,
    };
    const status = runSignal()?.aborted ? "cancelled" : !successful.length ? "failed" : error ? "partial" : "completed";
    const scope = currentScope();
    if (scope?.node && status !== "completed") scope.run.tree?.finishNode(scope.node, status === "cancelled" ? "cancelled" : "error", status);
    if (board) {
      board.finish(status, `consensus ${(agreement.consensus * 100).toFixed(0)}% · actual $${actualCostUsd.toFixed(4)}`);
      if (synthesis) board.postMail("coordinator", "synthesis", synthesis.slice(0, 2000));
    }
    return { status, task, models: plan.models, critics: plan.critics, layers: plan.layers, results, synthesis, agreement, estimatedCostUsd: estCostUsd, actualCostUsd, usage, error, stats: runStats(), boardPath: board?.dir };
  }).catch((e: unknown) => {
    // ROADMAP 803: partial results survive a hard throw; with none,
    // the original error propagates untouched (no model ran).
    if (results.length) throw new LayeredMoaError(e instanceof Error ? e.message : String(e), [...results]);
    throw e;
  });
}

export function formatLayered(result: LayeredMoaResult, env: Record<string, string | undefined> = process.env): string {
  const r: any = result ?? {};
  const results = moaRenderArr(r.results);
  const notes = moaRenderArr(r.agreement?.notes);
  const laneTok = (lane: any) => moaRenderNum(lane?.tokensIn) + moaRenderNum(lane?.tokensOut) + moaRenderNum(lane?.estimatedTokensIn) + moaRenderNum(lane?.estimatedTokensOut);
  const role = (v: unknown) => boundMoaRenderId(roleDisplayName(typeof v === "string" ? v : v == null ? "" : String(v), env ?? {}), "role");
  const cards = results.slice(0, MOA_RENDER_ROWS_MAX).map((x: any) =>
    `  ${x?.status === "completed" ? "✓" : "✗"} L${moaRenderNum(x?.layer)} ${role(x?.role)} [${boundMoaRenderId(x?.model, "model")}] ${(moaRenderNum(x?.ms) / 1000).toFixed(1)}s · ${x?.estimated ? "~" : ""}${moaRenderNum(x?.tokensIn) + moaRenderNum(x?.tokensOut)} tok${x?.estimated ? " (estimated)" : ""}${moaRenderNum(x?.estCostUsd) ? ` · ~$${moaRenderNum(x?.estCostUsd).toFixed(4)}` : " · free"}${x?.error ? `: ${boundMoaRenderLine(x.error, 140, "card error")}` : ""}`);
  if (results.length > MOA_RENDER_ROWS_MAX) cards.push(`  ${results.length - MOA_RENDER_ROWS_MAX} more result(s) omitted in render (${MOA_RENDER_ROWS_MAX}-row cap)`);
  const critics = moaRenderArr(r.critics);
  return [
    `MOA ${boundMoaRenderId(r.status, "status")} · ${moaRenderNum(r.layers)} layers · ${results.length} runs · ${moaRenderNum(r.stats?.calls)} model calls`,
    `  models: ${boundMoaRenderList(r.models, "model")}${critics.length && moaRenderNum(r.layers) >= 2 ? ` · critics: ${boundMoaRenderList(critics, "critic", (c) => role(c))}` : ""}`,
    `  est $${moaRenderNum(r.estimatedCostUsd).toFixed(4)} · actual ~$${moaRenderNum(r.actualCostUsd).toFixed(4)} · consensus ${(moaRenderNum(r.agreement?.consensus) * 100).toFixed(0)}%`,
    `  tokens: ${moaRenderNum(r.usage?.tokensIn) + moaRenderNum(r.usage?.tokensOut)} measured · ${moaRenderNum(r.usage?.estimatedTokensIn) + moaRenderNum(r.usage?.estimatedTokensOut)} estimated`,
    `  lanes: leverage ${laneTok(r.usage?.byLane?.leverage)} tok · volume ${laneTok(r.usage?.byLane?.volume)} tok · local ${laneTok(r.usage?.byLane?.local)} tok`,
    ...cards,
    ...notes.length ? ["Disagreements:", ...notes.slice(0, MOA_RENDER_NOTES_MAX).map((n: any) => `- ${boundMoaRenderLine(n, MOA_RENDER_NOTE_MAX_CHARS, "note")}`), ...(notes.length > MOA_RENDER_NOTES_MAX ? [`- [${notes.length - MOA_RENDER_NOTES_MAX} more disagreement notes omitted: exceeds the ${MOA_RENDER_NOTES_MAX}-note render cap]`] : [])] : [],
    r.synthesis ? boundMoaRenderText(r.synthesis, MOA_RENDER_SYNTHESIS_MAX_CHARS, "synthesis") : "No synthesis available. Successful proposals are retained below.",
    ...(!r.synthesis ? boundMoaProposals(results.filter((x: any) => x?.status === "completed"), (x: any) => `## ${role(x?.role)}`) : []),
    r.error ? `Synthesis error: ${boundMoaRenderLine(r.error, MOA_RENDER_ERROR_MAX_CHARS, "error")}` : "",
    r.boardPath ? `board: ${boundMoaRenderId(r.boardPath, "board path")} (/board ${r.task ? "" : ""}· ra team status)` : "",
    "Proposals are read-only. Use /code to implement or /swarm for isolated coding tasks.",
  ].filter(Boolean).join("\n");
}
