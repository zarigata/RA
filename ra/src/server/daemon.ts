// Background daemon — owns session state over HTTP. The TUI/CLI is a thin
// client that talks to this daemon, so sessions survive terminal disconnects
// and multiple clients can share state. It also serves the Board (P4.6 v2):
// server-rendered page + SSE live push, loopback by default, token auth on
// any non-loopback bind (see auth.ts).

import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadSession, appendMessage, listSessionSummaries, deleteSession, type Session } from "./session.ts";
import { AgentTreeStore, BOARD_API_ROUTES, BOARD_CSS, BOARD_FAVICON_SVG, buildBoardLiveState, buildBoardState, buildBoardTelemetry, buildWebState, CLIENT_JS, handleBoardApi, THEME_INIT_JS, renderBoard, type TreeEvent } from "./web.ts";
import { readLoopHealth } from "../meta-watch/loop-health.ts";
import { AuthAuditLog, AuthFailureLimiter, driveByRefusalDetail, isLoopbackHost, isTokenCookieExpired, presentedTokenDetail, resolveAuth, shouldRenewTokenCookie, tokenCookieHeader, tokenMatches, type PresentedToken, type ResolvedAuth } from "./auth.ts";
import { checkpointContentBounded, checkpointDiffLineRefusal, checkpointTargetPath, CHECKPOINT_DIFF_MAX_BYTES } from "./checkpoint.ts";
import { readTextFileBounded } from "./bounded-json.ts";
import { BRAND } from "../brand.ts";
import { diffLines } from "../diff.ts";
import { listHarnessProfiles } from "../harness/matrix.ts";
import { resolveRunHarness } from "../harness/wiring.ts";
import { listWorkflowRuns, WorkflowRunsError } from "../workflows/runs.ts";
import { compareWorkflowRuns, summarizeWorkflowRun, WorkflowCompareError } from "./run-compare.ts";
import { BoardRunManager } from "./board-run.ts";
import { BoardWorkflowManager } from "./board-workflow.ts";
import { closeMcpPool } from "../mcp.ts";

export interface DaemonOptions {
  port?: number;
  /** Bind address. Defaults to env `RA_DAEMON_HOST`, then loopback
   *  `127.0.0.1`. Non-loopback binds always require a token. */
  host?: string;
  /** Explicit web token (overrides RA_WEB_TOKEN / ~/.ra/web-token). */
  token?: string;
  /** Project directory for Board data (swarms, checkpoints). Default: cwd. */
  cwd?: string;
  /** Total request-body read deadline in ms (slowloris guard).
   *  Default REQUEST_BODY_READ_TIMEOUT_MS; invalid values fall back
   *  to the default so the guard cannot be disabled by accident. */
  bodyReadTimeoutMs?: number;
  /** Max concurrent SSE subscribers on GET /api/events.
   *  Default MAX_SSE_SUBSCRIBERS; invalid values fall back to the
   *  default and oversized values clamp, so the guard cannot be
   *  disabled by accident. */
  maxSseSubscribers?: number;
  /** Max queued (undelivered) SSE bytes per subscriber before it
   *  counts as a slow consumer and is dropped. Default
   *  SSE_MAX_QUEUED_BYTES; invalid values fall back to the default
   *  and oversized values clamp, so the guard cannot be disabled
   *  by accident. */
  maxSseQueuedBytes?: number;
  /** Presented-but-wrong tokens allowed per client address inside
   *  authFailureWindowMs before 429. Default AUTH_FAILURE_LIMIT;
   *  invalid values fall back, oversized clamp (auth.ts). */
  authFailureLimit?: number;
  /** Sliding window for authFailureLimit, ms. Default
   *  AUTH_FAILURE_WINDOW_MS; invalid fall back, oversized clamp. */
  authFailureWindowMs?: number;
  /** Slow-handler deadline in ms for non-SSE routes (504 past it).
   *  Default HANDLER_TIMEOUT_MS; invalid values fall back and
   *  oversized clamp. Bun's idleTimeout is pinned above it so a
   *  slow-but-legitimate handler (skill URL import fetches up to
   *  15 s) is never silently socket-dropped at Bun's 10 s default. */
  handlerTimeoutMs?: number;
  /** Max concurrent in-flight non-SSE requests (503 + Retry-After
   *  past it). Default MAX_IN_FLIGHT_REQUESTS; invalid values fall
   *  back and oversized clamp, so the guard cannot be disabled by
   *  accident. SSE (/api/events, subscriber-capped) and /health
   *  (cheap liveness) are exempt — see withInFlightCap. */
  maxInFlightRequests?: number;
  /** Graceful-shutdown drain deadline in ms: how long raShutdown
   *  waits for in-flight requests to finish before force-closing
   *  connections. Default SHUTDOWN_DRAIN_MS; 0 means no drain
   *  (explicit operator choice); invalid values fall back and
   *  oversized clamp, so a typo cannot hang shutdown forever. */
  shutdownDrainMs?: number;
}

const DEFAULT_PORT = 8080;
const DEFAULT_HOST = "127.0.0.1";

function json(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders },
  });
}

function readBody(req: Request): Promise<Record<string, unknown>> {
  return req.json().catch(() => ({}));
}

/** Bodies below this stay identity: gzip framing would eat the saving. */
export const GZIP_MIN_BYTES = 1024;

/** True when Accept-Encoding allows gzip: explicit `gzip` or `*` with
 *  q > 0; an explicit `gzip;q=0` refusal always wins. */
export function acceptsGzip(header: string | null): boolean {
  if (!header) return false;
  let star = false;
  for (const part of header.split(",")) {
    const [token, ...params] = part.split(";").map((s) => s.trim().toLowerCase());
    if (token !== "gzip" && token !== "*") continue;
    let q = 1;
    for (const p of params) {
      if (p.startsWith("q=")) q = Number(p.slice(2));
    }
    if (token === "gzip") return q > 0;
    star = q > 0;
  }
  return star;
}

/** Gzip a GET 200 HTML/JSON response when the client accepts it
 *  (P9 performance: Board HTML ~313 KB -> ~61 KB measured 2026-12-15,
 *  worst on the remote Board). Everything else passes through
 *  untouched: SSE streams, small bodies, errors, non-GET, and
 *  already-encoded responses. Headers (incl. Set-Cookie) preserved;
 *  `Vary: Accept-Encoding` added so caches key on it. */
export async function maybeGzip(req: Request, res: Response): Promise<Response> {
  if ((req.method !== "GET" && req.method !== "HEAD") || res.status !== 200) return res;
  if (res.headers.has("Content-Encoding")) return res;
  const type = res.headers.get("Content-Type") ?? "";
  if (!type.startsWith("text/html") && !type.startsWith("application/json")) return res;
  if (!acceptsGzip(req.headers.get("Accept-Encoding"))) return res;
  const declared = Number(res.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > 0 && declared < GZIP_MIN_BYTES) return res;
  const body = new Uint8Array(await res.arrayBuffer());
  const headers = new Headers(res.headers);
  headers.delete("Content-Length");
  if (body.byteLength < GZIP_MIN_BYTES) {
    return new Response(body, { status: res.status, headers });
  }
  headers.set("Content-Encoding", "gzip");
  const vary = headers.get("Vary");
  if (!vary) headers.set("Vary", "Accept-Encoding");
  else if (!vary.toLowerCase().includes("accept-encoding")) headers.set("Vary", `${vary}, Accept-Encoding`);
  return new Response(Bun.gzipSync(body), { status: res.status, headers });
}

/** Weak ETag for a body: length + sha256 prefix. Weak on purpose —
 *  gzip and identity encodings of the same body share it under weak
 *  comparison (RFC 9110), so maybeGzip needs no ETag rewriting. */
export function weakEtag(body: Uint8Array): string {
  const hash = new Bun.CryptoHasher("sha256").update(body).digest("hex");
  return `W/"${body.byteLength}-${hash.slice(0, 32)}"`;
}

/** True when an If-None-Match header matches `etag` under weak
 *  comparison: `*`, a comma list, and optional `W/` prefixes all
 *  count. Junk never matches; oversized headers are ignored whole
 *  (hostile input must not turn parsing into work). */
