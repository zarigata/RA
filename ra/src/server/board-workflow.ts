// Board workflow launcher (P9 queue, 2026-12-13) — run a saved
// workflow from starter mode, safely. A workflow is a TypeScript
// program on the user's computer: its tool/check steps run real
// commands in BOTH modes, and a live run spends model calls. So the
// Board never launches from a bare click:
//
//   list    → plain-language cards (loading a workflow module reads
//             its plan; same trust as `ra workflow list` / hooks —
//             the user's own code, labelled in the UI)
//   preview → full plan in plain words (steps, writes, commands,
//             cost class honestly labelled, no fake numbers) plus a
//             one-time approval token bound to that exact plan
//   launch  → only with the token; the workflow is re-loaded and the
//             plan re-checked, so what runs is what was approved.
//             Deny / expiry / changed plan = nothing runs.
//   run     → existing machinery: runWorkflow on the Legion
//             scheduler, ApprovalBroker forced "ask" with this page
//             as the surface for per-tool asks inside live agents
//             (web never auto-approves), session recorded, Stop
//             denies parked approvals and cancels active agents.
//
// Modes mirror the CLI: "recorded" (practice — no AI models called,
// no model cost; tool/check steps still really run) is the starter
// default, "live" calls AI models and may cost money. PROVISIONAL
// safety calls, director eyeball owns them. Tests inject a scripted
// executor + loader (recorded lane, labelled); no test executes a
// real workflow module or spends a model call.

import { createHash, randomUUID } from "node:crypto";
import { BRAND } from "../brand.ts";
import { ApprovalBroker, brokerFromConfig, type ApprovalDecision, type ApprovalSurface } from "../approvals.ts";
import { cancelRuns } from "../execution.ts";
import { ANUBIS_HOME } from "../paths.ts";
import { loadRaConfig } from "../../../anubis/src/config.ts";
import { priceTableFreshness } from "../../../anubis/src/cost.ts";
import { redact } from "../../../anubis/src/redact.ts";
import { loadWorkflows, resolveInputs, type LoadedWorkflow, type WorkflowLoadResult } from "../workflows/load.ts";
import { buildPlan } from "../workflows/validate.ts";
import type { ChildStep, WorkflowDef, WorkflowStep } from "../workflows/types.ts";
import { makePendingApproval, type PendingApproval } from "./board-run.ts";
import { plainApprovalText, plainDisplayName, plainInputName, plainMessageText, plainPathLabel, plainPlanCommand, plainProgressLine, plainQuotedSlugs, plainStepRole, plainStepTitle, plainStepTool, plainWriteScope, plainStructuredDefault, plainWorkflowDescription, plainWorkflowInputHelp } from "./plain-words.ts";
import { appendMessage, loadSession, saveSession, type SessionToolCall } from "./session.ts";
import { sanitizeToolCalls } from "../run-events.ts";
import { attributionFromStepOutputs } from "../model-attribution.ts";

export type WorkflowLaunchMode = "recorded" | "live";
export type BoardWorkflowStatus = "idle" | "running" | "waiting-approval" | "done" | "failed" | "stopped";

export const WORKFLOW_MODES: readonly WorkflowLaunchMode[] = ["recorded", "live"];
export const INPUT_VALUE_MAX = 4_000;
export const INPUT_COUNT_MAX = 32;

const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;
const DEFAULT_TOKEN_TTL_MS = 10 * 60_000;
const DEFAULT_APPROVAL_TIMEOUT_MS = 15 * 60_000;
const MAX_PENDING_PREVIEWS = 8;
const PROGRESS_MAX = 30;
const RESULT_MAX = 8_000;

function clean(text: string, max: number): string {
  const safe = redact(String(text)).text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  return safe.length > max ? `${safe.slice(0, max - 1)}…` : safe;
}

// W1-m (2026-12-23): delegate core read opts/loader/executor shapes
// directly — null opts, throwing getters/clock, non-function or
// hostile loader returns, string failures, throwing cancel and
// hostile input getters crashed raw; Infinity ttl never expired
// (proven live). PROVISIONAL deny/default below; normal identical.
const snapField = (o: unknown, k: string): unknown => {
  try { return o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined; }
  catch { return undefined; }
};
const validDir = (v: unknown): string =>
  typeof v === "string" && v.length > 0 && v.length <= 4096 && !v.includes("\0") ? v : "";
const boundedMs = (v: unknown, def: number, cap: number): number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), cap) : def;
const boundedCount = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), 1_000_000_000) : 0;

export function modeLabel(mode: WorkflowLaunchMode): string {
  return mode === "live" ? "Real run — calls AI models" : "Practice run — no AI models called";
}

/** Starter cost line: same honesty, no tokens/providers vocabulary. */
export function plainCostClass(mode: WorkflowLaunchMode): string {
  return mode === "live"
    ? `This asks AI helpers for real and may cost money, depending on the AI service you use. ${BRAND.proseName} sets a size limit on the work first; that limit is not a price — ${BRAND.proseName} cannot know the exact cost before it runs.`
    : "No AI helpers are asked and there is no AI cost. Steps that use tools or check things still really happen on this computer, so read the plan before approving.";
}

function costClass(mode: WorkflowLaunchMode, budgetTokens: number): string {
  return mode === "live"
    ? `This calls AI models and may cost money, depending on your providers. The workflow caps itself at ${budgetTokens.toLocaleString()} tokens; that cap is a limit, not a price quote — ${BRAND.proseName} cannot know the exact cost before it runs.`
    : "No AI models are called and there is no model cost. Tool and check steps still really run on this computer, so read the plan before approving.";
}

export interface WorkflowInputSummary {
  name: string;
  /** Starter input label: the name in plain words. */
  plainName: string;
  type: string;
  required: boolean;
  description: string;
  /** Starter input help: plain words, no operator jargon. */
  plainDescription: string;
  /** Help named a secret-looking file — starter must warn. */
  descriptionPrivateFile: boolean;
  /** Default rendered for the form, capped; absent when none. */
  defaultValue?: string;
  /** Starter form display of the default (plain words); the raw
   *  default is still what an untouched field submits. */
  plainDefaultValue?: string;
  /** Structured default mentions a secret-looking value — warn. */
  defaultPrivateFile?: boolean;
  /** Raw default exceeds the form limit: no raw value is sent, an
   *  untouched field submits nothing and the saved default applies
   *  exactly (never a truncated value). */
  defaultTooLarge?: boolean;
}

export interface WorkflowSummary {
  name: string;
  /** Starter card heading: the name in plain words. */
  plainName: string;
  description: string;
  /** Starter card description: plain words, no operator jargon. */
  plainDescription: string;
  steps: number;
  budgetTokens: number;
  inputs: WorkflowInputSummary[];
  requiresPack?: string;
  packInventory: boolean;
  file: string;
}

export interface WorkflowListResult {
  workflows: WorkflowSummary[];
  failures: Array<{
    file: string;
    errors: string[];
    /** Starter broken-file label: file name + plain folder. */
    plainFile: string;
    /** Starter loader errors: path tokens in plain words. */
    plainErrors: string[];
  }>;
}

