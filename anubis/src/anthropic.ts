// src/anthropic.ts — native Anthropic Messages API client (the `claude`
// cloud provider). Anthropic is NOT OpenAI-compatible: chat is
// POST /v1/messages with `x-api-key` + `anthropic-version` headers, a
// top-level `system` field, and content-block responses. AnthropicClient
// extends OllamaClient because that type is RA's universal provider
// contract — the agent loop, fallback runner and context probes all take
// OllamaClient; only the HTTP surface is overridden here.

import {
  OllamaClient,
  type ChatMessage,
  type ChatResult,
  type ChatUsage,
  type ProviderDef,
  type StreamChatOptions,
} from "./ollama.ts";
import {
  ProviderError,
  RA_USER_AGENT,
  providerEmptyError,
  providerErrorFromStatus,
  providerTimeoutError,
  wrapTransportError,
} from "./provider-error.ts";
import { ANTHROPIC_DEFAULT_MAX_TOKENS } from "./context-limits.ts";
import { parseProviderRateLimit } from "./endpoint-errors.ts";
import {
  PROVIDER_CHAT_MAX_BYTES,
  PROVIDER_STREAM_FRAME_MAX_CHARS,
  ProviderBodyError,
  readCappedBodyJson,
  readErrorBodyText,
  resolveMetadataTimeoutMs,
  StreamBounds,
} from "./provider-body.ts";
import { capRenderField, safeGet } from "./truncate.ts";
import {
  MAX_THINKING_BUDGET,
  MIN_THINKING_BUDGET,
  anthropicSentMaxTokens,
  thinkingBudgetFor,
  type AnthropicThinkingConfig,
} from "./thinking-budget.ts";

export { MIN_THINKING_BUDGET, thinkingBudgetFor, type AnthropicThinkingConfig };

export const ANTHROPIC_API_VERSION = "2023-06-01";
export const DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1";

/** Default Claude models (models.dev naming), registered by key alone. */
export const DEFAULT_ANTHROPIC_MODELS: readonly string[] = Object.freeze([
  "claude-sonnet-4-5",
  "claude-haiku-4-5",
]);

/** W1-m entry bounds (PROVISIONAL, 2026-12-26): hostile probe found the
 * pure delegates below raw-threw TypeErrors on null/junk input, junk
 * entries (null messages, bogus roles, null images/blocks) threw or
 * reached the wire, counts/chars were unbounded (1e6 messages, 5e6-char
 * content, 1e5 images, 1e6 response blocks, 5e6-char SSE token, 1e6-char
 * error echo), junk usage produced a "5-3" total, NaN/Infinity usage and
 * 1e9 temperature passed through, negative block indexes / string token
 * counts passed through, whitespace/placeholder keys counted as usable,
 * and DEFAULT_ANTHROPIC_MODELS was mutable. Now: junk degrades to the
 * empty/no-key/null shape, real entries are count/char-capped at
 * generous provisional ceilings, usage/index/temperature are sanitised
 * to their wire bands, thinking blocks are copied. Sane output is
 * byte-identical (anthropic-client suite pins it). */
export const MAX_ANTHROPIC_MESSAGES = 4096;
export const MAX_ANTHROPIC_MESSAGE_CHARS = 1_048_576;
export const MAX_ANTHROPIC_PAYLOAD_CHARS = 16_777_216;
export const MAX_ANTHROPIC_IMAGES_PER_MESSAGE = 100;
export const MAX_ANTHROPIC_IMAGE_DATA_CHARS = 16_777_216;
export const MAX_ANTHROPIC_THINKING_BLOCKS = 1024;
export const MAX_ANTHROPIC_RESPONSE_BLOCKS = 4096;
const MAX_ANTHROPIC_KEY_CHARS = 8192;
const MAX_ANTHROPIC_URL_CHARS = 8192;
const MAX_ANTHROPIC_MODEL_CHARS = 512;
const MAX_ANTHROPIC_USAGE_TOKENS = 100_000_000;
const MAX_ANTHROPIC_BLOCK_INDEX = 100_000;

/** Bounded real string or null (hostile getters read as junk). */
function boundedStr(v: unknown, max: number): string | null {
  return typeof v === "string" ? v.slice(0, max) : null;
}

/** A usable API key: real string, trimmed, bounded, not a placeholder. */
function usableKey(v: unknown): string | null {
  if (typeof v !== "string" || v.length > MAX_ANTHROPIC_KEY_CHARS) return null;
  const k = v.trim();
  return k && k !== "sk-ant-" && k !== "sk-ant-..." ? k : null;
}

/** Sanitised token count: finite, non-negative, floored, clamped. */
function usageTokens(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0
    ? Math.min(Math.floor(v), MAX_ANTHROPIC_USAGE_TOKENS)
    : null;
}

