// Minimal MCP (Model Context Protocol) stdio client.
// Spawns a server process, performs the JSON-RPC handshake, lists and calls tools.

import { createHash } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { spawnCommand, type ManagedCommand, type CommandContext } from "./sandbox.ts";
import { BRAND } from "./brand.ts";
import { readTextFileBounded } from "./server/bounded-json.ts";

export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

/** Supply-chain version expectations for an MCP server (ROADMAP MCP guard). */
export interface McpVersionExpectation {
  /** Exact serverInfo.version expected; mismatch is named at startup. */
  versionPin?: string;
  /** Minimum serverInfo.version; older is named stale at startup. */
  minVersion?: string;
}

export interface McpServerConfig extends McpVersionExpectation {
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

/** SSE/HTTP MCP server config (Streamable HTTP transport). */
export interface McpHttpServerConfig extends McpVersionExpectation {
  url: string;
  /** `"sse"` selects the legacy SSE transport (GET stream + endpoint event). */
  type?: "sse" | "streamableHttp";
  headers?: Record<string, string>;
  /** OAuth 2.1 configuration for authenticated MCP servers. */
  oauth?: McpOAuthConfig;
}

/** OAuth 2.1 configuration for MCP HTTP servers (PKCE flow). */
export interface McpOAuthConfig {
  /** Authorization server metadata URL (RFC 8414). */
  metadataUrl?: string;
  /** Client ID registered with the authorization server. */
  clientId: string;
  /** Client secret (for confidential clients; omit for public clients using PKCE). */
  clientSecret?: string;
  /** Scopes to request. */
  scopes?: string[];
  /** Redirect URI for the authorization code flow. */
  redirectUri?: string;
  /** Environment variable name containing a pre-existing bearer token. */
  tokenEnvVar?: string;
}

/** Per-server tool allow/deny (imported autoApprove/enabled_tools/disabled_tools). */
export interface McpToolFilter {
  allow?: string[];
  deny?: string[];
}

/** Union config type: either stdio command or HTTP URL. */
export type McpServerEntry = McpServerConfig | (McpHttpServerConfig & { tools?: McpToolFilter });

/** Type guard: is this an HTTP config? */
export function isHttpConfig(cfg: McpServerEntry): cfg is McpHttpServerConfig {
  return typeof (cfg as McpHttpServerConfig).url === "string";
}

/**
 * Per-server tool allow/deny on an MCP config entry (Cline `autoApprove`,
 * Codex `enabled_tools`/`disabled_tools`; recorded at import, enforced here).
 * Entry field survives the stdio|http union: no filter → all tools allowed.
 */
export function toolFilterOf(cfg: McpServerEntry): McpToolFilter | undefined {
  const f = (cfg as { tools?: McpToolFilter }).tools;
  return f && typeof f === "object" && (f.allow?.length || f.deny?.length) ? f : undefined;
}

/**
 * Does a tool pass a server's allow/deny lists? Deny wins over allow (both
 * are exact-name lists in every source format we import). No filter → true.
 */
export function toolAllowed(filter: McpToolFilter | undefined, tool: string): boolean {
  if (!filter) return true;
  if (filter.deny?.includes(tool)) return false;
  if (filter.allow?.length) return filter.allow.includes(tool);
  return true;
}

// ---- MCP resilience + supply-chain guard (ROADMAP 2026-12-06/08/09) --------
// A user-configured loopback/private MCP server is legitimate (local dev
// servers); the SSRF risk is a PUBLIC endpoint redirecting (or an SSE
// `endpoint` event pointing) INTO loopback/private/metadata space, where
// the request would carry the user's headers/OAuth token. Those hops are
// refused by name. Redirects are followed manually so every hop is checked.

export type McpHostClass = "public" | "private" | "invalid";

/** Parse an IPv4 literal in dotted, decimal, hex, or octal form; null if not one. */
function parseIpv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length > 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^(0x[0-9a-f]+|0[0-7]*|[1-9][0-9]*)$/i.test(p)) return null;
    const n = /^0x/i.test(p) ? parseInt(p, 16) : /^0[0-7]+$/.test(p) ? parseInt(p, 8) : Number(p);
    if (!Number.isSafeInteger(n) || n < 0) return null;
    nums.push(n);
  }
  // inet_aton shorthand: last part spans the remaining bytes.
  const last = nums.pop()!;
  if (nums.some((n) => n > 255)) return null;
  const tailBytes = 4 - nums.length;
  if (last >= 256 ** tailBytes) return null;
  for (let i = tailBytes - 1; i >= 0; i--) nums.push(Math.floor(last / 256 ** i) % 256);
  return nums;
}

function isPrivateIpv4([a, b]: number[]): boolean {
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) || a >= 240;
}

/** Parse an IPv6 literal to its 8 groups; null if malformed. URL parsers
 *  normalise dotted tails (::ffff:127.0.0.1 -> ::ffff:7f00:1), but a dotted
 *  tail is still accepted so the classifier never depends on that. */
function parseIpv6(host: string): number[] | null {
  let h = host;
  const dot = h.lastIndexOf(".");
  if (dot >= 0) {
    const colon = h.lastIndexOf(":", dot);
    if (colon < 0) return null;
    const v4 = parseIpv4(h.slice(colon + 1));
    if (!v4) return null;
    h = `${h.slice(0, colon + 1)}${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`;
  }
  const halves = h.split("::");
  if (halves.length > 2) return null;
  const side = (s: string): number[] | null => {
    if (s === "") return [];
    const out: number[] = [];
    for (const p of s.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(p)) return null;
      out.push(parseInt(p, 16));
    }
    return out;
  };
  const head = side(halves[0]!), tail = halves.length === 2 ? side(halves[1]!) : [];
  if (!head || !tail) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  if (head.length + tail.length > 7) return null;
  return [...head, ...Array(8 - head.length - tail.length).fill(0), ...tail];
}

function isPrivateIpv6(g: number[]): boolean {
  const embedded = (hi: number, lo: number) =>
    isPrivateIpv4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  const zero = (n: number) => g.slice(0, n).every((x) => x === 0);
  // Embedded-IPv4 forms defer to the embedded address, so a public embed
  // stays public and a loopback/metadata embed cannot dress as public:
  // ::/96 compatible (incl. ::1, ::), ::ffff:0:0/96 mapped,
  // ::ffff:0:0:0/96 translated, 64:ff9b::/96 NAT64 well-known,
  // 2002::/16 6to4 (embedded in groups 1-2).
  if (zero(6)) return embedded(g[6]!, g[7]!);
  if (zero(5) && g[5] === 0xffff) return embedded(g[6]!, g[7]!);
  if (zero(4) && g[4] === 0xffff && g[5] === 0) return embedded(g[6]!, g[7]!);
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0))
    return embedded(g[6]!, g[7]!);
  if (g[0] === 0x2002) return embedded(g[1]!, g[2]!);
  // Non-global special ranges inside global unicast 2000::/3 (IANA
  // special-purpose registry): Teredo 2001::/32 (tunnel, client address
  // obfuscated — no honest defer), benchmarking 2001:2::/48,
  // documentation 2001:db8::/32 + 3fff::/20, ORCHID 2001:10::/28 +
  // 2001:20::/28, PCP/TURN anycast 2001:1::1 + 2001:1::2.
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0xdb8 || (g[1]! & 0xfff0) === 0x10 || (g[1]! & 0xfff0) === 0x20)) return true;
  if (g[0] === 0x2001 && g[1] === 2 && g[2] === 0) return true;
  if (g[0] === 0x2001 && g[1] === 1 && g.slice(2, 7).every((x) => x === 0) && (g[7] === 1 || g[7] === 2)) return true;
  if (g[0] === 0x3fff && (g[1]! >> 12) === 0) return true;
  // Everything outside 2000::/3 is non-global: ULA fc00::/7, link-local
  // fe80::/10, site-local fec0::/10, multicast ff00::/8, discard
  // 100::/64, local-use NAT64 64:ff9b:1::/48, SRv6 SIDs 5f00::/16,
  // and unallocated space. Fail closed.
  return (g[0]! & 0xe000) !== 0x2000;
}

/** Classify a URL hostname as public / private (loopback, RFC1918, link-local,
 *  CGNAT, metadata, ULA, mDNS/internal names, encoded IP forms) / invalid. */
export function classifyMcpHost(rawUrl: string): McpHostClass {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return "invalid"; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "invalid";
  let host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return "invalid";
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return "private";
  const v4 = parseIpv4(host);
  if (v4) return isPrivateIpv4(v4) ? "private" : "public";
  if (host.includes(":")) {
    const v6 = parseIpv6(host);
    if (!v6) return "invalid";
    return isPrivateIpv6(v6) ? "private" : "public";
  }
  return "public";
}

/** Refuse a hop from a public MCP endpoint into private space (SSRF), a
 *  scheme downgrade, or a non-http(s) target — each named. Hops that stay
 *  within the class the user configured are allowed. */
export function assertMcpHopAllowed(fromUrl: string, toUrl: string): void {
  const to = classifyMcpHost(toUrl);
  if (to === "invalid") throw new Error(`MCP SSRF guard: refused hop to invalid/non-http(s) URL '${toUrl.slice(0, 120)}'`);
  let from: URL, dest: URL;
  try { from = new URL(fromUrl); dest = new URL(toUrl); } catch { throw new Error("MCP SSRF guard: refused unparseable hop"); }
  if (classifyMcpHost(fromUrl) === "public" && to === "private")
    throw new Error(`MCP SSRF guard: refused public->private hop to '${dest.host}' (loopback/private/metadata destinations are blocked)`);
  if (from.protocol === "https:" && dest.protocol === "http:" && classifyMcpHost(fromUrl) === "public")
    throw new Error(`MCP SSRF guard: refused https->http downgrade hop to '${dest.host}'`);
}

type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;

/** fetch with manual, guarded redirects (max 5). 307/308 resend the body;
 *  other redirect codes on a JSON-RPC POST are refused by name rather than
 *  silently downgraded to GET. */
export async function fetchMcpGuarded(url: string, init: RequestInit, fetchImpl: FetchImpl = fetch): Promise<Response> {
  let current = url;
  for (let hop = 0; hop <= 5; hop++) {
    const res = await fetchImpl(current, { ...init, redirect: "manual" });
    if (res.status < 300 || res.status >= 400) return res;
    const location = res.headers.get("location");
    if (!location) return res;
    const next = new URL(location, current).toString();
    // Unread hop body: cancel before following/refusing so a hostile
    // redirector cannot pin the connection streaming forever.
    await res.body?.cancel().catch(() => {});
    assertMcpHopAllowed(current, next);
    if (res.status !== 307 && res.status !== 308)
      throw new Error(`MCP HTTP: refused ${res.status} redirect to '${new URL(next).host}' (only 307/308 preserve the JSON-RPC POST)`);
    current = next;
  }
  throw new Error("MCP HTTP: too many redirects (>5)");
}

/** Offline-honesty caps for MCP HTTP/OAuth (PROVISIONAL, director may
 *  retune): a broken or hostile server must not hang the client forever
 *  or stream an unbounded body into memory. */
export const MCP_HTTP_CAPS = {
  timeoutMs: 10_000,
  maxBodyBytes: 8 * 1024 * 1024,
  oauthTimeoutMs: 10_000,
  maxTokenBytes: 65_536,
} as const;

/** Read a response body with a hard byte cap; over-cap is refused by
 *  name and the stream cancelled, never buffered unbounded. With
 *  deadlineMs the whole read (not each chunk) is bounded: a stalled
 *  body is cancelled and named, even if the fetch impl ignores the
 *  abort signal (racing alone would abandon the stream still open). */
async function readMcpBodyCapped(res: Response, cap: number, what: string, deadlineMs?: number): Promise<string> {
  if (!res.body) {
    // No stream to meter: text() buffers whole (impl-side), so bound
    // the wait by the same deadline and check UTF-8 BYTES, not
    // UTF-16 chars — a multibyte body under the char count can be
    // 3x over the byte cap (proven: 30,008 chars / 90,008 bytes
    // accepted against a 65,536 cap, 2026-12-26).
    const textP = res.text();
    const text = deadlineMs === undefined ? await textP : await raceMcpDeadline(textP, deadlineMs, what);
    if (Buffer.byteLength(text, "utf-8") > cap) throw new Error(`${what} exceeds ${cap} bytes — refused by name (nothing trusted)`);
    return text;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const deadlineAt = deadlineMs === undefined ? undefined : Date.now() + deadlineMs;
  let total = 0; let out = "";
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    if (deadlineAt === undefined) {
      chunk = await reader.read();
    } else {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        chunk = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(
              `${what} timed out after ${deadlineMs} ms — check the server is reachable, then run: ra mcp status`)),
              Math.max(0, deadlineAt - Date.now()));
          }),
        ]);
      } catch (e) {
        await reader.cancel().catch(() => {});
        throw e;
      } finally { if (timer) clearTimeout(timer); }
    }
    const { done, value } = chunk;
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      throw new Error(`${what} exceeds ${cap} bytes — refused by name (nothing trusted)`);
    }
    out += decoder.decode(value, { stream: true });
  }
  return out + decoder.decode();
}

