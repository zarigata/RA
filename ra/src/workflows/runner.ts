// Workflow runner (P4.9): executes a validated definition on the
// Legion scheduler. Agent/tool steps compile to LegionTasks (lanes,
// backpressure, reserve-before-spawn budgets, scope claims, worktree
// isolation, result cache, hook seams all reused); MoA steps run the
// layered mixture; gates and branches are deterministic runner
// control flow. Every step posts Board tree events
// (workflow → steps → subagents) and the run record checkpoints
// after every wave.
//
// Budget contract: the runner pre-checks each wave against the
// workflow budget and the lead enforces per-task caps underneath.
// A budget or policy denial saves the record, then throws
// BudgetError (exit 5). A failed gate with onFail "stop" ends the
// run as failed (exit 1); routing recovers and annotates.

import { existsSync } from "node:fs";
import { readTextFileHead } from "../server/bounded-json.ts";
import { join } from "node:path";
import { estimateCost } from "../../../anubis/src/cost.ts";
import { loadRaConfig, type RaConfig } from "../../../anubis/src/config.ts";
import { BudgetError } from "../exit-codes.ts";
import { HookRuntime } from "../hooks/runtime.ts";
import { validateHooksConfig } from "../hooks/config.ts";
import { summarize } from "../hooks/runtime.ts";
import { LegionLead } from "../legion/lead.ts";
import { runToolWorker } from "../legion/tool-workers.ts";
import { compressReturn } from "../legion/context.ts";
import type { LegionTask, LlmRunner, TreeEmitter } from "../legion/types.ts";
import { runLayeredMoa, type LayeredMoaResult } from "../moa/layers.ts";
import { packRoot, packToLegionConfig, type ProjectPack } from "../packs/pack.ts";
import { ANUBIS_HOME } from "../paths.ts";
import { attributionFromModels, attributionFromMoaError, attributionFromStepOutputs, sanitizeModelAttribution } from "../model-attribution.ts";
import { collectToolCallEvent, sanitizeToolCalls, type CollectedToolCall } from "../run-events.ts";
import { defaultRunsDir, saveRunRecord } from "./runs.ts";
import {
  WorkflowConfigError,
  type AgentStep,
  type BranchStep,
  type ChildStep,
  type GateStep,
  type MoaStep,
  type ParallelStep,
  type StepOutput,
  type ToolStep,
  type WorkflowDef,
  type WorkflowRunRecord,
  type WorkflowStep,
} from "./types.ts";
import { ancestorsOf, dependencyGraph, validateWorkflow } from "./validate.ts";
import { armProcKill, readProcOutputCapped } from "../proc-output.ts";

/** Gate command/test check kill bound. PROVISIONAL. */
export const WORKFLOW_CHECK_TIMEOUT_MS = 600_000;

/** PROVISIONAL head cap for file-contains gate checks (W1-m). */
export const WORKFLOW_FILE_CONTAINS_HEAD_BYTES = 4 * 1024 * 1024;

export interface WorkflowRunOptions {
  cwd: string;
  /** Resolved inputs (resolveInputs output). */
  inputs: Record<string, unknown>;
  mode?: "recorded" | "live";
  pack?: ProjectPack;
  /**
   * Run the pack's tools/writes against this root instead of the
   * pack's bound root (live-readiness): the fleet pilot runs its
   * Legion leg inside a dedicated worktree, so pack tools must
   * execute there, not in the fleet main tree. CLI passes it only
   * when --cwd was explicit.
   */
  packRootOverride?: string;
  emitTree?: TreeEmitter;
  /** Test seam / live override for the LLM lane. */
  runLlm?: LlmRunner;
  hooks?: HookRuntime;
  runsDir?: string;
  /** MoA team-board root override (tests). */
  boardRoot?: string;
  onProgress?: (message: string) => void;
  /**
   * Approval broker for per-tool asks inside live agent steps
   * (Board launcher passes its forced-"ask" page surface; absent =
   * config policy, the CLI behaviour).
   */
  approvals?: import("../approvals.ts").ApprovalBroker;
}

const SUMMARY_CAP = 4000;

/** W1-m PROVISIONAL entry caps for runWorkflow junk def/inputs. */
export const WORKFLOW_RUN_INPUT_KEYS_MAX = 1024;
export const WORKFLOW_RUN_INPUT_STRING_MAX = 1024 * 1024;
export const WORKFLOW_RUN_INPUT_DEPTH_MAX = 32;
export const WORKFLOW_RUN_INPUT_NODES_MAX = 16384;
const RUN_PATH_MAX = 4096;
const RUN_IDENTITY_MAX = 512;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const runRefuse = (what: string): never => {
  throw new WorkflowConfigError(`workflow run: ${what}`);
};

/** Deep-copy inputs, refusing non-JSON/hostile shapes by name. */
function sanitizeRunInputs(raw: unknown): Record<string, unknown> {
  if (raw === undefined) return {};
  if (!isPlainObject(raw)) runRefuse("inputs must be an object of resolved input values");
  let nodes = 0;
  const copy = (v: unknown, depth: number, seen: Set<object>): unknown => {
    if (++nodes > WORKFLOW_RUN_INPUT_NODES_MAX) runRefuse(`inputs exceed the ${WORKFLOW_RUN_INPUT_NODES_MAX}-node cap`);
    if (depth > WORKFLOW_RUN_INPUT_DEPTH_MAX) runRefuse(`inputs exceed the ${WORKFLOW_RUN_INPUT_DEPTH_MAX}-level depth cap`);
    if (typeof v === "string") {
      if (v.length > WORKFLOW_RUN_INPUT_STRING_MAX) runRefuse(`an input string exceeds the ${WORKFLOW_RUN_INPUT_STRING_MAX}-char cap`);
      return v;
    }
    if (typeof v === "number") {
      if (!Number.isFinite(v)) runRefuse("inputs must be JSON values (non-finite number)");
      return v;
    }
    if (v === null || typeof v === "boolean") return v;
    if (Array.isArray(v)) {
      if (seen.has(v)) runRefuse("inputs must be JSON values (cyclic value)");
      seen.add(v);
      const out = v.map((item) => copy(item, depth + 1, seen));
      seen.delete(v);
      return out;
    }
    if (isPlainObject(v)) {
      if (seen.has(v)) runRefuse("inputs must be JSON values (cyclic value)");
      seen.add(v);
      const out: Record<string, unknown> = {};
      for (const [k, item] of Object.entries(v)) {
        if (k.length > RUN_IDENTITY_MAX) runRefuse(`an input key exceeds the ${RUN_IDENTITY_MAX}-char cap`);
        if (item !== undefined) out[k] = copy(item, depth + 1, seen);
      }
      seen.delete(v);
      return out;
    }
    return runRefuse("inputs must be JSON values (string/number/boolean/null/array/object)");
  };
  const keys = Object.keys(raw as Record<string, unknown>);
  if (keys.length > WORKFLOW_RUN_INPUT_KEYS_MAX) runRefuse(`inputs exceed the ${WORKFLOW_RUN_INPUT_KEYS_MAX}-key cap`);
  return copy(raw, 0, new Set()) as Record<string, unknown>;
}

