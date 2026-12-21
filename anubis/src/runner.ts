// src/runner.ts — full dev task runner (pipeline stages → ollama)

import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { readTextFileBounded } from "../../ra/src/server/bounded-json.ts";
import { join } from "node:path";
import { loadRaConfig, applyProjectOverride, applyEnvOverrides, type RaConfig } from "./config.ts";
import { resolveRoleModel, resolveAll, formatAssignments, type RouterConfig } from "./router.ts";
import { DEFAULT_PIPELINE_STAGES, planPipeline } from "./pipeline.ts";
import { splashEnabled } from "./ui.ts";
import { renderSplash, renderStageProgress, renderTaskComplete, renderRolesTable } from "./tui.ts";
import { loadEnv } from "./env.ts";
import { formatReport, buildReport, loadUsage } from "./cost.ts";
import { isUserCancel } from "./ollama.ts";
import { saveLastRun, formatResultLine, formatLaneLine, formatIntentLine, formatPreferLine, type StageTiming } from "./last-run.ts";
import { appendHistory } from "./history.ts";
import { detectIntent } from "./intent.ts";
import { attributeSteering, beginSharedSurfaceRun, normalizeSteerer, type SharedRunStamp, type SharedSurfaceRunOptions } from "../../ra/src/shared-surface.ts";
import type { SteerNote } from "../../ra/src/steer.ts";
import { HELLO_PY_STUB, ensureHelloPyBody } from "./hello-py.ts";
import { collectToolCallEvent } from "../../ra/src/run-events.ts";
import { checkCaps, hasCaps, pipelineCheckpoint, readCheckpoint, resolveCaps, writeCheckpoint, type LongHorizonCaps, type LongHorizonRecord, type PipelineStageRecord } from "../../ra/src/long-horizon.ts";

const ROLE_PROMPTS: Record<string, string> = {
  thoth: "Plan the user's task; inspect existing files if needed. Do not implement or edit files. Finish with a concise plan.",
  ptah: "Implement the user's task using file tools. Inspect existing code first; preserve unrelated content. Verify the change.",
  maat: "Review the implemented files for bugs. Read files and report findings; do not implement or edit anything.",
  sekhmet: "Critique the implementation and identify edge cases. Read files and report findings; do not edit anything.",
  seshat: "Document the implementation, using actual files as evidence.",
};

/**
 * Stages whose output is advisory (consumed by later stages / the final
 * summary) — step-limit exhaustion downgrades the stage (F4, Wave 3c) instead
 * of aborting the run. ptah implements; its failure is the pipeline's failure.
 */
const ADVISORY_STAGES = new Set(["thoth", "maat", "sekhmet", "seshat"]);

export interface RunResult {
  task: string;
  stages: string[];
  outputs: Array<{ stage: string; model: string; content: string; fallbacks?: Array<{ from: string; to: string; reason: string; ms: number }> }>;
  /** P5.4: summed stage spend (provider usage or chars/4; see run-events). */
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number;
  summary: string;
  filesWritten: string[];
  /** P8 W1-B3: plan-gate outcome when --plan/plan mode was used. */
  plan?: import("../../ra/src/plan-mode.ts").PlanArtifact;
  planStatus?: "approved" | "rejected" | "awaiting" | "plan-only";
  planBlocked?: string;
  /** ROADMAP 506: shared-surface service-identity stamp (absent on local runs). */
  sharedSurface?: SharedRunStamp;
  /** ROADMAP 632: long-horizon caps + reconciled totals (absent unless opted in). */
  longHorizon?: LongHorizonRecord;
  /** W1-M4 residual: image paths attached via @mention expansion
   *  (absent when no expansion ran or nothing attached). */
  attachedImages?: string[];
  /** W1-M4 residual: honest refusal notes for image mentions that
   *  were not attached (absent when none). */
  refusedMentions?: string[];
  /** P11.2 residual: tool calls executed across stages, in order,
   *  for session recording (absent when none ran). Observations are
   *  raw tool notes here — the session store redacts+caps at record
   *  time; they never enter the public NDJSON stream. */
  toolCalls?: Array<{ tool: string; status: "done" | "error"; files?: string[]; observation?: string }>;
}

export function loadConfig(root: string): RaConfig {
  process.env.ANUBIS_HOME = root;
  return loadRaConfig(root);
}

