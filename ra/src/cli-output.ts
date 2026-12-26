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

/* W1-m render bounds (PROVISIONAL): cli.ts inline listings (team
 * boards/mail, trusted workspaces, auth providers) rendered disk/
 * config rows whole and uncapped — a hostile store could emit
 * unbounded output. Identifier 512 / rows 100 (mail 200) mirror
 * prior W1-m caps; truncation/omission named, normal output
 * byte-identical, --json payloads untouched. */
export const CLI_LIST_ROWS_MAX = 100;
export const CLI_MAIL_ROWS_MAX = 200;
function boundCliField(v: unknown, label: string, surface: string, cap = 512): string {
  const str = typeof v === "string" ? v : v == null ? "" : String(v);
  return str.length <= cap ? str : `${str.slice(0, cap)}… [${label} truncated in ${surface} render: ${str.length} chars exceeds the ${cap}-char cap]`;
}
function cliOmission(shown: number, total: number, noun: string, surface: string): string {
  return `Showing ${shown} of ${total} ${noun} (${total - shown} more omitted in ${surface} render: exceeds the ${shown}-row cap).`;
}
const cliRows = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export function formatTeamBoardCliList(appName: string, boards: unknown): string {
  const all = cliRows(boards) as Array<{ name?: unknown; status?: unknown; cards?: unknown; updatedAt?: unknown } | null>;
  if (!all.length) return "No team boards yet.";
  const lines = [`${appName} team boards (~/.ra/teams)`,
    ...all.slice(0, CLI_LIST_ROWS_MAX).map((b) =>
      `${boundCliField(b?.name, "name", "team list")} · ${boundCliField(b?.status, "status", "team list")} · ${typeof b?.cards === "number" && Number.isFinite(b.cards) ? b.cards : 0} cards · ${boundCliField(b?.updatedAt, "updatedAt", "team list")}`)];
  if (all.length > CLI_LIST_ROWS_MAX) lines.push(cliOmission(CLI_LIST_ROWS_MAX, all.length, "boards", "team list"));
  return lines.join("\n");
}

export function formatTeamMailCliList(mail: unknown): string {
  const all = cliRows(mail) as Array<{ ts?: unknown; from?: unknown; to?: unknown; text?: unknown } | null>;
  if (!all.length) return "mailbox empty";
  const lines = all.slice(0, CLI_MAIL_ROWS_MAX).map((m) => {
    const text = typeof m?.text === "string" ? m.text : "";
    return `${boundCliField(m?.ts, "ts", "team mail")} ${boundCliField(m?.from, "from", "team mail")}→${boundCliField(m?.to, "to", "team mail")}: ${text.slice(0, 120)}`;
  });
  if (all.length > CLI_MAIL_ROWS_MAX) lines.push(cliOmission(CLI_MAIL_ROWS_MAX, all.length, "messages", "team mail"));
  return lines.join("\n");
}

export function formatTrustedWorkspaceCliList(appName: string, list: unknown): string {
  const all = cliRows(list);
  if (!all.length) return `${appName} trusted workspaces\n  (none — project hooks/MCP stay gated until trusted)`;
  const lines = [`${appName} trusted workspaces`,
    ...all.slice(0, CLI_LIST_ROWS_MAX).map((t) => `  ${boundCliField(t, "path", "trust list")}`)];
  if (all.length > CLI_LIST_ROWS_MAX) lines.push(cliOmission(CLI_LIST_ROWS_MAX, all.length, "workspaces", "trust list"));
  return lines.join("\n");
}

export function formatAuthProviderCliList(appName: string, providers: unknown): string {
  const all = cliRows(providers) as Array<[unknown, { options?: { baseURL?: unknown; apiKey?: unknown } } | null | undefined]>;
  const lines = [`${appName} providers`,
    ...all.slice(0, CLI_LIST_ROWS_MAX).map((entry) => {
      const [name, p] = Array.isArray(entry) ? entry : [];
      const key = p?.options?.apiKey == null ? "(none)" : boundCliField(p.options.apiKey, "key", "auth list");
      return `  ${boundCliField(name, "name", "auth list")}  ${boundCliField(p?.options?.baseURL, "baseURL", "auth list")}  key: ${key}`;
    })];
  if (all.length > CLI_LIST_ROWS_MAX) lines.push(cliOmission(CLI_LIST_ROWS_MAX, all.length, "providers", "auth list"));
  return lines.join("\n");
}

/* W1-m residual (PROVISIONAL): cli.ts bench/pack/hooks/skills inline
 * (nested per-row joins cap 10 rows, avoiding rows x sublist blowup)
 * joins + listing renders had the same uncapped hostile disk/config
 * shape. Identifier 512 / prose 2,048 / rows 100 mirror prior caps;
 * truncation/omission named, normal output byte-identical, --json
 * untouched. Skill body in show/run is requested content, left whole. */
export const CLI_PROSE_MAX = 2048;
export function boundCliText(v: unknown, label: string, surface: string, cap = 512): string {
  return boundCliField(v, label, surface, cap);
}
const cliNum = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
export function boundCliJoin(values: unknown, surface: string, sep = ", ", noun = "items", cap = 512, maxRows = CLI_LIST_ROWS_MAX): string {
  const all = cliRows(values);
  const shown = all.slice(0, maxRows).map((v) => boundCliField(v, "item", surface, cap));
  if (all.length <= maxRows) return shown.join(sep);
  const note = `(${all.length - maxRows} more ${noun} omitted in ${surface} render: exceeds the ${maxRows}-row cap)`;
  return shown.join(sep) + (sep.includes("\n") ? `\n${note}` : ` … ${note}`);
}
function cliBoundedLines<T>(all: T[], noun: string, surface: string, render: (row: T, i: number) => string, maxRows = CLI_LIST_ROWS_MAX): string[] {
  const lines = all.slice(0, maxRows).map(render);
  if (all.length > maxRows) lines.push(cliOmission(maxRows, all.length, noun, surface));
  return lines;
}

