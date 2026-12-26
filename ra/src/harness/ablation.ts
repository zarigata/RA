// One-variable ablation scaffolding (P10.4, director order
// 2026-12-16; source: docs/muse/HARNESS-REGRESSION-P0.md item 5:
// "Ablate exactly one variable at a time … hold everything else
// fixed. No claims of root cause until traces prove it.").
//
// The planner takes a base run config (an arm, or any profile under
// the arm scaffold rules) and ONE variable change, and proves the
// pinning from P10.3 resolved-config snapshots: every behaviour
// field that moved must belong to that variable's declared field
// set, and at least one must move. A change that moves fields
// outside its variable — or moves nothing — is REFUSED, never
// silently run as a confounded comparison. Most variables move
// exactly one behaviour field; a few move a declared group because
// the snapshot derives several fields from one knob (prompt text →
// chars/estTokens/sha256; reasoning level → effort label/applied;
// retry attempts → transient/completion bounds; self-review →
// completion criteria). The group is declared up front, so the
// proof stays mechanical.
//
// W1-m entry bounds (loop 0416Z): every export is total over junk
// input — a base/variant that is not a shaped run config (null or
// cyclic profile, string/huge tools, NaN bound, numeric instruction,
// bogus optional knob) is refused by name, never raw-thrown and
// never minted into an ok:true pinning proof. Planning works on a
// validated snapshot, so throwing getters cannot fire twice.
//
// Recorded/mocked lanes only: planning is pure config work, no
// provider is called, and a plan is labelled with the lane it is
// valid for. Live ablation runs need director budget (P10 law).

import {
  ARM_MAX_STEPS,
  BASH_ONLY_ARM_TOOLS,
  GENERIC_ARM_TOOLS,
  MINIMAL_ARM_TOOLS,
  harnessArm,
  isArmId,
  type ArmId,
} from "./arms.ts";
import type { ToolSetPreset } from "../tool-set.ts";
import {
  STATIONARITY_MAX,
  STATIONARITY_MIN,
  type StationarityBound,
} from "../stationarity.ts";
import { MAX_SYSTEM_INSTRUCTION_CHARS } from "../system-instruction.ts";
import {
  EDIT_FORMATS,
  HEAD_TAIL_CHARS_MAX,
  HEAD_TAIL_CHARS_MIN,
  REASONING_LEVELS,
  RETRY_MAX_ATTEMPTS_MAX,
  RETRY_MAX_ATTEMPTS_MIN,
  SELF_REVIEWS,
  TOOL_CALL_FORMATS,
} from "../profile-overrides.ts";
import type {
  EditFormat,
  HarnessProfile,
  ReasoningLevel,
  SelfReview,
  ToolCallFormat,
} from "./matrix.ts";
import {
  COMPACTION_POLICY_KINDS,
  behaviourChanges,
  buildResolvedConfig,
  defaultCompletionCriteria,
  diffResolvedConfigs,
  scrubConfigString,
  type CompactionPolicyKind,
  type ReasoningInHistory,
  type ResolvedConfig,
} from "./resolved-config.ts";

