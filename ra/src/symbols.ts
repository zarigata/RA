// Symbol outline — lightweight regex-based code navigation (tree-sitter equivalent
// without a native dependency). Extracts function/class/import definitions.

export interface Symbol {
  kind: "function" | "class" | "method" | "import" | "const" | "type" | "interface";
  name: string;
  line: number;
}

const PATTERNS: Array<{ kind: Symbol["kind"]; re: RegExp }> = [
  // Python
  { kind: "class", re: /^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)/ },
  { kind: "function", re: /^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)/ },
  { kind: "import", re: /^\s*(?:from\s+\S+\s+)?import\s+([A-Za-z_][A-Za-z0-9_]*)/ },
  // TypeScript / JavaScript
  { kind: "class", re: /^\s*(?:export\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/ },
  { kind: "interface", re: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)/ },
  { kind: "type", re: /^\s*(?:export\s+)?type\s+([A-Za-z_$][A-Za-z0-9_$]*)/ },
  { kind: "function", re: /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)/ },
  { kind: "const", re: /^\s*(?:export\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=/ },
  { kind: "method", re: /^\s*(?:async\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*\([^)]*\)\s*\{/ },
  // Go
  { kind: "function", re: /^\s*func\s+(?:\([^)]*\)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/ },
  { kind: "type", re: /^\s*type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(?:struct|interface)/ },
  // Rust
  { kind: "function", re: /^\s*(?:pub\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)/ },
  { kind: "type", re: /^\s*(?:pub\s+)?(?:struct|enum|trait)\s+([A-Za-z_][A-Za-z0-9_]*)/ },
];

/** W1-m direct entry bounds (PROVISIONAL, 2026-12-24): junk
 * source raw-threw; a direct huge source retained unbounded
 * symbols (500k probed) although every real caller already
 * byte-bounds its read (tool outline 8 MiB, repomap 1 MiB,
 * explorer file content) and renders at most 1,000 rows.
 * Non-string source is absent (mirrors tier.ts junk-absent);
 * scan head mirrors the 8 MiB agent file-read cap, cut at a
 * line boundary so no partial line matches; retained symbols
 * cap at 10,000 (mirrors reasoning-history cap). Sources at
 * or under the caps are byte-identical to pre-fix. */
export const OUTLINE_MAX_SOURCE_CHARS = 8 * 1024 * 1024;
export const OUTLINE_MAX_SYMBOLS = 10_000;

/** Extract a symbol outline from source text. Returns symbols in line order. */
export function outlineSymbols(source: string): Symbol[] {
  if (typeof source !== "string" || !source) return [];
  let text = source;
  if (text.length > OUTLINE_MAX_SOURCE_CHARS) {
    const cut = text.lastIndexOf("\n", OUTLINE_MAX_SOURCE_CHARS);
    text = cut > 0 ? text.slice(0, cut) : text.slice(0, OUTLINE_MAX_SOURCE_CHARS);
  }
  const out: Symbol[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length && out.length < OUTLINE_MAX_SYMBOLS; i++) {
    const line = lines[i];
    for (const { kind, re } of PATTERNS) {
      const m = line.match(re);
      if (m) {
        out.push({ kind, name: m[1], line: i + 1 });
        break; // one symbol per line
      }
    }
  }
  return out;
}

/** W1-m render bounds (PROVISIONAL, 2026-12-21): symbol names
 * rendered whole — 100 symbols x 100K-char name rendered
 * 10,001,389 chars. Identifier cap 512 / row cap 1,000 mirror
 * prior render caps; truncation/omission named, normal outlines
 * byte-identical, already-marked cells un-re-truncated. */
export const OUTLINE_RENDER_NAME_MAX_CHARS = 512;
export const OUTLINE_RENDER_ROWS_MAX = 1_000;
const OUTLINE_RENDER_TRUNCATED_RE = /… \[(?:kind|name) truncated in outline render: \d+ chars exceeds the \d+-char cap\]$/;
function boundOutlineRenderCell(text: string, label: string): string {
  // Never String() a foreign value: that runs its toString.
  if (typeof text !== "string") return "";
  if (text.length <= OUTLINE_RENDER_NAME_MAX_CHARS || OUTLINE_RENDER_TRUNCATED_RE.test(text)) return text;
  return `${text.slice(0, OUTLINE_RENDER_NAME_MAX_CHARS)}… [${label} truncated in outline render: ${text.length} chars exceeds the ${OUTLINE_RENDER_NAME_MAX_CHARS}-char cap]`;
}

/** Format a symbol outline for display / agent context.
 * W1-m: junk list/entries raw-threw and a foreign name ran its
 * toString (probed 2026-12-24). Non-array is absent; entries
 * whose kind/name are not strings or whose line is not a
 * finite number (incl. hostile getters) are skipped, never
 * coerced. Valid outlines byte-identical, omission count
 * still names the full list length. */
export function formatOutline(symbols: Symbol[]): string {
  if (!Array.isArray(symbols)) return "(no symbols)";
  let total: number;
  let head: unknown[];
  try {
    total = symbols.length;
    head = symbols.slice(0, OUTLINE_RENDER_ROWS_MAX);
  } catch {
    return "(no symbols)";
  }
  if (!total) return "(no symbols)";
  const lines: string[] = [];
  for (const entry of head) {
    try {
      if (!entry || typeof entry !== "object") continue;
      const { kind, name, line } = entry as Symbol;
      if (typeof kind !== "string" || typeof name !== "string") continue;
      if (typeof line !== "number" || !Number.isFinite(line)) continue;
      lines.push(`${line}: ${boundOutlineRenderCell(kind, "kind")} ${boundOutlineRenderCell(name, "name")}`);
    } catch { /* hostile getter: skip entry */ }
  }
  if (!lines.length) return "(no symbols)";
  if (total > head.length) lines.push(`  Showing ${lines.length} of ${total} symbols (${total - lines.length} more omitted in outline render: exceeds the ${OUTLINE_RENDER_ROWS_MAX}-row cap).`);
  return lines.join("\n");
}