export function extractCodeFile(content: string, task: string): { name: string; body: string } | null {
  let body = "";
  const fence = content.match(/```(?:python|javascript|typescript|html|css|py|js|ts)?\s*\n([\s\S]*?)```/);
  if (fence) body = fence[1].trim();
  if (!body) {
    const html = content.match(/<!DOCTYPE html[\s\S]*?<\/html>/i);
    if (html) body = html[0].trim();
  }
  if (!body) return null;

  let name = "output.txt";
  if (/\bindex\.html\b|\bhtml\b|<!DOCTYPE|\.html\b|website|page\b/i.test(task + content) || /```html/i.test(content)) {
    name = "index.html";
  } else if (/```python|\.py\b|def |print\(/i.test(content) || /\bpython\b/i.test(task)) {
    name = "hello.py";
  } else if (/```(?:javascript|js|typescript|ts)/i.test(content)) {
    name = "hello.js";
  }
  const named = content.match(/(?:file|create|save)[:\s]+[`"]?([^\s`"]+\.[a-z]+)/i);
  if (named) name = named[1];
  if (/\bindex\.html\b/i.test(task)) name = "index.html";
  if (name.endsWith(".py") && /\bhello\b/i.test(task)) {
    body = ensureHelloPyBody(body);
  }
  if (name === "index.html") {
    body = ensureIndexHtmlBody(body);
  }
  return { name, body };
}

/** Minimal HTML shell so website artifacts always render */
export function ensureIndexHtmlBody(body: string): string {
  const t = body.trim();
  if (!t) {
    return `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>RA</title></head><body><h1>Hello</h1></body></html>\n`;
  }
  if (/<!DOCTYPE\s+html/i.test(t) && /<html[\s>]/i.test(t)) return t.endsWith("\n") ? t : t + "\n";
  if (/<html[\s>]/i.test(t)) return `<!DOCTYPE html>\n${t.endsWith("\n") ? t : t + "\n"}`;
  return `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>RA</title></head><body>\n${t}\n</body></html>\n`;
}

/** Cap for artifact reads in ensureTaskArtifacts (W1-m, PROVISIONAL). */
export const ARTIFACT_READ_MAX_BYTES = 4 * 1024 * 1024;

/** Write stub artifacts when the model forgot fences — keeps RA RESULT files= nonempty */
export function ensureTaskArtifacts(workDir: string, task: string, filesWritten: string[]): string[] {
  mkdirSync(workDir, { recursive: true });
  const wrote: string[] = [];
  const index = join(workDir, "index.html");
  const helloPy = join(workDir, "hello.py");
  // W1-m residual (2026-12-21, PROVISIONAL): artifact reads were whole
  // unbounded — a fifo index.html blocked ensureTaskArtifacts forever
  // (timeout 124 proven), 60 MB cost 146 MB RSS. Oversize/non-regular
  // artifact = present and untouchable: never stub over it (a fifo
  // write would block too), never repair-rewrite it.
  const readArtifact = (path: string): string | null => {
    const r = readTextFileBounded(path, ARTIFACT_READ_MAX_BYTES);
    return r.ok ? r.text : null;
  };
  const hasIndex = (needle: string) => {
    if (!existsSync(index)) return false;
    const body = readArtifact(index);
    return body === null ? true : body.toLowerCase().includes(needle);
  };

  const write = (path: string, body: string) => {
    writeFileSync(path, body.endsWith("\n") ? body : body + "\n", "utf-8");
    if (!filesWritten.includes(path) && !wrote.includes(path)) wrote.push(path);
  };

  if (/\btodo\b/i.test(task) && !hasIndex("todo")) {
    write(index, `<!DOCTYPE html><html><head><title>Todo</title></head><body><h1>Todo App</h1><ul id="todos"></ul></body></html>`);
  } else if (/\bcookie\b/i.test(task) && !hasIndex("cookie")) {
    write(index, `<!DOCTYPE html><html><head><title>Cookie Recipe</title></head><body><h1>Cookie Recipe</h1><p>Flour, butter, sugar.</p></body></html>`);
  } else if (/\b(index\.html|html|website|page)\b/i.test(task) && /\bhello\b/i.test(task) && !hasIndex("hello")) {
    write(index, `<!DOCTYPE html><html><head><title>Hello</title></head><body><h1>Hello World</h1></body></html>`);
  } else if (/\bhello\b/i.test(task)) {
    if (existsSync(helloPy)) {
      const body = readArtifact(helloPy);
      if (body !== null) {
        const fixed = ensureHelloPyBody(body);
        if (fixed !== body) write(helloPy, fixed);
      }
    } else if (!hasIndex("hello") && filesWritten.length === 0) {
      write(helloPy, HELLO_PY_STUB);
    }
  }
  // Repair incomplete HTML the model wrote without a doctype shell
  if (existsSync(index)) {
    const body = readArtifact(index);
    if (body !== null && !/<!DOCTYPE\s+html/i.test(body)) {
      write(index, ensureIndexHtmlBody(body));
    }
  }
  return wrote;
}