/** A runnable arm-shaped config: profile + instruction + tools + bound. */
export interface ArmRunConfig {
  /** Arm identity, or "profile" for a registry profile under test. */
  armId: ArmId | "profile";
  profile: HarnessProfile;
  /** System instruction head (generic/profile: head + pinned tool
   * hint; bare/minimal: whole system text). A non-default value is
   * enforced live via the bench seam (scaffoldPoliciesFromArmRunConfig
   * → Scaffold → live lane → runTaskAgent systemInstruction);
   * this planner stays record-only. */
  systemInstruction: string;
  tools: string[];
  maxSteps: number;
  /** Compaction policy kind (P11.3); absent = profile-derived
   * auto-threshold. Enforced live when a runner passes it as the
   * runTaskAgent compactionPolicy option (bench seam:
   * scaffoldPoliciesFromArmRunConfig → Scaffold → live lane);
   * this planner stays record-only (live ablation runs need
   * director budget). */
  compactionPolicy?: CompactionPolicyKind;
  /** Reasoning-in-history mode (P11.3); absent = not recorded.
   * Enforced live when a runner passes it as the runTaskAgent
   * reasoningInHistory option (bench seam:
   * scaffoldPoliciesFromArmRunConfig → Scaffold → live lane);
   * this planner stays record-only (live ablation runs need
   * director budget). */
  reasoningInHistory?: ReasoningInHistory;
  /** Tool-set preset (P11.3); absent = the config's tools as listed.
   * Enforced live when a runner passes it as the runTaskAgent
   * toolSet option (bench seam: scaffoldPoliciesFromArmRunConfig
   * → Scaffold → live lane); this planner stays record-only
   * (live ablation runs need director budget). */
  toolSet?: ToolSetPreset;
  /** Stationarity bound (P11.3 grok-build delta); absent = not
   * recorded (tracker default, intelligence-gated interventions).
   * Enforced live via the runTaskAgent stationarity option (bench
   * seam: scaffoldPoliciesFromArmRunConfig → Scaffold → live lane);
   * this planner stays record-only. */
  stationarity?: StationarityBound;
}

/** Base run config for an arm (generic/bare/minimal). */
export function armRunConfig(id: ArmId, opts: { maxSteps?: number } = {}): ArmRunConfig {
  const arm = harnessArm(id, opts);
  return {
    armId: arm.id,
    profile: arm.profile,
    systemInstruction: arm.systemInstruction,
    tools: [...arm.tools],
    maxSteps: arm.maxSteps,
  };
}

/** Base run config for a registry profile under the generic scaffold
 * rules (same tools/bound as the control; instruction = scaffold
 * head, tool hint pinned outside the ablation surface). */
export function profileRunConfig(profile: HarnessProfile, instruction: string): ArmRunConfig {
  return {
    armId: "profile",
    profile,
    // Junk instruction degrades to empty/capped; the planner gate
    // still refuses a junk profile by name.
    systemInstruction: typeof instruction === "string"
      ? instruction.slice(0, MAX_SYSTEM_INSTRUCTION_CHARS) : "",
    tools: [...GENERIC_ARM_TOOLS],
    maxSteps: ARM_MAX_STEPS,
  };
}

/**
 * Resolved-config snapshot of a run config at a served model. The
 * measured prompt section is the system instruction (source
 * "provided"); for the generic control the bench additionally stamps
 * the tool-hint block, which ablation holds pinned — the planner
 * never claims the instruction is the full live prompt. Routing is
 * pinned, endpoint class recorded: a plan is not a live run.
 */
export function resolvedConfigForRunConfig(
  cfg: ArmRunConfig,
  servedModel: string,
  endpointClass: ResolvedConfig["routing"]["endpointClass"] = "recorded",
): ResolvedConfig {
  const snap = snapshotRunConfig(cfg, "run");
  cfg = "cfg" in snap ? snap.cfg : armRunConfig("generic");
  servedModel = saneServedModel(servedModel);
  if (!["local", "cloud", "recorded", "unknown"].includes(endpointClass)) {
    endpointClass = "recorded";
  }
  return buildResolvedConfig({
    servedModel,
    profile: cfg.profile,
    systemPromptText: cfg.systemInstruction,
    systemPromptSource: "provided",
    toolVerbs: cfg.tools,
    maxSteps: cfg.maxSteps,
    compactionPolicy: cfg.compactionPolicy,
    reasoningInHistory: cfg.reasoningInHistory,
    stationarity: cfg.stationarity,
    routing: { pinned: true, fallbackAllowed: false, capabilityRouter: false, endpointClass },
    completionCriteria: [
      ...defaultCompletionCriteria(cfg.profile),
      "deterministic independent verifier judges the cell",
    ],
  });
}

