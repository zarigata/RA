// src/capability.ts — the Provider Mosaic router (ra.77).
// Enumerates every model RA can reach right now (lanes + provider blocks +
// LM Studio/Ollama discovery surface), filters by API-key presence and quota
// health, then ranks by benchmark-driven capability scores with a local
// bonus. Returns the primary pick plus a failover chain for the agent loop.

import type { RaConfig } from "./config.ts";
import { rankForJob, type Job, type RankedModel } from "./profiles.ts";
import { isExhausted, exhaustedUntil } from "./quota.ts";
import { contextPolicy, formatContext, minContextForJob, modelMaxContext, usableContext } from "./context-limits.ts";
import { hasAnthropicKey, DEFAULT_ANTHROPIC_MODELS } from "./anthropic.ts";
import { safeEntries, safeGet } from "./truncate.ts";

/** W1-m core bounds (PROVISIONAL): hostile config/env shapes —
 *  throwing getters crashed candidate/routing cores raw, a
 *  100k-model provider block built a 100k candidate pool +
 *  50k skipped list (proven live 2026-12-23). Unreadable fields
 *  read as absent, pool/id sizes saturate far above any real
 *  config (lanes enter first, never crowded out), normal
 *  routing byte-identical. */
export const CANDIDATE_POOL_MAX = 4096;
export const MODEL_ID_MAX_CHARS = 1024;
const saneNow = (now: unknown): number =>
  typeof now === "number" && Number.isFinite(now) && now > 0 ? now : Date.now();

export interface CapabilityRouterConfig {
  enabled?: boolean;
  /** Score bonus for local models — the "local assistant, cloud specialist" dial. */
  local_bonus?: number;
  /** Failover chain length after the primary. */
  max_candidates?: number;
  /**
   * Routing-pool allowlist. Missing or ["*"] → every configured provider
   * model (the full-auto mosaic: log providers, RA picks). Explicit ids or
   * `provider/*` prefixes constrain the pool; the two lanes are always in.
   */
  models?: string[];
}

export interface Candidate {
  model: string;
  provider: string;
  kind: "local" | "cloud";
  hasKey: boolean;
}

export interface Skipped {
  model: string;
  reason: string;
}

export interface JobRouting {
  primary: RankedModel;
  chain: string[];
  skipped: Skipped[];
  job: Job;
}

const envKey = (apiKeyTpl: unknown, env: Record<string, string | undefined>): boolean => {
  if (typeof apiKeyTpl !== "string") return true; // no key needed (local)
  const m = apiKeyTpl.match(/^\{env:([A-Z0-9_]+)\}$/);
  if (!m) return true; // static key in config
  return Boolean(safeGet(env, m[1]));
};

const isLocalUrl = (baseURL: unknown): boolean =>
  typeof baseURL === "string" &&
  (/localhost|127\.0\.0\.1|192\.168\./.test(baseURL.replace(/\{env:[A-Z0-9_]+\}/g, "")) || baseURL === "");

/**
 * Every model RA could route to right now: the configured lanes plus every
 * provider block's model list (provider-prefixed ids). Pure given (config, env).
 */
