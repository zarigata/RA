// src/routing.ts — hybrid local↔cloud routing (ra.76).
// Four modes, resolved from config or RA_ROUTING:
//   local-first    tier decides (default; unchanged RA behavior)
//   quality-first  everything but meta-tier chat goes to the BIG cloud model
//   economy        everything stays on the small/local lane (hard local-only)
//   balanced       tier decides + cross-kind escalation is allowed
//                  (local primary may escalate to cloud, and vice versa on
//                  budget breach) — the speed/quality combo mode
// The budget guard downshifts cloud work to the local lane once the session
// crosses budget.session_usd, and the escalation chain implements the
// cross-kind steps OUTSIDE fallbackChain (which stays same-kind by contract).

import { buildReport, loadUsage } from "./cost.ts";
import type { RaConfig } from "./config.ts";

export type RoutingMode = "local-first" | "quality-first" | "balanced" | "economy";
export const ROUTING_MODES: RoutingMode[] = Object.freeze([
  "local-first", "quality-first", "balanced", "economy",
]) as RoutingMode[];

/** W1-m entry bounds (PROVISIONAL, 2026-12-26): model ids, provider
 * blocks, config and env reach here from parsed config / caller
 * records, and hostile shapes raw-threw — Symbol model, throwing
 * config/env/provider getters, non-string baseURL/RA_ROUTING — while
 * junk small_model values (42) were returned as the model and a
 * string budget cap was silently coerced. Deny/default: unreadable
 * input reads as absent (local-first, no cap, not cloud), only
 * non-empty string model names count, numbers are never coerced,
 * scans capped. Sane input behaviour byte-identical. */
export const ROUTING_MODEL_SCAN_MAX_CHARS = 512;
export const ROUTING_BASE_URL_SCAN_MAX_CHARS = 8_192;
const safeGet = (obj: unknown, key: string): unknown => {
  try { return obj && typeof obj === "object" ? (obj as Record<string, unknown>)[key] : undefined; }
  catch { return undefined; }
};
const nonEmptyString = (v: unknown): string | undefined =>
  typeof v === "string" && v ? v : undefined;

/** Pure: is this model id cloud-KIND for routing decisions (escalation,
 * budget downshift)? True for the ollama-cloud/cloud lane prefixes AND for
 * provider-block-backed ids whose provider is not a local host — a custom
 * cloud gateway lane (codder/*, zai/* on a remote baseURL) must be treated
 * as cloud or balanced-mode escalation and the budget guard ignore it.
 * Providers dict is optional for the legacy prefix-only call sites. */