/** A raw /v1/messages content block (thinking blocks are passed through opaquely). */
export type AnthropicContentBlock = { type: string; [k: string]: unknown };

/** max_tokens is REQUIRED on every Messages request; the sent value
 * follows anthropicSentMaxTokens (thinking-budget.ts). */
export { ANTHROPIC_DEFAULT_MAX_TOKENS };

/** A usable key: set and not the .env.example placeholder. */
export function hasAnthropicKey(env: Record<string, string | undefined>): boolean {
  return usableKey(safeGet(env, "ANTHROPIC_API_KEY")) !== null;
}

/** Expand `{env:VAR}` placeholders (same rule as resolveProviderClient). */
function expandEnv(raw: unknown, env: Record<string, string | undefined>): string | null {
  if (typeof raw !== "string" || !raw || raw.length > MAX_ANTHROPIC_URL_CHARS) return null;
  const lookup = (k: string): string | null => {
    const v = safeGet(env, k);
    return typeof v === "string" && v ? v : null;
  };
  const missing = [...raw.matchAll(/\{env:([A-Z0-9_]+)\}/g)].some((m) => lookup(m[1]!) === null);
  if (missing) return null;
  return raw.replace(/\{env:([A-Z0-9_]+)\}/g, (_, k) => lookup(k)!);
}

/**
 * Map RA chat messages onto the Anthropic Messages shape (pure, unit-tested):
 * system messages collapse into the top-level `system` field, consecutive
 * same-role turns merge (roles must alternate), empty contents drop (the API
 * rejects empty text blocks), and a user-first transcript is guaranteed.
 *
 * `thinkingBlocks` (from AnthropicClient's store): raw thinking blocks that
 * must ride along when their assistant answer is re-sent on a later call
 * (Anthropic requires preserving thinking blocks during tool use within a
 * turn). Keyed by exact answer text; blocks are re-emitted in stream order
 * BEFORE the answer's text block, interleaved text+thinking answers keep
 * their relative block order, and redacted_thinking passes through opaquely.
 */
export function toAnthropicPayload(
  messages: ChatMessage[],
  thinkingBlocks?: ReadonlyMap<string, AnthropicContentBlock[]>,
): { system?: string; messages: Array<{ role: "user" | "assistant"; content: string | AnthropicContentBlock[] }> } {
  // W1-m: only real entries ride — object with a known role and real
  // string content (junk content reads as empty, so the empty-drop rule
  // below applies); count/char caps bound hostile transcripts.
  const entries: Array<{ role: string; content: string; images: unknown }> = [];
  try {
    if (Array.isArray(messages)) {
      for (const m of messages.slice(0, MAX_ANTHROPIC_MESSAGES)) {
        const role = safeGet(m, "role");
        if (role !== "system" && role !== "user" && role !== "assistant") continue;
        const content = boundedStr(safeGet(m, "content"), MAX_ANTHROPIC_MESSAGE_CHARS) ?? "";
        entries.push({ role, content, images: safeGet(m, "images") });
      }
    }
  } catch { /* hostile proxy: unreadable = empty transcript */ }
  const systemJoined = entries.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const system = systemJoined.slice(0, MAX_ANTHROPIC_MESSAGE_CHARS) || undefined;
  const out: Array<{ role: "user" | "assistant"; content: string | AnthropicContentBlock[] }> = [];
  let payloadChars = 0;
  for (const m of entries) {
    const imageBlocks: AnthropicContentBlock[] = [];
    try {
      if (Array.isArray(m.images)) {
        for (const img of m.images.slice(0, MAX_ANTHROPIC_IMAGES_PER_MESSAGE)) {
          const mime = boundedStr(safeGet(img, "mime"), 128)?.trim();
          const data = safeGet(img, "dataBase64");
          if (!mime || typeof data !== "string" || !data || data.length > MAX_ANTHROPIC_IMAGE_DATA_CHARS) continue;
          imageBlocks.push({ type: "image", source: { type: "base64", media_type: mime, data } });
        }
      }
    } catch { /* hostile images list: no image blocks */ }
    // Empty text drops (API rejects empty text blocks) — unless the turn
    // carries attached images, which are content on their own (W1-M4).
    if (m.role === "system" || (!m.content.trim() && !imageBlocks.length)) continue;
    if (payloadChars >= MAX_ANTHROPIC_PAYLOAD_CHARS) break;
    const content = m.content.slice(0, MAX_ANTHROPIC_PAYLOAD_CHARS - payloadChars);
    payloadChars += content.length;
    // Interleaved thinking: raw blocks (thinking/redacted, stream order)
    // replace the assistant string — the text becomes a trailing text block.
    let raw: AnthropicContentBlock[] | undefined;
    if (m.role === "assistant" && thinkingBlocks && typeof thinkingBlocks.get === "function") {
      try {
        const stored = thinkingBlocks.get(m.content);
        if (Array.isArray(stored)) {
          raw = stored.slice(0, MAX_ANTHROPIC_THINKING_BLOCKS)
            .filter((b) => b && typeof b === "object" && typeof safeGet(b, "type") === "string")
            .map((b) => {
              const copy: AnthropicContentBlock = { ...b };
              for (const f of ["thinking", "signature", "data"]) {
                if (typeof copy[f] === "string") copy[f] = (copy[f] as string).slice(0, MAX_ANTHROPIC_MESSAGE_CHARS);
              }
              return copy;
            });
          if (!raw.length) raw = undefined;
        }
      } catch { raw = undefined; }
    }
    const blockContent = raw
      ? [...raw, { type: "text", text: content } as AnthropicContentBlock]
      : imageBlocks.length
        ? [...imageBlocks, ...(content.trim() ? [{ type: "text", text: content } as AnthropicContentBlock] : [])]
        : (content as string | AnthropicContentBlock[]);
    const last = out[out.length - 1];
    if (last && last.role === m.role) {
      last.content = typeof last.content === "string" && typeof blockContent === "string"
        ? `${last.content}\n\n${blockContent}`
        : [...(typeof last.content === "string" ? [{ type: "text", text: last.content } as AnthropicContentBlock] : last.content),
           ...(typeof blockContent === "string" ? [{ type: "text", text: blockContent } as AnthropicContentBlock] : blockContent)];
    } else out.push({ role: m.role as "user" | "assistant", content: blockContent });
  }
  // ponytail: the API demands a user-first alternating transcript; a neutral
  // nudge turn is enough for RA's tool-loop histories, which otherwise
  // alternate naturally — no full conversation-repair pass.
  if (!out.length || out[0].role !== "user") out.unshift({ role: "user", content: "(continue)" });
  return { system, messages: out };
}

