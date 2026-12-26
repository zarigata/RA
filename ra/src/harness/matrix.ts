// Harness matrix — RA's per-model harness registry (P4.2).
//
// Frontier models have converged on raw coding ability; the harness around a
// model is what moves benchmark scores (Terminal-Bench scores harness+model
// pairs). This registry is RA's answer: for every top model, a tuned profile
// — context budget + pressure thresholds, prompt style, tool-call format +
// repair strategy, edit format, temperature/reasoning, retry + self-review
// strictness, role fit, cost/latency tier — resolved automatically per model.
//
// Maintainability: tier defaults + family defaults + per-model overrides.
// A profile counts as "tuned" only with a recorded eval result (P4.3); until
// then it is labelled provisional. The offline smoke gate (smoke.ts) proves
// the harness machinery per profile without spending on live model calls.

export type HarnessTier =
  | "frontier-cloud"
  | "mid-cloud"
  | "code-specialized"
  | "local-large"
  | "local-small";

export type PromptStyle = "xml-sections" | "markdown" | "compact" | "minimal";
export type ToolCallFormat = "native" | "xml-invoke" | "json-fence" | "ra-text";
export type RepairStrategy = "strict" | "lenient" | "aggressive";
export type EditFormat = "search-replace" | "diff" | "whole-file";
export type ReasoningLevel = "none" | "low" | "medium" | "high" | "max";
export type SelfReview = "none" | "on-failure" | "always";
export type CostTier = "free-local" | "low" | "mid" | "high" | "frontier";
export type LatencyTier = "fast" | "balanced" | "slow";
export type EvalStatus = "provisional" | "smoke-passed" | "live-eval";

/**
 * Effort knee (ROADMAP 628, 2026-12-13 meta-watch): effort is a
 * routing axis with a knee, not max-by-default. A knee is recorded
 * ONLY where sweep evidence exists — absent = no knee known, current
 * behaviour, never an invented knee. Evidence tiers: "vendor"
 * numbers are labelled vendor and do NOT move routing until an RA
 * bench reproduces them; "recorded" (fixture/recorded-lane bench)
 * and "live" knees cap volume-role default effort in effortFor.
 * Points carry the sweep rows behind the knee ($/task + pass rate)
 * so records/Board can show the $/task table with its label.
 */
export type EffortKneeEvidence = "vendor" | "recorded" | "live";
export interface EffortKneePoint {
  level: ReasoningLevel;
  /** Pass rate 0..1 at this level, when the sweep reports one. */
  passRate?: number;
  /** Mean USD per task at this level, when the sweep reports one. */
  usdPerTask?: number;
}
export interface EffortKnee {
  level: ReasoningLevel;
  evidence: EffortKneeEvidence;
  /** Provenance label, e.g. "vendor sweep 2026-12-11, TB 4.1". */
  source: string;
  points?: EffortKneePoint[];
}

export interface RoleFit {
  planner: number; // 0..5
  builder: number;
  critic: number;
  scout: number;
}

/**
 * Dated-checkpoint pin (meta-watch 2026-12-16): DeepSeek swapped the
 * checkpoint behind the stable `deepseek-flash` id on Dec 14 (1214)
 * with no id/price change, so a profile keyed to a floating alias
 * silently re-tunes. `tag` records the dated checkpoint verbatim as
 * the vendor writes it (MMDD / YYMM / YYYYMMDD / YYYY-MM-DD) where
 * known — never an invented date. `floating: true` marks an alias
 * known to move under its id. Absent = checkpoint unknown, named as
 * unknown by `ra harness audit`, never guessed.
 */
export interface ProfileCheckpoint {
  tag?: string;
  floating?: boolean;
  note?: string;
}

/**
 * Scheduled removal (meta-watch 2026-12-13): vendors retire model
 * ids on a published schedule (Copilot removals due 2026-12-14);
 * `ra harness audit` used to name superseded ids only after the
 * fact. `date` is the vendor-stated removal day (YYYY-MM-DD, real
 * calendar date — never invented; absent = no known removal).
 * `successor` is the profile id / lane to move to, when the vendor
 * or the catalog names one; audit checks it resolves to a real
 * profile and never fabricates one. `note` carries provenance
 * (where the date was read).
 */
export interface ProfileRemoval {
  date: string;
  successor?: string;
  note?: string;
}

/**
 * Evidence tier (meta-watch 2026-12-10, ROADMAP 518): what a score
 * actually measures. `bare-model` = the model alone; `harness-paired`
 * = model+harness as a pair (RA's own profile-vs-generic bench legs);
 * `adapter` = weights (LoRA) trained inside a specific harness — the
 * number belongs to adapter+harness, never to the bare model, and
 * does not transfer to a different harness. Adapter rows must name
 * the adapter and its training harness; the selector gate refuses
 * adapter-tier records as bare-model/tuned evidence.
 */
export type EvidenceTier = "bare-model" | "harness-paired" | "adapter";

/**
 * Required runtime feature (meta-watch 2026-12-18, ROADMAP 796):
 * some open weights only run at full strength on a patched runtime —
 * stock llama.cpp/vLLM/SGLang/Ollama load them silently degraded
 * (Sabi Noema-1.5 LoopRes: a third of compute gone, answers still
 * plausible), so bench numbers under-rate the model and nothing
 * names why. A profile declares the feature it needs, what silently
 * degrades without it, and how the operator verifies the patched
 * runtime is actually in force. Local discovery/doctor and agent
 * bind warn BY NAME when RA cannot verify the feature; the operator
 * who verified it (e.g. startup log) records that via
 * RA_VERIFIED_RUNTIME_FEATURES. Absent = no known requirement,
 * behaviour unchanged. Warning-only: never refuses a bind, never
 * part of the profile fingerprint (evidence is not voided by it).
 */
export interface RuntimeFeatureRequirement {
  /** Stable feature id, e.g. "loopres-second-pass". */
  feature: string;
  /** What silently degrades on a stock runtime. */
  degraded: string;
  /** How the operator verifies the patched runtime is in force. */
  verify: string;
}

export interface AdapterEvidence {
  /** Adapter id as published, e.g. "inkling-2-mini-codex-adapted". */
  adapterId: string;
  /** Harness the adapter was trained inside, e.g. "codex". */
  trainingHarness: string;
  /** ISO date the evidence was published/read (YYYY-MM-DD). */
  date: string;
  /** Claim verbatim-ish with its source label, e.g. "[maker card]". */
  claim: string;
}

export interface HarnessProfile {
  /** Canonical profile id, e.g. "claude-opus-5.5". */
  id: string;
  /** Display name. */
  model: string;
  family: string;
  tier: HarnessTier;
  /** Substrings matched against the bare model id (longest match wins). */
  aliases: string[];
  /** Nominal context window in tokens (marketing number, for reference). */
  contextWindow: number;
  /** Tokens RA plans against (usable window after reserves/caps). */
  contextBudget: number;
  /** Fractions of contextBudget: wrap-up mode / checkpoint-and-continue. */
  pressure: { low: number; critical: number };
  promptStyle: PromptStyle;
  toolCall: { format: ToolCallFormat; repair: RepairStrategy; maxRepairAttempts: number };
  editFormat: EditFormat;
  temperature: number;
  reasoning: ReasoningLevel;
  retry: { maxAttempts: number; selfReview: SelfReview };
  roles: RoleFit;
  costTier: CostTier;
  latencyTier: LatencyTier;
  evalStatus: EvalStatus;
  notes: string;
  /**
   * Compaction survival contract (P6.4 video lessons): when to fold
   * context and what must survive the fold. `thresholdFrac` is the
   * fraction of the nominal window at which compaction fires (the
   * usable budget still caps it) — a per-model cost/quality
   * tradeoff, not a constant (Claude Code compacts ~400k on 1M
   * windows; NoLiMa context rot argues for well under the window).
   * `verbatimTail` newest messages are never paraphrased (pi);
   * `reinjectFiles` most-recently edited files are re-read from
   * disk after compaction.
   */
  compaction: { thresholdFrac: number; verbatimTail: number; reinjectFiles: number };
  /**
   * Tool-output shaping (P6.4 error-visibility fidelity): head+tail
   * character budget for a tool result before shaping, plus how
   * many context lines ride along with each preserved error line.
   * Error lines are always preserved; the full output stays
   * retrievable session-side (tool-output.ts).
   */
  toolOutput: { headTailChars: number; errorContextLines: number };
  /** Dated-checkpoint pin / known-floating mark; absent = unknown. */
  checkpoint?: ProfileCheckpoint;
  /** Vendor-scheduled removal date + successor; absent = none known. */
  removal?: ProfileRemoval;
  /** Adapter-tier evidence rows; absent = none known. Never bare-model. */
  adapterEvidence?: AdapterEvidence[];
  /** Effort knee from sweep evidence; absent = none known. */
  effortKnee?: EffortKnee;
  /** Runtime features the weights need to run undegraded locally;
   * absent = none known. See RuntimeFeatureRequirement. */
  requiredRuntimeFeatures?: RuntimeFeatureRequirement[];
}

type ProfilePatch = Partial<Omit<HarnessProfile, "id" | "model" | "family" | "tier" | "aliases">>;

const TIER_DEFAULTS: Record<HarnessTier, ProfilePatch> = {
  "frontier-cloud": {
    contextWindow: 1_000_000,
    contextBudget: 400_000,
    pressure: { low: 0.75, critical: 0.92 },
    promptStyle: "xml-sections",
    toolCall: { format: "native", repair: "lenient", maxRepairAttempts: 2 },
    editFormat: "search-replace",
    temperature: 0.2,
    reasoning: "high",
    retry: { maxAttempts: 3, selfReview: "on-failure" },
    roles: { planner: 5, builder: 5, critic: 5, scout: 4 },
    costTier: "frontier",
    latencyTier: "balanced",
    evalStatus: "smoke-passed",
    notes: "",
    // 1M-class windows: compact at 40% of window (Claude Code's Dec-1
    // ~400k/1M point) — context rot (NoLiMa) makes the back half of a
    // mega-window worth less than the summary that replaces it.
    compaction: { thresholdFrac: 0.4, verbatimTail: 8, reinjectFiles: 5 },
    toolOutput: { headTailChars: 12_000, errorContextLines: 2 },
  },
  "mid-cloud": {
    contextWindow: 256_000,
    contextBudget: 160_000,
    pressure: { low: 0.72, critical: 0.9 },
    promptStyle: "markdown",
    toolCall: { format: "native", repair: "lenient", maxRepairAttempts: 2 },
    editFormat: "search-replace",
    temperature: 0.2,
    reasoning: "medium",
    retry: { maxAttempts: 3, selfReview: "on-failure" },
    roles: { planner: 4, builder: 4, critic: 3, scout: 4 },
    costTier: "mid",
    latencyTier: "fast",
    evalStatus: "smoke-passed",
    notes: "",
    compaction: { thresholdFrac: 0.55, verbatimTail: 6, reinjectFiles: 5 },
    toolOutput: { headTailChars: 10_000, errorContextLines: 2 },
  },
  "code-specialized": {
    contextWindow: 256_000,
    contextBudget: 160_000,
    pressure: { low: 0.7, critical: 0.9 },
    promptStyle: "compact",
    toolCall: { format: "native", repair: "aggressive", maxRepairAttempts: 3 },
    editFormat: "diff",
    temperature: 0.1,
    reasoning: "medium",
    retry: { maxAttempts: 3, selfReview: "always" },
    roles: { planner: 3, builder: 5, critic: 3, scout: 3 },
    costTier: "low",
    latencyTier: "fast",
    evalStatus: "smoke-passed",
    notes: "",
    compaction: { thresholdFrac: 0.55, verbatimTail: 6, reinjectFiles: 5 },
    toolOutput: { headTailChars: 10_000, errorContextLines: 2 },
  },
  "local-large": {
    contextWindow: 256_000,
    contextBudget: 96_000,
    pressure: { low: 0.65, critical: 0.88 },
    promptStyle: "compact",
    toolCall: { format: "json-fence", repair: "aggressive", maxRepairAttempts: 3 },
    editFormat: "search-replace",
    temperature: 0.15,
    reasoning: "medium",
    retry: { maxAttempts: 4, selfReview: "always" },
    roles: { planner: 3, builder: 4, critic: 2, scout: 3 },
    costTier: "free-local",
    latencyTier: "balanced",
    evalStatus: "smoke-passed",
    notes: "Budget assumes a 32k–128k num_ctx server cap; usable window is clamped again at runtime by context-limits.",
    compaction: { thresholdFrac: 0.6, verbatimTail: 6, reinjectFiles: 5 },
    toolOutput: { headTailChars: 8_000, errorContextLines: 1 },
  },
  "local-small": {
    contextWindow: 128_000,
    contextBudget: 24_000,
    pressure: { low: 0.6, critical: 0.85 },
    promptStyle: "minimal",
    toolCall: { format: "ra-text", repair: "aggressive", maxRepairAttempts: 3 },
    editFormat: "whole-file",
    temperature: 0.1,
    reasoning: "low",
    retry: { maxAttempts: 4, selfReview: "always" },
    roles: { planner: 2, builder: 3, critic: 1, scout: 2 },
    costTier: "free-local",
    latencyTier: "fast",
    evalStatus: "smoke-passed",
    notes: "Whole-file edits: small models mangle diffs; one file per step, verify after every write.",
    compaction: { thresholdFrac: 0.6, verbatimTail: 4, reinjectFiles: 3 },
    toolOutput: { headTailChars: 6_000, errorContextLines: 1 },
  },
};

const FAMILY_DEFAULTS: Record<string, ProfilePatch> = {
  anthropic: {
    promptStyle: "xml-sections",
    toolCall: { format: "native", repair: "lenient", maxRepairAttempts: 2 },
  },
  openai: {
    promptStyle: "markdown",
    toolCall: { format: "native", repair: "strict", maxRepairAttempts: 2 },
  },
  google: {
    promptStyle: "markdown",
    toolCall: { format: "native", repair: "lenient", maxRepairAttempts: 2 },
  },
  deepseek: {
    promptStyle: "compact",
    toolCall: { format: "native", repair: "aggressive", maxRepairAttempts: 3 },
  },
  "zhipu-glm": {
    promptStyle: "compact",
    toolCall: { format: "native", repair: "aggressive", maxRepairAttempts: 3 },
  },
  "moonshot-kimi": {
    promptStyle: "markdown",
    toolCall: { format: "native", repair: "lenient", maxRepairAttempts: 2 },
  },
  minimax: {
    promptStyle: "compact",
    toolCall: { format: "native", repair: "aggressive", maxRepairAttempts: 3 },
  },
  qwen: {
    promptStyle: "compact",
    toolCall: { format: "json-fence", repair: "aggressive", maxRepairAttempts: 3 },
  },
  meta: {
    promptStyle: "markdown",
    toolCall: { format: "native", repair: "lenient", maxRepairAttempts: 2 },
  },
  mistral: {
    promptStyle: "compact",
    toolCall: { format: "native", repair: "aggressive", maxRepairAttempts: 3 },
  },
  xai: {
    promptStyle: "markdown",
    toolCall: { format: "native", repair: "lenient", maxRepairAttempts: 2 },
  },
  nvidia: {
    promptStyle: "compact",
    toolCall: { format: "native", repair: "aggressive", maxRepairAttempts: 3 },
  },
  xiaomi: {
    promptStyle: "compact",
    toolCall: { format: "native", repair: "aggressive", maxRepairAttempts: 3 },
  },
  tencent: {
    promptStyle: "compact",
    toolCall: { format: "native", repair: "aggressive", maxRepairAttempts: 3 },
  },
  baidu: {
    promptStyle: "compact",
    toolCall: { format: "native", repair: "aggressive", maxRepairAttempts: 3 },
  },
  cohere: {
    promptStyle: "markdown",
    toolCall: { format: "native", repair: "lenient", maxRepairAttempts: 2 },
  },
  stepfun: {
    promptStyle: "compact",
    toolCall: { format: "native", repair: "aggressive", maxRepairAttempts: 3 },
  },
  recursive: {
    promptStyle: "compact",
    toolCall: { format: "native", repair: "aggressive", maxRepairAttempts: 3 },
  },
  upstage: {
    promptStyle: "compact",
    toolCall: { format: "native", repair: "lenient", maxRepairAttempts: 2 },
  },
  ornith: {
    promptStyle: "compact",
    toolCall: { format: "native", repair: "aggressive", maxRepairAttempts: 3 },
  },
  poolside: {
    promptStyle: "compact",
    toolCall: { format: "native", repair: "aggressive", maxRepairAttempts: 3 },
  },
  typesafe: {
    promptStyle: "compact",
    toolCall: { format: "native", repair: "aggressive", maxRepairAttempts: 3 },
  },
  bonsai: {
    // W3 (2026-12-08): gateway Bonsai lane. The code-27b sibling earned
    // aggressive repair live (P6.1); the bare gateway id inherits the
    // family shape until its own live cells differentiate it.
    promptStyle: "compact",
    toolCall: { format: "native", repair: "aggressive", maxRepairAttempts: 3 },
  },
  cognition: {
    // Matrix-refresh 2026-12-09: Devin SWE-2, new family. Dialect
    // unproven on a served route — conservative code-specialist shape
    // (compact + aggressive repair) PROVISIONAL until live cells.
    promptStyle: "compact",
    toolCall: { format: "native", repair: "aggressive", maxRepairAttempts: 3 },
  },
  microsoft: {
    // Matrix-refresh 2026-12-07: MAI-Code-1-Flash, new family.
    // Dialect unproven on a served route — conservative
    // code-specialist shape PROVISIONAL until live cells.
    promptStyle: "compact",
    toolCall: { format: "native", repair: "aggressive", maxRepairAttempts: 3 },
  },
  generic: {},
};

