// Workflow validation + planning (P4.9). Validation is loud and
// named, like packs: every error says which field and what is wrong
// (unknown-ref, cycle, undeclared-scope, budget-overflow,
// unknown-role, unknown-tool, …). A workflow that fails validation
// never reaches the runner (exit 3). The plan builder turns a valid
// definition + resolved inputs into execution waves — the same plan
// `--dry-run` prints, so what you preview is what runs.

import { pickProfileForRole } from "../harness/wiring.ts";
import { globalToolNames } from "../legion/tool-workers.ts";
import {
  WORKFLOW_ROLES,
  type ChildStep,
  type ParallelStep,
  type WorkflowDef,
  type WorkflowStep,
} from "./types.ts";

const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;
const REF_RE = /\{(input\.[a-zA-Z][a-zA-Z0-9_]*|[a-z][a-z0-9-]*\.(?:summary|artifacts|status)|item(?:\.[a-zA-Z][a-zA-Z0-9_]*)?|index|cwd)\}/g;

export interface TemplateRefs {
  inputs: Set<string>;
  steps: Set<string>;
  usesItem: boolean;
}

/** Extract `{input.x}` / `{stepId.summary}` / `{item}` refs from a template. */
export function templateRefs(text: string): TemplateRefs {
  const refs: TemplateRefs = { inputs: new Set(), steps: new Set(), usesItem: false };
  for (const m of text.matchAll(REF_RE)) {
    const ref = m[1]!;
    if (ref.startsWith("input.")) refs.inputs.add(ref.slice(6));
    else if (ref === "item" || ref.startsWith("item.") || ref === "index") refs.usesItem = true;
    else if (ref === "cwd") continue;
    else refs.steps.add(ref.split(".")[0]!);
  }
  return refs;
}

function refsOfValue(value: unknown, into: TemplateRefs): void {
  if (typeof value === "string") {
    const r = templateRefs(value);
    r.inputs.forEach((i) => into.inputs.add(i));
    r.steps.forEach((s) => into.steps.add(s));
    into.usesItem ||= r.usesItem;
  } else if (Array.isArray(value)) value.forEach((v) => refsOfValue(v, into));
  else if (value && typeof value === "object") {
    const ref = (value as Record<string, unknown>).ref;
    if (typeof ref === "string") {
      if (ref.startsWith("input.")) into.inputs.add(ref.slice(6));
      else into.steps.add(ref.split(".")[0]!);
    }
    Object.values(value as Record<string, unknown>).forEach((v) => refsOfValue(v, into));
  }
}

/** All refs a step (or child) carries: inputs[] + templates + gate/branch pointers. */
export function stepRefs(step: WorkflowStep | ChildStep): TemplateRefs {
  const refs: TemplateRefs = { inputs: new Set(), steps: new Set(), usesItem: false };
  for (const id of step.inputs ?? []) refs.steps.add(id);
  if (step.kind === "agent" || step.kind === "moa") refsOfValue(step.prompt, refs);
  if (step.kind === "tool") refsOfValue(step.args ?? {}, refs);
  if (step.kind === "gate") {
    if (step.check.kind === "step-summary" || step.check.kind === "step-status") refs.steps.add(step.check.step);
    if (step.check.kind === "command") refsOfValue(step.check.argv, refs);
    if (step.check.kind === "test") refsOfValue(step.check.files ?? [], refs);
    if (step.check.kind === "file-contains") refsOfValue(step.check.pattern, refs);
  }
  if (step.kind === "branch") refs.steps.add(step.on);
  if (step.kind === "parallel" && step.forEach) {
    const over = step.forEach.over;
    if (over.startsWith("input.")) refs.inputs.add(over.slice(6));
    else refs.steps.add(over.split(".")[0]!);
  }
  return refs;
}

/** Every step id in the definition, including parallel children. */
export function allStepIds(def: WorkflowDef): string[] {
  const ids: string[] = [];
  for (const step of def.steps) {
    ids.push(step.id);
    if (step.kind === "parallel") {
      for (const child of step.steps ?? []) ids.push(child.id);
      if (step.forEach) ids.push(step.forEach.step.id);
    }
  }
  return ids;
}

