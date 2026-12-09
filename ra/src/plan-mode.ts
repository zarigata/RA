// Plan mode (P8 W1-B3) — the agent proposes a plan artifact, the
// user approves / edits / rejects it, and only an approved plan
// executes. The artifact is plain Markdown the user can edit; the
// gate is a pure function over an injected surface so headless,
// TUI, and tests share one law:
//
//   - approved (possibly edited) → execution proceeds with that plan
//   - rejected → execution stops by name, nothing is written
//   - no surface + no explicit auto-approve → fails closed by name
//     (headless `--plan` prints the artifact and stops; `--approve-plan`
//     is the explicit CI opt-in)

export interface PlanStep {
  text: string;
  /** File the step names, when one is detectable. */
  file?: string;
}

export interface PlanArtifact {
  id: string;
  task: string;
  /** The plan body (Markdown), exactly as proposed/edited. */
  body: string;
  steps: PlanStep[];
  status: "proposed" | "approved" | "rejected";
  createdAt: string;
  /** True when the user edited the body before approving. */
  edited?: boolean;
}

export type PlanDecision =
  | { action: "approve" }
  | { action: "approve-edited"; body: string }
  | { action: "reject"; reason?: string };

export type PlanSurface = (plan: PlanArtifact) => Promise<PlanDecision>;

let planSeq = 0;

/** Extract steps from a planner's prose: numbered/bulleted lines first. */
export function parsePlanSteps(body: string): PlanStep[] {
  const steps: PlanStep[] = [];
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    const m = line.match(/^(?:\d+[.)]\s+|[-*•]\s+)(.+)$/);
    if (!m) continue;
    const text = m[1]!.trim();
    if (!text) continue;
    const file = text.match(/`([^`]+\.[a-z0-9]+)`/i)?.[1] ?? text.match(/\b([\w./-]+\.[a-z0-9]{1,5})\b/)?.[1];
    steps.push({ text, ...(file ? { file } : {}) });
  }
  if (!steps.length) {
    // Prose plan: each non-empty paragraph is a step (honest fallback).
    for (const para of body.split(/\n\s*\n/)) {
      const text = para.replace(/\s+/g, " ").trim();
      if (text.length > 12) steps.push({ text: text.slice(0, 240) });
    }
  }
  return steps;
}

export function makePlan(task: string, body: string): PlanArtifact {
  return {
    id: `plan-${Date.now().toString(36)}-${(++planSeq).toString(36)}`,
    task,
    body: body.trim(),
    steps: parsePlanSteps(body),
    status: "proposed",
    createdAt: new Date().toISOString(),
  };
}

export interface PlanGateResult {
  plan: PlanArtifact;
  /** Named stop reason when rejected/blocked; absent when approved. */
  blocked?: string;
}

/**
 * The plan gate. `autoApprove` is the explicit headless opt-in
 * (--approve-plan); without a surface and without it, the gate
 * fails closed by name — a plan nobody approved never executes.
 */
export async function gatePlan(
  plan: PlanArtifact,
  opts: { surface?: PlanSurface; autoApprove?: boolean } = {},
): Promise<PlanGateResult> {
  if (opts.autoApprove) {
    return { plan: { ...plan, status: "approved" } };
  }
  if (!opts.surface) {
    return {
      plan,
      blocked:
        `plan ${plan.id} awaits approval and no interactive plan surface is attached — execution stopped, nothing written. ` +
        `Next: review the plan above, then re-run with --approve-plan to execute it, or run in the TUI to approve/edit interactively.`,
    };
  }
  const decision = await opts.surface(plan);
  if (decision.action === "reject") {
    return {
      plan: { ...plan, status: "rejected" },
      blocked: `plan ${plan.id} rejected by user${decision.reason ? `: ${decision.reason}` : ""} — execution stopped, nothing written. Next: refine the task or edit the plan and re-run.`,
    };
  }
  if (decision.action === "approve-edited") {
    const body = decision.body.trim();
    return { plan: { ...plan, body, steps: parsePlanSteps(body), status: "approved", edited: true } };
  }
  return { plan: { ...plan, status: "approved" } };
}

/** Render the plan artifact for terminal/Board display. */
export function renderPlan(plan: PlanArtifact, width = 72): string[] {
  const rule = "─".repeat(Math.max(20, Math.min(width, 72)));
  const lines = [
    `╭─ RA plan ${plan.id} ${rule.slice(16)}`,
    `│ task: ${plan.task.slice(0, width - 10)}`,
    `│ status: ${plan.status}${plan.edited ? " (edited by user)" : ""} · ${plan.steps.length} step${plan.steps.length === 1 ? "" : "s"}`,
  ];
  plan.steps.forEach((s, i) => {
    lines.push(`│ ${String(i + 1).padStart(2)}. ${s.text.slice(0, width - 8)}`);
  });
  if (!plan.steps.length) {
    for (const l of plan.body.split("\n").slice(0, 12)) lines.push(`│ ${l.slice(0, width - 4)}`);
  }
  lines.push("│ [enter] approve & execute   [e] edit plan   [n] reject");
  lines.push(`╰${rule}`);
  return lines;
}

export function parsePlanKey(key: string): "approve" | "edit" | "reject" | null {
  const k = key.trim().toLowerCase();
  if (k === "" || k === "enter" || k === "y" || k === "approve") return "approve";
  if (k === "e" || k === "edit") return "edit";
  if (k === "n" || k === "no" || k === "escape" || k === "esc" || k === "reject") return "reject";
  return null;
}
