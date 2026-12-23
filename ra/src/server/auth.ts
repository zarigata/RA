// Board auth (P4.6 v2): the daemon serves transcripts-adjacent state, so
// anything beyond loopback needs a token. Loopback is the safe default bind;
// a token, when configured, is enforced on every bind.
//
// Token sources, first hit wins: explicit option → RA_WEB_TOKEN env →
// ~/.ra/web-token (generated + persisted 0600 on first non-loopback start).
// Clients present it as `Authorization: Bearer …`, `x-ra-token`, the
// `ra_token` cookie, or `?token=` (which sets the cookie for the browser).

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { readTextFileBounded } from "./bounded-json.ts";
import { join } from "node:path";
import { RA_GLOBAL } from "../../../anubis/src/config.ts";

export const TOKEN_COOKIE = "ra_token";
/** Whole-file cap (W1-m residual, 2026-12-20; PROVISIONAL). */
export const TOKEN_FILE_MAX_BYTES = 4096;

// Entry bounds (W1-m residual, 2026-12-23): every exported entry
// below used to trust its argument shapes — null/numeric host,
// token, cookie, req/url/detail crashed raw, a numeric token
// "enforced" auth with an unmatchable value, a huge token was
// stored/echoed unbounded, the failure limiter's client cap had
// no ceiling, a NaN clock pruned buckets (fail-open guessing) and
// an Infinity clock locked a client out permanently. Hostile
// shapes now fail closed (non-loopback, no match, refusal,
// sanitised defaults); normal behaviour is identical. Caps
// PROVISIONAL.
export const AUTH_HOST_MAX_CHARS = 256;
export const AUTH_TOKEN_MAX_CHARS = 4096;
export const AUTH_COOKIE_MAX_CHARS = 16_384;

/** Bounded string or null: non-string/oversize never flows on. */
function boundedString(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length <= max ? value : null;
}

/** Caller clock or the real one: NaN/Infinity/negative/junk
 *  clocks must neither prune limiter buckets nor lock clients. */
function boundedNow(now: unknown): number {
  return typeof now === "number" && Number.isFinite(now) && now >= 0 ? now : Date.now();
}

export function isLoopbackHost(host: string): boolean {
  const raw = boundedString(host, AUTH_HOST_MAX_CHARS);
  if (raw === null) return false; // junk host is never loopback
  const h = raw.trim().toLowerCase().replace(/^\[|\]$/g, "");
  // Numeric 127/8 only: "127.0.0.1.evil.example" is an attacker hostname,
  // not loopback (drive-by guard, 2026-12-15).
  return h === "::1" || h === "localhost" || /^127(?:\.\d{1,3}){3}$/.test(h);
}

export function tokenFilePath(): string {
  return join(RA_GLOBAL, "web-token");
}

function readPersistedToken(): string | null {
  // W1-m residual (2026-12-20): token file read whole unbounded
  // (fifo blocked daemon start). Oversize/non-file = no persisted
  // token; resolveAuth mints + overwrites as before.
  const r = readTextFileBounded(tokenFilePath(), TOKEN_FILE_MAX_BYTES);
  if (!r.ok) return null;
  const t = r.text.trim();
  return t.length >= 16 ? t : null;
}

function persistToken(token: string): void {
  mkdirSync(RA_GLOBAL, { recursive: true });
  writeFileSync(tokenFilePath(), token + "\n", { encoding: "utf-8", mode: 0o600 });
}

export interface ResolvedAuth {
  /** True when requests must carry the token. */
  enforced: boolean;
  token: string | null;
  /** True when this call minted the token (first non-loopback start). */
  generated: boolean;
}

/**
 * Decide the auth posture for a bind. Non-loopback always enforces (minting
 * and persisting a token when none is configured, so the operator can read
 * it from ~/.ra/web-token). Loopback enforces only when a token is
 * configured via option/env — loopback itself is the explicit safe choice.
 */