function profile(
  id: string,
  model: string,
  family: string,
  tier: HarnessTier,
  aliases: string[],
  patch: ProfilePatch = {},
): HarnessProfile {
  const merged: ProfilePatch = {
    ...TIER_DEFAULTS[tier],
    ...FAMILY_DEFAULTS[family],
    ...patch,
  };
  // Mega-window rule (P6.4): a ≥1M nominal window compacts at ≤40%
  // of window unless a patch explicitly says otherwise — the Dec-1
  // Claude Code point. validateProfile enforces the cap.
  if ((merged.contextWindow ?? 0) >= 1_000_000 && merged.compaction && !patch.compaction) {
    merged.compaction = { ...merged.compaction, thresholdFrac: Math.min(merged.compaction.thresholdFrac, 0.4) };
  }
  // W1-m matrix entry bounds (2026-12-25): nested defaults were
  // shared by reference — mutating one profile's pressure/retry
  // poisoned every sibling. Clone nested values (all JSON-safe);
  // valid profiles are value-identical.
  const clone = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)) as T);
  return {
    id,
    model,
    family,
    tier,
    aliases: [...aliases],
    contextWindow: merged.contextWindow!,
    contextBudget: merged.contextBudget!,
    pressure: clone(merged.pressure!),
    promptStyle: merged.promptStyle!,
    toolCall: clone(merged.toolCall!),
    editFormat: merged.editFormat!,
    temperature: merged.temperature!,
    reasoning: merged.reasoning!,
    retry: clone(merged.retry!),
    roles: clone(merged.roles!),
    costTier: merged.costTier!,
    latencyTier: merged.latencyTier!,
    evalStatus: merged.evalStatus!,
    notes: merged.notes ?? "",
    compaction: clone(merged.compaction!),
    toolOutput: clone(merged.toolOutput!),
    ...(merged.checkpoint ? { checkpoint: clone(merged.checkpoint) } : {}),
    ...(merged.removal ? { removal: clone(merged.removal) } : {}),
    ...(merged.adapterEvidence ? { adapterEvidence: clone(merged.adapterEvidence) } : {}),
    ...(merged.effortKnee ? { effortKnee: clone(merged.effortKnee) } : {}),
    ...(merged.requiredRuntimeFeatures ? { requiredRuntimeFeatures: clone(merged.requiredRuntimeFeatures) } : {}),
  };
}

/** Top-100 by real usage + benchmark presence (docs/META_LOG.md 2026-12-04;
 *  profiles 26–50 ranked in docs/HARNESS_MATRIX.md P4.3 slice 1, 51–75
 *  slice 2, 76–100 slice 3). */
export const HARNESS_PROFILES: HarnessProfile[] = [
  profile("claude-opus-5.5", "Claude Opus 5.5", "anthropic", "frontier-cloud", ["claude-opus-5.5", "opus-5.5", "codder-claude-opus-5-5", "claude-opus-5-5"], {
    reasoning: "max",
    notes: "TB 4.1 #2 (65.8%, Claude Code). Leads Implementation spend on OpenRouter. Default planner/critic. Feverdream serves it as codder-claude-opus-5-5 (owned_by codder, 156k ctx — gateway-claimed identity, suspicion labelled; leverage lane).",
  }),
  profile("claude-opus-5", "Claude Opus 5", "anthropic", "frontier-cloud", ["claude-opus-5", "opus-5"], {
    reasoning: "max",
    notes: "SWE-Bench Pro V2 #1 (99.4% scale score, Claude Code xhigh).",
  }),
  profile("claude-opus-4.8", "Claude Opus 4.8", "anthropic", "frontier-cloud", ["claude-opus-4.8", "opus-4.8", "claude-opus-4.7", "opus-4.7", "claude-opus-4.5", "opus-4.5"], {
    contextWindow: 200_000,
    contextBudget: 160_000,
    notes: "Opus 4.5 holds official SWE-bench Verified 79.2%; 4.7 leads Epoch constant-scaffold 83.5%; 4.8 maker-reported 88.6%.",
  }),
  profile("claude-fable-5.2", "Claude Fable 5.2", "anthropic", "frontier-cloud", ["claude-fable-5", "fable-5"], {
    reasoning: "max",
    costTier: "frontier",
    notes: "TB 4.1 #3 (65.8%). Premium tier — reserve for critic/synthesis roles.",
  }),
  profile("claude-sonnet-5.5", "Claude Sonnet 5.5", "anthropic", "mid-cloud", ["claude-sonnet-5.5", "sonnet-5.5", "claude-sonnet-5", "sonnet-5", "claude-sonnet-4", "sonnet-4", "codder-claude-sonnet-5-5", "claude-sonnet-5-5"], {
    contextWindow: 1_000_000,
    contextBudget: 320_000,
    roles: { planner: 4, builder: 5, critic: 4, scout: 4 },
    notes: "Workhorse builder: near-frontier coding at mid cost. FeverBug's Wave-5 external bench ran Sonnet 5.5 at 20/20 + 9/9. Feverdream serves it as codder-claude-sonnet-5-5 (owned_by codder, 156k ctx — gateway-claimed identity, suspicion labelled; leverage lane).",
  }),
  profile("claude-haiku-5.5", "Claude Haiku 5.5", "anthropic", "mid-cloud", ["claude-haiku", "haiku"], {
    costTier: "low",
    roles: { planner: 2, builder: 3, critic: 2, scout: 5 },
    notes: "Scout/summarizer lane: fast, cheap, high-volume reads.",
  }),
  profile("gpt-6.3-astra", "GPT-6.3 Astra", "openai", "frontier-cloud", ["gpt-6.3-astra", "gpt-6.3"], {
    // Vendor effort sweep (2026-12-11 launch, META_LOG 2026-12-12/13):
    // low 49.7%/$0.68 (regresses vs 6.2), medium 62.4%/$1.31, max
    // 67.3%/$4.40 per TB 4.1 task — medium is the $/point knee, so the
    // profile floor is high, not max (PROVISIONAL until RA live cells).
    reasoning: "high",
    effortKnee: {
      level: "medium",
      evidence: "vendor",
      source: "vendor effort sweep 2026-12-11, TB 4.1 (META_LOG 2026-12-12/13)",
      points: [
        { level: "low", passRate: 0.497, usdPerTask: 0.68 },
        { level: "medium", passRate: 0.624, usdPerTask: 1.31 },
        { level: "max", passRate: 0.673, usdPerTask: 4.4 },
      ],
    },
    notes: "Shipped 2026-12-11. TB 4.1 67.3% @ $4.40/task [vendor, no independent reproduction yet; board leader Copilot Fusion 71.2%]. $8/$40 per Mtok, persistent mode to 24h/problem. Default in Codex CLI 0.177.3, GA in Copilot/Bedrock. Inference-only resolution until a served route exists.",
  }),
  profile("gpt-6.2-astra", "GPT-6.2 Astra", "openai", "frontier-cloud", ["gpt-6.2", "gpt-6", "gpt-5.6"], {
    reasoning: "max",
    notes: "TB 4.1 #6 (62.1%, Codex). Strong terminal-task builder.",
  }),
  profile("gpt-5.5", "GPT-5.5", "openai", "frontier-cloud", ["gpt-5.5", "gpt-5.4"], {
    reasoning: "high",
    notes: "Epoch Verified #2 (80.6% xhigh); SWE-Bench Pro #2 (59.1%). Codex TB 2.0 top named CLI agent (82.2%).",
  }),
  profile("gpt-5.6-sol", "GPT-5.6 Sol", "openai", "mid-cloud", ["gpt-5.6-sol", "gpt-5"], {
    roles: { planner: 4, builder: 4, critic: 3, scout: 3 },
    notes: "Value OpenAI lane; strict tool-call repair (native calls are reliable).",
  }),
  profile("gemini-4-carbon", "Gemini 4 Carbon", "google", "frontier-cloud", ["gemini-4-carbon", "gemini-4"], {
    reasoning: "high",
    notes: "TB 4.1 #4 (64.5%, Antigravity CLI). 1M-class window: scout over whole repos.",
  }),
  profile("gemini-4-neon", "Gemini 4 Neon", "google", "mid-cloud", ["gemini-4-neon", "gemini-3.5", "gemini-3-flash"], {
    costTier: "low",
    roles: { planner: 3, builder: 4, critic: 3, scout: 5 },
    notes: "Price weapon ($3/$15 vs Opus 5.5 $4/$20). Gemini 3.5 Flash: Epoch Verified #3 (79.3%). Evidence refresh 2026-12-09 (meta-watch): OpenRouter Implementation-category coding spend #2 at 11.9% through Dec 7 [usage tier, secondary] — paid coding spend, not a benchmark score.",
  }),
  profile("gemini-3-pro", "Gemini 3 Pro", "google", "frontier-cloud", ["gemini-3-pro", "gemini-3.1-pro"], {
    contextWindow: 1_000_000,
    contextBudget: 400_000,
    notes: "Official Verified #2 (77.4%). Long-context planner/scout.",
  }),
  profile("muse-spark-1.1", "Muse Spark 1.1", "meta", "frontier-cloud", ["muse-spark"], {
    reasoning: "high",
    notes: "SWE-Bench Pro #1 (61.5%, mini-SWE-agent). Multi-file long-horizon strength.",
  }),
  profile("deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "deepseek", "mid-cloud", ["deepseek-v4.1-flash", "deepseek-v4", "deepseek"], {
    costTier: "low",
    roles: { planner: 3, builder: 4, critic: 2, scout: 4 },
    notes: "Usage king: 43.0% of OpenRouter tokens (week of 23 Nov 2026). Volume builder; aggressive repair pays off.",
  }),
  profile("deepseek-v4-pro", "DeepSeek V4 Pro", "deepseek", "mid-cloud", ["deepseek-v4-pro"], {
    roles: { planner: 4, builder: 4, critic: 3, scout: 3 },
    notes: "Vals Verified 96.4% (maker-board). Critic-capable DeepSeek lane.",
  }),
  profile("glm-5.3-flash", "GLM 5.3 Flash", "zhipu-glm", "mid-cloud", ["glm-5.3-flash", "glm-5", "glm-4", "glm-coding-plan-flash"], {
    costTier: "low",
    notes: "GLM 5.2: Epoch Verified 78.7% (max). FeverBug's current cloud BIG default family (glm-5.2 in ra.json). Feverdream served id: glm-coding-plan-flash (volume lane, coder-first wave lead).",
  }),
  profile("kimi-k3.1-pro", "Kimi K3.1 Pro", "moonshot-kimi", "mid-cloud", ["kimi-k3", "kimi-k2", "kimi"], {
    contextWindow: 256_000,
    roles: { planner: 4, builder: 4, critic: 3, scout: 4 },
    // Iteration-2 (NVIDIA wave 2026-12-09/10): TB clean 11.1% vs generic
    // 36.1% (−25) with 23/27 clean profile rows timeout-class — every one
    // a gateway 503 queue-overload death mid-run (verifyError chatStream
    // 503, 0 rows at the 900s deadline, median wall 140s). Tool failures
    // 0/80 both arms, so repair is not the lever; riding out transient
    // 503s is. retry.maxAttempts 5 → 4 transient retries (generic 2) and
    // a 4-nudge completion-repair bound. Reasoning stays medium (cloud
    // volume floor makes 'low' a no-op — wiring.ts effortFor).
    retry: { maxAttempts: 5, selfReview: "on-failure" },
    latencyTier: "slow",
    notes: "TB 4.1 #11 (59.7%, Claude Code harness). Kimi K3: Pro V2 97.7%. LIVE 2026-12-09/10 (NVIDIA wave): TB repair target (503-timeout lever, iteration-2 retry raise); Pro NOT SCOREABLE (36/48 provider-error rows, bench-2026-12-10T15-31-37) — scoreable Pro re-fire owed.",
  }),
  profile("minimax-m2.5", "MiniMax M2.5 / M3", "minimax", "code-specialized", ["minimax-m3", "minimax-m2", "minimax"], {
    roles: { planner: 3, builder: 4, critic: 2, scout: 3 },
    notes: "M2.5 (high): official Verified 75.8% — open-weight leader class. M3.1 Flash: Pro V2 96.6%.",
  }),
  profile("qwen3-coder-480b", "Qwen3 Coder 480B (hosted)", "qwen", "code-specialized", ["qwen3-coder-480b", "qwen3-coder:480b"], {
    contextWindow: 256_000,
    notes: "SWE-Bench Pro 38.7%. Hosted code specialist; diff edits + always self-review.",
  }),
  profile("hy4-flash", "Hy4 flash", "tencent", "mid-cloud", ["hy4-flash"], {
    costTier: "low",
    notes: "#2 by OpenRouter token share (6.2%). Thin public benchmark record — profile is conservative until P4.3 evals land.",
  }),
  profile("qwen3-coder-30b", "Qwen3 Coder 30B (local)", "qwen", "local-large", ["qwen3-coder:30b", "qwen3-coder-30b", "qwen3-coder"], {
    editFormat: "search-replace",
    roles: { planner: 3, builder: 5, critic: 2, scout: 3 },
    notes: "Best local coder per GB (30B MoE, 3.3B active, 256K nominal). FeverBug LAN small-lane default class.",
  }),
  profile("qwen3.8-27b", "Qwen3.8 27B (local)", "qwen", "local-large", ["qwen3.8", "qwen3.6", "qwen3.5", "qwen38-super", "tsdata-qwen3.8-27b-uncensored", "tsdata-qwen3.8"], {
    roles: { planner: 4, builder: 4, critic: 3, scout: 3 },
    notes: "24GB-class local pick (262K, vision). FeverBug's configured small model family (qwen3.8:latest). Feverdream served ids (inferred mapping): qwen38-super, tsdata-qwen3.8 (route BROKEN 2026-12-05: gateway 'model qwen3.8 does not exist'), tsdata-qwen3.8-27b-uncensored.",
  }),
  profile("sabi-noema-1.5", "Sabi Noema-1.5 27B (local)", "sabi", "local-large", ["sabi-noema-1.5"], {
    roles: { planner: 4, builder: 5, critic: 3, scout: 3 },
    requiredRuntimeFeatures: [{
      feature: "loopres-second-pass",
      degraded: "stock vLLM/SGLang/llama.cpp/Ollama load Noema-1.5 without the LoopRes second pass through layers 16-47 — a third of compute silently gone, answers still plausible, bench numbers under-rate the model",
      verify: "run Sabi's per-runtime patch and confirm the startup log shows loopres = R=2, then set RA_VERIFIED_RUNTIME_FEATURES=loopres-second-pass",
    }],
    notes: "Meta-watch 2026-12-18: open-weight 27B (Apache 2.0, Dec 17) on Qwen3.8-27B + LoopRes second pass through layers 16-47. SILENT-DEGRADATION HAZARD: stock vLLM/SGLang/llama.cpp load it without the second pass (a third of compute gone, answers still plausible) — needs Sabi's per-runtime patch, verified via startup log (loopres = R=2). Maker numbers only [vendor harness]: TB 2.1 78.7 vs base 73.0, tau2 tool use 92.1, DeepSWE 50.4. Bare 'noema-1.5' deliberately NOT an alias (unrelated NoemaAI namesakes). Smoke-passed only — not tuned until live evals land.",
  }),
  profile("devstral-24b", "Devstral 24B (local)", "mistral", "local-large", ["devstral"], {
    editFormat: "search-replace",
    roles: { planner: 3, builder: 4, critic: 2, scout: 3 },
    notes: "Only local coder with a hard agentic number: 46.8% SWE-Bench Verified at 14GB.",
  }),
  profile("gpt-oss-20b", "gpt-oss 20B (local)", "openai", "local-large", ["gpt-oss"], {
    toolCall: { format: "native", repair: "aggressive", maxRepairAttempts: 3 },
    promptStyle: "compact",
    notes: "16GB-RAM local lane (MXFP4, 128K). Harmony-format quirks → aggressive repair.",
  }),
  profile("qwen2.5-coder-7b", "Qwen2.5 Coder 7B (local small)", "qwen", "local-small", ["qwen2.5-coder:7b", "qwen2.5-coder", "qwen2.5"], {
    notes: "Most-pulled coding family on Ollama (24.3M). Small-lane representative: whole-file edits, minimal prompts, verify everything.",
  }),
  // ---- P4.3 slice 1: profiles 26–50, ranked by real usage (HARNESS_MATRIX.md) ----
  profile("gpt-6-luna", "GPT-6 Luna", "openai", "mid-cloud", ["gpt-6-luna"], {
    contextWindow: 1_050_000,
    contextBudget: 320_000,
    costTier: "low",
    roles: { planner: 3, builder: 4, critic: 3, scout: 5 },
    notes: "OpenRouter #6 by tokens (3.21%, 33.4T/30d) at $0.10/$0.50 — volume scout/builder lane. Strict repair (OpenAI native calls).",
  }),
  profile("gpt-5.6-luna", "GPT-5.6 Luna", "openai", "mid-cloud", ["gpt-5.6-luna"], {
    costTier: "low",
    roles: { planner: 3, builder: 4, critic: 2, scout: 5 },
    notes: "OpenRouter #8 (1.86%, +1.48pp/7d — fastest riser in the top 10). Cheap high-volume lane.",
  }),
  profile("nemotron-3-ultra", "Nemotron 3 Ultra 550B", "nvidia", "mid-cloud", ["nemotron-3-ultra", "nemotron-3", "nemotron-bolt", "nemotron"], {
    roles: { planner: 4, builder: 4, critic: 3, scout: 3 },
    // Iteration-2 (NVIDIA wave 2026-12-11, Pro bench-2026-12-11T01-55-48):
    // clean 83.3% vs generic 95.8% (−12.5); the entire deficit is
    // pro-py-parser 0/3 — all three rows emitted the `TOOL: READ` header
    // dialect with 0 tool attempts under lenient repair. The dialect now
    // repairs at every level (repair.ts tool-header); aggressive + 3
    // attempts covers nemotron's remaining non-native drift. Everything
    // else was clean (260 tool attempts, 0 failures, 1 wrong-answer).
    toolCall: { format: "native", repair: "aggressive", maxRepairAttempts: 3 },
    notes: "OpenRouter #9 (1.78%, 16.3T/30d). NVIDIA open MoE (550B-A55B, LatentMoE+MTP). LIVE 2026-12-11 (NVIDIA wave Pro): narrow repair target — pro-py-parser 0/3 on the TOOL: header dialect (now repaired); all other tasks 20/21. Re-gate after iteration-2.",
  }),
  profile("minimax-m3.1-flash", "MiniMax M3.1 Flash", "minimax", "code-specialized", ["minimax-m3.1"], {
    contextWindow: 1_050_000,
    contextBudget: 320_000,
    costTier: "low",
    // Iteration-2 pacing (NVIDIA wave 2026-12-09/10): TB clean 25.0% vs
    // generic 6.7% (+18.3) on persistence (540 tool attempts vs 170 —
    // aggressive repair + always self-review + retries; kept). Pro clean
    // 6.7% vs 70.8%: profile stalls at the 900s deadline (median clean
    // wall 900s vs generic 114s; 10/11 clean rows timeouts) with a 22%
    // tool-failure rate (16/72) under diff edits vs generic's 11%
    // (29/263) under search-replace — diff hunk failures on Pro-sized
    // files burn slow calls until the deadline. Search-replace is the
    // Pro-proven format (generic Pro + qwen4 Pro +39.6); TB files are
    // small enough that the persistence machinery, not the edit format,
    // carries the TB gain. Suite-aware formats are not supported by the
    // profile system (single editFormat field), so this is the global
    // pacing fix. Route is slow (504s both suites): latencyTier slow.
    editFormat: "search-replace",
    latencyTier: "slow",
    notes: "OpenRouter #10 (1.75%, 18.5T/30d) at $0.075/$0.30. Pro V2 96.6%. LIVE 2026-12-09/10 (NVIDIA wave): TB positive (+18.3 clean, needs a 2nd live TB summary to judge); Pro repair target (900s stalls under diff edits → iteration-2 search-replace). Always self-review + aggressive repair retained for TB persistence.",
  }),
  profile("glm-5.3", "GLM 5.3", "zhipu-glm", "mid-cloud", ["glm-5.3", "glm-coding-plan"], {
    contextWindow: 1_000_000,
    contextBudget: 320_000,
    roles: { planner: 4, builder: 4, critic: 4, scout: 3 },
    notes: "OpenRouter #13 (1.38%). Full GLM 5.3 (1M ctx) — critic-capable sibling of the Flash volume lane. Feverdream served id: glm-coding-plan (volume lane).",
  }),
  profile("muse-spark-1.3", "Muse Spark 1.3", "meta", "frontier-cloud", ["muse-spark-1.3"], {
    reasoning: "high",
    notes: "OpenRouter #15 (1.25%, Contributor listing). Successor lane to Spark 1.1 (Pro #1, 61.5%); long-horizon multi-file work.",
  }),
  profile("gpt-6.2-sol", "GPT-6.2 Sol", "openai", "mid-cloud", ["gpt-6.2-sol"], {
    roles: { planner: 4, builder: 5, critic: 3, scout: 3 },
    notes: "OpenRouter #21 (1.11%, +0.90pp/30d). Sol value lane under Astra; strict repair.",
  }),
  profile("mimo-v2.6-flash", "MiMo-V2.6 Flash", "xiaomi", "mid-cloud", ["mimo-v2.6-flash", "mimo"], {
    costTier: "low",
    roles: { planner: 3, builder: 4, critic: 2, scout: 4 },
    notes: "OpenRouter #23 (0.85%). Xiaomi volume lane; also a Nov-2026 Ollama local arrival (mimo-v2.6). 2026-12-06 meta-watch: usage 25→21, top mover (delta=4 board) — evidence tier refreshed, profile-iterate candidate when a live summary exists.",
  }),
  profile("gpt-6.1-sol", "GPT-6.1 Sol", "openai", "mid-cloud", ["gpt-6.1-sol"], {
    contextWindow: 1_000_000,
    contextBudget: 320_000,
    roles: { planner: 4, builder: 5, critic: 3, scout: 3 },
    notes: "OpenRouter #24 (0.71%). Provider-positioned coding model (~1M ctx); builder lane.",
  }),
  profile("gemini-3.8-flash", "Gemini 3.8 Flash", "google", "mid-cloud", ["gemini-3.8-flash", "gemini-3.8", "gemini-3.7-flash"], {
    contextWindow: 1_000_000,
    contextBudget: 320_000,
    costTier: "low",
    roles: { planner: 3, builder: 4, critic: 3, scout: 5 },
    notes: "OpenRouter #25 (0.70%). Flash scout lane; 1M-class window for whole-repo reads.",
  }),
  profile("gpt-6.1-terra", "GPT-6.1 Terra", "openai", "mid-cloud", ["gpt-6.1-terra", "gpt-5.6-terra"], {
    costTier: "low",
    roles: { planner: 3, builder: 3, critic: 2, scout: 4 },
    notes: "OpenRouter #27 (0.64%). Terra value lane under Sol; volume edits and scouting.",
  }),
  profile("glm-5.4", "GLM 5.4", "zhipu-glm", "mid-cloud", ["glm-5.4"], {
    contextWindow: 1_000_000,
    contextBudget: 320_000,
    roles: { planner: 4, builder: 4, critic: 4, scout: 3 },
    notes: "OpenRouter #29 (0.60%, rising). Newest GLM; inherits 5.3 shape until live evals differentiate. Evidence refresh 2026-12-10 (meta-watch): Loop Transformer flagship; included in GLM Coding Plan [maker/plan tier] — plan inclusion is distribution, not a benchmark score; no tuned claim until live evals. Weights refresh 2026-12-25 (meta-watch, queued 2026-12-24): open weights public Dec 23 (754B Loop Transformer, ~780 GB MXFP8 safetensors, 1M ctx [secondary, HF repo read by sources]); custom licence with $1B MaaS security-review gate — read licence before serving. Datacentre-class: never a local lane, no Ollama pick (llama.cpp b13688 text support does not change that). Smoke-passed only — not tuned.",
  }),
  profile("qwen3.8-flash", "Qwen3.8 Flash (hosted)", "qwen", "mid-cloud", ["qwen3.8-flash"], {
    costTier: "low",
    roles: { planner: 3, builder: 4, critic: 2, scout: 4 },
    notes: "OpenRouter #33 (0.37%). Hosted Flash sibling of the local 27B; fenced-JSON tools, aggressive repair.",
  }),
  profile("hy4", "Hy4", "tencent", "mid-cloud", ["hy4"], {
    contextWindow: 1_050_000,
    contextBudget: 320_000,
    costTier: "low",
    notes: "OpenRouter #35 daily but #5 over 30d (38.9T). Full Hy4 above the Flash lane; thin public benchmark record — conservative profile.",
  }),
  profile("mimo-v2.6-pro", "MiMo-V2.6 Pro", "xiaomi", "mid-cloud", ["mimo-v2.6-pro"], {
    roles: { planner: 4, builder: 4, critic: 3, scout: 3 },
    notes: "OpenRouter #39 (0.29%). Pro sibling of the Flash volume lane; planner-capable.",
  }),
  profile("grok-4.7", "Grok 4.7", "xai", "frontier-cloud", ["grok-4.7", "grok-4", "grok"], {
    contextWindow: 500_000,
    contextBudget: 240_000,
    reasoning: "high",
    notes: "Benchmark presence: Grok 4 at Aider Polyglot 79.6%, SWE-bench Verified 71.4%. xAI frontier lane (500K ctx).",
  }),
  profile("grok-build-0.1", "Grok Build 0.1", "xai", "code-specialized", ["grok-build"], {
    contextWindow: 256_000,
    costTier: "low",
    notes: "xAI dedicated coding model (256K, early access). Diff edits + always self-review until live evals land.",
  }),
  profile("swe-2", "Devin SWE-2", "cognition", "code-specialized", ["swe-2", "devin-swe-2"], {
    roles: { planner: 3, builder: 5, critic: 3, scout: 3 },
    notes: "Matrix-refresh 2026-12-09 (meta-watch): Devin SWE-2, new cognition family. TB 2.1 92.8 is harness-paired evidence (model inside the Devin harness) — never cited as a bare-model score and no routing/effort knee is derived from it. Bare 'swe' is deliberately not an alias (SWE-bench and unrelated swe-* ids must not claim this profile). Smoke-passed only — not tuned until live evals land.",
  }),
  profile("codestral-2508", "Codestral 25.08", "mistral", "code-specialized", ["codestral"], {
    contextWindow: 256_000,
    checkpoint: { tag: "2508" },
    notes: "Mistral dedicated code model (256K, fill-in-the-middle; Apache 2.0 since Apr 2026). Completion-shaped: diff edits, aggressive repair.",
  }),
  profile("deepseek-v3.2", "DeepSeek V3.2", "deepseek", "code-specialized", ["deepseek-v3.2", "deepseek-v3"], {
    roles: { planner: 3, builder: 5, critic: 3, scout: 3 },
    notes: "Top open model on Aider Polyglot (74.2% at $1.30/run); SWE-bench Verified 72.6%. Open-weights builder lane.",
  }),
  profile("copilot-fusion", "Copilot Fusion (hosted mix)", "generic", "frontier-cloud", ["copilot-fusion"], {
    reasoning: "high",
    notes: "Terminal-Bench 4.1 #1 (71.2%, GitHub Copilot). Hosted multi-model mix — profile is the conservative frontier shape; per-model tuning happens inside the mix, not here.",
  }),
  profile("gemini-4-argon", "Gemini 4 Argon", "google", "frontier-cloud", ["gemini-4-argon"], {
    reasoning: "high",
    notes: "SWE-Bench Pro V2 99.2% (reference split). Efficient frontier reasoning; coding/agentic positioning.",
  }),
  profile("llama3.1-8b", "Llama 3.1 8B (local)", "meta", "local-small", ["llama3.1:8b", "llama3.1"], {
    contextWindow: 128_000,
    notes: "Most-pulled model on Ollama (121.4M). General small lane — weaker coder than qwen2.5-coder; scout/summarize first, builder second.",
  }),
  profile("deepseek-r1-14b", "DeepSeek-R1 14B (local)", "deepseek", "local-small", ["deepseek-r1:14b", "deepseek-r1:8b", "deepseek-r1:32b", "deepseek-r1"], {
    contextWindow: 128_000,
    reasoning: "high",
    roles: { planner: 3, builder: 3, critic: 3, scout: 2 },
    notes: "deepseek-r1 family: 95.5M Ollama pulls; R1 0528 Aider Polyglot 71.4%. Reasoning distill — planner/critic shape, whole-file edits, verify everything.",
  }),
  profile("gemma4-e4b", "Gemma 4 E4B (local)", "google", "local-small", ["gemma4:e4b", "gemma4:e2b", "gemma4:12b", "gemma4"], {
    contextWindow: 128_000,
    roles: { planner: 2, builder: 3, critic: 2, scout: 4 },
    notes: "gemma4 family: 29.9M Ollama pulls; small-end leader with vision+audio. Scout lane with eyes; whole-file edits.",
  }),
  profile("qwen3-8b", "Qwen3 8B (local)", "qwen", "local-small", ["qwen3:8b", "qwen3:14b", "qwen3"], {
    contextWindow: 128_000,
    roles: { planner: 3, builder: 3, critic: 2, scout: 3 },
    notes: "qwen3 family: 44.9M Ollama pulls; qwen3:8b is the default free 8GB pick (tools + thinking). FeverBug's qwen3:4b small-lane class lives here.",
  }),
