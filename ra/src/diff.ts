// Line-based diff — a minimal unified diff for the TUI diff viewer.

export interface DiffLine {
  type: "context" | "add" | "remove";
  text: string;
}

/**
 * Cap on the LCS table size (middle line-count product), matching the
 * checkpoint/board-undo precedent (CHECKPOINT_DIFF_MAX_LINE_PRODUCT).
 * Above it diffLines degrades to a coarse remove-all/add-all middle
 * instead of allocating a quadratic table.
 */
export const DIFF_MAX_LINE_PRODUCT = 4_000_000;

/**
 * Compute a simple line diff between two texts (LCS-based).
 *
 * Hostile-size bound (W1-m): callers feed whole files (approval
 * preview old/new, tribunal baseline/after) with no line cap, and the
 * raw LCS table is O(n·m) memory — an 8k×8k-line pair cost ~0.5 GB
 * RSS and a 20k-line pair OOMs before the approval prompt renders.
 * Common prefix/suffix lines are trimmed first (exact: LCS length and
 * add/remove counts are preserved, so a huge file with a small edit
 * diffs in linear time). If the remaining middle still exceeds
 * DIFF_MAX_LINE_PRODUCT, the middle degrades to remove-all/add-all:
 * still a valid old→new transform in O(n+m), with add/remove counts
 * an upper bound in that regime only. Callers needing exact counts
 * above the cap already refuse/null upstream (checkpoint, board-undo).
 */
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = oldText.split("\n");
  const b = newText.split("\n");

  let start = 0;
  const maxStart = Math.min(a.length, b.length);
  while (start < maxStart && a[start] === b[start]) start++;
  let aEnd = a.length;
  let bEnd = b.length;
  while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd--;
    bEnd--;
  }

  const out: DiffLine[] = [];
  for (let k = 0; k < start; k++) out.push({ type: "context", text: a[k]! });

  const n = aEnd - start;
  const m = bEnd - start;
  if (n * m > DIFF_MAX_LINE_PRODUCT) {
    for (let k = start; k < aEnd; k++) out.push({ type: "remove", text: a[k]! });
    for (let k = start; k < bEnd; k++) out.push({ type: "add", text: b[k]! });
  } else {
    // LCS table over the trimmed middle only.
    const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = a[start + i] === b[start + j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) {
        out.push({ type: "context", text: a[start + i]! });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out.push({ type: "remove", text: a[start + i]! });
        i++;
      } else {
        out.push({ type: "add", text: b[start + j]! });
        j++;
      }
    }
    while (i < n) out.push({ type: "remove", text: a[start + i++]! });
    while (j < m) out.push({ type: "add", text: b[start + j++]! });
  }

  for (let k = aEnd; k < a.length; k++) out.push({ type: "context", text: a[k]! });
  return out;
}


/** W1-m render bounds (PROVISIONAL, 2026-12-22): the numbered/styled
 *  renderers capped rendered line COUNT (400) but echoed each line's
 *  text whole, so 400 x 100K-char lines rendered 39,904,423 chars and
 *  a 1MB minified-line edit built a 2,000,029-char approval preview;
 *  formatDiff capped neither rows nor text (100 x 100K = 10,000,299).
 *  Line-text cap 2,048 mirrors prior prose render caps; formatDiff
 *  row cap 1,000 mirrors the table/session render caps. Truncation/
 *  omission named, normal diffs byte-identical, already-marked lines
 *  un-re-truncated, stored/file data untouched. Side-by-side already
 *  slices cells to 38 chars and is unchanged. */
export const DIFF_RENDER_LINE_MAX_CHARS = 2_048;
export const DIFF_RENDER_ROWS_MAX = 1_000;
const DIFF_RENDER_TRUNCATED_RE = /… \[[^\]]*truncated[^\]]*\]$/;
function boundDiffLineText(text: string): string {
  if (typeof text !== "string") text = String(text ?? "");
  if (text.length <= DIFF_RENDER_LINE_MAX_CHARS) return text;
  if (text.length <= DIFF_RENDER_LINE_MAX_CHARS + 128 && DIFF_RENDER_TRUNCATED_RE.test(text)) return text;
  return `${text.slice(0, DIFF_RENDER_LINE_MAX_CHARS)}… [line truncated in diff render: ${text.length} chars exceeds the ${DIFF_RENDER_LINE_MAX_CHARS}-char cap]`;
}