export function ifNoneMatchMatches(header: string | null, etag: string): boolean {
  if (!header || header.length > 8192) return false;
  const bare = (tag: string) => tag.trim().replace(/^W\//, "");
  const target = bare(etag);
  for (const part of header.split(",")) {
    const candidate = part.trim();
    if (candidate === "*") return true;
    if (candidate && bare(candidate) === target) return true;
  }
  return false;
}

/** Conditional requests for GET 200 HTML/JSON/SVG (P9 performance,
 *  follow-on to gzip): stamp a weak ETag + `Cache-Control: private,
 *  no-cache` (browser may store, must revalidate; shared caches never
 *  hold an authed Board) and answer a matching If-None-Match with a
 *  bodyless 304. Saves transfer on reload/revalidation, not render
 *  CPU — the handler still builds the body to hash it. Everything
 *  else passes through untouched: SSE, errors (a 304 must never mask
 *  a 401), non-GET, pre-encoded, Set-Cookie-bearing (never swallow
 *  the token cookie), and handler-declared `no-store`. A handler-set
 *  ETag is respected, not overwritten. */
export async function maybeNotModified(req: Request, res: Response): Promise<Response> {
  if ((req.method !== "GET" && req.method !== "HEAD") || res.status !== 200) return res;
  if (res.headers.has("Content-Encoding") || res.headers.has("Set-Cookie")) return res;
  const type = res.headers.get("Content-Type") ?? "";
  if (!type.startsWith("text/html") && !type.startsWith("application/json") && !type.startsWith("image/svg+xml")) return res;
  if ((res.headers.get("Cache-Control") ?? "").toLowerCase().includes("no-store")) return res;
  const body = new Uint8Array(await res.arrayBuffer());
  const headers = new Headers(res.headers);
  headers.delete("Content-Length");
  const etag = headers.get("ETag") ?? weakEtag(body);
  headers.set("ETag", etag);
  if (!headers.has("Cache-Control")) headers.set("Cache-Control", "private, no-cache");
  const vary = headers.get("Vary");
  if (!vary) headers.set("Vary", "Accept-Encoding");
  else if (!vary.toLowerCase().includes("accept-encoding")) headers.set("Vary", `${vary}, Accept-Encoding`);
  if (ifNoneMatchMatches(req.headers.get("If-None-Match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(body, { status: res.status, headers });
}

/** HEAD mirrors GET (RFC 9110): same status and headers — ETag,
 *  Cache-Control, negotiated gzip — with an empty body, and
 *  Content-Length naming the body GET would have sent, so
 *  health-checkers/monitors/caches can probe the Board/daemon
 *  without a full transfer (HEAD 404'd on every route before
 *  2026-12-15). Runs last in the chain, after conditional + gzip,
 *  so parity is by construction. 304/204 stay as-is; an SSE
 *  response is cancelled, never read (it would hang). */
export async function stripBodyForHead(req: Request, res: Response): Promise<Response> {
  if (req.method !== "HEAD") return res;
  const headers = new Headers(res.headers);
  const type = headers.get("Content-Type") ?? "";
  if (type.startsWith("text/event-stream")) {
    try { await res.body?.cancel(); } catch { /* already closed */ }
    headers.delete("Content-Length");
    return new Response(null, { status: res.status, headers });
  }
  if (res.status === 204 || res.status === 304 || !res.body) {
    return new Response(null, { status: res.status, headers });
  }
  const body = new Uint8Array(await res.arrayBuffer());
  headers.set("Content-Length", String(body.byteLength));
  return new Response(null, { status: res.status, headers });
}

/** Daemon-owned routes: path -> verbs answered (Board API routes
 *  live in BOARD_API_ROUTES beside their handler). GET implies HEAD
 *  (alias above) and every known route answers OPTIONS. */
export const DAEMON_ROUTES: Readonly<Record<string, readonly string[]>> = {
  "/health": ["GET"],
  "/": ["GET"],
  "/dashboard": ["GET"],
  "/favicon.svg": ["GET"],
  "/favicon.ico": ["GET"],
  "/api/events": ["GET"],
  "/api/state": ["GET"],
  "/api/board": ["GET"],
  "/api/auth-audit": ["GET"],
  "/api/loop-health": ["GET"],
  "/api/diff": ["GET"],
  "/api/workflow-runs": ["GET"],
  "/api/workflow-compare": ["GET"],
  "/api/tree": ["GET"],
  "/api/tree/event": ["POST"],
  "/api/harness": ["GET"],
  "/sessions": ["GET"],
  "/session": ["GET", "POST", "DELETE"],
};

const METHOD_ORDER = ["GET", "HEAD", "POST", "DELETE", "OPTIONS"] as const;

/** Verbs a known route answers, canonical order, for Allow headers
 *  (OPTIONS + 405, P9 HTTP correctness: wrong-verb requests used to
 *  get a false 404 "not found" with no hint of the right verb).
 *  Null for unknown paths — those stay 404 for every method. */
export function allowedMethods(path: string): string[] | null {
  const verbs = DAEMON_ROUTES[path] ?? BOARD_API_ROUTES[path];
  if (!verbs) return null;
  const allowed = new Set(verbs);
  if (allowed.has("GET")) allowed.add("HEAD");
  allowed.add("OPTIONS");
  return METHOD_ORDER.filter((m) => allowed.has(m));
}

/** sha256 CSP hash source for one inline block, computed from the
 *  exact constant renderBoard embeds — drift is impossible without
 *  the header following, and tests recompute from rendered HTML. */
function cspHashSource(inlineBlock: string): string {
  const digest = new Bun.CryptoHasher("sha256").update(inlineBlock).digest("base64");
  return `'sha256-${digest}'`;
}

/** Browser-enforced security headers stamped on EVERY daemon
 *  response (P9 security, 2026-12-15; extends the drive-by guard in
 *  auth.ts, which is server-side): the Board's Run/approval buttons
 *  must not be frameable (clickjacking), bodies must not be
 *  MIME-sniffed into something executable, and the token-bearing
 *  `?token=` URL (auth.ts) must never leak via Referer. Static
 *  values only — nothing request-derived is ever reflected into a
 *  header, so header injection is impossible by construction.
 *  CSP hash migration (2026-12-15, follow-on residual): the Board
 *  is one inline <script> + one inline <style> whose contents are
 *  compile-time constants with no interpolation, so script-src /
 *  style-src carry their sha256 hashes instead of 'unsafe-inline'
 *  — any other inline script/style, inline event handler, or
 *  style attribute is refused by the browser. Hashes (not a
 *  per-response nonce) keep the header static and the Board body
 *  byte-stable, so ETag/304 + gzip behaviour is unchanged. The
 *  application/json state block is a non-executable data block,
 *  outside script-src. Everything else stays locked down
 *  (default-src 'none', connect-src 'self' for fetch + EventSource
 *  SSE, img-src 'self', no objects/forms/base hijack, no framing).
 *  No HSTS: the daemon is loopback http by design — HSTS there is
 *  ignored at best and harmful if host:port is ever reused;
 *  revisit only if RA terminates TLS itself. No CORS headers:
 *  same-origin only (OPTIONS slice). */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy":
    `default-src 'none'; script-src ${cspHashSource(CLIENT_JS)} ${cspHashSource(THEME_INIT_JS)}; style-src ${cspHashSource(BOARD_CSS)}; ` +
    "connect-src 'self'; img-src 'self'; object-src 'none'; base-uri 'self'; " +
    "form-action 'self'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy":
    "camera=(), microphone=(), geolocation=(), payment=(), usb=(), " +
    "accelerometer=(), gyroscope=(), magnetometer=()",
  "Cross-Origin-Resource-Policy": "same-origin",
};

/** Stamp SECURITY_HEADERS onto a response, overwriting any
 *  handler-set values (the set is static and non-negotiable).
 *  Runs outermost in the fetch chain so errors (401/403/404/405),
 *  HEAD/OPTIONS/304, gzip variants, and the SSE stream all carry
 *  it — no route can bypass. Body stream passes through unread. */
export function withSecurityHeaders(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/** Hard cap on request bodies (P9 security, 2026-12-15): every POST
 *  handler used to `req.json()` unbounded, so the 50,000-char prompt
 *  limit was only checked after the whole body was buffered+parsed
 *  and a huge POST was a memory DoS against the daemon that owns
 *  sessions. 1 MiB PROVISIONAL: prompt max 50k chars ≈ 200 KB
 *  worst-case UTF-8, skill-import paste keeps headroom. */
export const MAX_REQUEST_BODY_BYTES = 1_048_576;

/** Per-route body caps (P9 security, 2026-12-15; residual of the
 *  global cap above): size each route to its real contract so a
 *  token/approval route no longer buffers 1 MiB of junk before its
 *  own 400. All values PROVISIONAL for director retune, each with
 *  headroom over the worst legitimate payload:
 *  - control (stop/deny/approval/undo/skills confirm+remove):
 *    ids, tokens, names only — 16 KiB.
 *  - prompt (/api/promptup): 50,000-char limit; worst JSON is
 *    control-char escapes at 6 bytes/char = 300 KB — 384 KiB.
 *  - run (/api/run): prompt as above PLUS composer picture uploads
 *    (W1-M4 residual): 4 images x 5 MiB base64 = 27,962,028 bytes —
 *    28 MiB cap, sized to the attach contract, still hard-bounded;
 *    the handler re-validates count/size/sniff before any use.
 *  - workflow preview/launch: 32 inputs x 4,000 chars; worst JSON
 *    escapes 768 KB — 768 KiB + frame headroom via 800 KiB.
 *  - skills import preview: 256 KiB SKILL.md paste; quote/backslash
 *    doubling worst ~512 KB — 640 KiB (a paste of pure control
 *    chars escapes larger and 413s; it is not a valid SKILL.md).
 *  - skills new preview: 8,000-char instructions + one-line fields;
 *    worst JSON escapes ~48 KB — 64 KiB.
 *  - skills edit save: same 8,000-char instructions cap + one-line
 *    fields + base hash — 64 KiB; edit load is name+mode — 16 KiB.
 *  - tree event: role/task/result (result sliced to 2,000) — 64 KiB.
 *  - /session POST keeps the global 1 MiB (message content from
 *    the TUI); DELETE /session is control-sized. Unknown/future
 *    routes fall back to the global cap, never uncapped. */
export const ROUTE_BODY_CAPS: Readonly<Record<string, number>> = {
  "/api/run/stop": 16_384,
  "/api/run/approval": 16_384,
  "/api/workflows/deny": 16_384,
  "/api/workflows/stop": 16_384,
  "/api/workflows/approval": 16_384,
  "/api/undo/preview": 16_384,
  "/api/undo": 16_384,
  "/api/undo/deny": 16_384,
  "/api/skills/import/confirm": 16_384,
  "/api/skills/import/deny": 16_384,
  "/api/skills/remove/preview": 16_384,
  "/api/skills/remove/confirm": 16_384,
  "/api/skills/remove/deny": 16_384,
  "/api/skills/new/confirm": 16_384,
  "/api/skills/new/deny": 16_384,
  "/api/skills/new/preview": 65_536,
  "/api/skills/show": 16_384,
  "/api/skills/edit/load": 16_384,
  "/api/skills/edit": 65_536,
  "/api/ui-settings": 16_384,
  "/api/run": 29_360_128,
  "/api/promptup": 393_216,
  "/api/workflows/preview": 819_200,
  "/api/workflows/launch": 819_200,
  "/api/skills/import/preview": 655_360,
  "/api/tree/event": 65_536,
};

/** Body cap for one route+method; global cap as the fallback. */
export function requestBodyCap(path: string, method: string): number {
  if (path === "/session" && method === "DELETE") return 16_384;
  return ROUTE_BODY_CAPS[path] ?? MAX_REQUEST_BODY_BYTES;
}

/** Total request-body read deadline (P9 security, 2026-12-15;
 *  residual of the size caps above): bodies were size-capped but
 *  not time-capped, so a client dripping bytes slowly — or stalled
 *  mid-body — held the handler/connection indefinitely (slowloris
 *  against the daemon that owns sessions). 10 s PROVISIONAL: the
 *  worst legitimate body is 1 MiB, so the floor is ~100 KB/s,
 *  generous on loopback and slow links alike. Total, not idle:
 *  drip-fed chunks do not reset the clock. */
export const REQUEST_BODY_READ_TIMEOUT_MS = 10_000;

export type CappedBody =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: "too_large" | "read_error" | "timeout" };

/** Read a request body with a hard byte cap and a total read
 *  deadline, streaming: a declared Content-Length over the cap
 *  refuses without reading a byte, a chunked / lying-length body
 *  is cut off (reader cancelled) the moment it crosses the cap —
 *  memory stays bounded by cap + one chunk either way — and a
 *  body that has not finished within `timeoutMs` is cancelled
 *  and reported as its own outcome. No body reads as empty. A
 *  stream error is never misreported as too-large or timeout.
 *  An invalid timeout (non-finite / <= 0) falls back to the
 *  default so the deadline cannot be disabled by accident. */
export async function readBodyCapped(
  req: Request,
  cap = MAX_REQUEST_BODY_BYTES,
  timeoutMs = REQUEST_BODY_READ_TIMEOUT_MS,
): Promise<CappedBody> {
  const declared = Number(req.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > cap) {
    try { await req.body?.cancel(); } catch { /* already closed */ }
    return { ok: false, reason: "too_large" };
  }
  if (!req.body) return { ok: true, bytes: new Uint8Array(0) };
  const deadlineMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : REQUEST_BODY_READ_TIMEOUT_MS;
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), deadlineMs);
  });
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), expired]);
      if (next === "timeout") {
        // Cancel without letting cleanup extend the deadline
        // unboundedly: a hostile stream whose cancel() never
        // settles gets a short grace, then we answer anyway.
        await Promise.race([
          reader.cancel().catch(() => { /* already closed */ }),
          new Promise((resolve) => setTimeout(resolve, 250)),
        ]);
        return { ok: false, reason: "timeout" };
      }
      const { done, value } = next;
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > cap) {
        try { await reader.cancel(); } catch { /* already closed */ }
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: "read_error" };
  } finally {
    clearTimeout(timer);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}