profile("ernie-5.5-flash", "ERNIE 5.5 Flash", "baidu", "mid-cloud", ["ernie-5.5-flash", "ernie"], {
    costTier: "low",
    roles: { planner: 3, builder: 3, critic: 2, scout: 4 },
    notes: "P4.3 slice 2 (2026-12-04): OpenRouter #20, 1.13% (free preview; thin coding record — scout-leaning). Smoke-passed only — not tuned until live evals land.",
  }),
  profile("nemotron-3.5-super-vl", "Nemotron 3.5 Super VL", "nvidia", "mid-cloud", ["nemotron-3.5-super-vl", "nemotron-3.5"], {
    roles: { planner: 3, builder: 3, critic: 3, scout: 5 },
    notes: "P4.3 slice 2 (2026-12-04): OpenRouter #18, 1.16%; vision-first lane (screenshot QA scout). Smoke-passed only — not tuned until live evals land.",
  }),
  profile("muse-ember", "Muse Ember", "meta", "mid-cloud", ["muse-ember"], {
    costTier: "low",
    roles: { planner: 3, builder: 4, critic: 3, scout: 4 },
    notes: "P4.3 slice 2 (2026-12-04): OpenRouter #28, 0.62%, +0.36pp/30d; small Muse sibling of Spark. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("inkling-2-small", "Inkling 2 Small", "generic", "mid-cloud", ["inkling-2-small", "inkling"], {
    costTier: "low",
    roles: { planner: 2, builder: 3, critic: 2, scout: 4 },
    notes: "P4.3 slice 2 (2026-12-04): OpenRouter #30, 0.47% (Thinking Machines); thin coding record — provisional. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("glm-4.7-flash", "GLM 4.7 Flash (local)", "zhipu-glm", "local-large", ["glm-4.7-flash"], {
    roles: { planner: 3, builder: 4, critic: 2, scout: 3 },
    notes: "P4.3 slice 2 (2026-12-04): Queued slice-2 candidate; local GLM lane below the 5.x cloud line. Smoke-passed only — not tuned until live evals land.",
  }),
profile("gpt-5.4-mini", "GPT-5.4 Mini", "openai", "mid-cloud", ["gpt-5.4-mini"], {
    costTier: "low",
    toolCall: { format: "native", repair: "strict", maxRepairAttempts: 1 },
    roles: { planner: 3, builder: 4, critic: 3, scout: 4 },
    notes: "P4.3 slice 2 (2026-12-04): Queued slice-2 candidate; OpenAI value lane, native calls reliable. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("kimi-k2.5", "Kimi K2.5", "moonshot-kimi", "mid-cloud", ["kimi-k2.5", "kimi-k2"], {
    roles: { planner: 4, builder: 4, critic: 3, scout: 3 },
    notes: "P4.3 slice 2 (2026-12-04): Queued slice-2 candidate; K2 line under the K3.1 Pro flagship. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("llama-3.3-70b", "Llama 3.3 70B (local)", "meta", "local-large", ["llama3.3:70b", "llama-3.3-70b", "llama3.3"], {
    contextWindow: 128_000,
    roles: { planner: 3, builder: 3, critic: 2, scout: 3 },
    notes: "P4.3 slice 2 (2026-12-04): Queued slice-2 candidate; 70B local workhorse class. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("qwen3-32b", "Qwen3 32B (local)", "qwen", "local-large", ["qwen3:32b", "qwen3-32b"], {
    contextWindow: 128_000,
    roles: { planner: 3, builder: 4, critic: 2, scout: 3 },
    notes: "P4.3 slice 2 (2026-12-04): Queued slice-2 candidate; mid-size Qwen local builder. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("phi-4", "Phi-4 (local)", "generic", "local-small", ["phi-4", "phi4"], {
    contextWindow: 16_000,
    contextBudget: 12_000,
    // W3 compaction audit (2026-12-08): 6000 chars ≈ 1500 tok = 12.5%
    // of the 12k budget per tool result — double every other
    // local-small ratio. 3000 chars (6.25%) aligns the tier.
    toolOutput: { headTailChars: 3_000, errorContextLines: 1 },
    roles: { planner: 2, builder: 3, critic: 1, scout: 2 },
    notes: "P4.3 slice 2 (2026-12-04): Queued slice-2 candidate; small Microsoft lane, reasoning-leaning; 16k window caps the budget. Smoke-passed only — not tuned until live evals land.",
  }),
