// Workflow run comparison (P5.5): two run records of the same
// workflow, diffed per step. Pure functions over WorkflowRunRecord —
// the daemon endpoint and the Board view both read this, and the
// diff math is test-pinned (ra/tests/board-p55.test.ts).
//
// Steps match by flattened key: a step's key is its stepId, children
// nest under `parent/child`, and repeated ids (forEach instances)
// disambiguate by occurrence (`step#2`). A step present in only one
// run is reported in onlyA/onlyB, never silently dropped.
//
// W1-m entry bounds (2026-12-23): records come off disk and
// listWorkflowRuns only proves id+workflow are strings, so every
// other field is untrusted here. Pre-fix, a record without totals
// crashed summarize (Board/daemon 500), numeric fields leaked into
// the payload ("10null" tokens), NaN/Infinity totals serialised as
// null, 1 MB ids passed whole, and compare stack-overflowed on
// deep/cyclic children and walked millions of steps unbounded.
// Fix (PROVISIONAL deny/default): fields snapshotted once through
// guarded getters, junk strings default "", junk numbers default 0
// (finite, non-negative, magnitude-capped so deltas stay finite),
// flattening is iterative with depth + total caps. Normal records
// are byte-identical.

import type { WorkflowRunRecord } from "../workflows/types.ts";

/** PROVISIONAL caps for untrusted record fields (W1-m). */
export const RUN_COMPARE_STRING_MAX = 512;
export const RUN_COMPARE_STEP_ID_MAX = 256;
export const RUN_COMPARE_STEPS_MAX = 100_000;
export const RUN_COMPARE_DEPTH_MAX = 64;
const RUN_COMPARE_NUMBER_MAX = 1e15;

function field(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== "object") return undefined;
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined; /* hostile getter: field is absent */
  }
}

function str(v: unknown, cap = RUN_COMPARE_STRING_MAX): string {
  return typeof v === "string" ? v.slice(0, cap) : "";
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.min(Math.max(v, 0), RUN_COMPARE_NUMBER_MAX)
    : 0;
}

export interface WorkflowRunSummary {
  id: string;
  workflow: string;
  status: string;
  mode: string;
  pack?: string;
  startedAt: string;
  steps: number;
  tokens: number;
  costUsd: number;
  wallMs: number;
}

export function summarizeWorkflowRun(r: WorkflowRunRecord): WorkflowRunSummary {
  const totals = field(r, "totals");
  const pack = str(field(r, "pack"));
  return {
    id: str(field(r, "id")),
    workflow: str(field(r, "workflow")),
    status: str(field(r, "status")),
    mode: str(field(r, "mode")),
    ...(pack ? { pack } : {}),
    startedAt: str(field(r, "startedAt")),
    steps: num(field(totals, "steps")),
    tokens: num(field(totals, "tokensIn")) + num(field(totals, "tokensOut")),
    costUsd: num(field(totals, "costUsd")),
    wallMs: num(field(totals, "wallMs")),
  };
}

export interface StepDiff {
  key: string;
  stepId: string;
  kind: string;
  statusA: string;
  statusB: string;
  /** True when the step's outcome status differs between runs. */
  outcomeChanged: boolean;
  tokensA: number;
  tokensB: number;
  tokensDelta: number;
  msA: number;
  msB: number;
  msDelta: number;
  costDelta: number;
}

export interface WorkflowRunDiff {
  workflow: string;
  a: WorkflowRunSummary;
  b: WorkflowRunSummary;
  totals: { tokensDelta: number; costDelta: number; wallMsDelta: number };
  steps: StepDiff[];
  onlyA: string[];
  onlyB: string[];
}

/** Thrown when two records cannot be compared (different workflows). */
export class WorkflowCompareError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowCompareError";
  }
}

interface FlatStep {
  stepId: string;
  kind: string;
  status: string;
  tokens: number;
  ms: number;
  costUsd: number;
}

function flattenSteps(steps: unknown): Map<string, FlatStep> {
  const out = new Map<string, FlatStep>();
  if (!Array.isArray(steps)) return out;
  // Iterative pre-order walk (same key order as the recursive walk
  // this replaced): hostile depth/cycles hit the caps, never the stack.
  interface Frame { list: unknown[]; prefix: string; depth: number; i: number; seen: Map<string, number> }
  const stack: Frame[] = [{ list: steps, prefix: "", depth: 0, i: 0, seen: new Map() }];
  while (stack.length && out.size < RUN_COMPARE_STEPS_MAX) {
    const f = stack[stack.length - 1]!;
    if (f.i >= f.list.length) { stack.pop(); continue; }
    const s = f.list[f.i++];
    const stepId = str(field(s, "stepId"), RUN_COMPARE_STEP_ID_MAX);
    if (!stepId) continue; /* junk entry: no identity, never keyed "" */
    const base = f.prefix ? `${f.prefix}/${stepId}` : stepId;
    const n = (f.seen.get(base) ?? 0) + 1;
    f.seen.set(base, n);
    const key = n > 1 ? `${base}#${n}` : base;
    out.set(key, {
      stepId,
      kind: str(field(s, "kind"), RUN_COMPARE_STEP_ID_MAX),
      status: str(field(s, "status"), RUN_COMPARE_STEP_ID_MAX),
      tokens: num(field(s, "tokensIn")) + num(field(s, "tokensOut")),
      ms: num(field(s, "ms")),
      costUsd: num(field(s, "costUsd")),
    });
    const children = field(s, "children");
    if (Array.isArray(children) && children.length && f.depth < RUN_COMPARE_DEPTH_MAX) {
      stack.push({ list: children, prefix: key, depth: f.depth + 1, i: 0, seen: new Map() });
    }
  }
  return out;
}

export function compareWorkflowRuns(a: WorkflowRunRecord, b: WorkflowRunRecord): WorkflowRunDiff {
  const workflowA = str(field(a, "workflow"));
  const workflowB = str(field(b, "workflow"));
  if (workflowA !== workflowB) {
    throw new WorkflowCompareError(
      `cannot compare runs of different workflows: '${workflowA}' vs '${workflowB}'`,
    );
  }
  const flatA = flattenSteps(field(a, "steps"));
  const flatB = flattenSteps(field(b, "steps"));
  const steps: StepDiff[] = [];
  const onlyA: string[] = [];
  const onlyB: string[] = [];
  for (const [key, sa] of flatA) {
    const sb = flatB.get(key);
    if (!sb) {
      onlyA.push(key);
      continue;
    }
    steps.push({
      key,
      stepId: sa.stepId,
      kind: sa.kind,
      statusA: sa.status,
      statusB: sb.status,
      outcomeChanged: sa.status !== sb.status,
      tokensA: sa.tokens,
      tokensB: sb.tokens,
      tokensDelta: sb.tokens - sa.tokens,
      msA: sa.ms,
      msB: sb.ms,
      msDelta: sb.ms - sa.ms,
      costDelta: sb.costUsd - sa.costUsd,
    });
  }
  for (const key of flatB.keys()) {
    if (!flatA.has(key)) onlyB.push(key);
  }
  const sumA = summarizeWorkflowRun(a);
  const sumB = summarizeWorkflowRun(b);
  return {
    workflow: workflowA,
    a: sumA,
    b: sumB,
    totals: {
      tokensDelta: sumB.tokens - sumA.tokens,
      costDelta: sumB.costUsd - sumA.costUsd,
      wallMsDelta: sumB.wallMs - sumA.wallMs,
    },
    steps,
    onlyA,
    onlyB,
  };
}
