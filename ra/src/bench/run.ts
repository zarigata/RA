// Constant-scaffold bench runner (P4.10).
//
// Epoch-style isolation: ONE fixed scaffold — same role, same tool set,
// same loop limits, same prompt template — with ONLY the harness profile
// varying (tuned profile vs generic baseline vs alternate profile). Score
// deltas then attribute to the harness, not the scaffold (the META_LOG
// constant-scaffold thesis, applied to RA itself).
//
// Lanes:
// - recorded: deterministic stand-in that replays the task's reference
//   solution (the pilot's recorded-lane honesty contract). Tokens are
//   chars/4 over the real scaffold prompt + solution output; latency is
//   the stated 120ms + out/20 model. Proves machinery, never quality.
// - live: the real runner (runTaskAgent) with the model pinned, router
//   disabled, scaffold tool set enforced via capabilities, and the bench
//   profile forced through P4.4 wiring (harnessProfileId). Tokens/cost
//   come from the usage ledger delta.
//
// Every run: fresh fixture copy in a temp worktree → lane → verify.ts →
// one JSONL row. Verify controls run first: a task whose verifier fails
// its own controls aborts the bench (broken tasks never score).

import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { readDirNamesBounded, readDirNamesOrRefuse } from "../server/bounded-dir.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { estimateCost, loadUsage } from "../../../anubis/src/cost.ts";
import { loadRaConfig, type RaConfig } from "../../../anubis/src/config.ts";
import { loadEnv } from "../../../anubis/src/env.ts";
import { isClaudeModel } from "../../../anubis/src/model-id.ts";
import {
  contextPolicy,
  modelKind,
  modelMaxContext,
  modelMaxContextLive,
  usableContext,
  type ContextInfo,
} from "../../../anubis/src/context-limits.ts";
import { pickClientForModel, type OllamaClient, type ProviderDef } from "../../../anubis/src/ollama.ts";
import { buildToolHint, runTaskAgent } from "../agent.ts";
import { readJsonFileBounded, readTextFileBounded } from "../server/bounded-json.ts";
import { resolveCompactionPolicy, type CompactionPolicyKind } from "../compaction.ts";
import { resolveReasoningInHistory, type ReasoningInHistory } from "../reasoning-history.ts";
import { intersectToolSet, resolveToolSet, type ToolSetPreset } from "../tool-set.ts";
import { resolveStationarity, type StationarityBound } from "../stationarity.ts";
import { resolveSystemInstruction, systemInstructionFingerprint } from "../system-instruction.ts";
import {
  applyProfileOverrides,
  profileOverridesBetween,
  profileOverridesLabel,
  resolveProfileOverrides,
  type ProfileOverrides,
} from "../profile-overrides.ts";
import type { ArmRunConfig } from "../harness/ablation.ts";
import { RA_ROOT } from "../paths.ts";
import { checkpointTagFromModelId, genericProfile, isCheckpointTag, type HarnessProfile } from "../harness/matrix.ts";
import { classifyFailure, isInfraFailureClass, legUnexecutableRate, legExactUnexecutableRate, type FailureClass } from "../harness/failures.ts";
import { resolveForcedHarness } from "../harness/wiring.ts";
import {
  armProfile,
  ARM_INSTRUCTION,
  ARM_MAX_STEPS,
  GENERIC_ARM_TOOLS,
  GENERIC_SCAFFOLD_HEAD,
  MINIMAL_ARM_TOOLS,
  type ArmId,
} from "../harness/arms.ts";
import type { LegionTreeEvent, TreeEmitter } from "../legion/types.ts";
import { applyTransition, evaluateTransition, loadEvalStatusStore, saveEvalStatusStore, type EvalStatusStore, type TransitionDecision } from "./status.ts";
import { judgeRow, rowPassCounts } from "./validity.ts";
import { profileFingerprint } from "../harness/selector.ts";
import {
  buildFinalTestResult,
  buildResolvedConfig,
  buildUsageProvenance,
  medianStageTimings,
  settingsInputsFromRaConfig,
  StageTimer,
  type FinalTestResult,
  type ResolvedConfig,
  type ResolvedConfigInput,
  type StageTimings,
  type UsageProvenance,
} from "../harness/resolved-config.ts";
import { paretoReport } from "./pareto.ts";
import { gradeMergeability, summarizeMergeability, type MergeabilityGrade, type MergeabilitySummary } from "./mergeability.ts";
import {
  adapterProvenanceKey,
  adapterReadingFromSummary,
  resolveAdapterProvenance,
  type AdapterProvenanceMap,
} from "./adapter-provenance.ts";
import {
  cleanupWorktree,
  copyTree,
  treeBytes,
  defaultTasksRoot,
  loadSuite,
  materialize,
  runControls,
  runVerify,
  type BenchSuite,
  type BenchTask,
  type ControlResult,
} from "./tasks.ts";

export const SCAFFOLD_VERSION = "ra-bench-scaffold-v1";
/** Live-cell timeout floors the live lane enforces (P5.2): run deadline
 * at least 900s, chat leash 600s unless RA_CHAT_TIMEOUT_MS overrides. */
export const LIVE_RUN_TIMEOUT_FLOOR_MS = 900_000;
export const LIVE_CHAT_TIMEOUT_MS = 600_000;
export const BENCH_MAX_STEPS = ARM_MAX_STEPS;
/** The scaffold tool set: local file/shell/test verbs only — no network, no delegation.
 * Single source in harness/arms.ts (generic control + bare arm share it). */
export const BENCH_TOOLS = GENERIC_ARM_TOOLS;

export class BenchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BenchError";
  }
}

// ---------------------------------------------------------------- scaffold

export interface Scaffold {
  version: string;
  system: string;
  user: string;
  tools: readonly string[];
  maxSteps: number;
  /** The only profile-derived part: tool-hint sections + hint lines.
   * Empty for the P10.4 bare/minimal arms (single instruction, no hint). */
  profileHint: string;
  /** P10.4: measurement arm this scaffold belongs to, or "profile"
   * for a registry profile under the generic scaffold rules. */
  armId: ArmId | "profile";
  /** P11.3 residual: opt-in run policies, present ONLY when the
   * caller opted in (unset = current behaviour, version unchanged,
   * existing rows stay comparable). Validated by the same resolvers
   * runTaskAgent uses; the live lane spreads them into run options. */
  compactionPolicy?: CompactionPolicyKind;
  reasoningInHistory?: ReasoningInHistory;
  toolSet?: ToolSetPreset;
  /** P11.3 residual: opt-in system instruction (prompt ablation
   * variable). Scaffold.system already carries it as the head;
   * this field is what the live lane passes to runTaskAgent. */
  systemInstruction?: string;
  /** P11.3 residual: opt-in delegation (task verb). True only on
   * generic/profile legs, with "task" in tools (the live lane's
   * capability boundary); false = explicit-off marker, tools
   * unchanged. Present only when opted in. */
  delegation?: boolean;
  /** P11.3 residual: opt-in profile-field overrides (the seven
   * profile-mutating ablation variables). The scaffold hint is
   * built from the effective profile; the live lane spreads these
   * into runTaskAgent options, which applies them to the forced
   * registry/arm profile. Present only when opted in. */
  profileOverrides?: ProfileOverrides;
  /** P11.3 residual: opt-in stationarity bound (identical-step
   * stall guard). Present only when opted in; live lane spreads it
   * into runTaskAgent options. */
  stationarity?: StationarityBound;
}

/** The opt-in run policies a bench scaffold can carry (P11.3).
 * maxSteps is the loop bound itself: unset = BENCH_MAX_STEPS (the
 * pinned bench bound, records unchanged); set = scaffold.maxSteps
 * carries it into the live lane and the resolved-config stamp, so a
 * max-steps ablation variant runs the bound it is labelled with
 * instead of silently running the default.
 * systemInstruction is the prompt variable: unset = arm default
 * head; set = scaffold.system head AND the live lane's
 * runTaskAgent option, so a prompt variant runs the instruction
 * it is labelled with. Version suffix + resolved-config carry
 * hash+chars only; the raw text stamps in scaffoldPolicies
 * (operator-supplied measurement config in local artifacts, so
 * the run stays reproducible/resumable).
 * delegation is the task-verb variable: unset = bench tool set
 * (no task verb, records unchanged); true = "task" joins
 * scaffold.tools on generic/profile legs so the live lane's
 * capability boundary actually offers delegation under the
 * variant label; false = explicit-off marker (suffix only,
 * behaviour = plain, like an explicit-default prompt).
 * profileOverrides is the profile-field variable class
 * (tool-dialect/edit-protocol/reasoning-effort/truncation/
 * review-loop/retry-backoff/compaction-threshold): unset = the
 * registry/arm profile runs as forced; set = the live lane
 * applies them to that profile, so a variant runs the fields it
 * is labelled with instead of silently running the registry
 * profile. The bridge diffs variant.profile against its base
 * and refuses any difference outside the seven fields.
 * stationarity is the identical-step guard variable: unset = not
 * recorded (tracker default, intelligence-gated interventions);
 * set = the live lane passes it to runTaskAgent, which enforces
 * the bound (local watchdog when intelligence is unconfigured). */
export interface ScaffoldPolicies {
  compactionPolicy?: CompactionPolicyKind;
  reasoningInHistory?: ReasoningInHistory;
  toolSet?: ToolSetPreset;
  maxSteps?: number;
  systemInstruction?: string;
  delegation?: boolean;
  profileOverrides?: ProfileOverrides;
  stationarity?: StationarityBound;
}

const SCAFFOLD_POLICY_KEYS = ["compactionPolicy", "reasoningInHistory", "toolSet", "maxSteps", "systemInstruction", "delegation", "profileOverrides", "stationarity"] as const;
const SCAFFOLD_POLICY_KEYS_TEXT = "compactionPolicy | reasoningInHistory | toolSet | maxSteps | systemInstruction | delegation | profileOverrides | stationarity";

/**
 * Validate opt-in scaffold policies by name. Unset/empty resolves to
 * {} (not opted in); a present-but-unknown value, a non-object, or
 * an unknown key is REFUSED (throws, naming it) — never coerced,
 * which would mislabel the run record. Pure: no model call.
 */
export function resolveScaffoldPolicies(input: unknown): ScaffoldPolicies {
  if (input === undefined) return {};
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error(
      `Invalid scaffoldPolicies: ${JSON.stringify(String(input)).slice(0, 80)} (expected an object with ${SCAFFOLD_POLICY_KEYS_TEXT})`,
    );
  }
  const out: ScaffoldPolicies = {};
  for (const key of Object.keys(input)) {
    if (!(SCAFFOLD_POLICY_KEYS as readonly string[]).includes(key)) {
      throw new Error(
        `Invalid scaffoldPolicies key: ${JSON.stringify(key).slice(0, 80)} (expected ${SCAFFOLD_POLICY_KEYS_TEXT})`,
      );
    }
  }
  const raw = input as Record<string, unknown>;
  // compactionPolicy's resolver defaults unset to auto-threshold;
  // only a present value opts in, so unset stays absent here.
  if (raw.compactionPolicy !== undefined) out.compactionPolicy = resolveCompactionPolicy(raw.compactionPolicy);
  const reasoning = resolveReasoningInHistory(raw.reasoningInHistory);
  if (reasoning !== undefined) out.reasoningInHistory = reasoning;
  const toolSet = resolveToolSet(raw.toolSet);
  if (toolSet !== undefined) out.toolSet = toolSet;
  if (raw.maxSteps !== undefined) {
    // Same bound the ablation planner accepts (1..256; uncapped is
    // not represented). A coerced/clamped bound would mislabel the
    // run record, so hostile values refuse by name.
    if (typeof raw.maxSteps !== "number" || !Number.isInteger(raw.maxSteps) || raw.maxSteps < 1 || raw.maxSteps > 256) {
      throw new Error(
        `Invalid maxSteps: ${JSON.stringify(String(raw.maxSteps)).slice(0, 80)} (expected an integer loop bound in 1..256)`,
      );
    }
    out.maxSteps = raw.maxSteps;
  }
  const systemInstruction = resolveSystemInstruction(raw.systemInstruction);
  if (systemInstruction !== undefined) out.systemInstruction = systemInstruction;
  if (raw.delegation !== undefined) {
    // Boolean only — a coerced truthy would offer (or withhold)
    // the task verb under a label that never asked for it.
    if (typeof raw.delegation !== "boolean") {
      throw new Error(
        `Invalid delegation: ${JSON.stringify(String(raw.delegation)).slice(0, 80)} (expected a boolean)`,
      );
    }
    out.delegation = raw.delegation;
  }
  // Every toolSet preset excludes the task verb, and the agent
  // intersects the preset into the whitelist — delegation=true
  // beside a preset would silently lose the verb it is labelled
  // with. delegation=false strips nothing, so it may combine.
  const profileOverrides = resolveProfileOverrides(raw.profileOverrides);
  if (profileOverrides !== undefined) out.profileOverrides = profileOverrides;
  const stationarity = resolveStationarity(raw.stationarity);
  if (stationarity !== undefined) out.stationarity = stationarity;
  if (out.delegation === true && out.toolSet !== undefined) {
    throw new Error(
      `Invalid scaffoldPolicies: delegation=true cannot combine with toolSet=${out.toolSet} (the preset intersection strips the task verb)`,
    );
  }
  return out;
}