/* --- bench --- */
export function formatBenchTaskCliList(tasks: unknown): string {
  const all = cliRows(tasks) as Array<{ meta?: { suite?: unknown; id?: unknown; difficulty?: unknown; title?: unknown } } | null>;
  return cliBoundedLines(all, "tasks", "bench list", (t) =>
    `${boundCliField(t?.meta?.suite, "suite", "bench list")}/${boundCliField(t?.meta?.id, "id", "bench list").padEnd(24)} ${boundCliField(t?.meta?.difficulty, "difficulty", "bench list").padEnd(7)} ${boundCliField(t?.meta?.title, "title", "bench list", CLI_PROSE_MAX)}`).join("\n");
}
export function formatBenchControlsCliList(controls: unknown): string {
  const all = cliRows(controls) as Array<{ ok?: unknown; suite?: unknown; taskId?: unknown; detail?: unknown } | null>;
  const lines = cliBoundedLines(all, "controls", "bench controls", (c) =>
    `${c?.ok ? "OK  " : "FAIL"} ${boundCliField(c?.suite, "suite", "bench controls")}/${boundCliField(c?.taskId, "taskId", "bench controls")} — ${boundCliField(c?.detail, "detail", "bench controls", CLI_PROSE_MAX)}`);
  lines.push(`controls: ${all.filter((c) => c?.ok).length}/${all.length} ok`);
  return lines.join("\n");
}
export function formatBenchHarvestCli(repo: string, result: { considered?: unknown; kept?: unknown; dropped?: unknown }): string {
  const kept = cliRows(result?.kept) as Array<{ id?: unknown; commit?: unknown; subject?: unknown } | null>;
  const dropped = cliRows(result?.dropped) as Array<{ commit?: unknown; reason?: unknown } | null>;
  return [`harvest from ${repo}: ${cliNum(result?.considered)} candidates considered`,
    ...cliBoundedLines(kept, "kept tasks", "bench harvest", (k) => `  KEPT ${boundCliField(k?.id, "id", "bench harvest")} ${boundCliField(k?.commit, "commit", "bench harvest").slice(0, 8)} — ${boundCliField(k?.subject, "subject", "bench harvest", CLI_PROSE_MAX)}`),
    ...cliBoundedLines(dropped, "dropped candidates", "bench harvest", (d) => `  dropped ${boundCliField(d?.commit, "commit", "bench harvest").slice(0, 8)} — ${boundCliField(d?.reason, "reason", "bench harvest", CLI_PROSE_MAX)}`)].join("\n");
}
export function formatBenchOwnworkPlanCli(tasks: unknown): string {
  const all = cliRows(tasks) as Array<{ meta?: { id?: unknown; difficulty?: unknown; title?: unknown; provenance?: { commit?: unknown } | null } } | null>;
  return [`Own-work bench plan — ${all.length} harvested tasks (controls green at harvest)`,
    ...cliBoundedLines(all, "tasks", "bench plan", (t) => `  ${boundCliField(t?.meta?.id, "id", "bench plan")} [${boundCliField(t?.meta?.difficulty, "difficulty", "bench plan")}] ${boundCliField(t?.meta?.title, "title", "bench plan", CLI_PROSE_MAX)} ← ${t?.meta?.provenance?.commit != null ? boundCliField(t.meta.provenance.commit, "commit", "bench plan").slice(0, 8) : "?"}`),
    "run: ra bench run --suite ownwork --model <id> --profile <id> --live"].join("\n");
}
type BenchPlanCell = { suite?: unknown; profileId?: unknown; tasks?: unknown; runs?: unknown; estTokens?: unknown; command?: unknown } | null;
function benchPlanCellLine(c: BenchPlanCell, prefix: string, suffix = ""): string {
  return `${prefix}${boundCliField(c?.suite, "suite", "bench plan")} ${boundCliField(c?.profileId, "profileId", "bench plan").padEnd(22)} ${cliNum(c?.tasks)} tasks × ${cliNum(c?.runs)} runs · est ${cliNum(c?.estTokens).toLocaleString()} tok · ${boundCliField(c?.command, "command", "bench plan", CLI_PROSE_MAX)}${suffix}`;
}
export function formatBenchCoderPlanCli(plan: { scaffoldVersion?: unknown; cells?: unknown; coderProfileIds?: unknown; totalEstTokens?: unknown; instructions?: unknown }): string {
  const cells = cliRows(plan?.cells) as BenchPlanCell[];
  const ids = cliRows(plan?.coderProfileIds);
  return [`Coder-first bench plan (scaffold ${boundCliField(plan?.scaffoldVersion, "scaffoldVersion", "bench plan")}) — ${cells.length} cells · ${ids.length} coder profiles (${boundCliJoin(ids, "bench plan", ", ", "profiles")}) + generic legs · est. ${cliNum(plan?.totalEstTokens).toLocaleString()} tokens total`,
    ...cliBoundedLines(cells, "cells", "bench plan", (c, i) => benchPlanCellLine(c, `${String(i + 1).padStart(2)}. `, i === 0 ? "  ← first live smoke" : "")),
    `\nrun the subset in fire order: ra bench run --coder-first --live --runs ${cliNum((cells[0] as { runs?: unknown } | null)?.runs) || 3}`,
    "\n" + boundCliJoin(cliRows(plan?.instructions).map((i) => `- ${boundCliField(i, "instruction", "bench plan", CLI_PROSE_MAX)}`), "bench plan", "\n", "instructions", CLI_PROSE_MAX + 2)].join("\n");
}
export function formatBenchLivePlanCli(plan: { scaffoldVersion?: unknown; cells?: unknown; totalEstTokens?: unknown; instructions?: unknown }): string {
  const cells = cliRows(plan?.cells) as BenchPlanCell[];
  return [`Live bench plan (scaffold ${boundCliField(plan?.scaffoldVersion, "scaffoldVersion", "bench plan")}) — ${cells.length} cells, est. ${cliNum(plan?.totalEstTokens).toLocaleString()} tokens total`,
    ...cliBoundedLines(cells, "cells", "bench plan", (c) => benchPlanCellLine(c, "")),
    "\n" + boundCliJoin(cliRows(plan?.instructions).map((i) => `- ${boundCliField(i, "instruction", "bench plan", CLI_PROSE_MAX)}`), "bench plan", "\n", "instructions", CLI_PROSE_MAX + 2)].join("\n");
}
export function formatBenchSummaryCli(summary: any, tuned: unknown): string {
  const s = summary ?? {};
  const lines = [`${boundCliField(s.runId, "runId", "bench summary")} · ${boundCliField(s.suite, "suite", "bench summary")} · ${boundCliField(s.model, "model", "bench summary")} · ${s.live ? "live" : "recorded"} · scaffold ${boundCliField(s.scaffoldVersion, "scaffoldVersion", "bench summary")} · ${boundCliField(s.date, "date", "bench summary")}`];
  if (s.partial) lines.push(`  PARTIAL ${cliNum(s.completedCells)}/${cliNum(s.totalCells)} cells — metrics cover completed cells only; resume with: ra bench run --resume ${boundCliField(s.runId, "runId", "bench summary")}${s.live ? " --live" : ""}`);
  const scores = cliRows(s.scores) as Array<any>;
  lines.push(...cliBoundedLines(scores, "score rows", "bench summary", (r) =>
    `  ${boundCliField(r?.profileId, "profileId", "bench summary").padEnd(22)} pass@1 ${(cliNum(r?.passAt1) * 100).toFixed(1)}% · pass@${cliNum(r?.runsPerTask)} ${(cliNum(r?.passAtK) * 100).toFixed(1)}% · unexec ${r?.unexecutableExact?.rate != null ? `${(cliNum(r.unexecutableExact.rate) * 100).toFixed(1)}% (${cliNum(r.unexecutableExact.failed)}/${cliNum(r.unexecutableExact.total)} calls, exact)` : r?.unexecutable?.rate != null ? `${(cliNum(r.unexecutable.rate) * 100).toFixed(1)}% (${cliNum(r.unexecutable.failed)}/${cliNum(r.unexecutable.total)} rows, proxy)` : "n/a"} · median ${cliNum(r?.medianTokens)} tok / ${cliNum(r?.medianWallMs)}ms · $${cliNum(r?.totalCostUsd).toFixed(4)}`));
  return lines.join("\n");
}
export function formatBenchTransitionsCli(transitions: unknown, tunedIds: unknown): string {
  const all = cliRows(transitions) as Array<{ profileId?: unknown; tuned?: unknown; reason?: unknown } | null>;
  const ids = cliRows(tunedIds);
  return [...cliBoundedLines(all, "transitions", "bench summary", (t) =>
    `  tuned[${boundCliField(t?.profileId, "profileId", "bench summary")}]: ${t?.tuned ? "YES" : "no"} — ${boundCliField(t?.reason, "reason", "bench summary", CLI_PROSE_MAX)}`),
    `tuned profiles: ${ids.length ? boundCliJoin(ids, "bench summary", ", ", "profiles") : "(none yet)"}`].join("\n");
}

