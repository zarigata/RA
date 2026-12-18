// Minimal MCP (Model Context Protocol) stdio client.
// Spawns a server process, performs the JSON-RPC handshake, lists and calls tools.

import { createHash } from "node:crypto";
import { spawnCommand, type ManagedCommand, type CommandContext } from "./sandbox.ts";
import { BRAND } from "./brand.ts";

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
    // IPv6: loopback, unspecified, ULA fc00::/7, link-local fe80::/10,
    // IPv4-mapped/compatible forms defer to the embedded IPv4.
    const mapped = host.match(/::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) { const m = parseIpv4(mapped[1]!); return m && isPrivateIpv4(m) ? "private" : "public"; }
    // URL parsers normalise ::ffff:127.0.0.1 to ::ffff:7f00:1.
    const mappedHex = host.match(/::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1]!, 16), lo = parseInt(mappedHex[2]!, 16);
      return isPrivateIpv4([hi >> 8, hi & 255, lo >> 8, lo & 255]) ? "private" : "public";
    }
    if (host === "::1" || host === "::") return "private";
    const first = parseInt(host.split(":")[0] || "0", 16);
    if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80) return "private";
    return "public";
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
    assertMcpHopAllowed(current, next);
    if (res.status !== 307 && res.status !== 308)
      throw new Error(`MCP HTTP: refused ${res.status} redirect to '${new URL(next).host}' (only 307/308 preserve the JSON-RPC POST)`);
    current = next;
  }
  throw new Error("MCP HTTP: too many redirects (>5)");
}

/** Auth-walled MCP endpoint (401/403): named so startup can start sign-in
 *  guidance instead of a generic failure. */
export class McpAuthError extends Error {
  constructor(public status: number, url: string) {
    super(`MCP auth-walled (HTTP ${status}) at ${url.slice(0, 120)}: sign-in required — configure oauth/tokenEnvVar or run the server's sign-in flow`);
    this.name = "McpAuthError";
  }
}

export interface McpServerInfo { name?: string; version?: string }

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

export class McpClient {
  serverInfo: McpServerInfo = {};
  private managed: ManagedCommand | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: (r: JsonRpcResponse) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private buffer = "";

  constructor(private config: McpServerConfig, private context: CommandContext = { cwd: process.cwd() }) {}