function boundedRunPath(v: unknown, what: string, required: boolean): string | undefined {
  if (v === undefined && !required) return undefined;
  if (typeof v !== "string" || v.length === 0 || v.length > RUN_PATH_MAX) {
    runRefuse(`${what} must be a non-empty string of at most ${RUN_PATH_MAX} chars`);
  }
  return v as string;
}

/**
 * W1-m: entry null/hostile bounds. Junk def/opts used to crash raw
 * (null.packInventory, hooks.hasHooks, pack.tools), silently run
 * (numeric cwd, string inputs, junk mode = recorded, 5 MB input
 * prompt), or crash at checkpoint save (cyclic/BigInt inputs).
 * PROVISIONAL deny/default: named WorkflowConfigError refusals,
 * sanitized input copy, normal defs/opts identical.
 */
function normalizeRunEntry(
  defIn: WorkflowDef,
  optsIn: WorkflowRunOptions,
): { def: WorkflowDef; opts: WorkflowRunOptions } {
  if (!isPlainObject(defIn)) runRefuse("definition must be an object (export default defineWorkflow({ ... }))");
  if (!isPlainObject(optsIn)) runRefuse("options must be an object with cwd and inputs");
  let def: WorkflowDef;
  let opts: WorkflowRunOptions;
  try {
    // Spread once: a throwing getter refuses here by name instead of
    // leaking its thrown value mid-run; later reads hit the copy.
    def = { ...(defIn as Record<string, unknown>) } as WorkflowDef;
    opts = { ...(optsIn as Record<string, unknown>) } as WorkflowRunOptions;
    if (def.recordedHandlers !== undefined) {
      if (!isPlainObject(def.recordedHandlers)) runRefuse("recordedHandlers must be an object of handler functions");
      const handlers = { ...def.recordedHandlers };
      for (const handler of Object.values(handlers)) {
        if (typeof handler !== "function") runRefuse("recordedHandlers values must be functions");
      }
      def = { ...def, recordedHandlers: handlers };
    }
    opts = { ...opts, inputs: sanitizeRunInputs(opts.inputs) };
  } catch (e) {
    if (e instanceof WorkflowConfigError) throw e;
    runRefuse("definition or options could not be read (a property access threw)");
  }
  boundedRunPath(opts!.cwd, "cwd", true);
  boundedRunPath(opts!.runsDir, "runsDir", false);
  boundedRunPath(opts!.boardRoot, "boardRoot", false);
  boundedRunPath(opts!.packRootOverride, "packRootOverride", false);
  if (opts!.mode !== undefined && opts!.mode !== "recorded" && opts!.mode !== "live") {
    runRefuse('mode must be "recorded" or "live"');
  }
  for (const key of ["emitTree", "runLlm", "onProgress"] as const) {
    if (opts![key] !== undefined && typeof opts![key] !== "function") runRefuse(`${key} must be a function`);
  }
  if (opts!.hooks !== undefined) {
    const h = opts!.hooks as unknown as Record<string, unknown>;
    if (!h || typeof h !== "object" || typeof h.hasHooks !== "function" || typeof h.fire !== "function" || typeof h.fireStop !== "function") {
      runRefuse("hooks must be a HookRuntime");
    }
  }
  if (opts!.approvals !== undefined && (!opts!.approvals || typeof opts!.approvals !== "object")) {
    runRefuse("approvals must be an approval broker object");
  }
  if (opts!.pack !== undefined) {
    const pack = opts!.pack as unknown as Record<string, unknown>;
    try {
      const suites = pack?.suites as Record<string, unknown> | undefined;
      if (
        !isPlainObject(pack) ||
        typeof pack.name !== "string" || pack.name.length === 0 || pack.name.length > RUN_IDENTITY_MAX ||
        typeof pack.root !== "string" || pack.root.length === 0 || pack.root.length > RUN_PATH_MAX ||
        !Array.isArray(pack.tools) || pack.tools.length > WORKFLOW_RUN_INPUT_KEYS_MAX ||
        !isPlainObject(suites) || !Array.isArray(suites.scoped) || !isPlainObject(suites.battery)
      ) runRefuse("pack must be a loaded project pack (name/root/tools/suites)");
    } catch (e) {
      if (e instanceof WorkflowConfigError) throw e;
      runRefuse("pack could not be read (a property access threw)");
    }
  }
  return { def: def!, opts: opts! };
}

function renderTemplate(
  text: string,
  ctx: { inputs: Record<string, unknown>; outputs: Map<string, StepOutput>; cwd: string; item?: unknown; index?: number },
): string {
  return text.replace(/\{(input\.[a-zA-Z][a-zA-Z0-9_]*|[a-z][a-z0-9-]*\.(?:summary|artifacts|status)|item(?:\.[a-zA-Z][a-zA-Z0-9_]*)?|index|cwd)\}/g, (_m, ref: string) => {
    if (ref === "cwd") return ctx.cwd;
    if (ref === "index") return String(ctx.index ?? 0);
    if (ref === "item") return typeof ctx.item === "string" ? ctx.item : JSON.stringify(ctx.item ?? null);
    if (ref.startsWith("item.")) {
      const v = (ctx.item as Record<string, unknown> | undefined)?.[ref.slice(5)];
      return typeof v === "string" ? v : JSON.stringify(v ?? null);
    }
    if (ref.startsWith("input.")) {
      const v = ctx.inputs[ref.slice(6)];
      return typeof v === "string" ? v : JSON.stringify(v ?? null);
    }
    const [stepId, field] = ref.split(".") as [string, string];
    const out = ctx.outputs.get(stepId);
    if (!out) return "";
    if (field === "summary") return out.summary.slice(0, SUMMARY_CAP);
    if (field === "artifacts") return out.artifacts.join("\n");
    return out.status;
  });
}

function renderValue(
  value: unknown,
  ctx: { inputs: Record<string, unknown>; outputs: Map<string, StepOutput>; cwd: string; item?: unknown; index?: number },
): unknown {
  if (typeof value === "string") return renderTemplate(value, ctx);
  if (Array.isArray(value)) return value.map((v) => renderValue(v, ctx));
  if (value && typeof value === "object") {
    const ref = (value as Record<string, unknown>).ref;
    if (typeof ref === "string") {
      if (ref.startsWith("input.")) return ctx.inputs[ref.slice(6)];
      const [stepId, field] = ref.split(".") as [string, string | undefined];
      const out = ctx.outputs.get(stepId);
      if (!out) return field === "artifacts" ? [] : "";
      return field === "artifacts" ? out.artifacts : field === "status" ? out.status : out.summary;
    }
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, renderValue(v, ctx)]));
  }
  return value;
}

