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
  /** Steps past PLAN_MAX_STEPS not retained in `steps` (body kept
   *  whole; execution uses the body). Absent/0 = nothing omitted. */
  stepsOmitted?: number;
  /** Original body length when body was capped at
   *  PLAN_BODY_MAX_CHARS (truncation named in the body itself).
   *  Absent = body kept whole. */
  bodyTruncatedFrom?: number;
  status: "proposed" | "approved" | "rejected";
  createdAt: string;
  /** True when the user edited the body before approving. */
  edited?: boolean;
}

/** Step-retention caps (W1-m residual, 2026-12-21; PROVISIONAL):
 *  parsePlanSteps retained every numbered/bulleted line with its
 *  full text, and renderPlan rendered all of them. Proven live: a
 *  4 MiB body (inside the $EDITOR temp-file cap; the planner-model
 *  path has no ra-side body cap) of "- x" lines retained 1,048,576
 *  steps and rendered 1,048,581 lines / 12.5M chars at 338 MB RSS;
 *  one giant step line retained 4,194,304 chars of step text.
 *  Retention is now capped and the omission/truncation is NAMED
 *  (stepsOmitted + render line + in-text suffix), never silent;
 *  the body itself is kept whole and execution uses the body, so
 *  no plan content is lost. Normal plans are byte-identical. */
export const PLAN_MAX_STEPS = 500;
export const PLAN_STEP_TEXT_MAX_CHARS = 2000;

/** Plan-body cap (W1-m residual, 2026-12-21; PROVISIONAL): the
 *  step caps above left the body itself unbounded. Planner output
 *  can reach the 16 MiB provider chat cap, and the approved body
 *  is embedded whole into the execution prompt (commands/index.ts,
 *  tui/app.ts) — proven live: an 8,388,632-char body retained and
 *  re-embedded verbatim. A real plan is a few KB; 64 Ki chars
 *  (~16k tokens) is generous. Past-cap bodies are truncated with
 *  the omission NAMED in the body itself (so the execution prompt
 *  carries the honesty) + bodyTruncatedFrom + a render line.
 *  Steps are parsed from the full body first, so step/omitted
 *  counts stay exact. Normal plans byte-identical. */
export const PLAN_BODY_MAX_CHARS = 65_536;

export function capPlanBody(body: string): { body: string; truncatedFrom?: number } {
  const trimmed = body.trim();
  if (trimmed.length <= PLAN_BODY_MAX_CHARS) return { body: trimmed };
  const suffix = `\n\n… [plan body truncated at ${PLAN_BODY_MAX_CHARS} chars, ${trimmed.length} total — the rest was not retained and will not be executed; re-run planning with a narrower task if the tail mattered]`;
  return { body: trimmed.slice(0, PLAN_BODY_MAX_CHARS) + suffix, truncatedFrom: trimmed.length };
}

export type PlanDecision =
  | { action: "approve" }
  | { action: "approve-edited"; body: string }
  | { action: "reject"; reason?: string };

export type PlanSurface = (plan: PlanArtifact) => Promise<PlanDecision>;

let planSeq = 0;

function capStepText(text: string): string {
  return text.length > PLAN_STEP_TEXT_MAX_CHARS
    ? `${text.slice(0, PLAN_STEP_TEXT_MAX_CHARS)}… [step text truncated at ${PLAN_STEP_TEXT_MAX_CHARS} chars, ${text.length} total — plan body kept whole]`
    : text;
}

/** Extract steps from a planner's prose: numbered/bulleted lines
 *  first. Retention capped (see PLAN_MAX_STEPS); `omitted` counts
 *  steps past the cap exactly, never silently dropped. */
