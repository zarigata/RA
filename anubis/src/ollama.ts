import { collectToolCalls, collectedToolText, type StreamToolCall } from "./tool-call.ts";
import { recordLatency } from "./latency.ts";
import {
  ProviderError,
  RA_USER_AGENT,
  providerAuthError,
  providerEmptyError,
  providerErrorFromStatus,
  providerKindOf,
  providerTimeoutError,
  wrapTransportError,
} from "./provider-error.ts";
import { assertProviderCallAllowed, isPolicyDenial } from "./provider-gateway.ts";
import { parseProviderRateLimit, type ProviderRateLimit } from "./endpoint-errors.ts";
export type { ProviderRateLimit };
import { isClaudeModel } from "./model-id.ts";
import {
  PROVIDER_CHAT_MAX_BYTES,
  ProviderBodyError,
  discardBody,
  readCappedBodyJson,
  readErrorBodyText,
  resolveMetadataTimeoutMs,
  StreamBounds,
} from "./provider-body.ts";
export { isClaudeModel };

export { ProviderError, providerKindOf };
export type { ProviderErrorKind } from "./provider-error.ts";
// src/ollama.ts — Ollama client (cloud OpenAI-compat + LAN/local native)

export interface OllamaConfig {
  baseURL: string;
  apiKey: string;
  kind: "cloud" | "local";
  /** Force OpenAI-compatible /chat/completions even for local servers (LM Studio, llama.cpp). */
  openaiCompat?: boolean;
}

/** One attached image riding a chat message (W1-M4 image attach). */
export interface ChatImage {
  /** Sniffed media type, e.g. "image/png" — never trusted from a filename. */
  mime: string;
  /** Raw base64 payload (no data: prefix). */
  dataBase64: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
  /**
   * Attached images (user turns). Absent/empty = text-only, wire payload
   * byte-identical to before. Encoded per client at the wire seam:
   * OpenAI-compat content parts, native Ollama `images[]`, Anthropic
   * image blocks. Never persisted into session history (text placeholder
   * only) so transcripts stay small and greppable.
   */
  images?: ChatImage[];
}

/**
 * Map messages onto the OpenAI-compatible wire shape. Messages without
 * images pass through untouched (same object — byte-identical payload);
 * a message with images becomes content parts: text first (dropped when
 * empty), then one image_url data-URL part per image.
 */
export function toOpenAIWireMessages(messages: ChatMessage[]): unknown[] {
  return messages.map((m) => {
    if (!m.images?.length) return m;
    return {
      role: m.role,
      content: [
        ...(m.content ? [{ type: "text", text: m.content }] : []),
        ...m.images.map((img) => ({
          type: "image_url",
          image_url: { url: `data:${img.mime};base64,${img.dataBase64}` },
        })),
      ],
    };
  });
}

/**
 * Map messages onto the native Ollama /api/chat wire shape: content stays
 * a string and images ride the per-message `images` array of raw base64
 * (the native vision contract). Image-free messages pass through untouched.
 */
export function toNativeWireMessages(messages: ChatMessage[]): unknown[] {
  return messages.map((m) => {
    if (!m.images?.length) return m;
    return { role: m.role, content: m.content, images: m.images.map((img) => img.dataBase64) };
  });
}

/** Rough per-image token estimate for budget gating (PROVISIONAL flat
 *  figure — providers tile images differently; the gate only needs to
 *  not be blind to attachments). */
export const IMAGE_TOKEN_ESTIMATE = 1024;

export interface ChatUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface ChatResult {
  content: string;
  /**
   * The wire model id RA sent (the requested served id). This is the
   * ONLY model value callers may feed back into a later request.
   */
  model: string;
  /**
   * The provider-echoed model id from the response, when it differs
   * (gateways often echo the canonical upstream name for an alias
   * request). Display/accounting only — NEVER use it as a request
   * model: alias gateways reject their own canonical echo with
   * 400 "Unknown model" (P6.1 live-fire, captain-reproduced).
   */
  reportedModel?: string;
  usage: ChatUsage | null;
  /**
   * Interleaved-thinking channel (Anthropic extended thinking): the model's
   * reasoning text, kept SEPARATE from `content` (the visible answer). Set
   * only by clients whose provider supports thinking; never merged into
   * content.
   */
  thinking?: string;
  /** Provider-reported rate-limit snapshot from response headers
   * (ROADMAP 517), when the provider sent sane x-ratelimit or
   * anthropic-ratelimit headers. Absent = ledger-only surfaces. */
  rateLimit?: ProviderRateLimit;
}

export interface StreamChatOptions {
  timeoutMs?: number;
  temperature?: number;
  /** Ollama keep-alive for the loaded model (e.g. "30m") — native servers only. */
  keepAlive?: string;
  /**
   * Context window to reserve on native Ollama (sent as options.num_ctx).
   * Without it the server silently uses its small default and truncates the
   * prompt — the "262k model, 2k reality" trap. From the context registry.
   */
  contextTokens?: number;
  /** Output cap (native: options.num_predict; OpenAI-compat: max_tokens). */
  maxTokens?: number;
  /** External abort (Esc-to-interrupt plumbing). */
  signal?: AbortSignal;
  /** Called per generated token chunk as it arrives. */
  onToken?: (token: string) => void;
  /**
   * Anthropic extended-thinking budget (tokens; API minimum 1024, must stay
   * below maxTokens). Config-gated per provider/model in the native Anthropic
   * client — this is the explicit per-call override seam. No default: thinking
   * is opt-in (it bills output tokens).
   */
  thinkingBudget?: number;
  /**
   * P6.4 effort surface: OpenAI-compatible reasoning_effort
   * ("low"|"medium"|"high"). Sent only when set; providers that do
   * not support it ignore or reject — RA sets it only for profiles
   * whose providerKind is openai-compat.
   */
  reasoningEffort?: string;
  /** P6.4: native Ollama `think` toggle for thinking-capable models. */
  think?: boolean;
  /**
   * P11.3 reasoning-in-history strip arm: do not carry model
   * reasoning into later-turn history. Only the Anthropic client
   * acts on it (its stored thinking blocks are neither re-emitted
   * nor stored); OpenAI-compat/Ollama reasoning fields are never
   * parsed into history in the first place.
   */
  stripReasoningHistory?: boolean;
  /**
   * Streaming idle-gap deadline override (ms with no bytes before
   * the stream is refused by name). Invalid values fall back to
   * PROVIDER_STREAM_IDLE_MS. Test seam + slow-local-model escape.
   */
  streamIdleMs?: number;
}

/**
 * Parse one NDJSON line from a native Ollama /api/chat stream.
 * Returns null for blank/keepalive lines. Pure — unit-tested.
 */
export function parseOllamaStreamLine(
  line: string,
): { token: string; done: boolean; model?: string; usage?: ChatUsage; toolCalls?: StreamToolCall[] } | null {
  const l = line.trim();
  if (!l) return null;
  let j: {
    message?: { content?: string; tool_calls?: StreamToolCall[] };
    done?: boolean;
    model?: string;
    eval_count?: number;
    prompt_eval_count?: number;
    error?: string;
  };
  try {
    j = JSON.parse(l);
  } catch {
    return null;
  }
  // W2: valid JSON that is not an object ("null", "5", "[]") is a
  // malformed stream line, not a crash on property access.
  if (!j || typeof j !== "object" || Array.isArray(j)) return null;
  // Parity with SSE/anthropic: a mid-stream provider error frame
  // throws, never swallowed as an empty token.
  if (j.error) throw new ProviderError("server", `Provider stream error: ${typeof j.error === "string" ? j.error : JSON.stringify(j.error)}`);
  const usage =
    j.done && (j.eval_count != null || j.prompt_eval_count != null)
      ? {
          prompt_tokens: j.prompt_eval_count ?? 0,
          completion_tokens: j.eval_count ?? 0,
          total_tokens: (j.prompt_eval_count ?? 0) + (j.eval_count ?? 0),
        }
      : undefined;
  return {
    token: j.message?.content ?? "",
    toolCalls: j.message?.tool_calls,
    done: j.done === true,
    model: j.model,
    usage,
  };
}

