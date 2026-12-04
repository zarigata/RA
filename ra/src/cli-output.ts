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

let installed = false;

/**
 * Wrap console.log/console.error once, at CLI start, so every command
 * inherits the non-TTY contract without per-command plumbing.
 */
export function installNonTtyGuard(): void {
  if (installed) return;
  installed = true;
  if (shouldStripAnsi(process.stdout)) {
    const origLog = console.log.bind(console);
    console.log = (...args: unknown[]) => origLog(...stripArgs(args));
  }
  if (shouldStripAnsi(process.stderr)) {
    const origError = console.error.bind(console);
    console.error = (...args: unknown[]) => origError(...stripArgs(args));
  }
}