  async start(): Promise<void> {
    this.managed = spawnCommand(this.context, [this.config.command, ...(this.config.args ?? [])], { tool: "mcp", env: this.config.env });
    this.managed.process.stderr.resume();
    this.managed.process.stdout.on("data", chunk => {
      this.buffer += chunk.toString();
      if (this.buffer.length > 1_000_000) { this.failAll(new Error("MCP response exceeded buffer limit")); this.managed?.stop(); return; }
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
    const init = await this.request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "ra", version: "1.0.0" } });
    this.serverInfo = serverInfoOf(init.result);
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
  ): Promise<{ access_token: string; token_type?: string; expires_in?: number }> {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: this.oauth.clientId,
    });
    if (this.oauth.clientSecret) body.set("client_secret", this.oauth.clientSecret);
    if (this.oauth.redirectUri) body.set("redirect_uri", this.oauth.redirectUri);

    const res = await fetchMcpGuarded(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!res.ok) throw new Error(`OAuth token exchange failed: ${res.status}`);
    const tokens = await res.json();
    this.cachedToken = tokens.access_token;
    return tokens;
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
  private nextId = 1;
  private oauthManager: McpOAuthManager | null = null;

  constructor(private config: McpHttpServerConfig, private signal?: AbortSignal) {
    if (config.oauth) {
      this.oauthManager = new McpOAuthManager(config.oauth);
    }
  }

  async start(): Promise<void> {
    // Handshake: initialize.
    const init = await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "ra", version: "1.0.0" },
    });
    this.serverInfo = serverInfoOf(init.result);
    await this.notify("notifications/initialized", {});
  }

  private async send(msg: unknown): Promise<JsonRpcResponse | null> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(this.config.headers ?? {}),
    };
    // Attach OAuth bearer token if available
    if (this.oauthManager) {
      const token = this.oauthManager.resolveToken();
      if (token) headers["Authorization"] = `Bearer ${token}`;
    }
    const res = await fetchMcpGuarded(this.config.url, {
      method: "POST",
      headers,
      body: JSON.stringify(msg),
      signal: this.signal ? AbortSignal.any([this.signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
    });
    if (res.status === 401 || res.status === 403) throw new McpAuthError(res.status, this.config.url);
    if (!res.ok) throw new Error(`MCP HTTP error: ${res.status} ${res.statusText}`);
    if (res.status === 202 || res.status === 204) return null;
    const contentType = res.headers.get("content-type") ?? "";
    if (contentType.includes("text/event-stream")) {
      // SSE: read the stream until we get our response
      const reader = res.body?.getReader();
      if (!reader) throw new Error("MCP HTTP: SSE stream without body");
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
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
              if (parsed.id === (msg as { id?: number }).id) return parsed;
            } catch { /* ignore */ }
          }
        }
      }
      return null;
    }
    // Single JSON response
    return await res.json() as JsonRpcResponse;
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
    if (res.error) throw new Error(`MCP tools/list error: ${res.error.message}`);
    const tools = (res.result as { tools?: McpTool[] })?.tools ?? [];
    return tools;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const res = await this.request("tools/call", { name, arguments: args });
    if (res.error) throw new Error(`MCP tools/call error: ${res.error.message}`);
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
  private nextId = 1;
  private endpoint = "";
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private pending = new Map<number, { resolve: (r: JsonRpcResponse) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private decoder = new TextDecoder();

  constructor(
    private config: McpHttpServerConfig,
    private signal?: AbortSignal,
    private timeoutMs = 10000,
  ) {}

  /** Open the GET stream, learn the POST endpoint from the `endpoint` event. */
  private async openStream(): Promise<void> {
    const headers: Record<string, string> = {
      Accept: "text/event-stream",
      ...(this.config.headers ?? {}),
    };
    const res = await fetchMcpGuarded(this.config.url, {
      method: "GET",
      headers,
      signal: this.signal ? AbortSignal.any([this.signal]) : undefined,
    });
    if (res.status === 401 || res.status === 403) throw new McpAuthError(res.status, this.config.url);
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("text/event-stream")) {
      // Fail-closed with a self-describing error: a server that answers JSON
      // on GET is a streamable-HTTP server, not legacy SSE.
      throw new Error(`MCP SSE: ${this.config.url} did not open an event stream (HTTP ${res.status} ${res.headers.get("content-type") ?? "no content-type"}) — not a legacy SSE endpoint`);
    }
    this.reader = res.body!.getReader();
    let buffer = "";
    // The legacy handshake: the first event must be `endpoint` (some servers
    // prefix data with a newline). No endpoint within timeout → fail closed.
    const endpoint = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("MCP SSE: no `endpoint` event received during handshake")), this.timeoutMs);
      (async () => {
        try {
          while (true) {
            const { done, value } = await this.reader!.read();
            if (done) { reject(new Error("MCP SSE: stream closed before `endpoint` event")); return; }
            buffer += this.decoder.decode(value, { stream: true });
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
    });
    if (res.status === 401 || res.status === 403) throw new McpAuthError(res.status, this.endpoint);
    // Legacy SSE accepts 202/204 for notifications; JSON bodies can also ride
    // the POST response directly (belt-and-braces for hybrid servers).
    if (res.status === 202 || res.status === 204) return;
    if ((res.headers.get("content-type") ?? "").includes("application/json") && res.body) {
      try {
        const parsed = (await res.json()) as JsonRpcResponse;
        const item = typeof parsed.id === "number" ? this.pending.get(parsed.id) : undefined;
        if (item) { this.pending.delete(parsed.id); clearTimeout(item.timer); item.resolve(parsed); }
      } catch { /* not JSON-RPC — ignore */ }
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
    const init = await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "ra", version: "1.0.0" },
    });
    this.serverInfo = serverInfoOf(init.result);
    await this.post({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });
  }

  async listTools(): Promise<McpTool[]> {
    const res = await this.request("tools/list", {});
    if (res.error) throw new Error(`MCP tools/list error: ${res.error.message}`);
    return (res.result as { tools?: McpTool[] })?.tools ?? [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const res = await this.request("tools/call", { name, arguments: args });
    if (res.error) throw new Error(`MCP tools/call error: ${res.error.message}`);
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
  status: "up" | "dropped" | "auth-walled" | "stale-version";
  detail: string;
}

export interface McpLoadOptions {
  /** Total startup budget across ALL servers (parallel); default 5000ms
   *  PROVISIONAL. A server that misses it is dropped by name, never waited on. */
  budgetMs?: number;
  onDiagnostic?: (d: McpLoadDiagnostic) => void;
}

/** Hostile/huge tool lists are capped; excess is dropped by name. */
export const MCP_MAX_TOOLS_PER_SERVER = 512;

/**
 * Connect to all configured MCP servers IN PARALLEL inside one startup
 * budget and return their tools, tagged with the server name. Dead, slow,
 * and auth-walled servers are dropped BY NAME (diagnostic + stderr) instead
 * of stalling session start; stale/pin-mismatched versions are named at
 * startup. Per-server `tools.allow/deny` is enforced HERE: denied tools
 * never materialize into the agent's tool set. Reconnect-on-call + pooled
 * connections hold in the agent runtime (McpConnectionPool below); saved
 * tool lists remain a ROADMAP residual.
 */
export async function loadMcpTools(
  servers: Record<string, McpServerEntry>, context: CommandContext = { cwd: process.cwd() },
  opts: McpLoadOptions = {},
): Promise<Array<McpTool & { server: string }>> {
  const budgetMs = Math.min(Math.max(opts.budgetMs ?? 5000, 1), 120_000);
  const emit = (d: McpLoadDiagnostic) => {
    try { opts.onDiagnostic?.(d); } catch { /* diagnostics never break startup */ }
    if (d.status !== "up") console.error(d.detail);
  };
  const loadOne = async (name: string, cfg: McpServerEntry): Promise<Array<McpTool & { server: string }>> => {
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
      const filter = toolFilterOf(cfg);
      const allowed = tools.filter((t) => t && typeof t.name === "string" && toolAllowed(filter, t.name));
      if (allowed.length > MCP_MAX_TOOLS_PER_SERVER)
        emit({ server: name, status: "dropped", detail: `MCP server '${name}': tool list capped at ${MCP_MAX_TOOLS_PER_SERVER} (${allowed.length} offered)` });
      emit({ server: name, status: "up", detail: `MCP server '${name}' up${client.serverInfo.version ? ` v${client.serverInfo.version}` : ""}: ${Math.min(allowed.length, MCP_MAX_TOOLS_PER_SERVER)} tools` });
      return allowed.slice(0, MCP_MAX_TOOLS_PER_SERVER).map((tool) => ({ ...tool, server: name }));
    } catch (error) {
      context.signal?.throwIfAborted();
      if (error instanceof McpAuthError)
        emit({ server: name, status: "auth-walled", detail: `MCP server '${name}' dropped: ${error.message}` });
      else
        emit({ server: name, status: "dropped", detail: `MCP server '${name}' dropped: ${error instanceof Error ? error.message : String(error)}` });
      return [];
    } finally {
      clearTimeout(timer);
      await client.close().catch(() => {});
    }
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
  callTool(name: string, args: Record<string, unknown>): Promise<string>;
  close(): Promise<void>;
  serverInfo?: McpServerInfo;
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
      () => { entry.inFlight--; if (entry.retired && entry.inFlight === 0) void entry.client.close().catch(() => {}); },
      (error) => {
        entry.inFlight--;
        const message = error instanceof Error ? error.message : String(error);
        if (/^MCP tools\/call error:/.test(message)) {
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
