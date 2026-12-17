// provider-probe.ts — `ra provider probe` (P5.1-prep).
//
// The probe-and-fire seam for the feverdream token landing: resolve
// a configured provider block, GET {baseURL}/models with the key the
// config references ({env:VAR} templating — the token value never
// touches files, chat, or this module's outputs), map every served
// model id to a matrix profile (exact/alias/inferred via the P4.4
// wiring resolver), assign lanes (director policy), fold gateway
// rate-limit headers into the lane ledger, and write the mapping to
// benchmarks/feverdream-model-map.json. Until the token lands the
// probe fails cleanly by name (exit 4) — that failure is pinned by
// tests so token day is: enter token → probe → bench cells paced →
// tuned. Fire sequence: docs/PROVIDERS.md.

import { join } from "node:path";
import { writeJsonAtomic } from "../../anubis/src/cost.ts";
import { providerErrorFromStatus, RA_USER_AGENT, rateLimitHints } from "../../anubis/src/provider-error.ts";
import { classifyEndpointFailure, formatEndpointFailure, type EndpointFailureClass } from "../../anubis/src/endpoint-errors.ts";
import { resolveRunHarness, type HarnessResolutionSource } from "./harness/wiring.ts";
import { assumedModelFor, suspectIdentity, type IdentityConfig } from "./harness/identity.ts";
import { laneForModel, LANES, type Lane } from "./lanes.ts";
import { RA_ROOT } from "./paths.ts";
import type { LaneLedger } from "./usage-lanes.ts";

/** Probe failure with its contract exit code (3 config, 4 provider). */
export class ProbeError extends Error {
  readonly exitCode: 3 | 4;
  /** P10.6c endpoint failure class for surfacing (advisory). */
  readonly endpointClass?: EndpointFailureClass;
  constructor(message: string, exitCode: 3 | 4, endpointClass?: EndpointFailureClass) {
    super(message);
    this.name = "ProbeError";
    this.exitCode = exitCode;
    this.endpointClass = endpointClass;
  }
}

export interface ProbeModel {
  id: string;
  profileId: string;
  profileModel: string;
  /** P10.1: harness actually in force (generic absent valid evidence). */
  harnessId: string;
  source: HarnessResolutionSource;
  lane: Lane;
  tier: string;
  /** P6.4 identity: user-declared assumption and/or labelled suspicion. */
  identity?: {
    assumed?: string;
    suspected?: string;
  };
}

export interface ProbeResult {
  provider: string;
  /** Host only — never the key, never the full URL with credentials. */
  host: string;
  models: ProbeModel[];
  laneCounts: Record<Lane, number>;
  rateLimit: {
    retryAfterMs?: number;
    resetAt?: string;
    tokenCap?: number;
    requestCap?: number;
    remainingTokens?: number;
    remainingRequests?: number;
  };
  mapPath?: string;
}

interface ProviderBlock {
  options?: { baseURL?: string; apiKey?: string };
}

/** Expand {env:VAR} placeholders; returns the missing var name instead. */
function expandEnv(raw: string, env: Record<string, string | undefined>): { value: string } | { missing: string } {
  const missing = [...raw.matchAll(/\{env:([A-Z0-9_]+)\}/g)].find((m) => !env[m[1]!]);
  if (missing) return { missing: missing[1]! };
  return { value: raw.replace(/\{env:([A-Z0-9_]+)\}/g, (_, k) => env[k]!) };
}

function headerNum(headers: Headers, name: string): number | undefined {
  const raw = headers.get(name);
  if (raw == null || !raw.trim()) return undefined;
  const n = Number(raw);
  // Hostile headers (negative/huge/non-numeric) are dropped, never folded.
  return Number.isFinite(n) && n >= 0 && n <= 1e15 ? Math.floor(n) : undefined;
}

