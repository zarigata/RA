// intelligence-config.ts — P7 config resolution: levels, modes, budgets.
//
// The `intelligence:` block in ra.json (directive §16 adapted to RA
// conventions) names the five intelligence levels as CONFIG SLOTS —
// provider/model per level, never hardcoded vendors:
//
//   L0 scarab  deterministic tools (no model; tool workers + tool-first)
//   L1 anubis  small model: classify/compress/route-assist/error-classify
//   L2 horus   default engineering model
//   L3 thoth   stronger local first, affordable cloud when justified
//   L4 ra      frontier: architecture/security/persistent failures
//
// Resolution defaults derive from the existing slots (small_model →
// anubis, model → horus) so a config without an intelligence block keeps
// today's behaviour: mode local-first, with cloud authorization derived
// from an explicit cloud primary selection (choosing a cloud model in
// config IS the explicit authorization; escalation/fallback to cloud
// from a local primary is what LOCAL-FIRST denies). `airgap: true`
// resolves to OFFLINE. Validation is named-error, exit-3 style, and
// wired into `ra config validate`; secret literals are refused (tiers
// reference models; credentials live in provider blocks as {env:VAR}).

import type { RaConfig } from "../../anubis/src/config.ts";
import { ConfigError } from "../../anubis/src/config.ts";
import {
  classifyEndpoint,
  installProviderPolicy,
  INTELLIGENCE_MODES,
  type BudgetCaps,
  type EndpointClass,
  type IntelligenceMode,
  type ProviderPolicy,
} from "../../anubis/src/provider-gateway.ts";
import { laneForModel } from "./lanes.ts";
import { EFFORT_CEILINGS, isEffortCeiling, type EffortLevel } from "./harness/wiring.ts";

export const LEVELS = ["scarab", "anubis", "horus", "thoth", "ra"] as const;
export type Level = (typeof LEVELS)[number];

export const LEVEL_INDEX: Record<Level, number> = { scarab: 0, anubis: 1, horus: 2, thoth: 3, ra: 4 };

export interface TierSlot {
  /** Configured model id for this level (absent for scarab). */
  model?: string;
  /** Where the slot came from (config key / derivation), for `ra intelligence show`. */
  source: string;
  /** thoth only: may this level use an affordable cloud model? */
  allowCloud?: boolean;
  /**
   * Explicit endpoint-class override for this slot's model
   * (`intelligence.tiers.<level>.endpoint_class`). "local" designates
   * a self-hosted model served behind a remote gateway as local-class
   * (labelled local-class-via-gateway, never true-local); absent =
   * URL-derived class at the gateway.
   */
  endpointClass?: EndpointClass;
}