profile("ergo-1.0", "Amazon Ergo 1.0", "generic", "mid-cloud", ["ergo-1.0", "amazon-ergo"], {
    roles: { planner: 3, builder: 3, critic: 2, scout: 4 },
    // Evidence refresh 2026-12-10: verbose 141K out/task [maker] —
    // tool-output shaping target; tighter head+tail than the 10k
    // mid-cloud default, PROVISIONAL until live cells measure it.
    toolOutput: { headTailChars: 6_000, errorContextLines: 1 },
    notes: "P4.3 slice 2 (2026-12-04): OpenRouter #16, 1.25%, new entrant (865B tokens/30d); coding record thin — provisional. Smoke-passed only — not tuned until live evals land. 2026-12-06: 1.1T/55B open weights (2026-12-01), TB 4.1 33.9% [I], usage #23 in week one (0.74%/1.83T) — frontier-adjacent volume lane. Evidence refresh 2026-12-10 (meta-watch): DeepSWE 74.2 [maker], verbose 141K out/task [maker] — maker score never tunes; verbosity is the tool-output shaping target (head+tail tightened PROVISIONAL).",
  }),
  profile("deepseek-v4-flash-0731", "DeepSeek V4 Flash 0731", "deepseek", "mid-cloud", ["deepseek-v4-flash-0731", "v4-flash-0731"], {
    costTier: "low",
    roles: { planner: 3, builder: 4, critic: 2, scout: 4 },
    checkpoint: { tag: "0731" },
    notes: "P4.3 slice 2 (2026-12-04): OpenRouter #22, 1.00%; dated snapshot lane distinct from V4.1 Flash. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("deepseek-v4-flash-0423", "DeepSeek V4 Flash 0423", "deepseek", "mid-cloud", ["deepseek-v4-flash-0423", "v4-flash-0423"], {
    costTier: "low",
    roles: { planner: 3, builder: 4, critic: 2, scout: 4 },
    checkpoint: { tag: "0423" },
    notes: "P4.3 slice 2 (2026-12-04): OpenRouter #26, 0.66%; earlier snapshot still routed at scale. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("glm-5.2", "GLM 5.2", "zhipu-glm", "mid-cloud", ["glm-5.2"], {
    contextWindow: 1_000_000,
    contextBudget: 320_000,
    roles: { planner: 4, builder: 4, critic: 3, scout: 3 },
    notes: "P4.3 slice 2 (2026-12-04): OpenRouter #32, 0.38%; Epoch Verified 78.7% (max); FeverBug's cloud BIG default family member. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("deepseek-v4-pro-0813", "DeepSeek V4 Pro 0813", "deepseek", "mid-cloud", ["deepseek-v4-pro-0813", "v4-pro-0813"], {
    roles: { planner: 4, builder: 4, critic: 3, scout: 3 },
    checkpoint: { tag: "0813" },
    notes: "P4.3 slice 2 (2026-12-04): OpenRouter #36, 0.32%; dated Pro snapshot lane. Smoke-passed only — not tuned until live evals land.",
  }),
profile("kimi-k3", "Kimi K3", "moonshot-kimi", "mid-cloud", ["kimi-k3"], {
    roles: { planner: 4, builder: 4, critic: 3, scout: 3 },
    notes: "P4.3 slice 2 (2026-12-04): OpenRouter #37, 0.30%; K3 base under K3.1 Pro. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("mistral-small-24b", "Mistral Small 24B (local)", "mistral", "local-large", ["mistral-small:24b", "mistral-small-24b", "mistral-small"], {
    contextWindow: 128_000,
    roles: { planner: 3, builder: 3, critic: 2, scout: 3 },
    notes: "P4.3 slice 2 (2026-12-04): Ollama local staple (24B class); Qwen3.8-27B already profiled in slice 1, so the refresh takes the next local lane. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("gemini-3-flash-preview", "Gemini 3 Flash Preview", "google", "mid-cloud", ["gemini-3-flash-preview"], {
    costTier: "low",
    roles: { planner: 3, builder: 4, critic: 2, scout: 5 },
    notes: "P4.3 slice 2 (2026-12-04): OpenRouter #41, 0.27%; preview Flash scout lane. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("solar-mini-4.5", "Solar Mini 4.5", "upstage", "mid-cloud", ["solar-mini-4.5", "solar-mini"], {
    contextWindow: 524_000,
    costTier: "low",
    roles: { planner: 2, builder: 3, critic: 2, scout: 4 },
    notes: "P4.3 slice 2 (2026-12-04): OpenRouter #42, 0.27% (Upstage); thin coding record — provisional. Smoke-passed only — not tuned until live evals land. 2026-12-06 refresh: GA 2026-12-03, 34B/3B MoE 524K ctx, promo $0.01/$0.04 through 2026-12-15 (list $0.10/$0.40); TB 2.1 82.4 [M], no independent rating yet — bench inside the promo window.",
  }),
  profile("gpt-6-luna-pro", "GPT-6 Luna Pro", "openai", "mid-cloud", ["gpt-6-luna-pro"], {
    toolCall: { format: "native", repair: "strict", maxRepairAttempts: 1 },
    roles: { planner: 4, builder: 4, critic: 3, scout: 3 },
    notes: "P4.3 slice 2 (2026-12-04): OpenRouter #43, 0.27%; Pro tier above the Luna value lane. Smoke-passed only — not tuned until live evals land.",
  }),
profile("gemini-4-hydrogen", "Gemini 4 Hydrogen", "google", "mid-cloud", ["gemini-4-hydrogen"], {
    roles: { planner: 4, builder: 4, critic: 3, scout: 4 },
    notes: "P4.3 slice 2 (2026-12-04): OpenRouter #44, 0.26%; Gemini 4 mid lane between Neon and Carbon. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("gemini-3.1-flash-lite", "Gemini 3.1 Flash Lite", "google", "mid-cloud", ["gemini-3.1-flash-lite", "gemini-flash-lite"], {
    costTier: "low",
    roles: { planner: 2, builder: 3, critic: 2, scout: 5 },
    notes: "P4.3 slice 2 (2026-12-04): OpenRouter #47, 0.25%; cheapest Gemini scout lane. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("gemma4-31b", "Gemma 4 31B (local)", "google", "local-large", ["gemma4:31b", "gemma4-31b"], {
    contextWindow: 128_000,
    roles: { planner: 3, builder: 3, critic: 2, scout: 4 },
    notes: "P4.3 slice 2 (2026-12-04): OpenRouter #48, 0.23% hosted; 31B local sibling of the e4b scout. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("minimax-m3", "MiniMax M3", "minimax", "code-specialized", ["minimax-m3"], {
    roles: { planner: 3, builder: 5, critic: 3, scout: 3 },
    notes: "P4.3 slice 2 (2026-12-04): OpenRouter #49, 0.22%; base M3 under the M3.1 Flash lane. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("claude-sonnet-5", "Claude Sonnet 5", "anthropic", "mid-cloud", ["claude-sonnet-5"], {
    contextWindow: 1_000_000,
    contextBudget: 320_000,
    roles: { planner: 4, builder: 5, critic: 4, scout: 4 },
    notes: "P4.3 slice 2 (2026-12-04): OpenRouter #45, 0.26%; prior Sonnet generation still routed at scale. Smoke-passed only — not tuned until live evals land.",
  }),
profile("deepseek-v4.1-flash-1017", "DeepSeek V4.1 Flash 1017", "deepseek", "mid-cloud", ["deepseek-v4.1-flash-1017", "v4.1-flash-1017"], {
    costTier: "low",
    roles: { planner: 3, builder: 5, critic: 2, scout: 4 },
    checkpoint: { tag: "1017" },
    notes: "P4.3 slice 3 (2026-12-04): usage tier: OpenRouter #1, 36.94% daily share (Tidelines 2026-12-03), BenchLeader weekly 43.0%; Oct-17 checkpoint lane distinct from base V4.1 Flash. Evidence refresh 2026-12-09 (meta-watch): TB 2.1 95.5 is harness-paired evidence (1017 + TransHarness [paper]) — never cited as a bare-model score; OpenRouter coding tokens #1 at 77.3T trailing 7 days read Dec 9 [usage tier]. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("deepseek-v4.1-flash-1214", "DeepSeek V4.1 Flash 1214", "deepseek", "mid-cloud", ["deepseek-v4.1-flash-1214", "v4.1-flash-1214"], {
    costTier: "low",
    roles: { planner: 3, builder: 5, critic: 2, scout: 4 },
    checkpoint: { tag: "1214" },
    notes: "Meta-watch 2026-12-17: Dec-14 checkpoint swapped behind stable deepseek-flash id, now dated lane of its own. Official TB board read 2026-12-17: 57.0% (Claude Code harness) — vendor 61.1% CORRECTED down; OpenRouter week to Dec 17: #2, 12.4% of tokens. Distinct from 1017 pin and floating base alias. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("deepseek-v4-flash", "DeepSeek V4 Flash", "deepseek", "mid-cloud", ["deepseek-v4-flash"], {
    costTier: "low",
    roles: { planner: 3, builder: 4, critic: 2, scout: 4 },
    checkpoint: { floating: true, note: "undated alias; vendor swapped checkpoint behind stable deepseek-flash id 2026-12-14 (1214, vendor TB 4.1 39.2 to 61.1, vendor numbers) with no id/price change — evidence predating a swap may describe other weights" },
    notes: "P4.3 slice 3 (2026-12-04): usage tier: BenchLeader weekly #19 (0.99%), 30d #16 (1.3%); Aider Polyglot 70.2%; base V4 Flash lane (0731/0423 snapshots profiled in slice 2). Smoke-passed only — not tuned until live evals land.",
  }),
  profile("deepseek-v4-flash-0420", "DeepSeek V4 Flash 0420", "deepseek", "mid-cloud", ["deepseek-v4-flash-0420", "v4-flash-0420"], {
    costTier: "low",
    roles: { planner: 3, builder: 4, critic: 2, scout: 4 },
    checkpoint: { tag: "0420" },
    notes: "P4.3 slice 3 (2026-12-04): usage tier: BenchLeader 30d #20, 0.93% (8.62T tokens); dated snapshot lane still routed at scale. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("step-5", "Step 5", "stepfun", "mid-cloud", ["step-5", "stepfun/step-5"], {
    contextWindow: 1_000_000,
    contextBudget: 320_000,
    roles: { planner: 4, builder: 4, critic: 3, scout: 3 },
    notes: "P4.3 slice 3 (2026-12-04): usage tier: StepFun GA 2026-11-30 replacing Preview (Nov OpenRouter #7, 6.27T in week of Nov 9; Preview FrontierCode-AA 25.1%, coding index 53.3). Smoke-passed only — not tuned until live evals land. 2026-12-06 refresh: 600B/27B MoE $1.00/$2.70; AA 40.4 [I], TB 4.1 44.4% [M]. Evidence refresh 2026-12-10 (meta-watch): 600B/27B, $1/$2.70 per Mtok confirmed [maker pricing tier] — price is not a score; smoke-passed only.",
  }),
  profile("gpt-6-astra", "GPT-6 Astra", "openai", "frontier-cloud", ["gpt-6-astra"], {
    reasoning: "max",
    notes: "P4.3 slice 3 (2026-12-04): benchmark tier: Terminal-Bench 4.1 (AA) #15, 60.1% at xhigh; base Astra under the profiled 6.2. Smoke-passed only — not tuned until live evals land.",
  }),
profile("llama3.2-3b", "Llama 3.2 3B (local)", "meta", "local-small", ["llama3.2:3b", "llama3.2-3b", "llama3.2"], {
    notes: "P4.3 slice 3 (2026-12-04): pulls tier: Ollama #4 by pulls (88.5M, 2026-11-27), tools-capable 3B edge lane. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("qwen2.5-32b", "Qwen2.5 32B (local)", "qwen", "local-large", ["qwen2.5:32b", "qwen2.5-32b"], {
    contextWindow: 128_000,
    notes: "P4.3 slice 3 (2026-12-04): pulls tier: Ollama #5 by pulls (47.3M); general 32B lane above the profiled qwen2.5-coder-7b. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("gemma3-27b", "Gemma 3 27B (local)", "google", "local-large", ["gemma3:27b", "gemma3-27b"], {
    contextWindow: 128_000,
    roles: { planner: 3, builder: 2, critic: 2, scout: 5 },
    notes: "P4.3 slice 3 (2026-12-04): pulls tier: Ollama #7 by pulls (42.2M); Aider Polyglot only 4.9% — usage-driven vision/scout lane, weak coding bench, labelled as such. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("mistral-7b", "Mistral 7B (local)", "mistral", "local-small", ["mistral:7b", "mistral-7b"], {
    contextWindow: 32_000,
    notes: "P4.3 slice 3 (2026-12-04): pulls tier: Ollama #9 by pulls (34.3M), tools-capable; 32k window. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("qwen3.5-27b", "Qwen3.5 27B (local)", "qwen", "local-large", ["qwen3.5:27b", "qwen3.5-27b"], {
    contextWindow: 256_000,
    roles: { planner: 3, builder: 4, critic: 2, scout: 4 },
    notes: "P4.3 slice 3 (2026-12-04): pulls tier: Ollama #11 by pulls (27.6M, updated within the month); BenchLM Ollama score 41.3. Smoke-passed only — not tuned until live evals land.",
  }),
profile("gpt-5", "GPT-5", "openai", "frontier-cloud", ["gpt-5"], {
    roles: { planner: 5, builder: 5, critic: 4, scout: 3 },
    notes: "P4.3 slice 3 (2026-12-04): benchmark tier: Aider Polyglot #1, 88.0% (run 2025-08-23, board read 2026-12-04); prior OpenAI flagship still benchmark-defining. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("o3-pro", "o3-pro", "openai", "frontier-cloud", ["o3-pro"], {
    reasoning: "max",
    latencyTier: "slow",
    roles: { planner: 5, builder: 4, critic: 5, scout: 2 },
    notes: "P4.3 slice 3 (2026-12-04): benchmark tier: Aider Polyglot #3, 84.9%; reasoning-heavy critic/planner lane, slow and expensive per run. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("gemini-2.5-pro", "Gemini 2.5 Pro", "google", "frontier-cloud", ["gemini-2.5-pro"], {
    roles: { planner: 5, builder: 5, critic: 4, scout: 4 },
    notes: "P4.3 slice 3 (2026-12-04): benchmark tier: Aider Polyglot 83.1% (Preview 06-05, thinking); prior Gemini flagship. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("o4-mini", "o4-mini", "openai", "mid-cloud", ["o4-mini"], {
    costTier: "low",
    roles: { planner: 3, builder: 4, critic: 3, scout: 4 },
    notes: "P4.3 slice 3 (2026-12-04): benchmark tier: Aider Polyglot 72.0%; small reasoning lane. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("deepseek-r1-671b", "DeepSeek R1 671B (hosted)", "deepseek", "mid-cloud", ["deepseek-r1:671b", "deepseek-r1-671b"], {
    contextWindow: 160_000,
    contextBudget: 120_000,
    reasoning: "high",
    roles: { planner: 4, builder: 3, critic: 4, scout: 2 },
    notes: "P4.3 slice 3 (2026-12-04): benchmark tier: Aider Polyglot 71.4% full R1; the 14B distill was profiled in slice 1, the full reasoning model was not. Smoke-passed only — not tuned until live evals land.",
  }),