/** Race work against a named deadline so a fetch impl that ignores the
 *  abort signal still cannot hang the caller past the timeout. When the
 *  deadline/abort wins, onAbandon runs so the abandoned work's stream
 *  is cancelled, not left open behind the caller's back. */
async function raceMcpDeadline<T>(work: Promise<T>, timeoutMs: number, what: string, callerSignal?: AbortSignal, onAbandon?: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { onAbandon?.(); reject(new Error(`${what} timed out after ${timeoutMs} ms — check the server is reachable, then run: ra mcp status`)); }, timeoutMs);
    if (callerSignal) {
      onAbort = () => { onAbandon?.(); reject(new Error(`${what} cancelled by caller`)); };
      if (callerSignal.aborted) onAbort();
      else callerSignal.addEventListener("abort", onAbort, { once: true });
    }
  });
  deadline.catch(() => {});
  try { return await Promise.race([work, deadline]); }
  finally {
    if (timer) clearTimeout(timer);
    if (callerSignal && onAbort) callerSignal.removeEventListener("abort", onAbort);
  }
}

/** Redact an MCP URL for logs/errors/diagnostics: userinfo stripped, query
 *  values replaced (keys kept), length capped. A token in ?token= or
 *  user:pass@ must never reach a log line. */
export function redactMcpUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.username = ""; url.password = "";
    for (const key of [...url.searchParams.keys()]) url.searchParams.set(key, "[redacted]");
    return url.toString().slice(0, 160);
  } catch {
    return scrubMcpText(raw.replace(/[\u0000-\u001f\u007f]/g, "")).slice(0, 120);
  }
}

/** Sanitised WWW-Authenticate challenge from a 401/403 (RFC 6750 / MCP
 *  OAuth): only named, capped, secret-scrubbed fields survive — the raw
 *  header is server-controlled and never echoed. */
export interface McpAuthChallenge {
  scheme?: string;
  realm?: string;
  error?: string;
  scope?: string;
  /** Protected-resource metadata URL (http/https only, redacted). */
  resourceMetadata?: string;
}

export function parseMcpAuthChallenge(header: string | null | undefined): McpAuthChallenge | undefined {
  if (!header || typeof header !== "string") return undefined;
  const clean = header.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 2048);
  const schemeMatch = clean.trim().match(/^([A-Za-z][\w-]{0,31})\b/);
  const params = new Map<string, string>();
  for (const m of clean.matchAll(/([A-Za-z_][\w-]{0,63})\s*=\s*(?:"([^"]{0,512})"|([^,\s]{1,512}))/g))
    if (!params.has(m[1]!.toLowerCase())) params.set(m[1]!.toLowerCase(), m[2] ?? m[3] ?? "");
  const field = (key: string) => {
    const v = params.get(key);
    return v ? scrubMcpText(v.replace(/^"+|"+$/g, "")).slice(0, 200) || undefined : undefined;
  };
  let resourceMetadata: string | undefined;
  const rm = params.get("resource_metadata");
  if (rm) {
    try {
      const u = new URL(rm);
      if (u.protocol === "http:" || u.protocol === "https:") resourceMetadata = redactMcpUrl(rm);
    } catch { /* malformed/hostile metadata URL dropped by name */ }
  }
  const challenge: McpAuthChallenge = {
    scheme: schemeMatch?.[1], realm: field("realm"), error: field("error"),
    scope: field("scope"), resourceMetadata,
  };
  return Object.values(challenge).some(Boolean) ? challenge : undefined;
}

/** Auth-walled MCP endpoint (401/403): named so startup can auto-start the
 *  sign-in flow instead of a generic failure. Carries the sanitised
 *  challenge; the URL is redacted before it can reach any log. */
export class McpAuthError extends Error {
  constructor(public status: number, url: string, public challenge?: McpAuthChallenge) {
    const bits = [
      challenge?.realm ? `realm "${challenge.realm}"` : "",
      challenge?.error ? `error ${challenge.error}` : "",
      challenge?.resourceMetadata ? `resource metadata ${challenge.resourceMetadata}` : "",
    ].filter(Boolean).join(", ");
    super(`MCP auth-required (HTTP ${status}) at ${redactMcpUrl(url)}${bits ? ` (${bits})` : ""}: sign-in required`);
    this.name = "McpAuthError";
  }
}

/** Build the auth error from a 401/403 response: parse the challenge, then
 *  cancel the body unread — a huge/hostile auth body is never buffered. */
function mcpAuthErrorFromResponse(res: Response, url: string): McpAuthError {
  const challenge = parseMcpAuthChallenge(res.headers.get("www-authenticate"));
  try { void res.body?.cancel().catch(() => {}); } catch { /* already closed */ }
  return new McpAuthError(res.status, url, challenge);
}

export interface McpServerInfo { name?: string; version?: string }

/** Sanitised initialize-negotiation facts (keys only, capped): protocol
 *  revision + declared capability/extension names. Values never retained. */
export interface McpNegotiatedInfo {
  protocolVersion?: string;
  capabilityKeys: string[];
  extensionKeys: string[];
  /** Server declared resources.directoryRead (optional GA capability). */
  directoryRead?: boolean;
}

/** PROVISIONAL scanned-key cap for negotiated capability names: kept
 *  cap is 64, so scanning past 4,096 (inherited/droppable bulk) only
 *  materialises hostile enumeration work. */
export const MCP_NEGOTIATED_MAX_KEYS_SCANNED = 4_096;

export function negotiatedOf(result: unknown): McpNegotiatedInfo {
  // Bounded for-in enumeration (W1-m): Object.keys().filter().slice(64)
  // fired the Proxy descriptor trap for every key before the cap, and
  // a throwing getter escaped raw. Unreadable = no declared caps.
  const keys = (v: unknown): string[] => {
    const out: string[] = [];
    if (v === null || typeof v !== "object" || Array.isArray(v)) return out;
    try {
      let scanned = 0;
      for (const k in v as Record<string, unknown>) {
        if (++scanned > MCP_NEGOTIATED_MAX_KEYS_SCANNED) break;
        if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
        if (k.length <= 128 && !/[\u0000-\u001f\u007f]/.test(k)) {
          out.push(k);
          if (out.length >= 64) break;
        }
      }
    } catch { return []; }
    return out;
  };
  try {
    const r = result as { protocolVersion?: unknown; capabilities?: unknown } | null;
    const caps = r?.capabilities;
    const pv = typeof r?.protocolVersion === "string" &&
      /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(r.protocolVersion.trim())
      ? r.protocolVersion.trim() : undefined;
    const directoryRead =
      (caps as { resources?: { directoryRead?: unknown } } | null)?.resources?.directoryRead === true;
    return { ...(pv ? { protocolVersion: pv } : {}),
      capabilityKeys: keys(caps),
      extensionKeys: keys((caps as { extensions?: unknown } | null)?.extensions),
      ...(directoryRead ? { directoryRead: true } : {}) };
  } catch { return { capabilityKeys: [], extensionKeys: [] }; }
}

function cleanVersion(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.replace(/[^\w.+-]/g, "").slice(0, 64);
  return s || undefined;
}

/** Extract sanitised serverInfo from an initialize result (hostile-safe). */
export function serverInfoOf(result: unknown): McpServerInfo {
  const info = (result as { serverInfo?: { name?: unknown; version?: unknown } })?.serverInfo;
  const name = typeof info?.name === "string" ? info.name.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 80) : undefined;
  return { name: name || undefined, version: cleanVersion(info?.version) };
}

/** Numeric dotted-version compare; non-numeric tails compare lexically. */
export function compareMcpVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/), pb = b.split(/[.-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? "0", y = pb[i] ?? "0";
    const nx = /^\d+$/.test(x) ? Number(x) : NaN, ny = /^\d+$/.test(y) ? Number(y) : NaN;
    if (!Number.isNaN(nx) && !Number.isNaN(ny)) { if (nx !== ny) return nx < ny ? -1 : 1; }
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** Named staleness/pin warning for a server, or null when it matches (or no
 *  expectation is configured — unpinned stays quiet, version is reported in
 *  diagnostics instead of warning every startup). */
export function mcpVersionWarning(server: string, cfg: McpVersionExpectation, info: McpServerInfo): string | null {
  const pin = cleanVersion(cfg.versionPin), min = cleanVersion(cfg.minVersion);
  if (!pin && !min) return null;
  if (!info.version)
    return `MCP server '${server}' reported no version; expected ${pin ? `pin ${pin}` : `>= ${min}`} — supply-chain check cannot pass`;
  if (pin && info.version !== pin)
    return `MCP server '${server}' version ${info.version} does not match pinned ${pin} — possible supply-chain drift; update the pin deliberately`;
  if (min && compareMcpVersions(info.version, min) < 0)
    return `MCP server '${server}' version ${info.version} is stale (minimum ${min}) — upgrade the server; old MCP servers carry patched advisories`;
  return null;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number;
  result?: unknown;
  error?: { code: number; message: string };
}

/** Client protocol revision RA speaks (SEP-2640 GA) + legacy fallback.
 *  Initialize declares the skills extension as a client capability; a
 *  server answering initialize with a JSON-RPC error (strict pre-GA
 *  server) gets exactly one legacy retry (2024-11-05, empty caps).
 *  Transport failures (auth/timeout) never retry. PROVISIONAL: extension
 *  capability value shape {} until a GA server proves otherwise. */
export const MCP_PROTOCOL_VERSION = "2026-07-28";
export const MCP_LEGACY_PROTOCOL_VERSION = "2024-11-05";
export const MCP_SKILLS_CLIENT_CAPABILITY = "io.modelcontextprotocol/skills";

export function mcpInitializeParams(legacy = false): Record<string, unknown> {
  return legacy
    ? { protocolVersion: MCP_LEGACY_PROTOCOL_VERSION, capabilities: {},
        clientInfo: { name: "ra", version: "1.0.0" } }
    : { protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { extensions: { [MCP_SKILLS_CLIENT_CAPABILITY]: {} } },
        clientInfo: { name: "ra", version: "1.0.0" } };
}

async function mcpInitialize(
  request: (method: string, params: unknown) => Promise<JsonRpcResponse>,
): Promise<JsonRpcResponse> {
  const first = await request("initialize", mcpInitializeParams());
  if (!first.error) return first;
  const legacy = await request("initialize", mcpInitializeParams(true));
  if (legacy.error)
    throw new Error(`MCP initialize error: ${scrubMcpText(String(legacy.error.message ?? "unknown")).slice(0, 300)} (GA ${MCP_PROTOCOL_VERSION} and legacy ${MCP_LEGACY_PROTOCOL_VERSION} both refused)`);
  return legacy;
}

export class McpClient {
  serverInfo: McpServerInfo = {};
  negotiated: McpNegotiatedInfo = { capabilityKeys: [], extensionKeys: [] };
  private managed: ManagedCommand | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: (r: JsonRpcResponse) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private buffer = "";
  private bufferOverflowed = false;

  constructor(private config: McpServerConfig, private context: CommandContext = { cwd: process.cwd() }) {}

  async start(): Promise<void> {
    this.managed = spawnCommand(this.context, [this.config.command, ...(this.config.args ?? [])], { tool: "mcp", env: this.config.env });
    this.managed.process.stderr.resume();
    this.managed.process.stdout.on("data", chunk => {
      // W1-m: after overflow the buffer was never cleared, so every
      // later chunk kept appending past the cap until SIGKILL landed.
      // Drop retained bytes and ignore the stream from then on.
      if (this.bufferOverflowed) return;
      this.buffer += chunk.toString();
      if (this.buffer.length > 1_000_000) { this.bufferOverflowed = true; this.buffer = ""; this.failAll(new Error("MCP response exceeded buffer limit")); this.managed?.stop(); return; }
      let index: number;
      while ((index = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, index).trim(); this.buffer = this.buffer.slice(index + 1);
        try {
          const message = JSON.parse(line) as JsonRpcResponse;
          const item = this.pending.get(message.id);
          if (item) { this.pending.delete(message.id); clearTimeout(item.timer); item.resolve(message); }
        } catch { /* non-protocol server output */ }
      }
    });
    void this.managed.finished.then(() => this.failAll(new Error("MCP server exited")), error => this.failAll(new Error(String(error))));
    const init = await mcpInitialize((m, p) => this.request(m, p));
    this.serverInfo = serverInfoOf(init.result);
    this.negotiated = negotiatedOf(init.result);
    this.send({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });
  }
  private failAll(error: Error) { for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(error); } this.pending.clear(); }
  private send(message: unknown) {
    this.context.signal?.throwIfAborted();
    if (!this.managed) throw new Error("MCP client not started");
    this.managed.process.stdin.write(JSON.stringify(message) + "\n");
  }
  private request(method: string, params: unknown): Promise<JsonRpcResponse> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`MCP request timed out: ${method}`)); this.managed?.stop(); }, 10000);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ jsonrpc: "2.0", id, method, params }); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  async listTools(): Promise<McpTool[]> {
    const response = await this.request("tools/list", {});
    if (response.error) throw new Error(`MCP tools/list error: ${response.error.message}`);
    return (response.result as { tools?: McpTool[] })?.tools ?? [];
  }
  /** Generic JSON-RPC method (skills/list, skills/get, tasks/*): result or named error. */
  async requestMethod(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const response = await this.request(method, params);
    if (response.error) throw new Error(`MCP ${method} error: ${scrubMcpText(String(response.error.message ?? "unknown")).slice(0, 300)}`);
    return response.result;
  }
  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const response = await this.request("tools/call", { name, arguments: args });
    if (response.error) throw new Error(`MCP tools/call error: ${response.error.message}`);
    const result = response.result as { content?: Array<{ type: string; text?: string }> };
    return (result.content ?? []).filter(c => c.type === "text" && c.text).map(c => c.text).join("\n") || JSON.stringify(result);
  }
  async close(): Promise<void> {
    const managed = this.managed; this.managed = null;
    this.failAll(new Error("MCP client closed"));
    if (managed) { managed.stop(); await managed.finished.catch(() => {}); }
  }
}