export interface ProbeOptions {
  fetchFn?: typeof fetch;
  /** Write benchmarks/feverdream-model-map.json (default true). */
  writeMap?: boolean;
  mapPath?: string;
  /** Fold gateway caps/reset into this ledger when provided. */
  ledger?: LaneLedger;
  now?: () => number;
}

async function probeProviderInner(
  name: string,
  config: { provider?: Record<string, unknown> },
  env: Record<string, string | undefined>,
  opts: ProbeOptions = {},
): Promise<ProbeResult> {
  const def = config.provider?.[name] as ProviderBlock | undefined;
  if (!def?.options?.baseURL) {
    throw new ProbeError(
      `provider '${name}' is not configured (no provider.${name}.options.baseURL in ra.json) — add the block first (docs/PROVIDERS.md)`,
      3,
      "not-configured",
    );
  }
  const base = expandEnv(def.options.baseURL, env);
  if ("missing" in base) {
    throw new ProbeError(`provider '${name}': baseURL references {env:${base.missing}} which is not set`, 4, "not-configured");
  }
  const keyRaw = def.options.apiKey ?? "";
  const key = expandEnv(keyRaw, env);
  if ("missing" in key) {
    throw new ProbeError(
      `provider '${name}': apiKey references {env:${key.missing}} which is not set — enter the gateway token via Secure Vault, then export ${key.missing} for RA`,
      4,
      "not-configured",
    );
  }
  const baseURL = base.value.replace(/\/$/, "");
  const host = (() => { try { return new URL(baseURL).host; } catch { return baseURL; } })();
  const fetchFn = opts.fetchFn ?? fetch;

  let res: Response;
  try {
    res = await fetchFn(`${baseURL}/models`, {
      // Browser-like UA: the feverdream gateway sits behind Cloudflare,
      // which 403/1010s bare library user-agents (captain-verified).
      headers: { "User-Agent": RA_USER_AGENT, ...(key.value ? { Authorization: `Bearer ${key.value}` } : {}) },
    });
  } catch (e) {
    // P10.6c: classified, host-free surfacing (no exposed hosts/keys).
    const failure = classifyEndpointFailure({
      errorName: e instanceof Error ? e.name : undefined,
      errorCode: String((e as { code?: unknown })?.code ?? (e as { cause?: { code?: unknown } })?.cause?.code ?? "") || undefined,
      message: e instanceof Error ? e.message : String(e),
      phase: "connect",
    });
    throw new ProbeError(
      `provider '${name}' probe failed: ${formatEndpointFailure(failure)}`,
      4,
      failure.class,
    );
  }
  if (!res.ok) {
    const body = (await res.text().catch(() => "")).slice(0, 200);
    const err = providerErrorFromStatus(`provider probe ${name}`, res.status, body, name, res.headers);
    throw new ProbeError(err.message, 4, err.endpointClass);
  }
  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    throw new ProbeError(`provider '${name}' returned non-JSON from /models`, 4, "malformed-json");
  }
  const data = (payload as { data?: Array<{ id?: unknown; owned_by?: unknown; context_length?: unknown; context_window?: unknown; max_context_length?: unknown }> })?.data;
  if (!Array.isArray(data)) {
    throw new ProbeError(`provider '${name}' /models response has no data[] model list`, 4, "malformed-json");
  }

  const hints = rateLimitHints(res.headers);
  const rateLimit: ProbeResult["rateLimit"] = {
    ...(hints.retryAfterMs != null ? { retryAfterMs: hints.retryAfterMs } : {}),
    ...(hints.resetAt ? { resetAt: hints.resetAt } : {}),
    ...(headerNum(res.headers, "x-ratelimit-limit-tokens") != null ? { tokenCap: headerNum(res.headers, "x-ratelimit-limit-tokens") } : {}),
    ...(headerNum(res.headers, "x-ratelimit-limit-requests") != null ? { requestCap: headerNum(res.headers, "x-ratelimit-limit-requests") } : {}),
    ...(headerNum(res.headers, "x-ratelimit-remaining-tokens") != null ? { remainingTokens: headerNum(res.headers, "x-ratelimit-remaining-tokens") } : {}),
    ...(headerNum(res.headers, "x-ratelimit-remaining-requests") != null ? { remainingRequests: headerNum(res.headers, "x-ratelimit-remaining-requests") } : {}),
  };

  const laneOrder: Record<Lane, number> = { leverage: 0, volume: 1, local: 2 };
  const identityCfg = (def as { identity?: IdentityConfig }).identity;
  const models: ProbeModel[] = data
    .filter((m) => String(m?.id ?? ""))
    .map((m) => {
      const id = String(m.id);
      const assumed = assumedModelFor(id, identityCfg);
      const resolved = resolveRunHarness(id, undefined, assumed ? { assumeModel: assumed } : undefined);
      const { source } = resolved;
      // P10.1: probe maps identity -> candidate profile; harnessId is
      // the harness actually in force (generic absent valid evidence).
      const profile = resolved.selection.candidate;
      const ownedBy = typeof m.owned_by === "string" ? m.owned_by : undefined;
      const ctxRaw = m.context_length ?? m.context_window ?? m.max_context_length;
      const suspicion = suspectIdentity(id, {
        ownedBy,
        contextWindow: typeof ctxRaw === "number" ? ctxRaw : undefined,
        providerName: name,
      });
      const identity = assumed || suspicion
        ? { ...(assumed ? { assumed } : {}), ...(suspicion ? { suspected: suspicion.label } : {}) }
        : undefined;
      return { id, profileId: profile.id, profileModel: profile.model, harnessId: resolved.profile.id, source, lane: laneForModel(assumed ?? id), tier: profile.tier, ...(identity ? { identity } : {}) };
    })
    // Lane map order: leverage first (Opus 5 at the top), then volume, then local.
    .sort((a, b) => laneOrder[a.lane] - laneOrder[b.lane] || a.id.localeCompare(b.id));

  const laneCounts: Record<Lane, number> = { leverage: 0, volume: 0, local: 0 };
  for (const m of models) laneCounts[m.lane]++;

  // Gateway-reported limits override provisional lane caps for the
  // gateway lanes (leverage + volume); local windows are RA's own.
  // Remaining/reset fold as a labelled provider-reported snapshot
  // beside the ledger (ROADMAP 517) — never into ledger arithmetic.
  if (opts.ledger && (rateLimit.tokenCap != null || rateLimit.requestCap != null || rateLimit.remainingTokens != null || rateLimit.remainingRequests != null || rateLimit.resetAt)) {
    for (const lane of ["leverage", "volume"] as Lane[]) {
      opts.ledger.recordGatewayCaps(lane, {
        tokenCap: rateLimit.tokenCap, requestCap: rateLimit.requestCap,
        remainingTokens: rateLimit.remainingTokens, remainingRequests: rateLimit.remainingRequests,
        resetAt: rateLimit.resetAt,
      }, opts.now?.() ?? Date.now());
    }
  }
  // A reset header on a healthy probe is window info, not exhaustion:
  // only a provider-reported zero remaining marks the lane spent.
  if (opts.ledger && (rateLimit.remainingTokens === 0 || rateLimit.remainingRequests === 0) && (rateLimit.resetAt || rateLimit.retryAfterMs != null)) {
    for (const lane of ["leverage", "volume"] as Lane[]) {
      opts.ledger.recordHint(lane, { retryAfterMs: rateLimit.retryAfterMs, resetAt: rateLimit.resetAt }, opts.now?.() ?? Date.now());
    }
  }

  let mapPath: string | undefined;
  if (opts.writeMap ?? true) {
    mapPath = opts.mapPath ?? join(RA_ROOT, "benchmarks", "feverdream-model-map.json");
    writeJsonAtomic(mapPath, {
      generatedAt: new Date(opts.now?.() ?? Date.now()).toISOString(),
      provider: name,
      host,
      note: "Served model → matrix profile mapping from `ra provider probe`. source: exact = registry id, alias = alias match, inferred = family+tier inference (provisional until a registry profile exists).",
      models,
      laneCounts,
      rateLimit,
    });
  }

  return { provider: name, host, models, laneCounts, rateLimit, ...(mapPath ? { mapPath } : {}) };
}


