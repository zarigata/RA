// Saved workflow scripts (P4.9): plan-in-code multi-agent runs.
// A workflow is a TypeScript module exporting a typed definition —
// the plan lives in code (fan-out, verify, synthesize), saved, named,
// re-runnable. Steps reference prior outputs by name (typed dataflow,
// never string soup): `{input.<field>}` reads a workflow input,
// `{<stepId>.summary}` / `{<stepId>.artifacts}` read a prior step's
// compressed return, and inside a parallel `forEach`, `{item}` /
// `{item.<field>}` / `{index}` read the current item.
//
// Trust model (docs/WORKFLOWS.md): workflow definitions are the
// user's own code, with the same trust as hooks (P4.8). RA validates
// structure — refs, cycles, scopes, budgets, roles, tools — and
// enforces budgets at run time; it does not sandbox the definition.

import type { SubagentRole } from "../legion/types.ts";
import type { CollectedToolCall } from "../run-events.ts";

// W1-m entry bounds (loop 0516Z, PROVISIONAL): probe pre-fix found
// this module — the one workflows file without bounds — passing junk
// straight through: defineWorkflow was identity (null/junk/huge defs
// accepted, caller mutation aliased the definition), WORKFLOW_ROLES
// was a mutable exported array (push/splice corrupted validation's
// known-roles list), and WorkflowConfigError echoed 100k-char and
// control-char messages unbounded and raw-threw on Symbol /
// hostile-toString messages. Now: roles frozen, defineWorkflow
// refuses non-plain-objects / throwing getters / over-cap containers
// by name and returns a snapshot (semantic validation stays with
// validateWorkflow), error messages bounded + control-stripped with
// hostile values never stringified. Sane inputs unchanged.
export const WORKFLOW_ROLES: SubagentRole[] = Object.freeze([
  "scout", "builder", "critic", "verify", "docs", "planner",
]) as SubagentRole[];

export type WorkflowInputType = "string" | "number" | "boolean" | "json";

export interface WorkflowInputField {
  type: WorkflowInputType;
  /** Used when --input omits the field. Type-checked at validation. */
  default?: string | number | boolean | unknown[];
  /** Required fields without a default must be passed via --input. */
  required?: boolean;
  description?: string;
}

interface StepBase {
  id: string;
  title?: string;
  /**
   * Prior step ids whose outputs this step consumes. Template refs
   * (`{stepId.summary}`) also create dependencies; `inputs` declares
   * the ones a step needs without interpolating them.
   */
  inputs?: string[];
  /** Write scopes (paths). Required on write steps; claims serialise overlaps. */
  scopes?: string[];
  /** Higher runs first within a lane. Default 0. */
  priority?: number;
}

/** One LLM subagent: role + prompt template, lane picked by matrix role fit. */
export interface AgentStep extends StepBase {
  kind: "agent";
  role: SubagentRole;
  /** Prompt template; `{input.x}` / `{stepId.summary}` / `{item}` substitute. */
  prompt: string;
  /** Model id pin; otherwise the matrix role-fit lane decides. */
  model?: string;
  /** Files packed into the subagent's scoped context packet. */
  packetFiles?: string[];
  /** Writer steps run in an isolated git worktree (swarm semantics). */
  write?: boolean;
  /** Per-step token cap; reserved against the workflow budget. */
  budgetTokens: number;
}

/** One deterministic tool-worker call (zero tokens). */
export interface ToolStep extends StepBase {
  kind: "tool";
  /** Global registry name, workflow-declared tool, or pack tool. */
  tool: string;
  /**
   * Tool args. String values template-substitute; `{ ref: "stepId" }`
   * passes that step's summary, `{ ref: "stepId.artifacts" }` its
   * artifact list.
   */
  args?: Record<string, unknown>;
  /** Files the result depends on; the Legion cache key hashes them. */
  deps?: string[];
  /** Write-class execution (worktree isolation + scope claim). */
  write?: boolean;
  budgetTokens?: number;
}

/** Proposals → critics → synthesis as one step (MoA layers). */
export interface MoaStep extends StepBase {
  kind: "moa";
  prompt: string;
  /** Proposer models (1–8 unique). Recorded mode defaults to recorded lanes. */
  models?: string[];
  /** Critic agent roles (default maat, sekhmet). */
  critics?: string[];
  /** Layer-1 proposer agent role (default general). */
  role?: string;
  layers?: number;
  budgetUsd?: number;
  budgetTokens: number;
}