/** Slow-handler deadline (P9 native-skills/starter reliability,
 *  2026-12-15): Bun.serve's default idleTimeout is 10 s, so any
 *  handler that sends nothing for 10 s had its socket silently
 *  dropped (measured: curl exit 52, empty reply, no JSON) — but
 *  skill URL import legitimately fetches with a 15 s timeout
 *  (URL_IMPORT_CAPS in skills-import.ts), so a starter user
 *  importing from a slow-but-working link got a generic fetch
 *  failure instead of RA's plain-words answer, and the fetch's
 *  own honest 15 s failure was unreachable. Non-SSE handlers now
 *  get an honest deadline: 45 s PROVISIONAL (3x the longest
 *  legitimate handler wait), answered as 504 JSON, never a
 *  silent drop. SSE is long-lived by design and excluded — it is
 *  bounded by the subscriber cap + queued-byte budget below and
 *  kept warm by telemetry (5 s) + heartbeat (15 s). */
export const HANDLER_TIMEOUT_MS = 45_000;
/** Ceiling for an injected handler deadline: stays under Bun's
 *  255 s idleTimeout maximum with headroom, so an operator value
 *  cannot re-open the silent-drop hole. PROVISIONAL. */
export const HANDLER_TIMEOUT_CEILING_MS = 240_000;

/** Resolve an injected handler deadline: invalid values fall back
 *  to the default and oversized values clamp, so the guard cannot
 *  be disabled by accident (same pattern as the SSE caps). */
export function resolveHandlerTimeoutMs(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return HANDLER_TIMEOUT_MS;
  return Math.min(Math.floor(value), HANDLER_TIMEOUT_CEILING_MS);
}

/** Bun idleTimeout (seconds) for a handler deadline: always above
 *  the deadline so Bun never pre-empts the honest 504 with a
 *  silent socket drop, and above the SSE heartbeat cadence.
 *  Clamped to Bun's 255 s maximum. */
export function daemonIdleTimeoutSeconds(handlerTimeoutMs: number): number {
  const deadline = resolveHandlerTimeoutMs(handlerTimeoutMs);
  return Math.min(255, Math.ceil(deadline / 1000) + 15);
}

/** True for the long-lived SSE route, which the handler deadline
 *  must never cut (HEAD mirrors GET there and returns headers
 *  immediately, but is excluded by the same rule for symmetry). */
export function isSseRoute(req: Request): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  try {
    return new URL(req.url).pathname === "/api/events";
  } catch {
    return false;
  }
}

/** Race a handler against the slow-handler deadline. Fast
 *  handlers pass through untouched; a handler still running at
 *  the deadline answers 504 `handler_timeout` (advanced message
 *  + starter plainMessage + numeric timeoutMs). The handler is
 *  not cancelled — JS promises cannot be — so it may still finish
 *  in the background; the generous deadline keeps that to
 *  pathological cases, and a late rejection is swallowed so it
 *  can never crash the daemon as an unhandled rejection. */
export async function withHandlerDeadline(
  req: Request,
  handler: Promise<Response>,
  timeoutMs: number = HANDLER_TIMEOUT_MS,
): Promise<Response> {
  if (isSseRoute(req)) return handler;
  const deadlineMs = resolveHandlerTimeoutMs(timeoutMs);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), deadlineMs);
  });
  try {
    const winner = await Promise.race([handler, expired]);
    if (winner !== "timeout") return winner;
    handler.catch(() => { /* late failure after 504: already answered */ });
    const seconds = Math.round(deadlineMs / 1000);
    return json(
      {
        ok: false,
        error: "handler_timeout",
        message: `Request handler did not answer within ${deadlineMs} ms; the daemon is still running and the request may still complete in the background.`,
        plainMessage: `That took longer than ${seconds} seconds, so ${BRAND.proseName} stopped waiting for an answer. ${BRAND.proseName} itself is still running — check the page again in a moment, and try once more if nothing changed.`,
        timeoutMs: deadlineMs,
      },
      504,
    );
  } finally {
    clearTimeout(timer);
  }
}

/** Global in-flight request cap (P9 starter/advanced reliability,
 *  2026-12-15): the handler deadline above bounds how LONG one
 *  non-SSE request may run, but concurrency was unbounded — a
 *  burst of slow requests (skill URL-import fetches up to 15 s,
 *  wedged handlers, slow bodies) piled up sockets/memory without
 *  limit and the starter user got hangs instead of an honest
 *  "busy, try again in a moment". 64 PROVISIONAL: legit use is a
 *  few Board tabs (each load is a handful of fetches, polls are
 *  in-flight-guarded client-side) plus CLI/TUI clients; the
 *  headroom covers many windows/monitors, not a flood. Past the
 *  cap the answer is an immediate retryable 503 — never a silent
 *  queue, which would just move the hang. */
export const MAX_IN_FLIGHT_REQUESTS = 64;

/** Hard ceiling for an operator-injected cap: a value past this
 *  is a typo that would silently disable the guard, so it clamps
 *  instead of applying. PROVISIONAL. */
export const MAX_IN_FLIGHT_REQUESTS_CEILING = 1024;

/** Retry-After seconds on the busy 503 (matches the SSE
 *  subscriber-cap 503). PROVISIONAL: long enough for a wedged
 *  handler burst to drain, short enough to feel responsive. */
export const IN_FLIGHT_RETRY_AFTER_SECONDS = 5;

/** Resolve an injected in-flight cap: a finite value >= 1 floors
 *  to an integer and clamps to the ceiling; anything else
 *  (undefined, 0, negative, NaN, Infinity) falls back to the
 *  default so the guard cannot be disabled by accident (same
 *  pattern as the SSE caps). */