/**
 * OAuth token manager — handles token resolution for MCP HTTP servers.
 * Checks for pre-existing tokens from env vars, and generates PKCE challenges
 * for the authorization code flow with public clients.
 */
export class McpOAuthManager {
  private cachedToken: string | null = null;

  constructor(private oauth: McpOAuthConfig) {}

  /** Resolve a bearer token: env var first, then cached token. */
  resolveToken(): string | null {
    if (this.cachedToken) return this.cachedToken;
    if (this.oauth.tokenEnvVar) {
      const envToken = process.env[this.oauth.tokenEnvVar];
      if (envToken) {
        this.cachedToken = envToken;
        return envToken;
      }
    }
    return null;
  }

  /** Generate a PKCE code verifier (43-128 chars, RFC 7636). */
  static generateCodeVerifier(): string {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  }

  /** Derive the code challenge (S256) from a verifier. */
  static async deriveCodeChallenge(verifier: string): Promise<string> {
    const encoder = new TextEncoder();
    const data = encoder.encode(verifier);
    const hash = await crypto.subtle.digest("SHA-256", data);
    return btoa(String.fromCharCode(...new Uint8Array(hash)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  }

  /** Build the authorization URL for the PKCE flow. */
  buildAuthUrl(issuer: string, challenge: string): string {
    const params = new URLSearchParams({
      response_type: "code",
      client_id: this.oauth.clientId,
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    if (this.oauth.scopes?.length) params.set("scope", this.oauth.scopes.join(" "));
    if (this.oauth.redirectUri) params.set("redirect_uri", this.oauth.redirectUri);
    return `${issuer}?${params.toString()}`;
  }

  /** Exchange an authorization code for an access token. */
  async exchangeCode(
    tokenUrl: string,
    code: string,
    verifier: string,
    opts: { fetchImpl?: FetchImpl; timeoutMs?: number } = {},
  ): Promise<{ access_token: string; token_type?: string; expires_in?: number }> {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: this.oauth.clientId,
    });
    if (this.oauth.clientSecret) body.set("client_secret", this.oauth.clientSecret);
    if (this.oauth.redirectUri) body.set("redirect_uri", this.oauth.redirectUri);

    const timeoutMs = opts.timeoutMs ?? MCP_HTTP_CAPS.oauthTimeoutMs;
    let res: Response;
    try {
      res = await raceMcpDeadline(fetchMcpGuarded(tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      }, opts.fetchImpl ?? fetch), timeoutMs, `OAuth token exchange at ${redactMcpUrl(tokenUrl)}`);
    } catch (e) {
      if (e instanceof Error && /timed out|cancelled|SSRF guard|refused|too many redirects/.test(e.message)) throw e;
      // Never echo code/verifier/secret: cause only, scrubbed + bounded.
      throw new Error(`OAuth token exchange at ${redactMcpUrl(tokenUrl)} failed (${scrubMcpText(e instanceof Error ? e.message : String(e)).slice(0, 200)}) — check the authorization server, then retry sign-in`);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`OAuth token exchange failed: HTTP ${res.status} at ${redactMcpUrl(tokenUrl)} — the code may be expired or already used; restart sign-in (response body not echoed)`);
    }
    const text = await readMcpBodyCapped(res, MCP_HTTP_CAPS.maxTokenBytes,
      `OAuth token response from ${redactMcpUrl(tokenUrl)}`, timeoutMs);
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch {
      throw new Error(`OAuth token exchange at ${redactMcpUrl(tokenUrl)} returned malformed JSON — refused by name (body not echoed)`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error(`OAuth token exchange at ${redactMcpUrl(tokenUrl)} returned a non-object body — refused by name`);
    const tokens = parsed as Record<string, unknown>;
    if (typeof tokens.access_token !== "string" || !tokens.access_token || tokens.access_token.length > 8192)
      throw new Error(`OAuth token exchange at ${redactMcpUrl(tokenUrl)} returned no usable access_token — refused by name (nothing cached)`);
    const out: { access_token: string; token_type?: string; expires_in?: number } = { access_token: tokens.access_token };
    if (typeof tokens.token_type === "string" && tokens.token_type.length <= 64) out.token_type = tokens.token_type;
    if (typeof tokens.expires_in === "number" && Number.isFinite(tokens.expires_in) && tokens.expires_in >= 0) out.expires_in = tokens.expires_in;
    this.cachedToken = out.access_token;
    return out;
  }

  /** Set a token directly (e.g. from a manual flow). */
  setToken(token: string): void {
    this.cachedToken = token;
  }
}

/**
 * MCP HTTP/SSE client — connects to a server via HTTP POST (JSON-RPC over HTTP).
 * Uses the Streamable HTTP transport: POST request with JSON-RPC body, response
 * is either a single JSON-RPC response or an SSE stream of messages.
 */
export class McpHttpClient {
  serverInfo: McpServerInfo = {};
  negotiated: McpNegotiatedInfo = { capabilityKeys: [], extensionKeys: [] };
  private nextId = 1;
  private oauthManager: McpOAuthManager | null = null;

  private fetchImpl: FetchImpl;
  private timeoutMs: number;
  private maxBodyBytes: number;
  constructor(
    private config: McpHttpServerConfig,
    private signal?: AbortSignal,
    opts: { fetchImpl?: FetchImpl; timeoutMs?: number; maxBodyBytes?: number } = {},
  ) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? MCP_HTTP_CAPS.timeoutMs;
    this.maxBodyBytes = opts.maxBodyBytes ?? MCP_HTTP_CAPS.maxBodyBytes;
    if (config.oauth) {
      this.oauthManager = new McpOAuthManager(config.oauth);
    }
  }

  async start(): Promise<void> {
    // Handshake: initialize.
    const init = await mcpInitialize((m, p) => this.request(m, p));
    this.serverInfo = serverInfoOf(init.result);
    this.negotiated = negotiatedOf(init.result);
    await this.notify("notifications/initialized", {});
  }

  private async send(msg: unknown): Promise<JsonRpcResponse | null> {
    // Abandon registry: sendInner registers how to cancel whatever
    // stream it currently holds; if the deadline/abort wins first
    // (incl. before fetch answers), registration cancels immediately.
    let abandon: (() => void) | undefined;
    let abandoned = false;
    const registerAbandon = (fn: () => void) => { abandon = fn; if (abandoned) fn(); };
    return raceMcpDeadline(this.sendInner(msg, registerAbandon), this.timeoutMs,
      `MCP HTTP request to ${redactMcpUrl(this.config.url)}`, this.signal,
      () => { abandoned = true; abandon?.(); });
  }

  private async sendInner(msg: unknown, registerAbandon: (fn: () => void) => void): Promise<JsonRpcResponse | null> {
    const deadlineAt = Date.now() + this.timeoutMs;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(this.config.headers ?? {}),
    };
    // Attach OAuth bearer token if available
    if (this.oauthManager) {
      const token = this.oauthManager.resolveToken();
      if (token) headers["Authorization"] = `Bearer ${token}`;
    }
    let res: Response;
    try {
      res = await fetchMcpGuarded(this.config.url, {
        method: "POST",
        headers,
        body: JSON.stringify(msg),
        signal: this.signal ? AbortSignal.any([this.signal, AbortSignal.timeout(this.timeoutMs)]) : AbortSignal.timeout(this.timeoutMs),
      }, this.fetchImpl);
    } catch (e) {
      if (e instanceof Error && /SSRF guard|refused|too many redirects/.test(e.message)) throw e;
      if (this.signal?.aborted) throw new Error(`MCP HTTP request to ${redactMcpUrl(this.config.url)} cancelled by caller`);
      if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError"))
        throw new Error(`MCP HTTP request to ${redactMcpUrl(this.config.url)} timed out after ${this.timeoutMs} ms — check the server is reachable, then run: ra mcp status`);
      throw new Error(`MCP HTTP request to ${redactMcpUrl(this.config.url)} failed (${scrubMcpText(e instanceof Error ? e.message : String(e)).slice(0, 200)}) — check the server is reachable, then run: ra mcp status`);
    }
    registerAbandon(() => { void res.body?.cancel().catch(() => {}); });
    if (res.status === 401 || res.status === 403) throw mcpAuthErrorFromResponse(res, this.config.url);
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`MCP HTTP error: HTTP ${res.status} ${scrubMcpText(res.statusText ?? "").slice(0, 120)} at ${redactMcpUrl(this.config.url)} — check the server, then run: ra mcp status (response body not echoed)`);
    }
    if (res.status === 202 || res.status === 204) { await res.body?.cancel().catch(() => {}); return null; }
    const contentType = res.headers.get("content-type") ?? "";
    if (contentType.includes("text/event-stream")) {
      // SSE: read the stream until we get our response
      const reader = res.body?.getReader();
      if (!reader) throw new Error("MCP HTTP: SSE stream without body");
      registerAbandon(() => { void reader.cancel().catch(() => {}); });
      const decoder = new TextDecoder();
      let buffer = "";
      let received = 0;
      while (true) {
        // Whole-read deadline inside the loop too: a stalled stream is
        // cancelled and named here, never abandoned by the outer race.
        let chunk: ReadableStreamReadResult<Uint8Array>;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let onAbort: (() => void) | undefined;
        try {
          chunk = await Promise.race([
            reader.read(),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error(
                `MCP HTTP request to ${redactMcpUrl(this.config.url)} timed out after ${this.timeoutMs} ms — check the server is reachable, then run: ra mcp status`)),
                Math.max(0, deadlineAt - Date.now()));
              if (this.signal) {
                onAbort = () => reject(new Error(
                  `MCP HTTP request to ${redactMcpUrl(this.config.url)} cancelled by caller`));
                if (this.signal.aborted) onAbort();
                else this.signal.addEventListener("abort", onAbort, { once: true });
              }
            }),
          ]);
        } catch (e) {
          await reader.cancel().catch(() => {});
          throw e;
        } finally {
          if (timer) clearTimeout(timer);
          if (this.signal && onAbort) this.signal.removeEventListener("abort", onAbort);
        }
        const { done, value } = chunk;
        if (done) break;
        received += value.byteLength;
        if (received > this.maxBodyBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`MCP HTTP SSE stream from ${redactMcpUrl(this.config.url)} exceeds ${this.maxBodyBytes} bytes without our response — refused by name`);
        }
        buffer += decoder.decode(value, { stream: true });
        // SSE events are delimited by double newlines
        const events = buffer.split("\n\n");
        buffer = events.pop() ?? "";
        for (const event of events) {
          const dataLines = event.split("\n").filter((l) => l.startsWith("data:"));
          for (const line of dataLines) {
            const json = line.slice(5).trim();
            try {
              const parsed = JSON.parse(json) as JsonRpcResponse;
              if (parsed.id === (msg as { id?: number }).id) {
                await reader.cancel().catch(() => {});
                return parsed;
              }
            } catch { /* ignore */ }
          }
        }
      }
      return null;
    }
    // Single JSON response: capped read, shape checked, body never echoed.
    const text = await readMcpBodyCapped(res, this.maxBodyBytes, `MCP HTTP response from ${redactMcpUrl(this.config.url)}`, this.timeoutMs);
    if (!text.trim()) throw new Error(`MCP HTTP response from ${redactMcpUrl(this.config.url)} was empty (HTTP ${res.status}) — not a JSON-RPC response; check the server, then run: ra mcp status`);
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch {
      throw new Error(`MCP HTTP response from ${redactMcpUrl(this.config.url)} was malformed JSON — refused by name (body not echoed)`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error(`MCP HTTP response from ${redactMcpUrl(this.config.url)} was not a JSON-RPC object — refused by name`);
    return parsed as JsonRpcResponse;
  }

  private async request(method: string, params: unknown): Promise<JsonRpcResponse> {
    const id = this.nextId++;
    const res = await this.send({ jsonrpc: "2.0", id, method, params });
    if (!res) throw new Error(`MCP HTTP request timed out: ${method}`);
    return res;
  }

  private async notify(method: string, params: unknown): Promise<void> {
    await this.send({ jsonrpc: "2.0", method, params });
  }

  async listTools(): Promise<McpTool[]> {
    const res = await this.request("tools/list", {});
    if (res.error) throw new Error(`MCP tools/list error: ${scrubMcpText(String(res.error.message ?? "unknown")).slice(0, 300)}`);
    const tools = (res.result as { tools?: McpTool[] })?.tools ?? [];
    return tools;
  }

  async requestMethod(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const res = await this.request(method, params);
    if (res.error) throw new Error(`MCP ${method} error: ${scrubMcpText(String(res.error.message ?? "unknown")).slice(0, 300)}`);
    return res.result;
  }
  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const res = await this.request("tools/call", { name, arguments: args });
    if (res.error) throw new Error(`MCP tools/call error: ${scrubMcpText(String(res.error.message ?? "unknown")).slice(0, 300)}`);
    const result = res.result as { content?: Array<{ type: string; text?: string }> };
    const text = (result.content ?? [])
      .filter((c) => c.type === "text" && c.text)
      .map((c) => c.text)
      .join("\n");
    return text || JSON.stringify(result);
  }

  async close(): Promise<void> {
    // HTTP connections are stateless; nothing to close.
  }
}

