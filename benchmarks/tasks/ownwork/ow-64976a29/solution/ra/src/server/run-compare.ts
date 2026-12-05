// Workflow run comparison (P5.5): two run records of the same
// workflow, diffed per step. Pure functions over WorkflowRunRecord —
// the daemon endpoint and the Board view both read this, and the
// diff math is test-pinned (ra/tests/board-p55.test.ts).
//
// Steps match by flattened key: a step's key is its stepId, children
// nest under `parent/child`, and repeated ids (forEach instances)
// disambiguate by occurrence (`step#2`). A step present in only one
// run is reported in onlyA/onlyB, never silently dropped.

import type { StepOutput, WorkflowRunRecord } from "../workflows/types.ts";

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
  return {
    id: r.id,
    workflow: r.workflow,
    status: r.status,
    mode: r.mode,
    ...(r.pack ? { pack: r.pack } : {}),
    startedAt: r.startedAt,
    steps: r.totals.steps,
    tokens: r.totals.tokensIn + r.totals.tokensOut,
    costUsd: r.totals.costUsd,
    wallMs: r.totals.wallMs,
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

function flattenSteps(steps: StepOutput[], prefix = "", out = new Map<string, StepOutput>()): Map<string, StepOutput> {
  const seen = new Map<string, number>();
  for (const s of steps) {
    const base = prefix ? `${prefix}/${s.stepId}` : s.stepId;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const key = n > 1 ? `${base}#${n}` : base;
    out.set(key, s);
    if (s.children?.length) flattenSteps(s.children, key, out);
  }
  return out;
}

export function compareWorkflowRuns(a: WorkflowRunRecord, b: WorkflowRunRecord): WorkflowRunDiff {
  if (a.workflow !== b.workflow) {
    throw new WorkflowCompareError(
      `cannot compare runs of different workflows: '${a.workflow}' vs '${b.workflow}'`,
    );
  }
  const flatA = flattenSteps(a.steps);
  const flatB = flattenSteps(b.steps);
  const steps: StepDiff[] = [];
  const onlyA: string[] = [];
  const onlyB: string[] = [];
  for (const [key, sa] of flatA) {
    const sb = flatB.get(key);
    if (!sb) {
      onlyA.push(key);
      continue;
    }
    const tokensA = sa.tokensIn + sa.tokensOut;
    const tokensB = sb.tokensIn + sb.tokensOut;
    steps.push({
      key,
      stepId: sa.stepId,
      kind: sa.kind,
      statusA: sa.status,
      statusB: sb.status,
      outcomeChanged: sa.status !== sb.status,
      tokensA,
      tokensB,
      tokensDelta: tokensB - tokensA,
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
    workflow: a.workflow,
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