// ------------------------------------------------------------- variables

export const ABLATION_VARIABLES = {
  prompt: {
    describe: "prompt length/role instructions (system instruction text; enforced live via the bench scaffold systemInstruction policy — scaffoldPoliciesFromArmRunConfig → Scaffold.system + live lane → runTaskAgent systemInstruction, replacing only the role-prompt head, tool hint pinned)",
    fields: ["systemPrompt.source", "systemPrompt.chars", "systemPrompt.estTokens", "systemPrompt.sha256"],
  },
  "tool-dialect": {
    describe: "native tool calls vs text dialect (toolCall.format; enforced live via the bench scaffold profileOverrides policy — scaffoldPoliciesFromArmRunConfig diffs variant.profile vs its registry/arm base → live lane → runTaskAgent profileOverrides applied to the resolved profile, hint dialect section included)",
    fields: ["tools.toolCallFormat"],
  },
  "edit-protocol": {
    describe: "edit protocol (editFormat; enforced live via the bench scaffold profileOverrides policy — hint edit section + edit-format refusal follow the overridden profile)",
    fields: ["tools.editFormat"],
  },
  "reasoning-effort": {
    describe: "reasoning effort level (enforced live via the bench scaffold profileOverrides policy — the effort decision reads the overridden profile reasoning)",
    fields: [
      "reasoning.profileLevel", "reasoning.effortLevel", "reasoning.effortLabel",
      "reasoning.applied", "reasoning.supported", "reasoning.clampedByCeiling", "reasoning.knee",
    ],
  },
  truncation: {
    describe: "context/output truncation (tool-output head/tail budget; enforced live via the bench scaffold profileOverrides policy — tool-output shaping reads the overridden budget)",
    fields: ["context.toolOutput.headTailChars"],
  },
  "review-loop": {
    describe: "review/verification loop (self-review policy; enforced live via the bench scaffold profileOverrides policy — the self-review gate reads the overridden profile)",
    fields: ["reviewRetry.selfReview", "completion.criteria", "settings.disabledFeatures"],
  },
  "retry-backoff": {
    describe: "retry/backoff budget (max attempts; transient + completion bounds and the criteria naming them derive; enforced live via the bench scaffold profileOverrides policy — both bounds read the overridden profile)",
    fields: ["reviewRetry.maxAttempts", "reviewRetry.transientRetries", "reviewRetry.completionRepairBound", "completion.criteria"],
  },
  delegation: {
    describe: "delegation (task verb on/off; enforced live via the bench scaffold delegation policy — scaffoldPoliciesFromArmRunConfig reads cfg.tools → Scaffold.tools + task-inclusive hint → live lane capability boundary; bare/minimal forbid it, toolSet presets cannot combine)",
    fields: ["tools.verbs", "settings.disabledFeatures"],
  },
  // P11.3 Lens-audit deltas: top-pack harnesses differ most visibly
  // in compaction policy and tool-set size (docs/HARNESS_LENS_AUDIT.md);
  // these kinds make those deltas one-variable ablatable.
  compaction: {
    describe: "compaction threshold (fraction of context budget at which history compacts; enforced live via the bench scaffold profileOverrides policy — the threshold computation reads the overridden profile)",
    fields: ["context.compaction.thresholdFrac"],
  },
  "tool-set": {
    describe: "tool-set size (generic typed tool set vs minimal read/search/edit/execute/test vs bash-only preset; enforced live via the runTaskAgent toolSet option)",
    fields: ["tools.verbs", "settings.disabledFeatures"],
  },
  "compaction-policy": {
    describe: "compaction policy kind (auto-threshold summary vs none vs prune-only; enforced live via the runTaskAgent compactionPolicy option)",
    fields: ["settings.compactionPolicy.kind", "settings.compactionPolicy.trigger", "settings.disabledFeatures"],
  },
  "reasoning-in-history": {
    describe: "reasoning-in-history (keep vs strip model reasoning in later-turn history; enforced live via the runTaskAgent reasoningInHistory option)",
    fields: ["settings.reasoningInHistory"],
  },
  "max-steps": {
    describe: "loop bound (max steps 1..256; enforced live via the bench scaffold maxSteps policy — scaffoldPoliciesFromArmRunConfig → Scaffold.maxSteps → live lane; uncapped is not represented, budget gates own that call)",
    fields: ["limits.maxSteps"],
  },
  stationarity: {
    describe: "stationarity guard (consecutive identical tool steps that stall, integer 2..256 or off; grok-build delta, RA default bound 8; enforced live via the runTaskAgent stationarity option — opt-in arms a local watchdog nudge when intelligence is unconfigured, existing intervention path when configured; off also derives disabledFeatures)",
    fields: ["settings.stationarity", "settings.disabledFeatures"],
  },
} as const;