export function resolveMaxInFlightRequests(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value < 1) return MAX_IN_FLIGHT_REQUESTS;
  return Math.min(Math.floor(value), MAX_IN_FLIGHT_REQUESTS_CEILING);
}

/** Routes exempt from the in-flight cap. SSE is long-lived by
 *  design and already bounded by the subscriber cap + queued-byte
 *  budget. /health is exempt PROVISIONAL: it is a trivial
 *  synchronous liveness answer (pid only, no state, no body read;
 *  its 405/OPTIONS answers are equally cheap), and exempting it
 *  lets the Board/monitors distinguish "busy" from "dead" while
 *  saturated instead of reporting the daemon down. The drive-by
 *  guard still runs inside handleRequest for /health. */
export function isInFlightExemptRoute(req: Request): boolean {
  if (isSseRoute(req)) return true;
  try {
    return new URL(req.url).pathname === "/health";
  } catch {
    return false;
  }
}

/** In-flight counter with the cap in one place (unit-testable
 *  without live sockets). Release is idempotent and floored at
 *  zero, so a double-release can never mint extra slots. */
export class InFlightRequestLimiter {
  readonly cap: number;
  private activeCount = 0;

  constructor(cap: number | undefined = undefined) {
    this.cap = resolveMaxInFlightRequests(cap);
  }

  get active(): number {
    return this.activeCount;
  }

  get full(): boolean {
    return this.activeCount >= this.cap;
  }

  /** Take a slot; false (nothing taken) at the cap. */
  tryAcquire(): boolean {
    if (this.full) return false;
    this.activeCount += 1;
    return true;
  }

  /** Free a slot. Idempotent; never below zero. */
  release(): void {
    if (this.activeCount > 0) this.activeCount -= 1;
  }
}

/** Run `produce` under the in-flight cap. Exempt routes (SSE,
 *  /health) pass straight through. Over cap, `produce` is never
 *  invoked — no handler side effects, no token comparison (the
 *  guessing oracle stays shut), no cookie — and the answer is an
 *  immediate 503 `too_many_requests` in the same shape as the
 *  429/504 refusals (advanced message + starter plainMessage +
 *  numeric limit/retryAfterSeconds) with Retry-After. That the
 *  busy answer precedes drive-by/auth checks only while
 *  saturated is safe: it reveals nothing /health does not, and
 *  carries no CORS headers for a drive-by page to read.
 *  The slot is freed on EVERY exit path — normal return, handler
 *  throw, deadline 504 (produce resolves with it), and client
 *  disconnect (req.signal abort frees the slot even if the
 *  handler keeps running in the background, mirroring the 504
 *  semantics; release is idempotent so the later finally is a
 *  no-op). A leak here would be a permanent 503, so the tests
 *  pin each path. */
export async function withInFlightCap(
  req: Request,
  limiter: InFlightRequestLimiter,
  produce: () => Promise<Response>,
): Promise<Response> {
  if (isInFlightExemptRoute(req)) return produce();
  if (!limiter.tryAcquire()) {
    return json(
      {
        ok: false,
        error: "too_many_requests",
        message: `Too many requests already in flight: the limit is ${limiter.cap} concurrent requests; retry after ${IN_FLIGHT_RETRY_AFTER_SECONDS} seconds.`,
        plainMessage: `${BRAND.proseName} is busy answering a lot of requests at once, so it could not take this one. Nothing was run or changed — wait a moment, then try again.`,
        limit: limiter.cap,
        retryAfterSeconds: IN_FLIGHT_RETRY_AFTER_SECONDS,
      },
      503,
      { "Retry-After": String(IN_FLIGHT_RETRY_AFTER_SECONDS) },
    );
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    limiter.release();
  };
  const signal = req.signal;
  if (signal.aborted) release();
  else signal.addEventListener("abort", release, { once: true });
  try {
    return await produce();
  } finally {
    signal.removeEventListener("abort", release);
    release();
  }
}

type SseController = ReadableStreamDefaultController<Uint8Array>;

/** Cap on concurrent SSE subscribers (P9 security/performance,
 *  2026-12-15; response-stream residual of the request-body caps
 *  above): the subscriber set was unbounded and every broadcast
 *  enqueued a full state/telemetry frame per connection, so N
 *  idle connections amplified memory + CPU against the daemon
 *  that owns sessions. 64 PROVISIONAL: legit use is a few Board
 *  tabs; the headroom covers many windows/monitors, not a flood. */
export const MAX_SSE_SUBSCRIBERS = 64;

/** Hard ceiling for an operator-injected cap: a value past this
 *  is a typo that would silently disable the guard, so it clamps
 *  instead of applying. PROVISIONAL. */
export const MAX_SSE_SUBSCRIBERS_CEILING = 1024;

/** Frames one subscriber stream may queue undelivered before it
 *  counts as a slow consumer. Kept as a count bound alongside
 *  the byte bound below (via the per-frame cost floor in
 *  `sseFrameQueueCost`), so a flood of tiny heartbeat frames
 *  cannot queue unbounded frame objects under the byte budget.
 *  16 PROVISIONAL: state + telemetry + heartbeat bursts for a
 *  healthy tab are a handful of frames; a client 16 frames
 *  behind is not reading. */
export const SSE_MAX_QUEUED_FRAMES = 16;

/** Queued (undelivered) bytes one subscriber stream may hold
 *  before it counts as a slow consumer (P9, 2026-12-15; the
 *  frame-count bound alone let 16 large state frames queue:
 *  measured state frame 45,140 B empty-tree, ~576 KB with 128
 *  maxed tree nodes, telemetry ~1-2.5 KB, heartbeat 13 B — so
 *  ~9.2 MB per non-draining subscriber, ~590 MB at the 64 cap).
 *  1 MiB PROVISIONAL: holds one maxed state frame plus telemetry
 *  headroom; worst case at the subscriber cap is ~64 MiB. */
export const SSE_MAX_QUEUED_BYTES = 1024 * 1024;

/** Hard ceiling for an operator-injected byte budget: a value
 *  past this is a typo that would silently disable the guard,
 *  so it clamps instead of applying. PROVISIONAL. */
export const SSE_MAX_QUEUED_BYTES_CEILING = 16 * 1024 * 1024;

/** Resolve an injected byte budget: a finite value >= 1 floors
 *  to an integer and clamps to the ceiling; anything else
 *  (undefined, 0, negative, NaN, Infinity) falls back to the
 *  default so the guard cannot be disabled by accident. */
export function resolveSseQueuedBytes(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value < 1) return SSE_MAX_QUEUED_BYTES;
  return Math.min(Math.floor(value), SSE_MAX_QUEUED_BYTES_CEILING);
}

/** What one queued frame costs against the byte budget: its
 *  real byte length, floored at budget/SSE_MAX_QUEUED_FRAMES so
 *  the frame-count bound survives for tiny frames (16 queued
 *  heartbeats exhaust the budget exactly like 16 state frames
 *  did under the count-only bound). */
export function sseFrameQueueCost(frameBytes: number, budget: number): number {
  return Math.max(frameBytes, Math.ceil(budget / SSE_MAX_QUEUED_FRAMES));
}

/** Queuing strategy for a subscriber stream: highWaterMark is
 *  the byte budget and `size()` charges each frame its
 *  `sseFrameQueueCost`, so `desiredSize` reads as remaining
 *  queued-byte budget. */
export function sseQueuingStrategy(budget: number): QueuingStrategy<Uint8Array> {
  return {
    highWaterMark: budget,
    size: (frame) => sseFrameQueueCost(frame.byteLength, budget),
  };
}

/** Resolve an injected subscriber cap: a finite value >= 1 floors
 *  to an integer and clamps to the ceiling; anything else
 *  (undefined, 0, negative, NaN, Infinity) falls back to the
 *  default so the guard cannot be disabled by accident. */
export function resolveSseSubscriberCap(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value < 1) return MAX_SSE_SUBSCRIBERS;
  return Math.min(Math.floor(value), MAX_SSE_SUBSCRIBERS_CEILING);
}

/** SSE subscriber registry with the cap + slow-consumer
 *  backpressure in one place (unit-testable with fake
 *  controllers, where live sockets cannot prove queueing).
 *  Send path: `desiredSize` is the subscriber's remaining
 *  queued-byte budget (see `sseQueuingStrategy`). A frame that
 *  does not fit the remaining budget means the queue is not
 *  draining — instead of buffering forever the subscriber is
 *  dropped: removed from the registry (slot freed) and
 *  errored, which discards its queued frames immediately
 *  (`close()` would keep them buffered for a reader that may
 *  never come, so churned dropped streams could still pile up
 *  memory). EventSource treats the error as a disconnect and
 *  auto-reconnects for fresh state. One exception: a single
 *  frame larger than the whole budget on an empty queue
 *  (desiredSize still at the full budget) is delivered — a
 *  healthy tab must always be able to receive one state frame,
 *  so the true bound is max(budget, largest single frame), and
 *  the next frame drops the subscriber if that frame is still
 *  undrained. A null desiredSize (stream already closed/
 *  errored) drops the same way. Healthy subscribers are never
 *  affected by a neighbour's drop. */
export class SseHub {
  readonly cap: number;
  readonly maxQueuedBytes: number;
  private readonly subscribers = new Set<SseController>();
  private readonly encoder = new TextEncoder();

