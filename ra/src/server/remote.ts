// Remote daemon client — connects the TUI to a running `ra daemon` instance
// over HTTP instead of running in-process. This enables sessions to survive
// terminal disconnects and multiple clients to share state.
//
// Every request is time-bounded: health() and loadSession() are awaited on
// the TUI startup path, so a wedged daemon that accepts TCP but never
// answers would hang the TUI before it opens and the local-session
// fallbacks below would never be reached. On timeout the existing
// catch-fallbacks apply (local session/list, false, no-op).

import { loadSession, saveSession, appendMessage, normalizeSession, type Session, type Message, type SessionToolCall } from "./session.ts";

/** Injectable fetch seam — tests use fake fetch only (mocked lane). */
export type RemoteFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Body caps PROVISIONAL (W1-m): health/delete replies are tiny,
 *  session lists are metadata, a session transcript can be large. */
export const REMOTE_SMALL_MAX_BYTES = 64 * 1024;
export const REMOTE_LIST_MAX_BYTES = 4 * 1024 * 1024;
export const REMOTE_SESSION_MAX_BYTES = 32 * 1024 * 1024;
/** Session-list entry cap PROVISIONAL; hostile extras are dropped. */
export const REMOTE_LIST_MAX_ENTRIES = 4096;
/** Entry caps PROVISIONAL (W1-m): daemon URL / cwd / session id. */
export const REMOTE_URL_MAX_CHARS = 4096;
export const REMOTE_CWD_MAX_CHARS = 4096;
export const REMOTE_ID_MAX_CHARS = 4096;
/** Append payload cap PROVISIONAL: matches the daemon's 1 MiB
 *  request-body cap, so anything larger was rejected server-side. */
export const REMOTE_APPEND_MAX_BYTES = 1_048_576;
/** Streamed-chunk iteration cap PROVISIONAL: a reader yielding
 *  empty/junk chunks forever starves the deadline timer via the
 *  microtask queue, so iterations themselves are bounded. */
export const REMOTE_MAX_CHUNKS = 1_000_000;

function safeGet(obj: unknown, key: string): unknown {
  try {
    if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return undefined;
    return (obj as Record<string, unknown>)[key];
  } catch { return undefined; }
}
function validUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const url = value.trim().replace(/\/+$/, "");
  if (!url || url.length > REMOTE_URL_MAX_CHARS || /\s/.test(url)) return null;
  return url;
}
function validCwd(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= REMOTE_CWD_MAX_CHARS ? value : null;
}

/** Startup probe bound — health() gates TUI startup, keep it short. */
export const REMOTE_HEALTH_TIMEOUT_MS = 3_000;
/** Data-call bound (load/append/list/delete). */
export const REMOTE_TIMEOUT_MS = 10_000;
/** Injected values clamp here so the guard cannot be disabled by accident. */
export const REMOTE_TIMEOUT_CEILING_MS = 120_000;

/** Invalid injected values fall back; oversized clamp; valid pass through. */
export function resolveRemoteTimeoutMs(value: number | undefined, fallback: number): number {
  const safeFallback = typeof fallback === "number" && Number.isFinite(fallback) && fallback > 0
    ? Math.min(Math.floor(fallback), REMOTE_TIMEOUT_CEILING_MS)
    : REMOTE_TIMEOUT_MS;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return safeFallback;
  return Math.min(Math.floor(value), REMOTE_TIMEOUT_CEILING_MS);
}

export interface RemoteClientOptions {
  /** Daemon URL, e.g. `http://127.0.0.1:8080` (internal) or
   *  `https://host:7788` (external, when 7788 → 8080 is reverse-proxied). */
  url: string;
  /** Data-call timeout override (tests / slow links); clamped, see above. */
  timeoutMs?: number;
  /** Health-probe timeout override; clamped, see above. */
  healthTimeoutMs?: number;
  /** Fetch seam override (tests); defaults to global fetch. */
  fetchImpl?: RemoteFetch;
}

export class RemoteClient {
  private readonly timeoutMs: number;
  private readonly healthTimeoutMs: number;
  /** Snapshotted once (W1-m): hostile/mutating getters on the
   *  options object are never re-read per request. Null url /
   *  invalid fetch seam = fail closed to local fallbacks. */
  private readonly url: string | null;
  private readonly fetchImpl: RemoteFetch | null;