profile("qwen3-235b-a22b", "Qwen3 235B-A22B (hosted)", "qwen", "mid-cloud", ["qwen3-235b-a22b", "qwen3:235b"], {
    roles: { planner: 4, builder: 4, critic: 3, scout: 3 },
    notes: "P4.3 slice 3 (2026-12-04): benchmark tier: Aider Polyglot 59.6%; hosted open-weight MoE lane. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("kimi-k2", "Kimi K2", "moonshot-kimi", "mid-cloud", ["kimi-k2-0711"], {
    roles: { planner: 4, builder: 4, critic: 3, scout: 3 },
    notes: "P4.3 slice 3 (2026-12-04): benchmark tier: Aider Polyglot 59.1% (K2 0711); K2 base under the profiled K2.5/K3 line. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("gpt-oss-120b", "GPT-OSS 120B (local)", "openai", "local-large", ["gpt-oss:120b", "gpt-oss-120b"], {
    contextWindow: 128_000,
    roles: { planner: 3, builder: 4, critic: 3, scout: 3 },
    notes: "P4.3 slice 3 (2026-12-04): benchmark tier: Aider Polyglot 41.8%; 120B open-weight local lane above the profiled 20B. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("ornith-1.5-397b", "Ornith 1.5 397B (hosted)", "ornith", "mid-cloud", ["ornith-1.5:397b", "ornith-1.5-397b"], {
    contextWindow: 256_000,
    roles: { planner: 4, builder: 5, critic: 3, scout: 3 },
    notes: "P4.3 slice 3 (2026-12-04): benchmark tier: BenchLM Ollama board #1, score 63.2 (Dec 2026); hosted lane — 242GB local footprint is impractical for most hosts. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("qwen3.8-flash-next", "Qwen3.8 Flash Next (hosted)", "qwen", "mid-cloud", ["qwen3.8-flash-next"], {
    costTier: "low",
    roles: { planner: 3, builder: 5, critic: 2, scout: 4 },
    notes: "P4.3 slice 3 (2026-12-04): benchmark tier: BenchLM Ollama score 60.3; 125B-A6B flash lane above the profiled qwen3.8-flash. Smoke-passed only — not tuned until live evals land.",
  }),
profile("inkling-2-mini", "Inkling 2 Mini (local)", "generic", "local-large", ["inkling-2-mini:26b-a5b", "tsdata-inkling-2-mini", "inkling-2-mini"], {
    contextWindow: 1_000_000,
    roles: { planner: 3, builder: 3, critic: 2, scout: 4 },
    notes: "P4.3 slice 3 (2026-12-04): benchmark tier: BenchLM Ollama score 55.4; Thinking Machines 26B-A5B local sibling of the profiled Inkling 2 Small. Smoke-passed only — not tuned until live evals land.",
    adapterEvidence: [{
      adapterId: "inkling-2-mini-codex-adapted",
      trainingHarness: "codex",
      date: "2026-12-03",
      claim: "LoRA trained inside Codex: +8 pass@3 Pro hard, −33% tokens [maker card] — adapter+harness number, not bare-model, does not transfer to the FeverBug harness",
    }],
  }),
  profile("qwen4-35b-a3b", "Qwen4 35B-A3B (local)", "qwen", "local-large", ["qwen4:35b-a3b", "qwen4-35b-a3b", "tsdata-qwen4-uncensored", "tsdata-qwen4", "qwen4"], {
    contextWindow: 1_000_000,
    roles: { planner: 3, builder: 4, critic: 2, scout: 4 },
    notes: "P4.3 slice 3 (2026-12-04): benchmark tier: BenchLM Ollama score 52.3; next-gen Qwen local MoE lane. Feverdream served ids: qwen4, tsdata-qwen4 (TSDATA local lane, director policy 2026-12-10), tsdata-qwen4-uncensored. LIVE 2026-12-10/11 (NVIDIA wave, TSDATA route): Pro clean 93.8% vs generic 54.2% (+39.6, leading tuned candidate — gate PASS voided only by the provider-dead Dec-5 baseline; one clean Pro re-fire vs bench-2026-12-11T00-20-03 earns/refuses); TB clean 30.6% vs 44.4% (−13.9) with 9 edit-format-reject prose stops shared with generic (9) — iteration-2 repair is completion-repair bound riding retry.maxAttempts (3 nudges) + bold-verb dialect, NOT a profile weakening: Pro strength must not regress. AA Terminal-Bench 4.1 21.2% [I] terminal-weak caveat stands for TB expectations.",
  }),
  profile("bonsai-code-27b", "Bonsai Code 27B (gateway local)", "generic", "code-specialized", ["bonsai-code-27b", "tsdata-bonsai-code-27b"], {
    roles: { planner: 2, builder: 4, critic: 2, scout: 3 },
    notes: "P6.1 (2026-12-05): feverdream-served tsdata-bonsai-code-27b (director's local amdserver). No public ranking evidence on file — code-specialized defaults are INFERRED, generic leg is the control; slow/cold local pacing applies. Smoke-passed only — not tuned until live evals land. LIVE 2026-12-05: profile beats generic both suites (clean +0.106 tb / +0.247 pro) at ~2× tokens — first profile with live-earned settings; token discipline is the iteration target.",
  }),
  profile("qwen3.6-27b", "Qwen3.6 27B (local)", "qwen", "local-large", ["qwen3.6:27b", "qwen3.6-27b"], {
    contextWindow: 256_000,
    notes: "P4.3 slice 3 (2026-12-04): benchmark tier: BenchLM Ollama score 43.2; Qwen 3.6 local lane between the profiled 3.5/3.8 lines. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("laguna-s-2.1", "Laguna S 2.1", "poolside", "code-specialized", ["laguna-s-2.1", "laguna-xs-2.1"], {
    // Iteration-2 token discipline (NVIDIA wave 2026-12-10, TB
    // bench-2026-12-10T08-20-50): clean 19.4% vs generic 25.9% (−6.5) at
    // ~6.7× median tokens (26,806 vs 8,678 clean median; 420 tool
    // attempts vs 273) with 17/30 clean timeouts incl. 7 at the 900s
    // deadline and 24-step-limit ends. Repair works (2 tool failures /
    // 420) — volume is the defect. Levers: halve the tool-output shaping
    // budget (less context re-sent every step), tighten context budget +
    // pressure so wrap-up fires earlier, self-review only on failure
    // (the always-review turn costs a full re-read cycle; laguna's fails
    // are timeouts/false-completions, not unreviewed mutations), and
    // search-replace over diff (3 edit-format-rejects; simpler format).
    editFormat: "search-replace",
    contextBudget: 96_000,
    pressure: { low: 0.6, critical: 0.85 },
    retry: { maxAttempts: 3, selfReview: "on-failure" },
    toolOutput: { headTailChars: 5_000, errorContextLines: 1 },
    notes: "P4.3 slice 3 (2026-12-04): benchmark tier: BenchLM Ollama score 42.7; Poolside coding-specialist lab lane. LIVE 2026-12-10 (NVIDIA wave TB): repair target — ties generic raw at ~6.7× median tokens, 21/36 timeouts; iteration-2 token-discipline repair (tool-output budget, earlier pressure wrap-up, on-failure review, search-replace).",
  }),
  profile("mistral-medium-3.5", "Mistral Medium 3.5 128B (hosted)", "mistral", "mid-cloud", ["mistral-medium-3.5:128b", "mistral-medium-3.5"], {
    roles: { planner: 4, builder: 4, critic: 3, scout: 3 },
    notes: "P4.3 slice 3 (2026-12-04): benchmark tier: BenchLM Ollama score 42.3; Mistral 128B mid lane above the profiled Small 24B. Smoke-passed only — not tuned until live evals land.",
  }),
  // ---- P6.4 coverage fill (2026-12-05, director order): GLM/Kimi/
  // MiniMax/DeepSeek/Qwen family audit + cheap-Qwen volume lane +
  // BenchLeader top-20 gaps (usage snapshot 2026-12-05). MiniMax
  // M2.1 skipped: no ranking evidence on file (m2.5/m3/m3.1-flash
  // carry the family). Smoke-passed only — not tuned until live
  // evals land.
  profile("qwen3.5-9b", "Qwen3.5 9B (local)", "qwen", "local-small", ["qwen3.5:9b", "qwen3.5-9b"], {
    contextWindow: 128_000,
    roles: { planner: 2, builder: 3, critic: 2, scout: 4 },
    notes: "P6.4 coverage (2026-12-05): Qwen3.5 family in Ollama (META_LOG 2026-12-05); 89.4 tok/s on M4 Max but Epoch TB 9.2% — terminal-weak, volume/scout lane only, verify everything.",
  }),
  profile("qwen3-4b", "Qwen3 4B (local)", "qwen", "local-small", ["qwen3:4b", "qwen3-4b"], {
    contextWindow: 128_000,
    roles: { planner: 2, builder: 3, critic: 1, scout: 3 },
    notes: "P6.4 coverage (2026-12-05): cheap/small Qwen volume lane (director-approved); FeverBug's qwen3:4b-instruct small-lane class gets its own profile instead of riding qwen3-8b.",
  }),
  profile("qwen2.5-coder-14b", "Qwen2.5 Coder 14B (local)", "qwen", "local-large", ["qwen2.5-coder:14b", "qwen2.5-coder-14b"], {
    editFormat: "search-replace",
    roles: { planner: 3, builder: 4, critic: 2, scout: 3 },
    notes: "P6.4 coverage (2026-12-05): Qwen Coder line fill between the 7B small lane and Qwen3 Coder 30B; local-small seed list names qwen2.5-coder:14b (META_LOG 2026-12-05).",
  }),
  profile("qwen3-coder-flash", "Qwen3 Coder Flash", "qwen", "code-specialized", ["qwen3-coder-flash"], {
    costTier: "low",
    editFormat: "search-replace",
    roles: { planner: 3, builder: 5, critic: 2, scout: 4 },
    notes: "P6.4 coverage (2026-12-05): hosted cheap coder lane of the Qwen Coder line — volume builder candidate for the coder-first live wave.",
  }),
  profile("glm-4.7", "GLM 4.7", "zhipu-glm", "mid-cloud", ["glm-4.7"], {
    roles: { planner: 3, builder: 4, critic: 3, scout: 3 },
    notes: "P6.4 coverage (2026-12-05): GLM 4.7 cloud lane under the 5.x line (GLM 5.3 Flash #4 on BenchLeader 2026-12-05); the local flash sibling keeps its own profile.",
  }),
  profile("kimi-k2-thinking", "Kimi K2 Thinking", "moonshot-kimi", "mid-cloud", ["kimi-k2-thinking"], {
    reasoning: "high",
    roles: { planner: 5, builder: 3, critic: 4, scout: 3 },
    notes: "P6.4 coverage (2026-12-05): Kimi thinking variant (Kimi K3.1 Pro #8 on BenchLeader 2026-12-05) — planner/critic shape, high reasoning floor.",
  }),
  profile("deepseek-coder-v2-16b", "DeepSeek Coder V2 16B (local)", "deepseek", "local-large", ["deepseek-coder-v2:16b", "deepseek-coder-v2"], {
    editFormat: "search-replace",
    roles: { planner: 3, builder: 4, critic: 2, scout: 3 },
    notes: "P6.4 coverage (2026-12-05): DeepSeek coder line fill (DeepSeek V4.1 Flash #1 on BenchLeader 2026-12-05); 16B MoE local builder lane.",
  }),
  profile("jev-1.14", "Jev 1.14 (Typesafe)", "typesafe", "mid-cloud", ["jev-1.14", "jev-1.13", "jev"], {
    costTier: "low",
    roles: { planner: 3, builder: 4, critic: 3, scout: 4 },
    notes: "P6.4 coverage (2026-12-05): BenchLeader SWE-bench Verified (Epoch) #17/#18 on 2026-12-05 — top-20 gap closed; new Typesafe family, conservative defaults until live evals.",
  }),
  // ---- Matrix-refresh candidates 2026-12-07 (meta-watch delta=2
  // below threshold + web sweep; EXTENDED 2026-12-08). Smoke-passed
  // only — not tuned until live evals land.
  profile("mai-code-1-flash", "MAI-Code-1-Flash (Microsoft)", "microsoft", "code-specialized", ["mai-code-1-flash"], {
    costTier: "low",
    latencyTier: "fast",
    roles: { planner: 2, builder: 4, critic: 2, scout: 4 },
    notes: "Matrix-refresh 2026-12-07 (meta-watch): Microsoft MAI, 5B active, Copilot/VS Code built-in — new microsoft family. Maker/usage evidence only, no benchmark score on file; bare 'mai'/'mai-code' are deliberately not aliases (unrelated mai-* and future mai-code-* ids must not claim this profile; they infer the microsoft family only). Smoke-passed only — not tuned until live evals land.",
  }),
  profile("jev-router", "Jev Router (Typesafe)", "typesafe", "mid-cloud", ["jev-router"], {
    costTier: "low",
    roles: { planner: 4, builder: 2, critic: 3, scout: 4 },
    notes: "Matrix-refresh 2026-12-07 (meta-watch, EXTENDED 2026-12-08): Typesafe router product at usage #7 / 5.74T [usage tier, secondary] — router-class profile extending jev-1.13/1.14, planner/scout shape; usage volume is not a benchmark score. Bare 'jev' stays with jev-1.14. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("nemotron-cascade-14b", "Nemotron Cascade 14B (local)", "nvidia", "local-large", ["nemotron-cascade-14b"], {
    costTier: "free-local",
    roles: { planner: 3, builder: 4, critic: 2, scout: 3 },
    notes: "Matrix-refresh 2026-12-07 (meta-watch): NVIDIA open 14B, NeurIPS Best Paper; beats R1-0528 teacher on coding [maker numbers] — local-lane candidate, bench on LAN Ollama via P6.3 before any tuned claim. Smoke-passed only — not tuned until live evals land.",
  }),
  // ---- Matrix-refresh wave 2026-12-06 (meta-watch delta=4 + release
  // sweep Nov 29–Dec 6; META_LOG 2026-12-06). step-5 + solar-mini-4.5
  // already profiled (slices 2/3) — evidence refreshed in place above.
  // Smoke-passed only — not tuned until live evals land.
  profile("minimax-m4", "MiniMax M4", "minimax", "mid-cloud", ["minimax-m4"], {
    contextWindow: 1_000_000,
    contextBudget: 320_000,
    roles: { planner: 4, builder: 4, critic: 3, scout: 3 },
    notes: "Matrix-refresh 2026-12-06: 2.74T/66B MoE, 1M ctx, $0.80/$3.10 (2026-12-03); BenchLeader Index 70.0 #22 [I]; weights promised, API-closed today — profile rides the hosted lane. Evidence refresh 2026-12-07 (meta-watch, EXTENDED 2026-12-08): API live, Agent Arena #1 open at 1,194 pts, $0.35/task [secondary]; weights-release claims conflicting — bench only on a served route, no tuned claim from arena points.",
  }),
  profile("flint-1.1", "Flint 1.1 (Recursive)", "recursive", "code-specialized", ["flint-1.1", "flint"], {
    contextWindow: 262_000,
    contextBudget: 96_000,
    editFormat: "search-replace",
    roles: { planner: 3, builder: 5, critic: 2, scout: 4 },
    notes: "Matrix-refresh 2026-12-06: free Apache-2.0 coder MoE 39.8B/2.5B (2026-12-02). Maker: unexecutable tool replies 0.1% [M]; field test: 15.6% format failures below 64K ctx, clean at 65,536 — budget floor 96K + aggressive repair pinned; maker Verified 76.6% unreproduced.",
  }),
  profile("tinsel-alpha", "Tinsel Alpha (stealth)", "generic", "mid-cloud", ["tinsel-alpha", "tinsel"], {
    contextWindow: 1_000_000,
    contextBudget: 320_000,
    costTier: "low",
    roles: { planner: 2, builder: 3, critic: 2, scout: 5 },
    notes: "Matrix-refresh 2026-12-06: stealth small model for repeated coding subtasks/tool calls, 1M ctx, free during stealth (2026-12-04); evidence thin (one 16-task field test) — scout/tool-worker shape, conservative defaults.",
  }),
  // ---- W3 harness maximisation (2026-12-08, P8): gateway-served ids
  // that resolved only by family+tier inference (benchmarks/
  // feverdream-model-map.json source=inferred) get registry profiles.
  // Identity is gateway-claimed and the served context window is
  // unverified for all six — tier-default windows, probe refresh owed
  // before live cells (benchmarks/V1_FIRE_LIST.md). Smoke-passed only.
  profile("bonsai", "Bonsai (gateway)", "bonsai", "mid-cloud", ["bonsai"], {
    costTier: "low",
    roles: { planner: 2, builder: 4, critic: 2, scout: 3 },
    notes: "W3 (2026-12-08): feverdream served id 'bonsai' (volume lane), distinct from tsdata-bonsai-code-27b (longest-alias keeps the code profile on its own ids). No public evidence on file — builder-leaning conservative shape, family aggressive repair from the code-27b live verdict.",
  }),
  profile("loop9b", "Loop 9B (gateway)", "generic", "local-small", ["loop9b", "loop-9b"], {
    roles: { planner: 2, builder: 3, critic: 1, scout: 3 },
    notes: "W3 (2026-12-08): feverdream served id 'loop9b' — 9B-class by served id. Previously mis-inferred mid-cloud (160k budget) because the size regex required a word boundary before '9b'; local-small shape now: 24k budget, whole-file edits, minimal prompts, verify everything.",
  }),
  profile("qwen-agent", "Qwen Agent (gateway)", "qwen", "code-specialized", ["qwen-agent"], {
    editFormat: "search-replace",
    roles: { planner: 4, builder: 5, critic: 3, scout: 3 },
    notes: "W3 (2026-12-08): feverdream served id 'qwen-agent' (volume lane) — gateway's agentic Qwen lane by name; code-specialized shape (always self-review, aggressive fenced-JSON repair) with search-replace edits until live cells differentiate it.",
  }),
  profile("qwen-deep", "Qwen Deep (gateway)", "qwen", "mid-cloud", ["qwen-deep"], {
    reasoning: "high",
    temperature: 0.15,
    latencyTier: "slow",
    roles: { planner: 5, builder: 3, critic: 4, scout: 2 },
    notes: "W3 (2026-12-08): feverdream served id 'qwen-deep' (volume lane) — deep-reasoning Qwen lane by name; planner/critic shape, high reasoning floor, slow latency tier. Thinking-tag leakage repair applies (W3 dialect corpus).",
  }),
  profile("qwen-fast", "Qwen Fast (gateway)", "qwen", "mid-cloud", ["qwen-fast"], {
    reasoning: "low",
    temperature: 0.15,
    costTier: "low",
    latencyTier: "fast",
    roles: { planner: 2, builder: 4, critic: 2, scout: 5 },
    notes: "W3 (2026-12-08): feverdream served id 'qwen-fast' (volume lane) — fast Qwen lane by name; scout/volume-builder shape. Wiring floors cloud volume effort at medium, leverage roles at high (effortFor) — the low profile level is the recorded intent, never a silent drop below those floors.",
  }),
  profile("qwen-local", "Qwen Local (gateway)", "qwen", "local-large", ["qwen-local"], {
    roles: { planner: 3, builder: 4, critic: 2, scout: 3 },
    notes: "W3 (2026-12-08): feverdream served id 'qwen-local' (volume lane) — gateway-local Qwen lane by name; local-large shape (96k planning budget, runtime-clamped by the serving host's num_ctx).",
  }),
  // ---- Matrix-refresh candidate 2026-12-20 (daily meta-watch).
  // Smoke-passed only — not tuned until live evals land.
  profile("mistral-5-nano", "Mistral 5 Nano 95B-A7B (local)", "mistral", "local-large", ["mistral-5-nano"], {
    contextWindow: 1_000_000,
    roles: { planner: 4, builder: 4, critic: 3, scout: 3 },
    notes: "Matrix-refresh 2026-12-20 (daily meta-watch): Mistral 5 Nano 95B-A7B MoE in Ollama v0.40.25 (Dec 19, MLX + GGUF), preview licence — preview weights, terms may change before GA. MEMORY FLOOR: q4 build is 53 GB, workstation-class, not laptop-local; planning budget stays at the local-large 96k tier default, runtime-clamped by the serving host's num_ctx. 1M ctx is the listed window [secondary; not run by source] — never cited as verified. Flash sibling (422B-A24B, q4 232 GB) deliberately NOT profiled and bare 'mistral-5' deliberately NOT an alias: it is ambiguous between Nano and Flash, so it infers the mistral family only and must never silently claim either lane. Smoke-passed only — not tuned until live evals land.",
  }),
  // ---- Matrix-refresh candidates 2026-12-22 (daily meta-watch).
  // Claude Code 2.1.354 made Opus 5.6 / Sonnet 5.6 the defaults
  // (1M ctx, $4/$20 and $2/$10 per Mtok [secondary digest]).
  // Smoke-passed only — not tuned until live evals land; 5.5
  // evidence must never describe the 5.6 checkpoints.
  profile("claude-opus-5.6", "Claude Opus 5.6", "anthropic", "frontier-cloud", ["claude-opus-5.6", "opus-5.6", "claude-opus-5-6"], {
    contextWindow: 1_000_000,
    reasoning: "max",
    notes: "Matrix-refresh 2026-12-22 (daily meta-watch): default Opus in Claude Code 2.1.354 (Dec 21), 1M ctx, $4/$20 per Mtok [secondary digest, not run]. No independent benchmark row found Dec 22 — Opus 5.5 TB 4.1 evidence does NOT transfer to this checkpoint. Dated aliases only: bare 'opus'/'claude-opus' claim no checkpoint. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("claude-sonnet-5.6", "Claude Sonnet 5.6", "anthropic", "mid-cloud", ["claude-sonnet-5.6", "sonnet-5.6", "claude-sonnet-5-6"], {
    contextWindow: 1_000_000,
    contextBudget: 320_000,
    roles: { planner: 4, builder: 5, critic: 4, scout: 4 },
    notes: "Matrix-refresh 2026-12-22 (daily meta-watch): default Sonnet in Claude Code 2.1.354 (Dec 21), 1M ctx, $2/$10 per Mtok [secondary digest, not run]. No independent benchmark row found Dec 22 — Sonnet 5.5 evidence does NOT transfer to this checkpoint. Dated aliases only: bare 'sonnet'/'claude-sonnet' claim no checkpoint. Smoke-passed only — not tuned until live evals land.",
  }),
  // ---- Matrix-refresh candidate 2026-12-24 (daily meta-watch,
  // queued 2026-12-23). Gemini Helium public Dec 18, adapted from
  // Gemini 4 Hydrogen, $1.50/$7.50 per Mtok, 1M ctx [vendor via
  // secondary]. Smoke-passed only — not tuned until live evals
  // land; Hydrogen evidence must never describe Helium.
  profile("gemini-helium", "Gemini Helium", "google", "mid-cloud", ["gemini-helium"], {
    contextWindow: 1_000_000,
    costTier: "low",
    roles: { planner: 3, builder: 4, critic: 3, scout: 5 },
    notes: "Matrix-refresh 2026-12-24 (daily meta-watch, queued 2026-12-23): public Dec 18, adapted from Gemini 4 Hydrogen, $1.50/$7.50 per Mtok, 1M ctx (1,048,576 shared input/thinking/output) [vendor via secondary, not run]. Positioned for coding/subagents/high-volume work — Neon planner, Helium executor [vendor positioning]; AA Index v5.1 55 at xhigh and SWE-sweep 18.9% with Antigravity parallel subagents are harness-paired/vendor-via-secondary, never bare-model scores. Hydrogen evidence does NOT transfer to this checkpoint. Migration drops temperature/top_p/top_k/cached_content [vendor via secondary] — declare tools natively. Dated alias only: bare 'gemini'/'helium' claim no checkpoint. Smoke-passed only — not tuned until live evals land.",
  }),
  // ---- Matrix-refresh candidate 2026-12-25 (daily meta-watch,
  // queued 2026-12-24). Kimi K3.2 Flash Dec 22, 1M ctx, announced
  // $0.30/$1.20 [vendor via secondary]; API docs Dec 23 confirm
  // pricing, self-serve keys not yet live. Dated id MUST win over
  // kimi-k3.1-pro's "kimi-k3" substring alias (pre-fix probe:
  // kimi-k3.2-flash resolved to kimi-k3.1-pro). Smoke-passed
  // only — not tuned; K3.1 Pro evidence must never describe Flash.
  profile("kimi-k3.2-flash", "Kimi K3.2 Flash", "moonshot-kimi", "mid-cloud", ["kimi-k3.2-flash"], {
    contextWindow: 1_000_000,
    contextBudget: 320_000,
    costTier: "low",
    roles: { planner: 3, builder: 4, critic: 3, scout: 5 },
    notes: "Matrix-refresh 2026-12-25 (daily meta-watch, queued 2026-12-24): released Dec 22 in Kimi apps/Kimi Code, 1M ctx, native image/video input, low/high/max thinking effort [vendor via secondary, not run]. Announced $0.30/$1.20 per Mtok ($0.006 cached input); API docs Dec 23 confirm flat pricing across the 1M window; access refresh 2026-12-26 (meta-watch): OpenRouter + Vercel AI Gateway went live Dec 25 at the announced rates (served by Moonshot), Moonshot direct platform still contact-sales, open weights still pending (no HF weights, no Ollama tag) [secondary, primary repos checked by sources]. AA Index 44 [secondary; v5.1 43 Max at Dec 25] and vendor Code Arena/SWE-sweep numbers are secondary/vendor, never bare-model proof. Vendor limitations [vendor via secondary]: over-explains, overthinks at Max effort (low/high recommended daily), may explore files/directories outside task scope in local environments — keep directory boundaries and approvals on. Positioned as cheap parallel executor under K3.1 Pro [vendor positioning]; K3.1 Pro evidence does NOT transfer to this checkpoint. Dated alias only: bare 'kimi'/'kimi-k3' claim no Flash checkpoint, and this profile never claims kimi-k3.1-pro. Smoke-passed only — not tuned until live evals land.",
  }),
  // ---- Matrix-refresh candidates 2026-12-26 (daily meta-watch,
  // queued same day). Ling-3.3-flash (Ant inclusionAI, Dec 25):
  // MIT open weights, 560B/25B active, 1M ctx, no hosted free
  // API, full-node self-deploy [secondary]. Hy4.1 Flash
  // (Tencent): open weights 220B/~12B active, 1M ctx, INT4,
  // Tencent Hy License [secondary]. Neither is a local lane.
  // Dated ids MUST win: pre-fix probe hy4.1-flash resolved to
  // hy4 via its "hy4" substring alias, ling-3.3-flash inferred
  // generic (no family hint). Smoke-passed only — not tuned;
  // hy4/hy4-flash evidence must never describe Hy4.1.
  profile("ling-3.3-flash", "Ling 3.3 Flash", "inclusionai", "mid-cloud", ["ling-3.3-flash"], {
    contextWindow: 1_000_000,
    contextBudget: 320_000,
    roles: { planner: 3, builder: 4, critic: 3, scout: 5 },
    notes: "Matrix-refresh 2026-12-26 (daily meta-watch): Ant inclusionAI Ling-3.3-flash, Dec 25, MIT open weights, 560B total / 25B active, 1M ctx, no hosted free API, self-deploy needs a full node [secondary, not run]. Datacentre-class: never a local lane, no Ollama pick. No independent coding score found Dec 26 — vendor/secondary numbers are never bare-model proof. Dated alias only: bare 'ling'/'ling-3.3' claim no checkpoint. Smoke-passed only — not tuned until live evals land.",
  }),
  profile("hy4.1-flash", "Hy4.1 Flash", "tencent", "mid-cloud", ["hy4.1-flash"], {
    contextWindow: 1_000_000,
    contextBudget: 320_000,
    costTier: "low",
    roles: { planner: 3, builder: 4, critic: 3, scout: 5 },
    notes: "Matrix-refresh 2026-12-26 (daily meta-watch): Tencent Hy4.1 Flash open weights, 220B total / ~12B active, 1M ctx, INT4 available, Tencent Hy License [secondary, not run]. Datacentre-class: never a local lane. Existing hy4/hy4-flash evidence does NOT transfer to this checkpoint — dated alias only, bare 'hy4'/'hy4.1' claim no Flash checkpoint and this profile never claims hy4-flash. Smoke-passed only — not tuned until live evals land.",
  }),
  // LLM-jp-4.2-8b-thinking (NII, Dec 25): ~8.6B dense, Apache
  // 2.0, FP8 + GGUF + EAGLE-3 draft [vendor via secondary].
  // Genuinely local-runnable class — the only home-runnable
  // candidate in the Dec 26 meta sweep; no independent coding
  // score yet. Dated alias only: bare 'llm-jp'/'llm-jp-4.2'
  // claim no checkpoint. Smoke-passed only — not tuned.
  profile("llm-jp-4.2-8b-thinking", "LLM-jp 4.2 8B Thinking (local)", "llm-jp", "local-small", ["llm-jp-4.2-8b-thinking"], {
    reasoning: "medium",
    roles: { planner: 2, builder: 3, critic: 2, scout: 4 },
    notes: "Matrix-refresh 2026-12-26 (daily meta-watch): NII LLM-jp-4.2-8b-thinking, Dec 25, ~8.6B dense, Apache 2.0, FP8 + GGUF + EAGLE-3 draft published, RL experts for math/code/SWE merged [vendor via secondary, not run]. Local-runnable class (GGUF) unlike the Dec 26 datacentre drops; context window not verified Dec 26 — local-small tier defaults apply PROVISIONAL until a primary spec read. No independent coding score found — vendor numbers are never bare-model proof; scout/volume lane only, verify everything. Dated alias only: bare 'llm-jp'/'llm-jp-4.2-8b' claim no thinking checkpoint. Smoke-passed only — not tuned until live evals land.",
  }),
];


