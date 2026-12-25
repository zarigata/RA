// Harness wiring (P4.4): the ONE layer that turns a resolved harness
// profile into runtime behaviour. The runner (agent.ts), Provider Mosaic
// fallback, MoA layer assignment, Legion subagents, `ra status`, and the
// Board all resolve through here — no parallel re-derivations.
//
// What is enforced where:
// - context: profile.contextBudget caps the ContextLedger window (never
//   above the usable/server-clamped window); profile.pressure feeds the
//   ledger watermarks unless ra.json sets explicit watermarks.
// - tool calls: repairForRun applies the profile repair strategy and
//   counts true repairs against maxRepairAttempts per consecutive streak.
// - edits: editFormatError rejects cross-format EDIT/MULTIEDIT payloads;
//   applyProfileEdit applies diff-format edits.
// - sampling/retry/review: profile temperature (unless the agent file
//   pins one), transient retries from retry.maxAttempts, selfReviewDue
//   gates one extra review turn before DONE is accepted.
// - role fit: scoreProfileForRole/pickProfileForRole/orderModelsByRoleFit
//   are the shared scorer Legion and MoA both use.
//
// Wiring is not tuning: profiles stay "smoke-passed" until live evals run
// (P4.3). An invalid profile fails loudly (HarnessWiringError) instead of
// silently defaulting — a corrupted registry must never run a model under
// guessed limits.

import {
  genericProfile,
  listHarnessProfiles,
  resolveHarnessDetailed,
  validateProfile,
  type EffortKneeEvidence,
  type HarnessProfile,
  type HarnessResolutionSource,
  type RoleFit,
} from "./matrix.ts";
import { applyEdit, looksLikeOtherFormat, repairToolCall, type EditResult, type RepairResult } from "./repair.ts";
import { armProfile, isArmId } from "./arms.ts";
import {
  experimentalOverrideFromEnv,
  profileFingerprint,
  selectHarness,
  type HarnessSelection,
  type ProfileEvidence,
} from "./selector.ts";
import {
  contextPolicy,
  outputReserve,
  type ContextPolicy,
} from "../../../anubis/src/context-limits.ts";
import type { RaConfig } from "../../../anubis/src/config.ts";

// W1-m wiring entry bounds (2026-12-25): this layer is called with
// registry/config/run-record shapes, yet junk profiles threw raw
// TypeErrors, NaN pressure/budget/retry values propagated as NaN
// watermarks/windows/retries, a NaN repair cap never exhausted, the
// effort registries were caller-mutable, and hostile ids/kinds rode
// whole (100k proven) into errors and effort labels. Caps mirror
// validateProfile (repair 0..5, retry 1..10, roles 0..5, id 512) and
// prior W1-m slices; valid input is byte-identical. Junk degrades to
// bounded defaults (generic profile for non-objects) — resolution
// still fails loudly on an invalid RESOLVED profile below.
export const WIRING_ID_MAX_CHARS = 512;
export const WIRING_MODELS_MAX = 1_000;
const wobj = (v: unknown): Record<string, any> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : {};
function echoId(v: unknown): string {
  if (typeof v !== "string" || !v) return "unknown";
  if (v.length <= WIRING_ID_MAX_CHARS) return v;
  const marker = `\u2026 [truncated: ${v.length} chars exceeds the ${WIRING_ID_MAX_CHARS}-char cap]`;
  return v.slice(0, WIRING_ID_MAX_CHARS - marker.length) + marker;
}
function finiteOr(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}
function clampInt(v: unknown, lo: number, hi: number, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.min(hi, Math.max(lo, Math.floor(v))) : fallback;
}
function safeProfile(profile: HarnessProfile): HarnessProfile {
  return profile && typeof profile === "object" && !Array.isArray(profile)
    ? profile : genericProfile();
}

export class HarnessWiringError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HarnessWiringError";
  }
}

export interface ResolvedHarness {
  profile: HarnessProfile;
  source: HarnessResolutionSource;
  /** P10.1 generic-default decision: reason + candidate fingerprint. */
  selection: HarnessSelection;
}

export interface ResolveRunHarnessOptions {
  assumeModel?: string;
  /** Explicit experimental override (P10.1); env RA_HARNESS_EXPERIMENTAL=1 also counts. */
  experimental?: boolean;
  taskFamily?: string;
  /** Injected evidence (tests); defaults to bench summaries on disk. */
  evidence?: ProfileEvidence[];
  now?: Date;
}

/**
 * Resolve + validate the harness profile for a model about to run.
 * Throws HarnessWiringError when the resolved profile is invalid: the run
 * must fail loudly rather than proceed under a corrupted profile.
 */