/** ra.json `intelligence` block shape (snake_case, like the rest of ra.json). */
export interface IntelligenceBlock {
  mode?: string;
  /**
   * Org effort-lock ceiling (P6.4): none|low|medium|high|max.
   * Caps every effort decision (profile floors and user --effort
   * alike); clamps are named in run records, never silent.
   * `effortCeiling` is accepted as an alias spelling.
   */
  effort_ceiling?: string;
  effortCeiling?: string;
  tiers?: Partial<Record<Level, { model?: string; allow_cloud?: boolean; endpoint_class?: string }>>;
  routing?: {
    /** Evidence-ranked level/model selection (default true when block present). */
    enabled?: boolean;
    /** Minimum registry pass@1 for a candidate to outrank a local default. */
    min_pass_at1?: number;
    /** M3 stall thresholds (directive §6). */
    max_repeated_failures?: number;
    max_no_progress_cycles?: number;
    max_reasoning_without_edits?: number;
    regression_growth_threshold?: number;
    /** Steps that must pass between escalations (anti-storm cooldown). */
    escalation_cooldown_steps?: number;
    /** Per-task escalation cap when budgets.max_escalations_per_task is unset. */
    max_escalations?: number;
    /** Completion rejections tolerated before the run ends partial (never fake-done). */
    max_completion_rejections?: number;
  };
  cloud?: {
    /** Explicit cloud authorization for LOCAL-FIRST mode. */
    authorized?: boolean;
    /** M3: stronger model may directly implement the blocked component (default off). */
    mentor_direct_implementation?: boolean;
    /** M3: escalation package size cap (chars of code excerpts). */
    mentor_max_package_chars?: number;
    /** M3: paths never included in escalation packages (glob-ish: exact, dir/, *.ext). */
    confidential_paths?: string[];
  };
  budgets?: {
    task_usd?: number;
    session_usd?: number;
    daily_usd?: number;
    monthly_usd?: number;
    task_tokens?: number;
    session_tokens?: number;
    daily_tokens?: number;
    monthly_tokens?: number;
    max_escalations_per_task?: number;
  };
  /** M4: experience system (verified-solution store + retrieval). */
  memory?: {
    enabled?: boolean;
    /** Store path override (default ~/.ra/experience/experience.jsonl). */
    path?: string;
    /** Training-data exporter gate (default false — exporter refuses while off). */
    training_export_enabled?: boolean;
    /** MUST stay false: RA never trains weights automatically (directive §8). */
    automatic_weight_training?: boolean;
    /** Temporary-context record lifetime (hours, default 24). */
    temp_ttl_hours?: number;
    /** Minimum retrieval score for a memory hit to be applied (default 0.3). */
    retrieval_threshold?: number;
  };
  /** M3/M5: independent verification gating completion (directive §5/§9). */
  verification?: {
    /** Legacy alias for independent_review. */
    tribunal?: boolean;
    /**
     * M5 quality tribunal (§9): independent code/testing/security/visual
     * reviewers gate completion — the builder never judges its own work.
     * Default: on when an intelligence block is configured.
     */
    independent_review?: boolean;
    /** Shell command run in the project cwd; exit 0 = acceptance met. */
    command?: string;
    /** Timeout for the verification command (ms, default 120000). */
    command_timeout_ms?: number;
    /**
     * Explicit waiver for the test-weakening guard (§9: agents may not
     * weaken tests to pass). Default false; a waiver is journalled.
     */
    allow_test_weakening?: boolean;
    /**
     * Selective model review on top of deterministic evidence (§9):
     * "off" (default) | "anubis" (L1) | "thoth" (L3). Budget-gated at
     * the provider gateway; the reviewer model must differ from the
     * builder model (self-judging is blocked).
     */
    model_review?: "off" | "anubis" | "thoth";
    /**
     * Visual reviewer seam (§9): capture-rig command run in the project
     * cwd when a visual surface is configured; exit 0 = visual pass.
     * Unset = visual review honestly "not applicable".
     */
    visual_command?: string;
    /** Artifact path (relative to cwd) that must exist after visual_command. */
    visual_artifact?: string;
    /**
     * Formal reviewer (ROADMAP 537): project-declared property/formal
     * check commands run by the tribunal in the project cwd; exit 0 =
     * invariants hold. Unset/empty = formal role honestly
     * "insufficient-evidence", never a fabricated pass. Commands are
     * never auto-discovered — only what the project declares runs.
     */
    formal_commands?: string[];
  };
}