/**
 * Legacy SSE MCP transport (Cline `"type":"sse"` / url-without-type default;
 * pre-2025 MCP spec): one long-lived GET text/event-stream per session.
 *   • `endpoint` event carries the JSON-RPC POST endpoint URL.
 *   • Client messages are POSTed to that endpoint (Accept: application/json).
 *   • Responses arrive as `message` events on the same GET stream.
 * Fail-closed: anything the server doesn't answer or redirect cleanly is an
 * error, never a silent partial connection. Hand-rolled on fetch — no deps.
 */
export class McpSseClient {
  serverInfo: McpServerInfo = {};
  negotiated: McpNegotiatedInfo = { capabilityKeys: [], extensionKeys: [] };
  private nextId = 1;
  private endpoint = "";
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private pending = new Map<number, { resolve: (r: JsonRpcResponse) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private decoder = new TextDecoder();

  private fetchImpl: FetchImpl;
  private maxBodyBytes: number;
  constructor(
    private config: McpHttpServerConfig,
    private signal?: AbortSignal,
    private timeoutMs = 10000,
    opts?: { fetchImpl?: FetchImpl; maxBodyBytes?: number },
  ) {
    this.fetchImpl = opts?.fetchImpl ?? fetch;
    this.maxBodyBytes = opts?.maxBodyBytes ?? MCP_HTTP_CAPS.maxBodyBytes;
  }

  /** Open the GET stream, learn the POST endpoint from the `endpoint` event. */
  private async openStream(): Promise<void> {
    const headers: Record<string, string> = {
      Accept: "text/event-stream",
      ...(this.config.headers ?? {}),
    };
    const openToken = this.config.oauth ? new McpOAuthManager(this.config.oauth).resolveToken() : null;
    if (openToken) headers["Authorization"] = `Bearer ${openToken}`;
    // Deadline races the GET itself (a host that never answers headers
    // must not hang start()); a late answer after the deadline has its
    // unread body cancelled, never leaked.
    const fetchP = fetchMcpGuarded(this.config.url, {
      method: "GET",
      headers,
      signal: this.signal ? AbortSignal.any([this.signal, AbortSignal.timeout(this.timeoutMs)]) : AbortSignal.timeout(this.timeoutMs),
    }, this.fetchImpl);
    let res: Response;
    try {
      res = await raceMcpDeadline(fetchP, this.timeoutMs,
        `MCP SSE stream open to ${redactMcpUrl(this.config.url)}`, this.signal);
    } catch (e) {
      fetchP.then((late) => late.body?.cancel().catch(() => {}), () => {});
      if (e instanceof Error && /SSRF guard|refused|too many redirects|timed out|cancelled/.test(e.message)) throw e;
      throw new Error(`MCP SSE stream open to ${redactMcpUrl(this.config.url)} failed (${scrubMcpText(e instanceof Error ? e.message : String(e)).slice(0, 200)}) — check the server is reachable, then run: ra mcp status`);
    }
    if (res.status === 401 || res.status === 403) {
      const err = mcpAuthErrorFromResponse(res, this.config.url);
      await res.body?.cancel().catch(() => {});
      throw err;
    }
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("text/event-stream") || !res.body) {
      // Fail-closed with a self-describing error: a server that answers JSON
      // on GET is a streamable-HTTP server, not legacy SSE. URL redacted
      // (secret query must never echo), unread body cancelled.
      const detail = `HTTP ${res.status} ${scrubMcpText(res.headers.get("content-type") ?? "no content-type").slice(0, 120)}`;
      await res.body?.cancel().catch(() => {});
      throw new Error(`MCP SSE: ${redactMcpUrl(this.config.url)} did not open an event stream (${detail}) — not a legacy SSE endpoint`);
    }
    this.reader = res.body.getReader();
    let buffer = "";
    // The legacy handshake: the first event must be `endpoint` (some servers
    // prefix data with a newline). No endpoint within timeout → fail closed.
    const endpoint = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        // Cancel the reader: rejecting alone left the loop streaming
        // (and buffering) forever behind a failed start().
        void this.reader?.cancel().catch(() => {});
        reject(new Error(`MCP SSE: no \`endpoint\` event received during handshake within ${this.timeoutMs} ms from ${redactMcpUrl(this.config.url)}`));
      }, this.timeoutMs);
      (async () => {
        try {
          while (true) {
            const { done, value } = await this.reader!.read();
            if (done) { reject(new Error("MCP SSE: stream closed before `endpoint` event")); return; }
            buffer += this.decoder.decode(value, { stream: true });
            if (buffer.length > this.maxBodyBytes) {
              await this.reader?.cancel().catch(() => {});
              reject(new Error(`MCP SSE handshake from ${redactMcpUrl(this.config.url)} exceeds ${this.maxBodyBytes} bytes without an \`endpoint\` event — refused by name`));
              return;
            }
            for (const evt of this.splitEvents(buffer)) {
              buffer = evt.remainder;
              const ep = evt.event === "endpoint" ? evt.data.find((d) => d.trim().length) : undefined;
              if (ep) {
                // Resolve endpoint URLs relative to the SSE root (spec convention).
                const epUrl = new URL(ep.trim(), this.config.url).toString();
                try { assertMcpHopAllowed(this.config.url, epUrl); } catch (e) { reject(e instanceof Error ? e : new Error(String(e))); return; }
                resolve(epUrl);
                return;
              }
            }
          }
        } catch (e) { reject(e instanceof Error ? e : new Error(String(e))); }
      })().finally(() => clearTimeout(timer));
    });
    this.endpoint = endpoint;
    // Drain the rest of the stream on the pending-response loop.
    void this.pump(buffer);
  }

  /** Split an SSE buffer into complete events (returns remainder for the next chunk). */
  private splitEvents(buffer: string): Array<{ event: string; data: string[]; remainder: string }> {
    const out: Array<{ event: string; data: string[]; remainder: string }> = [];
    let rest = buffer;
    let index: number;
    while ((index = rest.indexOf("\n\n")) >= 0) {
      const raw = rest.slice(0, index);
      rest = rest.slice(index + 2);
      const event = raw.split("\n").find((l) => l.startsWith("event:"))?.slice(6).trim() ?? "message";
      const data = raw.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).replace(/^ /, ""));
      out.push({ event, data, remainder: rest });
    }
    return out;
  }

  /** Read the stream, resolving pending requests by id; runs until stream end. */
  private async pump(initial: string): Promise<void> {
    let buffer = initial;
    try {
      while (this.reader) {
        const { done, value } = await this.reader.read();
        if (done) break;
        buffer += this.decoder.decode(value, { stream: true });
        if (buffer.length > this.maxBodyBytes) {
          // No delimiter, no bound: a hostile/broken server streaming
          // forever must not OOM the client. Cancel + fail pending.
          await this.reader.cancel().catch(() => {});
          this.failPending(new Error(`MCP SSE stream from ${redactMcpUrl(this.config.url)} exceeds ${this.maxBodyBytes} bytes without a complete event — refused by name`));
          return;
        }
        for (const evt of this.splitEvents(buffer)) {
          buffer = evt.remainder;
          if (evt.event !== "message") continue;
          for (const d of evt.data) {
            try {
              const parsed = JSON.parse(d) as JsonRpcResponse;
              const item = typeof parsed.id === "number" ? this.pending.get(parsed.id) : undefined;
              if (item) {
                this.pending.delete(parsed.id);
                clearTimeout(item.timer);
                item.resolve(parsed);
              }
            } catch { /* non-JSON data line */ }
          }
        }
      }
    } catch { /* stream aborted — pending requests fail via their own timers */ }
    this.failPending(new Error("MCP SSE: stream closed"));
  }

  private failPending(error: Error): void {
    for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(error); }
    this.pending.clear();
  }

  private async post(message: unknown): Promise<void> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(this.config.headers ?? {}),
    };
    const oauth = this.config.oauth ? new McpOAuthManager(this.config.oauth) : null;
    const token = oauth?.resolveToken();
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const res = await fetchMcpGuarded(this.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
      signal: this.signal ? AbortSignal.any([this.signal, AbortSignal.timeout(this.timeoutMs)]) : AbortSignal.timeout(this.timeoutMs),
    }, this.fetchImpl);
    if (res.status === 401 || res.status === 403) {
      const err = mcpAuthErrorFromResponse(res, this.endpoint);
      await res.body?.cancel().catch(() => {});
      throw err;
    }
    // Legacy SSE accepts 202/204 for notifications; JSON bodies can also ride
    // the POST response directly (belt-and-braces for hybrid servers).
    // Unread bodies are cancelled, never left streaming.
    if (res.status === 202 || res.status === 204) { await res.body?.cancel().catch(() => {}); return; }
    if ((res.headers.get("content-type") ?? "").includes("application/json") && res.body) {
      // Capped read before parse: res.json() buffered unbounded.
      const text = await readMcpBodyCapped(res, this.maxBodyBytes,
        `MCP SSE POST response from ${redactMcpUrl(this.endpoint)}`, this.timeoutMs);
      try {
        const parsed = JSON.parse(text) as JsonRpcResponse;
        const item = parsed && typeof parsed === "object" && typeof parsed.id === "number" ? this.pending.get(parsed.id) : undefined;
        if (item) { this.pending.delete(parsed.id as number); clearTimeout(item.timer); item.resolve(parsed); }
      } catch { /* not JSON-RPC — ignore */ }
    } else {
      await res.body?.cancel().catch(() => {});
    }
  }

  private request(method: string, params: unknown): Promise<JsonRpcResponse> {
    const id = this.nextId++;
    return new Promise<JsonRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`MCP SSE request timed out: ${method}`)); }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.post({ jsonrpc: "2.0", id, method, params }).catch((e) => {
        clearTimeout(timer); this.pending.delete(id); reject(e instanceof Error ? e : new Error(String(e)));
      });
    });
  }

  async start(): Promise<void> {
    await this.openStream();
    const init = await mcpInitialize((m, p) => this.request(m, p));
    this.serverInfo = serverInfoOf(init.result);
    this.negotiated = negotiatedOf(init.result);
    await this.post({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });
  }

  async listTools(): Promise<McpTool[]> {
    const res = await this.request("tools/list", {});
    if (res.error) throw new Error(`MCP tools/list error: ${scrubMcpText(String(res.error.message ?? "unknown")).slice(0, 300)}`);
    return (res.result as { tools?: McpTool[] })?.tools ?? [];
  }

  async requestMethod(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const res = await this.request(method, params);
    if (res.error) throw new Error(`MCP ${method} error: ${scrubMcpText(String(res.error.message ?? "unknown")).slice(0, 300)}`);
    return res.result;
  }
  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const res = await this.request("tools/call", { name, arguments: args });
    if (res.error) throw new Error(`MCP tools/call error: ${scrubMcpText(String(res.error.message ?? "unknown")).slice(0, 300)}`);
    const result = res.result as { content?: Array<{ type: string; text?: string }> };
    const text = (result.content ?? []).filter((c) => c.type === "text" && c.text).map((c) => c.text).join("\n");
    return text || JSON.stringify(result);
  }

  async close(): Promise<void> {
    this.failPending(new Error("MCP SSE client closed"));
    try { await this.reader?.cancel(); } catch { /* already closed */ }
    this.reader = null;
  }
}

