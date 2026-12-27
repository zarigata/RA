#!/usr/bin/env bun
import { resolve, join } from "node:path";
import { ANUBIS_HOME, RA_ROOT } from "./paths.ts";
import { loadRaConfig, ensureRaDirs, applyProjectOverride, applyEnvOverrides, ConfigError } from "../../anubis/src/config.ts";
import { loadEnv } from "../../anubis/src/env.ts";
import { RA_VERSION } from "../../anubis/src/version.ts";
import { EXIT, UsageError, classifyError, hintForError } from "./exit-codes.ts";
import { forceNoColor, installNonTtyGuard, terminalWidth, wrapHelpText, formatTeamBoardCliList, formatTeamMailCliList, formatTrustedWorkspaceCliList, formatAuthProviderCliList, boundCliJoin, boundCliText, CLI_PROSE_MAX, formatBenchTaskCliList, formatBenchControlsCliList, formatBenchHarvestCli, formatBenchOwnworkPlanCli, formatBenchCoderPlanCli, formatBenchLivePlanCli, formatBenchSummaryCli, formatBenchTransitionsCli, formatPackListCli, formatPackInitCli, formatPackShowCli, formatPackValidateCli, formatPackProofInventoryCli, formatHooksListCli, formatHooksTestCli, formatSkillsListCli, formatSkillShowCli, formatSkillRemovePlanCli, formatSkillRemoveResultCli, formatSkillImportResultCli, formatSkillExportResultCli, formatSessionShowCli, formatSessionImportCli, formatMcpSkillsCliList, formatMcpSkillFilesCliList, formatMcpTaskTicketCli, formatMcpTaskTicketsCliList, formatHarnessResolveCli, formatHarnessArmProblemsCli, formatHarnessAblatePlanCli, formatHarnessDefaultsDiffCli, formatHarnessApplyProposalCli, formatLegionToolsCli, formatLegionRunResultsCli, formatWorkflowListCli, formatWorkflowValidateCli, formatWorkflowRunsCli, formatBenchCoderFirstCli, formatBenchRunCli, formatInitDoctorCli, formatVerifyLinesCli, formatHybridSkippedCli, formatManifestDryRunCli, formatProtocolPlanHeaderCli, formatProtocolRowsFileCli } from "./cli-output.ts";
import { BRAND } from "./brand.ts";
import { cliRunTreeEvent, cliTreePoster, postTreeEvent, treeEventEmitter } from "./tree-event.ts";
import { probeLiveness } from "./liveness-probe.ts";
import { readFileBounded, readTextFileBounded } from "./server/bounded-json.ts";
import { readTextCappedStrict } from "./proc-output.ts";

/** W1-m residual (2026-12-20): cli.ts ad-hoc read caps, PROVISIONAL.
 * Every direct file read in this dispatcher was unbounded (two were
 * checked only AFTER the whole read), so a huge/fifo user-supplied
 * path OOM'd or blocked the CLI before any refusal. Stat-first via
 * the shared helper; refusal names the cap. Normal sizes identical. */
export const CLI_CONFIG_MAX_BYTES = 1024 * 1024;
export const CLI_PROMPT_MAX_BYTES = 4 * 1024 * 1024;
export const CLI_SESSION_IMPORT_MAX_BYTES = 32 * 1024 * 1024;
export const CLI_ARTIFACT_MAX_BYTES = 256 * 1024 * 1024;
function cliReadText(path: string, maxBytes: number, what: string): string {
  const r = readTextFileBounded(path, maxBytes);
  if (!r.ok) throw new Error(`${what}: ${r.reason === "too_large" ? `file exceeds ${maxBytes} bytes — refused` : `cannot read file (${r.reason})`}`);
  return r.text;
}

// Startup-speed budget (P4.5): heavy modules (TUI, runner, benchmark,
// doctor) load lazily at their dispatch sites so --help / status /
// harness never pay for the interactive graph. P12.5 slice 4: human-
// visible CLI labels come from the BRAND registry (brand.ts only pulls
// the version constant, so the startup budget holds). Compat untouched:
// ra/feverbug/anubis launchers, RA_* env, ~/.ra, RA.md, JSON keys, exit
// codes, and the machine-greppable RA RESULT/lane/intent/prefer lines.
const APP_NAME = BRAND.proseName;

// Non-TTY contract: piped stdout/stderr never carries ANSI escapes.
installNonTtyGuard();

// Exit-code contract (W2 reliability sweep): uncaught failures print
// one clean named line and exit with their contract code — never a
// stack trace. The stack stays available for debugging behind
// RA_DEBUG=1; scripts and CI always see the named error + code.
function fatalHandler(err: unknown): void {
  const code = classifyError(err);
  console.error(`${APP_NAME}: ${boundCliText(err instanceof Error ? err.message : err, "error", "fatal", CLI_PROSE_MAX)}`);
  const hint = hintForError(err);
  if (hint) console.error(`${APP_NAME}: ${boundCliText(hint, "hint", "fatal", CLI_PROSE_MAX)}`);
  if (process.env.RA_DEBUG === "1" && err instanceof Error && err.stack) console.error(err.stack);
  else if (code === EXIT.RUNTIME) console.error(`${APP_NAME}: (set RA_DEBUG=1 for a stack trace)`);
  process.exit(code);
}
process.on("unhandledRejection", fatalHandler);
process.on("uncaughtException", fatalHandler);

// Explicit RA_HOME/ANUBIS_HOME from the user/launcher wins; only
// fill in the import.meta-derived root when unset (compiled binary:
// that root is inside the embedded FS — config discovery falls back
// to ~/.ra / XDG / cwd, see anubis/src/config.ts).
process.env.RA_HOME ??= ANUBIS_HOME;
process.env.ANUBIS_HOME ??= ANUBIS_HOME;

const args = process.argv.slice(2);

// --- CLI flag discipline (W2 reliability sweep) ---------------------
// Every command validates its flags before doing work: an unknown
// flag, a missing flag value, or a stray positional is a usage error
// (exit 2) naming the fix — never silently ignored, never a stack
// trace, never a half-started run (docs/EXIT_CODES.md).
function usageFail(message: string): never {
  console.error(message);
  process.exit(EXIT.USAGE);
}

interface FlagSpec {
  /** Flags that take a value (--flag value or --flag=value). */
  value?: string[];
  /** Flags that take no value. */
  bool?: string[];
  /** Max positional arguments after the command (default: unlimited). */
  maxPositional?: number;
  usage: string;
}

/** Validate args[1..] against a command's flag spec; returns positionals. */
function validateFlags(spec: FlagSpec): string[] {
  const cmd = args[0];
  const valueFlags = new Set(spec.value ?? []);
  const boolFlags = new Set(spec.bool ?? []);
  const positionals: string[] = [];
  for (let i = 1; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq >= 0 ? a.slice(0, eq) : a;
      if (boolFlags.has(name)) {
        if (eq >= 0) usageFail(`ra ${cmd}: ${boundCliText(name, "flag", String(cmd))} takes no value. Usage: ${spec.usage}`);
        continue;
      }
      if (valueFlags.has(name)) {
        if (eq >= 0) {
          if (!a.slice(eq + 1)) usageFail(`ra ${cmd}: ${boundCliText(name, "flag", String(cmd))} needs a value. Usage: ${spec.usage}`);
          continue;
        }
        const v = args[i + 1];
        if (v === undefined || v.startsWith("--")) usageFail(`ra ${cmd}: ${boundCliText(name, "flag", String(cmd))} needs a value. Usage: ${spec.usage}`);
        i++;
        continue;
      }
      usageFail(`ra ${cmd}: unknown flag '${boundCliText(name, "flag", String(cmd))}'. Usage: ${spec.usage}`);
    }
    if (a.startsWith("-") && a !== "-") usageFail(`ra ${cmd}: unknown flag '${boundCliText(a, "flag", String(cmd))}'. Usage: ${spec.usage}`);
    positionals.push(a);
  }
  if (spec.maxPositional !== undefined && positionals.length > spec.maxPositional) {
    usageFail(`ra ${cmd}: unexpected argument '${boundCliText(positionals[spec.maxPositional], "argument", String(cmd))}'. Usage: ${spec.usage}`);
  }
  return positionals;
}

/** Value of a --flag (space or = form); call after validateFlags. */
function flagValue(flag: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === flag) return args[i + 1];
    if (a.startsWith(flag + "=")) return a.slice(flag.length + 1);
  }
  return undefined;
}

/**
 * Session-list pagination flags (P10.6c residual): `--limit N`
 * (1..limitMax) / `--offset N` (0..offsetMax), caps single-sourced in
 * server/session.ts and passed in so cli.ts stays lazy. Digits only —
 * signs, fractions, exponents, and huge values are named usage
 * errors (exit 2), never silently clamped or ignored; a repeated
 * flag is refused instead of first-wins. Missing values are already
 * refused by validateFlags. Echoed values are truncated so a hostile
 * megabyte "number" cannot blow up the error line.
 */
function sessionPageFlags(
  cmdLabel: string,
  usage: string,
  limitMax: number,
  offsetMax: number,
): { limit?: number; offset: number; present: boolean } {
  const parse = (flag: string, min: number, max: number): number | undefined => {
    const hits = args.filter((a) => a === flag || a.startsWith(flag + "=")).length;
    if (hits > 1) usageFail(`ra ${cmdLabel}: ${flag} given ${hits} times; give it once. Usage: ${usage}`);
    const raw = flagValue(flag);
    if (raw === undefined) return undefined;
    const shown = raw.length > 32 ? `${raw.slice(0, 32)}…` : raw;
    if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) {
      usageFail(`ra ${cmdLabel}: ${flag} needs an integer ${min}..${max} (got '${shown}'). Usage: ${usage}`);
    }
    return Number(raw);
  };
  const limit = parse("--limit", 1, limitMax);
  const offset = parse("--offset", 0, offsetMax);
  return { ...(limit === undefined ? {} : { limit }), offset: offset ?? 0, present: limit !== undefined || offset !== undefined };
}

/** Daemon port: --port wins, then RA_DAEMON_PORT (validated), then 8080. */
function daemonPort(usage: string): number {
  const flagged = portFlag("--port", usage);
  if (flagged !== undefined) return flagged;
  const env = process.env.RA_DAEMON_PORT;
  if (env !== undefined && env !== "") {
    if (!/^\d+$/.test(env) || Number(env) < 1 || Number(env) > 65535) {
      console.error(`ra ${args[0]}: RA_DAEMON_PORT needs a port 1-65535 (got '${boundCliText(env, "RA_DAEMON_PORT", "daemon port")}'; fix the env var or pass --port N)`);
      process.exit(EXIT.CONFIG);
    }
    return Number(env);
  }
  return 8080;
}

/**
 * Graceful SIGINT/SIGTERM for `ra daemon` / `ra web` (P9): first
 * signal winds the daemon down (Board run/workflow stopped, SSE
 * tabs told, in-flight drained — see raShutdown in daemon.ts),
 * logs what actually happened, and exits 130 for SIGINT (per
 * EXIT_CODES) / 0 for SIGTERM. A second signal forces exit
 * immediately, so an impatient Ctrl+C is never trapped.
 */
function installDaemonSignalHandlers(
  server: { raShutdown?: (reason: string) => Promise<{ stoppedRun: boolean; stoppedWorkflow: boolean; sseSubscribersClosed: number; drained: boolean; inFlightRemaining: number }> },
  label: string,
): void {
  let windingDown = false;
  const onSignal = (signal: "SIGINT" | "SIGTERM") => {
    const code = signal === "SIGINT" ? EXIT.SIGINT : 0;
    if (windingDown) process.exit(code);
    windingDown = true;
    console.log(`${APP_NAME} ${label} stopping (${signal}) — winding down…`);
    void (async () => {
      try {
        const report = await server.raShutdown?.(signal);
        if (report) {
          const stopped = [report.stoppedRun ? "run stopped" : null, report.stoppedWorkflow ? "workflow stopped" : null].filter(Boolean).join(", ");
          console.log(
            `${APP_NAME} ${label} stopped${stopped ? ` (${stopped})` : ""}; ${report.sseSubscribersClosed} live page(s) told, ` +
            (report.drained ? "in-flight requests finished." : `${report.inFlightRemaining} in-flight request(s) force-closed at the drain deadline.`),
          );
        }
      } catch {
        console.log(`${APP_NAME} ${label} stopped (wind-down hit an error; exiting anyway).`);
      }
      process.exit(code);
    })();
  };
  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("SIGTERM", () => onSignal("SIGTERM"));
}

/** Validated TCP port from a --flag, or undefined when absent. */
function portFlag(flag: string, usage: string): number | undefined {
  const v = flagValue(flag);
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(v) || Number(v) < 1 || Number(v) > 65535) {
    usageFail(`ra ${args[0]}: ${flag} needs a port 1-65535 (got '${v}'). Usage: ${usage}`);
  }
  return Number(v);
}

// Per-command help (P4.5 + W2): `ra help <cmd>` and `ra <cmd> --help`
// print the command's own topic from the cli-help registry. This runs
// BEFORE every command block so `ra lang --help` / `ra plugins --help`
// can never be misread as a language code or a plugin action.
if ((args[0] === "help" && args[1] && !args[1].startsWith("-")) ||
    ((args.includes("--help") || args.includes("-h")) && args[0] && !args[0].startsWith("-") && args[0] !== "help")) {
  const { commandHelp, formatCommandHelp, unknownCommandMessage } = await import("./cli-help.ts");
  const topic = args[0] === "help" ? args[1]! : args[0]!;
  const help = commandHelp(topic);
  if (!help) {
    console.error(unknownCommandMessage(topic));
    process.exit(EXIT.USAGE);
  }
  console.log(formatCommandHelp(help, terminalWidth()));
  process.exit(0);
}
if (args[0] === "help" && args[1] && args[1].startsWith("-") && args[1] !== "--help" && args[1] !== "-h") {
  usageFail(`ra help: unknown flag '${args[1]}'. Usage: ra help [command]`);
}

if (args[0] === "--version" || args[0] === "-v" || args[0] === "version") {
  validateFlags({ maxPositional: 0, usage: "ra version" });
  const { preferLine } = await import("../../anubis/src/tui.ts");
  console.log(`${APP_NAME} ${RA_VERSION} (formerly ${BRAND.formerly})`);
  console.log(preferLine());
  process.exit(0);
}

if (args[0] === "splash") {
  validateFlags({ maxPositional: 0, usage: "ra splash" });
  const { renderSplash } = await import("../../anubis/src/tui.ts");
  console.log(renderSplash());
  process.exit(0);
}

if (args[0] === "lang") {
  validateFlags({ maxPositional: 1, usage: "ra lang [code]" });
  const { SUPPORTED, loadLockedLocale, lockLocale, setLocale, getLocale } = await import("./i18n.ts");
  const code = (args[1] ?? "").toLowerCase();
  if (!code) {
    const current = loadLockedLocale() ?? "en";
    console.log(`${APP_NAME} language: ${current}`);
    console.log(`supported: ${SUPPORTED.map((s) => `${s.code} (${s.name})`).join(" · ")}`);
    console.log("usage: ra lang <code> — locks the UI + agent reply language (~/.ra/locale.json)");
    process.exit(0);
  }
  const match = SUPPORTED.find((s) => s.code.toLowerCase() === code);
  if (!match) {
    console.error(`ra lang: unsupported language '${boundCliText(args[1], "language", "lang")}'. Supported: ${SUPPORTED.map((s) => s.code).join(", ")}`);
    process.exit(EXIT.USAGE);
  }
  const postLang = cliTreePoster("lang", { runId: `lang-${Date.now().toString(36)}` });
  await postLang("running");
  try {
    lockLocale(match.code);
    setLocale(match.code);
  } catch (e) {
    await postLang("error");
    throw e;
  }
  console.log(`${APP_NAME} language → ${match.code} (${match.name}), locked. /lang or ra lang to change it later.`);
  await postLang("done");
  process.exit(0);
}

if (args[0] === "home") {
  validateFlags({ maxPositional: 0, usage: "ra home" });
  const { RA_GLOBAL } = await import("../../anubis/src/config.ts");
  const { formatRaHome } = await import("../../anubis/src/ra-home.ts");
  const { loadLastRun, formatLaneLine, formatIntentLine } = await import("../../anubis/src/last-run.ts");
  const last = loadLastRun();
  console.log(
    formatRaHome({
      anubis: ANUBIS_HOME,
      global: RA_GLOBAL,
      lastCwd: last?.cwd,
      lane: last?.timings?.length ? formatLaneLine(last) : null,
      intent: last?.intent ? formatIntentLine(last) : null,
      env: process.env as Record<string, string | undefined>,
    }),
  );
  process.exit(0);
}

if (args[0] === "palette") {
  validateFlags({ maxPositional: 0, usage: "ra palette" });
  const { PALETTE_COMMANDS } = await import("./commands/index.ts");
  console.log(
    [`${APP_NAME} palette`, ...PALETTE_COMMANDS.map((cmd, i) => `  ${i + 1}. ${cmd}`)].join("\n"),
  );
  process.exit(0);
}

if (args[0] === "plugins") {
  validateFlags({
    bool: ["--json", "--with-hooks", "--apply-mcp"],
    maxPositional: 2,
    usage: "ra plugins [import <name> [--with-hooks] [--apply-mcp] | list-imported | verify [name] | remove <name>] [--json]",
  });
  const { pluginsCommand, listStoresText, detectStores } = await import("./commands/plugins.ts");
  const asJson = args.includes("--json");
  const rest = args.slice(1).filter((a) => a !== "--json");
  if (!rest.length) {
    const entries = detectStores();
    console.log(asJson ? JSON.stringify(entries, null, 2) : listStoresText(entries));
    process.exit(0);
  }
  const pluginsWork = (rest[0] === "import" || rest[0] === "remove") && rest[1] && !rest[1].startsWith("--") ? rest[0] : undefined;
  const postPlugins = pluginsWork === "import"
    ? cliTreePoster("plugins-import", { runId: `plugins-import-${Date.now().toString(36)}` })
    : pluginsWork === "remove"
      ? cliTreePoster("plugins-remove", { runId: `plugins-remove-${Date.now().toString(36)}` })
      : undefined;
  try {
    if (postPlugins) await postPlugins("running");
    const result = pluginsCommand(rest, { json: asJson });
    console.log(asJson ? JSON.stringify(result.data, null, 2) : result.text);
    if (postPlugins) await postPlugins(result.code === 0 ? "done" : "error");
    process.exit(result.code);
  } catch (e) {
    if (postPlugins) await postPlugins("error");
    console.error(`ra plugins: ${boundCliText(e instanceof Error ? e.message : e, "error", "plugins", CLI_PROSE_MAX)}`);
    process.exit(classifyError(e));
  }
}

if (args.includes("--help") || args.includes("-h") || args[0] === "help") {
  // Slice 23: rewrap to terminal width on a TTY (or explicit COLUMNS);
  // piped help stays byte-identical for scripts and greps.
  console.log(wrapHelpText(`${BRAND.displayName} — Terminal Coding Agent (formerly ${BRAND.formerly})

Usage:
  ra                         Interactive TUI
  ra --continue | --session <id> | --fork   Resume, open, or fork a session
  ra --model <id> --effort low|standard|high --permission-mode ask|auto|read-only|plan  Launch overrides (persist to session)
  ra help [command]          This help, or one command's help
  ra version                 Print ${APP_NAME} version
  ra splash                  Print the TUI splash (branding check)
  ra --task "..." [--quick] [--verify] [--json]  Full pipeline with ${APP_NAME} TUI (--quick = 2 stages)
  ra --remote <URL>          Connect TUI to a running daemon (or set RA_REMOTE env)

Run:
  ra run "..." [--model ID] [--max-turns N] [--max-budget-usd X] [--max-wall-seconds S] [--max-tokens N] [--checkpoint FILE|--resume-checkpoint FILE] [--prompt-file FILE] [--session ID|--continue] [--output-schema FILE] [--bare] [--permission-mode MODE] [--auto-approve] [--edit-review review|auto] [--effort E] [--plan|--approve-plan] [--quick] [--verify] [--json] [--format ndjson] [--cwd DIR]  Headless full-dev (no TUI, for CI/scripting)
  ra session list|show|fork|rewind|redo|import|export|delete  Session management (rewind restores files)
  ra moa "task" [--roles A,B] [--concurrency N] [--layers N] [--models a,b] [--budget USD] [--team NAME] [--timeout <seconds>] [--json]  Layered mixture: cross-model proposals + critics + synthesis
  ra team list|status NAME|mail NAME  Persistent team boards (~/.ra/teams)
  ra swarm help              Isolated worktree teams; explicit apply
  ra undo [--cwd DIR]        Restore the most recent edit checkpoint
  ra daemon [--port N]       Start the background session daemon
  ra web [--port N] [--no-open]  Open the Board web UI (starts daemon if needed)
  ra ide                     Serve the IDE JSON-RPC bridge over stdio
  ra legion run "<task>"|pilot|tools [--json]  Legion runtime (P4.11): run a task, self-hosting pilot, tool registry
  ra workflow list|show|validate|new|run|runs [--json]  Saved workflow scripts (P4.9): plan-in-code multi-agent runs
  ra again [--quick] [--verify]  Re-run last full-dev task (same cwd)
  ra verify                  Re-check last full-dev artifacts (no LLM)
  ra demo                    One-shot ${APP_NAME} TUI full-dev (hello.py) + verify

Inspect:
  ra home                    Show anubis + ~/.ra paths
  ra palette                 List TUI slash commands
  ra agents [--json]         List the agent library (76 visible, grouped by category)
  ra agents new <name> [--user]  Scaffold a custom agent (.ra/agents or ~/.ra/agents)
  ra roles                   Show role assignments
  ra status [--json]         Snapshot: profile, resolved harness, last run, usage
  ra last [--json]           Show last full-dev run
  ra history [--json]        Recent full-dev runs
  ra sessions [--kill ID | --switch ID] [--limit N] [--offset N] [--json]  List persisted sessions, newest first (kill or switch; --limit/--offset page the list)
  ra export [--cwd DIR] [--out FILE]  Export sanitized session transcript
  ra checkpoints [--cwd DIR] List pending edit checkpoints
  ra diff <file> [--cwd DIR] Show checkpoint → current diff
  ra harness list|show <model>|resolve <model>|smoke|gate|iterate|deltas|defaults-diff|defaults-snapshot|audit [--json]  Per-model harness profiles (P4 matrix + P5.2 loop + P6.4 defaults + staleness/checkpoint audit)
  ra catalog [--json]        Fetch models.dev provider catalog
  ra result                  One-line RA RESULT (bash greppable)
  ra lane                    One-line RA lane (thoth@LAN → ptah@cloud)
  ra intent                  One-line RA intent (code|debug|plan|…)
  ra prefer                  One-line RA prefer (small@LAN → big@cloud)
  ra files                   List files from last full-dev
  ra summary                 Last full-dev snapshot (status+result+timings)
  ra timings                 Per-stage host/model timings
  ra show                    Print last written file
  ra env                     Show Ollama endpoints (keys masked)
  ra ping                    Latency check LAN / localhost / cloud
  ra which                   Which small host is active (@LAN or @local)
  ra lanes                   Small@LAN vs BIG@cloud routing map
  ra providers               Capability router: profiles + quota health (ra.77)
  ra models                  Probe the configured models on LAN + cloud BIG
  ra cost [--session] [--json]  Usage / cost report (per-session with --session)
  ra usage [--lane leverage|volume|local] [--json]  Per-lane usage windows: used/cap/remaining/reset-in (P5.1 router ledger)
  ra intelligence show|mode|route|registry|journal|observe|tribunal|providers|hardware [--json]  Adaptive hybrid intelligence (P7): levels, modes, evidence routing, budgets, tribunal, observability
  ra experience list|show|search|export [--json]  Verified-solution memory (P7): list/show/search experience, export training data (gated)
  ra sandbox status|exec     Inspect or use the command sandbox
  ra doctor [--fix] [--json] [--summary] [--category <name>] [--no-color] Health check (--fix repairs a stale model config)
  ra selfcheck               Splash + ping + lanes + models (no LLM)
  ra security scan-history [--cwd DIR] [--json]  Full-history secret scan, redacted output only (P10.6b)

Configure:
  ra lang [code]             Show or set the UI/agent language (en, pt-BR, ja, de, pl); locks ~/.ra/locale.json
  ra config show|path|validate|edit|schema [--json]  Inspect + edit resolved config: per-key sources, secrets masked, validated scalar edits, published JSON Schema
  ra provider probe <name> [--json] [--no-write]  Probe a provider's /models → profile + lane map (P5.1 wiring)
  ra auth login <provider> [--env VAR] [--base-url URL] | ra auth list  Provider API keys as {env:VAR} templates
  ra init [--json] [--no-doctor]  First-run: detect providers, write config + AGENTS.md, doctor pass
  ra setup [--rescan] [--no-lan] [--json]  First-run model setup: find local AI servers (Ollama / LM Studio / llama.cpp), pick small + big
  ra setup --check           Non-interactive localhost check; exit 0 if a small model is reachable
  ra completions bash|zsh|fish|powershell  Print a shell completion script
  ra trust [--list] [--remove]  Trust this workspace's project hooks/MCP/plugin config
  ra permissions [--json]    Resolved permission rules + sources
  ra update [--apply] [--json]  Check for a newer ${APP_NAME}; --apply fast-forwards the clone
  ra warm [--model ID]       Load the small model on the LAN box (warm start)

Extend:
  ra pack list|show|validate|proof [--json]  Project runtime packs (P4.7): fleet tool/suite declarations + offline proof
  ra hooks list|validate|test <event> [--json]  Lifecycle hooks (P4.8): blocking gates around agent actions
  ra skills list|show|run|new|import|export|remove [--json]  Native skills (P9.4): bundled + user + project SKILL.md registry; import validates then installs with provenance (foreign fields dropped by name); export writes the portable folder shape; remove deletes one user/project copy (bundled refused)
  ra promptup [--json] [--cwd DIR] [--no-project] "<prompt>"  PromptUp (P9.5): local-first prompt improvement + project AGENTS.md rules, before/after
  ra mcp list|status|add|remove|debug|auth  MCP server management
  ra github install          Install the ${APP_NAME} GitHub Action (/ra comment trigger)
  ra plugin validate <path> | ra plugin list  Plugin validation + stores
  ra plugins                 Detect plugin stores (Claude Code/OpenCode/Cursor/Cline/Roo) + import

Bench:
  ra eval [--model id]        Run the eval harness (all configured models, or one)
  ra benchmark init|smoke|run <name|all> [--cwd DIR]
  ra bench external <suite> --model <id> [--limit N] [--budget USD] [--cwd DIR] [--local-dir DIR]
                             External suites: humanevalplus | mbppplus | polyglot-py
  ra bench list|controls|plan|summary [--json]
  ra bench run --suite tb|pro --model <id> [--profile <id>] [--generic] [--runs K] [--live] [--budget USD] [--resume <run-id>]
                             Constant-scaffold harness bench (P4.10; recorded lanes unless --live)
  ra bench hybrid plan|run|summary [--suite tb|pro|ownwork|all] [--live --local-model <id> --cloud-model <id> [--local-endpoint-class local|external]] [--json]
                             §18 hybrid bench (P7): local-only vs cloud-only vs hybrid vs hybrid+experience, held-out seeded
  ra bench protocol plan|dry-run [--suite tb|pro] [--arms generic,bare,minimal] [--model <id>] [--seed N] [--runs K] [--budget USD] [--out FILE [--force]] [--json]
                             P10.6a comparison protocol: pinned manifest + seeded paired order, dry-run/mock only (never live); dry-run --out persists redacted JSONL rows (refuses overwrite without --force)
  ra bench manifest [show|validate|dry-run|atif] [--artifact PATH] [--file PATH] [--task-file PATH] [--session-file PATH] [--json]
                             P11.2 community-manifest readiness: manifest gen/validate, headless task dry-run, ATIF export (submission + live gated)
  ra bench external-bar [--candidate FILE] [--json]
                             P11.5 Qwen4 external bar (harness-hub board, THEIR numbers, labelled external — never ${APP_NAME} results); --candidate judges a summary JSON comparability-guarded (live only can beat/match)

Small models: LAN Ollama via OLLAMA_LAN_URL (${(() => { try { return boundCliText(loadRaConfig(ANUBIS_HOME).small_model ?? "localhost fallback", "small model", "help"); } catch { return "unconfigured (run `ra setup`)"; } })()})
BIG models: Ollama Cloud (${(() => { try { return boundCliText(loadRaConfig(ANUBIS_HOME).model ?? "ollama-cloud", "model", "help"); } catch { return "unconfigured (run `ra setup`)"; } })()})

In TUI:
  /quick /again /plan /code /pipeline /help /simple on /status /files /show /result /lane /intent /prefer /summary /timings /verify /history /clear
  /mode ask|auto|read-only|plan · /effort low|standard|high · /model <id> · /review on|off · /fork · /rewind [N] · /redo · /compact · /permissions · /steer <text> · /editor (ctrl+g) · /thinking · /verbose · !cmd runs a shell command
  /lang [code]               Show or switch the UI/agent language
  /replay [list|N|keyword]   Session replay + time-travel
  /connect [URL]             Connect to a daemon
  /tree                      Show subagent tree
  Ctrl+P                     Command palette
  /exit                      Quit`, terminalWidth()));
  process.exit(0);
}

// `ra config` runs before ensureRaDirs so inspection works on a broken
// or fresh install (missing config is a report, not a crash).
if (args[0] === "config") {
  loadEnv(ANUBIS_HOME);
  const { runConfigCommand } = await import("./config-cli.ts");
  // P4.6 (loop 1846Z): config edit posts running->done/error;
  // key/value/file never sent, usage-shape errors unposted
  // (poster created only for edit + key + value/--unset shape),
  // deeper usage/runtime failure = error terminal PROVISIONAL
  // mirroring exit code; show/path/validate/schema unposted.
  const configPositional: string[] = [];
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--cwd" || args[i] === "--model" || args[i] === "--small-model") { i++; continue; }
    if (args[i].startsWith("--")) continue;
    configPositional.push(args[i]);
  }
  const configEditWork = configPositional[0] === "edit" && Boolean(configPositional[1]) && (Boolean(configPositional[2]) || args.includes("--unset"));
  const postConfigEdit = configEditWork ? cliTreePoster("config-edit", { runId: `config-edit-${Date.now().toString(36)}` }) : undefined;
  if (postConfigEdit) void postConfigEdit("running");
  const result = runConfigCommand(args.slice(1), { root: ANUBIS_HOME, cwd: process.cwd() });
  if (args.includes("--json")) console.log(JSON.stringify(result.data, null, 2));
  else if (result.code === EXIT.USAGE) console.error(result.text);
  else console.log(result.text);
  if (postConfigEdit) await postConfigEdit(result.code === EXIT.OK ? "done" : "error");
  process.exit(result.code);
}

ensureRaDirs();
loadEnv(ANUBIS_HOME);