// W1-m matrix entry bounds (PROVISIONAL caps, 2026-12-25): the
// registry was mutable through listHarnessProfiles()/resolveHarness
// (one caller's edit poisoned every later run), junk model ids
// threw or echoed whole (100k inferred id/model/alias, 100k
// unknown-model warning), validateProfile threw on null/{}/junk
// nesting and passed NaN budgets/temperatures/roles, giant
// id/notes/aliases and 1e15 retries, pressureState called NaN
// usage "ok", and renderProfileCall rendered 1GB of aliases /
// wrote NaN literals into source. Caps mirror prior W1-m slices
// (id 512 / list 100); valid input is unchanged.
export const PROFILE_ID_MAX_CHARS = 512;
export const PROFILE_ALIASES_MAX = 100;
export const PROFILE_NOTES_MAX_CHARS = 8_192;
const PROFILE_SCAN_MAX = 1_000;
function boundProfileId(v: unknown): string {
  if (typeof v !== "string") return "";
  if (v.length <= PROFILE_ID_MAX_CHARS) return v;
  // Named truncation WITHIN the cap (2026-12-25 defect fix): a silent
  // slice made a 100k model id look like a real 512-char candidate id
  // in selection/status renders. Marker rides inside the 512 cap so
  // inferred id/model/alias still pass validateProfile and the marker
  // survives profileSummary's 512 cap untouched.
  const marker = `\u2026 [truncated: ${v.length} chars exceeds the ${PROFILE_ID_MAX_CHARS}-char cap]`;
  return v.slice(0, PROFILE_ID_MAX_CHARS - marker.length) + marker;
}
function deepFreeze<T>(v: T): T {
  if (v && typeof v === "object") {
    for (const child of Object.values(v as Record<string, unknown>)) deepFreeze(child);
    Object.freeze(v);
  }
  return v;
}
// Registry profiles are shared by every run: freeze them (and the
// array) so no caller can poison later resolutions. Callers that
// need a mutable copy clone first (failures.ts already does).
deepFreeze(HARNESS_PROFILES);

/** Bare model id: strip provider prefix ("ollama-lan/qwen3.8:latest" → "qwen3.8:latest"). */
export function bareModelId(modelId: string): string {
  if (typeof modelId !== "string") return "";
  const slash = modelId.lastIndexOf("/");
  return boundProfileId((slash >= 0 ? modelId.slice(slash + 1) : modelId).toLowerCase());
}

const FAMILY_HINTS: Array<{ family: string; needles: string[] }> = [
  { family: "anthropic", needles: ["claude", "opus", "sonnet", "haiku", "fable"] },
  { family: "openai", needles: ["gpt", "o3", "o4", "codex"] },
  { family: "google", needles: ["gemini", "gemma"] },
  { family: "deepseek", needles: ["deepseek"] },
  { family: "zhipu-glm", needles: ["glm"] },
  { family: "moonshot-kimi", needles: ["kimi"] },
  { family: "minimax", needles: ["minimax"] },
  { family: "typesafe", needles: ["jev"] },
  { family: "qwen", needles: ["qwen"] },
  { family: "meta", needles: ["llama", "muse"] },
  { family: "mistral", needles: ["mistral", "devstral", "codestral"] },
  { family: "xai", needles: ["grok"] },
  { family: "nvidia", needles: ["nemotron"] },
  { family: "xiaomi", needles: ["mimo"] },
  { family: "tencent", needles: ["hy4", "hunyuan"] },
  { family: "inclusionai", needles: ["inclusionai", "ling-3"] },
  { family: "baidu", needles: ["ernie"] },
  { family: "cohere", needles: ["command", "north"] },
  { family: "stepfun", needles: ["stepfun", "step-"] },
  { family: "recursive", needles: ["flint"] },
  { family: "upstage", needles: ["solar"] },
  { family: "bonsai", needles: ["bonsai"] },
  { family: "cognition", needles: ["devin"] },
  { family: "microsoft", needles: ["mai-code"] },
  { family: "llm-jp", needles: ["llm-jp"] },
];

function inferTier(bare: string): HarnessTier {
  // W3 (2026-12-08): the size needle must not require a word boundary
  // before the digits — gateway id "loop9b" (9B class) slipped to
  // mid-cloud under /\b\d+b\b/. First <n>b token wins ("35b-a3b" → 35).
  const size = bare.match(/(\d+(?:\.\d+)?)b(?![a-z])/);
  const local = /ollama|lmstudio|llamacpp|:|gguf|q4|q8/.test(bare) || size !== null;
  if (local) {
    const params = size ? Number(size[1]) : 0;
    return params > 0 && params <= 14 ? "local-small" : "local-large";
  }
  if (/coder|code|devstral|codestral/.test(bare)) return "code-specialized";
  if (/opus|fable|astra|pro|max|ultra/.test(bare)) return "frontier-cloud";
  return "mid-cloud";
}