  constructor(cap: number | undefined = undefined, maxQueuedBytes: number | undefined = undefined) {
    this.cap = resolveSseSubscriberCap(cap);
    this.maxQueuedBytes = resolveSseQueuedBytes(maxQueuedBytes);
  }

  get size(): number {
    return this.subscribers.size;
  }

  get full(): boolean {
    return this.subscribers.size >= this.cap;
  }

  /** Register a subscriber; false (not registered) at the cap. */
  add(controller: SseController): boolean {
    if (this.full) return false;
    this.subscribers.add(controller);
    return true;
  }

  /** Free a subscriber's slot (cancel/disconnect). Idempotent. */
  remove(controller: SseController): void {
    this.subscribers.delete(controller);
  }

  /** Enqueue one raw frame, dropping slow/dead consumers.
   *  Returns true when the frame was queued. */
  sendRaw(controller: SseController, frame: Uint8Array): boolean {
    const desired = controller.desiredSize;
    const cost = sseFrameQueueCost(frame.byteLength, this.maxQueuedBytes);
    // Drop when the frame does not fit the remaining budget,
    // unless the queue is empty (desiredSize at the full
    // budget): one oversized frame is delivered to a healthy
    // reader rather than making state undeliverable.
    if (desired === null || (desired < cost && desired < this.maxQueuedBytes)) {
      this.drop(controller);
      return false;
    }
    try {
      controller.enqueue(frame);
      return true;
    } catch {
      this.subscribers.delete(controller);
      return false;
    }
  }

  send(controller: SseController, event: string, data: unknown): boolean {
    return this.sendRaw(controller, this.encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  }

  broadcast(event: string, data: unknown): void {
    if (!this.subscribers.size) return;
    const frame = this.encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    // Snapshot: sendRaw may drop (mutate) during iteration.
    for (const c of [...this.subscribers]) this.sendRaw(c, frame);
  }

  heartbeat(): void {
    const frame = this.encoder.encode(`: heartbeat\n\n`);
    for (const c of [...this.subscribers]) this.sendRaw(c, frame);
  }

  /** Close every subscriber (graceful shutdown): queued frames
   *  stay deliverable (`close()`, unlike the slow-consumer
   *  `error()` drop), so a final `shutdown` frame broadcast just
   *  before this still reaches healthy tabs. Clears the registry;
   *  returns how many subscribers were closed. Idempotent. */
  closeAll(): number {
    const count = this.subscribers.size;
    for (const c of [...this.subscribers]) {
      this.subscribers.delete(c);
      try { c.close(); } catch { /* already closed */ }
    }
    return count;
  }

  private drop(controller: SseController): void {
    this.subscribers.delete(controller);
    try {
      controller.error(new Error("sse_slow_consumer"));
    } catch {
      try { controller.close(); } catch { /* already closed */ }
    }
  }
}

/** Graceful-shutdown drain deadline (P9 daemon robustness,
 *  2026-12-15): `ra daemon`/`ra web` used to die abruptly on
 *  SIGTERM/SIGINT (measured exit 143, no wind-down) — Board
 *  runs never stopped, in-flight answers cut, SSE tabs dropped
 *  wordlessly. raShutdown now drains in-flight requests for up
 *  to this long before force-closing. 5 s PROVISIONAL: long
 *  enough for ordinary Board answers to land, short enough
 *  that Ctrl+C never feels hung (a second signal forces exit
 *  at the CLI layer). */
export const SHUTDOWN_DRAIN_MS = 5_000;

/** Hard ceiling for an operator-injected drain deadline: past
 *  this a typo would hang every shutdown, so it clamps instead
 *  of applying. PROVISIONAL. */
export const SHUTDOWN_DRAIN_CEILING_MS = 30_000;

/** Resolve an injected drain deadline: 0 is an explicit
 *  no-drain choice and applies; a finite value > 0 floors and
 *  clamps to the ceiling; anything else (undefined, negative,
 *  NaN, Infinity) falls back to the default. */
export function resolveShutdownDrainMs(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value < 0) return SHUTDOWN_DRAIN_MS;
  return Math.min(Math.floor(value), SHUTDOWN_DRAIN_CEILING_MS);
}

/** What one graceful shutdown actually did — evidence, not a
 *  promise: the CLI logs it and tests pin it. */
export interface DaemonShutdownReport {
  /** Sanitised shutdown reason (e.g. "SIGTERM"). */
  reason: string;
  /** A Board run was busy and was asked to stop. */
  stoppedRun: boolean;
  /** A Board workflow was busy and was asked to stop. */
  stoppedWorkflow: boolean;
  /** SSE subscribers that got the final shutdown frame + close. */
  sseSubscribersClosed: number;
  /** In-flight requests reached zero inside the drain deadline. */
  drained: boolean;
  /** In-flight requests still open when force-close happened. */
  inFlightRemaining: number;
  /** Drain deadline that applied, ms. */
  drainMs: number;
}

/** Reasons reach the SSE shutdown frame and the CLI log, so
 *  keep them to a short printable label — never echo arbitrary
 *  caller text (control chars, newlines, secrets) to tabs. */
export function sanitizeShutdownReason(reason: string | undefined): string {
  const clean = String(reason ?? "").replace(/[^\w .:-]/g, "").trim().slice(0, 64);
  return clean || "shutdown";
}

/** Ceiling for an injected body-read deadline: past this the
 *  slowloris guard is effectively off, so it clamps instead of
 *  applying. PROVISIONAL. */
export const REQUEST_BODY_READ_TIMEOUT_CEILING_MS = 60_000;

/** Resolve an injected body-read deadline: invalid values fall
 *  back to the default, oversized clamp (same pattern as the
 *  handler deadline). */
export function resolveBodyReadTimeoutMs(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return REQUEST_BODY_READ_TIMEOUT_MS;
  return Math.min(Math.floor(value), REQUEST_BODY_READ_TIMEOUT_CEILING_MS);
}

/** A usable TCP port: integer 0-65535 (0 = ephemeral, tests).
 *  Digit strings apply (env/CLI parity); anything else is
 *  unusable and the caller falls back — never a raw Bun.serve
 *  RangeError after managers/intervals already started. */
export function resolveDaemonPort(value: unknown, envValue?: string): number {
  const usable = (v: unknown): number | null => {
    const n = typeof v === "string" && /^\d{1,5}$/.test(v.trim()) ? Number(v.trim()) : v;
    return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 65535 ? n : null;
  };
  return usable(value) ?? usable(envValue) ?? DEFAULT_PORT;
}

/** A usable bind host: short printable label (hostname/IP, incl.
 *  `::`), no whitespace/control. Anything else falls back to
 *  the env host, then loopback — fail closed, never widen:
 *  empty host previously bound Bun's `localhost` default and a
 *  huge host echoed unbounded into a raw DNS error. */
export function resolveDaemonHost(value: unknown, envValue?: string): string {
  const usable = (v: unknown): string | null => {
    if (typeof v !== "string") return null;
    const h = v.trim();
    return h.length >= 1 && h.length <= 253 && !/[\s\x00-\x1f\x7f]/.test(h) ? h : null;
  };
  return usable(value) ?? usable(envValue) ?? DEFAULT_HOST;
}

const DAEMON_OPTION_KEYS = [
  "port", "host", "token", "cwd", "bodyReadTimeoutMs", "maxSseSubscribers",
  "maxSseQueuedBytes", "authFailureLimit", "authFailureWindowMs",
  "handlerTimeoutMs", "maxInFlightRequests", "shutdownDrainMs",
] as const;

/** Snapshot caller options once (W1-m): null/junk opts and
 *  throwing getters drop to defaults instead of crashing raw;
 *  each known field is read exactly once. */
export function snapshotDaemonOptions(opts: unknown): DaemonOptions {
  const out: Record<string, unknown> = {};
  if (!opts || typeof opts !== "object") return out as DaemonOptions;
  for (const key of DAEMON_OPTION_KEYS) {
    try { out[key] = (opts as Record<string, unknown>)[key]; } catch { /* unreadable drops */ }
  }
  return out as DaemonOptions;
}