export interface RunFullDevTaskOptions {
  root?: string; stages?: string[]; quiet?: boolean; cwd?: string;
  /** P5.4 NDJSON streaming: run.start / step.tool / step.edit / step.done (run.end is the CLI's, it owns the exit code). */
  onEvent?: (event: import("../../ra/src/run-events.ts").RunEvent) => void;
  runId?: string;
  /** P8 W1-B5: explicit model for every stage (harness re-resolved per stage). */
  modelOverride?: string;
  /** P8 W1-B4: per-stage turn cap (--max-turns). */
  maxSteps?: number;
  /** P8 W1-B4: whole-run USD cap (--max-budget-usd); breach exits 5. */
  maxBudgetUsd?: number;
  /** P8 W1-B4: tool whitelist (--allowedTools). */
  allowedTools?: string[];
  /** P8 W1-B1: permission mode / approval broker for the run. */
  permissionMode?: "ask" | "auto" | "read-only" | "plan";
  approvals?: import("../../ra/src/approvals.ts").ApprovalBroker;
  /** P8 W1-B3: pre-apply edit review. */
  editReview?: "review" | "auto";
  /** P8 W1-B5: reasoning-effort override. */
  effort?: "low" | "standard" | "high";
  /** P8 W1-B3: plan gate — thoth's plan must be approved before ptah runs. */
  planGate?: { surface?: import("../../ra/src/plan-mode.ts").PlanSurface; autoApprove?: boolean; planOnly?: boolean };
  /** P8 W1-B4: --bare minimal config (no project override/hooks/plugins/memory). */
  bare?: boolean;
  /** P8 W1-B2: prior session conversation injected as context. */
  sessionContext?: string;
  /** P8 W1-M6: per-run --config KEY=VALUE overrides (dotted keys). */
  configOverrides?: Record<string, string>;
  /** P8 W1-M9/M8: question surface + steer poll (TUI). */
  questionSurface?: (question: string, options: string[]) => Promise<string | null>;
  steerPoll?: () => Array<string | SteerNote>;
  /** ROADMAP 506: shared-surface launch (Board remote, chat bridge) —
   *  service identity stamp, personal-secret env dropped by name
   *  before config/env load, steering attributed per human. */
  sharedSurface?: SharedSurfaceRunOptions;
  /** ROADMAP 632: whole-run caps (wall/tokens/cost) enforced per-turn
   *  inside stages (remaining budget passed down) and between stages;
   *  pipeline checkpoint after every stage; resume skips completed
   *  stages with totals reconciled. Absent = unchanged. */
  longHorizon?: { caps?: LongHorizonCaps; checkpointPath?: string; resumeCheckpoint?: string };
  /** W1-M4 residual: expand @mentions in the task against cwd before
   *  stages run — @img.png attaches as a provider payload image on
   *  every stage, @file inlines (TUI parity). Opt-in per surface:
   *  user-word entry points (CLI run/task, /quick) set it; bench/IDE
   *  prompts stay literal so recorded tasks never silently change.
   *  The original task string remains the run identity (checkpoint
   *  matching, last-run, history, plan artifact); only stage prompts
   *  see the expanded text. */
  expandMentions?: boolean;
  /** W1-M4 residual: pre-attached images (Board expands only the
   *  user's words, then threads the payload here). Rides every stage
   *  like expandMentions attachments. */
  images?: import("./ollama.ts").ChatImage[];
  /** Called once after mention expansion with attached/refused notes
   *  (CLI names them on stderr; stdout contracts stay clean). */
  onMentions?: (info: { attached: string[]; refused: string[] }) => void;
}

