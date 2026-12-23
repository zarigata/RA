// src/context-limits.ts — context-window registry (ra.78).
// RA assumes every model is context-starved until proven otherwise: nominal
// "200k context" numbers are never trusted on their own. A model's max window
// resolves as config override > live probe > static table > conservative
// default, and the honest usable window further clamps that max by the serving
// host's num_ctx ceiling (`context.server_cap` — guards LAN VRAM). The agent
// loop plans against the usable window, never the marketing number.

import type { RaConfig } from "./config.ts";
import type { OllamaClient } from "./ollama.ts";
import { estimateTokensFromChars } from "./cost.ts";
import { capRenderField, renderNum, safeEntries, safeGet } from "./truncate.ts";

/** Anthropic Messages max_tokens is REQUIRED on every request; when
 * no caller cap is set the native client sends this default (and the
 * agent's thinking-budget companion adds it as headroom). Single
 * source so the wire, the agent, and the resolved-config settings
 * record (P11.4) can never disagree on the sent cap. */
export const ANTHROPIC_DEFAULT_MAX_TOKENS = 8192;

export type ContextSource = "config" | "probe" | "table" | "default";

export interface ContextInfo {
  windowTokens: number;
  source: ContextSource;
  /** num_ctx cap applied by the host (local only); present when it clamped. */
  cap?: number;
}

/** Shape of the optional ra.json `context` block. */
export interface ContextPolicyConfig {
  /** Master switch for adaptive low-context runs (default true). */
  adaptive?: boolean;
  /** Max automatic continuations per task before escalation/partial (default 3). */
  resume_limit?: number;
  /** Fraction of the budget where runs switch to wrap-up mode (default 0.7). */
  low_watermark?: number;
  /** Fraction where the run checkpoints and ends for a continuation (default 0.9). */
  critical_watermark?: number;
  /** Global floor: models with less usable context are not routed work (default 8192). */
  min_context_tokens?: number;
  /** Per-provider num_ctx ceilings in tokens — e.g. { "ollama-lan": 32768 }. */
  server_cap?: Record<string, number>;
  /** Manual per-model window overrides, keyed by full or bare model id. */
  model_overrides?: Record<string, number>;
}

export interface ContextPolicy {
  adaptive: boolean;
  resumeLimit: number;
  lowWatermark: number;
  criticalWatermark: number;
  minContextTokens: number;
  serverCap: Record<string, number>;
  modelOverrides: Record<string, number>;
}

/** Conservative unknowns: local servers usually run small num_ctx defaults. */
export const DEFAULT_LOCAL_CONTEXT = 8192;
export const DEFAULT_CLOUD_CONTEXT = 32768;
/** num_ctx ceiling for local hosts without an explicit server_cap entry. */
export const DEFAULT_LOCAL_CAP = 32768;

/** W1-m delegate bounds (PROVISIONAL): hostile config/probe/store
 *  numbers (Infinity/1e308/strings) flowed into window planning and
 *  renders (ctx 9.7e+304K, Infinity windows, raw TypeErrors on
 *  non-string models). Token counts saturate at 16Mi — far above
 *  any real window — hostile shapes read as defaults, normal
 *  values byte-identical. */
export const CONTEXT_TOKENS_MAX = 16_777_216;
const saneTokens = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v > 0
    ? Math.min(CONTEXT_TOKENS_MAX, Math.floor(v)) : null;
const saneModel = (v: unknown): string => (typeof v === "string" ? v : "");
/** W1-m core bounds (PROVISIONAL): throwing getters crashed
 *  context cores raw, a 100k-entry cap map was copied whole,
 *  CONTEXT_TABLE was mutable-poisonable to Infinity windows,
 *  a throwing probe rejected modelMaxContextLive (proven live
 *  2026-12-23). Unreadable fields read as absent, maps/cache/
 *  ledger scans saturate far above real sizes, normal values
 *  byte-identical. */