export interface ResolvedIntelligence {
  mode: IntelligenceMode;
  modeSource: string;
  tiers: Record<Level, TierSlot>;
  cloudAuthorized: boolean;
  cloudAuthorizedSource: string;
  budgets: BudgetCaps;
  routingEnabled: boolean;
  minPassAt1: number;
  /** M3 stall/escalation thresholds (defaults from stall-detector). */
  stall: {
    maxRepeatedFailures: number;
    maxNoProgressCycles: number;
    maxReasoningWithoutEdits: number;
    regressionGrowthThreshold: number;
    escalationCooldownSteps: number;
    maxEscalations: number;
    maxCompletionRejections: number;
  };
  /** M3 mentor policy. */
  mentor: {
    directImplementation: boolean;
    maxPackageChars: number;
    confidentialPaths: string[];
  };
  /** M4 experience-system policy. */
  memory: {
    enabled: boolean;
    path?: string;
    trainingExportEnabled: boolean;
    tempTtlHours: number;
    retrievalThreshold: number;
  };
  /** M3/M5 independent verification + tribunal policy. */
  verification: {
    command?: string;
    commandTimeoutMs: number;
    /** M5 tribunal gates completion (builder never judges own work). */
    independentReview: boolean;
    allowTestWeakening: boolean;
    modelReview: "off" | "anubis" | "thoth";
    visualCommand?: string;
    visualArtifact?: string;
    /** Project-declared formal/property commands (empty = none declared). */
    formalCommands: string[];
  };
  /** Org effort-lock ceiling in force (P6.4); absent = no ceiling. */
  effortCeiling?: EffortLevel;
  /** True when an intelligence block was present in config. */
  configured: boolean;
}

const SECRET_KEY = /(api[-_]?key|token|secret|password|passwd|credential|authorization|auth)/i;

function nonNeg(name: string, v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) {
    throw new ConfigError(`intelligence config: ${name} must be a non-negative number (got ${JSON.stringify(v)})`);
  }
  return n;
}

/**
 * Validate a raw intelligence block. Returns named issues (empty = valid).
 * Secret-looking keys are refused anywhere in the block: tiers reference
 * models, credentials belong in provider blocks as {env:VAR} templates.
 */
