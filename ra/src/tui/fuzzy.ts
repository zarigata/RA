// tui/fuzzy.ts — fuzzy matcher for the unified palette (pure, testable).
// Subsequence scoring tuned for command/file names: consecutive and
// word-boundary hits score high; gaps and long needles score low.

export interface FuzzyHit {
  /** true when the query is a full subsequence of the text */
  matched: boolean;
  /** indices into `text` for each matched query char (in order) */
  indices: number[];
  /** higher is better; only meaningful when matched */
  score: number;
}

const BOUNDARY = /[^a-z0-9]|$/;

/** W1-m entry bounds (PROVISIONAL, 2026-12-25): junk shapes raw-threw
 *  out of the palette matcher (null query/text/item, throwing text
 *  getter — one junk item masked every valid row), query/text/items/
 *  indices scans were unbounded (100k-char match built 100k indices;
 *  Infinity limit returned everything), and non-string highlight
 *  markers coerced via toString (ESC smuggling into the TUI).
 *  Unreadable/oversized = no match (never truncated into a false
 *  match, never match-all), junk items skipped, hostile limit falls
 *  back to the default; normal behaviour byte-identical. */
export const FUZZY_QUERY_MAX_CHARS = 512;
export const FUZZY_TEXT_MAX_CHARS = 4_096;
export const FUZZY_ITEMS_SCAN_MAX = 8_192;
export const FUZZY_LIMIT_MAX = 512;
export const FUZZY_INDICES_SCAN_MAX = 4_096;
const FUZZY_LIMIT_DEFAULT = 60;
const NO_MATCH: FuzzyHit = { matched: false, indices: [], score: 0 };

export function fuzzyMatch(query: string, text: string): FuzzyHit {
  if (typeof query !== "string" || typeof text !== "string") return { ...NO_MATCH };
  if (query.length > FUZZY_QUERY_MAX_CHARS || text.length > FUZZY_TEXT_MAX_CHARS) return { ...NO_MATCH };
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return { matched: true, indices: [], score: 0 };
  const indices: number[] = [];
  let score = 0;
  let ti = 0;
  let prevMatch = -2;
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi];
    let found = -1;
    for (let i = ti; i < t.length; i++) {
      if (t[i] === ch) { found = i; break; }
    }
    if (found < 0) return { matched: false, indices: [], score: 0 };
    const gap = found - prevMatch - 1;
    let s = 8;
    if (found === prevMatch + 1) s += 12;              // consecutive
    else if (gap > 0) s -= Math.min(gap, 8);           // gap penalty
    const before = found > 0 ? text[found - 1] : "";
    if (found === 0 || BOUNDARY.test(before)) s += 10; // word boundary / start
    if (/[a-z]/.test(text[found] ?? "") && /[A-Z]/.test(before ?? "")) s += 8; // camelCase
    if (qi === 0 && found === 0) s += 6;               // prefix of the whole text
    score += s;
    indices.push(found);
    prevMatch = found;
    ti = found + 1;
  }
  // Prefer shorter texts at equal matching (specificity).
  score += Math.max(0, 12 - Math.floor(text.length / 8));
  return { matched: true, indices, score };
}

export interface FuzzyItem<T = string> {
  text: string;
  value: T;
  /** category shown as a dim suffix, e.g. "command", "file", "theme" */
  category?: string;
  /** longer description rendered under/beside the item */
  detail?: string;
}

export interface FilteredItem<T = string> {
  item: FuzzyItem<T>;
  indices: number[];
  score: number;
}

/** Filter + rank items; empty query keeps source order (grouped first). */
export function fuzzyFilter<T>(query: string, items: FuzzyItem<T>[], limit = 60): FilteredItem<T>[] {
  if (typeof query !== "string" || !Array.isArray(items)) return [];
  const capped = typeof limit === "number" && Number.isFinite(limit)
    ? Math.min(Math.max(Math.floor(limit), 0), FUZZY_LIMIT_MAX) : FUZZY_LIMIT_DEFAULT;
  if (capped === 0) return [];
  const out: FilteredItem<T>[] = [];
  const scan = Math.min(items.length, FUZZY_ITEMS_SCAN_MAX);
  for (let n = 0; n < scan; n++) {
    const item = items[n]!;
    let text: unknown;
    try { text = (item as FuzzyItem<T> | null)?.text; } catch { continue; }
    if (typeof text !== "string") continue;
    const hit = fuzzyMatch(query, text);
    if (!hit.matched) continue;
    out.push({ item, indices: hit.indices, score: hit.score });
    if (out.length >= capped * 4) break;
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, capped);
}

/** Wrap matched characters with open/close markers for rendering. */
export function highlightMatches(text: string, indices: number[], open: string, close: string): string {
  if (typeof text !== "string") return "";
  if (!Array.isArray(indices) || !indices.length) return text;
  const openMark = typeof open === "string" ? open : "";
  const closeMark = typeof close === "string" ? close : "";
  const set = new Set<number>();
  const scan = Math.min(indices.length, FUZZY_INDICES_SCAN_MAX);
  for (let n = 0; n < scan; n++) {
    const idx = indices[n]!;
    if (Number.isInteger(idx) && idx >= 0 && idx < text.length) set.add(idx);
  }
  if (!set.size) return text;
  let out = "";
  let on = false;
  for (let i = 0; i < text.length; i++) {
    const hit = set.has(i);
    if (hit && !on) { out += openMark; on = true; }
    else if (!hit && on) { out += closeMark; on = false; }
    out += text[i];
  }
  if (on) out += closeMark;
  return out;
}