function summarizeInputs(def: WorkflowDef): WorkflowInputSummary[] {
  const rawInputs = def.inputs && typeof def.inputs === "object" && !Array.isArray(def.inputs) ? def.inputs : {};
  return Object.entries(rawInputs).slice(0, 64).map(([name, rawField]) => {
    const field = (rawField && typeof rawField === "object" ? rawField : {}) as typeof rawField;
    const description = clean(typeof field.description === "string" ? field.description : "", 300);
    const plain = plainWorkflowInputHelp(description);
    return {
    name,
    plainName: plainInputName(name),
    type: typeof field.type === "string" ? field.type.slice(0, 40) : "string",
    required: Boolean(field.required && field.default === undefined),
    description,
    plainDescription: plain.text,
    descriptionPrivateFile: plain.privateFile,
    ...(field.default !== undefined
      ? (() => {
          if (field.type === "json") {
            // Structured default: starter reads plain words, an
            // untouched field submits the raw JSON exactly. The raw
            // form is capped at the form's own input limit — a
            // longer default is omitted whole (server applies the
            // saved default), never truncated into invalid JSON.
            let rawJson = "null";
            try { rawJson = JSON.stringify(field.default) ?? "null"; } catch { rawJson = "null"; }
            const plain = plainStructuredDefault(field.default);
            return {
              ...(rawJson.length <= INPUT_VALUE_MAX
                ? { defaultValue: clean(rawJson, INPUT_VALUE_MAX) }
                : { defaultTooLarge: true }),
              plainDefaultValue: plain.text,
              ...(plain.privateFile ? { defaultPrivateFile: true } : {}),
            };
          }
          let rawDefault = "";
          try { rawDefault = typeof field.default === "string" ? field.default : JSON.stringify(field.default) ?? ""; } catch { rawDefault = ""; }
          const raw = clean(rawDefault, 500);
          return { defaultValue: raw, plainDefaultValue: plainApprovalText(raw).text };
        })()
      : {}),
    };
  });
}

export function summarizeWorkflow(loaded: LoadedWorkflow): WorkflowSummary {
  try { return summarizeWorkflowInner(loaded); } catch {
    // Hostile loaded shape: bounded placeholder, never a raw crash.
    return {
      name: "unknown-workflow", plainName: "A saved workflow", description: "",
      plainDescription: "", steps: 0, budgetTokens: 0, inputs: [],
      packInventory: false, file: "",
    };
  }
}

function summarizeWorkflowInner(loaded: LoadedWorkflow): WorkflowSummary {
  const { def, file } = loaded;
  return {
    name: typeof def.name === "string" ? def.name.slice(0, 200) : "unknown-workflow",
    plainName: plainDisplayName(typeof def.name === "string" ? def.name : "", "A saved workflow"),
    description: clean(def.description ?? "", 500),
    plainDescription: plainWorkflowDescription(def.name, clean(def.description ?? "", 500)).text,
    steps: Array.isArray(def.steps) ? def.steps.length : 0,
    budgetTokens: boundedCount(def.budgetTokens),
    inputs: summarizeInputs(def),
    ...(def.requiresPack ? { requiresPack: def.requiresPack } : {}),
    packInventory: Boolean(def.packInventory),
    file: clean(file, 500),
  };
}

export interface PreviewStep {
  id: string;
  title: string;
  /** Starter step title: plain words, never a raw step id. */
  plainTitle: string;
  kind: string;
  /** Plain-language what-this-step-does for starter mode. */
  plain: string;
  /** Raw lane label for advanced mode. */
  lane: string;
  budgetTokens: number;
  scopes: string[];
  writes: boolean;
  deps: string[];
  children?: PreviewStep[];
  note?: string;
  /** Starter note: path tokens in plain words. */
  plainNote?: string;
  /** Exact agent role for advanced (starter reads plainStepRole). */
  role?: string;
  /** Exact tool name for advanced (starter reads plainStepTool). */
  tool?: string;
}

export interface WorkflowPlanPreview {
  name: string;
  /** Starter plan heading: the name in plain words. */
  plainName: string;
  description: string;
  /** Starter plan description: plain words, no operator jargon. */
  plainDescription: string;
  file: string;
  mode: WorkflowLaunchMode;
  modeLabel: string;
  costClass: string;
  /** Starter cost line: plain words, no tokens/providers. */
  plainCostClass: string;
  pack?: string;
  steps: PreviewStep[];
  stepCount: number;
  aiSteps: number;
  toolSteps: number;
  checkSteps: number;
  budgetTokens: number;
  totalStepBudget: number;
  /** Write scopes the plan declares (paths it may change). */
  writes: string[];
  /** Commands the plan can run (gate argv + workflow-declared tools). */
  commands: string[];
  /** Starter commands: what each command does, in plain words. */
  plainCommands: string[];
  warnings: string[];
  /** Starter warnings: write scope as kind + count, never names. */
  plainWarnings: string[];
  inputs: Array<{ name: string; value: string }>;
  /** Starter inputs: path-like values in plain words. */
  plainInputs: Array<{ name: string; value: string }>;
  /** True when the plan touches a secret-looking file — UI warns. */
  privateFile?: boolean;
}

function plainStep(
  step: WorkflowStep | ChildStep,
  mode: WorkflowLaunchMode,
): { text: string; privateFile: boolean } {
  const say = (text: string) => ({ text, privateFile: false });
  switch (step.kind) {
    case "agent":
      return say(mode === "live"
        ? `Ask an AI helper to ${plainStepRole(step.role)}`
        : `Ask a practice helper to ${plainStepRole(step.role)} — no AI model is called`);
    case "moa":
      return say(mode === "live"
        ? "Ask several AI helpers and compare their answers"
        : "Ask several practice helpers and compare their answers — no AI models are called");
    case "tool":
      return say(`Use a helper on this computer to ${plainStepTool(step.tool)}${step.write ? " (can change files)" : ""}`);
    case "gate": {
      const check = step.check;
      if (check.kind === "command") {
        const plain = plainPlanCommand(check.argv);
        return { text: `Check the work — ${plain.text.charAt(0).toLowerCase()}${plain.text.slice(1)}`, privateFile: plain.privateFile };
      }
      if (check.kind === "test") return say("Check the work — run the project's automatic checks");
      if (check.kind === "file-exists") {
        const label = plainPathLabel(check.path);
        return { text: `Check that a file exists: ${label}`, privateFile: label === "a private file" };
      }
      if (check.kind === "file-contains") {
        const label = plainPathLabel(check.path);
        return { text: `Check that ${label} contains expected text`, privateFile: label === "a private file" };
      }
      return say("Check an earlier step's result");
    }
    case "branch":
      return say("Choose what happens next based on an earlier step");
    case "parallel":
      return say(step.forEach
        ? "Repeat a step for each item in a list, several at a time"
        : "Do several steps at the same time");
  }
}

