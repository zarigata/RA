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

/** W1-m entry bounds (PROVISIONAL, 2026-12-23): junk defs crashed
 *  validation (array def, null steps/children/check, cyclic tool
 *  args, numeric prompt/description, string inputs/tools/parallel
 *  steps, moa critics string, opts null) or mis-validated (numeric
 *  name/id coerced by RegExp.test, moa models string, 100k gate
 *  steps valid, file-contains pattern echoed whole at 100k chars).
 *  Caps sit far above shipped workflows (≤13 steps); echoes bound
 *  at 512 like prior identity caps; normal defs byte-identical. */
export const WORKFLOW_DEF_STEPS_MAX = 1024;
export const WORKFLOW_DEF_FIELDS_MAX = 1024;
export const WORKFLOW_DEF_ECHO_MAX = 512;
const WORKFLOW_REF_SCAN_NODES_MAX = 100_000;

const isObj = (v: unknown): v is Record<string, any> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const asArr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
/** Bounded echo of a junk value in an error; short values unchanged. */
function echo(v: unknown): string {
  const s = typeof v === "string" ? v : String(v);
  return s.length <= WORKFLOW_DEF_ECHO_MAX ? s
    : `${s.slice(0, WORKFLOW_DEF_ECHO_MAX)}… [truncated: ${s.length} chars exceeds the ${WORKFLOW_DEF_ECHO_MAX}-char echo cap]`;
}
const budgetNum = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;

export interface TemplateRefs {
  inputs: Set<string>;
  steps: Set<string>;
  usesItem: boolean;
}

/** Extract `{input.x}` / `{stepId.summary}` / `{item}` refs from a template. */
export function templateRefs(text: string): TemplateRefs {
  const refs: TemplateRefs = { inputs: new Set(), steps: new Set(), usesItem: false };
  if (typeof text !== "string") return refs;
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
  // Iterative + seen-set: cyclic/deeply-nested tool args crashed the
  // recursive walk (RangeError); node cap bounds junk scans.
  const seen = new Set<object>();
  const stack: unknown[] = [value];
  let nodes = 0;
  while (stack.length && nodes < WORKFLOW_REF_SCAN_NODES_MAX) {
    const v = stack.pop();
    nodes++;
    if (typeof v === "string") {
      const r = templateRefs(v);
      r.inputs.forEach((i) => into.inputs.add(i));
      r.steps.forEach((s) => into.steps.add(s));
      into.usesItem ||= r.usesItem;
    } else if (v && typeof v === "object") {
      if (seen.has(v)) continue;
      seen.add(v);
      if (!Array.isArray(v)) {
        const ref = (v as Record<string, unknown>).ref;
        if (typeof ref === "string") {
          if (ref.startsWith("input.")) into.inputs.add(ref.slice(6));
          else into.steps.add(ref.split(".")[0]!);
        }
      }
      const children = Object.values(v as Record<string, unknown>);
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
    }
  }
}

/** All refs a step (or child) carries: inputs[] + templates + gate/branch pointers. */
export function stepRefs(step: WorkflowStep | ChildStep): TemplateRefs {
  const refs: TemplateRefs = { inputs: new Set(), steps: new Set(), usesItem: false };
  if (!isObj(step)) return refs;
  for (const id of asArr(step.inputs)) if (typeof id === "string") refs.steps.add(id);
  if (step.kind === "agent" || step.kind === "moa") refsOfValue(step.prompt, refs);
  if (step.kind === "tool") refsOfValue(step.args ?? {}, refs);
  if (step.kind === "gate" && isObj(step.check)) {
    if ((step.check.kind === "step-summary" || step.check.kind === "step-status") && typeof step.check.step === "string") refs.steps.add(step.check.step);
    if (step.check.kind === "command") refsOfValue(step.check.argv, refs);
    if (step.check.kind === "test") refsOfValue(step.check.files ?? [], refs);
    if (step.check.kind === "file-contains") refsOfValue(step.check.pattern, refs);
  }
  if (step.kind === "branch" && typeof step.on === "string") refs.steps.add(step.on);
  if (step.kind === "parallel" && isObj(step.forEach) && typeof step.forEach.over === "string") {
    const over = step.forEach.over;
    if (over.startsWith("input.")) refs.inputs.add(over.slice(6));
    else refs.steps.add(over.split(".")[0]!);
  }
  return refs;
}