/**
 * Dependency graph over top-level steps. A step depends on the steps
 * it references; branch targets depend on their branch; a parallel
 * step depends on everything its children reference outside itself.
 */
export function dependencyGraph(def: WorkflowDef): Map<string, Set<string>> {
  const graph = new Map<string, Set<string>>();
  const topIds = new Set(def.steps.map((s) => s.id));
  for (const step of def.steps) {
    const deps = new Set<string>();
    const refs = stepRefs(step);
    refs.steps.forEach((s) => { if (topIds.has(s)) deps.add(s); });
    if (step.kind === "parallel") {
      const childIds = new Set([...(step.steps ?? []).map((c) => c.id), ...(step.forEach ? [step.forEach.step.id] : [])]);
      const children = [...(step.steps ?? []), ...(step.forEach ? [step.forEach.step] : [])];
      for (const child of children) {
        stepRefs(child).steps.forEach((s) => { if (topIds.has(s) && !childIds.has(s)) deps.add(s); });
      }
    }
    deps.delete(step.id);
    graph.set(step.id, deps);
  }
  for (const step of def.steps) {
    if (step.kind === "branch") {
      graph.get(step.then)?.add(step.id);
      if (step.else) graph.get(step.else)?.add(step.id);
    }
  }
  return graph;
}

/** Transitive ancestors of a step (everything it depends on). */
export function ancestorsOf(graph: Map<string, Set<string>>, id: string): Set<string> {
  const out = new Set<string>();
  const visit = (cur: string) => {
    for (const dep of graph.get(cur) ?? []) {
      if (!out.has(dep)) { out.add(dep); visit(dep); }
    }
  };
  visit(id);
  return out;
}

function findCycle(graph: Map<string, Set<string>>): string[] | null {
  const state = new Map<string, "open" | "done">();
  const stack: string[] = [];
  const visit = (id: string): string[] | null => {
    state.set(id, "open");
    stack.push(id);
    for (const dep of graph.get(id) ?? []) {
      if (state.get(dep) === "open") return [...stack.slice(stack.indexOf(dep)), dep];
      if (!state.has(dep)) {
        const found = visit(dep);
        if (found) return found;
      }
    }
    stack.pop();
    state.set(id, "done");
    return null;
  };
  for (const id of graph.keys()) {
    if (!state.has(id)) {
      const found = visit(id);
      if (found) return found;
    }
  }
  return null;
}

function stepBudget(step: WorkflowStep | ChildStep): number {
  if (step.kind === "agent" || step.kind === "moa") return step.budgetTokens ?? 0;
  if (step.kind === "parallel") return parallelBudget(step);
  return step.budgetTokens ?? 0;
}

function parallelBudget(step: ParallelStep): number {
  let sum = 0;
  for (const child of step.steps ?? []) sum += stepBudget(child);
  if (step.forEach) {
    const instances = Math.ceil((step.forEach.maxItems ?? 32) / (step.forEach.chunk ?? 1));
    sum += stepBudget(step.forEach.step) * instances;
  }
  return Math.max(sum, step.budgetTokens ?? 0);
}

// P5.6: the HARD budget-overflow checks use the minimum viable sum —
// a forEach step must afford at least one instance statically; the
// actual count is budgeted at wave time (exact count or the maxItems
// reserve + warning), where denial stays exit 5. parallelBudget above
// remains the reserve figure for plans/display.
function stepBudgetMin(step: WorkflowStep | ChildStep): number {
  if (step.kind === "parallel") {
    let sum = 0;
    for (const child of step.steps ?? []) sum += stepBudgetMin(child);
    if (step.forEach) sum += stepBudgetMin(step.forEach.step);
    return Math.max(sum, step.budgetTokens ?? 0);
  }
  return step.budgetTokens ?? 0;
}

function rosterEstimate(step: WorkflowStep | ChildStep): number {
  switch (step.kind) {
    case "agent": case "tool": return 1;
    case "moa": return (step.models?.length ?? 2) + (step.critics?.length ?? 2) + 1;
    case "gate": case "branch": return 0;
    case "parallel": {
      let n = 0;
      for (const child of step.steps ?? []) n += rosterEstimate(child);
      if (step.forEach) n += rosterEstimate(step.forEach.step) * Math.ceil((step.forEach.maxItems ?? 32) / (step.forEach.chunk ?? 1));
      return n;
    }
  }
}