/** Starter words for a forEach source: "input.candidates" is the
 *  list the user gave the plan, never the raw expression. */
function plainNoteSource(expr: string): { text: string; privateFile: boolean } {
  const input = expr.trim().match(/^input\.([A-Za-z0-9_-]+)$/);
  if (input) {
    const name = plainInputName(input[1]!);
    return { text: name === "Setting" ? "the list you gave it" : `the ${name.toLowerCase()} you gave it`, privateFile: false };
  }
  return plainApprovalText(expr);
}

/** Starter step note: forEach budget jargon in plain words. */
function plainNoteText(note: string): { text: string; privateFile: boolean } {
  const unknown = note.match(/^forEach over (.+): item count known at run time/);
  if (unknown) {
    const over = plainNoteSource(unknown[1]!);
    return { text: `Repeats for each item in ${over.text} — how many there are is only known when it runs.`, privateFile: over.privateFile };
  }
  const counted = note.match(/^forEach over (.+): (\d+) instance\(s\)$/);
  if (counted) {
    const over = plainNoteSource(counted[1]!);
    return { text: `Repeats ${counted[2]} time${counted[2] === "1" ? "" : "s"}, once for each item in ${over.text}.`, privateFile: over.privateFile };
  }
  return plainApprovalText(note);
}

function stepWrites(step: WorkflowStep | ChildStep): boolean {
  return Boolean((step as { write?: boolean }).write) || Boolean(step.scopes?.length);
}

/** Shape a validated definition into the plain-language plan preview. */
export function shapeWorkflowPreview(
  def: WorkflowDef,
  file: string,
  inputs: Record<string, unknown>,
  mode: WorkflowLaunchMode,
  packName?: string,
): WorkflowPlanPreview {
  const safeMode: WorkflowLaunchMode = mode === "live" ? "live" : "recorded";
  try {
    return shapeWorkflowPreviewInner(
      def,
      typeof file === "string" ? file : "",
      inputs && typeof inputs === "object" && !Array.isArray(inputs) ? inputs : {},
      safeMode,
      typeof packName === "string" && packName ? packName.slice(0, 200) : undefined,
    );
  } catch {
    // Hostile def shape: bounded empty plan, never a raw crash. The
    // manager refuses to tokenize an empty-name plan (see shape()).
    return {
      name: "", plainName: "A saved workflow", description: "", plainDescription: "",
      file: "", mode: safeMode, modeLabel: modeLabel(safeMode),
      costClass: costClass(safeMode, 0), plainCostClass: plainCostClass(safeMode),
      steps: [], stepCount: 0, aiSteps: 0, toolSteps: 0, checkSteps: 0,
      budgetTokens: 0, totalStepBudget: 0, writes: [], commands: [],
      plainCommands: [], warnings: [], plainWarnings: [], inputs: [], plainInputs: [],
    };
  }
}

function shapeWorkflowPreviewInner(
  def: WorkflowDef,
  file: string,
  inputs: Record<string, unknown>,
  mode: WorkflowLaunchMode,
  packName?: string,
): WorkflowPlanPreview {
  const plan = buildPlan(def, inputs);
  const byId = new Map<string, WorkflowStep>(def.steps.map((s) => [s.id, s]));
  let privateFile = false;
  const shapeChild = (child: ChildStep, planned: { lane: string; budgetTokens: number; scopes: string[] }): PreviewStep => {
    const plain = plainStep(child, mode);
    if (plain.privateFile) privateFile = true;
    const plainTitle = plainStepTitle(child.title ?? child.id, "A step");
    if (plainTitle.privateFile) privateFile = true;
    return {
    id: child.id,
    title: clean(child.title ?? child.id, 200),
    plainTitle: plainTitle.text,
    kind: child.kind,
    plain: clean(plain.text, 500),
    lane: planned.lane,
    budgetTokens: planned.budgetTokens,
    scopes: planned.scopes.map((s) => clean(s, 300)),
    writes: stepWrites(child),
    deps: [],
    ...(child.kind === "agent" ? { role: clean(child.role, 200) } : {}),
    ...(child.kind === "tool" ? { tool: clean(child.tool, 200) } : {}),
    };
  };
  const steps: PreviewStep[] = [];
  for (const wave of plan.waves) {
    for (const planned of wave) {
      const step = byId.get(planned.id);
      if (!step) continue;
      const children =
        step.kind === "parallel" && step.steps
          ? step.steps.map((child, i) => shapeChild(child, planned.children?.[i] ?? { lane: "", budgetTokens: 0, scopes: child.scopes ?? [] }))
          : step.kind === "parallel" && step.forEach
            ? [shapeChild(step.forEach.step, planned.children?.[0] ?? { lane: "", budgetTokens: 0, scopes: step.forEach.step.scopes ?? [] })]
            : undefined;
      const plain = plainStep(step, mode);
      if (plain.privateFile) privateFile = true;
      const plainTitle = plainStepTitle(step.title ?? step.id, "A step");
      if (plainTitle.privateFile) privateFile = true;
      const notePlain = planned.note ? plainNoteText(clean(planned.note, 300)) : null;
      if (notePlain?.privateFile) privateFile = true;
      steps.push({
        id: step.id,
        title: clean(step.title ?? step.id, 200),
        plainTitle: plainTitle.text,
        kind: step.kind,
        plain: clean(plain.text, 500),
        lane: planned.lane,
        budgetTokens: planned.budgetTokens,
        scopes: planned.scopes.map((s) => clean(s, 300)),
        writes: stepWrites(step) || Boolean(children?.some((c) => c.writes)),
        deps: planned.deps,
        ...(step.kind === "agent" ? { role: clean(step.role, 200) } : {}),
        ...(step.kind === "tool" ? { tool: clean(step.tool, 200) } : {}),
        ...(children ? { children } : {}),
        ...(planned.note ? { note: clean(planned.note, 300), plainNote: notePlain!.text } : {}),
      });
    }
  }
  const flat: PreviewStep[] = steps.flatMap((s) => [s, ...(s.children ?? [])]);
  const writes = [...new Set(flat.flatMap((s) => s.scopes))];
  const commands: string[] = [];
  // Starter twin per command: what the command does in plain words
  // (plainPlanCommand — never shell text, placeholders or paths);
  // a declared tool's slug is named in plain display words first.
  const plainCommandSeeds: Array<{ prefix?: string; argv: string[] }> = [];
  const collectCommands = (step: WorkflowStep | ChildStep): void => {
    if (step.kind === "gate" && step.check.kind === "command") {
      commands.push(clean(step.check.argv.join(" "), 500));
      plainCommandSeeds.push({ argv: step.check.argv });
    }
    if (step.kind === "parallel") {
      for (const child of step.steps ?? []) collectCommands(child);
      if (step.forEach) collectCommands(step.forEach.step);
    }
  };
  def.steps.forEach(collectCommands);
  for (const [name, tool] of Object.entries(def.tools ?? {})) {
    commands.push(clean(`${name}: ${tool.command.join(" ")}`, 500));
    plainCommandSeeds.push({ prefix: plainDisplayName(name, "Saved helper"), argv: tool.command });
  }
  const warnings = [
    "A workflow is a program on your computer. Approving runs its steps for real — tool and check steps run commands even in a practice run.",
  ];
  const plainWarnings = [...warnings];
  if (flat.some((s) => s.writes)) {
    warnings.push(
      writes.length
        ? `Some steps can change files in: ${writes.join(", ")}.`
        : "Some steps can change files (in isolated worktrees where the workflow declares it).",
    );
    if (writes.length) {
      const scope = plainWriteScope(writes);
      if (scope.privateFile) privateFile = true;
      plainWarnings.push(`Some steps can change files: ${scope.text}.`);
    } else {
      plainWarnings.push("Some steps can change files (in separate copies of your project where the workflow declares it).");
    }
  }
  if (mode === "live") {
    const live = "Real run: AI helpers may ask you here before changing files or running commands. Nothing is auto-approved from this page.";
    warnings.push(live);
    plainWarnings.push(live);
  }
  const plainCommands = [...new Set(plainCommandSeeds.map((seed) => {
    const plain = plainPlanCommand(seed.argv);
    if (plain.privateFile) privateFile = true;
    return seed.prefix
      ? `${seed.prefix} — ${plain.text.charAt(0).toLowerCase()}${plain.text.slice(1)}`
      : plain.text;
  }))];
  const plainDescription = plainWorkflowDescription(def.name, clean(def.description ?? "", 500));
  if (plainDescription.privateFile) privateFile = true;
  const plainInputs = Object.entries(inputs).map(([name, value]) => {
    // Starter reads the input name and any structured value in
    // plain words — never raw camelCase or raw JSON syntax.
    const plain = typeof value === "string"
      ? plainApprovalText(clean(value, 500))
      : typeof value === "boolean"
        ? { text: value ? "Yes" : "No", privateFile: false }
        : typeof value === "number"
          ? { text: String(value), privateFile: false }
          : plainStructuredDefault(value);
    if (plain.privateFile) privateFile = true;
    return { name: plainInputName(name), value: plain.text };
  });
  return {
    name: typeof def.name === "string" ? def.name.slice(0, 200) : "",
    plainName: plainDisplayName(typeof def.name === "string" ? def.name : "", "A saved workflow"),
    description: clean(def.description ?? "", 500),
    plainDescription: plainDescription.text,
    file: clean(file, 500),
    mode,
    modeLabel: modeLabel(mode),
    costClass: costClass(mode, def.budgetTokens),
    plainCostClass: plainCostClass(mode),
    ...(packName ? { pack: packName } : {}),
    steps,
    stepCount: flat.length,
    aiSteps: flat.filter((s) => s.kind === "agent" || s.kind === "moa").length,
    toolSteps: flat.filter((s) => s.kind === "tool").length,
    checkSteps: flat.filter((s) => s.kind === "gate").length,
    budgetTokens: boundedCount(def.budgetTokens),
    totalStepBudget: boundedCount(plan.totalStepBudget),
    writes,
    commands: [...new Set(commands)],
    plainCommands,
    warnings,
    plainWarnings,
    plainInputs,
    ...(privateFile ? { privateFile: true } : {}),
    inputs: Object.entries(inputs).map(([name, value]) => ({
      name,
      value: clean(typeof value === "string" ? value : JSON.stringify(value) ?? "", 500),
    })),
  };
}