/**
 * Probe + persist health (P7 M5 §10): every probe outcome is recorded
 * with a timestamp to the provider-health store so `ra intelligence
 * providers` and the Board show registry health with staleness,
 * never probe-time folklore. Health recording never breaks a probe.
 */
export async function probeProvider(
  name: string,
  config: { provider?: Record<string, unknown> },
  env: Record<string, string | undefined>,
  opts: ProbeOptions = {},
): Promise<ProbeResult> {
  const t0 = Date.now();
  try {
    const result = await probeProviderInner(name, config, env, opts);
    try {
      const { recordProviderHealth } = await import("./provider-health.ts");
      recordProviderHealth({
        provider: name,
        at: new Date(opts.now?.() ?? Date.now()).toISOString(),
        ok: true,
        latencyMs: Date.now() - t0,
        source: "probe",
        detail: `${result.models.length} served models @ ${result.host}`,
      });
    } catch { /* health recording never breaks a probe */ }
    return result;
  } catch (e) {
    try {
      const { recordProviderHealth } = await import("./provider-health.ts");
      recordProviderHealth({
        provider: name,
        at: new Date(opts.now?.() ?? Date.now()).toISOString(),
        ok: false,
        latencyMs: Date.now() - t0,
        source: "probe",
        ...((e as { endpointClass?: string })?.endpointClass ? { errorKind: (e as { endpointClass?: string }).endpointClass } : {}),
        detail: e instanceof Error ? e.message.slice(0, 200) : String(e),
      });
    } catch { /* health recording never breaks a probe */ }
    throw e;
  }
}