export function validateIntelligenceBlock(raw: unknown): string[] {
  const issues: string[] = [];
  if (raw == null) return issues;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return [`intelligence: must be an object (got ${Array.isArray(raw) ? "array" : typeof raw})`];
  }
  const block = raw as Record<string, unknown>;
  const walkSecrets = (obj: Record<string, unknown>, path: string): void => {
    for (const [k, v] of Object.entries(obj)) {
      if (SECRET_KEY.test(k) && typeof v === "string" && !/^\{env:[A-Z0-9_]+\}$/.test(v)) {
        issues.push(`intelligence.${path}${k}: secret literals are refused — credentials belong in provider blocks as {env:VAR} templates`);
      }
      if (v && typeof v === "object" && !Array.isArray(v)) walkSecrets(v as Record<string, unknown>, `${path}${k}.`);
    }
  };
  walkSecrets(block, "");
  if (block.mode !== undefined && !(INTELLIGENCE_MODES as readonly string[]).includes(String(block.mode))) {
    issues.push(`intelligence.mode: must be one of ${INTELLIGENCE_MODES.join(" | ")} (got ${JSON.stringify(block.mode)})`);
  }
  // P6.4 org effort-lock ceiling: one value, two accepted spellings.
  const ceilingSnake = block.effort_ceiling;
  const ceilingCamel = block.effortCeiling;
  if (ceilingSnake !== undefined && ceilingCamel !== undefined && ceilingSnake !== ceilingCamel) {
    issues.push(`intelligence.effort_ceiling: effort_ceiling (${JSON.stringify(ceilingSnake)}) and effortCeiling (${JSON.stringify(ceilingCamel)}) disagree — set one spelling only`);
  }
  const ceiling = ceilingSnake ?? ceilingCamel;
  if (ceiling !== undefined && !(EFFORT_CEILINGS as readonly string[]).includes(String(ceiling))) {
    issues.push(`intelligence.effort_ceiling: must be one of ${EFFORT_CEILINGS.join(" | ")} (got ${JSON.stringify(ceiling)})`);
  }
  const tiers = block.tiers as Record<string, unknown> | undefined;
  if (tiers !== undefined) {
    if (typeof tiers !== "object" || tiers === null || Array.isArray(tiers)) {
      issues.push("intelligence.tiers: must be an object keyed by level (scarab|anubis|horus|thoth|ra)");
    } else {
      for (const [level, slot] of Object.entries(tiers)) {
        if (!(LEVELS as readonly string[]).includes(level)) {
          issues.push(`intelligence.tiers.${level}: unknown level (expected scarab|anubis|horus|thoth|ra)`);
          continue;
        }
        if (slot == null || typeof slot !== "object" || Array.isArray(slot)) {
          issues.push(`intelligence.tiers.${level}: must be an object like { "model": "provider/model" }`);
          continue;
        }
        const s = slot as Record<string, unknown>;
        if (level === "scarab" && s.model !== undefined) {
          issues.push("intelligence.tiers.scarab.model: scarab is deterministic (L0) and takes no model — remove it");
        }
        if (s.model !== undefined && (typeof s.model !== "string" || !s.model.trim())) {
          issues.push(`intelligence.tiers.${level}.model: must be a non-empty model id string`);
        }
        if (s.allow_cloud !== undefined && typeof s.allow_cloud !== "boolean") {
          issues.push(`intelligence.tiers.${level}.allow_cloud: must be true or false`);
        }
        if (s.endpoint_class !== undefined && s.endpoint_class !== "local" && s.endpoint_class !== "external") {
          issues.push(`intelligence.tiers.${level}.endpoint_class: must be "local" or "external" (got ${JSON.stringify(s.endpoint_class)})`);
        }
        if (s.endpoint_class !== undefined && s.model === undefined) {
          issues.push(`intelligence.tiers.${level}.endpoint_class: an endpoint-class override needs a model in the same slot`);
        }
      }
    }
  }
  const budgets = block.budgets as Record<string, unknown> | undefined;
  if (budgets !== undefined) {
    if (typeof budgets !== "object" || budgets === null || Array.isArray(budgets)) {
      issues.push("intelligence.budgets: must be an object of caps (task_usd, session_usd, daily_usd, monthly_usd, *_tokens, max_escalations_per_task)");
    } else {
      for (const [k, v] of Object.entries(budgets)) {
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) issues.push(`intelligence.budgets.${k}: must be a non-negative number (got ${JSON.stringify(v)})`);
      }
    }
  }
  const cloud = block.cloud as Record<string, unknown> | undefined;
  if (cloud?.authorized !== undefined && typeof cloud.authorized !== "boolean") {
    issues.push("intelligence.cloud.authorized: must be true or false");
  }
  const routing = block.routing as Record<string, unknown> | undefined;
  if (routing?.enabled !== undefined && typeof routing.enabled !== "boolean") {
    issues.push("intelligence.routing.enabled: must be true or false");
  }
  if (routing?.min_pass_at1 !== undefined) {
    const n = Number(routing.min_pass_at1);
    if (!Number.isFinite(n) || n < 0 || n > 1) issues.push(`intelligence.routing.min_pass_at1: must be in [0, 1] (got ${JSON.stringify(routing.min_pass_at1)})`);
  }
  for (const key of ["max_repeated_failures", "max_no_progress_cycles", "max_reasoning_without_edits", "regression_growth_threshold", "escalation_cooldown_steps", "max_escalations", "max_completion_rejections"] as const) {
    const v = (routing as Record<string, unknown> | undefined)?.[key];
    if (v !== undefined) {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) issues.push(`intelligence.routing.${key}: must be a non-negative number (got ${JSON.stringify(v)})`);
    }
  }
  const cloudBlock = block.cloud as Record<string, unknown> | undefined;
  if (cloudBlock?.mentor_direct_implementation !== undefined && typeof cloudBlock.mentor_direct_implementation !== "boolean") {
    issues.push("intelligence.cloud.mentor_direct_implementation: must be true or false");
  }
  if (cloudBlock?.mentor_max_package_chars !== undefined) {
    const n = Number(cloudBlock.mentor_max_package_chars);
    if (!Number.isFinite(n) || n <= 0) issues.push(`intelligence.cloud.mentor_max_package_chars: must be a positive number (got ${JSON.stringify(cloudBlock.mentor_max_package_chars)})`);
  }
  if (cloudBlock?.confidential_paths !== undefined && (!Array.isArray(cloudBlock.confidential_paths) || cloudBlock.confidential_paths.some((p) => typeof p !== "string"))) {
    issues.push("intelligence.cloud.confidential_paths: must be an array of path strings");
  }
  const memory = block.memory as Record<string, unknown> | undefined;
  if (memory !== undefined) {
    if (typeof memory !== "object" || memory === null || Array.isArray(memory)) {
      issues.push("intelligence.memory: must be an object");
    } else {
      // Directive §8: automatic weight training is never permitted.
      // The flag exists so the refusal is explicit and testable.
      if (memory.automatic_weight_training === true) {
        issues.push("intelligence.memory.automatic_weight_training: must stay false — RA exports training data only on explicit request and never trains weights automatically");
      }
      if (memory.enabled !== undefined && typeof memory.enabled !== "boolean") issues.push("intelligence.memory.enabled: must be true or false");
      if (memory.training_export_enabled !== undefined && typeof memory.training_export_enabled !== "boolean") issues.push("intelligence.memory.training_export_enabled: must be true or false");
      if (memory.retrieval_threshold !== undefined) {
        const n = Number(memory.retrieval_threshold);
        if (!Number.isFinite(n) || n < 0 || n > 1) issues.push(`intelligence.memory.retrieval_threshold: must be in [0, 1] (got ${JSON.stringify(memory.retrieval_threshold)})`);
      }
      if (memory.temp_ttl_hours !== undefined) {
        const n = Number(memory.temp_ttl_hours);
        if (!Number.isFinite(n) || n <= 0) issues.push(`intelligence.memory.temp_ttl_hours: must be a positive number (got ${JSON.stringify(memory.temp_ttl_hours)})`);
      }
    }
  }
  const verification = block.verification as Record<string, unknown> | undefined;
  if (verification !== undefined) {
    if (typeof verification !== "object" || verification === null || Array.isArray(verification)) {
      issues.push("intelligence.verification: must be an object");
    } else {
      if (verification.command !== undefined && (typeof verification.command !== "string" || !verification.command.trim())) {
        issues.push("intelligence.verification.command: must be a non-empty shell command string");
      }
      if (verification.command_timeout_ms !== undefined) {
        const n = Number(verification.command_timeout_ms);
        if (!Number.isFinite(n) || n <= 0) issues.push(`intelligence.verification.command_timeout_ms: must be a positive number (got ${JSON.stringify(verification.command_timeout_ms)})`);
      }
      if (verification.independent_review !== undefined && typeof verification.independent_review !== "boolean") issues.push("intelligence.verification.independent_review: must be true or false");
      if (verification.tribunal !== undefined && typeof verification.tribunal !== "boolean") issues.push("intelligence.verification.tribunal: must be true or false");
      if (verification.allow_test_weakening !== undefined && typeof verification.allow_test_weakening !== "boolean") issues.push("intelligence.verification.allow_test_weakening: must be true or false");
      if (verification.model_review !== undefined && !["off", "anubis", "thoth"].includes(String(verification.model_review))) {
        issues.push(`intelligence.verification.model_review: must be off | anubis | thoth (got ${JSON.stringify(verification.model_review)})`);
      }
      if (verification.visual_command !== undefined && (typeof verification.visual_command !== "string" || !verification.visual_command.trim())) {
        issues.push("intelligence.verification.visual_command: must be a non-empty shell command string");
      }
      if (verification.visual_artifact !== undefined && (typeof verification.visual_artifact !== "string" || !verification.visual_artifact.trim())) {
        issues.push("intelligence.verification.visual_artifact: must be a non-empty path string");
      }
      if (verification.formal_commands !== undefined) {
        const fc = verification.formal_commands;
        if (!Array.isArray(fc) || fc.length > 8 || fc.some((c) => typeof c !== "string" || !c.trim() || c.length > 1000)) {
          issues.push("intelligence.verification.formal_commands: must be an array of up to 8 non-empty shell command strings (max 1000 chars each)");
        }
      }
    }
  }
  return issues;
}