function planHash(preview: WorkflowPlanPreview): string {
  const material = JSON.stringify({
    name: preview.name,
    mode: preview.mode,
    pack: preview.pack ?? null,
    inputs: preview.inputs,
    budgetTokens: preview.budgetTokens,
    steps: preview.steps.map((s) => [s.id, s.kind, s.lane, s.budgetTokens, s.scopes, (s.children ?? []).map((c) => [c.id, c.kind, c.lane, c.budgetTokens, c.scopes])]),
    commands: preview.commands,
  });
  return createHash("sha256").update(material).digest("hex");
}

export interface BoardWorkflowResult {
  recordId?: string;
  status: string;
  result?: string;
  stepsDone: number;
  stepsTotal: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  /** Attribution from actual per-step models (ROADMAP 802); absent =
   *  no model ran / unknown, never guessed. */
  model?: string;
  /** Tool calls the workflow's steps actually executed (P11.2
   *  residual), aggregated across steps; absent = none recorded. */
  toolCalls?: SessionToolCall[];
}

export type BoardWorkflowExecutor = (ctx: {
  def: WorkflowDef;
  inputs: Record<string, unknown>;
  mode: WorkflowLaunchMode;
  cwd: string;
  packName?: string;
  approvals: ApprovalBroker;
  onProgress: (message: string) => void;
}) => Promise<BoardWorkflowResult>;

export interface BoardWorkflowSnapshot {
  status: BoardWorkflowStatus;
  workflow: string | null;
  /** Starter run heading: the workflow name in plain words. */
  plainWorkflow: string | null;
  mode: WorkflowLaunchMode | null;
  modeLabel: string | null;
  message: string;
  /** Starter run sentence: workflow name in plain words. */
  plainMessage: string;
  startedAt: number | null;
  finishedAt: number | null;
  progress: string[];
  /** Starter progress lines in plain words (no wave jargon/paths). */
  plainProgress: string[];
  pendingApprovals: PendingApproval[];
  approvalsDecided: number;
  result: string | null;
  /** Starter result text: path tokens in plain words. */
  plainResult: string | null;
  resultTruncated: boolean;
  recordId: string | null;
  stepsDone: number | null;
  stepsTotal: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  costUsd: number | null;
  costLabel: string | null;
  /** Starter cost line in plain words (price-list date, no jargon). */
  plainCostLabel: string | null;
  error: string | null;
  /** Starter error in plain words (no raw status/record id/paths). */
  plainError: string | null;
  /** True when progress/result/error names a private file — warn. */
  privateFile?: boolean;
}

export type PreviewOutcome =
  | { ok: true; preview: WorkflowPlanPreview; token: string; expiresAt: number }
  | { ok: false; status: number; error: string; message: string; plainMessage?: string };

export type LaunchOutcome =
  | { ok: true; snapshot: BoardWorkflowSnapshot }
  | { ok: false; status: number; error: string; message: string; plainMessage?: string; snapshot: BoardWorkflowSnapshot };

export interface BoardWorkflowManagerOptions {
  cwd: string;
  /** Injectable for tests; default loads real workflow modules. */
  loadWorkflows?: (cwd: string) => Promise<WorkflowLoadResult>;
  /** Injectable for tests; default runs the real workflow runner. */
  executor?: BoardWorkflowExecutor;
  /** Injectable for tests; default expands pack-inventory plans. */
  expandPackInventory?: (def: WorkflowDef, packName: string) => Promise<WorkflowDef>;
  /** True while another Board run owns the page (composer run). */
  busyElsewhere?: () => boolean;
  cancelActive?: () => boolean;
  recordSession?: (role: "user" | "assistant", content: string, model?: string, toolCalls?: SessionToolCall[]) => void;
  tokenTtlMs?: number;
  approvalTimeoutMs?: number;
  now?: () => number;
}