/**
 * Parse one SSE frame from an OpenAI-compatible /chat/completions stream.
 * `frame` is the payload after "data: " (may be "[DONE]"). Pure — unit-tested.
 */
export function parseSSEFrame(
  frame: string,
): { token: string; model?: string; usage?: ChatUsage; done?: boolean; toolCalls?: StreamToolCall[] } | null {
  const f = frame.trim();
  if (!f) return null;
  if (f === "[DONE]") return { token: "", done: true };
  let j: {
    error?: string;
    model?: string;
    choices?: Array<{ delta?: { content?: string; tool_calls?: StreamToolCall[] } }>;
    usage?: ChatUsage;
  };
  try {
    j = JSON.parse(f);
  } catch {
    return null;
  }
  if (!j || typeof j !== "object" || Array.isArray(j)) return null;
  if (j.error) throw new ProviderError("server", `Provider stream error: ${typeof j.error === "string" ? j.error : JSON.stringify(j.error)}`);
  return {
    token: j.choices?.[0]?.delta?.content ?? "",
    toolCalls: j.choices?.[0]?.delta?.tool_calls,
    model: j.model,
    usage: j.usage,
  };
}

/** Split `keepAlive` like "30m" / "1h" / "600s" into Ollama's milliseconds form. */
export function keepAliveMs(keepAlive?: string): number | undefined {
  // W1-m warm/status delegates (2026-12-22): non-string env/config
  // values threw raw TypeErrors; absurd digit counts yielded
  // Infinity (JSON null in the warm body). Both read as unset.
  if (typeof keepAlive !== "string" || !keepAlive) return undefined;
  const m = keepAlive.trim().match(/^(\d+)\s*(ms|s|m|h)?$/i);
  if (!m) return undefined;
  const n = Number(m[1]);
  const unit = (m[2] ?? "s").toLowerCase();
  const ms = unit === "ms" ? n : unit === "s" ? n * 1000 : unit === "m" ? n * 60_000 : n * 3_600_000;
  return Number.isFinite(ms) ? ms : undefined;
}

/**
 * Build the native /api/chat `options` object: temperature, num_ctx (reserve
 * the context window the registry promised), num_predict (output cap).
 */
export function nativeOptions(opts: { temperature?: number; contextTokens?: number; maxTokens?: number }): { options?: Record<string, number> } {
  const options: Record<string, number> = {};
  if (opts.temperature != null) options.temperature = opts.temperature;
  if (opts.contextTokens != null && opts.contextTokens > 0) options.num_ctx = Math.max(2048, Math.floor(opts.contextTokens));
  if (opts.maxTokens != null && opts.maxTokens > 0) options.num_predict = Math.floor(opts.maxTokens);
  return Object.keys(options).length ? { options } : {};
}

/**
 * Served-context read (ROADMAP local-lane context floor, 2026-12-09
 * meta-watch): what window the serving host will ACTUALLY give this
 * model, as opposed to the architecture maximum. Native Ollama: the
 * Modelfile `num_ctx` pin in /api/show `parameters` is the served
 * default (Ollama otherwise defaults to ~4k under 24 GiB VRAM);
 * `model_info *.context_length` is the architecture ceiling the
 * served window can never exceed. OpenAI-compat local servers
 * (LM Studio / llama.cpp) fix context at load time and annotate
 * /v1/models — that annotation IS the served window. Hostile values
 * (zero/negative/non-numeric/absurd) never parse as a window: the
 * result is unknown with the malformed field named, never a crash
 * and never a silently-trusted number.
 */
export interface ServedContextInfo {
  /** Window the host serves by default; null = host does not say. */
  servedTokens: number | null;
  /** Architecture ceiling (native model_info); null when unreported. */
  archTokens: number | null;
  /** Modelfile num_ctx pin (native parameters); null when unpinned. */
  pinnedTokens: number | null;
  source: "ollama-parameters" | "ollama-model-info" | "openai-models" | "unknown";
  /** Why unknown / which field was malformed; absent on a clean read. */
  detail?: string;
}

/** Sanity ceiling: no served window above this is believed (16M tokens). */
export const MAX_SERVED_CONTEXT_TOKENS = 16_777_216;

function validContextTokens(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v > 0 && v <= MAX_SERVED_CONTEXT_TOKENS
    ? Math.floor(v)
    : null;
}

/** Parse a native Ollama /api/show payload into served-context facts. Pure. */
export function parseOllamaShowServedContext(payload: unknown): ServedContextInfo {
  const unknown = (detail: string): ServedContextInfo => ({
    servedTokens: null, archTokens: null, pinnedTokens: null, source: "unknown", detail,
  });
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return unknown("malformed /api/show payload (not an object)");
  }
  const p = payload as { parameters?: unknown; model_info?: unknown };
  const malformed: string[] = [];
  // Modelfile pin: `parameters` is text lines like "num_ctx 4096".
  let pinned: number | null = null;
  if (typeof p.parameters === "string") {
    const m = p.parameters.match(/(?:^|\n)\s*num_ctx\s+(\S+)/);
    if (m) {
      const n = /^\d+$/.test(m[1]!) ? Number(m[1]) : NaN;
      pinned = validContextTokens(n);
      if (pinned === null) malformed.push(`parameters num_ctx "${m[1]!.slice(0, 32)}" is not a sane window`);
    }
  } else if (p.parameters !== undefined) {
    malformed.push("parameters is not text");
  }
  // Architecture ceiling: model_info `*.context_length`.
  let arch: number | null = null;
  if (p.model_info && typeof p.model_info === "object" && !Array.isArray(p.model_info)) {
    for (const [k, v] of Object.entries(p.model_info as Record<string, unknown>)) {
      if (!/\.context_length$/.test(k)) continue;
      const n = validContextTokens(v);
      if (n !== null) arch = arch === null ? n : Math.min(arch, n);
      else malformed.push(`model_info ${k} is not a sane window`);
    }
  } else if (p.model_info !== undefined) {
    malformed.push("model_info is not an object");
  }
  const detail = malformed.length ? malformed.join("; ") : undefined;
  if (pinned !== null) {
    // Served default is the pin, never above the architecture ceiling.
    return {
      servedTokens: arch !== null ? Math.min(pinned, arch) : pinned,
      archTokens: arch, pinnedTokens: pinned, source: "ollama-parameters",
      ...(detail ? { detail } : {}),
    };
  }
  if (arch !== null) {
    // No pin: the host default is unreported, but the model can never
    // serve above its architecture ceiling — that ceiling is the
    // honest upper bound a floor check can judge (a 4k-arch model
    // refuses; a 262k-arch model is raisable by RA's num_ctx request).
    return {
      servedTokens: arch, archTokens: arch, pinnedTokens: null, source: "ollama-model-info",
      ...(detail ? { detail } : {}),
    };
  }
  return unknown(detail ?? "host reports neither a num_ctx pin nor a context_length");
}