/** Fail fast on budgets the Messages API would reject anyway (>= 1024, < max_tokens). */
export function validateThinkingBudget(budget: number, maxTokens: number, source: string): void {
  // W1-m: junk budget/source still fail BY NAME — never a raw TypeError
  // from interpolating a Symbol, never a megabyte source echo.
  const src = boundedStr(source, 256)?.trim() || "unknown source";
  const got = typeof budget === "number" ? String(budget) : typeof budget;
  if (!Number.isInteger(budget) || budget < MIN_THINKING_BUDGET) {
    throw new Error(`anthropic thinking budget_tokens must be an integer >= ${MIN_THINKING_BUDGET} (got ${got}; ${src})`);
  }
  if (budget > MAX_THINKING_BUDGET) {
    throw new Error(`anthropic thinking budget_tokens (${budget}) exceeds the ${MAX_THINKING_BUDGET} ceiling — ${src}`);
  }
  if (typeof maxTokens !== "number" || !Number.isFinite(maxTokens) || budget >= maxTokens) {
    const cap = typeof maxTokens === "number" ? String(maxTokens) : typeof maxTokens;
    throw new Error(`anthropic thinking budget_tokens (${budget}) must be < max_tokens (${cap}); raise maxTokens — ${src}`);
  }
}

export interface AnthropicRequest {
  url: string;
  headers: Record<string, string>;
  body: {
    model: string;
    max_tokens: number;
    messages: Array<{ role: "user" | "assistant"; content: string | AnthropicContentBlock[] }>;
    system?: string;
    temperature?: number;
    stream?: boolean;
    thinking?: { type: "enabled"; budget_tokens: number };
  };
}