export function resolveAuth(host: string, explicitToken?: string): ResolvedAuth {
  // Junk/oversize/blank tokens are no token: fall through to env,
  // then persisted/minted — non-loopback still always enforces.
  const usable = (v: unknown): string | undefined => {
    const s = boundedString(v, AUTH_TOKEN_MAX_CHARS);
    return s !== null && s.trim() ? s : undefined;
  };
  const configured = usable(explicitToken) ?? usable(process.env.RA_WEB_TOKEN);
  if (isLoopbackHost(host)) {
    return configured
      ? { enforced: true, token: configured, generated: false }
      : { enforced: false, token: null, generated: false };
  }
  if (configured) return { enforced: true, token: configured, generated: false };
  const persisted = readPersistedToken();
  if (persisted) return { enforced: true, token: persisted, generated: false };
  const minted = randomBytes(24).toString("base64url");
  persistToken(minted);
  return { enforced: true, token: minted, generated: true };
}

/** Constant-time token comparison (digest both sides first: no length leak). */
export function tokenMatches(expected: string, presented: string | null | undefined): boolean {
  const e = boundedString(expected, AUTH_TOKEN_MAX_CHARS);
  const p = boundedString(presented, AUTH_TOKEN_MAX_CHARS);
  if (!e || !p) return false;
  const a = createHash("sha256").update(e).digest();
  const b = createHash("sha256").update(p).digest();
  return timingSafeEqual(a, b);
}

// Pairing-cookie sliding renewal (P9, 2026-12-15): the cookie used
// to be issued once on `?token=` pairing with a fixed 30-day
// Max-Age and never renewed, so an actively-used Board silently
// unpaired 30 days after first pairing. The value now stamps its
// issue time (`ra1.<issuedMs>.<url-encoded token>`); a
// cookie-authenticated request older than the renewal age earns a
// fresh 30 days, so active browsers stay paired and idle ones
// still expire. At most one Set-Cookie per browser per renewal
// window keeps ETag/gzip behaviour untouched on ordinary
// responses. Legacy raw-token cookies (pre-stamp) still
// authenticate and are renewed into the stamped form on first
// use; the stamp is a renewal hint only — the token inside is
// still compared constant-time, and a forged stamp gains nothing
// (a future stamp just triggers an honest re-issue). Renewal age
// PROVISIONAL for director retune.

export const TOKEN_COOKIE_MAX_AGE_SECONDS = 2_592_000; // 30 days
export const TOKEN_COOKIE_RENEW_AFTER_MS = 86_400_000; // 1 day
const TOKEN_COOKIE_STAMP_PREFIX = "ra1.";
/** Stamps further than this ahead of the daemon clock are not trusted. */
export const TOKEN_COOKIE_CLOCK_SKEW_MS = 300_000; // 5 minutes

export interface ParsedTokenCookie {
  token: string;
  /** Issue time (epoch ms); null for a legacy raw-token cookie. */
  issuedAt: number | null;
}

/** Parse a presented `ra_token` cookie value (already URL-decoded
 *  once by the caller is NOT assumed — values we issue carry the
 *  token URL-encoded after the stamp). Hostile shapes degrade to
 *  a legacy parse, never throw. */
export function parseTokenCookie(value: string): ParsedTokenCookie {
  if (boundedString(value, AUTH_COOKIE_MAX_CHARS) === null) {
    return { token: "", issuedAt: null }; // never matches, never throws
  }
  if (value.startsWith(TOKEN_COOKIE_STAMP_PREFIX)) {
    const rest = value.slice(TOKEN_COOKIE_STAMP_PREFIX.length);
    const dot = rest.indexOf(".");
    if (dot > 0) {
      const stamp = rest.slice(0, dot);
      if (/^\d{1,15}$/.test(stamp)) {
        try {
          return { token: decodeURIComponent(rest.slice(dot + 1)), issuedAt: Number(stamp) };
        } catch {
          // Malformed encoding: fall through to the legacy parse,
          // which will simply not match the real token.
        }
      }
    }
  }
  try {
    return { token: decodeURIComponent(value), issuedAt: null };
  } catch {
    return { token: value, issuedAt: null };
  }
}