/** Every step id in the definition, including parallel children. */
export function allStepIds(def: WorkflowDef): string[] {
  const ids: string[] = [];
  if (!isObj(def)) return ids;
  for (const step of asArr(def.steps)) {
    if (!isObj(step)) continue;
    if (typeof step.id === "string") ids.push(step.id);
    if (step.kind === "parallel") {
      for (const child of asArr(step.steps)) if (isObj(child) && typeof child.id === "string") ids.push(child.id);
      if (isObj(step.forEach) && isObj(step.forEach.step) && typeof step.forEach.step.id === "string") ids.push(step.forEach.step.id);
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
  if (!isObj(def)) return graph;
  const steps = asArr(def.steps).filter((s) => isObj(s) && typeof s.id === "string");
  const topIds = new Set(steps.map((s) => s.id));
  for (const step of steps) {
    const deps = new Set<string>();
    const refs = stepRefs(step);
    refs.steps.forEach((s) => { if (topIds.has(s)) deps.add(s); });
    if (step.kind === "parallel") {
      const children = [...asArr(step.steps), ...(isObj(step.forEach) && isObj(step.forEach.step) ? [step.forEach.step] : [])]
        .filter((c) => isObj(c));
      const childIds = new Set(children.map((c) => c.id).filter((id) => typeof id === "string"));
      for (const child of children) {
        stepRefs(child).steps.forEach((s) => { if (topIds.has(s) && !childIds.has(s)) deps.add(s); });
      }
    }
    deps.delete(step.id);
    graph.set(step.id, deps);
  }
  for (const step of steps) {
    if (step.kind === "branch") {
      if (typeof step.then === "string") graph.get(step.then)?.add(step.id);
      if (typeof step.else === "string") graph.get(step.else)?.add(step.id);
    }
  }
  return graph;
}

/** Transitive ancestors of a step (everything it depends on). */
export function ancestorsOf(graph: Map<string, Set<string>>, id: string): Set<string> {
  const out = new Set<string>();
  if (!graph || typeof graph.get !== "function" || typeof id !== "string") return out;
  // Iterative: a 100k-deep chain crashed the recursive walk.
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const dep of graph.get(cur) ?? []) {
      if (typeof dep === "string" && !out.has(dep)) { out.add(dep); stack.push(dep); }
    }
  }
  return out;
}

function findCycle(graph: Map<string, Set<string>>): string[] | null {
  const state = new Map<string, "open" | "done">();
  for (const root of graph.keys()) {
    if (state.has(root)) continue;
    // Iterative DFS preserving the recursive cycle-path format.
    const stack: { id: string; deps: string[]; i: number }[] = [];
    const path: string[] = [];
    state.set(root, "open");
    path.push(root);
    stack.push({ id: root, deps: [...(graph.get(root) ?? [])], i: 0 });
    while (stack.length) {
      const frame = stack[stack.length - 1]!;
      if (frame.i >= frame.deps.length) {
        stack.pop();
        path.pop();
        state.set(frame.id, "done");
        continue;
      }
      const dep = frame.deps[frame.i++]!;
      if (state.get(dep) === "open") return [...path.slice(path.indexOf(dep)), dep];
      if (!state.has(dep)) {
        state.set(dep, "open");
        path.push(dep);
        stack.push({ id: dep, deps: [...(graph.get(dep) ?? [])], i: 0 });
      }
    }
  }
  return null;
}

function stepBudget(step: WorkflowStep | ChildStep): number {
  if (!isObj(step)) return 0;
  if (step.kind === "parallel") return parallelBudget(step);
  return budgetNum(step.budgetTokens);
}

