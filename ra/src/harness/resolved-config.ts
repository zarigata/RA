// Resolved-config instrumentation + stage timings (P10.3, director
// order 2026-12-16; source: docs/muse/HARNESS-REGRESSION-P0.md item 2).
//
// P10.1/P10.2 made selection and promotion evidence-gated, but the
// configs being compared were still described by assumption: nobody
// could diff the fully resolved generic vs profile config at the same
// served model, and bench rows carried one wallMs with no stage
// breakdown. This module is the instrumentation core:
//
// - `buildResolvedConfig` snapshots the fully resolved config that
//   will actually run (system-prompt size, context allocation, tools
//   + edit dialect, reasoning effort as applied to the wire, sampling,
//   review/retry policy, token/output limits, time budget, routing,
//   completion criteria) with secrets and endpoints REDACTED — the
//   snapshot is safe to stamp into bench summaries, logs and CLI
//   output. Unknown facts stay absent/null, never invented (P7:
//   evidence before confidence, no simulated metrics).
// - `diffResolvedConfigs` identifies differences from the snapshots
//   (traces), not from assumptions about what a profile "should" do.
// - `StageTimer` records measured stage timings only (queue, TTFT,
//   generation, tool, verification, retry). A stage that never ran
//   is absent from the snapshot — absent is not 0.
// - Usage provenance + final independent test result records ride
//   beside the timings so a row says where its numbers came from and
//   who judged it.
//
// Consumers: `ra harness config` / `config-diff` (CLI), bench meta /
// summary / row stamping (bench/run.ts), the agent run seam
// (agent.ts caller-owned StageTimer, like repairTotals).

import type { StationarityBound } from "../stationarity.ts";
import { createHash } from "node:crypto";
import type { CompactionPolicyKind } from "../compaction.ts";
import { redact } from "../../../anubis/src/redact.ts";
import { outputReserve } from "../../../anubis/src/context-limits.ts";
import { anthropicSentMaxTokens, providerThinkingBudgetTokens, validThinkingBudget } from "../../../anubis/src/thinking-budget.ts";
import { genericProfile, type HarnessProfile } from "./matrix.ts";
import { runtimeFeatureRequirements } from "./runtime-features.ts";
import { profileFingerprint, type HarnessSelection } from "./selector.ts";
import {
  completionRepairBound,
  effectiveWindowTokens,
  effortFor,
  providerEffortParams,
  providerKindForProfile,
  transientRetriesFor,
  type EffortDecision,
  type UserEffort,
} from "./wiring.ts";

export const RESOLVED_CONFIG_SCHEMA = 1;

/** Compaction policy kinds a caller can record (P11.3). Single
 * source in compaction.ts, where the live loop enforces them. */
export { COMPACTION_POLICY_KINDS, type CompactionPolicyKind } from "../compaction.ts";
/** Reasoning-in-history modes a caller can record (P11.3/P11.4).
 * Single source in reasoning-history.ts, where the live loop
 * enforces them. */
export { REASONING_IN_HISTORY_MODES, type ReasoningInHistory } from "../reasoning-history.ts";
import type { ReasoningInHistory } from "../reasoning-history.ts";

// ---------------------------------------------------------------- redaction

const MAX_FIELD_CHARS = 300;

// W1-m resolved-config entry bounds (2026-12-25): this layer stamps
// snapshots/rows from caller + profile + selection shapes, yet junk
// threw raw TypeErrors (null input/profile, string lists, cyclic
// diffs, junk behaviour/median/usage/final inputs), NaN/huge/negative
// numerics stamped raw, hostile routing/selection/source/status
// strings rode whole, StageTimer totals overflowed to Infinity, and
// the scrub URL regex backtracked ~22s on a 200k blob. Caps mirror
// validateProfile (window/budget 1..1e8, temperature 0..2, repair
// 0..5, retry 1..10, compaction/tool-output ranges) and prior W1-m
// slices; valid input is byte-identical. Junk degrades to bounded
// defaults / null / "unknown" — never invented facts.
export const RESOLVED_TOKENS_MAX = 100_000_000;
export const RESOLVED_TIMEOUT_MS_MAX = 604_800_000; // 7 days, PROVISIONAL
export const RESOLVED_STEPS_MAX = 100_000;
export const RESOLVED_CAP_TOKENS_MAX = 1_000_000_000_000;
export const RESOLVED_CAP_USD_MAX = 1_000_000_000;
export const RESOLVED_STAGE_MS_MAX = 604_800_000;
export const RESOLVED_STAGE_CALLS_MAX = 1_000_000;
export const RESOLVED_CHECKS_MAX = 100_000;
export const RESOLVED_DIFF_ROWS_MAX = 1_000;
const RESOLVED_DIFF_DEPTH_MAX = 32;
const robj = (v: unknown): Record<string, any> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : {};
function safeProfile(profile: unknown): HarnessProfile {
  return profile && typeof profile === "object" && !Array.isArray(profile)
    ? (profile as HarnessProfile) : genericProfile();
}
function clampNum(v: unknown, lo: number, hi: number, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
}
function clampInt(v: unknown, lo: number, hi: number, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.min(hi, Math.max(lo, Math.floor(v))) : fallback;
}
function boundedPositive(v: unknown, max: number): number | null {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(v, max) : null;
}
function enumOr<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

/**
 * Scrub one string destined for a config snapshot / row / CLI print:
 * URLs and host:port endpoints, bearer/api-key/password assignments,
 * known secret shapes (anubis redact), and long opaque blobs never
 * survive. Model ids, profile ids and plain prose pass through
 * (length-capped). This is defence in depth — builders never accept
 * credential fields at all; scrubbing covers free-text fields
 * (selection reason, served model id, failed check names) that a
 * hostile or careless caller could stuff with an endpoint or key.
 */