export interface McpLoadDiagnostic {
  server: string;
  status: "up" | "dropped" | "auth-walled" | "auth-required" | "stale-version" | "cached" | "cache-stale" | "cache-corrupt";
  detail: string;
}

export interface McpLoadOptions {
  /** Total startup budget across ALL servers (parallel); default 5000ms
   *  PROVISIONAL. A server that misses it is dropped by name, never waited on. */
  budgetMs?: number;
  onDiagnostic?: (d: McpLoadDiagnostic) => void;
  /** Saved tool-list cache file. Opt-in here (direct callers/tests stay
   *  stateless); the agent session-start path passes mcpToolCachePath().
   *  null/undefined = no cache reads or writes. */
  cachePath?: string | null;
  /** Saved lists older than this are stale: named, never served, live-loaded
   *  instead. Default 7 days PROVISIONAL. */
  cacheMaxAgeMs?: number;
  /** Background-refresh a cache hit (default true): session start returns
   *  the saved list immediately; the refresh updates the cache for the
   *  next session / reconnect-on-call. */
  refreshCached?: boolean;
  /** Clock injection for tests. */
  now?: number;
  /** Fetch injection for the 401 sign-in auto-start (metadata discovery). */
  authFetchImpl?: FetchImpl;
  /** Disable 401 sign-in auto-start (state still named). Default: enabled. */
  authAutoStart?: boolean;
}

/** Hostile/huge tool lists are capped; excess is dropped by name. */
export const MCP_MAX_TOOLS_PER_SERVER = 512;


// ---- MCP 401 sign-in auto-start (ROADMAP MCP resilience, final residual) --
// A 401/403 on connect/list/call no longer just drops the server with
// generic guidance: the challenge is parsed, a NAMED auth-required state
// is recorded per server+config-fingerprint with the exact next step, and
// the existing sign-in flow is auto-started — OAuth PKCE authorization URL
// built from the configured metadata URL (or the challenge's
// resource_metadata chain) when oauth.clientId is configured, otherwise
// the `ra mcp auth <name> --env VAR` flow is named verbatim. Auto-start is
// fire-and-forget and tracked: session start / tool calls NEVER wait on
// it, a 401 loop re-starts at most once per cooldown (PROVISIONAL 5 min),
// and no token/secret/clientSecret ever enters state, diagnostics, or
// errors. A later success (token supplied, sign-in completed) clears the
// state — recovery is the normal reconnect path, fingerprint change and
// all. PROVISIONAL: the authorization URL is surfaced, not opened —
// headless/daemon runs must not spawn browsers; the director opens it.

export const MCP_AUTH_AUTOSTART_COOLDOWN_MS = 5 * 60 * 1000;

export interface McpAuthRequiredState {
  server: string;
  status: "auth-required";
  httpStatus: number;
  challenge?: McpAuthChallenge;
  /** Exact next step for the human (command / env var / sign-in URL). */
  nextStep: string;
  /** OAuth authorization URL once auto-start built one (no secrets in it). */
  signInUrl?: string;
  autoStart: "pending" | "started" | "cooldown" | "unavailable" | "disabled";
  attempts: number;
  firstSeenAt: number;
  lastSeenAt: number;
}

const mcpAuthStates = new Map<string, McpAuthRequiredState & { lastAutoStartAt: number }>();

/** Latest named auth-required state for a server, if any. */
export function mcpAuthRequiredState(server: string): McpAuthRequiredState | undefined {
  let latest: (McpAuthRequiredState & { lastAutoStartAt: number }) | undefined;
  for (const st of mcpAuthStates.values())
    if (st.server === server && (!latest || st.lastSeenAt > latest.lastSeenAt)) latest = st;
  if (!latest) return undefined;
  const { lastAutoStartAt: _ignored, ...pub } = latest;
  return pub;
}

export function listMcpAuthRequiredStates(): McpAuthRequiredState[] {
  return [...new Set([...mcpAuthStates.values()].map((st) => st.server))]
    .map((name) => mcpAuthRequiredState(name)!).filter(Boolean);
}

/** Clear a server's auth-required state (success/recovery, tests). */
export function clearMcpAuthRequiredState(server: string): void {
  for (const [key, st] of [...mcpAuthStates]) if (st.server === server) mcpAuthStates.delete(key);
}

function mcpAuthEnvName(server: string): string {
  const base = server.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48) || "MCP";
  return `${base}_TOKEN`;
}

/** The exact next step for an auth-walled server, from its config shape.
 *  Names env vars and commands only — never values. */
export function mcpAuthNextStep(server: string, cfg: McpServerEntry, challenge?: McpAuthChallenge): string {
  if (!isHttpConfig(cfg))
    return `MCP server '${server}' is stdio and reported auth-required — check its env/credentials in config, then ra mcp status`;
  const oauth = cfg.oauth;
  if (oauth?.tokenEnvVar)
    return process.env[oauth.tokenEnvVar]
      ? `the token in ${oauth.tokenEnvVar} was rejected — refresh it (set ${oauth.tokenEnvVar} to a new token), then ra mcp status`
      : `set ${oauth.tokenEnvVar} to your token (export ${oauth.tokenEnvVar}, or add it to anubis/.env), then ra mcp status`;
  const authHeader = Object.entries(cfg.headers ?? {})
    .find(([k, v]) => k.toLowerCase() === "authorization" && /^\{env:([A-Z][A-Z0-9_]*)\}$/.test(v));
  if (authHeader) {
    const varName = authHeader[1].match(/^\{env:([A-Z][A-Z0-9_]*)\}$/)![1]!;
    return process.env[varName]
      ? `the token in ${varName} was rejected — refresh it (set ${varName} to a new token), then ra mcp status`
      : `set ${varName} to your token (export ${varName}, or add it to anubis/.env), then ra mcp status`;
  }
  if (oauth?.clientId && (oauth.metadataUrl || challenge?.resourceMetadata))
    return `open the sign-in URL ${BRAND.proseName} auto-started for '${server}' (see the auth-required diagnostic), complete sign-in, then ra mcp status`;
  if (oauth?.clientId)
    return `set oauth.metadataUrl for '${server}' in config so sign-in can auto-start, or run: ra mcp auth ${server} --env ${mcpAuthEnvName(server)}`;
  return `run: ra mcp auth ${server} --env ${mcpAuthEnvName(server)}  then set ${mcpAuthEnvName(server)} to your token and run ra mcp status`;
}

export interface McpSignInStart {
  kind: "oauth" | "env-token" | "auth-command" | "unavailable";
  signInUrl?: string;
  nextStep: string;
}

/** PROVISIONAL auth-metadata body cap (bytes): discovery documents are
 *  small; the old code buffered res.text() unbounded and only then
 *  length-checked, so a hostile/wedged metadata endpoint could stream
 *  without limit into memory. */
export const MCP_AUTH_METADATA_CAP = 65_536;
export const MCP_AUTH_METADATA_TIMEOUT_MS = 5000;

/** Fetch OAuth discovery metadata with deadline + capped read.
 *  Non-ok bodies are cancelled unread; malformed/non-object JSON is
 *  refused by name without echoing the body; a late answer after the
 *  deadline has its body cancelled, never leaked. */
