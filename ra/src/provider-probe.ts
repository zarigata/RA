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
import { classifyEndpointFailure, formatEndpointFailure, parseProviderRateLimit, type EndpointFailureClass } from "../../anubis/src/endpoint-errors.ts";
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

/**
 * Probe deadline PROVISIONAL: a /models list answers in well under a
 * second when reachable; 10s bounds a wedged gateway. Injected
 * values clamp to the ceiling so the guard cannot be disabled.
 */
export const PROVIDER_PROBE_TIMEOUT_MS = 10_000;
export const PROVIDER_PROBE_TIMEOUT_CEILING_MS = 60_000;
/**
 * Streamed body cap PROVISIONAL: a model list is ids + metadata;
 * even thousands of models fit far under 1MiB.
 */
export const PROVIDER_PROBE_MAX_BYTES = 1_048_576;
/** Error-body prefix cap PROVISIONAL: reset hints live in the head. */
export const PROVIDER_PROBE_ERROR_MAX_BYTES = 16_384;
/** Model count / id sanity caps PROVISIONAL (metadata parity). */
export const PROVIDER_PROBE_MAX_MODELS = 4_096;
export const PROVIDER_PROBE_MAX_ID_CHARS = 256;
/**
 * Model-map write cap PROVISIONAL: input caps do not bound the map —
 * a config-side assumed identity (512 chars) is stamped into every
 * one of 4,096 entries (proven 19,869,000-byte map from a small
 * /models body, 2026-12-26). Pretty->compact->refuse by name, prior
 * map untouched; --no-write remains the escape hatch.
 */
export const PROVIDER_PROBE_MAP_MAX_BYTES = 4 * 1024 * 1024;

function resolveProbeTimeoutMs(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return PROVIDER_PROBE_TIMEOUT_MS;
  return Math.min(Math.floor(value), PROVIDER_PROBE_TIMEOUT_CEILING_MS);
}

function cancelProbeBody(res: Response | null | undefined): void {
  try { void res?.body?.cancel().catch(() => {}); } catch { /* already gone */ }
}

function decodeProbeChunks(chunks: Uint8Array[]): string {
  const total = chunks.reduce((n, c) => n + c.byteLength, 0);
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  return new TextDecoder().decode(buf);
}

/**
 * Stream a body under a byte cap, deadline racing every chunk.
 * prefix=true returns the capped head (error bodies); otherwise
 * oversize is reported, never buffered past the cap.
 */
async function readProbeBody(
  res: Response,
  cap: number,
  deadline: Promise<never>,
  prefix: boolean,
): Promise<{ text: string; oversize: boolean }> {
  if (!res.body) return { text: "", oversize: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const step = await Promise.race([reader.read(), deadline]);
      if (step.done) break;
      const chunk: unknown = step.value;
      if (!(chunk instanceof Uint8Array)) return { text: "", oversize: false };
      if (total + chunk.byteLength > cap) {
        if (prefix) chunks.push(chunk.subarray(0, cap - total));
        try { void reader.cancel().catch(() => {}); } catch { /* aborting */ }
        return { text: decodeProbeChunks(chunks), oversize: true };
      }
      total += chunk.byteLength;
      chunks.push(chunk);
    }
  } catch (e) {
    try { void reader.cancel().catch(() => {}); } catch { /* aborting */ }
    throw e;
  }
  return { text: decodeProbeChunks(chunks), oversize: false };
}

