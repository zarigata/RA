// Typed provider errors (P5.6): provider failures carry a KIND from the
// client layer (HTTP status / transport shape), so retry, fallback,
// quota and exit-code decisions read the type instead of pattern-
// matching message text. Message-pattern classification remains only
// as a labelled fallback for untyped legacy errors (see
// classifyProviderError below and ra/src/exit-codes.ts).
//
// Kinds:
//   auth         401/403, missing/invalid key — never retry, never fall back
//   rate-limit   429 / quota — retryable, fail over, mark provider exhausted
//   unreachable  connection refused / DNS / fetch failed — retryable
//   timeout      client-side abort on deadline — retryable
//   server       5xx / empty or malformed provider response — retryable
//   blank-reply  provider answered 2xx with an empty completion —
//                retryable below the blank-reply guard bound, then
//                fail over / stop by name (P6.4 blank-reply guard)
//   bad-request  other 4xx (incl. context overflow) — not retryable as-is

import {
  classifyEndpointFailure,
  parseRetryHints,
  scrubEndpointText,
  type EndpointFailureClass,
  type EndpointPhase,
} from "./endpoint-errors.ts";

export type { EndpointFailureClass, EndpointPhase } from "./endpoint-errors.ts";

/**
 * Browser-like User-Agent sent on every provider HTTP call.
 * Captain-verified 2026-12-04: the feverdream gateway sits behind
 * Cloudflare, which answers bare library user-agents with 403/1010
 * before the request ever reaches the gateway — a browser-shaped UA
 * is a P5.1 wiring requirement, not cosmetics (docs/PROVIDERS.md).
 */
export const RA_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 RA/1.0";

export type ProviderErrorKind =
  | "auth"
  | "rate-limit"
  | "unreachable"
  | "timeout"
  | "server"
  | "blank-reply"
  | "bad-request";

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly status?: number;
  readonly retryable: boolean;
  /** Provider lane that failed ("ollama-cloud", "anthropic", …) when known. */
  readonly provider?: string;
  /** Rate-limit hint: wait this long before retrying (feverdream lane
   *  policy — the usage-aware router paces by this). */
  readonly retryAfterMs?: number;
  /** Rate-limit hint: ISO timestamp when the usage window resets. */
  readonly resetAt?: string;
  /** Blank-reply guard: true when the consecutive-blank bound was
   *  reached — the error is no longer retryable on this route; the
   *  runner must fail over or stop by name (P6.4). */
  readonly blankBoundExceeded?: boolean;
  /** Fine-grained endpoint failure class (P10.6c taxonomy,
   *  endpoint-errors.ts) for user surfacing. Advisory only: kind
   *  above still drives retry/fallback/exit decisions. */
  readonly endpointClass?: EndpointFailureClass;

  constructor(
    kind: ProviderErrorKind,
    message: string,
    opts: { status?: number; provider?: string; cause?: unknown; retryAfterMs?: number; resetAt?: string; blankBoundExceeded?: boolean; endpointClass?: EndpointFailureClass } = {},
  ) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "ProviderError";
    this.kind = kind;
    this.status = opts.status;
    this.provider = opts.provider;
    this.retryAfterMs = opts.retryAfterMs;
    this.resetAt = opts.resetAt;
    this.blankBoundExceeded = opts.blankBoundExceeded;
    this.endpointClass = opts.endpointClass;
    this.retryable =
      (kind === "rate-limit" || kind === "unreachable" || kind === "timeout" || kind === "server" || kind === "blank-reply") &&
      !opts.blankBoundExceeded;
  }
}

/** Header bag accepted by the hint parsers (fetch Headers or a record). */
export type HeaderBag = { get(name: string): string | null } | Record<string, string | undefined>;

/** Parse rate-limit pacing hints from response headers: `retry-after`
 *  (seconds or HTTP-date), `retry-after-ms`, and `x-ratelimit-reset`
 *  (epoch seconds/ms or ISO). Unknown/absent headers yield {}. */
export function rateLimitHints(headers?: HeaderBag): { retryAfterMs?: number; resetAt?: string } {
  return parseRetryHints(headers);
}

/** Duck-typed check (robust across module copies / serialised errors). */
export function isProviderError(e: unknown): e is ProviderError {
  return (
    e instanceof ProviderError ||
    (e instanceof Error && e.name === "ProviderError" && typeof (e as { kind?: unknown }).kind === "string")
  );
}

/** The typed kind of an error, or undefined for untyped legacy errors. */
export function providerKindOf(e: unknown): ProviderErrorKind | undefined {
  return isProviderError(e) ? (e as ProviderError).kind : undefined;
}

const KIND_BY_STATUS = (status: number): ProviderErrorKind => {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate-limit";
  if (status >= 500) return "server";
  return "bad-request";
};

/** Build a ProviderError from a non-OK HTTP response. Message keeps the legacy `chat 401: …` shape. */
export function providerErrorFromStatus(
  context: string,
  status: number,
  bodyText: string,
  provider?: string,
  headers?: HeaderBag,
): ProviderError {
  const kind = KIND_BY_STATUS(status);
  const hints = kind === "rate-limit" ? rateLimitHints(headers) : {};
  // P10.6c: fine class for surfacing + body scrubbed/capped before it
  // can reach a user/log/bench row (keys/hosts/URLs never echoed).
  // Legacy `context status: detail` shape and kind are unchanged.
  const failure = classifyEndpointFailure({ status, headers, body: bodyText, phase: "request" });
  return new ProviderError(kind, `${context} ${status}: ${scrubEndpointText(bodyText)}`, {
    status, provider, ...hints, endpointClass: failure.class,
  });
}