/** Parse one OpenAI-compat /v1/models entry into served-context facts. Pure. */
export function parseOpenAIServedContext(entry: unknown): ServedContextInfo {
  const unknown = (detail: string): ServedContextInfo => ({
    servedTokens: null, archTokens: null, pinnedTokens: null, source: "unknown", detail,
  });
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return unknown("model not listed by /v1/models");
  }
  const e = entry as Record<string, unknown>;
  const malformed: string[] = [];
  for (const key of ["max_context_length", "context_length", "context_window", "max_model_len"]) {
    if (e[key] === undefined) continue;
    const n = validContextTokens(e[key]);
    if (n !== null) {
      return {
        servedTokens: n, archTokens: null, pinnedTokens: null, source: "openai-models",
        ...(malformed.length ? { detail: malformed.join("; ") } : {}),
      };
    }
    malformed.push(`${key} is not a sane window`);
  }
  return unknown(malformed.length ? malformed.join("; ") : "host annotates no context window on /v1/models");
}

export class OllamaClient {
  availableModels: string[] = [];

  constructor(private cfg: OllamaConfig) {}

  get kind(): "cloud" | "local" {
    return this.cfg.kind;
  }

  get baseURL(): string {
    return this.cfg.baseURL;
  }

  /** Wave 2 contract: provider blocks always speak OpenAI-compat chat (never native /api/chat). */
  get openaiCompat(): boolean {
    return this.cfg.openaiCompat ?? false;
  }

  /**
   * P7 M2 gateway gate: EVERY network method calls this before any fetch.
   * A policy/budget denial throws here — before a socket opens — so modes
   * hold even against fallback chains, plugins and direct client use.
   * Throws outside the transport try/catch so denials are never wrapped
   * into provider errors (the agent layer must tell policy from outage).
   */
  protected gateProviderCall(model: string, messages?: ChatMessage[], maxTokens?: number): void {
    const estTokensIn = messages
      ? Math.ceil(messages.reduce((n, m) => n + m.content.length, 0) / 4)
        + messages.reduce((n, m) => n + (m.images?.length ?? 0) * IMAGE_TOKEN_ESTIMATE, 0)
      : undefined;
    assertProviderCallAllowed({
      baseURL: this.cfg.baseURL,
      kind: this.cfg.kind,
      model,
      ...(estTokensIn != null ? { estTokensIn } : {}),
      ...(maxTokens != null ? { estTokensOut: maxTokens } : {}),
    });
  }

  static fromEnv(env: Record<string, string | undefined>): OllamaClient {
    const apiKey = env.OLLAMA_API_KEY;
    const baseURL = env.OLLAMA_BASE_URL ?? "https://ollama.com/v1";
    if (!apiKey) throw providerAuthError("OLLAMA_API_KEY not set", "ollama-cloud");
    return new OllamaClient({ baseURL, apiKey, kind: "cloud" });
  }

  /** LAN/local ollama — the preferred "small" box */
  static fromLocal(baseURL: string): OllamaClient {
    const url = baseURL.endsWith("/v1") ? baseURL : `${baseURL.replace(/\/$/, "")}/v1`;
    return new OllamaClient({ baseURL: url, apiKey: "ollama", kind: "local" });
  }

  /** OpenAI-compatible local server (LM Studio, llama.cpp server) — no key needed. */
  static fromOpenAI(baseURL: string): OllamaClient {
    const url = baseURL.endsWith("/v1") ? baseURL : `${baseURL.replace(/\/$/, "")}/v1`;
    return new OllamaClient({ baseURL: url, apiKey: "local", kind: "local", openaiCompat: true });
  }

  async probe(timeoutMs = 3000): Promise<boolean> {
    // Gateway: a denied endpoint probes as unreachable WITHOUT a request
    // (OFFLINE makes zero external requests, probes included).
    try {
      this.gateProviderCall("(probe)");
    } catch (e) {
      if (isPolicyDenial(e)) return false;
      throw e;
    }
    try {
      if (this.cfg.kind === "cloud" || this.cfg.openaiCompat) {
        this.availableModels = await this.listModels(timeoutMs);
        return this.availableModels.length > 0;
      }
      const base = this.cfg.baseURL.replace(/\/v1$/, "");
      // Deadline covers headers AND body (the old code cleared the
      // timer before res.json(), so a slow-drip body hung the probe);
      // body is capped and names shape-filtered like listNativeModels.
      const res = await fetch(`${base}/api/tags`, {
        signal: AbortSignal.timeout(resolveMetadataTimeoutMs(timeoutMs, 3000)),
      });
      if (!res.ok) {
        await discardBody(res);
        return false;
      }
      const data = (await readCappedBodyJson(res)) as { models?: Array<{ name?: unknown }> };
      this.availableModels = (Array.isArray(data?.models) ? data.models : [])
        .map((m) => m?.name)
        .filter((n): n is string => typeof n === "string" && n.length > 0 && n.length <= 256)
        .slice(0, 4096);
      return this.availableModels.length > 0;
    } catch {
      return false;
    }
  }

  async listNativeModels(timeoutMs = 5000): Promise<string[]> {
    this.gateProviderCall("(list)");
    const base = this.cfg.baseURL.replace(/\/v1$/, "");
    let res: Response;
    try {
      // Was the one metadata path with NO deadline: a wedged host
      // hung the caller forever. Default matches listModels (5s).
      res = await fetch(`${base}/api/tags`, {
        signal: AbortSignal.timeout(resolveMetadataTimeoutMs(timeoutMs, 5000)),
      });
    } catch (e) {
      throw wrapTransportError(e, "listNativeModels");
    }
    if (!res.ok) {
      await discardBody(res);
      throw providerErrorFromStatus("listNativeModels", res.status, "", undefined, res.headers);
    }
    const data = (await readCappedBodyJson(res).catch((e: unknown) => {
      throw providerEmptyError(
        e instanceof ProviderBodyError && e.kind === "oversize"
          ? "listNativeModels: provider model list exceeded the metadata body cap"
          : "listNativeModels: provider returned malformed JSON (expected a model list)",
      );
    })) as { models?: Array<{ name: string }> };
    return (Array.isArray(data?.models) ? data.models : [])
      .map((m) => m?.name)
      .filter((n): n is string => typeof n === "string");
  }

  async listModels(timeoutMs = 5000): Promise<string[]> {
    this.gateProviderCall("(list)");
    let res: Response;
    try {
      res = await fetch(`${this.cfg.baseURL}/models`, {
        signal: AbortSignal.timeout(resolveMetadataTimeoutMs(timeoutMs, 5000)),
        headers: { Authorization: `Bearer ${this.cfg.apiKey}`, "User-Agent": RA_USER_AGENT },
      });
    } catch (e) {
      throw wrapTransportError(e, "listModels");
    }
    if (!res.ok) throw providerErrorFromStatus("listModels", res.status, await readErrorBodyText(res), undefined, res.headers);
    const data = (await readCappedBodyJson(res).catch((e: unknown) => {
      throw providerEmptyError(
        e instanceof ProviderBodyError && e.kind === "oversize"
          ? "listModels: provider model list exceeded the metadata body cap"
          : "listModels: provider returned malformed JSON (expected a model list)",
      );
    })) as { data?: Array<{ id: string }> };
    return (Array.isArray(data?.data) ? data.data : [])
      .map((m) => m?.id)
      .filter((id): id is string => typeof id === "string");
  }

