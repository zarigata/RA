// models.dev catalog ingestion — fetch the provider/model catalog and convert
// it into RA provider definitions (OpenAI-compatible endpoints + env keys).

export interface CatalogModel {
  id: string;
  name?: string;
  description?: string;
}

export interface CatalogProvider {
  id: string;
  name?: string;
  api?: string;
  env?: string[];
  npm?: string;
  models?: Record<string, CatalogModel>;
}

export interface Catalog {
  [providerId: string]: CatalogProvider;
}

const CATALOG_URL = "https://models.dev/api.json";

export type CatalogFetch = (input: string, init?: RequestInit) => Promise<Response>;
/** PROVISIONAL caps: models.dev api.json is a few MB; 16MiB/30s is headroom, not a target. */
export const CATALOG_MAX_BYTES = 16 * 1024 * 1024;
export const CATALOG_TIMEOUT_MS = 30_000;

/**
 * Fetch the models.dev catalog.
 * Offline honesty (W1-m residual, sibling of WEBSEARCH/WEBFETCH/bench
 * download): injectable fetch seam, named timeout (a hanging fetch or
 * stalled body races the abort even if the impl ignores the signal),
 * streamed size cap, empty/malformed/non-object bodies refused by name,
 * non-object provider entries dropped. Failures name a next step; the
 * response body is never echoed.
 */
export async function fetchCatalog(
  url: string = CATALOG_URL,
  opts: { fetchImpl?: CatalogFetch; timeoutMs?: number; maxBytes?: number } = {},
): Promise<Catalog> {
  const timeoutMs = opts.timeoutMs ?? CATALOG_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? CATALOG_MAX_BYTES;
  const shown = url.slice(0, 200);
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
  const deadline = new Promise<never>((_resolve, reject) => {
    if (ctrl.signal.aborted) reject(new Error("aborted"));
    else ctrl.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });
  deadline.catch(() => {});
  try {
    const res = await Promise.race([
      (opts.fetchImpl ?? fetch)(url, { redirect: "follow", signal: ctrl.signal }),
      deadline,
    ]);
    if (!res.ok) {
      throw new Error(`catalog fetch failed (HTTP ${res.status}): ${shown}. Next: check the network and retry \`ra catalog\`; provider config can also be written by hand in ra.json.`);
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = res.body?.getReader?.();
    if (reader) {
      for (;;) {
        const { done, value } = await Promise.race([reader.read(), deadline]);
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) throw new Error(`catalog fetch refused: body exceeds ${maxBytes} bytes: ${shown}. Next: verify the catalog URL; nothing was applied.`);
        chunks.push(value);
      }
    } else {
      const buf = new Uint8Array(await Promise.race([res.arrayBuffer(), deadline]));
      total = buf.byteLength;
      if (total > maxBytes) throw new Error(`catalog fetch refused: body exceeds ${maxBytes} bytes: ${shown}. Next: verify the catalog URL; nothing was applied.`);
      chunks.push(buf);
    }
    if (total === 0) throw new Error(`catalog fetch refused: empty body from ${shown}. Next: check the network and retry \`ra catalog\`.`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
    } catch {
      throw new Error(`catalog fetch refused: body from ${shown} is not valid JSON. Next: retry \`ra catalog\`; if it persists the catalog endpoint is broken, not your config.`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`catalog fetch refused: body from ${shown} is not a provider object. Next: retry \`ra catalog\`; if it persists the catalog endpoint changed shape.`);
    }
    const catalog: Catalog = {};
    for (const [id, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (entry && typeof entry === "object" && !Array.isArray(entry)) catalog[id] = entry as CatalogProvider;
    }
    if (Object.keys(catalog).length === 0) {
      throw new Error(`catalog fetch refused: no provider entries in body from ${shown}. Next: retry \`ra catalog\`; if it persists the catalog endpoint changed shape.`);
    }
    return catalog;
  } catch (e) {
    if (timedOut) throw new Error(`catalog fetch timed out after ${timeoutMs}ms: ${shown}. Next: retry on a better connection; nothing was applied.`);
    if (e instanceof Error && /^catalog fetch (failed|refused|timed out)/.test(e.message)) throw e;
    throw new Error(`catalog fetch failed: ${shown}: ${String(e instanceof Error ? e.message : e).slice(0, 200)}. Next: check the network and retry \`ra catalog\`.`);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Convert a catalog provider into an RA provider definition. Only providers
 * with an OpenAI-compatible API URL and an env key are usable.
 */
export function toProviderDef(p: CatalogProvider): {
  name: string;
  options: { baseURL: string; apiKey: string };
  models: Record<string, { name: string }>;
} | null {
  if (!p.api || !p.env?.length) return null;
  const baseURL = p.api.endsWith("/v1") ? p.api : `${p.api.replace(/\/$/, "")}/v1`;
  const models: Record<string, { name: string }> = {};
  for (const [id, m] of Object.entries(p.models ?? {})) {
    models[id] = { name: m.name ?? id };
  }
  return {
    name: p.name ?? p.id,
    options: { baseURL, apiKey: `{env:${p.env[0]}}` },
    models,
  };
}

/** Build a `provider` config block from the catalog (usable in ra.json). */
export function buildProviderConfig(catalog: Catalog): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [id, p] of Object.entries(catalog)) {
    const def = toProviderDef(p);
    if (def) out[id] = def;
  }
  return out;
}

/** Count how many catalog providers are OpenAI-compatible and usable. */
export function countUsableProviders(catalog: Catalog): number {
  return Object.values(catalog).filter((p) => p.api && p.env?.length).length;
}