const forEachInstances = (fe: any): number => {
  const maxItems = Number.isInteger(fe?.maxItems) && fe.maxItems > 0 ? fe.maxItems : 32;
  const chunk = Number.isInteger(fe?.chunk) && fe.chunk > 0 ? fe.chunk : 1;
  return Math.ceil(maxItems / chunk);
};

function parallelBudget(step: ParallelStep): number {
  let sum = 0;
  for (const child of asArr(step.steps)) sum += stepBudget(child);
  if (isObj(step.forEach)) sum += stepBudget(step.forEach.step) * forEachInstances(step.forEach);
  return Math.max(sum, budgetNum(step.budgetTokens));
}

// P5.6: the HARD budget-overflow checks use the minimum viable sum —
// a forEach step must afford at least one instance statically; the
// actual count is budgeted at wave time (exact count or the maxItems
// reserve + warning), where denial stays exit 5. parallelBudget above
// remains the reserve figure for plans/display.
function stepBudgetMin(step: WorkflowStep | ChildStep): number {
  if (!isObj(step)) return 0;
  if (step.kind === "parallel") {
    let sum = 0;
    for (const child of asArr(step.steps)) sum += stepBudgetMin(child);
    if (isObj(step.forEach)) sum += stepBudgetMin(step.forEach.step);
    return Math.max(sum, budgetNum(step.budgetTokens));
  }
  return budgetNum(step.budgetTokens);
}