export interface ValidateOptions {
  /** Extra known tool names (pack tools when --pack is given). */
  knownTools?: string[];
  /**
   * Strict tool checking: no requiresPack deferral. The runner sets
   * this (it knows the bound pack); discovery leaves it off so a
   * pack-bound workflow lists cleanly before a pack is chosen.
   */
  strictTools?: boolean;
}

function validateChild(
  child: ChildStep,
  path: string,
  ctx: { ids: Set<string>; inputNames: Set<string>; tools: Set<string>; inForEach: boolean; deferTools?: boolean },
  errors: string[],
): void {
  const at = `${path} (id '${child.id}')`;
  if (!NAME_RE.test(child.id)) errors.push(`${at}: id must match ${NAME_RE}`);
  const refs = stepRefs(child);
  for (const ref of refs.steps) if (!ctx.ids.has(ref)) errors.push(`${at}: unknown-ref '${ref}' (no such step)`);
  for (const ref of refs.inputs) if (!ctx.inputNames.has(ref)) errors.push(`${at}: unknown-ref 'input.${ref}' (no such workflow input)`);
  if (refs.usesItem && !ctx.inForEach) errors.push(`${at}: {item} used outside a parallel forEach`);
  if (child.kind === "agent") {
    if (!WORKFLOW_ROLES.includes(child.role)) errors.push(`${at}: unknown-role '${child.role}' (known: ${WORKFLOW_ROLES.join(", ")})`);
    if (!child.prompt?.trim()) errors.push(`${at}: agent prompt must be non-empty`);
    if (!Number.isInteger(child.budgetTokens) || child.budgetTokens <= 0) errors.push(`${at}: missing-budget — agent steps declare a positive integer budgetTokens`);
    if (child.write && !child.scopes?.length) errors.push(`${at}: undeclared-scope — write steps must declare scopes`);
  }
  if (child.kind === "tool") {
    if (!ctx.tools.has(child.tool) && !ctx.deferTools) errors.push(`${at}: unknown-tool '${child.tool}' (known: ${[...ctx.tools].join(", ")})`);
    if (child.write && !child.scopes?.length) errors.push(`${at}: undeclared-scope — write steps must declare scopes`);
    if (child.budgetTokens != null && (!Number.isInteger(child.budgetTokens) || child.budgetTokens < 0)) errors.push(`${at}: budgetTokens must be a non-negative integer`);
  }
  if (child.kind === "moa") {
    if (!child.prompt?.trim()) errors.push(`${at}: moa prompt must be non-empty`);
    if (!Number.isInteger(child.budgetTokens) || child.budgetTokens <= 0) errors.push(`${at}: missing-budget — moa steps declare a positive integer budgetTokens`);
    if (child.models != null && (!child.models.length || child.models.length > 8 || new Set(child.models).size !== child.models.length)) {
      errors.push(`${at}: moa models must be 1–8 unique ids`);
    }
    if (child.critics != null && (!child.critics.length || !child.critics.every((c) => typeof c === "string" && c))) errors.push(`${at}: moa critics must be a non-empty string array`);
    if (child.layers != null && (!Number.isInteger(child.layers) || child.layers < 1 || child.layers > 3)) errors.push(`${at}: moa layers must be 1–3`);
  }
  if (child.kind === "gate") validateGate(child, at, ctx, errors);
}

function validateGate(
  step: Extract<WorkflowStep, { kind: "gate" }>,
  at: string,
  ctx: { ids: Set<string> },
  errors: string[],
): void {
  const check = step.check;
  if (!check || typeof check !== "object") { errors.push(`${at}: gate check must be an object`); return; }
  if (check.kind === "command" && (!Array.isArray(check.argv) || !check.argv.length || !check.argv.every((a) => typeof a === "string" && a))) {
    errors.push(`${at}: gate command argv must be a non-empty string array`);
  }
  if (check.kind === "file-contains") {
    try { new RegExp(check.pattern); } catch { errors.push(`${at}: gate file-contains pattern '${check.pattern}' is not a valid regex`); }
  }
  if (check.kind === "step-summary" && !check.includes) errors.push(`${at}: gate step-summary needs an includes string`);
  if (step.onFail && typeof step.onFail === "object") {
    if (!ctx.ids.has(step.onFail.routeTo)) errors.push(`${at}: gate-route-missing '${step.onFail.routeTo}' (no such step)`);
  }
}