export type PresentedTokenSource = "header" | "cookie" | "query";

export interface PresentedToken {
  token: string | null;
  source: PresentedTokenSource | null;
  /** Cookie issue stamp when source is "cookie" (null = legacy). */
  cookieIssuedAt: number | null;
  /** Raw cookie value, so a legacy token that happens to look
   *  stamped can still match whole (see daemon auth check). */
  rawCookie: string | null;
}

/** Pull the presented token from header, cookie, or query — in
 *  that order — with its source, for cookie renewal decisions. */
export function presentedTokenDetail(req: Request, url: URL): PresentedToken {
  // Hostile req/url shapes present no token (never throw); an
  // oversize presented token keeps its source and a capped value
  // tokenMatches rejects, so it still counts as a wrong token.
  const none: PresentedToken = { token: null, source: null, cookieIssuedAt: null, rawCookie: null };
  const cap = (t: string): string => t.slice(0, AUTH_TOKEN_MAX_CHARS + 1);
  let get: (name: string) => string | null;
  try {
    if (!req || typeof req !== "object" || typeof req.headers?.get !== "function") return none;
    get = (name) => {
      const v: unknown = req.headers.get(name);
      return typeof v === "string" ? v : null;
    };
  } catch {
    return none;
  }
  try {
    const auth = get("authorization");
    if (auth !== null && auth.slice(0, 7).toLowerCase() === "bearer ") {
      return { token: cap(auth.slice(7, AUTH_TOKEN_MAX_CHARS + 24).trim()), source: "header", cookieIssuedAt: null, rawCookie: null };
    }
    const header = get("x-ra-token");
    if (header) return { token: cap(header.trim()), source: "header", cookieIssuedAt: null, rawCookie: null };
    const cookie = (get("cookie") ?? "").slice(0, AUTH_COOKIE_MAX_CHARS * 2);
    for (const part of cookie.split(";")) {
      const [k, ...rest] = part.trim().split("=");
      if (k === TOKEN_COOKIE) {
        const raw = rest.join("=").slice(0, AUTH_COOKIE_MAX_CHARS);
        const parsed = parseTokenCookie(raw);
        return { token: cap(parsed.token), source: "cookie", cookieIssuedAt: parsed.issuedAt, rawCookie: raw };
      }
    }
    const query: unknown =
      url && typeof url === "object" && typeof url.searchParams?.get === "function"
        ? url.searchParams.get("token")
        : null;
    if (typeof query !== "string") return none;
    return { token: cap(query), source: "query", cookieIssuedAt: null, rawCookie: null };
  } catch {
    return none;
  }
}

/** Pull the presented token from header, cookie, or query — in that order. */
export function presentedToken(req: Request, url: URL): string | null {
  return presentedTokenDetail(req, url).token;
}

/** Should this (already authenticated) request earn a fresh
 *  pairing cookie? Only cookie auth renews; legacy unstamped and
 *  future-dated cookies renew immediately into honest form. */
export function shouldRenewTokenCookie(detail: PresentedToken, now: number = Date.now()): boolean {
  if (!detail || typeof detail !== "object" || detail.source !== "cookie" || typeof detail.token !== "string" || !detail.token) return false;
  if (detail.cookieIssuedAt === null) return true;
  // Junk stamp renews into honest form (only reached post-auth).
  if (typeof detail.cookieIssuedAt !== "number" || !Number.isFinite(detail.cookieIssuedAt)) return true;
  const at = boundedNow(now);
  if (detail.cookieIssuedAt > at + TOKEN_COOKIE_CLOCK_SKEW_MS) return true;
  return at - detail.cookieIssuedAt >= TOKEN_COOKIE_RENEW_AFTER_MS;
}