/** Build a /v1/messages request (pure, unit-tested). */
export function buildAnthropicRequest(
  baseURL: string,
  apiKey: string,
  model: string,
  messages: ChatMessage[],
  opts: { temperature?: number; maxTokens?: number; stream?: boolean; thinkingBudget?: number; thinkingBlocks?: ReadonlyMap<string, AnthropicContentBlock[]> } = {},
): AnthropicRequest {
  const thinkingBlocks = safeGet(opts, "thinkingBlocks") as
    ReadonlyMap<string, AnthropicContentBlock[]> | undefined;
  const { system, messages: mapped } = toAnthropicPayload(messages, thinkingBlocks);
  // Companion rule (thinking-budget.ts): explicit cap verbatim, else a
  // valid thinking budget + default headroom, else the client default.
  const max_tokens = anthropicSentMaxTokens(opts && typeof opts === "object" ? opts : {});
  const base = boundedStr(baseURL, MAX_ANTHROPIC_URL_CHARS)?.trim().replace(/\/$/, "")
    || DEFAULT_ANTHROPIC_BASE_URL;
  const temperature = safeGet(opts, "temperature");
  const thinkingBudget = safeGet(opts, "thinkingBudget");
  return {
    url: `${base}/messages`,
    headers: {
      "x-api-key": boundedStr(apiKey, MAX_ANTHROPIC_KEY_CHARS) ?? "",
      "anthropic-version": ANTHROPIC_API_VERSION,
      "Content-Type": "application/json",
      "User-Agent": RA_USER_AGENT,
    },
    body: {
      model: boundedStr(model, MAX_ANTHROPIC_MODEL_CHARS) ?? "",
      max_tokens,
      ...(system ? { system } : {}),
      messages: mapped,
      // Anthropic temperature band is 0..1; junk omits, out-of-band clamps.
      ...(typeof temperature === "number" && Number.isFinite(temperature)
        ? { temperature: Math.min(1, Math.max(0, temperature)) }
        : {}),
      ...(safeGet(opts, "stream") === true ? { stream: true } : {}),
      ...(thinkingBudget != null
        ? (validateThinkingBudget(thinkingBudget as number, max_tokens, "chat call"),
           { thinking: { type: "enabled" as const, budget_tokens: thinkingBudget as number } })
        : {}),
    },
  };
}

export interface AnthropicMessagesResponse {
  content?: Array<{ type?: string; text?: string; thinking?: string }>;
  model?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
  stop_reason?: string | null;
  error?: { type?: string; message?: string };
}

/** Tag bare model id with the native claude provider prefix for pricing. */
function claudeModelId(requestedModel: string): string {
  const id = boundedStr(requestedModel, MAX_ANTHROPIC_MODEL_CHARS)?.trim() || "unknown";
  return id.includes("/") ? id : `claude/${id}`;
}

/** Map a non-streaming /v1/messages response onto RA's ChatResult (pure). */
export function mapAnthropicResponse(data: AnthropicMessagesResponse, requestedModel: string): ChatResult {
  const rawBlocks = safeGet(data, "content");
  const blocks = (Array.isArray(rawBlocks) ? rawBlocks.slice(0, MAX_ANTHROPIC_RESPONSE_BLOCKS) : [])
    .filter((b) => b && typeof b === "object");
  const joinField = (type: string, field: string): string => blocks
    .filter((b) => safeGet(b, "type") === type && typeof safeGet(b, field) === "string")
    .map((b) => (safeGet(b, field) as string).slice(0, MAX_ANTHROPIC_MESSAGE_CHARS))
    .join("")
    .slice(0, MAX_ANTHROPIC_PAYLOAD_CHARS);
  const content = joinField("text", "text");
  // Thinking stays a distinct channel — never concatenated into the answer.
  const thinking = joinField("thinking", "thinking");
  const u = safeGet(data, "usage");
  const input = usageTokens(safeGet(u, "input_tokens"));
  const output = usageTokens(safeGet(u, "output_tokens"));
  return {
    content,
    ...(thinking ? { thinking } : {}),
    // The API echoes a dated snapshot id (claude-sonnet-4-5-2025…); keying
    // usage/cost on the requested id keeps the price + usage tables matching.
    model: claudeModelId(requestedModel),
    usage:
      input !== null || output !== null
        ? {
            prompt_tokens: input ?? 0,
            completion_tokens: output ?? 0,
            total_tokens: (input ?? 0) + (output ?? 0),
          }
        : null,
  };
}

export interface AnthropicStreamPart {
  token: string;
  done: boolean;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  /**
   * Thinking-channel text delta (extended thinking) — kept separate from
   * `token` so thinking never streams into the visible answer.
   */
  thinking?: string;
  /** signature_delta payload for the open thinking block (opaque, not displayed). */
  signature?: string;
  /**
   * content-block index this delta/start belongs to (block assembly), absent
   * on message-level events.
   */
  blockIndex?: number;
  /** content_block_start block type, thinking kinds only (others stay null). */
  blockKind?: "thinking" | "redacted_thinking";
  /** Whole content_block object from content_block_start (redacted passthrough). */
  blockRaw?: AnthropicContentBlock;
  /** content_block_stop for the given index — seals the block record. */
  blockDone?: boolean;
}

/**
 * Parse one SSE data payload from a /v1/messages stream (pure, unit-tested;
 * same contract as parseSSEFrame: null for blank/unknown events, throws on
 * provider error events).
 * ponytail: thinking signatures are passed through as opaque strings — no
 * cryptographic verification; the API rejects tampered blocks on re-send.
 */