  /**
   * Best-effort context window for a served model (ra.78 context registry).
   * Native Ollama: POST /api/show model_info `*.context_length`. OpenAI-compat:
   * some servers (LM Studio) annotate /v1/models entries. Returns null when
   * the host doesn't say — callers fall back to the static table.
   */
  async showContext(model: string, timeoutMs = 3000): Promise<number | null> {
    try {
      this.gateProviderCall(model);
    } catch (e) {
      if (isPolicyDenial(e)) return null;
      throw e;
    }
    try {
      if (this.cfg.kind === "local" && !this.cfg.openaiCompat) {
        const base = this.cfg.baseURL.replace(/\/v1$/, "");
        const res = await fetch(`${base}/api/show`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model }),
          signal: AbortSignal.timeout(resolveMetadataTimeoutMs(timeoutMs, 3000)),
        });
        if (!res.ok) {
          await discardBody(res);
          return null;
        }
        const data = (await readCappedBodyJson(res)) as { model_info?: Record<string, unknown> };
        const info = data?.model_info;
        for (const [k, v] of Object.entries(info && typeof info === "object" ? info : {})) {
          if (/\.context_length$/.test(k) && typeof v === "number" && v > 0) return Math.floor(v);
        }
        return null;
      }
      const res = await fetch(`${this.cfg.baseURL}/models`, {
        headers: { Authorization: `Bearer ${this.cfg.apiKey}`, "User-Agent": RA_USER_AGENT },
        signal: AbortSignal.timeout(resolveMetadataTimeoutMs(timeoutMs, 3000)),
      });
      if (!res.ok) {
        await discardBody(res);
        return null;
      }
      const data = (await readCappedBodyJson(res)) as { data?: Array<Record<string, unknown>> };
      const entry = (Array.isArray(data?.data) ? data.data : []).find((m) => m?.id === model);
      for (const key of ["max_context_length", "context_length", "context_window", "max_model_len"]) {
        const v = entry?.[key];
        if (typeof v === "number" && v > 0) return Math.floor(v);
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Served-context facts for a local model (context-floor assertion).
   * Never throws for transport/HTTP/malformed failures — those return
   * source "unknown" with the failure named, so the floor verdict can
   * warn by name instead of crashing or silently trusting. Policy
   * denial still propagates as unknown-with-detail (no socket opened).
   */
  async showServedContext(model: string, timeoutMs = 3000): Promise<ServedContextInfo> {
    const unknown = (detail: string): ServedContextInfo => ({
      servedTokens: null, archTokens: null, pinnedTokens: null, source: "unknown", detail,
    });
    try {
      this.gateProviderCall(model);
    } catch (e) {
      if (isPolicyDenial(e)) return unknown("provider call denied by policy — served context not read");
      throw e;
    }
    try {
      if (this.cfg.kind === "local" && !this.cfg.openaiCompat) {
        const base = this.cfg.baseURL.replace(/\/v1$/, "");
        const res = await fetch(`${base}/api/show`, {
          method: "POST",
          headers: { "Content-Type": `application/json` },
          body: JSON.stringify({ model }),
          signal: AbortSignal.timeout(resolveMetadataTimeoutMs(timeoutMs, 3000)),
        });
        if (!res.ok) {
          await discardBody(res);
          return unknown(`/api/show answered HTTP ${res.status}`);
        }
        const data: unknown = await readCappedBodyJson(res).catch((e: unknown) =>
          e instanceof ProviderBodyError && e.kind === "oversize" ? "__oversize__" : null,
        );
        if (data === "__oversize__") return unknown("/api/show response exceeded the metadata body cap");
        if (data === null) return unknown("/api/show returned malformed JSON");
        return parseOllamaShowServedContext(data);
      }
      const res = await fetch(`${this.cfg.baseURL}/models`, {
        headers: { Authorization: `Bearer ${this.cfg.apiKey}`, "User-Agent": RA_USER_AGENT },
        signal: AbortSignal.timeout(resolveMetadataTimeoutMs(timeoutMs, 3000)),
      });
      if (!res.ok) {
        await discardBody(res);
        return unknown(`/v1/models answered HTTP ${res.status}`);
      }
      const data: unknown = await readCappedBodyJson(res).catch((e: unknown) =>
        e instanceof ProviderBodyError && e.kind === "oversize" ? "__oversize__" : null,
      );
      if (data === "__oversize__") return unknown("/v1/models response exceeded the metadata body cap");
      if (!data || typeof data !== "object") return unknown("/v1/models returned malformed JSON");
      const list = (data as { data?: unknown }).data;
      const entry = Array.isArray(list)
        ? list.find((m) => m && typeof m === "object" && (m as { id?: unknown }).id === model)
        : undefined;
      return parseOpenAIServedContext(entry);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return unknown(`served-context read failed: ${msg.slice(0, 120)}`);
    }
  }

  async chat(model: string, messages: ChatMessage[], opts: { maxTokens?: number; timeoutMs?: number; temperature?: number } = {}): Promise<ChatResult> {
    this.gateProviderCall(model, messages, opts.maxTokens);
    const timeoutMs = opts.timeoutMs ?? 180_000;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.cfg.baseURL}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.cfg.apiKey}`,
          "Content-Type": "application/json",
          "User-Agent": RA_USER_AGENT,
        },
        signal: ctrl.signal,
        body: JSON.stringify({
          model,
          messages: toOpenAIWireMessages(messages),
          max_tokens: opts.maxTokens,
          ...(opts.temperature != null ? { temperature: opts.temperature } : {}),
        }),
      });
      if (!res.ok) throw providerErrorFromStatus("chat", res.status, await readErrorBodyText(res), undefined, res.headers);
      const data = (await readCappedBodyJson(res, PROVIDER_CHAT_MAX_BYTES).catch((e: unknown) => {
        throw providerEmptyError(
          e instanceof ProviderBodyError && e.kind === "oversize"
            ? `chat: provider reply exceeded the chat body cap for ${model}`
            : `chat: provider returned malformed JSON for ${model} (expected a chat completion)`,
        );
      })) as {
        choices: Array<{ message: { content: string; tool_calls?: StreamToolCall[] } }>;
        model: string;
        usage?: ChatUsage;
      };
      if (!data || typeof data !== "object" || !Array.isArray(data.choices)) {
        throw providerEmptyError(`chat: malformed chat response from ${model} (no choices array)`);
      }
      const calls = new Map<number, { name: string; args: string }>();
      collectToolCalls(calls, data.choices[0]?.message?.tool_calls ?? []);
      const rawContent = data.choices[0]?.message?.content;
      return {
        content: collectedToolText(calls) || (typeof rawContent === "string" ? rawContent : ""),
        model,
        ...(data.model && data.model !== model ? { reportedModel: data.model } : {}),
        usage: data.usage ?? null,
        ...(() => { const rateLimit = parseProviderRateLimit(res.headers); return rateLimit ? { rateLimit } : {}; })(),
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes("abort") || (e as { name?: string })?.name === "TimeoutError") {
        throw providerTimeoutError("chat", timeoutMs, model);
      }
      throw wrapTransportError(e, "chat");
    } finally {
      clearTimeout(timer);
    }
  }

  async nativeChat(
    model: string,
    messages: ChatMessage[],
    opts: { timeoutMs?: number; temperature?: number; keepAlive?: string; contextTokens?: number; maxTokens?: number } = {},
  ): Promise<ChatResult> {
    if (this.cfg.kind === "cloud" || this.cfg.openaiCompat) return this.chat(model, messages, opts);
    this.gateProviderCall(model, messages, opts.maxTokens);
    const base = this.cfg.baseURL.replace(/\/v1$/, "");
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const timeoutMs = opts.timeoutMs ?? 180_000;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers,
        signal: ctrl.signal,
        body: JSON.stringify({
          model,
          messages: toNativeWireMessages(messages),
          stream: false,
          ...(opts.keepAlive ? { keep_alive: opts.keepAlive } : {}),
          ...nativeOptions(opts),
        }),
      });
      if (!res.ok) throw providerErrorFromStatus("nativeChat", res.status, await readErrorBodyText(res), undefined, res.headers);
      const data = (await readCappedBodyJson(res, PROVIDER_CHAT_MAX_BYTES).catch((e: unknown) => {
        throw providerEmptyError(
          e instanceof ProviderBodyError && e.kind === "oversize"
            ? `nativeChat: provider reply exceeded the chat body cap for ${model}`
            : `nativeChat: provider returned malformed JSON for ${model} (expected a chat reply)`,
        );
      })) as {
        message?: { content: string };
        model: string;
        prompt_eval_count?: number;
        eval_count?: number;
      };
      if (!data || typeof data !== "object" || !data.message || typeof data.message !== "object") {
        throw providerEmptyError(`nativeChat: malformed chat response from ${model} (no message object)`);
      }
      return {
        content: typeof data.message.content === "string" ? data.message.content : "",
        model,
        ...(data.model && data.model !== model ? { reportedModel: data.model } : {}),
        usage: {
          prompt_tokens: data.prompt_eval_count ?? 0,
          completion_tokens: data.eval_count ?? 0,
          total_tokens: (data.prompt_eval_count ?? 0) + (data.eval_count ?? 0),
        },
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes("abort") || msg.includes("Timeout") || (e as { name?: string })?.name === "TimeoutError") {
        throw providerTimeoutError("nativeChat", timeoutMs, model);
      }
      throw wrapTransportError(e, "nativeChat");
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Streaming chat — same contract as nativeChat, but tokens are delivered to
   * `opts.onToken` as they arrive. Native servers use /api/chat NDJSON;
   * cloud/OpenAI-compat uses /chat/completions SSE. Pure parsers above are
   * shared with the unit tests.
   */
  async nativeChatStream(model: string, messages: ChatMessage[], opts: StreamChatOptions = {}): Promise<ChatResult> {
    opts.signal?.throwIfAborted();
    if (this.cfg.kind === "cloud" || this.cfg.openaiCompat) return this.chatStream(model, messages, opts);
    this.gateProviderCall(model, messages, opts.maxTokens);
    const base = this.cfg.baseURL.replace(/\/v1$/, "");
    const timeoutMs = opts.timeoutMs ?? 180_000;
    const ka = keepAliveMs(opts.keepAlive);
    const ctrl = new AbortController();
    if (opts.signal) opts.signal.addEventListener("abort", () => ctrl.abort(), { once: true });
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let content = "";
    const calls = new Map<number, { name: string; args: string }>();
    let usage: ChatUsage | null = null;
    // P6.1: the stream's echoed model id is reported-only; the wire
    // model stays the requested id (alias gateways 400 their own echo).
    let reportedModel: string | undefined;
    try {
      const res = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: ctrl.signal,
        body: JSON.stringify({
          model,
          messages: toNativeWireMessages(messages),
          stream: true,
          ...(ka != null ? { keep_alive: ka } : {}),
          ...(opts.think != null ? { think: opts.think } : {}),
          ...nativeOptions(opts),
        }),
      });
      if (!res.ok) throw providerErrorFromStatus("nativeChatStream", res.status, await readErrorBodyText(res), undefined, res.headers);
      if (!res.body) throw providerEmptyError(`nativeChatStream: provider returned no response body for ${model}`);
      const reader = res.body.getReader();
      const guard = new StreamBounds("nativeChatStream", opts.streamIdleMs, () => ctrl.abort());
      const dec = new TextDecoder();
      let buf = "";
      // W2 stream-integrity tracking: a stream that ends without its
      // done marker is truncated — partial content must never pass
      // as a finished reply. Malformed lines are counted, not
      // silently swallowed.
      let sawDone = false;
      let malformed = 0;
      const applyLine = (line: string) => {
        const part = parseOllamaStreamLine(line);
        if (!part) {
          if (line.trim()) malformed += 1;
          return;
        }
        if (part.done) sawDone = true;
        if (part.toolCalls) collectToolCalls(calls, part.toolCalls);
        if (part.model && part.model !== model) reportedModel = part.model;
        if (part.usage) usage = part.usage;
        if (part.token) {
          content += part.token;
          opts.onToken?.(part.token);
        }
      };
      try {
        for (;;) {
          const { done, value } = await guard.read(reader);
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          guard.checkFrame(buf.length);
          for (const line of lines) {
            guard.checkFrame(line.length);
            applyLine(line);
          }
        }
      } catch (e) {
        // Apply-side throw (error frame, onToken): tear the
        // socket down now, not at the total deadline.
        guard.abandon();
        throw e;
      }
      if (buf.trim()) applyLine(buf);
      if (malformed > 0) {
        throw new ProviderError("server", `nativeChatStream: provider sent ${malformed} malformed stream line(s) for ${model} — reply refused rather than guessed at`, { endpointClass: "malformed-sse" });
      }
      const output = collectedToolText(calls) || content;
      if (!sawDone) {
        if (!output.trim()) throw providerEmptyError(`nativeChatStream: empty response from ${model} (stream ended with no content and no completion marker)`);
        throw new ProviderError("server", `nativeChatStream: stream ended before completion for ${model} (no done marker; ${output.length} chars received) — truncated reply refused`, { endpointClass: "mid-stream-disconnect" });
      }
      const rateLimit = parseProviderRateLimit(res.headers);
      return { content: output, model, ...(reportedModel ? { reportedModel } : {}), usage, ...(rateLimit ? { rateLimit } : {}) };
    } catch (e) {
      // A bare local-timeout abort carries no reason; user/run cancellations carry one.
      if (opts.signal?.aborted) throw new Error(opts.signal.reason ? String(opts.signal.reason) : `model call aborted after ${timeoutMs}ms timeout (model=${model})`);
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes("abort") || msg.includes("Timeout") || (e as { name?: string })?.name === "TimeoutError") {
        throw providerTimeoutError("nativeChatStream", timeoutMs, model);
      }
      throw wrapTransportError(e, "nativeChatStream", undefined, "stream");
    } finally {
      clearTimeout(timer);
    }
  }

  /** SSE streaming for OpenAI-compatible endpoints (Ollama Cloud, LM Studio). */
  async chatStream(model: string, messages: ChatMessage[], opts: StreamChatOptions = {}): Promise<ChatResult> {
    opts.signal?.throwIfAborted();
    this.gateProviderCall(model, messages, opts.maxTokens);
    const timeoutMs = opts.timeoutMs ?? 180_000;
    const ctrl = new AbortController();
    if (opts.signal) opts.signal.addEventListener("abort", () => ctrl.abort(), { once: true });
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const frameShapes = new Set<string>();
    let content = "";
    const calls = new Map<number, { name: string; args: string }>();
    let usage: ChatUsage | null = null;
    // P6.1: SSE frames echo the provider's canonical model name; keep
    // it reported-only so the next request still sends the served id.
    let reportedModel: string | undefined;
    try {
      const res = await fetch(`${this.cfg.baseURL}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.cfg.apiKey}`,
          "Content-Type": "application/json",
          "User-Agent": RA_USER_AGENT,
        },
        signal: ctrl.signal,
        body: JSON.stringify({
          model,
          messages: toOpenAIWireMessages(messages),
          stream: true,
          ...(opts.temperature != null ? { temperature: opts.temperature } : {}),
          ...(opts.maxTokens != null ? { max_tokens: opts.maxTokens } : {}),
          ...(opts.reasoningEffort != null ? { reasoning_effort: opts.reasoningEffort } : {}),
        }),
      });
      if (!res.ok) throw providerErrorFromStatus("chatStream", res.status, await readErrorBodyText(res), undefined, res.headers);
      if (!res.body) throw providerEmptyError(`chatStream: provider returned no response body for ${model}`);
      const reader = res.body.getReader();
      const guard = new StreamBounds("chatStream", opts.streamIdleMs, () => ctrl.abort());
      const dec = new TextDecoder();
      let buf = "";
      // W2 stream-integrity tracking: [DONE] is the completion
      // contract; a stream that closes without it is truncated, and
      // malformed data payloads are counted instead of swallowed.
      let sawDone = false;
      let malformed = 0;
      const handlePayload = (payload: string) => {
        const p = payload.trim();
        if (!p) return;
        if (p === "[DONE]") {
          sawDone = true;
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(p);
        } catch {
          malformed += 1;
          return;
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          malformed += 1;
          return;
        }
        const frame = parsed as { choices?: Array<{ delta?: Record<string, unknown>; finish_reason?: unknown }> };
        if (frameShapes.size < 64) frameShapes.add(JSON.stringify({ keys: Object.keys(frame), delta: Object.keys(frame.choices?.[0]?.delta ?? {}), finish: frame.choices?.[0]?.finish_reason })); // diagnostic set, capped
        const part = parseSSEFrame(p); // throws typed ProviderError on error frames
        if (!part) return;
        if (part.done) sawDone = true;
        if (part.toolCalls) collectToolCalls(calls, part.toolCalls);
        if (part.model && part.model !== model) reportedModel = part.model;
        if (part.usage) usage = part.usage;
        if (part.token) {
          content += part.token;
          opts.onToken?.(part.token);
        }
      };
      try {
        for (;;) {
          const { done, value } = await guard.read(reader);
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const frames = buf.split(/\r?\n\r?\n/);
          buf = frames.pop() ?? "";
          guard.checkFrame(buf.length);
          for (const frame of frames) {
            guard.checkFrame(frame.length);
            for (const line of frame.split("\n")) {
              if (!line.startsWith("data:")) continue;
              handlePayload(line.slice(5));
            }
          }
        }
      } catch (e) {
        // Apply-side throw (error frame, onToken): tear the
        // socket down now, not at the total deadline.
        guard.abandon();
        throw e;
      }
      for (const line of buf.split(/\r?\n/)) {
        if (line.startsWith("data:")) handlePayload(line.slice(5));
        else if (line.trim().startsWith("{")) handlePayload(line); // bare-JSON tail tolerance
      }
      if (malformed > 0) {
        throw new ProviderError("server", `chatStream: provider sent ${malformed} malformed SSE frame(s) for ${model} — reply refused rather than guessed at`, { endpointClass: "malformed-sse" });
      }
      const output = collectedToolText(calls) || content;
      if (!output.trim()) throw providerEmptyError(`Empty response from ${model}; type=${res.headers.get("content-type")}; pending=${buf.length}; frames=${[...frameShapes].join(";")}`);
      if (!sawDone) {
        throw new ProviderError("server", `chatStream: stream ended before completion for ${model} (no [DONE] marker; ${output.length} chars received) — truncated reply refused`, { endpointClass: "mid-stream-disconnect" });
      }
      return { content: output, model, ...(reportedModel ? { reportedModel } : {}), usage };
    } catch (e) {
      // A bare local-timeout abort carries no reason; user/run cancellations carry one.
      if (opts.signal?.aborted) throw new Error(opts.signal.reason ? String(opts.signal.reason) : `model call aborted after ${timeoutMs}ms timeout (model=${model})`);
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes("abort") || msg.includes("Timeout") || (e as { name?: string })?.name === "TimeoutError") {
        throw providerTimeoutError("chatStream", timeoutMs, model);
      }
      throw wrapTransportError(e, "chatStream", undefined, "stream");
    } finally {
      clearTimeout(timer);
    }
  }
}

const MODEL_FALLBACKS = ["qwen3.8:latest", "gemma4:12b", "gemma:latest", "gemma2:2b"];
const CLOUD_FALLBACKS = ["glm-5.2", "deepseek-v4-flash:0731", "gpt-oss:120b"];

function bareModel(configured: string): string {
  // Strip only the provider prefix (first segment): model tags themselves may
  // contain slashes (e.g. hf.co/owner/repo:Q6_K); splitting on the last slash
  // would truncate them to a tag fragment and misroute the request.
  const slash = configured.indexOf("/");
  return slash >= 0 ? configured.slice(slash + 1) : configured;
}

function isCloudModel(configured: string): boolean {
  return configured.startsWith("ollama-cloud/") || configured.startsWith("cloud/") || isClaudeModel(configured);
}


/** Small Ollama: the configured LAN box first (OLLAMA_LAN_URL), then localhost.
 * RA_LOCAL_ONLY=1 drops the hardcoded localhost fallback — for harnesses and
 * airgapped runs where an unconfigured probe must fail honestly instead of
 * finding whatever native Ollama happens to run on this Mac. */
export function smallOllamaUrls(env: Record<string, string | undefined>): string[] {
  const urls = [
    env.OLLAMA_LAN_URL ?? "http://localhost:11434",
    env.OLLAMA_LOCAL_URL ?? "http://localhost:11434",
    ...(env.RA_LOCAL_ONLY === "1" ? [] : ["http://localhost:11434"]),
  ];
  // RA_LOCAL_ONLY=1 (harness/airgap): only explicitly configured local URLs —
  // unset vars contribute nothing instead of their localhost defaults.
  if (env.RA_LOCAL_ONLY === "1") return [...new Set([env.OLLAMA_LAN_URL, env.OLLAMA_LOCAL_URL].filter(Boolean) as string[])];
  return [...new Set(urls)];
}
export async function pickOllamaEndpoint(
  env: Record<string, string | undefined>,
): Promise<OllamaClient> {
  for (const url of smallOllamaUrls(env)) {
    const client = OllamaClient.fromLocal(url);
    if (await client.probe(2000)) return client;
  }
  throw new ProviderError("unreachable", "No reachable small Ollama (tried OLLAMA_LAN_URL and localhost)", { endpointClass: "unreachable" });
}

/**
 * Auto-discover local OpenAI-compatible servers (LM Studio @1234, llama.cpp @8080).
 * Returns the first reachable client with models, or null.
 */
export async function discoverLocalOpenAI(
  env: Record<string, string | undefined>,
  urls: string[] = [
    env.LM_STUDIO_URL ?? "http://localhost:1234",
    env.LLAMACPP_URL ?? "http://localhost:8080",
  ],
): Promise<OllamaClient | null> {
  for (const url of [...new Set(urls)]) {
    const client = OllamaClient.fromOpenAI(url);
    if (await client.probe(1500)) return client;
  }
  return null;
}

export interface ProviderDef {
  name?: string;
  /** `thinking` (Anthropic only): true | number | {budget_tokens} — see anthropic.ts. */
  options?: { baseURL?: string; apiKey?: string; thinking?: unknown };
  models?: Record<string, unknown>;
  /** P6.4 identity: declared served id → real model id (fake-Claude gateways). */
  identity?: { assume?: Record<string, string> };
}

/**
 * Resolve a `provider/model` string to an OpenAI-compatible client using the
 * `provider` config block. Supports `{env:VAR}` templating for the API key and
 * baseURL. Returns null if the provider is not configured (caller falls back to Ollama).
 */
export function resolveProviderClient(
  configured: string,
  providers: Record<string, ProviderDef> | undefined,
  env: Record<string, string | undefined>,
): OllamaClient | null {
  const slash = configured.indexOf("/");
  if (slash <= 0) return null;
  const provider = configured.slice(0, slash);
  // Built-in Ollama providers are handled by the dedicated Ollama path below;
  // only resolve genuinely custom providers here (e.g. zai, anthropic, google).
  if (/^ollama/i.test(provider)) return null;
  const def = providers?.[provider];
  if (!def?.options?.baseURL) return null;
  // Expand every {env:VAR} placeholder (key or baseURL, embedded or whole).
  // A provider with an unset env placeholder is unusable, not misconfigured.
  const expandEnv = (raw: string): string | null => {
    const missing = [...raw.matchAll(/\{env:([A-Z0-9_]+)\}/g)].some((m) => !env[m[1]!]);
    if (missing) return null;
    return raw.replace(/\{env:([A-Z0-9_]+)\}/g, (_, k) => env[k]!);
  };
  const baseURL = expandEnv(def.options.baseURL);
  if (!baseURL) return null;
  const apiKey = expandEnv(def.options.apiKey ?? "") ?? "";
  const kind: "cloud" | "local" = /localhost|127\.0\.0\.1|192\.168\./.test(baseURL) ? "local" : "cloud";
  // A custom provider block IS an OpenAI-compatible endpoint by construction
  // (its baseURL is the /v1 surface). Local blocks (LM Studio, llama.cpp, a
  // LAN shim) must not take the native /api/chat path — that route exists
  // only on real Ollama servers and 404s everywhere else.
  return new OllamaClient({ baseURL, apiKey, kind, openaiCompat: true });
}

/**
 * Route by provider prefix:
 * - a configured `provider/*` (from the `provider` config block) → OpenAI-compatible client
 * - ollama-cloud/* → Ollama Cloud (BIG) with OLLAMA_API_KEY
 * - everything else → the configured LAN box (OLLAMA_LAN_URL) as small/local
 */