export function resolveRunHarness(
  modelId: string,
  profiles?: HarnessProfile[],
  opts?: ResolveRunHarnessOptions,
): ResolvedHarness {
  // P6.4 identity: a user-declared assumption resolves the real
  // model's profile (labelled "assumed"); inference never does.
  const assumed = typeof opts?.assumeModel === "string" && opts.assumeModel ? resolveHarnessDetailed(opts.assumeModel, profiles) : null;
  const { profile: candidate, source } = assumed
    ? { profile: assumed.profile, source: "assumed" as const }
    : resolveHarnessDetailed(modelId, profiles);
  const errors = validateProfile(candidate);
  if (errors.length) {
    throw new HarnessWiringError(
      `harness profile '${echoId(candidate.id)}' for ${assumed ? `assumed model '${echoId(opts!.assumeModel)}'` : `model '${echoId(modelId)}'`} is invalid: ${errors.join("; ")}`,
    );
  }
  // P10.1 generic-default selector: candidate only on current valid
  // live evidence of benefit over generic, or explicit experimental
  // override; generic otherwise. Reason + fingerprint ride along.
  const selection = selectHarness(candidate, {
    taskFamily: opts?.taskFamily,
    experimental: opts?.experimental ?? experimentalOverrideFromEnv(),
    evidence: opts?.evidence,
    now: opts?.now,
  });
  return { profile: selection.profile, source, selection };
}

/**
 * Resolve a FORCED profile by id (bench constant-scaffold runs, P4.10):
 * the named registry profile, "generic" for the untuned baseline, or
 * the P10.4 measurement arms "bare"/"minimal" (synthetic profiles,
 * arms.ts). Throws HarnessWiringError on an unknown id or invalid
 * profile — a bench cell must never silently run under a different
 * harness than it claims.
 */
export function resolveForcedHarness(
  profileId: string,
  profiles: HarnessProfile[] = listHarnessProfiles(),
): ResolvedHarness {
  const list = Array.isArray(profiles) ? profiles : [];
  const profile = isArmId(profileId) ? armProfile(profileId) : list.find((p) => p && typeof p === "object" && p.id === profileId);
  if (!profile) {
    throw new HarnessWiringError(
      `unknown harness profile '${echoId(profileId)}' (not in the registry; run \`ra harness list\`)`,
    );
  }
  const errors = validateProfile(profile);
  if (errors.length) {
    throw new HarnessWiringError(`harness profile '${echoId(profile.id)}' is invalid: ${errors.join("; ")}`);
  }
  // Forcing a profile by id IS the explicit operator override (bench
  // constant-scaffold cells must run the harness they claim), so the
  // generic-default selector does not second-guess it — labelled.
  return {
    profile,
    source: "exact",
    selection: {
      profile,
      candidateId: profile.id,
      candidate: profile,
      selected: profile.id === "generic" ? "generic" : "profile",
      experimental: profile.id !== "generic",
      reason: profile.id === "generic"
        ? "generic control forced by id"
        : isArmId(profile.id)
          ? `${echoId(profile.id)} measurement arm forced by id (P10.4; never selected, never tunes)`
          : `profile '${echoId(profile.id)}' forced by id (explicit operator override)`,
      fingerprint: profileFingerprint(profile),
    },
  };
}

/** Compact, display-ready summary of the profile in force. */
export function profileSummary(r: ResolvedHarness): {
  profileId: string;
  tier: string;
  evalStatus: string;
  source: HarnessResolutionSource;
  editFormat: string;
  repair: string;
  contextBudget: number;
  /** P10.1 selection record: candidate judged, why, its fingerprint. */
  candidateId: string;
  experimental: boolean;
  selectionReason: string;
  fingerprint: string;
  /** P6.4 effort surface: profile reasoning + how it maps to the provider. */
  effort: { level: ReasoningLevel; applied: string; supported: boolean };
} {
  // W1-m warm/status delegates (2026-12-22): this is the display-ready
  // summary behind `ra status`/Board, yet a hostile model id rode
  // whole in candidateId/selectionReason (proven 200,528 chars) and
  // hostile shapes threw. Cap identifier 512 / prose 2,048 with named
  // truncation (PROVISIONAL, mirrors cli renders); normal summaries
  // byte-identical. Selection data itself is untouched.
  const cap = (v: unknown, label: string, max = 512): string => {
    const str = typeof v === "string" ? v : "";
    return str.length <= max ? str : `${str.slice(0, max)}… [${label} truncated in status render: ${str.length} chars exceeds the ${max}-char cap]`;
  };
  const safe = r && typeof r === "object" ? r : ({} as ResolvedHarness);
  const p = (safe.profile && typeof safe.profile === "object" ? safe.profile : {}) as ResolvedHarness["profile"];
  const sel = (safe.selection && typeof safe.selection === "object" ? safe.selection : {}) as ResolvedHarness["selection"];
  const params = providerEffortParams({ level: p.reasoning, workClass: "volume", label: p.reasoning }, providerKindForProfile(p));
  return {
    profileId: cap(p.id, "profile"),
    tier: cap(p.tier, "tier"),
    evalStatus: cap(p.evalStatus, "eval status"),
    source: (typeof safe.source === "string" ? safe.source : "inferred") as HarnessResolutionSource,
    editFormat: cap(p.editFormat, "edit format"),
    repair: cap(p.toolCall?.repair, "repair"),
    contextBudget: typeof p.contextBudget === "number" && Number.isFinite(p.contextBudget) ? p.contextBudget : 0,
    candidateId: cap(sel.candidateId, "candidate"),
    experimental: sel.experimental === true,
    selectionReason: cap(sel.reason, "selection reason", 2048),
    fingerprint: cap(sel.fingerprint, "fingerprint"),
    effort: { level: p.reasoning, applied: cap(params.label, "effort applied"), supported: params.supported },
  };
}

