// tui/markdown.ts — terminal markdown rendering (pure, testable).
// Converts a subset of markdown into styled plain text lines.

export interface MdStyle {
  accent: (s: string) => string;
  muted: (s: string) => string;
  strong: (s: string) => string;
  error: (s: string) => string;
}

export const defaultMdStyle: MdStyle = {
  accent: (s) => `\x1b[36m${s}\x1b[0m`,
  muted: (s) => `\x1b[2m${s}\x1b[0m`,
  strong: (s) => `\x1b[1m${s}\x1b[0m`,
  error: (s) => `\x1b[31m${s}\x1b[0m`,
};

/** Render bounds (W1-m residual, 2026-12-22; PROVISIONAL): heading/
 *  list/quote lines echoed model text unwrapped (100 x 10K-char list
 *  items = 1,001,399 chars at width 100), code-fence lang echoed
 *  whole, width 1e6 amplified a code block to 2,000,029 chars and
 *  negative width threw in repeat, tables took unbounded rows/cols
 *  (1,000 cols = 38,009 chars), hostile shapes threw. Width clamps
 *  to [10, 512], every line type wraps to width (total lines stay
 *  proportional to input — scrollback is legitimate), table rows
 *  cap 200 / cols 32 with omission named, normal output identical. */
export const MD_WIDTH_MAX = 512;
export const MD_TABLE_ROWS_MAX = 200;
export const MD_TABLE_COLS_MAX = 32;
const clampMdWidth = (w: unknown, fallback = 100): number =>
  typeof w === "number" && Number.isFinite(w)
    ? Math.min(MD_WIDTH_MAX, Math.max(10, Math.floor(w)))
    : fallback;
const mdStr = (v: unknown): string => (typeof v === "string" ? v : "");

/** Entry bounds (W1-m delegate beyond tui/history, PROVISIONAL):
 *  render bounds above capped widths/shapes, but entry delegates
 *  still leaked: a partial style object (only accent checked) or a
 *  throwing getter raw-threw, junk style returns coerced to
 *  "[object Object]", model text echoed ANSI/OSC/control sequences
 *  verbatim into the terminal (OSC-8 links, CSI clear, BEL, NUL —
 *  incl. inside code fences), and renderTable split/validated every
 *  row before its 200-row cap (200k rows scanned to show 200).
 *  Now: each style fn is validated/wrapped alone (junk/throwing/
 *  non-string return degrades to default or plain text), source
 *  escape/control sequences are stripped before rendering (newline/
 *  tab survive; wrap/truncateVisible stay ANSI-aware for already-
 *  styled strings), table scan stops at the row cap with the
 *  omission count taken from the array length, cells are pre-cut
 *  before width math (display already truncates to <=28). Valid
 *  markdown + valid style render byte-identical. */
export const MD_CELL_MAX_CHARS = 1024;
const stripMdControls = (s: string): string =>
  s
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-Z\\-_]/g, "")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, " ");
function safeStyle(st: unknown): MdStyle {
  const pick = (key: keyof MdStyle): ((s: string) => string) => {
    let fn: unknown;
    try { fn = (st as Record<string, unknown> | null)?.[key]; } catch { fn = undefined; }
    const use = typeof fn === "function" ? (fn as (s: string) => unknown) : defaultMdStyle[key];
    return (s: string) => {
      try {
        const r = use(s);
        return typeof r === "string" ? r : s;
      } catch { return s; }
    };
  };
  return { accent: pick("accent"), muted: pick("muted"), strong: pick("strong"), error: pick("error") };
}