export type AblationVariable = keyof typeof ABLATION_VARIABLES;
export const ABLATION_VARIABLE_IDS = Object.keys(ABLATION_VARIABLES) as AblationVariable[];

export function isAblationVariable(v: unknown): v is AblationVariable {
  // hasOwn, not `in`: prototype keys (toString/constructor/__proto__)
  // are not variables — `in` let them through to a planner crash.
  return typeof v === "string" && Object.hasOwn(ABLATION_VARIABLES, v);
}

export type AblationValue = string | number | boolean;

// Profile-field value sets/bounds single-sourced from
// profile-overrides.ts (the live resolver enforces the same).
/** Planner prompt cap — single source in system-instruction.ts
 * (the live resolver enforces the same bound). */
export const MAX_PROMPT_CHARS = MAX_SYSTEM_INSTRUCTION_CHARS;

function cloneConfig(cfg: ArmRunConfig): ArmRunConfig {
  return {
    ...cfg,
    profile: JSON.parse(JSON.stringify(cfg.profile)) as HarnessProfile,
    tools: [...cfg.tools],
  };
}

const MAX_TOOLS = 256;
const MAX_TOOL_CHARS = 128;
const MAX_SERVED_MODEL_CHARS = 256;

/** Bounded echo of a hostile value: never calls its toString. */
function safeEcho(v: unknown): string {
  if (typeof v === "string") return scrubConfigString(v).slice(0, 80);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return `<${typeof v}>`;
}

function saneServedModel(v: unknown): string {
  return typeof v === "string" && v.length > 0 && v.length <= MAX_SERVED_MODEL_CHARS
    ? v : "ablation-plan";
}

/**
 * Validate + snapshot a run config (W1-m): shaped armId/profile/
 * instruction/tools/bound and known optional knobs, profile deep-
 * cloned so cyclic/BigInt/getter profiles refuse here, once.
 */