export type GateCheck =
  | { kind: "command"; argv: string[]; cwd?: string }
  | { kind: "test"; files?: string[]; cwd?: string }
  | { kind: "file-exists"; path: string }
  | { kind: "file-contains"; path: string; pattern: string }
  | { kind: "step-summary"; step: string; includes: string }
  | { kind: "step-status"; step: string; status: "done" | "error" };

/** A deterministic check. Failure stops the run or routes to a step. */
export interface GateStep extends StepBase {
  kind: "gate";
  check: GateCheck;
  /** Default "stop". `{ routeTo }` skips to a later step on failure. */
  onFail?: "stop" | { routeTo: string };
}

export type BranchCondition =
  | { field: "status"; equals: string }
  | { field: "summaryIncludes"; includes: string }
  | { field: "testStatus"; equals: string };

/** Route on a prior step's output: `then` runs, `else` is skipped (and vice versa). */
export interface BranchStep extends StepBase {
  kind: "branch";
  on: string;
  when: BranchCondition;
  then: string;
  else?: string;
}

/** Steps allowed inside a parallel fan-out (no nested parallel/branch). */
export type ChildStep = AgentStep | ToolStep | MoaStep | GateStep;

/** Fan-out: static children, or one child template per input item. */
export interface ParallelStep extends StepBase {
  kind: "parallel";
  steps?: ChildStep[];
  forEach?: {
    /** `input.<field>` (array) or `<stepId>.artifacts`. */
    over: string;
    /** Items per child instance (default 1). */
    chunk?: number;
    /** Budget accounting cap: child budget × maxItems must fit the workflow budget. */
    maxItems?: number;
    step: ChildStep;
  };
  budgetTokens?: number;
}

export type WorkflowStep = AgentStep | ToolStep | MoaStep | ParallelStep | GateStep | BranchStep;
export type StepKind = WorkflowStep["kind"];

/** Workflow-declared local tool worker (argv; `{cwd}` substitutes the run root). */
export interface WorkflowToolDef {
  command: string[];
  description?: string;
  timeoutMs?: number;
  outputCapLines?: number;
}

/** Recorded-lane handler: real deterministic work for offline runs. */
export type RecordedHandler = (prompt: string, cwd: string) => Promise<string> | string;

export interface WorkflowDef {
  name: string;
  description: string;
  inputs?: Record<string, WorkflowInputField>;
  /** Total token budget; step budgets must sum within it. */
  budgetTokens: number;
  /**
   * Pack this workflow runs against (its tools resolve from the pack
   * bridge). Discovery defers pack-tool validation; the runner
   * re-validates strictly against the bound pack.
   */
  requiresPack?: string;
  /**
   * P5.4: derive steps from the bound pack's inventory spec at run time
   * (any pack with an `inventory` block). The definition declares no
   * steps of its own — expansion builds tool steps per inventory item,
   * one scout per group, a cross-check, a gate, and a report. Mutually
   * exclusive with requiresPack (the pack is chosen per run).
   */
  packInventory?: boolean;
  /** Local tool workers this workflow declares (merged over project/pack tools). */
  tools?: Record<string, WorkflowToolDef>;
  steps: WorkflowStep[];
  /**
   * Recorded-mode handlers keyed by task-id prefix (agent steps) or
   * `moa:<stepId>` (MoA proposals/synthesis). Used only when no live
   * endpoint runs the workflow; ignored in live mode.
   */
  recordedHandlers?: Record<string, RecordedHandler>;
}

/** Container cap mirroring validate.ts steps/fields maxima. PROVISIONAL. */
export const WORKFLOW_DEF_CONTAINER_MAX = 1024;
/** Error-message cap; joined validation errors stay readable. PROVISIONAL. */
export const WORKFLOW_CONFIG_ERROR_MESSAGE_MAX = 8192;

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

/** Bounded, control-stripped error message; junk never stringified. */
function boundedConfigMessage(message: unknown): string {
  if (typeof message !== "string") {
    return "invalid workflow definition (error message was not a string)";
  }
  const clean = message.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  if (clean.length <= WORKFLOW_CONFIG_ERROR_MESSAGE_MAX) return clean;
  return `${clean.slice(0, WORKFLOW_CONFIG_ERROR_MESSAGE_MAX)}… [truncated: ${clean.length} chars exceeds the ${WORKFLOW_CONFIG_ERROR_MESSAGE_MAX}-char message cap]`;
}