if (["agents", "moa", "team", "swarm", "sandbox"].includes(args[0])) {
  const ownArgs = args[0] === "sandbox" && args.includes("--") ? args.slice(0, args.indexOf("--")) : args;
  const asJson = ownArgs.includes("--json");
  const cwdFlag = ownArgs.indexOf("--cwd");
  const cwd = cwdFlag < 0 ? process.cwd() : ownArgs[cwdFlag + 1];
  const { abortActiveTurn } = await import("./agent.ts");
  let interrupted = false;
  process.on("SIGINT", () => { interrupted = true; abortActiveTurn(); });
  try {
    if (!cwd || cwd.startsWith("--")) throw new Error("--cwd needs a directory");
    const config = applyEnvOverrides(applyProjectOverride(loadRaConfig(ANUBIS_HOME), cwd));
    const { agentCatalog, swarmCommand } = await import("./commands/teams.ts");
    if (args[0] === "sandbox") {
      const { sandboxCommand } = await import("./commands/sandbox.ts");
      const { withAgentRun } = await import("./execution.ts");
      const filtered = args.slice(1);
      const cwdIndex = filtered.indexOf("--cwd");
      const separator = filtered.indexOf("--");
      if (cwdIndex >= 0 && (separator < 0 || cwdIndex < separator)) filtered.splice(cwdIndex, 2);
      // P4.6 (loop 0716Z): sandbox exec posts running->done/error,
      // command/args never sent. Read-only status/help and
      // target-less usage (exec with no command after --) stay
      // unposted; deeper usage errors after a command become an
      // error node (PROVISIONAL, mirrors swarm). Non-zero result
      // code (failed/cancelled command) = error node.
      const sandboxSeparator = filtered.indexOf("--");
      const sandboxWork = filtered[0] === "exec" && sandboxSeparator >= 0 && Boolean(filtered[sandboxSeparator + 1]);
      const postSandboxTree = sandboxWork ? cliTreePoster("sandbox", { runId: `sandbox-${Date.now().toString(36)}` }) : undefined;
      if (postSandboxTree) void postSandboxTree("running");
      const result = await (async () => {
        try {
          return await withAgentRun({ limits: config.agent_limits }, () => sandboxCommand(filtered, cwd, config));
        } catch (e) {
          if (postSandboxTree) await postSandboxTree("error");
          throw e;
        }
      })();
      console.log(asJson ? JSON.stringify(result.data, null, 2) : result.text);
      if (postSandboxTree) await postSandboxTree(result.code === 0 ? "done" : "error");
      process.exit(result.code);
    }

    if (args[0] === "agents") {
      const { agentCatalog } = await import("./commands/teams.ts");
      const { scaffoldAgent, formatCatalog } = await import("./agents/catalog.ts");
      const rest: string[] = [];
      for (let i = 1; i < args.length; i++) {
        if (args[i] === "--cwd") { i++; continue; }
        if (args[i] === "--json") continue;
        rest.push(args[i]);
      }
      if (rest[0] === "new") {
        const name = rest[1];
        if (!name || name.startsWith("--")) throw new Error("Usage: ra agents new <name> [--user]");
        // P4.6 (loop 1846Z): agents new posts running->done/error;
        // usage errors stay unposted, agent name/path never sent.
        const postAgentsNew = cliTreePoster("agents-new", { runId: `agents-new-${Date.now().toString(36)}` });
        void postAgentsNew("running");
        try {
          const user = args.includes("--user");
          const { path } = scaffoldAgent(name, { cwd, user });
          console.log(user ? `Created user agent: ${boundCliText(path, "path", "agents new", CLI_PROSE_MAX)}` : `Created project agent: ${boundCliText(path, "path", "agents new", CLI_PROSE_MAX)}`);
        } catch (e) {
          await postAgentsNew("error");
          throw e;
        }
        await postAgentsNew("done");
        process.exit(0);
      }
      if (rest.length) throw new Error(`Unexpected agents argument: ${boundCliText(rest[0], "argument", "agents")} (try: ra agents new <name>)`);
      if (asJson) {
        console.log(JSON.stringify(agentCatalog(config, cwd), null, 2));
      } else {
        console.log(formatCatalog(cwd));
      }
      process.exit(0);
    }
    if (args[0] === "swarm") {
      // P4.6 (loop 0646Z): swarm run/apply post running->done/error,
      // tasks path/id never sent. Read-only help/list/status and
      // target-less usage stay unposted; deeper usage errors after a
      // target become an error node (PROVISIONAL). Non-zero result
      // code (failed/cancelled/not-applied) = error node.
      const swarmPositional: string[] = [];
      for (let i = 1; i < args.length; i++) {
        if (args[i] === "--cwd" || args[i] === "--concurrency") { i++; continue; }
        if (args[i].startsWith("--")) continue;
        swarmPositional.push(args[i]);
      }
      const swarmWork = (swarmPositional[0] === "run" || swarmPositional[0] === "apply") && Boolean(swarmPositional[1]);
      const postSwarmTree = swarmWork ? cliTreePoster("swarm", { runId: `swarm-${Date.now().toString(36)}` }) : undefined;
      if (postSwarmTree) void postSwarmTree("running");
      const result = await (async () => {
        try {
          return await swarmCommand(args.slice(1), cwd, config, message => console.error(message));
        } catch (e) {
          if (postSwarmTree) await postSwarmTree("error");
          throw e;
        }
      })();
      console.log(asJson ? JSON.stringify(result.data, null, 2) : result.text);
      if (postSwarmTree) await postSwarmTree(result.code === 0 ? "done" : "error");
      process.exit(result.code);
    }
    if (args[0] === "team") {
      const { TeamBoard, listTeamBoards, formatBoard } = await import("./teams/board.ts");
      const rest = args.slice(1).filter((a) => a !== "--json");
      if (rest.some((a) => a.startsWith("--"))) throw new UsageError(`unknown team flag '${boundCliText(rest.find((a) => a.startsWith("--")), "flag", "team")}'. Usage: ra team list | ra team status NAME | ra team mail NAME [--json]`);
      if (rest.length > 2) throw new UsageError(`unexpected team argument '${boundCliText(rest[2], "argument", "team")}'. Usage: ra team list | ra team status NAME | ra team mail NAME [--json]`);
      const [action, name] = rest;
      if (!action || action === "list") {
        const boards = listTeamBoards();
        console.log(asJson ? JSON.stringify(boards, null, 2) : formatTeamBoardCliList(APP_NAME, boards));
        process.exit(0);
      }
      if (action === "status" && name) {
        const board = new TeamBoard(name);
        const data = { ...board.board, mail: board.readMail() };
        console.log(asJson ? JSON.stringify(data, null, 2) : formatBoard(board.board, board.readMail().length));
        process.exit(0);
      }
      if (action === "mail" && name) {
        const mail = new TeamBoard(name).readMail();
        console.log(asJson ? JSON.stringify(mail, null, 2) : formatTeamMailCliList(mail));
        process.exit(0);
      }
      throw new UsageError("Usage: ra team list | ra team status NAME | ra team mail NAME");
    }
    const { runMoaTeam, formatTeam } = await import("./team.ts");
    const { runLayeredMoa, formatLayered, parseMoaArgs, withMoaTimeout } = await import("./moa/layers.ts");
    if (!args[1] || args[1].startsWith("--")) throw new Error('Usage: ra moa "task" [--roles A,B] [--concurrency N] [--layers N] [--models a,b] [--budget USD] [--team NAME] [--timeout <seconds>] [--json]');
    const moaFlags = parseMoaArgs(args.slice(2));
    const moaConfig = withMoaTimeout(config, moaFlags.timeout);
    if (moaFlags.timeout) console.error(`moa timeout: ${moaConfig.agent_limits?.timeout_ms! / 1000}s (default 180s)`);
    // P4.6 (loop 0616Z): moa posts running->done/error, task never sent.
    // Usage errors above stay unposted; partial/cancelled/failed = error
    // node (PROVISIONAL, mirrors exit-code contract below).
    const postMoaTree = cliTreePoster("moa", { runId: `moa-${Date.now().toString(36)}` });
    void postMoaTree("running");
    const result = await (async () => {
      try {
        return moaFlags.roles
          ? await runMoaTeam(args[1], moaConfig, { cwd }, {
            roles: moaFlags.roles.split(","),
            concurrency: moaFlags.concurrency ? Number(moaFlags.concurrency) : undefined,
            onProgress: message => console.error(message),
          })
          : await runLayeredMoa(args[1], moaConfig, { cwd }, {
            layers: moaFlags.layers ? Number(moaFlags.layers) : undefined,
            models: moaFlags.models?.split(",").map((s) => s.trim()).filter(Boolean),
            budgetUsd: moaFlags.budget ? Number(moaFlags.budget) : undefined,
            team: moaFlags.team,
            boardName: moaFlags.team ?? "moa",
            onProgress: message => console.error(message),
          });
      } catch (e) {
        await postMoaTree("error");
        throw e;
      }
    })();
    const status = result.status;
    console.log(asJson ? JSON.stringify(result, null, 2) : "models" in result && "layers" in result ? formatLayered(result) : formatTeam(result));
    await postMoaTree(status === "completed" ? "done" : "error");
    // Exit-code contract: partial is a runtime outcome (1), not usage;
    // failed classifies its error (budget → 5, provider → 4, config → 3).
    process.exit(
      status === "completed" ? EXIT.OK :
      status === "cancelled" ? EXIT.SIGINT :
      status === "partial" ? EXIT.RUNTIME :
      classifyError(new Error(("error" in result && result.error) || "moa failed")),
    );
  } catch (error) {
    if (asJson) console.log(JSON.stringify({ status: interrupted ? "cancelled" : "failed", error: error instanceof Error ? error.message : String(error) }));
    else console.error(boundCliText(error instanceof Error ? error.message : String(error), "error", args[0] ?? "team", CLI_PROSE_MAX));
    process.exit(interrupted ? EXIT.SIGINT : classifyError(error));
  }
}

if (args[0] === "setup") {
  validateFlags({ bool: ["--rescan", "--no-lan", "--lan", "--json", "--check"], maxPositional: 0, usage: "ra setup [--rescan] [--no-lan] [--json] [--check]" });
  const { runSetup } = await import("./setup.ts");
  const flags = {
    rescan: args.includes("--rescan"),
    noLan: args.includes("--no-lan"),
    lan: args.includes("--lan"),
    json: args.includes("--json"),
    check: args.includes("--check"),
  };
  // P4.6 (loop 1146Z): setup posts running->done/error; --check is a
  // read-only probe and usage errors stay unposted PROVISIONAL;
  // hosts/subnet/config path never sent, command name only.
  const postSetupTree = flags.check ? undefined : cliTreePoster("setup", { runId: `setup-${Date.now().toString(36)}` });
  if (postSetupTree) void postSetupTree("running");
  try {
    const { code } = await runSetup(flags);
    if (postSetupTree) await postSetupTree(code === 0 ? "done" : "error");
    process.exit(code);
  } catch (e) {
    if (postSetupTree) await postSetupTree("error");
    throw e;
  }
}

if (args[0] === "doctor") {
  validateFlags({ bool: ["--fix", "--json", "--summary", "--no-color"], value: ["--category"], maxPositional: 0, usage: "ra doctor [--fix] [--json] [--summary] [--category <name>] [--no-color]" });
  if (args.includes("--no-color")) forceNoColor();
  const { runDoctor, DOCTOR_CATEGORIES } = await import("./doctor.ts");
  const category = flagValue("--category");
  if (category !== undefined && !(DOCTOR_CATEGORIES as readonly string[]).includes(category)) {
    console.error(`ra doctor: unknown --category '${boundCliText(category, "--category", "doctor")}'. Usage: --category ${DOCTOR_CATEGORIES.join("|")}`);
    process.exit(EXIT.USAGE);
  }
  const postDoctorFix = args.includes("--fix") ? cliTreePoster("doctor-fix", { runId: `doctor-fix-${Date.now().toString(36)}` }) : undefined;
  if (postDoctorFix) void postDoctorFix("running");
  try {
    const doctorCode = await runDoctor(args.includes("--fix"), args.includes("--json"), {
      summary: args.includes("--summary"),
      ...(category ? { category: category as (typeof DOCTOR_CATEGORIES)[number] } : {}),
    });
    if (postDoctorFix) await postDoctorFix(doctorCode === EXIT.OK ? "done" : "error");
    process.exit(doctorCode);
  } catch (e) {
    if (postDoctorFix) await postDoctorFix("error");
    throw e;
  }
}

if (args[0] === "completions") {
  validateFlags({ maxPositional: 1, usage: "ra completions bash|zsh|fish" });
  const { generateCompletions, COMPLETION_SHELLS } = await import("./completions.ts");
  const script = generateCompletions(args[1] ?? "");
  if (!script) {
    console.error(`ra completions: usage: ra completions ${COMPLETION_SHELLS.join("|")}`);
    process.exit(EXIT.USAGE);
  }
  console.log(script);
  process.exit(0);
}

if (args[0] === "selfcheck") {
  validateFlags({ maxPositional: 0, usage: "ra selfcheck" });
  loadEnv(ANUBIS_HOME);
  const cfg = loadRaConfig(ANUBIS_HOME);
  const { formatSelfcheck } = await import("../../anubis/src/selfcheck.ts");
  const { ok, text } = await formatSelfcheck(cfg, process.env as Record<string, string | undefined>);
  console.log(text);
  process.exit(ok ? 0 : 1);
}

if (args[0] === "security") {
  const positionals = validateFlags({ bool: ["--json"], value: ["--cwd", "--max-blob-bytes"], maxPositional: 1, usage: "ra security scan-history [--cwd DIR] [--json] [--max-blob-bytes N]" });
  if (positionals[0] !== "scan-history") {
    console.error(`ra security: unknown subcommand '${boundCliText(positionals[0] ?? "", "subcommand", "security")}'. Usage: ra security scan-history [--cwd DIR] [--json] [--max-blob-bytes N]`);
    process.exit(EXIT.USAGE);
  }
  const maxBlobFlag = flagValue("--max-blob-bytes");
  if (maxBlobFlag !== undefined && !/^\d+$/.test(maxBlobFlag)) {
    console.error("ra security scan-history: --max-blob-bytes needs a non-negative integer");
    process.exit(EXIT.USAGE);
  }
  const { scanHistory, formatScanReport, SecretScanError } = await import("./security/secret-scan.ts");
  const postSecurityScan = cliTreePoster("security-scan-history", { runId: `security-scan-history-${Date.now().toString(36)}` });
  void postSecurityScan("running");
  try {
    const report = scanHistory(flagValue("--cwd") ? resolve(flagValue("--cwd")!) : process.cwd(), {
      ...(maxBlobFlag !== undefined ? { maxBlobBytes: Number(maxBlobFlag) } : {}),
    });
    console.log(args.includes("--json") ? JSON.stringify(report, null, 2) : formatScanReport(report));
    await postSecurityScan(report.suspected > 0 ? "error" : "done");
    process.exit(report.suspected > 0 ? EXIT.RUNTIME : EXIT.OK);
  } catch (e) {
    await postSecurityScan("error");
    if (e instanceof SecretScanError) { console.error(`ra security scan-history: ${boundCliText(e.message, "error", "security scan-history", CLI_PROSE_MAX)}`); process.exit(EXIT.RUNTIME); }
    throw e;
  }
}

if (args[0] === "benchmark" || args[0] === "bench") {
  validateFlags({
    value: ["--cwd", "--suite", "--model", "--runs", "--budget", "--profile", "--tasks", "--endpoint", "--port", "--repo", "--n", "--limit", "--local-dir", "--cache-dir", "--local-model", "--cloud-model", "--local-endpoint-class", "--resume", "--run", "--profiles", "--arms", "--seed", "--deadline-ms", "--artifact", "--file", "--task-file", "--trajectory-file", "--session-file", "--candidate", "--out", "--adapter"],
    bool: ["--json", "--live", "--force", "--generic", "--coder", "--coder-first", "--ownwork", "--controls", "--no-pace", "--keep-scratch"],
    maxPositional: 2,
    usage: "ra bench list|controls|plan|summary|run --suite tb|pro|ownwork --model <id>|external <suite> --model <id>|hybrid plan|run|summary [--json]",
  });
  const sub = args[1];
  const cwdFlag = args.indexOf("--cwd");
  if (cwdFlag >= 0) {
    const dir = args[cwdFlag + 1];
    if (!dir || dir.startsWith("--")) { console.error("ra benchmark: --cwd needs a directory"); process.exit(EXIT.USAGE); }
    const { setBenchmarkRoot } = await import("./benchmark/runner.ts");
    setBenchmarkRoot(resolve(dir));
  }
  if (sub === "init") {
    // P4.6 residual (loop 1316Z): bench init scaffolds benchmark
    // dirs — post running->done/error; --cwd path never sent,
    // flag/usage errors above stay unposted.
    const postBenchInitTree = cliTreePoster("bench-init", { runId: `bench-init-${Date.now().toString(36)}` });
    void postBenchInitTree("running");
    try {
      const { benchmarkInit } = await import("./benchmark/runner.ts");
      benchmarkInit();
    } catch (e) {
      await postBenchInitTree("error");
      throw e;
    }
    await postBenchInitTree("done");
    process.exit(0);
  }
  if (sub === "smoke") {
    // P4.6 residual (loop 1316Z): bench smoke runs the smoke
    // scenario — post running->done/error mirroring its exit
    // code; --cwd path never sent, usage errors unposted.
    const postBenchSmokeTree = cliTreePoster("bench-smoke", { runId: `bench-smoke-${Date.now().toString(36)}` });
    void postBenchSmokeTree("running");
    let smokeCode: number;
    try {
      const { benchmarkSmoke } = await import("./benchmark/runner.ts");
      smokeCode = await benchmarkSmoke();
    } catch (e) {
      await postBenchSmokeTree("error");
      throw e;
    }
    await postBenchSmokeTree(smokeCode === 0 ? "done" : "error");
    process.exit(smokeCode);
  }
  // P7 M5 §18 hybrid bench: local-only vs cloud-only vs hybrid vs hybrid+experience.
  if (sub === "hybrid") {
    const hsub = args[2] ?? "plan";
    const asJson = args.includes("--json");
    const benchCwd = flagValue("--cwd") ? resolve(flagValue("--cwd")!) : RA_ROOT;
    const suiteFlag = flagValue("--suite") ?? "all";
    if (!["tb", "pro", "ownwork", "all"].includes(suiteFlag)) { console.error("ra bench hybrid: --suite must be tb, pro, ownwork or all"); process.exit(EXIT.USAGE); }
    const hybrid = await import("./bench/hybrid.ts");
    // P4.6 (loop 0946Z): hybrid run posts running->done/error;
    // plan/summary read-only + usage errors stay unposted, model
    // ids/paths never sent. Poster set only after run validation.
    let postHybridTree: ReturnType<typeof cliTreePoster> | undefined;
    try {
      if (hsub === "plan") {
        const plan = hybrid.buildHybridPlan(suiteFlag as "tb" | "pro" | "ownwork" | "all", benchCwd);
        console.log(asJson ? JSON.stringify(plan, null, 2) : hybrid.formatHybridPlan(plan));
        process.exit(EXIT.OK);
      }
      if (hsub === "summary") {
        const runFlag = flagValue("--run");
        if (runFlag !== undefined && !runFlag) { console.error("ra bench hybrid summary: --run needs a run id (e.g. hybrid-2026-12-07T04-57-50)"); process.exit(EXIT.USAGE); }
        if (runFlag) {
          const summary = hybrid.loadHybridSummaryByRun(runFlag, benchCwd);
          if (!summary) { console.error(`ra bench hybrid summary: no summary for run '${boundCliText(runFlag, "runId", "bench hybrid summary")}'`); process.exit(EXIT.RUNTIME); }
          const reason = hybrid.hybridNonMeasurementReason(summary);
          if (asJson) { console.log(JSON.stringify(summary, null, 2)); process.exit(EXIT.OK); }
          console.log(hybrid.formatHybridSummary(summary));
          if (reason) console.log(`\nnon-measurement: ${boundCliText(reason, "reason", "bench hybrid summary", CLI_PROSE_MAX)}`);
          process.exit(EXIT.OK);
        }
        const selection = hybrid.selectHybridSummary(benchCwd);
        if (!selection) { console.error("ra bench hybrid summary: no hybrid summary yet — run `ra bench hybrid run --suite all` first"); process.exit(EXIT.RUNTIME); }
        if (asJson) { console.log(JSON.stringify(selection.summary, null, 2)); process.exit(EXIT.OK); }
        console.log(hybrid.formatHybridSummary(selection.summary));
        const skippedText = formatHybridSkippedCli(selection.skipped); if (skippedText) console.log(skippedText);
        const ownReason = hybrid.hybridNonMeasurementReason(selection.summary);
        if (ownReason) console.log(`\nnon-measurement: ${boundCliText(ownReason, "reason", "bench hybrid summary", CLI_PROSE_MAX)} — no measurable hybrid run on disk yet`);
        process.exit(EXIT.OK);
      }
      if (hsub === "run") {
        const live = args.includes("--live");
        const resume = flagValue("--resume");
        if (resume !== undefined && !resume) { console.error("ra bench hybrid run: --resume needs a run id (e.g. hybrid-2026-12-08T13-43-57)"); process.exit(EXIT.USAGE); }
        const localModel = flagValue("--local-model");
        const cloudModel = flagValue("--cloud-model");
        const localEndpointClass = flagValue("--local-endpoint-class");
        if (localEndpointClass !== undefined && localEndpointClass !== "local" && localEndpointClass !== "external") { console.error("ra bench hybrid run: --local-endpoint-class must be local or external"); process.exit(EXIT.USAGE); }
        if (live && !resume && (!localModel || !cloudModel)) { console.error("ra bench hybrid run --live: --local-model and --cloud-model are required (pin both models so arms are attributable)"); process.exit(EXIT.USAGE); }
        // Resume: the meta sidecar is authoritative; explicitly passed
        // models/class must match it or the runner refuses by name.
        const resumeMeta = resume ? hybrid.loadHybridMeta(resume, hybrid.hybridRunsDir(benchCwd)) : null;
        if (resume && !resumeMeta) { console.error(`ra bench hybrid run: cannot resume '${boundCliText(resume, "runId", "bench hybrid run")}': no meta sidecar in benchmarks/runs/`); process.exit(EXIT.RUNTIME); }
        if (resumeMeta && live !== (resumeMeta.lane === "live")) { console.error(`ra bench hybrid run: --resume ${boundCliText(resume, "runId", "bench hybrid run")} is a ${boundCliText(resumeMeta.lane, "lane", "bench hybrid run")}-lane run; ${resumeMeta.lane === "live" ? "pass --live" : "drop --live"} to resume it`); process.exit(EXIT.USAGE); }
        const suiteForRun = (flagValue("--suite") ?? resumeMeta?.suite ?? suiteFlag) as "tb" | "pro" | "ownwork" | "all";
        const postHybrid = cliTreePoster("hybrid", { runId: `hybrid-${Date.now().toString(36)}` });
        postHybridTree = postHybrid;
        void postHybrid("running");
        const { summary, rows } = live
          ? await hybrid.runHybridLive({ suite: suiteForRun, localModel: localModel ?? resumeMeta!.localModel, cloudModel: cloudModel ?? resumeMeta!.cloudModel, cwd: benchCwd, ...(localEndpointClass ? { localEndpointClass: localEndpointClass as "local" | "external" } : resumeMeta && resumeMeta.localEndpointClass !== "url-derived" ? { localEndpointClass: resumeMeta.localEndpointClass } : {}), ...(resume ? { resume } : {}) })
          : await hybrid.runHybridRecorded({ suite: suiteForRun, cwd: benchCwd, ...(localModel ? { localModel } : resumeMeta ? { localModel: resumeMeta.localModel } : {}), ...(cloudModel ? { cloudModel } : resumeMeta ? { cloudModel: resumeMeta.cloudModel } : {}), ...(resume ? { resume } : {}) });
        console.log(asJson ? JSON.stringify(summary, null, 2) : hybrid.formatHybridSummary(summary));
        console.log(`rows: benchmarks/runs/${boundCliText(summary.runId, "runId", "bench hybrid run")}.jsonl · summary: benchmarks/runs/${boundCliText(summary.runId, "runId", "bench hybrid run")}-summary.json (${rows.length} rows)`);
        await postHybrid("done");
        process.exit(EXIT.OK);
      }
      console.error(`ra bench hybrid: unknown subcommand '${boundCliText(hsub, "subcommand", "bench hybrid")}'. Usage: ra bench hybrid plan|run|summary [--suite tb|pro|ownwork|all] [--live --local-model <id> --cloud-model <id>] [--json]`);
      process.exit(EXIT.USAGE);
    } catch (e) {
      console.error(`ra bench hybrid: ${boundCliText(e instanceof Error ? e.message : e, "error", "bench hybrid", CLI_PROSE_MAX)}`);
      if (postHybridTree) await postHybridTree("error");
      process.exit(EXIT.RUNTIME);
    }
  }
  // P11.2 community-manifest readiness: generate/validate the board
  // manifest, dry-run the headless task contract, export ATIF from a
  // recorded session. Readiness only — submission is public and
  // needs the director's word; live runs need director budget.
  if (sub === "manifest") {
    const msub = args[2] ?? "show";
    const asJson = args.includes("--json");
    if (args.includes("--live")) { console.error("ra bench manifest: live headless runs are not authorized here (director budget + live runner queued, ROADMAP P11.2); dry-run only"); process.exit(EXIT.USAGE); }
    if (!["show", "validate", "dry-run", "atif"].includes(msub)) { console.error(`ra bench manifest: unknown subcommand '${boundCliText(msub, "subcommand", "bench manifest")}'. Usage: ra bench manifest [show|validate|dry-run|atif] [--artifact PATH] [--file PATH] [--task-file PATH] [--session-file PATH] [--json]`); process.exit(EXIT.USAGE); }
    let postManifestDryRun: ReturnType<typeof cliTreePoster> | undefined;
    try {
      const manifestMod = await import("./bench/manifest.ts");
      const readCapped = (path: string, what: string): string => {
        const r = readTextFileBounded(path, manifestMod.MAX_TASK_FILE_BYTES * 16);
        if (!r.ok) throw new manifestMod.ManifestError(r.reason === "too_large"
          ? `${what}: file exceeds ${manifestMod.MAX_TASK_FILE_BYTES * 16} bytes — refused`
          : `${what}: cannot read file (${r.reason})`);
        return r.text;
      };
      if (msub === "show") {
        const artifactPath = flagValue("--artifact");
        const artifactRead = artifactPath ? readFileBounded(artifactPath, CLI_ARTIFACT_MAX_BYTES) : undefined;
        if (artifactRead && !artifactRead.ok) throw new manifestMod.ManifestError(`artifact: ${artifactRead.reason === "too_large" ? `file exceeds ${CLI_ARTIFACT_MAX_BYTES} bytes — refused` : `cannot read file (${artifactRead.reason})`}`);
        const artifact = artifactPath && artifactRead?.ok
          ? { name: artifactPath.split(/[\\/]/).pop()!, bytes: new Uint8Array(artifactRead.buf) }
          : undefined;
        const manifest = manifestMod.buildCommunityManifest({ version: RA_VERSION, ...(artifact ? { artifact } : {}) });
        const errors = manifestMod.validateCommunityManifest(manifest);
        if (errors.length) { console.error(`ra bench manifest: generated manifest invalid: ${boundCliJoin(errors, "bench manifest", "; ", "errors", CLI_PROSE_MAX)}`); process.exit(EXIT.RUNTIME); }
        console.log(asJson ? JSON.stringify(manifest, null, 2) : manifestMod.formatManifestSummary(manifest));
        process.exit(EXIT.OK);
      }
      if (msub === "validate") {
        const file = flagValue("--file");
        if (!file) { console.error("ra bench manifest validate: --file <manifest.json> is required"); process.exit(EXIT.USAGE); }
        let parsed: unknown;
        try { parsed = JSON.parse(readCapped(file, "manifest file")); }
        catch { console.error("ra bench manifest validate: file is not valid JSON"); process.exit(EXIT.RUNTIME); }
        const errors = manifestMod.validateCommunityManifest(parsed);
        if (asJson) console.log(JSON.stringify({ valid: errors.length === 0, errors }, null, 2));
        else console.log(errors.length ? `manifest INVALID:\n${boundCliJoin(errors.map((e) => `  - ${boundCliText(e, "error", "bench manifest", CLI_PROSE_MAX)}`), "bench manifest", "\n", "errors", CLI_PROSE_MAX + 4)}` : "manifest valid (readiness only — submission gated on director word)");
        process.exit(errors.length ? EXIT.RUNTIME : EXIT.OK);
      }
      if (msub === "dry-run") {
        const taskFile = flagValue("--task-file");
        if (!taskFile) { console.error("ra bench manifest dry-run: --task-file <path> is required"); process.exit(EXIT.USAGE); }
        postManifestDryRun = cliTreePoster("bench-manifest-dry-run", { runId: `bench-manifest-dry-run-${Date.now().toString(36)}` });
        void postManifestDryRun("running");
        const result = manifestMod.dryRunHeadless(readCapped(taskFile, "task file"), { version: RA_VERSION });
        if (asJson) console.log(JSON.stringify(result, null, 2));
        else {
          console.log(formatManifestDryRunCli(result, manifestMod.formatManifestSummary(result.manifest)));
        }
        await postManifestDryRun(result.manifestErrors.length ? "error" : "done");
        process.exit(result.manifestErrors.length ? EXIT.RUNTIME : EXIT.OK);
      }
      // atif: export a recorded session file (JSON) as ATIF trajectory.
      const sessionFile = flagValue("--session-file");
      if (!sessionFile) { console.error("ra bench manifest atif: --session-file <session.json> is required"); process.exit(EXIT.USAGE); }
      let rawSession: unknown;
      try { rawSession = JSON.parse(readCapped(sessionFile, "session file")); }
      catch { console.error("ra bench manifest atif: session file is not valid JSON"); process.exit(EXIT.RUNTIME); }
      const { normalizeSession } = await import("./server/session.ts");
      const session = normalizeSession(rawSession, "");
      if (!session) { console.error("ra bench manifest atif: session file shape unusable (no messages)"); process.exit(EXIT.RUNTIME); }
      const atif = manifestMod.sessionToAtif(session, { version: RA_VERSION });
      const errors = manifestMod.validateAtif(atif);
      if (errors.length) { console.error(`ra bench manifest atif: export invalid: ${boundCliJoin(errors, "bench manifest", "; ", "errors", CLI_PROSE_MAX)}`); process.exit(EXIT.RUNTIME); }
      console.log(JSON.stringify(atif, null, 2));
      process.exit(EXIT.OK);
    } catch (e) {
      if (postManifestDryRun) await postManifestDryRun("error");
      console.error(`ra bench manifest: ${boundCliText(e instanceof Error ? e.message : e, "error", "bench manifest", CLI_PROSE_MAX)}`);
      process.exit(EXIT.RUNTIME);
    }
  }
  // P11.5 Qwen4 external bar: their board numbers, labelled
  // external in every output; --candidate judges an RA summary
  // comparability-guarded (mock/recorded can never beat/match).
  // No live runs here — attempting the bar needs director budget.
  if (sub === "external-bar") {
    const asJson = args.includes("--json");
    if (args.includes("--live")) { console.error("ra bench external-bar: no live runs here (attempting the bar needs director budget, ROADMAP P11.5); recorded bar + candidate judging only"); process.exit(EXIT.USAGE); }
    try {
      const barMod = await import("./bench/external-bar.ts");
      const candidateFile = flagValue("--candidate");
      if (!candidateFile) {
        const bar = barMod.qwen4ExternalBar();
        console.log(asJson ? JSON.stringify(bar, null, 2) : barMod.formatExternalBar(bar));
        process.exit(EXIT.OK);
      }
      const candRead = readTextFileBounded(candidateFile, 256 * 1024);
      if (!candRead.ok) { console.error(candRead.reason === "too_large" ? "ra bench external-bar: candidate file exceeds 262144 bytes — refused" : `ra bench external-bar: cannot read candidate file (${candRead.reason})`); process.exit(EXIT.USAGE); }
      const text = candRead.text;
      let parsed: unknown;
      try { parsed = JSON.parse(text); }
      catch { console.error("ra bench external-bar: candidate file is not valid JSON"); process.exit(EXIT.RUNTIME); }
      const ev = barMod.evaluateExternalBar(parsed);
      console.log(asJson ? JSON.stringify(ev, null, 2) : barMod.formatExternalBarEvaluation(ev));
      process.exit(ev.comparable ? EXIT.OK : EXIT.RUNTIME);
    } catch (e) {
      console.error(`ra bench external-bar: ${boundCliText(e instanceof Error ? e.message : e, "error", "bench external-bar", CLI_PROSE_MAX)}`);
      process.exit(EXIT.RUNTIME);
    }
  }
  // P10.6a benchmark protocol adapter: pinned manifest + seeded paired
  // order, dry-run/mock only. Live protocol runs need director budget
  // and a live adapter (queued in ROADMAP P10.6) — --live refuses here.
  if (sub === "protocol") {
    const psub = args[2] ?? "plan";
    const asJson = args.includes("--json");
    if (args.includes("--live")) { console.error("ra bench protocol: live protocol runs are not authorized here (director budget + live adapter queued, ROADMAP P10.6); dry-run/mock only"); process.exit(EXIT.USAGE); }
    if (psub !== "plan" && psub !== "dry-run") { console.error(`ra bench protocol: unknown subcommand '${boundCliText(psub, "subcommand", "bench protocol")}'. Usage: ra bench protocol plan|dry-run [--suite tb|pro] [--arms generic,bare,minimal] [--model <id>] [--seed N] [--runs K] [--budget USD] [--out FILE [--force]] [--json]`); process.exit(EXIT.USAGE); }
    const outFlag = flagValue("--out");
    if (args.includes("--out") && !outFlag) { console.error("ra bench protocol: --out needs a FILE path"); process.exit(EXIT.USAGE); }
    if (outFlag && psub !== "dry-run") { console.error("ra bench protocol: --out persists dry-run rows; plan produces no rows (use dry-run --out FILE)"); process.exit(EXIT.USAGE); }
    if (args.includes("--force") && !outFlag) { console.error("ra bench protocol: --force only applies with --out FILE"); process.exit(EXIT.USAGE); }
    const benchCwd = flagValue("--cwd") ? resolve(flagValue("--cwd")!) : RA_ROOT;
    const suiteFlag = flagValue("--suite") ?? "tb";
    if (suiteFlag !== "tb" && suiteFlag !== "pro") { console.error("ra bench protocol: --suite must be tb or pro"); process.exit(EXIT.USAGE); }
    const seedFlag = flagValue("--seed");
    if (seedFlag != null && !/^-?\d+$/.test(seedFlag)) { console.error("ra bench protocol: --seed needs an integer"); process.exit(EXIT.USAGE); }
    const runsFlag = flagValue("--runs");
    if (runsFlag != null && !/^\d+$/.test(runsFlag)) { console.error("ra bench protocol: --runs needs a positive integer"); process.exit(EXIT.USAGE); }
    const budgetFlag = flagValue("--budget");
    if (budgetFlag != null && !(Number.isFinite(Number(budgetFlag)) && Number(budgetFlag) >= 0)) { console.error("ra bench protocol: --budget needs a finite non-negative USD amount"); process.exit(EXIT.USAGE); }
    const deadlineFlag = flagValue("--deadline-ms");
    if (deadlineFlag != null && !/^\d+$/.test(deadlineFlag)) { console.error("ra bench protocol: --deadline-ms needs a positive integer"); process.exit(EXIT.USAGE); }
    let postProtocolDryRun: ReturnType<typeof cliTreePoster> | undefined;
    try {
      const protocol = await import("./bench/protocol.ts");
      const tasksMod = await import("./bench/tasks.ts");
      const { armProfile, isArmId } = await import("./harness/arms.ts");
      const { profileFingerprint } = await import("./harness/selector.ts");
      const suiteTasks = tasksMod.loadSuite(suiteFlag, tasksMod.defaultTasksRoot(benchCwd));
      const pins = suiteTasks.map((t) => protocol.pinTask(t));
      const armIds = (flagValue("--arms") ?? "generic,bare,minimal").split(",").map((s) => s.trim()).filter(Boolean);
      for (const id of armIds) {
        if (!isArmId(id)) { console.error(`ra bench protocol: unknown arm '${boundCliText(id, "arm", "bench protocol")}' (expected generic, bare or minimal; external/hybrid arms need a live adapter, queued)`); process.exit(EXIT.USAGE); }
      }
      if (psub === "dry-run") {
        postProtocolDryRun = cliTreePoster("bench-protocol-dry-run", { runId: `bench-protocol-dry-run-${Date.now().toString(36)}` });
        void postProtocolDryRun("running");
      }
      const manifest = protocol.buildProtocolManifest({
        runId: `protocol-${psub}-${suiteFlag}-seed${seedFlag ?? "1"}`,
        lane: psub === "dry-run" ? "dry-run" : "mock",
        seed: seedFlag != null ? Number(seedFlag) : 1,
        repeats: runsFlag != null ? Number(runsFlag) : 3,
        deadlineMs: deadlineFlag != null ? Number(deadlineFlag) : Math.max(...pins.map((p) => p.timeoutMs)),
        platform: `${process.platform}/${process.arch}`,
        tasks: pins,
        arms: armIds.map((id) => ({
          id: `E-${id}`,
          kind: "ra-arm" as const,
          armId: id as "generic" | "bare" | "minimal",
          agentVersion: `ra ${RA_VERSION}`,
          modelRequested: flagValue("--model") ?? "none (dry-run, no model called)",
          profileFingerprint: profileFingerprint(armProfile(id as "generic" | "bare" | "minimal")),
          permissions: "accept-edits" as const,
          budgetUsd: budgetFlag != null ? Number(budgetFlag) : null,
        })),
      });
      const drift = protocol.verifyManifestPins(manifest, suiteTasks.map((t) => protocol.pinTask(t)));
      if (drift.length) { if (postProtocolDryRun) await postProtocolDryRun("error"); console.error(`ra bench protocol: pin drift: ${boundCliJoin(drift, "bench protocol", "; ", "drift entries", CLI_PROSE_MAX)}`); process.exit(EXIT.RUNTIME); }
      const cells = protocol.planPairedOrder(manifest);
      if (psub === "plan") {
        if (asJson) { console.log(JSON.stringify({ manifest, cells }, null, 2)); process.exit(EXIT.OK); }
        console.log(formatProtocolPlanHeaderCli(manifest));
        console.log(`${manifest.tasks.length} tasks × ${manifest.arms.length} arms (${boundCliJoin(manifest.arms.map((a) => a.id), "bench protocol", ", ", "arms")}) × ${manifest.repeats} repeats = ${cells.length} cells · deadline ${manifest.deadlineMs}ms · budget ${manifest.arms[0]!.budgetUsd === null ? "none authorized (dry-run)" : `$${manifest.arms[0]!.budgetUsd}/arm hard stop`}`);
        console.log(`paired order (first 12): ${boundCliJoin(cells.slice(0, 12).map((c) => `${boundCliText(c.armId, "armId", "bench protocol")}@${boundCliText(c.taskId, "taskId", "bench protocol")}#${c.trial}`), "bench protocol", " → ", "cells", 1100)}${cells.length > 12 ? " → …" : ""}`);
        console.log("dry-run: ra bench protocol dry-run (mock adapter, not-run rows, promotion refused)");
        process.exit(EXIT.OK);
      }
      const rows = await protocol.runProtocol(manifest, protocol.mockAdapter());
      const report = protocol.buildProtocolReport(manifest, rows);
      // P10.6(a) residual: persist redacted JSONL rows (refuses
      // overwrite unless --force; writer fsyncs, returns row hash).
      const rowsFile = outFlag
        ? protocol.writeProtocolRowsJsonl(resolve(outFlag), rows, { force: args.includes("--force") })
        : null;
      if (asJson) {
        console.log(JSON.stringify({ manifest, rows, report, ...(rowsFile ? { rowsFile } : {}) }, null, 2));
      } else {
        console.log(protocol.formatProtocolReport(report));
        if (rowsFile) console.log(formatProtocolRowsFileCli(rowsFile));
      }
      if (postProtocolDryRun) await postProtocolDryRun("done");
      process.exit(EXIT.OK);
    } catch (e) {
      if (postProtocolDryRun) await postProtocolDryRun("error");
      console.error(`ra bench protocol: ${boundCliText(e instanceof Error ? e.message : e, "error", "bench protocol", CLI_PROSE_MAX)}`);
      process.exit(EXIT.RUNTIME);
    }
  }
  // P4.10 constant-scaffold bench: list | controls | run --suite | plan | summary.
  if (sub === "list" || sub === "controls" || sub === "plan" || sub === "summary" || sub === "harvest" || (sub === "run" && (args.includes("--suite") || args.includes("--coder-first") || args.includes("--resume")))) {
    const asJson = args.includes("--json");
    // Bench paths anchor at the RA repo root; --cwd is an explicit
    // repo-root override, never the shell's cwd by default.
    const benchCwd = flagValue("--cwd") ? resolve(flagValue("--cwd")!) : RA_ROOT;
    const tasks = await import("./bench/tasks.ts");
    try {
      if (sub === "list") {
        const suiteFlag = flagValue("--suite");
        if (suiteFlag && suiteFlag !== "tb" && suiteFlag !== "pro") { console.error("ra bench list: --suite must be tb or pro"); process.exit(EXIT.USAGE); }
        const suites = suiteFlag ? { [suiteFlag]: tasks.loadSuite(suiteFlag as "tb" | "pro", tasks.defaultTasksRoot(benchCwd)) } : tasks.loadAllSuites(tasks.defaultTasksRoot(benchCwd));
        const flat = Object.values(suites).flat();
        if (args.includes("--controls")) {
          const controls = await tasks.runControls(flat);
          const ok = controls.every((c) => c.ok);
          console.log(asJson ? JSON.stringify({ controls, ok }, null, 2) : formatBenchControlsCliList(controls));
          process.exit(ok ? EXIT.OK : EXIT.RUNTIME);
        }
        console.log(asJson
          ? JSON.stringify(flat.map((t) => t.meta), null, 2)
          : formatBenchTaskCliList(flat));
        process.exit(EXIT.OK);
      }
      if (sub === "controls") {
        const suites = tasks.loadAllSuites(tasks.defaultTasksRoot(benchCwd));
        const controls = await tasks.runControls([...suites.tb, ...suites.pro, ...suites.ownwork]);
        const ok = controls.every((c) => c.ok);
        console.log(asJson ? JSON.stringify({ controls, ok }, null, 2) : formatBenchControlsCliList(controls));
        process.exit(ok ? EXIT.OK : EXIT.RUNTIME);
      }
      if (sub === "harvest") {
        // P6.4 own-work harvest: real commits → bench tasks, controls
        // re-run; failures dropped with reasons. Reads history only.
        const repo = flagValue("--repo");
        if (!repo) { console.error("ra bench harvest: usage: ra bench harvest --repo <path> [--n N] [--json]"); process.exit(EXIT.USAGE); }
        const nFlag = flagValue("--n");
        if (nFlag != null && !/^\d+$/.test(nFlag)) { console.error("ra bench harvest: --n needs a positive integer"); process.exit(EXIT.USAGE); }
        const { harvestTasks } = await import("./bench/harvest.ts");
        const tasksMod = await import("./bench/tasks.ts");
        const result = await harvestTasks(resolve(repo), { n: nFlag ? Number(nFlag) : 3, tasksRoot: tasksMod.defaultTasksRoot(benchCwd) });
        if (asJson) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(formatBenchHarvestCli(repo, result));
        }
        process.exit(result.kept.length ? EXIT.OK : EXIT.RUNTIME);
      }
      if (sub === "plan") {
        const { buildLivePlan, buildCoderPlan } = await import("./bench/run.ts");
        if (args.includes("--ownwork")) {
          const tasksMod = await import("./bench/tasks.ts");
          const root = tasksMod.defaultTasksRoot(benchCwd);
          const { existsSync } = await import("node:fs");
          if (!existsSync(join(root, "ownwork"))) {
            console.error("ra bench plan --ownwork: no ownwork tasks yet — run `ra bench harvest --repo <path>` first");
            process.exit(EXIT.RUNTIME);
          }
          const own = tasksMod.loadSuite("ownwork", root);
          if (asJson) {
            console.log(JSON.stringify({ suite: "ownwork", tasks: own.map((t) => ({ id: t.meta.id, title: t.meta.title, difficulty: t.meta.difficulty, provenance: t.meta.provenance })) }, null, 2));
          } else {
            console.log(formatBenchOwnworkPlanCli(own));
          }
          process.exit(EXIT.OK);
        }
        const runsFlag = flagValue("--runs");
        if (runsFlag != null && !/^\d+$/.test(runsFlag)) { console.error("ra bench plan: --runs needs a positive integer"); process.exit(EXIT.USAGE); }
        const profilesFlag = flagValue("--profiles");
        if (args.includes("--coder")) {
          // Coder-first subset (director order 2026-12-05): coder-family
          // profiles + generic legs, TB first, cheapest cell first.
          const plan = buildCoderPlan({ cwd: benchCwd, runs: runsFlag ? Number(runsFlag) : undefined });
          if (asJson) {
            console.log(JSON.stringify(plan, null, 2));
          } else {
            console.log(formatBenchCoderPlanCli(plan));
          }
          process.exit(EXIT.OK);
        }
        const plan = buildLivePlan({ cwd: benchCwd, runs: runsFlag ? Number(runsFlag) : undefined, profileIds: profilesFlag ? profilesFlag.split(",").map((s) => s.trim()).filter(Boolean) : undefined });
        if (asJson) {
          console.log(JSON.stringify(plan, null, 2));
        } else {
          console.log(formatBenchLivePlanCli(plan));
        }
        process.exit(EXIT.OK);
      }
      if (sub === "summary") {
        const { existsSync } = await import("node:fs");
        // --run <id>: summary rebuilt from checkpointed rows on
        // demand (partial runs included, labelled PARTIAL x/y).
        const runFlag = flagValue("--run");
        if (runFlag !== undefined && !runFlag) { console.error("ra bench summary: --run needs a run id (e.g. bench-2026-12-09T01-02-03)"); process.exit(EXIT.USAGE); }
        let summary;
        if (runFlag) {
          const { summarizeBenchRun } = await import("./bench/run.ts");
          summary = summarizeBenchRun(runFlag, benchCwd);
          if (!summary) { console.error(`ra bench summary: no checkpointed run '${boundCliText(runFlag, "run", "bench summary")}' (no meta sidecar in benchmarks/runs/)`); process.exit(EXIT.RUNTIME); }
        } else {
          const latestPath = join(benchCwd, "benchmarks", "runs", "bench-summary-latest.json");
          if (!existsSync(latestPath)) {
            console.error("ra bench summary: no bench summary yet — run `ra bench run --suite tb --model <id>` first");
            process.exit(EXIT.RUNTIME);
          }
          summary = JSON.parse(cliReadText(latestPath, 8 * 1024 * 1024, "ra bench summary"));
        }
        const { loadEvalStatusStore, defaultStatusPath } = await import("./bench/status.ts");
        const store = loadEvalStatusStore(defaultStatusPath(benchCwd));
        if (asJson) {
          console.log(JSON.stringify({ summary, tuned: store.tuned }, null, 2));
        } else {
          console.log(formatBenchSummaryCli(summary, store.tuned));
          const { formatParetoReport, paretoFromScores } = await import("./bench/pareto.ts");
          console.log(formatParetoReport(summary.pareto ?? paretoFromScores(summary.scores, summary.model)));
          console.log(formatBenchTransitionsCli(summary.transitions, Object.keys(store.tuned)));
        }
        process.exit(EXIT.OK);
      }
      // sub === "run" with --coder-first: the coder subset in fire
      // order (TB first, cheapest first), paced like any live wave.
      if (args.includes("--coder-first")) {
        const runsFlag = flagValue("--runs");
        if (runsFlag != null && !/^\d+$/.test(runsFlag)) { console.error("ra bench run: --runs needs a positive integer"); process.exit(EXIT.USAGE); }
        const budgetFlag = flagValue("--budget");
        if (budgetFlag != null && !/^\d+(\.\d+)?$/.test(budgetFlag)) { console.error("ra bench run: --budget needs a USD amount"); process.exit(EXIT.USAGE); }
        const port = portFlag("--port", "ra bench run --port N") ?? 8080;
        const emitTree = treeEventEmitter(port); /* deadline-bounded poster (tree-event.ts): no daemon listening: the bench still runs */
        const pacing = args.includes("--live") && !args.includes("--no-pace")
          ? { ledger: (await import("./usage-lanes.ts")).sharedLaneLedger(loadRaConfig(ANUBIS_HOME)) }
          : undefined;
        const { runCoderFirst } = await import("./bench/run.ts");
        const result = await runCoderFirst({
          runs: runsFlag ? Number(runsFlag) : 3,
          live: args.includes("--live"),
          budgetUsd: budgetFlag ? Number(budgetFlag) : undefined,
          pacing,
          emitTree,
          cwd: benchCwd,
          onGroup: asJson ? undefined : (label) => console.log(`coder-first: ${label}`),
        });
        if (asJson) {
          console.log(JSON.stringify({ plan: { cells: result.plan.cells.length, coderProfileIds: result.plan.coderProfileIds, totalEstTokens: result.plan.totalEstTokens }, summaries: result.summaries, budgetExceeded: result.budgetExceeded, stoppedReason: result.stoppedReason }, null, 2));
        } else {
          console.log(formatBenchCoderFirstCli(result));
        }
        if (result.budgetExceeded) process.exit(EXIT.BUDGET);
        process.exit(result.rows.length && result.rows.every((r) => r.pass) ? EXIT.OK : EXIT.RUNTIME);
      }
      // sub === "run" with --suite (or --resume <runid>: suite/model/
      // profiles/runs default from the run's meta sidecar; any flag
      // that disagrees with the meta refuses by name in runBench).
      const resume = flagValue("--resume");
      if (resume !== undefined && !resume) { console.error("ra bench run: --resume needs a run id (e.g. bench-2026-12-09T01-02-03)"); process.exit(EXIT.USAGE); }
      let resumeMeta;
      if (resume) {
        const { loadBenchMeta } = await import("./bench/run.ts");
        resumeMeta = loadBenchMeta(resume, join(benchCwd, "benchmarks", "runs"));
        if (!resumeMeta) { console.error(`ra bench run: cannot resume '${boundCliText(resume, "resume", "bench run")}': no meta sidecar in benchmarks/runs/`); process.exit(EXIT.RUNTIME); }
        if (args.includes("--live") !== resumeMeta.live) { console.error(`ra bench run: --resume ${boundCliText(resume, "resume", "bench run")} is a ${resumeMeta.live ? "live" : "recorded"}-lane run; ${resumeMeta.live ? "pass --live" : "drop --live"} to resume it`); process.exit(EXIT.USAGE); }
      }
      const suite = flagValue("--suite") ?? resumeMeta?.suite;
      if (suite !== "tb" && suite !== "pro" && suite !== "ownwork") { console.error("ra bench run: --suite must be tb, pro or ownwork"); process.exit(EXIT.USAGE); }
      const model = flagValue("--model") ?? resumeMeta?.model;
      if (!model) { console.error("ra bench run: --model is required (pin one model so results are attributable)"); process.exit(EXIT.USAGE); }
      const runsFlag = flagValue("--runs");
      if (runsFlag != null && !/^\d+$/.test(runsFlag)) { console.error("ra bench run: --runs needs a positive integer"); process.exit(EXIT.USAGE); }
      const budgetFlag = flagValue("--budget");
      if (budgetFlag != null && !/^\d+(\.\d+)?$/.test(budgetFlag)) { console.error("ra bench run: --budget needs a USD amount"); process.exit(EXIT.USAGE); }
      const profileIds: string[] = [];
      for (let i = 0; i < args.length; i++) if (args[i] === "--profile" && args[i + 1]) profileIds.push(args[i + 1]!);
      if (args.includes("--generic")) profileIds.push("generic");
      if (!profileIds.length && resumeMeta) profileIds.push(...resumeMeta.profileIds);
      if (!profileIds.length) {
        const { resolveRunHarness } = await import("./harness/wiring.ts");
        // Bench default is the candidate profile (bench earns the
        // evidence the P10.1 selector judges), never generic-by-default.
        profileIds.push(resolveRunHarness(model).selection.candidateId);
      }
      const port = portFlag("--port", "ra bench run --port N") ?? 8080;
      const emitTree = treeEventEmitter(port); /* deadline-bounded poster (tree-event.ts): no daemon listening: the bench still runs */
      // ROADMAP 518 residual: --adapter <profileId>=<adapterId>@<trainingHarness>
      // (repeatable) declares a leg ran adapter weights; the summary
      // stamps it and selector/tuned refuse adapter legs. Resume
      // defaults to the meta stamp; runBench refuses mismatches.
      const adapterProvenance: Record<string, { adapterId: string; trainingHarness: string }> = {};
      for (let i = 0; i < args.length; i++) {
        const a = args[i]!;
        if (a !== "--adapter" && !a.startsWith("--adapter=")) continue;
        const spec = a.startsWith("--adapter=") ? a.slice("--adapter=".length) : (args[i + 1] ?? "");
        const m = /^([^=@\s]+)=([^@\s]+)@([^@\s]+)$/.exec(spec);
        if (!m) { console.error("ra bench run: --adapter needs <profileId>=<adapterId>@<trainingHarness>"); process.exit(EXIT.USAGE); }
        if (adapterProvenance[m[1]!]) { console.error(`ra bench run: --adapter for '${boundCliText(m[1], "profile", "bench run")}' given twice`); process.exit(EXIT.USAGE); }
        adapterProvenance[m[1]!] = { adapterId: m[2]!, trainingHarness: m[3]! };
      }
      const { runBench } = await import("./bench/run.ts");
      // P5.1-prep: live waves pace against lane windows (refuse +
      // exact reset time, exit 5) unless --no-pace opts out.
      const pacing = args.includes("--live") && !args.includes("--no-pace")
        ? { ledger: (await import("./usage-lanes.ts")).sharedLaneLedger(loadRaConfig(ANUBIS_HOME)) }
        : undefined;
      const { summary, rows } = await runBench({
        suite: suite as "tb" | "pro" | "ownwork",
        model,
        pacing,
        profileIds,
        runs: runsFlag ? Number(runsFlag) : resumeMeta?.runs ?? 1,
        live: args.includes("--live"),
        endpoint: flagValue("--endpoint"),
        budgetUsd: budgetFlag ? Number(budgetFlag) : undefined,
        taskIds: flagValue("--tasks")?.split(",").map((s) => s.trim()).filter(Boolean) ?? resumeMeta?.taskIds,
        emitTree,
        keepScratch: args.includes("--keep-scratch"),
        cwd: benchCwd,
        resume,
        adapterProvenance: Object.keys(adapterProvenance).length
          ? adapterProvenance
          : resumeMeta?.adapterProvenance,
      });
      if (asJson) {
        console.log(JSON.stringify(summary, null, 2));
      } else {
        console.log(formatBenchRunCli(summary));
      }
      if (summary.budgetExceeded) process.exit(EXIT.BUDGET);
      process.exit(rows.every((r) => r.pass) ? EXIT.OK : EXIT.RUNTIME);
    } catch (e) {
      console.error(`ra bench: ${boundCliText(e instanceof Error ? e.message : e, "error", "bench", CLI_PROSE_MAX)}`);
      process.exit(classifyError(e));
    }
  }
  if (sub === "run") {
    // `ra bench run` without --suite/--coder-first used to fall into
    // the legacy smoke benchmark silently (W2 sweep): name the fix.
    if (args[0] === "bench") usageFail("ra bench run: --suite is required (fix: ra bench run --suite tb|pro|ownwork --model <id>; legacy scenarios: ra benchmark run <name|all>)");
    // P4.6 residual (loop 1446Z): legacy benchmark run posts
    // running->done/error mirroring its exit code (non-zero =
    // error PROVISIONAL); scenario name + --cwd path never sent,
    // the `ra bench run` usage failure above stays unposted.
    const postBenchmarkRunTree = cliTreePoster("benchmark-run", { runId: `benchmark-run-${Date.now().toString(36)}` });
    void postBenchmarkRunTree("running");
    let benchmarkCode: number;
    try {
      const { benchmarkRun } = await import("./benchmark/runner.ts");
      benchmarkCode = await benchmarkRun(args[2] ?? "smoke");
    } catch (e) {
      await postBenchmarkRunTree("error");
      throw e;
    }
    await postBenchmarkRunTree(benchmarkCode === 0 ? "done" : "error");
    process.exit(benchmarkCode);
  }
  if (sub === "external") {
    // ra bench external <suite> --model <m> [--limit N] [--cwd DIR] [--budget USD]
    //                        [--local-dir DIR] [--cache-dir DIR] [--keep-scratch]
    const suite = args[2];
    if (!suite || suite.startsWith("--")) {
      console.error("Usage: ra bench external <humanevalplus|mbppplus|polyglot-py> --model <model> [--limit N] [--cwd DIR]");
      process.exit(EXIT.USAGE);
    }
    const model = flagValue("--model");
    if (!model) {
      console.error("ra bench external: --model is required (pin one model so results are attributable)");
      process.exit(EXIT.USAGE);
    }
    const limit = flagValue("--limit");
    if (limit != null && !/^\d+$/.test(limit)) {
      console.error("ra bench external: --limit needs a positive integer");
      process.exit(EXIT.USAGE);
    }
    const budget = flagValue("--budget");
    if (budget != null && !/^\d+(\.\d+)?$/.test(budget)) {
      console.error("ra bench external: --budget needs a USD amount");
      process.exit(EXIT.USAGE);
    }
    // P4.6 (loop 1016Z): external bench posts running->done/error;
    // usage errors stay unposted, model id/suite/paths never sent.
    const postExternal = cliTreePoster("external", { runId: `external-${Date.now().toString(36)}` });
    void postExternal("running");
    const benchCwd = flagValue("--cwd");
    try {
      const { runExternalBench } = await import("./benchmark/external/run.ts");
      const report = await runExternalBench({
        suite,
        model,
        limit: limit ? Number(limit) : undefined,
        cacheDir: benchCwd ? join(resolve(benchCwd), ".cache") : undefined,
        localDir: flagValue("--local-dir"),
        outDir: benchCwd ? join(resolve(benchCwd), "runs") : undefined,
        keepScratch: args.includes("--keep-scratch"),
        budgetUsd: budget ? Number(budget) : undefined,
      });
      await postExternal(report.passAt1 >= 0 ? "done" : "error");
      process.exit(report.passAt1 >= 0 ? 0 : 1);
    } catch (e) {
      console.error(`ra bench external: ${boundCliText(e instanceof Error ? e.message : e, "error", "bench external", CLI_PROSE_MAX)}`);
      await postExternal("error");
      process.exit(classifyError(e));
    }
  }
  console.error("Usage: ra benchmark init|smoke|run <name>|external <suite> --model <model>|list|controls|plan|summary|run --suite tb|pro --model <model>");
  process.exit(EXIT.USAGE);
}