export function scrubConfigString(input: unknown): string {
  let s: string;
  try {
    s = typeof input === "string" ? input : String(input ?? "");
  } catch {
    return ""; // hostile toString/Symbol.toPrimitive: nothing safe to stamp
  }
  // URLs first: scheme://anything (host, port, path, query) is an
  // endpoint. Scheme length bounded (real schemes are short): the
  // unbounded class backtracked quadratically on long blobs.
  s = s.replace(/[a-z][a-z0-9+.-]{0,31}:\/\/[^\s"'<>]+/gi, "[endpoint redacted]");
  // Bare host:port (incl. IPs) — an endpoint even without a scheme.
  s = s.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, "[endpoint redacted]");
  // Label/count bounds mirror DNS limits; unbounded repetitions
  // backtracked on dotted junk. Over-long hosts still redact their
  // trailing labels + port.
  s = s.replace(/\b[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){1,8}:\d{2,5}\b/gi, "[endpoint redacted]");
  // Credential assignments and bearer tokens.
  s = s.replace(/\b(api[_-]?key|access[_-]?token|auth[_-]?token|password|passwd|secret|credential)s?\b\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]");
  s = s.replace(/\bbearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, "bearer [redacted]");
  // Known secret shapes (sk-…, ghp_…, AKIA…, private keys, …).
  s = redact(s).text.replace(/__VIBEGUARD_\d+__/g, "[redacted]");
  // Long opaque blobs (hex/base64-ish) that are not our 16-hex fingerprints.
  s = s.replace(/\b[A-Za-z0-9+/=_-]{48,}\b/g, "[redacted]");
  if (s.length > MAX_FIELD_CHARS) s = `${s.slice(0, MAX_FIELD_CHARS)}…[truncated]`;
  return s;
}

function scrubList(xs: readonly string[] | undefined, cap = 64): string[] {
  if (!Array.isArray(xs)) return [];
  return xs.slice(0, cap).map((x) => scrubConfigString(x));
}

function finiteOrNull(n: unknown): number | null {
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

// ------------------------------------------------------------ resolved config

export interface ResolvedConfig {
  schema: typeof RESOLVED_CONFIG_SCHEMA;
  /** Served model id the config was resolved for (scrubbed). */
  servedModel: string;
  /** Profile actually in force. */
  profileId: string;
  /** Candidate the P10.1 selector judged (== profileId when kept/forced). */
  candidateId: string;
  selected: "generic" | "profile";
  experimental: boolean;
  selectionReason: string;
  /** Behaviour fingerprint of the profile in force (selector.ts). */
  fingerprint: string;
  /** Fingerprint of the candidate, when it differs from the profile in force. */
  candidateFingerprint?: string;
  tier: string;
  family: string;
  /** Dated checkpoint tag when known; absent = unknown, never invented. */
  checkpoint?: string;
  systemPrompt: {
    /** What was measured: the profile-derived tool-hint section, a
     * caller-provided full prompt, or nothing (absent). The full run
     * prompt also carries role/project sections that are NOT
     * profile-derived — labelling the source keeps the number honest. */
    source: "tool-hint" | "provided" | "absent";
    chars: number | null;
    /** chars/4 estimate, labelled as such wherever shown. */
    estTokens: number | null;
    /** sha256 prefix of the measured text; the text itself never stamps. */
    sha256: string | null;
  };
  context: {
    windowTokens: number;
    budgetTokens: number;
    /** Ledger window after profile cap, when a usable window is known. */
    effectiveWindowTokens: number | null;
    /** Served window read from the local host at bind (context-floor
     * assertion); null = not read / cloud / host does not say. */
    servedContextTokens: number | null;
    /** Where the served read came from; null when not read. */
    servedContextSource: string | null;
    /** Local context-floor verdict at bind; null when not assessed. */
    localFloorVerdict: string | null;
    /** Runtime features the profile requires to run undegraded on a
     * local serve (ROADMAP 796); empty = none known. */
    requiredRuntimeFeatures: string[];
    /** Required features with no operator verification recorded —
     * a stock local runtime may silently degrade these. */
    unverifiedRuntimeFeatures: string[];
    outputReserveTokens: number;
    pressure: { low: number; critical: number };
    compaction: { thresholdFrac: number; verbatimTail: number; reinjectFiles: number };
    toolOutput: { headTailChars: number; errorContextLines: number };
  };
  tools: {
    /** Tool verbs advertised/allowed, when the caller knows them. */
    verbs: string[];
    toolCallFormat: string;
    repair: string;
    maxRepairAttempts: number;
    editFormat: string;
    promptStyle: string;
  };
  reasoning: {
    profileLevel: string;
    /** Effort decision after role floors / user override / ceiling. */
    effortLevel: string;
    effortLabel: string;
    /** How the effort maps onto the wire (provider params label). */
    applied: string;
    supported: boolean;
    clampedByCeiling: boolean;
    /** ROADMAP 628 effort knee, when the profile carries sweep evidence. */
    knee?: { level: string; evidence: string; applied: boolean; usdPerTaskAtKnee?: number; usdPerTaskAtRequested?: number };
  };
  sampling: {
    temperature: number;
    source: "profile" | "agent-file" | "override";
  };
  reviewRetry: {
    selfReview: string;
    maxAttempts: number;
    transientRetries: number;
    completionRepairBound: number;
  };
  limits: {
    maxSteps: number | null;
    /** Output-token cap when one is actually sent; null = provider default. */
    maxOutputTokens: number | null;
    chatTimeoutMs: number | null;
    runTimeoutMs: number | null;
    taskTimeoutMs: number | null;
  };
  routing: {
    /** Wire model pinned for the whole run (bench cells). */
    pinned: boolean;
    fallbackAllowed: boolean;
    capabilityRouter: boolean;
    /** Endpoint CLASS only — never a host. */
    endpointClass: "local" | "cloud" | "recorded" | "unknown";
  };
  completion: {
    criteria: string[];
  };
  /**
   * Settings-record parity (P11.4, HF Harness Leaderboard
   * docs/harness-settings.md shape): the fields a board settings
   * record carries that the sections above did not name — whether
   * context/output limits were GIVEN to the harness or assumed by
   * it, compaction policy kind, sampling beyond temperature,
   * disabled features, permissions, and loop caps. Only NEW facts
   * live here (no value duplicates an existing section, so a
   * one-variable diff still moves exactly its declared fields);
   * unknown facts stay null/"unknown"/"not-recorded", never
   * invented. External board numbers are theirs, never RA results.
   */
  settings: {
    contextLimits: {
      /** "given" = caller/board told the harness the real window;
       * "profile-assumed" = profile default, nobody verified it. */
      windowSource: "given" | "profile-assumed";
      givenWindowTokens: number | null;
      /** "given" = a caller/board output cap was set;
       * "wire-default" = no caller cap, but the wire itself always
       * sends one (Anthropic max_tokens is required — P11.4 residual);
       * "not-sent-provider-default" = no cap sent, provider decides. */
      outputSource: "given" | "wire-default" | "not-sent-provider-default";
      givenOutputTokens: number | null;
      /** Output cap actually sent on the wire, when known: the given
       * cap, or the Anthropic wire default (thinking-budget companion
       * when a budget rides). Null = none sent / wire not recorded. */
      sentOutputTokens: number | null;
    };
    compactionPolicy: {
      /** Policy kind (P11.3 Lens deltas): "auto-threshold" = summary
       * compaction at the profile threshold (RA default); "none" = no
       * compaction (mini-swe fragment; critical-pressure checkpoint
       * still guards); "prune" = prune old tool outputs at the same
       * triggers, no summary compaction (opencode-inspired fragment).
       * Caller-recorded when given, else derived from the profile
       * threshold; numbers stay in context.compaction (not duplicated
       * here). Enforced live by the agent loop when passed as the
       * runTaskAgent compactionPolicy option (opt-in; unset = the
       * auto-threshold default). */
      kind: "auto-threshold" | "none" | "prune" | "none-recorded";
      trigger: "fraction-of-context-budget" | "never" | "unknown";
      /** Model that summarises, when recorded; null = not recorded. */
      summaryModel: string | null;
    };
    /** Reasoning-in-history (P11.3/P11.4): whether model reasoning
     * text is kept in the history sent on later turns ("keep",
     * claude-code fragment) or stripped ("strip"). "not-recorded"
     * when the caller does not know — never assumed. Enforced live
     * by the agent loop when passed as the runTaskAgent
     * reasoningInHistory option (opt-in; unset = current behaviour,
     * recorded here as not-recorded). */
    reasoningInHistory: "keep" | "strip" | "not-recorded";
    /** Stationarity guard bound (P11.3 grok-build delta): integer
     * identical-step bound in force, "off" = trigger disabled
     * (also derives disabledFeatures "stationarity"), or
     * "not-recorded" when the caller did not opt in — the tracker
     * default (8) then applies but interventions follow the
     * intelligence-block gating, so stamping 8 would overclaim.
     * Enforced live via the runTaskAgent stationarity option. */
    stationarity: number | "off" | "not-recorded";
    samplingExtra: {
      topP: number | null;
      topK: number | null;
      seed: number | null;
    };
    /** Features known OFF for this run (derived only from known
     * facts + caller list; unknown verb list derives nothing). */
    disabledFeatures: string[];
    permissions: {
      approval: string;
      sandbox: string;
      network: string;
    };
    loopBounds: {
      maxStepsSource: "given" | "not-recorded";
      tokenCapTokens: number | null;
      costCapUsd: number | null;
      capsSource: "given" | "not-recorded";
    };
  };
}

export interface ResolvedConfigInput {
  servedModel: string;
  profile: HarnessProfile;
  /** P10.1 selection record; absent = forced/inspected profile. */
  selection?: HarnessSelection;
  /** Measured prompt text (tool-hint section or full prompt). The text
   * itself is hashed + counted, never stored in the snapshot. */
  systemPromptText?: string;
  systemPromptSource?: "tool-hint" | "provided";
  toolVerbs?: readonly string[];
  /** Role for the effort decision (default: builder/volume). */
  role?: string;
  userEffort?: UserEffort;
  effortCeiling?: EffortDecision["level"];
  /** Wire kind for effort mapping; default derived from the profile. */
  providerKind?: string;
  temperature?: number;
  temperatureSource?: ResolvedConfig["sampling"]["source"];
  /** Usable (server-clamped) window, when probed. */
  usableWindowTokens?: number;
  /** Served window read from the local host at bind, when read. */
  servedContextTokens?: number | null;
  servedContextSource?: string;
  /** Local context-floor verdict at bind, when assessed. */
  localFloorVerdict?: string;
  /** Operator-verified runtime features (ROADMAP 796); absent =
   * none recorded, so required features stamp as unverified. */
  verifiedRuntimeFeatures?: readonly string[];
  maxSteps?: number;
  maxOutputTokens?: number;
  chatTimeoutMs?: number;
  runTimeoutMs?: number;
  taskTimeoutMs?: number;
  routing?: Partial<ResolvedConfig["routing"]>;
  completionCriteria?: readonly string[];
  // P11.4 settings-record inputs. All optional; absent = not
  // recorded (null/unknown in the snapshot), never assumed.
  /** Real context window given to the harness (board/caller). */
  givenContextTokens?: number;
  /** Longest reply given to the harness (board/caller). */
  givenOutputTokens?: number;
  /** Wire kind the caller KNOWS the run rides (e.g. "anthropic" for
   * a claude/* model — pickClientForModel routes those to the native
   * Messages client, which always sends max_tokens). Absent = wire
   * not recorded; profile family alone never derives a sent cap (a
   * Claude profile behind an OpenAI-compat gateway sends none). */
  outputWireKind?: string;
  /** Provider-config thinking budget the caller KNOWS is in force for
   * this model (provider.claude thinking). Only rides when no effort
   * budget does — per-call effort wins on the wire, config is the
   * fallback. Absent/hostile = not recorded. */
  providerThinkingBudgetTokens?: number;
  compactionSummaryModel?: string;
  /** Compaction policy kind in force (P11.3); absent = derived. */
  compactionPolicy?: CompactionPolicyKind;
  /** Reasoning-in-history mode in force (P11.3/P11.4); absent =
   * not recorded. */
  reasoningInHistory?: ReasoningInHistory;
  /** Stationarity bound in force (P11.3); absent = not recorded. */
  stationarity?: StationarityBound;
  topP?: number;
  topK?: number;
  seed?: number;
  disabledFeatures?: readonly string[];
  permissions?: { approval?: string; sandbox?: string; network?: string };
  tokenCapTokens?: number;
  costCapUsd?: number;
}

// ------------------------------------------------- config-derived inputs

/** Structural slice of RaConfig the settings record can read. Values
 * are `unknown`: config JSON is user/hostile input, never trusted. */
export interface RaConfigSettingsSource {
  permission?: { mode?: unknown } | null;
  sandbox?: { mode?: unknown; network?: unknown } | null;
  budget?: { session_usd?: unknown } | null;
  intelligence?: { budgets?: { session_tokens?: unknown } | null } | null;
  agent_limits?: { timeout_ms?: unknown } | null;
  airgap?: unknown;
  provider?: unknown;
}

const APPROVAL_MODES = ["ask", "auto", "read-only", "plan"] as const;
const SANDBOX_MODES = ["workspace-write", "read-only", "off"] as const;
const NETWORK_MODES = ["deny", "allow"] as const;

/**
 * P11.4 residual: the settings inputs a caller can honestly read off
 * the loaded RA config — permissions/caps/timeout actually in force
 * for a run from this config, including the runtime defaults when a
 * field is absent (approval broker defaults to "ask", sandbox to
 * "workspace-write" with network "deny"; sandbox mode "off" allows
 * network). A present-but-invalid sandbox/network value is OMITTED
 * (stays "unknown"): the runtime refuses or reinterprets it, so
 * stamping the default would be inventing. An invalid approval mode
 * stamps "ask" because brokerFromConfig coerces it there — that IS
 * the mode in force. Caps/timeout stamp only when positive finite.
 * Only the RA_SANDBOX env override is read from `env` (it outranks
 * config in sandbox.ts); no other env value can reach a snapshot.
 */
export function settingsInputsFromRaConfig(
  config: RaConfigSettingsSource | null | undefined,
  env: Record<string, string | undefined> = {},
  model?: string,
): Pick<ResolvedConfigInput, "permissions" | "costCapUsd" | "tokenCapTokens" | "runTimeoutMs" | "providerThinkingBudgetTokens"> {
  const cfg = robj(config) as RaConfigSettingsSource;
  env = robj(env) as Record<string, string | undefined>;
  const approvalRaw = cfg.permission?.mode;
  const approval = (APPROVAL_MODES as readonly unknown[]).includes(approvalRaw)
    ? (approvalRaw as string)
    : "ask";
  const envSandbox = env.RA_SANDBOX;
  const sandboxRaw = envSandbox !== undefined && envSandbox !== "" ? envSandbox : cfg.sandbox?.mode;
  const sandbox = sandboxRaw === undefined
    ? "workspace-write"
    : (SANDBOX_MODES as readonly unknown[]).includes(sandboxRaw)
      ? (sandboxRaw as string)
      : undefined;
  const networkRaw = cfg.sandbox?.network;
  const network = cfg.airgap === true
    ? "airgap"
    : networkRaw === undefined
      ? (sandbox === "off" ? "allow" : "deny")
      : (NETWORK_MODES as readonly unknown[]).includes(networkRaw)
        ? (networkRaw as string)
        : undefined;
  const costCapUsd = boundedPositive(cfg.budget?.session_usd, RESOLVED_CAP_USD_MAX);
  // Token cap in force (P11.4 residual): intelligence.budgets
  // .session_tokens is armed on the provider gateway by
  // installIntelligencePolicy at every production entry point, so a
  // run from this config stops at it — session scope mirrors the
  // session_usd cost cap above (PROVISIONAL: task/daily/monthly
  // token caps stay unstamped, one loop-bound field). Hostile or
  // non-object shapes stamp nothing; resolveIntelligence refuses
  // invalid budgets at run entry, so an invalid value is never the
  // cap in force.
  const budgetsRaw = cfg.intelligence?.budgets;
  const tokenCapTokens = budgetsRaw && typeof budgetsRaw === "object" && !Array.isArray(budgetsRaw)
    ? boundedPositive(budgetsRaw.session_tokens, RESOLVED_CAP_TOKENS_MAX)
    : null;
  const runTimeoutMs = boundedPositive(cfg.agent_limits?.timeout_ms, RESOLVED_TIMEOUT_MS_MAX);
  // Provider-config thinking for THIS model, when the caller names
  // one: the budget a claude/* run from this config would ride when
  // no effort budget overrides it. Only the valid number stamps —
  // provider names/keys/endpoints never reach the snapshot.
  const providerThinking = typeof model === "string" && model ? providerThinkingBudgetTokens(cfg.provider, model) : null;
  return {
    ...(providerThinking !== null ? { providerThinkingBudgetTokens: providerThinking } : {}),
    permissions: {
      approval,
      ...(sandbox !== undefined ? { sandbox } : {}),
      ...(network !== undefined ? { network } : {}),
    },
    ...(costCapUsd !== null ? { costCapUsd } : {}),
    ...(tokenCapTokens !== null ? { tokenCapTokens } : {}),
    ...(runTimeoutMs !== null ? { runTimeoutMs } : {}),
  };
}

/**
 * Snapshot the fully resolved config for (served model, profile).
 * Pure: every derived value comes from the same wiring functions the
 * runner enforces (effortFor/providerEffortParams/effectiveWindowTokens/
 * transientRetriesFor/completionRepairBound), so the snapshot cannot
 * drift from enforcement. Facts the caller does not know stay null.
 */
export function buildResolvedConfig(input: ResolvedConfigInput): ResolvedConfig {
  input = robj(input) as ResolvedConfigInput;
  const p = safeProfile(input.profile);
  const sel = input.selection && typeof input.selection === "object" && !Array.isArray(input.selection)
    ? input.selection : undefined;
  const effort = effortFor(p, input.role ?? "builder", input.userEffort, input.effortCeiling);
  const applied = providerEffortParams(effort, input.providerKind ?? providerKindForProfile(p));
  const promptText = typeof input.systemPromptText === "string" ? input.systemPromptText : undefined;
  const fingerprint = profileFingerprint(p);
  const candidateFingerprint = sel ? sel.fingerprint : undefined;
  const criteria = Array.isArray(input.completionCriteria) ? input.completionCriteria : defaultCompletionCriteria(p);
  const verifiedFeatureSet = new Set(
    (Array.isArray(input.verifiedRuntimeFeatures) ? input.verifiedRuntimeFeatures : [])
      .slice(0, 1_000).filter((x): x is string => typeof x === "string"),
  );
  const temperature = typeof input.temperature === "number" && Number.isFinite(input.temperature)
    ? Math.min(2, Math.max(0, input.temperature))
    : clampNum(p.temperature, 0, 2, 0.2);
  return {
    schema: RESOLVED_CONFIG_SCHEMA,
    servedModel: scrubConfigString(input.servedModel),
    profileId: scrubConfigString(p.id),
    candidateId: scrubConfigString(sel?.candidateId ?? p.id),
    selected: enumOr(sel?.selected, ["generic", "profile"] as const, p.id === "generic" ? "generic" : "profile"),
    experimental: typeof sel?.experimental === "boolean" ? sel.experimental : false,
    selectionReason: scrubConfigString(sel?.reason ?? "profile inspected directly (no selector decision)"),
    fingerprint,
    ...(candidateFingerprint && candidateFingerprint !== fingerprint
      ? { candidateFingerprint: scrubConfigString(candidateFingerprint) } : {}),
    tier: scrubConfigString(p.tier),
    family: scrubConfigString(p.family),
    ...(robj(p.checkpoint).tag ? { checkpoint: scrubConfigString(robj(p.checkpoint).tag) } : {}),
    systemPrompt: promptText === undefined
      ? { source: "absent", chars: null, estTokens: null, sha256: null }
      : {
          source: enumOr(input.systemPromptSource, ["tool-hint", "provided"] as const, "provided"),
          chars: promptText.length,
          estTokens: Math.ceil(promptText.length / 4),
          sha256: createHash("sha256").update(promptText).digest("hex").slice(0, 16),
        },
    context: {
      windowTokens: clampNum(p.contextWindow, 1, RESOLVED_TOKENS_MAX, 256_000),
      budgetTokens: clampNum(p.contextBudget, 1, RESOLVED_TOKENS_MAX, 160_000),
      effectiveWindowTokens: boundedPositive(input.usableWindowTokens, RESOLVED_TOKENS_MAX) !== null
        ? effectiveWindowTokens(p, input.usableWindowTokens!)
        : null,
      servedContextTokens: boundedPositive(input.servedContextTokens, RESOLVED_TOKENS_MAX),
      servedContextSource: input.servedContextSource ? scrubConfigString(input.servedContextSource) : null,
      localFloorVerdict: input.localFloorVerdict ? scrubConfigString(input.localFloorVerdict) : null,
      // Requirements belong to the served weights (candidate), not
      // the selected harness: generic-default selection must not
      // mask a degraded-load hazard (ROADMAP 796). Union both.
      requiredRuntimeFeatures: [...new Set([
        ...runtimeFeatureRequirements(p).map((row) => row.feature),
        ...runtimeFeatureRequirements(sel?.candidate).map((row) => row.feature),
      ])],
      unverifiedRuntimeFeatures: [...new Set([
        ...runtimeFeatureRequirements(p).map((row) => row.feature),
        ...runtimeFeatureRequirements(sel?.candidate).map((row) => row.feature),
      ])].filter((feature) => !verifiedFeatureSet.has(feature)),
      outputReserveTokens: outputReserve(clampNum(p.contextBudget, 1, RESOLVED_TOKENS_MAX, 160_000)),
      pressure: {
        low: clampNum(robj(p.pressure).low, 0.01, 1, 0.7),
        critical: clampNum(robj(p.pressure).critical, 0.01, 1, 0.9),
      },
      compaction: {
        thresholdFrac: clampNum(robj(p.compaction).thresholdFrac, 0.01, 1, 0.4),
        verbatimTail: clampInt(robj(p.compaction).verbatimTail, 2, 32, 8),
        reinjectFiles: clampInt(robj(p.compaction).reinjectFiles, 0, 10, 5),
      },
      toolOutput: {
        headTailChars: clampNum(robj(p.toolOutput).headTailChars, 1_000, 100_000, 12_000),
        errorContextLines: clampInt(robj(p.toolOutput).errorContextLines, 0, 5, 2),
      },
    },
    tools: {
      verbs: scrubList(input.toolVerbs),
      toolCallFormat: scrubConfigString(robj(p.toolCall).format),
      repair: scrubConfigString(robj(p.toolCall).repair),
      maxRepairAttempts: clampInt(robj(p.toolCall).maxRepairAttempts, 0, 5, 2),
      editFormat: scrubConfigString(p.editFormat),
      promptStyle: scrubConfigString(p.promptStyle),
    },
    reasoning: {
      profileLevel: scrubConfigString(p.reasoning),
      effortLevel: effort.level,
      effortLabel: scrubConfigString(effort.label),
      applied: scrubConfigString(applied.label),
      supported: applied.supported,
      clampedByCeiling: effort.clampedByCeiling,
      ...(effort.knee ? { knee: effort.knee } : {}),
    },
    sampling: {
      temperature,
      source: enumOr(input.temperatureSource, ["profile", "agent-file", "override"] as const,
        typeof input.temperature === "number" && Number.isFinite(input.temperature) ? "override" : "profile"),
    },
    reviewRetry: {
      selfReview: scrubConfigString(robj(p.retry).selfReview),
      maxAttempts: clampInt(robj(p.retry).maxAttempts, 1, 10, 3),
      transientRetries: transientRetriesFor(p),
      completionRepairBound: completionRepairBound(p),
    },
    limits: {
      maxSteps: boundedPositive(input.maxSteps, RESOLVED_STEPS_MAX),
      maxOutputTokens: boundedPositive(input.maxOutputTokens, RESOLVED_TOKENS_MAX),
      chatTimeoutMs: boundedPositive(input.chatTimeoutMs, RESOLVED_TIMEOUT_MS_MAX),
      runTimeoutMs: boundedPositive(input.runTimeoutMs, RESOLVED_TIMEOUT_MS_MAX),
      taskTimeoutMs: boundedPositive(input.taskTimeoutMs, RESOLVED_TIMEOUT_MS_MAX),
    },
    routing: {
      pinned: typeof input.routing?.pinned === "boolean" ? input.routing.pinned : false,
      fallbackAllowed: typeof input.routing?.fallbackAllowed === "boolean" ? input.routing.fallbackAllowed : true,
      capabilityRouter: typeof input.routing?.capabilityRouter === "boolean" ? input.routing.capabilityRouter : false,
      endpointClass: enumOr(input.routing?.endpointClass,
        ["local", "cloud", "recorded", "unknown"] as const, "unknown"),
    },
    completion: { criteria: scrubList(criteria, 16) },
    settings: buildSettingsRecord(input, p, effort),
  };
}

/** P11.4 settings record: derived only from known facts. Invalid
 * numeric inputs (NaN/Infinity/negative/out-of-range) become null —
 * a hostile caller cannot stamp a plausible-looking limit. */
function buildSettingsRecord(
  input: ResolvedConfigInput,
  p: HarnessProfile,
  effort?: EffortDecision,
): ResolvedConfig["settings"] {
  const givenWindow = boundedPositive(input.givenContextTokens, RESOLVED_TOKENS_MAX)
    ?? boundedPositive(input.usableWindowTokens, RESOLVED_TOKENS_MAX);
  const givenOutput = boundedPositive(input.givenOutputTokens, RESOLVED_TOKENS_MAX)
    ?? boundedPositive(input.maxOutputTokens, RESOLVED_TOKENS_MAX);
  // P11.4 residual: the Anthropic wire REQUIRES max_tokens, so a run
  // the caller knows rides it always sends a cap even with no caller
  // limit — stamping "not-sent" there was false. The sent value is
  // the agent's thinking-budget companion (budget + default headroom)
  // when an effort budget rides, else the client default. Only an
  // explicitly recorded wire derives this; the wire string itself
  // never stamps (enum + number only, hostile input cannot leak).
  const wire = typeof input.outputWireKind === "string" ? input.outputWireKind.toLowerCase().slice(0, 64) : "";
  const anthropicWire = wire.includes("anthropic") || wire.includes("claude");
  // Budget from the effort decision ON THE RECORDED WIRE (the agent
  // maps effort by live wire kind, not profile family — a generic
  // profile on a claude/* model still rides a thinking budget).
  const thinking = anthropicWire && effort
    ? providerEffortParams(effort, "anthropic").params.thinking as { budget_tokens?: unknown } | undefined
    : undefined;
  const effortThinkingBudget = validThinkingBudget(thinking?.budget_tokens);
  // Provider-config thinking is the wire fallback when no effort
  // budget rides (client: per-call override > config). Stamping only
  // the effort companion understated the sent cap for config-thinking
  // runs — and pre-companion-fix those runs crashed at build when
  // the config budget reached the bare default.
  const thinkingBudget = effortThinkingBudget ?? validThinkingBudget(input.providerThinkingBudgetTokens);
  const wireSentOutput = anthropicWire
    ? anthropicSentMaxTokens({ thinkingBudget: thinkingBudget ?? undefined })
    : null;
  const disabled = new Set<string>(scrubList(input.disabledFeatures, 32).filter(Boolean));
  if (robj(p.retry).selfReview === "none") disabled.add("self-review");
  if (Array.isArray(input.toolVerbs) && !input.toolVerbs.includes("task")) disabled.add("delegation");
  // P11.3 policy kinds: only the known vocabulary stamps; a hostile
  // or mistyped kind falls back to the profile-derived record.
  const policyKind = input.compactionPolicy === "none" || input.compactionPolicy === "prune" || input.compactionPolicy === "auto-threshold"
    ? input.compactionPolicy
    : clampNum(robj(p.compaction).thresholdFrac, 0, 1, 0) > 0 ? "auto-threshold" : "none-recorded";
  if (policyKind === "none") disabled.add("compaction");
  // P11.3 stationarity: only the known vocabulary stamps; hostile
  // input stays not-recorded, "off" derives the disabled feature.
  const stationarity = input.stationarity === "off"
    || (typeof input.stationarity === "number" && Number.isInteger(input.stationarity)
      && input.stationarity >= 2 && input.stationarity <= 256)
    ? input.stationarity
    : "not-recorded" as const;
  if (stationarity === "off") disabled.add("stationarity");
  const perm = (v: string | undefined) => {
    const s = v === undefined ? "" : scrubConfigString(v).trim();
    return s ? s : "unknown";
  };
  const tokenCap = boundedPositive(input.tokenCapTokens, RESOLVED_CAP_TOKENS_MAX);
  const costCap = boundedPositive(input.costCapUsd, RESOLVED_CAP_USD_MAX);
  return {
    contextLimits: {
      windowSource: givenWindow !== null ? "given" : "profile-assumed",
      givenWindowTokens: givenWindow,
      outputSource: givenOutput !== null ? "given"
        : wireSentOutput !== null ? "wire-default"
        : "not-sent-provider-default",
      givenOutputTokens: givenOutput,
      sentOutputTokens: givenOutput ?? wireSentOutput,
    },
    compactionPolicy: {
      kind: policyKind,
      trigger: policyKind === "none" ? "never"
        : policyKind === "none-recorded" ? "unknown"
        : "fraction-of-context-budget",
      summaryModel: input.compactionSummaryModel ? scrubConfigString(input.compactionSummaryModel) : null,
    },
    reasoningInHistory: input.reasoningInHistory === "keep" || input.reasoningInHistory === "strip"
      ? input.reasoningInHistory
      : "not-recorded",
    stationarity,
    samplingExtra: {
      topP: typeof input.topP === "number" && Number.isFinite(input.topP) && input.topP >= 0 && input.topP <= 1 ? input.topP : null,
      topK: typeof input.topK === "number" && Number.isInteger(input.topK) && input.topK > 0
        ? Math.min(input.topK, 1_000_000) : null,
      seed: typeof input.seed === "number" && Number.isSafeInteger(input.seed) ? input.seed : null,
    },
    disabledFeatures: [...disabled].sort().slice(0, 32),
    permissions: {
      approval: perm(robj(input.permissions).approval),
      sandbox: perm(robj(input.permissions).sandbox),
      network: perm(robj(input.permissions).network),
    },
    loopBounds: {
      maxStepsSource: boundedPositive(input.maxSteps, RESOLVED_STEPS_MAX) !== null ? "given" : "not-recorded",
      tokenCapTokens: tokenCap,
      costCapUsd: costCap,
      capsSource: tokenCap !== null || costCap !== null ? "given" : "not-recorded",
    },
  };
}

/** Completion criteria the runner actually enforces for this profile. */
export function defaultCompletionCriteria(p: HarnessProfile): string[] {
  p = safeProfile(p);
  const out = ["DONE verb with summary ends the run"];
  if (robj(p.retry).selfReview === "always") out.push("one self-review turn after any mutation before DONE is accepted");
  else if (robj(p.retry).selfReview === "on-failure") out.push("one self-review turn after any tool error before DONE is accepted");
  out.push(`completion-repair nudges bounded at ${completionRepairBound(p)} when a run ends with zero edits`);
  return out;
}

// -------------------------------------------------------------------- diff

export interface ResolvedConfigChange {
  field: string;
  from: unknown;
  to: unknown;
}

function diffLeaf(v: unknown): unknown {
  // Huge/cyclic leaf values stamp as a named marker, never whole.
  if (v === null || typeof v !== "object") {
    return typeof v === "string" && v.length > 4_096 ? `${v.slice(0, 4_096)}…[${v.length} chars]` : v;
  }
  try {
    const json = JSON.stringify(v);
    return json !== undefined && json.length <= 4_096 ? v : `[${Array.isArray(v) ? "array" : "object"} leaf omitted in diff: ${json?.length ?? 0} chars exceeds the 4096-char cap]`;
  } catch {
    return "[cyclic leaf omitted in diff]";
  }
}
function diffValue(field: string, from: unknown, to: unknown, out: ResolvedConfigChange[], depth = 0): void {
  if (out.length >= RESOLVED_DIFF_ROWS_MAX) return;
  if (depth < RESOLVED_DIFF_DEPTH_MAX
    && from !== null && to !== null && typeof from === "object" && typeof to === "object" && !Array.isArray(from) && !Array.isArray(to)) {
    const keys = new Set([...Object.keys(from as object), ...Object.keys(to as object)].slice(0, 1_000));
    for (const k of keys) {
      diffValue(field ? `${field}.${k}` : k, (from as Record<string, unknown>)[k], (to as Record<string, unknown>)[k], out, depth + 1);
      if (out.length >= RESOLVED_DIFF_ROWS_MAX) return;
    }
    return;
  }
  let same: boolean;
  try {
    same = JSON.stringify(from) === JSON.stringify(to);
  } catch {
    same = from === to; // cyclic leaves: identity only, never recurse/throw
  }
  if (!same) out.push({ field, from: diffLeaf(from), to: diffLeaf(to) });
}

/**
 * Field-level diff of two resolved configs (a → b). Identity fields
 * (profile/candidate/selection) are included: a generic-vs-profile
 * diff must name everything that actually differs, and a
 * one-variable ablation must show exactly one behaviour change.
 */
export function diffResolvedConfigs(a: ResolvedConfig, b: ResolvedConfig): ResolvedConfigChange[] {
  const out: ResolvedConfigChange[] = [];
  diffValue("", robj(a), robj(b), out);
  return out;
}

/** Behaviour fields only (excludes identity/selection bookkeeping) —
 * the ablation question: "did exactly one variable move?" */
const IDENTITY_FIELDS = new Set([
  "profileId", "candidateId", "selected", "experimental", "selectionReason",
  "fingerprint", "candidateFingerprint", "tier", "family", "checkpoint",
]);
export function behaviourChanges(changes: ResolvedConfigChange[]): ResolvedConfigChange[] {
  if (!Array.isArray(changes)) return [];
  return changes.filter((c) => c && typeof c === "object" && typeof c.field === "string"
    && !IDENTITY_FIELDS.has(c.field.split(".")[0]!));
}

// -------------------------------------------------------------- stage timings

export const STAGES = ["queue", "ttft", "generation", "tool", "verification", "retry"] as const;
export type Stage = (typeof STAGES)[number];

export interface StageTiming {
  /** Total measured milliseconds in this stage. */
  ms: number;
  /** Number of measured spans summed into ms. */
  calls: number;
}

/** Only measured stages appear. Absent stage = never measured, not 0. */
export type StageTimings = Partial<Record<Stage, StageTiming>>;

/**
 * Accumulates measured stage spans. Caller-owned like repairTotals so
 * a bench lane / run manager can accumulate across continuations and
 * read the snapshot even when the run throws. Clock injectable for
 * tests; default Date.now (wall stage time is the honest unit here).
 */
export class StageTimer {
  private totals = new Map<Stage, StageTiming>();
  private now: () => number;
  constructor(now: () => number = () => Date.now()) {
    this.now = typeof now === "function" ? now : () => Date.now();
  }
  private readClock(): number | null {
    try {
      const t = this.now();
      return typeof t === "number" && Number.isFinite(t) ? t : null;
    } catch {
      return null; // broken clock measures nothing, never throws into the run
    }
  }

  /** Record one measured span. Non-finite/negative spans are refused
   * (a broken clock must not mint a negative stage). */
  add(stage: Stage, ms: number): void {
    if (!(STAGES as readonly string[]).includes(stage)) return;
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return;
    const t = this.totals.get(stage) ?? { ms: 0, calls: 0 };
    t.ms = Math.min(RESOLVED_STAGE_MS_MAX, t.ms + Math.min(ms, RESOLVED_STAGE_MS_MAX));
    t.calls = Math.min(RESOLVED_STAGE_CALLS_MAX, t.calls + 1);
    this.totals.set(stage, t);
  }

  /** Start a span; call the returned function to close it. */
  start(stage: Stage): () => void {
    const t0 = this.readClock();
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      const t1 = this.readClock();
      if (t0 !== null && t1 !== null) this.add(stage, t1 - t0);
    };
  }

  /** Time an async span, recording even when it throws. */
  async time<T>(stage: Stage, fn: () => Promise<T>): Promise<T> {
    const done = this.start(stage);
    try {
      return await fn();
    } finally {
      done();
    }
  }

  /** Time a sync span, recording even when it throws. */
  timeSync<T>(stage: Stage, fn: () => T): T {
    const done = this.start(stage);
    try {
      return fn();
    } finally {
      done();
    }
  }

  /** Snapshot in canonical stage order; unmeasured stages absent. */
  snapshot(): StageTimings {
    const out: StageTimings = {};
    for (const s of STAGES) {
      const t = this.totals.get(s);
      if (t) out[s] = { ms: Math.round(t.ms), calls: t.calls };
    }
    return out;
  }

  get measured(): boolean {
    return this.totals.size > 0;
  }
}

/**
 * Sanitize stage timings read back from disk / another process:
 * unknown stages, non-finite or negative values, and non-integer
 * call counts are dropped, never repaired into plausible numbers.
 */
export function sanitizeStageTimings(raw: unknown): StageTimings {
  const out: StageTimings = {};
  if (!raw || typeof raw !== "object") return out;
  for (const s of STAGES) {
    const v = (raw as Record<string, unknown>)[s];
    if (!v || typeof v !== "object") continue;
    const ms = (v as { ms?: unknown }).ms;
    const calls = (v as { calls?: unknown }).calls;
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) continue;
    if (typeof calls !== "number" || !Number.isInteger(calls) || calls < 1) continue;
    out[s] = { ms: Math.round(Math.min(ms, RESOLVED_STAGE_MS_MAX)), calls: Math.min(calls, RESOLVED_STAGE_CALLS_MAX) };
  }
  return out;
}