export const CONTEXT_MAP_ENTRIES_MAX = 4096;
export const CONTEXT_LEDGER_SCAN_MAX = 262_144;
const saneTokenMap = (v: unknown): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const [k, val] of safeEntries(v).slice(0, CONTEXT_MAP_ENTRIES_MAX)) {
    if (k.length > 1024) continue;
    const n = saneTokens(val);
    if (n !== null) out[k] = n;
  }
  return out;
};

// Ordered specific → general; first substring match wins (profile-style).
// These are fallbacks — config overrides and live probes win over the table.
const K = 1024;
export const CONTEXT_TABLE: Array<{ match: string[]; window: number; note: string }> = [
  { match: ["qwen3.8"], window: 256 * K, note: "nominal 262k — always clamp with server_cap" },
  { match: ["qwen3-coder", "qwen2.5-coder", "coder390"], window: 128 * K, note: "coder variants ship long windows" },
  { match: ["qwen"], window: 32 * K, note: "generic qwen — conservative 32k" },
  { match: ["gpt-oss"], window: 128 * K, note: "128k hardware context" },
  { match: ["glm-5", "glm-4"], window: 128 * K, note: "" },
  { match: ["deepseek"], window: 128 * K, note: "" },
  { match: ["kimi"], window: 128 * K, note: "" },
  { match: ["claude"], window: 200 * K, note: "" },
  { match: ["gemini"], window: 128 * K, note: "" },
  { match: ["gpt-5", "gpt-4", "o3", "o4"], window: 128 * K, note: "" },
  { match: ["minimax", "nemotron"], window: 128 * K, note: "" },
  { match: ["gemma2"], window: 8 * K, note: "gemma2 is 8k" },
  { match: ["gemma"], window: 128 * K, note: "gemma3+ 128k" },
  { match: ["llama3.1", "llama3.2", "llama3.3"], window: 128 * K, note: "" },
  { match: ["llama"], window: 8 * K, note: "older llama 8k" },
  { match: ["mistral"], window: 32 * K, note: "" },
  { match: ["phi"], window: 16 * K, note: "" },
];
// Frozen: a mutated entry (window Infinity) poisoned every
// later lookup process-wide (proven live).
for (const e of CONTEXT_TABLE) { Object.freeze(e.match); Object.freeze(e); }
Object.freeze(CONTEXT_TABLE);

/** Static-table lookup by substring on the bare model id. */
export function tableContext(modelId: string): number | null {
  const id = saneModel(modelId).slice(0, 1024).toLowerCase();
  for (const e of CONTEXT_TABLE) {
    const window = saneTokens(safeGet(e, "window"));
    const match = safeGet(e, "match");
    if (window !== null && Array.isArray(match)
      && match.some((m) => typeof m === "string" && !!m && id.includes(m))) return window;
  }
  return null;
}