/** Validate a workflow definition. Errors are named; empty = valid. */
export function validateWorkflow(def: WorkflowDef, opts: ValidateOptions = {}): { errors: string[] } {
  const errors: string[] = [];
  if (!def || typeof def !== "object") return { errors: ["workflow: must be an object (export default defineWorkflow({ ... }))"] };
  if (!NAME_RE.test(def.name ?? "")) errors.push(`workflow.name: '${def.name}' must match ${NAME_RE}`);
  if (!def.description?.trim()) errors.push("workflow.description: must be a non-empty string");
  if (!Number.isInteger(def.budgetTokens) || def.budgetTokens <= 0) errors.push("workflow.budgetTokens: must be a positive integer (the total token budget)");

  const inputNames = new Set(Object.keys(def.inputs ?? {}));
  for (const [name, field] of Object.entries(def.inputs ?? {})) {
    if (!["string", "number", "boolean", "json"].includes(field?.type)) {
      errors.push(`workflow.inputs.${name}.type: must be string|number|boolean|json`);
      continue;
    }
    if (field.default !== undefined && field.type !== "json" && typeof field.default !== field.type) {
      errors.push(`workflow.inputs.${name}.default: type ${typeof field.default} does not match declared ${field.type}`);
    }
  }

  const tools = new Set([...globalToolNames(), ...Object.keys(def.tools ?? {}), ...(opts.knownTools ?? [])]);
  for (const [name, tool] of Object.entries(def.tools ?? {})) {
    if (!NAME_RE.test(name)) errors.push(`workflow.tools.${name}: tool name must match ${NAME_RE}`);
    if (!Array.isArray(tool?.command) || !tool.command.length || !tool.command.every((c) => typeof c === "string" && c)) {
      errors.push(`workflow.tools.${name}.command: must be a non-empty string array`);
    }
  }

  // P5.4 packInventory workflows derive their steps from the bound
  // pack's inventory spec at run time; discovery validates the envelope
  // only, the runner validates the expanded definition strictly.
  if (def.packInventory) {
    if (def.requiresPack) errors.push("workflow.packInventory: conflicts with requiresPack — the pack is chosen per run (--pack), not pinned");
    if (Array.isArray(def.steps) && def.steps.length) errors.push("workflow.packInventory: steps are derived from the pack inventory spec — declare steps: [] (declared steps would be ignored)");
    return { errors };
  }

  if (!Array.isArray(def.steps) || !def.steps.length) errors.push("workflow.steps: must declare at least one step");
  const ids = new Set<string>();
  for (const id of allStepIds(def)) {
    if (ids.has(id)) errors.push(`workflow.steps: duplicate-step-id '${id}'`);
    ids.add(id);
  }
  const ctx = { ids, inputNames, tools, inForEach: false, deferTools: !!def.requiresPack && !opts.strictTools };

  (def.steps ?? []).forEach((step, i) => {
    const at = `workflow.steps[${i}] (id '${step.id}')`;
    if (!NAME_RE.test(step.id ?? "")) errors.push(`${at}: id must match ${NAME_RE}`);
    const refs = stepRefs(step);
    for (const ref of refs.steps) if (!ids.has(ref)) errors.push(`${at}: unknown-ref '${ref}' (no such step)`);
    for (const ref of refs.inputs) if (!inputNames.has(ref)) errors.push(`${at}: unknown-ref 'input.${ref}' (no such workflow input)`);
    if (refs.steps.has(step.id)) errors.push(`${at}: step references itself`);
    switch (step.kind) {
      case "agent": case "tool": case "moa": case "gate":
        validateChild(step, `workflow.steps[${i}]`, ctx, errors);
        break;
      case "parallel": {
        const hasStatic = (step.steps?.length ?? 0) > 0;
        if (!hasStatic && !step.forEach) errors.push(`${at}: parallel needs steps[] or forEach`);
        if (hasStatic && step.forEach) errors.push(`${at}: parallel takes steps[] or forEach, not both`);
        (step.steps ?? []).forEach((child, j) => validateChild(child, `${at}.steps[${j}]`, ctx, errors));
        if (step.forEach) {
          const fe = step.forEach;
          if (fe.chunk != null && (!Number.isInteger(fe.chunk) || fe.chunk <= 0)) errors.push(`${at}.forEach.chunk: must be a positive integer`);
          if (fe.maxItems != null && (!Number.isInteger(fe.maxItems) || fe.maxItems <= 0 || fe.maxItems > 128)) errors.push(`${at}.forEach.maxItems: must be a positive integer ≤ 128`);
          validateChild(fe.step, `${at}.forEach.step`, { ...ctx, inForEach: true }, errors);
        }
        const childSum = stepBudgetMin(step);
        if (step.budgetTokens != null && step.budgetTokens < childSum) {
          errors.push(`${at}: budget-overflow — parallel budgetTokens ${step.budgetTokens} is below its children sum ${childSum}`);
        }
        break;
      }
      case "branch": {
        if (!ids.has(step.on)) errors.push(`${at}: branch on '${step.on}' — no such step`);
        if (!ids.has(step.then)) errors.push(`${at}: branch-target-missing '${step.then}' (then)`);
        if (step.else && !ids.has(step.else)) errors.push(`${at}: branch-target-missing '${step.else}' (else)`);
        if (step.else && step.else === step.then) errors.push(`${at}: branch then and else name the same step`);
        if (step.when?.field === "summaryIncludes" && !step.when.includes) errors.push(`${at}: branch summaryIncludes needs an includes string`);
        break;
      }
      default:
        errors.push(`${at}: unknown step kind '${(step as { kind: string }).kind}' (agent|tool|moa|parallel|gate|branch)`);
    }
  });

  const graph = dependencyGraph(def);
  const cycle = findCycle(graph);
  if (cycle) errors.push(`workflow.steps: cycle detected (${cycle.join(" → ")})`);
  for (const step of def.steps ?? []) {
    if (step.kind === "branch") {
      for (const target of [step.then, step.else].filter(Boolean) as string[]) {
        if (ancestorsOf(graph, step.id).has(target)) errors.push(`workflow step '${step.id}': branch target '${target}' is an ancestor (would loop)`);
      }
    }
    if (step.kind === "gate" && step.onFail && typeof step.onFail === "object") {
      if (ancestorsOf(graph, step.id).has(step.onFail.routeTo)) errors.push(`workflow step '${step.id}': gate routeTo '${step.onFail.routeTo}' is an ancestor (would loop)`);
    }
  }

  const totalBudget = (def.steps ?? []).reduce((s, step) => s + stepBudgetMin(step), 0);
  if (Number.isInteger(def.budgetTokens) && totalBudget > def.budgetTokens) {
    errors.push(`workflow.budgetTokens: budget-overflow — step budgets sum to ${totalBudget}, above the workflow budget ${def.budgetTokens}`);
  }
  const roster = (def.steps ?? []).reduce((s, step) => s + rosterEstimate(step), 0);
  if (roster > 128) errors.push(`workflow.steps: roster-overflow — estimated ${roster} subagents exceeds the Legion hard cap 128`);
  return { errors };
}