export function candidateModels(config: RaConfig, env: Record<string, string | undefined> = process.env): Candidate[] {
  if (!config || typeof config !== "object") config = {} as RaConfig;
  if (!env || typeof env !== "object") env = {};
  const out = new Map<string, Candidate>();
  const add = (model: string, provider: string, kind: "local" | "cloud", hasKey: boolean) => {
    if (model && model.length <= MODEL_ID_MAX_CHARS && provider.length <= MODEL_ID_MAX_CHARS
      && out.size < CANDIDATE_POOL_MAX && !out.has(model)) {
      out.set(model, { model, provider, kind, hasKey });
    }
  };
  // Lane kind: when a lane id is backed by a provider block (e.g. a custom
  // cloud gateway like codder/*), the block's baseURL decides local vs cloud —
  // a paid cloud lane must not inherit the local bonus or the local context cap.
  const laneKind = (id: string, fallback: "local" | "cloud"): "local" | "cloud" => {
    if (/^(ollama-cloud|cloud)\//i.test(id)) return "cloud";
    const def = safeGet(safeGet(config, "provider"), id.split("/")[0]);
    const baseURL = safeGet(safeGet(def, "options"), "baseURL");
    return baseURL ? (isLocalUrl(baseURL) ? "local" : "cloud") : fallback;
  };
  const smallModel = safeGet(config, "small_model");
  const bigModel = safeGet(config, "model");
  if (typeof smallModel === "string" && smallModel) add(smallModel, smallModel.split("/")[0], laneKind(smallModel, "local"), true);
  if (typeof bigModel === "string" && bigModel) add(bigModel, bigModel.split("/")[0], laneKind(bigModel, "local"), true);
  const providerRaw = safeGet(config, "provider");
  const providerBlocks = providerRaw && typeof providerRaw === "object" && !Array.isArray(providerRaw) ? providerRaw : {};
  for (const [name, rawDef] of safeEntries(providerBlocks).slice(0, CANDIDATE_POOL_MAX)) {
    if (out.size >= CANDIDATE_POOL_MAX) break;
    const def = rawDef && typeof rawDef === "object" ? rawDef : {};
    const options = safeGet(def, "options");
    const kind: "local" | "cloud" = isLocalUrl(safeGet(options, "baseURL")) ? "local" : "cloud";
    const hasKey = envKey(safeGet(options, "apiKey"), env);
    const models = safeGet(def, "models");
    for (const [modelId] of safeEntries(models).slice(0, CANDIDATE_POOL_MAX)) {
      if (out.size >= CANDIDATE_POOL_MAX) break;
      add(`${name}/${modelId}`, name, kind, hasKey);
    }
  }
  // Native Claude (provider/claude): registered by key alone — ANTHROPIC_API_KEY
  // (or an explicit provider.claude block) makes the default models routable.
  // Explicit provider.claude models replace the defaults.
  {
    const claudeBlock = safeGet(providerBlocks, "claude");
    const anthropicBlock = safeGet(providerBlocks, "anthropic");
    const explicitRaw = safeGet(claudeBlock, "models") ?? safeGet(anthropicBlock, "models");
    const explicit = explicitRaw && typeof explicitRaw === "object" ? explicitRaw : undefined;
    const keyTpl = safeGet(safeGet(claudeBlock, "options"), "apiKey") ?? safeGet(safeGet(anthropicBlock, "options"), "apiKey");
    const anthropicKey = safeGet(env, "ANTHROPIC_API_KEY");
    const usable = keyTpl ? envKey(keyTpl, env)
      : hasAnthropicKey({ ANTHROPIC_API_KEY: typeof anthropicKey === "string" ? anthropicKey : undefined });
    if (usable) {
      for (const modelId of explicit ? safeEntries(explicit).slice(0, CANDIDATE_POOL_MAX).map(([k]) => k) : DEFAULT_ANTHROPIC_MODELS) {
        add(`claude/${modelId}`, "claude", "cloud", true);
      }
    }
  }
  return [...out.values()];
}

/**
 * Pick the best model for a job and the failover order behind it.
 * Skips cloud providers without keys and quota-exhausted providers.
 */
export function pickForJob(
  job: Job,
  config: RaConfig,
  env: Record<string, string | undefined> = process.env,
  now = Date.now(),
): JobRouting | null {
  // W1-m delegate bounds (PROVISIONAL): hostile config/router/job
  // threw raw TypeErrors or produced NaN scores / unbounded chains;
  // normalize at the boundary, normal routing byte-identical.
  const safeConfig = config && typeof config === "object" ? config : ({} as RaConfig);
  const safeEnv = env && typeof env === "object" ? env : {};
  const safeJob: Job = (["code", "research", "reasoning", "review", "chat", "docs"] as string[]).includes(job) ? job : "chat";
  const routerRaw = safeGet(safeConfig, "capability_router");
  const router = routerRaw && typeof routerRaw === "object" && !Array.isArray(routerRaw) ? routerRaw : undefined;
  const bonusRaw = safeGet(router, "local_bonus");
  const localBonus = typeof bonusRaw === "number" && Number.isFinite(bonusRaw)
    ? Math.min(1000, Math.max(-1000, bonusRaw)) : 2;
  const maxRaw = safeGet(router, "max_candidates");
  const maxCandidates = typeof maxRaw === "number" && Number.isFinite(maxRaw)
    ? Math.min(1000, Math.max(0, Math.floor(maxRaw))) : 3;
  const allowRaw = safeGet(router, "models");
  const allow = Array.isArray(allowRaw)
    ? allowRaw.slice(0, CANDIDATE_POOL_MAX).filter((m): m is string => typeof m === "string" && m.length <= MODEL_ID_MAX_CHARS) : undefined;
  const lanes = [safeGet(safeConfig, "small_model"), safeGet(safeConfig, "model")]
    .filter((m): m is string => typeof m === "string" && !!m);
  const safeNowMs = saneNow(now);
  const inPool = (model: string) =>
    !allow || allow.includes("*") || lanes.includes(model) ||
    allow.some((a) => a.endsWith("/*") && model.startsWith(a.slice(0, -1)));
  const skipped: Skipped[] = [];
  const eligible: Array<{ model: string; local: boolean }> = [];
  const byModel = new Map<string, Candidate>();
  // Context floor (ra.78): a model whose USABLE window (nominal max clamped
  // by the host's num_ctx cap) can't hold the job's prompts is not a
  // candidate — a "262k" id on a 32k-capped box is a 32k model.
  const policy = contextPolicy(safeConfig);
  const floor = minContextForJob(safeJob, policy);
  for (const c of candidateModels(safeConfig, safeEnv)) {
    byModel.set(c.model, c);
    if (!inPool(c.model)) continue;
    if (c.kind === "cloud" && !c.hasKey) { skipped.push({ model: c.model, reason: "no api key" }); continue; }
    const until = exhaustedUntil(c.provider, safeNowMs);
    if (until !== null) { skipped.push({ model: c.model, reason: `quota — ${Math.ceil((until - safeNowMs) / 60_000)}m left` }); continue; }
    const usable = usableContext(modelMaxContext(c.model, safeConfig), c.model, c.kind, policy);
    if (usable.windowTokens < floor) { skipped.push({ model: c.model, reason: `context ${usable.windowTokens} < ${floor} (${safeJob})` }); continue; }
    eligible.push({ model: c.model, local: c.kind === "local" });
  }
  if (!eligible.length) return null;
  const ranked = rankForJob(eligible, safeJob, localBonus);
  return { primary: ranked[0], chain: ranked.slice(1, 1 + maxCandidates).map((r) => r.model), skipped, job: safeJob };
}

/** Provider-side skip check used when a chain candidate fails at chat time. */
export function providerExhausted(provider: string, now = Date.now()): boolean {
  return typeof provider === "string" && !!provider ? isExhausted(provider, saneNow(now)) : false;
}

// ---- live LM Studio discovery (cached; feeds the candidate pool) ----

let lmCache: { at: number; models: string[]; baseURL: string } | null = null;
const LM_TTL_MS = 60_000;

/** Pick for a job with live LM Studio models merged into the pool. */
export async function pickForJobLive(
  job: Job,
  config: RaConfig,
  env: Record<string, string | undefined> = process.env,
): Promise<JobRouting | null> {
  if (lmCache && Date.now() - lmCache.at < LM_TTL_MS) return pickForJob(job, withLmStudio(config, lmCache), env);
  try {
    const { discoverLocalOpenAI } = await import("./ollama.ts");
    const local = await discoverLocalOpenAI(env);
    lmCache = local
      ? { at: Date.now(), models: (Array.isArray(local.availableModels) ? local.availableModels : [])
          .filter((m): m is string => typeof m === "string" && !!m && m.length <= MODEL_ID_MAX_CHARS).slice(0, 8),
          baseURL: typeof local.baseURL === "string" ? local.baseURL : "" }
      : { at: Date.now(), models: [], baseURL: "" };
  } catch {
    lmCache = { at: Date.now(), models: [], baseURL: "" };
  }
  return pickForJob(job, withLmStudio(config, lmCache), env);
}

function withLmStudio(config: RaConfig, lm: { models: string[]; baseURL: string } | null): RaConfig {
  if (!lm || !lm.models.length) return config;
  const safeConfig = config && typeof config === "object" ? config : ({} as RaConfig);
  const providerRaw = safeGet(safeConfig, "provider");
  return {
    ...safeConfig,
    provider: {
      ...(providerRaw && typeof providerRaw === "object" && !Array.isArray(providerRaw) ? providerRaw : {}),
      lmstudio: {
        options: { baseURL: lm.baseURL || "http://localhost:1234/v1" },
        models: Object.fromEntries(lm.models.map((m) => [m, {}])),
      },
    },
  } as RaConfig;
}

import { formatProfile } from "./profiles.ts";
import { quotaHealth } from "./quota.ts";
import { capRenderField, renderNum, renderOmitted, RENDER_ITEMS_MAX } from "./truncate.ts";

/** Human-readable mosaic state for /providers and `ra providers`. */
export function formatProviders(config: RaConfig, env: Record<string, string | undefined> = process.env): string {
  const safeConfig = config && typeof config === "object" ? config : ({} as RaConfig);
  const safeEnv = env && typeof env === "object" ? env : {};
  const router = safeGet(safeConfig, "capability_router");
  const on = safeGet(router, "enabled") !== false;
  const bonusRaw = safeGet(router, "local_bonus");
  const bonus = typeof bonusRaw === "number" && Number.isFinite(bonusRaw) ? bonusRaw : 2;
  const lines = [
    `RA providers — capability router ${on ? `on (local_bonus ${bonus})` : "off"}`,
  ];
  const candidates = candidateModels(safeConfig, safeEnv);
  const policy = contextPolicy(safeConfig);
  if (!candidates.length) {
    lines.push("  (no models configured — set model/small_model or provider blocks in ra.json)");
  }
  const healthAll = quotaHealth();
  for (const c of candidates.slice(0, RENDER_ITEMS_MAX)) {
    const skipped = c.kind === "cloud" && !c.hasKey ? " · no api key (skipped)" : "";
    const quota = healthAll.find((h) => h.provider === c.provider);
    const ctx = formatContext(usableContext(modelMaxContext(c.model, safeConfig), c.model, c.kind, policy));
    lines.push(`  ${capRenderField(c.model)} [${capRenderField(c.kind, 128)}${c.provider ? ` · ${capRenderField(c.provider)}` : ""}] · ${ctx}${quota ? ` · QUOTA ${quota.minutesLeft}m left` : ""}${skipped}`);
    lines.push(`      ${formatProfile(c.model)}`);
  }
  const omittedCandidates = renderOmitted(candidates.length, RENDER_ITEMS_MAX, "candidates");
  if (omittedCandidates) lines.push(`  ${omittedCandidates}`);
  const health = healthAll;
  if (health.length) {
    lines.push("", "quota health:");
    for (const h of health.slice(0, RENDER_ITEMS_MAX)) lines.push(`  ${capRenderField(h.provider)} exhausted — ${h.minutesLeft}m left (${renderNum(h.hits)}× ${capRenderField(h.reason, 70)})`);
    const omittedHealth = renderOmitted(health.length, RENDER_ITEMS_MAX, "providers");
    if (omittedHealth) lines.push(`  ${omittedHealth}`);
  }
  lines.push("", "failover: quota errors mark the provider exhausted (15m cooldown) and reroute to the next-best model for the job.");
  return lines.join("\n");
}