// ---------------------------------------------------------------- context

/**
 * Ledger watermarks for a run: explicit ra.json `context.low_watermark` /
 * `critical_watermark` win (the operator's word), otherwise the profile's
 * pressure thresholds apply. Ordering is clamped like contextPolicy.
 */
export function watermarksFor(
  profile: HarnessProfile,
  config?: Partial<Pick<RaConfig, "context">>,
): Pick<ContextPolicy, "lowWatermark" | "criticalWatermark"> {
  const base = contextPolicy(config);
  const pressure = wobj(wobj(safeProfile(profile)).pressure);
  const low = config?.context?.low_watermark !== undefined ? base.lowWatermark : clampFrac(pressure.low, 0.7);
  const criticalRaw =
    config?.context?.critical_watermark !== undefined ? base.criticalWatermark : clampFrac(pressure.critical, 0.9);
  return { lowWatermark: low, criticalWatermark: Math.max(low + 0.01, criticalRaw) };
}

function clampFrac(n: unknown, fallback = 0.7): number {
  return typeof n === "number" && Number.isFinite(n)
    ? Math.min(1, Math.max(0.05, n)) : fallback;
}

/**
 * Effective ContextLedger window for a run: the usable (server-clamped)
 * window, capped so the ledger budget ≈ the profile's contextBudget.
 * ContextLedger subtracts outputReserve(window) to get its budget, so the
 * cap is contextBudget + outputReserve(contextBudget).
 */
export function effectiveWindowTokens(profile: HarnessProfile, usableWindowTokens: number): number {
  const budget = Math.min(100_000_000, Math.max(1, finiteOr(wobj(safeProfile(profile)).contextBudget, 160_000)));
  const cap = budget + outputReserve(budget);
  return Math.max(1, Math.min(finiteOr(usableWindowTokens, cap), cap));
}

/**
 * Compaction threshold in tokens (P6.4): fires at whichever comes
 * first — the budget's low watermark (pressure-driven, the pre-P6.4
 * behaviour) or the profile's fraction of the nominal window (the
 * per-model cost/quality tradeoff: Claude Code compacts ~400k on
 * 1M windows; NoLiMa context rot argues against filling
 * mega-windows). For RA's frontier profiles the 400k contextBudget
 * already embodies the 40% decision, so the watermark binds; a
 * profile with a budget above frac×window compacts at the fraction.
 * Explicit ra.json watermarks still win for the ledger; this
 * threshold only decides when the fold fires.
 */
export function compactionThresholdTokens(
  profile: HarnessProfile,
  budgetTokens: number,
  windowTokens: number,
): number {
  const p = wobj(safeProfile(profile));
  const budget = Math.max(1, finiteOr(budgetTokens, 1));
  const frac = clampFrac(wobj(p.compaction).thresholdFrac, 0.4);
  const byFrac = Math.floor(Math.max(finiteOr(windowTokens, budget), 1) * frac);
  const byWatermark = Math.floor(budget * clampFrac(wobj(p.pressure).low));
  return Math.max(2_000, Math.min(budget, byFrac, byWatermark));
}

// ---------------------------------------------------------------- effort

/** Roles whose work is leverage-class for effort purposes (mirrors lanes.ts). */
const LEVERAGE_EFFORT_ROLES = new Set(["planner", "synthesis", "architect", "critic"]);

const EFFORT_RANK: Record<string, number> = { none: 0, low: 1, medium: 2, high: 3, max: 4 };
const EFFORT_BY_RANK = ["none", "low", "medium", "high", "max"] as const;

export type EffortLevel = "none" | "low" | "medium" | "high" | "max";

export interface EffortDecision {
  level: EffortLevel;
  /** leverage = high floor; volume = profile reasoning (cloud floor medium). */
  workClass: "leverage" | "volume";
  /** Human-readable provenance for status/Band/run records. */
  label: string;
  /** Level the profile/role/user asked for before any org ceiling. */
  requestedLevel: EffortLevel;
  /** True when intelligence.effort_ceiling clamped the level down. */
  clampedByCeiling: boolean;
  /** The ceiling in force, when one is configured. */
  ceiling?: EffortLevel;
  /**
   * Effort-knee summary (ROADMAP 628), present only when the profile
   * carries sweep evidence. `applied` = this decision was capped at
   * the knee. Vendor knees never apply (labelled, awaiting RA bench
   * reproduction); leverage roles and explicit user --effort are
   * never knee-capped. $/task figures ride with their evidence tier.
   */
  knee?: {
    level: EffortLevel;
    evidence: EffortKneeEvidence;
    applied: boolean;
    /** Sweep $/task at the knee level, when recorded. */
    usdPerTaskAtKnee?: number;
    /** Sweep $/task at the pre-knee requested level, when recorded. */
    usdPerTaskAtRequested?: number;
  };
}