interface PendingPreview {
  name: string;
  rawInputs: Record<string, string>;
  mode: WorkflowLaunchMode;
  hash: string;
  expiresAt: number;
}

interface ParkedApproval {
  pending: PendingApproval;
  resolve: (decision: ApprovalDecision) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Default executor: the real runner, Board broker + progress attached. */
async function defaultExecutor(ctx: Parameters<BoardWorkflowExecutor>[0]): Promise<BoardWorkflowResult> {
  const { runWorkflow } = await import("../workflows/runner.ts");
  let pack;
  if (ctx.packName) {
    const { findPack } = await import("../packs/pack.ts");
    pack = findPack(ctx.packName);
  }
  const record = await runWorkflow(ctx.def, {
    cwd: ctx.cwd,
    inputs: ctx.inputs,
    mode: ctx.mode,
    pack,
    approvals: ctx.approvals,
    onProgress: ctx.onProgress,
  });
  return {
    recordId: record.id,
    status: record.status,
    result: record.result,
    stepsDone: record.totals.done,
    stepsTotal: record.totals.steps,
    tokensIn: record.totals.tokensIn,
    tokensOut: record.totals.tokensOut,
    costUsd: record.totals.costUsd,
    model: attributionFromStepOutputs(record.steps),
    // P11.2 residual: aggregate executed calls across steps (parallel
    // parents already carry their children's, so top level suffices);
    // sanitized again here — executor output is never trusted raw.
    ...(sanitizeToolCalls(record.steps.flatMap((s) => s.toolCalls ?? [])).length
      ? { toolCalls: sanitizeToolCalls(record.steps.flatMap((s) => s.toolCalls ?? [])) }
      : {}),
  };
}

async function defaultExpand(def: WorkflowDef, packName: string): Promise<WorkflowDef> {
  const { findPack } = await import("../packs/pack.ts");
  const { expandPackInventory } = await import("../workflows/pack-inventory.ts");
  return expandPackInventory(def, findPack(packName));
}

export class BoardWorkflowManager {
  private status: BoardWorkflowStatus = "idle";
  private workflow: string | null = null;
  private mode: WorkflowLaunchMode | null = null;
  private message = "No workflow is running from this page yet.";
  private plainMessage = this.message;
  private startedAt: number | null = null;
  private finishedAt: number | null = null;
  private progress: string[] = [];
  private result: string | null = null;
  private plainResult: string | null = null;
  private plainError: string | null = null;
  private runPrivateFile = false;
  private resultTruncated = false;
  private recordId: string | null = null;
  private stepsDone: number | null = null;
  private stepsTotal: number | null = null;
  private tokensIn: number | null = null;
  private tokensOut: number | null = null;
  private costUsd: number | null = null;
  private error: string | null = null;
  private approvalsDecided = 0;
  private parked = new Map<string, ParkedApproval>();
  private previews = new Map<string, PendingPreview>();
  private stopRequested = false;
  private approvalSeq = 0;

  private readonly opts: BoardWorkflowManagerOptions;
  constructor(opts: BoardWorkflowManagerOptions) {
    const fn = <T,>(k: string): T | undefined => {
      const v = snapField(opts, k);
      return typeof v === "function" ? (v as T) : undefined;
    };
    this.opts = {
      cwd: validDir(snapField(opts, "cwd")),
      // Present-but-unusable delegates fail closed, never fall back
      // to the real loader/runner.
      loadWorkflows: snapField(opts, "loadWorkflows") === undefined || fn("loadWorkflows")
        ? fn("loadWorkflows")
        : async () => ({ workflows: [], failures: [{ file: "workflows", errors: ["workflow loader is not usable"] }] }),
      executor: snapField(opts, "executor") === undefined || fn("executor")
        ? fn("executor")
        : async () => ({ status: "failed", stepsDone: 0, stepsTotal: 0, tokensIn: 0, tokensOut: 0, costUsd: 0 }),
      expandPackInventory: snapField(opts, "expandPackInventory") === undefined || fn("expandPackInventory")
        ? fn("expandPackInventory")
        : async () => { throw new Error("pack expansion is not usable"); },
      busyElsewhere: fn("busyElsewhere"),
      cancelActive: fn("cancelActive"),
      recordSession: fn("recordSession"),
      tokenTtlMs: boundedMs(snapField(opts, "tokenTtlMs"), DEFAULT_TOKEN_TTL_MS, 60 * 60_000),
      approvalTimeoutMs: boundedMs(snapField(opts, "approvalTimeoutMs"), DEFAULT_APPROVAL_TIMEOUT_MS, 60 * 60_000),
      now: fn("now"),
    };
  }

  get busy(): boolean {
    return this.status === "running" || this.status === "waiting-approval";
  }

  private now(): number {
    try {
      const n = this.opts.now?.();
      if (typeof n === "number" && Number.isFinite(n) && n > 0) return n;
    } catch { /* wall time below */ }
    return Date.now();
  }

  snapshot(): BoardWorkflowSnapshot {
    const priceTable = priceTableFreshness(this.now());
    return {
      status: this.status,
      workflow: this.workflow,
      plainWorkflow: this.workflow ? plainDisplayName(this.workflow, "A saved workflow") : null,
      mode: this.mode,
      modeLabel: this.mode ? modeLabel(this.mode) : null,
      message: this.message,
      plainMessage: this.plainMessage,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      progress: [...this.progress],
      plainProgress: this.progress.map((line) => plainProgressLine(line).text),
      pendingApprovals: [...this.parked.values()].map((p) => ({ ...p.pending })),
      approvalsDecided: this.approvalsDecided,
      result: this.result,
      plainResult: this.plainResult,
      resultTruncated: this.resultTruncated,
      recordId: this.recordId,
      stepsDone: this.stepsDone,
      stepsTotal: this.stepsTotal,
      tokensIn: this.tokensIn,
      tokensOut: this.tokensOut,
      costUsd: this.costUsd,
      costLabel:
        this.costUsd === null
          ? null
          : this.mode === "recorded"
            ? "Practice run: no AI models were called, so there is no model cost. Any token numbers are practice estimates."
            : `Cost from ${BRAND.proseName}'s price table for the models used (${priceTable.label}); your provider bill is the source of truth.`,
      plainCostLabel:
        this.costUsd === null
          ? null
          : this.mode === "recorded"
            ? "Practice run: no AI helpers were asked, so there is no AI cost."
            : `Cost worked out from ${BRAND.proseName}'s price list. ${priceTable.plainLabel} Your AI service bill is the real number.`,
      error: this.error,
      plainError: this.plainError,
      ...(this.runPrivateFile ||
      this.progress.some((line) => plainProgressLine(line).privateFile)
        ? { privateFile: true }
        : {}),
    };
  }

