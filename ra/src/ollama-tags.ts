// src/ollama-tags.ts — Ollama Cloud model-catalog probe for the TUI
// palette (W1-m residual: ollama.com tags fetch body-cap audit).
//
// tui/app.ts hand-rolled this fetch inline: AbortSignal.timeout but
// unbounded res.json() buffering (a hostile/wedged endpoint can stream
// a body forever inside the timeout window), no status check, and a
// trusted shape — j.models entries cast straight to {name}, so a
// non-string name polluted the palette catalog and a non-array models
// threw into the catch. This module is the one probe: a named
// deadline racing fetch AND body (even if the fetch impl ignores the
// abort signal), a streamed byte cap enforced before parse, strict
// shape validation, and a hard never-throws contract — every failure
// resolves [] and the palette keeps its local catalog. The API key
// travels only in the Authorization header and is never echoed.
// Zero imports: tui/app.ts loads this statically.

/** Injectable fetch seam — tests use fake fetch only (mocked lane). */
export type OllamaTagsFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Probe deadline PROVISIONAL: preserves the previous inline 6s
 * AbortSignal budget — a palette nicety must never pace startup.
 * Injected values clamp to the ceiling so the guard cannot be
 * disabled.
 */
export const OLLAMA_TAGS_TIMEOUT_MS = 6_000;
export const OLLAMA_TAGS_TIMEOUT_CEILING_MS = 60_000;
/**
 * Streamed body cap PROVISIONAL: a tags listing is names only; even
 * thousands of models fit far under 1MiB. Anything larger is hostile
 * or broken and resolves [] instead of buffering unbounded.
 */
export const OLLAMA_TAGS_MAX_BYTES = 1_048_576;
/** Catalog sanity caps PROVISIONAL: names and count kept. */
export const OLLAMA_TAGS_MAX_MODELS = 4_096;
export const OLLAMA_TAGS_MAX_NAME_CHARS = 256;

export interface OllamaTagsOptions {
  timeoutMs?: number;
  fetchImpl?: OllamaTagsFetch;
}

function resolveTimeoutMs(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return OLLAMA_TAGS_TIMEOUT_MS;
  return Math.min(Math.floor(value), OLLAMA_TAGS_TIMEOUT_CEILING_MS);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Fetch model names from ollama.com /api/tags. Resolves the validated,
 * de-duplicated name list on a 2xx well-shaped body; every other
 * outcome (no key, offline, wedged/slow body past the deadline,
 * oversize, non-2xx, malformed/hostile shape) resolves []. Never
 * throws, never rejects, never echoes the key or the body.
 */
export async function fetchOllamaTagNames(
  apiKey: string | undefined,
  opts: OllamaTagsOptions = {},
): Promise<string[]> {
  if (typeof apiKey !== "string" || apiKey.length === 0) return [];
  const timeoutMs = resolveTimeoutMs(opts.timeoutMs);
  const fetchImpl = opts.fetchImpl ?? ((url: string, init: RequestInit) => fetch(url, init));
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("ra-ollama-tags-timeout"));
    }, timeoutMs);
  });
  // The deadline may fire after we finish; never leave it unhandled.
  deadline.catch(() => {});
  try {
    const res = await Promise.race([
      fetchImpl("https://ollama.com/api/tags", {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: controller.signal,
      }),
      deadline,
    ]);
    if (!res || typeof res.status !== "number" || res.status < 200 || res.status >= 300 || !res.body) {
      try { void res?.body?.cancel().catch(() => {}); } catch { /* already gone */ }
      return [];
    }
    // Stream with the cap enforced during download, deadline racing
    // every chunk — parse only a bounded, complete body.
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const step = await Promise.race([reader.read(), deadline]);
      if (step.done) break;
      const chunk = step.value;
      if (!(chunk instanceof Uint8Array)) return [];
      total += chunk.byteLength;
      if (total > OLLAMA_TAGS_MAX_BYTES) {
        controller.abort();
        try { void reader.cancel().catch(() => {}); } catch { /* already aborting */ }
        return [];
      }
      chunks.push(chunk);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return [];
    }
    if (!isPlainObject(parsed) || !Array.isArray(parsed.models)) return [];
    const names: string[] = [];
    const seen = new Set<string>();
    for (const entry of parsed.models) {
      if (names.length >= OLLAMA_TAGS_MAX_MODELS) break;
      if (!isPlainObject(entry)) continue;
      const name = entry.name;
      if (typeof name !== "string" || name.length === 0 || name.length > OLLAMA_TAGS_MAX_NAME_CHARS) continue;
      if (seen.has(name)) continue;
      seen.add(name);
      names.push(name);
    }
    return names;
  } catch {
    return [];
  } finally {
    if (timer) clearTimeout(timer);
  }
}