/** Server-side pairing expiry (drive-by audit close-out,
 *  2026-12-17): Max-Age only asks the browser to drop the cookie —
 *  a replayed stamped cookie older than Max-Age used to keep
 *  authenticating forever. A stamped cookie at/past Max-Age is
 *  expired and refused by name in the daemon, however it is
 *  presented. Future stamps are not expired (renewal re-issues
 *  honestly; the token inside is still compared). Legacy
 *  unstamped cookies carry no issue time to judge — they still
 *  authenticate once and renew into stamped form (PROVISIONAL
 *  residual: the raw token itself remains a permanent credential
 *  until rotated; expiry bounds the pairing cookie, not the
 *  token). Header/query presentation never expires here. */
export function isTokenCookieExpired(detail: PresentedToken, now: number = Date.now()): boolean {
  if (!detail || typeof detail !== "object" || detail.source !== "cookie" || detail.cookieIssuedAt === null) return false;
  // Junk stamp / junk clock fail closed: expired, re-pair honestly.
  if (typeof detail.cookieIssuedAt !== "number" || !Number.isFinite(detail.cookieIssuedAt)) return true;
  return boundedNow(now) - detail.cookieIssuedAt >= TOKEN_COOKIE_MAX_AGE_SECONDS * 1000;
}

export function tokenCookieHeader(token: string, now: number = Date.now()): string {
  const issuedAt = Number.isFinite(now) && now > 0 ? Math.floor(now) : Date.now();
  const safe = boundedString(token, AUTH_TOKEN_MAX_CHARS) ?? "";
  const value = `${TOKEN_COOKIE_STAMP_PREFIX}${issuedAt}.${encodeURIComponent(safe)}`;
  return `${TOKEN_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${TOKEN_COOKIE_MAX_AGE_SECONDS}`;
}

// Drive-by guard (P6.4 audit, 2026-12-15): token auth covers non-loopback
// binds, but the default loopback bind is unauthenticated by design — so a
// website the operator merely visits must not reach it. Two browser attacks:
//   1. Cross-origin simple POSTs (text/plain, no CORS preflight) to
//      state-changing routes (/api/run, /session, /api/tree/event, …).
//   2. DNS rebinding: an attacker hostname resolving to 127.0.0.1 makes the
//      daemon same-origin to the attacker page — full read/write.
// Defence, applied before every route (health included): the Host header
// must name this daemon (loopback names on a loopback bind; the bind host or
// a loopback name on a specific non-loopback bind; a wildcard bind relies on
// its enforced token — PROVISIONAL), a present Origin must be same-host, and
// Sec-Fetch-Site: cross-site is refused on non-GET/HEAD. No CORS headers are
// ever emitted, so cross-origin reads stay opaque. CLI clients send no
// Origin/Sec-Fetch headers and are unaffected; the Board is same-origin.

function hostnameOf(hostHeader: string): string {
  const h = hostHeader.trim().toLowerCase();
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    return end > 0 ? h.slice(1, end) : h;
  }
  // Bare IPv6 (no brackets, several colons) has no port to strip.
  if ((h.match(/:/g) ?? []).length > 1) return h;
  return h.split(":")[0] ?? h;
}

function isLoopbackHostname(hostname: string): boolean {
  return isLoopbackHost(hostname) || hostname.endsWith(".localhost");
}

function shown(value: string): string {
  return value.replace(/[^\w.\-:[\]]/g, "?").slice(0, 100);
}

/**
 * Named refusal for a drive-by-shaped request, or null when the request may
 * proceed to the token check / routing. Pure: headers + bind host only.
 */
export type DriveByCategory = "untrusted-host" | "cross-origin" | "cross-site";

export interface DriveByRefusal {
  category: DriveByCategory;
  message: string;
}

/** Refusal with its audit category (category only is ever logged —
 *  raw Host/Origin header values never enter the audit ring). */