/** Deterministic version suffix for opted-in policies ("" when none),
 * so a policy row can never be mistaken for a plain scaffold row. */
export function scaffoldPolicySuffix(policies: ScaffoldPolicies): string {
  const parts: string[] = [];
  if (policies.compactionPolicy !== undefined) parts.push(`compaction=${policies.compactionPolicy}`);
  if (policies.reasoningInHistory !== undefined) parts.push(`reasoning=${policies.reasoningInHistory}`);
  if (policies.toolSet !== undefined) parts.push(`toolset=${policies.toolSet}`);
  if (policies.maxSteps !== undefined) parts.push(`maxsteps=${policies.maxSteps}`);
  // Prompt opt-in: hash only — raw text never rides the version.
  if (policies.systemInstruction !== undefined) parts.push(`prompt=${systemInstructionFingerprint(policies.systemInstruction).sha256}`);
  if (policies.delegation !== undefined) parts.push(`delegation=${policies.delegation ? "on" : "off"}`);
  if (policies.profileOverrides !== undefined) parts.push(`profile=${profileOverridesLabel(policies.profileOverrides)}`);
  if (policies.stationarity !== undefined) parts.push(`stationarity=${policies.stationarity}`);
  return parts.length ? `+${parts.join("+")}` : "";
}

/**
 * Run options for a scaffold's opted-in policies — exactly the
 * fields set, nothing when unset. Re-validates, so a hand-built
 * scaffold carrying a hostile value is refused by name before any
 * model call, never coerced.
 */
export function scaffoldPolicyRunOptions(scaffold: Scaffold): ScaffoldPolicies {
  // The bound lives on scaffold.maxSteps (single source the live
  // lane passes to runTaskAgent). Validate it even at the default,
  // so a hand-built scaffold with a hostile bound (0/NaN/huge) is
  // refused by name in both lanes before any model call; surface it
  // as a policy only when it differs from the pinned bench bound
  // (explicit default = same behaviour as unset).
  resolveScaffoldPolicies({ maxSteps: scaffold.maxSteps });
  const options = resolveScaffoldPolicies({
    ...(scaffold.compactionPolicy !== undefined ? { compactionPolicy: scaffold.compactionPolicy } : {}),
    ...(scaffold.reasoningInHistory !== undefined ? { reasoningInHistory: scaffold.reasoningInHistory } : {}),
    ...(scaffold.toolSet !== undefined ? { toolSet: scaffold.toolSet } : {}),
    ...(scaffold.maxSteps !== BENCH_MAX_STEPS ? { maxSteps: scaffold.maxSteps } : {}),
    // Prompt always carries when set (unlike the maxSteps default
    // drop): the scaffold does not know which arm default it was
    // built against, and dropping an explicit-default instruction
    // would lose the opt-in marker in lane options; behaviour is
    // identical either way, the marker is the honest record.
    ...(scaffold.systemInstruction !== undefined ? { systemInstruction: scaffold.systemInstruction } : {}),
    // Delegation likewise always carries when set: false is the
    // explicit-off marker, true is what the tools check below
    // holds the scaffold to.
    ...(scaffold.delegation !== undefined ? { delegation: scaffold.delegation } : {}),
    // Profile overrides always carry when set (explicit-default
    // values included): the scaffold does not know its leg's
    // registry values, and dropping them would lose the opt-in
    // marker in lane options; behaviour is identical either way.
    ...(scaffold.profileOverrides !== undefined ? { profileOverrides: scaffold.profileOverrides } : {}),
    ...(scaffold.stationarity !== undefined ? { stationarity: scaffold.stationarity } : {}),
  });
  // Delegation consistency, both lanes, before any model call or
  // replay: the label and the capability boundary must agree. A
  // hand-built scaffold claiming delegation without the task verb
  // would run plain under a delegation label; one carrying the
  // verb unmarked would delegate under a plain label. No existing
  // path builds either (buildScaffold is the only constructor).
  if (!Array.isArray(scaffold.tools) || scaffold.tools.length > 64
    || scaffold.tools.some((t) => typeof t !== "string" || t.length > 64)) {
    throw new Error("Invalid scaffold tools: expected an array of at most 64 short verb strings");
  }
  const hasTask = scaffold.tools.includes("task");
  if (options.delegation === true && !hasTask) {
    throw new Error("Invalid scaffold: delegation=true but tools lacks \"task\" (the variant would run without the task verb it is labelled with)");
  }
  if (hasTask && options.delegation !== true) {
    throw new Error("Invalid scaffold: tools includes \"task\" but delegation is not true (unmarked delegation row)");
  }
  return options;
}

/**
 * P11.3 residual: the policies an ablation run config carries, as
 * scaffold policies — a one-variable variant yields exactly its one
 * policy. Record-only bridge: planning stays pure, no live ablation
 * runner (director budget gates any live run).
 */
export function scaffoldPoliciesFromArmRunConfig(
  cfg: Pick<ArmRunConfig, "armId" | "profile" | "compactionPolicy" | "reasoningInHistory" | "toolSet" | "maxSteps" | "systemInstruction" | "tools" | "stationarity">,
): ScaffoldPolicies {
  // ArmRunConfig always carries an instruction; only one that
  // differs from the arm default is an opt-in (base arm = default
  // head = no policy). A profile config's custom head therefore
  // carries — dropping it would run the generic head under the
  // profile label. Hostile hand-built text refuses in the
  // resolver below even when it equals no default.
  // Validate even a would-be-default value: a hand-built hostile
  // instruction (empty/huge/wrong type) refuses at the bridge.
  resolveSystemInstruction(cfg.systemInstruction);
  if (cfg.systemInstruction === undefined) throw new Error("Invalid systemInstruction: undefined (expected a non-empty string)");
  // Delegation rides cfg.tools: the planner's delegation variable
  // adds/removes the task verb there, and only there. Task present
  // = delegation opt-in; absent = no policy (a delegation=false
  // variant on a task-carrying base is planner no-op territory —
  // the bridge sees only final tools, so it cannot and does not
  // invent an explicit-off marker). Hostile hand-built tools
  // refuse by name without echoing raw content.
  if (!Array.isArray(cfg.tools) || cfg.tools.length > 64
    || cfg.tools.some((t) => typeof t !== "string" || t.length > 64)) {
    throw new Error("Invalid tools: expected an array of at most 64 short verb strings");
  }
  const delegation = cfg.tools.includes("task");
  if (delegation && (cfg.armId === "bare" || cfg.armId === "minimal")) {
    throw new Error(`Invalid tools: ${cfg.armId} arm forbids delegation (task verb present); ablate delegation from generic or a profile`);
  }
  const defaultInstruction = cfg.armId === "bare" || cfg.armId === "minimal" ? ARM_INSTRUCTION : GENERIC_SCAFFOLD_HEAD;
  // Profile-field variables ride cfg.profile: the planner clones
  // the base profile and moves one field, so the bridge diffs the
  // variant against its registry/arm base. Base = variant = no
  // policy; a difference inside the seven fields = exactly those
  // overrides; a difference outside them (or an unknown profile
  // id / arm-profile mismatch, where no base can be proven)
  // refuses by name — dropping it would run the registry profile
  // under the variant label. Minimal-arm invariants mirror the
  // planner: no review loop, single attempt.
  if (!cfg.profile || typeof cfg.profile !== "object" || typeof cfg.profile.id !== "string") {
    throw new Error("Invalid profile: expected a harness profile object with an id");
  }
  if ((cfg.armId === "generic" || cfg.armId === "bare" || cfg.armId === "minimal") && cfg.profile.id !== cfg.armId) {
    throw new Error(`Invalid profile: ${cfg.armId} arm config carries profile '${cfg.profile.id.slice(0, 80)}' (arm/profile mismatch)`);
  }
  let baseProfile: HarnessProfile;
  try {
    baseProfile = cfg.armId === "generic" ? genericProfile()
      : cfg.armId === "bare" || cfg.armId === "minimal" ? armProfile(cfg.armId)
      : resolveForcedHarness(cfg.profile.id).profile;
  } catch {
    throw new Error(`Invalid profile: '${cfg.profile.id.slice(0, 80)}' is not a registry/arm profile, so no base can be proven for the profile-field diff`);
  }
  const profileOverrides = profileOverridesBetween(baseProfile, cfg.profile);
  if (cfg.armId === "minimal" && profileOverrides) {
    if (profileOverrides.selfReview !== undefined && profileOverrides.selfReview !== "none") {
      throw new Error("Invalid profileOverrides: minimal arm has no critique/review loop; ablate review-loop from generic or a profile");
    }
    if (profileOverrides.retryMaxAttempts !== undefined && profileOverrides.retryMaxAttempts !== 1) {
      throw new Error("Invalid profileOverrides: minimal arm is single-attempt; ablate retry-backoff from generic or a profile");
    }
  }
  return resolveScaffoldPolicies({
    ...(cfg.compactionPolicy !== undefined ? { compactionPolicy: cfg.compactionPolicy } : {}),
    ...(cfg.reasoningInHistory !== undefined ? { reasoningInHistory: cfg.reasoningInHistory } : {}),
    ...(cfg.toolSet !== undefined ? { toolSet: cfg.toolSet } : {}),
    // ArmRunConfig always carries a bound; only a non-default bound
    // is an opt-in (base arm = pinned bench bound = no policy).
    ...(cfg.maxSteps !== BENCH_MAX_STEPS ? { maxSteps: cfg.maxSteps } : {}),
    ...(cfg.systemInstruction !== defaultInstruction ? { systemInstruction: cfg.systemInstruction } : {}),
    ...(delegation ? { delegation: true } : {}),
    ...(profileOverrides !== undefined ? { profileOverrides } : {}),
    ...(cfg.stationarity !== undefined ? { stationarity: cfg.stationarity } : {}),
  });
}

const SCAFFOLD_HEAD = GENERIC_SCAFFOLD_HEAD;

/**
 * Build the scaffold prompt for a task under a profile. For registry
 * profiles and the generic control: head, tool set, loop limits, and
 * user template are IDENTICAL; only the tool-hint block (edit-format
 * section + profile hint lines, exactly what the live runner
 * injects) varies. Tests pin this constancy.
 *
 * P10.4 arms: bare = same tools/budget as generic but ONE system
 * instruction and no tool-hint block (isolates generic overhead);
 * minimal = one instruction + read/search/edit/execute/test tools
 * only. User template and step bound stay identical across arms so
 * neither confounds the comparison. Arm scaffold versions carry the
 * arm suffix so a row can never be mistaken for a generic-scaffold
 * row.
 */
export function buildScaffold(task: BenchTask, profile: HarnessProfile, policies?: ScaffoldPolicies): Scaffold {
  // P11.3 residual: opt-in policies validated by name up front —
  // hostile values throw here, before any lane or model call. Unset
  // leaves version/prompt/tools byte-identical to before.
  const resolved = resolveScaffoldPolicies(policies);
  const suffix = scaffoldPolicySuffix(resolved);
  const { maxSteps: policyMaxSteps, ...carriedPolicies } = resolved;
  const maxSteps = policyMaxSteps ?? BENCH_MAX_STEPS;
  const user = [
    `Task ${task.meta.id} (${task.meta.suite}, ${task.meta.difficulty}):`,
    "",
    task.instruction.trim(),
    "",
    `Files you are expected to produce or change: ${task.meta.expectedFiles.join(", ")}.`,
  ].join("\n");
  if (profile.id === "bare" || profile.id === "minimal") {
    // Arm invariant: the planner forbids delegation on bare/minimal;
    // a hand-built policy must not sneak the task verb in either.
    // delegation=false is a harmless explicit-off marker — allowed
    // with its suffix, tools byte-identical.
    if (resolved.delegation === true) {
      throw new Error(`Invalid delegation: ${profile.id} arm forbids delegation (no task verb); ablate delegation from generic or a profile`);
    }
    // Minimal-arm invariants mirror the planner (no review loop,
    // single attempt); a hand-built policy must not sneak either in.
    if (profile.id === "minimal" && resolved.profileOverrides) {
      if (resolved.profileOverrides.selfReview !== undefined && resolved.profileOverrides.selfReview !== "none") {
        throw new Error("Invalid profileOverrides: minimal arm has no critique/review loop; ablate review-loop from generic or a profile");
      }
      if (resolved.profileOverrides.retryMaxAttempts !== undefined && resolved.profileOverrides.retryMaxAttempts !== 1) {
        throw new Error("Invalid profileOverrides: minimal arm is single-attempt; ablate retry-backoff from generic or a profile");
      }
    }
    return {
      version: `${SCAFFOLD_VERSION}+${profile.id}${suffix}`,
      // Prompt opt-in replaces the whole single instruction.
      system: resolved.systemInstruction ?? ARM_INSTRUCTION,
      user,
      tools: profile.id === "minimal" ? MINIMAL_ARM_TOOLS : BENCH_TOOLS,
      maxSteps,
      profileHint: "",
      armId: profile.id,
      ...carriedPolicies,
    };
  }
  // Delegation opt-in: task verb joins the capability boundary and
  // the hint is built from the same verb list, so the TASK section
  // buildToolHint advertises matches what the lane offers. Unset /
  // false = BENCH_TOOLS and hint byte-identical.
  const tools = resolved.delegation === true ? [...BENCH_TOOLS, "task"] : BENCH_TOOLS;
  // Profile-field opt-in: the hint's dialect/edit sections are
  // built from the effective profile, so the scaffold prompt the
  // recorded lane measures (and the stamp) matches what the live
  // lane's agent will advertise. Unset = registry profile, hint
  // byte-identical.
  const effectiveProfile = applyProfileOverrides(profile, resolved.profileOverrides);
  const profileHint = buildToolHint([...tools], [], effectiveProfile);
  return {
    version: `${SCAFFOLD_VERSION}${suffix}`,
    // Prompt opt-in replaces the head; tool hint stays pinned
    // (delegation aside, it advertises exactly the offered verbs).
    system: (resolved.systemInstruction ?? SCAFFOLD_HEAD) + profileHint,
    user,
    tools,
    maxSteps,
    profileHint,
    armId: profile.id === "generic" ? "generic" : "profile",
    ...carriedPolicies,
  };
}

