// src/provider-body.ts — bounded body reads for provider metadata
// paths (W1-m residual: provider metadata fetch body-cap audit).
//
// The non-streaming metadata calls (model lists, /api/show, probes)
// buffered res.json()/res.text() unbounded: a hostile or wedged
// endpoint could stream a body forever inside (or, for
// listNativeModels, entirely without) a deadline and balloon memory
// before any parse. This module is the one bounded reader: streamed
// byte cap enforced during download, parse only a bounded complete
// body, error bodies read as a capped prefix. Callers keep their
// existing error semantics and map ProviderBodyError kinds onto
// them. Non-streaming chat success bodies use the chat cap below;
// streaming paths deliberately do NOT use this — they need per-path
// design (incremental parse, idle vs total deadline).

/**
 * Metadata body cap PROVISIONAL: model lists and /api/show payloads
 * are names + a model_info map; even thousands of models fit far
 * under 1MiB. Anything larger is hostile or broken.
 */
export const PROVIDER_METADATA_MAX_BYTES = 1_048_576;
/**
 * Non-streaming chat body cap PROVISIONAL: a full completion plus
 * thinking/tool-call JSON is far under 16MiB even at the largest
 * max_tokens RA sends; anything larger is hostile or broken.
 */
export const PROVIDER_CHAT_MAX_BYTES = 16_777_216;
/**
 * Error-body prefix cap PROVISIONAL: providerErrorFromStatus scans
 * the first 16KiB for reset hints and scrubs/caps the message;
 * 64KiB of prefix preserves that context without unbounded buffering.
 */
export const PROVIDER_ERROR_MAX_BYTES = 65_536;
/**
 * Metadata deadline ceiling PROVISIONAL: callers pass 1.5–5s today;
 * injected values clamp here so the guard cannot be disabled by a
 * huge or non-finite timeout.
 */
export const PROVIDER_METADATA_TIMEOUT_CEILING_MS = 60_000;

export type ProviderBodyErrorKind = "oversize" | "malformed";

export class ProviderBodyError extends Error {
  readonly kind: ProviderBodyErrorKind;
  constructor(kind: ProviderBodyErrorKind, message: string) {
    super(message);
    this.name = "ProviderBodyError";
    this.kind = kind;
  }
}

/** Clamp an injected metadata timeout: invalid -> fallback, huge -> ceiling. */
export function resolveMetadataTimeoutMs(value: number | undefined, fallback: number): number {
  const fb =
    typeof fallback === "number" && Number.isFinite(fallback) && fallback > 0
      ? Math.min(Math.floor(fallback), PROVIDER_METADATA_TIMEOUT_CEILING_MS)
      : 5_000;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fb;
  return Math.min(Math.floor(value), PROVIDER_METADATA_TIMEOUT_CEILING_MS);
}

function resolveCap(maxBytes: number): number {
  return typeof maxBytes === "number" && Number.isFinite(maxBytes) && maxBytes > 0
    ? Math.floor(maxBytes)
    : PROVIDER_METADATA_MAX_BYTES;
}

async function cancelBody(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    /* already gone */
  }
}

/**
 * Read a response body as text with the cap enforced while
 * streaming. Throws ProviderBodyError("oversize") past the cap
 * (body cancelled, nothing buffered beyond the cap) and
 * ProviderBodyError("malformed") on a hostile chunk shape.
 * Transport/abort errors from the reader propagate unchanged so
 * callers' existing timeout/transport handling still applies.
 */
export async function readCappedBodyText(
  res: Response,
  maxBytes: number = PROVIDER_METADATA_MAX_BYTES,
): Promise<string> {
  const cap = resolveCap(maxBytes);
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      const chunk: unknown = step.value;
      if (!(chunk instanceof Uint8Array)) {
        throw new ProviderBodyError("malformed", "provider response body had a non-byte chunk");
      }
      // Cap checked on byteLength before the chunk is retained.
      if (total + chunk.byteLength > cap) {
        throw new ProviderBodyError(
          "oversize",
          `provider response body exceeded the ${cap}-byte cap`,
        );
      }
      total += chunk.byteLength;
      chunks.push(chunk);
    }
  } catch (e) {
    try {
      await reader.cancel();
    } catch {
      /* already aborting */
    }
    throw e;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* lock already released by cancel */
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Read + JSON-parse a bounded metadata body. Oversize and malformed
 * JSON both throw ProviderBodyError with the kind named; the body
 * itself is never echoed in the message.
 */
export async function readCappedBodyJson(
  res: Response,
  maxBytes: number = PROVIDER_METADATA_MAX_BYTES,
): Promise<unknown> {
  const text = await readCappedBodyText(res, maxBytes);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ProviderBodyError("malformed", "provider returned malformed JSON");
  }
}

/**
 * Error-body prefix for providerErrorFromStatus: never throws,
 * returns at most PROVIDER_ERROR_MAX_BYTES of text (prefix kept,
 * remainder cancelled unread), "" when the body is absent/unreadable.
 */
export async function readErrorBodyText(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      const chunk: unknown = step.value;
      if (!(chunk instanceof Uint8Array)) break;
      if (total + chunk.byteLength > PROVIDER_ERROR_MAX_BYTES) {
        const keep = PROVIDER_ERROR_MAX_BYTES - total;
        if (keep > 0) {
          chunks.push(chunk.subarray(0, keep));
          total += keep;
        }
        break;
      }
      total += chunk.byteLength;
      chunks.push(chunk);
    }
  } catch {
    /* prefix so far is still useful context */
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* already gone */
    }
    try {
      reader.releaseLock();
    } catch {
      /* lock already released by cancel */
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/** Cancel an unread body (non-2xx metadata answers we do not parse). */
export async function discardBody(res: Response): Promise<void> {
  await cancelBody(res);
}
