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
}

/** ra.json `intelligence` block shape (snake_case, like the rest of ra.json). */
export interface IntelligenceBlock {
  mode?: string;
  tiers?: Partial<Record<Level, { model?: string; allow_cloud?: boolean }>>;
  routing?: {
    /** Evidence-ranked level/model selection (default true when block present). */
    enabled?: boolean;
    /** Minimum registry pass@1 for a candidate to outrank a local default. */
    min_pass_at1?: number;
  };
  cloud?: {
    /** Explicit cloud authorization for LOCAL-FIRST mode. */
    authorized?: boolean;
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
  /** M4 seam: memory classes land with the experience store. */
  memory?: { enabled?: boolean };
  /** M5 seam: tribunal verification lands with the quality tribunal. */
  verification?: { tribunal?: boolean };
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
  return issues;
}

/** Endpoint class for a configured model id, without any network probe. */
export function endpointClassForModel(model: string, config: RaConfig): EndpointClass {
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
        return primaryModel ? { model: primaryModel, source: "model (no thoth slot set)" } : { source: "unset" };
      case "ra":
        return primaryModel ? { model: primaryModel, source: "model (no ra slot set)" } : { source: "unset" };
      default:
        return { source: "deterministic (no model)" };
    }
  };
  const tiers = {} as Record<Level, TierSlot>;
  for (const level of LEVELS) {
    const t = tierModel(level);
    tiers[level] = {
      ...(t.model ? { model: t.model } : {}),
      source: t.source,
      ...(level === "thoth" ? { allowCloud: block.tiers?.thoth?.allow_cloud ?? true } : {}),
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

  return {
    mode,
    modeSource,
    tiers,
    cloudAuthorized,
    cloudAuthorizedSource,
    budgets,
    routingEnabled: block.routing?.enabled ?? configured,
    minPassAt1: block.routing?.min_pass_at1 ?? 0,
    configured,
  };
}

/** The gateway policy for a resolved intelligence config. */
export function policyFromIntelligence(resolved: ResolvedIntelligence): ProviderPolicy {
  return {
    mode: resolved.mode,
    cloudAuthorized: resolved.cloudAuthorized,
    budgets: resolved.budgets,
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
  for (const level of ["ra", "thoth", "horus", "anubis"] as Level[]) {
    const slot = resolved.tiers[level];
    if (slot.model === model && slot.source.startsWith("intelligence.tiers")) return level;
  }
  const lane = laneForModel(model);
  if (lane === "leverage") return "ra";
  if (lane === "local") return "horus";
  return "thoth";
}