export async function fetchMcpAuthJson(
  url: string, fetchImpl: FetchImpl, timeoutMs = MCP_AUTH_METADATA_TIMEOUT_MS,
): Promise<Record<string, unknown>> {
  const what = `auth metadata at ${redactMcpUrl(url)}`;
  const fetchP = fetchMcpGuarded(url, {
    method: "GET", headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  }, fetchImpl);
  let res: Response;
  try {
    res = await raceMcpDeadline(fetchP, timeoutMs, what);
  } catch (e) {
    fetchP.then((late) => late.body?.cancel().catch(() => {}), () => {});
    if (e instanceof Error && /timed out|SSRF guard|refused|too many redirects/.test(e.message)) throw e;
    // Cause not echoed: fetch errors can carry credentialed URLs.
    throw new Error(`${what} fetch failed — check the authorization server is reachable, then run: ra mcp status`);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`auth metadata fetch failed: HTTP ${res.status} at ${redactMcpUrl(url)} (response body not echoed)`);
  }
  const text = await readMcpBodyCapped(res, MCP_AUTH_METADATA_CAP, what, timeoutMs);
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch {
    throw new Error(`${what} returned malformed JSON — refused by name (body not echoed)`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error(`${what} is not a JSON object — refused by name`);
  return parsed as Record<string, unknown>;
}

/**
 * Start the existing sign-in flow for an auth-walled server. With
 * oauth.clientId + metadata (configured metadataUrl, or the challenge's
 * resource_metadata -> authorization_servers chain) this discovers the
 * authorization endpoint (guarded fetch, hop-checked, size-capped) and
 * builds the PKCE authorization URL. Otherwise it names the env-token /
 * `ra mcp auth` next step. Never throws secrets into errors; failures are
 * named `unavailable` with the manual next step preserved.
 */
export async function startMcpSignIn(
  server: string, cfg: McpServerEntry,
  opts: { challenge?: McpAuthChallenge; fetchImpl?: FetchImpl } = {},
): Promise<McpSignInStart> {
  const nextStep = mcpAuthNextStep(server, cfg, opts.challenge);
  if (!isHttpConfig(cfg) || !cfg.oauth?.clientId)
    return { kind: nextStep.startsWith("run:") ? "auth-command" : "env-token", nextStep };
  const fetchImpl = opts.fetchImpl ?? fetch;
  try {
    let metadataUrl = cfg.oauth.metadataUrl;
    if (!metadataUrl && opts.challenge?.resourceMetadata) {
      const resource = await fetchMcpAuthJson(opts.challenge.resourceMetadata, fetchImpl);
      const servers = Array.isArray(resource.authorization_servers) ? resource.authorization_servers : [];
      const issuer = servers.find((v): v is string => typeof v === "string" && /^https?:\/\//.test(v));
      if (!issuer) throw new Error("resource metadata names no authorization server");
      assertMcpHopAllowed(opts.challenge.resourceMetadata, issuer);
      metadataUrl = `${issuer.replace(/\/$/, "")}/.well-known/oauth-authorization-server`;
    }
    if (!metadataUrl) return { kind: "unavailable", nextStep };
    const metadata = await fetchMcpAuthJson(metadataUrl, fetchImpl);
    const endpoint = metadata.authorization_endpoint;
    if (typeof endpoint !== "string" || !/^https?:\/\//.test(endpoint))
      throw new Error(`auth metadata at ${redactMcpUrl(metadataUrl)} names no http(s) authorization_endpoint`);
    assertMcpHopAllowed(metadataUrl, endpoint);
    const manager = new McpOAuthManager(cfg.oauth);
    const verifier = McpOAuthManager.generateCodeVerifier();
    const challenge = await McpOAuthManager.deriveCodeChallenge(verifier);
    const state = McpOAuthManager.generateCodeVerifier().slice(0, 32);
    const signInUrl = `${manager.buildAuthUrl(endpoint, challenge)}&state=${state}`;
    return { kind: "oauth", signInUrl,
      nextStep: `open the sign-in URL to authorize '${server}', complete sign-in, then ra mcp status: ${signInUrl}` };
  } catch (error) {
    return { kind: "unavailable",
      nextStep: `sign-in auto-start unavailable (${scrubMcpText(error instanceof Error ? error.message : String(error)).slice(0, 200)}); manual next step: ${nextStep}` };
  }
}

const pendingAuthAutoStarts = new Set<Promise<void>>();
/** Await in-flight sign-in auto-starts (tests, graceful shutdown). */
export async function flushMcpAuthAutoStarts(): Promise<void> {
  while (pendingAuthAutoStarts.size) await Promise.allSettled([...pendingAuthAutoStarts]);
}

/**
 * Record a 401/403 as a named auth-required state and auto-start sign-in
 * (fire-and-forget, cooldown-guarded against 401 loops). Returns the state
 * synchronously; the caller's session/call is never blocked or crashed.
 * The error's message gains the exact next step exactly once.
 */
export function noteMcpAuthRequired(
  server: string, cfg: McpServerEntry, error: McpAuthError,
  opts: { onDiagnostic?: (d: McpLoadDiagnostic) => void; fetchImpl?: FetchImpl;
    now?: number; autoStart?: boolean; context?: CommandContext } = {},
): McpAuthRequiredState {
  const now = opts.now ?? Date.now();
  const key = `${server}\0${mcpConfigFingerprint(cfg, opts.context)}`;
  const existing = mcpAuthStates.get(key);
  const nextStep = mcpAuthNextStep(server, cfg, error.challenge);
  const state: McpAuthRequiredState & { lastAutoStartAt: number } = existing ?? {
    server, status: "auth-required", httpStatus: error.status, challenge: error.challenge,
    nextStep, autoStart: "pending", attempts: 0, firstSeenAt: now, lastSeenAt: now,
    lastAutoStartAt: -Infinity,
  };
  state.httpStatus = error.status;
  state.challenge = error.challenge ?? state.challenge;
  state.nextStep = state.signInUrl ? state.nextStep : nextStep;
  state.attempts++;
  state.lastSeenAt = now;
  mcpAuthStates.set(key, state);
  if (!error.message.includes("Next:"))
    error.message = `${error.message}. Next: ${state.signInUrl ? `open the sign-in URL for '${server}', then ra mcp status` : nextStep}`;
  const emit = (detail: string) => {
    try { opts.onDiagnostic?.({ server, status: "auth-required", detail }); } catch { /* diagnostics never break a session */ }
  };
  if (opts.autoStart === false) {
    state.autoStart = "disabled";
    emit(`MCP server '${server}' auth-required (HTTP ${error.status}): ${nextStep}`);
  } else if (now - state.lastAutoStartAt < MCP_AUTH_AUTOSTART_COOLDOWN_MS) {
    state.autoStart = "cooldown";
    emit(`MCP server '${server}' auth-required (HTTP ${error.status}, attempt ${state.attempts}): sign-in already auto-started — ${state.nextStep}`);
  } else {
    state.lastAutoStartAt = now;
    state.autoStart = "pending";
    const work = (async () => {
      const started = await startMcpSignIn(server, cfg, { challenge: error.challenge, fetchImpl: opts.fetchImpl });
      if (mcpAuthStates.get(key) !== state) return; // cleared/recovered meanwhile
      state.nextStep = started.nextStep;
      if (started.signInUrl) state.signInUrl = started.signInUrl;
      state.autoStart = started.kind === "oauth" ? "started" : "unavailable";
      emit(`MCP server '${server}' auth-required (HTTP ${error.status}): ${started.nextStep}`);
    })().catch(() => { /* startMcpSignIn names its own failures */ });
    pendingAuthAutoStarts.add(work);
    void work.finally(() => pendingAuthAutoStarts.delete(work));
  }
  const { lastAutoStartAt: _ignored, ...pub } = state;
  return pub;
}

// ---- Saved MCP tool lists (ROADMAP MCP resilience residual) ---------------
// Sessions start without waiting on slow/dead MCP servers: a successful
// tools/list is persisted per server, keyed by the sha256 config
// fingerprint (hash only — raw config, env, headers, tokens are NEVER
// written to the cache; tool descriptions/schemas are secret-scrubbed and
// size-capped before saving). On the next start a fingerprint-matching,
// fresh-enough saved list is served immediately and refreshed in the
// background; reconnect-on-call (refreshMcpToolsOnCall) also refreshes it.
// Config change / staleness / corruption are handled BY NAME and fall back
// to the budgeted live load — a bad cache can never crash session start.
// Servers removed from config are pruned from the cache by name. The
// allow/deny filter is re-applied on every cache read, so a tampered
// cache cannot resurrect a denied tool.

export const MCP_TOOL_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MCP_TOOL_CACHE_MAX_BYTES = 4 * 1024 * 1024;
const MCP_TOOL_CACHE_MAX_SERVERS = 64;

/** Default saved-list location: RA_MCP_TOOL_CACHE_PATH wins ("off" disables),
 *  else ~/.ra/mcp-tool-cache.json (legacy state dir, brand compat). */
export function mcpToolCachePath(): string | null {
  const env = process.env.RA_MCP_TOOL_CACHE_PATH;
  if (env === "off" || env === "none") return null;
  return env || join(homedir(), ".ra", "mcp-tool-cache.json");
}

export interface McpToolCacheEntry {
  fingerprint: string;
  savedAt: number;
  serverInfo?: McpServerInfo;
  tools: McpTool[];
}

/** Scrub obvious secret shapes from server-supplied text before persisting. */
export function scrubMcpText(text: string): string {
  return text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [redacted]")
    .replace(/\b(sk|ghp|gho|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replace(/\b(api[_-]?key|access[_-]?token|client[_-]?secret|password)\b\s*[:=]\s*\S+/gi, "$1=[redacted]");
}

/** PROVISIONAL scrub budgets (W1-m): a kept schema is <=16 KiB JSON,
 *  so 16,384 nodes never truncates a schema that would be kept;
 *  scanned-key cap stops inherited/droppable enumeration bulk. */
export const MCP_SCRUB_MAX_NODES = 16_384;
export const MCP_SCRUB_MAX_KEYS_SCANNED = 4_096;

function scrubMcpValue(value: unknown, depth: number, budget: { nodes: number }): unknown {
  if (typeof value === "string")
    // Scrub a window past the cap so a secret crossing the slice
    // boundary is still redacted whole, never leaked as a prefix.
    return scrubMcpText(value.slice(0, 2_256)).slice(0, 2000);
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value !== "object") return undefined; // bigint/function/symbol: JSON-droppable
  // Depth/node exhaustion truncates BY NAME: the old depth>6 raw
  // return persisted unscrubbed secret shapes into the tool cache.
  if (depth > 6 || budget.nodes-- <= 0) return "[truncated]";
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    const n = Math.min(value.length, 128);
    for (let i = 0; i < n; i++) out.push(scrubMcpValue(value[i], depth + 1, budget));
    return out;
  }
  const out: Record<string, unknown> = {};
  let scanned = 0, kept = 0;
  for (const k in value as Record<string, unknown>) {
    if (++scanned > MCP_SCRUB_MAX_KEYS_SCANNED || kept >= 128) break;
    if (!Object.prototype.hasOwnProperty.call(value, k)) continue;
    out[k.slice(0, 128)] = scrubMcpValue(
      (value as Record<string, unknown>)[k], depth + 1, budget);
    kept++;
  }
  return out;
}

/** Hostile-safe tool list: valid unique names, capped count/description/
 *  schema size, secret shapes scrubbed. Used on cache write AND read. */
export function sanitizeMcpTools(tools: unknown): McpTool[] {
  if (!Array.isArray(tools)) return [];
  const seen = new Set<string>();
  const out: McpTool[] = [];
  for (const raw of tools) {
    if (out.length >= MCP_MAX_TOOLS_PER_SERVER) break;
    // Hostile-safe means never throws (W1-m): cyclic/BigInt schema
    // and throwing getters used to escape raw (getter message and
    // all). Unreadable tool dropped; unreadable schema dropped,
    // tool kept. No error text echoed.
    try {
      const t = raw as McpTool | null;
      if (!t || typeof t.name !== "string") continue;
      const name = t.name.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 128);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const tool: McpTool = { name };
      if (typeof t.description === "string" && t.description)
        tool.description = scrubMcpText(t.description.slice(0, 2_256)).slice(0, 2000);
      try {
        if (t.inputSchema && typeof t.inputSchema === "object" && !Array.isArray(t.inputSchema)) {
          const schema = scrubMcpValue(t.inputSchema, 0, { nodes: MCP_SCRUB_MAX_NODES }) as Record<string, unknown>;
          if (JSON.stringify(schema).length <= 16_384) tool.inputSchema = schema;
        }
      } catch { /* schema unreadable: dropped, tool kept */ }
      out.push(tool);
    } catch { continue; }
  }
  return out;
}

/** Read the cache file. Missing = empty (normal first run). Corrupt,
 *  wrong-shape, or oversize = empty + a named diagnostic; never throws. */
export function readMcpToolCache(
  path: string, onDiagnostic?: (d: McpLoadDiagnostic) => void,
): Record<string, McpToolCacheEntry> {
  // fd-capped bounded read (W1-m): a fifo cache blocked startup and a
  // lying-size file loaded whole past the cap, misnamed corrupt.
  const read = readTextFileBounded(path, MCP_TOOL_CACHE_MAX_BYTES);
  if (!read.ok) {
    if (read.reason === "missing") return {};
    onDiagnostic?.({ server: "(cache)", status: "cache-corrupt",
      detail: `MCP saved tool cache '${path}' unreadable/oversize — ignored by name, live-loading instead (cache will be rewritten)` });
    return {};
  }
  const raw = read.text;
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; servers?: unknown };
    if (parsed?.version !== 1 || !parsed.servers || typeof parsed.servers !== "object" || Array.isArray(parsed.servers))
      throw new Error("shape");
    const out: Record<string, McpToolCacheEntry> = {};
    // Bounded enumeration (W1-m): entries().slice(64) materialised
    // every server in the bounded file first. First-64 semantics kept.
    let serversSeen = 0, serversScanned = 0;
    for (const name in parsed.servers as Record<string, unknown>) {
      if (++serversScanned > MCP_SCRUB_MAX_KEYS_SCANNED || serversSeen >= MCP_TOOL_CACHE_MAX_SERVERS) break;
      if (!Object.prototype.hasOwnProperty.call(parsed.servers, name)) continue;
      serversSeen++;
      const entry = (parsed.servers as Record<string, unknown>)[name];
      const e = entry as Partial<McpToolCacheEntry> | null;
      if (!e || typeof e.fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(e.fingerprint) ||
          typeof e.savedAt !== "number" || !Number.isFinite(e.savedAt) || !Array.isArray(e.tools)) {
        onDiagnostic?.({ server: name, status: "cache-corrupt",
          detail: `MCP server '${name}': saved tool list entry corrupt — dropped by name, live-loading instead` });
        continue;
      }
      out[name] = { fingerprint: e.fingerprint, savedAt: e.savedAt,
        serverInfo: e.serverInfo ? serverInfoOf({ serverInfo: e.serverInfo }) : undefined,
        tools: sanitizeMcpTools(e.tools) };
    }
    return out;
  } catch {
    onDiagnostic?.({ server: "(cache)", status: "cache-corrupt",
      detail: `MCP saved tool cache '${path}' corrupt — ignored by name, live-loading instead (cache will be rewritten)` });
    return {};
  }
}

function writeMcpToolCache(path: string, servers: Record<string, McpToolCacheEntry>): boolean {
  try {
  // Object.keys here is bounded by construction (W1-m audit
  // 2026-12-21): callers pass readMcpToolCache output
  // (<=MCP_TOOL_CACHE_MAX_SERVERS) plus at most one new entry.
    const names = Object.keys(servers);
    if (names.length > MCP_TOOL_CACHE_MAX_SERVERS) {
      // Keep the most recently saved; oldest dropped (bounded file).
      for (const name of names.sort((a, b) => servers[a]!.savedAt - servers[b]!.savedAt)
        .slice(0, names.length - MCP_TOOL_CACHE_MAX_SERVERS)) delete servers[name];
    }
    // Byte cap, not char cap (2026-12-26): loader bounds UTF-8
    // bytes; body.length counted UTF-16 units, so multibyte tool
    // descriptions wrote an unloadable cache (reload = empty).
    // Pretty when it fits, compact when only that fits, else refuse.
    let body = `${JSON.stringify({ version: 1, servers }, null, 2)}\n`;
    if (Buffer.byteLength(body) > MCP_TOOL_CACHE_MAX_BYTES) body = `${JSON.stringify({ version: 1, servers })}\n`;
    if (Buffer.byteLength(body) > MCP_TOOL_CACHE_MAX_BYTES) return false;
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, body, { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, path);
    return true;
  } catch { return false; } // cache write failure never breaks a session
}

/** Persist one server's tool list (sanitized; fingerprint hash only).
 *  Merges with the existing file; returns false instead of throwing. */
export function saveMcpToolCacheEntry(
  path: string, server: string, fingerprint: string, tools: McpTool[],
  serverInfo?: McpServerInfo, now = Date.now(),
): boolean {
  const servers = readMcpToolCache(path);
  servers[server] = { fingerprint, savedAt: now,
    serverInfo: serverInfo ? serverInfoOf({ serverInfo }) : undefined,
    tools: sanitizeMcpTools(tools) };
  return writeMcpToolCache(path, servers);
}

/** Drop cache entries for servers no longer configured, by name. */
export function pruneMcpToolCache(path: string, keep: Iterable<string>): string[] {
  const keepSet = new Set(keep);
  const servers = readMcpToolCache(path);
  const gone = Object.keys(servers).filter((name) => !keepSet.has(name));
  if (!gone.length) return [];
  for (const name of gone) delete servers[name];
  writeMcpToolCache(path, servers);
  return gone;
}

// Background cache refreshes (cache-hit load + reconnect-on-call). Tracked
// so tests/shutdown can flush; failures are diagnostics, never rejections.
const pendingCacheRefreshes = new Set<Promise<void>>();
function trackCacheRefresh(work: Promise<void>): void {
  pendingCacheRefreshes.add(work);
  void work.finally(() => pendingCacheRefreshes.delete(work));
}
/** Await all in-flight saved-list refreshes (tests, graceful shutdown). */
export async function flushMcpToolCacheRefreshes(): Promise<void> {
  while (pendingCacheRefreshes.size) await Promise.allSettled([...pendingCacheRefreshes]);
}