export async function pickClientForModel(
  configured: string,
  env: Record<string, string | undefined>,
  providers?: Record<string, ProviderDef>,
): Promise<{ client: OllamaClient; model: string }> {
  const bare = bareModel(configured);

  // Native Claude (claude/*): Anthropic is not OpenAI-compatible — the
  // dedicated AnthropicClient owns the /v1/messages protocol. Dynamic import
  // keeps the module graph acyclic (anthropic.ts extends OllamaClient).
  if (isClaudeModel(configured)) {
    const { resolveAnthropicClient } = await import("./anthropic.ts");
    const client = resolveAnthropicClient(configured, providers, env);
    if (client) {
      assertProviderCallAllowed({ baseURL: client.baseURL, kind: client.kind, model: bare });
      return { client, model: bare };
    }
    throw providerAuthError("claude/* model selected but no usable key: set ANTHROPIC_API_KEY (or provider.claude.options.apiKey)", "anthropic");
  }

  const custom = resolveProviderClient(configured, providers, env);
  if (custom) {
    // P7 M2: policy/budget denial surfaces HERE, by name, before any
    // probe — a denied provider is never contacted (OFFLINE = zero
    // external requests, probes included).
    assertProviderCallAllowed({ baseURL: custom.baseURL, kind: custom.kind, model: bare });
    try {
      await custom.probe(5000);
    } catch {
      /* key may still chat */
    }
    // P6.1: an explicit provider/model selection is a contract — the
    // served id goes on the wire verbatim. Probe results are health
    // only; substituting a "close" served id (pickModel fallbacks)
    // silently changes the model under test and 400s on alias
    // gateways whose /models list canonical names.
    return { client: custom, model: bare };
  }

  if (isCloudModel(configured)) {
    // Explicit cloud selections must not silently change models or providers.
    const client = OllamaClient.fromEnv(env);
    assertProviderCallAllowed({ baseURL: client.baseURL, kind: client.kind, model: bare });
    return { client, model: bare };
  }

  // Small / "local" = LAN qwen3.8 (OLLAMA_LAN_URL), then localhost gemma
  for (const url of smallOllamaUrls(env)) {
    const client = OllamaClient.fromLocal(url);
    if (!(await client.probe(2000))) continue;
    // Prefer the configured family on the LAN box; gemma:* only if configured
    // or the configured family is missing on this host
    if (/gemma/i.test(bare) && !client.availableModels.some((m) => /gemma/i.test(m))) {
      continue; // configured gemma but this host has none — keep probing
    }
    const model = pickModel(configured, client.availableModels);
    if (!client.availableModels.includes(model)) continue; // configured model not on this host — keep probing
    return { client, model };
  }
  // Last resort: local OpenAI-compatible servers (LM Studio, llama.cpp).
  const openai = await discoverLocalOpenAI(env);
  if (openai) {
    const model = pickModel(configured, openai.availableModels);
    return { client: openai, model };
  }
  throw new ProviderError("unreachable", "No reachable small Ollama at OLLAMA_LAN_URL (or localhost fallback)");
}