function inline(s: string, st: MdStyle): string {
  let out = s;
  out = out.replace(/`([^`]+)`/g, (_, c) => st.accent(c));
  out = out.replace(/\*\*([^*]+)\*\*/g, (_, c) => st.strong(c));
  out = out.replace(/(^|\s)\*([^*\n]+)\*/g, (_, pre, c) => pre + st.muted(c));
  return out;
}

/**
 * Render markdown to lines. Fenced code blocks become bordered dim boxes;
 * headings get an accent underline; lists use · bullets; blockquotes dim.
 */
export function renderMarkdown(md: string, st: MdStyle = defaultMdStyle, width = 100): string[] {
  width = clampMdWidth(width);
  st = safeStyle(st);
  const lines: string[] = [];
  const src = stripMdControls(mdStr(md).replace(/\r\n?/g, "\n")).split("\n");
  let inCode = false;
  let codeLang = "";
  let code: string[] = [];
  const flushCode = () => {
    if (!code.length && !inCode) return;
    const inner = code.slice(0, 40);
    lines.push(st.muted(`╭─${codeLang ? ` ${codeLang} ` : ""}${"─".repeat(Math.max(4, width - codeLang.length - 4))}`));
    for (const l of inner) {
      for (const chunk of wrap(l, width - 4)) lines.push(st.muted(`│ ${chunk}`));
    }
    if (code.length > inner.length) lines.push(st.muted(`│ … +${code.length - inner.length} lines`));
    lines.push(st.muted(`╰${"─".repeat(width - 2)}`));
    code = [];
    codeLang = "";
  };
  for (let idx = 0; idx < src.length; idx++) {
    const raw = src[idx];
    if (/^```/.test(raw.trim())) {
      if (inCode) { inCode = false; flushCode(); }
      else {
        inCode = true;
        const lang = raw.trim().slice(3).trim();
        codeLang = lang.length > 32 ? `${lang.slice(0, 32)}… [truncated in render: ${lang.length} chars total]` : lang;
      }
      continue;
    }
    if (inCode) { code.push(raw); continue; }
    const line = raw.trimEnd();
    // GFM table: a | row whose next line is a |---|---| separator.
    if (line.includes("|") && idx + 1 < src.length && /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(src[idx + 1]) && src[idx + 1].includes("-") && src[idx + 1].includes("|")) {
      const rows: string[] = [];
      let j = idx;
      while (j < src.length && src[j].includes("|") && src[j].trim()) { rows.push(src[j]); j++; }
      const table = renderTable(rows, st, width);
      if (table) {
        lines.push(...table);
        idx = j - 1;
        continue;
      }
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      const level = h[1].length;
      const text = inline(h[2], st);
      for (const chunk of wrap(text, width)) lines.push(level <= 2 ? st.strong(chunk) : st.accent(chunk));
      if (level <= 2) lines.push(st.muted("─".repeat(Math.min(width, text.length + 2))));
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const chunks = wrap(inline(line.replace(/^\s*[-*]\s+/, ""), st), width - 4);
      chunks.forEach((c, i) => lines.push(i === 0 ? `  ${st.accent("·")} ${c}` : `    ${c}`));
      continue;
    }
    const num = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
    if (num) {
      const label = num[1].length > 9 ? `${num[1].slice(0, 9)}…` : num[1];
      const chunks = wrap(inline(num[2], st), width - 4 - label.length);
      chunks.forEach((c, i) => lines.push(i === 0 ? `  ${st.accent(label + ".")} ${c}` : `    ${c}`));
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      for (const chunk of wrap(inline(line.replace(/^\s*>\s?/, ""), st), width - 2)) lines.push(st.muted(`│ ${chunk}`));
      continue;
    }
    if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(line)) { lines.push(st.muted("─".repeat(Math.min(width, 40)))); continue; }
    if (!line.trim()) { lines.push(""); continue; }
    for (const chunk of wrap(inline(line, st), width)) lines.push(chunk);
  }
  if (inCode) flushCode();
  return lines;
}

/**
 * Render a markdown table row block: header, separator, and data rows with
 * aligned columns and a dim border (pure). Returns null when the lines are
 * not a GFM table.
 */
