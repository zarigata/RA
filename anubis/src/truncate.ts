// src/truncate.ts — dcp dynamic context pruning (pure, testable)

export function truncate(text: string, threshold = 20000, head = 2000, tail = 1000): string {
  if (text.length <= threshold) return text;
  // scale head/tail to the threshold so truncation always reduces size
  const h = Math.min(head, Math.floor(threshold / 4));
  const t = Math.min(tail, Math.floor(threshold / 4));
  if (h + t >= text.length) return text;
  return (
    text.slice(0, h) +
    `\n\n...[truncated by dcp: ${text.length - h - t} chars elided]...\n\n` +
    text.slice(text.length - t)
  );
}

export function truncateJson(value: unknown, threshold = 20000): string {
  const s = typeof value === "string" ? value : JSON.stringify(value);
  return truncate(s, threshold);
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
export const renderArr = <T>(v: unknown): T[] =>
  (Array.isArray(v) ? v.filter((x) => !!x && typeof x === "object") : []) as T[];
export const renderNum = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? v : 0;

export function capRenderField(v: unknown, max = RENDER_FIELD_MAX_CHARS): string {
  const text = renderStr(v);
  if (text.length <= max) return text;
  if (text.length <= 8192 && /\[truncated in render: \d+ chars total\]$/.test(text)) return text;
  return `${text.slice(0, max)}… [truncated in render: ${text.length} chars total]`;
}

export function capRenderList(
  v: unknown,
  sep: string,
  maxItems = RENDER_ITEMS_MAX,
  maxField = RENDER_FIELD_MAX_CHARS,
): string {
  const items = Array.isArray(v) ? v : [];
  const shown = items.slice(0, maxItems).map((x) => capRenderField(x, maxField));
  const joined = shown.join(sep);
  if (items.length <= maxItems) return joined;
  return `${joined}${joined ? sep : ""}… [+${items.length - maxItems} more omitted in render]`;
}

/** Omission line for row-capped renders, or "" when nothing omitted. */
export function renderOmitted(total: number, shown: number, noun: string): string {
  return total > shown ? `… [+${total - shown} more ${noun} omitted in render]` : "";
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
  try {
    return obj && typeof obj === "object" && !Array.isArray(obj)
      ? Object.entries(obj as Record<string, unknown>) : [];
  } catch {
    return [];
  }
}

/** Keys without touching values (Object.entries fires value
 *  getters); hostile Proxy ownKeys reads as no keys. Capped. */
export function safeKeys(obj: unknown, max = 4096): string[] {
  try {
    return obj && typeof obj === "object" && !Array.isArray(obj)
      ? Object.keys(obj as Record<string, unknown>).slice(0, max) : [];
  } catch {
    return [];
  }
}

/** Error text that cannot throw: hostile message getters /
 *  toString degrade to a named unknown, normal errors identical. */
export function safeErrText(e: unknown): string {
  const msg = safeGet(e, "message");
  if (typeof msg === "string" && msg) return msg;
  try {
    const s = String(e);
    return s && s !== "[object Object]" ? s : "unknown error";
  } catch {
    return "unknown error";
  }
}