  private async load(): Promise<WorkflowLoadResult> {
    let raw: unknown;
    try {
      raw = await (this.opts.loadWorkflows ?? ((cwd: string) => loadWorkflows(cwd)))(this.opts.cwd);
    } catch {
      return { workflows: [], failures: [{ file: "workflows", errors: ["workflow files could not be read"] }] };
    }
    const workflowsRaw = snapField(raw, "workflows");
    const failuresRaw = snapField(raw, "failures");
    const workflows = (Array.isArray(workflowsRaw) ? workflowsRaw : [])
      .filter((w) => {
        const def = snapField(w, "def");
        return Boolean(def && typeof def === "object" && typeof snapField(def, "name") === "string"
          && Array.isArray(snapField(def, "steps")));
      })
      .slice(0, 256)
      .map((w) => ({ def: snapField(w, "def"), file: typeof snapField(w, "file") === "string" ? snapField(w, "file") : "" })) as WorkflowLoadResult["workflows"];
    const failures = (Array.isArray(failuresRaw) ? failuresRaw : [])
      .slice(0, 64)
      .map((entry) => {
        const errors = snapField(entry, "errors");
        return {
          file: typeof snapField(entry, "file") === "string" ? (snapField(entry, "file") as string).slice(0, 500) : "workflow file",
          errors: (Array.isArray(errors) ? errors : ["workflow file could not be read"])
            .slice(0, 5)
            .map((e) => (typeof e === "string" ? e.slice(0, 500) : "workflow file could not be read")),
        };
      });
    return { workflows, failures };
  }

  async list(): Promise<WorkflowListResult> {
    const { workflows, failures } = await this.load();
    return {
      workflows: workflows.map(summarizeWorkflow),
      failures: failures.map((f) => ({
        file: clean(f.file, 500),
        errors: f.errors.slice(0, 5).map((e) => clean(e, 500)),
        plainFile: plainPathLabel(clean(f.file, 500)),
        plainErrors: f.errors.slice(0, 5).map((e) => plainApprovalText(clean(e, 500)).text),
      })),
    };
  }

  /** Resolve name → loaded workflow by exact match, never as a path. */
  private async resolve(
    name: unknown,
  ): Promise<{ loaded: LoadedWorkflow } | { failure: PreviewOutcome & { ok: false } }> {
    if (typeof name !== "string" || !name || name.length > 120 || !NAME_RE.test(name)) {
      return {
        failure: {
          ok: false,
          status: 404,
          error: "workflow_unknown",
          message: `No workflow named '${clean(typeof name === "string" ? name : "", 120)}'. Pick one from the list — names are matched exactly, never as file paths.`,
          plainMessage: `${BRAND.proseName} cannot find a workflow called \u201c${plainDisplayName(clean(typeof name === "string" ? name : "", 120), "that")}\u201d. Pick one from the list below — nothing was run.`,
        },
      };
    }
    const { workflows, failures } = await this.load();
    const loaded = workflows.find((w) => w.def.name === name);
    if (loaded) return { loaded };
    const invalid = failures.find((f) => f.file.endsWith(`/${name}.ts`));
    if (invalid) {
      return {
        failure: {
          ok: false,
          status: 422,
          error: "workflow_invalid",
          message: clean(`Workflow '${name}' is broken and cannot run: ${invalid.errors.join("; ")}`, 1000),
          plainMessage: clean(`The \u201c${plainDisplayName(name, "saved workflow")}\u201d workflow is broken and cannot run. Advanced mode shows the exact problem. Nothing was run.`, 1000),
        },
      };
    }
    const known = clean(workflows.slice(0, 32).map((w) => w.def.name).join(", "), 1000) || "none yet";
    const plainKnown = clean(workflows.slice(0, 32).map((w) => plainDisplayName(w.def.name, "a saved workflow")).join(", "), 1000) || "none yet";
    return {
      failure: {
        ok: false,
        status: 404,
        error: "workflow_unknown",
        message: `No workflow named '${name}'. Available: ${known}.`,
        plainMessage: `${BRAND.proseName} cannot find a workflow called \u201c${plainDisplayName(name, "that")}\u201d. Workflows you can pick: ${plainKnown}. Nothing was run.`,
      },
    };
  }

  private validateRawInputs(
    raw: unknown,
  ): { inputs: Record<string, string> } | { failure: PreviewOutcome & { ok: false } } {
    if (raw === undefined || raw === null) return { inputs: {} };
    if (typeof raw !== "object" || Array.isArray(raw)) {
      return { failure: { ok: false, status: 400, error: "inputs_invalid", message: "Inputs must be an object of name → value." } };
    }
    let entries: Array<[string, unknown]>;
    try {
      entries = Object.entries(raw as Record<string, unknown>);
    } catch {
      return { failure: { ok: false, status: 400, error: "inputs_invalid", message: "Inputs must be an object of name → value." } };
    }
    if (entries.length > INPUT_COUNT_MAX) {
      return { failure: { ok: false, status: 400, error: "inputs_too_many", message: `Too many inputs (${entries.length}); the limit is ${INPUT_COUNT_MAX}.` } };
    }
    const inputs: Record<string, string> = {};
    for (const [key, value] of entries) {
      if (key.length > 64) {
        return { failure: { ok: false, status: 400, error: "input_name_too_long", message: "An input name is too long to be a workflow input." } };
      }
      if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
        return { failure: { ok: false, status: 400, error: "input_value_invalid", message: `Input '${clean(key, 64)}' must be text, a number, or true/false.`, plainMessage: `The \u201c${plainInputName(clean(key, 64))}\u201d setting must be words, a number, or yes/no. Nothing was run.` } };
      }
      const text = String(value);
      if (text.length > INPUT_VALUE_MAX) {
        return {
          failure: {
            ok: false,
            status: 400,
            error: "input_too_large",
            message: `Input '${clean(key, 64)}' is ${text.length.toLocaleString()} characters; the limit is ${INPUT_VALUE_MAX.toLocaleString()}.`,
            plainMessage: `The \u201c${plainInputName(clean(key, 64))}\u201d setting is ${text.length.toLocaleString()} characters long; the limit is ${INPUT_VALUE_MAX.toLocaleString()}. Shorten it and try again — nothing was run.`,
          },
        };
      }
      if (text !== "") inputs[key] = text;
    }
    return { inputs };
  }

  /** Build the plan preview + one-time approval token. Runs nothing. */
  async preview(name: unknown, rawInputs: unknown, mode: unknown): Promise<PreviewOutcome> {
    if (mode !== undefined && !(WORKFLOW_MODES as readonly string[]).includes(mode as string)) {
      return { ok: false, status: 400, error: "mode_invalid", message: "Mode must be 'recorded' (practice) or 'live' (real run)." };
    }
    const launchMode: WorkflowLaunchMode = mode === "live" ? "live" : "recorded";
    const validated = this.validateRawInputs(rawInputs);
    if ("failure" in validated) return validated.failure;
    const resolved = await this.resolve(name);
    if ("failure" in resolved) return resolved.failure;
    const shaped = await this.shape(resolved.loaded, validated.inputs, launchMode);
    if ("failure" in shaped) return shaped.failure;
    const token = randomUUID();
    const expiresAt = this.now() + (this.opts.tokenTtlMs ?? DEFAULT_TOKEN_TTL_MS);
    // Bound the pending set: oldest previews fall off first.
    while (this.previews.size >= MAX_PENDING_PREVIEWS) {
      const oldest = this.previews.keys().next().value;
      if (oldest === undefined) break;
      this.previews.delete(oldest);
    }
    this.previews.set(token, {
      name: resolved.loaded.def.name,
      rawInputs: validated.inputs,
      mode: launchMode,
      hash: planHash(shaped.preview),
      expiresAt,
    });
    return { ok: true, preview: shaped.preview, token, expiresAt };
  }

