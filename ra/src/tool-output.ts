// Error-visibility fidelity (P6.4 video lessons).
//
// Claude Code returns ~10k chars head+tail of tool output and the
// middle is cut unrecoverably — a build error printed in the middle
// is simply gone. RA's policy per profile (matrix toolOutput):
//
// 1. Head+tail budget — the model sees the start and the end.
// 2. Error-line extraction — lines matching error patterns (plus a
//    little context) are ALWAYS preserved, even from the cut middle.
// 3. Labelled truncation — the cut is named in-band with the exact
//    omitted line range and the retrieval command.
// 4. Retrievable full output — the unshaped text is stored
//    session-side; `OUTPUT <id> <start>-<end>` returns exact lines.
//
// A cut the model cannot see or undo is a harness bug, not a budget.

export interface ToolOutputPolicy {
  headTailChars: number;
  errorContextLines: number;
}

export interface ShapedToolOutput {
  text: string;
  shaped: boolean;
  /** Store id for OUTPUT retrieval (present when shaped). */
  id?: string;
  totalLines: number;
  omittedLines: number;
  errorLinesKept: number;
}

const ERROR_PATTERNS: RegExp[] = [
  /\b(error|exception|failed|failure|fatal|panic|traceback|denied|timeout|timed out|not found|no such file|segfault|assertion)\b/i,
  /\(fail\)|✗|✘|\bFAIL\b/,
  /^\s+at\s+\S+/,
  /\b[\w./-]+\.(ts|tsx|js|jsx|py|go|rs|gd|java|c|cpp|h):\d+(:\d+)?\b/,
  /\bexit (code )?[1-9]\d*\b/i,
  /^(Error|error|ERROR)[:\s]/,
];

/** Does this line carry error signal that must survive shaping? */
export function isErrorLine(line: string): boolean {
  return ERROR_PATTERNS.some((re) => re.test(line));
}

export interface ToolOutputStoreCaps {
  /** Max stored outputs (oldest evicted first). */
  maxEntries?: number;
  /** Max total stored chars across outputs (oldest evicted first). */
  maxTotalChars?: number;
}

/**
 * Session-side store of full tool outputs, retrievable by line range.
 * Bounded (W2): a long session must not accumulate every tool output
 * forever. Oldest outputs evict first; an evicted id reads as
 * unknown and the OUTPUT verb names the fix (re-run the tool). The
 * newest entry is always kept, even if it alone exceeds the char
 * cap — it is already in memory as the raw tool result.
 */
export class ToolOutputStore {
  private outputs = new Map<string, { lines: string[]; chars: number }>();
  private seq = 0;
  private totalChars = 0;
  private readonly maxEntries: number;
  private readonly maxTotalChars: number;

  constructor(caps: ToolOutputStoreCaps = {}) {
    this.maxEntries = Math.max(1, Math.floor(caps.maxEntries ?? 64));
    this.maxTotalChars = Math.max(1024, Math.floor(caps.maxTotalChars ?? 8_000_000));
  }

  put(text: string): string {
    const id = `out-${++this.seq}`;
    this.outputs.set(id, { lines: text.split("\n"), chars: text.length });
    this.totalChars += text.length;
    while (this.outputs.size > 1 && (this.outputs.size > this.maxEntries || this.totalChars > this.maxTotalChars)) {
      const oldest = this.outputs.keys().next().value as string;
      this.totalChars -= this.outputs.get(oldest)!.chars;
      this.outputs.delete(oldest);
    }
    return id;
  }

  /** Exact lines start..end (1-based, inclusive), or null for unknown/evicted id. */
  get(id: string, start?: number, end?: number): string | null {
    const entry = this.outputs.get(id);
    if (!entry) return null;
    const lines = entry.lines;
    const a = Math.max(1, start ?? 1);
    const b = Math.min(lines.length, end ?? lines.length);
    if (a > b) return "";
    return lines.slice(a - 1, b).map((l, i) => `${a + i}|${l}`).join("\n");
  }

  lineCount(id: string): number | null {
    return this.outputs.get(id)?.lines.length ?? null;
  }

  get size(): number {
    return this.outputs.size;
  }

  /** Total chars currently held (budget evidence for tests/diagnostics). */
  get storedChars(): number {
    return this.totalChars;
  }
}

const MARKER_ALLOWANCE = 600;

/**
 * Shape one tool result under the profile policy. Under budget the
 * text passes through untouched. Over budget: head + labelled cut +
 * preserved error excerpts (with line numbers) + tail. The result
 * stays within budget + marker allowance; a leading "Error:" line is
 * always in the head.
 */
