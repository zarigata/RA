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
function boundTableCell(cell: string): string {
  if (typeof cell !== "string") cell = String(cell ?? "");
  if (cell.length <= TABLE_RENDER_CELL_MAX_CHARS) return cell;
  if (cell.length <= TABLE_RENDER_CELL_MAX_CHARS + 128 && TABLE_RENDER_TRUNCATED_RE.test(cell)) return cell;
  return `${cell.slice(0, TABLE_RENDER_CELL_MAX_CHARS)}… [cell truncated in table render: ${cell.length} chars exceeds the ${TABLE_RENDER_CELL_MAX_CHARS}-char cap]`;
}

/** Render rows as aligned columns with a header row. */
export function formatTable(headers: string[], rows: string[][]): string {
  const cols = Math.min(headers.length, TABLE_RENDER_COLS_MAX);
  const shownHeaders = headers.slice(0, cols).map(boundTableCell);
  const shown = rows.slice(0, TABLE_RENDER_ROWS_MAX).map((r) => Array.from({ length: cols }, (_, i) => boundTableCell(r[i] ?? "")));
  const widths = shownHeaders.map((h, i) => Math.max(h.length, ...shown.map((r) => r[i]!.length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i]!)).join("  ").trimEnd();
  const lines = [line(shownHeaders), ...shown.map(line)];
  if (rows.length > shown.length) lines.push(`Showing ${shown.length} of ${rows.length} rows (${rows.length - shown.length} more omitted in table render: exceeds the ${TABLE_RENDER_ROWS_MAX}-row cap).`);
  if (headers.length > cols) lines.push(`Showing ${cols} of ${headers.length} columns (${headers.length - cols} more omitted in table render: exceeds the ${TABLE_RENDER_COLS_MAX}-column cap).`);
  return lines.join("\n");
}