export function pickModel(
  configured: string,
  available: string[],
  fallbacks: string[] = MODEL_FALLBACKS,
): string {
  const bare = bareModel(configured);
  if (available.length === 0) return bare;
  if (available.includes(bare)) return bare;
  for (const fb of fallbacks) {
    if (available.includes(fb)) return fb;
    const match = available.find((m) => m === fb || m.startsWith(fb.split(":")[0]));
    if (match) return match;
  }
  // ponytail: no arbitrary available[0] — return the configured name and let
  // the caller fail honestly / walk its explicit fallback chain.
  return bare;
}

/**
 * Ordered fallback chain for a configured model. Same host kind only:
 * a cloud model never silently degrades to a LAN/local model (that switch is
 * an explicit user configuration decision, not an automatic fallback).
 * - cloud → other cloud models
 * - small/local → other local models
 */
/**
 * The custom provider name for a `provider/model` id backed by a
 * provider block (e.g. feverdream/*), or null for built-in lanes.
 * P6.1: gateway models are their own kind — they fall back only
 * within the same provider, never to the Ollama small path (the
 * captain's "No reachable small Ollama" bench failure).
 */
export function customProviderOf(
  configured: string,
  providers?: Record<string, ProviderDef>,
): string | null {
  const slash = configured.indexOf("/");
  if (slash <= 0) return null;
  const provider = configured.slice(0, slash);
  if (/^ollama/i.test(provider) || provider === "cloud" || isClaudeModel(configured)) return null;
  return providers?.[provider]?.options?.baseURL ? provider : null;
}