export function isCloudModelId(
  model: string,
  providers?: Record<string, { options?: { baseURL?: string } }>,
): boolean {
  if (typeof model !== "string" || !model) return false;
  const scan = model.length > ROUTING_MODEL_SCAN_MAX_CHARS
    ? model.slice(0, ROUTING_MODEL_SCAN_MAX_CHARS) : model;
  if (/^(ollama-cloud|cloud)\//i.test(scan)) return true;
  if (!providers || typeof providers !== "object") return false;
  const slash = scan.indexOf("/");
  if (slash <= 0) return false;
  // Own keys only: "__proto__"/"constructor" segments must not read
  // inherited shapes as a provider block.
  let own = false;
  try { own = Object.prototype.hasOwnProperty.call(providers, scan.slice(0, slash)); } catch { return false; }
  if (!own) return false;
  const def = safeGet(providers, scan.slice(0, slash));
  const baseURL = safeGet(safeGet(def, "options"), "baseURL");
  if (typeof baseURL !== "string" || !baseURL) return false;
  const urlScan = baseURL.length > ROUTING_BASE_URL_SCAN_MAX_CHARS
    ? baseURL.slice(0, ROUTING_BASE_URL_SCAN_MAX_CHARS) : baseURL;
  return !/localhost|127\.0\.0\.1|192\.168\./.test(urlScan.replace(/\{env:[A-Z0-9_]+\}/g, ""));
}

export function resolveRoutingMode(config: Pick<RaConfig, "routing">, env: Record<string, string | undefined> = process.env): RoutingMode {
  const fromEnv = safeGet(env, "RA_ROUTING");
  const fromConfig = safeGet(safeGet(config, "routing"), "mode");
  // A string env value wins even when empty/bogus (prior behaviour);
  // a non-string/unreadable one reads as absent and config decides.
  const raw = typeof fromEnv === "string" ? fromEnv
    : typeof fromConfig === "string" ? fromConfig : "local-first";
  const mode = raw.length > 32 ? "" : raw.toLowerCase();
  return (ROUTING_MODES as string[]).includes(mode) ? (mode as RoutingMode) : "local-first";
}

/**
 * Pure: adjust a tier-resolved model per routing mode. Called in
 * executeTaskAgent AFTER the tier assignment (and before frontmatter overrides,
 * which always win — an agent that pins its model keeps it).
 */
export function applyRoutingMode(
  configured: string,
  tier: string,
  config: Pick<RaConfig, "routing" | "model" | "small_model">,
): string {
  const fallback = typeof configured === "string" ? configured : "";
  const mode = resolveRoutingMode(config);
  if (mode === "quality-first") {
    if (tier === "meta") return nonEmptyString(safeGet(config, "small_model")) ?? fallback;
    return nonEmptyString(safeGet(config, "model")) ?? fallback;
  }
  if (mode === "economy") {
    return nonEmptyString(safeGet(config, "small_model")) ?? fallback;
  }
  return fallback; // local-first and balanced trust the tier decision
}

// ---- budget guard ----

/** Session spend in USD across all models (from ~/.ra/usage.json). */
export function sessionSpentUsd(): number {
  try {
    const spent = Number(buildReport(loadUsage()).reduce((s, r) => s + r.cost, 0).toFixed(4));
    return Number.isFinite(spent) && spent > 0 ? spent : 0;
  } catch {
    return 0;
  }
}

/** Pure: is this spend over the configured cap (0/undefined = no cap)? */
export function isOverBudget(spentUsd: number, config: Pick<RaConfig, "budget">): boolean {
  const cap = safeGet(safeGet(config, "budget"), "session_usd");
  if (typeof cap !== "number" || !Number.isFinite(cap) || cap <= 0) return false;
  if (spentUsd === Number.POSITIVE_INFINITY) return true; // safe direction: downshift
  return typeof spentUsd === "number" && Number.isFinite(spentUsd) && spentUsd >= cap;
}

/** True once the session crosses budget.session_usd (0/undefined = no cap). */
export function budgetBreached(config: Pick<RaConfig, "budget">): boolean {
  return isOverBudget(sessionSpentUsd(), config);
}

/** Pure: the local-lane replacement for a cloud model on budget breach. */
export function downshiftForBudget(
  model: string,
  config: Pick<RaConfig, "budget" | "small_model" | "provider">,
  spentUsd = sessionSpentUsd(),
  providers?: Record<string, { options?: { baseURL?: string } }>,
): string | null {
  const providerBlock = providers ?? safeGet(config, "provider");
  if (!isOverBudget(spentUsd, config)
    || !isCloudModelId(model, providerBlock as Record<string, { options?: { baseURL?: string } }> | undefined)) return null;
  return nonEmptyString(safeGet(config, "small_model")) ?? null;
}

/**
 * Pure: cross-kind escalation candidates appended AFTER the user's same-kind
 * fallback chain. Only balanced mode (local→cloud) and budget breach
 * (cloud→local) produce candidates; every other mode returns [].
 */
export function escalationChain(
  primary: string,
  config: Pick<RaConfig, "routing" | "model" | "small_model" | "budget" | "provider">,
  spentUsd = sessionSpentUsd(),
): string[] {
  const mode = resolveRoutingMode(config);
  const providers = safeGet(config, "provider") as Record<string, { options?: { baseURL?: string } }> | undefined;
  const out: string[] = [];
  if (isCloudModelId(primary, providers)) {
    const down = downshiftForBudget(primary, config, spentUsd, providers);
    if (down) out.push(down);
    return out;
  }
  const big = nonEmptyString(safeGet(config, "model"));
  if (mode === "balanced" && big && isCloudModelId(big, providers)) {
    out.push(big);
  }
  return out;
}