function rosterEstimate(step: WorkflowStep | ChildStep): number {
  if (!isObj(step)) return 0;
  switch (step.kind) {
    case "agent": case "tool": return 1;
    case "moa": return (Array.isArray(step.models) ? step.models.length : 2)
      + (Array.isArray(step.critics) ? step.critics.length : 2) + 1;
    case "gate": case "branch": return 0;
    case "parallel": {
      let n = 0;
      for (const child of asArr(step.steps)) n += rosterEstimate(child);
      if (isObj(step.forEach)) n += rosterEstimate(step.forEach.step) * forEachInstances(step.forEach);
      return n;
    }
    default: return 0;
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
  if (!isObj(child)) { errors.push(`${path}: step must be an object`); return; }
  const at = `${path} (id '${echo(child.id)}')`;
  if (typeof child.id !== "string" || child.id.length > WORKFLOW_DEF_ECHO_MAX || !NAME_RE.test(child.id)) errors.push(`${at}: id must match ${NAME_RE}`);
  if (child.inputs != null && (!Array.isArray(child.inputs) || !child.inputs.every((i) => typeof i === "string"))) {
    errors.push(`${at}: inputs must be a string array of step ids`);
  }
  if (child.scopes != null && (!Array.isArray(child.scopes) || !child.scopes.every((x) => typeof x === "string" && x))) {
    errors.push(`${at}: scopes must be a non-empty string array`);
  }
  const refs = stepRefs(child);
  for (const ref of refs.steps) if (!ctx.ids.has(ref)) errors.push(`${at}: unknown-ref '${echo(ref)}' (no such step)`);
  for (const ref of refs.inputs) if (!ctx.inputNames.has(ref)) errors.push(`${at}: unknown-ref 'input.${echo(ref)}' (no such workflow input)`);
  if (refs.usesItem && !ctx.inForEach) errors.push(`${at}: {item} used outside a parallel forEach`);
  if (child.kind === "agent") {
    if (!WORKFLOW_ROLES.includes(child.role)) errors.push(`${at}: unknown-role '${echo(child.role)}' (known: ${WORKFLOW_ROLES.join(", ")})`);
    if (typeof child.prompt !== "string" || !child.prompt.trim()) errors.push(`${at}: agent prompt must be non-empty`);
    if (!Number.isInteger(child.budgetTokens) || child.budgetTokens <= 0) errors.push(`${at}: missing-budget — agent steps declare a positive integer budgetTokens`);
    if (child.write && !asArr(child.scopes).length) errors.push(`${at}: undeclared-scope — write steps must declare scopes`);
  }
  if (child.kind === "tool") {
    if ((typeof child.tool !== "string" || !ctx.tools.has(child.tool)) && !ctx.deferTools) errors.push(`${at}: unknown-tool '${echo(child.tool)}' (known: ${[...ctx.tools].join(", ")})`);
    if (child.write && !asArr(child.scopes).length) errors.push(`${at}: undeclared-scope — write steps must declare scopes`);
    if (child.budgetTokens != null && (!Number.isInteger(child.budgetTokens) || child.budgetTokens < 0)) errors.push(`${at}: budgetTokens must be a non-negative integer`);
  }
  if (child.kind === "moa") {
    if (typeof child.prompt !== "string" || !child.prompt.trim()) errors.push(`${at}: moa prompt must be non-empty`);
    if (!Number.isInteger(child.budgetTokens) || child.budgetTokens <= 0) errors.push(`${at}: missing-budget — moa steps declare a positive integer budgetTokens`);
    if (child.models != null && (!Array.isArray(child.models) || !child.models.length || child.models.length > 8
      || !child.models.every((m) => typeof m === "string" && m) || new Set(child.models).size !== child.models.length)) {
      errors.push(`${at}: moa models must be 1–8 unique ids`);
    }
    if (child.critics != null && (!Array.isArray(child.critics) || !child.critics.length || !child.critics.every((c) => typeof c === "string" && c))) errors.push(`${at}: moa critics must be a non-empty string array`);
    if (child.layers != null && (!Number.isInteger(child.layers) || child.layers < 1 || child.layers > 3)) errors.push(`${at}: moa layers must be 1–3`);
  }
  if (child.kind === "gate") validateGate(child, at, ctx, errors);
}

const GATE_KINDS = ["command", "test", "file-exists", "file-contains", "step-summary", "step-status"];
function validateGate(
  step: Extract<WorkflowStep, { kind: "gate" }>,
  at: string,
  ctx: { ids: Set<string> },
  errors: string[],
): void {
  const check: any = step.check;
  if (!isObj(check)) { errors.push(`${at}: gate check must be an object`); return; }
  if (!GATE_KINDS.includes(check.kind)) errors.push(`${at}: unknown gate check kind '${echo(check.kind)}' (${GATE_KINDS.join("|")})`);
  if (check.kind === "command" && (!Array.isArray(check.argv) || !check.argv.length || !check.argv.every((a: unknown) => typeof a === "string" && a))) {
    errors.push(`${at}: gate command argv must be a non-empty string array`);
  }
  if (check.kind === "file-contains") {
    if (typeof check.pattern !== "string" || !check.pattern) errors.push(`${at}: gate file-contains pattern must be a non-empty string`);
    else { try { new RegExp(check.pattern); } catch { errors.push(`${at}: gate file-contains pattern '${echo(check.pattern)}' is not a valid regex`); } }
  }
  if (check.kind === "step-summary" && (typeof check.includes !== "string" || !check.includes)) errors.push(`${at}: gate step-summary needs an includes string`);
  if ((check.kind === "file-exists" || check.kind === "file-contains") && (typeof check.path !== "string" || !check.path)) {
    errors.push(`${at}: gate ${check.kind} path must be a non-empty string`);
  }
  if ((check.kind === "step-summary" || check.kind === "step-status") && (typeof check.step !== "string" || !check.step)) {
    errors.push(`${at}: gate ${check.kind} step must be a step id string`);
  }
  if (check.kind === "step-status" && check.status !== "done" && check.status !== "error") {
    errors.push(`${at}: gate step-status status must be done|error`);
  }
  if (check.kind === "test" && check.files != null
    && !(Array.isArray(check.files) && check.files.every((f: unknown) => typeof f === "string" && f))
    && !(isObj(check.files) && typeof check.files.ref === "string")) {
    errors.push(`${at}: gate test files must be a string array`);
  }
  if (isObj(step.onFail)) {
    if (typeof step.onFail.routeTo !== "string" || !ctx.ids.has(step.onFail.routeTo)) errors.push(`${at}: gate-route-missing '${echo(step.onFail.routeTo)}' (no such step)`);
  } else if (step.onFail != null && step.onFail !== "stop") {
    errors.push(`${at}: gate onFail must be "stop" or { routeTo }`);
  }
}

/** Validate a workflow definition. Errors are named; empty = valid. */
export function validateWorkflow(def: WorkflowDef, opts: ValidateOptions = {}): { errors: string[] } {
  try {
    return validateWorkflowInner(def, isObj(opts) ? opts : {});
  } catch {
    // Throwing getters / proxies on a junk def: named refusal, the
    // thrown value is never echoed.
    return { errors: ["workflow: definition could not be read (a property access threw)"] };
  }
}

function validateWorkflowInner(def: WorkflowDef, opts: ValidateOptions): { errors: string[] } {
  const errors: string[] = [];
  if (!isObj(def)) return { errors: ["workflow: must be an object (export default defineWorkflow({ ... }))"] };
  if (typeof def.name !== "string" || def.name.length > WORKFLOW_DEF_ECHO_MAX || !NAME_RE.test(def.name)) errors.push(`workflow.name: '${echo(def.name)}' must match ${NAME_RE}`);
  if (typeof def.description !== "string" || !def.description.trim()) errors.push("workflow.description: must be a non-empty string");
  if (!Number.isInteger(def.budgetTokens) || def.budgetTokens <= 0) errors.push("workflow.budgetTokens: must be a positive integer (the total token budget)");

  const inputs = isObj(def.inputs) ? def.inputs : {};
  if (def.inputs != null && !isObj(def.inputs)) errors.push("workflow.inputs: must be an object of input fields");
  if (Object.keys(inputs).length > WORKFLOW_DEF_FIELDS_MAX) {
    errors.push(`workflow.inputs: ${Object.keys(inputs).length} fields exceeds the ${WORKFLOW_DEF_FIELDS_MAX}-field cap`);
  }
  const inputNames = new Set(Object.keys(inputs).slice(0, WORKFLOW_DEF_FIELDS_MAX));
  for (const [name, field] of Object.entries(inputs).slice(0, WORKFLOW_DEF_FIELDS_MAX)) {
    if (!isObj(field) || !["string", "number", "boolean", "json"].includes(field.type)) {
      errors.push(`workflow.inputs.${echo(name)}.type: must be string|number|boolean|json`);
      continue;
    }
    if (field.default !== undefined && field.type !== "json" && typeof field.default !== field.type) {
      errors.push(`workflow.inputs.${echo(name)}.default: type ${typeof field.default} does not match declared ${field.type}`);
    }
  }

  const defTools = isObj(def.tools) ? def.tools : {};
  if (def.tools != null && !isObj(def.tools)) errors.push("workflow.tools: must be an object of tool definitions");
  if (Object.keys(defTools).length > WORKFLOW_DEF_FIELDS_MAX) {
    errors.push(`workflow.tools: ${Object.keys(defTools).length} tools exceeds the ${WORKFLOW_DEF_FIELDS_MAX}-tool cap`);
  }
  const knownTools = asArr(opts.knownTools).filter((t) => typeof t === "string").slice(0, WORKFLOW_DEF_FIELDS_MAX * 4);
  const tools = new Set([...globalToolNames(), ...Object.keys(defTools).slice(0, WORKFLOW_DEF_FIELDS_MAX), ...knownTools]);
  for (const [name, tool] of Object.entries(defTools).slice(0, WORKFLOW_DEF_FIELDS_MAX)) {
    if (!NAME_RE.test(name)) errors.push(`workflow.tools.${echo(name)}: tool name must match ${NAME_RE}`);
    if (!Array.isArray(tool?.command) || !tool.command.length || !tool.command.every((c: unknown) => typeof c === "string" && c)) {
      errors.push(`workflow.tools.${echo(name)}.command: must be a non-empty string array`);
    }
  }

  // P5.4 packInventory workflows derive their steps from the bound
  // pack's inventory spec at run time; discovery validates the envelope
  // only, the runner validates the expanded definition strictly.
  if (def.packInventory) {
    if (def.requiresPack) errors.push("workflow.packInventory: conflicts with requiresPack — the pack is chosen per run (--pack), not pinned");
    if (def.steps != null && !Array.isArray(def.steps)) errors.push("workflow.packInventory: steps must be [] (derived from the pack inventory spec)");
    else if (Array.isArray(def.steps) && def.steps.length) errors.push("workflow.packInventory: steps are derived from the pack inventory spec — declare steps: [] (declared steps would be ignored)");
    return { errors };
  }

  const steps = asArr(def.steps);
  if (!Array.isArray(def.steps) || !steps.length) errors.push("workflow.steps: must declare at least one step");
  if (steps.length > WORKFLOW_DEF_STEPS_MAX) {
    errors.push(`workflow.steps: ${steps.length} steps exceeds the ${WORKFLOW_DEF_STEPS_MAX}-step cap`);
  }
  const boundedSteps = steps.slice(0, WORKFLOW_DEF_STEPS_MAX);
  const ids = new Set<string>();
  for (const id of allStepIds({ ...def, steps: boundedSteps })) {
    if (ids.has(id)) errors.push(`workflow.steps: duplicate-step-id '${echo(id)}'`);
    ids.add(id);
  }
  const ctx = { ids, inputNames, tools, inForEach: false, deferTools: !!def.requiresPack && !opts.strictTools };

  boundedSteps.forEach((step, i) => {
    if (!isObj(step)) { errors.push(`workflow.steps[${i}]: step must be an object`); return; }
    const at = `workflow.steps[${i}] (id '${echo(step.id)}')`;
    if (typeof step.id !== "string" || step.id.length > WORKFLOW_DEF_ECHO_MAX || !NAME_RE.test(step.id)) errors.push(`${at}: id must match ${NAME_RE}`);
    const refs = stepRefs(step);
    for (const ref of refs.steps) if (!ids.has(ref)) errors.push(`${at}: unknown-ref '${echo(ref)}' (no such step)`);
    for (const ref of refs.inputs) if (!inputNames.has(ref)) errors.push(`${at}: unknown-ref 'input.${echo(ref)}' (no such workflow input)`);
    if (typeof step.id === "string" && refs.steps.has(step.id)) errors.push(`${at}: step references itself`);
    switch (step.kind) {
      case "agent": case "tool": case "moa": case "gate":
        validateChild(step, `workflow.steps[${i}]`, ctx, errors);
        break;
      case "parallel": {
        if (step.steps != null && !Array.isArray(step.steps)) errors.push(`${at}: parallel steps must be an array`);
        const children = asArr(step.steps);
        if (children.length > WORKFLOW_DEF_STEPS_MAX) {
          errors.push(`${at}: ${children.length} parallel children exceeds the ${WORKFLOW_DEF_STEPS_MAX}-step cap`);
        }
        const hasStatic = children.length > 0;
        if (!hasStatic && !step.forEach) errors.push(`${at}: parallel needs steps[] or forEach`);
        if (hasStatic && step.forEach) errors.push(`${at}: parallel takes steps[] or forEach, not both`);
        children.slice(0, WORKFLOW_DEF_STEPS_MAX).forEach((child, j) => validateChild(child, `${at}.steps[${j}]`, ctx, errors));
        if (step.forEach != null) {
          const fe = step.forEach;
          if (!isObj(fe)) errors.push(`${at}.forEach: must be an object`);
          else {
            if (typeof fe.over !== "string" || !fe.over) errors.push(`${at}.forEach.over: must be a non-empty string (input.<field> or <stepId>.artifacts)`);
            if (fe.chunk != null && (!Number.isInteger(fe.chunk) || fe.chunk <= 0)) errors.push(`${at}.forEach.chunk: must be a positive integer`);
            if (fe.maxItems != null && (!Number.isInteger(fe.maxItems) || fe.maxItems <= 0 || fe.maxItems > 128)) errors.push(`${at}.forEach.maxItems: must be a positive integer ≤ 128`);
            validateChild(fe.step, `${at}.forEach.step`, { ...ctx, inForEach: true }, errors);
          }
        }
        if (step.budgetTokens != null && (!Number.isInteger(step.budgetTokens) || step.budgetTokens < 0)) {
          errors.push(`${at}: budgetTokens must be a non-negative integer`);
        }
        const childSum = stepBudgetMin(step);
        if (Number.isInteger(step.budgetTokens) && step.budgetTokens < childSum) {
          errors.push(`${at}: budget-overflow — parallel budgetTokens ${step.budgetTokens} is below its children sum ${childSum}`);
        }
        break;
      }
      case "branch": {
        if (typeof step.on !== "string" || !ids.has(step.on)) errors.push(`${at}: branch on '${echo(step.on)}' — no such step`);
        if (typeof step.then !== "string" || !ids.has(step.then)) errors.push(`${at}: branch-target-missing '${echo(step.then)}' (then)`);
        if (step.else != null && (typeof step.else !== "string" || !ids.has(step.else))) errors.push(`${at}: branch-target-missing '${echo(step.else)}' (else)`);
        if (step.else && step.else === step.then) errors.push(`${at}: branch then and else name the same step`);
        if (isObj(step.when) && step.when.field === "summaryIncludes"
          && (typeof step.when.includes !== "string" || !step.when.includes)) {
          errors.push(`${at}: branch summaryIncludes needs an includes string`);
        }
        break;
      }
      default:
        errors.push(`${at}: unknown step kind '${echo(step.kind)}' (agent|tool|moa|parallel|gate|branch)`);
    }
  });

  const graph = dependencyGraph({ ...def, steps: boundedSteps });
  const cycle = findCycle(graph);
  if (cycle) errors.push(`workflow.steps: cycle detected (${cycle.map(echo).join(" → ")})`);
  for (const step of boundedSteps) {
    if (!isObj(step) || typeof step.id !== "string") continue;
    if (step.kind === "branch") {
      for (const target of [step.then, step.else].filter((t) => typeof t === "string") as string[]) {
        if (ancestorsOf(graph, step.id).has(target)) errors.push(`workflow step '${echo(step.id)}': branch target '${echo(target)}' is an ancestor (would loop)`);
      }
    }
    if (step.kind === "gate" && isObj(step.onFail) && typeof step.onFail.routeTo === "string") {
      if (ancestorsOf(graph, step.id).has(step.onFail.routeTo)) errors.push(`workflow step '${echo(step.id)}': gate routeTo '${echo(step.onFail.routeTo)}' is an ancestor (would loop)`);
    }
  }

  const totalBudget = boundedSteps.reduce((s, step) => s + stepBudgetMin(step), 0);
  if (Number.isInteger(def.budgetTokens) && totalBudget > def.budgetTokens) {
    errors.push(`workflow.budgetTokens: budget-overflow — step budgets sum to ${totalBudget}, above the workflow budget ${def.budgetTokens}`);
  }
  const roster = boundedSteps.reduce((s, step) => s + rosterEstimate(step), 0);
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
  if (!isObj(step)) return "unknown";
  switch (step.kind) {
    case "agent": {
      let model = typeof step.model === "string" && step.model ? step.model : undefined;
      if (!model) {
        try { model = pickProfileForRole(step.role).id; } catch { model = "unresolved"; }
      }
      return `llm:${echo(step.role)}→${model}`;
    }
    case "tool": return `tool:${echo(step.tool)}`;
    case "moa": return `moa:${(Array.isArray(step.models) ? step.models : ["recorded-a", "recorded-b"]).map(echo).join("+")}×${Number.isInteger(step.layers) ? step.layers : 2}L`;
    case "gate": return `gate:${isObj(step.check) ? echo(step.check.kind) : "unknown"}`;
    case "branch": return `branch:on ${echo(step.on)}`;
    case "parallel": return `parallel×${step.forEach ? "forEach" : asArr(step.steps).length}`;
    default: return `unknown:${echo(step.kind)}`;
  }
}

const planScopes = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];