/** W1-m: recorded handler returns must be bounded strings. */
function recordedText(v: unknown): string {
  if (typeof v !== "string") throw new Error("workflow recorded handler must return a string");
  return v.length > WORKFLOW_RUN_INPUT_STRING_MAX ? v.slice(0, WORKFLOW_RUN_INPUT_STRING_MAX) : v;
}

/** Recorded LLM lane for workflows: handlers keyed by step id, honest chars/4. */
function recordedWorkflowLane(def: WorkflowDef, runId: string): LlmRunner {
  return async ({ task, model, prompt, cwd }) => {
    const stepId = task.id.startsWith(`${runId}-`) ? task.id.slice(runId.length + 1).replace(/-sub$/, "") : task.id;
    const handlers = def.recordedHandlers ?? {};
    const handler = handlers[stepId] ?? Object.entries(handlers).find(([key]) => !key.startsWith("moa:") && stepId.startsWith(key))?.[1];
    const text = handler
      ? recordedText(await handler(prompt, cwd))
      : `Recorded lane completed "${task.title}" from a ${prompt.length}-char scoped packet.`;
    const tokensIn = Math.ceil(prompt.length / 4);
    const tokensOut = Math.ceil(text.length / 4);
    await new Promise((r) => setTimeout(r, 120 + Math.ceil(tokensOut / 20)));
    return { text, tokensIn, tokensOut, costUsd: estimateCost(model, tokensIn, tokensOut) };
  };
}

/** Live LLM lane: Legion tasks through the real agent runner. */
function liveWorkflowLane(config: RaConfig, approvals?: import("../approvals.ts").ApprovalBroker): LlmRunner {
  const roleMap: Record<string, string> = { scout: "scout", builder: "general", critic: "general", verify: "general", docs: "general", planner: "general" };
  return async ({ task, model, prompt, cwd }) => {
    const { runTaskAgent } = await import("../agent.ts");
    const { loadEnv } = await import("../../../anubis/src/env.ts");
    const role = roleMap[task.role] ?? "general";
    const cfg: RaConfig = { ...config, agent: { ...config.agent, [role]: { ...config.agent?.[role], model } } };
    // P11.2 residual: collect the agent loop's executed tool calls so
    // the step output (and Board session turn) carry them. On throw,
    // calls executed before the failure ride the error for salvage.
    const toolCalls: CollectedToolCall[] = [];
    const onEvent = (e: Parameters<typeof collectToolCallEvent>[1]) => collectToolCallEvent(toolCalls, e);
    let result;
    try {
      result = await runTaskAgent(role, prompt, cfg, { cwd }, loadEnv(ANUBIS_HOME), approvals ? { approvals, onEvent } : { maxSteps: 16, onEvent });
    } catch (e) {
      if (toolCalls.length && e && typeof e === "object") (e as { toolCalls?: CollectedToolCall[] }).toolCalls = toolCalls;
      throw e;
    }
    const tokensIn = Math.ceil(prompt.length / 4);
    const tokensOut = Math.ceil(result.output.length / 4);
    return { text: result.output, tokensIn, tokensOut, costUsd: estimateCost(model, tokensIn, tokensOut), ...(toolCalls.length ? { toolCalls } : {}) };
  };
}

function loadConfigSafe(): RaConfig | undefined {
  try {
    return loadRaConfig(ANUBIS_HOME);
  } catch {
    return undefined;
  }
}

function buildHooks(opts: WorkflowRunOptions, sessionId: string, emitTree: TreeEmitter): HookRuntime {
  if (opts.hooks) return opts.hooks;
  let configHooks: ReturnType<typeof validateHooksConfig>["hooks"] = [];
  try {
    configHooks = validateHooksConfig(loadRaConfig(ANUBIS_HOME).hooks).hooks;
  } catch { /* no readable ra.json: pack hooks only */ }
  return new HookRuntime([...configHooks, ...(opts.pack?.hooks ?? [])], {
    sessionId,
    projectRoot: opts.pack ? packRoot(opts.pack) : opts.cwd,
    emitTree: (e) => emitTree(e),
  });
}

interface CompiledWave {
  tasks: LegionTask[];
  /** taskId → step output slot (stepId or childId). */
  taskStep: Map<string, string>;
  /** taskId → Board node id to parent under. */
  taskNode: Map<string, string>;
  moa: Array<{ step: MoaStep; nodeId: string; item?: unknown; index?: number; parentStepId?: string }>;
  budgets: number;
}