/** Local/cloud classification from the id prefix or provider baseURL. */
export function modelKind(modelId: string, config?: RaConfig): "local" | "cloud" {
  modelId = saneModel(modelId);
  if (/^(ollama-cloud|cloud)\//i.test(modelId)) return "cloud";
  // Built-in local providers are local regardless of their (possibly
  // {env:VAR}-templated) baseURL.
  if (/^(ollama-lan|ollama|lmstudio|llamacpp)\//i.test(modelId)) return "local";
  const providers = safeGet(config, "provider");
  const slash = modelId.indexOf("/");
  if (slash > 0 && providers && typeof providers === "object") {
    let url: unknown = safeGet(safeGet(safeGet(providers, modelId.slice(0, slash)), "options"), "baseURL");
    if (typeof url !== "string") url = "";
    if (url) url = url.replace(/\{env:([A-Z0-9_]+)\}/g, (_, k) => process.env[k] ?? "");
    if (url && !/localhost|127\.0\.0\.1|192\.168\./.test(url)) return "cloud";
  }
  return "local";
}

/** Resolve the `context` config block with defaults. */
export function contextPolicy(config?: Partial<Pick<RaConfig, "context">>): ContextPolicy {
  const raw = safeGet(config, "context");
  const c = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : undefined;
  const low = clamp01(safeGet(c, "low_watermark"), 0.7);
  const critical = Math.max(low + 0.01, clamp01(safeGet(c, "critical_watermark"), 0.9));
  const resume = safeGet(c, "resume_limit");
  const minCtx = safeGet(c, "min_context_tokens");
  return {
    adaptive: safeGet(c, "adaptive") !== false,
    resumeLimit: typeof resume === "number" && Number.isFinite(resume)
      ? Math.min(1000, Math.max(0, Math.floor(resume))) : 3,
    lowWatermark: low,
    criticalWatermark: critical,
    minContextTokens: typeof minCtx === "number" && Number.isFinite(minCtx)
      ? Math.min(CONTEXT_TOKENS_MAX, Math.max(0, Math.floor(minCtx))) : 8192,
    serverCap: saneTokenMap(safeGet(c, "server_cap")),
    modelOverrides: saneTokenMap(safeGet(c, "model_overrides")),
  };
}

function clamp01(n: unknown, fallback: number): number {
  return typeof n === "number" && Number.isFinite(n)
    ? Math.min(1, Math.max(0.05, n)) : fallback;
}

/** `provider/model` entry carrying an explicit context override in ra.json. */
function providerModelOverride(modelId: string, config?: RaConfig): number | null {
  const providers = safeGet(config, "provider");
  const slash = modelId.indexOf("/");
  if (slash <= 0 || !providers || typeof providers !== "object") return null;
  const entry = safeGet(safeGet(safeGet(providers, modelId.slice(0, slash)), "models"), modelId.slice(slash + 1));
  return saneTokens(safeGet(entry, "context"));
}

/**
 * The model's maximum context window (sync, no network):
 * config override > static table > conservative default by host kind.
 */
export function modelMaxContext(modelId: string, config?: RaConfig): ContextInfo {
  modelId = saneModel(modelId);
  const bare = modelId.includes("/") ? modelId.split("/").pop()! : modelId;
  const policy = contextPolicy(config);
  const ov = saneTokens(policy.modelOverrides[modelId] ?? policy.modelOverrides[bare]);
  if (ov !== null) return { windowTokens: ov, source: "config" };
  const pv = providerModelOverride(modelId, config);
  if (pv) return { windowTokens: pv, source: "config" };
  // Table matches only the bare id — matching the full id would hit provider
  // names ("ollama" contains "llama").
  const tv = tableContext(bare);
  if (tv) return { windowTokens: tv, source: "table" };
  return {
    windowTokens: modelKind(modelId, config) === "cloud" ? DEFAULT_CLOUD_CONTEXT : DEFAULT_LOCAL_CONTEXT,
    source: "default",
  };
}

// ---- live probe (cached, 60s; ground truth for installed models) ----

const probeCache = new Map<string, { at: number; window: number | null }>();
const PROBE_TTL_MS = 60_000;

/** Test hook: clear the probe cache. */
export function resetContextProbeCache(): void {
  probeCache.clear();
}

/**
 * Model max context with a live probe folded in (config overrides still win —
 * if the user pinned a number, believe it). The probe asks the serving host
 * (Ollama /api/show, or /v1/models annotations) what the installed model
 * actually reports.
 */
export async function modelMaxContextLive(client: OllamaClient, modelId: string, config?: RaConfig): Promise<ContextInfo> {
  const info = modelMaxContext(modelId, config);
  if (info.source === "config") return info;
  const showContext = safeGet(client, "showContext");
  if (typeof showContext !== "function") return info;
  const safeId = saneModel(modelId);
  const bare = safeId.includes("/") ? safeId.split("/").pop()! : safeId;
  if (!bare || bare.length > 1024) return info;
  const baseURL = safeGet(client, "baseURL");
  const key = `${typeof baseURL === "string" ? baseURL.slice(0, 1024) : ""}::${bare}`;
  const hit = probeCache.get(key);
  let probed: number | null;
  if (hit && Number.isFinite(hit.at) && Date.now() - hit.at < PROBE_TTL_MS) {
    probed = hit.window;
  } else {
    // A throwing probe is an unknown window, never a crash of
    // the routing core; the table/default info stands.
    try {
      probed = await (showContext as (m: string) => Promise<number | null>).call(client, bare);
    } catch {
      return info;
    }
    if (probeCache.size >= 512 && !probeCache.has(key)) {
      const oldest = probeCache.keys().next().value;
      if (oldest !== undefined) probeCache.delete(oldest);
    }
    probeCache.set(key, { at: Date.now(), window: saneTokens(probed) });
  }
  const probedSane = saneTokens(probed);
  if (probedSane !== null) return { windowTokens: probedSane, source: "probe" };
  return info;
}

/** num_ctx ceiling for a host: explicit server_cap entry, else local default. */
export function serverCapFor(modelId: string, clientKind: "local" | "cloud", policy: ContextPolicy): number | null {
  if (clientKind === "cloud") return null; // no VRAM to guard in the cloud
  const id = saneModel(modelId);
  const prefix = id.includes("/") ? id.split("/")[0] : "";
  const caps = saneTokenMap(safeGet(policy, "serverCap"));
  if (prefix && caps[prefix] != null) return caps[prefix];
  return DEFAULT_LOCAL_CAP;
}

/**
 * The honest window the agent loop plans against: the model's max clamped by
 * the host's num_ctx ceiling. A "262k" qwen3.8 on a 32k-capped LAN box is a
 * 32k model, full stop.
 */
export function usableContext(max: ContextInfo, modelId: string, clientKind: "local" | "cloud", policy: ContextPolicy): ContextInfo {
  const safe = max && typeof max === "object" ? max : ({} as ContextInfo);
  const rawWindow = safeGet(safe, "windowTokens");
  const windowTokens = saneTokens(rawWindow) ?? 0;
  const cap = serverCapFor(modelId, clientKind, policy);
  const sourceRaw = safeGet(safe, "source");
  const source = (["config", "probe", "table", "default"] as string[]).includes(sourceRaw as string)
    ? sourceRaw as ContextSource : "default";
  if (cap != null && windowTokens > cap) return { windowTokens: cap, source, cap };
  return windowTokens === rawWindow && source === sourceRaw ? safe : { windowTokens, source };
}

/** num_ctx value to send to native Ollama so the server reserves the window. */
export function numCtxFor(windowTokens: number): number {
  return Math.max(2048, saneTokens(windowTokens) ?? 0);
}

/** Tokens reserved for the model's reply inside the window. */
export function outputReserve(windowTokens: number): number {
  return Math.min(8192, Math.max(1024, Math.floor((saneTokens(windowTokens) ?? 0) / 8)));
}

export type ContextPressure = "ok" | "low" | "critical";

/**
 * Per-run token ledger. Tracks prompt pressure against the usable window,
 * preferring real usage counts from provider responses and falling back to
 * the ~4 chars/token estimate (whichever is larger — estimate low-balls).
 */
export class ContextLedger {
  private real: { promptTokens: number; completionTokens: number; msgCount: number } | null = null;

  readonly windowTokens: number;
  private readonly policy: Pick<ContextPolicy, "lowWatermark" | "criticalWatermark">;
  constructor(
    readonly model: string,
    windowTokens: number,
    policy: Pick<ContextPolicy, "lowWatermark" | "criticalWatermark">,
  ) {
    this.windowTokens = saneTokens(windowTokens) ?? DEFAULT_LOCAL_CONTEXT;
    this.policy = {
      lowWatermark: clamp01(safeGet(policy, "lowWatermark"), 0.7),
      criticalWatermark: clamp01(safeGet(policy, "criticalWatermark"), 0.9),
    };
  }

  /** Prompt budget after the reply reserve. */
  get budgetTokens(): number {
    return Math.max(1, this.windowTokens - outputReserve(this.windowTokens));
  }

  /** Calibrate with real counts from a response (msgCount = messages sent). */
  noteUsage(usage: { prompt_tokens?: number; completion_tokens?: number } | null | undefined, msgCount: number): void {
    const prompt = saneTokens(safeGet(usage, "prompt_tokens"));
    if (prompt !== null) {
      this.real = {
        promptTokens: prompt,
        completionTokens: saneTokens(safeGet(usage, "completion_tokens")) ?? 0,
        msgCount: typeof msgCount === "number" && Number.isFinite(msgCount) && msgCount > 0 ? Math.floor(msgCount) : 0,
      };
    }
  }

  usedTokens(messages: Array<{ content: string }>): number {
    const msgs = Array.isArray(messages) ? messages : [];
    const chars = (m: unknown) => {
      const content = safeGet(m, "content");
      return typeof content === "string" ? content.length : 0;
    };
    // Saturating scan: beyond the cap the estimate reports the
    // token ceiling (pressure critical) rather than walking an
    // unbounded array or under-reporting.
    const scan = Math.min(msgs.length, CONTEXT_LEDGER_SCAN_MAX);
    let est = 0;
    for (let i = 0; i < scan && est < CONTEXT_TOKENS_MAX; i++) est += estimateTokensFromChars(chars(msgs[i]));
    if (msgs.length > CONTEXT_LEDGER_SCAN_MAX) return CONTEXT_TOKENS_MAX;
    est = Math.min(CONTEXT_TOKENS_MAX, est);
    if (this.real) {
      let extra = 0;
      for (let i = this.real.msgCount; i < scan && extra < CONTEXT_TOKENS_MAX; i++) extra += estimateTokensFromChars(chars(msgs[i]));
      return Math.min(CONTEXT_TOKENS_MAX,
        Math.max(est, this.real.promptTokens + this.real.completionTokens + extra));
    }
    return est;
  }

  pressure(messages: Array<{ content: string }>): ContextPressure {
    const used = this.usedTokens(messages);
    if (used >= this.budgetTokens * this.policy.criticalWatermark) return "critical";
    if (used >= this.budgetTokens * this.policy.lowWatermark) return "low";
    return "ok";
  }

  remaining(messages: Array<{ content: string }>): number {
    return Math.max(0, this.budgetTokens - this.usedTokens(messages));
  }
}

/** Minimum usable context a model must have to be routed a job. */
export function minContextForJob(job: string, policy: Pick<ContextPolicy, "minContextTokens">): number {
  const jobFloor = /^(code|reasoning)$/.test(saneModel(job)) ? 16384 : 8192;
  const floor = safeGet(policy, "minContextTokens");
  return Math.max(typeof floor === "number" && Number.isFinite(floor) ? Math.min(CONTEXT_TOKENS_MAX, Math.max(0, floor)) : 8192, jobFloor);
}

/**
 * Local-lane context floor (ROADMAP 2026-12-09 meta-watch): Ollama
 * defaults to ~4k context under 24 GiB VRAM while agent use needs
 * ≥64k — Flint's 15.6% field format failures below 64K are the same
 * trap. PROVISIONAL threshold: 64K, judged against what the profile
 * being bound actually plans to use (required = min(floor, profile
 * budget)) so a local-small profile with a 24k budget binds honestly
 * to a 32k-served model instead of false-refusing, while a profile
 * planning ≥64k refuses a known below-floor served window BY NAME
 * before it binds. Unknown served context WARNS by name and binds
 * (PROVISIONAL): refusing would break every non-reporting local
 * server (llama.cpp annotates nothing), but unknown is never
 * silently OK — the verdict + reason land in the run record.
 */
export const LOCAL_CONTEXT_FLOOR_TOKENS = 65_536;

export type LocalFloorVerdict = "bind" | "refuse" | "warn-unknown" | "warn-raised";

export interface LocalFloorAssessment {
  verdict: LocalFloorVerdict;
  model: string;
  /** Served window read from the host; null = host does not say. */
  servedTokens: number | null;
  /** Window this bind requires: min(floor, profile budget). */
  requiredTokens: number;
  floorTokens: number;
  /** Named, human-readable verdict — model, served, required. */
  reason: string;
}

export function assessLocalContextFloor(input: {
  model: string;
  servedTokens: number | null;
  /** Architecture ceiling when known (native Ollama model_info). */
  archTokens?: number | null;
  /** True when RA's per-request num_ctx can raise the served window
   *  (native Ollama + adaptive ledger in force). OpenAI-compat local
   *  servers fix context at load time — RA cannot raise those. */
  raCanRaise?: boolean;
  /** Context budget of the profile being bound, when known. */
  profileBudgetTokens?: number;
  floorTokens?: number;
  /** Why the served read is unknown/malformed, when it is. */
  detail?: string;
}): LocalFloorAssessment {
  const safe = input && typeof input === "object" ? input : ({} as typeof input);
  const model = saneModel(safeGet(safe, "model"));
  const shownModel = capRenderField(model);
  const floor = saneTokens(safeGet(safe, "floorTokens")) ?? LOCAL_CONTEXT_FLOOR_TOKENS;
  const budget = saneTokens(safeGet(safe, "profileBudgetTokens"));
  const required = budget !== null ? Math.min(floor, budget) : floor;
  const served = saneTokens(safeGet(safe, "servedTokens"));
  const base = { model, servedTokens: served, requiredTokens: required, floorTokens: floor };
  if (served === null || !(served > 0)) {
    return {
      ...base, servedTokens: null, verdict: "warn-unknown",
      reason: `local context floor: served context for "${shownModel}" is unknown (${capRenderField(typeof safeGet(safe, "detail") === "string" && safeGet(safe, "detail") ? safeGet(safe, "detail") : "host does not report it", 2048)}) — binding with a named warning, never as verified ≥${required} (floor ${floor}, PROVISIONAL)`,
    };
  }
  if (served >= required) {
    return {
      ...base, verdict: "bind",
      reason: `local context floor: "${shownModel}" serves ${served} ≥ required ${required} (floor ${floor})`,
    };
  }
  // Below required. RA can still raise a native-Ollama pin per request
  // (options.num_ctx overrides the Modelfile default) when the model's
  // architecture ceiling allows it — that binds with a named warning.
  const arch = saneTokens(safeGet(safe, "archTokens"));
  if (safeGet(safe, "raCanRaise") === true && arch !== null && arch >= required) {
    return {
      ...base, verdict: "warn-raised",
      reason: `local context floor: "${shownModel}" serves ${served} by default, below required ${required} (floor ${floor}) — RA raises num_ctx per request toward the ${arch} architecture ceiling; raise the host pin (Modelfile PARAMETER num_ctx / OLLAMA_CONTEXT_LENGTH) to silence this`,
    };
  }
  return {
    ...base, verdict: "refuse",
    reason: `local context floor refusal: "${shownModel}" serves ${served} tokens, below required ${required} (floor ${floor}, PROVISIONAL) — agent use below the floor truncates silently / fails formats; raise the served context (Ollama: PARAMETER num_ctx ${required} or OLLAMA_CONTEXT_LENGTH=${required}; LM Studio/llama.cpp: reload with a ≥${required} context) or bind a smaller-budget profile`,
  };
}

/** `ctx 128K·table` / `ctx 32K·capped(262K·probe)` — for /providers, /context, doctor. */
export function formatContext(info: ContextInfo, max?: ContextInfo): string {
  const fmt = (n: unknown) => {
    const v = Math.min(CONTEXT_TOKENS_MAX, Math.max(0, renderNum(n)));
    return v >= 1024 ? `${Math.round(v / 1024)}K` : String(v);
  };
  const safe = info && typeof info === "object" ? info : ({} as ContextInfo);
  const safeMax = max && typeof max === "object" ? max : undefined;
  if (safeGet(safe, "cap") != null && safeMax
    && renderNum(safeGet(safeMax, "windowTokens")) > renderNum(safeGet(safe, "windowTokens"))) {
    return `ctx ${fmt(safeGet(safe, "windowTokens"))}·capped(${fmt(safeGet(safeMax, "windowTokens"))}·${capRenderField(safeGet(safeMax, "source"), 128)})`;
  }
  return `ctx ${fmt(safeGet(safe, "windowTokens"))}·${capRenderField(safeGet(safe, "source"), 128)}`;
}