/* --- pack --- */
type PackFailure = { file?: unknown; errors?: unknown } | null;
function packFailureLines(failures: unknown, surface: string): string[] {
  return cliBoundedLines(cliRows(failures) as PackFailure[], "failures", surface, (f) =>
    `${boundCliField(f?.file, "file", surface)}: ${boundCliJoin(f?.errors, surface, "; ", "errors", CLI_PROSE_MAX, 10)}`);
}
export function formatPackListCli(rows: unknown, failures: unknown): string {
  const all = cliRows(rows) as Array<any>;
  const lines = cliBoundedLines(all, "packs", "pack list", (r) =>
    `${boundCliField(r?.name, "name", "pack list")}${r?.template ? " (template)" : ""}  ${boundCliField(r?.root, "root", "pack list")}  [${boundCliJoin(r?.languages, "pack list", ", ", "languages", 512, 10)}]  tools ${cliNum(r?.tools)} (${cliNum(r?.readTools)} read) · scoped suites ${cliNum(r?.scopedSuites)} · battery ${boundCliField(r?.battery, "battery", "pack list")} · inventory ${cliNum(r?.inventoryItems)}`);
  const fails = packFailureLines(failures, "pack list");
  return lines.join("\n") + (fails.length ? `\ninvalid: ${fails.join("\n")}` : "");
}
export function formatPackInitCli(summary: any): string {
  const s = summary ?? {};
  const notes = cliRows(s.notes);
  return `pack init: ${boundCliField(s.name, "name", "pack init")} scaffolded\npack: ${boundCliField(s.packPath, "packPath", "pack init")}\nbrief: ${boundCliField(s.raMdPath, "raMdPath", "pack init")}\nlanguages: ${boundCliJoin(s.languages, "pack init", ", ", "languages") || "unrecognised"} · tools ${cliNum(s.tools)} · scoped suites ${boundCliJoin(s.scopedSuites, "pack init", ", ", "suites")} · inventory items ${cliNum(s.inventoryItems)}${notes.length ? `\nnotes:\n${boundCliJoin(notes.map((n) => `- ${boundCliField(n, "note", "pack init", CLI_PROSE_MAX)}`), "pack init", "\n", "notes", CLI_PROSE_MAX + 2)}` : ""}`;
}
export function formatPackShowCli(pack: any, resolvedRoot: unknown, readOnlyLegionTools: unknown): string {
  const p = pack ?? {};
  const tools = cliRows(p.tools).map((t: any) => `${boundCliField(t?.name, "name", "pack show")}(${boundCliField(t?.class, "class", "pack show")})`);
  const suites = cliRows(p.suites?.scoped).map((s: any) => boundCliField(s?.name, "name", "pack show"));
  return `${boundCliField(p.name, "name", "pack show")} v${boundCliField(p.version, "version", "pack show")} — ${boundCliField(p.description, "description", "pack show", CLI_PROSE_MAX)}\nroot: ${boundCliField(resolvedRoot, "root", "pack show")}\ntools: ${boundCliJoin(tools, "pack show", ", ", "tools", 1100)}\nscoped suites: ${boundCliJoin(suites, "pack show", ", ", "suites", 1100)}\nbattery: ${boundCliField(p.suites?.battery?.name, "battery", "pack show")}\nread-only legion tools: ${boundCliJoin(readOnlyLegionTools, "pack show", ", ", "tools") || "none"}`;
}
export function formatPackValidateCli(ok: boolean, selected: unknown, failures: unknown, name?: string): string {
  if (ok) return `pack validate: ${boundCliJoin(cliRows(selected).map((p: any) => p?.name), "pack validate", ", ", "packs")} valid`;
  const sel = cliRows(selected);
  return `pack validate FAILED:\n${packFailureLines(failures, "pack validate").join("\n")}${name && !sel.length ? `\nunknown pack '${boundCliField(name, "name", "pack validate")}' (fix: ra pack list shows known packs)` : ""}`;
}
export function formatPackProofInventoryCli(items: unknown): string {
  const all = (cliRows(items) as Array<any>).filter((i) => i?.count != null);
  return boundCliJoin(all.map((i) => `${boundCliField(i?.label, "label", "pack proof")} ${cliNum(i?.count).toLocaleString("en-US")}`), "pack proof", " · ", "inventory items", 1100);
}

/* --- hooks --- */
export function formatHooksListCli(rows: unknown): string {
  const all = cliRows(rows) as Array<any>;
  if (!all.length) return "no hooks declared (add a `hooks` array to ra.json — see docs/HOOKS.md)";
  return cliBoundedLines(all, "hooks", "hooks list", (r) =>
    `${boundCliField(r?.name, "name", "hooks list")}  ${boundCliField(r?.event, "event", "hooks list")}  [${boundCliField(r?.matcher, "matcher", "hooks list")}]  ${r?.mode === "shadow" ? "shadow" : r?.blocking ? "blocking" : "observer"}  ${cliNum(r?.timeoutMs)}ms  ${boundCliField(r?.command, "command", "hooks list", CLI_PROSE_MAX)}  (${boundCliField(r?.source, "source", "hooks list")})`).join("\n");
}
export function formatHooksTestCli(outcome: any, event: string, toolName: string): string {
  const firings = cliRows(outcome?.firings) as Array<any>;
  if (!firings.length) return `no hooks match ${event}${toolName ? ` for tool '${boundCliField(toolName, "tool", "hooks test")}'` : ""} — allowed`;
  const lines = cliBoundedLines(firings, "firings", "hooks test", (f) =>
    `${boundCliField(f?.hook, "hook", "hooks test")} (${boundCliField(f?.source, "source", "hooks test")}): ${boundCliField(f?.action, "action", "hooks test")}${f?.reason ? ` — ${boundCliField(f.reason, "reason", "hooks test", CLI_PROSE_MAX)}` : ""}${f?.annotation ? ` — ${boundCliField(f.annotation, "annotation", "hooks test", CLI_PROSE_MAX)}` : ""} [${cliNum(f?.ms)}ms]`);
  lines.push(`decision: ${outcome?.blocked ? `BLOCKED by ${boundCliField(outcome.blockedBy, "blockedBy", "hooks test")}` : "allowed"}`);
  return lines.join("\n");
}