/** Median ms per stage across rows that measured it (absent when none did). */
export function medianStageTimings(rows: Array<{ stageTimings?: StageTimings }>): Partial<Record<Stage, number>> {
  const out: Partial<Record<Stage, number>> = {};
  if (!Array.isArray(rows)) return out;
  for (const s of STAGES) {
    const xs = rows.slice(0, RESOLVED_CHECKS_MAX)
      .map((r) => robj(r).stageTimings?.[s]?.ms)
      .filter((x): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0)
      .map((x) => Math.min(x, RESOLVED_STAGE_MS_MAX))
      .sort((a, b) => a - b);
    if (!xs.length) continue;
    const mid = Math.floor(xs.length / 2);
    out[s] = xs.length % 2 ? xs[mid]! : Math.round(xs[mid - 1]! + (xs[mid]! - xs[mid - 1]!) / 2);
  }
  return out;
}

// ------------------------------------------------------- usage + final test

export interface UsageProvenance {
  /** Where the token numbers came from — never upgraded after the fact. */
  source: "provider" | "estimated-chars4" | "mixed-ledger" | "recorded-estimate" | "unknown";
  tokensIn: number;
  tokensOut: number;
  /** Model calls the usage covers, when counted. */
  calls?: number;
}

export function buildUsageProvenance(p: UsageProvenance): UsageProvenance {
  const q = robj(p);
  const tokens = (v: unknown) => Math.min(RESOLVED_CAP_TOKENS_MAX, Math.max(0, finiteOrNull(v) ?? 0));
  return {
    source: enumOr(q.source,
      ["provider", "estimated-chars4", "mixed-ledger", "recorded-estimate", "unknown"] as const, "unknown"),
    tokensIn: tokens(q.tokensIn),
    tokensOut: tokens(q.tokensOut),
    ...(Number.isInteger(q.calls) && q.calls >= 0
      ? { calls: Math.min(q.calls, RESOLVED_STAGE_CALLS_MAX) } : {}),
  };
}

