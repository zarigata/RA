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

/** Extract a symbol outline from source text. Returns symbols in line order. */
export function outlineSymbols(source: string): Symbol[] {
  const out: Symbol[] = [];
  const lines = source.split("\n");
  for (let i = 0; i < lines.length; i++) {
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
  if (typeof text !== "string") return String(text ?? "");
  if (text.length <= OUTLINE_RENDER_NAME_MAX_CHARS || OUTLINE_RENDER_TRUNCATED_RE.test(text)) return text;
  return `${text.slice(0, OUTLINE_RENDER_NAME_MAX_CHARS)}… [${label} truncated in outline render: ${text.length} chars exceeds the ${OUTLINE_RENDER_NAME_MAX_CHARS}-char cap]`;
}

/** Format a symbol outline for display / agent context. */
export function formatOutline(symbols: Symbol[]): string {
  if (!symbols.length) return "(no symbols)";
  const shown = symbols.slice(0, OUTLINE_RENDER_ROWS_MAX);
  const lines = shown.map((s) => `${s.line}: ${boundOutlineRenderCell(s.kind, "kind")} ${boundOutlineRenderCell(s.name, "name")}`);
  if (symbols.length > shown.length) lines.push(`  Showing ${shown.length} of ${symbols.length} symbols (${symbols.length - shown.length} more omitted in outline render: exceeds the ${OUTLINE_RENDER_ROWS_MAX}-row cap).`);
  return lines.join("\n");
}