/** Start the daemon HTTP server. Returns the server handle (with `raAuth`). */
export function startDaemon(opts: DaemonOptions = {}) {
  const snap = snapshotDaemonOptions(opts);
  const port = resolveDaemonPort(snap.port, process.env.RA_DAEMON_PORT);
  const host = resolveDaemonHost(snap.host, process.env.RA_DAEMON_HOST);
  const cwd = typeof snap.cwd === "string" && snap.cwd.trim() ? snap.cwd : process.cwd();
  const bodyReadTimeoutMs = resolveBodyReadTimeoutMs(snap.bodyReadTimeoutMs);
  // A non-string/empty token is no token: resolveAuth then uses
  // env/persisted/minted (non-loopback stays enforced); a junk
  // token previously "enforced" with an unmatchable value.
  const token = typeof snap.token === "string" && snap.token ? snap.token : undefined;
  const auth: ResolvedAuth = resolveAuth(host, token);

  const startedAt = Date.now();
  const treeStore = new AgentTreeStore();
  // One Board job at a time across composer runs and workflow
  // launches: each manager refuses while the other is busy.
  const boardWorkflow: BoardWorkflowManager = new BoardWorkflowManager({
    cwd,
    busyElsewhere: () => boardRun.busy,
  });
  const boardRun: BoardRunManager = new BoardRunManager({
    cwd,
    busyElsewhere: () => boardWorkflow.busy,
    // ROADMAP 506: a non-loopback (remote) Board is a shared
    // surface — runs execute under svc:board-remote with
    // personal-secret env dropped. Loopback stays a local run.
    sharedSurface: auth.enforced,
  });
  const sseHub = new SseHub(snap.maxSseSubscribers, snap.maxSseQueuedBytes);
  const authFailures = new AuthFailureLimiter(snap.authFailureLimit, snap.authFailureWindowMs);
  // Secret-free refusal audit (auth.ts): wrong-token / rate-limited /
  // drive-by, bounded ring + totals since daemon start.
  const authAudit = new AuthAuditLog();
  const inFlight = new InFlightRequestLimiter(snap.maxInFlightRequests);
  const shutdownDrainMs = resolveShutdownDrainMs(snap.shutdownDrainMs);
  let shuttingDown = false;

  function broadcastState(): void {
    if (!sseHub.size) return;
    // Live slice only: static sections are server-rendered once and
    // never re-rendered by the client (see BoardLiveState in web.ts).
    sseHub.broadcast("state", buildBoardLiveState(treeStore, startedAt, authAudit.snapshot()));
  }

  // Telemetry tick keeps the Band's elapsed clock honest without a full
  // state rebuild; heartbeat comments keep proxies from idling the stream.
  // Both go through the hub, so a non-draining subscriber is dropped
  // by backpressure instead of buffering frames forever.
  const tick = setInterval(() => {
    if (!sseHub.size) return;
    sseHub.broadcast("telemetry", buildBoardTelemetry(treeStore, startedAt));
  }, 5000);
  const heartbeat = setInterval(() => sseHub.heartbeat(), 15000);
  tick.unref?.();
  heartbeat.unref?.();

  async function handleRequest(req: Request, clientAddress: string | null = null): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    // HEAD routes exactly like GET (headers parity, body stripped
    // last by stripBodyForHead); POST/DELETE routes stay unreachable.
    const method = req.method === "HEAD" ? "GET" : req.method;

    // Drive-by guard before every route (health included): Host/Origin/
    // Sec-Fetch checks so a visited website cannot reach the loopback
    // daemon by simple POST or DNS rebinding (see auth.ts).
    const driveBy = driveByRefusalDetail(req, url, host);
    if (driveBy) {
      authAudit.record({ kind: "drive-by", category: driveBy.category, method: req.method, path, client: clientAddress });
      return json({ ok: false, error: driveBy.message }, 403);
    }

    // Graceful shutdown in progress: refuse new work honestly
    // (keep-alive connections can still present requests after
    // the listener stops). /health 503s too, so monitors and
    // `ra web`'s already-up probe see "going away", not "up".
    // Requests already past this guard drain normally.
    if (shuttingDown) {
      return json(
        {
          ok: false,
          error: "shutting_down",
          message: `${BRAND.proseName} daemon is shutting down; restart it and retry.`,
          plainMessage: `${BRAND.proseName} is stopping on this computer, so it cannot take this request. Your saved work is safe — start ${BRAND.proseName} again, then try once more.`,
        },
        503,
      );
    }

    // GET /health — liveness only (pid), safe without a token.
    // Its OPTIONS/405 answers are equally public (Allow only).
    if (path === "/health") {
      if (method === "GET") return json({ ok: true, pid: process.pid });
      const allow = allowedMethods(path)!.join(", ");
      if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { Allow: allow, "Content-Length": "0" } });
      return json({ ok: false, error: `method ${req.method.slice(0, 32)} not allowed on /health; allowed: ${allow}` }, 405, { Allow: allow });
    }

    // Auth-failure rate limit (auth.ts): a client that keeps
    // presenting wrong tokens gets 429 + Retry-After, and the
    // token is not even compared while limited (comparing anyway
    // would keep the guessing oracle open at full speed). A
    // missing token is a first visit, never counted; a correct
    // token clears the bucket. Client key is the socket address
    // only — never a spoofable forwarded-for header.
    let presentedDetail: PresentedToken | null = null;
    if (auth.enforced && auth.token) {
      presentedDetail = presentedTokenDetail(req, url);
      const presented = presentedDetail.token;
      if (presented !== null) {
        const gate = authFailures.check(clientAddress);
        if (gate.limited) {
          authAudit.record({ kind: "rate-limited", method: req.method, path, client: clientAddress });
          const retryAfterSeconds = Math.max(1, Math.ceil(gate.retryAfterMs / 1000));
          return json(
            {
              ok: false,
              error: "too_many_auth_failures",
              message: `Too many wrong web tokens from this address; retry after ${retryAfterSeconds} seconds.`,
              plainMessage: `Too many wrong sign-in codes were tried from here, so ${BRAND.proseName} is pausing sign-in attempts for a bit. Wait ${retryAfterSeconds} seconds, then try again with the right code.`,
              retryAfterSeconds,
            },
            429,
            { "Retry-After": String(retryAfterSeconds) },
          );
        }
      }
      let authed = tokenMatches(auth.token, presented);
      if (!authed && presentedDetail.rawCookie !== null) {
        // Legacy cookie whose raw token happens to look stamped
        // (`ra1.<digits>.…`): the whole decoded value is the token.
        // It authenticates, then renews into stamped form below.
        try {
          const legacy = decodeURIComponent(presentedDetail.rawCookie);
          if (tokenMatches(auth.token, legacy)) {
            authed = true;
            presentedDetail = { ...presentedDetail, token: legacy, cookieIssuedAt: null };
          }
        } catch { /* malformed encoding: stays unauthenticated */ }
      }
      if (!authed) {
        if (presented !== null) {
          authFailures.recordFailure(clientAddress);
          authAudit.record({ kind: "wrong-token", method: req.method, path, client: clientAddress });
        }
        return json(
          {
            ok: false,
            error: "unauthorized: web token required",
            plainMessage:
              `This browser is not paired with ${BRAND.proseName} yet, or its pairing has expired. Open the Board link ${BRAND.proseName} printed when it started — it carries the sign-in code — and ${BRAND.proseName} will pair this browser again.`,
          },
          401,
        );
      }
      // Pairing expiry (auth.ts): a correct token inside an
      // expired stamped cookie is refused by name — Max-Age alone
      // never stopped a replayed cookie. A valid ?token= re-pair
      // link overrides (the browser may still present the expired
      // cookie on that very request) and earns a fresh cookie
      // below. Not counted as an auth failure and not audited as
      // wrong-token: the token was right, the pairing aged out.
      if (
        presentedDetail !== null &&
        isTokenCookieExpired(presentedDetail) &&
        !tokenMatches(auth.token, url.searchParams.get("token"))
      ) {
        return json(
          {
            ok: false,
            error: "pairing_expired",
            message: "This browser pairing has expired; open the Board link printed at startup to pair again.",
            plainMessage:
              `This browser pairing with ${BRAND.proseName} has expired. Open the Board link ${BRAND.proseName} printed when it started — it carries the sign-in code — and ${BRAND.proseName} will pair this browser again.`,
          },
          401,
        );
      }
      authFailures.recordSuccess(clientAddress);
    }
    // A valid ?token= earns the browser a cookie so assets/SSE just
    // work; a cookie-authenticated request renews it once it is a
    // day old (sliding renewal, auth.ts), so an active Board never
    // silently unpairs at the fixed 30-day mark.
    const cookieHeaders: Record<string, string> =
      auth.enforced &&
      auth.token &&
      (url.searchParams.get("token") === auth.token ||
        (presentedDetail !== null && shouldRenewTokenCookie(presentedDetail)))
        ? { "Set-Cookie": tokenCookieHeader(auth.token) }
        : {};

    // Method gate (after auth, so no route map leaks unauthenticated;
    // drive-by guard already ran): OPTIONS on a known route answers
    // 204 + Allow with no CORS headers (Board is same-origin only),
    // a wrong verb answers 405 + Allow without invoking any handler,
    // unknown paths fall through to the honest 404 below.
    const allowed = allowedMethods(path);
    if (allowed) {
      const allow = allowed.join(", ");
      if (req.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: { Allow: allow, "Content-Length": "0", ...cookieHeaders } });
      }
      if (!allowed.includes(req.method)) {
        return json(
          { ok: false, error: `method ${req.method.slice(0, 32)} not allowed on ${path}; allowed: ${allow}` },
          405,
          { Allow: allow, ...cookieHeaders },
        );
      }
    }

    // Body-size cap (after drive-by/auth/method gates, so 403/401/
    // 405/OPTIONS precedence is unchanged; known routes only, so an
    // unknown path stays an honest 404): buffer the body under
    // the route's requestBodyCap and hand handlers a byte-identical
    // request, or refuse 413 without invoking any handler — no
    // side effects from an oversized POST. GET/HEAD bodies are
    // never read by any handler, so they are not buffered here.
    if (allowed && method !== "GET" && req.body) {
      const cap = requestBodyCap(path, req.method);
      const capped = await readBodyCapped(req, cap, bodyReadTimeoutMs);
      if (!capped.ok && capped.reason === "too_large") {
        return json(
          {
            ok: false,
            error: "body_too_large",
            message: `Request body exceeds the ${cap.toLocaleString()}-byte limit for ${path}; nothing was run or changed.`,
            plainMessage: `That was too much to send at once, so ${BRAND.proseName} did not read it and nothing changed. Send a shorter version, or split it into smaller pieces.`,
            limit: cap,
          },
          413,
          cookieHeaders,
        );
      }
      if (!capped.ok && capped.reason === "timeout") {
        return json(
          {
            ok: false,
            error: "body_timeout",
            message: `Request body did not finish arriving within ${bodyReadTimeoutMs.toLocaleString()} ms; nothing was run or changed.`,
            plainMessage: `That took too long to arrive, so ${BRAND.proseName} stopped waiting and nothing changed. Check your connection and try sending it again.`,
            timeoutMs: bodyReadTimeoutMs,
          },
          408,
          cookieHeaders,
        );
      }
      if (!capped.ok) {
        return json(
          {
            ok: false,
            error: "body_unreadable",
            message: "Request body could not be read; nothing was run or changed.",
            plainMessage: `${BRAND.proseName} could not read what was sent, so nothing changed. Try sending it again.`,
          },
          400,
          cookieHeaders,
        );
      }
      req = new Request(req.url, { method: req.method, headers: req.headers, body: capped.bytes });
    }

    // GET / — the Board (P4.6 v2): server-rendered first paint, SSE after.
    // ?compare=<runA>,<runB> server-renders a workflow run comparison (P5.5).
    if (method === "GET" && (path === "/" || path === "/dashboard")) {
      const cmp = (url.searchParams.get("compare") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      const pair = cmp.length === 2 ? ([cmp[0]!, cmp[1]!] as const) : null;
      const mode = url.searchParams.get("mode") === "advanced" ? "advanced" : "starter";
      return new Response(renderBoard(buildBoardState(treeStore, startedAt, cwd, pair, authAudit.snapshot()), { mode }), {
        headers: { "Content-Type": "text/html; charset=utf-8", ...cookieHeaders },
      });
    }

    // GET /favicon.svg — crafted Eye tab icon (P9 starter craft):
    // constant bytes, day-long private cache + ETag revalidation
    // via maybeNotModified. Auth posture unchanged: on a
    // non-loopback bind the paired cookie carries it, and an
    // unpaired probe learns nothing the 401 page didn't say.
    // /favicon.ico (the path browsers/tools guess) redirects to
    // the one real icon instead of 404ing every load.
    if (method === "GET" && path === "/favicon.ico") {
      return new Response(null, {
        status: 301,
        headers: { Location: "/favicon.svg", "Cache-Control": "private, max-age=86400", ...cookieHeaders },
      });
    }
    if (method === "GET" && path === "/favicon.svg") {
      return new Response(BOARD_FAVICON_SVG, {
        headers: {
          "Content-Type": "image/svg+xml",
          "Cache-Control": "private, max-age=86400",
          ...cookieHeaders,
        },
      });
    }

    // GET /api/events — SSE live push (state + telemetry).
    if (method === "GET" && path === "/api/events") {
      if (req.method === "HEAD") {
        return new Response(null, {
          headers: {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
            ...cookieHeaders,
          },
        });
      }
      // Subscriber cap (after drive-by/auth/method gates, so
      // 403/401/405/OPTIONS precedence is unchanged; HEAD above
      // never reaches here and never consumes a slot): over cap
      // is a retryable 503, not a silently queued stream.
      if (sseHub.full) {
        return json(
          {
            ok: false,
            error: "too_many_streams",
            message: `Too many live Board streams: the limit is ${sseHub.cap} concurrent subscribers; close another Board tab and retry.`,
            plainMessage: `${BRAND.proseName} already has as many live Board windows open as it can handle, so this one could not connect. Close another ${BRAND.proseName} Board window, then try again.`,
            limit: sseHub.cap,
          },
          503,
          { "Retry-After": "5", ...cookieHeaders },
        );
      }
      let controllerRef: SseController | null = null;
      const stream = new ReadableStream<Uint8Array>(
        {
          start(controller) {
            controllerRef = controller;
            // Synchronous check-then-construct above means the
            // slot is still free; if that ever changes, refuse
            // the stream rather than exceeding the cap.
            if (!sseHub.add(controller)) {
              try { controller.error(new Error("too_many_streams")); } catch { /* already closed */ }
              return;
            }
            sseHub.send(controller, "state", buildBoardLiveState(treeStore, startedAt, authAudit.snapshot()));
          },
          cancel() {
            if (controllerRef) sseHub.remove(controllerRef);
          },
        },
        // Byte-budget queuing strategy is the slow-consumer
        // bound: desiredSize is the remaining queued-byte
        // budget, and the hub drops a subscriber whose next
        // frame does not fit instead of queueing more.
        sseQueuingStrategy(sseHub.maxQueuedBytes),
      );
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
          ...cookieHeaders,
        },
      });
    }

    // GET /api/state — slice-1 state contract (kept for API clients).
    if (method === "GET" && path === "/api/state") {
      return json(buildWebState(treeStore, startedAt), 200, cookieHeaders);
    }

    // GET /api/board — full Board state (band, tasks, views).
    if (method === "GET" && path === "/api/board") {
      return json(buildBoardState(treeStore, startedAt, cwd, null, authAudit.snapshot()), 200, cookieHeaders);
    }

    // GET /api/auth-audit — secret-free refusal audit (auth-gated
    // like every non-health route; the ring never holds tokens,
    // headers, or query strings — see auth.ts).
    if (method === "GET" && path === "/api/auth-audit") {
      return json({ ok: true, audit: authAudit.snapshot() }, 200, cookieHeaders);
    }

    // GET /api/loop-health — P6.5 self-improvement loop health
    // (read-only disk records; auth-gated like every non-health route).
    if (method === "GET" && path === "/api/loop-health") {
      return json({ ok: true, loopHealth: readLoopHealth(existsSync(join(cwd, "benchmarks", "runs")) ? cwd : undefined) }, 200, cookieHeaders);
    }

    // GET /api/diff?file=REL[&cwd=DIR] — checkpoint → current line diff.
    if (method === "GET" && path === "/api/diff") {
      const file = url.searchParams.get("file") ?? "";
      const dir = url.searchParams.get("cwd") ?? cwd;
      if (!file || file.includes("..")) return json({ ok: false, error: "file is required" }, 400);
      // Bounded both sides (W1-m): oversize/non-file (fifo would
      // block, dir would throw) refuse by name; a deleted current
      // file still diffs against "" exactly as before.
      const before = checkpointContentBounded(dir, file);
      if (!before.ok) {
        return before.reason === "too_large"
          ? json({ ok: false, error: `checkpoint copy too large to diff (${before.size} bytes, cap ${CHECKPOINT_DIFF_MAX_BYTES})` }, 413, cookieHeaders)
          : before.reason === "unreadable"
            ? json({ ok: false, error: "checkpoint copy is not a plain file" }, 400, cookieHeaders)
            : json({ ok: false, error: "no checkpoint for this file" }, 404, cookieHeaders);
      }
      const target = checkpointTargetPath(dir, file);
      if (!target.ok) return json({ ok: false, error: target.reason }, 400, cookieHeaders);
      const cur = readTextFileBounded(target.path, CHECKPOINT_DIFF_MAX_BYTES);
      if (!cur.ok && cur.reason !== "missing") {
        return cur.reason === "too_large"
          ? json({ ok: false, error: `current file too large to diff (${cur.size} bytes, cap ${CHECKPOINT_DIFF_MAX_BYTES})` }, 413, cookieHeaders)
          : json({ ok: false, error: "current file is not a plain file" }, 400, cookieHeaders);
      }
      const after = cur.ok ? cur.text : "";
      const lineRefusal = checkpointDiffLineRefusal(before.text, after);
      if (lineRefusal) return json({ ok: false, error: lineRefusal }, 413, cookieHeaders);
      return json({ ok: true, file, diff: diffLines(before.text, after) }, 200, cookieHeaders);
    }

    // GET /api/workflow-runs — workflow run summaries (P5.5 compare picker).
    if (method === "GET" && path === "/api/workflow-runs") {
      try { return json({ runs: listWorkflowRuns().map(summarizeWorkflowRun) }, 200, cookieHeaders); }
      catch (e) { if (e instanceof WorkflowRunsError) return json({ ok: false, error: e.message }, 500, cookieHeaders); throw e; }
    }

    // GET /api/workflow-compare?a=<id>&b=<id> — per-step run diff (P5.5).
    if (method === "GET" && path === "/api/workflow-compare") {
      const aId = url.searchParams.get("a") ?? "";
      const bId = url.searchParams.get("b") ?? "";
      if (!aId || !bId) return json({ ok: false, error: "a and b run ids are required" }, 400);
      let records;
      try { records = listWorkflowRuns(); }
      catch (e) { if (e instanceof WorkflowRunsError) return json({ ok: false, error: e.message }, 500, cookieHeaders); throw e; }
      const ra = records.find((r) => r.id === aId);
      const rb = records.find((r) => r.id === bId);
      if (!ra || !rb) return json({ ok: false, error: `unknown workflow run: ${!ra ? aId : bId}` }, 404);
      try {
        return json({ ok: true, compare: compareWorkflowRuns(ra, rb) }, 200, cookieHeaders);
      } catch (e) {
        return json({ ok: false, error: e instanceof WorkflowCompareError ? e.message : "comparison failed" }, 400);
      }
    }

    // GET /api/tree — nested agent/subagent tree.
    if (method === "GET" && path === "/api/tree") {
      treeStore.seedFromSessions(listSessionSummaries());
      return json({ tree: treeStore.tree() }, 200, cookieHeaders);
    }

    // POST /api/tree/event — upsert one agent-tree node (live subagent
    // feed; Legion posts spawn/finish here). Broadcasts fresh state.
    if (method === "POST" && path === "/api/tree/event") {
      const body = await readBody(req);
      const role = typeof body.role === "string" ? body.role.trim() : "";
      const task = typeof body.task === "string" ? body.task.trim() : "";
      if (!role || !task) return json({ ok: false, error: "role and task are required strings" }, 400);
      const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
      const event: TreeEvent = {
        role,
        task,
        ...(typeof body.id === "string" ? { id: body.id } : {}),
        ...(typeof body.sessionId === "string" ? { sessionId: body.sessionId } : {}),
        ...(typeof body.parentId === "string" ? { parentId: body.parentId } : {}),
        ...(typeof body.model === "string" ? { model: body.model } : {}),
        ...(typeof body.status === "string" ? { status: body.status as TreeEvent["status"] } : {}),
        ...(typeof body.kind === "string" ? { kind: body.kind as TreeEvent["kind"] } : {}),
        ...(num(body.tokensIn) !== undefined ? { tokensIn: num(body.tokensIn) } : {}),
        ...(num(body.tokensOut) !== undefined ? { tokensOut: num(body.tokensOut) } : {}),
        ...(num(body.costUsd) !== undefined ? { costUsd: num(body.costUsd) } : {}),
        ...(num(body.budgetTokens) !== undefined ? { budgetTokens: num(body.budgetTokens) } : {}),
        ...(typeof body.result === "string" ? { result: body.result.slice(0, 2000) } : {}),
        ...(typeof body.testStatus === "string" ? { testStatus: body.testStatus as TreeEvent["testStatus"] } : {}),
      };
      const node = treeStore.upsert(event);
      broadcastState();
      return json({ ok: true, node }, 200, cookieHeaders);
    }

    // GET /api/harness[?model=] — matrix summary, or one resolved profile.
    if (method === "GET" && path === "/api/harness") {
      const model = url.searchParams.get("model");
      if (model) {
        const resolved = resolveRunHarness(model);
        return json({ model, profile: resolved.profile, source: resolved.source, selection: { candidateId: resolved.selection.candidateId, selected: resolved.selection.selected, experimental: resolved.selection.experimental, reason: resolved.selection.reason, fingerprint: resolved.selection.fingerprint } }, 200, cookieHeaders);
      }
      return json(
        {
          profiles: listHarnessProfiles().map((p) => ({
            id: p.id,
            model: p.model,
            family: p.family,
            tier: p.tier,
            evalStatus: p.evalStatus,
            contextBudget: p.contextBudget,
            editFormat: p.editFormat,
            repair: p.toolCall.repair,
          })),
        },
        200,
        cookieHeaders,
      );
    }

    // GET /sessions — metadata only. Full transcripts stay behind
    // GET /session?cwd=; the list never embeds message bodies.
    if (method === "GET" && path === "/sessions") {
      const sessions = listSessionSummaries().map((s) => ({
        id: s.id,
        cwd: s.cwd,
        created: s.created,
        messages: s.messageCount,
        model: s.modelOverride,
        status: "saved",
      }));
      return json({ sessions }, 200, cookieHeaders);
    }

    // GET /session?cwd=...
    if (method === "GET" && path === "/session") {
      const dir = url.searchParams.get("cwd") ?? process.cwd();
      return json({ session: loadSession(dir) }, 200, cookieHeaders);
    }

    // POST /session  { cwd, role, content }  → append a message
    if (method === "POST" && path === "/session") {
      const body = await readBody(req);
      const dir = String(body.cwd ?? process.cwd());
      const session = loadSession(dir);
      const role = (body.role as Session["messages"][number]["role"]) ?? "user";
      const content = String(body.content ?? "");
      appendMessage(session, role, content, { model: typeof body.model === "string" ? body.model : undefined, toolCalls: body.toolCalls as never });
      broadcastState();
      return json({ session }, 200, cookieHeaders);
    }

    // DELETE /session?id=...
    if (method === "DELETE" && path === "/session") {
      const id = url.searchParams.get("id");
      if (id) {
        const ok = deleteSession(id);
        if (ok) broadcastState();
        return json({ ok }, ok ? 200 : 404, cookieHeaders);
      }
      return json({ ok: false, error: "missing id" }, 400);
    }

    // P9 Board APIs: /api/skills, /api/promptup, /api/run (+stop/approval; auth already checked).
    const p9 = await handleBoardApi(req.method === "HEAD" ? new Request(req.url, { method: "GET", headers: req.headers }) : req, url, { cwd, boardRun, boardWorkflow });
    if (p9) return p9;

    return json({ error: "not found" }, 404);
  }

  const handlerTimeoutMs = resolveHandlerTimeoutMs(snap.handlerTimeoutMs);
  const server = Bun.serve({
    port,
    hostname: host,
    // Pinned above the handler deadline (and the SSE heartbeat):
    // Bun's 10 s default silently dropped slow-but-legitimate
    // handlers — skill URL import fetches up to 15 s — with an
    // empty reply instead of RA's plain-words answer.
    idleTimeout: daemonIdleTimeoutSeconds(handlerTimeoutMs),
    // Conditional first: a 304 is bodyless, so maybeGzip passes it
    // through; a 200 keeps its ETag through compression (weak tag).
    // In-flight cap outermost (inside security headers, so the
    // busy 503 is stamped too): the slot covers body read,
    // handler, deadline race, and gzip; SSE + /health exempt.
    fetch: async (req, server) =>
      withSecurityHeaders(
        await withInFlightCap(req, inFlight, async () =>
          stripBodyForHead(
            req,
            await maybeGzip(
              req,
              await maybeNotModified(
                req,
                await withHandlerDeadline(req, handleRequest(req, server.requestIP(req)?.address ?? null), handlerTimeoutMs),
              ),
            ),
          ),
        ),
      ),
  });

  // Graceful shutdown (see SHUTDOWN_DRAIN_MS): idempotent — the
  // first call winds down, later calls return the same report
  // promise. Order matters: stop timers and Board work first,
  // tell SSE tabs the truth before closing their streams, stop
  // accepting, drain in-flight answers to the deadline, then
  // force-close whatever is left. Never throws: a shutdown that
  // crashes halfway is the abrupt death this replaces.
  let shutdownPromise: Promise<DaemonShutdownReport> | null = null;
  function raShutdown(reason?: string): Promise<DaemonShutdownReport> {
    if (shutdownPromise) return shutdownPromise;
    const cleanReason = sanitizeShutdownReason(reason);
    shutdownPromise = (async (): Promise<DaemonShutdownReport> => {
      shuttingDown = true;
      clearInterval(tick);
      clearInterval(heartbeat);
      let stoppedRun = false;
      let stoppedWorkflow = false;
      try { stoppedRun = boardRun.stop(); } catch { /* wind-down continues */ }
      try { stoppedWorkflow = boardWorkflow.stop(); } catch { /* wind-down continues */ }
      // Close pooled MCP connections so stdio server processes do not
      // outlive the daemon (bounded: shutdown must never hang on them).
      try { await Promise.race([closeMcpPool(), new Promise((r) => setTimeout(r, 2_000))]); } catch { /* wind-down continues */ }
      sseHub.broadcast("shutdown", {
        reason: cleanReason,
        message: `${BRAND.proseName} daemon is shutting down.`,
        plainMessage: `${BRAND.proseName} stopped on this computer.`,
      });
      const sseSubscribersClosed = sseHub.closeAll();
      // Drain with the listener still up: new work hits the
      // shutting_down 503 guard above (honest plain words)
      // instead of a refused/reset socket, and in-flight
      // answers land. (Measured: Bun's stop(false) closes idle
      // keep-alive connections immediately, which would make
      // the 503 unreachable and reset SSE tabs before the
      // shutdown frame flushes.)
      const deadline = Date.now() + shutdownDrainMs;
      let sawZero = inFlight.active === 0;
      while (inFlight.active > 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10));
        if (inFlight.active === 0) sawZero = true;
      }
      const inFlightRemaining = sawZero ? 0 : inFlight.active;
      // Stop accepting, give final frames/answers a brief flush
      // grace, then force-close whatever is left. Every wait is
      // bounded so shutdown itself can never hang.
      const stopped = Promise.resolve(server.stop(false)).catch(() => {});
      await Promise.race([stopped, new Promise((r) => setTimeout(r, 500))]);
      try { await server.stop(true); } catch { /* already stopped */ }
      await Promise.race([stopped, new Promise((r) => setTimeout(r, 2_000))]);
      return {
        reason: cleanReason,
        stoppedRun,
        stoppedWorkflow,
        sseSubscribersClosed,
        drained: inFlightRemaining === 0,
        inFlightRemaining,
        drainMs: shutdownDrainMs,
      };
    })();
    return shutdownPromise;
  }

  return Object.assign(server, { raAuth: auth, raHost: host, raLoopback: isLoopbackHost(host), raShutdown });
}