export interface FinalTestResult {
  /** Independent verifier verdict — the only judge that can pass a row. */
  status: "pass" | "fail" | "unavailable" | "not-run" | "missing";
  checksPassed: number;
  checksTotal: number;
  failedChecks: string[];
}

export function buildFinalTestResult(input: {
  status: FinalTestResult["status"];
  checks?: Array<{ name: string; pass: boolean }>;
}): FinalTestResult {
  const q = robj(input);
  const checks = (Array.isArray(q.checks) ? q.checks : []).slice(0, RESOLVED_CHECKS_MAX);
  let passed = 0;
  const failedNames: string[] = [];
  for (const c of checks) {
    if (robj(c).pass === true) passed++;
    else if (failedNames.length < 32) failedNames.push(robj(c).name);
  }
  return {
    status: enumOr(q.status, ["pass", "fail", "unavailable", "not-run", "missing"] as const, "missing"),
    checksPassed: passed,
    checksTotal: checks.length,
    failedChecks: scrubList(failedNames, 32),
  };
}

// ------------------------------------------------------------------ format


/** W1-m harness render bounds (PROVISIONAL, 2026-12-22): resolved-config renders
 * echoed ids/prose/lists whole, rows uncapped — hostile inputs
 * rendered multi-MB (see docs/assets/w1m-harness-render-bounds.txt).
 * Identifier 512 / prose 2,048 / rows 1,000 / list 100 mirror prior
 * W1-m render slices; truncation/omission named, normal output
 * byte-identical, already-marked text un-re-truncated, hostile
 * shapes render instead of throwing. */
