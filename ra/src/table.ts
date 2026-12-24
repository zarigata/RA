// Aligned text tables (P8 W1 polish): one helper so every RA table
// aligns columns the same way (ink/stone/brass terminal language).

/** W1-m render bounds (PROVISIONAL, 2026-12-21): formatTable padded
 *  every row to the widest cell, so one 100K-char cell among 1,000
 *  rows rendered 100,107,006 chars (quadratic padding), a 1M-char
 *  header rendered whole, and rows/columns were uncapped. Cell cap
 *  2,048 mirrors prior prose render caps; row cap 1,000 mirrors
 *  SESSION_PAGE_LIMIT_MAX so the sole caller (session list, already
 *  cell/row bounded) stays byte-identical; column cap 32 is far
 *  above any real RA table. Truncation/omission named, normal
 *  tables byte-identical, already-marked cells (caller-bounded,
 *  e.g. session cwd at 2,048 + marker) un-re-truncated. */
export const TABLE_RENDER_CELL_MAX_CHARS = 2_048;
export const TABLE_RENDER_ROWS_MAX = 1_000;
export const TABLE_RENDER_COLS_MAX = 32;
const TABLE_RENDER_TRUNCATED_RE = /… \[[^\]]*truncated[^\]]*\]$/;
function boundTableCell(cell: unknown): string {
  // Direct-entry bounds (W1-m, PROVISIONAL 2026-12-24): a foreign
  // cell/header ran its toString (String(cell)); only strings and
  // primitive number/boolean (pinned legacy coercion, no foreign
  // code) render, everything else is an empty cell.
  if (typeof cell === "number" || typeof cell === "boolean") cell = String(cell);
  if (typeof cell !== "string") return "";
  if (cell.length <= TABLE_RENDER_CELL_MAX_CHARS) return cell;
  if (cell.length <= TABLE_RENDER_CELL_MAX_CHARS + 128 && TABLE_RENDER_TRUNCATED_RE.test(cell)) return cell;
  return `${cell.slice(0, TABLE_RENDER_CELL_MAX_CHARS)}… [cell truncated in table render: ${cell.length} chars exceeds the ${TABLE_RENDER_CELL_MAX_CHARS}-char cap]`;
}

// Element-isolated snapshot reads: junk headers/rows/row entries
// raw-threw and throwing getters/proxy traps escaped. A hostile
// element becomes empty; a hostile container reads as empty; the
// declared length (when safely readable) still names omissions.
function safeArrayLength(value: unknown): number {
  try {
    if (!Array.isArray(value)) return 0;
    const n = value.length;
    return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch { return 0; }
}
function safeElement(value: unknown, index: number): unknown {
  try { return Array.isArray(value) ? value[index] : undefined; } catch { return undefined; }
}

/** Render rows as aligned columns with a header row. */
export function formatTable(headers: string[], rows: string[][]): string {
  const headerCount = safeArrayLength(headers);
  const rowCount = safeArrayLength(rows);
  const cols = Math.min(headerCount, TABLE_RENDER_COLS_MAX);
  const shownHeaders = Array.from({ length: cols }, (_, i) => boundTableCell(safeElement(headers, i)));
  const shownCount = Math.min(rowCount, TABLE_RENDER_ROWS_MAX);
  const shown = Array.from({ length: shownCount }, (_, r) => {
    const row = safeElement(rows, r);
    return Array.from({ length: cols }, (_, i) => boundTableCell(safeElement(row, i)));
  });
  const widths = shownHeaders.map((h, i) => Math.max(h.length, ...shown.map((r) => r[i]!.length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i]!)).join("  ").trimEnd();
  const lines = [line(shownHeaders), ...shown.map(line)];
  if (rowCount > shown.length) lines.push(`Showing ${shown.length} of ${rowCount} rows (${rowCount - shown.length} more omitted in table render: exceeds the ${TABLE_RENDER_ROWS_MAX}-row cap).`);
  if (headerCount > cols) lines.push(`Showing ${cols} of ${headerCount} columns (${headerCount - cols} more omitted in table render: exceeds the ${TABLE_RENDER_COLS_MAX}-column cap).`);
  return lines.join("\n");
}