export type HarnessResolutionSource = "exact" | "alias" | "inferred" | "assumed";

export interface HarnessResolution {
  profile: HarnessProfile;
  source: HarnessResolutionSource;
}

/**
 * Resolve the harness profile for a model id (provider-prefixed or bare),
 * reporting how the match was made. Order: exact id → longest alias
 * substring → family+tier inference (labelled "Inferred", provisional).
 * The `profiles` parameter exists so wiring tests can pin behaviour against
 * a small registry (and corrupt one for the negative control).
 */
export function resolveHarnessDetailed(
  modelId: string,
  profiles: HarnessProfile[] = HARNESS_PROFILES,
): HarnessResolution {
  const bare = bareModelId(modelId);
  const registry = (Array.isArray(profiles) ? profiles : [])
    .slice(0, PROFILE_SCAN_MAX)
    .filter((p) => p && typeof p === "object" && typeof p.id === "string" && p.id.length <= PROFILE_ID_MAX_CHARS);
  const exact = registry.find((p) => p.id === bare);
  if (exact) return { profile: exact, source: "exact" };

  let best: HarnessProfile | null = null;
  let bestLen = 0;
  for (const p of registry) {
    const aliases = Array.isArray(p.aliases) ? p.aliases.slice(0, PROFILE_ALIASES_MAX) : [];
    for (const alias of aliases) {
      if (typeof alias === "string" && alias && alias.length <= PROFILE_ID_MAX_CHARS &&
          bare.includes(alias) && alias.length > bestLen) {
        best = p;
        bestLen = alias.length;
      }
    }
  }
  if (best) return { profile: best, source: "alias" };

  const family = FAMILY_HINTS.find((f) => f.needles.some((n) => bare.includes(n)))?.family ?? "generic";
  const tier = inferTier(bare);
  return {
    profile: profile(bare || "unknown", boundProfileId(modelId) || "unknown", family, tier, bare ? [bare] : [], {
      evalStatus: "provisional",
      notes: "Inferred profile (family + tier defaults). Add a tuned profile + eval before relying on it.",
    }),
    source: "inferred",
  };
}

/**
 * ROADMAP 800 (798 residual): warning for a model id no profile matches
 * (inferred/generic harness), or null when exact/alias. Shared by every
 * /model surface so typo'd ids never persist silently on one front door
 * while warning on another. Never a refusal: custom-endpoint ids are
 * legitimate. Empty/blank ids warn too (they resolve inferred).
 */
export function unknownModelWarning(
  modelId: string,
  profiles: HarnessProfile[] = HARNESS_PROFILES,
): string | null {
  const res = resolveHarnessDetailed(modelId, profiles);
  if (res.source === "exact" || res.source === "alias") return null;
  const shown = typeof modelId === "string" && modelId.length > PROFILE_ID_MAX_CHARS
    ? `${modelId.slice(0, PROFILE_ID_MAX_CHARS)}… [model id truncated: ${modelId.length} chars exceeds the ${PROFILE_ID_MAX_CHARS}-char cap]`
    : boundProfileId(modelId);
  return `no harness profile matches '${shown}' — generic harness applies until a profile exists; check the spelling if turns fail (ra models lists known ids)`;
}

/** Resolve the harness profile for a model id (provider-prefixed or bare). */
export function resolveHarness(modelId: string): HarnessProfile {
  return resolveHarnessDetailed(modelId).profile;
}

/**
 * The generic baseline profile: untuned mid-cloud tier defaults. This is
 * the constant-scaffold control in P4.10 bench comparisons — a tuned
 * profile must beat THIS on the same tasks/scaffold to count as paying.
 * It is not a registry profile and can never become "tuned".
 */
export function genericProfile(): HarnessProfile {
  return profile("generic", "Generic (mid-cloud defaults)", "generic", "mid-cloud", [], {
    evalStatus: "provisional",
    notes: "Constant-scaffold baseline for bench A/B (P4.10). Not a tuned profile.",
  });
}

export function listHarnessProfiles(): HarnessProfile[] {
  return [...HARNESS_PROFILES];
}

/** Schema/budget sanity. Returns error strings (empty = valid). */
/** A vendor dated-checkpoint tag, verbatim: MMDD, YYMM, YYYYMMDD, or YYYY-MM-DD. */
export function isCheckpointTag(tag: unknown): tag is string {
  if (typeof tag !== "string" || tag.length > 10) return false;
  const iso = tag.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return validMonthDay(Number(iso[2]), Number(iso[3]));
  if (/^\d{8}$/.test(tag)) return validMonthDay(Number(tag.slice(4, 6)), Number(tag.slice(6, 8)));
  if (/^\d{4}$/.test(tag)) {
    // MMDD (deepseek 0731) or YYMM (codestral 2508) — either reading
    // must be a real month; the tag itself stays verbatim.
    return validMonthDay(Number(tag.slice(0, 2)), Number(tag.slice(2, 4))) ||
      (Number(tag.slice(2, 4)) >= 1 && Number(tag.slice(2, 4)) <= 12);
  }
  return false;
}