/** Endpoint class for a configured model id, without any network probe. */
export function endpointClassForModel(model: string, config: RaConfig): EndpointClass {
  // W1-m delegate bound: null model/config threw raw TypeError.
  model = typeof model === "string" ? model : "";
  config = config ?? ({} as RaConfig);
  // Explicit tier override wins (same rule as the gateway): a
  // self-hosted model behind a remote gateway designated local-class
  // in intelligence.tiers.<level>.endpoint_class.
  const rawTiers = (config.intelligence as IntelligenceBlock | undefined)?.tiers;
  if (rawTiers) {
    for (const slot of Object.values(rawTiers)) {
      if (!slot?.model) continue;
      const ec = slot.endpoint_class;
      if (ec !== "local" && ec !== "external") continue;
      if (slot.model === model) return ec;
      const slotAlias = slot.model.slice(slot.model.lastIndexOf("/") + 1);
      const modelAlias = model.slice(model.lastIndexOf("/") + 1);
      if (slotAlias && slotAlias === modelAlias) return ec;
    }
  }
  const slash = model.indexOf("/");
  const provider = slash > 0 ? model.slice(0, slash) : "";
  if (provider === "ollama-cloud" || provider === "cloud" || provider === "claude") return "external";
  if (/^(ollama|ollama-lan|lmstudio|llamacpp)$/i.test(provider)) return "local";
  const def = provider ? (config.provider?.[provider] as { options?: { baseURL?: string } } | undefined) : undefined;
  if (def?.options?.baseURL) {
    // {env:VAR} baseURLs cannot be classified offline; a templated URL is
    // treated external (conservative: policy must authorize it).
    if (/\{env:/.test(def.options.baseURL)) return "external";
    // Mirror resolveProviderClient's kind derivation so a localhost/LAN
    // provider block (LM Studio, llama.cpp) classifies local here too.
    const kind = /localhost|127\.0\.0\.1|192\.168\./.test(def.options.baseURL) ? "local" : "cloud";
    return classifyEndpoint(def.options.baseURL, kind);
  }
  // Bare ids route to the LAN/local small path in pickClientForModel.
  return "local";
}

/** Resolve the intelligence configuration (throws ConfigError on bad values). */
export function resolveIntelligence(config: RaConfig): ResolvedIntelligence {
  config = config ?? ({} as RaConfig); // W1-m: null config = unconfigured defaults
  const issues = validateIntelligenceBlock(config.intelligence);
  if (issues.length) throw new ConfigError(issues.join("\n"));
  const block = (config.intelligence ?? {}) as IntelligenceBlock;
  const configured = config.intelligence != null;

  let mode: IntelligenceMode;
  let modeSource: string;
  if (block.mode !== undefined) {
    mode = block.mode as IntelligenceMode;
    modeSource = "intelligence.mode";
  } else if (config.airgap === true) {
    mode = "offline";
    modeSource = "airgap: true (resolves to offline)";
  } else {
    mode = "local-first";
    modeSource = "default (local-first)";
  }

  const primaryModel = config.model ?? "";
  const smallModel = config.small_model ?? config.model ?? "";
  const tierModel = (level: Level): { model?: string; source: string } => {
    const slot = block.tiers?.[level];
    if (slot?.model) return { model: slot.model, source: `intelligence.tiers.${level}.model` };
    switch (level) {
      case "anubis":
        return smallModel ? { model: smallModel, source: config.small_model ? "small_model" : "model (no small_model set)" } : { source: "unset" };
      case "horus":
        return primaryModel ? { model: primaryModel, source: "model" } : { source: "unset" };
      case "thoth":
        return primaryModel ? { model: primaryModel, source: "model (no strong slot set)" } : { source: "unset" };
      case "ra":
        return primaryModel ? { model: primaryModel, source: "model (no frontier slot set)" } : { source: "unset" };
      default:
        return { source: "deterministic (no model)" };
    }
  };
  const tiers = {} as Record<Level, TierSlot>;
  for (const level of LEVELS) {
    const t = tierModel(level);
    const ec = block.tiers?.[level]?.endpoint_class;
    tiers[level] = {
      ...(t.model ? { model: t.model } : {}),
      source: t.source,
      ...(level === "thoth" ? { allowCloud: block.tiers?.thoth?.allow_cloud ?? true } : {}),
      ...(ec === "local" || ec === "external" ? { endpointClass: ec } : {}),
    };
  }

  let cloudAuthorized: boolean;
  let cloudAuthorizedSource: string;
  if (block.cloud?.authorized !== undefined) {
    cloudAuthorized = block.cloud.authorized;
    cloudAuthorizedSource = "intelligence.cloud.authorized";
  } else if (primaryModel && endpointClassForModel(primaryModel, config) === "external") {
    cloudAuthorized = true;
    cloudAuthorizedSource = "configured primary model is cloud (explicit selection)";
  } else {
    cloudAuthorized = false;
    cloudAuthorizedSource = "default (no cloud authorization)";
  }

  const b = block.budgets ?? {};
  const budgets: BudgetCaps = {
    ...(b.task_usd !== undefined ? { taskUsd: nonNeg("intelligence.budgets.task_usd", b.task_usd) } : {}),
    ...(b.session_usd !== undefined ? { sessionUsd: nonNeg("intelligence.budgets.session_usd", b.session_usd) } : {}),
    ...(b.daily_usd !== undefined ? { dailyUsd: nonNeg("intelligence.budgets.daily_usd", b.daily_usd) } : {}),
    ...(b.monthly_usd !== undefined ? { monthlyUsd: nonNeg("intelligence.budgets.monthly_usd", b.monthly_usd) } : {}),
    ...(b.task_tokens !== undefined ? { taskTokens: nonNeg("intelligence.budgets.task_tokens", b.task_tokens) } : {}),
    ...(b.session_tokens !== undefined ? { sessionTokens: nonNeg("intelligence.budgets.session_tokens", b.session_tokens) } : {}),
    ...(b.daily_tokens !== undefined ? { dailyTokens: nonNeg("intelligence.budgets.daily_tokens", b.daily_tokens) } : {}),
    ...(b.monthly_tokens !== undefined ? { monthlyTokens: nonNeg("intelligence.budgets.monthly_tokens", b.monthly_tokens) } : {}),
    ...(b.max_escalations_per_task !== undefined ? { maxEscalationsPerTask: nonNeg("intelligence.budgets.max_escalations_per_task", b.max_escalations_per_task) } : {}),
  };

  const r = block.routing ?? {};
  const stallNum = (v: number | undefined, fallback: number) => (v !== undefined ? Math.floor(nonNeg("intelligence.routing", v)) : fallback);
  return {
    mode,
    modeSource,
    tiers,
    cloudAuthorized,
    cloudAuthorizedSource,
    budgets,
    routingEnabled: block.routing?.enabled ?? configured,
    minPassAt1: block.routing?.min_pass_at1 ?? 0,
    stall: {
      maxRepeatedFailures: stallNum(r.max_repeated_failures, 3),
      maxNoProgressCycles: stallNum(r.max_no_progress_cycles, 3),
      maxReasoningWithoutEdits: stallNum(r.max_reasoning_without_edits, 4),
      regressionGrowthThreshold: stallNum(r.regression_growth_threshold, 2),
      escalationCooldownSteps: stallNum(r.escalation_cooldown_steps, 2),
      maxEscalations: budgets.maxEscalationsPerTask ?? stallNum(r.max_escalations, 3),
      maxCompletionRejections: stallNum(r.max_completion_rejections, 3),
    },
    mentor: {
      directImplementation: block.cloud?.mentor_direct_implementation ?? false,
      maxPackageChars: block.cloud?.mentor_max_package_chars ?? 12000,
      confidentialPaths: block.cloud?.confidential_paths ?? [],
    },
    memory: {
      enabled: block.memory?.enabled ?? true,
      ...(block.memory?.path ? { path: block.memory.path } : {}),
      trainingExportEnabled: block.memory?.training_export_enabled ?? false,
      tempTtlHours: block.memory?.temp_ttl_hours ?? 24,
      retrievalThreshold: block.memory?.retrieval_threshold ?? 0.3,
    },
    verification: {
      ...(block.verification?.command ? { command: block.verification.command } : {}),
      commandTimeoutMs: block.verification?.command_timeout_ms ?? 120000,
      // M5: the tribunal gates completion whenever the intelligence
      // system is configured, unless explicitly switched off — the
      // builder never judges its own work (directive §9).
      independentReview: block.verification?.independent_review ?? block.verification?.tribunal ?? configured,
      allowTestWeakening: block.verification?.allow_test_weakening ?? false,
      modelReview: block.verification?.model_review ?? "off",
      ...(block.verification?.visual_command ? { visualCommand: block.verification.visual_command } : {}),
      ...(block.verification?.visual_artifact ? { visualArtifact: block.verification.visual_artifact } : {}),
      formalCommands: Array.isArray(block.verification?.formal_commands)
        ? block.verification.formal_commands.filter((c) => typeof c === "string" && c.trim()).slice(0, 8)
        : [],
    },
    ...(isEffortCeiling(block.effort_ceiling ?? block.effortCeiling)
      ? { effortCeiling: (block.effort_ceiling ?? block.effortCeiling) as EffortLevel }
      : {}),
    configured,
  };
}

/** The gateway policy for a resolved intelligence config. */
export function policyFromIntelligence(resolved: ResolvedIntelligence): ProviderPolicy {
  resolved = resolved?.tiers ? resolved : resolveIntelligence({} as RaConfig); // W1-m null guard (local-first, no cloud)
  // Per-model endpoint-class overrides from tier slots: keyed by full
  // model id AND served alias (clients assert with the wire id).
  const endpointClassOverrides: Record<string, EndpointClass> = {};
  for (const level of LEVELS) {
    const slot = resolved.tiers[level];
    if (!slot?.model || !slot.endpointClass) continue;
    endpointClassOverrides[slot.model] = slot.endpointClass;
    const alias = slot.model.slice(slot.model.lastIndexOf("/") + 1);
    if (alias) endpointClassOverrides[alias] = slot.endpointClass;
  }
  return {
    mode: resolved.mode,
    cloudAuthorized: resolved.cloudAuthorized,
    budgets: resolved.budgets,
    ...(Object.keys(endpointClassOverrides).length ? { endpointClassOverrides } : {}),
    source: `mode=${resolved.mode} (${resolved.modeSource}); cloudAuthorized=${resolved.cloudAuthorized} (${resolved.cloudAuthorizedSource})`,
  };
}

/**
 * Install the provider-gateway policy from config. Called at every
 * production entry point (agent runs, Legion, bench live, CLI run paths)
 * so the choke point is always armed with the operator's config.
 * Returns the resolved intelligence for routing/journal use.
 */
export function installIntelligencePolicy(config: RaConfig): ResolvedIntelligence {
  const resolved = resolveIntelligence(config);
  installProviderPolicy(policyFromIntelligence(resolved));
  return resolved;
}

/** Level a model occupies under the resolved tiers (explicit slot match,
 *  highest slot wins; derived slots never claim occupancy — lane
 *  heuristic otherwise). */
export function levelForModel(model: string, resolved: ResolvedIntelligence): Level {
  model = typeof model === "string" ? model : ""; // W1-m null guards
  for (const level of ["ra", "thoth", "horus", "anubis"] as Level[]) {
    const slot = resolved?.tiers?.[level];
    if (slot?.model === model && typeof slot.source === "string" && slot.source.startsWith("intelligence.tiers")) return level;
  }
  const lane = laneForModel(model);
  if (lane === "leverage") return "ra";
  if (lane === "local") return "horus";
  return "thoth";
}
