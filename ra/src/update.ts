// ra update (P8 W1-M3): update check against the GitHub releases
// API with an injectable fetch (tests pin the logic offline).
// RA installs from a git clone today; `ra update` fast-forwards the
// clone when clean, and names the exact manual step when it cannot
// (dirty tree, no git, offline) — never a silent half-update.
//
// W1-m residual (update-check fetch body-cap audit): the check used
// to await fetch with NO deadline and buffer res.json() unbounded —
// a wedged/hostile endpoint (or a captive portal answering for
// api.github.com) could hang `ra update` forever or stream a body
// until OOM, and the 404/non-ok paths dropped the response with its
// body unread, holding the socket open. Now: a named deadline races
// fetch AND body (even if the fetch impl ignores the abort signal),
// the body streams under a byte cap enforced before parse, unread
// bodies are cancelled, tag_name is shape-validated, and error text
// is length-capped/control-stripped before it reaches the terminal.

import { RA_VERSION } from "../../anubis/src/version.ts";
import { BRAND } from "./brand.ts";

export interface UpdateCheck {
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  error?: string;
}

/**
 * Check deadline PROVISIONAL: GitHub's releases API answers in well
 * under a second when reachable; 10s is generous for slow links and
 * still bounds a wedged endpoint. Injected values clamp to the
 * ceiling so the guard cannot be disabled.
 */
export const UPDATE_CHECK_TIMEOUT_MS = 10_000;
export const UPDATE_CHECK_TIMEOUT_CEILING_MS = 60_000;
/**
 * Streamed body cap PROVISIONAL: only tag_name is read, but a real
 * release payload carries notes/assets and can reach hundreds of
 * KiB; 1MiB admits every honest payload and refuses the rest
 * instead of buffering unbounded.
 */
export const UPDATE_CHECK_MAX_BYTES = 1_048_576;
/** Tag sanity cap PROVISIONAL: real tags are a handful of chars. */
export const UPDATE_CHECK_MAX_TAG_CHARS = 128;

export interface UpdateCheckOptions {
  timeoutMs?: number;
}

function resolveTimeoutMs(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return UPDATE_CHECK_TIMEOUT_MS;
  return Math.min(Math.floor(value), UPDATE_CHECK_TIMEOUT_CEILING_MS);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Error text is terminal-bound: cap it and strip control chars. */
function scrubErrorText(raw: string): string {
  const clean = raw.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return clean.length > 200 ? `${clean.slice(0, 200)}…` : clean;
}

function cancelBody(res: Response | null | undefined): void {
  try { void res?.body?.cancel().catch(() => {}); } catch { /* already gone */ }
}

export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/, "").split(".").map((n) => Number(n) || 0);
  const pb = b.replace(/^v/, "").split(".").map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export async function checkForUpdate(
  fetchFn: typeof fetch = fetch,
  repo = "zarigata/RA",
  opts: UpdateCheckOptions = {},
): Promise<UpdateCheck> {
  const timeoutMs = resolveTimeoutMs(opts.timeoutMs);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  // The deadline may fire after we finish; never leave it unhandled.
  deadline.catch(() => {});
  try {
    const res = await Promise.race([
      fetchFn(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers: { Accept: "application/vnd.github+json", "User-Agent": `RA/${RA_VERSION}` },
        signal: controller.signal,
      }),
      deadline,
    ]);
    if (!res || typeof res.status !== "number") {
      cancelBody(res);
      return { current: RA_VERSION, latest: null, updateAvailable: false, error: "GitHub releases check returned no response" };
    }
    if (res.status === 404) {
      cancelBody(res);
      return { current: RA_VERSION, latest: null, updateAvailable: false, error: `no published releases yet — ${BRAND.proseName} updates by git pull (ra update --apply)` };
    }
    if (!res.ok) {
      cancelBody(res);
      return { current: RA_VERSION, latest: null, updateAvailable: false, error: `GitHub releases check HTTP ${res.status}` };
    }
    if (!res.body) {
      return { current: RA_VERSION, latest: null, updateAvailable: false, error: "GitHub releases check returned an empty body" };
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
      if (!(chunk instanceof Uint8Array)) {
        controller.abort();
        try { void reader.cancel().catch(() => {}); } catch { /* already aborting */ }
        return { current: RA_VERSION, latest: null, updateAvailable: false, error: "GitHub releases check returned a malformed body" };
      }
      total += chunk.byteLength;
      if (total > UPDATE_CHECK_MAX_BYTES) {
        controller.abort();
        try { void reader.cancel().catch(() => {}); } catch { /* already aborting */ }
        return { current: RA_VERSION, latest: null, updateAvailable: false, error: `GitHub releases check body exceeded ${UPDATE_CHECK_MAX_BYTES} bytes — refusing to buffer it` };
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
      return { current: RA_VERSION, latest: null, updateAvailable: false, error: "GitHub releases check returned invalid JSON" };
    }
    const tag = isPlainObject(parsed) ? parsed.tag_name : undefined;
    const latest = typeof tag === "string" && tag.length <= UPDATE_CHECK_MAX_TAG_CHARS
      ? tag.replace(/^v/, "") || null
      : null;
    return {
      current: RA_VERSION,
      latest,
      updateAvailable: latest !== null && compareVersions(latest, RA_VERSION) > 0,
    };
  } catch (e) {
    return { current: RA_VERSION, latest: null, updateAvailable: false, error: `update check failed: ${scrubErrorText(e instanceof Error ? e.message : String(e))}` };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/* W1-m render bounds: hostile objects echoed ids/prose/lists whole,
 * rows uncapped, all threw on null (docs/assets/w1m-ops-render-bounds.txt).
 * Identifier 512 / prose 2,048 / rows 1_000 / list 100 mirror prior
 * W1-m slices; truncation/omission named, normal output byte-identical,
 * already-marked text un-re-truncated, hostile shapes render. */
export const UPDATE_RENDER_ID_MAX_CHARS = 512;
export const UPDATE_RENDER_PROSE_MAX_CHARS = 2_048;
export const UPDATE_RENDER_ROWS_MAX = 1_000;
export const UPDATE_RENDER_LIST_MAX = 100;
const UPDATE_RENDER_TRUNCATED_RE = /… \[[^\]]* truncated in render: \d+ chars exceeds the \d+-char cap\]$/;
function boundUpdateRender(text: unknown, label: string, cap: number): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  if (s.length <= cap || UPDATE_RENDER_TRUNCATED_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${label} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}

export function formatUpdateCheck(c: UpdateCheck): string {
  const u: any = c ?? {};
  const id = (t: unknown, l: string) => boundUpdateRender(t, l, UPDATE_RENDER_ID_MAX_CHARS);
  if (u.error && !u.latest) return `${BRAND.proseName} ${id(u.current, "current version")} — ${boundUpdateRender(u.error, "error", UPDATE_RENDER_PROSE_MAX_CHARS)}\nNext: check your network, or update manually with git pull in the ${BRAND.proseName} clone.`;
  if (u.updateAvailable) return `${BRAND.proseName} ${id(u.current, "current version")} → ${id(u.latest, "latest version")} available.\nNext: ra update --apply (fast-forwards the clone), or git pull in the ${BRAND.proseName} clone.`;
  return `${BRAND.proseName} ${id(u.current, "current version")} is up to date${u.latest ? ` (latest release ${id(u.latest, "latest version")})` : ""}.`;
}