/** Invalid workflow definition — config-class (exit 3, docs/EXIT_CODES.md). */
export class WorkflowConfigError extends Error {
  readonly exitCode = 3;
  constructor(message: string) {
    super(boundedConfigMessage(message));
    this.name = "WorkflowConfigError";
  }
}

/**
 * Typed authoring helper: `export default defineWorkflow({ ... })`.
 * W1-m: refuses junk by name and snapshots the definition (top level
 * plus steps/inputs/tools/recordedHandlers containers; handler
 * functions and step objects pass by reference) so later caller
 * mutation cannot alias what was defined. Semantic checks (refs,
 * roles, budgets) remain validateWorkflow's job.
 */
export function defineWorkflow(def: WorkflowDef): WorkflowDef {
  if (!isPlainObject(def)) {
    throw new WorkflowConfigError(
      "defineWorkflow: definition must be an object (export default defineWorkflow({ ... }))",
    );
  }
  let snapshot: Record<string, unknown>;
  try {
    snapshot = { ...def };
    for (const key of ["steps", "inputs", "tools", "recordedHandlers"] as const) {
      const v = snapshot[key];
      if (Array.isArray(v)) {
        if (v.length > WORKFLOW_DEF_CONTAINER_MAX) {
          throw new WorkflowConfigError(
            `defineWorkflow: ${key} exceeds the ${WORKFLOW_DEF_CONTAINER_MAX}-entry cap`,
          );
        }
        snapshot[key] = [...v];
      } else if (isPlainObject(v)) {
        if (Object.keys(v).length > WORKFLOW_DEF_CONTAINER_MAX) {
          throw new WorkflowConfigError(
            `defineWorkflow: ${key} exceeds the ${WORKFLOW_DEF_CONTAINER_MAX}-entry cap`,
          );
        }
        snapshot[key] = { ...v };
      }
    }
  } catch (e) {
    if (e instanceof WorkflowConfigError) throw e;
    throw new WorkflowConfigError(
      "defineWorkflow: definition could not be read (a property access threw)",
    );
  }
  return snapshot as WorkflowDef;
}

export type StepStatus = "done" | "error" | "denied" | "skipped";

/** One step's compressed return — the only thing that flows between steps. */
export interface StepOutput {
  stepId: string;
  kind: StepKind;
  status: StepStatus;
  summary: string;
  artifacts: string[];
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  ms: number;
  testStatus?: "pass" | "fail" | "unknown";
  /** Model attribution for steps a model actually ran (ROADMAP 802):
   *  agent = lead result model, MoA/parallel = joined attribution.
   *  Absent = no model ran (tool/gate/branch/skipped/denied) or the
   *  model is unknown — never guessed from the step definition. */
  model?: string;
  /**
   * Tool calls this step actually executed (P11.2 residual),
   * sanitized (redacted, capped) at stamp time. Absent = none
   * recorded (gate/branch/skipped/recorded lane/MoA) — never
   * invented. Parallel parents aggregate their children's.
   */
  toolCalls?: CollectedToolCall[];
  /** Parallel children outputs, when the step fanned out. */
  children?: StepOutput[];
}

export type WorkflowRunStatus = "running" | "completed" | "failed" | "denied";

/**
 * The deterministic run record (~/.ra/workflows/runs/<id>.json):
 * inputs, per-step summaries + artifact refs, tokens/cost/time.
 * Written after every wave (per-step checkpoint), so a crashed run
 * still leaves an honest partial record.
 */
export interface WorkflowRunRecord {
  id: string;
  workflow: string;
  description: string;
  mode: "recorded" | "live";
  pack?: string;
  cwd: string;
  inputs: Record<string, unknown>;
  status: WorkflowRunStatus;
  startedAt: string;
  endedAt?: string;
  budgetTokens: number;
  /** Joined attribution over step models (ROADMAP 803), stamped at
   *  every checkpoint from actual step outputs. Absent = no model
   *  ran yet / none ran — never guessed from the definition. Old
   *  records lack it; readers derive from steps. */
  model?: string;
  steps: StepOutput[];
  totals: {
    steps: number;
    done: number;
    skipped: number;
    toolSteps: number;
    llmCalls: number;
    tokensIn: number;
    tokensOut: number;
    costUsd: number;
    wallMs: number;
    denied: number;
  };
  /** Final step summary (the one result back to the parent context). */
  result?: string;
  annotations: string[];
}