// ---- planning ----

export interface PlannedStep {
  id: string;
  kind: WorkflowStep["kind"];
  title: string;
  /** Execution lane label: llm:<role>→<profile> | tool:<name> | moa:… | gate:… */
  lane: string;
  budgetTokens: number;
  scopes: string[];
  deps: string[];
  children?: PlannedStep[];
  /** forEach expansion note when the item count is not known at plan time. */
  note?: string;
}

export interface WorkflowPlan {
  workflow: string;
  budgetTokens: number;
  totalStepBudget: number;
  waves: PlannedStep[][];
}

function laneOf(step: WorkflowStep | ChildStep): string {
  switch (step.kind) {
    case "agent": return `llm:${step.role}→${step.model ?? pickProfileForRole(step.role).id}`;
    case "tool": return `tool:${step.tool}`;
    case "moa": return `moa:${(step.models ?? ["recorded-a", "recorded-b"]).join("+")}×${step.layers ?? 2}L`;
    case "gate": return `gate:${step.check.kind}`;
    case "branch": return `branch:on ${step.on}`;
    case "parallel": return `parallel×${step.forEach ? "forEach" : (step.steps?.length ?? 0)}`;
  }
}

function planStep(step: WorkflowStep, deps: string[], inputs: Record<string, unknown>): PlannedStep {
  const planned: PlannedStep = {
    id: step.id,
    kind: step.kind,
    title: step.title ?? step.id,
    lane: laneOf(step),
    budgetTokens: stepBudget(step),
    scopes: step.scopes ?? [],
    deps,
  };
  if (step.kind === "parallel") {
    if (step.steps) {
      planned.children = step.steps.map((child) => ({
        id: child.id,
        kind: child.kind,
        title: child.title ?? child.id,
        lane: laneOf(child),
        budgetTokens: stepBudget(child),
        scopes: child.scopes ?? [],
        deps: [...stepRefs(child).steps],
      }));
    } else if (step.forEach) {
      const fe = step.forEach;
      const items = fe.over.startsWith("input.") ? inputs[fe.over.slice(6)] : undefined;
      const count = Array.isArray(items) ? Math.ceil(items.length / (fe.chunk ?? 1)) : undefined;
      planned.children = [{
        id: fe.step.id,
        kind: fe.step.kind,
        title: `${fe.step.title ?? fe.step.id} ×${count ?? "?"}`,
        lane: laneOf(fe.step),
        budgetTokens: stepBudget(fe.step) * (count ?? Math.ceil((fe.maxItems ?? 32) / (fe.chunk ?? 1))),
        scopes: fe.step.scopes ?? [],
        deps: [...stepRefs(fe.step).steps],
      }];
      planned.note = count === undefined
        ? `forEach over ${fe.over}: item count known at run time (budgeted at maxItems ${fe.maxItems ?? 32})`
        : `forEach over ${fe.over}: ${count} instance(s)`;
    }
  }
  return planned;
}