export function parseAnthropicEvent(data: string): AnthropicStreamPart | null {
  if (typeof data !== "string" || data.length > PROVIDER_STREAM_FRAME_MAX_CHARS) return null;
  const d = data.trim();
  if (!d || d === "[DONE]") return null;
  let j: {
    type?: string;
    index?: number;
    message?: { model?: string; usage?: { input_tokens?: number } };
    content_block?: AnthropicContentBlock;
    delta?: { type?: string; text?: string; thinking?: string; signature?: string };
    usage?: { output_tokens?: number };
    error?: { message?: string } | string;
  };
  try {
    j = JSON.parse(d);
  } catch {
    return null;
  }
  if (!j || typeof j !== "object" || Array.isArray(j)) return null;
  if (j.error) {
    const raw = typeof j.error === "string" ? j.error : (j.error.message ?? JSON.stringify(j.error));
    throw new ProviderError("server", `Provider stream error: ${capRenderField(raw, 8192)}`, { provider: "anthropic" });
  }
  // W1-m: wire fields sanitised to their bands — junk index/token counts
  // read as absent, junk delta text as empty, never passed through raw.
  const index = typeof j.index === "number" && Number.isInteger(j.index)
    && j.index >= 0 && j.index <= MAX_ANTHROPIC_BLOCK_INDEX ? j.index : undefined;
  const deltaText = (v: unknown): string => (typeof v === "string" ? v : "");
  switch (j.type) {
    case "content_block_delta":
      if (j.delta?.type === "thinking_delta") return { token: "", done: false, blockIndex: index, thinking: deltaText(j.delta.thinking) };
      if (j.delta?.type === "signature_delta") return { token: "", done: false, blockIndex: index, signature: deltaText(j.delta.signature) };
      return { token: j.delta?.type === "text_delta" ? deltaText(j.delta.text) : "", done: false, blockIndex: index };
    case "content_block_start": {
      const t = j.content_block?.type;
      if (t === "thinking") return { token: "", done: false, blockIndex: index, blockKind: "thinking" };
      if (t === "redacted_thinking") return { token: "", done: false, blockIndex: index, blockKind: "redacted_thinking", blockRaw: { ...j.content_block } };
      return null;
    }
    case "content_block_stop":
      return { token: "", done: false, blockIndex: index, blockDone: true };
    case "message_start":
      return {
        token: "", done: false,
        model: boundedStr(j.message?.model, MAX_ANTHROPIC_MODEL_CHARS) ?? undefined,
        inputTokens: usageTokens(j.message?.usage?.input_tokens) ?? undefined,
      };
    case "message_delta":
      return { token: "", done: false, outputTokens: usageTokens(j.usage?.output_tokens) ?? undefined };
    case "message_stop":
      return { token: "", done: true };
    default:
      return null; // ping, content_block_stop, …
  }
}

export class AnthropicClient extends OllamaClient {
  // The parent keeps `cfg` private; keep our own copy for header building.
  // providerDef rides along for thinking config (models.<model>.thinking /
  // options.thinking) — optional, tests construct bare clients.
  private providerDef?: ProviderDef;
  constructor(private acfg: { baseURL: string; apiKey: string; providerDef?: ProviderDef }) {
    // W1-m: junk config degrades to defaults instead of poisoning every
    // later header/URL build; sane config passes through verbatim.
    const baseURL = boundedStr(safeGet(acfg, "baseURL"), MAX_ANTHROPIC_URL_CHARS)?.trim()
      || DEFAULT_ANTHROPIC_BASE_URL;
    const apiKey = boundedStr(safeGet(acfg, "apiKey"), MAX_ANTHROPIC_KEY_CHARS) ?? "";
    super({ baseURL, apiKey, kind: "cloud" });
    this.acfg = { baseURL, apiKey, providerDef: acfg?.providerDef };
    this.providerDef = acfg?.providerDef;
  }

  /**
   * Raw thinking blocks per assistant answer, keyed by exact answer text —
   * the multi-turn preservation store. When the SAME answer text comes back as
   * an assistant message on the next call (RA's tool loop re-sends the
   * assistant turn verbatim after a tool result), its thinking blocks are
   * re-emitted ahead of the text block, as Anthropic's tool-use contract
   * requires. Entries live for the client's life (one session/agent run).
   * ponytail: text-keyed lookup means an identical answer from a DIFFERENT
   * reasoning run re-sends stale thinking — harmless (blocks are advisory
   * context) and rare; a message-identity store is the upgrade if Anthropic
   * ever rejects it. No eviction — bounded by turns per run.
   */
  private thinkingBlocks = new Map<string, AnthropicContentBlock[]>();