export function renderTable(rows: string[], st: MdStyle = defaultMdStyle, width: number): string[] | null {
  if (!Array.isArray(rows)) return null;
  let totalRows = 0;
  try { totalRows = rows.length; } catch { return null; }
  if (!Number.isFinite(totalRows) || totalRows < 2) return null;
  st = safeStyle(st);
  width = clampMdWidth(width);
  // Scan only what can render (header + separator + capped body);
  // rows past the cap are counted for the omission note, not split.
  const scanned: string[] = [];
  for (let i = 0; i < Math.min(totalRows, MD_TABLE_ROWS_MAX + 2); i++) {
    let r: unknown;
    try { r = rows[i]; } catch { return null; }
    if (typeof r !== "string") return null;
    scanned.push(r);
  }
  const cells = scanned.map((r) =>
    stripMdControls(r).replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|")
      .map((c) => c.trim().slice(0, MD_CELL_MAX_CHARS)));
  if (!cells.every((c) => c.length === cells[0].length && c.length > 0)) return null;
  if (!cells[1].every((c) => /^:?-{2,}:?$/.test(c))) return null;
  const totalCols = cells[0].length;
  const cols = Math.min(totalCols, MD_TABLE_COLS_MAX);
  const allBodyCount = totalRows - 1;
  const body = [cells[0], ...cells.slice(2)].slice(0, MD_TABLE_ROWS_MAX + 1).map((r) => r.slice(0, cols));
  const sizes = Array.from({ length: cols }, (_, i) =>
    Math.min(28, body.reduce((m, r) => Math.max(m, visibleWidth(r[i])), 0)));
  const total = sizes.reduce((a, b) => a + b, 0) + (cols + 1) * 3 - 2;
  const scale = total > width ? width / total : 1;
  const w = sizes.map((s) => Math.max(3, Math.floor(s * scale)));
  const fmt = (r: string[], cell: (s: string) => string) => {
    const pad = (s: string, size: number) => {
      const v = visibleWidth(s);
      return v >= size ? truncateVisible(s, size) : s + " ".repeat(size - v);
    };
    return `│ ${r.map((c, i) => pad(cell(c), w[i])).join(" │ ")} │`;
  };
  const top = `┌${w.map((size) => "─".repeat(size + 2)).join("┬")}┐`;
  const mid = `├${w.map((size) => "─".repeat(size + 2)).join("┼")}┤`;
  const bot = `└${w.map((size) => "─".repeat(size + 2)).join("┴")}┘`;
  const out = [
    top,
    fmt(body[0], (s) => st.strong(s)),
    mid,
    ...body.slice(1).map((r) => fmt(r, (s) => s)),
    bot,
  ];
  if (allBodyCount > body.length) out.push(`… [+${allBodyCount - body.length} more table rows omitted in render]`);
  if (totalCols > cols) out.push(`… [+${totalCols - cols} more table columns omitted in render]`);
  return out;
}

/** Word wrap aware of existing ANSI sequences (never splits inside one). */
export function wrap(s: string, width: number): string[] {
  s = mdStr(s);
  width = clampMdWidth(width, 10);
  const out: string[] = [];
  let line = "";
  let visible = 0;
  let i = 0;
  // Hard-split single tokens longer than the width (a 10K-char word
  // otherwise echoes whole on one line, defeating the wrap bound).
  const splitLong = (tok: string): string[] => {
    if (/^\s+$/.test(tok) || visibleWidth(tok) <= width) return [tok];
    const parts: string[] = [];
    let cur = "", vis = 0, i = 0;
    while (i < tok.length) {
      const m = /^\x1b\[[0-9;?]*[a-zA-Z]/.exec(tok.slice(i));
      if (m) { cur += m[0]; i += m[0].length; continue; }
      const cp = String.fromCodePoint(tok.codePointAt(i)!);
      if (vis >= width) { parts.push(cur); cur = ""; vis = 0; }
      cur += cp; vis++; i += cp.length;
    }
    if (cur) parts.push(cur);
    return parts;
  };
  const tokens = s.split(/(\s+)/).flatMap(splitLong);
  for (const tok of tokens) {
    const vis = visibleWidth(tok);
    if (visible + vis > width && line.trim()) {
      out.push(line.trimEnd());
      line = ""; visible = 0;
      if (/^\s+$/.test(tok)) continue;
    }
    line += tok;
    visible += vis;
    i++;
  }
  if (line.trim()) out.push(line.trimEnd());
  return out.length ? out : [""];
}

/** Visible width, ignoring ANSI escape sequences (pure).
 * Counts Unicode code points instead of UTF-16 code units so Egyptian
 * hieroglyphs and other non-BMP symbols do not add phantom columns.
 */
export function visibleWidth(s: string): number {
  return Array.from(mdStr(s).replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "")).length;
}

/** Truncate to visible width without splitting a Unicode code point. */
export function truncateVisible(s: string, width: number): string {
  s = mdStr(s);
  // Width is a terminal column count: clamp hostile values so a huge
  // width cannot wave a mega-field through whole, NaN/negative cut all.
  width = typeof width === "number" && Number.isFinite(width)
    ? Math.min(1024, Math.max(0, Math.floor(width))) : 0;
  if (width === 0) return "";
  if (visibleWidth(s) <= width) return s;
  let out = "";
  let visible = 0;
  let i = 0;
  while (i < s.length) {
    const m = /^\x1b\[[0-9;?]*[a-zA-Z]/.exec(s.slice(i));
    if (m) { out += m[0]; i += m[0].length; continue; }
    // The ellipsis REPLACES the code point at the cut, so the result never
    // exceeds the width budget (width-1 content + 1 ellipsis = width).
    if (visible >= width - 1) { out = out.replace(/ $/, "") + "…"; break; }
    const cp = String.fromCodePoint(s.codePointAt(i)!);
    out += cp;
    visible++;
    i += cp.length;
  }
  return out;
}