if (args.includes("--roles") || args[0] === "roles") {
  if (args[0] === "roles") validateFlags({ maxPositional: 0, usage: "ra roles" });
  const cfg = loadRaConfig(ANUBIS_HOME);
  const { preferLine, renderRolesTable } = await import("../../anubis/src/tui.ts");
  const { formatAssignments, resolveAll } = await import("../../anubis/src/router.ts");
  console.log(renderRolesTable(formatAssignments(resolveAll(cfg))));
  console.log(preferLine());
  process.exit(0);
}

if (args[0] === "warm") {
  validateFlags({ value: ["--model"], maxPositional: 0, usage: "ra warm [--model ID]" });
  // P4.6 (loop 0816Z): warm posts running->done/error, --model
  // value never sent. Usage errors above stay unposted; a throw
  // becomes an error node, then the EXIT.PROVIDER contract is
  // preserved. Return = done (exit 0, PROVISIONAL mirrors it).
  const postWarmTree = cliTreePoster("warm", { runId: `warm-${Date.now().toString(36)}` });
  void postWarmTree("running");
  // Phase 0.2 — load the small model on the LAN box so the next turn is warm.
  const cfg = loadRaConfig(ANUBIS_HOME);
  const env = loadEnv(ANUBIS_HOME);
  const keepAlive = env.OLLAMA_KEEP_ALIVE ?? "30m";
  const { warmOllama } = await import("../../anubis/src/ollama.ts");
  try {
    const r = await warmOllama(env, flagValue("--model") ?? cfg.small_model, keepAlive);
    console.log(`${APP_NAME} warm\n✓ ${boundCliText(r.model, "model", "warm")} loaded in ${(r.ms / 1000).toFixed(1)}s (keep_alive ${boundCliText(keepAlive, "keep_alive", "warm")})`);
  } catch (e) {
    console.error(`${APP_NAME} warm failed: ${boundCliText(e instanceof Error ? e.message : e, "error", "warm", CLI_PROSE_MAX)}`);
    await postWarmTree("error");
    process.exit(EXIT.PROVIDER);
  }
  await postWarmTree("done");
  process.exit(0);
}

if (args[0] === "status") {
  validateFlags({ value: ["--cwd"], bool: ["--json"], maxPositional: 0, usage: "ra status [--cwd DIR] [--json]" });
  const { loadLastRun } = await import("../../anubis/src/last-run.ts");
  const { formatRaStatus } = await import("../../anubis/src/ra-status.ts");
  const { formatReport, buildReport, loadUsage, setPriceOverrides, priceOverridesFromConfig } = await import("../../anubis/src/cost.ts");
  const cfg = loadRaConfig(ANUBIS_HOME);
  setPriceOverrides(priceOverridesFromConfig(cfg));
  const cwd = flagValue("--cwd") ?? process.cwd();
  const last = loadLastRun();
  // P4.4: show the harness profile actually in force for the configured
  // models, resolved through the same wiring layer the runner uses.
  const { resolveRunHarness, profileSummary } = await import("./harness/wiring.ts");
  const harnessFor = (m: string | null | undefined) => (m ? profileSummary(resolveRunHarness(m)) : null);
  const harness = { model: harnessFor(cfg.model), small: harnessFor(cfg.small_model) };
  // ROADMAP 517: lane windows on status — ledger-derived numbers and
  // the provider-reported snapshot side by side, each labelled;
  // absent headers stay ledger-only. A bad lanes config degrades to
  // a named line, never takes status down.
  const { LaneLedger, laneLedgerPath, laneWindowsFromConfig, formatProviderReported } = await import("./usage-lanes.ts");
  const { LANES: STATUS_LANES } = await import("./lanes.ts");
  let laneStates: ReturnType<LaneLedger["state"]>[] = [];
  let laneError: string | null = null;
  try {
    const ledger = new LaneLedger(laneLedgerPath(), laneWindowsFromConfig(cfg), () => Date.now(), new Set(STATUS_LANES.filter((l) => cfg.lanes?.[l])));
    laneStates = STATUS_LANES.map((l) => ledger.state(l));
  } catch (e) {
    laneError = e instanceof Error ? e.message : String(e);
  }
  const laneJson = laneStates.map((s) => ({ ...s, remainingTokens: Number.isFinite(s.remainingTokens) ? s.remainingTokens : null }));
  if (args.includes("--json")) {
    console.log(JSON.stringify({
      ok: true,
      command: "status",
      cwd,
      profile: cfg.profile ?? "default",
      model: cfg.model ?? null,
      small: cfg.small_model ?? null,
      harness,
      last: last ? {
        status: last.status ?? null,
        task: last.task,
        cwd: last.cwd ?? null,
        intent: last.intent ?? null,
        filesWritten: last.filesWritten,
        at: last.at,
      } : null,
      usage: buildReport(loadUsage()),
      lanes: laneJson,
      ...(laneError ? { lanesError: laneError } : {}),
    }, null, 2));
    process.exit(0);
  }
  const harnessLine = (label: string, h: ReturnType<typeof harnessFor>) =>
    h ? `Harness (${label}): ${boundCliText(h.profileId, "profile", "status")} (${boundCliText(h.tier, "tier", "status")}, ${boundCliText(h.evalStatus, "eval status", "status")}, ${boundCliText(h.source, "source", "status")} match · edits ${boundCliText(h.editFormat, "edit format", "status")} · repair ${boundCliText(h.repair, "repair", "status")} · budget ${h.contextBudget.toLocaleString()} · effort ${boundCliText(h.effort.level, "effort", "status")} → ${boundCliText(h.effort.applied, "effort applied", "status")})` : null;
  console.log(
    [
      formatRaStatus({
        cwd,
        profile: cfg.profile,
        model: cfg.model,
        small: cfg.small_model,
        last,
        usage: formatReport(buildReport(loadUsage())),
      }),
      harnessLine("model", harness.model),
      harnessLine("small", harness.small),
      ...(laneError ? [`Lanes: unavailable (${boundCliText(laneError, "error", "status", CLI_PROSE_MAX)})`] : laneStates.map((s) => {
        const pr = formatProviderReported(s);
        const left = Number.isFinite(s.remainingTokens) ? `${s.remainingTokens.toLocaleString()} tok left` : "uncapped";
        return `Lane ${boundCliText(s.lane, "lane", "status")}: ledger-derived ${s.usedTokens.toLocaleString()} tok used · ${left} · ${s.requests} req${pr ? ` · ${pr}` : " · provider-reported: none observed (ledger only)"}`;
      })),
    ]
      .filter(Boolean)
      .join("\n"),
  );
  process.exit(0);
}

if (args[0] === "last") {
  validateFlags({ bool: ["--json"], maxPositional: 0, usage: "ra last [--json]" });
  const { loadLastRun, formatLastRun, formatResultLine, formatLaneLine, formatIntentLine, formatPreferLine } = await import("../../anubis/src/last-run.ts");
  const run = loadLastRun();
  if (args.includes("--json")) {
    console.log(JSON.stringify(run, null, 2));
    process.exit(run ? 0 : 1);
  }
  console.log(formatLastRun(run));
  if (run) {
    console.log(formatResultLine(run));
    console.log(formatLaneLine(run));
    console.log(formatIntentLine(run));
    console.log(formatPreferLine(run));
  }
  process.exit(run ? 0 : 1);
}

if (args[0] === "sessions") {
  const SESSIONS_USAGE = "ra sessions [--kill ID | --switch ID] [--limit N] [--offset N] [--json]";
  validateFlags({ value: ["--kill", "--switch", "--limit", "--offset"], bool: ["--json"], maxPositional: 0, usage: SESSIONS_USAGE });
  const { listSessionSummaries, formatSessionSummaries, deleteSession, switchSession, paginateSessions, SESSION_PAGE_LIMIT_MAX, SESSION_PAGE_OFFSET_MAX } = await import("./server/session.ts");
  const asJson = args.includes("--json");
  const pageReq = sessionPageFlags("sessions", SESSIONS_USAGE, SESSION_PAGE_LIMIT_MAX, SESSION_PAGE_OFFSET_MAX);
  const killId = flagValue("--kill");
  const switchIdEarly = flagValue("--switch");
  // Pagination windows a list; with --kill/--switch it is a usage
  // error, refused BEFORE any delete/switch side effect.
  if (pageReq.present && (killId || switchIdEarly)) {
    usageFail(`ra sessions: --limit/--offset only page the list; drop them with --kill/--switch. Usage: ${SESSIONS_USAGE}`);
  }
  if (killId) {
    // P4.6 (loop 2216Z): session kill posts; id never sent.
    const postKill = cliTreePoster("sessions-kill", { runId: `sessions-kill-${Date.now().toString(36)}` });
    void postKill("running");
    const ok = deleteSession(killId);
    await postKill(ok ? "done" : "error");
    console.log(asJson
      ? JSON.stringify({ ok, action: "kill", id: killId }, null, 2)
      : ok ? `${APP_NAME} session killed: ${killId}` : `${APP_NAME} session not found: ${killId}`);
    process.exit(ok ? 0 : 1);
  }
  const switchId = flagValue("--switch");
  if (switchId) {
    const postSwitch = cliTreePoster("sessions-switch", { runId: `sessions-switch-${Date.now().toString(36)}` });
    void postSwitch("running");
    const session = switchSession(switchId);
    await postSwitch(session ? "done" : "error");
    if (session) {
      if (asJson) {
        console.log(JSON.stringify({ ok: true, action: "switch", id: switchId, cwd: session.cwd, messages: session.messages.length }, null, 2));
      } else {
        console.log(`${APP_NAME} session switched: ${boundCliText(switchId, "id", "sessions")}`);
        console.log(`  cwd: ${boundCliText(session.cwd, "cwd", "sessions", CLI_PROSE_MAX)}`);
        console.log(`  messages: ${session.messages.length}`);
      }
      process.exit(0);
    } else {
      console.log(asJson ? JSON.stringify({ ok: false, action: "switch", id: switchId }, null, 2) : `${APP_NAME} session not found: ${boundCliText(switchId, "id", "sessions")}`);
      process.exit(1);
    }
  }
  // Default unchanged: no --limit = every session (limit: null).
  // Ordering is newest first (updated ?? created). Summaries come
  // from the persistent metadata index when it validates, so a cold
  // windowed list does not parse every transcript body.
  const page = paginateSessions(listSessionSummaries(), pageReq);
  if (asJson) {
    // Metadata only — same privacy contract as daemon /sessions: counts,
    // never transcript bodies. total/offset/limit/truncated are
    // additive; the sessions array and per-session fields are unchanged.
    console.log(JSON.stringify({
      sessions: page.items.map((s) => ({
        id: s.id,
        cwd: s.cwd,
        created: s.created,
        messages: s.messageCount,
        model: s.modelOverride,
        status: "saved",
      })),
      total: page.total,
      offset: page.offset,
      limit: page.limit,
      truncated: page.truncated,
    }, null, 2));
    process.exit(0);
  }
  console.log(formatSessionSummaries(page.items, { ...page, command: "ra sessions" }));
  process.exit(0);
}

