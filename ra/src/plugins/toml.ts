// toml.ts — hand-rolled TOML subset parser for Codex config.toml (no new deps).
// Covers the shapes the Codex fixture/spec uses: `[section]` + `[a.b.c]`
// dotted headers, `key = value` with strings ("…" / '…'), numbers, booleans,
// and single-line arrays of scalars. Unknown constructs fail-closed: the
// offending KEY is skipped with a warning, never half-parsed; a malformed
// line never throws — parseToml always returns a usable object.
//
// Hostile-size bounds (W1-m): the store scanner caps config.toml at
// 1 MiB, but inside that budget the parser was unbounded — proven live
// 2026-12-21: nested arrays `k = [[[…]]]` recursed per bracket with a
// quadratic re-scan (n=1000 41 ms, 4000 551 ms, 16000 8,997 ms; n=200k
// inside the byte cap effectively never finishes), 50k [mcp_servers.*]
// sections retained 50k tables, 50k junk lines retained 50k warnings, a
// 50k-deep dotted header built a 50k-deep table, and a 200k-item array
// was retained whole. Caps below are PROVISIONAL and far above real
// Codex shapes (section depth 2, dozens of servers/keys); every refusal
// is named in a warning, never silent, and fail-closed semantics hold
// (over-cap value = key skipped; over-cap section = keys discarded).
//
// ponytail: TOML subset — no multi-line arrays, no inline tables, no
// date/time literals. If Codex grows those shapes, swap in a real parser.

export interface TomlParseResult {
  value: Record<string, unknown>;
  warnings: string[];
}

/** Max nested-array depth; deeper values are skipped with a warning. */
export const TOML_MAX_ARRAY_DEPTH = 16;
/** Max items in one array value; wider arrays are skipped whole. */
export const TOML_MAX_ARRAY_ITEMS = 1024;
/** Max dotted-section depth ([a.b.c…]); deeper sections are discarded. */
export const TOML_MAX_SECTION_DEPTH = 16;
/** Max tables materialised from section headers. */
export const TOML_MAX_TABLES = 4096;
/** Max key assignments retained across the whole document. */
export const TOML_MAX_KEYS = 8192;
/** Max warnings retained; the rest collapse into one summary line. */
export const TOML_MAX_WARNINGS = 100;

function unquote(t: string): string | null {
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
    const body = t.slice(1, -1);
    return t[0] === '"' ? body.replace(/\\"/g, '"').replace(/\\\\/g, "\\").replace(/\\n/g, "\n").replace(/\\t/g, "\t") : body;
  }
  return null;
}

type Warn = (msg: string) => void;

/** Parse one scalar or single-line array; null = unsupported shape. */
function parseValue(t: string, depth: number, warn: Warn): unknown {
  const s = t.trim();
  const q = unquote(s);
  if (q !== null) return q;
  if (s.startsWith("[") && s.endsWith("]")) {
    if (depth >= TOML_MAX_ARRAY_DEPTH) {
      warn(`toml: array nested deeper than ${TOML_MAX_ARRAY_DEPTH} skipped`);
      return null;
    }
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    const out: unknown[] = [];
    // quote-aware comma split
    let cur = "";
    let inQ: string | null = null;
    const push = (raw: string): boolean => {
      if (out.length >= TOML_MAX_ARRAY_ITEMS) {
        warn(`toml: array wider than ${TOML_MAX_ARRAY_ITEMS} items skipped`);
        return false;
      }
      const v = parseValue(raw, depth + 1, warn);
      if (v === null) return false;
      out.push(v);
      return true;
    };
    for (const ch of inner) {
      if (inQ) { cur += ch; if (ch === inQ) inQ = null; continue; }
      if (ch === '"' || ch === "'") { inQ = ch; cur += ch; continue; }
      if (ch === ",") { if (!push(cur)) return null; cur = ""; continue; }
      cur += ch;
    }
    if (cur.trim()) { if (!push(cur)) return null; }
    return out;
  }
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^-?\d+$/.test(s)) return parseInt(s, 10);
  if (/^-?\d+\.\d+$/.test(s)) return parseFloat(s);
  return null; // dates, inline tables, multi-line arrays — out of subset
}