export function driveByRefusalDetail(req: Request, url: URL, bindHost: string): DriveByRefusal | null {
  // Hostile shapes refuse (fail closed), never throw into routing.
  const refuse: DriveByRefusal = {
    category: "untrusted-host",
    message: "drive-by refused: untrusted Host for this daemon (DNS-rebinding guard)",
  };
  const bindRaw = boundedString(bindHost, AUTH_HOST_MAX_CHARS);
  if (bindRaw === null || !bindRaw.trim()) return refuse;
  let hostHeader: string;
  let origin: string | null;
  let fetchSite: string | undefined;
  let method: string;
  try {
    if (!req || typeof req !== "object" || typeof req.headers?.get !== "function") return refuse;
    const get = (name: string): string | null => {
      const v: unknown = req.headers.get(name);
      return typeof v === "string" ? v : null;
    };
    const urlHost: unknown =
      url && typeof url === "object" && typeof url.host === "string" ? url.host : null;
    const host = get("host") ?? urlHost;
    if (host === null) return refuse;
    hostHeader = host.slice(0, AUTH_HOST_MAX_CHARS + 16).trim().toLowerCase();
    origin = get("origin")?.slice(0, 2048) ?? null;
    fetchSite = get("sec-fetch-site")?.trim().toLowerCase();
    method = typeof req.method === "string" ? req.method : "";
  } catch {
    return refuse;
  }
  const hostname = hostnameOf(hostHeader);
  const bind = bindRaw.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const wildcard = bind === "0.0.0.0" || bind === "::" || bind === "*";
  if (!wildcard) {
    const hostOk = isLoopbackHostname(bind)
      ? isLoopbackHostname(hostname)
      : hostname === bind || isLoopbackHostname(hostname);
    if (!hostOk) {
      return { category: "untrusted-host", message: `drive-by refused: untrusted Host "${shown(hostHeader)}" for this daemon (DNS-rebinding guard)` };
    }
  }
  if (origin !== null) {
    let originHost: string | null = null;
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      originHost = null;
    }
    if (!originHost || originHost !== hostHeader) {
      return { category: "cross-origin", message: `drive-by refused: cross-origin request from "${shown(origin)}" (the Board is same-origin only)` };
    }
  }
  if (fetchSite === "cross-site" && method !== "GET" && method !== "HEAD") {
    return { category: "cross-site", message: "drive-by refused: cross-site request to a state-changing route (Sec-Fetch-Site guard)" };
  }
  return null;
}

export function driveByRefusal(req: Request, url: URL, bindHost: string): string | null {
  return driveByRefusalDetail(req, url, bindHost)?.message ?? null;
}

// Auth-failure rate limit (P9, 2026-12-15): token auth was enforced
// but a wrong token could be guessed online without limit. Minted
// tokens are high-entropy; an operator-set RA_WEB_TOKEN may not be.
// Per-client sliding window over presented-but-wrong tokens only —
// a missing token is a first visit and is never counted, a correct
// token clears the bucket. Over the limit the daemon answers 429
// without comparing the token at all (comparing anyway would keep
// the guessing oracle open at full speed); the trade-off is that a
// legitimate client sharing the attacker's address (same NAT) waits
// out the window too — bounded and self-healing. The bucket map is
// itself capped (oldest client evicted) so many-source guessing
// cannot grow memory unboundedly. Limits PROVISIONAL for director
// retune; invalid options fall back to defaults, oversized clamp,
// so the guard cannot be disabled by accident.

export const AUTH_FAILURE_LIMIT = 20;
export const AUTH_FAILURE_LIMIT_CEILING = 1000;
export const AUTH_FAILURE_WINDOW_MS = 60_000;
export const AUTH_FAILURE_WINDOW_CEILING_MS = 3_600_000;
export const AUTH_FAILURE_MAX_CLIENTS = 1024;
export const AUTH_FAILURE_MAX_CLIENTS_CEILING = 16_384;