/**
 * Connect to all configured MCP servers IN PARALLEL inside one startup
 * budget and return their tools, tagged with the server name. Dead, slow,
 * and auth-walled servers are dropped BY NAME (diagnostic + stderr) instead
 * of stalling session start; stale/pin-mismatched versions are named at
 * startup. Per-server `tools.allow/deny` is enforced HERE: denied tools
 * never materialize into the agent's tool set. With `cachePath` set, a
 * saved tool list (fingerprint-matching, fresh) is served immediately —
 * session start does not wait on the server at all — and refreshed in the
 * background; live loads (re)save the list. Reconnect-on-call + pooled
 * connections hold in the agent runtime (McpConnectionPool below).
 */
export async function loadMcpTools(
  servers: Record<string, McpServerEntry>, context: CommandContext = { cwd: process.cwd() },
  opts: McpLoadOptions = {},
): Promise<Array<McpTool & { server: string }>> {
  const budgetMs = Math.min(Math.max(opts.budgetMs ?? 5000, 1), 120_000);
  const now = opts.now ?? Date.now();
  const emit = (d: McpLoadDiagnostic) => {
    try { opts.onDiagnostic?.(d); } catch { /* diagnostics never break startup */ }
    if (d.status === "dropped" || d.status === "auth-walled" || d.status === "auth-required" || d.status === "stale-version")
      console.error(d.detail);
  };
  const cachePath = opts.cachePath ?? null;
  const cache = cachePath ? readMcpToolCache(cachePath, emit) : {};
  if (cachePath) {
    const gone = Object.keys(cache).filter((n) => !(n in servers));
    for (const name of gone) {
      delete cache[name];
      emit({ server: name, status: "dropped",
        detail: `MCP server '${name}' dropped from saved tool cache: no longer configured` });
    }
    if (gone.length) writeMcpToolCache(cachePath, cache);
  }
  const present = (name: string, cfg: McpServerEntry, tools: McpTool[]) => {
    const filter = toolFilterOf(cfg);
    return sanitizeMcpTools(tools)
      .filter((t) => toolAllowed(filter, t.name))
      .map((tool) => ({ ...tool, server: name }));
  };
  const loadLive = async (name: string, cfg: McpServerEntry): Promise<Array<McpTool & { server: string }>> => {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), budgetMs);
    const signal = context.signal ? AbortSignal.any([context.signal, deadline.signal]) : deadline.signal;
    const client = isHttpConfig(cfg)
      ? cfg.type === "sse" ? new McpSseClient(cfg, signal) : new McpHttpClient(cfg, signal)
      : new McpClient(cfg, { ...context, signal });
    try {
      const work = (async () => {
        await client.start();
        return client.listTools();
      })();
      const tools = await Promise.race([
        work,
        new Promise<never>((_, rej) => deadline.signal.addEventListener("abort",
          () => rej(new Error(`MCP server '${name}' dropped: exceeded ${budgetMs}ms startup budget (slow/dead server; session starts without it)`)), { once: true })),
      ]);
      const warning = mcpVersionWarning(name, cfg, client.serverInfo);
      if (warning) emit({ server: name, status: "stale-version", detail: warning });
      const clean = sanitizeMcpTools(tools);
      if (Array.isArray(tools) && tools.length > MCP_MAX_TOOLS_PER_SERVER)
        emit({ server: name, status: "dropped", detail: `MCP server '${name}': tool list capped at ${MCP_MAX_TOOLS_PER_SERVER} (${tools.length} offered)` });
      const shown = present(name, cfg, clean);
      clearMcpAuthRequiredState(name); // recovered: sign-in/token now works
      emit({ server: name, status: "up", detail: `MCP server '${name}' up${client.serverInfo.version ? ` v${client.serverInfo.version}` : ""}: ${shown.length} tools` });
      if (cachePath)
        saveMcpToolCacheEntry(cachePath, name, mcpConfigFingerprint(cfg, context), clean, client.serverInfo, now);
      return shown;
    } catch (error) {
      context.signal?.throwIfAborted();
      if (error instanceof McpAuthError) {
        // Named auth-required state + sign-in auto-start (fire-and-forget;
        // session start already proceeded without this server).
        noteMcpAuthRequired(name, cfg, error, {
          onDiagnostic: emit, fetchImpl: opts.authFetchImpl, now: opts.now,
          autoStart: opts.authAutoStart, context,
        });
        emit({ server: name, status: "auth-walled", detail: `MCP server '${name}' dropped: ${error.message}` });
      }
      else
        emit({ server: name, status: "dropped", detail: `MCP server '${name}' dropped: ${error instanceof Error ? error.message : String(error)}` });
      return [];
    } finally {
      clearTimeout(timer);
      await client.close().catch(() => {});
    }
  };
  const loadOne = async (name: string, cfg: McpServerEntry): Promise<Array<McpTool & { server: string }>> => {
    const entry = cachePath ? cache[name] : undefined;
    if (entry) {
      const maxAge = opts.cacheMaxAgeMs ?? MCP_TOOL_CACHE_MAX_AGE_MS;
      if (entry.fingerprint !== mcpConfigFingerprint(cfg, context)) {
        emit({ server: name, status: "cache-stale",
          detail: `MCP server '${name}': saved tool list invalidated (config changed) — live-loading` });
      } else if (now - entry.savedAt > maxAge || entry.savedAt > now + 60_000) {
        emit({ server: name, status: "cache-stale",
          detail: `MCP server '${name}': saved tool list stale (saved ${new Date(entry.savedAt).toISOString()}) — live-loading` });
      } else {
        const shown = present(name, cfg, entry.tools);
        emit({ server: name, status: "cached",
          detail: `MCP server '${name}' tools from saved list (${shown.length} tools, saved ${new Date(entry.savedAt).toISOString()}); session start not waiting on the server` });
        if (opts.refreshCached !== false) {
          // Background refresh: updates the saved list for the next
          // session; a dead/slow server is named but the cached list
          // already served stands for this session.
          trackCacheRefresh((async () => {
            const fresh = await loadLive(name, cfg).catch(() => []);
            if (!fresh.length)
              emit({ server: name, status: "dropped",
                detail: `MCP server '${name}': saved-list refresh failed — cached tools kept for this session, reconnect-on-call will retry` });
          })());
        }
        return shown;
      }
    }
    return loadLive(name, cfg);
  };
  const perServer = await Promise.all(Object.entries(servers).map(([name, cfg]) => loadOne(name, cfg)));
  return perServer.flat();
}

// ---- Pooled MCP connections (ROADMAP MCP resilience, pooled-connection
// residual) ---------------------------------------------------------------
// One shared, already-started client per configured server, reused across
// tool calls and sessions/subagents in this process, instead of the old
// fresh-client-per-call (spawn + handshake + close on every MCP verb).
// Verified transport multiplexing: stdio and SSE demux responses by
// JSON-RPC id (pending maps above), streamable HTTP is stateless per POST —
// concurrent calls on one pooled client are safe on all three.
//
// Design decisions (PROVISIONAL, director may revert):
// - Pool key = server name + sha256 fingerprint of the full config
//   (command/args/env or url/type/headers/oauth incl. the RESOLVED
//   tokenEnvVar value, hashed only) plus spawn context (cwd, sandbox,
//   read-only capability). A config change therefore never serves a client
//   built from stale config/headers/env: the old entry is retired (closed
//   once its in-flight calls settle) and the next call starts fresh.
//   Raw config/secrets never appear in keys, logs, or diagnostics — hash only.
// - Per-session isolation is unchanged: allow/deny + capability checks stay
//   in the caller (agent.ts) and run on EVERY call before the pool is
//   touched; pooling shares transport, never permissions.
// - Abort signals are per-CALL, never per-client: pooled clients are built
//   WITHOUT any run's signal (the old per-call client died with its run),
//   so one aborted run cannot poison the pool. An abort rejects that caller
//   promptly; the underlying call may still complete server-side (it is not
//   silently cancelled or re-executed) and the connection stays pooled.
// - NO silent retry: a failing tools/call is never re-executed on a fresh
//   connection — it may already have run server-side. A transport failure
//   evicts+closes the entry; the NEXT call reconnects (reconnect-on-call).
//   A JSON-RPC error RESPONSE (tools/call error) proves the connection is
//   alive and does not evict.
// - Bounded: at most MCP_POOL_MAX_ENTRIES pooled clients; adding beyond the
//   cap evicts+closes the least-recently-used IDLE entry, or refuses the new
//   server by name when every entry is busy (hostile hundreds-of-servers
//   configs cannot spawn unbounded processes).
// - No idle timer (PROVISIONAL): entries live until eviction, config change,
//   failure, or closeMcpPool() (wired into daemon graceful shutdown; tests
//   and embedders call it directly). loadMcpTools startup probing is
//   deliberately NOT pooled — its budget/drop diagnostics stay as landed.

/** Structural client shape the pool needs (all three transports satisfy it). */
export interface McpPooledClient {
  start(): Promise<void>;
  listTools?(): Promise<McpTool[]>;
  requestMethod?(method: string, params?: Record<string, unknown>): Promise<unknown>;
  callTool(name: string, args: Record<string, unknown>): Promise<string>;
  close(): Promise<void>;
  serverInfo?: McpServerInfo;
  negotiated?: McpNegotiatedInfo;
}

/** Builds an UNSTARTED client. The context passed carries no abort signal. */
export type McpClientFactory = (cfg: McpServerEntry, context: CommandContext) => McpPooledClient;

export const MCP_POOL_MAX_ENTRIES = 32;

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

/**
 * Hash-only fingerprint of an MCP server config + spawn context. Includes
 * secret-bearing fields (env, headers, oauth clientSecret, resolved
 * tokenEnvVar value) in the HASH INPUT only — the output is a sha256 hex
 * digest, safe for keys/logs; raw values are never retained or printed.
 */
export function mcpConfigFingerprint(cfg: McpServerEntry | Record<string, McpServerEntry>, context: CommandContext = { cwd: process.cwd() }): string {
  const tokenEnvVar = isHttpConfig(cfg as McpServerEntry) ? (cfg as McpHttpServerConfig).oauth?.tokenEnvVar : undefined;
  const input = stableStringify({
    cfg,
    cwd: context.cwd,
    sandbox: context.sandbox ?? null,
    readOnly: context.capabilities?.readOnly === true,
    resolvedToken: tokenEnvVar ? (process.env[tokenEnvVar] ?? null) : null,
  });
  return createHash("sha256").update(input).digest("hex");
}

function defaultMcpClientFactory(cfg: McpServerEntry, context: CommandContext): McpPooledClient {
  // Deliberately NO signal: a pooled client must outlive any single run.
  return isHttpConfig(cfg)
    ? cfg.type === "sse" ? new McpSseClient(cfg) : new McpHttpClient(cfg)
    : new McpClient(cfg, { cwd: context.cwd, sandbox: context.sandbox, capabilities: context.capabilities });
}

interface McpPoolEntry {
  key: string;
  server: string;
  client: McpPooledClient;
  ready: Promise<McpPooledClient>;
  inFlight: number;
  lastUsed: number;
  retired: boolean;
}

/** Reject `work` for THIS caller when `signal` aborts; `work` itself keeps
 *  running (never cancelled, never re-executed) so the pool is not poisoned. */
function raceAbort<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new Error("MCP call aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (v) => { signal.removeEventListener("abort", onAbort); resolve(v); },
      (e) => { signal.removeEventListener("abort", onAbort); reject(e); },
    );
  });
}

export class McpConnectionPool {
  private entries = new Map<string, McpPoolEntry>();
  private seq = 0;

  constructor(
    private factory: McpClientFactory = defaultMcpClientFactory,
    private maxEntries: number = MCP_POOL_MAX_ENTRIES,
    private authOpts: { fetchImpl?: FetchImpl; onDiagnostic?: (d: McpLoadDiagnostic) => void } = {},
  ) {}

  get size(): number { return this.entries.size; }
  /** Pooled server names (names only — never config or fingerprints). */
  names(): string[] { return [...this.entries.values()].map((e) => e.server); }

  private evict(entry: McpPoolEntry): void {
    if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    void entry.client.close().catch(() => {});
  }

  /** Retire a stale-config entry: no new calls route to it; it closes when
   *  its in-flight calls settle (immediately when idle). */
  private retire(entry: McpPoolEntry): void {
    entry.retired = true;
    if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    if (entry.inFlight === 0) void entry.client.close().catch(() => {});
  }

