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
  return h === "127.0.0.1" || h === "::1" || h === "localhost" || h.startsWith("127.");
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