/** Build the execution plan: topological waves over the dependency graph. */
export function buildPlan(def: WorkflowDef, inputs: Record<string, unknown> = {}): WorkflowPlan {
  const graph = dependencyGraph(def);
  const done = new Set<string>();
  const waves: PlannedStep[][] = [];
  const byId = new Map(def.steps.map((s) => [s.id, s]));
  while (done.size < def.steps.length) {
    const ready = def.steps.filter((s) => !done.has(s.id) && [...(graph.get(s.id) ?? [])].every((d) => done.has(d)));
    if (!ready.length) break; // cycle — validation reports it; plan stops here
    waves.push(ready.map((s) => planStep(s, [...(graph.get(s.id) ?? [])], inputs)));
    ready.forEach((s) => done.add(s.id));
  }
  void byId;
  return {
    workflow: def.name,
    budgetTokens: def.budgetTokens,
    totalStepBudget: def.steps.reduce((s, step) => s + stepBudget(step), 0),
    waves,
  };
}

/** W1-m render bounds (PROVISIONAL, 2026-12-22): plan fields echoed
 *  whole, waves/steps/children/scopes/deps uncapped, threw on null —
 *  10K-char fields (10 waves x 10 steps, 10 scopes/deps/children)
 *  rendered 165,089,737 chars on 03d98b1. Identifier 512 / prose
 *  2,048 (title 512, kind 128, lane 256, note/joined scope/dep
 *  lists 1,024, child scope list 512) / rows 100 per
 *  section (children 25/step) mirror prior render caps;
 *  truncation/omission named, normal plans byte-identical,
 *  already-marked text un-re-truncated, hostile shapes render. */
export const PLAN_RENDER_ID_MAX_CHARS = 512;
export const PLAN_RENDER_PROSE_MAX_CHARS = 2_048;
export const PLAN_RENDER_ROWS_MAX = 100;
export const PLAN_RENDER_CHILDREN_MAX = 25;
const PLAN_RENDER_MARKED_RE = /… \[[^\]]* truncated(?: in render)?: \d+ chars exceeds the \d+-char (?:render )?cap\]$/;
function boundPlanRender(text: unknown, label: string, cap: number): string {
  const str = typeof text === "string" ? text : text == null ? "" : String(text);
  if (str.length <= cap || (str.length <= cap + 128 && PLAN_RENDER_MARKED_RE.test(str))) return str;
  return `${str.slice(0, cap)}… [${label} truncated in render: ${str.length} chars exceeds the ${cap}-char cap]`;
}
const planArr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const planNum = (v: unknown): string =>
  typeof v === "number" && Number.isFinite(v) ? String(v) : boundPlanRender(v, "number", PLAN_RENDER_ID_MAX_CHARS);