  /** Effective thinking budget: per-call override > model entry > provider option. */
  thinkingBudgetFor(model: string, override?: number): AnthropicThinkingConfig | null {
    if (override != null) return { budgetTokens: override, source: "call option thinkingBudget" };
    return thinkingBudgetFor(model, this.providerDef);
  }

  /**
   * Key resolution: provider config apiKey (with {env:VAR} templating) wins,
   * then ANTHROPIC_API_KEY. Returns null when no usable key exists — callers
   * treat that as "provider not configured".
   */
  static fromEnv(env: Record<string, string | undefined>, def?: ProviderDef): AnthropicClient | null {
    const options = safeGet(def, "options");
    const apiKey = usableKey(expandEnv(safeGet(options, "apiKey"), env))
      ?? usableKey(safeGet(env, "ANTHROPIC_API_KEY"));
    if (!apiKey) return null;
    const envBase = safeGet(env, "ANTHROPIC_BASE_URL");
    const baseURL = (expandEnv(safeGet(options, "baseURL"), env)
      ?? (typeof envBase === "string" && envBase.trim() ? envBase : null)
      ?? DEFAULT_ANTHROPIC_BASE_URL).slice(0, MAX_ANTHROPIC_URL_CHARS);
    return new AnthropicClient({ baseURL: baseURL.replace(/\/$/, ""), apiKey, providerDef: def });
  }

  private headers(): Record<string, string> {
    return {
      "x-api-key": this.acfg.apiKey,
      "anthropic-version": ANTHROPIC_API_VERSION,
      "Content-Type": "application/json",
      "User-Agent": RA_USER_AGENT,
    };
  }

