import { formatAssignments, resolveAll, resolveRoleModel } from "../../../anubis/src/router.ts";
import { formatReport, buildReport, loadUsage } from "../../../anubis/src/cost.ts";
import { scanSubnet, formatDiscovery } from "../../../anubis/src/lan.ts";
import { buildAggregatePrompt, DEFAULT_MOA_CONFIG } from "../../../anubis/src/aggregator.ts";
import { DEFAULT_PIPELINE_STAGES, planPipeline } from "../../../anubis/src/pipeline.ts";
import { runTaskAgent } from "../agent.ts";
import { runFullDevTask } from "../../../anubis/src/runner.ts";
import type { RaConfig } from "../../../anubis/src/config.ts";
import type { Session } from "../server/session.ts";
import type { PluginHost } from "../plugins/host.ts";
import type { ToolContext } from "../tools/index.ts";
import { classifyTier, tierModel } from "../tier.ts";
import { loadEnv } from "../../../anubis/src/env.ts";
import { ANUBIS_HOME } from "../paths.ts";
import { BRAND } from "../brand.ts";
import { roleDisplayName } from "../../../anubis/src/ui.ts";
import { listDir, expandMentionsWithImages } from "../tools/index.ts";
import { attachToolCalls, collectToolCallEvent, sanitizeToolCalls, type CollectedToolCall } from "../run-events.ts";
import { existsSync } from "node:fs";
import { readTextFileBounded } from "../server/bounded-json.ts";
import { readDirNamesBounded } from "../server/bounded-dir.ts";
import { join } from "node:path";
import { homedir } from "node:os";
import { readProcOutputCapped, resolveProcTimeoutMs } from "../proc-output.ts";
import { UsageError } from "../exit-codes.ts";

export interface CustomCommand {
  name: string;
  description: string;
  prompt: string;
  /** Role that runs the command (default: anubis). */
  agent?: string;
  /** Claude-style `allowed-tools:` frontmatter (e.g. `Bash(git add:*)`). */
  allowedTools?: string[];
  /** Original markdown body (for `!cmd` pre-execution). */
  raw?: string;
}

const CUSTOM_COMMANDS_DIR = join(ANUBIS_HOME, ".anubis", "commands");

/** Search order for custom commands: project, user, legacy repo dir. */
export function customCommandDirs(cwd?: string): string[] {
  // ponytail: RA_PLUGIN_HOME seam shared with hook-shim — prod callers never set it.
  const home = process.env.RA_PLUGIN_HOME ?? homedir();
  return [
    join(cwd ?? process.cwd(), ".ra", "commands"),
    join(home, ".ra", "commands"),
    CUSTOM_COMMANDS_DIR,
  ];
}

/** Per-file cap (W1-m residual, 2026-12-20; PROVISIONAL): command
 *  markdown was read whole unbounded at startup (fifo blocked,
 *  huge file OOM'd). Oversize/non-file skip like malformed files. */
export const CUSTOM_COMMAND_MAX_BYTES = 256 * 1024;
/** Per-dir scan cap (PROVISIONAL); truncation is logged. */
export const CUSTOM_COMMAND_DIR_SCAN_MAX = 2000;

/** Load custom slash commands from Markdown files with frontmatter. */
export function loadCustomCommands(dirs: string | string[] = customCommandDirs()): CustomCommand[] {
  const list = Array.isArray(dirs) ? dirs : [dirs];
  const out: CustomCommand[] = [];
  const seen = new Set<string>();
  for (const dir of list) {
    if (!existsSync(dir)) continue;
    // Bounded scan; a non-directory / vanished dir skips instead of
    // crashing startup (existsSync alone did not guarantee that).
    let files: string[];
    try {
      const r = readDirNamesBounded(dir, CUSTOM_COMMAND_DIR_SCAN_MAX);
      files = r.names;
      if (r.truncated) console.error(`\x1b[2m[commands] ${dir}: scan truncated at ${CUSTOM_COMMAND_DIR_SCAN_MAX} entries — some commands not loaded\x1b[0m`);
    } catch { continue; }
    for (const f of files) {
      if (!f.endsWith(".md")) continue;
      try {
        const bounded = readTextFileBounded(join(dir, f), CUSTOM_COMMAND_MAX_BYTES);
        if (!bounded.ok) continue;
        const raw = bounded.text;
        const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/); // CRLF-tolerant (Wave 3a)
        if (!fm) {
          // Frontmatter-less markdown (canonical Cline workflows are plain
          // procedures): still dispatchable by filename.
          const bare = f.slice(0, -3);
          if (bare && raw.trim() && !seen.has(bare)) {
            seen.add(bare);
            out.push({ name: bare, description: "", prompt: raw.trim(), raw });
          }
          continue;
        }
        const name = fm[1].match(/^name:\s*(.+)$/m)?.[1]?.trim();
        const description = fm[1].match(/^description:\s*(.+)$/m)?.[1]?.trim() ?? "";
        const agent = fm[1].match(/^agent:\s*(.+)$/m)?.[1]?.trim();
        // Claude `allowed-tools: Bash(git add:*), WebFetch` — a comma list of
        // Tool(specifier) / Tool entries gating which tools the turn may use.
        const allowedToolsLine = fm[1].match(/^allowed-tools:\s*(.+)$/m)?.[1]?.trim();
        const allowedTools = allowedToolsLine
          ? allowedToolsLine.split(",").map((t) => t.trim()).filter(Boolean)
          : undefined;
        const prompt = fm[2].trim();
        const cmdName = name ?? f.slice(0, -3);
        if (cmdName && prompt && !seen.has(cmdName)) {
          seen.add(cmdName);
          out.push({ name: cmdName, description, prompt, agent, allowedTools, raw });
        }
      } catch {
        /* skip malformed command file */
      }
    }
  }
  return out;
}

export interface CommandContext {
  config: RaConfig;
  session: Session;
  plugins: PluginHost;
  ctx: ToolContext;
  /** P11.2 residual: second arg carries tool calls the command
   *  actually executed, stamped on the recorded assistant turn. */
  reply: (text: string, toolCalls?: CollectedToolCall[]) => void;
  /** P8 W1: front-door run options (broker, effort, mode, model). */
  runOpts?: import("../agent.ts").RunTaskAgentOptions;
  /** P8 W1-B3: plan surface for /plan and plan mode. */
  planSurface?: import("../plan-mode.ts").PlanSurface;
}

const HELP_SIMPLE = `${BRAND.proseName} Simple Mode — commands:
  /plan <task>   Plan your project
  /code <task>   Build it
  /quick <task>  Full-dev (plan+code) with ${BRAND.proseName} TUI
  /help          This help
  /simple off    Pro mode`;

const HELP_PRO = `${BRAND.proseName} — commands:
  Build        /plan /code /quick /pipeline /again
  Review       /review /critique /docs /moa /tree /diff
  Teams        /agents /team /board /swarm help /swarm list
  Safety       /sandbox status /sandbox help
  Project      /ls /files /show /todos /verify
  Session      /status /history /sessions /replay /clear
  Models       /roles /models /env /ping /doctor /cost
  Results      /result /summary /timings /lane /intent /prefer
  Connection   /connect /home /which /lanes /selfcheck /lan-scan
  Interface    /simple on /simple off /palette /help /exit
  Ctrl+P       Command palette
  Esc          Cancel the current model request`;