if (args[0] === "session") {
  const SESSION_USAGE = "ra session list [--limit N] [--offset N] [--json]|show <id>|fork <id> [--at N]|rewind <id> --to N|redo <id>|import <file> [--from claude-code|codex]|export <id> [--json]|delete <id>";
  const sub = args[1];
  if (!sub || !["list", "show", "fork", "rewind", "redo", "import", "export", "delete"].includes(sub)) {
    console.error(`ra session: unknown subcommand '${boundCliText(sub ?? "", "subcommand", "session")}'. Usage: ${SESSION_USAGE}`);
    process.exit(EXIT.USAGE);
  }
  const sessionPositionals = validateFlags({ value: ["--at", "--to", "--limit", "--offset", "--from"], bool: ["--json"], maxPositional: 2, usage: SESSION_USAGE });
  const sess = await import("./server/session.ts");
  const asJson = args.includes("--json");
  const pageReq = sessionPageFlags("session list", SESSION_USAGE, sess.SESSION_PAGE_LIMIT_MAX, sess.SESSION_PAGE_OFFSET_MAX);
  // --limit/--offset page `list` only; on any other verb they are a
  // usage error, refused before that verb's side effects.
  if (pageReq.present && sub !== "list") {
    usageFail(`ra session ${boundCliText(sub, "subcommand", "session")}: --limit/--offset only page 'ra session list'. Usage: ${SESSION_USAGE}`);
  }
  const target = args[2];
  const needTarget = () => {
    if (!target) { console.error(`ra session ${boundCliText(sub, "subcommand", "session")}: missing session id. Usage: ${SESSION_USAGE}`); process.exit(EXIT.USAGE); }
    const found = sess.findSession(target!);
    if (!found) { console.error(`ra session ${boundCliText(sub, "subcommand", "session")}: session '${boundCliText(target, "id", "session")}' not found. Next: list sessions with ra session list.`); process.exit(EXIT.RUNTIME); }
    return found;
  };
  // P4.6 residual (loop 1516Z): history-mutating session verbs post
  // running->done/error; session ids / import path / cwd never
  // sent, usage errors unposted (poster created after usage gates),
  // unknown id = error terminal PROVISIONAL. list/show/export
  // read-only stay unposted.
  const needTargetPosted = async (post: ReturnType<typeof cliTreePoster>) => {
    if (!target) { console.error(`ra session ${boundCliText(sub, "subcommand", "session")}: missing session id. Usage: ${SESSION_USAGE}`); process.exit(EXIT.USAGE); }
    const found = sess.findSession(target!);
    if (!found) { console.error(`ra session ${boundCliText(sub, "subcommand", "session")}: session '${boundCliText(target, "id", "session")}' not found. Next: list sessions with ra session list.`); await post("error"); process.exit(EXIT.RUNTIME); }
    return found;
  };
  if (sub === "list") {
    // positionals[0] is the subcommand itself; list takes no id.
    if (sessionPositionals.length > 1) {
      usageFail(`ra session list: unexpected argument '${boundCliText(sessionPositionals[1], "argument", "session")}' (list takes no session id). Usage: ${SESSION_USAGE}`);
    }
    // Default unchanged: no --limit = every session (limit: null).
    // Ordering is newest first (updated ?? created); summaries via
    // the persistent metadata index when it validates.
    const page = sess.paginateSessions(sess.listSessionSummaries(), pageReq);
    console.log(asJson
      ? JSON.stringify({
          sessions: page.items.map((s) => ({ id: s.id, cwd: s.cwd, created: s.created, updated: s.updated ?? s.created, messages: s.messageCount, model: s.modelOverride, parentId: s.parentId, checkpoints: s.checkpointCount })),
          total: page.total,
          offset: page.offset,
          limit: page.limit,
          truncated: page.truncated,
        }, null, 2)
      : sess.formatSessionSummaries(page.items, { ...page, command: "ra session list" }));
    process.exit(0);
  }
  if (sub === "show") {
    const s = needTarget();
    console.log(asJson ? JSON.stringify(s, null, 2) : formatSessionShowCli(APP_NAME, s));
    process.exit(0);
  }
  if (sub === "fork") {
    const atRaw = flagValue("--at");
    const at = atRaw === undefined ? undefined : Number(atRaw);
    if (at !== undefined && (!Number.isInteger(at) || at < 0)) { console.error(`ra session fork: --at needs a message index >= 0 (got '${boundCliText(atRaw, "--at", "session")}'). Usage: ${SESSION_USAGE}`); process.exit(EXIT.USAGE); }
    if (!target) { console.error(`ra session fork: missing session id. Usage: ${SESSION_USAGE}`); process.exit(EXIT.USAGE); }
    const postSessionForkTree = cliTreePoster("session-fork", { runId: `session-fork-${Date.now().toString(36)}` });
    void postSessionForkTree("running");
    const s = await needTargetPosted(postSessionForkTree);
    let fork: ReturnType<typeof sess.forkSession>;
    try { fork = sess.forkSession(s, at); } catch (e) { await postSessionForkTree("error"); throw e; }
    console.log(asJson ? JSON.stringify({ ok: true, action: "fork", id: fork.id, parentId: s.id, messages: fork.messages.length }, null, 2) : `${APP_NAME} session forked: ${boundCliText(fork.id, "id", "session")} (from ${boundCliText(s.id, "id", "session")}, ${fork.messages.length} messages)\nNext: ra --session ${boundCliText(fork.id, "id", "session")}`);
    await postSessionForkTree("done");
    process.exit(0);
  }
  if (sub === "rewind") {
    const toRaw = flagValue("--to");
    const to = toRaw === undefined ? NaN : Number(toRaw);
    if (!Number.isInteger(to) || to < 0) { console.error(`ra session rewind: --to needs a message index >= 0 (got '${boundCliText(toRaw ?? "", "--to", "session")}'). Usage: ${SESSION_USAGE}`); process.exit(EXIT.USAGE); }
    if (!target) { console.error(`ra session rewind: missing session id. Usage: ${SESSION_USAGE}`); process.exit(EXIT.USAGE); }
    const postSessionRewindTree = cliTreePoster("session-rewind", { runId: `session-rewind-${Date.now().toString(36)}` });
    void postSessionRewindTree("running");
    const s = await needTargetPosted(postSessionRewindTree);
    try {
      const r = await sess.rewindSession(s, to);
      console.log(asJson ? JSON.stringify({ ok: true, action: "rewind", id: s.id, ...r }, null, 2) : `${APP_NAME} session rewound to message ${to}: ${r.messagesRemoved} messages moved to redo, ${r.restored.length} files restored${r.deleted.length ? `, ${r.deleted.length} created files removed` : ""}. Next: ra session redo ${boundCliText(s.id, "id", "session")} to undo the rewind.`);
      await postSessionRewindTree("done");
      process.exit(0);
    } catch (e) {
      console.error(`ra session rewind: ${boundCliText(e instanceof Error ? e.message : e, "error", "session rewind", CLI_PROSE_MAX)}`);
      await postSessionRewindTree("error");
      process.exit(EXIT.RUNTIME);
    }
  }
  if (sub === "redo") {
    if (!target) { console.error(`ra session redo: missing session id. Usage: ${SESSION_USAGE}`); process.exit(EXIT.USAGE); }
    const postSessionRedoTree = cliTreePoster("session-redo", { runId: `session-redo-${Date.now().toString(36)}` });
    void postSessionRedoTree("running");
    const s = await needTargetPosted(postSessionRedoTree);
    let r: Awaited<ReturnType<typeof sess.redoSession>>;
    try { r = await sess.redoSession(s); } catch (e) { await postSessionRedoTree("error"); throw e; }
    if (!r) { console.error(`ra session redo: nothing to redo in session ${boundCliText(s.id, "id", "session")}. Next: rewind first (ra session rewind ${boundCliText(s.id, "id", "session")} --to N).`); await postSessionRedoTree("error"); process.exit(EXIT.RUNTIME); }
    console.log(asJson ? JSON.stringify({ ok: true, action: "redo", id: s.id, ...r }, null, 2) : `${APP_NAME} session redo: ${r.messagesRestored} messages restored, ${r.restored.length} files restored.`);
    await postSessionRedoTree("done");
    process.exit(0);
  }
  if (sub === "import") {
    if (!target) { console.error(`ra session import: missing file. Usage: ${SESSION_USAGE}`); process.exit(EXIT.USAGE); }
    const fromRaw = flagValue("--from");
    if (fromRaw !== undefined && fromRaw !== "claude-code" && fromRaw !== "codex") {
      console.error(`ra session import: --from needs claude-code|codex (got '${boundCliText(fromRaw, "--from", "session")}'). Usage: ${SESSION_USAGE}`);
      process.exit(EXIT.USAGE);
    }
    const postSessionImportTree = cliTreePoster("session-import", { runId: `session-import-${Date.now().toString(36)}` });
    void postSessionImportTree("running");
    try {
      // Read-only: the source file is only read, never written —
      // foreign transcripts stay byte-identical after import.
      const { session: imported, foreign } = await sess.importSessionWithReport(
        cliReadText(target, CLI_SESSION_IMPORT_MAX_BYTES, "ra session import"),
        process.cwd(),
        fromRaw as "claude-code" | "codex" | undefined,
      );
      if (asJson) {
        console.log(JSON.stringify({
          ok: true, action: "import", id: imported.id, messages: imported.messages.length,
          ...(foreign ? { foreign } : {}),
        }, null, 2));
      } else {
        console.log(formatSessionImportCli(APP_NAME, imported, foreign));
      }
      await postSessionImportTree("done");
      process.exit(0);
    } catch (e) {
      console.error(`ra session import: ${boundCliText(e instanceof Error ? e.message : e, "error", "session import", CLI_PROSE_MAX)}`);
      await postSessionImportTree("error");
      process.exit(EXIT.RUNTIME);
    }
  }
  if (sub === "export") {
    const s = needTarget();
    console.log(asJson ? JSON.stringify(s, null, 2) : sess.exportSession(s));
    process.exit(0);
  }
  if (sub === "delete") {
    if (!target) { console.error(`ra session delete: missing session id. Usage: ${SESSION_USAGE}`); process.exit(EXIT.USAGE); }
    const postSessionDeleteTree = cliTreePoster("session-delete", { runId: `session-delete-${Date.now().toString(36)}` });
    void postSessionDeleteTree("running");
    const s = await needTargetPosted(postSessionDeleteTree);
    const ok = sess.deleteSession(s.id);
    console.log(asJson ? JSON.stringify({ ok, action: "delete", id: s.id }, null, 2) : ok ? `${APP_NAME} session deleted: ${boundCliText(s.id, "id", "session")}` : `${APP_NAME} session not found: ${boundCliText(s.id, "id", "session")}`);
    await postSessionDeleteTree(ok ? "done" : "error");
    process.exit(ok ? 0 : 1);
  }
}

if (args[0] === "mcp") {
  const MCP_USAGE = "ra mcp list|status|add <name> (--command <cmd> [--args a,b] | --url <url>)|remove <name>|debug <name>|auth <name> [--env VAR]|skills <name> (list|show <skill>|approve <skill>|revoke <skill>|files <skill>)|tasks <name> (start <operation> [label] [--args '{json}']|status <ticket>|collect <ticket>|cancel <ticket>|forget <ticket>|list) [--json]";
  const sub = args[1];
  if (!sub || !["list", "status", "add", "remove", "debug", "auth", "skills", "tasks"].includes(sub)) {
    console.error(`ra mcp: unknown subcommand '${boundCliText(sub ?? "", "subcommand", "mcp")}'. Usage: ${MCP_USAGE}`);
    process.exit(EXIT.USAGE);
  }
  validateFlags({ value: ["--command", "--args", "--url", "--env"], bool: ["--json"], maxPositional: sub === "tasks" ? 5 : sub === "skills" ? 4 : 2, usage: MCP_USAGE });
  const mcpCli = await import("./mcp-cli.ts");
  const asJson = args.includes("--json");
  let mcpConfig: import("../../anubis/src/config.ts").RaConfig;
  try { mcpConfig = loadRaConfig(ANUBIS_HOME); } catch (e) { console.error(`ra mcp: ${boundCliText(e instanceof Error ? e.message : e, "error", "mcp", CLI_PROSE_MAX)}`); process.exit(EXIT.CONFIG); }
  const name = args[2];
  if (sub === "list") {
    const rows = Object.entries(mcpCli.mcpServersOf(mcpConfig)).map(([n, e]) => ({
      name: n,
      kind: "url" in e ? "http" : "stdio",
      target: "url" in e ? (e as { url: string }).url : [(e as { command: string }).command, ...((e as { args?: string[] }).args ?? [])].join(" "),
      status: "unknown" as const,
      tools: null,
    }));
    console.log(asJson ? JSON.stringify({ servers: rows }, null, 2) : mcpCli.formatMcpRows(rows).replace("✗", "○"));
    process.exit(0);
  }
  if (sub === "status") {
    const rows = await mcpCli.mcpStatus(mcpConfig, process.cwd());
    console.log(asJson ? JSON.stringify({ servers: rows }, null, 2) : mcpCli.formatMcpRows(rows));
    process.exit(rows.some((r) => r.status === "down") ? 1 : 0);
  }
  if (!name) { console.error(`ra mcp ${boundCliText(sub, "subcommand", "mcp")}: missing server name. Usage: ${MCP_USAGE}`); process.exit(EXIT.USAGE); }
  if (sub === "skills") {
    // Skills-over-MCP, digest-bound approval: content shows only when the
    // fetched bytes match the approved pin; approve is the explicit act.
    const entry = mcpCli.mcpServersOf(mcpConfig)[name];
    if (!entry) { console.error(`ra mcp skills: server '${boundCliText(name, "server", "mcp")}' not found. Next: ra mcp list.`); process.exit(EXIT.RUNTIME); }
    const action = args[3];
    const skillName = args[4];
    if (!action || !["list", "show", "approve", "revoke", "files"].includes(action) || (action !== "list" && !skillName)) {
      console.error(`ra mcp skills: usage: ra mcp skills <server> list|show <skill>|approve <skill>|revoke <skill>|files <skill> [--json]`);
      process.exit(EXIT.USAGE);
    }
    const ms = await import("./mcp-skills.ts");
    // P4.6 residual (loop 1646Z): skills approve/revoke mutate the
    // approval pin — post running->done/error; server/skill names
    // + digest never sent, usage/unknown-server above unposted,
    // list/show/files read-only unposted.
    const postMcpSkillTree = action === "approve"
      ? cliTreePoster("mcp-skills-approve", { runId: `mcp-skills-approve-${Date.now().toString(36)}` })
      : action === "revoke"
        ? cliTreePoster("mcp-skills-revoke", { runId: `mcp-skills-revoke-${Date.now().toString(36)}` })
        : null;
    if (postMcpSkillTree) void postMcpSkillTree("running");
    try {
      if (action === "list") {
        const list = await ms.listMcpSkills(name, entry);
        console.log(asJson ? JSON.stringify({ server: name, ...list }, null, 2)
          : formatMcpSkillsCliList(APP_NAME, name, list));
        process.exit(0);
      }
      if (action === "files") {
        const dir = await ms.listMcpSkillDirectory(name, entry, skillName!);
        console.log(asJson ? JSON.stringify({ ok: true, action, server: name, skill: skillName, ...dir }, null, 2)
          : formatMcpSkillFilesCliList(APP_NAME, name, skillName!, dir));
        process.exit(0);
      }
      if (action === "revoke") {
        const ok = ms.revokeMcpSkillApproval(name, entry, skillName!);
        console.log(asJson ? JSON.stringify({ ok, action, server: name, skill: skillName }, null, 2)
          : ok ? `${APP_NAME} MCP skill approval revoked: ${name}/${skillName} (next load needs approval again).`
               : `ra mcp skills revoke: no approval pin for ${name}/${skillName}.`);
        if (postMcpSkillTree) await postMcpSkillTree(ok ? "done" : "error");
        process.exit(ok ? 0 : 1);
      }
      if (action === "approve") {
        const skill = await ms.approveMcpSkill(name, entry, skillName!);
        console.log(asJson ? JSON.stringify({ ok: true, action, server: name, skill: skill.name, digest: skill.digest, bytes: skill.bytes }, null, 2)
          : `${APP_NAME} MCP skill approved: ${name}/${boundCliText(skill.name, "name", "mcp skills approve")} pinned at ${boundCliText(skill.digest, "digest", "mcp skills approve")} (${skill.bytes} bytes). Changed bytes will need re-approval.`);
        if (postMcpSkillTree) await postMcpSkillTree("done");
        process.exit(0);
      }
      const load = await ms.loadMcpSkill(name, entry, skillName!);
      if (load.status === "approved") {
        console.log(asJson ? JSON.stringify({ status: load.status, server: name, skill: load.skill }, null, 2)
          : `# ${boundCliText(load.skill.name, "name", "mcp skills show")} (approved ${boundCliText(load.skill.digest, "digest", "mcp skills show")})\n\n${load.skill.content}`);
        process.exit(0);
      }
      const detail = load.status === "changed"
        ? `changed since approval (approved ${boundCliText(load.approvedDigest, "approvedDigest", "mcp skills show")}, now ${boundCliText(load.digest, "digest", "mcp skills show")}) — content withheld`
        : `not approved yet (digest ${boundCliText(load.digest, "digest", "mcp skills show")}) — content withheld`;
      console.log(asJson ? JSON.stringify({ ...load, server: name }, null, 2)
        : `ra mcp skills show: ${name}/${boundCliText(load.name, "name", "mcp skills show")} ${detail}.\nNext: inspect the server, then ra mcp skills ${name} approve ${boundCliText(load.name, "name", "mcp skills show")} to pin these exact bytes.`);
      process.exit(1);
    } catch (e) {
      console.error(`ra mcp skills: ${boundCliText(e instanceof Error ? e.message : e, "error", "mcp skills", CLI_PROSE_MAX)}`);
      if (postMcpSkillTree) await postMcpSkillTree("error");
      process.exit(EXIT.RUNTIME);
    }
  }
  if (sub === "tasks") {
    // Tasks-over-MCP: start returns a ticket at once (agent keeps
    // working), status is one poll, collect by ticket name when done.
    const entry = mcpCli.mcpServersOf(mcpConfig)[name];
    if (!entry) { console.error(`ra mcp tasks: server '${boundCliText(name, "server", "mcp")}' not found. Next: ra mcp list.`); process.exit(EXIT.RUNTIME); }
    const action = args[3];
    const target = args[4];
    const label = args[5];
    if (!action || !["start", "status", "collect", "cancel", "forget", "list"].includes(action) ||
        (action !== "list" && !target) || (action !== "start" && label)) {
      console.error(`ra mcp tasks: usage: ra mcp tasks <server> start <operation> [label] [--args '{json}']|status <ticket>|collect <ticket>|cancel <ticket>|forget <ticket>|list [--json]`);
      process.exit(EXIT.USAGE);
    }
    const mt = await import("./mcp-tasks.ts");
    const fmtTicket = (t: import("./mcp-tasks.ts").McpTaskTicket) => formatMcpTaskTicketCli(name, t);
    let opArgs: Record<string, unknown> = {};
    if (action === "start") {
      const rawArgs = flagValue("--args");
      if (rawArgs !== undefined) {
        try { opArgs = JSON.parse(rawArgs) as Record<string, unknown>; }
        catch { console.error(`ra mcp tasks start: --args must be a JSON object, e.g. --args '{"width":800}'`); process.exit(EXIT.USAGE); }
        if (!opArgs || typeof opArgs !== "object" || Array.isArray(opArgs)) {
          console.error(`ra mcp tasks start: --args must be a JSON object, e.g. --args '{"width":800}'`);
          process.exit(EXIT.USAGE);
        }
      }
    }
    // P4.6 residual (loop 1716Z): tasks start/cancel/collect/forget
    // mutate server/local ticket state — post running->done/error;
    // server/ticket/operation/label/args never sent, usage +
    // unknown-server above unposted, status/list read-only unposted.
    const postMcpTaskTree = action === "start"
      ? cliTreePoster("mcp-tasks-start", { runId: `mcp-tasks-start-${Date.now().toString(36)}` })
      : action === "cancel"
        ? cliTreePoster("mcp-tasks-cancel", { runId: `mcp-tasks-cancel-${Date.now().toString(36)}` })
        : action === "collect"
          ? cliTreePoster("mcp-tasks-collect", { runId: `mcp-tasks-collect-${Date.now().toString(36)}` })
          : action === "forget"
            ? cliTreePoster("mcp-tasks-forget", { runId: `mcp-tasks-forget-${Date.now().toString(36)}` })
            : null;
    if (postMcpTaskTree) void postMcpTaskTree("running");
    try {
      if (action === "list") {
        const tickets = mt.listMcpTaskTickets(name, entry);
        console.log(asJson ? JSON.stringify({ server: name, tickets }, null, 2)
          : formatMcpTaskTicketsCliList(APP_NAME, name, tickets));
        process.exit(0);
      }
      if (action === "forget") {
        const ok = mt.forgetMcpTask(name, entry, target!);
        console.log(asJson ? JSON.stringify({ ok, action, server: name, ticket: target }, null, 2)
          : ok ? `${APP_NAME} MCP task ticket forgotten: ${name}/${target} (server task untouched).`
               : `ra mcp tasks forget: unknown ticket '${target}' on ${name}.`);
        if (postMcpTaskTree) await postMcpTaskTree(ok ? "done" : "error");
        process.exit(ok ? 0 : 1);
      }
      if (action === "start") {
        const ticket = await mt.startMcpTask(name, entry, target!, opArgs, label);
        console.log(asJson ? JSON.stringify({ ok: true, action, server: name, ticket }, null, 2)
          : `${APP_NAME} MCP task started: ${fmtTicket(ticket)}.\nNext: ra mcp tasks ${name} status ${ticket.name} (polls once, never blocks), then collect ${ticket.name}.`);
        if (postMcpTaskTree) await postMcpTaskTree("done");
        process.exit(0);
      }
      if (action === "status" || action === "cancel") {
        const ticket = action === "status"
          ? await mt.pollMcpTask(name, entry, target!)
          : await mt.cancelMcpTask(name, entry, target!);
        console.log(asJson ? JSON.stringify({ ok: true, action, server: name, ticket }, null, 2)
          : `${APP_NAME} MCP task ${action === "status" ? "status" : "cancelled"}: ${fmtTicket(ticket)}${ticket.status === "completed" ? `\nNext: ra mcp tasks ${name} collect ${ticket.name}.` : ""}`);
        if (postMcpTaskTree) await postMcpTaskTree("done");
        process.exit(0);
      }
      const collected = await mt.collectMcpTask(name, entry, target!);
      if (!collected.ready) {
        console.log(asJson ? JSON.stringify({ ready: false, server: name, ticket: collected.ticket }, null, 2)
          : `ra mcp tasks collect: ${fmtTicket(collected.ticket)} — not ready, result not fetched.\nNext: poll again later with ra mcp tasks ${name} status ${collected.ticket.name}.`);
        if (postMcpTaskTree) await postMcpTaskTree("error");
        process.exit(1);
      }
      console.log(asJson ? JSON.stringify({ ready: true, server: name, ticket: collected.ticket, result: collected.result }, null, 2)
        : `${APP_NAME} MCP task collected: ${fmtTicket(collected.ticket)} (${collected.resultBytes} bytes)\n${JSON.stringify(collected.result, null, 2)}`);
      if (postMcpTaskTree) await postMcpTaskTree("done");
      process.exit(0);
    } catch (e) {
      console.error(`ra mcp tasks: ${boundCliText(e instanceof Error ? e.message : e, "error", "mcp tasks", CLI_PROSE_MAX)}`);
      if (postMcpTaskTree) await postMcpTaskTree("error");
      process.exit(EXIT.RUNTIME);
    }
  }
  if (sub === "add") {
    const command = flagValue("--command");
    const url = flagValue("--url");
    if ((command && url) || (!command && !url)) { console.error(`ra mcp add: give exactly one of --command or --url. Usage: ${MCP_USAGE}`); process.exit(EXIT.USAGE); }
    // P4.6 residual (loop 1346Z): mcp add mutates config — post
    // running->done/error; name/command/url/args never sent,
    // usage + config-load errors above stay unposted.
    const postMcpAddTree = cliTreePoster("mcp-add", { runId: `mcp-add-${Date.now().toString(36)}` });
    void postMcpAddTree("running");
    try {
      const entry = url
        ? { url }
        : { command: command!, args: flagValue("--args") ? flagValue("--args")!.split(",").map((a) => a.trim()).filter(Boolean) : [] };
      mcpCli.addMcpServer(name, entry);
      console.log(asJson ? JSON.stringify({ ok: true, action: "add", name }, null, 2) : `${APP_NAME} MCP server added: ${boundCliText(name, "server", "mcp")}\nNext: ra mcp status (probes it), then use MCP ${boundCliText(name, "server", "mcp")}.<tool> in a run.`);
      await postMcpAddTree("done");
      process.exit(0);
    } catch (e) {
      console.error(boundCliText(e instanceof Error ? e.message : e, "error", "mcp add", CLI_PROSE_MAX));
      await postMcpAddTree("error");
      process.exit(EXIT.USAGE);
    }
  }
  if (sub === "remove") {
    // P4.6 residual (loop 1346Z): mcp remove mutates config —
    // post running->done/error mirroring exit code; server name
    // never sent, usage + config-load errors unposted.
    const postMcpRemoveTree = cliTreePoster("mcp-remove", { runId: `mcp-remove-${Date.now().toString(36)}` });
    void postMcpRemoveTree("running");
    const ok = mcpCli.removeMcpServer(name);
    console.log(asJson ? JSON.stringify({ ok, action: "remove", name }, null, 2) : ok ? `${APP_NAME} MCP server removed: ${boundCliText(name, "server", "mcp")}` : `ra mcp remove: server '${boundCliText(name, "server", "mcp")}' not found. Next: ra mcp list.`);
    await postMcpRemoveTree(ok ? "done" : "error");
    process.exit(ok ? 0 : 1);
  }
  if (sub === "debug") {
    console.log(await mcpCli.mcpDebug(name, mcpConfig, process.cwd()));
    process.exit(0);
  }
  if (sub === "auth") {
    // Guided key flow (W1-M12 shape for MCP): store an {env:VAR}
    // header template; the secret itself never enters the config.
    const entry = mcpCli.mcpServersOf(mcpConfig)[name];
    if (!entry) { console.error(`ra mcp auth: server '${boundCliText(name, "server", "mcp")}' not found. Next: ra mcp add ${boundCliText(name, "server", "mcp")} --url <url> first.`); process.exit(EXIT.RUNTIME); }
    if (!("url" in entry)) { console.log(`${APP_NAME} MCP auth: ${boundCliText(name, "server", "mcp")} is a stdio server — credentials ride its env block in ra.json (use {env:VAR} templates). No header auth applies.`); process.exit(0); }
    const envVar = flagValue("--env") ?? `${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_TOKEN`;
    if (!/^[A-Z][A-Z0-9_]*$/.test(envVar)) { console.error(`ra mcp auth: --env needs an env var name like MY_TOKEN (got '${boundCliText(envVar, "--env", "mcp")}'). Usage: ${MCP_USAGE}`); process.exit(EXIT.USAGE); }
    // P4.6 residual (loop 1716Z): auth rewrites config headers —
    // post running->done/error; server/env-var names never sent,
    // unknown-server/stdio-noop/usage above unposted.
    const postMcpAuthTree = cliTreePoster("mcp-auth", { runId: `mcp-auth-${Date.now().toString(36)}` });
    void postMcpAuthTree("running");
    try {
    const { resolveConfigPath } = await import("../../anubis/src/config.ts");
    const { writeFileSync, renameSync } = await import("node:fs");
    const path = resolveConfigPath(ANUBIS_HOME);
    const cfg = JSON.parse(cliReadText(path, CLI_CONFIG_MAX_BYTES, "ra mcp auth")) as Record<string, unknown>;
    const mcp = cfg.mcp as Record<string, Record<string, unknown>>;
    mcp[name] = { ...mcp[name], headers: { ...((mcp[name]?.headers as Record<string, string>) ?? {}), Authorization: `{env:${envVar}}` } };
    const tmp = `${path}.tmp.${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(cfg, null, 2)}\n`, "utf-8");
    renameSync(tmp, path);
    console.log(`${APP_NAME} MCP auth: ${boundCliText(name, "server", "mcp")} now sends Authorization from {env:${boundCliText(envVar, "env var", "mcp")}}.\nNext: export ${boundCliText(envVar, "env var", "mcp")}=<token> (or add it to anubis/.env), then ra mcp status. OAuth servers: ${APP_NAME}'s MCP client runs the OAuth 2.1 PKCE flow on first connect.`);
    await postMcpAuthTree("done");
    process.exit(0);
    } catch (e) {
      await postMcpAuthTree("error");
      throw e;
    }
  }
}

if (args[0] === "permissions") {
  validateFlags({ bool: ["--json"], maxPositional: 0, usage: "ra permissions [--json]" });
  const { formatPermissions, permissionRows } = await import("./permissions-view.ts");
  const { resolveConfigPath } = await import("../../anubis/src/config.ts");
  let cfg: import("../../anubis/src/config.ts").RaConfig;
  try { cfg = loadRaConfig(ANUBIS_HOME); } catch (e) { console.error(`ra permissions: ${boundCliText(e instanceof Error ? e.message : e, "error", "permissions", CLI_PROSE_MAX)}`); process.exit(EXIT.CONFIG); }
  if (args.includes("--json")) {
    console.log(JSON.stringify({ mode: cfg.permission?.mode ?? "ask", editReview: cfg.edit_review ?? "auto", rules: permissionRows(cfg, resolveConfigPath(ANUBIS_HOME)), bashPrefixes: cfg.permission?.bashPrefixes ?? [] }, null, 2));
  } else {
    console.log(formatPermissions(cfg, resolveConfigPath(ANUBIS_HOME)));
  }
  process.exit(0);
}

if (args[0] === "trust") {
  validateFlags({ value: ["--cwd"], bool: ["--list", "--remove"], maxPositional: 0, usage: "ra trust [--cwd DIR] [--list] [--remove]" });
  const trust = await import("./trust.ts");
  const dir = flagValue("--cwd") ?? process.cwd();
  if (args.includes("--list")) {
    const list = trust.loadTrustedWorkspaces();
    console.log(formatTrustedWorkspaceCliList(APP_NAME, list));
    process.exit(0);
  }
  // P4.6 (loop 2046Z): trust/--remove post running->done/error,
  // dir never sent; --list above + usage errors stay unposted.
  const postTrust = args.includes("--remove")
    ? cliTreePoster("trust-remove", { runId: `trust-remove-${Date.now().toString(36)}` })
    : cliTreePoster("trust", { runId: `trust-${Date.now().toString(36)}` });
  void postTrust("running");
  try {
    if (args.includes("--remove")) {
      trust.untrustWorkspace(dir);
      console.log(`${APP_NAME} trust removed: ${boundCliText(dir, "dir", "trust", CLI_PROSE_MAX)} (project hooks/MCP gated again)`);
    } else {
      trust.trustWorkspace(dir);
      console.log(`${APP_NAME} workspace trusted: ${boundCliText(dir, "dir", "trust", CLI_PROSE_MAX)}\nProject hooks/MCP/plugin config in .ra/project.json may now load. Undo: ra trust --remove.`);
    }
  } catch (e) {
    await postTrust("error");
    throw e;
  }
  await postTrust("done");
  process.exit(0);
}

if (args[0] === "update") {
  validateFlags({ bool: ["--apply", "--json"], maxPositional: 0, usage: "ra update [--apply] [--json]" });
  const { checkForUpdate, formatUpdateCheck } = await import("./update.ts");
  const check = await checkForUpdate();
  if (args.includes("--json") && !args.includes("--apply")) {
    console.log(JSON.stringify(check, null, 2));
    process.exit(check.error && !check.latest ? 1 : 0);
  }
  console.log(formatUpdateCheck(check));
  if (!args.includes("--apply")) process.exit(check.error && !check.latest ? 1 : 0);
  // P4.6 (loop 1116Z): update --apply posts running->done/error;
  // check-only/--json/usage stay unposted, clone path never sent.
  const postUpdate = cliTreePoster("update", { runId: `update-${Date.now().toString(36)}` });
  void postUpdate("running");
  const { spawnSync } = await import("node:child_process");
  const status = spawnSync("git", ["-C", RA_ROOT, "status", "--porcelain"], { encoding: "utf-8", timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
  if (status.error) { console.error(`ra update: git status could not run (${boundCliText(status.error.message, "error", "update", CLI_PROSE_MAX)}) — update manually (re-run install-ra.sh).`); await postUpdate("error"); process.exit(EXIT.RUNTIME); }
  if (status.status !== 0) { console.error(`ra update: ${boundCliText(RA_ROOT, "dir", "update", CLI_PROSE_MAX)} is not a git clone — update manually (re-run install-ra.sh).`); await postUpdate("error"); process.exit(EXIT.RUNTIME); }
  if (status.stdout.trim()) { console.error(`ra update: the ${APP_NAME} clone has uncommitted changes — commit or stash them, then re-run ra update --apply.`); await postUpdate("error"); process.exit(EXIT.RUNTIME); }
  const pull = spawnSync("git", ["-C", RA_ROOT, "pull", "--ff-only"], { encoding: "utf-8", timeout: 600000, maxBuffer: 16 * 1024 * 1024 });
  console.log(boundCliText((pull.stdout ?? "").trim(), "output", "update", CLI_PROSE_MAX));
  if (pull.status !== 0) { console.error(`ra update: git pull failed (${boundCliText(pull.error ? pull.error.message : (pull.stderr ?? "").trim().slice(0, 200), "error", "update", CLI_PROSE_MAX)}). Next: resolve in ${boundCliText(RA_ROOT, "dir", "update", CLI_PROSE_MAX)} with git status.`); await postUpdate("error"); process.exit(EXIT.RUNTIME); }
  console.log(APP_NAME + " updated. Next: ra doctor to verify the new build.");
  await postUpdate("done");
  process.exit(0);
}

if (args[0] === "github") {
  const sub = args[1];
  if (sub !== "install") { console.error("ra github: usage: ra github install [--cwd DIR]"); process.exit(EXIT.USAGE); }
  validateFlags({ value: ["--cwd"], bool: ["--force"], maxPositional: 1, usage: "ra github install [--cwd DIR] [--force]" });
  // P4.6 (loop 2116Z): github install posts running->done/error,
  // cwd/target never sent; usage errors above stay unposted.
  const postGithubInstall = cliTreePoster("github-install", { runId: `github-install-${Date.now().toString(36)}` });
  void postGithubInstall("running");
  try {
  const dir = flagValue("--cwd") ?? process.cwd();
  const { existsSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const target = join(dir, ".github", "workflows", "ra-agent.yml");
  if (existsSync(target) && !args.includes("--force")) {
    console.error(`ra github install: ${boundCliText(target, "target", "github install", CLI_PROSE_MAX)} already exists. Next: review it, or re-run with --force to overwrite.`);
    await postGithubInstall("error");
    process.exit(EXIT.RUNTIME);
  }
  mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
  writeFileSync(target, [
    "name: RA Agent",
    "on:",
    "  issue_comment:",
    "    types: [created]",
    "jobs:",
    "  ra:",
    "    if: contains(github.event.comment.body, '/ra')",
    "    runs-on: ubuntu-latest",
    "    permissions:",
    "      contents: write",
    "      pull-requests: write",
    "      issues: write",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - uses: oven-sh/setup-bun@v2",
    "      - name: Install RA",
    "        run: git clone https://github.com/zarigata/RA.git .ra-home && cd .ra-home && bun install --cwd ra",
    "      - name: Run RA on the comment task",
    "        env:",
    "          FEVERDREAM_TOKEN: ${{ secrets.FEVERDREAM_TOKEN }}",
    "        run: |",
    "          TASK=$(echo \"${{ github.event.comment.body }}\" | sed 's|^/ra||')",
    "          .ra-home/ra/bin/ra run \"$TASK\" --auto-approve --max-budget-usd 5 --format ndjson",
    "",
  ].join("\n"), "utf-8");
  console.log(`${APP_NAME} GitHub Action installed: ${boundCliText(target, "target", "github install", CLI_PROSE_MAX)}\nNext: add a FEVERDREAM_TOKEN secret (or your provider key) in repo settings, commit the workflow, then comment /ra <task> on an issue or PR.`);
  } catch (e) {
    await postGithubInstall("error");
    throw e;
  }
  await postGithubInstall("done");
  process.exit(0);
}

if (args[0] === "auth") {
  const sub = args[1];
  if (sub !== "login" && sub !== "list") { console.error("ra auth: usage: ra auth login <provider> [--env VAR] [--base-url URL] | ra auth list"); process.exit(EXIT.USAGE); }
  validateFlags({ value: ["--env", "--base-url"], bool: ["--json"], maxPositional: 2, usage: "ra auth login <provider> [--env VAR] [--base-url URL] | ra auth list [--json]" });
  const { resolveConfigPath } = await import("../../anubis/src/config.ts");
  if (sub === "list") {
    let cfg: import("../../anubis/src/config.ts").RaConfig | null = null;
    try { cfg = loadRaConfig(ANUBIS_HOME); } catch { cfg = null; }
    const providers = Object.entries((cfg?.provider ?? {}) as Record<string, { options?: { baseURL?: string; apiKey?: string } }>);
    if (args.includes("--json")) {
      console.log(JSON.stringify({ providers: providers.map(([name, p]) => ({ name, baseURL: p.options?.baseURL ?? null, keyTemplate: p.options?.apiKey ?? null })) }, null, 2));
    } else if (!providers.length) {
      console.log(APP_NAME + " providers\n  (none configured — ra auth login <provider> --base-url <url> adds one; local Ollama/LM Studio need no login: ra setup)");
    } else {
      console.log(formatAuthProviderCliList(APP_NAME, providers));
    }
    process.exit(0);
  }
  const provider = args[2];
  if (!provider || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(provider)) { console.error("ra auth login: needs a provider name (letters, digits, - and _). Usage: ra auth login <provider> [--env VAR] [--base-url URL]"); process.exit(EXIT.USAGE); }
  // P4.6 (loop 2046Z): auth login posts running->done/error,
  // provider/env-var/base-url never sent; list above + usage
  // errors stay unposted.
  const postAuthLogin = cliTreePoster("auth-login", { runId: `auth-login-${Date.now().toString(36)}` });
  void postAuthLogin("running");
  const envVar = flagValue("--env") ?? `${provider.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY`;
  const baseUrl = flagValue("--base-url");
  try {
    const { writeFileSync, renameSync, existsSync } = await import("node:fs");
    const path = resolveConfigPath(ANUBIS_HOME);
    const cfg = existsSync(path) ? JSON.parse(cliReadText(path, CLI_CONFIG_MAX_BYTES, "ra auth login")) as Record<string, unknown> : {};
    const prov = (typeof cfg.provider === "object" && cfg.provider !== null ? cfg.provider : {}) as Record<string, unknown>;
    prov[provider] = { npm: "@ai-sdk/openai-compatible", options: { ...(baseUrl ? { baseURL: baseUrl } : {}), apiKey: `{env:${envVar}}` } };
    cfg.provider = prov;
    const tmp = `${path}.tmp.${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(cfg, null, 2)}\n`, "utf-8");
    renameSync(tmp, path);
  } catch (e) {
    await postAuthLogin("error");
    throw e;
  }
  console.log([
    `${APP_NAME} auth: provider '${provider}' configured with key template {env:${envVar}}${baseUrl ? ` at ${baseUrl}` : ""}.`,
    `Next: set the key — export ${envVar}=<your key> (or add it to anubis/.env). ${APP_NAME} never stores the literal key.`,
    `Then: ra provider probe ${provider} to verify, and pick a model with --model ${provider}/<model>.`,
    `Subscription/OAuth logins (ChatGPT/Claude plans) are not supported by ${APP_NAME} — use the provider's API key flow above.`,
  ].join("\n"));
  await postAuthLogin("done");
  process.exit(0);
}

if (args[0] === "plugin") {
  const sub = args[1];
  if (sub !== "validate" && sub !== "list") { console.error("ra plugin: usage: ra plugin validate <path> [--json] | ra plugin list"); process.exit(EXIT.USAGE); }
  validateFlags({ bool: ["--json"], maxPositional: 2, usage: "ra plugin validate <path> [--json] | ra plugin list" });
  if (sub === "list") {
    const { detectStores, listStoresText } = await import("./commands/plugins.ts");
    console.log(args.includes("--json") ? JSON.stringify(detectStores(), null, 2) : listStoresText(detectStores()));
    process.exit(0);
  }
  const target = args[2];
  if (!target) { console.error("ra plugin validate: missing path. Usage: ra plugin validate <path> [--json]"); process.exit(EXIT.USAGE); }
  const { validatePluginPath } = await import("./plugins/validate.ts");
  const result = validatePluginPath(target);
  if (args.includes("--json")) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`${APP_NAME} plugin validate: ${boundCliText(target, "target", "plugin validate", CLI_PROSE_MAX)}`);
    for (const issue of result.issues.slice(0, 100)) console.log(`  ${issue.severity === "error" ? "✗" : "○"} ${boundCliText(issue.message, "issue", "plugin validate", CLI_PROSE_MAX)}`);
    if (result.issues.length > 100) console.log(`  (${result.issues.length - 100} more issue(s) omitted in plugin validate render: exceeds the 100-row cap)`);
    if (result.digest) console.log(`  digest: ${boundCliText(result.digest, "digest", "plugin validate")}${result.declaredDigest === result.digest ? " (declared pin verified)" : result.declaredDigest ? " (declared pin MISMATCH)" : " (unpinned — add as plugin.json \"digest\" to pin)"}`);
    console.log(result.ok ? "  ✓ valid" : "  ✗ invalid — fix the errors above, then re-validate");
  }
  process.exit(result.ok ? 0 : 1);
}