/**
 * Org effort-lock ceiling (P6.4, 2026-12-09 meta-watch: Claude Code
 * 2.1.340 lockedEffortLevel). Configured as
 * intelligence.effort_ceiling; caps every effort decision — profile
 * floors and user --effort alike — and the clamp is always named in
 * the decision label and run record, never silent.
 */
export const EFFORT_CEILINGS: readonly EffortLevel[] = Object.freeze(["none", "low", "medium", "high", "max"] as const);
export function isEffortCeiling(v: unknown): v is EffortLevel {
  return typeof v === "string" && (EFFORT_CEILINGS as readonly string[]).includes(v);
}
export function effortRankOf(level: string): number {
  return typeof level === "string" ? (EFFORT_RANK[level] ?? 2) : 2;
}

/**
 * Effort/thinking budget for (profile, role) — explicit, never a
 * silent default (April lesson: high→medium by default felt like a
 * model nerf). Leverage roles floor at high; volume roles run the
 * profile's reasoning level with a medium floor on cloud tiers
 * (small local models keep their profile level — forcing medium on
 * a 4B model buys tokens, not quality).
 */
export type UserEffort = "low" | "standard" | "high";
export const USER_EFFORTS: readonly UserEffort[] = Object.freeze(["low", "standard", "high"] as const);
export function isUserEffort(v: string): v is UserEffort {
  return typeof v === "string" && (USER_EFFORTS as readonly string[]).includes(v);
}

export function effortFor(profile: HarnessProfile, role: string, userEffort?: UserEffort, ceiling?: EffortLevel): EffortDecision {
  profile = safeProfile(profile);
  // Junk reasoning/ceiling never ride into the label or decision:
  // unknown reasoning reads as medium (the rank fallback), an
  // unknown ceiling is no ceiling.
  const reasoning: EffortLevel = isEffortCeiling(profile.reasoning) ? profile.reasoning : "medium";
  if (!isEffortCeiling(ceiling)) ceiling = undefined;
  const workClass: EffortDecision["workClass"] = LEVERAGE_EFFORT_ROLES.has(role) ? "leverage" : "volume";
  let requested: EffortLevel;
  let provenance: string;
  // P8 W1-B5: an explicit user effort (--effort / TUI /effort) wins
  // over profile floors and is labelled as a user override — never a
  // silent change. "standard" = the profile+role default below.
  if (userEffort === "low" || userEffort === "high") {
    requested = userEffort === "low" ? "low" : "high";
    provenance = `user --effort ${userEffort}; profile ${reasoning}`;
  } else {
    const base = EFFORT_RANK[reasoning] ?? 2;
    if (workClass === "leverage") {
      requested = EFFORT_BY_RANK[Math.max(base, EFFORT_RANK.high!)]!;
      provenance = `leverage floor; profile ${reasoning}`;
    } else {
      const cloud = profile.tier === "frontier-cloud" || profile.tier === "mid-cloud" || profile.tier === "code-specialized";
      requested = EFFORT_BY_RANK[cloud ? Math.max(base, EFFORT_RANK.medium!) : base]!;
      provenance = `volume; profile ${reasoning}`;
    }
  }
  // ROADMAP 628 effort knee: a recorded/live knee caps the
  // volume-role DEFAULT at the knee (effort past the knee buys
  // $/task, not pass@1, on the sweep evidence). Hard rules: vendor
  // knees never move routing (labelled vendor until RA bench
  // reproduces them); leverage roles keep their high floor (a knee
  // never lowers a safety/review-class lane below baseline);
  // explicit user --effort is honoured untouched; the org ceiling
  // below still caps everything, knee included. Absent knee =
  // byte-identical decision.
  const rawKnee = wobj(profile.effortKnee);
  const knee = isEffortCeiling(rawKnee.level) && typeof rawKnee.evidence === "string" &&
      rawKnee.evidence.length <= WIRING_ID_MAX_CHARS && typeof rawKnee.source === "string" &&
      rawKnee.source.length <= WIRING_ID_MAX_CHARS
    ? { ...rawKnee, points: Array.isArray(rawKnee.points)
        ? rawKnee.points.slice(0, 100).filter((pt: any) => pt && typeof pt === "object" &&
            (pt.usdPerTask === undefined || (typeof pt.usdPerTask === "number" && Number.isFinite(pt.usdPerTask) && pt.usdPerTask >= 0)))
        : undefined } as typeof profile.effortKnee
    : undefined;
  const preKneeRequested = requested;
  let kneeApplied = false;
  if (
    knee && knee.evidence !== "vendor" && workClass === "volume" &&
    !(userEffort === "low" || userEffort === "high") &&
    effortRankOf(requested) > effortRankOf(knee.level)
  ) {
    requested = knee.level;
    kneeApplied = true;
    provenance = `${provenance}; capped at effort knee ${knee.level} (${knee.evidence} evidence: ${knee.source}), requested ${preKneeRequested}`;
  }
  const kneeSummary = knee
    ? {
        knee: {
          level: knee.level,
          evidence: knee.evidence,
          applied: kneeApplied,
          ...(knee.points?.find((pt) => pt.level === knee.level)?.usdPerTask !== undefined
            ? { usdPerTaskAtKnee: knee.points.find((pt) => pt.level === knee.level)!.usdPerTask }
            : {}),
          ...(knee.points?.find((pt) => pt.level === preKneeRequested)?.usdPerTask !== undefined
            ? { usdPerTaskAtRequested: knee.points.find((pt) => pt.level === preKneeRequested)!.usdPerTask }
            : {}),
        },
      }
    : {};
  // P6.4 org ceiling: caps the requested level (floors and user
  // overrides alike); a clamp names itself, an under-ceiling
  // decision is byte-identical to the no-ceiling label.
  if (ceiling !== undefined && effortRankOf(requested) > effortRankOf(ceiling)) {
    return {
      level: ceiling,
      workClass,
      label: `${ceiling} (${provenance}; clamped by intelligence.effort_ceiling=${ceiling}, requested ${requested})`,
      requestedLevel: requested,
      clampedByCeiling: true,
      ceiling,
      ...kneeSummary,
    };
  }
  return {
    level: requested,
    workClass,
    label: `${requested} (${provenance})`,
    requestedLevel: requested,
    clampedByCeiling: false,
    ...(ceiling !== undefined ? { ceiling } : {}),
    ...kneeSummary,
  };
}