export async function runWorkflow(def: WorkflowDef, opts: WorkflowRunOptions): Promise<WorkflowRunRecord> {
  ({ def, opts } = normalizeRunEntry(def, opts));
  // P5.4: packInventory workflows derive their steps from the bound
  // pack's inventory spec; expansion re-validates strictly below.
  if (def.packInventory) {
    if (!opts.pack) {
      throw new WorkflowConfigError(`workflow '${def.name}' derives its steps from a pack inventory spec — run with --pack <pack>`);
    }
    const { expandPackInventory } = await import("./pack-inventory.ts");
    def = expandPackInventory(def, opts.pack);
  }
  if (def.requiresPack && !opts.pack) {
    throw new WorkflowConfigError(`workflow '${def.name}' requires pack '${def.requiresPack}' (run with --pack ${def.requiresPack})`);
  }
  if (def.requiresPack && opts.pack && opts.pack.name !== def.requiresPack) {
    throw new WorkflowConfigError(`workflow '${def.name}' requires pack '${def.requiresPack}' (got '${opts.pack.name}')`);
  }
  const packTools = opts.pack ? Object.keys(packToLegionConfig(opts.pack).tools ?? {}) : [];
  const { errors } = validateWorkflow(def, { knownTools: packTools, strictTools: true });
  if (errors.length) throw new WorkflowConfigError(`workflow '${def.name}' is invalid: ${errors.join("; ")}`);

  const mode = opts.mode ?? "recorded";
  const runId = `wf-${Date.now().toString(36)}-${def.name}`;
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const outputs = new Map<string, StepOutput>();
  const skipped = new Set<string>();
  const routedFrom = new Map<string, string>(); // gateId → routeTo target
  const annotations: string[] = [];
  let spent = 0;
  let denied = false;
  let gateStopped = false;

  const graph = dependencyGraph(def);
  const byId = new Map(def.steps.map((s) => [s.id, s]));
  const stepNodeId = (stepId: string) => `${runId}-${stepId}`;

  const record: WorkflowRunRecord = {
    id: runId,
    workflow: def.name,
    description: def.description,
    mode,
    ...(opts.pack ? { pack: opts.pack.name } : {}),
    cwd: opts.cwd,
    inputs: opts.inputs,
    status: "running",
    startedAt,
    budgetTokens: def.budgetTokens,
    steps: [],
    totals: { steps: def.steps.length, done: 0, skipped: 0, toolSteps: 0, llmCalls: 0, tokensIn: 0, tokensOut: 0, costUsd: 0, wallMs: 0, denied: 0 },
    annotations,
  };
  const checkpoint = () => {
    record.steps = def.steps.map((s) => outputs.get(s.id)).filter((o): o is StepOutput => !!o);
    // ROADMAP 803: top-level attribution from actual step models, so
    // CLI runs list + record readers need not re-derive. Absent when
    // no model has run — never guessed from the definition.
    const model = attributionFromStepOutputs(record.steps);
    if (model) record.model = model; else delete record.model;
    record.totals.wallMs = Date.now() - t0;
    saveRunRecord(record, opts.runsDir ?? defaultRunsDir());
  };

  // Board tree: workflow root → step nodes → subagent nodes. The
  // lead's own root is swallowed; its task nodes re-parent under
  // their step node; hook annotations re-parent likewise.
  let leadId = "";
  const taskNodeMap = new Map<string, string>();
  const emit = async (event: Parameters<TreeEmitter>[0]) => {
    try {
      await opts.emitTree?.(event);
    } catch { /* Board is observability only */ }
  };
  const wrappedEmit: TreeEmitter = async (event) => {
    if (event.id === leadId) return;
    // Lead task nodes carry parentId=leadId; their step node is keyed
    // by the task's own id. Hook annotations carry the task id as
    // parentId. Both resolve through taskNodeMap.
    const parent = taskNodeMap.get(event.id) ?? (event.parentId ? (taskNodeMap.get(event.parentId) ?? (event.parentId === leadId ? runId : event.parentId)) : runId);
    await emit({ ...event, parentId: parent });
  };

  const hooks = buildHooks(opts, runId, wrappedEmit);
  const config = loadConfigSafe();
  const legionBase = opts.pack
    ? packToLegionConfig(opts.pack)
    : ((config as unknown as Record<string, unknown> | undefined)?.legion as Record<string, unknown> | undefined) ?? {};
  const workflowTools: Record<string, { command: string[]; description?: string; timeoutMs?: number; outputCapLines?: number }> = {};
  for (const [name, tool] of Object.entries(def.tools ?? {})) {
    workflowTools[name] = { ...tool, command: tool.command.map((c) => c.replaceAll("{cwd}", opts.cwd)) };
  }
  const legionConfig = {
    ...legionBase,
    tools: { ...((legionBase.tools as Record<string, unknown>) ?? {}), ...workflowTools },
    projectBudgetTokens: def.budgetTokens,
    maxSubagents: 128,
  };
  const leadCwd = opts.packRootOverride ?? (opts.pack ? packRoot(opts.pack) : opts.cwd);
  const lead = new LegionLead({
    project: `workflow-${def.name}`,
    cwd: leadCwd,
    config: legionConfig,
    runLlm: opts.runLlm ?? (mode === "live" && config ? liveWorkflowLane(config, opts.approvals) : recordedWorkflowLane(def, runId)),
    emitTree: wrappedEmit,
    hooks,
  });
  leadId = `legion-workflow-${def.name}-lead`;

  const emitStep = async (step: WorkflowStep | ChildStep, nodeId: string, parentId: string, status: "running" | "done" | "error", out?: StepOutput) => {
    await emit({
      id: nodeId,
      parentId,
      role: step.kind === "tool" ? `tool:${step.tool}` : step.kind === "agent" ? step.role : step.kind,
      task: step.title ?? step.id,
      status,
      kind: step.kind === "tool" || step.kind === "gate" ? "tool" : "llm",
      tokensIn: out?.tokensIn,
      tokensOut: out?.tokensOut,
      costUsd: out?.costUsd,
      budgetTokens: "budgetTokens" in step ? step.budgetTokens : undefined,
      result: out ? compressReturn(out.summary, 280) : undefined,
      testStatus: out?.testStatus,
    });
  };

  await emit({
    id: runId,
    role: "workflow",
    task: `${def.name} — ${def.description}`,
    status: "running",
    kind: "llm",
    budgetTokens: def.budgetTokens,
  });
  checkpoint();

  const finishDenied = async (reason: string): Promise<never> => {
    record.status = "denied";
    record.endedAt = new Date().toISOString();
    annotations.push(reason);
    checkpoint();
    await emit({ id: runId, role: "workflow", task: `${def.name} — ${def.description}`, status: "error", kind: "llm", budgetTokens: def.budgetTokens, result: reason.slice(0, 280) });
    throw new BudgetError(reason);
  };

  if (hooks.hasHooks("SessionStart")) {
    const started = await hooks.fire("SessionStart", { agent: { role: "workflow" }, nodeId: runId });
    if (started.blocked) await finishDenied(`workflow denied by hook '${started.blockedBy}': ${started.reason ?? "denied"}`);
  }

  const depSatisfied = (stepId: string, dep: string): boolean => {
    const out = outputs.get(dep);
    if (!out) return false;
    if (out.status === "done") return true;
    // Gate routing rescue: a routed gate satisfies its target (and
    // everything downstream of the target). The rescue also passes
    // through intermediaries the routing itself skipped — e.g. a
    // branch on the failed gate: the branch never ran, but the
    // routed target must not die in the skip cascade.
    for (const [gateId, target] of routedFrom) {
      const rescued = stepId === target || ancestorsOf(graph, stepId).has(target);
      if (!rescued) continue;
      if (dep === gateId || ancestorsOf(graph, dep).has(gateId)) return true;
    }
    return false;
  };
  const depFailed = (dep: string): boolean => {
    if (skipped.has(dep)) return true;
    const out = outputs.get(dep);
    return !!out && out.status !== "done" && !routedFrom.has(dep);
  };

  // P5.6 forEach artifact budgeting: resolve the item list before the
  // wave compiles so the budget pre-check reserves the ACTUAL per-item
  // cost. Array sources are known directly; a string input is a glob
  // pattern counted by the zero-token glob tool worker (pre-pass).
  // Anything else is unknown: the wave reserves the maxItems cap and
  // the run record carries the named warning.
  const resolveForEachItems = async (step: ParallelStep): Promise<{ items: unknown[]; known: boolean }> => {
    const fe = step.forEach!;
    const source = fe.over.startsWith("input.")
      ? opts.inputs[fe.over.slice(6)]
      : outputs.get(fe.over.split(".")[0]!)?.artifacts;
    if (Array.isArray(source)) return { items: source, known: true };
    if (typeof source === "string" && source.trim()) {
      const outcome = await runToolWorker("glob", { pattern: source }, leadCwd, legionConfig as never);
      return { items: outcome.artifacts, known: true };
    }
    return { items: [], known: false };
  };

  const compileChild = (
    child: ChildStep,
    wave: CompiledWave,
    parentStepId: string | undefined,
    item: unknown,
    index: number,
    siblingIds: Set<string>,
  ): void => {
    const ctx = { inputs: opts.inputs, outputs, cwd: opts.cwd, item, index };
    const instanceId = item !== undefined ? `${child.id}-${index}` : child.id;
    const nodeId = stepNodeId(instanceId);
    if (child.kind === "moa") {
      wave.moa.push({ step: child, nodeId, item, index, parentStepId });
      wave.budgets += child.budgetTokens;
      return;
    }
    if (child.kind === "gate") return; // gates inside parallel run after the wave's tasks
    const taskId = `${runId}-${instanceId}-sub`;
    taskNodeMap.set(taskId, nodeId);
    wave.taskStep.set(taskId, instanceId);
    wave.taskNode.set(taskId, nodeId);
    const after = [...(child.inputs ?? [])].filter((d) => siblingIds.has(d)).map((d) => `${runId}-${d}-sub`);
    if (child.kind === "agent") {
      wave.tasks.push({
        id: taskId,
        title: child.title ?? child.id,
        role: child.role,
        prompt: renderTemplate(child.prompt, ctx),
        packetFiles: (child.packetFiles ?? []).map((f) => renderTemplate(f, ctx)),
        scopes: (child.scopes ?? []).map((s) => renderTemplate(s, ctx)),
        budgetTokens: child.budgetTokens,
        model: child.model,
        write: child.write,
        priority: child.priority,
        after,
      });
      wave.budgets += child.budgetTokens;
    } else {
      wave.tasks.push({
        id: taskId,
        title: child.title ?? child.id,
        role: "scout",
        tool: { name: child.tool, args: renderValue(child.args ?? {}, ctx) as Record<string, unknown>, deps: (child.deps ?? []).map((d) => renderTemplate(d, ctx)) },
        scopes: (child.scopes ?? []).map((s) => renderTemplate(s, ctx)),
        write: child.write,
        priority: child.priority,
        after,
      });
    }
  };

  const runMoaStep = async (step: MoaStep, nodeId: string, item: unknown, index: number): Promise<StepOutput> => {
    const t = Date.now();
    const ctx = { inputs: opts.inputs, outputs, cwd: opts.cwd, item, index };
    const prompt = renderTemplate(step.prompt, ctx);
    await emitStep(step, nodeId, runId, "running");
    const moaConfig: RaConfig = config ?? ({ model: "recorded-a", small_model: "recorded-b" } as RaConfig);
    const recorded = mode === "recorded";
    const handler = def.recordedHandlers?.[`moa:${step.id}`];
    const synthHandler = def.recordedHandlers?.[`moa:${step.id}:synthesis`];
    let result: LayeredMoaResult;
    try {
      result = await runLayeredMoa(prompt, moaConfig, { cwd: opts.cwd }, {
        models: step.models ?? (recorded ? ["recorded-a", "recorded-b"] : undefined),
        critics: step.critics,
        role: step.role,
        layers: step.layers,
        budgetUsd: step.budgetUsd,
        boardName: `workflow-${def.name}-${step.id}`,
        boardRoot: opts.boardRoot,
        ...(recorded
          ? {
              runAgent: async (role: string, task: string, cfg: RaConfig) => {
                const model = cfg.agent?.[role]?.model ?? "recorded";
                const output = handler
                  ? recordedText(await handler(task, opts.cwd))
                  : task.includes("Critique them")
                    ? `Recorded critique (${role} on ${model}): proposals agree on the files in scope; the strongest elements are the concrete file references; risks: unverified claims need the gate step.`
                    : `Recorded proposal (${role} on ${model}): reviewed the change in the prompt; key files: ${[...new Set(task.match(/(?:[\w.-]+\/)*[\w.-]+\.(?:ts|py|go|md|json)\b/g) ?? [])].slice(0, 6).join(", ") || "none named"}. Assessment: scoped, testable, no unrelated edits.`;
                return { role, model, output, status: "done" as const };
              },
              synthesize: async (task: string, results) =>
                synthHandler
                  ? recordedText(await synthHandler(task, opts.cwd))
                  : `Synthesis (recorded): ${results.length} proposal(s) considered; consensus on the scoped change with gate verification. ${results[0]?.output.slice(0, 240) ?? ""}`,
            }
          : {}),
      });
    } catch (e) {
      // ROADMAP 803: hard error after partial MoA work stamps the
      // completed partial results; pre-flight refusals stay bare.
      const model = attributionFromMoaError(e);
      // P11.2 residual: calls executed by partial MoA cards ride too.
      const partialCalls = sanitizeToolCalls(
        ((e as { results?: Array<{ toolCalls?: unknown }> } | null)?.results ?? []).flatMap((r) => r.toolCalls ?? []),
      );
      const out: StepOutput = { stepId: step.id, kind: "moa", status: "error", summary: e instanceof Error ? e.message : String(e), artifacts: [], tokensIn: 0, tokensOut: 0, costUsd: 0, ms: Date.now() - t, ...(model ? { model } : {}), ...(partialCalls.length ? { toolCalls: partialCalls } : {}) };
      await emitStep(step, nodeId, runId, "error", out);
      return out;
    }
    for (const [i, r] of result.results.entries()) {
      await emit({
        id: `${nodeId}-moa-${i}`,
        parentId: nodeId,
        role: `moa:${r.role}`,
        task: `layer ${r.layer} ${r.role}`,
        status: r.status === "completed" ? "done" : "error",
        kind: "llm",
        model: r.model,
        tokensIn: r.estTokensIn,
        tokensOut: r.estTokensOut,
        costUsd: r.estCostUsd,
        result: compressReturn(r.output || r.error || "", 280),
      });
    }
    const tokensIn = result.results.reduce((s, r) => s + r.estTokensIn, 0);
    const tokensOut = result.results.reduce((s, r) => s + r.estTokensOut, 0);
    const out: StepOutput = {
      stepId: step.id,
      kind: "moa",
      status: result.status === "failed" ? "error" : "done",
      summary: compressReturn(result.synthesis || result.error || "MoA produced no synthesis"),
      artifacts: result.boardPath ? [`board:${result.boardPath}`] : [],
      tokensIn,
      tokensOut,
      costUsd: result.actualCostUsd,
      ms: Date.now() - t,
      // ROADMAP 802: actual per-result models (fallbacks included).
      ...(attributionFromModels(result.results.map((r) => r.model)) ? { model: attributionFromModels(result.results.map((r) => r.model)) } : {}),
      // P11.2 residual: executed MoA card calls, sanitized aggregate
      // (recorded lane returns none — honest absence).
      ...(sanitizeToolCalls(result.results.flatMap((r) => r.toolCalls ?? [])).length
        ? { toolCalls: sanitizeToolCalls(result.results.flatMap((r) => r.toolCalls ?? [])) }
        : {}),
    };
    await emitStep(step, nodeId, runId, out.status === "done" ? "done" : "error", out);
    return out;
  };

  const runGate = async (step: GateStep): Promise<StepOutput> => {
    const t = Date.now();
    const nodeId = stepNodeId(step.id);
    await emitStep(step, nodeId, runId, "running");
    const ctx = { inputs: opts.inputs, outputs, cwd: opts.cwd };
    let pass = false;
    let detail = "";
    try {
      const check = step.check;
      if (check.kind === "command" || check.kind === "test") {
        const argv = check.kind === "command"
          ? check.argv.map((a) => renderTemplate(a, ctx))
          : ["bun", "test", ...((renderValue(check.files ?? [], ctx) as string[]) ?? [])];
        const cwd = check.cwd ? join(opts.cwd, check.cwd) : opts.cwd;
        const proc = Bun.spawn(argv, { cwd, stdout: "pipe", stderr: "pipe" });
        // W1-m: capped output does not bound time — a hanging check
        // held the whole workflow forever. PROVISIONAL bound (test
        // checks may run real suites); timeout named, never a pass.
        const kill = armProcKill(proc, WORKFLOW_CHECK_TIMEOUT_MS);
        let out: string, err: string, code: number;
        try {
          [out, err] = await Promise.all([readProcOutputCapped(proc.stdout).then((o) => o.text), readProcOutputCapped(proc.stderr).then((o) => o.text)]);
          code = await proc.exited;
        } finally { kill.clear(); }
        pass = code === 0 && !kill.timedOut();
        const tail = `${out}${err}`.trim().split("\n").slice(-6).join("\n");
        detail = kill.timedOut()
          ? `${argv.join(" ")} → timed out after ${WORKFLOW_CHECK_TIMEOUT_MS}ms (killed)${tail ? `\n${tail}` : ""}`
          : `${argv.join(" ")} → exit ${code}${tail ? `\n${tail}` : ""}`;
      } else if (check.kind === "file-exists") {
        pass = existsSync(join(opts.cwd, renderTemplate(check.path, ctx)));
        detail = `${check.path} ${pass ? "exists" : "missing"}`;
      } else if (check.kind === "file-contains") {
        const path = join(opts.cwd, renderTemplate(check.path, ctx));
        const head = readTextFileHead(path, WORKFLOW_FILE_CONTAINS_HEAD_BYTES);
        const text = head.ok ? head.text : "";
        pass = new RegExp(check.pattern).test(text);
        detail = `${check.path} ${pass ? "matches" : "does not match"} /${check.pattern}/${head.ok && head.truncated ? ` (searched first ${WORKFLOW_FILE_CONTAINS_HEAD_BYTES} of ${head.size} bytes)` : ""}`;
      } else if (check.kind === "step-summary") {
        pass = (outputs.get(check.step)?.summary ?? "").includes(check.includes);
        detail = `step '${check.step}' summary ${pass ? "contains" : "lacks"} '${check.includes}'`;
      } else if (check.kind === "step-status") {
        pass = outputs.get(check.step)?.status === check.status;
        detail = `step '${check.step}' status is ${outputs.get(check.step)?.status ?? "missing"} (wanted ${check.status})`;
      }
    } catch (e) {
      pass = false;
      detail = e instanceof Error ? e.message : String(e);
    }
    const out: StepOutput = {
      stepId: step.id,
      kind: "gate",
      status: pass ? "done" : "error",
      summary: `gate ${pass ? "PASS" : "FAIL"}: ${detail}`,
      artifacts: [],
      tokensIn: 0,
      tokensOut: 0,
      costUsd: 0,
      ms: Date.now() - t,
      testStatus: pass ? "pass" : "fail",
    };
    await emitStep(step, nodeId, runId, pass ? "done" : "error", out);
    if (!pass) {
      if (step.onFail && typeof step.onFail === "object") {
        routedFrom.set(step.id, step.onFail.routeTo);
        annotations.push(`gate '${step.id}' failed; routed to '${step.onFail.routeTo}'`);
      } else {
        gateStopped = true;
      }
    }
    return out;
  };

  const runBranch = async (step: BranchStep): Promise<StepOutput> => {
    const nodeId = stepNodeId(step.id);
    const source = outputs.get(step.on);
    let take = false;
    if (source) {
      if (step.when.field === "status") take = source.status === step.when.equals;
      else if (step.when.field === "summaryIncludes") take = source.summary.includes(step.when.includes);
      else take = (source.testStatus ?? "unknown") === step.when.equals;
    }
    const chosen = take ? step.then : step.else;
    const rejected = take ? step.else : step.then;
    if (rejected) {
      // The rejected target leaves the pending set immediately —
      // its deps are satisfied (this branch completed), so the skip
      // cascade alone would let it run.
      skipped.add(rejected);
      pending.delete(rejected);
      outputs.set(rejected, {
        stepId: rejected,
        kind: byId.get(rejected)?.kind ?? "agent",
        status: "skipped",
        summary: `skipped: branch '${step.id}' routed to '${chosen ?? "nothing"}'`,
        artifacts: [],
        tokensIn: 0,
        tokensOut: 0,
        costUsd: 0,
        ms: 0,
      });
    }
    const out: StepOutput = {
      stepId: step.id,
      kind: "branch",
      status: "done",
      summary: `branch on '${step.on}': ${take ? "condition true" : "condition false"} → ${chosen ?? "(no else; then skipped)"}`,
      artifacts: [],
      tokensIn: 0,
      tokensOut: 0,
      costUsd: 0,
      ms: 0,
    };
    await emitStep(step, nodeId, runId, "done", out);
    return out;
  };

  const pending = new Set(def.steps.map((s) => s.id));
  while (pending.size && !gateStopped) {
    // Skip cascade: a step whose dependency failed (or was skipped)
    // without a routing rescue is skipped, transitively.
    let cascaded = true;
    while (cascaded) {
      cascaded = false;
      for (const id of [...pending]) {
        const deps = graph.get(id) ?? new Set<string>();
        if ([...deps].some((d) => depFailed(d) && !depSatisfied(id, d))) {
          pending.delete(id);
          skipped.add(id);
          outputs.set(id, { stepId: id, kind: byId.get(id)!.kind, status: "skipped", summary: "skipped: a dependency did not complete", artifacts: [], tokensIn: 0, tokensOut: 0, costUsd: 0, ms: 0 });
          cascaded = true;
        }
      }
    }
    const ready = def.steps.filter((s) => pending.has(s.id) && [...(graph.get(s.id) ?? [])].every((d) => depSatisfied(s.id, d)));
    if (!ready.length) break;
    ready.forEach((s) => pending.delete(s.id));

    const wave: CompiledWave = { tasks: [], taskStep: new Map(), taskNode: new Map(), moa: [], budgets: 0 };
    const waveSteps: WorkflowStep[] = [];
    const parallelChildren = new Map<string, StepOutput[]>();
    const parallelGates: Array<{ gate: GateStep; parentId: string }> = [];
    const forEachItems = new Map<string, { items: unknown[]; known: boolean }>();
    for (const step of ready) {
      if (step.kind === "parallel" && step.forEach) forEachItems.set(step.id, await resolveForEachItems(step));
    }

    for (const step of ready) {
      if (step.kind === "agent" || step.kind === "tool") {
        waveSteps.push(step);
        compileChild(step, wave, undefined, undefined, 0, new Set());
      } else if (step.kind === "moa") {
        waveSteps.push(step);
        wave.moa.push({ step, nodeId: stepNodeId(step.id) });
        wave.budgets += step.budgetTokens;
      } else if (step.kind === "parallel") {
        waveSteps.push(step);
        const children: StepOutput[] = [];
        parallelChildren.set(step.id, children);
        if (step.steps) {
          const siblingIds = new Set(step.steps.map((c) => c.id));
          for (const child of step.steps) {
            if (child.kind === "gate") parallelGates.push({ gate: child, parentId: step.id });
            else compileChild(child, wave, step.id, undefined, 0, siblingIds);
          }
        } else if (step.forEach) {
          const fe = step.forEach;
          const resolved = forEachItems.get(step.id) ?? { items: [], known: false };
          const items = resolved.items;
          const chunk = fe.chunk ?? 1;
          const maxItems = fe.maxItems ?? 32;
          if (!resolved.known) {
            // Count unknown at plan time: reserve the maxItems cap in
            // the wave budget (denial stays exit 5) and name the
            // warning in the run record. No instances can compile.
            const perItem = fe.step.kind === "gate" || fe.step.kind === "tool" ? 0 : fe.step.budgetTokens;
            wave.budgets += perItem * Math.ceil(maxItems / chunk);
            annotations.push(`forEach-count-unknown:${step.id} (source ${fe.over} unresolved; budgeted at maxItems ${maxItems})`);
            outputs.set(step.id, { stepId: step.id, kind: "parallel", status: "error", summary: `forEach over ${fe.over}: item count unknown at plan time — budgeted at maxItems ${maxItems}, no instances ran (warning forEach-count-unknown:${step.id})`, artifacts: [], tokensIn: 0, tokensOut: 0, costUsd: 0, ms: 0 });
            continue;
          }
          if (items.length > maxItems) {
            outputs.set(step.id, { stepId: step.id, kind: "parallel", status: "error", summary: `forEach over ${fe.over}: ${items.length} items exceed maxItems ${maxItems}`, artifacts: [], tokensIn: 0, tokensOut: 0, costUsd: 0, ms: 0 });
            continue;
          }
          const groups: unknown[][] = [];
          for (let i = 0; i < items.length; i += chunk) groups.push(items.slice(i, i + chunk));
          groups.forEach((group, gi) => {
            const item = chunk === 1 ? group[0] : group;
            if (fe.step.kind === "gate") parallelGates.push({ gate: fe.step, parentId: step.id });
            else compileChild(fe.step, wave, step.id, item, gi, new Set());
          });
        }
      }
    }

    // Budget pre-check: the wave must fit before anything spawns.
    if (spent + wave.budgets > def.budgetTokens) {
      for (const step of waveSteps) {
        outputs.set(step.id, { stepId: step.id, kind: step.kind, status: "denied", summary: `workflow budget denied: wave needs ${wave.budgets} tokens, ${def.budgetTokens - spent} remaining of ${def.budgetTokens}`, artifacts: [], tokensIn: 0, tokensOut: 0, costUsd: 0, ms: 0 });
      }
      denied = true;
      checkpoint();
      break;
    }

    for (const step of waveSteps) {
      if (step.kind === "parallel") {
        await emitStep(step, stepNodeId(step.id), runId, "running");
        // Child step nodes first, so subagent nodes parent under them.
        for (const [taskId, nodeId] of wave.taskNode) {
          if (!taskId.startsWith(runId)) continue;
          const slot = wave.taskStep.get(taskId);
          const child = [...(step.steps ?? []), ...(step.forEach ? [step.forEach.step] : [])].find((c) => slot === c.id || slot?.startsWith(`${c.id}-`));
          if (child) await emitStep(child, nodeId, stepNodeId(step.id), "running");
        }
      } else if (step.kind !== "moa") await emitStep(step, stepNodeId(step.id), runId, "running");
    }
    opts.onProgress?.(`wave: ${ready.map((s) => s.id).join(", ")}`);

    const [leadReport, moaOutputs] = await Promise.all([
      wave.tasks.length ? lead.run(wave.tasks) : Promise.resolve(undefined),
      Promise.all(wave.moa.map((m) => runMoaStep(m.step, m.nodeId, m.item, m.index ?? 0))),
    ]);

    if (leadReport) {
      for (const result of leadReport.results) {
        const slot = wave.taskStep.get(result.taskId)!;
        const step = byId.get(slot) ?? def.steps.flatMap((s) => (s.kind === "parallel" ? [...(s.steps ?? []), ...(s.forEach ? [s.forEach.step] : [])] : [])).find((c) => slot.startsWith(c.id));
        const out: StepOutput = {
          stepId: slot,
          kind: step?.kind ?? "agent",
          status: result.status === "done" ? "done" : result.status === "denied" ? "denied" : "error",
          summary: result.summary,
          artifacts: result.artifacts,
          tokensIn: result.tokensIn,
          tokensOut: result.tokensOut,
          costUsd: result.costUsd,
          ms: result.ms,
          testStatus: result.testStatus,
          // ROADMAP 802: stamp only when a model actually ran — a
          // denied spawn may carry the would-be model, tool steps
          // run no model; both stay unattributed.
          ...((step?.kind ?? "agent") === "agent" && result.status !== "denied" && sanitizeModelAttribution(result.model)
            ? { model: sanitizeModelAttribution(result.model) }
            : {}),
          // P11.2 residual: executed tool calls, sanitized (redacted,
          // capped) before they persist in the run record.
          ...(sanitizeToolCalls(result.toolCalls).length ? { toolCalls: sanitizeToolCalls(result.toolCalls) } : {}),
        };
        outputs.set(slot, out);
        spent += out.tokensIn + out.tokensOut;
        if (out.status === "denied") denied = true;
        const nodeId = wave.taskNode.get(result.taskId)!;
        const parentStep = def.steps.find((s) => s.kind === "parallel" && [...(s.steps ?? []).map((c) => c.id), ...(s.forEach ? [s.forEach.step.id] : [])].some((cid) => slot === cid || slot.startsWith(`${cid}-`)));
        if (parentStep) {
          parallelChildren.get(parentStep.id)?.push(out);
          await emit({
            id: nodeId,
            parentId: stepNodeId(parentStep.id),
            role: out.kind === "tool" ? `tool:${(step as ToolStep | undefined)?.tool ?? slot}` : out.kind === "agent" ? ((step as AgentStep | undefined)?.role ?? "builder") : out.kind,
            task: step?.title ?? slot,
            status: out.status === "done" ? "done" : "error",
            kind: out.kind === "tool" ? "tool" : "llm",
            tokensIn: out.tokensIn,
            tokensOut: out.tokensOut,
            costUsd: out.costUsd,
            result: compressReturn(out.summary, 280),
            testStatus: out.testStatus,
          });
        } else if (step) {
          await emitStep(step as WorkflowStep, nodeId, runId, out.status === "done" ? "done" : "error", out);
        }
      }
    }
    for (const out of moaOutputs) {
      outputs.set(out.stepId, out);
      spent += out.tokensIn + out.tokensOut;
    }

    // Parallel gates run after the wave's tasks (they check results).
    for (const { gate, parentId } of parallelGates) {
      const out = await runGate(gate);
      outputs.set(gate.id, out);
      parallelChildren.get(parentId)?.push(out);
    }

    // Fold parallel children into their parent step output.
    for (const step of waveSteps) {
      if (step.kind !== "parallel") continue;
      if (outputs.has(step.id)) continue; // forEach overflow already recorded
      const children = parallelChildren.get(step.id) ?? [];
      const failed = children.some((c) => c.status === "error");
      const deniedChild = children.some((c) => c.status === "denied");
      const out: StepOutput = {
        stepId: step.id,
        kind: "parallel",
        status: deniedChild ? "denied" : failed ? "error" : "done",
        summary: children.map((c) => `[${c.stepId}] ${c.summary}`).join("\n").slice(0, SUMMARY_CAP) || "parallel fan-out produced no children",
        artifacts: children.flatMap((c) => c.artifacts),
        tokensIn: children.reduce((s, c) => s + c.tokensIn, 0),
        tokensOut: children.reduce((s, c) => s + c.tokensOut, 0),
        costUsd: children.reduce((s, c) => s + c.costUsd, 0),
        ms: children.reduce((s, c) => Math.max(s, c.ms), 0),
        children,
        ...(attributionFromStepOutputs(children) ? { model: attributionFromStepOutputs(children) } : {}),
        ...(sanitizeToolCalls(children.flatMap((c) => c.toolCalls ?? [])).length
          ? { toolCalls: sanitizeToolCalls(children.flatMap((c) => c.toolCalls ?? [])) }
          : {}),
      };
      outputs.set(step.id, out);
      // forEach refs name the template child id; alias it to the
      // aggregated fan-out output so {childId.summary} resolves.
      if (step.forEach) outputs.set(step.forEach.step.id, { ...out, stepId: step.forEach.step.id });
      await emitStep(step, stepNodeId(step.id), runId, out.status === "done" ? "done" : "error", out);
    }

    // Gates and branches in this ready set run after lead/moa work.
    for (const step of ready) {
      if (step.kind === "gate") outputs.set(step.id, await runGate(step));
      else if (step.kind === "branch") outputs.set(step.id, await runBranch(step));
    }
    checkpoint();
    if (denied) break;
  }

  for (const id of pending) {
    skipped.add(id);
    outputs.set(id, { stepId: id, kind: byId.get(id)!.kind, status: "skipped", summary: gateStopped ? "skipped: gate stopped the run" : "skipped: run ended before this step", artifacts: [], tokensIn: 0, tokensOut: 0, costUsd: 0, ms: 0 });
  }

  const all = def.steps.map((s) => outputs.get(s.id)).filter((o): o is StepOutput => !!o);
  record.totals = {
    steps: def.steps.length,
    done: all.filter((o) => o.status === "done").length,
    skipped: all.filter((o) => o.status === "skipped").length,
    toolSteps: all.filter((o) => o.kind === "tool").length + all.flatMap((o) => o.children ?? []).filter((c) => c.kind === "tool").length,
    llmCalls: all.filter((o) => o.kind === "agent" || o.kind === "moa").length + all.flatMap((o) => o.children ?? []).filter((c) => c.kind === "agent" || c.kind === "moa").length,
    tokensIn: all.reduce((s, o) => s + o.tokensIn, 0),
    tokensOut: all.reduce((s, o) => s + o.tokensOut, 0),
    costUsd: all.reduce((s, o) => s + o.costUsd, 0),
    wallMs: Date.now() - t0,
    denied: all.filter((o) => o.status === "denied").length,
  };
  const lastDone = [...def.steps].reverse().map((s) => outputs.get(s.id)).find((o) => o?.status === "done");
  record.result = lastDone?.summary;
  const hasError = all.some((o) => o.status === "error" && !routedFrom.has(o.stepId));
  record.status = denied ? "denied" : hasError || gateStopped ? "failed" : "completed";
  record.endedAt = new Date().toISOString();

  if (hooks.hasHooks("TaskComplete")) {
    await hooks.fire("TaskComplete", {
      agent: { role: "workflow" },
      result: { status: record.status, summary: summarize(record.result ?? "") },
      budget: { tokensUsed: spent, tokensRemaining: def.budgetTokens - spent },
      nodeId: runId,
    });
  }
  if (hooks.hasHooks("Stop")) {
    const stop = await hooks.fireStop({ agent: { role: "workflow" }, result: { status: record.status, summary: summarize(record.result ?? "") }, nodeId: runId });
    annotations.push(...stop.annotations);
    if (stop.blocked) {
      record.status = "denied";
      checkpoint();
      await finishDenied(`workflow completion denied by Stop hook '${stop.blockedBy}': ${stop.reason ?? "denied"}`);
    }
  }
  checkpoint();
  await emit({
    id: runId,
    role: "workflow",
    task: `${def.name} — ${def.description}`,
    status: record.status === "completed" ? "done" : "error",
    kind: "llm",
    tokensIn: record.totals.tokensIn,
    tokensOut: record.totals.tokensOut,
    costUsd: record.totals.costUsd,
    budgetTokens: def.budgetTokens,
    result: `${record.totals.done}/${record.totals.steps} steps done · ${record.totals.skipped} skipped · ${record.totals.tokensIn + record.totals.tokensOut} tokens (${mode} lanes)`,
  });
  if (denied) throw new BudgetError(`workflow '${def.name}' denied: budget or policy denial (record ${runId})`);
  return record;
}