  private acquire(server: string, cfg: McpServerEntry, context: CommandContext): McpPoolEntry {
    const key = `${server}\0${mcpConfigFingerprint(cfg, context)}`;
    const hit = this.entries.get(key);
    if (hit) { hit.lastUsed = ++this.seq; return hit; }
    // Same server, different fingerprint = config changed: retire stale.
    for (const entry of [...this.entries.values()])
      if (entry.server === server) this.retire(entry);
    if (this.entries.size >= this.maxEntries) {
      const idle = [...this.entries.values()]
        .filter((e) => e.inFlight === 0)
        .sort((a, b) => a.lastUsed - b.lastUsed)[0];
      if (!idle)
        throw new Error(`MCP pool full (${this.maxEntries} pooled connections, all busy): server '${server}' refused by name — close idle MCP servers or raise the pool cap deliberately`);
      this.evict(idle);
    }
    const client = this.factory(cfg, context);
    const entry: McpPoolEntry = {
      key, server, client, inFlight: 0, lastUsed: ++this.seq, retired: false,
      ready: (async () => { await client.start(); return client; })(),
    };
    // A failed start evicts itself even if every waiter already aborted.
    entry.ready.catch(() => { if (this.entries.get(key) === entry) this.evict(entry); });
    this.entries.set(key, entry);
    return entry;
  }

  /**
   * Call a tool on the pooled connection for `server`, starting (once) and
   * reusing it across calls. Allow/deny + capability enforcement is the
   * caller's job and must happen before this, on every call.
   */
  async call(
    server: string, cfg: McpServerEntry, tool: string,
    args: Record<string, unknown>, context: CommandContext = { cwd: process.cwd() },
  ): Promise<string> {
    context.signal?.throwIfAborted();
    const entry = this.acquire(server, cfg, context);
    entry.inFlight++;
    const work = (async () => {
      const client = await entry.ready;
      return client.callTool(tool, args);
    })();
    // Settlement bookkeeping rides the UNDERLYING call, not the caller's
    // abort race, so an aborted caller cannot corrupt in-flight accounting
    // or skip eviction of a connection that later proves dead.
    work.then(
      () => { entry.inFlight--; clearMcpAuthRequiredState(server); if (entry.retired && entry.inFlight === 0) void entry.client.close().catch(() => {}); },
      (error) => {
        entry.inFlight--;
        if (error instanceof McpAuthError)
          noteMcpAuthRequired(server, cfg, error, {
            onDiagnostic: this.authOpts.onDiagnostic, fetchImpl: this.authOpts.fetchImpl, context,
          });
        const message = error instanceof Error ? error.message : String(error);
        if (/^MCP \S+ error:/.test(message)) {
          // Server answered with a JSON-RPC error: connection is alive.
          if (entry.retired && entry.inFlight === 0) void entry.client.close().catch(() => {});
          return;
        }
        // Transport/auth/start failure: evict+close; next call reconnects.
        // The failing call itself is NEVER retried (may have executed).
        if (this.entries.get(entry.key) === entry) this.evict(entry);
        else if (entry.retired && entry.inFlight === 0) void entry.client.close().catch(() => {});
      },
    );
    return raceAbort(work, context.signal);
  }

  /** Generic pooled JSON-RPC request (skills/list, skills/get, tasks/*).
   *  Same bookkeeping as call(): abort rejects only this caller, JSON-RPC
   *  error proves liveness, transport failure evicts, never retried. */
  async request(
    server: string, cfg: McpServerEntry, method: string,
    params: Record<string, unknown> = {}, context: CommandContext = { cwd: process.cwd() },
  ): Promise<unknown> {
    context.signal?.throwIfAborted();
    if (!/^[a-z][a-z0-9_-]*(\/[a-z][a-z0-9_-]*)+$/i.test(method))
      throw new Error(`MCP request refused by name: invalid method '${method.slice(0, 64)}'`);
    const entry = this.acquire(server, cfg, context);
    entry.inFlight++;
    const work = (async () => {
      const client = await entry.ready;
      if (!client.requestMethod)
        throw new Error(`MCP ${method} error: transport for server '${server}' does not support generic requests`);
      return client.requestMethod(method, params);
    })();
    work.then(
      () => { entry.inFlight--; clearMcpAuthRequiredState(server); if (entry.retired && entry.inFlight === 0) void entry.client.close().catch(() => {}); },
      (error) => {
        entry.inFlight--;
        if (error instanceof McpAuthError)
          noteMcpAuthRequired(server, cfg, error, { onDiagnostic: this.authOpts.onDiagnostic, fetchImpl: this.authOpts.fetchImpl, context });
        const message = error instanceof Error ? error.message : String(error);
        if (/^MCP \S+ error:/.test(message)) {
          if (entry.retired && entry.inFlight === 0) void entry.client.close().catch(() => {});
          return;
        }
        if (this.entries.get(entry.key) === entry) this.evict(entry);
        else if (entry.retired && entry.inFlight === 0) void entry.client.close().catch(() => {});
      },
    );
    return raceAbort(work, context.signal);
  }

  /** Initialize-negotiated facts for a pooled server (starts it if needed);
   *  undefined when the transport/factory reports none. */
  async negotiated(
    server: string, cfg: McpServerEntry,
    context: CommandContext = { cwd: process.cwd() },
  ): Promise<McpNegotiatedInfo | undefined> {
    const entry = this.acquire(server, cfg, context);
    entry.inFlight++;
    try {
      const client = await entry.ready;
      return client.negotiated;
    } finally {
      entry.inFlight--;
      if (entry.retired && entry.inFlight === 0) void entry.client.close().catch(() => {});
    }
  }

  /**
   * Refresh one server's saved tool list over its pooled connection
   * (reconnect-on-call: acquire starts/reconnects the client first).
   * Returns the sanitized tools, or null by name on failure — never
   * throws into a tool call, never evicts on a list failure alone
   * (the call path owns eviction).
   */
  async refreshTools(
    server: string, cfg: McpServerEntry,
    context: CommandContext = { cwd: process.cwd() },
    cachePath: string | null = mcpToolCachePath(),
    onDiagnostic?: (d: McpLoadDiagnostic) => void,
  ): Promise<McpTool[] | null> {
    try {
      const entry = this.acquire(server, cfg, context);
      entry.inFlight++;
      try {
        const client = await entry.ready;
        if (!client.listTools) return null;
        const tools = sanitizeMcpTools(await client.listTools());
        clearMcpAuthRequiredState(server);
        if (cachePath)
          saveMcpToolCacheEntry(cachePath, server, mcpConfigFingerprint(cfg, context), tools, client.serverInfo);
        onDiagnostic?.({ server, status: "up",
          detail: `MCP server '${server}' saved tool list refreshed on call: ${tools.length} tools` });
        return tools;
      } finally {
        entry.inFlight--;
        if (entry.retired && entry.inFlight === 0) void entry.client.close().catch(() => {});
      }
    } catch (error) {
      if (error instanceof McpAuthError)
        noteMcpAuthRequired(server, cfg, error, {
          onDiagnostic: onDiagnostic ?? this.authOpts.onDiagnostic,
          fetchImpl: this.authOpts.fetchImpl, context,
        });
      else
        onDiagnostic?.({ server, status: "dropped",
          detail: `MCP server '${server}': saved-list refresh on call failed (${error instanceof Error ? error.message : String(error)}) — cached tools kept` });
      return null;
    }
  }

  /** Close every pooled connection (shutdown/tests). In-flight stdio/SSE
   *  calls fail by name via client close; HTTP calls may still land. */
  async closeAll(): Promise<void> {
    const all = [...this.entries.values()];
    this.entries.clear();
    await Promise.allSettled(all.map((e) => e.client.close()));
  }
}

/** Process-wide pool used by the agent runtime. */
export const mcpPool = new McpConnectionPool();

/** Call a tool via the process-wide pooled connection. */
export function callMcpPooled(
  server: string, cfg: McpServerEntry, tool: string,
  args: Record<string, unknown>, context: CommandContext = { cwd: process.cwd() },
): Promise<string> {
  return mcpPool.call(server, cfg, tool, args, context);
}

/** Close/reset the process-wide pool (daemon shutdown, tests). */
export function closeMcpPool(): Promise<void> { return mcpPool.closeAll(); }

// Reconnect-on-call saved-list refresh, throttled per server+fingerprint
// (PROVISIONAL 60s) so a chatty run does not tools/list on every verb.
const lastCallRefresh = new Map<string, number>();
export const MCP_CALL_REFRESH_THROTTLE_MS = 60_000;

/**
 * Fire-and-forget saved-list refresh after a pooled tool call. Tracked by
 * flushMcpToolCacheRefreshes(); resolves to the refreshed tools (or null
 * when throttled/failed) so the caller can swap its in-session list.
 */
export function refreshMcpToolsOnCall(
  server: string, cfg: McpServerEntry,
  context: CommandContext = { cwd: process.cwd() },
  opts: { cachePath?: string | null; force?: boolean; now?: number;
    onDiagnostic?: (d: McpLoadDiagnostic) => void } = {},
): Promise<McpTool[] | null> {
  const now = opts.now ?? Date.now();
  const key = `${server}\0${mcpConfigFingerprint(cfg, context)}`;
  if (!opts.force && now - (lastCallRefresh.get(key) ?? -Infinity) < MCP_CALL_REFRESH_THROTTLE_MS)
    return Promise.resolve(null);
  lastCallRefresh.set(key, now);
  const work = mcpPool.refreshTools(server, cfg, context,
    opts.cachePath === undefined ? mcpToolCachePath() : opts.cachePath, opts.onDiagnostic);
  trackCacheRefresh(work.then(() => undefined));
  return work;
}

/**
 * Lazy MCP tool search: connect to servers only when a query is issued, and
 * return tool definitions whose name or description matches the query. This
 * avoids eagerly loading every tool definition into the agent context.
 */
export async function searchMcpTools(
  servers: Record<string, McpServerEntry>,
  query: string,
): Promise<Array<McpTool & { server: string }>> {
  const q = query.toLowerCase();
  const all = await loadMcpTools(servers);
  if (!q) return all;
  return all.filter(
    (t) => t.name.toLowerCase().includes(q) || (t.description ?? "").toLowerCase().includes(q),
  );
}

// ---- MCP elicitation (server-initiated requests for user input) -------------------------

/** MCP `elicitation/createMessage` request as sent by a server. */
export interface ElicitRequest {
  jsonrpc: "2.0";
  id: number;
  method: "elicitation/createMessage";
  params?: { message?: string; requestedSchema?: Record<string, unknown> };
}

/** Is a JSON-RPC message from a server an elicitation request? */
export function isElicitRequest(msg: unknown): msg is ElicitRequest {
  return !!msg && typeof msg === "object" &&
    (msg as { method?: unknown }).method === "elicitation/createMessage";
}

export interface ElicitDecision {
  /** The JSON-RPC result payload sent back to the server. */
  result: { code: number; message?: string };
  /** Human-readable reason (logged + surfaced in notes). */
  reason: string;
}

/**
 * Decide an elicitation request. RA has no interactive MCP prompt surface:
 * headless runs and the TUI share one policy — DECLINE, with a reason, so the
 * server sees an explicit `code 1 (declined)` and the run continues instead of
 * hanging on a request nobody can answer.
 * ponytail: ceiling — if the TUI grows an onAsk-style MCP prompt, branch on it
 * here (the ElicitDecision shape is already the response envelope).
 */
export function decideElicitation(
  request: ElicitRequest,
  opts: { onAsk?: (message: string) => string | null } = {},
): ElicitDecision {
  const message = request.params?.message ?? "(no message)";
  if (opts.onAsk) {
    const answer = opts.onAsk(message);
    if (answer !== null) return { result: { code: 0, message: answer }, reason: `elicitation answered via prompt: ${message}` };
  }
  return {
    result: { code: 1, message: `Declined: ${BRAND.proseName} cannot prompt for MCP elicitation in this context` },
    reason: `declined elicitation (no interactive surface): ${message}`,
  };
}

/**
 * P8 W1-M1: process-wide elicitation surface. The TUI registers its
 * question prompt here; MCP clients consult it when a server sends
 * elicitation/createMessage. Absent surface = decline by name
 * (headless law — never hang on a request nobody can answer).
 */
let elicitationSurface: ((message: string) => Promise<string | null>) | undefined;
export function setElicitationSurface(fn: ((message: string) => Promise<string | null>) | undefined): void {
  elicitationSurface = fn;
}

export async function decideElicitationAsync(
  request: ElicitRequest,
  opts: { onAskAsync?: (message: string) => Promise<string | null> } = {},
): Promise<ElicitDecision> {
  const message = request.params?.message ?? "(no message)";
  const ask = opts.onAskAsync ?? elicitationSurface;
  if (ask) {
    const answer = await ask(message);
    if (answer !== null) return { result: { code: 0, message: answer }, reason: `elicitation answered via prompt: ${message}` };
    return { result: { code: 1, message: "Declined by user at the elicitation prompt" }, reason: `elicitation declined by user: ${message}` };
  }
  return {
    result: { code: 1, message: `Declined: ${BRAND.proseName} cannot prompt for MCP elicitation in this context` },
    reason: `declined elicitation (no interactive surface): ${message}`,
  };
}