export function shapeToolOutput(raw: string, policy: ToolOutputPolicy, store: ToolOutputStore): ShapedToolOutput {
  const lines = raw.split("\n");
  const totalLines = lines.length;
  if (raw.length <= policy.headTailChars) {
    return { text: raw, shaped: false, totalLines, omittedLines: 0, errorLinesKept: 0 };
  }
  const id = store.put(raw);
  const budget = policy.headTailChars;
  const headBudget = Math.floor(budget * 0.4);
  const tailBudget = Math.floor(budget * 0.4);
  const errorBudget = budget - headBudget - tailBudget;

  // Head: whole lines from the top within headBudget.
  let headEnd = 0;
  let headChars = 0;
  while (headEnd < totalLines && headChars + lines[headEnd]!.length + 1 <= headBudget) {
    headChars += lines[headEnd]!.length + 1;
    headEnd++;
  }
  if (headEnd === 0) headEnd = 1; // always keep line 1 (carries "Error:" when present)

  // Tail: whole lines from the bottom within tailBudget.
  let tailStart = totalLines;
  let tailChars = 0;
  while (tailStart > headEnd && tailChars + lines[tailStart - 1]!.length + 1 <= tailBudget) {
    tailChars += lines[tailStart - 1]!.length + 1;
    tailStart--;
  }

  // Error excerpts from the omitted middle, ± context lines.
  const ctx = Math.max(0, policy.errorContextLines);
  const kept = new Set<number>();
  for (let i = headEnd; i < tailStart; i++) {
    if (!isErrorLine(lines[i]!)) continue;
    for (let j = Math.max(headEnd, i - ctx); j <= Math.min(tailStart - 1, i + ctx); j++) kept.add(j);
  }
  const errorIdx = [...kept].sort((a, b) => a - b);
  const excerpts: string[] = [];
  let errorChars = 0;
  let errorLinesKept = 0;
  let lastIdx = -2;
  for (const i of errorIdx) {
    const rendered = `${i + 1}|${lines[i]}`;
    if (errorChars + rendered.length + 1 > errorBudget && excerpts.length) break;
    if (i > lastIdx + 1 && excerpts.length) excerpts.push("…");
    excerpts.push(rendered);
    errorChars += rendered.length + 1;
    if (isErrorLine(lines[i]!)) errorLinesKept++;
    lastIdx = i;
  }

  const omitted = tailStart - headEnd;
  const marker = `[RA tool-output ${id}: lines ${headEnd + 1}–${tailStart} of ${totalLines} omitted (${omitted} lines). ${errorLinesKept ? `${errorLinesKept} error line(s) preserved below. ` : ""}Retrieve exact lines with: OUTPUT ${id} <start>-<end>]`;
  const parts = [
    lines.slice(0, headEnd).join("\n"),
    marker,
    ...(excerpts.length ? [`[preserved error lines]\n${excerpts.join("\n")}`] : []),
    lines.slice(tailStart).join("\n"),
  ].filter((p) => p.length > 0);
  let text = parts.join("\n");
  if (text.length > budget + MARKER_ALLOWANCE) {
    // Pathological single-line outputs: hard-trim the tail segment.
    text = `${text.slice(0, budget)}\n[RA tool-output ${id}: hard-trimmed; retrieve with OUTPUT ${id} <start>-<end>]`;
  }
  return { text, shaped: true, id, totalLines, omittedLines: omitted, errorLinesKept };
}

/**
 * Error-preserving tail cap for Legion tool workers: keep the last
 * `lines` lines, but error lines from earlier in the output ride
 * along (labelled) instead of vanishing — a failing suite's first
 * error is usually the informative one.
 */
export function errorPreservingTail(text: string, lines = 12, maxChars = 4000): string {
  // W2: line count alone does not bound size — 12 lines can be 12 MB.
  // Cap each rendered line and the total; the cap is labelled.
  const capLine = (l: string): string => (l.length > 400 ? `${l.slice(0, 400)}…[line capped]` : l);
  const ls = text.split("\n");
  if (ls.length <= lines && text.length <= maxChars) return text;
  const tailStart = Math.max(0, ls.length - lines);
  const earlyErrors: string[] = [];
  for (let i = 0; i < tailStart && earlyErrors.length < 6; i++) {
    if (isErrorLine(ls[i]!)) earlyErrors.push(`${i + 1}|${capLine(ls[i]!)}`);
  }
  const head = earlyErrors.length ? `[earlier error lines]\n${earlyErrors.join("\n")}\n…\n` : "…\n";
  let out = `${head}${ls.slice(-lines).map(capLine).join("\n")}`;
  if (out.length > maxChars) {
    const keepHead = Math.min(head.length, Math.floor(maxChars * 0.4));
    out = `${out.slice(0, keepHead)}…[tail capped at ${maxChars} chars]…\n${out.slice(-(maxChars - keepHead))}`;
  }
  return out;
}