function snapshotRunConfig(
  cfg: unknown, role: string,
): { cfg: ArmRunConfig } | { errors: string[] } {
  const bad = (why: string) => ({ errors: [`${role} config refused: ${why}`] });
  try {
    if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) {
      return bad("not a run-config object");
    }
    const c = cfg as Record<string, unknown>;
    if (c.armId !== "profile" && !isArmId(c.armId)) {
      return bad(`armId must be an arm id or "profile" (got ${safeEcho(c.armId)})`);
    }
    if (!c.profile || typeof c.profile !== "object" || Array.isArray(c.profile)) {
      return bad("profile is not an object");
    }
    let profile: HarnessProfile;
    try {
      profile = JSON.parse(JSON.stringify(c.profile)) as HarnessProfile;
    } catch {
      return bad("profile is not plain serializable data (cyclic/BigInt/hostile)");
    }
    for (const sub of ["toolCall", "retry", "toolOutput", "compaction"] as const) {
      const v = (profile as unknown as Record<string, unknown>)[sub];
      if (!v || typeof v !== "object" || Array.isArray(v)) {
        return bad(`profile.${sub} is not an object`);
      }
    }
    if (typeof c.systemInstruction !== "string"
      || c.systemInstruction.length > MAX_PROMPT_CHARS) {
      return bad(`systemInstruction must be a string of at most ${MAX_PROMPT_CHARS} chars`);
    }
    if (!Array.isArray(c.tools) || c.tools.length > MAX_TOOLS
      || c.tools.some((t) => typeof t !== "string" || t.length > MAX_TOOL_CHARS)) {
      return bad(`tools must be a list of at most ${MAX_TOOLS} short verb strings`);
    }
    if (typeof c.maxSteps !== "number" || !Number.isInteger(c.maxSteps)
      || c.maxSteps < 1 || c.maxSteps > 256) {
      return bad("maxSteps must be an integer loop bound in 1..256");
    }
    const snap: ArmRunConfig = {
      armId: c.armId as ArmRunConfig["armId"],
      profile,
      systemInstruction: c.systemInstruction,
      tools: [...(c.tools as string[])],
      maxSteps: c.maxSteps,
    };
    if (c.compactionPolicy !== undefined) {
      if (!COMPACTION_POLICY_KINDS.includes(c.compactionPolicy as CompactionPolicyKind)) {
        return bad("compactionPolicy is not a known kind");
      }
      snap.compactionPolicy = c.compactionPolicy as CompactionPolicyKind;
    }
    if (c.reasoningInHistory !== undefined) {
      if (c.reasoningInHistory !== "keep" && c.reasoningInHistory !== "strip") {
        return bad("reasoningInHistory must be keep|strip");
      }
      snap.reasoningInHistory = c.reasoningInHistory;
    }
    if (c.toolSet !== undefined) {
      if (c.toolSet !== "generic" && c.toolSet !== "minimal" && c.toolSet !== "bash-only") {
        return bad("toolSet is not a known preset");
      }
      snap.toolSet = c.toolSet;
    }
    if (c.stationarity !== undefined) {
      if (c.stationarity !== "off" && (typeof c.stationarity !== "number"
        || !Number.isInteger(c.stationarity)
        || c.stationarity < STATIONARITY_MIN || c.stationarity > STATIONARITY_MAX)) {
        return bad("stationarity is not a known bound");
      }
      snap.stationarity = c.stationarity as StationarityBound;
    }
    return { cfg: snap };
  } catch {
    return bad("not readable (throwing getter or hostile object)");
  }
}