function planStep(step: WorkflowStep, deps: string[], inputs: Record<string, unknown>): PlannedStep {
  const planned: PlannedStep = {
    id: step.id,
    kind: step.kind,
    title: typeof step.title === "string" ? step.title : step.id,
    lane: laneOf(step),
    budgetTokens: stepBudget(step),
    scopes: planScopes(step.scopes),
    deps,
  };
  if (step.kind === "parallel") {
    if (Array.isArray(step.steps)) {
      planned.children = step.steps.filter(isObj).slice(0, WORKFLOW_DEF_STEPS_MAX).map((child) => ({
        id: child.id,
        kind: child.kind,
        title: typeof child.title === "string" ? child.title : child.id,
        lane: laneOf(child),
        budgetTokens: stepBudget(child),
        scopes: planScopes(child.scopes),
        deps: [...stepRefs(child).steps],
      }));
    } else if (isObj(step.forEach) && isObj(step.forEach.step)) {
      const fe = step.forEach;
      const over = typeof fe.over === "string" ? fe.over : "";
      const items = over.startsWith("input.") ? inputs[over.slice(6)] : undefined;
      const chunk = Number.isInteger(fe.chunk) && fe.chunk > 0 ? fe.chunk : 1;
      const maxItems = Number.isInteger(fe.maxItems) && fe.maxItems > 0 ? fe.maxItems : 32;
      const count = Array.isArray(items) ? Math.ceil(items.length / chunk) : undefined;
      planned.children = [{
        id: fe.step.id,
        kind: fe.step.kind,
        title: `${typeof fe.step.title === "string" ? fe.step.title : fe.step.id} ×${count ?? "?"}`,
        lane: laneOf(fe.step),
        budgetTokens: stepBudget(fe.step) * (count ?? Math.ceil(maxItems / chunk)),
        scopes: planScopes(fe.step.scopes),
        deps: [...stepRefs(fe.step).steps],
      }];
      planned.note = count === undefined
        ? `forEach over ${over}: item count known at run time (budgeted at maxItems ${maxItems})`
        : `forEach over ${over}: ${count} instance(s)`;
    }
  }
  return planned;
}