/** Missing credential — auth class, fails loudly, never falls back. */
export function providerAuthError(message: string, provider?: string): ProviderError {
  const endpointClass: EndpointFailureClass =
    /not set|no usable key|not configured|missing/i.test(message) ? "not-configured" : "auth-401";
  return new ProviderError("auth", message, { provider, endpointClass });
}

/** Client-side deadline abort. */
export function providerTimeoutError(context: string, timeoutMs: number, model: string, provider?: string): ProviderError {
  return new ProviderError("timeout", `${context} timeout after ${timeoutMs}ms model=${model}`, { provider, endpointClass: "timeout" });
}

/** Empty/malformed provider payload — server class (transient retry applies). */
export function providerEmptyError(message: string, provider?: string): ProviderError {
  const endpointClass: EndpointFailureClass = /malformed/i.test(message) ? "malformed-json" : "unknown";
  return new ProviderError("server", message, { provider, endpointClass });
}

/**
 * Blank completion (P6.4 blank-reply guard): the provider answered
 * but the completion content is empty/whitespace. Consecutive blanks
 * are a provider-side failure class (a content filter blanking every
 * reply once made a frontier harness retry to a 2-hour wall clock) —
 * bounded retries below `bound`, then fail over or stop by name.
 * The message names the class, the streak and the bound so run
 * records, bench rows and fallback reasons carry it verbatim.
 */
export function blankReplyError(model: string, streak: number, bound: number, provider?: string): ProviderError {
  const exceeded = streak >= bound;
  return new ProviderError(
    "blank-reply",
    `Blank reply from ${model}: provider returned an empty completion (${streak}/${bound} consecutive blank replies${exceeded ? " — blank-reply guard bound reached, failing over or stopping by name" : ""})`,
    { provider, blankBoundExceeded: exceeded },
  );
}

/**
 * True for blank-completion failures in every shape they arrive:
 * typed blank-reply errors, client-layer empty-payload errors
 * (providerEmptyError "Empty response from …" — the stream produced
 * no content), and legacy untyped blank/empty-response errors. The
 * message patterns are deliberately narrow (blank/empty response
 * only) so auth/server errors with incidental wording never match.
 */
export function isBlankReplyError(e: unknown): boolean {
  if (providerKindOf(e) === "blank-reply") return true;
  const msg = e instanceof Error ? e.message : String(e);
  return /blank (?:reply|response|completion)|empty (?:reply|response|completion)|returned an empty response/i.test(msg);
}

/**
 * Wrap a transport-level failure (fetch threw before any HTTP status):
 * connection refused / DNS / socket reset → unreachable; abort on our
 * deadline → timeout. Already-typed errors pass through untouched.
 */
export function wrapTransportError(e: unknown, context: string, provider?: string, phase: EndpointPhase = "connect"): unknown {
  if (isProviderError(e)) return e;
  const msg = e instanceof Error ? e.message : String(e);
  const name = e instanceof Error ? e.name : "";
  const code = (e as { code?: unknown })?.code;
  const causeCode = (e as { cause?: { code?: unknown } })?.cause?.code;
  const codes = [code, causeCode].filter((c): c is string => typeof c === "string");
  const failure = classifyEndpointFailure({
    errorName: name, errorCode: codes[0], message: msg, phase,
  });
  if (name === "TimeoutError" || /\btimeout\b/i.test(msg)) {
    return new ProviderError("timeout", `${context}: ${scrubEndpointText(msg)}`, { provider, cause: e, endpointClass: "timeout" });
  }
  if (
    codes.some((c) => /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE|UND_ERR/.test(c)) ||
    /fetch failed|socket hang up|connection (?:refused|reset|closed)|network/i.test(msg)
  ) {
    return new ProviderError("unreachable", `${context}: ${scrubEndpointText(msg)}`, { provider, cause: e, endpointClass: failure.class });
  }
  if (failure.class === "tls") {
    return new ProviderError("bad-request", `${context}: ${scrubEndpointText(msg)}`, { provider, cause: e, endpointClass: "tls" });
  }
  return e;
}

/**
 * Legacy message-pattern classification — DEMOTED fallback for errors
 * that never passed through a provider client (plugin errors, plain
 * `throw new Error("… 503 …")` sites). Typed errors never reach here:
 * providerKindOf wins. Kept deliberately narrow and labelled.
 */
export function classifyProviderErrorLegacy(e: unknown): ProviderErrorKind | undefined {
  const msg = e instanceof Error ? e.message : String(e);
  if (/\b40[13]\b|unauthorized|forbidden|invalid api key|authentication/i.test(msg)) return "auth";
  if (/\b429\b|quota|rate[ _-]?limit|too many requests|insufficient(?:\s+\w+)?\s*(?:credits?|balance|funds)?|billing|exceeded your|payment required|capacity/i.test(msg)) return "rate-limit";
  if (/timeout|timed out/i.test(msg)) return "timeout";
  if (/econnrefused|econnreset|enotfound|socket hang up|fetch failed/i.test(msg)) return "unreachable";
  if (/blank (?:reply|response|completion)|empty (?:reply|response|completion)|returned an empty response/i.test(msg)) return "blank-reply";
  if (/\b50[0234]\b|internal server error|service unavailable|bad gateway|gateway timeout/i.test(msg)) return "server";
  return undefined;
}

/** Typed kind first; legacy message patterns only for untyped errors. */
export function classifyProviderError(e: unknown): ProviderErrorKind | undefined {
  return providerKindOf(e) ?? classifyProviderErrorLegacy(e);
}