export interface ProbeOptions {
  fetchFn?: typeof fetch;
  /** Probe deadline override (clamped; see PROVIDER_PROBE_TIMEOUT_MS). */
  timeoutMs?: number;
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
  // W1-m residual: the probe awaited fetch with NO deadline and
  // buffered res.text()/res.json() unbounded — a wedged/hostile
  // gateway hung `ra provider probe` forever or streamed until
  // OOM. Named deadline races fetch AND body (even if the fetch
  // impl ignores abort), bodies stream under caps, unread tails
  // are cancelled, model ids are shape-validated.
  const timeoutMs = resolveProbeTimeoutMs(opts.timeoutMs);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      const e = new Error(`timed out after ${timeoutMs}ms`);
      e.name = "TimeoutError";
      reject(e);
    }, timeoutMs);
  });
  deadline.catch(() => {});
  const failTransport = (e: unknown): ProbeError => {
    const failure = classifyEndpointFailure({
      errorName: e instanceof Error ? e.name : undefined,
      errorCode: String((e as { code?: unknown })?.code ?? (e as { cause?: { code?: unknown } })?.cause?.code ?? "") || undefined,
      // Bare host/key in a transport detail must not echo either
      // (classifier scrubs URL forms; this covers the bare forms).
      message: (e instanceof Error ? e.message : String(e))
        .split(host).join("<host>")
        .split(key.value || "\0").join("<key>"),
      phase: "connect",
    });
    return new ProbeError(`provider '${name}' probe failed: ${formatEndpointFailure(failure)}`, 4, failure.class);
  };
  let res: Response;
  let payload: unknown;
  try {
    try {
      res = await Promise.race([
        fetchFn(`${baseURL}/models`, {
          // Browser-like UA: the feverdream gateway sits behind Cloudflare,
          // which 403/1010s bare library user-agents (captain-verified).
          headers: { "User-Agent": RA_USER_AGENT, ...(key.value ? { Authorization: `Bearer ${key.value}` } : {}) },
          signal: controller.signal,
        }),
        deadline,
      ]);
    } catch (e) {
      throw failTransport(e);
    }
    if (!res || typeof res.status !== "number") {
      cancelProbeBody(res);
      throw new ProbeError(`provider '${name}' returned no usable response from /models`, 4, "malformed-json");
    }
    if (!res.ok) {
      let body = "";
      try {
        body = (await readProbeBody(res, PROVIDER_PROBE_ERROR_MAX_BYTES, deadline, true)).text;
      } catch (e) {
        if (e instanceof Error && e.name === "TimeoutError") throw failTransport(e);
        body = "";
      }
      const err = providerErrorFromStatus(`provider probe ${name}`, res.status, body, name, res.headers);
      throw new ProbeError(err.message, 4, err.endpointClass);
    }
    let text: string;
    try {
      const read = await readProbeBody(res, PROVIDER_PROBE_MAX_BYTES, deadline, false);
      if (read.oversize) {
        throw new ProbeError(
          `provider '${name}' /models response exceeded the ${PROVIDER_PROBE_MAX_BYTES}-byte cap — refusing to buffer it`,
          4,
          "malformed-json",
        );
      }
      text = read.text;
    } catch (e) {
      if (e instanceof ProbeError) throw e;
      if (e instanceof Error && e.name === "TimeoutError") throw failTransport(e);
      throw new ProbeError(`provider '${name}' returned non-JSON from /models`, 4, "malformed-json");
    }
    try {
      payload = JSON.parse(text);
    } catch {
      throw new ProbeError(`provider '${name}' returned non-JSON from /models`, 4, "malformed-json");
    }
  } finally {
    clearTimeout(timer);
  }
  const data = (payload as { data?: Array<{ id?: unknown; owned_by?: unknown; context_length?: unknown; context_window?: unknown; max_context_length?: unknown }> })?.data;
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || !Array.isArray(data)) {
    throw new ProbeError(`provider '${name}' /models response has no data[] model list`, 4, "malformed-json");
  }

  const hints = rateLimitHints(res.headers);
  // One parser for caps/remaining/reset (chat responses share it);
  // probe additionally keeps retry-after pacing hints.
  const parsed = parseProviderRateLimit(res.headers);
  const rateLimit: ProbeResult["rateLimit"] = {
    ...(hints.retryAfterMs != null ? { retryAfterMs: hints.retryAfterMs } : {}),
    ...(hints.resetAt ? { resetAt: hints.resetAt } : {}),
    ...(parsed ?? {}),
  };

  const laneOrder: Record<Lane, number> = { leverage: 0, volume: 1, local: 2 };
  const identityCfg = (def as { identity?: IdentityConfig }).identity;
  const models: ProbeModel[] = data
    .filter((m) => m && typeof m === "object" && typeof m.id === "string" && m.id.length > 0 && m.id.length <= PROVIDER_PROBE_MAX_ID_CHARS)
    .slice(0, PROVIDER_PROBE_MAX_MODELS)
    .map((m) => {
      const id = m.id as string;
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
    try {
      writeJsonAtomic(mapPath, {
        generatedAt: new Date(opts.now?.() ?? Date.now()).toISOString(),
        provider: name,
        host,
        note: "Served model → matrix profile mapping from `ra provider probe`. source: exact = registry id, alias = alias match, inferred = family+tier inference (provisional until a registry profile exists).",
        models,
        laneCounts,
        rateLimit,
      }, PROVIDER_PROBE_MAP_MAX_BYTES);
    } catch (e) {
      throw new ProbeError(
        `provider '${name}' model map ${mapPath} not written: ${e instanceof Error ? e.message : String(e)} (fix: trim identity.assume, or re-run with --no-write)`,
        4,
      );
    }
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

/* W1-m render bounds: hostile objects echoed ids/prose/lists whole,
 * rows uncapped, all threw on null (docs/assets/w1m-ops-render-bounds.txt).
 * Identifier 512 / prose 2,048 / heavy rows 100 / list 100 mirror prior
 * W1-m slices; truncation/omission named, normal output byte-identical,
 * already-marked text un-re-truncated, hostile shapes render. */
export const PROBE_RENDER_ID_MAX_CHARS = 512;
export const PROBE_RENDER_PROSE_MAX_CHARS = 2_048;
export const PROBE_RENDER_ROWS_MAX = 100;
export const PROBE_RENDER_LIST_MAX = 100;
const PROBE_RENDER_TRUNCATED_RE = /… \[[^\]]* truncated in render: \d+ chars exceeds the \d+-char cap\]$/;
function boundProbeRender(text: unknown, label: string, cap: number): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  if (s.length <= cap || PROBE_RENDER_TRUNCATED_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${label} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
function probeRenderArr(v: unknown): any[] { return Array.isArray(v) ? v : []; }

/** Render the lane map for the terminal (leverage first). */
export function formatProbeResult(r: ProbeResult): string {
  const res: any = r ?? {};
  const id = (t: unknown, l: string) => boundProbeRender(t, l, PROBE_RENDER_ID_MAX_CHARS);
  const models = probeRenderArr(res.models);
  const counts: any = res.laneCounts ?? {};
  const lines = [
    `provider ${id(res.provider, "provider")} @ ${id(res.host, "host")} — ${models.length} served models (leverage ${id(counts.leverage, "leverage count")} · volume ${id(counts.volume, "volume count")} · local ${id(counts.local, "local count")})`,
  ];
  let shown = 0;
  for (const lane of LANES) {
    const inLane = models.filter((m: any) => m?.lane === lane);
    if (!inLane.length || shown >= PROBE_RENDER_ROWS_MAX) continue;
    lines.push(`  ${lane}:`);
    for (const m of inLane.slice(0, PROBE_RENDER_ROWS_MAX - shown)) {
      shown++;
      lines.push(`    ${id(m.id, "model id").padEnd(36)} → ${id(m.profileId, "profile id")} (${id(m.source, "source")}, ${id(m.tier, "tier")})`);
      if (m.identity?.assumed) lines.push(`      identity: declared "${id(m.id, "model id")}" assumed to be "${id(m.identity.assumed, "assumed identity")}" (user-declared)`);
      if (m.identity?.suspected) lines.push(`      identity warning: ${boundProbeRender(m.identity.suspected, "identity warning", PROBE_RENDER_PROSE_MAX_CHARS)}`);
    }
  }
  const laneModels = models.filter((m: any) => (LANES as readonly string[]).includes(m?.lane)).length;
  if (laneModels > shown) lines.push(`  ${laneModels - shown} more model(s) omitted in render (${PROBE_RENDER_ROWS_MAX}-row cap)`);
  const rl: any = res.rateLimit ?? {};
  const num = (v: unknown) => (typeof v === "number" ? v.toLocaleString() : id(v, "rate limit"));
  if (rl.tokenCap != null || rl.requestCap != null || rl.remainingTokens != null || rl.remainingRequests != null || rl.resetAt) {
    lines.push(`  provider-reported limits: ${rl.tokenCap != null ? `${num(rl.tokenCap)} tok cap` : ""}${rl.requestCap != null ? ` · ${id(rl.requestCap, "request cap")} req cap` : ""}${rl.remainingTokens != null ? ` · ${num(rl.remainingTokens)} tok left` : ""}${rl.remainingRequests != null ? ` · ${num(rl.remainingRequests)} req left` : ""}${rl.resetAt ? ` · resets ${id(rl.resetAt, "reset time")}` : ""} (caps folded into lane ledger; remaining kept provider-reported beside it)`);
  }
  if (res.mapPath) lines.push(`  map: ${id(res.mapPath, "map path")}`);
  return lines.join("\n");
}
