// Non-TTY output guard (P4.5): when stdout/stderr is piped (or NO_COLOR
// is set, or TERM=dumb), ANSI escape sequences are stripped from
// console.log/console.error so piped output stays machine-clean — no
// colour codes in logs, JSON stays parseable, columns stay stable.
// The TUI writes frames via process.stdout.write directly and only runs
// on a TTY, so it is unaffected. Matrix documented in docs/CLI_AUDIT.md.

const ANSI_RE = /\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[()][0-9A-B]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

export interface StreamLike {
  isTTY?: boolean;
}

/** Should output to this stream be stripped of ANSI escapes? */
export function shouldStripAnsi(
  stream: StreamLike,
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>,
): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return true;
  if (env.TERM === "dumb") return true;
  return !stream.isTTY;
}

function stripArgs(args: unknown[]): unknown[] {
  return args.map((a) => (typeof a === "string" ? stripAnsi(a) : a));
}

let logWrapped = false;
let errorWrapped = false;

function wrapLog(): void {
  if (logWrapped) return;
  logWrapped = true;
  const origLog = console.log.bind(console);
  console.log = (...args: unknown[]) => origLog(...stripArgs(args));
}

function wrapError(): void {
  if (errorWrapped) return;
  errorWrapped = true;
  const origError = console.error.bind(console);
  console.error = (...args: unknown[]) => origError(...stripArgs(args));
}

/**
 * Wrap console.log/console.error once, at CLI start, so every command
 * inherits the non-TTY contract without per-command plumbing.
 */
export function installNonTtyGuard(): void {
  if (shouldStripAnsi(process.stdout)) wrapLog();
  if (shouldStripAnsi(process.stderr)) wrapError();
}

/**
 * Explicit --no-color (P5.4): strip ANSI on BOTH streams even on a
 * TTY, beyond the NO_COLOR env / non-TTY rules. Idempotent.
 */
export function forceNoColor(): void {
  wrapLog();
  wrapError();
}

/** Test seam: has the no-colour wrap been applied to both streams? */
export function noColorForced(): boolean {
  return logWrapped && errorWrapped;
}

// --- Help rewrap (P12.5 slice 23) -------------------------------------
// `--help` / `ra help <cmd>` used to print fixed lines up to 356 chars
// (global) and 1,669 chars (bench notes), leaving the terminal to
// hard-wrap mid-token at narrow widths. Now help rewraps to the
// terminal width. Contract: piped output is byte-identical to before
// (greppable, test-pinned) unless the user explicitly sets COLUMNS;
// only a TTY's own width or an explicit COLUMNS triggers rewrap.
// Words are never broken — a token longer than the width (URL, flag
// list item) stays whole on its own line and may exceed the width.

export interface WidthStreamLike {
  isTTY?: boolean;
  columns?: number;
}

/** Widest help ever gets, however wide the terminal (readability cap). */
export const HELP_MAX_WIDTH = 120;
/** Narrowest rewrap target; below this, indent would eat the text. */
export const HELP_MIN_WIDTH = 20;

function saneWidth(n: number): number | undefined {
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.min(HELP_MAX_WIDTH, Math.max(HELP_MIN_WIDTH, Math.floor(n)));
}

/**
 * Effective help width for a stream, or undefined for "do not rewrap".
 * A TTY reports its own columns; a pipe reports nothing unless the
 * user explicitly exported COLUMNS (opt-in, standard shell convention).
 * Invalid values (0, negative, non-numeric) mean no rewrap, never a crash.
 */
export function terminalWidth(
  stream: WidthStreamLike = process.stdout,
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>,
): number | undefined {
  if (stream.isTTY && typeof stream.columns === "number") {
    const w = saneWidth(stream.columns);
    if (w !== undefined) return w;
  }
  if (env.COLUMNS !== undefined && /^\d+$/.test(env.COLUMNS.trim())) {
    return saneWidth(Number(env.COLUMNS.trim()));
  }
  return undefined;
}

function visibleLength(text: string): number {
  return [...stripAnsi(text)].length;
}

function wrapLine(line: string, width: number): string[] {
  if (line.trim() === "" || visibleLength(line) <= width) return [line];
  const rawIndent = line.length - line.trimStart().length;
  // A deep indent is a description column (bench continuations sit at
  // col 29): at narrow widths keeping it would leave a sliver of text,
  // so reflow those lines from a shallow indent instead.
  const indent = rawIndent <= Math.floor(width / 3) ? rawIndent : 2;
  const label = /^([A-Za-z][\w ]*:)\s/.exec(line.trimStart());
  const hanging = label
    ? Math.min(label[1]!.length + 1, Math.floor(width / 2))
    : Math.min(indent === 0 ? 0 : indent + 4, Math.floor(width / 2));
  // Pieces: whitespace-separated words, further breakable after each
  // "|" so pipe lists (list|show|fork|...) reflow instead of overflowing
  // as one mega-token. Continuation pieces join without a space, so the
  // original token text is preserved exactly.
  const pieces: Array<{ text: string; spaceBefore: boolean }> = [];
  for (const word of line.trim().split(/\s+/)) {
    const parts = word.split(/(?<=\|)/).filter((part) => part !== "");
    parts.forEach((part, i) => pieces.push({ text: part, spaceBefore: i === 0 }));
  }
  const out: string[] = [];
  let prefix = " ".repeat(indent);
  let current = prefix;
  for (const piece of pieces) {
    const joiner = current === prefix || !piece.spaceBefore ? "" : " ";
    const candidate = current + joiner + piece.text;
    if (visibleLength(candidate) <= width) {
      current = candidate;
    } else if (current === prefix) {
      // Lone piece wider than the indent allows: shrink the indent so
      // the piece itself fits when it can; a piece wider than the whole
      // width stays whole and overflows honestly (never broken).
      const room = Math.max(0, width - visibleLength(piece.text));
      prefix = " ".repeat(Math.min(prefix.length, room));
      current = prefix + piece.text;
    } else {
      out.push(current);
      prefix = " ".repeat(hanging);
      const room = Math.max(0, width - visibleLength(piece.text));
      if (prefix.length > room) prefix = " ".repeat(room);
      current = prefix + piece.text;
    }
  }
  out.push(current);
  return out;
}

/**
 * Rewrap help text to `width` columns. Lines that already fit are kept
 * verbatim (column alignment survives at wide widths); only over-long
 * lines reflow, with a hanging indent, tokens intact and in order.
 * No width (piped, unknown) returns the text unchanged.
 */
export function wrapHelpText(text: string, width: number | undefined): string {
  if (width === undefined || !Number.isFinite(width) || width < 1) return text;
  const w = Math.floor(width);
  return text.split("\n").flatMap((line) => wrapLine(line, w)).join("\n");
}