// ------------------------------------------------------------------- lanes

export interface LaneInput {
  task: BenchTask;
  worktree: string;
  scaffold: Scaffold;
  profile: HarnessProfile;
  model: string;
  /** P10.4: cancel propagation — lanes must honour abort. */
  signal?: AbortSignal;
}

export interface LaneResult {
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  wallMs: number;
  /** True when tokens are chars/4 estimates (recorded lane), false for ledger-measured. */
  tokensEstimated: boolean;
  /** P6.4 (2026-12-09): attempted tool calls in this cell (live lane).
   * Absent = unmeasured (recorded lane replays solutions, no model
   * replies pass through repair). */
  toolCallAttempts?: number;
  /** Attempted calls repair could not make executable. */
  toolCallFailures?: number;
  /** P10.3: measured stage timings from the lane (generation/ttft/
   * tool/retry/verification). Absent stage = not measured in this
   * lane (recorded lane has no generation — no model ran). Queue +
   * bench verification stages are added by the runner. */
  stageTimings?: StageTimings;
  /** P10.3: where the token numbers came from. */
  usageProvenance?: UsageProvenance;
}

export type BenchLane = (input: LaneInput) => Promise<LaneResult>;

/**
 * Recorded lane: replays the reference solution into the worktree (real
 * file work from the template, like the Legion pilot's recorded lanes).
 * `skipTasks` exists for tests that need a failing cell.
 */
export function recordedLane(opts: { skipTasks?: string[] } = {}): BenchLane {
  return async ({ task, worktree, scaffold, model, signal }) => {
    // P11.3 residual: a hostile policy on a hand-built scaffold is
    // refused by name before replay (recorded lane runs no model,
    // so policies stamp but do not alter the replay).
    scaffoldPolicyRunOptions(scaffold);
    // P10.4: cancel propagates into the lane — an aborted cell never
    // replays, never scores.
    if (signal?.aborted) throw new Error("bench cell cancelled before recorded replay");
    const t0 = Date.now();
    const promptChars = scaffold.system.length + scaffold.user.length;
    let outChars = 0;
    // P10.3: the tool stage is the real replay file work. The stated
    // latency sleep below is a simulation model, never stamped as a
    // measured stage; generation/ttft stay absent (no model ran).
    const timer = new StageTimer();
    if (!opts.skipTasks?.includes(task.meta.id)) {
      const done = timer.start("tool");
      // Replace worktree contents with the reference solved state.
      // Batched bounded clear: never materialise a huge worktree.
      for (;;) {
        const batch = readDirNamesBounded(worktree, BENCH_RUNS_DIR_SCAN_MAX);
        for (const e of batch.names) rmSync(join(worktree, e), { recursive: true, force: true });
        if (!batch.truncated) break;
      }
      copyTree(join(task.dir, "solution"), worktree);
      outChars = treeBytes(join(task.dir, "solution"));
      done();
    }
    const tokensIn = Math.ceil(promptChars / 4);
    const tokensOut = Math.ceil(outChars / 4);
    await new Promise((r) => setTimeout(r, 120 + Math.ceil(tokensOut / 20)));
    return {
      tokensIn,
      tokensOut,
      costUsd: estimateCost(model, tokensIn, tokensOut),
      wallMs: Date.now() - t0,
      tokensEstimated: true,
      ...(timer.measured ? { stageTimings: timer.snapshot() } : {}),
      usageProvenance: buildUsageProvenance({ source: "recorded-estimate", tokensIn, tokensOut }),
    };
  };
}

/** Live lane: the real runner, model pinned, scaffold enforced, profile forced. */
export function liveLane(config: RaConfig, env: Record<string, string>): BenchLane {
  return async ({ task, worktree, scaffold, profile, model, signal }) => {
    // P11.3 residual: opted-in policies, re-validated by name before
    // any model call; unset spreads nothing (options unchanged).
    const policyOptions = scaffoldPolicyRunOptions(scaffold);
    const t0 = Date.now();
    const cfg: RaConfig = {
      ...config,
      // P6.1: every model slot points at the cell's served id —
      // small-model helpers (compaction summaries) must ride the
      // same gateway model, never probe Ollama mid-cell.
      model,
      small_model: model,
      agent: { ...config.agent, ptah: { model } },
      capability_router: { ...config.capability_router, enabled: false },
      // P5.2 live iteration (2026-12-06): the 420s whole-run deadline
      // sat BELOW the 600s chat leash — slow leverage cells died
      // mid-chat (10/24 opus tb rows). Live cells get a 900s run
      // deadline floor; recorded lanes keep task conditions.
      agent_limits: {
        ...config.agent_limits,
        timeout_ms: Math.max(config.agent_limits?.timeout_ms ?? 0, LIVE_RUN_TIMEOUT_FLOOR_MS),
      },
    } as RaConfig;
    (cfg as RaConfig & { tier_models?: Record<string, string> }).tier_models = { meta: model, light: model, heavy: model, code: model };
    const before = loadUsage();
    // P6.4: repair counters ride the cell like usage does — the error
    // path below must carry them too (a dead cell still attempted calls).
    const repairTotals = { attempts: 0, failures: 0 };
    // P10.3: caller-owned stage timer, readable on the error path too.
    const stageTimer = new StageTimer();
    const usageDelta = (): LaneResult => {
      const after = loadUsage();
      let tokensIn = 0;
      let tokensOut = 0;
      let costUsd = 0;
      for (const [m, u] of Object.entries(after)) {
        const prev = before[m];
        const inD = u.inputTokens - (prev?.inputTokens ?? 0);
        const outD = u.outputTokens - (prev?.outputTokens ?? 0);
        if (inD > 0 || outD > 0) {
          tokensIn += inD;
          tokensOut += outD;
          costUsd += estimateCost(m, inD, outD);
        }
      }
      return {
        tokensIn, tokensOut, costUsd, wallMs: Date.now() - t0, tokensEstimated: false,
        toolCallAttempts: repairTotals.attempts, toolCallFailures: repairTotals.failures,
        ...(stageTimer.measured ? { stageTimings: stageTimer.snapshot() } : {}),
        // Ledger delta: provider-reported usage where the provider
        // sent it, chars/4 where it did not — labelled mixed, never
        // upgraded to pure provider provenance.
        usageProvenance: buildUsageProvenance({ source: "mixed-ledger", tokensIn, tokensOut }),
      };
    };
    try {
      await runTaskAgent(
      "ptah",
      scaffold.user,
      cfg,
      {
        cwd: worktree,
        // P10.4: the scaffold's tool allowlist is enforced, not just
        // advertised — the minimal arm's five tools are a capability
        // boundary (assertTool), and cancel propagates via ctx.signal
        // into the run scope. Permissions stay the bench's: worktree
        // cwd, bash fallback allow inside the fixture only.
        capabilities: { tools: new Set(scaffold.tools), readOnly: false, bashLayers: [{ rules: [], fallback: "allow" as const }] },
        ...(signal ? { signal } : {}),
      } as Parameters<typeof runTaskAgent>[3],
      // Slow/cold gateway-local models: 10-minute chat leash unless
      // the captain set one. 429s retry via typed-error backoff.
      { RA_CHAT_TIMEOUT_MS: String(LIVE_CHAT_TIMEOUT_MS), ...env },
      { maxSteps: scaffold.maxSteps, harnessProfileId: profile.id, pinModel: true, repairTotals, stageTimings: stageTimer, ...policyOptions },
      );
    } catch (e) {
      // P5.2: a failed cell still consumed tokens and wall-clock —
      // carry the partial usage on the error so the row records what
      // the cell actually cost (failed rows used to record 0/0,
      // understating every median and hiding provider deaths).
      const err = e instanceof Error ? e : new Error(String(e));
      (err as Error & { laneResult?: LaneResult }).laneResult = usageDelta();
      throw err;
    }
    return usageDelta();
  };
}

/**
 * P11.4 residual: settings-record inputs the bench caller genuinely
 * knows, for the resolved-config stamp. The run-level budget gate is
 * enforced by the runner on every lane, so budgetUsd stamps as the
 * cost cap in force (run-level, not per-cell). The scaffold tool set
 * has no web/mcp verbs on any leg. Permissions, timeouts and the
 * compaction summary model stamp ONLY for the default live lane
 * (liveConfig/liveEnv supplied): a recorded replay or a custom lane
 * does not run under them, so they stay not-recorded there. Output
 * Output cap (P11.4 residual closed): on the default live lane a
 * claude/* model rides the native Anthropic wire, which always
 * sends max_tokens (client default / thinking companion) — the wire
 * kind stamps so the record derives that sent cap instead of falsely
 * claiming not-sent. Recorded/custom lanes run nothing here, and a
 * gateway-served Claude weights id sends no cap: both stay unstamped.
 */
export function benchSettingsInputs(
  opts: Pick<BenchRunOptions, "budgetUsd" | "model">,
  live?: { config: RaConfig; env: Record<string, string>; givenWindow?: BenchGivenWindow },
): Pick<ResolvedConfigInput, "permissions" | "costCapUsd" | "tokenCapTokens" | "chatTimeoutMs" | "runTimeoutMs" | "compactionSummaryModel" | "disabledFeatures" | "outputWireKind" | "providerThinkingBudgetTokens" | "givenContextTokens" | "usableWindowTokens"> {
  const out: ReturnType<typeof benchSettingsInputs> = {
    disabledFeatures: ["mcp", "web-fetch", "web-search"],
  };
  if (live) {
    const fromConfig = settingsInputsFromRaConfig(live.config, live.env, opts.model);
    out.permissions = fromConfig.permissions;
    if (fromConfig.costCapUsd !== undefined) out.costCapUsd = fromConfig.costCapUsd;
    // Session token cap (intelligence.budgets.session_tokens) is
    // armed on the gateway for the live lane's runs; recorded/custom
    // lanes run nothing under it, so it stamps live-only like the
    // permissions above.
    if (fromConfig.tokenCapTokens !== undefined) out.tokenCapTokens = fromConfig.tokenCapTokens;
    if (fromConfig.providerThinkingBudgetTokens !== undefined) out.providerThinkingBudgetTokens = fromConfig.providerThinkingBudgetTokens;
    // Live lane floors (single source with liveLane above): run
    // deadline is max(config, floor); chat leash is the env override
    // when it parses positive, else the lane default — a garbage env
    // value means no chat timeout is sent, so none stamps.
    out.runTimeoutMs = Math.max(live.config.agent_limits?.timeout_ms ?? 0, LIVE_RUN_TIMEOUT_FLOOR_MS);
    const chatRaw = live.env.RA_CHAT_TIMEOUT_MS;
    if (chatRaw === undefined) out.chatTimeoutMs = LIVE_CHAT_TIMEOUT_MS;
    else if (Number(chatRaw) > 0) out.chatTimeoutMs = Number(chatRaw);
    // Live lane pins every model slot, compaction summaries included,
    // to the cell's served model.
    out.compactionSummaryModel = opts.model;
    if (isClaudeModel(opts.model)) out.outputWireKind = "anthropic";
    // Given window (P11.4 residual): only a probed/config window the
    // caller actually measured stamps as given — table/default
    // windows stay profile-assumed (probeBenchGivenWindow enforces).
    if (live.givenWindow) {
      out.givenContextTokens = live.givenWindow.givenContextTokens;
      out.usableWindowTokens = live.givenWindow.usableWindowTokens;
    }
  }
  // The bench budget gate outranks the config session cap as the cap
  // this run actually stops at.
  if (opts.budgetUsd !== undefined) out.costCapUsd = opts.budgetUsd;
  return out;
}

/** A context window the bench caller genuinely measured for the
 * pinned model: `givenContextTokens` is the model's real max,
 * `usableWindowTokens` the server-capped window the agent ledger
 * plans against. Only config-pinned or host-probed windows qualify. */
export interface BenchGivenWindow {
  givenContextTokens: number;
  usableWindowTokens: number;
  source: "config" | "probe";
}

export interface BenchWindowProbeDeps {
  pickClient?: (
    model: string,
    env: Record<string, string>,
    providers?: Record<string, ProviderDef>,
  ) => Promise<{ client: OllamaClient; model: string }>;
  probeMax?: (client: OllamaClient, model: string, config: RaConfig) => Promise<ContextInfo>;
}

