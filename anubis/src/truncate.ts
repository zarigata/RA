// src/truncate.ts — dcp dynamic context pruning (pure, testable)

/** Entry bounds (W1-m, 2026-12-24; PROVISIONAL): this module is
 *  the render-bounds delegate under cost/router/validation/lan/
 *  ping/setup/tui/which, yet its own entries trusted callers —
 *  junk text raw-threw, NaN threshold kept 100K chars whole with
 *  a "NaN chars elided" marker, negative head/tail kept ~all,
 *  circular/BigInt/hostile-toJSON threw, a huge separator made
 *  a 9.9M-char list render, hostile element getters threw,
 *  safeEntries materialised 100K entries, safeErrText echoed
 *  100K. Invalid bounds fall back to the documented defaults,
 *  unreadable reads as absent, normal paths byte-identical. */
const boundInt = (v: unknown, fallback: number, min = 0): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(min, Math.floor(v)) : fallback;

export function truncate(text: string, threshold = 20000, head = 2000, tail = 1000): string {
  if (typeof text !== "string") return "";
  const thr = boundInt(threshold, 20000, 1);
  if (text.length <= thr) return text;
  // scale head/tail to the threshold so truncation always reduces size
  const h = Math.min(boundInt(head, 2000), Math.floor(thr / 4));
  const t = Math.min(boundInt(tail, 1000), Math.floor(thr / 4));
  if (h + t >= text.length) return text;
  return (
    text.slice(0, h) +
    `\n\n...[truncated by dcp: ${text.length - h - t} chars elided]...\n\n` +
    text.slice(text.length - t)
  );
}

export function truncateJson(value: unknown, threshold = 20000): string {
  if (typeof value === "string") return truncate(value, threshold);
  let s: string | undefined;
  try { s = JSON.stringify(value); } catch { return "[unserializable value]"; }
  return s === undefined ? "[unserializable value]" : truncate(s, threshold);
}

/** Render bounds (W1-m residual, 2026-12-22; PROVISIONAL): anubis
 *  cost/providers/context/endpoint/discovery/lanes/pings/quota/
 *  validation renders echoed config/store/provider fields whole
 *  with uncapped rows (proven: formatDiscovery 102,021,449 chars,
 *  formatPings 3,001,145, formatAssignments 3,020,379 on 10K-char
 *  fields x 100 rows; hostile shapes threw). Fields cap at 512,
 *  rows at 100, truncation/omission named, normal output
 *  byte-identical, already-marked text un-re-truncated. */
export const RENDER_FIELD_MAX_CHARS = 512;
export const RENDER_ITEMS_MAX = 100;

export const renderStr = (v: unknown): string => (typeof v === "string" ? v : "");
export const renderArr = <T>(v: unknown): T[] => {
  if (!Array.isArray(v)) return [];
  const out: T[] = [];
  try {
    for (let i = 0; i < v.length; i++) {
      let x: unknown;
      try { x = v[i]; } catch { continue; } // unreadable row reads as absent
      if (!!x && typeof x === "object") out.push(x as T);
    }
  } catch { return out; }
  return out;
};
export const renderNum = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? v : 0;

export function capRenderField(v: unknown, max = RENDER_FIELD_MAX_CHARS): string {
  const text = renderStr(v);
  const cap = boundInt(max, RENDER_FIELD_MAX_CHARS);
  if (text.length <= cap) return text;
  if (text.length <= 8192 && /\[truncated in render: \d+ chars total\]$/.test(text)) return text;
  return `${text.slice(0, cap)}… [truncated in render: ${text.length} chars total]`;
}

export function capRenderList(
  v: unknown,
  sep: string,
  maxItems = RENDER_ITEMS_MAX,
  maxField = RENDER_FIELD_MAX_CHARS,
): string {
  const items = Array.isArray(v) ? v : [];
  const limit = boundInt(maxItems, RENDER_ITEMS_MAX);
  const joiner = (typeof sep === "string" ? sep : ", ").slice(0, 64);
  let total = 0;
  try { total = items.length; } catch { return ""; }
  const shown: string[] = [];
  for (let i = 0; i < Math.min(total, limit); i++) {
    let x: unknown;
    try { x = items[i]; } catch { x = undefined; }
    shown.push(capRenderField(x, maxField));
  }
  const joined = shown.join(joiner);
  if (total <= limit) return joined;
  return `${joined}${joined ? joiner : ""}… [+${total - limit} more omitted in render]`;
}

/** Omission line for row-capped renders, or "" when nothing omitted. */
export function renderOmitted(total: number, shown: number, noun: string): string {
  const t = boundInt(total, 0), s = boundInt(shown, 0);
  return t > s ? `… [+${t - s} more ${capRenderField(noun, 64)} omitted in render]` : "";
}

/** Core hostile-shape bounds (W1-m residual, 2026-12-23;
 *  PROVISIONAL): delegate cores (env/lanes/providers/models)
 *  read config/env/store fields directly, so a throwing getter
 *  or hostile Proxy crashed routing/render with a raw error
 *  (proven live). Unreadable fields read as absent — the same
 *  degrade-by-name/default rule as null shapes; normal objects
 *  read byte-identically. */
export function safeGet(obj: unknown, key: string): unknown {
  try {
    return obj && typeof obj === "object" ? (obj as Record<string, unknown>)[key] : undefined;
  } catch {
    return undefined;
  }
}

export function safeEntries(obj: unknown): Array<[string, unknown]> {
  // Keys first, capped like safeKeys (all callers slice <= 4096);
  // a hostile value getter drops only its own entry, not the map.
  const out: Array<[string, unknown]> = [];
  for (const k of safeKeys(obj)) {
    try { out.push([k, (obj as Record<string, unknown>)[k]]); } catch { /* absent */ }
  }
  return out;
}

/** Keys without touching values (Object.entries fires value
 *  getters); hostile Proxy ownKeys reads as no keys. Capped. */
export function safeKeys(obj: unknown, max = 4096): string[] {
  try {
    return obj && typeof obj === "object" && !Array.isArray(obj)
      ? Object.keys(obj as Record<string, unknown>).slice(0, boundInt(max, 4096)) : [];
  } catch {
    return [];
  }
}

/** Error text that cannot throw: hostile message getters /
 *  toString degrade to a named unknown, normal errors identical. */
export function safeErrText(e: unknown): string {
  const msg = safeGet(e, "message");
  if (typeof msg === "string" && msg) return capRenderField(msg, 8192);
  try {
    const s = String(e);
    return s && s !== "[object Object]" ? capRenderField(s, 8192) : "unknown error";
  } catch {
    return "unknown error";
  }
}