/* --- skills --- */
type SkillRow = any;
function skillImportedLine(s: SkillRow, appName: string, surface: string): string {
  const imp = s.imported;
  return `    imported (untrusted) from ${boundCliField(imp?.source, "source", surface)}${imp?.finalUrl && imp.finalUrl !== imp.source ? ` (final: ${boundCliField(imp.finalUrl, "finalUrl", surface)})` : ""} on ${boundCliField(imp?.importedAt, "importedAt", surface).slice(0, 10)}${cliRows(imp?.scripts).length ? `; scripts installed inert, never run by ${appName}: ${boundCliJoin(imp.scripts, surface, ", ", "scripts", 512, 10)}` : ""}`;
}
export function formatSkillsListCli(appName: string, skills: unknown, diagnostics: unknown, usage: Map<string, { total: number; lastAt: string }>): string {
  const all = cliRows(skills) as SkillRow[];
  const lines: string[] = [];
  for (const source of ["project", "user", "bundled"] as const) {
    const group = all.filter((s) => s?.source === source);
    if (!group.length) continue;
    lines.push(`${source} skills (${group.length}):`);
    for (const s of group.slice(0, CLI_LIST_ROWS_MAX)) {
      lines.push(`  ${boundCliField(s?.name, "name", "skills list")} — ${boundCliField(s?.description, "description", "skills list", CLI_PROSE_MAX)}`);
      if (s?.whenToUse) lines.push(`    when: ${boundCliField(s.whenToUse, "whenToUse", "skills list", CLI_PROSE_MAX)}`);
      if (s?.compat) lines.push(`    compat: read from ~/${boundCliField(s.compat, "compat", "skills list")}/skills (another tool's folder, not your own ${appName} skills)`);
      if (s?.imported) {
        lines.push(skillImportedLine(s, appName, "skills list"));
        lines.push(...cliBoundedLines(cliRows(s.imported.tampered), "tamper notes", "skills list", (t) => `    ! ${boundCliField(t, "tampered", "skills list", CLI_PROSE_MAX)}`, 10));
      }
      const u = typeof s?.name === "string" ? usage?.get(s.name) : undefined;
      if (u) lines.push(`    used ${cliNum(u.total)} time${u.total === 1 ? "" : "s"} (last ${boundCliField(u.lastAt, "lastAt", "skills list").slice(0, 10)})`);
    }
    if (group.length > CLI_LIST_ROWS_MAX) lines.push(cliOmission(CLI_LIST_ROWS_MAX, group.length, `${source} skills`, "skills list"));
  }
  if (!all.length) lines.push("no skills found (bundled ra/skills, ~/.ra/skills, or .ra/skills in this project)");
  lines.push(...cliBoundedLines(cliRows(diagnostics) as Array<any>, "diagnostics", "skills list", (d) =>
    `  ! ${boundCliField(d?.name, "name", "skills list")} [${boundCliField(d?.source, "source", "skills list")}${d?.compat ? `, compat ~/${boundCliField(d.compat, "compat", "skills list")}/skills` : ""}] refused: ${boundCliField(d?.problem, "problem", "skills list", CLI_PROSE_MAX)} (${boundCliField(d?.path, "path", "skills list")})`));
  return lines.join("\n");
}
export function formatSkillShowCli(skill: any, usage: { total: number; lastAt: string } | null, proseName: string): string {
  const s = skill ?? {};
  const imp = s.imported;
  const prov = imp
    ? `\nimported (untrusted) from ${boundCliField(imp.source, "source", "skills show")}${imp.finalUrl && imp.finalUrl !== imp.source ? `\nfinal URL after redirects: ${boundCliField(imp.finalUrl, "finalUrl", "skills show")}` : ""} on ${boundCliField(imp.importedAt, "importedAt", "skills show")}${cliRows(imp.scripts).length ? `\nscripts (inert, never run by ${proseName}): ${boundCliJoin(imp.scripts, "skills show", ", ", "scripts")}` : ""}${cliBoundedLines(cliRows(imp.tampered), "tamper notes", "skills show", (t) => `\n! ${boundCliField(t, "tampered", "skills show", CLI_PROSE_MAX)}`).join("")}`
    : "";
  const compatLine = s.compat ? `\ncompat: read from ~/${boundCliField(s.compat, "compat", "skills show")}/skills (another tool's folder ${proseName} reads but does not own — it may have been installed by that tool, not written by you)` : "";
  const body = typeof s.body === "string" ? s.body : "";
  return `${boundCliField(s.name, "name", "skills show")} [${boundCliField(s.source, "source", "skills show")}] — ${boundCliField(s.description, "description", "skills show", CLI_PROSE_MAX)}\npath: ${boundCliField(s.path, "path", "skills show")}${s.whenToUse ? `\nwhen: ${boundCliField(s.whenToUse, "whenToUse", "skills show", CLI_PROSE_MAX)}` : ""}${prov}${compatLine}\nused: ${usage ? `${cliNum(usage.total)} time${usage.total === 1 ? "" : "s"} (last ${boundCliField(usage.lastAt, "lastAt", "skills show")})` : "never yet"}\n\n${body}`;
}

/* W1-m residual (PROVISIONAL, 2026-12-22): skills remove plan +
 * result rendered disk-controlled name/description/dir/problem/
 * provenance/scripts/tampered/underneath whole and uncapped inline
 * in cli.ts (old shape 400,837,107 chars at 100K fields x 1,000
 * rows). Identifier 512 / prose 2,048 / rows 100, scripts join 10;
 * truncation/omission named, normal output byte-identical,
 * --json untouched. */