/** Render a diff with +/- prefixes. */
export function formatDiff(lines: DiffLine[]): string {
  const shown = lines.slice(0, DIFF_RENDER_ROWS_MAX);
  const out = shown.map((l) => {
    const text = boundDiffLineText(l.text);
    return l.type === "add" ? `+ ${text}` : l.type === "remove" ? `- ${text}` : `  ${text}`;
  });
  if (lines.length > shown.length) out.push(`Showing ${shown.length} of ${lines.length} diff lines (${lines.length - shown.length} more omitted in diff render: exceeds the ${DIFF_RENDER_ROWS_MAX}-row cap).`);
  return out.join("\n");
}

export interface DiffStyle {
  add: (s: string) => string;
  remove: (s: string) => string;
  context: (s: string) => string;
  hunk: (s: string) => string;
}

/** Group diff lines into hunks with @@ headers (context padding, pure). */
export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export function intoHunks(lines: DiffLine[], context = 3): DiffHunk[] {
  const interesting = lines.map((l, i) => (l.type === "context" ? -1 : i)).filter((i) => i >= 0);
  if (!interesting.length) return [];
  const keep = new Set<number>();
  for (const i of interesting) {
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep.add(k);
  }
  const sorted = [...keep].sort((a, b) => a - b);
  const hunks: DiffHunk[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  let oldLn = 1, newLn = 1;
  // walk to compute starting line numbers for the first hunk
  for (let i = 0; i < start; i++) {
    if (lines[i].type === "remove") oldLn++;
    else if (lines[i].type === "add") newLn++;
    else { oldLn++; newLn++; }
  }
  let hOld = oldLn, hNew = newLn;
  const flush = (end: number) => {
    const slice = lines.slice(start, end + 1);
    const oldCount = slice.filter((l) => l.type !== "add").length;
    const newCount = slice.filter((l) => l.type !== "remove").length;
    hunks.push({ header: `@@ -${hOld},${oldCount} +${hNew},${newCount} @@`, lines: slice });
    // advance counters over the flushed hunk
    for (const l of slice) {
      if (l.type === "remove") oldLn++;
      else if (l.type === "add") newLn++;
      else { oldLn++; newLn++; }
    }
  };
  for (const i of sorted) {
    if (i > prev + 1) {
      flush(prev);
      start = i;
      hOld = oldLn; hNew = newLn;
    }
    prev = i;
  }
  flush(prev);
  return hunks;
}

/** ANSI-styled unified diff for the TUI (ra.76 diff viewer). */
export function renderDiffStyled(lines: DiffLine[], style: DiffStyle, maxLines = 400): string[] {
  const out: string[] = [];
  for (const hunk of intoHunks(lines)) {
    if (out.length >= maxLines) { out.push(style.hunk("… diff truncated")); break; }
    out.push(style.hunk(hunk.header));
    for (const l of hunk.lines) {
      if (out.length >= maxLines) { out.push(style.hunk("… diff truncated")); break; }
      const text = boundDiffLineText(l.text);
      if (l.type === "add") out.push(style.add(`+ ${text}`));
      else if (l.type === "remove") out.push(style.remove(`- ${text}`));
      else out.push(style.context(`  ${text}`));
    }
  }
  return out;
}

export interface NumberedDiffOptions {
  /** Context lines kept around each change (default 3). */
  context?: number;
  /** Hard cap on rendered lines (default 400). */
  maxLines?: number;
  /** "stacked" (unified, default) or "side-by-side". */
  style?: "stacked" | "side-by-side";
}

/**
 * Render a diff with old/new line numbers and hunk context (P8 W4
 * polish + W1-B3 review previews). Stacked:
 *   @@ -3,4 +3,5 @@
 *      3   3   context
 *      4     - removed
 *          4 + added
 * Side-by-side pairs removed/added runs in two columns.
 */
export function formatDiffWithLines(lines: DiffLine[], opts: NumberedDiffOptions = {}): string {
  const maxLines = opts.maxLines ?? 400;
  if (opts.style === "side-by-side") return formatDiffSideBySide(lines, maxLines);
  const hunks = intoHunks(lines, opts.context ?? 3);
  if (!hunks.length) return "(no changes)";
  const out: string[] = [];
  // Line numbers must track the full diff, not the hunk slice: walk
  // the whole line list once, numbering as we go, and emit only hunk
  // members. Hunk headers carry their own start numbers.
  const inHunk = new Set<DiffLine>();
  for (const h of hunks) for (const l of h.lines) inHunk.add(l);
  let oldLn = 1;
  let newLn = 1;
  let hunkIdx = 0;
  let pendingHeader: string | null = hunks[0]?.header ?? null;
  const width = String(Math.max(oldLn + lines.length, newLn + lines.length)).length;
  const num = (n: number | null) => (n === null ? " ".repeat(width) : String(n).padStart(width));
  for (const l of lines) {
    const member = inHunk.has(l);
    if (member && pendingHeader !== null) {
      if (out.length >= maxLines) { out.push("… diff truncated"); return out.join("\n"); }
      out.push(pendingHeader);
      hunkIdx++;
      pendingHeader = hunks[hunkIdx]?.header ?? null;
    }
    if (l.type === "remove") {
      if (member) out.push(`${num(oldLn)} ${num(null)} - ${boundDiffLineText(l.text)}`);
      oldLn++;
    } else if (l.type === "add") {
      if (member) out.push(`${num(null)} ${num(newLn)} + ${boundDiffLineText(l.text)}`);
      newLn++;
    } else {
      if (member) out.push(`${num(oldLn)} ${num(newLn)}   ${boundDiffLineText(l.text)}`);
      oldLn++; newLn++;
    }
    if (out.length >= maxLines) { out.push("… diff truncated"); return out.join("\n"); }
  }
  return out.join("\n");
}

function formatDiffSideBySide(lines: DiffLine[], maxLines: number): string {
  const out: string[] = [];
  let oldLn = 1;
  let newLn = 1;
  let i = 0;
  const colW = 38;
  const cell = (n: number | null, sign: string, text: string) =>
    `${n === null ? "    " : String(n).padStart(4)} ${sign} ${text}`.slice(0, colW).padEnd(colW);
  while (i < lines.length) {
    const l = lines[i]!;
    if (l.type === "context") {
      out.push(`${cell(oldLn, " ", l.text)} │ ${cell(newLn, " ", l.text)}`);
      oldLn++; newLn++; i++;
    } else {
      const removed: DiffLine[] = [];
      const added: DiffLine[] = [];
      while (i < lines.length && lines[i]!.type === "remove") removed.push(lines[i++]!);
      while (i < lines.length && lines[i]!.type === "add") added.push(lines[i++]!);
      const rows = Math.max(removed.length, added.length);
      for (let r = 0; r < rows; r++) {
        const left = removed[r] ? cell(oldLn++, "-", removed[r]!.text) : " ".repeat(colW);
        const right = added[r] ? cell(newLn++, "+", added[r]!.text) : "";
        out.push(`${left} │ ${right}`.trimEnd());
      }
    }
    if (out.length >= maxLines) { out.push("… diff truncated"); break; }
  }
  return out.length ? out.join("\n") : "(no changes)";
}

/** Summary counts for chips and board cards. */
export function diffStats(lines: DiffLine[]): { added: number; removed: number } {
  return {
    added: lines.filter((l) => l.type === "add").length,
    removed: lines.filter((l) => l.type === "remove").length,
  };
}