export function fallbackChain(configured: string, providers?: Record<string, ProviderDef>): string[] {
  const chain = [configured];
  const custom = customProviderOf(configured, providers);
  if (custom) {
    // Same-provider candidates from the provider's declared models
    // block; with none declared the chain is just the primary —
    // an honest failure beats a silent lane change.
    for (const id of Object.keys(providers?.[custom]?.models ?? {})) chain.push(`${custom}/${id}`);
  } else if (isCloudModel(configured)) {
    chain.push(...CLOUD_FALLBACKS.map((m) => `ollama-cloud/${m}`));
  } else {
    chain.push("ollama-lan/qwen3.8:latest", "ollama/gemma:latest");
  }
  return [...new Set(chain)];
}

export interface ModelFallbacks {
  /** Chain applied when the primary model has no specific entry. */
  default?: string[];
  /** Per-model chains; keys match configured model names (prefixed or bare). */
  models?: Record<string, string[]>;
}

/**
 * Candidate fallback models for a configured primary, in explicit order.
 * User-configured chains (config.fallbacks) win; without one, the built-in
 * same-kind chain applies. Candidates are bare model names, deduplicated,
 * with the primary removed and cross-host-kind entries skipped.
 */
export function resolveModelFallbacks(
  configured: string,
  fallbacks?: ModelFallbacks,
  providers?: Record<string, ProviderDef>,
): string[] {
  const primary = bareModel(configured);
  const custom = customProviderOf(configured, providers);
  const cloud = isCloudModel(configured);
  const explicit =
    fallbacks?.models?.[configured] ??
    fallbacks?.models?.[primary] ??
    fallbacks?.default ??
    (custom
      ? Object.keys(providers?.[custom]?.models ?? {}).map((id) => `${custom}/${id}`)
      : cloud
        ? CLOUD_FALLBACKS.map((m) => `ollama-cloud/${m}`)
        : ["ollama-lan/qwen3.8:latest", "ollama/gemma:latest"]);
  const out: string[] = [];
  for (const entry of explicit) {
    const bare = bareModel(entry);
    if (bare === primary) continue;
    if (custom) {
      // Gateway primaries fall back only within the same provider.
      if (customProviderOf(entry, providers) !== custom) continue;
    } else if (isCloudModel(entry) !== cloud) continue;
    // Keep the provider prefix: a bare "deepseek-v4-flash" downstream is
    // misclassified as a small model and lands on localhost gemma.
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}

/** Provider auth failures must fail loudly — an explicit cloud selection never falls back on a bad key. */
export function isAuthError(e: unknown): boolean {
  // Typed errors win outright (P5.6): a 401 whose body mentions "quota"
  // is still auth; a typed rate-limit is never auth. Message patterns
  // remain only for untyped legacy errors.
  const kind = providerKindOf(e);
  if (kind) return kind === "auth";
  const msg = e instanceof Error ? e.message : String(e);
  return /\b40[13]\b|unauthorized|forbidden|invalid api key|authentication/i.test(msg);
}

/**
 * The provider refused the prompt because it exceeds the model's context
 * window. This is not a provider outage: falling back to same-kind models
 * rarely helps, so the agent loop checkpoints and resumes instead (ra.78).
 */
export function isContextOverflowError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /context length|context window|context_length_exceeded|too many tokens|maximum context|prompt (?:is )?too long|exceeds (?:the )?context|input (?:is )?too large|requested tokens exceed|tokens > \d+ maximum/i.test(msg);
}