  private async shape(
    loaded: LoadedWorkflow,
    rawInputs: Record<string, string>,
    mode: WorkflowLaunchMode,
  ): Promise<
    | { preview: WorkflowPlanPreview; def: WorkflowDef; inputs: Record<string, unknown>; packName?: string }
    | { failure: PreviewOutcome & { ok: false } }
  > {
    const { def, file } = loaded;
    let inputs: Record<string, unknown>;
    try {
      inputs = resolveInputs(def, rawInputs);
    } catch (e) {
      const rawMsg = clean(e instanceof Error ? e.message : String(e), 1000);
      return { failure: { ok: false, status: 400, error: "inputs_invalid", message: rawMsg, plainMessage: plainQuotedSlugs(plainMessageText(rawMsg).text, "a saved setting") } };
    }
    let planDef = def;
    let packName: string | undefined;
    try {
      if (def.packInventory) {
        packName = typeof inputs.pack === "string" && inputs.pack ? inputs.pack : undefined;
        if (!packName) {
          return {
            failure: {
              ok: false,
              status: 400,
              error: "pack_required",
              message: `Workflow '${def.name}' builds its plan from a project pack — set its 'pack' input first.`,
              plainMessage: `The \u201c${plainDisplayName(def.name, "saved workflow")}\u201d workflow needs a project pack chosen first — fill in its Pack setting, then preview again. Nothing was run.`,
            },
          };
        }
        planDef = await (this.opts.expandPackInventory ?? defaultExpand)(def, packName);
      } else if (def.requiresPack) {
        packName = def.requiresPack;
      }
    } catch (e) {
      const rawMsg = clean(e instanceof Error ? e.message : String(e), 1000);
      return { failure: { ok: false, status: 400, error: "pack_invalid", message: rawMsg, plainMessage: plainQuotedSlugs(plainMessageText(rawMsg).text, "a saved pack") } };
    }
    const preview = shapeWorkflowPreview(planDef, file, inputs, mode, packName);
    if (!preview.name) {
      return { failure: { ok: false, status: 422, error: "workflow_invalid", message: "That workflow is broken and cannot run. Nothing was run.", plainMessage: "That workflow is broken and cannot run. Nothing was run." } };
    }
    return { preview, def, inputs, packName };
  }

  /** Deny a previewed plan: token dies, nothing runs. */
  deny(token: unknown): boolean {
    return typeof token === "string" && token.length <= 128 && this.previews.delete(token);
  }

  /**
   * Launch exactly the previewed plan. The workflow is re-loaded and
   * re-shaped; if the plan changed since preview, refuse by name.
   */
  async launch(token: unknown): Promise<LaunchOutcome> {
    const fail = (status: number, error: string, message: string, plainMessage?: string): LaunchOutcome => ({
      ok: false,
      status,
      error,
      message,
      ...(plainMessage ? { plainMessage } : {}),
      snapshot: this.snapshot(),
    });
    if (typeof token !== "string" || !token || token.length > 128) {
      return fail(400, "approval_required", "Nothing was run: launching needs the approval from a plan preview. See the plan first, then approve it.");
    }
    const pending = this.previews.get(token);
    if (!pending) {
      return fail(404, "approval_unknown", "Nothing was run: that approval is unknown, already used, or was denied. Preview the plan again to approve it.");
    }
    if (this.now() > pending.expiresAt) {
      this.previews.delete(token);
      return fail(410, "approval_expired", "Nothing was run: the plan preview expired. Look at the plan again and approve it fresh.");
    }
    let busyElsewhere = false;
    try { busyElsewhere = Boolean(this.opts.busyElsewhere?.()); } catch { busyElsewhere = true; }
    if (this.busy || busyElsewhere) {
      return fail(409, "run_busy", `${BRAND.proseName} is already working on something you started here. Let it finish, or press Stop first. Your approval is kept until it expires.`);
    }
    const resolved = await this.resolve(pending.name);
    if ("failure" in resolved) {
      this.previews.delete(token);
      return fail(resolved.failure.status, resolved.failure.error, `Nothing was run: ${resolved.failure.message}`, resolved.failure.plainMessage ? `Nothing was run. ${resolved.failure.plainMessage}` : undefined);
    }
    const shaped = await this.shape(resolved.loaded, pending.rawInputs, pending.mode);
    if ("failure" in shaped) {
      this.previews.delete(token);
      return fail(shaped.failure.status, shaped.failure.error, `Nothing was run: ${shaped.failure.message}`, shaped.failure.plainMessage ? `Nothing was run. ${shaped.failure.plainMessage}` : undefined);
    }
    if (planHash(shaped.preview) !== pending.hash) {
      this.previews.delete(token);
      return fail(409, "plan_changed", "Nothing was run: this workflow's plan changed since you previewed it. Look at the new plan and approve that instead.");
    }
    this.previews.delete(token);
    this.startRun(shaped.def, shaped.inputs, pending.mode, shaped.packName);
    return { ok: true, snapshot: this.snapshot() };
  }

  private surface: ApprovalSurface = (req) =>
    new Promise<ApprovalDecision>((resolve) => {
      const id = `wf-ap-${++this.approvalSeq}`;
      const timer = setTimeout(() => {
        if (this.parked.delete(id)) {
          this.approvalsDecided++;
          this.refreshWaiting();
          resolve("deny");
        }
      }, this.opts.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS);
      timer.unref?.();
      this.parked.set(id, { pending: makePendingApproval(id, req), resolve, timer });
      this.refreshWaiting();
    });

  /** Raw sentence for advanced + plain-name sentence for starter. */
  private setMessage(raw: string, plain: string = raw): void {
    this.message = raw;
    this.plainMessage = plain;
  }

  private refreshWaiting(): void {
    if (!this.busy) return;
    if (this.parked.size > 0) {
      this.status = "waiting-approval";
      this.setMessage("A helper in this workflow needs your okay before it goes on. Nothing happens until you decide below.");
    } else {
      this.status = "running";
      const modeWords = this.mode ? modeLabel(this.mode).toLowerCase() : "";
      this.setMessage(
        `Running ${this.workflow} (${modeWords}). This page updates itself — you can stop it any time.`,
        `Running \u201c${plainDisplayName(this.workflow, "a saved workflow")}\u201d (${modeWords}). This page updates itself — you can stop it any time.`,
      );
    }
  }