export const RESOLVED_RENDER_ID_MAX_CHARS = 512;
export const RESOLVED_RENDER_PROSE_MAX_CHARS = 2_048;
export const RESOLVED_RENDER_ROWS_MAX = 1_000;
export const RESOLVED_RENDER_LIST_MAX = 100;
const RESOLVED_RENDER_TRUNCATED_RE = /… \[[^\]]* truncated in render: \d+ chars exceeds the \d+-char cap\]$/;
function boundResolvedRender(text: unknown, label: string, cap: number): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  if (s.length <= cap || RESOLVED_RENDER_TRUNCATED_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${label} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
function resolvedRenderArr(v: unknown): any[] { return Array.isArray(v) ? v : []; }

function fmtVal(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (Array.isArray(v)) {
    if (!v.length) return "(none)";
    const shown = v.slice(0, RESOLVED_RENDER_LIST_MAX).map((x) => boundResolvedRender(x, "value", RESOLVED_RENDER_ID_MAX_CHARS)).join(", ");
    return v.length > RESOLVED_RENDER_LIST_MAX ? `${shown}, ${v.length - RESOLVED_RENDER_LIST_MAX} more value(s) omitted in render (${RESOLVED_RENDER_LIST_MAX}-item cap)` : shown;
  }
  return boundResolvedRender(v, "value", RESOLVED_RENDER_ID_MAX_CHARS);
}
function resolvedRenderJoin(v: unknown, label: string, sep = ", "): string {
  const list = resolvedRenderArr(v);
  const shown = list.slice(0, RESOLVED_RENDER_LIST_MAX).map((x) => boundResolvedRender(x, label, RESOLVED_RENDER_ID_MAX_CHARS)).join(sep);
  return list.length > RESOLVED_RENDER_LIST_MAX ? `${shown}${sep}${list.length - RESOLVED_RENDER_LIST_MAX} more ${label}(s) omitted in render (${RESOLVED_RENDER_LIST_MAX}-item cap)` : shown;
}

/** Plain-text resolved config (CLI). Estimates and absences labelled. */
export function formatResolvedConfig(c: ResolvedConfig): string {
  const q: any = c ?? {};
  const sp: any = q.systemPrompt ?? {};
  const ctx: any = q.context ?? {};
  const id = (t: unknown, l: string) => boundResolvedRender(t, l, RESOLVED_RENDER_ID_MAX_CHARS);
  const lines = [
    `resolved config: ${id(q.servedModel, "served model")} → profile ${id(q.profileId, "profile id")} (candidate ${id(q.candidateId, "candidate id")}, ${id(q.selected, "selected")}${q.experimental ? ", EXPERIMENTAL" : ""})`,
    `  selection: ${boundResolvedRender(q.selectionReason, "selection reason", RESOLVED_RENDER_PROSE_MAX_CHARS)}`,
    `  fingerprint: ${id(q.fingerprint, "fingerprint")}${q.candidateFingerprint ? ` (candidate ${id(q.candidateFingerprint, "candidate fingerprint")})` : ""} · tier ${id(q.tier, "tier")} · family ${id(q.family, "family")}${q.checkpoint ? ` · checkpoint ${id(q.checkpoint, "checkpoint")}` : ""}`,
    sp.source === "absent"
      ? "  system prompt: not measured"
      : `  system prompt (${id(sp.source, "system prompt source")}): ${id(sp.chars, "system prompt chars")} chars ≈ ${id(sp.estTokens, "estimated tokens")} tokens (chars/4 est) · sha256 ${id(sp.sha256, "system prompt sha256")}`,
    `  context: window ${id(ctx.windowTokens, "window tokens")} · budget ${id(ctx.budgetTokens, "budget tokens")} · effective ${fmtVal(ctx.effectiveWindowTokens)} · served ${fmtVal(ctx.servedContextTokens)}${ctx.servedContextSource ? ` (${id(ctx.servedContextSource, "served context source")})` : ""}${ctx.localFloorVerdict ? ` · local floor ${id(ctx.localFloorVerdict, "local floor verdict")}` : ""} · output reserve ${id(ctx.outputReserveTokens, "output reserve")} · pressure ${id(ctx.pressure?.low, "pressure low")}/${id(ctx.pressure?.critical, "pressure critical")}`,
    `  compaction: threshold ${id(ctx.compaction?.thresholdFrac, "compaction threshold")} · verbatim tail ${id(ctx.compaction?.verbatimTail, "verbatim tail")} · reinject ${id(ctx.compaction?.reinjectFiles, "reinject files")} · tool output ${id(ctx.toolOutput?.headTailChars, "tool output chars")} chars/${id(ctx.toolOutput?.errorContextLines, "error context lines")} error lines`,
    ...(resolvedRenderArr(ctx.requiredRuntimeFeatures).length
      ? [`  runtime features required: ${resolvedRenderJoin(ctx.requiredRuntimeFeatures, "runtime feature")}${resolvedRenderArr(ctx.unverifiedRuntimeFeatures).length ? ` (unverified: ${resolvedRenderJoin(ctx.unverifiedRuntimeFeatures, "unverified runtime feature")} — a stock local runtime may silently degrade these; verify + set RA_VERIFIED_RUNTIME_FEATURES)` : " (operator-verified)"}`]
      : []),
    `  tools: ${fmtVal(q.tools?.verbs)} · call format ${id(q.tools?.toolCallFormat, "tool call format")} · repair ${id(q.tools?.repair, "repair")} (max ${id(q.tools?.maxRepairAttempts, "max repair attempts")}) · edit ${id(q.tools?.editFormat, "edit format")} · prompt ${id(q.tools?.promptStyle, "prompt style")}`,
    `  reasoning: profile ${id(q.reasoning?.profileLevel, "profile reasoning")} → effort ${id(q.reasoning?.effortLevel, "effort level")} (${id(q.reasoning?.effortLabel, "effort label")}) · applied: ${id(q.reasoning?.applied, "applied reasoning")}${q.reasoning?.supported ? "" : " (unsupported on this wire)"}`,
    `  sampling: temperature ${id(q.sampling?.temperature, "temperature")} (${id(q.sampling?.source, "sampling source")})`,
    `  review/retry: self-review ${id(q.reviewRetry?.selfReview, "self-review")} · max attempts ${id(q.reviewRetry?.maxAttempts, "max attempts")} · transient retries ${id(q.reviewRetry?.transientRetries, "transient retries")} · completion-repair bound ${id(q.reviewRetry?.completionRepairBound, "completion-repair bound")}`,
    `  limits: max steps ${fmtVal(q.limits?.maxSteps)} · max output tokens ${fmtVal(q.limits?.maxOutputTokens)} · chat timeout ${fmtVal(q.limits?.chatTimeoutMs)}ms · run timeout ${fmtVal(q.limits?.runTimeoutMs)}ms · task timeout ${fmtVal(q.limits?.taskTimeoutMs)}ms`,
    `  routing: pinned ${id(q.routing?.pinned, "pinned")} · fallback ${q.routing?.fallbackAllowed ? "allowed" : "off"} · capability router ${q.routing?.capabilityRouter ? "on" : "off"} · endpoint class ${id(q.routing?.endpointClass, "endpoint class")}`,
    `  completion: ${resolvedRenderJoin(q.completion?.criteria, "completion criterion", "; ")}`,
    `  settings: window ${id(q.settings?.contextLimits?.windowSource, "window source")}${q.settings?.contextLimits?.givenWindowTokens !== null && q.settings?.contextLimits?.givenWindowTokens !== undefined ? ` (${id(q.settings.contextLimits.givenWindowTokens, "given window tokens")})` : ""} · output ${id(q.settings?.contextLimits?.outputSource, "output source")}${q.settings?.contextLimits?.sentOutputTokens !== null && q.settings?.contextLimits?.sentOutputTokens !== undefined ? ` (${id(q.settings.contextLimits.sentOutputTokens, "sent output tokens")})` : ""} · compaction ${id(q.settings?.compactionPolicy?.kind, "compaction kind")}/${id(q.settings?.compactionPolicy?.trigger, "compaction trigger")} · summary model ${fmtVal(q.settings?.compactionPolicy?.summaryModel)}`,
    `  settings: sampling top_p ${fmtVal(q.settings?.samplingExtra?.topP)} · top_k ${fmtVal(q.settings?.samplingExtra?.topK)} · seed ${fmtVal(q.settings?.samplingExtra?.seed)} · reasoning-in-history ${id(q.settings?.reasoningInHistory, "reasoning in history")} · stationarity ${id(q.settings?.stationarity, "stationarity")} · disabled ${fmtVal(q.settings?.disabledFeatures)}`,
    `  settings: permissions approval ${id(q.settings?.permissions?.approval, "approval")} · sandbox ${id(q.settings?.permissions?.sandbox, "sandbox")} · network ${id(q.settings?.permissions?.network, "network")} · loop max-steps ${id(q.settings?.loopBounds?.maxStepsSource, "max-steps source")} · caps ${id(q.settings?.loopBounds?.capsSource, "caps source")} (tokens ${fmtVal(q.settings?.loopBounds?.tokenCapTokens)}, cost $${fmtVal(q.settings?.loopBounds?.costCapUsd)})`,
  ];
  return lines.join("\n");
}

/** Plain-text config diff (CLI). Empty diff says so, never blank. */
export function formatConfigDiff(a: ResolvedConfig, b: ResolvedConfig, changes = diffResolvedConfigs(a, b)): string {
  const list = resolvedRenderArr(changes);
  const id = (t: unknown, l: string) => boundResolvedRender(t, l, RESOLVED_RENDER_ID_MAX_CHARS);
  const head = `config diff: ${id((a as any)?.profileId, "profile id")} → ${id((b as any)?.profileId, "profile id")} at ${id((b as any)?.servedModel, "served model")} (${list.length} field${list.length === 1 ? "" : "s"} differ)`;
  if (!list.length) return `${head}\n  no differences — the resolved configs are identical`;
  const rows = list.slice(0, RESOLVED_RENDER_ROWS_MAX).map((ch: any) => `  ${id(ch?.field, "diff field")}: ${fmtVal(ch?.from)} → ${fmtVal(ch?.to)}`);
  if (list.length > RESOLVED_RENDER_ROWS_MAX) rows.push(`  ${list.length - RESOLVED_RENDER_ROWS_MAX} more diff row(s) omitted in render (${RESOLVED_RENDER_ROWS_MAX}-row cap)`);
  return [head, ...rows].join("\n");
}

/** One-line stage timings (CLI/bench summary). Absent stages omitted. */
export function formatStageTimings(t: StageTimings): string {
  const q: any = t ?? {};
  const id = (x: unknown, l: string) => boundResolvedRender(x, l, RESOLVED_RENDER_ID_MAX_CHARS);
  const parts = STAGES.filter((s) => q[s]).map((s) => `${s} ${id(q[s]?.ms, "stage ms")}ms×${id(q[s]?.calls, "stage calls")}`);
  return parts.length ? parts.join(" · ") : "no stages measured";
}