export function formatSkillRemovePlanCli(appName: string, plan: any): string {
  const p = plan ?? {};
  const t = p.target ?? {};
  const name = boundCliField(p.name, "name", "skills remove");
  const lines = [
    `skill '${name}' [${boundCliField(p.origin, "origin", "skills remove")}]${t.description ? ` — ${boundCliField(t.description, "description", "skills remove", CLI_PROSE_MAX)}` : ""}`,
    `folder: ${boundCliField(t.dir, "dir", "skills remove")} (${cliNum(p.fileCount)} file${p.fileCount === 1 ? "" : "s"}, ${cliNum(p.totalBytes)} bytes)`,
    `sha256: ${boundCliField(p.skillMdSha256, "sha256", "skills remove")}`,
  ];
  if (t.problem) lines.push(`note: this copy is broken and refused by discovery: ${boundCliField(t.problem, "problem", "skills remove", CLI_PROSE_MAX)}`);
  if (t.imported) {
    const imp = t.imported;
    lines.push(`imported (untrusted) from ${boundCliField(imp.source, "source", "skills remove")}${imp.finalUrl && imp.finalUrl !== imp.source ? ` (final: ${boundCliField(imp.finalUrl, "finalUrl", "skills remove")})` : ""} on ${boundCliField(imp.importedAt, "importedAt", "skills remove")}${cliRows(imp.scripts).length ? `; scripts inert, deleted with the folder: ${boundCliJoin(imp.scripts, "skills remove", ", ", "scripts", 512, 10)}` : ""}`);
    lines.push(...cliBoundedLines(cliRows(imp.tampered), "tamper notes", "skills remove", (x) => `! ${boundCliField(x, "tampered", "skills remove", CLI_PROSE_MAX)}`));
  }
  lines.push(p.usage
    ? `used ${cliNum(p.usage.total)} time${p.usage.total === 1 ? "" : "s"} (last ${boundCliField(p.usage.lastAt, "lastAt", "skills remove").slice(0, 10)}); usage history is kept, labelled '${name}', after removal`
    : "used: never yet (no usage history to keep)");
  const hiddenBy = cliRows(p.hiddenBy) as Array<any>;
  const underneath = cliRows(p.underneath) as Array<any>;
  if (!p.visible && hiddenBy.length) {
    lines.push(`note: this copy is hidden behind the ${boundCliField(hiddenBy[0]?.source, "source", "skills remove")} copy (${boundCliField(hiddenBy[0]?.dir, "dir", "skills remove")}) — removing it will not change which '${name}' ${appName} uses`);
  } else if (underneath.length) {
    const under = underneath[0] ?? {};
    lines.push(`note: underneath is the ${boundCliField(under.source, "source", "skills remove")} copy (${boundCliField(under.dir, "dir", "skills remove")})${under.description ? ` — ${boundCliField(under.description, "description", "skills remove", CLI_PROSE_MAX)}` : ""}${under.problem ? ` (broken: ${boundCliField(under.problem, "problem", "skills remove", CLI_PROSE_MAX)})` : ""}; removing this copy reveals it and ${appName} will use that one`);
    lines.push(...cliBoundedLines(underneath.slice(1), "underneath copies", "skills remove", (extra: any) => `note: also underneath: ${boundCliField(extra?.source, "source", "skills remove")} copy (${boundCliField(extra?.dir, "dir", "skills remove")})`));
  } else {
    lines.push(`note: no other copy underneath — ${appName} will forget '${name}' entirely until it is added again`);
  }
  return lines.join("\n");
}
export function formatSkillImportResultCli(result: any): string {
  const r = result ?? {};
  const name = boundCliField(r.name, "name", "skills import");
  const files = cliRows(r.files).length;
  return [
    `skill '${name}' imported (untrusted) from ${boundCliField(r.source, "source", "skills import")}`,
    `installed: ${boundCliField(r.installedPath, "installedPath", "skills import")} (${files} file${files === 1 ? "" : "s"})`,
    ...cliBoundedLines(cliRows(r.warnings), "warnings", "skills import", (w) => `note: ${boundCliField(w, "warning", "skills import", CLI_PROSE_MAX)}`),
    `check it with: ra skills show ${name}`,
  ].join("\n");
}
export function formatSkillExportResultCli(result: any): string {
  const r = result ?? {};
  const files = cliRows(r.files).length;
  return [
    `skill '${boundCliField(r.name, "name", "skills export")}' exported (${boundCliField(r.source, "source", "skills export")}) to ${boundCliField(r.exportedPath, "exportedPath", "skills export")} (${files} file${files === 1 ? "" : "s"})`,
    ...cliBoundedLines(cliRows(r.warnings), "warnings", "skills export", (w) => `note: ${boundCliField(w, "warning", "skills export", CLI_PROSE_MAX)}`),
  ].join("\n");
}
export function formatSkillRemoveResultCli(appName: string, result: any): string {
  const r = result ?? {};
  const name = boundCliField(r.name, "name", "skills remove");
  return [
    `skill '${name}' removed: ${boundCliField(r.removedDir, "removedDir", "skills remove")} (${cliNum(r.fileCount)} file${r.fileCount === 1 ? "" : "s"})`,
    r.wasVisible
      ? r.revealed
        ? `revealed: the ${boundCliField(r.revealed.source, "source", "skills remove")} copy (${boundCliField(r.revealed.dir, "dir", "skills remove")}) is now the '${name}' ${appName} uses`
        : `no copy remains — add it again any time with: ra skills import`
      : `the visible '${name}' is unchanged (${r.revealed?.dir ? boundCliField(r.revealed.dir, "dir", "skills remove") : "none"})`,
    r.usageKept
      ? `usage history kept: ${cliNum(r.usageKept.total)} past use${r.usageKept.total === 1 ? "" : "s"} stay labelled '${name}'`
      : `usage history: none to keep`,
  ].join("\n");
}

/* W1-m residual (PROVISIONAL): cli.ts mcp/harness/legion/workflow/
 * session inline joins + listing renders had the same uncapped
 * hostile disk/config/server shape. Identifier 512 / prose 2,048 /
 * rows 100, nested per-row joins 10 rows; truncation/omission named,
 * normal output byte-identical, --json untouched. Requested bodies
 * (mcp skill content, session export, task collect result) left
 * whole. Delegated formatMcpRows / formatSessionSummaries were
 * already bounded in prior slices. */