export function parsePlanStepsCounted(body: string): { steps: PlanStep[]; omitted: number } {
  const steps: PlanStep[] = [];
  let omitted = 0;
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    const m = line.match(/^(?:\d+[.)]\s+|[-*•]\s+)(.+)$/);
    if (!m) continue;
    const text = m[1]!.trim();
    if (!text) continue;
    if (steps.length >= PLAN_MAX_STEPS) { omitted++; continue; }
    // File detection on the retained head only: a multi-MB step line
    // must not be regex-scanned whole for a display hint.
    const head = text.slice(0, PLAN_STEP_TEXT_MAX_CHARS);
    const file = head.match(/`([^`]+\.[a-z0-9]+)`/i)?.[1] ?? head.match(/\b([\w./-]+\.[a-z0-9]{1,5})\b/)?.[1];
    steps.push({ text: capStepText(text), ...(file ? { file } : {}) });
  }
  if (!steps.length && !omitted) {
    // Prose plan: each non-empty paragraph is a step (honest fallback).
    for (const para of body.split(/\n\s*\n/)) {
      const text = para.replace(/\s+/g, " ").trim();
      if (text.length <= 12) continue;
      if (steps.length >= PLAN_MAX_STEPS) { omitted++; continue; }
      steps.push({ text: text.slice(0, 240) });
    }
  }
  return { steps, omitted };
}

/** Capped steps; past-cap omission is named in a trailing marker
 *  step so direct consumers never see a silently shortened plan. */
export function parsePlanSteps(body: string): PlanStep[] {
  const { steps, omitted } = parsePlanStepsCounted(body);
  if (omitted > 0) {
    steps.push({ text: `… ${omitted} more step(s) omitted past the ${PLAN_MAX_STEPS}-step cap — plan body kept whole, execution uses the body` });
  }
  return steps;
}

export function makePlan(task: string, body: string): PlanArtifact {
  const { steps, omitted } = parsePlanStepsCounted(body);
  const capped = capPlanBody(body);
  return {
    id: `plan-${Date.now().toString(36)}-${(++planSeq).toString(36)}`,
    task,
    body: capped.body,
    steps,
    ...(omitted > 0 ? { stepsOmitted: omitted } : {}),
    ...(capped.truncatedFrom ? { bodyTruncatedFrom: capped.truncatedFrom } : {}),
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
    const { steps, omitted } = parsePlanStepsCounted(decision.body);
    const capped = capPlanBody(decision.body);
    const { stepsOmitted: _stale, bodyTruncatedFrom: _staleBody, ...rest } = plan;
    return { plan: { ...rest, body: capped.body, steps, ...(omitted > 0 ? { stepsOmitted: omitted } : {}), ...(capped.truncatedFrom ? { bodyTruncatedFrom: capped.truncatedFrom } : {}), status: "approved", edited: true } };
  }
  return { plan: { ...plan, status: "approved" } };
}

/** Render the plan artifact for terminal/Board display. */
export function renderPlan(plan: PlanArtifact, width = 72): string[] {
  const rule = "─".repeat(Math.max(20, Math.min(width, 72)));
  const lines = [
    `╭─ RA plan ${plan.id} ${rule.slice(16)}`,
    `│ task: ${plan.task.slice(0, width - 10)}`,
    `│ status: ${plan.status}${plan.edited ? " (edited by user)" : ""} · ${plan.steps.length + (plan.stepsOmitted ?? 0)} step${plan.steps.length + (plan.stepsOmitted ?? 0) === 1 ? "" : "s"}`,
  ];
  plan.steps.forEach((s, i) => {
    lines.push(`│ ${String(i + 1).padStart(2)}. ${s.text.slice(0, width - 8)}`);
  });
  if (plan.bodyTruncatedFrom) {
    lines.push(`│ … plan body truncated at ${PLAN_BODY_MAX_CHARS} chars (${plan.bodyTruncatedFrom} total) — tail not retained, will not execute`);
  }
  if (plan.stepsOmitted) {
    lines.push(`│ … ${plan.stepsOmitted} more step(s) omitted past the ${PLAN_MAX_STEPS}-step cap — plan body kept whole`);
  }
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