/** Render the lane map for the terminal (leverage first). */
export function formatProbeResult(r: ProbeResult): string {
  const lines = [
    `provider ${r.provider} @ ${r.host} — ${r.models.length} served models (leverage ${r.laneCounts.leverage} · volume ${r.laneCounts.volume} · local ${r.laneCounts.local})`,
  ];
  for (const lane of LANES) {
    const inLane = r.models.filter((m) => m.lane === lane);
    if (!inLane.length) continue;
    lines.push(`  ${lane}:`);
    for (const m of inLane) {
      lines.push(`    ${m.id.padEnd(36)} → ${m.profileId} (${m.source}, ${m.tier})`);
      if (m.identity?.assumed) lines.push(`      identity: declared "${m.id}" assumed to be "${m.identity.assumed}" (user-declared)`);
      if (m.identity?.suspected) lines.push(`      identity warning: ${m.identity.suspected}`);
    }
  }
  const rl = r.rateLimit;
  if (rl.tokenCap != null || rl.requestCap != null || rl.remainingTokens != null || rl.remainingRequests != null || rl.resetAt) {
    lines.push(`  provider-reported limits: ${rl.tokenCap != null ? `${rl.tokenCap.toLocaleString()} tok cap` : ""}${rl.requestCap != null ? ` · ${rl.requestCap} req cap` : ""}${rl.remainingTokens != null ? ` · ${rl.remainingTokens.toLocaleString()} tok left` : ""}${rl.remainingRequests != null ? ` · ${rl.remainingRequests.toLocaleString()} req left` : ""}${rl.resetAt ? ` · resets ${rl.resetAt}` : ""} (caps folded into lane ledger; remaining kept provider-reported beside it)`);
  }
  if (r.mapPath) lines.push(`  map: ${r.mapPath}`);
  return lines.join("\n");
}