export interface ProviderEffortParams {
  /** Params to merge into the chat request (empty when unsupported). */
  params: Record<string, unknown>;
  supported: boolean;
  /** Honest label: what was sent, or why nothing was. */
  label: string;
}

const THINKING_BUDGET: Record<string, number> = { none: 0, low: 2_048, medium: 8_192, high: 16_384, max: 32_768 };

/**
 * Map an effort decision to provider request params. Anthropic:
 * thinking budget_tokens. OpenAI-compatible: reasoning_effort
 * (max clamps to high; none omits). Ollama: `think` boolean —
 * approximate, labelled as such. Unknown kinds: unsupported,
 * labelled, never silently dropped.
 */
/**
 * Wire kind for effort mapping when no live client is at hand
 * (status/Band): Anthropic family → anthropic; local tiers →
 * ollama; everything else rides the OpenAI-compatible wire. The
 * runner overrides this with the actual client's kind.
 */
export function providerKindForProfile(p: HarnessProfile): string {
  const q = wobj(p);
  if (q.family === "anthropic") return "anthropic";
  if (q.tier === "local-large" || q.tier === "local-small") return "ollama";
  return "openai-compat";
}

export function providerEffortParams(effort: EffortDecision, providerKind: string): ProviderEffortParams {
  // Junk effort reads as medium (rank fallback), never "off" by
  // accident; junk kind is named bounded, never echoed whole.
  const level: EffortLevel = isEffortCeiling(wobj(effort).level) ? wobj(effort).level : "medium";
  effort = { ...(wobj(effort) as EffortDecision), level };
  const kind = typeof providerKind === "string" ? providerKind.toLowerCase() : "";
  if (kind.includes("anthropic") || kind.includes("claude")) {
    const budget = THINKING_BUDGET[effort.level]!;
    return budget > 0
      ? { params: { thinking: { type: "enabled", budget_tokens: budget } }, supported: true, label: `anthropic thinking budget ${budget}` }
      : { params: {}, supported: true, label: "anthropic thinking off (effort none)" };
  }
  if (kind.includes("ollama") || kind.includes("local")) {
    return { params: { think: effort.level !== "none" }, supported: true, label: `ollama think=${effort.level !== "none"} (boolean approximation of ${effort.level})` };
  }
  if (kind.includes("openai") || kind.includes("cloud") || kind.includes("compat")) {
    if (effort.level === "none") return { params: {}, supported: true, label: "openai-compat reasoning_effort omitted (effort none)" };
    const mapped = effort.level === "max" ? "high" : effort.level;
    return { params: { reasoning_effort: mapped }, supported: true, label: `openai-compat reasoning_effort=${mapped}` };
  }
  return { params: {}, supported: false, label: `effort ${effort.level} recorded only — provider kind '${echoId(providerKind)}' has no known effort param` };
}

// ---------------------------------------------------------------- repair

export interface RepairRunState {
  /** Consecutive tool calls that needed a true repair (reset on a clean call). */
  attempts: number;
  /** P6.4 (2026-12-09): cumulative call-level counters for the exact
   * unexecutable rate — shared across continuations/subagents when the
   * caller passes one totals object; streak resets never touch these. */
  totals?: RepairTotals;
}

/** Cumulative attempted/failed tool-call counts (exact-rate numerator/denominator). */
export interface RepairTotals {
  attempts: number;
  failures: number;
}