/** User cancellations (Escape, run cancel) are not provider failures. */
export function isUserCancel(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /turn cancelled|abort/i.test(msg);
}

export interface FallbackAttempt {
  configured: string;
  model: string;
  host: string;
  ms: number;
  ok: boolean;
  error?: string;
  /** Harness profile id resolved for THIS attempt's model (P4.4). */
  profileId?: string;
  /** Typed provider-error kind for failed attempts (P5.6). */
  errorKind?: import("./provider-error.ts").ProviderErrorKind;
}

/**
 * Run a chat request through the fallback chain, recording per-attempt
 * latency and host. Returns the first successful result plus the attempt log.
 * Throws if every candidate fails. `profileFor` (P4.4) resolves the harness
 * profile id per candidate so latency logs carry the profile in force —
 * the fallback model's own profile, never the primary's.
 */
export async function runWithFallback(
  configured: string,
  env: Record<string, string | undefined>,
  run: (client: OllamaClient, model: string) => Promise<ChatResult>,
  pick: (candidate: string, env: Record<string, string | undefined>) => Promise<{ client: OllamaClient; model: string }> = pickClientForModel,
  profileFor?: (candidate: string) => string | undefined,
): Promise<{ result: ChatResult; attempts: FallbackAttempt[] }> {
  const attempts: FallbackAttempt[] = [];
  let lastErr: Error | null = null;
  for (const candidate of fallbackChain(configured)) {
    const t0 = Date.now();
    try {
      const { client, model } = await pick(candidate, env);
      const result = await run(client, model);
      attempts.push({
        configured: candidate,
        model: result.model,
        host: hostTag(client.baseURL, client.kind),
        ms: Date.now() - t0,
        ok: true,
        ...(profileFor ? { profileId: profileFor(candidate) } : {}),
      });
      recordLatency(attempts[attempts.length - 1].host, attempts[attempts.length - 1].ms, true);
      return { result, attempts };
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e));
      attempts.push({
        configured: candidate,
        model: candidate,
        host: "down",
        ms: Date.now() - t0,
        ok: false,
        error: lastErr.message,
        ...(providerKindOf(lastErr) ? { errorKind: providerKindOf(lastErr) } : {}),
        ...(profileFor ? { profileId: profileFor(candidate) } : {}),
      });
    }
  }
  throw lastErr ?? new Error(`No fallback succeeded for ${configured}`);
}

function hostTag(baseURL: string, kind: "cloud" | "local"): string {
  if (kind === "cloud") return "cloud";
  const host = baseURL.replace(/^\w+:\/\//, "").split(/[/:?#]/)[0] ?? "";
  if (/^(localhost|127\.0\.0\.1)$/.test(host)) return "local";
  const m = host.match(/^\d{1,3}\.\d{1,3}\.\d{1,3}\.(\d{1,3})$/);
  if (m) return m[1]!;
  return host || "lan";
}

/**
 * Warm up a small model on the LAN box so the first real turn doesn't pay the
 * cold-load cost (~55s for a 20B model). An empty-prompt generate loads the model
 * and keeps it resident per keepAlive ("30m" default).
 */
export async function warmOllama(
  env: Record<string, string | undefined>,
  preferredModel?: string,
  keepAlive = "30m",
): Promise<{ model: string; ms: number; loaded: boolean }> {
  // Hostile config/env shapes get a named refusal, never a raw
  // TypeError echoing internals (W1-m warm/status delegates).
  if (preferredModel != null && typeof preferredModel !== "string") {
    throw new Error("warm: model must be a string (check small_model / --model)");
  }
  const configured = preferredModel ?? "ollama-lan/qwen3.8:latest";
  const picked = await pickClientForModel(configured, env && typeof env === "object" ? env : {});
  const client = picked.client;
  const model = picked.model;
  // P7 M2: warm-up is a provider call — it passes the gateway too.
  assertProviderCallAllowed({ baseURL: client.baseURL, kind: client.kind, model });
  const base = client.baseURL.replace(/\/v1$/, "");
  const ka = keepAliveMs(keepAlive);
  const t0 = Date.now();
  // Deadline PROVISIONAL 180s (chat parity; cold load ~55s observed):
  // warm previously had no deadline and buffered the reply unbounded.
  const res = await fetch(`${base}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(180_000),
    body: JSON.stringify({ model, prompt: "", keep_alive: ka ?? 1_800_000 }),
  });
  if (!res.ok) throw providerErrorFromStatus("warm", res.status, await readErrorBodyText(res), undefined, res.headers);
  // Completion read (loaded = body arrived), capped; parse errors keep
  // the old throw-on-malformed semantics via ProviderBodyError.
  await readCappedBodyJson(res);
  return { model, ms: Date.now() - t0, loaded: true };
}