/**
 * P11.4 residual: probe the given window for the default live lane,
 * once, before the meta stamp — the same client pick + live probe
 * the agent loop runs at bind (pickClientForModel +
 * modelMaxContextLive + usableContext), so the settings record can
 * stamp windowSource "given" only when a real window was measured.
 * A config-pinned window needs no client at all. Table/default
 * windows are assumptions and stamp nothing (profile-assumed stays
 * honest). Any failure (endpoint down, OFFLINE policy denial, no
 * key) stamps nothing and never blocks the bench: the cells fail
 * on their own if the endpoint is truly dead, and a stamp probe
 * must not become a new gate. Recorded/custom lanes never call
 * this — no model runs there.
 */
export async function probeBenchGivenWindow(
  model: string,
  config: RaConfig,
  env: Record<string, string>,
  deps: BenchWindowProbeDeps = {},
): Promise<BenchGivenWindow | undefined> {
  try {
    const pinned = modelMaxContext(model, config);
    if (pinned.source === "config") {
      // No client kind known without picking one; modelKind is the
      // same router the ledger cap uses, so the usable stamp matches.
      const usable = usableContext(pinned, model, modelKind(model, config), contextPolicy(config));
      return { givenContextTokens: pinned.windowTokens, usableWindowTokens: usable.windowTokens, source: "config" };
    }
    const pick = deps.pickClient ?? pickClientForModel;
    const { client, model: served } = await pick(
      model,
      env,
      config.provider as Record<string, ProviderDef> | undefined,
    );
    const probe = deps.probeMax ?? modelMaxContextLive;
    const max = await probe(client, served, config);
    if (max.source !== "probe" && max.source !== "config") return undefined;
    if (!Number.isFinite(max.windowTokens) || max.windowTokens <= 0) return undefined;
    const usable = usableContext(max, served, client.kind, contextPolicy(config));
    return {
      givenContextTokens: Math.floor(max.windowTokens),
      usableWindowTokens: usable.windowTokens,
      source: max.source,
    };
  } catch {
    return undefined;
  }
}

// ----------------------------------------------------------------- scoring

export interface BenchRow {
  ts: string;
  runId: string;
  suite: BenchSuite;
  taskId: string;
  model: string;
  profileId: string;
  scaffoldVersion: string;
  live: boolean;
  runIndex: number;
  pass: boolean;
  tokensIn: number;
  tokensOut: number;
  tokensEstimated: boolean;
  wallMs: number;
  costUsd: number;
  verifyError?: string;
  /** P5.2: failure class for failed rows (harness/failures.ts). Absent on passes. */
  failureClass?: FailureClass;
  /** Failed verifier check names (failed rows only) — classification evidence. */
  failedChecks?: string[];
  /** P6.4 (2026-12-09): attempted tool calls in this cell (live lane).
   * Absent on recorded/legacy rows = unmeasured, never 0. */
  toolCallAttempts?: number;
  /** Attempted calls repair could not make executable. */
  toolCallFailures?: number;
  /** P10.2: independent verifier verdict for this cell. Only "pass"
   * can pass a row; absent = legacy row before the stamp existed. */
  verifierStatus?: "pass" | "fail" | "unavailable" | "not-run" | "missing";
  /** P10.2: task timeout (ms) the cell ran under — omitted/invalid
   * deadlines are invalid rows, never silently unbounded. */
  timeoutMs?: number;
  /** P10.2: token usage impossible (validity.ts) — outcome retained,
   * usage unknown, excluded from medians. */
  usageUnknown?: boolean;
  /** P10.3: measured stage timings for this cell (queue = wait from
   * run start to cell start in the sequential cell queue;
   * verification = independent verifier wall time). Only measured
   * stages appear. */
  stageTimings?: StageTimings;
  /** P10.3: raw usage provenance for this cell's token numbers. */
  usageProvenance?: UsageProvenance;
  /** P10.3: final independent test result (verifier checks). */
  finalTest?: FinalTestResult;
  /** P11.3 residual: opt-in scaffold policies this cell ran under.
   * Absent = not opted in (legacy/plain rows unchanged). */
  scaffoldPolicies?: ScaffoldPolicies;
  /** Mergeability grade vs the fixture (scope discipline, no test
   * weakening, style) — beside pass, never folded into it. Absent on
   * legacy rows = ungraded, never mergeable-by-default. */
  mergeability?: MergeabilityGrade;
}

export interface ProfileScore {
  profileId: string;
  tasks: number;
  runsPerTask: number;
  /** Unbiased pass@1: mean over tasks of c/n. */
  passAt1: number;
  /** Unbiased pass@k with k = runsPerTask: mean over tasks of 1 − C(n−c,k)/C(n,k). */
  passAtK: number;
  /** P5.2: rows the provider/gateway killed (failureClass provider-error).
   * Infra, not capability — reported beside pass@1, never hidden in it. */
  providerErrors: number;
  /** Rows the verifier could not judge (failureClass check-unavailable).
   * Infra like providerErrors, different owner — reported separately. */
  checkUnavailable: number;
  /** pass@1 with infra rows (provider-error + check-unavailable)
   * excluded (tasks left with no clean rows drop out). Null when
   * every row died before judgement. */
  cleanPassAt1: number | null;
  /** P8 W1 (W3 queued): row-level unexecutable-rate proxy —
   * tool-call-malformed rows / clean rows (harness/failures.ts
   * legUnexecutableRate). Labelled proxy wherever reported. */
  unexecutable: { total: number; failed: number; rate: number | null };
  /** P6.4 (2026-12-09): call-level exact unexecutable rate over rows
   * carrying repair counters (harness/failures.ts
   * legExactUnexecutableRate). rate null = unmeasured leg. */
  unexecutableExact: { total: number; failed: number; rate: number | null };
  medianTokens: number;
  medianWallMs: number;
  /** P10.2: tasks with judgeable (non-infra) rows — clean denominator. */
  cleanTasks: number;
  /** P10.2: rows failing judgeRow (fake pass, missing verifier, …). */
  invalidRows: number;
  /** P10.2: rows whose token usage is impossible/unknown. */
  unknownUsageRows: number;
  totalCostUsd: number;
  perTask: Record<string, { n: number; c: number }>;
  /** Mergeability beside pass@1: rate over verifier-passing graded
   * rows (null = none), violations named by kind. */
  mergeability: MergeabilitySummary;
}

function comb(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

/** Unbiased pass@k estimator for one task (n runs, c passes). */
export function passAtKForTask(n: number, c: number, k: number): number {
  if (n === 0) return 0;
  if (n - c < k) return 1;
  return 1 - comb(n - c, k) / comb(n, k);
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export function scoreRows(rows: BenchRow[]): ProfileScore[] {
  const byProfile = new Map<string, BenchRow[]>();
  for (const r of rows) {
    const list = byProfile.get(r.profileId) ?? [];
    list.push(r);
    byProfile.set(r.profileId, list);
  }
  return [...byProfile.entries()].map(([profileId, rs]) => {
    const perTask: Record<string, { n: number; c: number }> = {};
    for (const r of rs) {
      const t = (perTask[r.taskId] ??= { n: 0, c: 0 });
      t.n++;
      // P10.2: only a verifier-granted pass counts — a claimed pass
      // with a verifier error/failure class/non-pass stamp is a fake
      // pass and scores as not-pass (row retained, invalidRows++).
      if (rowPassCounts(r)) t.c++;
    }
    const taskIds = Object.keys(perTask);
    const runsPerTask = taskIds.length ? Math.max(...taskIds.map((id) => perTask[id]!.n)) : 0;
    const passAt1 = taskIds.length ? taskIds.reduce((s, id) => s + perTask[id]!.c / perTask[id]!.n, 0) / taskIds.length : 0;
    const passAtK = taskIds.length
      ? taskIds.reduce((s, id) => s + passAtKForTask(perTask[id]!.n, perTask[id]!.c, runsPerTask), 0) / taskIds.length
      : 0;
    const providerErrors = rs.filter((r) => r.failureClass === "provider-error").length;
    const checkUnavailable = rs.filter((r) => r.failureClass === "check-unavailable").length;
    const cleanPerTask: Record<string, { n: number; c: number }> = {};
    for (const r of rs) {
      if (isInfraFailureClass(r.failureClass)) continue;
      const t = (cleanPerTask[r.taskId] ??= { n: 0, c: 0 });
      t.n++;
      if (rowPassCounts(r)) t.c++;
    }
    const cleanIds = Object.keys(cleanPerTask);
    const cleanPassAt1 = cleanIds.length
      ? cleanIds.reduce((s, id) => s + cleanPerTask[id]!.c / cleanPerTask[id]!.n, 0) / cleanIds.length
      : null;
    return {
      profileId,
      tasks: taskIds.length,
      runsPerTask,
      passAt1,
      passAtK,
      providerErrors,
      checkUnavailable,
      cleanPassAt1,
      unexecutable: legUnexecutableRate(rs),
      unexecutableExact: legExactUnexecutableRate(rs),
      // P10.2: impossible usage is unknown — excluded from the
      // median (a 60M-token accounting artifact must not become the
      // leg's token claim); the row outcome above is retained.
      medianTokens: median(rs.filter((r) => judgeRow(r).usageKnown).map((r) => r.tokensIn + r.tokensOut)),
      medianWallMs: median(rs.map((r) => r.wallMs)),
      cleanTasks: cleanIds.length,
      invalidRows: rs.filter((r) => !judgeRow(r).valid).length,
      unknownUsageRows: rs.filter((r) => !judgeRow(r).usageKnown).length,
      totalCostUsd: rs.reduce((s, r) => s + r.costUsd, 0),
      perTask,
      mergeability: summarizeMergeability(rs, (r) => rowPassCounts(r as BenchRow)),
    };
  });
}

// -------------------------------------------------------------------- runs

export interface BenchRunOptions {
  suite: BenchSuite;
  model: string;
  /** Profile ids to compare; "generic" = the untuned baseline. */
  profileIds: string[];
  runs?: number;
  live?: boolean;
  /** Endpoint label for provenance (host only). */
  endpoint?: string;
  budgetUsd?: number;
  tasksRoot?: string;
  /** Limit to these task ids (partial suite — can never tune). */
  taskIds?: string[];
  /** Lane override (tests). Defaults to live/recorded by `live`. */
  lane?: BenchLane;
  /**
   * Usage-aware wave pacing (P5.1-prep, live runs only): the wave's
   * estimated tokens (buildLivePlan cells) are paced against lane
   * windows before anything starts. A wave that would blow the
   * window is refused with the exact reset time (LanePacingError,
   * exit 5); a near reset waits inline once. Recorded runs never
   * pace (they consume no window).
   */
  pacing?: { ledger: import("../usage-lanes.ts").LaneLedger; now?: () => number; sleep?: (ms: number) => Promise<void> };
  emitTree?: TreeEmitter;
  keepScratch?: boolean;
  /** Write JSONL/summary/store artifacts (default true). */
  writeArtifacts?: boolean;
  cwd?: string;
  statusPath?: string;
  now?: () => Date;
  /**
   * Resume a checkpointed run by id: completed (profile × task ×
   * runIndex) cells are skipped; config mismatch against the meta
   * sidecar refuses by name (BenchResumeError). Requires artifacts.
   */
  resume?: string;
  /** Test hook: throw BenchAbortError after N newly checkpointed cells. */
  abortAfterCells?: number;
  /**
   * P10.4 cancel propagation: aborting stops the run between cells
   * (and inside lanes that honour the signal); checkpointed rows
   * survive, the summary is partial + cancelled, never a full
   * measurement. Budget/checkpoint seams unchanged.
   */
  signal?: AbortSignal;
  /**
   * P11.3 residual: opt-in run policies for every cell's scaffold
   * (compactionPolicy/reasoningInHistory/toolSet/maxSteps/systemInstruction/delegation). Validated by name
   * before controls or any model call; unset = plain scaffold,
   * version and records unchanged. Live lane enforces them via
   * runTaskAgent options; recorded lane stamps only (no model ran).
   */
  scaffoldPolicies?: ScaffoldPolicies;
  /**
   * ROADMAP 518 residual: legs that ran adapter weights (trained
   * inside another harness), keyed by profile id. Validated by name
   * before controls or any model call; stamped on meta + summary so
   * the numbers can never pass as bare-model/harness-paired evidence
   * (selector + tuned transitions refuse adapter legs). Unset =
   * plain run, records byte-identical.
   */
  adapterProvenance?: AdapterProvenanceMap;
}

export interface BenchSummary {
  runId: string;
  suite: BenchSuite;
  model: string;
  live: boolean;
  endpoint: string;
  scaffoldVersion: string;
  date: string;
  controls: ControlResult[];
  scores: ProfileScore[];
  transitions: { profileId: string; tuned: boolean; reason: string }[];
  budgetExceeded: boolean;
  /** P10.4: run stopped by AbortSignal; rows checkpointed so far stand. */
  cancelled?: boolean;
  rows: number;
  /** P6.4 correctness-vs-cost frontier for this run's legs. */
  pareto?: import("./pareto.ts").ParetoReport & { costAxis: "usd" | "tokens" };
  /** True when fewer than totalCells rows are checkpointed (resumable, never a full measurement). */
  partial?: boolean;
  /** Cells checkpointed so far (profile × task × runIndex). */
  completedCells?: number;
  /** Cells in the full run (profiles × selected tasks × runs). */
  totalCells?: number;
  /** True when this run was completed via --resume after an interruption. */
  resumed?: boolean;
  /**
   * Dated checkpoint tag the served model reported/carried
   * (meta-watch 2026-12-16). Absent = checkpoint unknown, never
   * invented — a floating alias may have swapped weights since.
   */
  checkpoint?: string;
  /** P10.2: behaviour fingerprint per profile leg (selector.ts) —
   * evidence binds to the exact config that earned it; a silently
   * changed retry budget/model route changes the fingerprint. */
  profileFingerprints?: Record<string, string>;
  /** P10.2: retry budget (maxAttempts) per profile leg, recorded so
   * a hidden retry-budget change is visible in the summary. */
  retryBudgets?: Record<string, number>;
  /** P10.3: fully resolved, redacted config per profile leg at the
   * served model — generic-vs-profile differences are read from
   * these snapshots, not assumed. */
  resolvedConfigs?: Record<string, ResolvedConfig>;
  /** P10.3: median measured stage ms per profile leg (stages no row
   * measured are absent). */
  stageTimingMedians?: Record<string, Partial<Record<string, number>>>;
  /** P11.3 residual: opt-in scaffold policies for this run. Absent
   * = not opted in. */
  scaffoldPolicies?: ScaffoldPolicies;
  /** ROADMAP 518 residual: per-leg adapter provenance. Absent = no
   * adapter leg ran. Present = those legs' numbers are adapter-tier
   * (harness-paired to the training harness, never bare-model). */
  adapterProvenance?: AdapterProvenanceMap;
}

// ------------------------------------------------------------ checkpointing
//
// Live cells take 30–70 min; VM reboots kill whole cells. Same pattern
// as the hybrid bench: meta sidecar before the first cell, one fsync'd
// JSONL row per completed cell, --resume re-runs only missing cells.
// A reboot loses at most the in-flight cell.

/** Resume refused: missing meta sidecar or config mismatch (named, never silent). */
export class BenchResumeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BenchResumeError";
  }
}