if (args[0] === "catalog") {
  validateFlags({ bool: ["--json"], maxPositional: 0, usage: "ra catalog [--json]" });
  // P4.6 (loop 2216Z): catalog network fetch posts; no args ride.
  const postCatalog = cliTreePoster("catalog", { runId: `catalog-${Date.now().toString(36)}` });
  void postCatalog("running");
  const { fetchCatalog, countUsableProviders, buildProviderConfig } = await import("../../anubis/src/catalog.ts");
  try {
    const catalog = await fetchCatalog();
    const usable = countUsableProviders(catalog);
    console.log(`${APP_NAME} catalog: ${Object.keys(catalog).length} providers, ${usable} OpenAI-compatible`);
    if (args.includes("--json")) {
      console.log(JSON.stringify(buildProviderConfig(catalog), null, 2));
    }
    await postCatalog("done");
    process.exit(0);
  } catch (e) {
    await postCatalog("error");
    console.error(`${APP_NAME} catalog: ${boundCliText(e instanceof Error ? e.message : e, "error", "catalog", CLI_PROSE_MAX)}`);
    process.exit(EXIT.PROVIDER);
  }
}

if (args[0] === "eval") {
  validateFlags({ value: ["--model"], maxPositional: 0, usage: "ra eval [--model id]" });
  // P4.6 (loop 0746Z): eval posts running->done/error, --model
  // value never sent. Usage errors above stay unposted; a throw
  // becomes an error node and re-raises. Return = done (exit 0
  // always; failed eval tasks ride the report, PROVISIONAL
  // mirrors the exit contract).
  const postEvalTree = cliTreePoster("eval", { runId: `eval-${Date.now().toString(36)}` });
  void postEvalTree("running");
  const { runEvalCli } = await import("./eval.ts");
  const evalReport = await (async () => {
    try {
      return await runEvalCli(flagValue("--model"));
    } catch (e) {
      await postEvalTree("error");
      throw e;
    }
  })();
  console.log(evalReport);
  await postEvalTree("done");
  process.exit(0);
}

if (args[0] === "harness") {
  validateFlags({
    value: ["--assume-model", "--owned-by", "--context-window", "--cwd", "--rationale", "--suite", "--tolerance", "--from", "--served-file", "--provider", "--max-age-days", "--removal-warn-days", "--profile", "--arm", "--variable", "--value"],
    bool: ["--json", "--dry-run", "--allow-synthetic"],
    maxPositional: 2,
    usage: "ra harness list|show <model>|resolve <model>|config <model> [--profile <id>]|config-diff <model> [--profile <id>]|arms|ablate --arm <id> --variable <kind> --value <v>|smoke|gate <profile>|iterate <profile>|apply-proposal <id>|revert-proposal <id>|deltas|defaults-snapshot|defaults-diff|audit [--json]",
  });
  const { listHarnessProfiles, resolveHarnessDetailed, formatProfile, formatProfileList } = await import("./harness/matrix.ts");
  const asJson = args.includes("--json");
  const sub = args[1] && !args[1].startsWith("--") ? args[1] : "list";
  const target = args[2] && !args[2].startsWith("--") ? args[2] : undefined;
  if (sub === "list") {
    const profiles = listHarnessProfiles();
    console.log(asJson ? JSON.stringify({ profiles }, null, 2) : formatProfileList(profiles, BRAND.proseName));
    process.exit(0);
  }
  if (sub === "show" || sub === "resolve") {
    if (!target) {
      console.error(`ra harness ${boundCliText(sub, "subcommand", "harness")}: usage: ra harness ${boundCliText(sub, "subcommand", "harness")} <model> [--assume-model <real-id>] [--owned-by <x>] [--context-window N] [--json]`);
      process.exit(EXIT.USAGE);
    }
    // P6.4 identity: --assume-model resolves the real model's
    // profile (labelled "assumed"); suspicion heuristics label only.
    const assumeModel = flagValue("--assume-model");
    const ownedBy = flagValue("--owned-by");
    const ctxFlag = flagValue("--context-window");
    if (ctxFlag != null && !/^\d+$/.test(ctxFlag)) { console.error("ra harness resolve: --context-window needs a token count"); process.exit(EXIT.USAGE); }
    const { resolveRunHarness } = await import("./harness/wiring.ts");
    const { suspectIdentity } = await import("./harness/identity.ts");
    const resolved = resolveRunHarness(target, undefined, assumeModel ? { assumeModel } : undefined);
    const { source, selection } = resolved;
    // show = candidate profile inspection; resolve = P10.1 selection.
    const profile = sub === "show" ? selection.candidate : resolved.profile;
    const suspicion = suspectIdentity(target, {
      ownedBy,
      contextWindow: ctxFlag ? Number(ctxFlag) : undefined,
      providerName: target.includes("/") ? target.slice(0, target.indexOf("/")) : undefined,
    });
    if (asJson) {
      console.log(JSON.stringify(sub === "resolve" ? { model: target, profile, source, selection: { candidateId: selection.candidateId, selected: selection.selected, experimental: selection.experimental, reason: selection.reason, fingerprint: selection.fingerprint }, ...(assumeModel ? { assumed: assumeModel } : {}), ...(suspicion ? { suspicion } : {}) } : profile, null, 2));
    } else {
      if (sub === "resolve") {
        console.log(formatHarnessResolveCli(target, profile, source, selection, assumeModel, suspicion));
      }
      console.log(formatProfile(profile));
    }
    process.exit(0);
  }
  // P10.3 resolved-config instrumentation: the fully resolved,
  // redacted config at a served model, and the generic-vs-profile
  // diff read from snapshots (traces), not assumptions. The measured
  // system-prompt section is the profile-derived tool hint; the full
  // run prompt also carries role/project sections, and role subsets
  // can narrow the verb list — both named in the output.
  if (sub === "config" || sub === "config-diff") {
    if (!target) {
      console.error(`ra harness ${boundCliText(sub, "subcommand", "harness")}: usage: ra harness ${boundCliText(sub, "subcommand", "harness")} <model> [--profile <id>] [--assume-model <real-id>] [--json]`);
      process.exit(EXIT.USAGE);
    }
    const assumeModel = flagValue("--assume-model");
    const profileFlag = flagValue("--profile");
    // P11.4 residual: --context-window is a GIVEN window (the caller
    // states the real one), and the loaded local config carries the
    // permissions/caps/run-timeout a run from here would actually
    // use — both stamp truthfully instead of not-recorded. A broken
    // local config degrades to not-recorded, never blocks inspection.
    const ctxFlag = flagValue("--context-window");
    if (ctxFlag != null && !/^\d+$/.test(ctxFlag)) { console.error(`ra harness ${boundCliText(sub, "subcommand", "harness")}: --context-window needs a token count`); process.exit(EXIT.USAGE); }
    const { resolveRunHarness, resolveForcedHarness } = await import("./harness/wiring.ts");
    const { buildResolvedConfig, diffResolvedConfigs, behaviourChanges, formatResolvedConfig, formatConfigDiff, settingsInputsFromRaConfig } = await import("./harness/resolved-config.ts");
    const { isClaudeModel } = await import("../../anubis/src/model-id.ts");
    const { buildToolHint } = await import("./agent.ts");
    const { TOOL_VERBS } = await import("./permission.ts");
    const { genericProfile } = await import("./harness/matrix.ts");
    const { verifiedRuntimeFeatures } = await import("./harness/runtime-features.ts");
    let localSettings: ReturnType<typeof settingsInputsFromRaConfig> = {};
    try { localSettings = settingsInputsFromRaConfig(loadRaConfig(ANUBIS_HOME), { RA_SANDBOX: process.env.RA_SANDBOX }, target); } catch { /* not-recorded */ }
    const snapshot = (profile: import("./harness/matrix.ts").HarnessProfile, selection?: import("./harness/selector.ts").HarnessSelection) =>
      buildResolvedConfig({
        servedModel: target,
        profile,
        selection,
        systemPromptText: buildToolHint([...TOOL_VERBS], [], profile),
        systemPromptSource: "tool-hint",
        toolVerbs: [...TOOL_VERBS],
        ...(ctxFlag ? { givenContextTokens: Number(ctxFlag) } : {}),
        // P11.4 residual: a claude/* target rides the native
        // Anthropic wire in a run from here, which always sends
        // max_tokens — stamp the wire so the sent cap derives.
        ...(isClaudeModel(target) ? { outputWireKind: "anthropic" } : {}),
        verifiedRuntimeFeatures: verifiedRuntimeFeatures(),
        ...localSettings,
      });
    try {
      if (sub === "config") {
        const resolved = profileFlag
          ? resolveForcedHarness(profileFlag)
          : resolveRunHarness(target, undefined, assumeModel ? { assumeModel } : undefined);
        const config = snapshot(resolved.profile, resolved.selection);
        if (asJson) console.log(JSON.stringify({ model: target, config }, null, 2));
        else {
          console.log(formatResolvedConfig(config));
          console.log("  note: system-prompt size is the profile-derived tool-hint section; a run prompt also carries role/project sections and role subsets can narrow verbs. Permissions/caps/timeout are the local config values (defaults in force) a run from here would use. Secrets/endpoints are never shown.");
        }
        process.exit(0);
      }
      const candidate = profileFlag
        ? resolveForcedHarness(profileFlag)
        : (() => { const r = resolveRunHarness(target, undefined, assumeModel ? { assumeModel } : undefined); return { profile: r.selection.candidate, selection: r.selection }; })();
      const from = snapshot(genericProfile());
      const to = snapshot(candidate.profile, candidate.selection);
      const changes = diffResolvedConfigs(from, to);
      const behaviour = behaviourChanges(changes);
      if (asJson) {
        console.log(JSON.stringify({ model: target, from, to, changes, behaviourChanges: behaviour }, null, 2));
      } else {
        console.log(formatConfigDiff(from, to, changes));
        console.log(`  behaviour fields differing: ${behaviour.length} (identity/selection fields excluded)`);
        console.log("  note: system-prompt size is the profile-derived tool-hint section; secrets/endpoints are never shown.");
      }
      process.exit(0);
    } catch (e) {
      console.error(`ra harness ${boundCliText(sub, "subcommand", "harness")}: ${boundCliText(e instanceof Error ? e.message : e, "error", "harness", CLI_PROSE_MAX)}`);
      process.exit(EXIT.USAGE);
    }
  }
  // P10.4 measurement arms + one-variable ablation planner.
  // Planning only: no provider is called, nothing runs live; a plan
  // proves pinning from resolved-config diffs (recorded/mocked lane).
  if (sub === "arms" || sub === "ablate") {
    const arms = await import("./harness/arms.ts");
    if (sub === "arms") {
      const list = arms.ARM_IDS.map((id) => arms.harnessArm(id));
      const problems = list.flatMap((a) => arms.validateArm(a).map((e) => `${a.id}: ${e}`));
      if (asJson) {
        console.log(JSON.stringify({
          arms: list.map((a) => ({
            id: a.id, tools: a.tools, maxSteps: a.maxSteps,
            singleInstruction: a.singleInstruction, instructionChars: a.systemInstruction.length,
            delegation: a.delegation, moa: a.moa, critique: a.critique, verifier: a.verifier,
            profile: a.profile,
          })),
          problems,
        }, null, 2));
      } else {
        console.log(list.map((a) => arms.formatArm(a)).join("\n"));
        console.log(formatHarnessArmProblemsCli(problems));
        console.log("run an arm leg with: ra bench run --suite tb --model <id> --profile bare --profile minimal --generic (recorded lane unless --live is budgeted)");
      }
      process.exit(problems.length ? 1 : 0);
    }
    const variable = flagValue("--variable");
    const rawValue = flagValue("--value");
    const armFlag = flagValue("--arm") ?? "generic";
    if (!variable || rawValue === undefined || !arms.isArmId(armFlag)) {
      console.error("ra harness ablate: usage: ra harness ablate --arm generic|bare|minimal --variable <kind> --value <v> [--json]");
      process.exit(EXIT.USAGE);
    }
    const abl = await import("./harness/ablation.ts");
    if (!abl.isAblationVariable(variable)) {
      console.error(`ra harness ablate: unknown variable '${boundCliText(variable, "variable", "harness ablate")}' (known: ${abl.ABLATION_VARIABLE_IDS.join(", ")})`);
      process.exit(EXIT.USAGE);
    }
    const value = abl.parseAblationValue(variable, rawValue);
    if (value === null) {
      console.error(`ra harness ablate: --value '${boundCliText(rawValue, "--value", "harness ablate")}' is not a valid ${boundCliText(variable, "variable", "harness ablate")} value`);
      process.exit(EXIT.USAGE);
    }
    const plan = abl.planAblation(abl.armRunConfig(armFlag), variable, value, { servedModel: target ?? "ablation-plan" });
    if (!plan.ok) {
      console.error(`ra harness ablate: refused — ${boundCliJoin(plan.errors, "harness ablate", "; ", "errors", CLI_PROSE_MAX)}`);
      process.exit(EXIT.USAGE);
    }
    if (asJson) {
      console.log(JSON.stringify({
        label: plan.label, variable: plan.variable, changedFields: plan.changedFields,
        baseConfig: plan.baseConfig, variantConfig: plan.variantConfig, lane: plan.lane,
      }, null, 2));
    } else {
      console.log(formatHarnessAblatePlanCli(plan, abl.ABLATION_VARIABLES[plan.variable].describe));
    }
    process.exit(0);
  }
  if (sub === "smoke") {
    const { runHarnessSmoke, formatSmokeReport } = await import("./harness/smoke.ts");
    const report = runHarnessSmoke();
    console.log(asJson ? JSON.stringify(report, null, 2) : formatSmokeReport(report));
    process.exit(report.ok ? 0 : 1);
  }
  // P6.4 defaults discipline: snapshot the load-bearing profile
  // defaults; diff exits 1 on any change not covered by a bench run
  // or a recorded rationale (the April-regression guard).
  if (sub === "defaults-snapshot" || sub === "defaults-diff") {
    const d = await import("./harness/defaults.ts");
    const root = flagValue("--cwd") ? resolve(flagValue("--cwd")!) : RA_ROOT;
    if (sub === "defaults-snapshot") {
      const rationale = flagValue("--rationale") ?? "manual snapshot";
      // P4.6 (loop 1816Z): defaults-snapshot posts running->done/error;
      // --cwd path/rationale never sent, throw = error re-raised.
      const postDefaultsSnapshot = cliTreePoster("harness-defaults-snapshot", { runId: `harness-defaults-snapshot-${Date.now().toString(36)}` });
      void postDefaultsSnapshot("running");
      try {
        const snap = d.writeDefaultsSnapshot(root, rationale);
        const n = Object.keys(snap.profiles).length;
        console.log(asJson ? JSON.stringify({ ok: true, takenAt: snap.takenAt, rationale: snap.rationale, profiles: n }, null, 2) : `defaults snapshot: ${n} profiles @ ${boundCliText(snap.takenAt, "takenAt", "harness defaults-snapshot")} (${boundCliText(snap.rationale, "rationale", "harness defaults-snapshot", CLI_PROSE_MAX)})`);
      } catch (e) {
        await postDefaultsSnapshot("error");
        throw e;
      }
      await postDefaultsSnapshot("done");
      process.exit(0);
    }
    const snap = d.readDefaultsSnapshot(root);
    if (!snap) {
      console.error("ra harness defaults-diff: no snapshot yet — run `ra harness defaults-snapshot` (or a bench run) first");
      process.exit(EXIT.CONFIG);
    }
    const { changes, added, removed } = d.diffDefaults(snap);
    if (asJson) {
      console.log(JSON.stringify({ ok: changes.length === 0 && removed.length === 0, snapshotAt: snap.takenAt, rationale: snap.rationale, changes, added, removed }, null, 2));
    } else {
      console.log(formatHarnessDefaultsDiffCli(snap, changes, added, removed));
    }
    process.exit(changes.length || removed.length ? 1 : 0);
  }
  // Profile-staleness audit (meta-watch 2026-12-10): names
  // evidence-bearing profiles whose model moved under them —
  // stale evidence, superseded/retired ids, unmapped served ids.
  // Exit 1 on findings, mirroring defaults-diff.
  if (sub === "audit") {
    const a = await import("./harness/audit.ts");
    const it = await import("./harness/iterate.ts");
    const root = flagValue("--cwd") ? resolve(flagValue("--cwd")!) : RA_ROOT;
    let maxAgeDays: number | undefined;
    const ageFlag = flagValue("--max-age-days");
    if (ageFlag != null) {
      maxAgeDays = Number(ageFlag);
      if (!Number.isInteger(maxAgeDays) || maxAgeDays < 0) { console.error("ra harness audit: --max-age-days needs a non-negative integer"); process.exit(EXIT.USAGE); }
    }
    let removalWarnDays: number | undefined;
    const removalFlag = flagValue("--removal-warn-days");
    if (removalFlag != null) {
      removalWarnDays = Number(removalFlag);
      if (!Number.isInteger(removalWarnDays) || removalWarnDays < 0) { console.error("ra harness audit: --removal-warn-days needs a non-negative integer"); process.exit(EXIT.USAGE); }
    }
    let servedIds: string[] | null = null;
    const servedFile = flagValue("--served-file");
    const providerName = flagValue("--provider");
    if (servedFile && providerName) { console.error("ra harness audit: --served-file and --provider are alternatives, pick one"); process.exit(EXIT.USAGE); }
    if (servedFile) {
      let parsed: unknown;
      try { parsed = JSON.parse(cliReadText(resolve(servedFile), CLI_CONFIG_MAX_BYTES, "--served-file")); }
      catch (e) { console.error(`ra harness audit: cannot read --served-file: ${boundCliText((e as Error).message, "error", "harness audit", CLI_PROSE_MAX)}`); process.exit(EXIT.USAGE); }
      const raw = Array.isArray(parsed) ? parsed : (parsed as { models?: unknown }).models;
      if (!Array.isArray(raw)) { console.error("ra harness audit: --served-file must be a JSON array of ids or {models: [...]}"); process.exit(EXIT.USAGE); }
      servedIds = raw.map((m) => (typeof m === "string" ? m : (m as { id?: unknown }).id)).filter((x): x is string => typeof x === "string");
      if (!servedIds.length) { console.error("ra harness audit: --served-file contains no model ids"); process.exit(EXIT.USAGE); }
    } else if (providerName) {
      const { probeProvider, ProbeError } = await import("./provider-probe.ts");
      try {
        const result = await probeProvider(providerName, loadRaConfig(), process.env as Record<string, string | undefined>, { writeMap: false });
        servedIds = result.models.map((m) => m.id);
      } catch (e) {
        if (e instanceof ProbeError) { console.error(`ra harness audit: ${boundCliText(e.message, "error", "harness audit", CLI_PROSE_MAX)}`); process.exit(e.exitCode); }
        throw e;
      }
    }
    let evidence;
    try { evidence = a.collectLiveEvidence(it.defaultRunsDir(root)); }
    catch (e) { console.error(`ra harness audit: ${boundCliText((e as Error).message, "error", "harness audit", CLI_PROSE_MAX)}`); process.exit(EXIT.USAGE); }
    let report;
    try { report = a.auditHarness({ evidence, servedIds, maxAgeDays, removalWarnDays }); }
    catch (e) { console.error(`ra harness audit: ${boundCliText((e as Error).message, "error", "harness audit", CLI_PROSE_MAX)}`); process.exit(EXIT.USAGE); }
    console.log(asJson ? JSON.stringify(report, null, 2) : a.formatAuditReport(report));
    process.exit(report.ok ? 0 : 1);
  }
  // P5.2 iteration loop: gate | iterate | apply-proposal | revert-proposal | deltas.
  if (sub === "gate" || sub === "iterate" || sub === "apply-proposal" || sub === "revert-proposal" || sub === "deltas") {
    const it = await import("./harness/iterate.ts");
    const root = flagValue("--cwd") ? resolve(flagValue("--cwd")!) : RA_ROOT;
    const runsDir = it.defaultRunsDir(root);
    // P4.6 residual (loop 1546Z): apply/revert-proposal post
    // running->done/error; proposal id / --cwd never sent, usage
    // errors unposted (poster created after the target gate),
    // IterateError / throw = error terminal PROVISIONAL.
    // Loop 1616Z: gate/iterate post too (profile id / --from run
    // id / --cwd never sent, poster created after flag/profile
    // validation so usage errors stay unposted, gate verdict
    // non-zero = error terminal PROVISIONAL mirroring exit code).
    // deltas stays unposted residual (read-only).
    let postHarnessProposalTree: ReturnType<typeof cliTreePoster> | null = null;
    let postHarnessWorkTree: ReturnType<typeof cliTreePoster> | null = null;
    try {
      if (sub === "deltas") {
        const { summaries } = it.loadBenchSummaries(runsDir);
        const rows = it.deltaReport(summaries);
        console.log(asJson ? JSON.stringify({ deltas: rows }, null, 2) : it.formatDeltaReport(rows));
        process.exit(EXIT.OK);
      }
      if (!target) {
        console.error(`ra harness ${boundCliText(sub, "subcommand", "harness")}: usage: ra harness ${boundCliText(sub, "subcommand", "harness")} <${sub === "apply-proposal" || sub === "revert-proposal" ? "proposal-id" : "profile"}> [--json]`);
        process.exit(EXIT.USAGE);
      }
      if (sub === "gate") {
        const suiteFlag = flagValue("--suite");
        if (suiteFlag && suiteFlag !== "tb" && suiteFlag !== "pro") { console.error("ra harness gate: --suite must be tb or pro"); process.exit(EXIT.USAGE); }
        let tolerance = 0;
        const tolFlag = flagValue("--tolerance");
        if (tolFlag != null) {
          tolerance = Number(tolFlag);
          if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 1) { console.error("ra harness gate: --tolerance needs a number in 0..1"); process.exit(EXIT.USAGE); }
        } else {
          try { tolerance = loadRaConfig().harness?.gate_tolerance ?? 0; } catch { tolerance = 0; }
        }
        postHarnessWorkTree = cliTreePoster("harness-gate", { runId: `harness-gate-${Date.now().toString(36)}` });
        void postHarnessWorkTree("running");
        const { summaries } = it.loadBenchSummaries(runsDir);
        const verdict = it.evaluateGate(target, summaries, { suite: suiteFlag as "tb" | "pro" | undefined, tolerance });
        if (!args.includes("--dry-run")) {
          const statePath = it.defaultGateStatePath(root);
          it.saveGateState(it.recordGateVerdict(it.loadGateState(statePath), verdict, new Date().toISOString().slice(0, 10)), statePath);
        }
        console.log(asJson ? JSON.stringify(verdict, null, 2) : it.formatGateVerdict(verdict));
        await postHarnessWorkTree(verdict.exitCode === 0 ? "done" : "error");
        process.exit(verdict.exitCode);
      }
      if (sub === "iterate") {
        const { summaries } = it.loadBenchSummaries(runsDir);
        const fromFlag = flagValue("--from");
        let summary = fromFlag ? summaries.find((s) => s.runId === fromFlag) : undefined;
        if (fromFlag && !summary) { console.error(`ra harness iterate: summary '${boundCliText(fromFlag, "summary", "harness iterate")}' not found in ${boundCliText(runsDir, "dir", "harness iterate", CLI_PROSE_MAX)}`); process.exit(EXIT.USAGE); }
        if (!summary) {
          const live = summaries.filter((s) => s.live && s.scores.some((x) => x.profileId === target));
          summary = live[live.length - 1] ?? summaries.filter((s) => s.scores.some((x) => x.profileId === target)).at(-1);
        }
        if (!summary) { console.error(`ra harness iterate: no bench summary contains profile '${boundCliText(target, "profile", "harness iterate")}' — run \`ra bench run --profile ${boundCliText(target, "profile", "harness iterate")} --live\` first`); process.exit(EXIT.USAGE); }
        const profile = listHarnessProfiles().find((p) => p.id === target);
        if (!profile) { console.error(`ra harness iterate: unknown profile '${boundCliText(target, "profile", "harness iterate")}' (see \`ra harness list\`)`); process.exit(EXIT.USAGE); }
        postHarnessWorkTree = cliTreePoster("harness-iterate", { runId: `harness-iterate-${Date.now().toString(36)}` });
        void postHarnessWorkTree("running");
        const rows = it.loadSummaryRows(runsDir, summary.runId);
        const proposal = it.buildProposal(profile, summary, rows, { proposalsDir: it.defaultProposalsDir(root) });
        console.log(asJson ? JSON.stringify(proposal, null, 2) : it.formatProposal(proposal));
        await postHarnessWorkTree("done");
        process.exit(EXIT.OK);
      }
      if (sub === "apply-proposal") {
        postHarnessProposalTree = cliTreePoster("harness-apply-proposal", { runId: `harness-apply-proposal-${Date.now().toString(36)}` });
        void postHarnessProposalTree("running");
        const proposal = it.applyProposal(target, {
          proposalsDir: it.defaultProposalsDir(root),
          matrixPath: it.defaultMatrixPath(root),
          changelogPath: join(root, "docs", "HARNESS_MATRIX.md"),
          allowSynthetic: args.includes("--allow-synthetic"),
        });
        console.log(asJson ? JSON.stringify(proposal, null, 2) : formatHarnessApplyProposalCli(proposal));
        await postHarnessProposalTree("done");
        process.exit(EXIT.OK);
      }
      if (sub === "revert-proposal") {
        postHarnessProposalTree = cliTreePoster("harness-revert-proposal", { runId: `harness-revert-proposal-${Date.now().toString(36)}` });
        void postHarnessProposalTree("running");
        const proposal = it.revertProposal(target, {
          proposalsDir: it.defaultProposalsDir(root),
          matrixPath: it.defaultMatrixPath(root),
          changelogPath: join(root, "docs", "HARNESS_MATRIX.md"),
        });
        console.log(asJson ? JSON.stringify(proposal, null, 2) : `reverted ${boundCliText(proposal.id, "id", "harness revert-proposal")} (${boundCliText(proposal.profileId, "profileId", "harness revert-proposal")}): prior profile restored byte-identical`);
        await postHarnessProposalTree("done");
        process.exit(EXIT.OK);
      }
    } catch (e) {
      if (e instanceof it.IterateError) { console.error(`ra harness ${boundCliText(sub, "subcommand", "harness")}: ${boundCliText(e.message, "error", "harness", CLI_PROSE_MAX)}`); if (postHarnessProposalTree) await postHarnessProposalTree("error"); if (postHarnessWorkTree) await postHarnessWorkTree("error"); process.exit(e.exitCode); }
      if (postHarnessProposalTree) await postHarnessProposalTree("error");
      if (postHarnessWorkTree) await postHarnessWorkTree("error");
      throw e;
    }
  }
  console.error(`ra harness: unknown subcommand '${boundCliText(sub, "subcommand", "harness")}'. Usage: ra harness list|show <model>|resolve <model>|config <model>|config-diff <model>|arms|ablate|smoke|gate <profile>|iterate <profile>|apply-proposal <id>|revert-proposal <id>|deltas|defaults-snapshot|defaults-diff|audit [--json]`);
  process.exit(EXIT.USAGE);
}