/** Apply one variable change to a clone; errors named, never coerced. */
function applyVariable(
  base: ArmRunConfig,
  variable: AblationVariable,
  value: AblationValue,
): { variant: ArmRunConfig } | { errors: string[] } {
  const variant = cloneConfig(base);
  switch (variable) {
    case "prompt": {
      if (typeof value !== "string" || !value.trim()) return { errors: ["prompt value must be a non-empty string"] };
      if (value.length > MAX_PROMPT_CHARS) return { errors: [`prompt value is ${value.length} chars (max ${MAX_PROMPT_CHARS})`] };
      if (base.armId === "minimal" && /\n\s*\n/.test(value)) {
        return { errors: ["minimal arm instruction must stay a single paragraph (one system instruction)"] };
      }
      variant.systemInstruction = value;
      return { variant };
    }
    case "tool-dialect": {
      if (!TOOL_CALL_FORMATS.includes(value as ToolCallFormat)) {
        return { errors: [`tool-dialect value must be one of ${TOOL_CALL_FORMATS.join("|")}`] };
      }
      variant.profile.toolCall.format = value as ToolCallFormat;
      return { variant };
    }
    case "edit-protocol": {
      if (!EDIT_FORMATS.includes(value as EditFormat)) {
        return { errors: [`edit-protocol value must be one of ${EDIT_FORMATS.join("|")}`] };
      }
      variant.profile.editFormat = value as EditFormat;
      return { variant };
    }
    case "reasoning-effort": {
      if (!REASONING_LEVELS.includes(value as ReasoningLevel)) {
        return { errors: [`reasoning-effort value must be one of ${REASONING_LEVELS.join("|")}`] };
      }
      variant.profile.reasoning = value as ReasoningLevel;
      return { variant };
    }
    case "truncation": {
      if (typeof value !== "number" || !Number.isInteger(value) || value < HEAD_TAIL_CHARS_MIN || value > HEAD_TAIL_CHARS_MAX) {
        return { errors: [`truncation value must be an integer head/tail char budget in ${HEAD_TAIL_CHARS_MIN}..${HEAD_TAIL_CHARS_MAX}`] };
      }
      variant.profile.toolOutput.headTailChars = value;
      return { variant };
    }
    case "review-loop": {
      if (!SELF_REVIEWS.includes(value as SelfReview)) {
        return { errors: [`review-loop value must be one of ${SELF_REVIEWS.join("|")}`] };
      }
      if (base.armId === "minimal" && value !== "none") {
        return { errors: ["minimal arm has no critique/review loop; ablate review-loop from generic or a profile"] };
      }
      variant.profile.retry.selfReview = value as SelfReview;
      return { variant };
    }
    case "retry-backoff": {
      if (typeof value !== "number" || !Number.isInteger(value) || value < RETRY_MAX_ATTEMPTS_MIN || value > RETRY_MAX_ATTEMPTS_MAX) {
        return { errors: [`retry-backoff value must be an integer max-attempts in ${RETRY_MAX_ATTEMPTS_MIN}..${RETRY_MAX_ATTEMPTS_MAX}`] };
      }
      if (base.armId === "minimal" && value !== 1) {
        return { errors: ["minimal arm is single-attempt; ablate retry-backoff from generic or a profile"] };
      }
      variant.profile.retry.maxAttempts = value;
      return { variant };
    }
    case "delegation": {
      if (typeof value !== "boolean") return { errors: ["delegation value must be boolean"] };
      if (value && (base.armId === "minimal" || base.armId === "bare")) {
        return { errors: [`${base.armId} arm forbids delegation (no task verb); ablate delegation from generic or a profile`] };
      }
      variant.tools = value
        ? [...variant.tools.filter((t) => t !== "task"), "task"]
        : variant.tools.filter((t) => t !== "task");
      return { variant };
    }
    case "compaction": {
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0.05 || value > 1) {
        return { errors: ["compaction value must be a threshold fraction in (0.05, 1]"] };
      }
      variant.profile.compaction.thresholdFrac = value;
      return { variant };
    }
    case "tool-set": {
      if (value !== "generic" && value !== "minimal" && value !== "bash-only") {
        return { errors: ["tool-set value must be one of generic|minimal|bash-only"] };
      }
      if (value === "generic" && (base.armId === "minimal" || base.armId === "bare")) {
        return { errors: [`${base.armId} arm tool set is invariant; ablate tool-set from generic or a profile`] };
      }
      variant.tools = value === "minimal" ? [...MINIMAL_ARM_TOOLS]
        : value === "bash-only" ? [...BASH_ONLY_ARM_TOOLS]
        : [...GENERIC_ARM_TOOLS];
      variant.toolSet = value;
      return { variant };
    }
    case "compaction-policy": {
      if (!COMPACTION_POLICY_KINDS.includes(value as CompactionPolicyKind)) {
        return { errors: [`compaction-policy value must be one of ${COMPACTION_POLICY_KINDS.join("|")}`] };
      }
      variant.compactionPolicy = value as CompactionPolicyKind;
      return { variant };
    }
    case "reasoning-in-history": {
      if (value !== "keep" && value !== "strip") {
        return { errors: ["reasoning-in-history value must be one of keep|strip"] };
      }
      variant.reasoningInHistory = value;
      return { variant };
    }
    case "max-steps": {
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 256) {
        return { errors: ["max-steps value must be an integer loop bound in 1..256 (uncapped is not represented)"] };
      }
      variant.maxSteps = value;
      return { variant };
    }
    case "stationarity": {
      if (value !== "off" && (typeof value !== "number" || !Number.isInteger(value)
        || value < STATIONARITY_MIN || value > STATIONARITY_MAX)) {
        return { errors: [`stationarity value must be an integer identical-step bound in ${STATIONARITY_MIN}..${STATIONARITY_MAX} or off`] };
      }
      variant.stationarity = value as StationarityBound;
      return { variant };
    }
  }
}