/* --- session --- */
export function formatSessionShowCli(appName: string, s: any): string {
  const sess = s ?? {};
  const created = typeof sess.created === "number" && Number.isFinite(sess.created) && !Number.isNaN(new Date(sess.created).getTime())
    ? new Date(sess.created).toISOString() : boundCliField(sess.created, "created", "session show");
  const checkpoints = cliRows(sess.checkpoints).map((c: any) => `@${boundCliField(c?.messageIndex, "messageIndex", "session show")}`);
  const messages = cliRows(sess.messages).slice(-6);
  return [
    `${appName} session ${boundCliField(sess.id, "id", "session show")}`,
    `  cwd: ${boundCliField(sess.cwd, "cwd", "session show", CLI_PROSE_MAX)}`,
    `  messages: ${cliRows(sess.messages).length} · created: ${created}${sess.parentId ? ` · forked from: ${boundCliField(sess.parentId, "parentId", "session show")}` : ""}`,
    `  model: ${sess.modelOverride != null ? boundCliField(sess.modelOverride, "model", "session show") : "(config default)"} · effort: ${sess.effort != null ? boundCliField(sess.effort, "effort", "session show") : "standard"} · mode: ${sess.permissionMode != null ? boundCliField(sess.permissionMode, "mode", "session show") : "ask"} · edit-review: ${sess.editReview != null ? boundCliField(sess.editReview, "editReview", "session show") : "auto"}`,
    `  checkpoints: ${boundCliJoin(checkpoints, "session show", ", ", "checkpoints", 600) || "none"} · redo entries: ${cliRows(sess.redoStack).length}`,
    ...(sess.inProgress ? [`  in-progress turn (crash marker): ${(typeof sess.inProgress.task === "string" ? sess.inProgress.task : "").slice(0, 100)}`] : []),
    ...messages.map((m: any) => `  [${boundCliField(m?.role, "role", "session show")}] ${(typeof m?.content === "string" ? m.content : "").slice(0, 140).replace(/\n/g, " ")}`),
  ].join("\n");
}
export function formatSessionImportCli(appName: string, imported: any, foreign: any): string {
  const id = boundCliField(imported?.id, "id", "session import");
  const count = cliRows(imported?.messages).length;
  if (!foreign) return `${appName} session imported: ${id} (${count} messages)\nNext: ra --session ${id}`;
  const droppedFields = cliRows(foreign.droppedFields);
  const dropped = droppedFields.length ? `\n  dropped by name: ${boundCliJoin(droppedFields, "session import", ", ", "dropped fields")}` : "";
  const lines = foreign.droppedLines ? `\n  unparseable lines dropped: ${cliNum(foreign.droppedLines)}` : "";
  const trunc = foreign.truncatedMessages ? `\n  oldest messages truncated by cap: ${cliNum(foreign.truncatedMessages)}` : "";
  return `${appName} session imported from ${boundCliField(foreign.source, "source", "session import")}: ${id} (${count} messages, original untouched)${dropped}${lines}${trunc}\nNext: ra --session ${id}`;
}

/* --- mcp --- */
export function formatMcpSkillsCliList(appName: string, name: string, list: any): string {
  const skills = cliRows(list?.skills) as Array<any>;
  const refused = cliRows(list?.refused);
  return [`${appName} MCP skills on ${name} (${skills.length}${list?.truncated ? ", truncated at 512" : ""}):`,
    ...cliBoundedLines(skills, "skills", "mcp skills list", (sk) => `  ${boundCliField(sk?.name, "name", "mcp skills list")}${sk?.description ? ` — ${boundCliField(sk.description, "description", "mcp skills list", CLI_PROSE_MAX)}` : ""}`),
    ...(refused.length ? [`  refused by name: ${boundCliJoin(refused, "mcp skills list", ", ", "refused names")}`] : []),
    `Next: ra mcp skills ${name} show <skill> (content only after digest approval).`].join("\n");
}
export function formatMcpSkillFilesCliList(appName: string, name: string, skillName: string, dir: any): string {
  const entries = cliRows(dir?.entries) as Array<any>;
  const refused = cliRows(dir?.refused);
  return [`${appName} MCP skill files on ${name}/${skillName} (${entries.length}${dir?.truncated ? ", truncated at 512" : ""}, directory ${boundCliField(dir?.uri, "uri", "mcp skills files")}):`,
    ...cliBoundedLines(entries, "files", "mcp skills files", (e) => `  ${boundCliField(e?.uri, "uri", "mcp skills files")}${e?.size !== undefined ? ` (${cliNum(e.size)} bytes)` : ""}${e?.digest ? ` ${boundCliField(e.digest, "digest", "mcp skills files")}` : ""}`),
    ...(refused.length ? [`  refused by name: ${boundCliJoin(refused, "mcp skills files", ", ", "refused names")}`] : []),
    `Next: bytes load only via approved manifest fetch; listing alone loads nothing into context.`].join("\n");
}
export function formatMcpTaskTicketCli(name: string, t: any): string {
  const exp = typeof t?.expiresAt === "number" && Number.isFinite(t.expiresAt) && !Number.isNaN(new Date(t.expiresAt).getTime())
    ? new Date(t.expiresAt).toISOString() : boundCliField(t?.expiresAt, "expiresAt", "mcp tasks");
  return `${name}/${boundCliField(t?.name, "name", "mcp tasks")} ${boundCliField(t?.status, "status", "mcp tasks")}${t?.statusMessage ? ` — ${boundCliField(t.statusMessage, "statusMessage", "mcp tasks", CLI_PROSE_MAX)}` : ""} (operation ${boundCliField(t?.operation, "operation", "mcp tasks")}, task ${boundCliField(t?.taskId, "taskId", "mcp tasks")}, expires ${exp})`;
}
export function formatMcpTaskTicketsCliList(appName: string, name: string, tickets: unknown): string {
  const all = cliRows(tickets) as Array<any>;
  return [`${appName} MCP task tickets on ${name} (${all.length}):`,
    ...cliBoundedLines(all, "tickets", "mcp tasks list", (t) => `  ${formatMcpTaskTicketCli(name, t)}${t?.expired ? " [expired]" : ""}`),
    `Next: ra mcp tasks ${name} status <ticket> (one poll), then collect <ticket> when completed.`].join("\n");
}