/**
 * Test hook simulating a mid-run kill (VM reboot): thrown after N
 * newly checkpointed cells. Checkpointed rows survive; no summary
 * is written — exactly like a real kill.
 */
export class BenchAbortError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BenchAbortError";
  }
}

/** Run configuration sidecar, written before the first cell runs. */
export interface BenchRunMeta {
  runId: string;
  suite: BenchSuite;
  model: string;
  profileIds: string[];
  runs: number;
  live: boolean;
  endpoint: string;
  scaffoldVersion: string;
  /** Selected task ids for this run (full suite unless --tasks). */
  taskIds: string[];
  /** Every task id in the suite (tuned coverage is judged against this). */
  suiteTaskIds: string[];
  controls: ControlResult[];
  startedAt: string;
  cwd: string;
  /** Provider-reported dated checkpoint tag, when the provider reports one. */
  checkpoint?: string;
  /** P10.2: profile fingerprints + retry budgets at fire time. */
  profileFingerprints?: Record<string, string>;
  retryBudgets?: Record<string, number>;
  /** P10.3: resolved redacted configs at fire time. */
  resolvedConfigs?: Record<string, ResolvedConfig>;
  /** P11.3 residual: opt-in scaffold policies at fire time. Absent
   * = not opted in; resume with different policies refuses. */
  scaffoldPolicies?: ScaffoldPolicies;
  /** ROADMAP 518 residual: per-leg adapter provenance at fire time.
   * Absent = no adapter leg; resume with different provenance refuses. */
  adapterProvenance?: AdapterProvenanceMap;
}

export function benchCellKey(profileId: string, taskId: string, runIndex: number): string {
  return `${profileId}|${taskId}|${runIndex}`;
}

export function benchMetaPath(runId: string, runsDir: string): string {
  return join(runsDir, `${runId}-meta.json`);
}

export function benchRowsPath(runId: string, runsDir: string): string {
  return join(runsDir, `${runId}.jsonl`);
}

/** W1-m residual (2026-12-20): stat-first caps, PROVISIONAL. Meta /
 * rows / summary store files were read whole unbounded (fifo blocked
 * resume + Board scans, huge file OOM'd). Meta/summary oversize or
 * non-file skip like malformed (existing contract); rows refuse BY
 * NAME — reading them as empty would silently re-run every cell and
 * append duplicates to a file never parsed. Real rows files are
 * ~50 KB; caps sit far above legitimate sizes. */
export const BENCH_META_MAX_BYTES = 1024 * 1024;
export const BENCH_ROWS_MAX_BYTES = 16 * 1024 * 1024;
export const BENCH_SUMMARY_MAX_BYTES = 8 * 1024 * 1024;

export function loadBenchMeta(runId: string, runsDir: string): BenchRunMeta | null {
  const r = readJsonFileBounded(benchMetaPath(runId, runsDir), BENCH_META_MAX_BYTES);
  return r.ok ? (r.value as BenchRunMeta) : null;
}

/**
 * Checkpointed rows for a run. Torn trailing lines (kill mid-write)
 * are skipped — the cell simply re-runs on resume. Duplicate cell
 * keys keep the first row (a checkpointed cell is never re-run).
 */
export function loadBenchRows(runId: string, runsDir: string): BenchRow[] {
  const path = benchRowsPath(runId, runsDir);
  const bounded = readTextFileBounded(path, BENCH_ROWS_MAX_BYTES);
  if (!bounded.ok && bounded.reason === "missing") return [];
  if (!bounded.ok) {
    throw new Error(
      `bench rows ${path}: ${bounded.reason === "too_large" ? `too large (${bounded.size} bytes, cap ${BENCH_ROWS_MAX_BYTES})` : "not a readable file"} — refusing to treat checkpointed rows as empty (fix: inspect/move the file, then resume)`,
    );
  }
  const rows: BenchRow[] = [];
  const seen = new Set<string>();
  for (const line of bounded.text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as BenchRow;
      const key = benchCellKey(row.profileId, row.taskId, row.runIndex);
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(row);
    } catch {
      // torn write from a kill: skip, the cell re-runs on resume
    }
  }
  return rows;
}

