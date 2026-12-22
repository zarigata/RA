// endpoint-errors.ts — endpoint failure taxonomy (P10.6c).
//
// The coarse ProviderError kind (provider-error.ts) drives retry /
// fallback / exit-code decisions and is UNCHANGED by this module.
// This is the fine-grained, user-facing layer: every endpoint
// failure gets a named class, a plain message, a suggested action,
// and an advisory retryable flag for THIS endpoint (quota-exhausted
// is not retryable here even though the coarse rate-limit kind may
// fail over — surfacing only, never a silent provider/model switch).
//
// Pure classifier over (status, headers, error name/code/message,
// phase) so the whole matrix is mock-testable offline. Messages are
// static templates: no keys, no hosts, no URLs ever interpolated.
// Provider-supplied detail passes scrubEndpointText (key shapes,
// URLs, host:port, control chars stripped; hard length cap).

import { capRenderField } from "./truncate.ts";

export type EndpointFailureClass =
  | "not-configured"
  | "dns"
  | "tls"
  | "unreachable"
  | "auth-401"
  | "forbidden-403"
  | "not-found-404"
  | "rate-limited-429"
  | "server-5xx"
  | "timeout"
  | "malformed-json"
  | "malformed-sse"
  | "mid-stream-disconnect"
  | "context-overflow"
  | "quota-exhausted"
  | "cancelled"
  | "unknown";

export const ENDPOINT_FAILURE_CLASSES: readonly EndpointFailureClass[] = [
  "not-configured", "dns", "tls", "unreachable", "auth-401",
  "forbidden-403", "not-found-404", "rate-limited-429", "server-5xx",
  "timeout", "malformed-json", "malformed-sse", "mid-stream-disconnect",
  "context-overflow", "quota-exhausted", "cancelled", "unknown",
] as const;

export type EndpointPhase = "config" | "connect" | "request" | "stream" | "tool" | "parse";

/** Header bag accepted by the hint parser (fetch Headers or a record). */
export type EndpointHeaderBag = { get(name: string): string | null } | Record<string, string | undefined>;

export interface EndpointFailureInput {
  status?: number;
  headers?: EndpointHeaderBag;
  errorName?: string;
  /** Transport code (ENOTFOUND, ECONNRESET, CERT_HAS_EXPIRED, …); cause codes included by caller. */
  errorCode?: string;
  message?: string;
  /** Raw provider body text (classified + scrubbed, never echoed raw). */
  body?: string;
  phase?: EndpointPhase;
  /** false = no provider/key/URL configured at all. */
  configured?: boolean;
  /** true = the user/run cancelled (distinguishes AbortError from deadline). */
  cancelled?: boolean;
  now?: number;
}

export interface EndpointFailure {
  class: EndpointFailureClass;
  /** Advisory: retrying THIS endpoint later could succeed. Does not drive ProviderError.retryable. */
  retryable: boolean;
  status?: number;
  retryAfterMs?: number;
  resetAt?: string;
  /** Plain user-facing message. Static template — no keys/hosts/URLs. */
  message: string;
  /** Suggested next action for the user. */
  action: string;
  /** Scrubbed, length-capped provider detail, when any survived scrubbing. */
  detail?: string;
}

const DETAIL_CAP = 240;

/**
 * Scrub provider-supplied text before it can reach a user, a log, or
 * a bench row: URLs, bearer tokens, key-shaped strings, credential
 * assignments, IPv4/host:port/localhost endpoints, and bare domains
 * are replaced; control characters collapse; output is capped.
 */