/**
 * Judge an externally built variant against its claimed variable:
 * every behaviour field that moved must be in the variable's
 * declared set, and at least one must move. This is the refusal
 * gate for multi-variable ablations however they were constructed.
 */
export function validateAblation(
  base: ArmRunConfig,
  variant: ArmRunConfig,
  variable: AblationVariable,
  servedModel = "ablation-plan",
): { ok: boolean; changedFields: string[]; violations: string[] } {
  const baseSnap = snapshotRunConfig(base, "base");
  const variantSnap = snapshotRunConfig(variant, "variant");
  if (!("cfg" in baseSnap) || !("cfg" in variantSnap)) {
    return {
      ok: false, changedFields: [],
      violations: [
        ...("errors" in baseSnap ? baseSnap.errors : []),
        ...("errors" in variantSnap ? variantSnap.errors : []),
      ],
    };
  }
  const baseConfig = resolvedConfigForRunConfig(baseSnap.cfg, servedModel);
  const variantConfig = resolvedConfigForRunConfig(variantSnap.cfg, servedModel);
  const changed = behaviourChanges(diffResolvedConfigs(baseConfig, variantConfig));
  const changedFields = changed.map((c) => c.field);
  if (!isAblationVariable(variable)) {
    return {
      ok: false,
      changedFields,
      violations: [`unknown ablation variable '${safeEcho(variable)}' (known: ${ABLATION_VARIABLE_IDS.join(", ")})`],
    };
  }
  const allowed = new Set<string>(ABLATION_VARIABLES[variable].fields);
  const violations = changedFields
    .filter((f) => !allowed.has(f))
    .map((f) => `${f} moved but is not part of the '${variable}' variable (multi-variable ablation refused)`);
  if (!changedFields.length) {
    violations.push(`no behaviour field moved — '${variable}' change is a no-op, not an ablation`);
  }
  return { ok: violations.length === 0, changedFields, violations };
}

export interface AblationPlan {
  ok: true;
  variable: AblationVariable;
  /** Scrubbed one-line label, safe to stamp/log. */
  label: string;
  base: ArmRunConfig;
  variant: ArmRunConfig;
  baseConfig: ResolvedConfig;
  variantConfig: ResolvedConfig;
  /** Behaviour fields that moved — all inside the variable's set. */
  changedFields: string[];
  /** Lane honesty: planning proves pinning, never quality. */
  lane: "recorded/mocked only — no provider called, no live result claimed";
}

export type AblationResult = AblationPlan | { ok: false; errors: string[] };

/**
 * Plan a one-variable ablation. Refuses (ok:false, named errors):
 * unknown variable, wrong-typed/out-of-range value, arm-invariant
 * breaks, no-op changes, and any variant whose resolved-config diff
 * moves a field outside the variable's declared set.
 */