export function parseToml(src: string): TomlParseResult {
  const warnings: string[] = [];
  let suppressed = 0;
  const warn: Warn = (msg) => {
    if (warnings.length < TOML_MAX_WARNINGS) warnings.push(msg);
    else suppressed++;
  };
  const root: Record<string, unknown> = {};
  // Over-cap sections point here so their keys are discarded, never
  // landed in the previous (wrong) table.
  const sink: Record<string, unknown> = {};
  let table: Record<string, unknown> = root;
  let section = "";
  let tables = 0;
  let keys = 0;
  let tableCapWarned = false;
  let keyCapWarned = false;
  for (const rawLine of src.split(/\r?\n/)) {
    // Wave 3a fix: strip comments only when the text before the '#' has
    // BALANCED quotes (an unbalanced quote means we're inside a string and
    // the '#' is literal). The old any-quote guard kept the comment for
    // `key = "v" # note` — quotes exist before '#' — so quoted values with
    // trailing comments were skipped as unsupported (fail-closed, but wrong).
    const line = rawLine.replace(/(^|\s)#.*$/, (m, p1) => {
      const before = rawLine.slice(0, rawLine.indexOf(m));
      const quotes = (before.match(/["']/g) ?? []).length;
      return quotes % 2 === 1 ? m : p1;
    }).trim();
    if (!line) continue;
    const header = line.match(/^\[+\s*([^\]]+?)\s*\]+$/);
    if (header) {
      // dotted header [mcp_servers.name] → nested tables (created as needed)
      const parts = header[1]!.split(".").map((p) => unquote(p.trim().replace(/^"|"$/g, "").trim()) ?? p.trim());
      if (parts.length > TOML_MAX_SECTION_DEPTH) {
        warn(`toml: section nested deeper than ${TOML_MAX_SECTION_DEPTH} discarded: '[${parts.slice(0, 3).join(".")}…]'`);
        section = parts.slice(0, 3).join(".") + "…";
        table = sink;
        continue;
      }
      section = parts.join(".");
      let cur: Record<string, unknown> = root;
      let capped = false;
      for (const p of parts) {
        if (typeof cur[p] !== "object" || cur[p] === null) {
          if (tables >= TOML_MAX_TABLES) { capped = true; break; }
          cur[p] = {};
          tables++;
        }
        cur = cur[p] as Record<string, unknown>;
      }
      if (capped) {
        if (!tableCapWarned) {
          warn(`toml: more than ${TOML_MAX_TABLES} tables; further sections discarded`);
          tableCapWarned = true;
        }
        table = sink;
      } else {
        table = cur;
      }
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_.-]+|"([^"]+)")\s*=\s*(.+)$/);
    if (!kv) { warn(`toml: unparseable line skipped: '${line.slice(0, 40)}'`); continue; }
    if (table !== sink && keys >= TOML_MAX_KEYS) {
      if (!keyCapWarned) {
        warn(`toml: more than ${TOML_MAX_KEYS} keys; further keys discarded`);
        keyCapWarned = true;
      }
      continue;
    }
    if (table === sink) continue; // discarded section: never parse or retain
    const key = (kv[2] ?? kv[1])!.trim();
    const value = parseValue(kv[3]!.trim(), 0, warn);
    if (value === null) { warn(`toml: unsupported value for '${section ? section + "." : ""}${key}' skipped`); continue; }
    keys++;
    table[key] = value;
  }
  if (suppressed > 0) warnings.push(`toml: ${suppressed} further warning(s) suppressed (cap ${TOML_MAX_WARNINGS})`);
  return { value: root, warnings };
}

/** Get a nested table by dotted path (e.g. "mcp_servers.roblox-studio"). */
export function tomlGet(root: Record<string, unknown>, path: string): Record<string, unknown> | undefined {
  let cur: unknown = root;
  for (const p of path.split(".")) {
    if (typeof cur !== "object" || cur === null) return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return typeof cur === "object" && cur !== null && !Array.isArray(cur) ? cur as Record<string, unknown> : undefined;
}