/** Append one completed cell row and fsync — a reboot loses at most the in-flight cell. */
export function appendBenchRow(runId: string, runsDir: string, row: BenchRow): void {
  mkdirSync(runsDir, { recursive: true });
  const fd = openSync(benchRowsPath(runId, runsDir), "a");
  try {
    writeSync(fd, JSON.stringify(row) + "\n");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Summary computed from meta + checkpointed rows (on demand;
 * partial-aware). Transitions are applied to the store only when
 * `finalize` is set (run completion or budget terminal); an
 * on-demand partial summary never tunes — tuned labelling stays
 * complete-full-suite-live only, exactly as before.
 */
export function buildBenchSummary(
  meta: BenchRunMeta,
  rows: BenchRow[],
  opts: { budgetExceeded?: boolean; cancelled?: boolean; resumed?: boolean; finalize?: boolean; store?: EvalStatusStore } = {},
): BenchSummary {
  const totalCells = meta.profileIds.length * meta.taskIds.length * meta.runs;
  const partial = rows.length < totalCells;
  const scores = scoreRows(rows);
  const transitions = scores.map((score) => {
    const input = {
      profileId: score.profileId,
      suite: meta.suite,
      live: meta.live,
      model: meta.model,
      endpoint: meta.endpoint,
      scaffoldVersion: meta.scaffoldVersion,
      suiteTaskIds: meta.suiteTaskIds,
      coveredTaskIds: Object.keys(score.perTask),
      passAt1: score.passAt1,
      runsPerTask: score.runsPerTask,
      date: meta.startedAt.slice(0, 10),
      providerErrors: score.providerErrors,
      checkUnavailable: score.checkUnavailable,
      totalRows: score.tasks * score.runsPerTask,
      cleanPassAt1: score.cleanPassAt1,
      medianTokens: score.medianTokens,
      cleanTasks: score.cleanTasks,
      // ROADMAP 518 residual: an adapter leg never tunes. Meta on
      // disk is untrusted — malformed provenance still refuses
      // (unnamed), never laundered into a plain leg.
      ...(() => {
        const reading = adapterReadingFromSummary(meta, score.profileId);
        if (reading.kind === "none") return {};
        return {
          adapterProvenance: reading.kind === "named"
            ? { adapterId: reading.adapterId, trainingHarness: reading.trainingHarness }
            : { adapterId: "(unnamed)", trainingHarness: "(unnamed)" },
        };
      })(),
    };
    if (opts.finalize) {
      const decision: TransitionDecision = applyTransition(opts.store ?? loadEvalStatusStore(), input);
      return { profileId: score.profileId, tuned: decision.tuned, reason: decision.reason };
    }
    if (partial) {
      return {
        profileId: score.profileId,
        tuned: false,
        reason: `partial run ${rows.length}/${totalCells} cells — tuned transitions apply only on completion; resume with: ra bench run --resume ${meta.runId}${meta.live ? " --live" : ""}`,
      };
    }
    const decision = evaluateTransition(input);
    return { profileId: score.profileId, tuned: decision.tuned, reason: decision.reason };
  });
  return {
    runId: meta.runId,
    suite: meta.suite,
    model: meta.model,
    live: meta.live,
    endpoint: meta.endpoint,
    scaffoldVersion: meta.scaffoldVersion,
    date: meta.startedAt.slice(0, 10),
    controls: meta.controls,
    scores,
    transitions,
    budgetExceeded: !!opts.budgetExceeded,
    ...(opts.cancelled ? { cancelled: true } : {}),
    rows: rows.length,
    pareto: paretoReport(rows),
    partial,
    completedCells: rows.length,
    totalCells,
    ...(opts.resumed ? { resumed: true } : {}),
    ...(meta.profileFingerprints ? { profileFingerprints: meta.profileFingerprints } : {}),
    ...(meta.retryBudgets ? { retryBudgets: meta.retryBudgets } : {}),
    ...(meta.resolvedConfigs ? { resolvedConfigs: meta.resolvedConfigs } : {}),
    ...(meta.scaffoldPolicies ? { scaffoldPolicies: meta.scaffoldPolicies } : {}),
    // ROADMAP 518 residual: provenance stamps verbatim (even if a
    // hand-edited meta malformed it — summary readers refuse
    // malformed provenance as unnamed adapter, never plain).
    ...(meta.adapterProvenance ? { adapterProvenance: meta.adapterProvenance } : {}),
    ...(() => {
      // P10.3: median measured stage ms per leg; legs/stages with no
      // measured row stay absent rather than reporting 0.
      const medians: Record<string, Partial<Record<string, number>>> = {};
      for (const profileId of meta.profileIds) {
        const m = medianStageTimings(rows.filter((r) => r.profileId === profileId));
        if (Object.keys(m).length) medians[profileId] = m;
      }
      return Object.keys(medians).length ? { stageTimingMedians: medians } : {};
    })(),
    ...(() => {
      const checkpoint = isCheckpointTag(meta.checkpoint)
        ? meta.checkpoint
        : checkpointTagFromModelId(meta.model);
      return checkpoint ? { checkpoint } : {};
    })(),
  };
}

/** On-demand summary for a checkpointed run (null when no meta sidecar exists). */
export function summarizeBenchRun(runId: string, cwd: string = RA_ROOT): BenchSummary | null {
  const runsDir = join(cwd, "benchmarks", "runs");
  const meta = loadBenchMeta(runId, runsDir);
  if (!meta) return null;
  return buildBenchSummary(meta, loadBenchRows(runId, runsDir));
}

export function benchRunId(now: Date): string {
  return "bench-" + now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

function benchRunsDir(): string {
  return join(homedir(), ".ra", "bench", "runs");
}

export async function runBench(opts: BenchRunOptions): Promise<{ summary: BenchSummary; rows: BenchRow[] }> {
  // opts.cwd is an explicit repo-root override; the default anchors at
  // the RA repo root so bench paths never depend on the shell's cwd.
  const cwd = opts.cwd ?? RA_ROOT;
  const writeArtifacts = opts.writeArtifacts !== false;
  const runsDir = join(cwd, "benchmarks", "runs");
  // P11.3 residual: opt-in policies validated by name before resume
  // checks, controls, or any model call — hostile never coerced.
  const scaffoldPolicies = resolveScaffoldPolicies(opts.scaffoldPolicies);
  const hasPolicies = Object.keys(scaffoldPolicies).length > 0;
  // ROADMAP 518 residual: adapter provenance validated by name
  // before resume checks, controls, or any model call.
  const adapterProvenance = resolveAdapterProvenance(opts.adapterProvenance, opts.profileIds);
  const runScaffoldVersion = `${SCAFFOLD_VERSION}${scaffoldPolicySuffix(scaffoldPolicies)}`;

  // Resume: the meta sidecar is the run's config of record. Any
  // requested field that disagrees refuses by name — a resumed run
  // must never silently become a different measurement.
  let meta: BenchRunMeta | null = null;
  if (opts.resume) {
    if (!writeArtifacts) throw new BenchResumeError(`cannot resume '${opts.resume}': checkpointing requires artifacts (writeArtifacts is off)`);
    meta = loadBenchMeta(opts.resume, runsDir);
    if (!meta) throw new BenchResumeError(`cannot resume '${opts.resume}': no meta sidecar in benchmarks/runs/`);
    const mismatch = (field: string, metaValue: unknown, requested: unknown) => {
      throw new BenchResumeError(`bench resume config mismatch: ${field} meta=${metaValue} requested=${requested}`);
    };
    if (opts.suite !== meta.suite) mismatch("suite", meta.suite, opts.suite);
    if (opts.model !== meta.model) mismatch("model", meta.model, opts.model);
    if ((opts.runs ?? 1) !== meta.runs) mismatch("runs", meta.runs, opts.runs ?? 1);
    if (!!opts.live !== meta.live) mismatch("live", meta.live, !!opts.live);
    if ([...opts.profileIds].sort().join(",") !== [...meta.profileIds].sort().join(",")) {
      mismatch("profileIds", meta.profileIds.join(","), opts.profileIds.join(","));
    }
    if (meta.scaffoldVersion !== runScaffoldVersion) mismatch("scaffoldVersion", meta.scaffoldVersion, runScaffoldVersion);
    // P11.3 residual: policies are part of the measurement — a
    // resumed run under different policies refuses by name.
    const metaPolicies = resolveScaffoldPolicies(meta.scaffoldPolicies);
    if (scaffoldPolicySuffix(metaPolicies) !== scaffoldPolicySuffix(scaffoldPolicies)) {
      mismatch("scaffoldPolicies", scaffoldPolicySuffix(metaPolicies) || "(none)", scaffoldPolicySuffix(scaffoldPolicies) || "(none)");
    }
    // ROADMAP 518 residual: provenance is part of the measurement —
    // resuming an adapter leg as plain (or vice versa) refuses.
    const metaAdapter = resolveAdapterProvenance(meta.adapterProvenance, meta.profileIds);
    if (adapterProvenanceKey(metaAdapter) !== adapterProvenanceKey(adapterProvenance)) {
      mismatch("adapterProvenance", adapterProvenanceKey(metaAdapter) || "(none)", adapterProvenanceKey(adapterProvenance) || "(none)");
    }
    // P10.3: a profile edited between fire and resume is a different
    // measurement — refuse by name instead of mixing configs in one run.
    if (meta.profileFingerprints) {
      for (const id of meta.profileIds) {
        const nowFp = profileFingerprint(resolveForcedHarness(id).profile);
        if (meta.profileFingerprints[id] && meta.profileFingerprints[id] !== nowFp) {
          mismatch(`profileFingerprint[${id}]`, meta.profileFingerprints[id], nowFp);
        }
      }
    }
  }

  const now = meta ? new Date(meta.startedAt) : (opts.now ?? (() => new Date()))();
  const runId = meta?.runId ?? benchRunId(now);
  const runs = opts.runs ?? 1;
  if (!(runs >= 1)) throw new BenchError(`--runs must be >= 1 (got ${opts.runs})`);
  const allTasks = loadSuite(opts.suite, opts.tasksRoot ?? defaultTasksRoot(cwd));
  const tasks = opts.taskIds?.length ? allTasks.filter((t) => opts.taskIds!.includes(t.meta.id)) : allTasks;
  if (!tasks.length) throw new BenchError(`no tasks selected for suite '${opts.suite}'`);
  if (meta) {
    const selected = tasks.map((t) => t.meta.id).sort().join(",");
    if (selected !== [...meta.taskIds].sort().join(",")) {
      throw new BenchResumeError(`bench resume config mismatch: taskIds meta=${meta.taskIds.join(",")} requested=${tasks.map((t) => t.meta.id).join(",")}`);
    }
  }
  const profiles = opts.profileIds.map((id) => resolveForcedHarness(id).profile);
  if (!profiles.length) throw new BenchError("at least one profile is required (--profile <id> or --generic)");
  // P11.3 residual: delegation=true on a bare/minimal leg refuses
  // before controls, the meta stamp, or any cell — the stamp is
  // built before buildScaffold would refuse, and a stamped
  // delegation row for an arm that cannot delegate would lie.
  if (scaffoldPolicies.delegation === true) {
    const arm = profiles.find((pr) => pr.id === "bare" || pr.id === "minimal");
    if (arm) {
      throw new Error(`Invalid delegation: ${arm.id} arm forbids delegation (no task verb); ablate delegation from generic or a profile`);
    }
  }
  // P11.3 residual: minimal-arm profile invariants refuse before
  // controls/meta stamp for the same reason (a stamped review-loop
  // row for an arm that cannot review would lie).
  if (scaffoldPolicies.profileOverrides && profiles.some((pr) => pr.id === "minimal")) {
    if (scaffoldPolicies.profileOverrides.selfReview !== undefined && scaffoldPolicies.profileOverrides.selfReview !== "none") {
      throw new Error("Invalid profileOverrides: minimal arm has no critique/review loop; ablate review-loop from generic or a profile");
    }
    if (scaffoldPolicies.profileOverrides.retryMaxAttempts !== undefined && scaffoldPolicies.profileOverrides.retryMaxAttempts !== 1) {
      throw new Error("Invalid profileOverrides: minimal arm is single-attempt; ablate retry-backoff from generic or a profile");
    }
  }

  // Wave pacing (P5.1-prep): refuse to start a live wave that would
  // blow its lane window — schedule after the reset instead. The
  // estimate is the live plan's own cell math, so `ra bench plan`
  // and the pacing decision can never disagree.
  if (opts.live && opts.pacing) {
    const { paceWave, LanePacingError } = await import("../router-lanes.ts");
    const { laneForModel } = await import("../lanes.ts");
    const now = opts.pacing.now ?? (() => Date.now());
    const plan = buildLivePlan({ cwd, profileIds: opts.profileIds, runs, modelFor: () => opts.model });
    const cells = plan.cells
      .filter((c) => c.suite === opts.suite)
      .map((c) => ({ lane: laneForModel(c.model), estTokens: c.estTokens, label: c.profileId }));
    let decision = paceWave(cells, opts.pacing.ledger, now());
    if (decision.action === "wait") {
      await (opts.pacing.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(decision.waitMs);
      decision = paceWave(cells, opts.pacing.ledger, now());
    }
    if (decision.action === "schedule-after-reset") {
      throw new LanePacingError(`bench wave paced: ${decision.reason} (re-run after ${decision.resetAt}, or pass --no-pace)`, decision.resetAt);
    }
    if (decision.action === "refuse") {
      throw new LanePacingError(`bench wave refused: ${decision.reason}`);
    }
    if (decision.action === "wait") {
      throw new LanePacingError(`bench wave paced: window still spent after reset wait (${decision.reason})`, decision.waitUntil);
    }
  }

  // Controls first: a task whose verifier fails its own controls is a
  // task defect — abort before scoring anything. A resumed run reuses
  // the controls recorded in its meta (already proven at fire time).
  const controls = meta ? meta.controls : await runControls(tasks);
  const badControls = controls.filter((c) => !c.ok);
  if (badControls.length) {
    throw new BenchError(
      `verify controls failed for ${badControls.length} task(s): ${badControls.map((c) => `${c.taskId} (${c.detail})`).join("; ")} — fix the task, not the score`,
    );
  }

  // P11.4 residual: the default live lane's config/env load ONCE,
  // before the meta stamp, so the stamped permissions/timeouts/caps
  // are the ones the lane will actually run under (no second load
  // that could drift). Recorded/custom lanes load nothing.
  const liveLaneInputs: { config: RaConfig; env: Record<string, string>; givenWindow?: BenchGivenWindow } | undefined =
    opts.live && !opts.lane
      ? { config: loadRaConfig(), env: loadEnv() }
      : undefined;
  // P11.4 residual: probe the given window once for the default
  // live lane so the settings stamp can claim "given" only when a
  // real window was measured. Resume keeps the original meta stamp
  // (no re-probe, no drift); recorded/custom lanes never probe.
  if (liveLaneInputs && !meta) {
    const givenWindow = await probeBenchGivenWindow(opts.model, liveLaneInputs.config, liveLaneInputs.env);
    if (givenWindow) liveLaneInputs.givenWindow = givenWindow;
  }

  // Meta sidecar before the first cell: a kill from here on leaves a
  // resumable run, never an orphan rows file.
  if (!meta) {
    meta = {
      runId,
      suite: opts.suite,
      model: opts.model,
      profileIds: opts.profileIds,
      runs,
      live: !!opts.live,
      endpoint: opts.endpoint ?? (opts.live ? "configured" : "recorded"),
      // P11.3 residual: policy suffix joins the version only when
      // opted in — plain runs stamp the plain version as before.
      scaffoldVersion: runScaffoldVersion,
      ...(hasPolicies ? { scaffoldPolicies } : {}),
      ...(adapterProvenance ? { adapterProvenance } : {}),
      taskIds: tasks.map((t) => t.meta.id),
      suiteTaskIds: allTasks.map((t) => t.meta.id),
      controls,
      startedAt: now.toISOString(),
      cwd,
      profileFingerprints: Object.fromEntries(profiles.map((pr) => [pr.id, profileFingerprint(pr)])),
      retryBudgets: Object.fromEntries(profiles.map((pr) => [pr.id, applyProfileOverrides(pr, scaffoldPolicies.profileOverrides).retry.maxAttempts])),
      // P10.3: fully resolved redacted config per leg at the served
      // model. System-prompt measurement is the profile-derived
      // tool-hint section the runner injects (the full live prompt
      // also carries role/project sections, not profile-derived);
      // time budgets the bench does not itself set stay null.
      // P10.4: bare/minimal legs stamp their single instruction +
      // arm tool allowlist instead — the generic-vs-bare diff then
      // measures generic overhead from traces, not assumption.
      resolvedConfigs: Object.fromEntries(profiles.map((pr) => {
        // P11.3 residual: delegation=true (generic/profile only —
        // bare/minimal refused above) adds the task verb to the
        // stamped verbs and the measured hint, so toolVerbs tells
        // the truth and disabledFeatures drops "delegation".
        const armTools = pr.id === "minimal" ? [...MINIMAL_ARM_TOOLS] : [...BENCH_TOOLS];
        const scaffoldTools = scaffoldPolicies.delegation === true ? [...armTools, "task"] : armTools;
        // P11.3 residual: profile-field opt-in stamps the EFFECTIVE
        // profile (dialect/edit/reasoning/truncation/review/retry/
        // compaction fields + hint), so the resolved-config record
        // describes the profile the live lane will actually run.
        // Selection still names the forced registry profile; the
        // scaffoldPolicies stamp + version suffix carry the delta.
        const effectiveProfile = applyProfileOverrides(pr, scaffoldPolicies.profileOverrides);
        return [pr.id, buildResolvedConfig({
        servedModel: opts.model,
        profile: effectiveProfile,
        selection: resolveForcedHarness(pr.id).selection,
        // P11.3 residual: a prompt opt-in stamps instruction+hint
        // (generic/profile) or the whole instruction (bare/minimal)
        // as provided — resolved-config hashes it, raw text never
        // stamps there. Unset = previous stamp byte-identical.
        systemPromptText: scaffoldPolicies.systemInstruction !== undefined
          ? (pr.id === "bare" || pr.id === "minimal"
            ? scaffoldPolicies.systemInstruction
            : scaffoldPolicies.systemInstruction + buildToolHint(scaffoldTools, [], effectiveProfile))
          : pr.id === "bare" || pr.id === "minimal"
            ? ARM_INSTRUCTION
            : buildToolHint(scaffoldTools, [], effectiveProfile),
        systemPromptSource: scaffoldPolicies.systemInstruction !== undefined || pr.id === "bare" || pr.id === "minimal" ? "provided" : "tool-hint",
        // P11.3 residual: a toolSet preset narrows the effective
        // verbs (preset ∩ scaffold tools) — stamp what the live
        // lane will actually offer, not the un-narrowed set.
        // (delegation=true + toolSet already refused in resolver.)
        toolVerbs: scaffoldPolicies.toolSet
          ? intersectToolSet(armTools, scaffoldPolicies.toolSet)!
          : scaffoldTools,
        maxSteps: scaffoldPolicies.maxSteps ?? BENCH_MAX_STEPS,
        ...(scaffoldPolicies.compactionPolicy !== undefined ? { compactionPolicy: scaffoldPolicies.compactionPolicy } : {}),
        ...(scaffoldPolicies.reasoningInHistory !== undefined ? { reasoningInHistory: scaffoldPolicies.reasoningInHistory } : {}),
        ...(scaffoldPolicies.stationarity !== undefined ? { stationarity: scaffoldPolicies.stationarity } : {}),
        ...benchSettingsInputs(opts, liveLaneInputs),
        routing: { pinned: true, fallbackAllowed: false, capabilityRouter: false, endpointClass: opts.live ? "unknown" : "recorded" },
        completionCriteria: [
          "DONE verb with summary ends the cell",
          "independent verifier checks pass (finalTest)",
          `completion-repair nudges bounded by profile retry budget`,
        ],
        })];
      })),
    };
    if (writeArtifacts) {
      mkdirSync(runsDir, { recursive: true });
      writeFileSync(benchMetaPath(runId, runsDir), JSON.stringify(meta, null, 2) + "\n");
      if (!existsSync(benchRowsPath(runId, runsDir))) writeFileSync(benchRowsPath(runId, runsDir), "");
    }
  }

  const lane = opts.lane ?? (liveLaneInputs ? liveLane(liveLaneInputs.config, liveLaneInputs.env) : recordedLane());
  const rows: BenchRow[] = opts.resume ? loadBenchRows(runId, runsDir) : [];
  const doneKeys = new Set(rows.map((r) => benchCellKey(r.profileId, r.taskId, r.runIndex)));
  let spent = rows.reduce((s, r) => s + r.costUsd, 0);
  let newCells = 0;
  let budgetExceeded = false;
  let cancelled = false;

  const rootEvent: LegionTreeEvent = {
    id: runId,
    role: "bench",
    task: `bench ${opts.suite} · ${opts.model} · ${profiles.map((p) => p.id).join(" vs ")}`,
    status: "running",
    kind: "llm",
    model: opts.model,
  };
  await opts.emitTree?.(rootEvent);
  // P10.3: cells run sequentially; a cell's queue stage is its real
  // wait from run start until its lane starts.
  const runStartMs = Date.now();

  outer: for (const profile of profiles) {
    for (const task of tasks) {
      for (let runIndex = 1; runIndex <= runs; runIndex++) {
        // Resume: a checkpointed cell is never re-run.
        if (doneKeys.has(benchCellKey(profile.id, task.meta.id, runIndex))) continue;
        if (opts.budgetUsd !== undefined && spent >= opts.budgetUsd) {
          budgetExceeded = true;
          break outer;
        }
        // P10.4 cancel propagation: stop between cells; rows already
        // checkpointed stand, summary reports partial + cancelled.
        if (opts.signal?.aborted) {
          cancelled = true;
          break outer;
        }
        const scaffold = buildScaffold(task, profile, hasPolicies ? scaffoldPolicies : undefined);
        const worktree = materialize(task, "fixture");
        const nodeId = `${runId}-${profile.id}-${task.meta.id}-${runIndex}`;
        await opts.emitTree?.({
          id: nodeId,
          parentId: runId,
          role: "bench-task",
          task: `${task.meta.id} · ${profile.id} · run ${runIndex}`,
          status: "running",
          kind: "llm",
          model: opts.model,
        });
        const cellQueueMs = Date.now() - runStartMs;
        try {
          // P6.1: a provider failure fails the CELL, never the wave —
          // slow/cold gateway-local models time out and 429; the row
          // records the failure honestly and the wave continues.
          let laneResult: LaneResult;
          let laneError: string | undefined;
          try {
            laneResult = await lane({ task, worktree, scaffold, profile, model: opts.model, signal: opts.signal });
          } catch (e) {
            // Cancelled mid-cell: no row is scored for a cell the
            // operator stopped; checkpointed cells stand.
            if (opts.signal?.aborted) {
              cancelled = true;
              break outer;
            }
            laneError = String(e instanceof Error ? e.message : e).slice(0, 300);
            // P5.2: partial usage rides the error (live lane); lanes
            // without it fall back to an honest zero.
            laneResult = (e as { laneResult?: LaneResult }).laneResult
              ?? { tokensIn: 0, tokensOut: 0, costUsd: 0, wallMs: 0, tokensEstimated: false };
          }
          // P10.3: verification stage = independent verifier wall
          // time (absent when the lane died and no verifier ran).
          const verifyTimer = new StageTimer();
          const verify = laneError
            ? { pass: false, checks: [] as { name: string; pass: boolean }[], error: laneError }
            : await verifyTimer.time("verification", () => runVerify(task, worktree));
          spent += laneResult.costUsd;
          // Mergeability: grade the worktree against the fixture
          // beside the verifier verdict (scope/test-weakening/style).
          // Graded even on lane error — partial work is still evidence;
          // a grader failure is named in the grade, never a pass.
          const mergeability = gradeMergeability(task, worktree);
          const failedChecks = verify.checks.filter((c) => !c.pass).map((c) => c.name);
          const row: BenchRow = {
            ts: new Date().toISOString(),
            runId,
            suite: opts.suite,
            taskId: task.meta.id,
            model: opts.model,
            profileId: profile.id,
            // P10.4: arm rows carry the arm scaffold version.
            scaffoldVersion: scaffold.version,
            // P11.3 residual: policies stamp only when opted in.
            ...(hasPolicies ? { scaffoldPolicies } : {}),
            live: !!opts.live,
            runIndex,
            pass: verify.pass,
            mergeability,
            tokensIn: laneResult.tokensIn,
            tokensOut: laneResult.tokensOut,
            tokensEstimated: laneResult.tokensEstimated,
            wallMs: laneResult.wallMs,
            costUsd: laneResult.costUsd,
            verifierStatus: laneError ? "not-run" : verify.error ? "unavailable" : verify.pass ? "pass" : "fail",
            timeoutMs: task.meta.timeoutMs,
            // P10.3 stamps: measured stages (lane + queue + verifier),
            // raw usage provenance, final independent test result.
            stageTimings: (() => {
              const merged: StageTimings = { ...(laneResult.stageTimings ?? {}), queue: { ms: cellQueueMs, calls: 1 } };
              const benchVerify = verifyTimer.snapshot().verification;
              if (benchVerify) {
                const prior = merged.verification;
                merged.verification = prior
                  ? { ms: prior.ms + benchVerify.ms, calls: prior.calls + benchVerify.calls }
                  : benchVerify;
              }
              return merged;
            })(),
            usageProvenance: laneResult.usageProvenance ?? buildUsageProvenance({
              source: laneResult.tokensEstimated ? (opts.live ? "estimated-chars4" : "recorded-estimate") : "provider",
              tokensIn: laneResult.tokensIn,
              tokensOut: laneResult.tokensOut,
            }),
            finalTest: buildFinalTestResult({
              status: laneError ? "not-run" : verify.error ? "unavailable" : verify.pass ? "pass" : "fail",
              checks: verify.checks,
            }),
            ...(judgeRow({ tokensIn: laneResult.tokensIn, tokensOut: laneResult.tokensOut }).usageKnown
              ? {}
              : { usageUnknown: true }),
            ...(laneResult.toolCallAttempts !== undefined
              ? { toolCallAttempts: laneResult.toolCallAttempts, toolCallFailures: laneResult.toolCallFailures ?? 0 }
              : {}),
            ...(verify.error ? { verifyError: verify.error } : {}),
            ...(verify.pass
              ? {}
              : {
                  failureClass: classifyFailure({
                    verifyError: verify.error,
                    failedChecks,
                    wallMs: laneResult.wallMs,
                    timeoutMs: task.meta.timeoutMs,
                    tokensIn: laneResult.tokensIn,
                    tokensOut: laneResult.tokensOut,
                  }),
                  failedChecks,
                }),
          };
          rows.push(row);
          // Checkpoint before anything else can kill the process:
          // the row is durable (fsync) before the next cell starts.
          if (writeArtifacts) appendBenchRow(runId, runsDir, row);
          newCells++;
          if (opts.abortAfterCells !== undefined && newCells >= opts.abortAfterCells) {
            throw new BenchAbortError(`bench run aborted after ${newCells} checkpointed cells (kill simulation) — resume with --resume ${runId}`);
          }
          await opts.emitTree?.({
            id: nodeId,
            parentId: runId,
            role: "bench-task",
            task: `${task.meta.id} · ${profile.id} · run ${runIndex}`,
            status: verify.pass ? "done" : "error",
            kind: "llm",
            model: opts.model,
            tokensIn: row.tokensIn,
            tokensOut: row.tokensOut,
            costUsd: row.costUsd,
            testStatus: verify.pass ? "pass" : "fail",
            result: verify.pass ? "verify PASS" : `verify FAIL (${verify.checks.filter((c) => !c.pass).map((c) => c.name).join(", ") || verify.error || "no checks"})`,
          });
        } finally {
          if (!opts.keepScratch) cleanupWorktree(worktree);
        }
      }
    }
  }

  const store: EvalStatusStore = loadEvalStatusStore(opts.statusPath);
  const summary = buildBenchSummary(meta, rows, { budgetExceeded, cancelled, resumed: !!opts.resume, finalize: true, store });

  if (writeArtifacts) {
    mkdirSync(runsDir, { recursive: true });
    // Rows were checkpointed per cell; this final rewrite only
    // normalises the file (drops any torn trailing line a resume
    // skipped). Content is identical either way.
    writeFileSync(join(runsDir, `${runId}.jsonl`), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    writeFileSync(join(runsDir, `${runId}-summary.json`), JSON.stringify(summary, null, 2) + "\n");
    writeFileSync(join(runsDir, "bench-summary-latest.json"), JSON.stringify(summary, null, 2) + "\n");
    // P6.4 defaults discipline: a bench run covers the defaults it
    // measured — snapshot them so defaults-diff only flags changes
    // made after the last measured state.
    try {
      const { writeDefaultsSnapshot } = await import("../harness/defaults.ts");
      writeDefaultsSnapshot(cwd, `bench ${runId}`);
    } catch { /* snapshot is best-effort; the bench verdict stands */ }
    saveEvalStatusStore(store, opts.statusPath);
    // Board run record (merged into past tasks like workflow runs).
    const boardDir = benchRunsDir();
    mkdirSync(boardDir, { recursive: true });
    writeFileSync(
      join(boardDir, `${runId}.json`),
      JSON.stringify(
        {
          id: runId,
          suite: opts.suite,
          model: opts.model,
          live: !!opts.live,
          scaffoldVersion: SCAFFOLD_VERSION,
          startedAt: now.toISOString(),
          tasks: rows.map((r) => ({ id: `${r.taskId}-${r.runIndex}`, taskId: r.taskId, profileId: r.profileId, pass: r.pass, tokensIn: r.tokensIn, tokensOut: r.tokensOut, costUsd: r.costUsd, wallMs: r.wallMs })),
          totals: {
            tokensIn: rows.reduce((s, r) => s + r.tokensIn, 0),
            tokensOut: rows.reduce((s, r) => s + r.tokensOut, 0),
            costUsd: rows.reduce((s, r) => s + r.costUsd, 0),
            passed: rows.filter((r) => r.pass).length,
            total: rows.length,
          },
        },
        null,
        2,
      ) + "\n",
    );
  }

  await opts.emitTree?.({ ...rootEvent, status: budgetExceeded ? "error" : "done", testStatus: rows.every((r) => r.pass) ? "pass" : "fail" });
  return { summary, rows };
}

// -------------------------------------------------------------------- plan

export interface PlanCell {
  suite: BenchSuite;
  profileId: string;
  model: string;
  runs: number;
  tasks: number;
  estTokens: number;
  estWallMs: number;
  estimateBasis: string;
  command: string;
}

export interface LivePlan {
  scaffoldVersion: string;
  cells: PlanCell[];
  totalEstTokens: number;
  instructions: string[];
}

/** Profiles in the feverdream live wave (RESULTS.md order: local, cheap, frontier). */
export const LIVE_WAVE_PROFILES = [
  "qwen3-coder-30b", "qwen3.8-27b", "devstral-24b", "gpt-oss-20b", "qwen2.5-coder-7b",
  "qwen2.5-coder-14b", "qwen3-coder-flash", "deepseek-coder-v2-16b",
  "llama3.1-8b", "deepseek-r1-14b", "gemma4-e4b", "qwen3-8b",
  "deepseek-v4.1-flash", "glm-5.3-flash", "glm-5.3", "qwen4-35b-a3b", "bonsai-code-27b",
  "minimax-m3.1-flash", "gpt-6-luna", "qwen3.8-flash",
  "claude-opus-5.5", "claude-sonnet-5.5", "claude-fable-5.2", "gpt-6.2-astra", "gemini-4-carbon", "gemini-4-argon",
  "muse-spark-1.1", "grok-4.7", "copilot-fusion",
];

/**
 * P6.1: profile → feverdream SERVED model id (captain-verified
 * /v1/models 2026-12-05). Bench cells send the served id on the
 * wire; the profile only shapes the harness. Profiles without a
 * served id keep their canonical id (non-gateway waves).
 */
export const SERVED_MODEL_FOR_PROFILE: Record<string, string> = {
  "glm-5.3-flash": "feverdream/glm-coding-plan-flash",
  "glm-5.3": "feverdream/glm-coding-plan",
  "qwen4-35b-a3b": "feverdream/qwen4",
  "qwen3.8-27b": "feverdream/qwen38-super",
  "bonsai-code-27b": "feverdream/tsdata-bonsai-code-27b",
  "claude-opus-5.5": "feverdream/codder-claude-opus-5-5",
  "claude-sonnet-5.5": "feverdream/codder-claude-sonnet-5-5",
};

/** Served coder cells of the live wave (director: coder models first). */
export const SERVED_CODER_PROFILE_IDS = ["glm-5.3-flash", "glm-5.3", "qwen4-35b-a3b", "bonsai-code-27b"];

/** Leverage frontier cell profile (TB only, fires after coder cells). */
export const FRONTIER_PROFILE_ID = "claude-opus-5.5";

// ------------------------------------------------------------ coder-first
//
// Director order 2026-12-05: test with coder models first. The coder
// subset filters the live wave to coder-family profiles (derived
// from the matrix — tier or id, never a hardcoded list) plus their
// generic legs, TB suite first, cheapest cell first: the first cell
// is the first live smoke, and the wave grows from proven-cheap to
// full. `ra bench plan --coder` prints the subset; `ra bench run
// --coder-first` executes it in fire order with pacing.

/** Coder-family: code-specialized tier, or a coder-class id (matrix inference rule). */
export function isCoderProfile(profile: HarnessProfile): boolean {
  return profile.tier === "code-specialized" || /coder|code|devstral|codestral/.test(profile.id);
}

/** Coder-family profile ids from a candidate set (default: the live wave). */
export function coderProfileIds(ids: string[] = LIVE_WAVE_PROFILES): string[] {
  return ids.filter((id) => id !== "generic" && isCoderProfile(resolveForcedHarness(id).profile));
}

/**
 * Fire order: TB suite first; within a suite, profile legs before
 * generic control legs. Profile legs follow served-wave order
 * (SERVED_CODER_PROFILE_IDS — fast hosted GLM first, slow/cold
 * gateway-locals later; the first cell is the live smoke), then
 * ascending estimated tokens.
 */
export function orderCellsCoderFirst(cells: PlanCell[]): PlanCell[] {
  const suiteRank = (s: BenchSuite) => (s === "tb" ? 0 : 1);
  const genericRank = (c: PlanCell) => (c.profileId === "generic" ? 1 : 0);
  const servedRank = (c: PlanCell) => {
    const i = SERVED_CODER_PROFILE_IDS.indexOf(c.profileId);
    return i >= 0 ? i : SERVED_CODER_PROFILE_IDS.length;
  };
  return [...cells].sort(
    (a, b) => suiteRank(a.suite) - suiteRank(b.suite) || genericRank(a) - genericRank(b) || servedRank(a) - servedRank(b) || a.estTokens - b.estTokens || a.profileId.localeCompare(b.profileId) || a.model.localeCompare(b.model),
  );
}

export interface CoderPlan extends LivePlan {
  coderProfileIds: string[];
  frontierProfileId: string;
}

/**
 * The coder-first subset of the live plan, cells in fire order.
 * P6.1: cells target feverdream SERVED coder models (glm-coding-plan
 * pair, qwen4, tsdata-bonsai-code-27b) with generic legs on the same
 * served ids, then the leverage frontier cell (codder-claude-opus-5-5,
 * TB only) last. Slow/cold gateway-local models: bench live pins the
 * model, allows a 10-minute chat leash, and retries typed 429s with
 * backoff — pacing (lane windows) still gates the wave.
 */
export function buildCoderPlan(opts: {
  cwd?: string;
  tasksRoot?: string;
  runs?: number;
  modelFor?: (profileId: string) => string;
} = {}): CoderPlan {
  const ids = SERVED_CODER_PROFILE_IDS;
  const plan = buildLivePlan({ cwd: opts.cwd, tasksRoot: opts.tasksRoot, runs: opts.runs, profileIds: ids, modelFor: opts.modelFor });
  const coderCells = orderCellsCoderFirst(plan.cells);
  const frontierPlan = buildLivePlan({ cwd: opts.cwd, tasksRoot: opts.tasksRoot, runs: opts.runs, profileIds: [FRONTIER_PROFILE_ID], modelFor: opts.modelFor });
  const frontierCells = orderCellsCoderFirst(frontierPlan.cells.filter((c) => c.suite === "tb"));
  const cells = [...coderCells, ...frontierCells];
  return {
    ...plan,
    cells,
    totalEstTokens: cells.reduce((s, c) => s + c.estTokens, 0),
    coderProfileIds: ids,
    frontierProfileId: FRONTIER_PROFILE_ID,
    instructions: [
      `Coder-first subset (director order 2026-12-05): served coder models ${ids.map((id) => SERVED_MODEL_FOR_PROFILE[id]).join(", ")} + generic legs on the same served ids, TB suite first, cheapest cell first; leverage frontier cell ${SERVED_MODEL_FOR_PROFILE[FRONTIER_PROFILE_ID]} (TB only) fires last.`,
      "First cell = first live smoke: run it alone first (`ra bench run --coder-first --live` starts there); a green smoke proves token + provider + scaffold before the subset spends.",
      "Wire contract (P6.1): --model carries the SERVED id (feverdream/<alias>); --profile only shapes the harness. Bench live pins the model — provider failures fail the cell honestly, never swap models mid-cell.",
      ...plan.instructions,
    ],
  };
}

export interface CoderFirstRunOptions {
  runs?: number;
  live?: boolean;
  budgetUsd?: number;
  cwd?: string;
  tasksRoot?: string;
  pacing?: BenchRunOptions["pacing"];
  emitTree?: TreeEmitter;
  lane?: BenchLane;
  writeArtifacts?: boolean;
  statusPath?: string;
  now?: () => Date;
  onGroup?: (label: string) => void;
}

/**
 * Execute the coder subset in fire order: cells grouped by
 * (suite, model) — profile leg + generic leg together, as one
 * runBench per group — groups ordered by their cheapest cell, TB
 * groups before Pro. Pacing and budget carry across groups; a
 * pacing refusal (LanePacingError, exit 5) or an exhausted budget
 * stops the wave with completed summaries intact.
 */
export async function runCoderFirst(opts: CoderFirstRunOptions = {}): Promise<{
  plan: CoderPlan;
  summaries: BenchSummary[];
  rows: BenchRow[];
  budgetExceeded: boolean;
  stoppedReason?: string;
}> {
  const plan = buildCoderPlan({ cwd: opts.cwd, tasksRoot: opts.tasksRoot, runs: opts.runs });
  const groups: Array<{ suite: BenchSuite; model: string; profileIds: string[]; minEst: number }> = [];
  for (const cell of plan.cells) {
    let g = groups.find((x) => x.suite === cell.suite && x.model === cell.model);
    if (!g) {
      g = { suite: cell.suite, model: cell.model, profileIds: [], minEst: cell.estTokens };
      groups.push(g);
    }
    if (!g.profileIds.includes(cell.profileId)) g.profileIds.push(cell.profileId);
    g.minEst = Math.min(g.minEst, cell.estTokens);
  }
  const suiteRank = (s: BenchSuite) => (s === "tb" ? 0 : 1);
  // P6.1: the leverage frontier group fires after every coder group.
  const frontierRank = (g: { profileIds: string[] }) => (g.profileIds.includes(FRONTIER_PROFILE_ID) ? 1 : 0);
  groups.sort((a, b) => frontierRank(a) - frontierRank(b) || suiteRank(a.suite) - suiteRank(b.suite) || a.minEst - b.minEst);

  const summaries: BenchSummary[] = [];
  const rows: BenchRow[] = [];
  let spent = 0;
  let budgetExceeded = false;
  let stoppedReason: string | undefined;
  for (const g of groups) {
    if (opts.budgetUsd !== undefined && spent >= opts.budgetUsd) {
      budgetExceeded = true;
      stoppedReason = `budget $${opts.budgetUsd} reached after ${summaries.length} group(s)`;
      break;
    }
    opts.onGroup?.(`${g.suite} · ${g.model} · ${g.profileIds.join(" vs ")}`);
    try {
      const { summary, rows: groupRows } = await runBench({
        suite: g.suite,
        model: g.model,
        profileIds: g.profileIds,
        runs: opts.runs,
        live: opts.live,
        budgetUsd: opts.budgetUsd !== undefined ? opts.budgetUsd - spent : undefined,
        pacing: opts.pacing,
        emitTree: opts.emitTree,
        lane: opts.lane,
        writeArtifacts: opts.writeArtifacts,
        statusPath: opts.statusPath,
        cwd: opts.cwd,
        tasksRoot: opts.tasksRoot,
        now: opts.now,
      });
      summaries.push(summary);
      rows.push(...groupRows);
      spent += groupRows.reduce((s, r) => s + r.costUsd, 0);
      if (summary.budgetExceeded) {
        budgetExceeded = true;
        stoppedReason = `budget exceeded inside ${g.suite}/${g.model}`;
        break;
      }
    } catch (e) {
      if (e instanceof Error && e.name === "BudgetError") {
        stoppedReason = e.message;
        throw e;
      }
      throw e;
    }
  }
  return { plan, summaries, rows, budgetExceeded, ...(stoppedReason ? { stoppedReason } : {}) };
}

/**
 * The exact live matrix for the feverdream wave. Token/time estimates come
 * from the latest recorded summary when present (labelled), else from
 * scaffold prompt sizes. When the token lands, each cell is one command.
 */
/** PROVISIONAL scan cap (W1-m residual): real benchmarks/runs is
 *  ~104 entries. A truncated subset would pick a stale "latest"
 *  summary and label wrong estimates as recorded — refuse instead. */
export const BENCH_RUNS_DIR_SCAN_MAX = 4096;
export class BenchRunsDirTooLargeError extends Error {
  constructor(dir: string, cap: number) {
    super(`bench runs directory ${dir} has more than ${cap} entries — too many to scan completely for the latest summary; trim it or raise the cap deliberately`);
    this.name = "BenchRunsDirTooLargeError";
  }
}

export function buildLivePlan(opts: {
  cwd?: string;
  runsScanMax?: number;
  tasksRoot?: string;
  profileIds?: string[];
  runs?: number;
  modelFor?: (profileId: string) => string;
}): LivePlan {
  const cwd = opts.cwd ?? RA_ROOT;
  const runs = opts.runs ?? 3;
  const profileIds = opts.profileIds ?? LIVE_WAVE_PROFILES;
  const modelFor = opts.modelFor ?? ((id: string) => SERVED_MODEL_FOR_PROFILE[id] ?? id);
  // Latest recorded summary per suite (estimates are per-suite).
  const recordedBySuite = new Map<BenchSuite, BenchSummary>();
  const runsDir = join(cwd, "benchmarks", "runs");
  if (existsSync(runsDir)) {
    const summaryFiles = readDirNamesOrRefuse(runsDir, opts.runsScanMax ?? BENCH_RUNS_DIR_SCAN_MAX,
      () => new BenchRunsDirTooLargeError(runsDir, opts.runsScanMax ?? BENCH_RUNS_DIR_SCAN_MAX))
      .filter((x) => x.endsWith("-summary.json")).sort();
    for (const f of summaryFiles) {
      const r = readJsonFileBounded(join(runsDir, f), BENCH_SUMMARY_MAX_BYTES);
      if (r.ok) {
        const s = r.value as BenchSummary;
        recordedBySuite.set(s.suite, s); // sorted filenames: later wins
      } /* unreadable/oversize summary: skip like malformed */
    }
  }
  const cells: PlanCell[] = [];
  for (const suite of ["tb", "pro"] as BenchSuite[]) {
    const tasks = loadSuite(suite, opts.tasksRoot ?? defaultTasksRoot(cwd));
    const recorded = recordedBySuite.get(suite) ?? null;
    // A/B design: each model gets a profile leg AND a generic leg on the
    // SAME model — the generic control is meaningless on a different model.
    const legs: { profileId: string; model: string }[] = [];
    for (const profileId of profileIds) {
      const model = modelFor(profileId);
      legs.push({ profileId, model });
      legs.push({ profileId: "generic", model });
    }
    for (const leg of legs) {
      const profile = leg.profileId === "generic" ? genericProfile() : resolveForcedHarness(leg.profileId).profile;
      const rec = recorded?.scores.find((s) => s.profileId === leg.profileId);
      let estTokens: number;
      let estWallMs: number;
      let basis: string;
      if (rec && recorded) {
        estTokens = Math.round(rec.medianTokens * tasks.length * runs);
        estWallMs = Math.round(rec.medianWallMs * tasks.length * runs);
        basis = `recorded ${recorded.runId} medians (live will differ; tokens are chars/4 estimates)`;
      } else {
        const promptTokens = tasks.reduce((s, t) => {
          const sc = buildScaffold(t, profile);
          return s + Math.ceil((sc.system.length + sc.user.length) / 4);
        }, 0);
        estTokens = promptTokens * runs * 4; // prompt re-sent across loop steps; labelled rough
        estWallMs = 0;
        basis = "scaffold prompt sizes ×4 loop factor (no recorded summary for this cell yet)";
      }
      cells.push({
        suite,
        profileId: leg.profileId,
        model: leg.model,
        runs,
        tasks: tasks.length,
        estTokens,
        estWallMs,
        estimateBasis: basis,
        command: `ra bench run --suite ${suite} --model ${leg.model} ${leg.profileId === "generic" ? "--generic" : `--profile ${leg.profileId}`} --runs ${runs} --live`,
      });
    }
  }
  return {
    scaffoldVersion: SCAFFOLD_VERSION,
    cells,
    totalEstTokens: cells.reduce((s, c) => s + c.estTokens, 0),
    instructions: [
      "Endpoint: https://ia.feverdream.cloud/v1 (OpenAI-compatible). Configure it as an RA provider block with the bearer token referenced via {env:...} templating — the token itself comes from the Secure Vault, never from chat or files.",
      "Map each served model id to its profile first: `ra harness resolve <model-id>` (exact/alias/inferred). A profile tunes only from a live full-suite run under its own id; inferred profiles stay provisional until a registry profile exists.",
      "Served-id wire contract (P6.1): cells send feverdream/<served-alias> on the wire (SERVED_MODEL_FOR_PROFILE); the forced profile only shapes the harness, and bench live pins the model (no mid-cell swap). Gateway-local models (qwen/bonsai/tsdata) can be slow/cold — bench allows a 10-minute chat leash and retries typed 429s; lane pacing still gates the wave. tsdata-qwen3.8 route is BROKEN (gateway: model 'qwen3.8' does not exist) — use qwen38-super.",
      "Run order: local set first (free), then cheap hosted, then frontier. The generic leg runs once per suite as the constant-scaffold control every tuned profile must beat.",
      "Each cell writes JSONL + summary under benchmarks/runs/ and applies tuned transitions with provenance (suite, date, endpoint, scaffold version). Publish the table in benchmarks/RESULTS.md — never bare numbers.",
      "Budget guard: add --budget <usd> per cell; the runner stops before exceeding it and exits 5.",
    ],
  };
}