/* --- harness --- */
export function formatHarnessResolveCli(target: string, profile: any, source: unknown, selection: any, assumeModel?: string, suspicion?: any): string {
  const lines = [`${boundCliField(target, "model", "harness resolve")} → ${boundCliField(profile?.id, "profileId", "harness resolve")} (${boundCliField(profile?.tier, "tier", "harness resolve")}, ${boundCliField(source, "source", "harness resolve")} match)`,
    `selection: candidate ${boundCliField(selection?.candidateId, "candidateId", "harness resolve")} fp ${boundCliField(selection?.fingerprint, "fingerprint", "harness resolve")}${selection?.experimental ? " EXPERIMENTAL" : ""} — ${boundCliField(selection?.reason, "reason", "harness resolve", CLI_PROSE_MAX)}`];
  if (assumeModel) lines.push(`identity: declared "${boundCliField(target, "model", "harness resolve")}" assumed to be "${boundCliField(assumeModel, "assumedModel", "harness resolve")}" (user-declared)`);
  if (suspicion) lines.push(`identity warning: ${boundCliField(suspicion.label, "label", "harness resolve", CLI_PROSE_MAX)}`);
  return lines.join("\n");
}
export function formatHarnessArmProblemsCli(problems: unknown): string {
  const all = cliRows(problems);
  return all.length
    ? `arm invariants: FAIL — ${boundCliJoin(all, "harness arms", "; ", "problems", CLI_PROSE_MAX)}`
    : "arm invariants: ok (bare = generic tools+budget; minimal = one instruction, five tools, no recursion)";
}
export function formatHarnessAblatePlanCli(plan: any, describe: unknown): string {
  return [boundCliField(plan?.label, "label", "harness ablate", CLI_PROSE_MAX),
    `  variable: ${boundCliField(plan?.variable, "variable", "harness ablate")} — ${boundCliField(describe, "describe", "harness ablate", CLI_PROSE_MAX)}`,
    `  behaviour fields moved: ${boundCliJoin(plan?.changedFields, "harness ablate", ", ", "changed fields")} (everything else pinned)`,
    `  lane: ${boundCliField(plan?.lane, "lane", "harness ablate")}`].join("\n");
}
export function formatHarnessDefaultsDiffCli(snap: any, changes: unknown, added: unknown, removed: unknown): string {
  const ch = cliRows(changes) as Array<any>;
  const ad = cliRows(added);
  const rm = cliRows(removed);
  const lines = [`defaults vs snapshot ${boundCliField(snap?.takenAt, "takenAt", "harness defaults-diff")} (${boundCliField(snap?.rationale, "rationale", "harness defaults-diff", CLI_PROSE_MAX)}):`];
  if (!ch.length && !rm.length) lines.push("  no uncovered default changes");
  lines.push(...cliBoundedLines(ch, "changes", "harness defaults-diff", (c) =>
    `  CHANGED ${boundCliField(c?.profileId, "profileId", "harness defaults-diff")} ${boundCliField(c?.field, "field", "harness defaults-diff")}: ${boundCliField(JSON.stringify(c?.from) ?? "undefined", "from", "harness defaults-diff", CLI_PROSE_MAX)} → ${boundCliField(JSON.stringify(c?.to) ?? "undefined", "to", "harness defaults-diff", CLI_PROSE_MAX)}`));
  lines.push(...cliBoundedLines(rm, "removed profiles", "harness defaults-diff", (id) => `  REMOVED ${boundCliField(id, "profileId", "harness defaults-diff")}`));
  lines.push(...cliBoundedLines(ad, "added profiles", "harness defaults-diff", (id) => `  added ${boundCliField(id, "profileId", "harness defaults-diff")} (coverage, not drift)`));
  if (ch.length || rm.length) lines.push('Cover each change with a bench delta or `ra harness defaults-snapshot --rationale "..."`.');
  return lines.join("\n");
}
export function formatHarnessApplyProposalCli(proposal: any): string {
  const edits = cliRows(proposal?.edits).map((e: any) =>
    `${boundCliField(e?.field, "field", "harness apply-proposal")} ${boundCliField(JSON.stringify(e?.from) ?? "undefined", "from", "harness apply-proposal", CLI_PROSE_MAX)}→${boundCliField(JSON.stringify(e?.to) ?? "undefined", "to", "harness apply-proposal", CLI_PROSE_MAX)}`);
  return `applied ${boundCliField(proposal?.id, "id", "harness apply-proposal")} (${boundCliField(proposal?.profileId, "profileId", "harness apply-proposal")}): ${boundCliJoin(edits, "harness apply-proposal", ", ", "edits", CLI_PROSE_MAX * 2 + 600) || "no field edits"}\nvalidate: ${boundCliField(proposal?.benchCommand, "benchCommand", "harness apply-proposal", CLI_PROSE_MAX)}\nthen:     ${boundCliField(proposal?.gateCommand, "gateCommand", "harness apply-proposal", CLI_PROSE_MAX)}`;
}

/* --- legion --- */
export function formatLegionToolsCli(out: any, errors: unknown): string {
  const errs = cliRows(errors);
  const local = cliRows(out?.local).map((t: any) => t?.name);
  return `Legion tools — global: ${boundCliJoin(out?.global, "legion tools", ", ", "global tools")} · local: ${boundCliJoin(local, "legion tools", ", ", "local tools") || "none"} · cap ${cliNum(out?.maxSubagents)} · llm lanes ${cliNum(out?.llmConcurrency)} · tool lanes ${cliNum(out?.toolConcurrency)}${errs.length ? ` · config errors: ${boundCliJoin(errs, "legion tools", "; ", "config errors", CLI_PROSE_MAX)}` : ""}`;
}
export function formatLegionRunResultsCli(results: unknown): string {
  const all = cliRows(results) as Array<any>;
  return cliBoundedLines(all, "results", "legion run", (r) =>
    `  ${boundCliField(r?.taskId, "taskId", "legion run").padEnd(12)} ${boundCliField(r?.status, "status", "legion run").padEnd(7)} ${cliNum(r?.tokensIn) + cliNum(r?.tokensOut)} tok · ${(typeof r?.summary === "string" ? r.summary : "").slice(0, 120)}`).join("\n");
}

/* --- workflow --- */
function workflowFailureLines(failures: unknown, surface: string): string[] {
  return cliBoundedLines(cliRows(failures) as Array<any>, "failures", surface, (f) =>
    `${boundCliField(f?.file, "file", surface)}: ${boundCliJoin(f?.errors, surface, "; ", "errors", CLI_PROSE_MAX, 10)}`);
}
export function formatWorkflowListCli(rows: unknown, failures: unknown): string {
  const all = cliRows(rows) as Array<any>;
  const fails = workflowFailureLines(failures, "workflow list");
  const body = cliBoundedLines(all, "workflows", "workflow list", (r) =>
    `${boundCliField(r?.name, "name", "workflow list")}  ${boundCliField(r?.description, "description", "workflow list", CLI_PROSE_MAX)}  (${cliNum(r?.steps)} steps · budget ${cliNum(r?.budgetTokens)} tok${cliRows(r?.inputs).length ? ` · inputs ${boundCliJoin(r.inputs, "workflow list", ", ", "inputs", 512, 10)}` : ""})`).join("\n");
  return body + (fails.length ? `\ninvalid: ${fails.join("\n")}` : "");
}
export function formatWorkflowValidateCli(ok: boolean, name: string | undefined, validNames: unknown, failures: unknown, unknownName: boolean): string {
  if (ok) return `workflow validate: ${name ?? boundCliJoin(validNames, "workflow validate", ", ", "workflows")} valid`;
  return `workflow validate FAILED:\n${workflowFailureLines(failures, "workflow validate").join("\n")}${name && unknownName ? `\nunknown workflow '${boundCliField(name, "name", "workflow validate")}' (fix: ra workflow list shows known workflows)` : ""}`;
}
export function formatWorkflowRunsCli(runs: unknown): string {
  const all = cliRows(runs) as Array<any>;
  if (!all.length) return "no workflow runs recorded yet";
  return cliBoundedLines(all, "runs", "workflow runs", (r) =>
    `${boundCliField(r?.id, "id", "workflow runs")}  ${boundCliField(r?.workflow, "workflow", "workflow runs")}  ${boundCliField(r?.status, "status", "workflow runs")}  ${cliNum(r?.totals?.tokensIn) + cliNum(r?.totals?.tokensOut)} tok · $${cliNum(r?.totals?.costUsd).toFixed(4)} · ${cliNum(r?.totals?.wallMs)}ms · ${boundCliField(r?.startedAt, "startedAt", "workflow runs")}${r?.model ? ` · models: ${boundCliField(r.model, "model", "workflow runs")}` : ""}`).join("\n");
}

/* --- bench run / init doctor / verify (W1-m residual) ---
 * Inline bench-run score/transition loops, init's doctor failing-id
 * join, and demo/again verify lines rendered disk/runner rows whole
 * uncapped. Same PROVISIONAL caps: identifier 512 / prose 2,048 /
 * rows 100; truncation/omission named, normal output byte-identical,
 * --json untouched. */
