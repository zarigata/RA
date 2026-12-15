// Board auth (P4.6 v2): the daemon serves transcripts-adjacent state, so
// anything beyond loopback needs a token. Loopback is the safe default bind;
// a token, when configured, is enforced on every bind.
//
// Token sources, first hit wins: explicit option → RA_WEB_TOKEN env →
// ~/.ra/web-token (generated + persisted 0600 on first non-loopback start).
// Clients present it as `Authorization: Bearer …`, `x-ra-token`, the
// `ra_token` cookie, or `?token=` (which sets the cookie for the browser).

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RA_GLOBAL } from "../../../anubis/src/config.ts";

export const TOKEN_COOKIE = "ra_token";

export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  // Numeric 127/8 only: "127.0.0.1.evil.example" is an attacker hostname,
  // not loopback (drive-by guard, 2026-12-15).
  return h === "::1" || h === "localhost" || /^127(?:\.\d{1,3}){3}$/.test(h);
}

export function tokenFilePath(): string {
  return join(RA_GLOBAL, "web-token");
}

function readPersistedToken(): string | null {
  try {
    const p = tokenFilePath();
    if (!existsSync(p)) return null;
    const t = readFileSync(p, "utf-8").trim();
    return t.length >= 16 ? t : null;
  } catch {
    return null;
  }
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
  const configured = explicitToken ?? process.env.RA_WEB_TOKEN ?? undefined;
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
  if (!presented) return false;
  const a = createHash("sha256").update(expected).digest();
  const b = createHash("sha256").update(presented).digest();
  return timingSafeEqual(a, b);
}

/** Pull the presented token from header, cookie, or query — in that order. */
export function presentedToken(req: Request, url: URL): string | null {
  const auth = req.headers.get("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  const header = req.headers.get("x-ra-token");
  if (header) return header.trim();
  const cookie = req.headers.get("cookie") ?? "";
  for (const part of cookie.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === TOKEN_COOKIE) return decodeURIComponent(rest.join("="));
  }
  return url.searchParams.get("token");
}

export function tokenCookieHeader(token: string): string {
  return `${TOKEN_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`;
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
export function driveByRefusal(req: Request, url: URL, bindHost: string): string | null {
  const hostHeader = (req.headers.get("host") ?? url.host).trim().toLowerCase();
  const hostname = hostnameOf(hostHeader);
  const bind = bindHost.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const wildcard = bind === "0.0.0.0" || bind === "::" || bind === "*";
  if (!wildcard) {
    const hostOk = isLoopbackHostname(bind)
      ? isLoopbackHostname(hostname)
      : hostname === bind || isLoopbackHostname(hostname);
    if (!hostOk) {
      return `drive-by refused: untrusted Host "${shown(hostHeader)}" for this daemon (DNS-rebinding guard)`;
    }
  }
  const origin = req.headers.get("origin");
  if (origin !== null) {
    let originHost: string | null = null;
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      originHost = null;
    }
    if (!originHost || originHost !== hostHeader) {
      return `drive-by refused: cross-origin request from "${shown(origin)}" (the Board is same-origin only)`;
    }
  }
  const fetchSite = req.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (fetchSite === "cross-site" && req.method !== "GET" && req.method !== "HEAD") {
    return "drive-by refused: cross-site request to a state-changing route (Sec-Fetch-Site guard)";
  }
  return null;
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

export function resolveAuthFailureLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value < 1) return AUTH_FAILURE_LIMIT;
  return Math.min(Math.floor(value), AUTH_FAILURE_LIMIT_CEILING);
}

export function resolveAuthFailureWindowMs(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value < 1) return AUTH_FAILURE_WINDOW_MS;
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
      Number.isFinite(maxClients) && maxClients >= 1 ? Math.floor(maxClients) : AUTH_FAILURE_MAX_CLIENTS;
  }

  /** Tracked client buckets (test/observability surface). */
  get size(): number {
    return this.failures.size;
  }

  private key(client: string | null | undefined): string {
    // Unknown address shares one conservative bucket; cap the key so
    // a hostile address string cannot bloat the map entry.
    const k = (client ?? "").trim().toLowerCase().slice(0, 64);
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
    const kept = this.prune(this.key(client), now);
    if (kept.length < this.limit) return { limited: false, retryAfterMs: 0 };
    // Retry once the oldest in-window failure ages out.
    return { limited: true, retryAfterMs: Math.max(1, kept[0]! + this.windowMs - now) };
  }

  recordFailure(client: string | null | undefined, now: number = Date.now()): void {
    const key = this.key(client);
    const kept = this.prune(key, now);
    kept.push(now);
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