if (args[0] === "legion") {
  const legionPositional = validateFlags({
    value: ["--pack", "--cwd", "--budget", "--format", "--port"],
    bool: ["--json", "--live", "--recorded"],
    maxPositional: 2,
    usage: 'ra legion run "<task>" [--pack <name>] [--cwd DIR] [--live|--recorded] [--budget TOKENS] [--json|--format ndjson] [--port N] | pilot|tools [--json]',
  });
  const asJson = args.includes("--json");
  const sub = args[1] && !args[1].startsWith("--") ? args[1] : "tools";
  if (sub === "tools") {
    const { globalToolNames, validateLegionConfig } = await import("./legion/tool-workers.ts");
    const { existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    // Project legion config lives in ra.json / .ra/config.json when present.
    let legionRaw: unknown = {};
    for (const rel of ["ra.json", join(".ra", "config.json")]) {
      const p = join(process.cwd(), rel);
      if (!existsSync(p)) continue;
      try {
        legionRaw = (JSON.parse(cliReadText(p, CLI_CONFIG_MAX_BYTES, "legion config")) as Record<string, unknown>).legion ?? {};
      } catch (e) {
        // Named config error (P4.5): never silently run with an empty
        // legion config when the file is broken.
        throw new ConfigError(`${APP_NAME} configuration invalid: ${boundCliText(p, "path", "legion", CLI_PROSE_MAX)}: ${boundCliText(e instanceof Error ? e.message : e, "error", "legion", CLI_PROSE_MAX)} (expected valid JSON; run \`ra config validate\`)`);
      }
      break;
    }
    const { config, errors } = validateLegionConfig(legionRaw);
    const out = {
      global: globalToolNames(),
      local: Object.entries(config.tools).map(([name, d]) => ({ name, command: d.command, description: d.description ?? "" })),
      shellAllowlist: config.shellAllowlist,
      maxSubagents: config.maxSubagents,
      llmConcurrency: config.llmConcurrency,
      toolConcurrency: config.toolConcurrency,
      projectBudgetTokens: config.projectBudgetTokens,
      errors,
    };
    console.log(asJson ? JSON.stringify(out, null, 2) : formatLegionToolsCli(out, errors));
    process.exit(errors.length ? EXIT.CONFIG : EXIT.OK);
  }
  if (sub === "pilot") {
    const { runPilot, revertPilotFiles } = await import("./legion/pilot.ts");
    const { writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const cwd = process.cwd();
    const emitTree = treeEventEmitter(8080); /* deadline-bounded poster (tree-event.ts): no daemon listening: the pilot still runs */
    console.log("Legion pilot: single-agent baseline on P4.3 slice 2 (50 → 75)…");
    const baseline = await runPilot("baseline", { cwd, emitTree });
    try { await revertPilotFiles(cwd); } catch (e) { console.error(`ra legion pilot: ${boundCliText(e instanceof Error ? e.message : e, "error", "legion pilot", CLI_PROSE_MAX)}`); process.exit(EXIT.RUNTIME); }
    console.log("Legion pilot: Legion run on the same task…");
    const legion = await runPilot("legion", { cwd, emitTree });
    const summary = {
      task: "P4.3 slice 2: harness matrix 50 → 75",
      llmLanes: "recorded (no model endpoint reachable from this VM; tokens = chars/4 over real prompts; latency model stated in RESULTS.md)",
      baseline: { totals: baseline.report.totals, inserted: baseline.inserted.length, smoke: baseline.smokeLine },
      legion: { totals: legion.report.totals, inserted: legion.inserted.length, smoke: legion.smokeLine },
    };
    writeFileSync(join(cwd, "benchmarks", "legion-pilot-2026-12-04.json"), JSON.stringify({ summary, baseline: baseline.report, legion: legion.report }, null, 2));
    console.log(asJson ? JSON.stringify(summary, null, 2) : `baseline: ${baseline.report.totals.wallMs}ms · ${baseline.report.totals.tokensIn}+${baseline.report.totals.tokensOut} tok · $${baseline.report.totals.costUsd.toFixed(4)} · inserted ${baseline.inserted.length}\nlegion:   ${legion.report.totals.wallMs}ms · ${legion.report.totals.tokensIn}+${legion.report.totals.tokensOut} tok · $${legion.report.totals.costUsd.toFixed(4)} · inserted ${legion.inserted.length} · cache hits ${legion.report.totals.cacheHits}\nfull report: benchmarks/legion-pilot-2026-12-04.json`);
    process.exit(legion.inserted.length ? 0 : 1);
  }
  if (sub === "run") {
    // Live-readiness: run one Legion task from the CLI. Recorded
    // lanes by default (labelled); --live needs a provider credential
    // present (exit 4 naming the missing env, before any spawn).
    const task = legionPositional[1];
    if (!task) {
      console.error('Usage: ra legion run "<task>" [--pack <name>] [--cwd DIR] [--live|--recorded] [--budget TOKENS] [--json|--format ndjson] [--port N]');
      process.exit(EXIT.USAGE);
    }
    const flagVal = flagValue;
    const format = flagVal("--format");
    if (format !== undefined && format !== "ndjson") {
      console.error(`ra legion run: --format must be ndjson (got '${boundCliText(format, "--format", "legion run")}')`);
      process.exit(EXIT.USAGE);
    }
    if (format === "ndjson" && asJson) {
      console.error("ra legion run: --json and --format ndjson conflict — pick one output shape");
      process.exit(EXIT.USAGE);
    }
    const budgetFlag = flagVal("--budget");
    if (budgetFlag !== undefined && !/^\d+$/.test(budgetFlag)) {
      console.error("ra legion run: --budget needs a token count (positive integer)");
      process.exit(EXIT.USAGE);
    }
    if (args.includes("--live") && args.includes("--recorded")) {
      console.error("ra legion run: --live and --recorded conflict — pick one lane mode");
      process.exit(EXIT.USAGE);
    }
    const mode = args.includes("--live") ? "live" : "recorded";
    const cwd = flagVal("--cwd") ? resolve(flagVal("--cwd")!) : process.cwd();
    const port = portFlag("--port", "ra legion run --port N") ?? 8080;
    const emitTree = treeEventEmitter(port); /* deadline-bounded poster (tree-event.ts): no daemon listening: the run still records to ~/.ra/legion/runs */
    try {
      const { runLegionTask } = await import("./legion/run-cli.ts");
      let pack;
      const packName = flagVal("--pack");
      if (packName) {
        const { findPack } = await import("./packs/pack.ts");
        pack = findPack(packName);
      }
      if (!asJson && format !== "ndjson") console.log(`legion run: ${boundCliText(mode, "mode", "legion run")} lanes${pack ? `, pack ${boundCliText(pack.name, "pack", "legion run")}` : ""} — "${boundCliText(task, "task", "legion run", CLI_PROSE_MAX)}"`);
      const { record, exit, recordPath } = await runLegionTask({
        task,
        cwd,
        pack,
        mode,
        budgetTokens: budgetFlag ? Number(budgetFlag) : undefined,
        emitTree,
        onEvent: format === "ndjson" ? (e) => console.log(JSON.stringify(e)) : undefined,
      });
      if (asJson) {
        console.log(JSON.stringify({ ...record, recordPath }, null, 2));
      } else if (format !== "ndjson") {
        if (record.results.length) console.log(formatLegionRunResultsCli(record.results));
        console.log(`legion run: ${boundCliText(record.status, "status", "legion run")} · ${record.totals.toolWorkers} tool workers · ${record.totals.llmCalls} LLM calls · ${record.totals.tokensIn + record.totals.tokensOut} tok · $${record.totals.costUsd.toFixed(4)} · ${record.totals.wallMs}ms (${boundCliText(mode, "mode", "legion run")} lanes)\nrecord: ${boundCliText(recordPath ?? record.id, "record", "legion run", CLI_PROSE_MAX)}`);
      }
      process.exit(exit);
    } catch (e) {
      console.error(`ra legion run: ${boundCliText(e instanceof Error ? e.message : e, "error", "legion run", CLI_PROSE_MAX)}`);
      process.exit(classifyError(e));
    }
  }
  console.error(`ra legion: unknown subcommand '${boundCliText(sub, "subcommand", "legion")}'. Usage: ra legion run "<task>"|pilot|tools [--json]`);
  process.exit(EXIT.USAGE);
}

if (args[0] === "pack") {
  validateFlags({
    value: ["--port", "--name", "--packs-dir"],
    bool: ["--json"],
    maxPositional: 2,
    usage: "ra pack list|show <name>|validate [<name>]|proof [<name>]|init <dir> [--name NAME] [--packs-dir DIR] [--json] [--port N]",
  });
  const asJson = args.includes("--json");
  const sub = args[1] && !args[1].startsWith("--") ? args[1] : "list";
  const { loadPacks, findPack, packRoot, packToLegionConfig } = await import("./packs/pack.ts");
  if (sub === "list") {
    const { packs, failures } = loadPacks();
    const rows = packs.map((p) => ({
      name: p.name,
      root: packRoot(p),
      languages: p.languages,
      tools: p.tools.length,
      readTools: p.tools.filter((t) => t.class === "read").length,
      scopedSuites: p.suites.scoped.length,
      battery: p.suites.battery.name,
      inventoryItems: p.inventory?.items.length ?? 0,
      template: p.template === true,
    }));
    console.log(
      asJson
        ? JSON.stringify({ packs: rows, failures }, null, 2)
        : formatPackListCli(rows, failures),
    );
    process.exit(failures.length ? EXIT.CONFIG : EXIT.OK);
  }
  if (sub === "init") {
    const dir = args[2] && !args[2].startsWith("--") ? args[2] : undefined;
    if (!dir) {
      console.error("Usage: ra pack init <dir> [--name NAME] [--packs-dir DIR] [--json]");
      process.exit(EXIT.USAGE);
    }
    // P4.6 residual (loop 1246Z): pack init scaffolds pack files —
    // post running->done/error; dir/name/packs-dir never sent,
    // usage error above + read-only list/show/validate/proof unposted.
    const postPackInitTree = cliTreePoster("pack-init", { runId: `pack-init-${Date.now().toString(36)}` });
    void postPackInitTree("running");
    try {
      const { initPack } = await import("./packs/init.ts");
      const result = initPack({ dir, name: flagValue("--name"), packsDir: flagValue("--packs-dir") });
      const summary = {
        name: result.pack.name,
        packPath: result.packPath,
        raMdPath: result.raMdPath,
        languages: result.layout.languages,
        tools: result.pack.tools.length,
        scopedSuites: result.pack.suites.scoped.map((s) => s.name),
        inventoryItems: result.pack.inventory?.items.length ?? 0,
        notes: result.layout.notes,
      };
      console.log(
        asJson
          ? JSON.stringify(summary, null, 2)
          : formatPackInitCli(summary),
      );
      await postPackInitTree("done");
      process.exit(EXIT.OK);
    } catch (e) {
      await postPackInitTree("error");
      console.error(boundCliText(e instanceof Error ? e.message : e, "error", "pack", CLI_PROSE_MAX));
      process.exit(classifyError(e));
    }
  }
  if (sub === "show") {
    const name = args[2];
    if (!name) {
      console.error("Usage: ra pack show <name> [--json]");
      process.exit(EXIT.USAGE);
    }
    try {
      const pack = findPack(name);
      const bridge = packToLegionConfig(pack, { readOnly: true });
      const out = { ...pack, resolvedRoot: packRoot(pack), readOnlyLegionTools: Object.keys(bridge.tools ?? {}) };
      console.log(
        asJson
          ? JSON.stringify(out, null, 2)
          : formatPackShowCli(pack, out.resolvedRoot, out.readOnlyLegionTools),
      );
      process.exit(0);
    } catch (e) {
      console.error(boundCliText(e instanceof Error ? e.message : e, "error", "pack", CLI_PROSE_MAX));
      process.exit(classifyError(e));
    }
  }
  if (sub === "validate") {
    const name = args[2] && !args[2].startsWith("--") ? args[2] : undefined;
    const { packs, failures } = loadPacks();
    const selected = name ? packs.filter((p) => p.name === name) : packs;
    const relevantFailures = name ? failures.filter((f) => f.file === `${name}.json`) : failures;
    const ok = relevantFailures.length === 0 && (!name || selected.length === 1);
    console.log(
      asJson
        ? JSON.stringify({ ok, valid: selected.map((p) => p.name), failures: relevantFailures }, null, 2)
        : formatPackValidateCli(ok, selected, relevantFailures, name),
    );
    // Unknown pack name = usage (2); a pack file that fails schema
    // validation = config (3) — docs/EXIT_CODES.md (W2 sweep).
    process.exit(ok ? EXIT.OK : name && !selected.length && !relevantFailures.length ? EXIT.USAGE : EXIT.CONFIG);
  }
  if (sub === "proof") {
    const name = args[2] && !args[2].startsWith("--") ? args[2] : "mmorpg";
    const port = portFlag("--port", "ra pack proof --port N") ?? 8080;
    try {
      const pack = findPack(name);
      const { runFleetProof, renderProofReport } = await import("./packs/proof.ts");
      const { writeFileSync } = await import("node:fs");
      const { join } = await import("node:path");
      const emitTree = treeEventEmitter(port); /* deadline-bounded poster (tree-event.ts): no daemon listening: the proof still runs */
      console.log(`Fleet pack proof: ${boundCliText(pack.name, "pack", "pack proof")} test-surface inventory (read-only; recorded LLM lanes)…`);
      const result = await runFleetProof(pack, { emitTree });
      const date = new Date().toISOString().slice(0, 10);
      const jsonPath = join(RA_ROOT, "benchmarks", `fleet-pack-proof-${pack.name}-${date}.json`);
      const mdPath = join(RA_ROOT, "benchmarks", `fleet-pack-proof-${pack.name}-${date}.md`);
      writeFileSync(jsonPath, JSON.stringify(result, null, 2));
      writeFileSync(mdPath, renderProofReport(result, date, pack.suites.battery.command.join(" ")));
      const b = result.baseline.totals;
      const l = result.legion.totals;
      const summary = {
        pack: result.pack,
        treeUntouched: result.treeUntouched,
        inventory: result.inventory.items.map((i) => ({ id: i.id, label: i.label, group: i.group, kind: i.kind, count: i.count })),
        baseline: { tokens: b.tokensIn + b.tokensOut, wallMs: b.wallMs, subagents: b.subagents },
        legion: { tokens: l.tokensIn + l.tokensOut, wallMs: l.wallMs, subagents: l.subagents, cacheHits: l.cacheHits },
        report: mdPath,
      };
      const inventoryLine = formatPackProofInventoryCli(result.inventory.items);
      console.log(
        asJson
          ? JSON.stringify(summary, null, 2)
          : `baseline: ${b.wallMs}ms · ${b.tokensIn + b.tokensOut} tok · ${b.subagents} subagents\nlegion:   ${l.wallMs}ms · ${l.tokensIn + l.tokensOut} tok · ${l.subagents} subagents · cache hits ${l.cacheHits}\ninventory: ${inventoryLine}\nfleet tree untouched: ${result.treeUntouched ? "yes" : "NO — drift recorded in report"}\nreport: ${mdPath}`,
      );
      process.exit(result.inventory.items.some((i) => (i.count ?? 0) > 0) ? 0 : 1);
    } catch (e) {
      console.error(boundCliText(e instanceof Error ? e.message : e, "error", "pack", CLI_PROSE_MAX));
      process.exit(classifyError(e));
    }
  }
  console.error(`ra pack: unknown subcommand '${boundCliText(sub, "subcommand", "pack")}'. Usage: ra pack list|show <name>|validate [<name>]|proof [<name>]|init <dir> [--json] [--port N]`);
  process.exit(EXIT.USAGE);
}

if (args[0] === "hooks") {
  // Lifecycle hooks (P4.8): inspect, validate, and dry-fire ra.json +
  // pack hooks. Exit codes: 0 ok/allowed · 2 usage · 3 invalid config ·
  // 5 a blocking hook denied the test firing (docs/EXIT_CODES.md).
  validateFlags({
    value: ["--pack", "--cwd", "--tool"],
    bool: ["--json"],
    maxPositional: 2,
    usage: "ra hooks list|validate|test <event> [--tool NAME] [--pack NAME] [--cwd DIR] [--json]",
  });
  const asJson = args.includes("--json");
  const sub = args[1] && !args[1].startsWith("--") ? args[1] : "list";
  const packName = flagValue("--pack");
  const hookCwd = flagValue("--cwd") ?? process.cwd();
  const { validateHooksConfig } = await import("./hooks/config.ts");
  const { HOOK_EVENTS } = await import("./hooks/types.ts");
  let configHooksRaw: unknown;
  let configPath = "";
  try {
    const cfg = loadRaConfig(ANUBIS_HOME);
    configHooksRaw = (cfg as { hooks?: unknown }).hooks;
    configPath = ANUBIS_HOME;
  } catch (e) {
    console.error(boundCliText(e instanceof Error ? e.message : e, "error", "hooks", CLI_PROSE_MAX));
    process.exit(classifyError(e));
  }
  const fromConfig = validateHooksConfig(configHooksRaw);
  let packHooks: ReturnType<typeof validateHooksConfig>["hooks"] = [];
  let packErrors: string[] = [];
  if (packName) {
    try {
      const { findPack } = await import("./packs/pack.ts");
      packHooks = findPack(packName).hooks ?? [];
    } catch (e) {
      console.error(boundCliText(e instanceof Error ? e.message : e, "error", "hooks", CLI_PROSE_MAX));
      process.exit(classifyError(e));
    }
  }
  const allHooks = [...fromConfig.hooks, ...packHooks];
  const allErrors = [...fromConfig.errors, ...packErrors];
  void configPath;

  if (sub === "list") {
    const rows = allHooks.map((h) => ({
      name: h.name,
      event: h.event,
      matcher: h.matcher ?? "*",
      blocking: h.blocking,
      mode: h.mode ?? "enforce",
      timeoutMs: h.timeoutMs,
      command: h.command.join(" "),
      source: h.source,
    }));
    console.log(
      asJson
        ? JSON.stringify({ hooks: rows, errors: allErrors }, null, 2)
        : formatHooksListCli(rows),
    );
    if (allErrors.length && !asJson) console.error(`invalid: ${boundCliJoin(allErrors, "hooks list", "; ", "errors", CLI_PROSE_MAX)}`);
    process.exit(allErrors.length ? EXIT.CONFIG : EXIT.OK);
  }
  if (sub === "validate") {
    const ok = allErrors.length === 0;
    console.log(
      asJson
        ? JSON.stringify({ ok, hooks: allHooks.map((h) => h.name), errors: allErrors }, null, 2)
        : ok
          ? `hooks validate: ${allHooks.length} hook(s) valid${packName ? ` (incl. pack ${packName})` : ""}`
          : `hooks validate FAILED:\n${boundCliJoin(allErrors, "hooks validate", "\n", "errors", CLI_PROSE_MAX)}`,
    );
    process.exit(ok ? EXIT.OK : EXIT.CONFIG);
  }
  if (sub === "test") {
    const event = args[2];
    if (!event || !(HOOK_EVENTS as readonly string[]).includes(event)) {
      console.error(`Usage: ra hooks test <event> [--tool NAME] [--pack NAME] [--json]\nEvents: ${HOOK_EVENTS.join(", ")}`);
      process.exit(EXIT.USAGE);
    }
    if (allErrors.length) {
      console.error(`hooks config invalid: ${boundCliJoin(allErrors, "hooks test", "; ", "errors", CLI_PROSE_MAX)}`);
      process.exit(EXIT.CONFIG);
    }
    const toolName = flagValue("--tool") ?? "bash";
    // P4.6 residual (daily 1209Z): hooks test executes configured
    // hook commands — post running->done/error; event/tool/pack/cwd
    // never sent, usage/config errors above stay unposted.
    const postHooksTree = cliTreePoster("hooks-test", { runId: `hooks-test-${Date.now().toString(36)}` });
    void postHooksTree("running");
    const { HookRuntime, newHookSessionId } = await import("./hooks/runtime.ts");
    const rt = new HookRuntime(allHooks, { sessionId: newHookSessionId(), projectRoot: hookCwd });
    let outcome;
    try {
      outcome = await rt.fire(event as (typeof HOOK_EVENTS)[number], {
      tool: { name: toolName, inputSummary: `ra hooks test ${event}`, input: `${toolName.toUpperCase()} ra-hooks-test` },
      edit: event === "PreEdit" ? { path: "ra-hooks-test.txt", verb: toolName } : undefined,
      prompt: event === "UserPromptSubmit" ? { summary: "ra hooks test prompt" } : undefined,
      agent: { role: "hooks-test" },
      subagent: event.startsWith("Subagent") ? { role: "scout", kind: "llm", taskId: "hooks-test" } : undefined,
      });
    } catch (e) {
      await postHooksTree("error");
      throw e;
    }
    console.log(
      asJson
        ? JSON.stringify({ event, tool: toolName, blocked: outcome.blocked, blockedBy: outcome.blockedBy, reason: outcome.reason, annotations: outcome.annotations, firings: outcome.firings }, null, 2)
        : formatHooksTestCli(outcome, event, toolName),
    );
    await postHooksTree(outcome.blocked ? "error" : "done");
    process.exit(outcome.blocked ? EXIT.BUDGET : EXIT.OK);
  }
  console.error(`ra hooks: unknown subcommand '${boundCliText(sub, "subcommand", "hooks")}'. Usage: ra hooks list|validate|test <event> [--tool NAME] [--pack NAME] [--json]`);
  process.exit(EXIT.USAGE);
}

if (args[0] === "skills") {
  // Native skills (P9.4): bundled (ra/skills) + user (~/.ra/skills) +
  // project (.ra/skills, .agents/skills) registry. Exit codes: 0 ok ·
  // 2 usage (unknown skill/subcommand, scaffold refusal) · 3 a named
  // skill file is malformed and was refused (docs/EXIT_CODES.md).
  // `run` is the injection surface: it prints the skill body with
  // $ARGUMENTS substituted, labelled with source + path provenance.
  const positional = validateFlags({
    value: ["--cwd"],
    bool: ["--json", "--project", "--force", "--yes"],
    usage: "ra skills list|show <name>|run <name> [args...]|new <name>|import <path|https-url> [--project] [--force] [--yes]|export <name> <dest-dir> [--force]|remove <name> [--project] [--yes] [--cwd DIR] [--json]",
  });
  const asJson = args.includes("--json");
  const skillCwd = flagValue("--cwd") ?? process.cwd();
  const sub = positional[0] ?? "list";
  const { discoverSkills, getSkill, scaffoldSkill, substituteSkillArguments } = await import("./skills.ts");
  const usage = "Usage: ra skills list|show <name>|run <name> [args...]|new <name>|import <path|https-url> [--project] [--force] [--yes]|export <name> <dest-dir> [--force]|remove <name> [--project] [--yes] [--cwd DIR] [--json]";
  if (sub !== "import" && sub !== "remove" && sub !== "export" && (args.includes("--project") || args.includes("--force") || args.includes("--yes"))) {
    usageFail(`ra skills ${boundCliText(sub, "subcommand", "skills")}: --project/--force/--yes only apply to import/export/remove. ${usage}`);
  }
  if (sub === "export" && (args.includes("--project") || args.includes("--yes"))) {
    usageFail(`ra skills export: --project/--yes do not apply to export (only --force). ${usage}`);
  }
  if (sub === "remove" && args.includes("--force")) {
    usageFail(`ra skills remove: --force does not apply to remove (removal is confirmed, never forced). ${usage}`);
  }
  if (sub === "list") {
    if (positional.length > 1) usageFail(`ra skills list: unexpected argument '${boundCliText(positional[1], "argument", "skills list")}'. ${usage}`);
    const { skills, diagnostics } = discoverSkills(skillCwd);
    const { skillUsageCounts } = await import("./skills-usage.ts");
    const usageReport = skillUsageCounts();
    if (asJson) {
      const withUsage = skills.map((s) => ({ ...s, usage: usageReport.counts.get(s.name) ?? null }));
      console.log(JSON.stringify({ skills: withUsage, diagnostics, usageSkippedLines: usageReport.skippedLines }, null, 2));
    } else {
      console.log(formatSkillsListCli(APP_NAME, skills, diagnostics, usageReport.counts));
    }
    process.exit(EXIT.OK);
  }
  if (sub === "show" || sub === "run") {
    const name = positional[1];
    if (!name) {
      console.error(`Usage: ra skills ${boundCliText(sub, "subcommand", "skills")} <name>${sub === "run" ? " [args...]" : ""} [--cwd DIR] [--json]`);
      process.exit(EXIT.USAGE);
    }
    if (sub === "show" && positional.length > 2) usageFail(`ra skills show: unexpected argument '${boundCliText(positional[2], "argument", "skills show")}'. ${usage}`);
    const skill = getSkill(name, skillCwd);
    if (!skill) {
      const { skills, diagnostics } = discoverSkills(skillCwd);
      const refused = diagnostics.find((d) => d.name === name);
      if (refused) {
        console.error(`ra skills: skill '${boundCliText(name, "name", "skills show")}' refused: ${boundCliText(refused.problem, "problem", "skills show", CLI_PROSE_MAX)} (${boundCliText(refused.path, "path", "skills show", CLI_PROSE_MAX)}) — fix the file, then re-run`);
        process.exit(EXIT.CONFIG);
      }
      console.error(`ra skills: unknown skill '${boundCliText(name, "name", "skills show")}'. Known: ${boundCliJoin(skills.map((s) => s.name), "skills show", ", ", "skills") || "(none)"} — try: ra skills list`);
      process.exit(EXIT.USAGE);
    }
    if (sub === "show") {
      const { skillUsageCounts } = await import("./skills-usage.ts");
      const u = skillUsageCounts().counts.get(skill.name) ?? null;
      console.log(
        asJson
          ? JSON.stringify({ ...skill, usage: u }, null, 2)
          : formatSkillShowCli(skill, u, BRAND.proseName),
      );
      process.exit(EXIT.OK);
    }
    const skillArgs = positional.slice(2).join(" ");
    const { recordSkillUse } = await import("./skills-usage.ts");
    recordSkillUse(skill.name, "cli");
    const rendered = substituteSkillArguments(skill.body, skillArgs);
    console.log(
      asJson
        ? JSON.stringify({ name: skill.name, source: skill.source, path: skill.path, arguments: skillArgs, body: rendered }, null, 2)
        : `Skill '${skill.name}' [${skill.source}] (${skill.path}) — follow it for this task:\n\n${rendered}`,
    );
    process.exit(EXIT.OK);
  }
  if (sub === "new") {
    const name = positional[1];
    if (!name || positional.length > 2) {
      console.error("Usage: ra skills new <name> [--json]");
      process.exit(EXIT.USAGE);
    }
    // P4.6 (loop 1746Z): skills new posts running->done/error;
    // usage errors stay unposted, skill name/path never sent.
    const postSkillsNew = cliTreePoster("skills-new", { runId: `skills-new-${Date.now().toString(36)}` });
    void postSkillsNew("running");
    try {
      const shadowed = discoverSkills(skillCwd).skills.find((s) => s.name === name);
      const path = scaffoldSkill(name);
      console.log(
        asJson
          ? JSON.stringify({ name, path, shadows: shadowed ? { source: shadowed.source, path: shadowed.path } : null }, null, 2)
          : `skill '${name}' scaffolded: ${path}\nEdit the description, when-to-use, and method, then check it with: ra skills show ${name}${shadowed ? `\nNote: this user skill shadows the ${shadowed.source} skill '${name}' (${shadowed.path}).` : ""}`,
      );
      await postSkillsNew("done");
      process.exit(EXIT.OK);
    } catch (e) {
      console.error(boundCliText(e instanceof Error ? e.message : e, "error", "skills", CLI_PROSE_MAX));
      await postSkillsNew("error");
      process.exit(EXIT.USAGE);
    }
  }
  if (sub === "import") {
    // Validate-then-install (skills-import.ts): malformed/hostile source
    // exits 3 (config — the file is wrong), collision/usage/declined
    // exits 2. URL sources fetch one SKILL.md with hash-before-install:
    // plan printed first, then TTY confirmation (or --yes; non-TTY
    // without --yes installs nothing).
    const source = positional[1];
    if (!source || positional.length > 2) {
      console.error(`Usage: ra skills import <path|https-url> [--project] [--force] [--yes] [--cwd DIR] [--json] — path is a skill directory or a SKILL.md file; URL fetches a single SKILL.md (https, or http to loopback)`);
      process.exit(EXIT.USAGE);
    }
    const { importSkill, importSkillFromUrl, isSkillImportUrl, SkillImportError } = await import("./skills-import.ts");
    // P4.6 (loop 1046Z): skills import posts running->done/error;
    // usage errors stay unposted, source path/URL/name never sent.
    const postSkillsImport = cliTreePoster("skills-import", { runId: `skills-import-${Date.now().toString(36)}` });
    void postSkillsImport("running");
    try {
      const importOpts = {
        cwd: skillCwd,
        project: args.includes("--project"),
        force: args.includes("--force"),
      };
      const result = isSkillImportUrl(source)
        ? await importSkillFromUrl(source, {
            ...importOpts,
            yes: args.includes("--yes"),
            onPlan: (plan) => {
              const lines = [
                `skill '${plan.name}' — ${plan.description}`,
                `from: ${plan.sourceUrl}${plan.finalUrl !== plan.sourceUrl ? `\nfinal URL after ${plan.redirects} redirect${plan.redirects === 1 ? "" : "s"}: ${plan.finalUrl}` : ""}`,
                `size: ${plan.bytes} bytes · sha256: ${plan.sha256}`,
                `would install (untrusted, nothing executable) to: ${plan.targetDir}`,
              ].join("\n");
              // Plan stays visible in --json mode too, on stderr.
              if (asJson) console.error(lines); else console.log(lines);
            },
            confirm: async () => {
              const { createInterface } = await import("node:readline/promises");
              const rl = createInterface({ input: process.stdin, output: process.stdout });
              try {
                const answer = await rl.question("Install this skill? [y/N] ");
                return /^y(es)?$/i.test(answer.trim());
              } finally {
                rl.close();
              }
            },
          })
        : importSkill(source, importOpts);
      console.log(asJson ? JSON.stringify(result, null, 2) : formatSkillImportResultCli(result));
      await postSkillsImport("done");
      process.exit(EXIT.OK);
    } catch (e) {
      console.error(boundCliText(e instanceof Error ? e.message : e, "error", "skills", CLI_PROSE_MAX));
      await postSkillsImport("error");
      process.exit(e instanceof SkillImportError && e.kind === "invalid" ? EXIT.CONFIG : EXIT.USAGE);
    }
  }
  if (sub === "export") {
    // Portable-context export (skills-export.ts): <dest>/<name>/SKILL.md
    // portable shape, RA-native fields dropped by name, original untouched.
    const name = positional[1];
    const dest = positional[2];
    if (!name || !dest || positional.length > 3) {
      console.error(`Usage: ra skills export <name> <dest-dir> [--force] [--cwd DIR] [--json] — writes <dest-dir>/<name>/ in the portable skill folder shape`);
      process.exit(EXIT.USAGE);
    }
    const { exportSkill, SkillExportError } = await import("./skills-export.ts");
    // P4.6 (loop 1746Z): skills export posts running->done/error;
    // usage errors stay unposted, skill name/dest never sent.
    const postSkillsExport = cliTreePoster("skills-export", { runId: `skills-export-${Date.now().toString(36)}` });
    void postSkillsExport("running");
    try {
      const result = exportSkill(name, dest, { cwd: skillCwd, force: args.includes("--force") });
      console.log(asJson ? JSON.stringify(result, null, 2) : formatSkillExportResultCli(result));
      await postSkillsExport("done");
      process.exit(EXIT.OK);
    } catch (e) {
      console.error(boundCliText(e instanceof Error ? e.message : e, "error", "skills", CLI_PROSE_MAX));
      await postSkillsExport("error");
      process.exit(e instanceof SkillExportError && e.kind === "invalid" ? EXIT.CONFIG : EXIT.USAGE);
    }
  }
  if (sub === "remove") {
    // Skill removal (skills-remove.ts): plan first — every other copy
    // named (shadow/reveal), provenance + usage shown — then TTY
    // confirmation (or --yes; non-TTY without --yes removes nothing).
    // Default removes the visible copy; --project picks the project
    // copy even when a personal copy hides it. Bundled/compat/symlink
    // copies are refused by name; the name is never treated as a path.
    const name = positional[1];
    if (!name || positional.length > 2) {
      console.error(`Usage: ra skills remove <name> [--project] [--yes] [--cwd DIR] [--json]`);
      process.exit(EXIT.USAGE);
    }
    const { planSkillRemoval, executeSkillRemoval } = await import("./skills-remove.ts");
    // P4.6 (loop 1746Z): skills remove posts running->done/error;
    // usage errors stay unposted, skill name/path never sent,
    // declined/non-TTY = error terminal PROVISIONAL (exit 2 kept).
    const postSkillsRemove = cliTreePoster("skills-remove", { runId: `skills-remove-${Date.now().toString(36)}` });
    void postSkillsRemove("running");
    try {
      const removeOpts = { cwd: skillCwd, ...(args.includes("--project") ? { origin: "project" as const } : {}) };
      const plan = planSkillRemoval(name, removeOpts);
      const t = plan.target;
      const lines = formatSkillRemovePlanCli(APP_NAME, plan);
      // Plan stays visible in --json mode too, on stderr.
      if (asJson) console.error(lines); else console.log(lines);
      if (!args.includes("--yes")) {
        if (!process.stdin.isTTY) {
          console.error(`ra skills remove: not a terminal and no --yes — nothing removed. Re-run with --yes to confirm.`);
          await postSkillsRemove("error");
          process.exit(EXIT.USAGE);
        }
        const { createInterface } = await import("node:readline/promises");
        const rl = createInterface({ input: process.stdin, output: asJson ? process.stderr : process.stdout });
        let answer: string;
        try {
          answer = await rl.question(`Remove skill '${boundCliText(plan.name, "name", "skills remove")} (${boundCliText(t.dir, "dir", "skills remove")})? [y/N] `);
        } finally {
          rl.close();
        }
        if (!/^y(es)?$/i.test(answer.trim())) {
          console.error(`ra skills remove: declined — nothing removed.`);
          await postSkillsRemove("error");
          process.exit(EXIT.USAGE);
        }
      }
      const result = executeSkillRemoval(plan, removeOpts);
      console.log(asJson ? JSON.stringify(result, null, 2) : formatSkillRemoveResultCli(APP_NAME, result));
      await postSkillsRemove("done");
      process.exit(EXIT.OK);
    } catch (e) {
      console.error(boundCliText(e instanceof Error ? e.message : e, "error", "skills", CLI_PROSE_MAX));
      await postSkillsRemove("error");
      process.exit(EXIT.USAGE);
    }
  }
  console.error(`ra skills: unknown subcommand '${boundCliText(sub, "subcommand", "skills")}'. ${usage}`);
  process.exit(EXIT.USAGE);
}

if (args[0] === "promptup") {
  // PromptUp (P9.5): local-first deterministic prompt improvement.
  // Never silently replaces: prints the improved brief + plain-language
  // list of what changed and why. Exit codes: 0 ok · 2 usage.
  const asJson = args.includes("--json");
  const noProject = args.includes("--no-project");
  const cwdIdx = args.indexOf("--cwd");
  const cwdArg = cwdIdx >= 0 ? args[cwdIdx + 1] : undefined;
  if (cwdIdx >= 0 && (!cwdArg || cwdArg.startsWith("--"))) {
    console.error('Usage: ra promptup [--json] [--cwd DIR] [--no-project] "<prompt>" — --cwd needs a directory');
    process.exit(EXIT.USAGE);
  }
  const prompt = args.slice(1)
    .filter((a, i, arr) => a !== "--json" && a !== "--no-project" && a !== "--cwd" && arr[i - 1] !== "--cwd")
    .join(" ").trim();
  if (!prompt) {
    console.error('Usage: ra promptup [--json] [--cwd DIR] [--no-project] "<prompt>" — e.g. ra promptup "make a todo app with login"');
    process.exit(EXIT.USAGE);
  }
  let result;
  if (noProject) {
    const { promptUpLocal } = await import("./promptup.ts");
    result = promptUpLocal(prompt);
  } else {
    const { promptUpForProject, PromptUpProjectError } = await import("./promptup-project.ts");
    try {
      result = promptUpForProject(prompt, cwdArg ?? process.cwd());
    } catch (e) {
      if (e instanceof PromptUpProjectError) {
        console.error(e.message);
        process.exit(EXIT.USAGE);
      }
      throw e;
    }
  }
  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.improved === result.original) {
    console.log(result.improved);
    for (const c of result.changes) console.log(`\n(${c.why})`);
  } else {
    console.log(result.improved);
    console.log("\n— What PromptUp changed (local rules, nothing sent anywhere):");
    for (const c of result.changes) console.log(`  · ${c.why}`);
    console.log("Use it as-is, edit it, or keep your original — your call.");
  }
  process.exit(EXIT.OK);
}

if (args[0] === "workflow") {
  // Saved workflow scripts (P4.9): plan-in-code multi-agent runs on
  // the Legion scheduler. Exit codes: 0 ok · 1 gate/runtime failure ·
  // 2 usage (unknown workflow/input) · 3 invalid definition ·
  // 5 budget/policy denial (docs/EXIT_CODES.md).
  const wfPositional = validateFlags({
    value: ["--pack", "--cwd", "--port", "--input"],
    bool: ["--json", "--dry-run", "--live"],
    maxPositional: 2,
    usage: "ra workflow list|show <name>|validate [<name>]|new <name>|run <name> [--input k=v] [--pack <pack>] [--dry-run] [--live] [--cwd DIR] [--port N]|runs [--json]",
  });
  const asJson = args.includes("--json");
  const sub = args[1] && !args[1].startsWith("--") ? args[1] : "list";
  const wf = await import("./workflows/index.ts");
  // ROADMAP 803: run attribution — top-level record model, deriving
  // from actual step models for pre-803 records. Absent = no model ran.
  const { attributionFromStepOutputs } = await import("./model-attribution.ts");
  const runModel = (r: { model?: string; steps?: unknown }): string | undefined =>
    r.model ?? attributionFromStepOutputs(r.steps);
  const positional = (idx: number): string | undefined => wfPositional[idx + 1];
  try {
    if (sub === "list") {
      const { workflows, failures } = await wf.loadWorkflows();
      const rows = workflows.map((w) => ({
        name: w.def.name,
        description: w.def.description,
        steps: w.def.steps.length,
        budgetTokens: w.def.budgetTokens,
        inputs: Object.keys(w.def.inputs ?? {}),
        file: w.file,
      }));
      console.log(
        asJson
          ? JSON.stringify({ workflows: rows, failures }, null, 2)
          : formatWorkflowListCli(rows, failures),
      );
      process.exit(failures.length ? EXIT.CONFIG : EXIT.OK);
    }
    if (sub === "show") {
      const name = positional(0);
      if (!name) throw new UsageError("Usage: ra workflow show <name> [--json]");
      const { def, file } = await wf.findWorkflow(name);
      // P5.4: packInventory plans are derived — expand against the
      // --pack flag or the workflow's pack input default.
      let planDef = def;
      if (def.packInventory) {
        const inputs = wf.resolveInputs(def, {});
        const packName = flagValue("--pack") ?? (typeof inputs.pack === "string" ? inputs.pack : undefined);
        if (!packName) throw new UsageError(`ra workflow show ${name}: pack-inventory workflow needs --pack <pack> to derive its plan`);
        const { findPack } = await import("./packs/pack.ts");
        planDef = wf.expandPackInventory(def, findPack(packName));
      }
      const plan = wf.buildPlan(planDef, wf.resolveInputs(def, {}));
      console.log(asJson ? JSON.stringify({ file, workflow: planDef, plan }, null, 2) : `${wf.renderPlan(planDef, plan)}\nfile: ${boundCliText(file, "file", "workflow show", CLI_PROSE_MAX)}`);
      process.exit(EXIT.OK);
    }
    if (sub === "validate") {
      const name = positional(0);
      const { workflows, failures } = await wf.loadWorkflows();
      const relevant = name ? failures.filter((f) => f.file.endsWith(`/${name}.ts`)) : failures;
      const ok = relevant.length === 0 && (!name || workflows.some((w) => w.def.name === name));
      console.log(
        asJson
          ? JSON.stringify({ ok, valid: workflows.map((w) => w.def.name), failures: relevant }, null, 2)
          : formatWorkflowValidateCli(ok, name, workflows.map((w) => w.def.name), relevant, !!name && !workflows.some((w) => w.def.name === name)),
      );
      process.exit(ok ? EXIT.OK : name && !workflows.some((w) => w.def.name === name) && !relevant.length ? EXIT.USAGE : EXIT.CONFIG);
    }
    if (sub === "new") {
      const name = positional(0);
      if (!name) throw new UsageError("Usage: ra workflow new <name>");
      // P4.6 (loop 1816Z): workflow new posts running->done/error;
      // usage errors stay unposted, workflow name/file never sent.
      const postWorkflowNew = cliTreePoster("workflow-new", { runId: `workflow-new-${Date.now().toString(36)}` });
      void postWorkflowNew("running");
      try {
        const file = wf.scaffoldWorkflow(name);
        console.log(asJson ? JSON.stringify({ name, file }, null, 2) : `workflow '${boundCliText(name, "workflow", "workflow new")}' scaffolded at ${boundCliText(file, "file", "workflow new", CLI_PROSE_MAX)} — edit it, then \`ra workflow validate ${boundCliText(name, "workflow", "workflow new")}\``);
      } catch (e) {
        await postWorkflowNew("error");
        throw e;
      }
      await postWorkflowNew("done");
      process.exit(EXIT.OK);
    }
    if (sub === "runs") {
      const runs = wf.listWorkflowRuns();
      console.log(
        asJson
          ? JSON.stringify({ runs }, null, 2)
          : formatWorkflowRunsCli(runs.map((r) => ({ ...r, model: runModel(r) }))),
      );
      process.exit(EXIT.OK);
    }
    if (sub === "run") {
      const name = positional(0);
      if (!name) throw new UsageError("Usage: ra workflow run <name> [--input k=v]... [--pack <pack>] [--dry-run] [--live] [--cwd DIR] [--port N] [--json]");
      const rawInputs: Record<string, string> = {};
      for (let i = 0; i < args.length; i++) {
        if (args[i] === "--input" || args[i]!.startsWith("--input=")) {
          const pair = args[i] === "--input" ? (args[++i] ?? "") : args[i]!.slice("--input=".length);
          const eq = pair.indexOf("=");
          if (eq <= 0) throw new UsageError(`--input needs k=v (got '${boundCliText(pair, "--input", "workflow run")}'; fix: --input name=value)`);
          rawInputs[pair.slice(0, eq)] = pair.slice(eq + 1);
        }
      }
      const packName = flagValue("--pack");
      let pack;
      if (packName) {
        const { findPack } = await import("./packs/pack.ts");
        pack = findPack(packName);
      }
      const packTools = pack ? Object.keys((await import("./packs/pack.ts")).packToLegionConfig(pack).tools ?? {}) : [];
      const { def } = await wf.findWorkflow(name, process.cwd(), { knownTools: packTools });
      if (!pack && def.requiresPack) {
        const { findPack } = await import("./packs/pack.ts");
        pack = findPack(def.requiresPack);
      }
      const inputs = wf.resolveInputs(def, rawInputs);
      // P5.4: packInventory workflows bind any pack — --pack wins, else
      // the workflow's `pack` input (default in the definition).
      if (!pack && def.packInventory) {
        const packInput = typeof inputs.pack === "string" && inputs.pack ? inputs.pack : undefined;
        if (!packInput) throw new UsageError(`ra workflow run ${name}: pack-inventory workflow needs --pack <pack>`);
        const { findPack } = await import("./packs/pack.ts");
        pack = findPack(packInput);
      }
      const runCwd = flagValue("--cwd") ?? process.cwd();
      if (args.includes("--dry-run")) {
        const planDef = def.packInventory && pack ? wf.expandPackInventory(def, pack) : def;
        const plan = wf.buildPlan(planDef, inputs);
        console.log(asJson ? JSON.stringify({ dryRun: true, workflow: def.name, inputs, plan }, null, 2) : `dry-run — nothing executed\n${wf.renderPlan(planDef, plan)}`);
        process.exit(EXIT.OK);
      }
      const port = portFlag("--port", "ra workflow run --port N") ?? 8080;
      const emitTree = treeEventEmitter(port); /* deadline-bounded poster (tree-event.ts): no daemon listening: the workflow still runs */
      const mode = args.includes("--live") ? "live" : "recorded";
      if (!asJson) console.log(`workflow ${boundCliText(def.name, "workflow", "workflow run")}: running (${mode} lanes${pack ? `, pack ${boundCliText(pack.name, "pack", "workflow run")}` : ""})…`);
      const record = await wf.runWorkflow(def, {
        cwd: runCwd,
        inputs,
        mode,
        pack,
        // Explicit --cwd with a pack = run pack tools/writes there
        // (fleet pilot worktree), not in the pack's bound main tree.
        ...(pack && flagValue("--cwd") ? { packRootOverride: runCwd } : {}),
        emitTree,
        onProgress: asJson ? undefined : (m) => console.log(`  ${boundCliText(m, "progress", "workflow run", CLI_PROSE_MAX)}`),
      });
      console.log(
        asJson
          ? JSON.stringify(record, null, 2)
          : `workflow ${boundCliText(record.workflow, "workflow", "workflow run")}: ${boundCliText(record.status, "status", "workflow run")} · ${record.totals.done}/${record.totals.steps} steps done · ${record.totals.skipped} skipped · ${record.totals.tokensIn + record.totals.tokensOut} tok · $${record.totals.costUsd.toFixed(4)} · ${record.totals.wallMs}ms${runModel(record) ? ` · models: ${boundCliText(runModel(record), "model", "workflow run")}` : ""}\nrecord: ${boundCliText(record.id, "id", "workflow run")} (ra workflow runs)${record.result ? `\nresult: ${record.result.slice(0, 400)}` : ""}`,
      );
      process.exit(record.status === "completed" ? EXIT.OK : EXIT.RUNTIME);
    }
    console.error(`ra workflow: unknown subcommand '${boundCliText(sub, "subcommand", "workflow")}'. Usage: ra workflow list|show <name>|validate [<name>]|new <name>|run <name>|runs [--json]`);
    process.exit(EXIT.USAGE);
  } catch (e) {
    console.error(boundCliText(e instanceof Error ? e.message : e, "error", "workflow", CLI_PROSE_MAX));
    process.exit(classifyError(e));
  }
}

if (args[0] === "ide") {
  validateFlags({ maxPositional: 0, usage: "ra ide" });
  const { serveRpc, raHandlers } = await import("./ide.ts");
  await serveRpc(raHandlers());
  process.exit(0);
}

if (args[0] === "web") {
  validateFlags({ value: ["--port", "--host", "--token"], bool: ["--no-open"], maxPositional: 0, usage: "ra web [--port N] [--host H] [--no-open] [--token T]" });
  // The Board (P4.6 v2): open the web UI, starting the daemon if needed.
  const { startDaemon } = await import("./server/daemon.ts");
  const { tokenFilePath } = await import("./server/auth.ts");
  const port = daemonPort("ra web [--port N] [--host H] [--no-open] [--token T]");
  const host = flagValue("--host") ?? process.env.RA_DAEMON_HOST ?? "127.0.0.1";
  const noOpen = args.includes("--no-open");
  const openBrowser = (url: string) => {
    if (noOpen) return;
    const cmd =
      process.platform === "darwin" ? ["open", url] :
      process.platform === "win32" ? ["cmd", "/c", "start", "", url] :
      ["xdg-open", url];
    try {
      Bun.spawn(cmd, { stdout: "ignore", stderr: "ignore" });
    } catch {
      console.log(`${APP_NAME} web: could not open a browser — visit ${boundCliText(url, "url", "web", CLI_PROSE_MAX)}`);
    }
  };
  const probeHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  // Bounded probe: deadline races the fetch, body cancelled unread
  // (W1-m residual — a wedged /health must not hold the socket).
  const alreadyUp = (await probeLiveness(`http://${probeHost}:${port}/health`, { timeoutMs: 600 })).ok;
  if (alreadyUp) {
    const url = `http://${probeHost}:${port}/`;
    console.log(`${APP_NAME} Board already running at ${boundCliText(url, "url", "web", CLI_PROSE_MAX)}`);
    openBrowser(url);
    process.exit(0);
  }
  const server = startDaemon({ port, host, token: flagValue("--token") });
  const auth = (server as { raAuth?: { enforced: boolean; token: string | null; generated: boolean } }).raAuth;
  const url = `http://${probeHost}:${port}/` + (auth?.enforced && auth.token ? `?token=${encodeURIComponent(auth.token)}` : "");
  console.log(`${APP_NAME} Board at ${boundCliText(url, "url", "web", CLI_PROSE_MAX)} (bind ${boundCliText(host, "host", "web")}, pid ${process.pid})`);
  if (auth?.enforced) {
    console.log(`  auth: web token required (stored in ${boundCliText(tokenFilePath(), "token path", "web", CLI_PROSE_MAX)})`);
  } else {
    console.log("  auth: loopback only, no token needed");
  }
  openBrowser(url);
  installDaemonSignalHandlers(server, "Board");
  // Park until SIGINT/SIGTERM winds the daemon down (handler exits).
  await new Promise(() => {});
}

if (args[0] === "daemon") {
  validateFlags({ value: ["--port", "--host", "--token"], maxPositional: 0, usage: "ra daemon [--port N] [--host H] [--token T]" });
  const { startDaemon } = await import("./server/daemon.ts");
  const { tokenFilePath } = await import("./server/auth.ts");
  const port = daemonPort("ra daemon [--port N] [--host H] [--token T]");
  const host = flagValue("--host") ?? process.env.RA_DAEMON_HOST ?? "127.0.0.1";
  const server = startDaemon({ port, host, token: flagValue("--token") });
  const auth = (server as { raAuth?: { enforced: boolean; generated: boolean } }).raAuth;
  const lanHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  console.log(`${APP_NAME} daemon listening on http://${boundCliText(lanHost, "host", "daemon")}:${port} (bind ${boundCliText(host, "host", "daemon")}, pid ${process.pid})`);
  console.log(auth?.enforced
    ? `  auth: web token required (stored in ${boundCliText(tokenFilePath(), "token path", "daemon", CLI_PROSE_MAX)})`
    : "  auth: loopback bind, no token required");
  console.log("  GET  /            the Board (band · tasks · legion tree · harness)");
  console.log("  GET  /api/events  SSE live push (state + telemetry)");
  console.log("  GET  /api/board   full Board state");
  console.log("  GET  /api/state   slice-1 state contract");
  console.log("  POST /api/tree/event  upsert an agent-tree node");
  console.log("  GET  /api/harness[?model=]  harness matrix / resolved profile");
  console.log("  GET  /health · /sessions · /session?cwd=... · POST /session · DELETE /session?id=...");
  installDaemonSignalHandlers(server, "daemon");
  // Park until SIGINT/SIGTERM winds the daemon down (handler exits).
  await new Promise(() => {});
}

if (args[0] === "undo") {
  validateFlags({ value: ["--cwd"], maxPositional: 0, usage: "ra undo [--cwd DIR]" });
  const { restoreLatestDetailed } = await import("./server/checkpoint.ts");
  const cwd = flagValue("--cwd") ?? process.cwd();
  // P4.6 (loop 0916Z): undo posts running->done/error, cwd/file
  // paths never sent. Usage errors above stay unposted; no
  // checkpoint = error node PROVISIONAL mirroring exit 1, throw =
  // error node re-raised unchanged.
  const postUndoTree = cliTreePoster("undo", { runId: `undo-${Date.now().toString(36)}` });
  void postUndoTree("running");
  let report;
  try {
    report = restoreLatestDetailed(cwd);
  } catch (e) {
    await postUndoTree("error");
    throw e;
  }
  if (!report.checkpointId) {
    console.log(APP_NAME + " undo: no checkpoint to restore.");
    await postUndoTree("error");
    process.exit(1);
  }
  console.log(`${APP_NAME} undo → restored ${report.restored.length} file(s), removed ${report.deleted.length} created file(s):`);
  for (const f of report.restored.slice(0, 100)) console.log(`  ${boundCliText(f, "file", "undo", CLI_PROSE_MAX)}`);
  if (report.restored.length > 100) console.log(`  (${report.restored.length - 100} more restored file(s) omitted in undo render: exceeds the 100-row cap)`);
  for (const f of report.deleted.slice(0, 100)) console.log(`  removed ${boundCliText(f, "file", "undo", CLI_PROSE_MAX)} (created after the save)`);
  if (report.deleted.length > 100) console.log(`  (${report.deleted.length - 100} more removed file(s) omitted in undo render: exceeds the 100-row cap)`);
  for (const r of report.refused.slice(0, 100)) console.log(`  refused ${boundCliText(r.file, "file", "undo", CLI_PROSE_MAX)}: ${boundCliText(r.reason, "reason", "undo", CLI_PROSE_MAX)}`);
  if (report.refused.length > 100) console.log(`  (${report.refused.length - 100} more refused file(s) omitted in undo render: exceeds the 100-row cap)`);
  console.log(report.remaining ? `${report.remaining} older undo point(s) remain.` : "No older undo points remain.");
  await postUndoTree("done");
  process.exit(0);
}

if (args[0] === "diff") {
  const diffPositional = validateFlags({ value: ["--cwd"], maxPositional: 1, usage: "ra diff <file> [--cwd DIR]" });
  const { checkpointContentBounded, checkpointDiffLineRefusal, checkpointTargetPath, CHECKPOINT_DIFF_MAX_BYTES } = await import("./server/checkpoint.ts");
  const { readTextFileBounded } = await import("./server/bounded-json.ts");
  const { diffLines, formatDiff } = await import("./diff.ts");
  const cwd = flagValue("--cwd") ?? process.cwd();
  const file = diffPositional[0];
  if (!file) {
    console.error(APP_NAME + " diff: usage: ra diff <file> [--cwd DIR]");
    process.exit(EXIT.USAGE);
  }
  const before = checkpointContentBounded(cwd, file);
  if (!before.ok) {
    console.log(before.reason === "too_large"
      ? `${APP_NAME} diff: checkpoint copy too large to diff (${before.size} bytes, cap ${CHECKPOINT_DIFF_MAX_BYTES}).`
      : before.reason === "unreadable"
        ? APP_NAME + " diff: checkpoint copy is not a plain file."
        : APP_NAME + " diff: no checkpoint for this file.");
    process.exit(1);
  }
  const target = checkpointTargetPath(cwd, file);
  if (!target.ok) {
    console.log(`${APP_NAME} diff: ${boundCliText(target.reason, "reason", "diff", CLI_PROSE_MAX)}.`);
    process.exit(1);
  }
  const cur = readTextFileBounded(target.path, CHECKPOINT_DIFF_MAX_BYTES);
  if (!cur.ok && cur.reason !== "missing") {
    console.log(cur.reason === "too_large"
      ? `${APP_NAME} diff: current file too large to diff (${cur.size} bytes, cap ${CHECKPOINT_DIFF_MAX_BYTES}).`
      : APP_NAME + " diff: current file is not a plain file.");
    process.exit(1);
  }
  const after = cur.ok ? cur.text : "";
  const lineRefusal = checkpointDiffLineRefusal(before.text, after);
  if (lineRefusal) {
    console.log(`${APP_NAME} diff: ${boundCliText(lineRefusal, "reason", "diff", CLI_PROSE_MAX)}.`);
    process.exit(1);
  }
  console.log(`${APP_NAME} diff ${boundCliText(file, "file", "diff", CLI_PROSE_MAX)} (checkpoint → current)`);
  console.log(formatDiff(diffLines(before.text, after)));
  process.exit(0);
}

if (args[0] === "checkpoints") {
  validateFlags({ value: ["--cwd"], maxPositional: 0, usage: "ra checkpoints [--cwd DIR]" });
  const { listCheckpoints } = await import("./server/checkpoint.ts");
  const cwd = flagValue("--cwd") ?? process.cwd();
  const list = listCheckpoints(cwd);
  if (!list.length) {
    console.log(APP_NAME + " checkpoints\n(no checkpoints)");
    process.exit(0);
  }
  console.log(APP_NAME + " checkpoints");
  for (const cp of list.slice(0, 100)) {
    console.log(`  ${boundCliText(cp.id, "id", "checkpoints")}  ${cp.files.length} file(s)  ${new Date(cp.ts).toISOString()}`);
  }
  if (list.length > 100) console.log(`  (${list.length - 100} more checkpoint(s) omitted in checkpoints render: exceeds the 100-row cap)`);
  process.exit(0);
}

if (args[0] === "export") {
  validateFlags({ value: ["--cwd", "--out"], maxPositional: 0, usage: "ra export [--cwd DIR] [--out FILE]" });
  // P4.6 (loop 2116Z): only `export --out` (file-writing) posts
  // running->done/error, cwd/out/content never sent; plain stdout
  // export is read-only unposted PROVISIONAL, usage unposted.
  const out = flagValue("--out");
  const postExport = out ? cliTreePoster("export", { runId: `export-${Date.now().toString(36)}` }) : undefined;
  if (postExport) void postExport("running");
  try {
    const { loadSession, exportSession } = await import("./server/session.ts");
    const cwd = flagValue("--cwd") ?? process.cwd();
    const session = loadSession(cwd);
    if (!session.messages.length) {
      console.error(APP_NAME + " export: no messages in this session.");
      if (postExport) await postExport("error");
      process.exit(1);
    }
    const text = exportSession(session);
    if (out) {
      const { writeFileSync } = await import("node:fs");
      writeFileSync(out, text, "utf-8");
      console.log(`${APP_NAME} export → ${boundCliText(out, "out", "export", CLI_PROSE_MAX)}`);
    } else {
      console.log(text);
    }
  } catch (e) {
    if (postExport) await postExport("error");
    throw e;
  }
  if (postExport) await postExport("done");
  process.exit(0);
}

if (args[0] === "history") {
  validateFlags({ bool: ["--json"], maxPositional: 0, usage: "ra history [--json]" });
  const { loadHistory, formatHistory } = await import("../../anubis/src/history.ts");
  const runs = loadHistory(12);
  if (args.includes("--json")) {
    console.log(JSON.stringify(runs, null, 2));
    process.exit(0);
  }
  console.log(`${APP_NAME} history\n${formatHistory(runs)}`);
  process.exit(0);
}

if (args[0] === "show") {
  validateFlags({ maxPositional: 0, usage: "ra show" });
  const { loadLastRun, formatShow } = await import("../../anubis/src/last-run.ts");
  const out = formatShow(loadLastRun());
  console.log(out);
  process.exit(out.startsWith(`${APP_NAME} show `) ? 0 : 1);
}

if (args[0] === "files") {
  validateFlags({ maxPositional: 0, usage: "ra files" });
  const { loadLastRun, formatRaFiles } = await import("../../anubis/src/last-run.ts");
  const out = formatRaFiles(loadLastRun());
  console.log(out);
  process.exit(out.startsWith(`${APP_NAME} files\n`) || out.startsWith(`${APP_NAME} files:`) ? (out.includes("no files") ? 1 : 0) : 1);
}

if (args[0] === "result") {
  validateFlags({ maxPositional: 0, usage: "ra result" });
  const { loadLastRun, formatResultLine, formatLaneLine, formatIntentLine, formatPreferLine } = await import("../../anubis/src/last-run.ts");
  const run = loadLastRun();
  if (!run) {
    console.error(`No previous ${APP_NAME} full-dev run.`);
    process.exit(1);
  }
  console.log(formatResultLine(run));
  console.log(formatLaneLine(run));
  console.log(formatIntentLine(run));
  console.log(formatPreferLine(run));
  console.log("again: ra again --quick --verify");
  process.exit(0);
}

if (args[0] === "lane") {
  validateFlags({ maxPositional: 0, usage: "ra lane" });
  const { loadLastRun, formatLaneLine } = await import("../../anubis/src/last-run.ts");
  const run = loadLastRun();
  if (!run) {
    console.error(`No previous ${APP_NAME} full-dev run.`);
    process.exit(1);
  }
  console.log(formatLaneLine(run));
  process.exit(0);
}

if (args[0] === "intent") {
  validateFlags({ maxPositional: 0, usage: "ra intent" });
  const { loadLastRun, formatIntentLine } = await import("../../anubis/src/last-run.ts");
  const out = formatIntentLine(loadLastRun());
  console.log(out);
  process.exit(out.startsWith("RA intent ") && !out.includes("no full-dev") ? 0 : 1);
}

if (args[0] === "prefer") {
  validateFlags({ maxPositional: 0, usage: "ra prefer" });
  const { loadLastRun, formatPreferLine } = await import("../../anubis/src/last-run.ts");
  console.log(formatPreferLine(loadLastRun()));
  process.exit(0);
}

if (args[0] === "summary") {
  validateFlags({ maxPositional: 0, usage: "ra summary" });
  const { loadLastRun, formatRaSummary } = await import("../../anubis/src/last-run.ts");
  const out = formatRaSummary(loadLastRun());
  console.log(out);
  process.exit(out.includes("no full-dev") ? 1 : 0);
}

if (args[0] === "timings") {
  validateFlags({ maxPositional: 0, usage: "ra timings" });
  const { loadLastRun, formatRaTimings } = await import("../../anubis/src/last-run.ts");
  const out = formatRaTimings(loadLastRun());
  console.log(out);
  process.exit(out.includes("no stage") ? 1 : 0);
}

if (args[0] === "verify") {
  validateFlags({ maxPositional: 0, usage: "ra verify" });
  const { loadLastRun } = await import("../../anubis/src/last-run.ts");
  const { verifyLastRun } = await import("../../anubis/src/verify.ts");
  const { ok, lines } = await verifyLastRun(loadLastRun());
  console.log(formatVerifyLinesCli(lines));
  process.exit(ok ? 0 : 1);
}

if (args[0] === "env") {
  validateFlags({ maxPositional: 0, usage: "ra env" });
  const { formatRaEnv } = await import("../../anubis/src/ra-env.ts");
  loadEnv(ANUBIS_HOME);
  console.log(formatRaEnv(process.env as Record<string, string | undefined>));
  process.exit(0);
}

if (args[0] === "ping") {
  validateFlags({ maxPositional: 0, usage: "ra ping" });
  // P4.6 (loop 2246Z): ping network probes post; hosts never sent.
  const postPing = cliTreePoster("ping", { runId: `ping-${Date.now().toString(36)}` });
  void postPing("running");
  try {
    const { pingAll, formatPings } = await import("../../anubis/src/ping.ts");
    loadEnv(ANUBIS_HOME);
    let pingCfg: import("../../anubis/src/config.ts").RaConfig | undefined;
    try { pingCfg = loadRaConfig(ANUBIS_HOME); } catch { pingCfg = undefined; }
    console.log(formatPings(await pingAll(process.env as Record<string, string | undefined>, pingCfg), pingCfg?.small_model));
  } catch (e) { await postPing("error"); throw e; }
  await postPing("done");
  process.exit(0);
}

if (args[0] === "which") {
  validateFlags({ maxPositional: 0, usage: "ra which" });
  // P4.6 (loop 2246Z): which endpoint probe posts; host never sent.
  const postWhich = cliTreePoster("which", { runId: `which-${Date.now().toString(36)}` });
  void postWhich("running");
  try {
    const { formatRaWhich } = await import("../../anubis/src/which.ts");
    loadEnv(ANUBIS_HOME);
    let whichCfg: import("../../anubis/src/config.ts").RaConfig | undefined;
    try { whichCfg = loadRaConfig(ANUBIS_HOME); } catch { whichCfg = undefined; }
    console.log(await formatRaWhich(process.env as Record<string, string | undefined>, whichCfg));
  } catch (e) { await postWhich("error"); throw e; }
  await postWhich("done");
  process.exit(0);
}

if (args[0] === "lanes") {
  validateFlags({ maxPositional: 0, usage: "ra lanes" });
  const { formatLanes } = await import("../../anubis/src/lanes.ts");
  loadEnv(ANUBIS_HOME);
  const cfg = loadRaConfig(ANUBIS_HOME);
  console.log(formatLanes(cfg, process.env as Record<string, string | undefined>));
  process.exit(0);
}

if (args[0] === "providers") {
  validateFlags({ maxPositional: 0, usage: "ra providers" });
  const { formatProviders } = await import("../../anubis/src/capability.ts");
  loadEnv(ANUBIS_HOME);
  const cfg = loadRaConfig(ANUBIS_HOME);
  console.log(formatProviders(cfg, process.env as Record<string, string | undefined>));
  process.exit(0);
}

if (args[0] === "models") {
  validateFlags({ maxPositional: 0, usage: "ra models" });
  // P4.6 (loop 2246Z): models network probes post; models never sent.
  const postModels = cliTreePoster("models", { runId: `models-${Date.now().toString(36)}` });
  void postModels("running");
  try {
    const { formatRaModels } = await import("../../anubis/src/models-list.ts");
    loadEnv(ANUBIS_HOME);
    const cfg = loadRaConfig(ANUBIS_HOME);
    console.log(await formatRaModels(cfg, process.env as Record<string, string | undefined>));
  } catch (e) { await postModels("error"); throw e; }
  await postModels("done");
  process.exit(0);
}

if (args[0] === "cost") {
  validateFlags({ bool: ["--session", "--json"], maxPositional: 0, usage: "ra cost [--session] [--json]" });
  const { formatReport, buildReport, loadUsage, sessionUsage, formatSessionUsage, setPriceOverrides, priceOverridesFromConfig } = await import("../../anubis/src/cost.ts");
  const { loadLastRun, formatLaneLine, formatIntentLine, formatPreferLine } = await import("../../anubis/src/last-run.ts");
  setPriceOverrides(priceOverridesFromConfig(loadRaConfig(ANUBIS_HOME)));
  const last = loadLastRun();
  if (args.includes("--json")) {
    console.log(JSON.stringify(args.includes("--session")
      ? { command: "cost", session: sessionUsage() }
      : { command: "cost", models: buildReport(loadUsage()) }, null, 2));
    process.exit(0);
  }
  if (args.includes("--session")) {
    console.log(`${APP_NAME} cost (per session)\n${formatSessionUsage(sessionUsage())}`);
    process.exit(0);
  }
  console.log(`${APP_NAME} cost\n${formatReport(buildReport(loadUsage()))}`);
  console.log(formatPreferLine(last));
  if (last?.timings?.length) console.log(formatLaneLine(last));
  if (last?.intent) console.log(formatIntentLine(last));
  process.exit(0);
}

if (args[0] === "intelligence") {
  const { runIntelligenceCommand } = await import("./intelligence-cli.ts");
  const result = runIntelligenceCommand(args.slice(1), { root: ANUBIS_HOME, cwd: process.cwd() });
  if (args.includes("--json")) console.log(JSON.stringify(result.data ?? { error: result.text }, null, 2));
  else if (result.code === EXIT.OK) console.log(result.text);
  else console.error(result.text);
  process.exit(result.code);
}

if (args[0] === "experience") {
  const { runExperienceCommand } = await import("./experience-cli.ts");
  // P4.6 loop 2316Z: only the file-writing export form posts to the
  // Board tree; strict shape check first so usage errors stay
  // unposted and the --out path never rides.
  const rest = args.slice(1);
  let exportOutShape = false;
  {
    const positional: string[] = [];
    let training = false, out = false, ok = true;
    for (let i = 0; i < rest.length && ok; i++) {
      const a = rest[i]!;
      if (a === "--training") training = true;
      else if (a === "--json") { /* bool, ok */ }
      else if (a === "--out") { const v = rest[i + 1]; if (!v || v.startsWith("--")) ok = false; else { out = true; i++; } }
      else if (a.startsWith("--out=")) { if (a.length > 6) out = true; else ok = false; }
      else if (a.startsWith("--")) ok = false;
      else positional.push(a);
    }
    exportOutShape = ok && training && out && positional.length === 1 && positional[0] === "export";
  }
  const postExperienceExport = exportOutShape ? cliTreePoster("experience-export", { runId: `experience-export-${Date.now().toString(36)}` }) : null;
  if (postExperienceExport) void postExperienceExport("running");
  const result = runExperienceCommand(rest, { root: ANUBIS_HOME });
  if (postExperienceExport) await postExperienceExport(result.code === EXIT.OK ? "done" : "error");
  if (args.includes("--json")) console.log(JSON.stringify(result.data ?? { error: result.text }, null, 2));
  else if (result.code === EXIT.OK) console.log(result.text);
  else console.error(result.text);
  process.exit(result.code);
}

if (args[0] === "usage") {
  validateFlags({ value: ["--lane"], bool: ["--json"], maxPositional: 0, usage: "ra usage [--lane leverage|volume|local] [--json]" });
  // Per-lane usage windows (P5.1-prep): the ledger the usage-aware
  // router paces by. Caps are provisional until gateway headers
  // confirm them (docs/PROVIDERS.md).
  const { LaneLedger, laneLedgerPath, laneWindowsFromConfig, LaneConfigError, fmtResetIn, formatProviderReported } = await import("./usage-lanes.ts");
  const { LANES } = await import("./lanes.ts");
  const laneFlag = flagValue("--lane");
  if (laneFlag && !(LANES as readonly string[]).includes(laneFlag)) {
    console.error(`ra usage: --lane must be one of ${LANES.join(", ")} (got ${boundCliText(laneFlag, "--lane", "usage")})`);
    process.exit(EXIT.USAGE);
  }
  try {
    const cfg = loadRaConfig(ANUBIS_HOME);
    const windows = laneWindowsFromConfig(cfg);
    const configured = new Set(LANES.filter((l) => cfg.lanes?.[l]));
    const ledger = new LaneLedger(laneLedgerPath(), windows, () => Date.now(), configured);
    const lanes = laneFlag ? [laneFlag as (typeof LANES)[number]] : [...LANES];
    const states = lanes.map((l) => ledger.state(l));
    if (args.includes("--json")) {
      console.log(JSON.stringify({ command: "usage", ledger: laneLedgerPath(), lanes: states.map((s) => ({ ...s, remainingTokens: Number.isFinite(s.remainingTokens) ? s.remainingTokens : null })) }, null, 2));
      process.exit(EXIT.OK);
    }
    console.log(APP_NAME + " usage — per-lane windows (caps provisional until gateway headers confirm)");
    for (const s of states) {
      const cap = s.tokenCap > 0 ? s.tokenCap.toLocaleString() : "uncapped";
      const pct = s.tokenCap > 0 ? `${Math.round(s.fraction * 100)}%` : "—";
      const remaining = Number.isFinite(s.remainingTokens) ? s.remainingTokens.toLocaleString() : "∞";
      const pr = formatProviderReported(s);
      console.log(
        `  ${boundCliText(s.lane, "lane", "usage").padEnd(9)} ledger-derived: ${s.usedTokens.toLocaleString()} / ${cap} tok (${pct}) · ${remaining} left · ${s.requests} req${s.requestCap ? `/${s.requestCap}` : ""} · resets in ${fmtResetIn(s.resetInMs)} (${boundCliText(s.resetSource, "reset source", "usage")}, caps: ${boundCliText(s.capSource, "cap source", "usage")}${s.provisional ? ", provisional" : ""})${s.capped ? " · CAPPED" : ""}${s.estimatedTokens ? ` · ${s.estimatedTokens.toLocaleString()} estimated` : ""}${pr ? ` · ${pr}` : " · provider-reported: none observed (ledger only)"}`,
      );
    }
    process.exit(EXIT.OK);
  } catch (e) {
    if (e instanceof LaneConfigError) { console.error(`ra usage: ${boundCliText(e.message, "error", "usage", CLI_PROSE_MAX)}`); process.exit(EXIT.CONFIG); }
    throw e;
  }
}

if (args[0] === "provider") {
  validateFlags({ bool: ["--json", "--no-write"], maxPositional: 2, usage: "ra provider probe <name> [--json] [--no-write]" });
  // Provider wiring (P5.1-prep): probe enumerates served models,
  // maps them to matrix profiles + lanes, folds gateway limits into
  // the lane ledger, and writes benchmarks/feverdream-model-map.json.
  if (args[1] !== "probe") {
    console.error("Usage: ra provider probe <name> [--json] [--no-write]");
    process.exit(EXIT.USAGE);
  }
  const name = args[2];
  if (!name || name.startsWith("--")) {
    console.error("ra provider probe: provider name required (e.g. ra provider probe feverdream)");
    process.exit(EXIT.USAGE);
  }
  const { probeProvider, formatProbeResult, ProbeError } = await import("./provider-probe.ts");
  const { sharedLaneLedger } = await import("./usage-lanes.ts");
  const cfg = loadRaConfig(ANUBIS_HOME);
  // P4.6 (loop 0846Z): provider probe posts running->done/error,
  // provider name never sent. Usage errors above stay unposted;
  // ProbeError = error node then its exit code preserved, other
  // throws = error node re-raised unchanged.
  const postProbeTree = cliTreePoster("probe", { runId: `probe-${Date.now().toString(36)}` });
  void postProbeTree("running");
  try {
    const result = await probeProvider(name, cfg, process.env as Record<string, string | undefined>, {
      writeMap: !args.includes("--no-write"),
      ledger: sharedLaneLedger(cfg),
    });
    console.log(args.includes("--json") ? JSON.stringify(result, null, 2) : formatProbeResult(result));
    await postProbeTree("done");
    process.exit(EXIT.OK);
  } catch (e) {
    await postProbeTree("error");
    if (e instanceof ProbeError) { console.error(`ra provider probe: ${boundCliText(e.message, "error", "provider probe", CLI_PROSE_MAX)}`); process.exit(e.exitCode); }
    throw e;
  }
}

if (args[0] === "init") {
  validateFlags({ value: ["--project"], bool: ["--json", "--no-doctor"], maxPositional: 0, usage: "ra init [--project DIR] [--json] [--no-doctor]" });
  // P4.6 (loop 1146Z): init posts running->done/error; usage errors
  // stay unposted, project/config paths never sent, name only.
  const postInitTree = cliTreePoster("init", { runId: `init-${Date.now().toString(36)}` });
  void postInitTree("running");
  try {
    const cwd = flagValue("--project") ?? process.cwd();
    const { runInit, formatInitReport } = await import("./init.ts");
    const { resolveConfigPath } = await import("../../anubis/src/config.ts");
    const { scanLocalTargets } = await import("../../anubis/src/setup.ts");
    let existingCfg: { model?: string; small_model?: string } = {};
    try { existingCfg = loadRaConfig(ANUBIS_HOME); } catch { /* first run: no config yet */ }
    const report = await runInit({
      cwd,
      configPath: resolveConfigPath(ANUBIS_HOME),
      detectProviders: async () => (await scanLocalTargets(loadEnv(ANUBIS_HOME))).found.map((s) => `${s.name}@${s.host}:${s.port}`),
      defaultModel: existingCfg.model,
      defaultSmallModel: existingCfg.small_model,
    });
    if (args.includes("--json")) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatInitReport(report));
    }
    // Doctor pass closes the first run (skippable with --no-doctor).
    if (!args.includes("--no-doctor")) {
      const { doctorReport } = await import("./doctor.ts");
      const doctor = await doctorReport();
      console.log(formatInitDoctorCli(doctor.checks));
    }
    await postInitTree("done");
    process.exit(0);
  } catch (e) {
    await postInitTree("error");
    throw e;
  }
}