  private broker(): ApprovalBroker {
    try {
      // Mode forced to "ask": the web never auto-approves (see header).
      return brokerFromConfig(loadRaConfig(ANUBIS_HOME), { mode: "ask", surface: this.surface });
    } catch {
      return new ApprovalBroker({ mode: "ask", surface: this.surface });
    }
  }

  private record(role: "user" | "assistant", content: string, model?: string, toolCalls?: SessionToolCall[]): void {
    try {
      if (this.opts.recordSession) return this.opts.recordSession(role, content, model, toolCalls);
      const session = loadSession(this.opts.cwd);
      appendMessage(session, role, content.slice(0, 4000), role === "assistant" && (model || toolCalls?.length) ? { ...(model ? { model } : {}), ...(toolCalls?.length ? { toolCalls } : {}) } : undefined);
      saveSession(session);
    } catch {
      // Session bookkeeping must never break the run itself.
    }
  }

  private startRun(def: WorkflowDef, inputs: Record<string, unknown>, mode: WorkflowLaunchMode, packName?: string): void {
    this.workflow = def.name;
    this.mode = mode;
    this.status = "running";
    this.startedAt = Date.now();
    this.finishedAt = null;
    this.progress = [];
    this.result = null;
    this.plainResult = null;
    this.plainError = null;
    this.runPrivateFile = false;
    this.resultTruncated = false;
    this.recordId = null;
    this.stepsDone = null;
    this.stepsTotal = null;
    this.tokensIn = null;
    this.tokensOut = null;
    this.costUsd = null;
    this.error = null;
    this.approvalsDecided = 0;
    this.stopRequested = false;
    this.setMessage(
      `Running ${def.name} (${modeLabel(mode).toLowerCase()}). This page updates itself — you can stop it any time.`,
      `Running \u201c${plainDisplayName(def.name, "a saved workflow")}\u201d (${modeLabel(mode).toLowerCase()}). This page updates itself — you can stop it any time.`,
    );
    this.record("user", `Run workflow ${def.name} (${mode})`);
    const executor = this.opts.executor ?? defaultExecutor;
    void (async () => {
      try {
        const rawOutcome = await executor({
          def,
          inputs,
          mode,
          cwd: this.opts.cwd,
          packName,
          approvals: this.broker(),
          onProgress: (message) => {
            try {
              this.progress.push(clean(typeof message === "string" ? message.slice(0, 2000) : "", 300));
            } catch { return; }
            if (this.progress.length > PROGRESS_MAX) this.progress.splice(0, this.progress.length - PROGRESS_MAX);
          },
        });
        const safeOutcome = (rawOutcome && typeof rawOutcome === "object" ? rawOutcome : {}) as BoardWorkflowResult;
        this.recordId = typeof safeOutcome.recordId === "string" && safeOutcome.recordId ? clean(safeOutcome.recordId, 200) : null;
        this.stepsDone = boundedCount(safeOutcome.stepsDone);
        this.stepsTotal = boundedCount(safeOutcome.stepsTotal);
        this.tokensIn = boundedCount(safeOutcome.tokensIn);
        this.tokensOut = boundedCount(safeOutcome.tokensOut);
        this.costUsd = typeof safeOutcome.costUsd === "number" && Number.isFinite(safeOutcome.costUsd) && safeOutcome.costUsd > 0
          ? Math.min(safeOutcome.costUsd, 1_000_000) : 0;
        if (typeof safeOutcome.result === "string" && safeOutcome.result) {
          const safe = redact(safeOutcome.result.slice(0, RESULT_MAX * 4)).text;
          this.resultTruncated = safe.length > RESULT_MAX;
          this.result = this.resultTruncated ? `${safe.slice(0, RESULT_MAX - 1)}…` : safe;
          const plain = plainApprovalText(this.result);
          this.plainResult = plain.text;
          if (plain.privateFile) this.runPrivateFile = true;
        }
        if (this.stopRequested) {
          this.status = "stopped";
          this.setMessage("Stopped. Steps that already finished stay finished — the result below says what actually happened.");
        } else if (safeOutcome.status === "completed") {
          this.status = "done";
          this.setMessage(`Done — ${this.stepsDone} of ${this.stepsTotal} steps finished. Read the result below.`);
        } else {
          this.status = "failed";
          this.error = `The workflow ended as '${clean(typeof safeOutcome.status === "string" ? safeOutcome.status : "unknown", 60)}' (${this.stepsDone} of ${this.stepsTotal} steps finished). The run record${this.recordId ? ` ${this.recordId}` : ""} has the per-step detail.`;
          this.plainError = `It stopped before finishing (${this.stepsDone} of ${this.stepsTotal} steps finished). Advanced mode shows the exact record.`;
          this.setMessage("That did not finish cleanly.");
        }
        const outcome = {
          ...safeOutcome,
          model: typeof safeOutcome.model === "string" ? safeOutcome.model.slice(0, 200) : undefined,
          toolCalls: Array.isArray(safeOutcome.toolCalls) ? safeOutcome.toolCalls.slice(0, 64) : undefined,
        };
        if (this.result) this.record("assistant", this.result, outcome.model, outcome.toolCalls);
      } catch (e) {
        const text = clean(e instanceof Error ? e.message : String(e), 1000);
        if (this.stopRequested) {
          this.status = "stopped";
          this.setMessage("Stopped. Steps that already finished stay finished.");
        } else {
          this.status = "failed";
          this.error = text;
          const plain = plainApprovalText(text);
          this.plainError = plain.text;
          if (plain.privateFile) this.runPrivateFile = true;
          this.setMessage("That did not finish cleanly. The reason is below — nothing was hidden.");
        }
      } finally {
        for (const [id, parked] of this.parked) {
          clearTimeout(parked.timer);
          parked.resolve("deny");
          this.parked.delete(id);
        }
        this.finishedAt = Date.now();
      }
    })();
  }

  /** Decide one parked per-tool approval. False when unknown/stale. */
  decide(id: string, decision: ApprovalDecision): boolean {
    if (typeof id !== "string" || !id || id.length > 128) return false;
    if (decision !== "allow-once" && decision !== "allow-session" && decision !== "allow-always" && decision !== "deny") return false;
    const parked = this.parked.get(id);
    if (!parked) return false;
    this.parked.delete(id);
    clearTimeout(parked.timer);
    this.approvalsDecided++;
    parked.resolve(decision);
    this.refreshWaiting();
    return true;
  }

  /** Stop the current workflow run: deny approvals, cancel agents. */
  stop(): boolean {
    if (!this.busy) return false;
    this.stopRequested = true;
    for (const [id, parked] of this.parked) {
      clearTimeout(parked.timer);
      this.approvalsDecided++;
      parked.resolve("deny");
      this.parked.delete(id);
    }
    try { (this.opts.cancelActive ?? cancelRuns)(); } catch { /* stopping still stands */ }
    this.setMessage(`Stopping… ${BRAND.proseName} cancels the helpers it can; a step already running a command may finish first. The result will say what actually happened.`);
    return true;
  }
}