export function newRepairRunState(totals?: RepairTotals): RepairRunState {
  if (!totals || typeof totals !== "object" || Array.isArray(totals)) return { attempts: 0 };
  totals.attempts = clampInt(totals.attempts, 0, Number.MAX_SAFE_INTEGER, 0);
  totals.failures = clampInt(totals.failures, 0, Number.MAX_SAFE_INTEGER, 0);
  return { attempts: 0, totals };
}

/** Format encodings, not repairs: they never consume the repair budget.
 * W3 (2026-12-08): native family envelopes join the set — a model that
 * always speaks its native dialect (<tool_call>, Kimi tokens, …) must
 * not exhaust its repair streak on well-formed calls. Leakage repairs
 * (thinking-strip, harmony-strip, pythonic-call, js-object, …) still
 * consume budget: they mark output that needed rescuing. */
const CLEAN_REPAIRS = new Set([
  "json", "fence", "xml-invoke",
  "tool-call-wrapper", "kimi-toolcall", "deepseek-toolsep",
  "mistral-toolcalls", "toolcall-upper", "function-tag",
]);

const RA_VERB_RE = /^(WRITE|EDIT|MULTIEDIT|READ|OUTLINE|DIAGNOSE|GLOB|GREP|BASH|WEBFETCH|WEBSEARCH|TODO|TASK|MCP|SKILL|REPOMAP|TEST|OUTPUT|DONE)\b/;

/**
 * Did this reply attempt a tool call (vs plain prose)? Used to decide
 * whether a failed repair is an error the model must hear about, or just
 * prose the loop treats as a non-tool reply.
 */