if (args[0] === "demo") {
  validateFlags({ maxPositional: 0, usage: "ra demo" });
  const { mkdtempSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const cwd = mkdtempSync(join(tmpdir(), "ra-demo-"));
  console.log(`${APP_NAME} demo → ${boundCliText(cwd, "cwd", "demo", CLI_PROSE_MAX)}`);
  // P4.6 (loop 0546Z): demo posts running->done/error, task never sent.
  const postDemoTree = cliTreePoster("demo", { runId: `demo-${Date.now().toString(36)}` });
  void postDemoTree("running");
  try {
    const { runFullDevTask } = await import("../../anubis/src/runner.ts");
    const result = await runFullDevTask("write a hello world function in one file", {
      root: ANUBIS_HOME,
      stages: ["thoth", "ptah"],
      cwd,
    });
    if (!result.filesWritten.length) { await postDemoTree("error"); process.exit(1); }
    const { loadLastRun } = await import("../../anubis/src/last-run.ts");
    const { verifyLastRun } = await import("../../anubis/src/verify.ts");
    const { ok, lines } = await verifyLastRun(loadLastRun());
    console.log(APP_NAME + " demo verify");
    console.log(formatVerifyLinesCli(lines));
    await postDemoTree(ok ? "done" : "error");
    process.exit(ok ? 0 : 1);
  } catch (e) {
    await postDemoTree("error");
    throw e;
  }
}

if (args[0] === "again") {
  validateFlags({ value: ["--cwd"], bool: ["--quick", "--verify"], maxPositional: 0, usage: "ra again [--quick] [--verify] [--cwd DIR]" });
  const { loadLastRun, formatLaneLine, formatIntentLine } = await import("../../anubis/src/last-run.ts");
  const last = loadLastRun();
  if (!last?.task) {
    console.error(APP_NAME + " again: no last run. Try: ra demo");
    process.exit(1);
  }
  const cwd = flagValue("--cwd") ?? last.cwd ?? process.cwd();
  const againQuick = args.includes("--quick");
  const againVerify = args.includes("--verify");
  console.log(`${APP_NAME} again → ${boundCliText(cwd, "cwd", "again", CLI_PROSE_MAX)}`);
  // W1-m: 120-char preview truncation was silent — name it (normal byte-identical).
  console.log(`task: ${last.task.length <= 120 ? last.task : `${last.task.slice(0, 120)}… [task truncated in again render: ${last.task.length} chars total]`}`);
  if (last.timings?.length) console.log(formatLaneLine(last));
  console.log(formatIntentLine(last));
  // P4.6 (loop 0516Z): again posts running->done/error, task never sent.
  const postAgainTree = cliTreePoster("again", { runId: `again-${Date.now().toString(36)}` });
  void postAgainTree("running");
  try {
    const { runFullDevTask } = await import("../../anubis/src/runner.ts");
    const result = await runFullDevTask(last.task, {
      root: ANUBIS_HOME,
      stages: againQuick ? ["thoth", "ptah"] : undefined,
      cwd,
    });
    if (!result.filesWritten.length && !result.summary) { await postAgainTree("error"); process.exit(1); }
    if (againVerify) {
      const { verifyLastRun } = await import("../../anubis/src/verify.ts");
      const { ok, lines } = await verifyLastRun(loadLastRun());
      console.log(APP_NAME + " again verify");
      console.log(formatVerifyLinesCli(lines));
      await postAgainTree(ok ? "done" : "error");
      process.exit(ok ? 0 : 1);
    }
    await postAgainTree("done");
    process.exit(0);
  } catch (e) {
    console.error(boundCliText(e instanceof Error ? e.message : e, "error", "again", CLI_PROSE_MAX));
    await postAgainTree("error");
    process.exit(classifyError(e));
  }
}

if (args[0] === "run") {
  const RUN_USAGE = 'ra run "task" [--model M] [--agent ROLE] [--max-turns N] [--max-budget-usd X] [--max-wall-seconds S] [--max-tokens N] [--checkpoint FILE|--resume-checkpoint FILE] [--prompt-file F] [--session ID|--continue] [--allowedTools a,b] [--permission-mode ask|auto|read-only|plan] [--auto-approve] [--edit-review review|auto] [--effort low|standard|high] [--plan] [--approve-plan] [--output-schema F] [--bare] [--config K=V] [--quick] [--verify] [--json] [--format ndjson|json|human] [--cwd DIR]';
  const runPositional = validateFlags({
    value: ["--format", "--cwd", "--model", "--agent", "--max-turns", "--max-budget-usd", "--max-wall-seconds", "--max-tokens", "--checkpoint", "--resume-checkpoint", "--prompt-file", "--session", "--allowedTools", "--permission-mode", "--edit-review", "--effort", "--output-schema", "--config"],
    bool: ["--quick", "--verify", "--json", "--continue", "--auto-approve", "--plan", "--approve-plan", "--bare"],
    maxPositional: 1,
    usage: RUN_USAGE,
  });
  // P8 W1-B4: prompt sources — positional, --prompt-file, or stdin
  // ("-" positional, or piped stdin with no positional).
  let runTask = runPositional[0];
  const promptFile = flagValue("--prompt-file");
  if (promptFile !== undefined && runTask && runTask !== "-") {
    console.error(`${APP_NAME} run: give the task once — positional or --prompt-file, not both. Usage: ${RUN_USAGE}`);
    process.exit(EXIT.USAGE);
  }
  if (promptFile !== undefined || runTask === "-" || (!runTask && !process.stdin.isTTY)) {
    try {
      runTask = promptFile && promptFile !== "-"
        ? cliReadText(promptFile, CLI_PROMPT_MAX_BYTES, "ra run --prompt-file")
        : await readTextCappedStrict(Bun.stdin.stream(), CLI_PROMPT_MAX_BYTES, "ra run prompt from stdin");
    } catch (e) {
      console.error(`${APP_NAME} run: cannot read prompt ${promptFile ? `file '${boundCliText(promptFile, "prompt-file", "run", CLI_PROSE_MAX)}'` : "from stdin"} (${boundCliText(e instanceof Error ? e.message : e, "error", "run prompt", CLI_PROSE_MAX)}). Next: check the path, or pass the task as an argument.`);
      process.exit(EXIT.USAGE);
    }
    runTask = runTask?.trim();
  }
  if (!runTask || runTask.startsWith("--")) {
    console.error(`${APP_NAME} run: missing task. Usage: ${RUN_USAGE}`);
    process.exit(EXIT.USAGE);
  }
  const runModel = flagValue("--model");
  if (runModel !== undefined) {
    // P8 W1-B5: unknown model = named exit-2 error, never a silent
    // provider hunt. Known: configured provider prefixes + builtins
    // (ollama*, claude*) + harness-catalog ids.
    const slash = runModel.indexOf("/");
    const providerPrefix = slash > 0 ? runModel.slice(0, slash) : "";
    let knownProviders = new Set<string>();
    try {
      const cfg = loadRaConfig(ANUBIS_HOME);
      knownProviders = new Set(Object.keys(cfg.provider ?? {}));
    } catch { /* config errors surface later with their own code */ }
    const builtin = /^(ollama|ollama-cloud|claude)$/i.test(providerPrefix);
    if (!providerPrefix || (!builtin && !knownProviders.has(providerPrefix))) {
      console.error(`${APP_NAME} run: unknown model '${boundCliText(runModel, "model", "run")}' — provider '${boundCliText(providerPrefix || "(none)", "provider", "run")}' is not configured. Next: pick a model from ra models, or add the provider with ra auth login ${boundCliText(providerPrefix || "<provider>", "provider", "run")}. Usage: ${RUN_USAGE}`);
      process.exit(EXIT.USAGE);
    }
  }
  const runAgent = flagValue("--agent");
  if (runAgent !== undefined && !/^[a-z][a-z0-9_-]{0,63}$/i.test(runAgent)) {
    console.error(`${APP_NAME} run: --agent needs an agent role name (got '${boundCliText(runAgent, "--agent", "run")}'; try thoth, ptah, maat, sekhmet, seshat). Usage: ${RUN_USAGE}`);
    process.exit(EXIT.USAGE);
  }
  const maxTurnsRaw = flagValue("--max-turns");
  const runMaxTurns = maxTurnsRaw === undefined ? undefined : Number(maxTurnsRaw);
  if (runMaxTurns !== undefined && (!Number.isInteger(runMaxTurns) || runMaxTurns < 1)) {
    console.error(`${APP_NAME} run: --max-turns needs a positive integer (got '${boundCliText(maxTurnsRaw, "--max-turns", "run")}'). Usage: ${RUN_USAGE}`);
    process.exit(EXIT.USAGE);
  }
  const maxBudgetRaw = flagValue("--max-budget-usd");
  const runMaxBudget = maxBudgetRaw === undefined ? undefined : Number(maxBudgetRaw);
  if (runMaxBudget !== undefined && (!Number.isFinite(runMaxBudget) || runMaxBudget < 0)) {
    console.error(`${APP_NAME} run: --max-budget-usd needs a USD amount >= 0 (got '${boundCliText(maxBudgetRaw, "--max-budget-usd", "run")}'). Usage: ${RUN_USAGE}`);
    process.exit(EXIT.USAGE);
  }
  // ROADMAP 632 long-horizon caps + checkpoint/resume.
  const maxWallRaw = flagValue("--max-wall-seconds");
  const runMaxWallMs = maxWallRaw === undefined ? undefined : Number(maxWallRaw) * 1000;
  if (runMaxWallMs !== undefined && (!Number.isFinite(runMaxWallMs) || runMaxWallMs < 0 || !Number.isInteger(runMaxWallMs))) {
    console.error(`${APP_NAME} run: --max-wall-seconds needs a number of seconds >= 0 (got '${boundCliText(maxWallRaw, "--max-wall-seconds", "run")}'). Usage: ${RUN_USAGE}`);
    process.exit(EXIT.USAGE);
  }
  const maxTokensRaw = flagValue("--max-tokens");
  const runMaxTokens = maxTokensRaw === undefined ? undefined : Number(maxTokensRaw);
  if (runMaxTokens !== undefined && (!Number.isInteger(runMaxTokens) || runMaxTokens < 0)) {
    console.error(`${APP_NAME} run: --max-tokens needs an integer >= 0 (got '${boundCliText(maxTokensRaw, "--max-tokens", "run")}'). Usage: ${RUN_USAGE}`);
    process.exit(EXIT.USAGE);
  }
  const runCheckpoint = flagValue("--checkpoint");
  const runResumeCheckpoint = flagValue("--resume-checkpoint");
  if (runResumeCheckpoint) {
    // Fail fast (usage) on an unreadable/malformed checkpoint instead
    // of dying mid-run; kind/task/stage matching is the runner's check.
    try { (await import("./long-horizon.ts")).readCheckpoint(runResumeCheckpoint); }
    catch (e) { console.error(`${APP_NAME} run: ${boundCliText(e instanceof Error ? e.message : e, "error", "run", CLI_PROSE_MAX)}`); process.exit(EXIT.USAGE); }
  }
  const runLongHorizon = (runMaxWallMs !== undefined || runMaxTokens !== undefined || runCheckpoint || runResumeCheckpoint)
    ? { caps: { ...(runMaxWallMs !== undefined ? { maxWallMs: runMaxWallMs } : {}), ...(runMaxTokens !== undefined ? { maxTokens: runMaxTokens } : {}), ...(runMaxBudget !== undefined ? { maxCostUsd: runMaxBudget } : {}) },
        ...(runCheckpoint ? { checkpointPath: runCheckpoint } : {}),
        ...(runResumeCheckpoint ? { resumeCheckpoint: runResumeCheckpoint } : {}) }
    : undefined;
  const { isPermissionMode } = await import("./approvals.ts");
  const permissionModeRaw = flagValue("--permission-mode");
  if (permissionModeRaw !== undefined && !isPermissionMode(permissionModeRaw)) {
    console.error(`${APP_NAME} run: --permission-mode must be one of ask|auto|read-only|plan (got '${boundCliText(permissionModeRaw, "--permission-mode", "run")}'). Usage: ${RUN_USAGE}`);
    process.exit(EXIT.USAGE);
  }
  const runPermissionMode = args.includes("--auto-approve") ? "auto" as const : permissionModeRaw as "ask" | "auto" | "read-only" | "plan" | undefined;
  const editReviewRaw = flagValue("--edit-review");
  if (editReviewRaw !== undefined && editReviewRaw !== "review" && editReviewRaw !== "auto") {
    console.error(`${APP_NAME} run: --edit-review must be review|auto (got '${boundCliText(editReviewRaw, "--edit-review", "run")}'). Usage: ${RUN_USAGE}`);
    process.exit(EXIT.USAGE);
  }
  const effortRaw = flagValue("--effort");
  if (effortRaw !== undefined && !["low", "standard", "high"].includes(effortRaw)) {
    console.error(`${APP_NAME} run: --effort must be low|standard|high (got '${boundCliText(effortRaw, "--effort", "run")}'). Usage: ${RUN_USAGE}`);
    process.exit(EXIT.USAGE);
  }
  const allowedToolsRaw = flagValue("--allowedTools");
  const runAllowedTools = allowedToolsRaw ? allowedToolsRaw.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean) : undefined;
  const schemaPath = flagValue("--output-schema");
  let outputSchema: unknown;
  if (schemaPath !== undefined) {
    try {
      const text = schemaPath.trim().startsWith("{") ? schemaPath : cliReadText(schemaPath, CLI_CONFIG_MAX_BYTES, "ra run --output-schema");
      outputSchema = JSON.parse(text);
    } catch (e) {
      console.error(`${APP_NAME} run: --output-schema '${boundCliText(schemaPath, "output-schema", "run", CLI_PROSE_MAX)}' is not readable JSON (${boundCliText(e instanceof Error ? e.message : e, "error", "run output-schema", CLI_PROSE_MAX)}). Next: pass a schema file path or inline JSON.`);
      process.exit(EXIT.USAGE);
    }
  }
  const configFlagValues: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--config" && args[i + 1]) configFlagValues.push(args[i + 1]!);
    else if (args[i]!.startsWith("--config=")) configFlagValues.push(args[i]!.slice("--config=".length));
  }
  let runConfigOverrides: Record<string, string> | undefined;
  if (configFlagValues.length) {
    const { parseConfigOverrides } = await import("./config-cli.ts");
    try { runConfigOverrides = parseConfigOverrides(configFlagValues); }
    catch (e) { console.error(`${APP_NAME} run: ${boundCliText(e instanceof Error ? e.message : e, "error", "run", CLI_PROSE_MAX)}`); process.exit(EXIT.USAGE); }
  }
  const runSessionId = flagValue("--session");
  const runContinue = args.includes("--continue");
  if (runSessionId && runContinue) {
    console.error(`${APP_NAME} run: --session and --continue conflict (pick one). Usage: ${RUN_USAGE}`);
    process.exit(EXIT.USAGE);
  }
  const runPlan = args.includes("--plan") || runPermissionMode === "plan";
  const runApprovePlan = args.includes("--approve-plan");
  const runQuick = args.includes("--quick");
  const runVerify = args.includes("--verify");
  // P5.4: --format ndjson streams run events (run-events.ts); --format
  // json is the legacy final-object --json; human is the default.
  const formatArg = flagValue("--format");
  if (formatArg !== undefined && !["ndjson", "json", "human"].includes(formatArg)) {
    console.error(`${APP_NAME} run: unknown --format '${boundCliText(formatArg, "--format", "run")}'. Usage: --format ndjson|json|human`);
    process.exit(EXIT.USAGE);
  }
  if (formatArg === "ndjson" && args.includes("--json")) {
    console.error(`${APP_NAME} run: --json and --format ndjson conflict (pick one output contract)`);
    process.exit(EXIT.USAGE);
  }
  const runNdjson = formatArg === "ndjson";
  const runJson = args.includes("--json") || formatArg === "json";
  const runCwd = flagValue("--cwd") ?? process.cwd();
  const runT0 = Date.now();
  const { createRunEventSink, newRunId } = await import("./run-events.ts");
  const runId = newRunId();
  const sink = runNdjson ? createRunEventSink((line) => process.stdout.write(`${line}\n`)) : null;
  // P4.6 (loop 0446Z): one-shot `ra run` posts running->done/error to
  // the Board tree like the TUI turns (prompt text never sent).
  // Terminal post is awaited (deadline-bounded poster) because every
  // caller process.exit()s right after — void would race the exit.
  let cliRunTreePosted = false;
  const postCliRunTree = async (status: "running" | "done" | "error") => {
    if (status !== "running") {
      if (cliRunTreePosted) return;
      cliRunTreePosted = true;
    }
    const port = Number(process.env.RA_DAEMON_PORT ?? 8080);
    await postTreeEvent(port, cliRunTreeEvent({
      runId, status,
      ...(runModel ? { model: runModel } : {}),
      ...(runAgent ? { agentRole: runAgent } : {}),
      ...(runSession ? { sessionId: runSession.id } : {}),
    }));
  };
  const endRun = async (exit: number, filesWritten: string[], error?: string) => {
    await postCliRunTree(exit === 0 ? "done" : "error");
    if (!sink) return;
    const totals = sink.totals();
    sink.emit({
      type: "run.end", runId, at: new Date().toISOString(),
      status: exit === 0 ? "completed" : "failed", exit, ms: Date.now() - runT0,
      tokensIn: totals.tokensIn, tokensOut: totals.tokensOut, costUsd: totals.costUsd,
      filesWritten, ...(error ? { error } : {}),
    });
  };
  // P8 W1-B2: session continuity — load, mark a rewind checkpoint,
  // inject prior conversation, persist the turn (crash-safe via
  // inProgress marker cleared on completion).
  let runSession: import("./server/session.ts").Session | null = null;
  let sessionContext: string | undefined;
  if (runSessionId || runContinue) {
    const sess = await import("./server/session.ts");
    runSession = runSessionId ? sess.findSession(runSessionId) : sess.latestSession();
    if (!runSession) {
      console.error(`${APP_NAME} run: session ${runSessionId ? `'${boundCliText(runSessionId, "session", "run")}' not found` : "none to continue (no saved sessions)"}. Next: list with ra sessions, or drop --session/--continue.`);
      process.exit(EXIT.USAGE);
    }
    sessionContext = runSession.messages.slice(-20).map((m) => `[${m.role}] ${m.content.slice(0, 1200)}`).join("\n");
    const { listCheckpoints } = await import("./server/checkpoint.ts");
    const knownFiles = [...new Set(listCheckpoints(runSession.cwd).flatMap((c) => c.files))];
    await sess.markCheckpoint(runSession, knownFiles, `before run ${runId}`);
    sess.appendMessage(runSession, "user", runTask);
    runSession.inProgress = { task: runTask, ts: Date.now() };
    sess.saveSession(runSession);
  }
  const { ApprovalBroker, brokerFromConfig } = await import("./approvals.ts");
  let runBroker: InstanceType<typeof ApprovalBroker> | undefined;
  try {
    const { loadRaConfig: loadCfg } = await import("../../anubis/src/config.ts");
    runBroker = brokerFromConfig(loadCfg(ANUBIS_HOME), {
      mode: runPermissionMode,
      onEvent: sink ? (e) => sink.emit({ ...e, runId, at: e.at }) : undefined,
      // Interactive terminal: approvals prompt on stderr (stdout stays
      // clean for --json/NDJSON). Piped/CI runs get no surface and
      // fail closed by name (W2 law).
      surface: process.stdin.isTTY ? async (req) => {
        const { renderApprovalPrompt, parseApprovalKey } = await import("./approvals.ts");
        console.error(renderApprovalPrompt(req).join("\n"));
        const readline = await import("node:readline");
        const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
        const answer = await new Promise<string>((res) => rl.question("approve? [y/s/a/n]: ", res));
        rl.close();
        return parseApprovalKey(answer) ?? "deny";
      } : undefined,
    });
  } catch { /* bare/config-less runs build their broker in the agent */ }
  // P8 W1 polish: TTY progress with elapsed time (stderr only —
  // stdout stays clean for --json/NDJSON contracts).
  const spinnerFrames = ["◐", "◓", "◑", "◒"];
  let spinnerTick = 0;
  const spinner = process.stderr.isTTY && !runNdjson
    ? setInterval(() => {
        const s = Math.floor((Date.now() - runT0) / 1000);
        process.stderr.write(`\r${spinnerFrames[spinnerTick++ % spinnerFrames.length]} ${APP_NAME} working… ${s}s`);
      }, 250)
    : null;
  const stopSpinner = () => {
    if (spinner) {
      clearInterval(spinner);
      process.stderr.write(`\r${APP_NAME} done in ${((Date.now() - runT0) / 1000).toFixed(1)}s\n`);
    }
  };
  void postCliRunTree("running");
  try {
    const { runFullDevTask } = await import("../../anubis/src/runner.ts");
    const result = await runFullDevTask(runTask, {
      root: ANUBIS_HOME,
      stages: runAgent ? [runAgent] : runQuick ? ["thoth", "ptah"] : undefined,
      cwd: runCwd,
      quiet: true,
      expandMentions: true,
      onMentions: (info: { attached: string[]; refused: string[] }) => {
        for (const f of info.attached) console.error(`${APP_NAME} run: attached image ${boundCliText(f, "image", "run", CLI_PROSE_MAX)}`);
        for (const r of info.refused) console.error(`${APP_NAME} run: image not attached: ${boundCliText(r, "image", "run", CLI_PROSE_MAX)}`);
      },
      ...(sink ? { onEvent: sink.emit, runId } : {}),
      ...(runModel ? { modelOverride: runModel } : {}),
      ...(runMaxTurns ? { maxSteps: runMaxTurns } : {}),
      ...(runMaxBudget !== undefined ? { maxBudgetUsd: runMaxBudget } : {}),
      ...(runLongHorizon ? { longHorizon: runLongHorizon } : {}),
      ...(runAllowedTools ? { allowedTools: runAllowedTools } : {}),
      ...(runBroker ? { approvals: runBroker } : runPermissionMode ? { permissionMode: runPermissionMode } : {}),
      ...(editReviewRaw ? { editReview: editReviewRaw as "review" | "auto" } : {}),
      ...(effortRaw ? { effort: effortRaw as "low" | "standard" | "high" } : {}),
      ...(runPlan ? { planGate: { autoApprove: runApprovePlan, planOnly: !runApprovePlan && !process.stdin.isTTY, surface: process.stdin.isTTY && !runApprovePlan ? async (plan: import("./plan-mode.ts").PlanArtifact) => {
        const { renderPlan, parsePlanKey } = await import("./plan-mode.ts");
        console.log(renderPlan(plan).join("\n"));
        const readline = await import("node:readline");
        const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
        const answer = await new Promise<string>((res) => rl.question("approve plan? [enter]=execute [e]=edit [n]=reject: ", res));
        const action = parsePlanKey(answer);
        if (action === "edit") {
          const editor = process.env.EDITOR ?? "vi";
          const { writeFileSync } = await import("node:fs");
          const tmp = `${runCwd}/.ra-plan-edit.md`;
          writeFileSync(tmp, plan.body, "utf-8");
          const { spawnSync } = await import("node:child_process");
          spawnSync(editor, [tmp], { stdio: "inherit" });
          const body = cliReadText(tmp, CLI_PROMPT_MAX_BYTES, "plan edit");
          rl.close();
          return { action: "approve-edited" as const, body };
        }
        rl.close();
        return action === "approve" ? { action: "approve" as const } : { action: "reject" as const };
      } : undefined } } : {}),
      ...(args.includes("--bare") ? { bare: true } : {}),
      ...(sessionContext ? { sessionContext } : {}),
      ...(runConfigOverrides ? { configOverrides: runConfigOverrides } : {}),
    });
    stopSpinner();
    if (runSession) {
      const sess = await import("./server/session.ts");
      delete runSession.inProgress;
      // ROADMAP 801: stamp the actual per-stage models (fallbacks
      // included), not just an explicit --model; empty outputs fall
      // back to --model, else unattributed — never guessed.
      const runAttribution = sess.attributionFromModels((result.outputs ?? []).map((o) => o.model)) ?? runModel;
      sess.appendMessage(runSession, "assistant", result.summary.slice(0, 4000), { ...(runAttribution ? { model: runAttribution } : {}), ...(result.toolCalls?.length ? { toolCalls: result.toolCalls } : {}) });
      sess.saveSession(runSession);
    }
    // P8 W1-B3: plan outcomes — plan-only prints the artifact and
    // exits 0; rejected/awaiting exits 5 (denial) with the named stop.
    if (result.plan) {
      const { renderPlan } = await import("./plan-mode.ts");
      const planLines = renderPlan(result.plan).join("\n");
      if (result.planStatus === "plan-only") {
        (runJson || runNdjson ? console.error : console.log)(planLines);
        if (runJson) console.log(JSON.stringify({ plan: result.plan, planStatus: result.planStatus }, null, 2));
        await endRun(0, result.filesWritten);
        process.exit(0);
      }
      if (result.planStatus === "rejected" || result.planStatus === "awaiting") {
        console.error(planLines);
        console.error(`${APP_NAME} run: ${boundCliText(result.planBlocked, "plan", "run", CLI_PROSE_MAX)}`);
        await endRun(EXIT.BUDGET, result.filesWritten, result.planBlocked);
        process.exit(EXIT.BUDGET);
      }
    }
    // P8 W1-B4: structured output — validate before claiming success.
    if (outputSchema !== undefined) {
      const { checkOutputSchema, formatSchemaViolations } = await import("./output-schema.ts");
      const check = checkOutputSchema(result.summary, outputSchema);
      if (!check.ok) {
        const detail = check.error ?? `output does not conform to --output-schema:\n${formatSchemaViolations(check.violations)}`;
        console.error(`${APP_NAME} run: ${boundCliText(detail, "detail", "run", CLI_PROSE_MAX)}\nNext: adjust the task to emit conforming JSON, or relax the schema.`);
        await endRun(EXIT.RUNTIME, result.filesWritten, detail.slice(0, 300));
        process.exit(EXIT.RUNTIME);
      }
      if (!runNdjson) console.log(JSON.stringify(check.value, null, 2));
      await endRun(0, result.filesWritten);
      process.exit(0);
    }
    if (!result.summary) {
      await endRun(1, result.filesWritten, "run produced no summary");
      process.exit(1);
    }
    const { loadLastRun, saveLastRun, formatResultLine, formatLaneLine, formatIntentLine, formatPreferLine } = await import("../../anubis/src/last-run.ts");
    let last = loadLastRun();
    let exitCode = 0;
    if (runVerify) {
      const { verifyLastRun } = await import("../../anubis/src/verify.ts");
      const verification = await verifyLastRun(last);
      (runJson || runNdjson ? console.error : console.log)(formatVerifyLinesCli(verification.lines));
      exitCode = verification.ok ? 0 : 1;
      if (last) {
        last = saveLastRun({ ...last, verification, ...(!verification.ok ? { status: "failed" as const, error: "Artifact verification failed" } : {}) });
      }
    }
    if (runNdjson) await endRun(exitCode, result.filesWritten, exitCode !== 0 ? "Artifact verification failed" : undefined);
    else if (runJson) console.log(JSON.stringify(last, null, 2));
    else if (last) {
      console.log(formatResultLine(last));
      console.log(formatLaneLine(last));
      console.log(formatIntentLine(last));
      console.log(formatPreferLine(last));
    }
    await postCliRunTree(exitCode === 0 ? "done" : "error");
    process.exit(exitCode);
  } catch (e) {
    stopSpinner();
    const code = classifyError(e);
    let failedFiles: string[] = [];
    try {
      const { loadLastRun } = await import("../../anubis/src/last-run.ts");
      const failed = loadLastRun();
      if (failed?.status === "failed" && failed.task === runTask) failedFiles = failed.filesWritten;
    } catch { /* last-run is best-effort on the failure path */ }
    // P8 W1-B1: a headless approval denial is the root cause even
    // when the loop's final error is downstream of it — name it and
    // exit 5 (denial), never bury it in a generic runtime failure.
    const denial = runBroker?.lastDenial;
    await endRun(denial ? EXIT.BUDGET : code, failedFiles, String(e instanceof Error ? e.message : e).slice(0, 300));
    console.error(boundCliText(e instanceof Error ? e.message : e, "error", "run", CLI_PROSE_MAX));
    if (denial) {
      console.error(`${APP_NAME} run: approval denied — ${boundCliText(denial, "denial", "run", CLI_PROSE_MAX)}`);
      process.exit(EXIT.BUDGET);
    }
    const hint = hintForError(e);
    if (hint) console.error(hint);
    process.exit(code);
  }
}