export function scrubEndpointText(raw: string, cap: number = DETAIL_CAP): string {
  let text = String(raw ?? "");
  text = text.replace(/[\u0000-\u001f\u007f]+/g, " ");
  // URLs first (they may embed credentials/hosts/keys in the query).
  text = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, "<endpoint>");
  text = text.replace(/\bbearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer <redacted>");
  // Credential assignments: api_key=…, "token": "…", password: …
  text = text.replace(
    /\b(api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd|authorization)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}\]]+)/gi,
    "$1$2<redacted>",
  );
  // Key shapes (provider prefixes, JWTs, ollama-style token.id).
  text = text.replace(/\b(?:sk-ant-|sk-|nvapi-|ghp_|gho_|github_pat_|xox[baprs]-|AIza)[A-Za-z0-9_-]{8,}/g, "<redacted>");
  text = text.replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, "<redacted>");
  text = text.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, "<redacted>");
  text = text.replace(/\b[0-9a-f]{32}\.[A-Za-z0-9_-]{16,}\b/g, "<redacted>");
  // Endpoints: IPv4(:port), localhost:port, host:port, bare domains.
  text = text.replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b/g, "<endpoint>");
  text = text.replace(/\blocalhost(?::\d{1,5})?\b/gi, "<endpoint>");
  text = text.replace(/\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+:\d{1,5}\b/gi, "<endpoint>");
  text = text.replace(/\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)*\.(?:com|net|org|io|ai|dev|cloud|local|internal|lan|home)\b(?:\/[^\s"'<>]*)?/gi, "<endpoint>");
  text = text.replace(/\s+/g, " ").trim();
  if (text.length > cap) text = `${text.slice(0, cap)}… [truncated, ${text.length} chars]`;
  return text;
}

function headerValue(headers: EndpointHeaderBag | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  if (typeof (headers as { get?: unknown }).get === "function") {
    return (headers as { get(n: string): string | null }).get(name) ?? undefined;
  }
  const rec = headers as Record<string, string | undefined>;
  return rec[name] ?? rec[name.toLowerCase()] ?? rec[name.toUpperCase()];
}

/** Furthest a provider pacing/reset hint may sit ahead of now
 *  (PROVISIONAL, same 366 d bound bodyResetHints already applies):
 *  header values are network input — an absurd epoch crashed
 *  `new Date(epochMs).toISOString()` with RangeError while building
 *  the 429 error itself, and an absurd retry-after paced retries /
 *  lane resets by millennia. Absurd hints are dropped, never
 *  clamped into a fabricated reset and never thrown on. */
export const MAX_RETRY_HINT_AHEAD_MS = 366 * 24 * 3600_000;

function saneNow(now: number): number {
  return Number.isFinite(now) ? now : Date.now();
}

/** A reset instant worth trusting: Date-safe and not absurdly ahead.
 *  Past instants stay (retryAfter floors at 0, as before). */
function saneResetInstant(ms: number, now: number): number | undefined {
  return Number.isFinite(ms) && ms <= now + MAX_RETRY_HINT_AHEAD_MS ? ms : undefined;
}

function saneRetryAfterMs(ms: number): number | undefined {
  return Number.isFinite(ms) && ms >= 0 && ms <= MAX_RETRY_HINT_AHEAD_MS ? Math.round(ms) : undefined;
}

/**
 * Rate-limit pacing hints: `retry-after` (seconds or HTTP-date),
 * `retry-after-ms`, `x-ratelimit-reset` (epoch s/ms or ISO).
 * provider-error.ts rateLimitHints delegates here — one parser.
 */
export function parseRetryHints(
  headers?: EndpointHeaderBag,
  now: number = Date.now(),
): { retryAfterMs?: number; resetAt?: string } {
  const at = saneNow(now);
  const hints: { retryAfterMs?: number; resetAt?: string } = {};
  const retryAfter = headerValue(headers, "retry-after");
  if (retryAfter) {
    const secs = Number(retryAfter);
    if (Number.isFinite(secs) && secs >= 0) hints.retryAfterMs = saneRetryAfterMs(secs * 1000);
    else {
      const when = saneResetInstant(Date.parse(retryAfter), at);
      if (when != null) {
        hints.resetAt = new Date(when).toISOString();
        hints.retryAfterMs = Math.max(0, when - at);
      }
    }
  }
  const retryAfterMs = headerValue(headers, "retry-after-ms");
  if (retryAfterMs && hints.retryAfterMs == null) {
    const ms = Number(retryAfterMs);
    if (Number.isFinite(ms) && ms >= 0) hints.retryAfterMs = saneRetryAfterMs(ms);
  }
  const reset = headerValue(headers, "x-ratelimit-reset") ?? headerValue(headers, "x-ratelimit-reset-requests");
  if (reset && !hints.resetAt) {
    const n = Number(reset);
    if (Number.isFinite(n) && n > 0) {
      const epochMs = saneResetInstant(n > 1e12 ? n : n * 1000, at);
      if (epochMs != null) {
        hints.resetAt = new Date(epochMs).toISOString();
        hints.retryAfterMs ??= Math.max(0, epochMs - at);
      }
    } else {
      const when = saneResetInstant(Date.parse(reset), at);
      if (when != null) {
        hints.resetAt = new Date(when).toISOString();
        hints.retryAfterMs ??= Math.max(0, when - at);
      }
    }
  }
  if (hints.retryAfterMs == null) delete hints.retryAfterMs;
  return hints;
}

/**
 * Provider-reported rate-limit snapshot from response headers
 * (ROADMAP 517 residual): caps + remaining + reset, labelled
 * provider-reported wherever rendered — never ledger arithmetic.
 */
export interface ProviderRateLimit {
  tokenCap?: number;
  requestCap?: number;
  remainingTokens?: number;
  remainingRequests?: number;
  resetAt?: string;
}

function limitNum(headers: EndpointHeaderBag | undefined, names: string[]): number | undefined {
  for (const name of names) {
    const raw = headerValue(headers, name);
    if (raw == null || !raw.trim()) continue;
    const n = Number(raw);
    // Hostile headers (negative/huge/non-numeric) are dropped, never folded.
    if (Number.isFinite(n) && n >= 0 && n <= 1e15) return Math.floor(n);
  }
  return undefined;
}

/**
 * Parse `x-ratelimit-*` (OpenAI-compat gateways) and
 * `anthropic-ratelimit-*` headers off any provider response — probe
 * or chat. Reset comes only from reset headers (epoch s/ms or ISO);
 * `retry-after` is error pacing (parseRetryHints), not a healthy
 * response's window reset. Returns undefined when no sane field is
 * present, so absent headers stay ledger-only.
 */
export function parseProviderRateLimit(headers?: EndpointHeaderBag, now: number = Date.now()): ProviderRateLimit | undefined {
  const out: ProviderRateLimit = {};
  const tokenCap = limitNum(headers, ["x-ratelimit-limit-tokens", "anthropic-ratelimit-tokens-limit"]);
  if (tokenCap != null) out.tokenCap = tokenCap;
  const requestCap = limitNum(headers, ["x-ratelimit-limit-requests", "anthropic-ratelimit-requests-limit"]);
  if (requestCap != null) out.requestCap = requestCap;
  const remainingTokens = limitNum(headers, ["x-ratelimit-remaining-tokens", "anthropic-ratelimit-tokens-remaining"]);
  if (remainingTokens != null) out.remainingTokens = remainingTokens;
  const remainingRequests = limitNum(headers, ["x-ratelimit-remaining-requests", "anthropic-ratelimit-requests-remaining"]);
  if (remainingRequests != null) out.remainingRequests = remainingRequests;
  const reset = headerValue(headers, "x-ratelimit-reset")
    ?? headerValue(headers, "x-ratelimit-reset-requests")
    ?? headerValue(headers, "anthropic-ratelimit-requests-reset")
    ?? headerValue(headers, "anthropic-ratelimit-tokens-reset");
  if (reset) {
    const at = saneNow(now);
    const n = Number(reset);
    // Same hostile-header bound as parseRetryHints: an absurd epoch
    // must drop the reset, not crash a healthy response's snapshot.
    const epochMs = Number.isFinite(n) && n > 0
      ? saneResetInstant(n > 1e12 ? n : n * 1000, at)
      : saneResetInstant(Date.parse(reset), at);
    if (epochMs != null) out.resetAt = new Date(epochMs).toISOString();
  }
  return Object.keys(out).length ? out : undefined;
}

interface ClassInfo { retryable: boolean; message: string; action: string }

const CLASS_INFO: Record<EndpointFailureClass, ClassInfo> = {
  "not-configured": {
    retryable: false,
    message: "No provider endpoint is configured for this model.",
    action: "Run `ra doctor` / `ra setup` and configure a provider (base URL + key) before retrying.",
  },
  dns: {
    retryable: true,
    message: "The provider hostname could not be resolved (DNS failure).",
    action: "Check the configured base URL for typos and that DNS/network is up, then retry.",
  },
  tls: {
    retryable: false,
    message: "The secure connection to the provider failed TLS verification.",
    action: "Check the endpoint URL scheme/certificate (expired or self-signed certs are refused); do not disable verification to work around it.",
  },
  unreachable: {
    retryable: true,
    message: "The provider endpoint could not be reached (connection refused or reset).",
    action: "Check the server is running and the configured address/port is right, then retry.",
  },
  "auth-401": {
    retryable: false,
    message: "The provider rejected the credentials (401 unauthorized).",
    action: "Check the configured API key is present, current, and for this provider; re-enter it via setup if unsure.",
  },
  "forbidden-403": {
    retryable: false,
    message: "The provider refused the request (403 forbidden).",
    action: "The key may lack access to this model/endpoint, or a gateway is blocking the client; check provider permissions.",
  },
  "not-found-404": {
    retryable: false,
    message: "The provider returned 404 — model or endpoint path not found.",
    action: "Check the model id exists on this provider and the base URL path is correct (e.g. /v1).",
  },
  "rate-limited-429": {
    retryable: true,
    message: "The provider is rate-limiting requests (429).",
    action: "Wait for the retry window, reduce request rate/concurrency, or check the provider quota.",
  },
  "server-5xx": {
    retryable: true,
    message: "The provider returned a server error (5xx).",
    action: "Retry later; if it persists, check the provider status — this is provider-side, not your config.",
  },
  timeout: {
    retryable: true,
    message: "The provider call timed out before completing.",
    action: "Retry; if repeated, check endpoint latency/load or raise the configured timeout.",
  },
  "malformed-json": {
    retryable: true,
    message: "The provider returned a response that is not valid JSON for this API.",
    action: "Check the base URL points at the right API (a proxy/login page often answers instead); retry once.",
  },
  "malformed-sse": {
    retryable: true,
    message: "The provider sent malformed streaming (SSE) frames; the reply was refused rather than guessed at.",
    action: "Retry; if repeated, the endpoint/proxy is corrupting the stream — check its streaming support.",
  },
  "mid-stream-disconnect": {
    retryable: true,
    message: "The connection dropped mid-stream before the reply completed; the partial reply was refused.",
    action: "Retry the call; if repeated, check network/proxy idle timeouts between you and the provider.",
  },
  "context-overflow": {
    retryable: false,
    message: "The request exceeds the model's context window.",
    action: "Compact or trim the conversation, or pick a model with a larger context window.",
  },
  "quota-exhausted": {
    retryable: false,
    message: "The provider quota/billing balance for this key is exhausted.",
    action: "Top up or wait for the quota window to reset, or configure a different provider explicitly.",
  },
  cancelled: {
    retryable: false,
    message: "The provider call was cancelled.",
    action: "No action needed; re-run when ready.",
  },
  unknown: {
    retryable: false,
    message: "The provider call failed for an unclassified reason.",
    action: "Run `ra doctor` to check the endpoint; the scrubbed detail below may name the cause.",
  },
};

const CONTEXT_RE = /context.{0,30}(length|window|limit|overflow|exceed)|maximum context|too many tokens|prompt is too long|input.{0,20}too (long|large)|request entity too large/i;
const QUOTA_RE = /quota|insufficient.{0,20}(credits?|balance|funds|quota)|billing|payment required|exceeded your (current )?quota|credit balance|plan[ _-]?limit|usage[ _-]?limit|monthly limit|spending limit/i;
const DNS_CODES = /^(ENOTFOUND|EAI_AGAIN|EAI_NONAME|EAI_NODATA)$/;
const TLS_CODES = /^(CERT_|ERR_TLS|ERR_SSL|UNABLE_TO_VERIFY|DEPTH_ZERO|SELF_SIGNED|ERR_CERT)/;
const TLS_MSG = /certificate|self[- ]signed|tls handshake|ssl.*(error|handshake|verify)/i;
const DISCONNECT_CODES = /^(ECONNRESET|EPIPE|UND_ERR_SOCKET|UND_ERR_ABORTED)$/;
const UNREACHABLE_CODES = /^(ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT)$/;

/** Classify one endpoint failure. Pure; never throws on hostile input. */
export function classifyEndpointFailure(input: EndpointFailureInput): EndpointFailure {
  const status = typeof input.status === "number" && Number.isFinite(input.status) ? input.status : undefined;
  const code = (input.errorCode ?? "").toUpperCase();
  const name = input.errorName ?? "";
  const text = `${input.message ?? ""}\n${(input.body ?? "").slice(0, 4096)}`;
  const phase = input.phase;
  const hints = parseRetryHints(input.headers, input.now);
  const detailRaw = input.body ?? input.message ?? "";
  const detail = detailRaw ? scrubEndpointText(detailRaw) : "";

  const make = (cls: EndpointFailureClass): EndpointFailure => {
    const info = CLASS_INFO[cls];
    let message = info.message;
    if (cls === "server-5xx" && status) message = `The provider returned a server error (${status}${status === 503 ? " service unavailable" : ""}).`;
    if ((cls === "rate-limited-429" || cls === "quota-exhausted") && hints.retryAfterMs != null) {
      message += ` Retry after ~${Math.ceil(hints.retryAfterMs / 1000)}s.`;
    }
    return {
      class: cls,
      retryable: info.retryable,
      ...(status != null ? { status } : {}),
      ...(hints.retryAfterMs != null ? { retryAfterMs: hints.retryAfterMs } : {}),
      ...(hints.resetAt ? { resetAt: hints.resetAt } : {}),
      message,
      action: info.action,
      ...(detail ? { detail } : {}),
    };
  };

  if (input.configured === false || (phase === "config" && status == null)) return make("not-configured");
  if (input.cancelled || (name === "AbortError" && /cancel/i.test(text))) return make("cancelled");
  if (CONTEXT_RE.test(text) && (status == null || status === 400 || status === 413 || status === 422)) {
    return make("context-overflow");
  }
  if (status != null) {
    if (status === 401) return make("auth-401");
    if (status === 403) return make("forbidden-403");
    if (status === 404) return make("not-found-404");
    if (status === 402 || (status === 429 && QUOTA_RE.test(text))) return make("quota-exhausted");
    if (status === 429) return make("rate-limited-429");
    if (status === 408) return make("timeout");
    if (status >= 500 && status <= 599) return make("server-5xx");
    return make("unknown");
  }
  // Transport / parse shapes (no HTTP status).
  if (name === "TimeoutError" || code === "ETIMEDOUT" || /\b(timed? ?out|deadline exceeded)\b/i.test(text)) {
    return make("timeout");
  }
  if (DNS_CODES.test(code) || /getaddrinfo|name or service not known|nodename nor servname/i.test(text)) return make("dns");
  if (TLS_CODES.test(code) || TLS_MSG.test(text)) return make("tls");
  if (phase === "parse" || (name === "SyntaxError" && /json/i.test(text)) || /malformed json|not valid json|unexpected token/i.test(text)) {
    return make("malformed-json");
  }
  if (/malformed (sse|stream)/i.test(text)) return make("malformed-sse");
  if (
    (phase === "stream" || phase === "tool") &&
    (DISCONNECT_CODES.test(code) || /stream ended|no \[done\]|truncated|disconnect|socket hang up|connection (closed|reset)/i.test(text))
  ) {
    return make("mid-stream-disconnect");
  }
  if (QUOTA_RE.test(text)) return make("quota-exhausted");
  if (CONTEXT_RE.test(text)) return make("context-overflow");
  if (
    UNREACHABLE_CODES.test(code) || DISCONNECT_CODES.test(code) ||
    /fetch failed|connection refused|socket hang up|network|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|unable to connect/i.test(text)
  ) {
    return make("unreachable");
  }
  if (name === "AbortError") return make("cancelled");
  return make("unknown");
}

/** One-line user surfacing: `[class] message Action: …` (detail appended when present). */
export function formatEndpointFailure(f: EndpointFailure): string {
  const safe = f && typeof f === "object" ? f : ({} as EndpointFailure);
  return `[${capRenderField(safe.class, 128)}] ${capRenderField(safe.message)} Action: ${capRenderField(safe.action)}${safe.detail ? ` Detail: ${capRenderField(safe.detail)}` : ""}`;
}
