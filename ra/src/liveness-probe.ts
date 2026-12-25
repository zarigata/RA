// src/liveness-probe.ts — bounded liveness probe (W1-m residual).
//
// The legion provider gate and the `ra web` daemon health check used
// to `await fetch(url, { signal: AbortSignal.timeout(...) })` and drop
// the response: the body was never read or cancelled, so a host that
// answers headers then streams (or stalls) forever held the socket
// and its buffers past the probe, and a fetch impl ignoring the abort
// signal could hang the caller indefinitely. This helper owns the
// exchange: one deadline racing the fetch itself, the body cancelled
// immediately (never awaited — a hostile cancel must not block the
// probe), redirects not followed (any HTTP answer proves something is
// listening; following one could probe a different host than asked).
// Never throws; error text is never echoed (URLs may carry secrets).

/** Injectable fetch seam — tests use fake fetch only (mocked lane). */
export type LivenessFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Injected timeouts clamp here so the guard cannot be disabled. */
export const LIVENESS_TIMEOUT_CEILING_MS = 60_000;

export function resolveLivenessTimeoutMs(value: number | undefined, fallback: number): number {
  // Junk fallback (NaN/negative/huge) must not defeat the clamp either:
  // it sanitises to the same band, defaulting to 1500ms.
  const safeFallback = typeof fallback === "number" && Number.isFinite(fallback) && fallback > 0
    ? Math.min(Math.floor(fallback), LIVENESS_TIMEOUT_CEILING_MS)
    : 1_500;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return safeFallback;
  return Math.min(Math.floor(value), LIVENESS_TIMEOUT_CEILING_MS);
}

export interface LivenessResult {
  /** True when any HTTP response arrived before the deadline. */
  up: boolean;
  /** HTTP status when up, else null. */
  status: number | null;
  /** True when up with a 2xx status. */
  ok: boolean;
}

const DOWN: LivenessResult = { up: false, status: null, ok: false };

export async function probeLiveness(
  url: string,
  opts: { timeoutMs: number; fetchImpl?: LivenessFetch },
): Promise<LivenessResult> {
  // Never throws includes junk opts: null/non-object degrades to defaults.
  const safeOpts = opts && typeof opts === "object" ? opts : ({} as typeof opts);
  const timeoutMs = resolveLivenessTimeoutMs(safeOpts.timeoutMs, 1_500);
  const fetchImpl = typeof safeOpts.fetchImpl === "function"
    ? safeOpts.fetchImpl
    : ((u: string, init: RequestInit) => fetch(u, init));
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      try { ctrl.abort(); } catch { /* best effort */ }
      reject(new Error("liveness probe timed out"));
    }, timeoutMs);
  });
  deadline.catch(() => {});
  try {
    const res = await Promise.race([
      fetchImpl(url, { signal: ctrl.signal, redirect: "manual" }),
      deadline,
    ]);
    // Cancel unread, unawaited: frees the socket without letting a
    // wedged/hostile body (or cancel) hold the probe.
    try {
      const p = res.body?.cancel();
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch { /* best effort */ }
    const status = typeof res.status === "number" && Number.isFinite(res.status) ? res.status : null;
    if (status === null) return DOWN;
    return { up: true, status, ok: status >= 200 && status < 300 };
  } catch {
    return DOWN;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