/**
 * Claude Code `` !`cmd` `` pre-execution: replace each backtick-bang block
 * with the command's captured (bounded) stdout, inlined into the prompt the
 * model receives. Runs via /bin/sh in the project cwd with a short timeout;
 * failures degrade to a note, never abort the command.
 */
export async function expandPreExec(prompt: string, cwd: string, timeoutMs = 10_000, calls?: CollectedToolCall[]): Promise<string> {
  // ponytail: regex over the whole body — a `!` inside a fenced code block
  // would also be executed. Ceiling accepted (fixture shape: bare `!`cmd` `
  // list items); upgrade path is fence-aware scanning.
  const blocks = [...prompt.matchAll(/!`([^`\n]+)`/g)];
  if (!blocks.length) return prompt;
  let out = prompt;
  for (const m of blocks) {
    const cmd = m[1]!.trim();
    let text: string;
    try {
      // Windows: no /bin/sh — PATH `sh` resolves via Git-Bash (ships with git).
      const shell = process.platform === "win32" ? "sh" : "/bin/sh";
      const proc = Bun.spawn([shell, "-c", cmd], { cwd, stdout: "pipe", stderr: "pipe" });
      const timer = setTimeout(() => proc.kill(), resolveProcTimeoutMs(timeoutMs, 10_000));
      try {
        // stderr drained (capped, discarded): an unread pipe blocks a
        // chatty child until the timeout kill.
        const [stdout] = await Promise.all([
          readProcOutputCapped(proc.stdout).then((o) => o.text),
          readProcOutputCapped(proc.stderr),
          proc.exited,
        ]);
        text = stdout.trim().slice(0, 4000) || "(no output)";
      } finally {
        clearTimeout(timer);
      }
      // P11.2 residual: the shell snippet really ran — record it.
      calls?.push({ tool: "bash", status: "done", observation: `$ ${cmd}\n${text}`.slice(0, 4000) });
    } catch (e) {
      text = `(command failed: ${String(e).slice(0, 120)})`;
      calls?.push({ tool: "bash", status: "error", observation: `$ ${cmd}\n${text}` });
    }
    out = out.replace(m[0], text);
  }
  return out;
}

/** Map a Claude `allowed-tools:` list onto RA permission tool rules. */
export function allowedToolsToPerms(specs: string[]): Record<string, "allow" | "deny"> {
  // Claude entry: `Tool` or `Tool(specifier)`. RA permission granularity is
  // per-tool-verb, so a spec entry allows the mapped verb and everything
  // unmapped is denied for the turn. `mcp__server__tool` entries allow `mcp`.
  const allow = new Set<string>();
  for (const spec of specs) {
    const tool = spec.split("(")[0]!.trim().toLowerCase();
    const mapped: Record<string, string> = {
      bash: "bash", write: "write", edit: "edit", multiedit: "multiedit", read: "read",
      glob: "glob", grep: "grep", webfetch: "webfetch", websearch: "websearch",
      todo: "todo", task: "task", skill: "skill", test: "test",
    };
    if (mapped[tool]) allow.add(mapped[tool]);
    else if (tool.startsWith("mcp")) allow.add("mcp");
    // Unknown tool names (e.g. NotebookEdit) are not RA tools — deny by omission.
  }
  // Every RA tool verb not explicitly allowed is denied for this turn.
  const verbs = ["write", "edit", "multiedit", "read", "outline", "diagnose", "glob", "grep", "bash", "test", "webfetch", "websearch", "skill", "repomap", "todo", "task", "mcp"];
  const perms: Record<string, "allow" | "deny"> = {};
  for (const v of verbs) perms[v] = allow.has(v) ? "allow" : "deny";
  return perms;
}

/* W1-m render bounds (PROVISIONAL): inline slash-command listings
 * rendered store/config/session rows whole and uncapped — hostile
 * /diff list measured 1,000,065,003 chars (5,000 files x 100K).
 * Identifier 512 / prose 2,048 / rows 100 (replay 200) mirror prior
 * W1-m caps; truncation/omission named, normal output byte-identical,
 * action payloads (the /diff target itself) untouched. */
export const COMMAND_LIST_ROWS_MAX = 100;
export const COMMAND_REPLAY_ROWS_MAX = 200;
function boundCommandField(v: unknown, label: string, surface: string, cap = 512): string {
  const str = typeof v === "string" ? v : v == null ? "" : String(v);
  return str.length <= cap ? str : `${str.slice(0, cap)}… [${label} truncated in ${surface} render: ${str.length} chars exceeds the ${cap}-char cap]`;
}
/** Bound a user/store string echoed into a reply (action uses full). */
export function boundCommandEcho(v: unknown, label: string): string {
  return boundCommandField(v, label, "command");
}
function commandOmission(shown: number, total: number, noun: string, surface: string): string {
  return `Showing ${shown} of ${total} ${noun} (${total - shown} more omitted in ${surface} render: exceeds the ${shown}-row cap).`;
}
const asRows = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export function formatCheckpointFileList(files: unknown): string {
  // W1-m residual (2026-12-23): a proxy file list crashed raw on
  // length/slice; unreadable reads as empty.
  let all: unknown[] = [];
  try { all = Array.isArray(files) ? files.slice(0, COMMAND_LIST_ROWS_MAX + 1) : []; } catch { all = []; }
  let total = all.length;
  try { total = Array.isArray(files) ? files.length : 0; } catch { total = all.length; }
  if (!all.length) return "No checkpoints yet. Agent edits snapshot automatically; /diff <file> shows checkpoint → current.";
  const lines = [`${BRAND.proseName} diff — checkpointed files`,
    ...all.slice(0, COMMAND_LIST_ROWS_MAX).map((f) => {
      const name = boundCommandField(f, "file", "diff list");
      return `  ${name}  (/diff ${name})`;
    })];
  if (total > COMMAND_LIST_ROWS_MAX) lines.push(commandOmission(COMMAND_LIST_ROWS_MAX, total, "files", "diff list"));
  return lines.join("\n");
}

export function formatTeamPresetList(presets: unknown): string {
  const all = asRows(presets) as Array<[unknown, { description?: unknown } | null | undefined]>;
  if (!all.length) return "No team presets configured (add teams: to ra.json).";
  const lines = [`${BRAND.proseName} team presets`,
    ...all.slice(0, COMMAND_LIST_ROWS_MAX).map((entry) => {
      const [name, preset] = Array.isArray(entry) ? entry : [];
      return `  ${boundCommandField(name, "name", "team presets")} — ${boundCommandField(preset?.description ?? "custom mixture", "description", "team presets", 2_048)}`;
    })];
  if (all.length > COMMAND_LIST_ROWS_MAX) lines.push(commandOmission(COMMAND_LIST_ROWS_MAX, all.length, "presets", "team presets"));
  return lines.join("\n");
}

export function formatTeamBoardList(boards: unknown): string {
  const all = asRows(boards) as Array<{ name?: unknown; status?: unknown; cards?: unknown; updatedAt?: unknown } | null>;
  if (!all.length) return "No team boards yet. /team <preset> <task> or /moa --team <name> creates one.";
  const lines = [`${BRAND.proseName} team boards (~/.ra/teams)`,
    ...all.slice(0, COMMAND_LIST_ROWS_MAX).map((b) =>
      `  ${boundCommandField(b?.name, "name", "team boards")} · ${boundCommandField(b?.status, "status", "team boards")} · ${typeof b?.cards === "number" && Number.isFinite(b.cards) ? b.cards : 0} cards · ${boundCommandField(b?.updatedAt, "updatedAt", "team boards")}`)];
  if (all.length > COMMAND_LIST_ROWS_MAX) lines.push(commandOmission(COMMAND_LIST_ROWS_MAX, all.length, "boards", "team boards"));
  return lines.join("\n");
}

export function formatReplayList(steps: unknown): string {
  const all = asRows(steps) as Array<{ index?: unknown; role?: unknown; content?: unknown } | null>;
  const lines = [`${BRAND.proseName} replay`, ""];
  for (const step of all.slice(0, COMMAND_REPLAY_ROWS_MAX)) {
    const content = typeof step?.content === "string" ? step.content : "";
    const preview = content.slice(0, 80) + (content.length > 80 ? "…" : "");
    const index = typeof step?.index === "number" && Number.isFinite(step.index) ? step.index : 0;
    lines.push(`  ${index}. [${boundCommandField(step?.role, "role", "replay list")}] ${preview}`);
  }
  if (all.length > COMMAND_REPLAY_ROWS_MAX) lines.push(commandOmission(COMMAND_REPLAY_ROWS_MAX, all.length, "steps", "replay list"));
  return lines.join("\n");
}

export function formatFilesWritten(files: unknown): string {
  const all = asRows(files);
  if (!all.length) return "(none)";
  const shown = all.slice(0, COMMAND_LIST_ROWS_MAX).map((f) => boundCommandField(f, "file", "files written"));
  if (all.length > COMMAND_LIST_ROWS_MAX) shown.push(`… (${all.length - COMMAND_LIST_ROWS_MAX} more omitted in files written render: exceeds the ${COMMAND_LIST_ROWS_MAX}-row cap)`);
  return shown.join(", ");
}

export function formatFallbackNote(fallbacks: unknown): string {
  const all = asRows(fallbacks) as Array<{ from?: unknown; to?: unknown } | null>;
  const lines = all.slice(0, COMMAND_LIST_ROWS_MAX).map((f) =>
    `↪ fallback: ${boundCommandField(f?.from, "from", "fallback")} unavailable → ${boundCommandField(f?.to, "to", "fallback")}`);
  if (all.length > COMMAND_LIST_ROWS_MAX) lines.push(commandOmission(COMMAND_LIST_ROWS_MAX, all.length, "fallbacks", "fallback"));
  return lines.join("\n");
}

export function formatVerifyLines(linesIn: unknown): string {
  const all = asRows(linesIn);
  const lines = all.slice(0, COMMAND_LIST_ROWS_MAX).map((l) => boundCommandField(l, "line", "verify", 2_048));
  if (all.length > COMMAND_LIST_ROWS_MAX) lines.push(commandOmission(COMMAND_LIST_ROWS_MAX, all.length, "lines", "verify"));
  return lines.join("\n");
}

export function formatContextCandidateLines(rows: unknown): string[] {
  const all = asRows(rows) as Array<{ model?: unknown; detail?: unknown } | null>;
  const lines = all.slice(0, COMMAND_LIST_ROWS_MAX).map((r) =>
    `  ${boundCommandField(r?.model, "model", "context")} — ${boundCommandField(r?.detail, "detail", "context", 2_048)}`);
  if (all.length > COMMAND_LIST_ROWS_MAX) lines.push(commandOmission(COMMAND_LIST_ROWS_MAX, all.length, "models", "context"));
  return lines;
}

export function formatStageChain(stages: unknown): string {
  const all = asRows(stages);
  const shown = all.slice(0, 32).map((st) => boundCommandField(st, "stage", "stage chain"));
  if (all.length > 32) shown.push(`… (${all.length - 32} more omitted in stage chain render: exceeds the 32-stage cap)`);
  return shown.join(" → ");
}

/** Cap the /doctor console capture (rows + per-line) before reply. */
export function boundDoctorCapture(linesIn: unknown): string {
  const all = asRows(linesIn);
  const lines = all.slice(0, 500).map((l) => boundCommandField(l, "line", "doctor capture", 2_048));
  if (all.length > 500) lines.push(commandOmission(500, all.length, "lines", "doctor capture"));
  return lines.join("\n");
}

/**
 * P11.2 residual: run a slash-command agent collecting its executed
 * tool calls into `calls` (salvaged onto the throw on failure, so
 * the TUI error turn still records what ran). Merges with any
 * caller-supplied onEvent instead of replacing it.
 */
async function runCollecting(
  calls: CollectedToolCall[],
  role: string,
  task: string,
  c: CommandContext,
  extra: Partial<import("../agent.ts").RunTaskAgentOptions> = {},
) {
  const prior = extra.onEvent ?? c.runOpts?.onEvent;
  try {
    return await runTaskAgent(role, task, c.config, c.ctx, loadEnv(ANUBIS_HOME), {
      ...c.runOpts,
      ...extra,
      onEvent: (e) => { collectToolCallEvent(calls, e); prior?.(e); },
    });
  } catch (e) {
    attachToolCalls(e, calls);
    throw e;
  }
}

/* W1-m entry bounds (PROVISIONAL, 2026-12-23): dispatch entry
 * raw-threw TypeError on junk shapes (null/number/object raw,
 * null context, junk plugins/session/reply) and a hostile context
 * getter raw-threw; unbounded input (2M chars) was split, joined
 * and handed whole to the plugin emit. Cap mirrors
 * CUSTOM_COMMAND_MAX_BYTES (256K chars — a pasted task, never a
 * whole repo); over-cap refuses whole by name, never truncates a
 * task silently. Context fields are read once into a shallow copy
 * (session/config objects shared, so mutations persist) and junk
 * shapes refuse by name. Plain non-slash text still returns false
 * without touching the context. */
export const COMMAND_RAW_MAX_CHARS = 256 * 1024;

export async function dispatchCommand(raw: string, c: CommandContext): Promise<boolean> {
  if (typeof raw !== "string") throw new UsageError("slash command must be text (fix: pass the command as a string, e.g. \"/help\")");
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) return false;
  if (raw.length > COMMAND_RAW_MAX_CHARS) throw new UsageError(`slash command: ${raw.length} chars given, over the ${COMMAND_RAW_MAX_CHARS}-char cap; refused whole (fix: shorten the task or put it in a file and reference the file)`);
  if (raw.includes("\x00")) throw new UsageError("slash command must not contain NUL bytes (fix: pass plain text, e.g. \"/help\")");
  let ctxIn: CommandContext;
  try {
    if (c == null || typeof c !== "object" || Array.isArray(c)) throw new Error("junk context");
    ctxIn = { ...c };
  } catch {
    throw new UsageError("slash command context could not be read (fix: pass a plain context with config, session, plugins, ctx and reply)");
  }
  c = ctxIn;
  const isObj = (v: unknown): v is Record<string, unknown> => v != null && typeof v === "object" && !Array.isArray(v);
  let pluginsEmit: unknown, sessionMessages: unknown, ctxCwd: unknown;
  try {
    pluginsEmit = isObj(c.plugins) ? c.plugins.emit : undefined;
    sessionMessages = isObj(c.session) ? c.session.messages : undefined;
    ctxCwd = isObj(c.ctx) ? c.ctx.cwd : undefined;
  } catch {
    throw new UsageError("slash command context could not be read (fix: pass a plain context with config, session, plugins, ctx and reply)");
  }
  if (!isObj(c.config)) throw new UsageError("slash command config must be an object (fix: pass the loaded ra.json config)");
  if (!isObj(c.session) || (sessionMessages !== undefined && !Array.isArray(sessionMessages))) throw new UsageError("slash command session must be an object with a messages list (fix: pass the live session)");
  if (!isObj(c.plugins) || typeof pluginsEmit !== "function") throw new UsageError("slash command plugins must provide emit() (fix: pass the plugin host)");
  if (!isObj(c.ctx) || typeof ctxCwd !== "string" || !ctxCwd || ctxCwd.includes("\x00") || ctxCwd.includes("\n")) throw new UsageError("slash command workspace must be a directory path (fix: run from inside the workspace directory)");
  if (typeof c.reply !== "function") throw new UsageError("slash command reply must be a function (fix: pass the reply callback)");

  const [cmd, ...rest] = trimmed.slice(1).split(/\s+/);
  const arg = rest.join(" ").trim();
  const slashCmd = cmd.toLowerCase();

  await (pluginsEmit as PluginHost["emit"]).call(c.plugins, "tui.command.execute", { command: trimmed }, { handled: false });

  switch (slashCmd) {
    case "help":
      c.reply(c.session.simpleMode ? HELP_SIMPLE : HELP_PRO);
      return true;
    case "palette": {
      c.reply(
        `${BRAND.proseName} palette\n${PALETTE_COMMANDS.map((cmd, i) => `  ${i + 1}. ${cmd}`).join("\n")}`,
      );
      return true;
    }
    case "sandbox": {
      const { sandboxCommand } = await import("./sandbox.ts");
      const { commandWords } = await import("./teams.ts");
      const { withAgentRun } = await import("../execution.ts");
      const result = await withAgentRun({ limits: c.config.agent_limits }, () => sandboxCommand(commandWords(arg), c.ctx.cwd, c.config));
      c.reply(result.text);
      return true;
    }
    case "version": {
      const { RA_VERSION } = await import("../../../anubis/src/version.ts");
      c.reply(`${BRAND.proseName} ${RA_VERSION}`);
      return true;
    }
    case "lang": {
      const { SUPPORTED, getLocale, lockLocale, setLocale } = await import("../i18n.ts");
      const code = arg.trim().toLowerCase();
      if (!code) {
        c.reply([`${BRAND.proseName} language: ${getLocale()}`, `supported: ${SUPPORTED.map((s) => s.code).join(" · ")}`, "usage: /lang <code> — e.g. /lang pt-BR"].join("\n"));
        return true;
      }
      const match = SUPPORTED.find((s) => s.code.toLowerCase() === code);
      if (!match) {
        c.reply(`unsupported language: ${boundCommandEcho(arg, "language")} — supported: ${SUPPORTED.map((s) => s.code).join(" · ")}`);
        return true;
      }
      lockLocale(match.code);
      setLocale(match.code);
      c.reply(`${BRAND.proseName} language → ${match.code} (${match.name}), locked. Agent replies follow on the next turn.`);
      return true;
    }
    case "ls": {
      const dir = arg || ".";
      const listing = listDir(c.ctx, dir);
      // Direct tool execution, recorded like the assistant-lane
      // read/list shortcuts (P11.2 residual).
      c.reply(`${BRAND.proseName} ls ${boundCommandEcho(dir, "dir")}
${listing}`, [{ tool: "list", status: listing.startsWith("Error:") ? "error" : "done", observation: listing.slice(0, 4000) }]);
      return true;
    }
    case "env": {
      const { formatRaEnv } = await import("../../../anubis/src/ra-env.ts");
      loadEnv(ANUBIS_HOME);
      c.reply(formatRaEnv(process.env as Record<string, string | undefined>));
      return true;
    }
    case "ping": {
      const { pingAll, formatPings } = await import("../../../anubis/src/ping.ts");
      loadEnv(ANUBIS_HOME);
      let cmdCfg: import("../../../anubis/src/config.ts").RaConfig | undefined;
      try { cmdCfg = loadRaConfig(ANUBIS_HOME); } catch { cmdCfg = undefined; }
      c.reply(formatPings(await pingAll(process.env as Record<string, string | undefined>, cmdCfg), cmdCfg?.small_model));
      return true;
    }
    case "which": {
      const { formatRaWhich } = await import("../../../anubis/src/which.ts");
      loadEnv(ANUBIS_HOME);
      c.reply(await formatRaWhich(process.env as Record<string, string | undefined>));
      return true;
    }
    case "lanes": {
      const { formatLanes } = await import("../../../anubis/src/lanes.ts");
      loadEnv(ANUBIS_HOME);
      c.reply(formatLanes(c.config, process.env as Record<string, string | undefined>));
      return true;
    }
    case "home": {
      const { RA_GLOBAL } = await import("../../../anubis/src/config.ts");
      const { formatRaHome } = await import("../../../anubis/src/ra-home.ts");
      const { loadLastRun, formatLaneLine, formatIntentLine } = await import("../../../anubis/src/last-run.ts");
      const last = loadLastRun();
      c.reply(
        formatRaHome({
          anubis: ANUBIS_HOME,
          global: RA_GLOBAL,
          lastCwd: last?.cwd,
          lane: last?.timings?.length ? formatLaneLine(last) : null,
          intent: last?.intent ? formatIntentLine(last) : null,
        }),
      );
      return true;
    }
    case "simple":
      c.session.simpleMode = arg !== "off";
      c.reply(c.session.simpleMode ? "Simple mode ON — use /plan then /code" : "Pro mode ON");
      return true;
    case "roles": {
      const { preferLine } = await import("../../../anubis/src/tui.ts");
      c.reply(`${formatAssignments(resolveAll(c.config))}\n${preferLine()}`);
      return true;
    }
    case "cost": {
      const { loadLastRun, formatLaneLine, formatIntentLine, formatPreferLine } = await import("../../../anubis/src/last-run.ts");
      const { setPriceOverrides, priceOverridesFromConfig } = await import("../../../anubis/src/cost.ts");
      setPriceOverrides(priceOverridesFromConfig(c.config));
      const last = loadLastRun();
      const lines = [
        `${BRAND.proseName} cost`,
        formatReport(buildReport(loadUsage())),
        formatPreferLine(last),
        last?.timings?.length ? formatLaneLine(last) : null,
        last?.intent ? formatIntentLine(last) : null,
      ].filter(Boolean);
      c.reply(lines.join("\n"));
      return true;
    }
    case "status": {
      const { loadLastRun } = await import("../../../anubis/src/last-run.ts");
      const { formatRaStatus } = await import("../../../anubis/src/ra-status.ts");
      const { setPriceOverrides, priceOverridesFromConfig } = await import("../../../anubis/src/cost.ts");
      setPriceOverrides(priceOverridesFromConfig(c.config));
      const usage = formatReport(buildReport(loadUsage()));
      c.reply(
        formatRaStatus({
          cwd: c.ctx.cwd,
          profile: c.config.profile,
          model: c.config.model,
          small: c.config.small_model,
          simple: c.session.simpleMode,
          messages: c.session.messages.length,
          last: loadLastRun(),
          usage,
        }),
      );
      return true;
    }
    case "clear": {
      c.session.messages = [];
      c.reply(`${BRAND.proseName} session cleared.`);
      return true;
    }
    case "sessions": {
      // Index-backed summaries: byte-identical table, no body parse.
      const { listSessionSummaries, formatSessionSummaries } = await import("../server/session.ts");
      c.reply(formatSessionSummaries(listSessionSummaries()));
      return true;
    }
    case "doctor": {
      const { runDoctor } = await import("../doctor.ts");
      // Capture doctor output into reply by temporarily wrapping console.log
      const lines: string[] = [`${BRAND.proseName} doctor`];
      const orig = console.log;
      console.log = (...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      };
      try {
        await runDoctor();
      } finally {
        console.log = orig;
      }
      c.reply(boundDoctorCapture(lines));
      return true;
    }
    case "selfcheck": {
      const { formatSelfcheck } = await import("../../../anubis/src/selfcheck.ts");
      loadEnv(ANUBIS_HOME);
      const { text } = await formatSelfcheck(c.config, process.env as Record<string, string | undefined>);
      c.reply(text);
      return true;
    }
    case "files": {
      const { loadLastRun, formatRaFiles } = await import("../../../anubis/src/last-run.ts");
      c.reply(formatRaFiles(loadLastRun()));
      return true;
    }
    case "show": {
      const { loadLastRun, formatShow } = await import("../../../anubis/src/last-run.ts");
      c.reply(formatShow(loadLastRun()));
      return true;
    }
    case "result": {
      const { loadLastRun, formatResultLine, formatLaneLine, formatIntentLine, formatPreferLine } = await import("../../../anubis/src/last-run.ts");
      const run = loadLastRun();
      c.reply(
        run
          ? `${formatResultLine(run)}\n${formatLaneLine(run)}\n${formatIntentLine(run)}\n${formatPreferLine(run)}\nagain: ra again --quick --verify`
          : `No previous ${BRAND.proseName} full-dev run.`,
      );
      return true;
    }
    case "lane": {
      const { loadLastRun, formatLaneLine } = await import("../../../anubis/src/last-run.ts");
      const { resolveRoutingMode } = await import("../../../anubis/src/routing.ts");
      const { formatLatency } = await import("../../../anubis/src/latency.ts");
      const run = loadLastRun();
      c.reply([run ? formatLaneLine(run) : `No previous ${BRAND.proseName} full-dev run.`, `routing: ${resolveRoutingMode(c.config)} (RA_ROUTING or routing.mode: local-first | quality-first | balanced | economy)`, formatLatency()].join("\n"));
      return true;
    }
    case "diff": {
      const { listCheckpoints, checkpointContentBounded, checkpointDiffLineRefusal, checkpointTargetPath, CHECKPOINT_DIFF_MAX_BYTES } = await import("../server/checkpoint.ts");
      const { readTextFileBounded } = await import("../server/bounded-json.ts");
      const { diffLines, formatDiffWithLines, diffStats } = await import("../diff.ts");
      const st = {
        add: (s: string) => `\x1b[32m${s}\x1b[0m`,
        remove: (s: string) => `\x1b[31m${s}\x1b[0m`,
        context: (s: string) => `\x1b[2m${s}\x1b[0m`,
        hunk: (s: string) => `\x1b[36m${s}\x1b[0m`,
      };
      if (!arg) {
        const files = [...new Set(listCheckpoints(c.ctx.cwd).flatMap((cp) => cp.files))];
        c.reply(formatCheckpointFileList(files));
        return true;
      }
      const rel = arg.trim().replace(/^\.?\//, "");
      const snap = checkpointContentBounded(c.ctx.cwd, rel);
      if (!snap.ok) {
        c.reply(snap.reason === "too_large"
          ? `${BRAND.proseName} diff: checkpoint copy of ${boundCommandEcho(rel, "file")} is too large to diff (${snap.size} bytes, cap ${CHECKPOINT_DIFF_MAX_BYTES})`
          : snap.reason === "unreadable"
            ? `${BRAND.proseName} diff: checkpoint copy of ${boundCommandEcho(rel, "file")} is not a plain file`
            : `${BRAND.proseName} diff: no checkpoint for ${boundCommandEcho(rel, "file")}`);
        return true;
      }
      const target = checkpointTargetPath(c.ctx.cwd, rel);
      if (!target.ok) { c.reply(`${BRAND.proseName} diff: ${boundCommandEcho(rel, "file")} — ${boundCommandEcho(target.reason, "reason")}`); return true; }
      const curRead = readTextFileBounded(target.path, CHECKPOINT_DIFF_MAX_BYTES);
      if (!curRead.ok && curRead.reason !== "missing") {
        c.reply(curRead.reason === "too_large"
          ? `${BRAND.proseName} diff: ${boundCommandEcho(rel, "file")} is too large to diff (${curRead.size} bytes, cap ${CHECKPOINT_DIFF_MAX_BYTES})`
          : `${BRAND.proseName} diff: ${boundCommandEcho(rel, "file")} is not a plain file`);
        return true;
      }
      const cur = curRead.ok ? curRead.text : "";
      const lineRefusal = checkpointDiffLineRefusal(snap.text, cur);
      if (lineRefusal) { c.reply(`${BRAND.proseName} diff: ${boundCommandEcho(rel, "file")} — ${boundCommandEcho(lineRefusal, "reason")}`); return true; }
      const lines = diffLines(snap.text, cur);
      const stats = diffStats(lines);
      if (!stats.added && !stats.removed) { c.reply(`${boundCommandEcho(rel, "file")}: unchanged since checkpoint`); return true; }
      c.reply([
        `diff ${boundCommandEcho(rel, "file")} — +${stats.added} -${stats.removed} (checkpoint → current · /undo to revert)`,
        formatDiffWithLines(lines, { style: c.config.diff_style ?? "stacked" }),
      ].join("\n"));
      return true;
    }
    case "intent": {
      const { loadLastRun, formatIntentLine } = await import("../../../anubis/src/last-run.ts");
      c.reply(formatIntentLine(loadLastRun()));
      return true;
    }
    case "prefer": {
      const { loadLastRun, formatPreferLine } = await import("../../../anubis/src/last-run.ts");
      c.reply(formatPreferLine(loadLastRun()));
      return true;
    }
    case "summary": {
      const { loadLastRun, formatRaSummary } = await import("../../../anubis/src/last-run.ts");
      c.reply(formatRaSummary(loadLastRun()));
      return true;
    }
    case "timings": {
      const { loadLastRun, formatRaTimings } = await import("../../../anubis/src/last-run.ts");
      c.reply(formatRaTimings(loadLastRun()));
      return true;
    }
    case "verify": {
      const { loadLastRun } = await import("../../../anubis/src/last-run.ts");
      const { verifyLastRun } = await import("../../../anubis/src/verify.ts");
      const { lines } = await verifyLastRun(loadLastRun());
      c.reply(formatVerifyLines(lines));
      return true;
    }
    case "history": {
      const { loadHistory, formatHistory } = await import("../../../anubis/src/history.ts");
      c.reply(`${BRAND.proseName} history\n${formatHistory(loadHistory(8))}`);
      return true;
    }
    case "lan-scan": {
      const found = await scanSubnet("192.168.1.0/24");
      c.reply(formatDiscovery(found));
      return true;
    }
    case "replay": {
      const { replayTimeline, replayTranscript, replayUpTo, findStep } = await import("../server/replay.ts");
      const steps = replayTimeline(c.session);
      if (!steps.length) { c.reply(`${BRAND.proseName} replay\n(no messages in this session)`); return true; }
      if (arg === "list" || !arg) {
        c.reply(formatReplayList(steps));
        return true;
      }
      const n = parseInt(arg, 10);
      if (!isNaN(n) && n >= 0 && n < steps.length) {
        const transcript = replayTranscript(c.session, n);
        c.reply(`${BRAND.proseName} replay (up to step ${n})\n${transcript}`);
        return true;
      }
      // Try finding by keyword
      const idx = findStep(c.session, (m) => m.content.toLowerCase().includes(arg.toLowerCase()));
      if (idx >= 0) {
        const transcript = replayTranscript(c.session, idx);
        c.reply(`${BRAND.proseName} replay (found at step ${idx})\n${transcript}`);
        return true;
      }
      c.reply(`${BRAND.proseName} replay\nNo step matching "${boundCommandEcho(arg, "keyword")}" found. Use /replay list to see all steps.`);
      return true;
    }
    case "connect": {
      // Default to the local daemon on the internal port (8080). External
      // 7788 → internal 8080 mapping happens at the proxy layer.
      const url = arg || process.env.RA_REMOTE || "http://127.0.0.1:8080";
      const { RemoteClient } = await import("../server/remote.ts");
      const client = new RemoteClient({ url });
      const ok = await client.health();
      if (ok) {
        c.reply(`${BRAND.proseName} connect\nConnected to daemon at ${boundCommandEcho(url, "url")}`);
      } else {
        c.reply(`${BRAND.proseName} connect\nCannot reach daemon at ${boundCommandEcho(url, "url")}. Is 'ra daemon' running on 8080?`);
      }
      return true;
    }
    case "tree": {
      // Prefer the live tracker (set by the TUI, populated by agent spawns);
      // fall back to a transient session property for non-TUI callers.
      const { getActiveSubagentTracker } = await import("../agent.ts");
      const { SubagentTree } = await import("../tui/tree.ts");
      const tree = getActiveSubagentTracker() ?? (c.session as Session & { _subagentTree?: SubagentTree })._subagentTree;
      if (!tree || !tree.hasTree) {
        c.reply(`${BRAND.proseName} tree\n(no subagents spawned in this session)`);
        return true;
      }
      c.reply(tree.render());
      return true;
    }
    case "todos": {
      const { listTodos, formatTodos, toolTodo } = await import("../tools/index.ts");
      if (/^(done|rm)\s+\d+/.test(arg)) {
        const out = toolTodo(c.ctx, arg);
        c.reply(`${BRAND.proseName} todos\n${out}`, [{ tool: "todo", status: out.startsWith("Error:") ? "error" : "done", observation: out.slice(0, 4000) }]);
        return true;
      }
      c.reply(`${BRAND.proseName} todos\n${formatTodos(listTodos(c.ctx))}\n\n/todos done <id> to complete · the agent manages items via TODO add/done`);
      return true;
    }
    case "models": {
      const { formatRaModels } = await import("../../../anubis/src/models-list.ts");
      const env = loadEnv(ANUBIS_HOME);
      c.reply(await formatRaModels(c.config, env));
      return true;
    }
    case "plan": {
      // P8 W1-B3: /plan proposes, the user approves/edits, then ptah
      // executes the approved plan. Without a surface it stays a
      // plan-only report (nothing executes).
      const task = arg || "survey project";
      if (!c.planSurface) return runRole("thoth", task, c);
      const expandedPlan = expandMentionsWithImages(task, c.ctx.cwd);
      const planCalls: CollectedToolCall[] = [];
      const planRun = await runCollecting(planCalls, "thoth", `Write a concrete numbered plan for this task. Plan only — do not execute.\n\nTask: ${expandedPlan.text}`, c, { permissionMode: "read-only", ...(expandedPlan.images.length ? { images: expandedPlan.images } : {}) });
      const { makePlan, gatePlan } = await import("../plan-mode.ts");
      const gate = await gatePlan(makePlan(task, planRun.output), { surface: c.planSurface });
      if (gate.blocked) {
        c.reply(gate.blocked, planCalls.length ? planCalls : undefined);
        return true;
      }
      c.reply(`plan approved${gate.plan.edited ? " (edited)" : ""} — executing`);
      return runRole("ptah", `${expandedPlan.text}\n\n[approved plan — execute it]\n${gate.plan.body}`, c, expandedPlan.images, planCalls);
    }
    case "code":
      return runRole("ptah", arg || "implement from plan", c);
    case "review":
      return runRole("maat", arg || "review recent changes", c);
    case "critique":
      return runRole("sekhmet", arg || "adversarial review", c);
    case "docs":
      return runRole("seshat", arg || "document the project", c);
    case "quick":
      return runFullDev(arg, ["thoth", "ptah"], c);
    case "again": {
      const { loadLastRun, formatLaneLine, formatIntentLine } = await import("../../../anubis/src/last-run.ts");
      const last = loadLastRun();
      if (!last?.task) {
        c.reply(`${BRAND.proseName} again: no last run. Try /quick first.`);
        return true;
      }
      const cwd = last.cwd ?? c.ctx.cwd;
      const pre = [
        `${BRAND.proseName} again → ${boundCommandEcho(cwd, "cwd")}`,
        `task: ${last.task.slice(0, 120)}`,
        last.timings?.length ? formatLaneLine(last) : null,
        formatIntentLine(last),
      ]
        .filter(Boolean)
        .join("\n");
      c.reply(pre);
      const plan = planPipeline(last.task, ["thoth", "ptah"]);
      if (!plan) {
        c.reply("Invalid pipeline stages");
        return true;
      }
      c.reply(`${BRAND.proseName} full-dev → ${formatStageChain(plan.stages)}`);
      const result = await runFullDevTask(last.task, {
        expandMentions: true,
        root: ANUBIS_HOME,
        stages: plan.stages,
        cwd,
        modelOverride: c.runOpts?.modelOverride,
        approvals: c.runOpts?.approvals,
        permissionMode: c.runOpts?.permissionMode,
        editReview: c.runOpts?.editReview,
        effort: c.runOpts?.effort,
        questionSurface: c.runOpts?.questionSurface,
        steerPoll: c.runOpts?.steerPoll,
        planGate: c.planSurface ? { surface: c.planSurface } : undefined,
      });
      c.reply(`Files: ${formatFilesWritten(result.filesWritten)}`, sanitizeToolCalls(result.toolCalls).length ? sanitizeToolCalls(result.toolCalls) : undefined);
      return true;
    }
    case "agents": {
      const { formatCatalog } = await import("../agents/catalog.ts");
      c.reply(formatCatalog(c.ctx.cwd));
      return true;
    }
    case "swarm": {
      const { swarmCommand, commandWords } = await import("./teams.ts");
      const result = await swarmCommand(commandWords(arg), c.ctx.cwd, c.config, c.reply);
      c.reply(result.text, "toolCalls" in result ? result.toolCalls : undefined);
      return true;
    }
    case "moa":
      return runMoa(arg, c);
    case "team":
      return runTeam(arg, c);
    case "board":
      return runBoard(arg, c);
    case "providers": {
      const { formatProviders } = await import("../../../anubis/src/capability.ts");
      const { loadEnv } = await import("../../../anubis/src/env.ts");
      const { ANUBIS_HOME } = await import("../paths.ts");
      c.reply(formatProviders(c.config, loadEnv(ANUBIS_HOME)));
      return true;
    }
    case "context": {
      const { getLiveContextState } = await import("../agent.ts");
      const { contextPolicy, formatContext, modelMaxContext, usableContext } = await import("../../../anubis/src/context-limits.ts");
      const { candidateModels } = await import("../../../anubis/src/capability.ts");
      const policy = contextPolicy(c.config);
      const lines = [
        `${BRAND.proseName} adaptive context — ${policy.adaptive ? "ON" : "OFF"} · low/critical ${Math.round(policy.lowWatermark * 100)}%/${Math.round(policy.criticalWatermark * 100)}% · continuations ≤${policy.resumeLimit} (RA_NO_ADAPTIVE=1 disables)`,
      ];
      const live = getLiveContextState();
      if (live) {
        const pct = Math.min(100, Math.round((live.usedTokens / Math.max(1, live.budgetTokens)) * 100));
        lines.push("", `live run: ${boundCommandEcho(live.model, "model")} — ${live.usedTokens}/${live.windowTokens} tok (${pct}% of usable window) · pressure: ${live.pressure}`);
      } else {
        lines.push("", "(no agent run active — configured models below)");
      }
      lines.push(...formatContextCandidateLines(candidateModels(c.config, process.env).map((cand) => {
        const max = modelMaxContext(cand.model, c.config);
        return { model: cand.model, detail: formatContext(usableContext(max, cand.model, cand.kind, policy), max) };
      })));
      c.reply(lines.join("\n"));
      return true;
    }
    case "pipeline":
      return runFullDev(arg, c.config.pipeline?.stages ?? DEFAULT_PIPELINE_STAGES, c);
    default: {
      // P8 W1-M11: skills are slash-invocable with $ARGUMENTS.
      const { listSkills, loadSkillBody, skillTrustFrame } = await import("../skills.ts");
      const skill = listSkills(c.ctx.cwd).find((s) => s.name === slashCmd);
      if (skill) {
        const body = loadSkillBody(skill.name, c.ctx.cwd);
        if (body !== null) {
          // Real invocation (TUI injects through this slash path too).
          const { recordSkillUse } = await import("../skills-usage.ts");
          recordSkillUse(skill.name, "slash");
          const words = arg.split(/\s+/).filter(Boolean);
          const prompt = `${skillTrustFrame(skill)}\n\n${body.replace(/\$ARGUMENTS/g, arg).replace(/\$(\d+)/g, (_, n) => words[Number(n) - 1] ?? "")}`;
          const skillCalls: CollectedToolCall[] = [];
          const result = await runCollecting(skillCalls, "anubis", prompt, c);
          c.reply(`## /${boundCommandEcho(skill.name, "skill")}
${result.output}`, skillCalls.length ? skillCalls : undefined);
          return true;
        }
      }
      // Custom slash commands (Markdown-defined)
      const custom = loadCustomCommands(customCommandDirs(c.ctx.cwd)).find((cc) => cc.name === slashCmd);
      if (custom) {
        // $ARGUMENTS / $1..$N substitution from the user's input.
        let prompt = custom.prompt;
        const hasPlaceholders = /\$ARGUMENTS|\$\d/.test(prompt);
        if (hasPlaceholders) {
          const words = arg.split(/\s+/).filter(Boolean);
          prompt = prompt
            .replace(/\$ARGUMENTS/g, arg)
            .replace(/\$(\d+)/g, (_, n) => words[Number(n) - 1] ?? "");
        } else if (arg) {
          prompt += `\n\nUser input: ${arg}`;
        }
        // Claude Code `` !`cmd` `` pre-execution: run the shell snippets and
        // inline their (bounded) output into the prompt before the model sees it.
        const customCalls: CollectedToolCall[] = [];
        prompt = await expandPreExec(prompt, c.ctx.cwd, 10_000, customCalls);
        // `allowed-tools:` frontmatter gates the turn (Claude semantics):
        // temporarily narrow the config's tool permissions for this command's
        // run only, restoring the original block afterwards.
        const originalPermission = c.config.permission;
        if (custom.allowedTools) {
          (c.config as RaConfig).permission = {
            ...originalPermission,
            tool: { ...(originalPermission?.tool ?? {}), ...allowedToolsToPerms(custom.allowedTools) },
          };
        }
        try {
          const result = await runCollecting(customCalls, custom.agent ?? "anubis", prompt, c);
          c.reply(`## ${boundCommandEcho(custom.name, "command")}
${result.output}`, customCalls.length ? customCalls : undefined);
        } finally {
          if (custom.allowedTools) (c.config as RaConfig).permission = originalPermission;
        }
        return true;
      }
      c.reply(`Unknown: /${boundCommandEcho(slashCmd, "command")}. Try /help`);
      return true;
    }
  }
}

async function runRole(role: string, task: string, c: CommandContext, preAttached?: import("../../../anubis/src/ollama.ts").ChatImage[], prefixCalls: CollectedToolCall[] = []): Promise<boolean> {
  if (!task) { c.reply(`Usage: /${role} <task>`); return true; }
  // W1-M4 residual: slash args are user words — @img.png attaches,
  // @file inlines (TUI parity). Pre-attached = already expanded by
  // the caller (/plan execution); never expand twice.
  const expanded = preAttached ? null : expandMentionsWithImages(task, c.ctx.cwd);
  const runTask = expanded ? expanded.text : task;
  const runImages = preAttached ?? expanded?.images;
  const tier = classifyTier(task, role === "ptah" ? "code" : role === "thoth" ? "plan" : undefined);
  const tierModels = (c.config as RaConfig & { tier_models?: Record<string, string> }).tier_models;
  c.reply(`${c.session.simpleMode ? "Working on it…" : `[${roleDisplayName(role)}] tier=${tier} model=${tierModels ? tierModel(tier, tierModels) : resolveRoleModel(role, c.config).model}`}`);
  const calls: CollectedToolCall[] = [...prefixCalls];
  const result = await runCollecting(calls, role, runTask, c, { ...(runImages?.length ? { images: runImages } : {}) });
  const fbNote = formatFallbackNote(result.fallbacks ?? []);
  c.reply(`## ${roleDisplayName(result.role)} (${boundCommandEcho(result.model, "model")})
${result.output}${fbNote ? `\n\n${fbNote}` : ""}`, calls.length ? calls : undefined);
  return true;
}

async function runFullDev(task: string, stages: string[], c: CommandContext): Promise<boolean> {
  if (!task) { c.reply("Usage: /quick|/pipeline <task>"); return true; }
  const plan = planPipeline(task, stages);
  if (!plan) { c.reply("Invalid pipeline stages"); return true; }
  c.reply(`${BRAND.proseName} full-dev → ${plan.stages.join(" → ")}`);
  const result = await runFullDevTask(task, {
    expandMentions: true,
    root: ANUBIS_HOME,
    stages: plan.stages,
    cwd: c.ctx.cwd,
    modelOverride: c.runOpts?.modelOverride,
    approvals: c.runOpts?.approvals,
    permissionMode: c.runOpts?.permissionMode,
    editReview: c.runOpts?.editReview,
    effort: c.runOpts?.effort,
    questionSurface: c.runOpts?.questionSurface,
    steerPoll: c.runOpts?.steerPoll,
    planGate: c.planSurface ? { surface: c.planSurface } : undefined,
  });
  const fullDevCalls = sanitizeToolCalls(result.toolCalls);
  c.reply(
    `Files: ${formatFilesWritten(result.filesWritten)}\n` +
      (result.filesWritten.length ? "" : result.summary.slice(0, 800)),
    fullDevCalls.length ? fullDevCalls : undefined,
  );
  return true;
}

async function runMoa(task: string, c: CommandContext): Promise<boolean> {
  if (!task) {
    c.reply("Usage: /moa <task> [--layers N] [--models a,b] [--budget USD] [--team NAME] [--roles A,B]\n  default: layered mixture across the small+BIG lanes (2 layers)\n  --roles: classic role fan-out (planner, builder, …)\n  --team: named preset from ra.json (research-pack, security-sweep, refactor-squad, ship-it)");
    return true;
  }
  const flags: Record<string, string | undefined> = {};
  const words: string[] = [];
  const parts = task.split(/\s+/).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const m = parts[i].match(/^--(layers|models|budget|team|roles|concurrency)$/);
    if (m) { flags[m[1]] = parts[++i]; continue; }
    words.push(parts[i]);
  }
  const prompt = words.join(" ");
  if (!prompt) { c.reply("Usage: /moa <task>"); return true; }
  if (flags.roles) {
    const { runMoaTeam, formatTeam } = await import("../team.ts");
    const team = await runMoaTeam(prompt, c.config, c.ctx, {
      roles: flags.roles.split(","),
      concurrency: flags.concurrency ? Number(flags.concurrency) : undefined,
      onProgress: c.reply,
    });
    const teamCalls = sanitizeToolCalls(team.results.flatMap((r) => r.toolCalls ?? []));
    c.reply(formatTeam(team), teamCalls.length ? teamCalls : undefined);
    return true;
  }
  const { runLayeredMoa, formatLayered } = await import("../moa/layers.ts");
  const boardName = flags.team ?? (prompt.slice(0, 24).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "moa");
  const layered = await runLayeredMoa(prompt, c.config, c.ctx, {
    layers: flags.layers ? Number(flags.layers) : undefined,
    models: flags.models?.split(",").map((s) => s.trim()).filter(Boolean),
    budgetUsd: flags.budget ? Number(flags.budget) : undefined,
    team: flags.team,
    boardName,
    onProgress: c.reply,
  });
  const layeredCalls = sanitizeToolCalls(layered.results.flatMap((r) => r.toolCalls ?? []));
  c.reply(formatLayered(layered), layeredCalls.length ? layeredCalls : undefined);
  return true;
}

async function runTeam(arg: string, c: CommandContext): Promise<boolean> {
  const { resolveLayerPlan } = await import("../moa/layers.ts");
  if (!arg || arg === "list") {
    c.reply(formatTeamPresetList(Object.entries(c.config.teams ?? {})));
    return true;
  }
  const [name, ...rest] = arg.split(/\s+/);
  const prompt = rest.join(" ");
  if (!prompt) {
    const plan = resolveLayerPlan(c.config, { team: name });
    c.reply(`team ${boundCommandEcho(name, "team")}: ${plan.models.length} models × ${plan.layers} layers · critics ${formatFilesWritten(plan.critics)}\nusage: /team ${boundCommandEcho(name, "team")} <task>`);
    return true;
  }
  const { runLayeredMoa, formatLayered } = await import("../moa/layers.ts");
  const layered = await runLayeredMoa(prompt, c.config, c.ctx, { team: name, boardName: name, onProgress: c.reply });
  const layeredCalls = sanitizeToolCalls(layered.results.flatMap((r) => r.toolCalls ?? []));
  c.reply(formatLayered(layered), layeredCalls.length ? layeredCalls : undefined);
  return true;
}

async function runBoard(arg: string, c: CommandContext): Promise<boolean> {
  const { TeamBoard, listTeamBoards, formatBoard } = await import("../teams/board.ts");
  if (!arg || arg === "list") {
    c.reply(formatTeamBoardList(listTeamBoards()));
    return true;
  }
  const board = new TeamBoard(arg.split(/\s+/)[0]);
  c.reply(formatBoard(board.board, board.readMail().length));
  return true;
}

export const PALETTE_COMMANDS = [
  "/help", "/plan", "/code", "/quick", "/again", "/review", "/moa", "/pipeline",
  "/roles", "/models", "/cost", "/status", "/files", "/show", "/result", "/lane", "/intent", "/prefer", "/summary", "/timings", "/verify", "/history", "/ls", "/doctor", "/selfcheck", "/lanes", "/home", "/which", "/clear", "/lan-scan", "/todos",
  "/simple on", "/simple off", "/palette", "/lang",
  "/replay list", "/connect", "/tree", "/agents", "/swarm help", "/swarm list", "/sandbox status",
  "/team list", "/board list", "/board", "/diff", "/providers", "/context",
  "/mode", "/effort", "/model", "/review on", "/review off", "/fork", "/rewind", "/redo", "/compact", "/permissions", "/steer", "/editor", "/thinking", "/verbose",
];