function planIdList(v: unknown, label: string, cap = 1_024): string {
  const xs = planArr(v);
  const shown = xs.slice(0, PLAN_RENDER_ROWS_MAX).map((x) => boundPlanRender(x, label, PLAN_RENDER_ID_MAX_CHARS));
  if (xs.length > shown.length) shown.push(`(${xs.length - shown.length} more ${label}(s) omitted in render: ${PLAN_RENDER_ROWS_MAX}-row cap)`);
  return boundPlanRender(shown.join(", "), `${label} list`, cap);
}

/** Human-readable dry-run plan. */
export function renderPlan(def: WorkflowDef, plan: WorkflowPlan): string {
  const d: any = def ?? {};
  const pl: any = plan ?? {};
  const lines = [
    `workflow ${boundPlanRender(d.name, "name", PLAN_RENDER_ID_MAX_CHARS)} — ${boundPlanRender(d.description, "description", PLAN_RENDER_PROSE_MAX_CHARS)}`,
    `budget: ${planNum(pl.totalStepBudget)} of ${planNum(pl.budgetTokens)} tokens declared across steps`,
  ];
  const waves = planArr(pl.waves);
  waves.slice(0, PLAN_RENDER_ROWS_MAX).forEach((wave, i) => {
    lines.push(`wave ${i + 1}:`);
    const steps = planArr(wave);
    for (const rawStep of steps.slice(0, PLAN_RENDER_ROWS_MAX)) {
      const step: any = rawStep ?? {};
      const scopes = planArr(step.scopes);
      const deps = planArr(step.deps);
      lines.push(`  ${boundPlanRender(step.id, "id", PLAN_RENDER_ID_MAX_CHARS)} [${boundPlanRender(step.kind, "kind", 128)}] ${boundPlanRender(step.title, "title", PLAN_RENDER_ID_MAX_CHARS)} · lane ${boundPlanRender(step.lane, "lane", 256)} · budget ${planNum(step.budgetTokens)} tok${scopes.length ? ` · scopes ${planIdList(scopes, "scope")}` : ""}${deps.length ? ` · after ${planIdList(deps, "dep")}` : ""}`);
      const children = planArr(step.children);
      for (const rawChild of children.slice(0, PLAN_RENDER_CHILDREN_MAX)) {
        const child: any = rawChild ?? {};
        const childScopes = planArr(child.scopes);
        lines.push(`    ${boundPlanRender(child.id, "id", PLAN_RENDER_ID_MAX_CHARS)} [${boundPlanRender(child.kind, "kind", 128)}] ${boundPlanRender(child.title, "title", PLAN_RENDER_ID_MAX_CHARS)} · lane ${boundPlanRender(child.lane, "lane", 256)} · budget ${planNum(child.budgetTokens)} tok${childScopes.length ? ` · scopes ${planIdList(childScopes, "scope", PLAN_RENDER_ID_MAX_CHARS)}` : ""}`);
      }
      if (children.length > PLAN_RENDER_CHILDREN_MAX) lines.push(`    (${children.length - PLAN_RENDER_CHILDREN_MAX} more child step(s) omitted in render: ${PLAN_RENDER_CHILDREN_MAX}-row cap)`);
      if (step.note) lines.push(`    note: ${boundPlanRender(step.note, "note", 1_024)}`);
    }
    if (steps.length > PLAN_RENDER_ROWS_MAX) lines.push(`  (${steps.length - PLAN_RENDER_ROWS_MAX} more step(s) omitted in render: ${PLAN_RENDER_ROWS_MAX}-row cap)`);
  });
  if (waves.length > PLAN_RENDER_ROWS_MAX) lines.push(`(${waves.length - PLAN_RENDER_ROWS_MAX} more wave(s) omitted in render: ${PLAN_RENDER_ROWS_MAX}-row cap)`);
  return lines.join("\n");
}