// Fallthrough: `ra task "..."`, `ra --task "..."`, bare TUI, or an
// unknown command. Flag discipline applies here too (W2 sweep): an
// unknown flag or a missing flag value is usage (2), never a TUI
// launch that silently ignores the typo.
let task: string | undefined;
if (args[0] === "task") {
  const taskPositional = validateFlags({
    value: ["--cwd", "--project"],
    bool: ["--quick", "--verify", "--json"],
    maxPositional: 1,
    usage: 'ra task "task" [--quick] [--verify] [--json] [--cwd DIR]',
  });
  task = taskPositional[0];
  if (!task) usageFail('ra task: missing task. Usage: ra task "task" [--quick] [--verify] [--json] [--cwd DIR]');
} else if (args.length > 0 && args[0]!.startsWith("-")) {
  const valueFlags = new Set(["--task", "--cwd", "--project", "--remote", "--session", "--model", "--effort", "--permission-mode", "--edit-review", "--fork"]);
  const boolFlags = new Set(["--quick", "--verify", "--json", "--roles", "--continue", "-c", "--auto-approve"]);
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith("-")) usageFail(`ra: unexpected argument '${a}'. Usage: ra --task "task" [--quick] [--verify] [--json] | ra --remote <URL> | ra help`);
    const eq = a.indexOf("=");
    const name = eq >= 0 ? a.slice(0, eq) : a;
    if (boolFlags.has(name)) {
      if (eq >= 0) usageFail(`ra: ${name} takes no value. Usage: ra --task "task" [--quick] [--verify] [--json]`);
      continue;
    }
    if (valueFlags.has(name)) {
      if (eq >= 0) {
        if (!a.slice(eq + 1)) usageFail(`ra: ${name} needs a value (fix: ${name} <value>)`);
        continue;
      }
      const v = args[i + 1];
      if (v === undefined || v.startsWith("--")) usageFail(`ra: ${name} needs a value (fix: ${name} <value>)`);
      i++;
      continue;
    }
    usageFail(`ra: unknown flag '${name}'. Usage: ra --task "task" [--quick] [--verify] [--json] | ra --remote <URL> | ra help`);
  }
  task = flagValue("--task");
  const remote = flagValue("--remote");
  if (remote !== undefined) {
    try {
      const u = new URL(remote);
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("protocol");
    } catch {
      usageFail(`ra: --remote needs an http(s) daemon URL (got '${remote}'; fix: ra --remote http://127.0.0.1:8080)`);
    }
  }
}
const quick = args.includes("--quick");
const verify = args.includes("--verify");
const asJson = args.includes("--json");
if (task) {
  // P4.6 (loop 0516Z): task/--task posts running->done/error, task never sent.
  const postTaskTree = cliTreePoster("task", {
    runId: `task-${Date.now().toString(36)}`,
    ...(flagValue("--model") ? { model: flagValue("--model") } : {}),
  });
  void postTaskTree("running");
  try {
    const stages = quick ? ["thoth", "ptah"] : undefined;
    const { runFullDevTask } = await import("../../anubis/src/runner.ts");
    const result = await runFullDevTask(task, {
      root: ANUBIS_HOME,
      stages,
      cwd: flagValue("--cwd") ?? process.cwd(),
      quiet: asJson,
      expandMentions: true,
      onMentions: (info: { attached: string[]; refused: string[] }) => {
        for (const f of info.attached) console.error(`${APP_NAME} task: attached image ${boundCliText(f, "image", "task", CLI_PROSE_MAX)}`);
        for (const r of info.refused) console.error(`${APP_NAME} task: image not attached: ${boundCliText(r, "image", "task", CLI_PROSE_MAX)}`);
      },
      ...(flagValue("--model") ? { modelOverride: flagValue("--model") } : {}),
      ...(flagValue("--effort") ? { effort: flagValue("--effort") as "low" | "standard" | "high" } : {}),
      ...(args.includes("--auto-approve") ? { permissionMode: "auto" as const } : flagValue("--permission-mode") ? { permissionMode: flagValue("--permission-mode") as "ask" | "auto" | "read-only" | "plan" } : {}),
    });
    if (!result.summary) { await postTaskTree("error"); process.exit(1); }
    if (asJson) {
      const { loadLastRun } = await import("../../anubis/src/last-run.ts");
      console.log(JSON.stringify(loadLastRun(), null, 2));
    }
    if (verify) {
      const { loadLastRun } = await import("../../anubis/src/last-run.ts");
      const { verifyLastRun } = await import("../../anubis/src/verify.ts");
      const { ok, lines } = await verifyLastRun(loadLastRun());
      (asJson ? console.error : console.log)(formatVerifyLinesCli(lines));
      await postTaskTree(ok ? "done" : "error");
      process.exit(ok ? 0 : 1);
    }
    await postTaskTree("done");
    process.exit(0);
  } catch (e) {
    console.error(boundCliText(e instanceof Error ? e.message : e, "error", "task", CLI_PROSE_MAX));
    await postTaskTree("error");
    process.exit(classifyError(e));
  }
}

const cwd = flagValue("--project") ?? flagValue("--cwd") ?? process.cwd();
const remoteUrl = flagValue("--remote") ?? process.env.RA_REMOTE ?? null;
if (args.length > 0) {
  const first = args[0]!;
  if (!first.startsWith("-")) {
    const { unknownCommandMessage } = await import("./cli-help.ts");
    console.error(unknownCommandMessage(first));
    process.exit(EXIT.USAGE);
  }
}
// Non-interactive stdin stays a hard error (scenario 17) unless the caller
// explicitly opts in — the test gate drives the TUI through pipes.
// Wrong invocation mode is a usage error (exit 2).
if (!process.stdin.isTTY && process.env.RA_FORCE_TUI !== "1") {
  console.error(APP_NAME + ": interactive mode needs a terminal. Use ra run \"task\" or ra help.");
  process.exit(EXIT.USAGE);
}
// P8 W1-B2/B5: launch flags — session selection + model/effort/mode.
let launchSessionId = flagValue("--session");
const launchContinue = args.includes("--continue") || args.includes("-c");
const launchFork = flagValue("--fork");
if (launchSessionId && launchContinue) usageFail("ra: --session and --continue conflict (pick one). Usage: ra [--session ID | --continue | --fork ID] [--model M] [--effort low|standard|high]");
if (launchSessionId || launchContinue || launchFork) {
  const sess = await import("./server/session.ts");
  if (launchFork) {
    const src = sess.findSession(launchFork);
    if (!src) { console.error(`ra: --fork session '${boundCliText(launchFork, "session", "launch")}' not found. Next: list sessions with ra session list.`); process.exit(EXIT.RUNTIME); }
    launchSessionId = sess.forkSession(src).id;
  } else if (launchContinue) {
    const latest = sess.latestSession();
    if (!latest) { console.error("ra: --continue found no saved session. Next: start fresh with ra, or list with ra session list."); process.exit(EXIT.RUNTIME); }
    launchSessionId = latest.id;
  } else if (!sess.findSession(launchSessionId!)) {
    console.error(`ra: --session '${boundCliText(launchSessionId, "session", "launch")}' not found. Next: list sessions with ra session list.`);
    process.exit(EXIT.RUNTIME);
  }
}
const launchModel = flagValue("--model");
const launchEffortRaw = flagValue("--effort");
if (launchEffortRaw !== undefined && !["low", "standard", "high"].includes(launchEffortRaw)) usageFail(`ra: --effort must be low|standard|high (got '${boundCliText(launchEffortRaw, "--effort", "launch")}')`);
const launchModeRaw = args.includes("--auto-approve") ? "auto" : flagValue("--permission-mode");
if (launchModeRaw !== undefined && !["ask", "auto", "read-only", "plan"].includes(launchModeRaw)) usageFail(`ra: --permission-mode must be ask|auto|read-only|plan (got '${launchModeRaw}')`);
const launchEditReviewRaw = flagValue("--edit-review");
if (launchEditReviewRaw !== undefined && launchEditReviewRaw !== "review" && launchEditReviewRaw !== "auto") usageFail(`ra: --edit-review must be review|auto (got '${launchEditReviewRaw}')`);
const { startTui } = await import("./tui/app.ts");
await startTui({
  cwd,
  remoteUrl,
  ...(launchSessionId ? { sessionId: launchSessionId } : {}),
  ...(launchModel ? { model: launchModel } : {}),
  ...(launchEffortRaw ? { effort: launchEffortRaw as "low" | "standard" | "high" } : {}),
  ...(launchModeRaw ? { permissionMode: launchModeRaw as "ask" | "auto" | "read-only" | "plan" } : {}),
  ...(launchEditReviewRaw ? { editReview: launchEditReviewRaw as "review" | "auto" } : {}),
});
