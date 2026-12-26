// src/tree-event.ts — shared Board tree-event poster (W1-m residual:
// tree-event offline honesty).
//
// Eight call sites (bench x2, pilot, legion, pack proof, workflow in
// cli.ts; hook annotations in hooks/runtime.ts; compaction nodes in
// agent.ts) each hand-rolled the same best-effort POST to the local
// daemon's /api/tree/event with NO timeout. The cli.ts emitters are
// awaited inline, so a wedged daemon (accepts the connection, never
// answers) stalled the bench/legion/workflow run itself — the exact
// opposite of "observability only". This module is the one poster:
// a named deadline racing the fetch (even if the fetch impl ignores
// the abort signal), response body cancelled unread, hostile inputs
// dropped silently, and a hard never-throws / never-rejects contract.
// No daemon listening is not an error; the run record still carries
// the event. Zero imports: cli.ts loads this statically inside its
// startup-speed budget.

/** Injectable fetch seam — tests use fake fetch only (mocked lane). */
export type TreeEventFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Poster deadline PROVISIONAL: loopback observability must never
 * pace a run; 1.5s matches the legion daemon probe. Injected values
 * clamp to the ceiling so the guard cannot be disabled.
 */
export const TREE_EVENT_TIMEOUT_MS = 1_500;
export const TREE_EVENT_TIMEOUT_CEILING_MS = 60_000;
/**
 * Serialized-event cap: matches the daemon's /api/tree/event route
 * body cap (65_536 in server/daemon.ts) — larger events are dropped
 * locally instead of earning a guaranteed-reject round trip.
 */
export const TREE_EVENT_MAX_BYTES = 65_536;

export interface TreeEventPosterOptions {
  timeoutMs?: number;
  fetchImpl?: TreeEventFetch;
}

function resolveTimeoutMs(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return TREE_EVENT_TIMEOUT_MS;
  return Math.min(Math.floor(value), TREE_EVENT_TIMEOUT_CEILING_MS);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * POST one tree event to the daemon on `port`. Resolves true only
 * when the daemon answered 2xx; every other outcome (no daemon,
 * wedged daemon, hostile port/event, oversize, unserializable)
 * resolves false. Never throws, never rejects, never echoes input.
 */
export async function postTreeEvent(
  port: number,
  event: unknown,
  opts: TreeEventPosterOptions = {},
): Promise<boolean> {
  try {
    if (!Number.isInteger(port) || port < 1 || port > 65_535) return false;
    if (!isPlainObject(event)) return false;
    let body: string;
    try {
      body = JSON.stringify(event);
    } catch {
      return false; // circular / BigInt: observability drops, run continues
    }
    if (Buffer.byteLength(body, "utf8") > TREE_EVENT_MAX_BYTES) return false;

    const timeoutMs = resolveTimeoutMs(opts.timeoutMs);
    const fetchImpl = opts.fetchImpl ?? ((u: string, init: RequestInit) => fetch(u, init));
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        ctrl.abort();
        resolve(null);
      }, timeoutMs);
    });
    try {
      const res = await Promise.race([
        fetchImpl(`http://127.0.0.1:${port}/api/tree/event`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
          signal: ctrl.signal,
        }),
        deadline,
      ]);
      if (res === null) return false;
      // Body is never read: cancel so a streaming daemon cannot hold
      // the socket (or buffer) open past the post.
      try { await res.body?.cancel(); } catch { /* already closed */ }
      return res.ok;
    } catch {
      return false; // no daemon / refused / aborted: not an error
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

/**
 * Emitter shape the cli.ts call sites already use:
 * `(event) => Promise<void>`, awaited inline — now deadline-bounded.
 */
export function treeEventEmitter(
  port: number,
  opts: TreeEventPosterOptions = {},
): (event: Record<string, unknown>) => Promise<void> {
  return async (event) => {
    await postTreeEvent(port, event, opts);
  };
}