export function planAblation(
  base: ArmRunConfig,
  variable: unknown,
  value: AblationValue,
  opts: { servedModel?: string } = {},
): AblationResult {
  if (Array.isArray(variable)) {
    // Bounded echo: a hostile list must not mint a megabyte error.
    const shown = variable.slice(0, 5).map((v) => safeEcho(v).slice(0, 40));
    const more = variable.length > shown.length ? `, … (+${variable.length - shown.length} more)` : "";
    return { ok: false, errors: [`ablation varies exactly one variable at a time (got ${variable.length}: ${shown.join(", ")}${more})`] };
  }
  if (!isAblationVariable(variable)) {
    return { ok: false, errors: [`unknown ablation variable '${safeEcho(variable)}' (known: ${ABLATION_VARIABLE_IDS.join(", ")})`] };
  }
  const baseSnap = snapshotRunConfig(base, "base");
  if (!("cfg" in baseSnap)) return { ok: false, errors: baseSnap.errors };
  base = baseSnap.cfg;
  if (typeof value === "string" && value.length > MAX_PROMPT_CHARS && variable !== "prompt") {
    return { ok: false, errors: [`${variable} value is ${value.length} chars (max ${MAX_PROMPT_CHARS})`] };
  }
  const applied = applyVariable(base, variable, value);
  if ("errors" in applied) return { ok: false, errors: applied.errors };
  const servedModel = saneServedModel(
    opts && typeof opts === "object" ? opts.servedModel : undefined);
  const verdict = validateAblation(base, applied.variant, variable, servedModel);
  if (!verdict.ok) return { ok: false, errors: verdict.violations };
  const shown = typeof value === "string" && value.length > 80 ? `${value.slice(0, 80)}…` : String(value);
  return {
    ok: true,
    variable,
    label: scrubConfigString(`${base.armId} ablation: ${variable} = ${shown}`),
    base,
    variant: applied.variant,
    baseConfig: resolvedConfigForRunConfig(base, servedModel),
    variantConfig: resolvedConfigForRunConfig(applied.variant, servedModel),
    changedFields: verdict.changedFields,
    lane: "recorded/mocked only — no provider called, no live result claimed",
  };
}

/** Plan from a change list; anything but exactly one change refuses. */
export function planAblationSet(
  base: ArmRunConfig,
  changes: Array<{ variable: unknown; value: AblationValue }>,
  opts: { servedModel?: string } = {},
): AblationResult {
  if (!Array.isArray(changes) || changes.length !== 1) {
    return {
      ok: false,
      errors: [`ablation varies exactly one variable at a time (got ${Array.isArray(changes) ? changes.length : "non-list"} changes)`],
    };
  }
  let change: { variable: unknown; value: AblationValue } | null;
  try {
    change = changes[0] as { variable: unknown; value: AblationValue } | null;
    if (!change || typeof change !== "object") {
      return { ok: false, errors: ["ablation change must be an object naming one variable and its value"] };
    }
    return planAblation(base, change.variable, change.value, opts);
  } catch {
    return { ok: false, errors: ["ablation change is not readable (throwing getter or hostile object)"] };
  }
}

/** Parse a CLI string value for a variable (typed, never coerced silently). */
export function parseAblationValue(variable: AblationVariable, raw: string): AblationValue | null {
  if (!isAblationVariable(variable)) return null;
  if (typeof raw !== "string" || raw.length > MAX_PROMPT_CHARS) return null;
  // Digit strings past safe-integer range parse to Infinity/imprecise
  // — refuse by name (null) instead of handing the planner junk.
  const int = () => {
    if (!/^\d+$/.test(raw.trim())) return null;
    const n = Number(raw.trim());
    return Number.isSafeInteger(n) ? n : null;
  };
  switch (variable) {
    case "truncation":
    case "retry-backoff":
    case "max-steps":
      return int();
    case "stationarity":
      if (raw.trim() === "off") return "off";
      return int();
    case "compaction": {
      if (!/^\d+(\.\d+)?$/.test(raw.trim())) return null;
      const n = Number(raw.trim());
      return Number.isFinite(n) ? n : null;
    }
    case "delegation":
      if (raw === "true" || raw === "on") return true;
      if (raw === "false" || raw === "off") return false;
      return null;
    default:
      return raw;
  }
}

export { isArmId, BASH_ONLY_ARM_TOOLS, MINIMAL_ARM_TOOLS };