/** Build the execution plan: topological waves over the dependency graph. */
export function buildPlan(def: WorkflowDef, inputs: Record<string, unknown> = {}): WorkflowPlan {
  const safeInputs = isObj(inputs) ? inputs : {};
  if (!isObj(def)) return { workflow: "", budgetTokens: 0, totalStepBudget: 0, waves: [] };
  const steps = asArr(def.steps).filter((s) => isObj(s) && typeof s.id === "string")
    .slice(0, WORKFLOW_DEF_STEPS_MAX);
  const graph = dependencyGraph({ ...def, steps });
  const done = new Set<string>();
  const waves: PlannedStep[][] = [];
  while (done.size < steps.length) {
    const ready = steps.filter((s) => !done.has(s.id) && [...(graph.get(s.id) ?? [])].every((d) => done.has(d)));
    if (!ready.length) break; // cycle — validation reports it; plan stops here
    waves.push(ready.map((s) => planStep(s, [...(graph.get(s.id) ?? [])], safeInputs)));
    ready.forEach((s) => done.add(s.id));
  }
  return {
    workflow: typeof def.name === "string" ? def.name : "",
    budgetTokens: budgetNum(def.budgetTokens),
    totalStepBudget: steps.reduce((s, step) => s + stepBudget(step), 0),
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