function validMonthDay(month: number, day: number): boolean {
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

/**
 * Dated checkpoint tag carried by a served model id's trailing
 * `-MMDD` / `-YYYYMMDD` / `-YYYY-MM-DD` suffix, or null when the id
 * carries none (checkpoint unknown — never invented). Provider
 * prefixes (`vendor/model-0731`) are stripped first.
 */
export function checkpointTagFromModelId(modelId: string): string | null {
  if (typeof modelId !== "string" || !modelId || modelId.length > 256) return null;
  const bare = modelId.includes("/") ? modelId.slice(modelId.lastIndexOf("/") + 1) : modelId;
  const m = bare.match(/-(\d{4}-\d{2}-\d{2}|\d{8}|\d{4})$/);
  if (!m || !isCheckpointTag(m[1])) return null;
  return m[1]!;
}

/**
 * Strict removal date: YYYY-MM-DD naming a real calendar day
 * (2026-02-30 and 2026-13-01 are malformed, never rolled over or
 * treated as fresh). Round-trips through Date.UTC so impossible
 * days fail instead of silently shifting.
 */
export function isRemovalDate(date: unknown): date is string {
  if (typeof date !== "string") return false;
  const m = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 2000 || y > 2100) return false;
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

/** Human checkpoint state: pinned tag, known-floating, or unknown. */
export function describeCheckpoint(p: HarnessProfile): string {
  if (!p || typeof p !== "object") return "unknown";
  if (typeof p.checkpoint?.tag === "string" && p.checkpoint.tag) return `pinned ${boundProfileId(p.checkpoint.tag)}`;
  if (p.checkpoint?.floating) return "floating alias (checkpoint moves under this id)";
  return "unknown";
}

export function validateProfile(p: HarnessProfile): string[] {
  const errors: string[] = [];
  if (!p || typeof p !== "object" || Array.isArray(p)) return ["profile must be an object"];
  const q = p as unknown as Record<string, any>;
  const obj = (v: unknown): Record<string, any> =>
    v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : {};
  const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  const boundedId = (v: unknown) => typeof v === "string" && v.length <= PROFILE_ID_MAX_CHARS && !!v.trim();
  if (!boundedId(q.id)) errors.push(`id must be a non-empty string of at most ${PROFILE_ID_MAX_CHARS} chars`);
  if (!boundedId(q.model)) errors.push(`model must be a non-empty string of at most ${PROFILE_ID_MAX_CHARS} chars`);
  if (!boundedId(q.family)) errors.push(`family must be a non-empty string of at most ${PROFILE_ID_MAX_CHARS} chars`);
  const enums: Array<[string, unknown, string[]]> = [
    ["tier", q.tier, ["frontier-cloud", "mid-cloud", "code-specialized", "local-large", "local-small"]],
    ["promptStyle", q.promptStyle, ["xml-sections", "markdown", "compact", "minimal"]],
    ["editFormat", q.editFormat, ["search-replace", "diff", "whole-file"]],
    ["reasoning", q.reasoning, ["none", "low", "medium", "high", "max"]],
    ["costTier", q.costTier, ["free-local", "low", "mid", "high", "frontier"]],
    ["latencyTier", q.latencyTier, ["fast", "balanced", "slow"]],
    ["evalStatus", q.evalStatus, ["provisional", "smoke-passed", "live-eval"]],
    ["toolCall.format", obj(q.toolCall).format, ["native", "xml-invoke", "json-fence", "ra-text"]],
    ["toolCall.repair", obj(q.toolCall).repair, ["strict", "lenient", "aggressive"]],
    ["retry.selfReview", obj(q.retry).selfReview, ["none", "on-failure", "always"]],
  ];
  for (const [name, value, allowed] of enums) {
    if (!allowed.includes(value as string)) errors.push(`${name} must be one of ${allowed.join("|")}`);
  }
  if (!Array.isArray(q.aliases) || q.aliases.length > PROFILE_ALIASES_MAX ||
      q.aliases.some((a: unknown) => !boundedId(a))) {
    errors.push(`aliases must be an array of at most ${PROFILE_ALIASES_MAX} non-empty ids of at most ${PROFILE_ID_MAX_CHARS} chars`);
  }
  if (typeof q.notes !== "string" || q.notes.length > PROFILE_NOTES_MAX_CHARS) {
    errors.push(`notes must be a string of at most ${PROFILE_NOTES_MAX_CHARS} chars`);
  }
  if (!finite(q.contextWindow) || q.contextWindow <= 0 || q.contextWindow > 100_000_000) {
    errors.push("contextWindow must be a finite number in 1..100000000");
  }
  if (!finite(q.contextBudget) || q.contextBudget <= 0 || q.contextBudget > 100_000_000) {
    errors.push("contextBudget must be a finite number in 1..100000000");
  } else if (finite(q.contextWindow) && q.contextBudget > q.contextWindow) {
    errors.push("contextBudget exceeds contextWindow");
  }
  const pressure = obj(q.pressure);
  if (!(finite(pressure.low) && finite(pressure.critical) &&
        pressure.low > 0 && pressure.low < pressure.critical && pressure.critical <= 1)) {
    errors.push("pressure must satisfy 0 < low < critical <= 1");
  }
  if (!finite(q.temperature) || q.temperature < 0 || q.temperature > 2) {
    errors.push("temperature out of range 0..2");
  }
  const roles = obj(q.roles);
  for (const role of ["planner", "builder", "critic", "scout"] as const) {
    if (!finite(roles[role]) || roles[role] < 0 || roles[role] > 5) {
      errors.push(`roles.${role} out of range 0..5`);
    }
  }
  const toolCall = obj(q.toolCall);
  if (!Number.isInteger(toolCall.maxRepairAttempts) ||
      toolCall.maxRepairAttempts < 0 || toolCall.maxRepairAttempts > 5) {
    errors.push("maxRepairAttempts out of range 0..5");
  }
  const retry = obj(q.retry);
  if (!Number.isInteger(retry.maxAttempts) || retry.maxAttempts < 1 || retry.maxAttempts > 10) {
    errors.push("retry.maxAttempts must be an integer in 1..10");
  }
  const compaction = obj(q.compaction);
  if (!(finite(compaction.thresholdFrac) && compaction.thresholdFrac > 0.05 && compaction.thresholdFrac <= 1)) {
    errors.push("compaction.thresholdFrac must be in (0.05, 1]");
  }
  if (finite(q.contextWindow) && q.contextWindow >= 1_000_000 && finite(compaction.thresholdFrac) && compaction.thresholdFrac > 0.45) {
    errors.push("compaction.thresholdFrac must be <= 0.45 for >=1M windows (mega-window rule)");
  }
  if (!Number.isInteger(compaction.verbatimTail) || compaction.verbatimTail < 2 || compaction.verbatimTail > 32) {
    errors.push("compaction.verbatimTail must be in 2..32");
  }
  if (!Number.isInteger(compaction.reinjectFiles) || compaction.reinjectFiles < 0 || compaction.reinjectFiles > 10) {
    errors.push("compaction.reinjectFiles must be in 0..10");
  }
  const toolOutput = obj(q.toolOutput);
  if (!finite(toolOutput.headTailChars) || toolOutput.headTailChars < 1000 || toolOutput.headTailChars > 100_000) {
    errors.push("toolOutput.headTailChars must be in 1000..100000");
  }
  if (!Number.isInteger(toolOutput.errorContextLines) || toolOutput.errorContextLines < 0 || toolOutput.errorContextLines > 5) {
    errors.push("toolOutput.errorContextLines must be in 0..5");
  }
  if (q.checkpoint !== undefined) {
    const c = obj(q.checkpoint);
    if (!Object.keys(c).length && typeof q.checkpoint !== "object") errors.push("checkpoint must be an object");
    if (c.tag !== undefined && !isCheckpointTag(c.tag)) {
      errors.push("checkpoint.tag must be a dated tag (MMDD, YYMM, YYYYMMDD, or YYYY-MM-DD)");
    }
    if (c.floating && c.tag) {
      errors.push("checkpoint cannot be both floating and pinned to a dated tag");
    }
    if (!c.floating && !c.tag) {
      errors.push("checkpoint must pin a dated tag or mark the alias floating (absent = unknown)");
    }
    if (c.note !== undefined && (typeof c.note !== "string" || c.note.length > 500)) {
      errors.push("checkpoint.note must be a string of at most 500 chars");
    }
  }
  if (q.removal !== undefined) {
    const r = obj(q.removal);
    if (!Object.keys(r).length && typeof q.removal !== "object") errors.push("removal must be an object");
    if (!isRemovalDate(r.date)) {
      errors.push("removal.date must be a real calendar date (YYYY-MM-DD)");
    }
    if (r.successor !== undefined) {
      if (typeof r.successor !== "string" || !r.successor.trim() || r.successor.length > 128) {
        errors.push("removal.successor must be a non-empty profile id of at most 128 chars");
      } else if (r.successor === p.id) {
        errors.push("removal.successor must not be the profile itself");
      }
    }
    if (r.note !== undefined && (typeof r.note !== "string" || r.note.length > 500)) {
      errors.push("removal.note must be a string of at most 500 chars");
    }
  }
  if (p.adapterEvidence !== undefined) {
    if (!Array.isArray(p.adapterEvidence) || p.adapterEvidence.length === 0 || p.adapterEvidence.length > 8) {
      errors.push("adapterEvidence must be an array of 1..8 rows (absent = none known)");
    } else {
      for (const [i, row] of p.adapterEvidence.entries()) {
        const at = `adapterEvidence[${i}]`;
        if (!row || typeof row !== "object") { errors.push(`${at} must be an object`); continue; }
        if (typeof row.adapterId !== "string" || !row.adapterId.trim() || row.adapterId.length > 128) {
          errors.push(`${at}.adapterId must name the adapter (non-empty, at most 128 chars)`);
        }
        if (typeof row.trainingHarness !== "string" || !row.trainingHarness.trim() || row.trainingHarness.length > 64) {
          errors.push(`${at}.trainingHarness must name the training harness (non-empty, at most 64 chars)`);
        }
        if (!isRemovalDate(row.date)) {
          errors.push(`${at}.date must be a real calendar date (YYYY-MM-DD)`);
        }
        if (typeof row.claim !== "string" || !row.claim.trim() || row.claim.length > 500) {
          errors.push(`${at}.claim must carry the claim + source label (non-empty, at most 500 chars)`);
        }
      }
    }
  }
  if (p.requiredRuntimeFeatures !== undefined) {
    if (!Array.isArray(p.requiredRuntimeFeatures) || p.requiredRuntimeFeatures.length === 0 || p.requiredRuntimeFeatures.length > 4) {
      errors.push("requiredRuntimeFeatures must be an array of 1..4 rows (absent = none known)");
    } else {
      const seen = new Set<string>();
      for (const [i, row] of p.requiredRuntimeFeatures.entries()) {
        const at = `requiredRuntimeFeatures[${i}]`;
        if (!row || typeof row !== "object") { errors.push(`${at} must be an object`); continue; }
        if (typeof row.feature !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(row.feature)) {
          errors.push(`${at}.feature must be a lowercase slug of at most 64 chars`);
        } else if (seen.has(row.feature)) {
          errors.push(`${at}.feature duplicates an earlier row`);
        } else seen.add(row.feature);
        if (typeof row.degraded !== "string" || !row.degraded.trim() || row.degraded.length > 500) {
          errors.push(`${at}.degraded must name what silently degrades (non-empty, at most 500 chars)`);
        }
        if (typeof row.verify !== "string" || !row.verify.trim() || row.verify.length > 500) {
          errors.push(`${at}.verify must name how the operator verifies the runtime (non-empty, at most 500 chars)`);
        }
      }
    }
  }
  if (p.effortKnee !== undefined) {
    const k = p.effortKnee;
    const levels = ["none", "low", "medium", "high", "max"];
    if (!k || typeof k !== "object") {
      errors.push("effortKnee must be an object (absent = no knee known)");
    } else {
      if (!levels.includes(k.level)) errors.push("effortKnee.level must be a reasoning level");
      if (!["vendor", "recorded", "live"].includes(k.evidence)) {
        errors.push("effortKnee.evidence must be vendor|recorded|live");
      }
      if (typeof k.source !== "string" || !k.source.trim() || k.source.length > 500) {
        errors.push("effortKnee.source must name the sweep provenance (non-empty, at most 500 chars)");
      }
      if (k.points !== undefined) {
        if (!Array.isArray(k.points) || k.points.length === 0 || k.points.length > 5) {
          errors.push("effortKnee.points must be an array of 1..5 rows (absent = knee level only)");
        } else {
          const seen = new Set<string>();
          for (const [i, pt] of k.points.entries()) {
            const at = `effortKnee.points[${i}]`;
            if (!pt || typeof pt !== "object") { errors.push(`${at} must be an object`); continue; }
            if (!levels.includes(pt.level)) errors.push(`${at}.level must be a reasoning level`);
            else if (seen.has(pt.level)) errors.push(`${at}.level duplicates an earlier point`);
            else seen.add(pt.level);
            if (pt.passRate !== undefined && !(typeof pt.passRate === "number" && Number.isFinite(pt.passRate) && pt.passRate >= 0 && pt.passRate <= 1)) {
              errors.push(`${at}.passRate must be a finite rate in 0..1`);
            }
            if (pt.usdPerTask !== undefined && !(typeof pt.usdPerTask === "number" && Number.isFinite(pt.usdPerTask) && pt.usdPerTask >= 0 && pt.usdPerTask <= 1_000_000)) {
              errors.push(`${at}.usdPerTask must be a finite USD/task in 0..1000000`);
            }
          }
          if (levels.includes(k.level) && !seen.has(k.level)) {
            errors.push("effortKnee.level must be one of effortKnee.points when points are recorded");
          }
        }
      }
    }
  }
  if (!errors.length) {
    try { JSON.stringify(p); } catch { errors.push("profile must be JSON-serializable (no circular references)"); }
  }
  return errors;
}

export type PressureState = "ok" | "low" | "critical";

/** Context-pressure state for `usedTokens` under this profile's budget. */
export function pressureState(p: HarnessProfile, usedTokens: number): PressureState {
  // Unknown usage / junk budget or thresholds must never read "ok":
  // NaN usage previously slipped past both comparisons.
  const q: any = p && typeof p === "object" ? p : {};
  const sane = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 1;
  let low = sane(q.pressure?.low) ? q.pressure.low : 0.72;
  let critical = sane(q.pressure?.critical) ? q.pressure.critical : 0.9;
  if (!(low < critical)) { low = 0.72; critical = 0.9; }
  if (typeof usedTokens !== "number" || Number.isNaN(usedTokens)) return "critical";
  const budget = typeof q.contextBudget === "number" && Number.isFinite(q.contextBudget) && q.contextBudget > 0
    ? q.contextBudget : 0;
  const frac = budget > 0 ? usedTokens / budget : 1;
  if (frac >= critical) return "critical";
  if (frac >= low) return "low";
  return "ok";
}

/** Best role for a profile (highest fit; ties → builder > planner > critic > scout). */
export function bestRole(p: HarnessProfile): keyof RoleFit {
  const roles: any = p && typeof p === "object" && p.roles && typeof p.roles === "object" ? p.roles : {};
  const fit = (role: keyof RoleFit) =>
    typeof roles[role] === "number" && Number.isFinite(roles[role]) ? roles[role] : 0;
  const order: Array<keyof RoleFit> = ["builder", "planner", "critic", "scout"];
  return order.reduce((best, role) => (fit(role) > fit(best) ? role : best), "builder" as keyof RoleFit);
}


/** W1-m harness render bounds (PROVISIONAL, 2026-12-22): formatProfile/formatProfileList
 * echoed ids/prose/lists whole, rows uncapped — hostile inputs
 * rendered multi-MB (see docs/assets/w1m-harness-render-bounds.txt).
 * Identifier 512 / prose 2,048 / rows 1,000 / list 100 mirror prior
 * W1-m render slices; truncation/omission named, normal output
 * byte-identical, already-marked text un-re-truncated, hostile
 * shapes render instead of throwing. */
export const PROFILE_RENDER_ID_MAX_CHARS = 512;
export const PROFILE_RENDER_PROSE_MAX_CHARS = 2_048;
export const PROFILE_RENDER_ROWS_MAX = 1_000;
export const PROFILE_RENDER_LIST_MAX = 100;
const PROFILE_RENDER_TRUNCATED_RE = /… \[[^\]]* truncated in render: \d+ chars exceeds the \d+-char cap\]$/;
function boundProfileRender(text: unknown, label: string, cap: number): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  if (s.length <= cap || PROFILE_RENDER_TRUNCATED_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${label} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
function profileRenderArr(v: unknown): any[] { return Array.isArray(v) ? v : []; }

export function formatProfile(p: HarnessProfile): string {
  const q: any = p ?? {};
  const id = (t: unknown, l: string) => boundProfileRender(t, l, PROFILE_RENDER_ID_MAX_CHARS);
  const prose = (t: unknown, l: string) => boundProfileRender(t, l, PROFILE_RENDER_PROSE_MAX_CHARS);
  const roles: any = q.roles ?? {};
  const best = (["builder", "planner", "critic", "scout"] as const).reduce(
    (b, role) => ((roles[role] ?? 0) > (roles[b] ?? 0) ? role : b), "builder" as const);
  const evidence = profileRenderArr(q.adapterEvidence);
  const features = profileRenderArr(q.requiredRuntimeFeatures);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return [
    `${id(q.model, "model")} (${id(q.id, "profile id")})`,
    `  family ${id(q.family, "family")} · tier ${id(q.tier, "tier")} · eval ${id(q.evalStatus, "eval status")}`,
    `  context window ${num(q.contextWindow).toLocaleString()} · budget ${num(q.contextBudget).toLocaleString()} · pressure low ${id(q.pressure?.low, "pressure low")} / critical ${id(q.pressure?.critical, "pressure critical")}`,
    `  prompt ${id(q.promptStyle, "prompt style")} · tools ${id(q.toolCall?.format, "tool call format")} (repair ${id(q.toolCall?.repair, "repair")} ×${id(q.toolCall?.maxRepairAttempts, "max repair attempts")}) · edits ${id(q.editFormat, "edit format")}`,
    `  temperature ${id(q.temperature, "temperature")} · reasoning ${id(q.reasoning, "reasoning")} · retry ×${id(q.retry?.maxAttempts, "max attempts")} · self-review ${id(q.retry?.selfReview, "self-review")}`,
    `  compaction @${Math.round(num(q.compaction?.thresholdFrac) * 100)}% window · verbatim tail ${id(q.compaction?.verbatimTail, "verbatim tail")} · re-inject ≤${id(q.compaction?.reinjectFiles, "reinject files")} files · tool output ${id(q.toolOutput?.headTailChars, "tool output chars")} chars head+tail`,
    `  roles planner ${id(roles.planner, "planner role")} builder ${id(roles.builder, "builder role")} critic ${id(roles.critic, "critic role")} scout ${id(roles.scout, "scout role")} (best: ${best})`,
    `  cost ${id(q.costTier, "cost tier")} · latency ${id(q.latencyTier, "latency tier")}`,
    `  checkpoint ${id(describeCheckpoint(q), "checkpoint")}${q.checkpoint?.note ? ` — ${prose(q.checkpoint.note, "checkpoint note")}` : ""}`,
    ...(q.removal
      ? [`  removal scheduled ${id(q.removal.date, "removal date")}${q.removal.successor ? ` · successor ${id(q.removal.successor, "removal successor")}` : " · no successor recorded"}${q.removal.note ? ` — ${prose(q.removal.note, "removal note")}` : ""}`]
      : []),
    ...evidence.slice(0, PROFILE_RENDER_LIST_MAX).map(
      (row: any) => `  evidence adapter ${id(row?.adapterId, "adapter id")} (trained in ${id(row?.trainingHarness, "training harness")}, ${id(row?.date, "evidence date")}) — harness-paired, not bare-model: ${prose(row?.claim, "evidence claim")}`,
    ),
    ...(evidence.length > PROFILE_RENDER_LIST_MAX ? [`  ${evidence.length - PROFILE_RENDER_LIST_MAX} more adapter evidence row(s) omitted in render (${PROFILE_RENDER_LIST_MAX}-item cap)`] : []),
    ...features.slice(0, PROFILE_RENDER_LIST_MAX).map(
      (row: any) => `  requires runtime feature ${id(row?.feature, "runtime feature")} — degraded without it: ${prose(row?.degraded, "degraded note")}; verify: ${prose(row?.verify, "verify note")}`,
    ),
    ...(features.length > PROFILE_RENDER_LIST_MAX ? [`  ${features.length - PROFILE_RENDER_LIST_MAX} more runtime feature row(s) omitted in render (${PROFILE_RENDER_LIST_MAX}-item cap)`] : []),
    ...(q.notes ? [`  notes: ${prose(q.notes, "profile notes")}`] : []),
  ].join("\n");
}

// ------------------------------------------------- iteration-loop support
//
// P5.2: applying a profile proposal rewrites one `profile(...)` call
// in this file. These helpers keep that surgery honest: the patch is
// recomputed as the diff against merged tier+family defaults (the
// same merge profile() performs), rendering is deterministic, and
// the call locator is string-aware (notes contain parentheses).

/** The defaults profile() merges under a patch for (family, tier). */
export function mergedProfileDefaults(family: string, tier: HarnessTier): ProfilePatch {
  // hasOwn: "__proto__"/"constructor" families must not pull
  // prototype members in as defaults; clone nested so callers
  // cannot poison the shared default objects.
  const merged = {
    ...(typeof tier === "string" && Object.hasOwn(TIER_DEFAULTS, tier) ? TIER_DEFAULTS[tier] : {}),
    ...(typeof family === "string" && Object.hasOwn(FAMILY_DEFAULTS, family) ? FAMILY_DEFAULTS[family] : {}),
  };
  return JSON.parse(JSON.stringify(merged)) as ProfilePatch;
}

const PATCH_KEYS = [
  "contextWindow",
  "contextBudget",
  "pressure",
  "promptStyle",
  "toolCall",
  "editFormat",
  "temperature",
  "reasoning",
  "retry",
  "roles",
  "costTier",
  "latencyTier",
  "evalStatus",
  "notes",
  "compaction",
  "toolOutput",
  "checkpoint",
  "adapterEvidence",
  "requiredRuntimeFeatures",
] as const;

/** Fields of `p` that differ from its merged defaults — its patch. */
export function profilePatchDiff(p: HarnessProfile): ProfilePatch {
  if (!p || typeof p !== "object") return {};
  const defaults = mergedProfileDefaults(p.family, p.tier) as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  const stable = (v: unknown): string => {
    try { return JSON.stringify(v) ?? "undefined"; } catch { return "unserializable"; }
  };
  for (const key of PATCH_KEYS) {
    const value = (p as unknown as Record<string, unknown>)[key];
    if (stable(value) !== stable(defaults[key])) patch[key] = value;
  }
  return patch as ProfilePatch;
}

function renderLiteral(value: unknown, depth = 0): string {
  // Bounded: this text is written into matrix source, so giant /
  // circular / non-finite values must fail by name, never render
  // unbounded or as invalid source (NaN/Infinity identifiers).
  if (depth > 8) throw new Error("renderLiteral: value nested too deeply to render into profile source");
  if (typeof value === "string") {
    if (value.length > PROFILE_NOTES_MAX_CHARS) {
      throw new Error(`renderLiteral: string of ${value.length} chars exceeds the ${PROFILE_NOTES_MAX_CHARS}-char cap for profile source`);
    }
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("renderLiteral: non-finite number cannot render into profile source");
    return String(value);
  }
  if (typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    if (value.length > PROFILE_ALIASES_MAX) {
      throw new Error(`renderLiteral: array of ${value.length} items exceeds the ${PROFILE_ALIASES_MAX}-item cap for profile source`);
    }
    return `[${value.map((v) => renderLiteral(v, depth + 1)).join(", ")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > PROFILE_ALIASES_MAX) {
      throw new Error(`renderLiteral: object of ${entries.length} keys exceeds the ${PROFILE_ALIASES_MAX}-key cap for profile source`);
    }
    return `{ ${entries.map(([k, v]) => {
      if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k)) throw new Error("renderLiteral: non-identifier key cannot render into profile source");
      return `${k}: ${renderLiteral(v, depth + 1)}`;
    }).join(", ")} }`;
  }
  throw new Error(`renderLiteral: unsupported value ${typeof value}`);
}

/**
 * Render one profile as a `profile(...)` call in this file's style.
 * Deterministic: same profile → same text (apply/revert rely on it
 * only for the NEW text; revert restores stored original bytes).
 */
export function renderProfileCall(p: HarnessProfile): string {
  const q: any = p && typeof p === "object" ? p : null;
  const boundedId = (v: unknown) => typeof v === "string" && !!v && v.length <= PROFILE_ID_MAX_CHARS;
  if (!q || !boundedId(q.id) || !boundedId(q.model) || !boundedId(q.family) || !boundedId(q.tier) ||
      !Array.isArray(q.aliases) || q.aliases.length > PROFILE_ALIASES_MAX ||
      q.aliases.some((a: unknown) => !boundedId(a))) {
    throw new Error(
      `renderProfileCall: profile id/model/family/tier and at most ${PROFILE_ALIASES_MAX} aliases must be non-empty strings of at most ${PROFILE_ID_MAX_CHARS} chars`,
    );
  }
  const head = `profile(${JSON.stringify(p.id)}, ${JSON.stringify(p.model)}, ${JSON.stringify(p.family)}, ${JSON.stringify(p.tier)}, ${renderLiteral(p.aliases)}`;
  const patch = profilePatchDiff(p) as Record<string, unknown>;
  const keys = PATCH_KEYS.filter((k) => k in patch);
  if (!keys.length) return `${head})`;
  const lines = keys.map((k) => `    ${k}: ${renderLiteral(patch[k])},`);
  return `${head}, {\n${lines.join("\n")}\n  })`;
}

export interface ProfileCallSpan {
  /** Index of the `profile(` call start. */
  start: number;
  /** Index one past the call's closing paren. */
  end: number;
  /** The exact call text (no leading indent, no trailing comma). */
  text: string;
}

/**
 * Locate the `profile("<id>", ...)` call in matrix source text.
 * String-aware balanced-paren scan: parentheses inside string
 * literals (notes) do not move the depth counter.
 */
export function locateProfileCall(source: string, profileId: string): ProfileCallSpan | null {
  if (typeof source !== "string" || typeof profileId !== "string" ||
      !profileId || profileId.length > PROFILE_ID_MAX_CHARS || source.length > 10_000_000) return null;
  const needle = `profile(${JSON.stringify(profileId)},`;
  const start = source.indexOf(needle);
  if (start < 0) return null;
  let depth = 0;
  let i = start + "profile".length;
  for (; i < source.length; i++) {
    const ch = source[i]!;
    if (ch === '"' || ch === "'" || ch === "`") {
      i++;
      for (; i < source.length; i++) {
        if (source[i] === "\\") i++;
        else if (source[i] === ch) break;
      }
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return { start, end: i + 1, text: source.slice(start, i + 1) };
    }
  }
  return null;
}

// Brand name is a parameter, not an import: this module is copied
// standalone by the proposal round-trip (harness-iterate), so it must
// stay import-free; callers pass BRAND.proseName (P12.5 slice 9).

export function formatProfileList(profiles: HarnessProfile[], brandName: string): string {
  const all = profileRenderArr(profiles);
  const id = (t: unknown, l: string) => boundProfileRender(t, l, PROFILE_RENDER_ID_MAX_CHARS);
  brandName = id(brandName, "brand name");
  const lines = [`${brandName} harness matrix — ${all.length} profiles (P4.3 top-100 + P6.4 coverage fill)`];
  for (const p of all.slice(0, PROFILE_RENDER_ROWS_MAX)) {
    lines.push(
      `  ${id(p?.id, "profile id").padEnd(22)} ${id(p?.tier, "tier").padEnd(17)} budget ${id(p?.contextBudget, "context budget").padStart(7)}  edits ${id(p?.editFormat, "edit format").padEnd(14)} repair ${id(p?.toolCall?.repair, "repair").padEnd(10)} eval ${id(p?.evalStatus, "eval status")}`,
    );
  }
  if (all.length > PROFILE_RENDER_ROWS_MAX) lines.push(`  ${all.length - PROFILE_RENDER_ROWS_MAX} more profile row(s) omitted in render (${PROFILE_RENDER_ROWS_MAX}-row cap)`);
  return lines.join("\n");
}