export function resolveAuthFailureLimit(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1) return AUTH_FAILURE_LIMIT;
  return Math.min(Math.floor(value), AUTH_FAILURE_LIMIT_CEILING);
}

export function resolveAuthFailureWindowMs(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1) return AUTH_FAILURE_WINDOW_MS;
  return Math.min(Math.floor(value), AUTH_FAILURE_WINDOW_CEILING_MS);
}

export class AuthFailureLimiter {
  readonly limit: number;
  readonly windowMs: number;
  readonly maxClients: number;
  private failures = new Map<string, number[]>();

  constructor(limit?: number, windowMs?: number, maxClients: number = AUTH_FAILURE_MAX_CLIENTS) {
    this.limit = resolveAuthFailureLimit(limit);
    this.windowMs = resolveAuthFailureWindowMs(windowMs);
    this.maxClients =
      typeof maxClients === "number" && Number.isFinite(maxClients) && maxClients >= 1
        ? Math.min(Math.floor(maxClients), AUTH_FAILURE_MAX_CLIENTS_CEILING)
        : AUTH_FAILURE_MAX_CLIENTS;
  }

  /** Tracked client buckets (test/observability surface). */
  get size(): number {
    return this.failures.size;
  }

  private key(client: string | null | undefined): string {
    // Unknown address shares one conservative bucket; cap the key so
    // a hostile address string cannot bloat the map entry.
    const k = (typeof client === "string" ? client : "").trim().toLowerCase().slice(0, 64);
    return k || "unknown";
  }

