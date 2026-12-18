// Remote daemon client — connects the TUI to a running `ra daemon` instance
// over HTTP instead of running in-process. This enables sessions to survive
// terminal disconnects and multiple clients to share state.
//
// Every request is time-bounded: health() and loadSession() are awaited on
// the TUI startup path, so a wedged daemon that accepts TCP but never
// answers would hang the TUI before it opens and the local-session
// fallbacks below would never be reached. On timeout the existing
// catch-fallbacks apply (local session/list, false, no-op).

import { loadSession, saveSession, appendMessage, type Session, type Message, type SessionToolCall } from "./session.ts";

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
}

export class RemoteClient {
  private readonly timeoutMs: number;
  private readonly healthTimeoutMs: number;

  constructor(private opts: RemoteClientOptions) {
    this.timeoutMs = resolveRemoteTimeoutMs(opts.timeoutMs, REMOTE_TIMEOUT_MS);
    this.healthTimeoutMs = resolveRemoteTimeoutMs(opts.healthTimeoutMs, REMOTE_HEALTH_TIMEOUT_MS);
  }

  /** fetch with the abort signal covering headers AND body read. */
  private fetchBounded(path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    return fetch(`${this.opts.url}${path}`, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  }

  /** Check if the daemon is reachable. */
  async health(): Promise<boolean> {
    try {
      const res = await this.fetchBounded("/health", {}, this.healthTimeoutMs);
      const body = await res.json();
      return body.ok === true;
    } catch {
      return false;
    }
  }

  /** Load a session from the daemon (or fall back to local disk). */
  async loadSession(cwd: string): Promise<Session> {
    try {
      const res = await this.fetchBounded(`/session?cwd=${encodeURIComponent(cwd)}`, {}, this.timeoutMs);
      if (res.ok) {
        const body = await res.json();
        if (body.session) return body.session as Session;
      }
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
      await this.fetchBounded("/session", {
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
      const res = await this.fetchBounded("/sessions", {}, this.timeoutMs);
      if (res.ok) {
        const body = await res.json();
        if (Array.isArray(body.sessions)) return body.sessions;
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
      const res = await this.fetchBounded(`/session?id=${encodeURIComponent(id)}`, { method: "DELETE" }, this.timeoutMs);
      const body = await res.json();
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