function benchRunScoreLine(r: any, surface: string, withUnexec: boolean): string {
  const unexec = withUnexec
    ? ` · unexec ${r?.unexecutableExact?.rate != null ? `${(cliNum(r.unexecutableExact.rate) * 100).toFixed(1)}% (exact)` : r?.unexecutable?.rate != null ? `${(cliNum(r.unexecutable.rate) * 100).toFixed(1)}% (proxy)` : "n/a"}`
    : "";
  return `  ${boundCliField(r?.profileId, "profileId", surface).padEnd(22)} pass@1 ${(cliNum(r?.passAt1) * 100).toFixed(1)}% · pass@${cliNum(r?.runsPerTask)} ${(cliNum(r?.passAtK) * 100).toFixed(1)}%${unexec} · median ${cliNum(r?.medianTokens)} tok / ${cliNum(r?.medianWallMs)}ms · $${cliNum(r?.totalCostUsd).toFixed(4)}`;
}
function benchRunTransitionLines(transitions: unknown, surface: string): string[] {
  return cliBoundedLines(cliRows(transitions) as Array<any>, "transitions", surface, (t) =>
    `  tuned[${boundCliField(t?.profileId, "profileId", surface)}]: ${t?.tuned ? "YES" : "no"} — ${boundCliField(t?.reason, "reason", surface, CLI_PROSE_MAX)}`);
}
export function formatBenchCoderFirstCli(result: any): string {
  const summaries = cliRows(result?.summaries) as Array<any>;
  const rows = cliRows(result?.rows) as Array<any>;
  const lines: string[] = [];
  for (const s of summaries.slice(0, 10)) { // nested cap: each group carries score/transition rows
    lines.push(`${boundCliField(s?.runId, "runId", "bench run")} · ${boundCliField(s?.suite, "suite", "bench run")} · ${boundCliField(s?.model, "model", "bench run")} · ${s?.live ? "live" : "recorded"}`);
    lines.push(...cliBoundedLines(cliRows(s?.scores) as Array<any>, "score rows", "bench run", (r) => benchRunScoreLine(r, "bench run", true)));
    lines.push(...benchRunTransitionLines(s?.transitions, "bench run"));
  }
  if (summaries.length > 10) lines.push(cliOmission(10, summaries.length, "groups", "bench run"));
  lines.push(`coder-first: ${summaries.length} group(s) · ${rows.length} rows · ${rows.filter((r) => r?.pass).length} pass${result?.stoppedReason ? ` · stopped: ${boundCliField(result.stoppedReason, "stoppedReason", "bench run", CLI_PROSE_MAX)}` : ""}`);
  return lines.join("\n");
}
export function formatBenchRunCli(summary: any): string {
  const s = summary ?? {};
  const lines = [`${boundCliField(s.runId, "runId", "bench run")} · ${boundCliField(s.suite, "suite", "bench run")} · ${boundCliField(s.model, "model", "bench run")} · ${s.live ? "live" : "recorded"} · scaffold ${boundCliField(s.scaffoldVersion, "scaffoldVersion", "bench run")}`];
  if (s.partial) lines.push(`  PARTIAL ${cliNum(s.completedCells)}/${cliNum(s.totalCells)} cells — resume with: ra bench run --resume ${boundCliField(s.runId, "runId", "bench run")}${s.live ? " --live" : ""}`);
  lines.push(...cliBoundedLines(cliRows(s.scores) as Array<any>, "score rows", "bench run", (r) => benchRunScoreLine(r, "bench run", false)));
  lines.push(...benchRunTransitionLines(s.transitions, "bench run"));
  lines.push(`rows: benchmarks/runs/${boundCliField(s.runId, "runId", "bench run")}.jsonl · summary: benchmarks/runs/${boundCliField(s.runId, "runId", "bench run")}-summary.json`);
  return lines.join("\n");
}
export function formatInitDoctorCli(checks: unknown): string {
  const all = cliRows(checks) as Array<any>;
  const failed = all.filter((c) => c?.status === "fail");
  return `  doctor: ${all.length - failed.length}/${all.length} checks pass${failed.length ? ` — failing: ${boundCliJoin(failed.map((c) => c?.id), "init doctor", ", ", "failing checks")} (run ra doctor for fixes)` : ""}`;
}
export function formatVerifyLinesCli(lines: unknown): string {
  return cliBoundedLines(cliRows(lines), "verify lines", "verify", (l) =>
    boundCliField(l, "line", "verify", CLI_PROSE_MAX)).join("\n");
}
export function formatHybridSkippedCli(skipped: unknown): string {
  const all = cliRows(skipped) as Array<any>;
  if (!all.length) return "";
  return cliBoundedLines(all, "skipped runs", "bench hybrid summary", (s) =>
    `\nskipped newer run ${boundCliField(s?.runId, "runId", "bench hybrid summary")}: ${boundCliField(s?.reason, "reason", "bench hybrid summary", CLI_PROSE_MAX)} (inspect with --run ${boundCliField(s?.runId, "runId", "bench hybrid summary")})`).join("\n");
}
export function formatManifestDryRunCli(result: any, manifestSummary: string): string {
  const r = result ?? {};
  const instruction = r.task?.instruction;
  return [
    `headless dry-run (lane ${boundCliField(r.lane, "lane", "bench manifest dry-run")}, live ${r.live}): task ${boundCliField(r.task?.taskId ?? "(unnamed)", "taskId", "bench manifest dry-run")} · format ${boundCliField(r.task?.format, "format", "bench manifest dry-run")} · instruction ${typeof instruction === "string" ? instruction.length : cliNum(instruction?.length)} chars`,
    manifestSummary,
    `would run: ${boundCliField(r.wouldRun, "wouldRun", "bench manifest dry-run", CLI_PROSE_MAX)}`,
    `refusal: ${boundCliField(r.refusal, "refusal", "bench manifest dry-run", CLI_PROSE_MAX)}`,
  ].join("\n");
}
export function formatProtocolPlanHeaderCli(manifest: any): string {
  const m = manifest ?? {};
  return `Protocol plan ${boundCliField(m.runId, "runId", "bench protocol")} · lane ${boundCliField(m.lane, "lane", "bench protocol")} (NOT live) · seed ${boundCliField(m.seed, "seed", "bench protocol")} · manifest ${String(m.manifestSha ?? "").slice(0, 12)}…`;
}
export function formatProtocolRowsFileCli(rowsFile: any): string {
  const r = rowsFile ?? {};
  return `rows: ${cliNum(r.rows)} JSONL row(s) -> ${boundCliField(r.path, "path", "bench protocol", CLI_PROSE_MAX)} (${cliNum(r.bytes)} bytes, sha256 ${String(r.sha256 ?? "").slice(0, 12)}…${r.overwrote ? ", overwrote via --force" : ""})`;
}