  private prune(key: string, now: number): number[] {
    const kept = (this.failures.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (kept.length) this.failures.set(key, kept);
    else this.failures.delete(key);
    return kept;
  }

  /** Is this client over the failure limit right now? */
  check(client: string | null | undefined, now: number = Date.now()): { limited: boolean; retryAfterMs: number } {
    const at = boundedNow(now);
    const kept = this.prune(this.key(client), at);
    if (kept.length < this.limit) return { limited: false, retryAfterMs: 0 };
    // Retry once the oldest in-window failure ages out (capped
    // at the window so a skewed clock cannot mint a huge 429).
    return { limited: true, retryAfterMs: Math.min(this.windowMs, Math.max(1, kept[0]! + this.windowMs - at)) };
  }

  recordFailure(client: string | null | undefined, now: number = Date.now()): void {
    const at = boundedNow(now);
    const key = this.key(client);
    const kept = this.prune(key, at);
    kept.push(at);
    // Refresh insertion order (most-recently-active last) and cap
    // the map: evict least-recently-active clients beyond the cap.
    this.failures.delete(key);
    this.failures.set(key, kept);
    while (this.failures.size > this.maxClients) {
      const oldest = this.failures.keys().next().value as string;
      this.failures.delete(oldest);
    }
  }

  recordSuccess(client: string | null | undefined): void {
    this.failures.delete(this.key(client));
  }
}

// Auth-refusal audit log (P9, 2026-12-15): refusals used to be
// answered and forgotten — an operator could not tell token
// guessing or a DNS-rebinding attempt from a typo, nor when it
// happened. Bounded in-memory ring + monotonic per-kind totals
// since daemon start (restart clears it; the Board says so).
// Secret-free by construction: kind, time, method, pathname only
// (never the query string, where ?token= lives), socket client
// address, drive-by category. Presented tokens, headers, cookies,
// bodies, and user agents are never recorded — record() accepts
// no field that could carry them, and every string it does accept
// is sanitised and capped so hostile input cannot bloat or break
// out of the ring. Missing-token first visits and correct tokens
// are not audited. Cap PROVISIONAL for director retune.

export const AUTH_AUDIT_CAP = 200;
export const AUTH_AUDIT_CAP_CEILING = 5000;

export type AuthAuditKind = "wrong-token" | "rate-limited" | "drive-by";

export interface AuthAuditEntry {
  /** Epoch ms of the refusal. */
  at: number;
  kind: AuthAuditKind;
  /** Drive-by category; null for token refusals. */
  category: DriveByCategory | null;
  method: string;
  /** Pathname only — query/fragment stripped defensively. */
  path: string;
  /** Socket client address (capped), or "unknown". */
  client: string;
}

export interface AuthAuditSnapshot {
  cap: number;
  /** All refusals since daemon start (survives ring eviction). */
  total: number;
  totals: Record<AuthAuditKind, number>;
  /** Newest first, at most `cap` entries. */
  entries: AuthAuditEntry[];
}

const AUDIT_CATEGORIES: ReadonlySet<string> = new Set(["untrusted-host", "cross-origin", "cross-site"]);

const AUDIT_METHODS: ReadonlySet<string> = new Set([
  "GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS",
]);

function auditMethod(method: string | null | undefined): string {
  // Whitelist only: a method string is attacker-controlled and must
  // never become a channel for smuggling secret fragments into the log.
  const m = (typeof method === "string" ? method : "").trim().toUpperCase();
  return AUDIT_METHODS.has(m) ? m : "?";
}

function auditPath(path: string | null | undefined): string {
  // Pathname only: cut any query/fragment even if a caller passes a
  // full URL path, then neutralise controls and cap the length.
  const raw = (typeof path === "string" ? path.slice(0, 4096) : "").split(/[?#]/)[0] ?? "";
  const clean = raw.replace(/[^\x21-\x7e]/g, "?").slice(0, 200);
  return clean || "/";
}

function auditClient(client: string | null | undefined): string {
  const c = (typeof client === "string" ? client : "").trim().toLowerCase().replace(/[^\x21-\x7e]/g, "?").slice(0, 64);
  return c || "unknown";
}

export class AuthAuditLog {
  readonly cap: number;
  private ring: AuthAuditEntry[] = [];
  private totals: Record<AuthAuditKind, number> = { "wrong-token": 0, "rate-limited": 0, "drive-by": 0 };

  constructor(cap: number = AUTH_AUDIT_CAP) {
    this.cap =
      typeof cap === "number" && Number.isFinite(cap) && cap >= 1
        ? Math.min(Math.floor(cap), AUTH_AUDIT_CAP_CEILING)
        : AUTH_AUDIT_CAP;
  }

  record(
    input: {
      kind: AuthAuditKind;
      category?: DriveByCategory | null;
      method?: string | null;
      path?: string | null;
      client?: string | null;
    },
    now: number = Date.now(),
  ): void {
    // Snapshot hostile input once; unreadable fields sanitise to
    // defaults — recording a refusal must never throw.
    const read = <K extends keyof typeof input>(k: K): (typeof input)[K] | undefined => {
      try {
        return input && typeof input === "object" ? input[k] : undefined;
      } catch {
        return undefined;
      }
    };
    const rawKind = read("kind");
    const kind: AuthAuditKind =
      rawKind === "rate-limited" || rawKind === "drive-by" ? rawKind : "wrong-token";
    const rawCategory = read("category");
    this.totals[kind]++;
    this.ring.push({
      at: boundedNow(now),
      kind,
      category:
        kind === "drive-by" && rawCategory && AUDIT_CATEGORIES.has(rawCategory)
          ? rawCategory
          : null,
      method: auditMethod(read("method")),
      path: auditPath(read("path")),
      client: auditClient(read("client")),
    });
    if (this.ring.length > this.cap) this.ring.splice(0, this.ring.length - this.cap);
  }

  /** Copy-out snapshot, newest first; mutating it cannot reach the ring. */
  snapshot(): AuthAuditSnapshot {
    const totals = { ...this.totals };
    return {
      cap: this.cap,
      total: totals["wrong-token"] + totals["rate-limited"] + totals["drive-by"],
      totals,
      entries: this.ring.slice().reverse().map((e) => ({ ...e })),
    };
  }
}
