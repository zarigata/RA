// src/probe-fetch.ts — bounded JSON probe fetch (W1-m offline honesty).
//
// Endpoint probes (ping.ts, lan.ts) used to clear their timeout timer
// as soon as response HEADERS arrived, then await an unbounded
// res.json(): a host that answers headers and then stalls (or streams
// forever) hung doctor/setup/TUI ping paths past every deadline, and
// a hostile/huge body was buffered whole. This helper owns the whole
// exchange: one deadline racing fetch AND body read (even if the
// fetch impl ignores the abort signal), a streamed byte cap, and
// honest bounded errors. Callers validate the JSON shape themselves.

import { scrubEndpointText } from "./endpoint-errors.ts";

/** Injectable fetch seam — tests use fake fetch only (mocked lane). */
export type ProbeFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Probe body cap PROVISIONAL: model lists are small; 1MiB is generous. */
export const PROBE_MAX_BYTES = 1024 * 1024;
/** Injected timeouts clamp here so the guard cannot be disabled. */
export const PROBE_TIMEOUT_CEILING_MS = 60_000;

export function resolveProbeTimeoutMs(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(Math.floor(value), PROBE_TIMEOUT_CEILING_MS);
}

/** Display-safe endpoint: credentials + query/fragment never echoed. */
export function redactProbeUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    return u.href.replace(/\/$/, "");
  } catch {
    return scrubEndpointText(raw, 120);
  }
}

export class ProbeError extends Error {
  constructor(
    message: string,
    readonly kind: "timeout" | "http" | "too-large" | "malformed" | "network",
    readonly status?: number,
  ) {
    super(message);
    this.name = "ProbeError";
  }
}

/**
 * GET `url`, return parsed JSON. Throws ProbeError with a bounded,
 * scrubbed, next-step-free message (callers add context):
 * `timed out after Nms`, `HTTP <status>`, `response too large …`,
 * `malformed JSON response`, or the scrubbed network cause (transport
 * text like ECONNREFUSED is preserved for doctor classification).
 */
export async function probeJson(
  url: string,
  opts: { timeoutMs: number; fetchImpl?: ProbeFetch; headers?: Record<string, string>; maxBytes?: number },
): Promise<unknown> {
  const timeoutMs = resolveProbeTimeoutMs(opts.timeoutMs, 3_000);
  const maxBytes = opts.maxBytes ?? PROBE_MAX_BYTES;
  const fetchImpl = opts.fetchImpl ?? ((u: string, init: RequestInit) => fetch(u, init));
  const ctrl = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
      reject(new ProbeError(`timed out after ${timeoutMs}ms`, "timeout"));
    }, timeoutMs);
  });
  deadline.catch(() => {});
  const race = <T>(p: Promise<T>): Promise<T> => Promise.race([p, deadline]);

  try {
    let res: Response;
    try {
      res = await race(fetchImpl(url, { signal: ctrl.signal, ...(opts.headers ? { headers: opts.headers } : {}) }));
    } catch (e) {
      if (e instanceof ProbeError) throw e;
      if (timedOut) throw new ProbeError(`timed out after ${timeoutMs}ms`, "timeout");
      const cause = scrubEndpointText(e instanceof Error ? e.message : String(e), 200);
      throw new ProbeError(cause || "network error", "network");
    }
    if (!res.ok) {
      try { await res.body?.cancel(); } catch { /* best effort */ }
      throw new ProbeError(`HTTP ${res.status}`, "http", res.status);
    }
    // Streamed capped body read, still under the same deadline.
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await race(reader.read());
          if (done) break;
          if (value) {
            total += value.byteLength;
            if (total > maxBytes) {
              try { await reader.cancel(); } catch { /* best effort */ }
              throw new ProbeError(`response too large (>${maxBytes} bytes)`, "too-large");
            }
            chunks.push(value);
          }
        }
      } else {
        const buf = new Uint8Array(await race(res.arrayBuffer()));
        total = buf.byteLength;
        if (total > maxBytes) throw new ProbeError(`response too large (>${maxBytes} bytes)`, "too-large");
        chunks.push(buf);
      }
    } catch (e) {
      if (e instanceof ProbeError) throw e;
      if (timedOut) throw new ProbeError(`timed out after ${timeoutMs}ms`, "timeout");
      const cause = scrubEndpointText(e instanceof Error ? e.message : String(e), 200);
      throw new ProbeError(cause || "network error", "network");
    }
    if (total === 0) throw new ProbeError("malformed JSON response (empty body)", "malformed");
    const text = new TextDecoder().decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new ProbeError("malformed JSON response", "malformed");
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Valid model names from a hostile list: strings, non-empty, bounded. */
export function validModelNames(values: unknown[], pick: (entry: unknown) => unknown, cap = 512): string[] {
  const out: string[] = [];
  for (const entry of values) {
    if (out.length >= cap) break;
    const v = pick(entry);
    if (typeof v === "string" && v.length > 0 && v.length <= 256) out.push(v);
  }
  return out;
}