  constructor(opts: RemoteClientOptions) {
    this.url = validUrl(safeGet(opts, "url"));
    const fetchImpl = safeGet(opts, "fetchImpl");
    this.fetchImpl = fetchImpl === undefined
      ? ((u: string, i: RequestInit) => fetch(u, i))
      : typeof fetchImpl === "function" ? fetchImpl as RemoteFetch : null;
    this.timeoutMs = resolveRemoteTimeoutMs(safeGet(opts, "timeoutMs") as number | undefined, REMOTE_TIMEOUT_MS);
    this.healthTimeoutMs = resolveRemoteTimeoutMs(safeGet(opts, "healthTimeoutMs") as number | undefined, REMOTE_HEALTH_TIMEOUT_MS);
  }

  private endpoint(path: string): { url: string; fetchImpl: RemoteFetch } {
    if (!this.url || !this.fetchImpl) throw new Error("remote daemon not configured");
    return { url: `${this.url}${path}`, fetchImpl: this.fetchImpl };
  }

  /**
   * One named deadline racing fetch AND body read (a fetch impl that
   * ignores the abort signal still loses the race), streamed byte
   * cap, plain-object JSON required. Throws on any failure; every
   * caller already converts throws into its local fallback, and no
   * URL/body/cause text is ever echoed out of this client.
   */
  private async fetchJson(path: string, init: RequestInit, timeoutMs: number, maxBytes: number): Promise<Record<string, unknown>> {
    const { url, fetchImpl } = this.endpoint(path);
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { ctrl.abort(); reject(new Error(`remote daemon timed out after ${timeoutMs}ms`)); }, timeoutMs);
    });
    deadline.catch(() => {});
    const race = <T>(p: Promise<T>): Promise<T> => Promise.race([p, deadline]);
    try {
      const res = await race(fetchImpl(url, { ...init, signal: ctrl.signal }));
      if (!res || typeof res !== "object" || typeof res.ok !== "boolean") throw new Error("remote daemon malformed response");
      if (!res.ok) {
        try { await res.body?.cancel(); } catch { /* best effort */ }
        throw new Error(`remote daemon HTTP ${res.status}`);
      }
      const chunks: Uint8Array[] = [];
      let total = 0;
      if (res.body) {
        const reader = res.body.getReader();
        let iterations = 0;
        for (;;) {
          if (++iterations > REMOTE_MAX_CHUNKS) {
            try { await reader.cancel(); } catch { /* best effort */ }
            throw new Error("remote daemon malformed response (too many chunks)");
          }
          const chunk = await race(reader.read());
          if (!chunk || typeof chunk !== "object") throw new Error("remote daemon malformed response (chunk)");
          const { done, value } = chunk;
          if (done) break;
          if (value !== undefined && !(value instanceof Uint8Array)) throw new Error("remote daemon malformed response (chunk type)");
          if (value) {
            total += value.byteLength;
            if (total > maxBytes) {
              try { await reader.cancel(); } catch { /* best effort */ }
              throw new Error(`remote daemon response too large (>${maxBytes} bytes)`);
            }
            chunks.push(value);
          }
        }
      } else {
        const raw = await race(res.arrayBuffer());
        if (!(raw instanceof ArrayBuffer) && !ArrayBuffer.isView(raw)) throw new Error("remote daemon malformed response (body type)");
        const buf = raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
        total = buf.byteLength;
        if (total > maxBytes) throw new Error(`remote daemon response too large (>${maxBytes} bytes)`);
        chunks.push(buf);
      }
      if (total === 0) throw new Error("remote daemon malformed JSON response (empty body)");
      let parsed: unknown;
      try {
        parsed = JSON.parse(new TextDecoder().decode(Buffer.concat(chunks.map((c) => Buffer.from(c)))));
      } catch {
        throw new Error("remote daemon malformed JSON response");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("remote daemon malformed JSON response (not an object)");
      }
      return parsed as Record<string, unknown>;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Fire-and-forget POST under the same deadline; body cancelled unread. */
  private async postBounded(path: string, init: RequestInit, timeoutMs: number): Promise<void> {
    const { url, fetchImpl } = this.endpoint(path);
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { ctrl.abort(); reject(new Error(`remote daemon timed out after ${timeoutMs}ms`)); }, timeoutMs);
    });
    deadline.catch(() => {});
    try {
      const res = await Promise.race([fetchImpl(url, { ...init, signal: ctrl.signal }), deadline]);
      try { await res.body?.cancel(); } catch { /* best effort */ }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Check if the daemon is reachable. */
  async health(): Promise<boolean> {
    try {
      const body = await this.fetchJson("/health", {}, this.healthTimeoutMs, REMOTE_SMALL_MAX_BYTES);
      return body.ok === true;
    } catch {
      return false;
    }
  }

  /** Load a session from the daemon (or fall back to local disk). */
  async loadSession(cwd: string): Promise<Session> {
    const safeCwd = validCwd(cwd) ?? process.cwd();
    try {
      const body = await this.fetchJson(`/session?cwd=${encodeURIComponent(safeCwd)}`, {}, this.timeoutMs, REMOTE_SESSION_MAX_BYTES);
      // Hostile shape never trusted: same normalizer as the disk path.
      const session = normalizeSession(body.session, safeCwd);
      if (session) return session;
    } catch {
      // fall through to local
    }
    return loadSession(safeCwd);
  }

  /** Append a message to the session on the daemon only (not locally). */
  async appendMessage(session: Session, role: Message["role"], content: string, opts?: { model?: string; toolCalls?: SessionToolCall[] }): Promise<void> {
    // Send to daemon only — the caller handles local append separately.
    // A timeout here does not prove the daemon missed it (the write may
    // still land); the caller's local state is consistent either way.
    try {
      const cwd = validCwd(safeGet(session, "cwd"));
      if (!cwd || (role !== "user" && role !== "assistant" && role !== "system") || typeof content !== "string") return;
      const model = safeGet(opts, "model");
      const toolCalls = safeGet(opts, "toolCalls");
      const body = JSON.stringify({
        cwd, role, content,
        ...(typeof model === "string" && model && model.length <= 256 ? { model } : {}),
        ...(Array.isArray(toolCalls) && toolCalls.length > 0 && toolCalls.length <= 1024 ? { toolCalls } : {}),
      });
      if (new TextEncoder().encode(body).byteLength > REMOTE_APPEND_MAX_BYTES) return;
      await this.postBounded("/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      }, this.timeoutMs);
    } catch {
      // daemon unreachable — caller's local state is still consistent
    }
  }

  /** List session summaries from the daemon (metadata only — transcripts
   *  stay behind loadSession; the list endpoint embeds no message bodies). */
  async listSessions(): Promise<Array<{ id: string; cwd: string; created: number; messages: number; model: string | null; status: string }>> {
    try {
      const body = await this.fetchJson("/sessions", {}, this.timeoutMs, REMOTE_LIST_MAX_BYTES);
      if (Array.isArray(body.sessions)) {
        const out: Array<{ id: string; cwd: string; created: number; messages: number; model: string | null; status: string }> = [];
        for (const e of body.sessions) {
          if (out.length >= REMOTE_LIST_MAX_ENTRIES) break;
          if (!e || typeof e !== "object" || Array.isArray(e)) continue;
          const r = e as Record<string, unknown>;
          if (typeof r.id !== "string" || !r.id || r.id.length > 4096) continue;
          if (typeof r.cwd !== "string" || r.cwd.length > 4096) continue;
          out.push({
            id: r.id,
            cwd: r.cwd,
            created: typeof r.created === "number" && Number.isFinite(r.created) ? r.created : 0,
            messages: typeof r.messages === "number" && Number.isFinite(r.messages) && r.messages >= 0 ? Math.floor(r.messages) : 0,
            model: typeof r.model === "string" && r.model.length <= 256 ? r.model : null,
            status: typeof r.status === "string" && r.status.length <= 64 ? r.status : "saved",
          });
        }
        return out;
      }
    } catch {
      // fall through
    }
    // Fallback: import and use local session summaries
    const { listSessionSummaries } = await import("./session.ts");
    return listSessionSummaries().map((s) => ({ id: s.id, cwd: s.cwd, created: s.created ?? 0, messages: s.messageCount, model: s.modelOverride, status: "saved" }));
  }

  /** Delete a session on the daemon. */
  async deleteSession(id: string): Promise<boolean> {
    if (typeof id !== "string" || !id || id.length > REMOTE_ID_MAX_CHARS) return false;
    try {
      const body = await this.fetchJson(`/session?id=${encodeURIComponent(id)}`, { method: "DELETE" }, this.timeoutMs, REMOTE_SMALL_MAX_BYTES);
      return body.ok === true;
    } catch {
      return false;
    }
  }
}

/** Parse a --remote URL from CLI args. */
export function parseRemoteUrl(args: string[]): string | null {
  if (Array.isArray(args)) {
    const limit = Math.min(args.length, 4096);
    for (let i = 0; i < limit; i++) {
      let arg: unknown;
      try { arg = args[i]; } catch { continue; }
      if (arg !== "--remote") continue;
      let next: unknown;
      try { next = args[i + 1]; } catch { next = undefined; }
      const url = validUrl(next);
      if (url && !url.startsWith("--")) return url;
      break;
    }
  }
  return validUrl(process.env.RA_REMOTE);
}
