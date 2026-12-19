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

/** Startup probe bound — health() gates TUI startup, keep it short. */
export const REMOTE_HEALTH_TIMEOUT_MS = 3_000;
/** Data-call bound (load/append/list/delete). */
export const REMOTE_TIMEOUT_MS = 10_000;
/** Injected values clamp here so the guard cannot be disabled by accident. */
export const REMOTE_TIMEOUT_CEILING_MS = 120_000;

/** Invalid injected values fall back; oversized clamp; valid pass through. */
export function resolveRemoteTimeoutMs(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback;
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

  constructor(private opts: RemoteClientOptions) {
    this.timeoutMs = resolveRemoteTimeoutMs(opts.timeoutMs, REMOTE_TIMEOUT_MS);
    this.healthTimeoutMs = resolveRemoteTimeoutMs(opts.healthTimeoutMs, REMOTE_HEALTH_TIMEOUT_MS);
  }

  /**
   * One named deadline racing fetch AND body read (a fetch impl that
   * ignores the abort signal still loses the race), streamed byte
   * cap, plain-object JSON required. Throws on any failure; every
   * caller already converts throws into its local fallback, and no
   * URL/body/cause text is ever echoed out of this client.
   */
  private async fetchJson(path: string, init: RequestInit, timeoutMs: number, maxBytes: number): Promise<Record<string, unknown>> {
    const fetchImpl = this.opts.fetchImpl ?? ((u: string, i: RequestInit) => fetch(u, i));
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { ctrl.abort(); reject(new Error(`remote daemon timed out after ${timeoutMs}ms`)); }, timeoutMs);
    });
    deadline.catch(() => {});
    const race = <T>(p: Promise<T>): Promise<T> => Promise.race([p, deadline]);
    try {
      const res = await race(fetchImpl(`${this.opts.url}${path}`, { ...init, signal: ctrl.signal }));
      if (!res.ok) {
        try { await res.body?.cancel(); } catch { /* best effort */ }
        throw new Error(`remote daemon HTTP ${res.status}`);
      }
      const chunks: Uint8Array[] = [];
      let total = 0;
      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await race(reader.read());
          if (done) break;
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
        const buf = new Uint8Array(await race(res.arrayBuffer()));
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
    const fetchImpl = this.opts.fetchImpl ?? ((u: string, i: RequestInit) => fetch(u, i));
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { ctrl.abort(); reject(new Error(`remote daemon timed out after ${timeoutMs}ms`)); }, timeoutMs);
    });
    deadline.catch(() => {});
    try {
      const res = await Promise.race([fetchImpl(`${this.opts.url}${path}`, { ...init, signal: ctrl.signal }), deadline]);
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
    try {
      const body = await this.fetchJson(`/session?cwd=${encodeURIComponent(cwd)}`, {}, this.timeoutMs, REMOTE_SESSION_MAX_BYTES);
      // Hostile shape never trusted: same normalizer as the disk path.
      const session = normalizeSession(body.session, cwd);
      if (session) return session;
    } catch {
      // fall through to local
    }
    return loadSession(cwd);
  }

  /** Append a message to the session on the daemon only (not locally). */
  async appendMessage(session: Session, role: Message["role"], content: string, opts?: { model?: string; toolCalls?: SessionToolCall[] }): Promise<void> {
    // Send to daemon only — the caller handles local append separately.
    // A timeout here does not prove the daemon missed it (the write may
    // still land); the caller's local state is consistent either way.
    try {
      await this.postBounded("/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: session.cwd, role, content, ...(opts?.model ? { model: opts.model } : {}), ...(opts?.toolCalls?.length ? { toolCalls: opts.toolCalls } : {}) }),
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
  const idx = args.indexOf("--remote");
  if (idx >= 0 && args[idx + 1]) return args[idx + 1];
  const envUrl = process.env.RA_REMOTE;
  return envUrl ?? null;
}