export function attemptedToolCall(raw: string): boolean {
  if (typeof raw !== "string") return false;
  const t = raw.trim();
  if (!t) return false;
  if (t.startsWith("{") || t.startsWith("```") || /^<invoke\b/i.test(t)) return true;
  if (RA_VERB_RE.test(t)) return true;
  // Lowercase RA verb or a JSON object naming a tool, near the start.
  if (/^(write|edit|multiedit|read|bash|glob|grep|done)\b/.test(t)) return true;
  // W3 family dialects: native envelopes count as attempts so a failed
  // repair surfaces as an error the model hears about, not silent prose.
  if (/<tool_call/i.test(t) || /<TOOLCALL/i.test(t) || t.includes("[TOOL_CALLS]")) return true;
  if (/<function=/i.test(t) || t.includes("tool_call_begin") || t.includes("tool▁sep")) return true;
  if (/<\|channel\|>/.test(t)) return true;
  if (/^(read|write|edit|multiedit|bash|glob|grep|done|outline|diagnose)\s*\(/i.test(t)) return true;
  // Pythonic call to ANY name (teleport(where="mars")) is an attempt:
  // the model must hear the rejection, not have it read as prose.
  if (/^[A-Za-z_][A-Za-z0-9_]*\s*\([^)]*=/.test(t)) return true;
  // Thinking-tag leakage: judge the attempt on what follows the block.
  const afterThink = t.replace(/^<(think|thinking|reasoning)>[\s\S]*?<\/\1>/i, "").trim();
  if (afterThink && afterThink !== t && attemptedToolCall(afterThink)) return true;
  const head = t.slice(0, 200);
  return head.includes("{") && /"(name|tool|function)"\s*:/.test(head);
}

export interface RepairRunResult extends RepairResult {
  attempted: boolean;
  budgetExhausted?: boolean;
}

/**
 * Repair one model reply under the profile's strategy, enforcing
 * maxRepairAttempts across a consecutive streak of repaired/failed calls.
 * A clean call (plain RA text, clean JSON, fenced JSON, XML invoke) resets
 * the streak. When the budget is exhausted the call is rejected with
 * guidance instead of being repaired again.
 */
export function repairForRun(
  raw: string,
  profile: HarnessProfile,
  state: RepairRunState,
): RepairRunResult {
  profile = safeProfile(profile);
  if (!state || typeof state !== "object" || Array.isArray(state)) state = newRepairRunState();
  state.attempts = clampInt(state.attempts, 0, Number.MAX_SAFE_INTEGER, 0);
  if (state.totals && (typeof state.totals !== "object" || Array.isArray(state.totals))) delete state.totals;
  if (state.totals) {
    state.totals.attempts = clampInt(state.totals.attempts, 0, Number.MAX_SAFE_INTEGER, 0);
    state.totals.failures = clampInt(state.totals.failures, 0, Number.MAX_SAFE_INTEGER, 0);
  }
  const attempted = attemptedToolCall(raw);
  const result = repairToolCall(typeof raw === "string" ? raw : "", profile);
  // P6.4: count every attempted call once; a failure is an attempted
  // call repair could not make executable (incl. budget exhaustion
  // below, which flips ok=false on the returned result).
  if (attempted && state.totals) state.totals.attempts++;
  const needsRepair = !result.ok || result.repairs.some((r) => !CLEAN_REPAIRS.has(r));
  if (!needsRepair) {
    state.attempts = 0;
    return { ...result, attempted };
  }
  const max = clampInt(wobj(profile.toolCall).maxRepairAttempts, 0, 5, 2);
  if (state.attempts >= max) {
    if (attempted && state.totals) state.totals.failures++;
    return {
      ok: false,
      repairs: result.repairs,
      attempted,
      budgetExhausted: true,
      error:
        `repair budget exhausted for profile ${echoId(profile.id)} (${echoId(wobj(profile.toolCall).repair)}, max ${max} consecutive repairs) — ` +
        `emit one clean tool call in the ${echoId(wobj(profile.toolCall).format)} format`,
    };
  }
  state.attempts++;
  if (attempted && !result.ok && state.totals) state.totals.failures++;
  return { ...result, attempted };
}

// ---------------------------------------------------------------- edits

/**
 * Cross-format guard for EDIT/MULTIEDIT payloads. Returns an error string
 * the model can act on, or null when the payload matches the profile's
 * edit format. WRITE is always allowed (every profile can rewrite a file).
 */
export function editFormatError(
  profile: HarnessProfile,
  verb: "EDIT" | "MULTIEDIT" | "WRITE",
  payload: string,
): string | null {
  if (verb === "WRITE") return null;
  profile = safeProfile(profile);
  if (typeof payload !== "string") payload = "";
  const fmt = profile.editFormat;
  if (verb === "MULTIEDIT") {
    if (fmt === "search-replace") return null;
    return fmt === "diff"
      ? `Error: profile ${echoId(profile.id)} edits via unified diff — MULTIEDIT search-replace blocks are not accepted; send one EDIT with a unified diff per file`
      : `Error: profile ${echoId(profile.id)} edits whole-file — MULTIEDIT is not accepted; use WRITE with the complete file content`;
  }
  // EDIT
  if (fmt === "search-replace") {
    if (payload.includes("<<<<<<< OLD")) return null;
    if (looksLikeOtherFormat(payload, "search-replace")) {
      return `Error: profile ${echoId(profile.id)} edits via search-replace — unified-diff payloads are not accepted; emit <<<<<<< OLD … ======= … >>>>>>> NEW blocks`;
    }
    return `Error: EDIT for profile ${echoId(profile.id)} must contain <<<<<<< OLD … ======= … >>>>>>> NEW search-replace blocks`;
  }
  if (fmt === "diff") {
    if (payload.includes("<<<<<<< OLD") || looksLikeOtherFormat(payload, "diff")) {
      return `Error: profile ${echoId(profile.id)} edits via unified diff — search-replace blocks are not accepted; emit a unified diff (@@ hunks) after the EDIT path`;
    }
    if (!/^@@\s/m.test(payload) && !/^---\s/m.test(payload)) {
      return `Error: EDIT for profile ${echoId(profile.id)} must be a unified diff (@@ hunks) after the path line`;
    }
    return null;
  }
  // whole-file
  return `Error: profile ${echoId(profile.id)} edits whole-file — EDIT is not accepted; use WRITE with the complete new file content`;
}

/** Apply an edit payload to file content in the profile's edit format. */
export function applyProfileEdit(
  content: string,
  payload: string,
  profile: HarnessProfile,
): EditResult {
  const fmt = wobj(safeProfile(profile)).editFormat;
  return applyEdit(typeof content === "string" ? content : "",
    typeof payload === "string" ? payload : "",
    fmt === "diff" || fmt === "whole-file" ? fmt : "search-replace");
}

// ------------------------------------------------------- retry / review

/** Transient-failure retries (after the first attempt) from the profile. */
export function transientRetriesFor(profile: HarnessProfile): number {
  return clampInt(wobj(wobj(safeProfile(profile)).retry).maxAttempts, 1, 10, 3) - 1;
}

/**
 * Completion-repair nudges allowed when a run ends with zero edits
 * applied (iteration-2, NVIDIA wave evidence): qwen4 TB banked 9
 * edit-format-reject rows ending on prose stops and laguna banked
 * false-completion ends — both after the old single hardcoded nudge.
 * The bound rides the profile's retry budget (retry.maxAttempts - 1,
 * floor 1) so persistent profiles get persistent completion discipline
 * while the no-harness path keeps the historical single nudge.
 */
export function completionRepairBound(profile: HarnessProfile): number {
  return Math.max(1, transientRetriesFor(profile));
}

export interface SelfReviewState {
  mutations: number;
  toolErrors: number;
  reviewsDone: number;
}

/**
 * Is a self-review turn due before DONE is accepted? `always` reviews
 * after any mutation, `on-failure` after any tool error, `none` never.
 * At most one review turn per run (reviewsDone caps it).
 */
export function selfReviewDue(profile: HarnessProfile, s: SelfReviewState): boolean {
  const st = wobj(s);
  if (finiteOr(st.reviewsDone, 0) > 0) return false;
  switch (wobj(wobj(safeProfile(profile)).retry).selfReview) {
    case "always":
      return finiteOr(st.mutations, 0) > 0;
    case "on-failure":
      return finiteOr(st.toolErrors, 0) > 0;
    case "none":
    default:
      return false;
  }
}

// ------------------------------------------------------------ role fit

const ROLE_KEY: Record<string, keyof RoleFit> = {
  planner: "planner",
  builder: "builder",
  critic: "critic",
  scout: "scout",
  verify: "critic",
  docs: "scout",
  proposer: "builder",
  synthesis: "planner",
  general: "builder",
};

const COST_RANK: Record<HarnessProfile["costTier"], number> = {
  "free-local": 0,
  low: 1,
  mid: 2,
  high: 3,
  frontier: 4,
};

/**
 * Shared role-fit score: fit dominates; cost breaks toward cheap models
 * for scout/docs work (volume roles), lightly elsewhere. Legion and MoA
 * both score through this function — one scorer, no drift.
 */
export function scoreProfileForRole(profile: HarnessProfile, role: string): number {
  const key = (typeof role === "string" ? ROLE_KEY[role] : undefined) ?? "builder";
  const costWeight = key === "scout" ? 3 : 1;
  const p = wobj(safeProfile(profile));
  const fit = Math.min(5, Math.max(0, finiteOr(wobj(p.roles)[key], 0)));
  const cost = typeof p.costTier === "string" ? (COST_RANK[p.costTier as HarnessProfile["costTier"]] ?? 2) : 2;
  return fit * 10 - cost * costWeight;
}

/** Best profile for a role across the registry (Legion model picking). */
export function pickProfileForRole(
  role: string,
  profiles: HarnessProfile[] = listHarnessProfiles(),
): HarnessProfile {
  const list = (Array.isArray(profiles) ? profiles : [])
    .filter((p) => p && typeof p === "object" && !Array.isArray(p) &&
      typeof p.id === "string" && !!p.id && p.id.length <= WIRING_ID_MAX_CHARS)
    .slice(0, WIRING_MODELS_MAX);
  let best = list[0] ?? genericProfile();
  let bestScore = -Infinity;
  for (const p of list) {
    const s = scoreProfileForRole(p, role);
    if (s > bestScore) {
      bestScore = s;
      best = p;
    }
  }
  return best;
}

/**
 * Order candidate model ids by role fit (best first). Stable: equal scores
 * keep the caller's order, so diversity/operator intent survives ties.
 */
export function orderModelsByRoleFit(
  models: string[],
  role: string,
  profiles?: HarnessProfile[],
): string[] {
  const list = (Array.isArray(models) ? models : [])
    .filter((m): m is string => typeof m === "string" && !!m)
    .slice(0, WIRING_MODELS_MAX);
  return list
    // Role fit scores the CANDIDATE profile (model capability), not the
    // P10.1-selected harness: generic-defaulting settings must not
    // flatten which model is picked for a role.
    .map((m, i) => ({ m, i, score: scoreProfileForRole(resolveHarnessDetailed(m, profiles).profile, role) }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.m);
}

/** Highest role-fit model id from a candidate list, or null when empty. */
export function pickModelByRoleFit(
  models: string[],
  role: string,
  profiles?: HarnessProfile[],
): string | null {
  return orderModelsByRoleFit(models, role, profiles)[0] ?? null;
}

// ------------------------------------------------------------ prompting

/** Tool/edit-format guidance lines for the system prompt, per profile. */
export function harnessHintLines(profile: HarnessProfile, opts: { editTools?: boolean } = {}): string[] {
  profile = safeProfile(profile);
  if (!opts || typeof opts !== "object") opts = {};
  const editLine =
    profile.editFormat === "search-replace"
      ? "EDIT uses <<<<<<< OLD … ======= … >>>>>>> NEW search-replace blocks (unified diffs are rejected)."
      : profile.editFormat === "diff"
        ? "EDIT takes a unified diff (@@ hunks) after the path line (search-replace blocks are rejected)."
        : "This harness edits whole-file: use WRITE with the complete file content instead of EDIT.";
  // W3 (2026-12-08): the format names here were "json"/"xml", which no
  // profile carries (native/json-fence/xml-invoke/ra-text) — every
  // profile silently got the RA-text line. Map the real formats.
  const tc = wobj(profile.toolCall);
  const repairNote = `malformed calls are repaired at most ${clampInt(tc.maxRepairAttempts, 0, 5, 2)} times in a row (${echoId(tc.repair)})`;
  const formatLine =
    tc.format === "native"
      ? `Tool calls may be native function calls or JSON objects {"name": "READ", "args": {…}} — keep them clean; ${repairNote}.`
      : tc.format === "json-fence"
        ? `Tool calls may be fenced JSON (\`\`\`json {"name": "READ", "args": {…}} \`\`\`) or plain JSON objects — keep them clean; ${repairNote}.`
        : tc.format === "xml-invoke"
          ? "Tool calls may be XML <invoke name=\"READ\">…</invoke> blocks."
          : "Tool calls use the RA text verbs shown below.";
  // A run offered no WRITE/EDIT verb (e.g. bash-only tool set) must
  // not be told how EDIT works — that would re-offer a refused tool.
  return opts.editTools === false ? [formatLine] : [formatLine, editLine];
}