  /** Anthropic's /v1/models answers the OpenAI {data:[{id}]} shape. */
  async listModels(timeoutMs = 5000): Promise<string[]> {
    this.gateProviderCall("(list)");
    let res: Response;
    try {
      res = await fetch(`${this.baseURL}/models`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(resolveMetadataTimeoutMs(timeoutMs, 5000)),
      });
    } catch (e) {
      throw wrapTransportError(e, "listModels", "anthropic");
    }
    if (!res.ok) throw providerErrorFromStatus("listModels", res.status, await readErrorBodyText(res), "anthropic", res.headers);
    const data = (await readCappedBodyJson(res).catch((e: unknown) => {
      throw providerEmptyError(
        e instanceof ProviderBodyError && e.kind === "oversize"
          ? "listModels: provider model list exceeded the metadata body cap"
          : "listModels: provider returned malformed JSON (expected a model list)",
        "anthropic",
      );
    })) as { data?: Array<{ id: string }> };
    return (Array.isArray(data?.data) ? data.data : [])
      .map((m) => m?.id)
      .filter((id): id is string => typeof id === "string");
  }

  /** No live context probe endpoint — the static table (claude → 200k) is it. */
  async showContext(_model: string, _timeoutMs = 3000): Promise<number | null> {
    return null;
  }

  async chat(
    model: string,
    messages: ChatMessage[],
    opts: { maxTokens?: number; timeoutMs?: number; temperature?: number; thinkingBudget?: number; stripReasoningHistory?: boolean } = {},
  ): Promise<ChatResult> {
    const thinking = this.thinkingBudgetFor(model, opts.thinkingBudget);
    // Budget gate sees the cap actually sent (companion included).
    const sentMaxTokens = anthropicSentMaxTokens({ maxTokens: opts.maxTokens, thinkingBudget: thinking?.budgetTokens });
    this.gateProviderCall(model, messages, sentMaxTokens);
    const timeoutMs = opts.timeoutMs ?? 180_000;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const req = buildAnthropicRequest(this.acfg.baseURL, this.acfg.apiKey, model, messages, {
        ...opts,
        ...(thinking ? { thinkingBudget: thinking.budgetTokens } : {}),
        // P11.3 strip arm: stored thinking blocks stay out of history.
        thinkingBlocks: opts.stripReasoningHistory ? undefined : this.thinkingBlocks,
      });
      const res = await fetch(req.url, {
        method: "POST",
        headers: req.headers,
        signal: ctrl.signal,
        body: JSON.stringify(req.body),
      });
      if (!res.ok) throw providerErrorFromStatus("anthropic chat", res.status, await readErrorBodyText(res), "anthropic", res.headers);
      const data = (await readCappedBodyJson(res, PROVIDER_CHAT_MAX_BYTES).catch((e: unknown) => {
        throw providerEmptyError(
          e instanceof ProviderBodyError && e.kind === "oversize"
            ? `anthropic chat: provider reply exceeded the chat body cap for ${model}`
            : `anthropic chat: provider returned malformed JSON for ${model} (expected a messages reply)`,
          "anthropic",
        );
      })) as AnthropicMessagesResponse;
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw providerEmptyError(`anthropic chat: malformed messages response from ${model} (not a JSON object)`, "anthropic");
      }
      if (data.error) throw new ProviderError("server", `anthropic chat: ${data.error.message ?? data.error.type}`, { provider: "anthropic" });
      const rateLimit = parseProviderRateLimit(res.headers);
      return { ...mapAnthropicResponse(data, model), ...(rateLimit ? { rateLimit } : {}) };
    } catch (e) {
      throw this.wrapError(e, "chat", timeoutMs, model);
    } finally {
      clearTimeout(timer);
    }
  }

  /** SSE streaming over /v1/messages — same contract as OllamaClient streams.
   * Extended thinking: `thinking` blocks stream into result.thinking (kept
   * separate from `content`); the raw signed blocks are stored for re-emission
   * on the tool-result follow-up turn (Anthropic requires thinking blocks be
   * preserved during tool use within a turn).
   * ponytail: native Anthropic tool_use blocks are not mapped — RA's tool
   * grammar is text-based (normalizeToolText), which Claude follows from the
   * system prompt; wire content_block tool deltas in only if agent prompts
   * ever adopt Anthropic-native tool schemas. */
  async nativeChatStream(model: string, messages: ChatMessage[], opts: StreamChatOptions = {}): Promise<ChatResult> {
    opts.signal?.throwIfAborted();
    const thinking = this.thinkingBudgetFor(model, opts.thinkingBudget);
    // Budget gate sees the cap actually sent (companion included).
    const sentMaxTokens = anthropicSentMaxTokens({ maxTokens: opts.maxTokens, thinkingBudget: thinking?.budgetTokens });
    this.gateProviderCall(model, messages, sentMaxTokens);
    const timeoutMs = opts.timeoutMs ?? 180_000;
    const ctrl = new AbortController();
    if (opts.signal) opts.signal.addEventListener("abort", () => ctrl.abort(), { once: true });
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let content = "";
    let thinkingText = "";
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    // Raw block assembly: per content-block index while streaming — { kind,
    // text, signature } — sealed at content_block_stop into raw wire blocks.
    const blocks = new Map<number, { kind: "text" | "thinking" | "redacted_thinking"; text: string; signature?: string; raw?: AnthropicContentBlock }>();
    try {
      const req = buildAnthropicRequest(this.acfg.baseURL, this.acfg.apiKey, model, messages, {
        ...opts,
        stream: true,
        ...(thinking ? { thinkingBudget: thinking.budgetTokens } : {}),
        // P11.3 strip arm: stored thinking blocks stay out of history.
        thinkingBlocks: opts.stripReasoningHistory ? undefined : this.thinkingBlocks,
      });
      const res = await fetch(req.url, {
        method: "POST",
        headers: req.headers,
        signal: ctrl.signal,
        body: JSON.stringify(req.body),
      });
      if (!res.ok) throw providerErrorFromStatus("anthropic chatStream", res.status, await readErrorBodyText(res), "anthropic", res.headers);
      if (!res.body) throw providerEmptyError(`anthropic chatStream: provider returned no response body for ${model}`, "anthropic");
      const reader = res.body.getReader();
      const guard = new StreamBounds("anthropic chatStream", opts.streamIdleMs, () => ctrl.abort());
      const dec = new TextDecoder();
      let buf = "";
      // W2 stream-integrity: message_stop is the completion contract;
      // malformed data payloads are counted, never swallowed.
      let sawDone = false;
      let malformed = 0;
      const apply = (line: string) => {
        if (!line.startsWith("data:")) return;
        const payload = line.slice(5).trim();
        if (payload && payload !== "[DONE]") {
          try {
            const parsed: unknown = JSON.parse(payload);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) malformed += 1;
          } catch {
            malformed += 1;
            return;
          }
        }
        const part = parseAnthropicEvent(line.slice(5));
        if (!part) return;
        if (part.done) sawDone = true;
        if (part.inputTokens != null) inputTokens = part.inputTokens;
        if (part.outputTokens != null) outputTokens = part.outputTokens;
        // -- content-block assembly (extended thinking) --
        const idx = part.blockIndex;
        if (idx != null && part.blockKind) {
          blocks.set(idx, { kind: part.blockKind, text: "", ...(part.blockRaw ? { raw: part.blockRaw } : {}) });
        } else if (idx != null) {
          const rec = blocks.get(idx);
          if (rec) {
            if (part.thinking) rec.text += part.thinking;
            if (part.signature) rec.signature = (rec.signature ?? "") + part.signature;
          }
          if (part.blockDone && rec && !rec.raw) {
            // Seal accumulated thinking into the raw wire shape; signatures
            // are opaque (ponytail: never verified, re-sent verbatim). An
            // empty thinking block (malformed stream) is dropped — the API
            // rejects empty thinking blocks on re-send.
            if (rec.kind === "thinking" && rec.text) rec.raw = { type: "thinking", thinking: rec.text, ...(rec.signature ? { signature: rec.signature } : {}) };
            // redacted blocks keep their blockRaw verbatim; text blocks need
            // no raw (the answer string re-emits as the text block).
          }
        }
        if (part.thinking != null) {
          thinkingText += part.thinking;
          opts.onToken?.(part.thinking);
        }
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
            for (const line of frame.split(/\r?\n/)) apply(line);
          }
        }
      } catch (e) {
        // Apply-side throw (error frame, onToken): tear the
        // socket down now, not at the total deadline.
        guard.abandon();
        throw e;
      }
      for (const line of buf.split(/\r?\n/)) apply(line); // tail without trailing blank line
      if (malformed > 0) {
        throw new ProviderError("server", `anthropic chatStream: provider sent ${malformed} malformed SSE frame(s) for ${model} — reply refused rather than guessed at`, { provider: "anthropic" });
      }
      if (!content.trim()) {
        throw providerEmptyError(`Empty response from ${model} (anthropic); type=${res.headers.get("content-type")}`, "anthropic");
      }
      if (!sawDone) {
        throw new ProviderError("server", `anthropic chatStream: stream ended before completion for ${model} (no message_stop; ${content.length} chars received) — truncated reply refused`, { provider: "anthropic" });
      }
      // Preserve thinking blocks for the tool-result follow-up turn: store
      // the raw blocks (in stream order) keyed by the answer they accompany.
      const rawThinking = [...blocks.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, rec]) => (rec.kind === "text" ? null : rec.raw))
        .filter((b): b is AnthropicContentBlock => b != null);
      // P11.3 strip arm: do not store either — a later keep-arm call
      // on this client must not resurrect stripped reasoning.
      if (rawThinking.length && !opts.stripReasoningHistory) this.thinkingBlocks.set(content, rawThinking);
      const usage: ChatUsage | null =
        inputTokens != null || outputTokens != null
          ? {
              prompt_tokens: inputTokens ?? 0,
              completion_tokens: outputTokens ?? 0,
              total_tokens: (inputTokens ?? 0) + (outputTokens ?? 0),
            }
          : null;
      const rateLimit = parseProviderRateLimit(res.headers);
      return {
        content,
        ...(thinkingText ? { thinking: thinkingText } : {}),
        model: claudeModelId(model),
        usage,
        ...(rateLimit ? { rateLimit } : {}),
      };
    } catch (e) {
      // A bare local-timeout abort carries no reason; user/run cancellations carry one.
      if (opts.signal?.aborted) {
        throw new Error(opts.signal.reason ? String(opts.signal.reason) : `model call aborted after ${timeoutMs}ms timeout (model=${model})`);
      }
      throw this.wrapError(e, "chatStream", timeoutMs, model);
    } finally {
      clearTimeout(timer);
    }
  }

  async chatStream(model: string, messages: ChatMessage[], opts: StreamChatOptions = {}): Promise<ChatResult> {
    return this.nativeChatStream(model, messages, opts);
  }

  private wrapError(e: unknown, what: string, timeoutMs: number, model: string): Error {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes("abort") || msg.includes("Timeout") || (e as { name?: string })?.name === "TimeoutError") {
      return providerTimeoutError(`anthropic ${what}`, timeoutMs, model, "anthropic");
    }
    const wrapped = wrapTransportError(e, `anthropic ${what}`, "anthropic", /stream/i.test(what) ? "stream" : "connect");
    return wrapped instanceof Error ? wrapped : new Error(msg);
  }
}

/**
 * Resolve a `claude/*` or `anthropic/*` model id to a native client using
 * the provider config block when present, else ANTHROPIC_API_KEY. Returns
 * null when the id is not a Claude id or no usable key exists.
 */
export function resolveAnthropicClient(
  configured: string,
  providers: Record<string, ProviderDef> | undefined,
  env: Record<string, string | undefined>,
): AnthropicClient | null {
  if (typeof configured !== "string" || configured.length > MAX_ANTHROPIC_MODEL_CHARS) return null;
  const slash = configured.indexOf("/");
  if (slash <= 0) return null;
  const provider = configured.slice(0, slash).toLowerCase();
  if (provider !== "claude" && provider !== "anthropic") return null;
  const def = providers && typeof providers === "object" ? safeGet(providers, provider) : undefined;
  return AnthropicClient.fromEnv(env, def as ProviderDef | undefined);
}