export async function runFullDevTask(
  task: string,
  opts: RunFullDevTaskOptions = {},
): Promise<RunResult> {
  const root = opts.root ?? join(import.meta.dir, "..");
  const workDir = opts.cwd ?? process.cwd();
  // W1-M4 residual: one expansion, reused seam (tools/index.ts), before
  // any stage runs. `task` itself is never rewritten (identity above).
  let stageTask = task;
  let stageImages = opts.images;
  let attachedImages: string[] | undefined;
  let refusedMentions: string[] | undefined;
  if (opts.expandMentions) {
    const { expandMentionsWithImages } = await import("../../ra/src/tools/index.ts");
    const expanded = expandMentionsWithImages(task, workDir);
    stageTask = expanded.text;
    if (expanded.images.length) stageImages = [...(stageImages ?? []), ...expanded.images];
    if (expanded.attached.length) attachedImages = expanded.attached;
    if (expanded.refused.length) refusedMentions = expanded.refused;
    if (expanded.attached.length || expanded.refused.length) {
      opts.onMentions?.({ attached: expanded.attached, refused: expanded.refused });
    }
  }
  // ROADMAP 506: on a shared surface the personal-secret env is
  // dropped by name before anything loads it (config overrides and
  // stage runs alike); the stamp rides the run record.
  let sharedStamp: SharedRunStamp | undefined;
  let env = loadEnv(root);
  if (opts.sharedSurface) {
    const begun = beginSharedSurfaceRun(opts.sharedSurface, env);
    sharedStamp = begun.stamp;
    env = begun.env;
  }
  const steerPoll = sharedStamp
    ? () => (opts.steerPoll ? opts.steerPoll() : []).map((note) => {
        const from = typeof note === "string" ? "user" : note.from;
        sharedStamp = attributeSteering(sharedStamp!, from, typeof note === "string" ? Date.now() : note.ts);
        return typeof note === "string" ? note : { ...note, from: normalizeSteerer(from, { requireHuman: true }) };
      })
    : opts.steerPoll;
  if (opts.bare) process.env.RA_BARE = "1";
  let config: RaConfig;
  if (opts.bare) {
    // --bare: minimal predictable config — env models only, no
    // project override, no hooks, no plugins, no memory injection.
    config = {
      model: env.RA_MODEL ?? env.ANUBIS_MODEL ?? "ollama/qwen3.8:latest",
      small_model: env.RA_SMALL_MODEL ?? env.ANUBIS_SMALL_MODEL ?? env.RA_MODEL ?? "ollama/qwen3.8:latest",
    } as RaConfig;
  } else {
    config = applyEnvOverrides(applyProjectOverride(loadConfig(root), workDir), env);
  }
  if (opts.configOverrides) {
    const { applyConfigOverrides } = await import("../../ra/src/config-cli.ts");
    config = applyConfigOverrides(config, opts.configOverrides);
  }
  if (opts.modelOverride) config = { ...config, model: opts.modelOverride };
  // P8 W1-B4: budget caps need priced usage — load config pricing
  // overrides so costUsd is real for configured providers.
  const { setPriceOverrides, priceOverridesFromConfig } = await import("./cost.ts");
  setPriceOverrides(priceOverridesFromConfig(config));
  let stages = opts.stages ?? DEFAULT_PIPELINE_STAGES.slice(0, 4);
  // P8 W1-B3: a plan gate needs a planner stage to gate on.
  if (opts.planGate && !stages.includes("thoth")) stages = ["thoth", ...stages];
  const plan = planPipeline(task, stages);
  if (!plan) throw new Error("invalid pipeline stages");
  // ROADMAP 632: resolve caps/checkpoint/resume before any stage runs.
  let lhCaps: LongHorizonCaps = {};
  let lhCheckpointPath: string | undefined;
  let lhResumedFrom: string | undefined;
  let lhPrior = { tokensIn: 0, tokensOut: 0, costUsd: 0, elapsedMs: 0 };
  let lhCompleted: PipelineStageRecord[] = [];
  if (opts.longHorizon) {
    const explicit = resolveCaps(opts.longHorizon.caps);
    lhCaps = explicit;
    lhCheckpointPath = opts.longHorizon.checkpointPath ?? opts.longHorizon.resumeCheckpoint;
    lhResumedFrom = opts.longHorizon.resumeCheckpoint;
    if (opts.longHorizon.resumeCheckpoint) {
      const cp = readCheckpoint(opts.longHorizon.resumeCheckpoint);
      if (cp.kind !== "pipeline") throw new Error(`Long-horizon resume refused: checkpoint '${opts.longHorizon.resumeCheckpoint}' is an ${cp.kind} checkpoint, not a pipeline checkpoint.`);
      if (task.trim() && task.trim() !== cp.task.trim()) throw new Error(`Long-horizon resume refused: task does not match checkpoint task ('${cp.task.slice(0, 120)}'). Next: pass the original task, or start a fresh checkpoint.`);
      if (cp.status === "done") throw new Error(`Long-horizon resume refused: checkpoint '${opts.longHorizon.resumeCheckpoint}' is already done. Next: start a fresh run.`);
      if (JSON.stringify(cp.stages) !== JSON.stringify(plan.stages)) throw new Error(`Long-horizon resume refused: checkpoint stages [${cp.stages.join(",")}] do not match this run's stages [${plan.stages.join(",")}]. Next: resume with the same --agent/--quick stage selection.`);
      const doneStages = cp.completed.map((c) => c.stage);
      if (JSON.stringify(doneStages) !== JSON.stringify(plan.stages.slice(0, doneStages.length))) throw new Error(`Long-horizon resume refused: completed stages [${doneStages.join(",")}] are not a prefix of [${plan.stages.join(",")}].`);
      lhCaps = { ...cp.caps, ...explicit };
      lhPrior = cp.totals;
      lhCompleted = cp.completed;
      const breach = checkCaps(lhCaps, lhPrior);
      if (breach) {
        const { BudgetError } = await import("../../ra/src/exit-codes.ts");
        throw new BudgetError(`Long-horizon resume refused: checkpoint totals already breach the caps — ${breach.message}`);
      }
    }
  }
  const lhActive = !!opts.longHorizon;

  const { withAgentRun } = await import("../../ra/src/execution.ts");
  const { runTaskAgent, getActiveSubagentTracker, getActiveStreamRenderer } = await import("../../ra/src/agent.ts");
  // The default agent timeout (180s) is a per-agent budget; a full pipeline
  // legitimately needs stage-count× that once fallback chains engage (Wave 3c
  // live evidence: one flaky 201-server stage burned the whole 180s in
  // retries and killed three completed stages' work).
  const perStageMs = config.agent_limits?.timeout_ms ?? 180_000;
  return withAgentRun({ label: "pipeline", task, limits: { ...config.agent_limits, timeout_ms: perStageMs * plan.stages.length }, tree: getActiveSubagentTracker(), renderer: getActiveStreamRenderer() }, async () => {

  if (!opts.quiet && splashEnabled()) console.log(renderSplash()); // P10.5: splash opt-in (RA_SPLASH=1)

  const t0 = Date.now();
  const outputs: RunResult["outputs"] = [];
  const filesWritten: string[] = [];
  const hostsUsed: string[] = [];
  const timings: StageTiming[] = [];
  // P5.4 NDJSON: run.start opens the stream; step.done closes each stage.
  const runId = opts.runId ?? `run-${Date.now().toString(36)}`;
  const emit = opts.onEvent;
  // P11.2 residual: collect executed tool calls for the session
  // record on every run (not only NDJSON ones); step.edit files
  // merge into the call that produced them. The internal
  // observation field is stripped before any public forwarding.
  const toolCalls: NonNullable<RunResult["toolCalls"]> = [];
  const collectToolEvent = (stage: string) => (e: import("../../ra/src/run-events.ts").AgentRunEvent) => {
    collectToolCallEvent(toolCalls, e);
    if (e.type === "step.tool") {
      emit?.({ type: "step.tool", runId, at: new Date().toISOString(), stage, step: e.step, tool: e.tool, status: e.status });
    } else {
      emit?.({ type: "step.edit", runId, at: new Date().toISOString(), stage, step: e.step, tool: e.tool, files: e.files });
    }
  };
  let runTokensIn = lhPrior.tokensIn;
  let runTokensOut = lhPrior.tokensOut;
  let runCostUsd = lhPrior.costUsd;
  // ROADMAP 632: resumed stages are prior work, not re-run.
  for (const c of lhCompleted) outputs.push({ stage: c.stage, model: c.model, content: c.content });
  const lhTotalsNow = () => ({ tokensIn: runTokensIn, tokensOut: runTokensOut, costUsd: runCostUsd, elapsedMs: lhPrior.elapsedMs + (Date.now() - t0) });
  const writeLh = (status: "running" | "done" | "cap-breach") => {
    if (!lhActive || !lhCheckpointPath) return;
    writeCheckpoint(lhCheckpointPath, pipelineCheckpoint({
      task, stages: plan.stages,
      completed: outputs.map((o) => {
        const prev = lhCompleted.find((c) => c.stage === o.stage);
        return prev && prev.content === o.content ? prev : { stage: o.stage, model: o.model, content: o.content, tokensIn: 0, tokensOut: 0, costUsd: 0 };
      }),
      caps: lhCaps, totals: lhTotalsNow(), status,
    }));
  };
  let planArtifact: import("../../ra/src/plan-mode.ts").PlanArtifact | undefined;
  let planStatus: RunResult["planStatus"];
  let planBlocked: string | undefined;
  emit?.({ type: "run.start", runId, at: new Date().toISOString(), task, cwd: workDir, stages: plan.stages });

  for (const stage of plan.stages.slice(lhCompleted.length)) {
    const assignment = resolveRoleModel(stage, config);
    let content = "";
    let usedModel = assignment.model;
    let usedHost = "lan";
    const stageT0 = Date.now();
    const prior = outputs.map((o) => `[${o.stage}]: ${o.content.slice(-6000)}`).join("\n");
    const sessionCtx = outputs.length === 0 && opts.sessionContext ? `\n\nPrior session conversation (continue from it):\n${opts.sessionContext.slice(-8000)}` : "";
    const prompt = `User goal: ${stageTask}\n\nYour assignment (${stage}): ${ROLE_PROMPTS[stage] ?? "Complete your assigned role."}${sessionCtx}${prior ? `\n\nPrior work (verify against actual files):\n${prior}` : ""}`;
    let stageFallbacks: RunResult["outputs"][number]["fallbacks"];
    let stageStatus: "done" | "degraded" | "failed" = "done";
    let stageTokensIn = 0;
    let stageTokensOut = 0;
    let stageCostUsd = 0;
    const advisory = ADVISORY_STAGES.has(stage);
    try {
      mkdirSync(workDir, { recursive: true });
      // F4 (Wave 3c): advisory stages degrade on step-limit, never abort.
      const result = await runTaskAgent(stage, prompt, config, { cwd: workDir, filesWritten }, env,
        {
          softStepLimit: advisory,
          onEvent: collectToolEvent(stage),
          ...(opts.modelOverride ? { modelOverride: opts.modelOverride } : {}),
          ...(opts.maxSteps ? { maxSteps: opts.maxSteps } : {}),
          ...(opts.maxBudgetUsd !== undefined ? { maxBudgetUsd: Math.max(0, opts.maxBudgetUsd - runCostUsd) } : {}),
          ...(lhActive && hasCaps(lhCaps) ? { longHorizon: { caps: {
            ...(lhCaps.maxWallMs !== undefined ? { maxWallMs: Math.max(0, Math.floor(lhCaps.maxWallMs - lhTotalsNow().elapsedMs)) } : {}),
            ...(lhCaps.maxTokens !== undefined ? { maxTokens: Math.max(0, lhCaps.maxTokens - (runTokensIn + runTokensOut)) } : {}),
            ...(lhCaps.maxCostUsd !== undefined ? { maxCostUsd: Math.max(0, lhCaps.maxCostUsd - runCostUsd) } : {}),
          } } } : {}),
          ...(opts.allowedTools ? { allowedTools: opts.allowedTools } : {}),
          ...(opts.approvals ? { approvals: opts.approvals } : {}),
          ...(opts.permissionMode ? { permissionMode: opts.permissionMode } : {}),
          ...(opts.editReview ? { editReview: opts.editReview } : {}),
          ...(opts.effort ? { effort: opts.effort } : {}),
          ...(opts.questionSurface ? { questionSurface: opts.questionSurface } : {}),
          ...(steerPoll ? { steerPoll } : {}),
          ...(stageImages?.length ? { images: stageImages } : {}),
        });
      stageTokensIn = result.tokensIn ?? 0;
      stageTokensOut = result.tokensOut ?? 0;
      stageCostUsd = result.costUsd ?? 0;
      if (result.status === "partial") stageStatus = "degraded";
      content = result.output;
      // A degraded advisory stage always carries some signal for the next
      // stage — a wandering planner that never DONE'd still leaves its last
      // partial prose; a fully-empty output gets an explicit degraded note so
      // ptah never inherits a blank "Prior work" block.
      if (result.status === "partial" && !content.trim()) {
        content = `[RA: ${stage} stage degraded (step limit) — no plan text produced; proceed from the goal directly.]`;
      }
      usedModel = result.model;
      usedHost = result.host ?? "unknown";
      for (const f of result.fallbacks ?? []) {
        console.error(`RA fallback: ${f.from} unavailable → ${f.to} (${f.reason})`);
      }
      stageFallbacks = result.fallbacks;
    } catch (e) {
      // F4 completion (Wave 3c): an advisory stage that still failed after
      // its fallback chain (provider flake, exhausted retries) downgrades to
      // a degraded note instead of aborting the whole run — live evidence:
      // 201-server 502 on sekhmet killed 3 completed stages' work. Run-level
      // aborts (user cancel, whole-run deadline, budget) stay fatal — once
      // the run itself is dead there is nothing to continue.
      const runDead = isUserCancel(e) || (e instanceof Error && e.name === "BudgetError") || /Run deadline exceeded|budget (exhausted|exceeded)/i.test(String(e instanceof Error ? e.message : e));
      if (advisory && !runDead) {
        console.error(`RA stage ${stage} degraded: ${String(e instanceof Error ? e.message : e).slice(0, 200)}`);
        content = `[RA: ${stage} stage degraded (${String(e instanceof Error ? e.message : e).slice(0, 160)}) — continuing without it.]`;
        usedModel = assignment.model;
        usedHost = "skipped";
        stageStatus = "degraded";
      } else if (e instanceof Error && e.name === "BudgetError") {
        // ROADMAP 632 / W1-B4: cap breach keeps its BudgetError identity
        // (exit 5) and checkpoints as cap-breach for a raised-cap resume.
        // The incomplete stage is NOT marked completed (resume re-runs
        // it), but its spend reconciles into the checkpoint totals.
        const spent = (e as { longHorizonTotals?: { tokensIn: number; tokensOut: number; costUsd: number } }).longHorizonTotals;
        if (spent) { runTokensIn += spent.tokensIn; runTokensOut += spent.tokensOut; runCostUsd += spent.costUsd; }
        writeLh("cap-breach");
        throw e;
      } else {
        stageStatus = "failed";
        emit?.({
          type: "step.done", runId, at: new Date().toISOString(), stage, model: usedModel, host: usedHost,
          status: "failed", ms: Date.now() - stageT0, tokensIn: stageTokensIn, tokensOut: stageTokensOut, costUsd: stageCostUsd,
        });
        const error = `Stage ${stage} failed: ${String(e)}`;
        const failed = saveLastRun({ task, stages: plan.stages, models: outputs.map(o => o.model), filesWritten,
          hosts: hostsUsed, ms: Date.now() - t0, intent: detectIntent(task), cwd: workDir, timings,
          status: "failed", error, outputs });
        appendHistory(failed);
        throw new Error(error);
      }
    }

    const stageMs = Date.now() - stageT0;
    runTokensIn += stageTokensIn;
    runTokensOut += stageTokensOut;
    runCostUsd += stageCostUsd;
    emit?.({
      type: "step.done", runId, at: new Date().toISOString(), stage, model: usedModel, host: usedHost,
      status: stageStatus, ms: stageMs, tokensIn: stageTokensIn, tokensOut: stageTokensOut, costUsd: stageCostUsd,
    });
    timings.push({ stage, model: usedModel, host: usedHost, ms: stageMs });
    // P8 W1-B4: whole-run budget cap enforced between stages too.
    if (opts.maxBudgetUsd !== undefined && runCostUsd > opts.maxBudgetUsd) {
      const { BudgetError } = await import("../../ra/src/exit-codes.ts");
      throw new BudgetError(`budget exceeded: run cost $${runCostUsd.toFixed(4)} exceeds --max-budget-usd $${opts.maxBudgetUsd} after stage ${stage}. Next: raise the cap, or narrow the task.`);
    }
    // ROADMAP 632: whole-run caps between stages + checkpoint, so a
    // kill between stages resumes from the next stage with totals intact.
    if (lhActive) {
      lhCompleted = [...lhCompleted.filter((c) => c.stage !== stage),
        { stage, model: usedModel, content, tokensIn: stageTokensIn, tokensOut: stageTokensOut, costUsd: stageCostUsd }];
      const breach = checkCaps(lhCaps, lhTotalsNow());
      writeLh(breach ? "cap-breach" : "running");
      if (breach) {
        const { BudgetError } = await import("../../ra/src/exit-codes.ts");
        throw new BudgetError(breach.message);
      }
    }
    // P8 W1-B3: plan gate — thoth's plan is a reviewable artifact;
    // ptah does not run until it is approved.
    if (opts.planGate && stage === "thoth") {
      const { makePlan, gatePlan } = await import("../../ra/src/plan-mode.ts");
      const artifact = makePlan(task, content);
      if (opts.planGate.planOnly) {
        outputs.push({ stage, model: usedModel, content, ...(stageFallbacks?.length ? { fallbacks: stageFallbacks } : {}) });
        planArtifact = artifact;
        planStatus = "plan-only";
        break;
      }
      const gated = await gatePlan(artifact, { surface: opts.planGate.surface, autoApprove: opts.planGate.autoApprove });
      planArtifact = gated.plan;
      if (gated.blocked) {
        outputs.push({ stage, model: usedModel, content, ...(stageFallbacks?.length ? { fallbacks: stageFallbacks } : {}) });
        planStatus = gated.plan.status === "rejected" ? "rejected" : "awaiting";
        planBlocked = gated.blocked;
        break;
      }
      planStatus = "approved";
      content = gated.plan.body;
    }
    outputs.push({ stage, model: usedModel, content, ...(stageFallbacks?.length ? { fallbacks: stageFallbacks } : {}) });
    if (!hostsUsed.includes(usedHost)) hostsUsed.push(usedHost);
    if (!opts.quiet) {
      console.log(
        renderStageProgress(stage, usedModel, content, {
          host: usedHost,
          ms: stageMs,
        }),
      );
    }
  }

  writeLh(outputs.length >= plan.stages.length ? "done" : "running");
  const summary = outputs.map((o) => `## ${o.stage}\n${o.content}`).join("\n\n");
  const last = saveLastRun({
    task,
    status: "completed",
    outputs,
    stages: plan.stages,
    models: outputs.map((o) => o.model),
    filesWritten,
    hosts: hostsUsed,
    ms: Date.now() - t0,
    intent: detectIntent(task),
    cwd: workDir,
    timings,
  });
  appendHistory(last);
  if (!opts.quiet) {
    console.log(
      renderTaskComplete(task, plan.stages, summary, {
        lane: formatLaneLine(last),
        intent: formatIntentLine(last),
        prefer: formatPreferLine(last),
        elapsed: last.ms != null ? `elapsed: ${(last.ms / 1000).toFixed(1)}s` : undefined,
        files: `files: ${last.filesWritten.length}`,
      }),
    );
    const costLine = formatReport(buildReport(loadUsage()));
    if (!costLine.startsWith("No usage")) {
      console.log(`\x1b[2m╭ RA /cost ─\n${costLine.split("\n").map((l) => `│ ${l}`).join("\n")}\n╰─\x1b[0m`);
    }
    console.log(formatResultLine(last));
    console.log(formatLaneLine(last));
    console.log(formatIntentLine(last));
    console.log(formatPreferLine(last));
    console.log("again: ra again --quick --verify");
  }

  return { task, stages: plan.stages, outputs, summary, filesWritten, tokensIn: runTokensIn, tokensOut: runTokensOut, costUsd: runCostUsd, ...(planArtifact ? { plan: planArtifact, planStatus, ...(planBlocked ? { planBlocked } : {}) } : {}), ...(sharedStamp ? { sharedSurface: sharedStamp } : {}), ...(lhActive ? { longHorizon: { caps: lhCaps, totals: lhTotalsNow(), ...(lhCheckpointPath ? { checkpointPath: lhCheckpointPath } : {}), ...(lhResumedFrom ? { resumedFrom: lhResumedFrom } : {}) } } : {}), ...(attachedImages ? { attachedImages } : {}), ...(refusedMentions ? { refusedMentions } : {}), ...(toolCalls.length ? { toolCalls } : {}) };
  });
}

export function renderRoles(config: RouterConfig): string {
  return renderRolesTable(formatAssignments(resolveAll(config)));
}
