// src/tree-event.ts — shared Board tree-event poster (W1-m residual:
// tree-event offline honesty).
//
// Eight call sites (bench x2, pilot, legion, pack proof, workflow in
// cli.ts; hook annotations in hooks/runtime.ts; compaction nodes in
// agent.ts) each hand-rolled the same best-effort POST to the local
// daemon's /api/tree/event with NO timeout. The cli.ts emitters are
// awaited inline, so a wedged daemon (accepts the connection, never
// answers) stalled the bench/legion/workflow run itself — the exact
// opposite of "observability only". This module is the one poster:
// a named deadline racing the fetch (even if the fetch impl ignores
// the abort signal), response body cancelled unread, hostile inputs
// dropped silently, and a hard never-throws / never-rejects contract.
// No daemon listening is not an error; the run record still carries
// the event. Zero imports: cli.ts loads this statically inside its
// startup-speed budget.

/** Injectable fetch seam — tests use fake fetch only (mocked lane). */
export type TreeEventFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Poster deadline PROVISIONAL: loopback observability must never
 * pace a run; 1.5s matches the legion daemon probe. Injected values
 * clamp to the ceiling so the guard cannot be disabled.
 */
export const TREE_EVENT_TIMEOUT_MS = 1_500;
export const TREE_EVENT_TIMEOUT_CEILING_MS = 60_000;
/**
 * Serialized-event cap: matches the daemon's /api/tree/event route
 * body cap (65_536 in server/daemon.ts) — larger events are dropped
 * locally instead of earning a guaranteed-reject round trip.
 */
export const TREE_EVENT_MAX_BYTES = 65_536;

export interface TreeEventPosterOptions {
  timeoutMs?: number;
  fetchImpl?: TreeEventFetch;
}

function resolveTimeoutMs(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return TREE_EVENT_TIMEOUT_MS;
  return Math.min(Math.floor(value), TREE_EVENT_TIMEOUT_CEILING_MS);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * POST one tree event to the daemon on `port`. Resolves true only
 * when the daemon answered 2xx; every other outcome (no daemon,
 * wedged daemon, hostile port/event, oversize, unserializable)
 * resolves false. Never throws, never rejects, never echoes input.
 */
export async function postTreeEvent(
  port: number,
  event: unknown,
  opts: TreeEventPosterOptions = {},
): Promise<boolean> {
  try {
    if (!Number.isInteger(port) || port < 1 || port > 65_535) return false;
    if (!isPlainObject(event)) return false;
    let body: string;
    try {
      body = JSON.stringify(event);
    } catch {
      return false; // circular / BigInt: observability drops, run continues
    }
    if (Buffer.byteLength(body, "utf8") > TREE_EVENT_MAX_BYTES) return false;

    const timeoutMs = resolveTimeoutMs(opts.timeoutMs);
    const fetchImpl = opts.fetchImpl ?? ((u: string, init: RequestInit) => fetch(u, init));
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        ctrl.abort();
        resolve(null);
      }, timeoutMs);
    });
    try {
      const res = await Promise.race([
        fetchImpl(`http://127.0.0.1:${port}/api/tree/event`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
          signal: ctrl.signal,
        }),
        deadline,
      ]);
      if (res === null) return false;
      // Body is never read: cancel so a streaming daemon cannot hold
      // the socket (or buffer) open past the post.
      try { await res.body?.cancel(); } catch { /* already closed */ }
      return res.ok;
    } catch {
      return false; // no daemon / refused / aborted: not an error
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

/**
 * Emitter shape the cli.ts call sites already use:
 * `(event) => Promise<void>`, awaited inline — now deadline-bounded.
 */
export function treeEventEmitter(
  port: number,
  opts: TreeEventPosterOptions = {},
): (event: Record<string, unknown>) => Promise<void> {
  return async (event) => {
    await postTreeEvent(port, event, opts);
  };
}

/**
 * P4.6 residual: TUI turn node for the Board tree. Pure builder —
 * the TUI posts running, then done/error with the SAME id under the
 * seeded session root, so the interactive turn is visible beside
 * bench/legion/hook/compaction nodes. Prompt text is never included
 * (secret hygiene; the Board payload is broadcast to every viewer):
 * role/status/model/agent label only. Hostile inputs are bounded to
 * the daemon store's caps (id/parent/model 200, task 500).
 */
export interface TuiTurnTreeEventInput {
  sessionId?: string;
  model?: string;
  seq: number;
  status: "running" | "done" | "error";
  agentRole?: string;
  /**
   * Slash-command / !cmd paths (loop 0216Z residual). Privacy
   * PROVISIONAL: a slash NAME may ride the label only in strict
   * lowercase command shape (caller additionally allowlists against
   * the known palette, so unknown/custom names stay generic);
   * arguments NEVER ride. A shell command is never named at all —
   * its first token can be an env assignment or a private path —
   * and carries no model (kind "tool", zero tokens).
   */
  commandKind?: "slash" | "shell";
  commandName?: string;
}

export function tuiTurnTreeEvent(input: TuiTurnTreeEventInput): Record<string, unknown> {
  const cap = (v: unknown, max: number): string | undefined =>
    typeof v === "string" && v.length > 0 ? v.slice(0, max) : undefined;
  const sessionId = cap(input?.sessionId, 200);
  const seq = Number.isInteger(input?.seq) && input.seq >= 0 ? input.seq : 0;
  const status = input?.status === "done" || input?.status === "error" ? input.status : "running";
  const agentRole = cap(input?.agentRole, 64);
  const commandKind = input?.commandKind === "slash" || input?.commandKind === "shell" ? input.commandKind : undefined;
  const commandName =
    commandKind === "slash" && typeof input?.commandName === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(input.commandName)
      ? input.commandName
      : undefined;
  const task = commandKind === "shell"
    ? "TUI shell command"
    : commandKind === "slash"
      ? commandName ? `TUI slash command · /${commandName}` : "TUI slash command"
      : agentRole ? `TUI turn · agent ${agentRole}` : "TUI turn";
  return {
    id: `tui-${sessionId ?? "session"}-${seq}`.slice(0, 200),
    ...(sessionId ? { sessionId, parentId: sessionId } : {}),
    role: "tui",
    task: task.slice(0, 500),
    status,
    kind: commandKind === "shell" ? "tool" : "llm",
    ...(commandKind !== "shell" && cap(input?.model, 200) ? { model: cap(input.model, 200) } : {}),
  };
}

/**
 * Slash name for a tree label (loop 0246Z, shared by fullscreen +
 * legacy TUI): known-palette names only, strict shape, arguments
 * never returned. Hostile input/palette entries are dropped, never
 * thrown on or echoed; only a bounded head of the input is read.
 */
export function knownSlashCommandName(input: unknown, palette: unknown): string | undefined {
  if (typeof input !== "string" || !Array.isArray(palette)) return undefined;
  const name = input.slice(0, 64).trimStart().slice(1).split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(name)) return undefined;
  for (const entry of palette.slice(0, 512)) {
    if (typeof entry !== "string") continue;
    if (entry.slice(0, 64).slice(1).split(/\s+/)[0]?.toLowerCase() === name) return name;
  }
  return undefined;
}

/**
 * Front-door work commands (loop 0316Z): instant UI/pref shortcuts
 * (/palette, /mode, /exit, /thinking…) stay unposted PROVISIONAL —
 * noise nodes, no work to observe. The history-mutating front-door
 * commands are real work, so they post like dispatch slash commands:
 * name only, arguments never returned. Hostile input dropped, never
 * thrown on; only a bounded head is read. Legacy TUI has no such
 * commands (pref-only front door), so no legacy wiring is owed.
 */
const FRONT_DOOR_WORK_COMMANDS = new Set(["compact", "fork", "rewind", "redo"]);
export function frontDoorWorkCommandName(input: unknown): string | undefined {
  if (typeof input !== "string") return undefined;
  const name = input.slice(0, 64).trimStart().slice(1).split(/\s+/)[0]?.toLowerCase() ?? "";
  return FRONT_DOOR_WORK_COMMANDS.has(name) ? name : undefined;
}

/**
 * Early-return work commands (loop 0346Z): the /skills, /promptup
 * and /web surfaces return before the dispatch slash path, so they
 * never posted. Only genuinely work-like forms post PROVISIONAL:
 * /web <query> (network search, can hang/fail) and /skills import
 * <url> [project|user] (network fetch + install on confirm).
 * Bare /web (tab switch), /promptup (local instant draft
 * transform), and /skills list/show/new/paste/edit/remove/inject
 * (UI forms / editor fill) stay unposted — noise, same rule as
 * instant UI/pref shortcuts. Name only, query/URL never returned;
 * hostile input dropped, never thrown on; bounded head only.
 * Terminal status is completion, not success PROVISIONAL: both
 * surfaces report failure in-UI and resolve rather than throw.
 * Loop 0416Z: the modal link form posts through the same
 * importSkill wrapper as the slash form (one posting site, name
 * "skills"); paste import stays unposted (local, no network).
 */
export function earlyReturnWorkCommandName(input: unknown): string | undefined {
  if (typeof input !== "string") return undefined;
  const parts = input.slice(0, 256).trimStart().slice(1).split(/\s+/).filter(Boolean);
  const name = parts[0]?.toLowerCase() ?? "";
  if (name === "web" && parts.length > 1) return "web";
  if (
    name === "skills" &&
    parts[1]?.toLowerCase() === "import" &&
    parts[2] &&
    (!parts[3] || parts[3] === "project" || parts[3] === "user")
  ) return "skills";
  return undefined;
}

/**
 * P4.6 residual (loop 0446Z): one-shot CLI `ra run` node for the
 * Board tree. Bench/legion/workflow/pilot/proof and both TUI paths
 * post, but the headless run — the surface scripts and CI use —
 * was invisible on the Board. Same privacy law as TUI turns: the
 * task/prompt text NEVER rides (Board payload is broadcast); role/
 * status/model/agent label only. Hostile inputs bounded to the
 * daemon store's caps (id/parent/model 200, task 500); a junk
 * runId falls back to a fixed id rather than echoing.
 */
export interface CliRunTreeEventInput {
  runId?: string;
  sessionId?: string;
  model?: string;
  agentRole?: string;
  /** Loop 0516Z: one-shot surface; allowlisted, junk never echoed. */
  command?: string;
  status: "running" | "done" | "error";
}

export function cliRunTreeEvent(input: CliRunTreeEventInput): Record<string, unknown> {
  const cap = (v: unknown, max: number): string | undefined =>
    typeof v === "string" && v.length > 0 ? v.slice(0, max) : undefined;
  const runId = typeof input?.runId === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(input.runId)
    ? input.runId
    : "run";
  const command = input?.command === "again" || input?.command === "task" || input?.command === "demo" || input?.command === "moa" || input?.command === "swarm" || input?.command === "sandbox" || input?.command === "eval" || input?.command === "warm" || input?.command === "probe" || input?.command === "undo" || input?.command === "hybrid" || input?.command === "external" || input?.command === "skills-import" || input?.command === "update" || input?.command === "setup" || input?.command === "init" || input?.command === "hooks-test" || input?.command === "pack-init" || input?.command === "bench-init" || input?.command === "bench-smoke" || input?.command === "mcp-add" || input?.command === "mcp-remove" || input?.command === "benchmark-run" || input?.command === "session-fork" || input?.command === "session-rewind" || input?.command === "session-redo" || input?.command === "session-import" || input?.command === "session-delete" || input?.command === "harness-apply-proposal" || input?.command === "harness-revert-proposal" || input?.command === "harness-gate" || input?.command === "harness-iterate" || input?.command === "mcp-skills-approve" || input?.command === "mcp-skills-revoke" || input?.command === "mcp-auth" || input?.command === "mcp-tasks-start" || input?.command === "mcp-tasks-cancel" || input?.command === "mcp-tasks-collect" || input?.command === "mcp-tasks-forget" || input?.command === "skills-new" || input?.command === "skills-export" || input?.command === "skills-remove" || input?.command === "workflow-new" || input?.command === "harness-defaults-snapshot" || input?.command === "agents-new" || input?.command === "config-edit" || input?.command === "doctor-fix" || input?.command === "security-scan-history" || input?.command === "bench-manifest-dry-run" || input?.command === "bench-protocol-dry-run" || input?.command === "trust" || input?.command === "trust-remove" || input?.command === "auth-login" || input?.command === "github-install" || input?.command === "export" || input?.command === "plugins-import" || input?.command === "plugins-remove" || input?.command === "lang" || input?.command === "catalog" || input?.command === "sessions-kill" || input?.command === "sessions-switch" || input?.command === "ping" || input?.command === "models" || input?.command === "which" || input?.command === "experience-export" ? input.command : "run";
  const sessionId = cap(input?.sessionId, 200);
  const status = input?.status === "done" || input?.status === "error" ? input.status : "running";
  const agentRole = cap(input?.agentRole, 64);
  return {
    id: `cli-${command}-${runId}`.slice(0, 200),
    ...(sessionId ? { sessionId, parentId: sessionId } : {}),
    role: "cli",
    task: (agentRole ? `CLI ${command} · agent ${agentRole}` : `CLI ${command}`).slice(0, 500),
    status,
    kind: "llm",
    ...(cap(input?.model, 200) ? { model: cap(input.model, 200) } : {}),
  };
}

/**
 * Loop 0516Z: running->terminal poster for the `ra again` / `ra task`
 * one-shots (P4.6 residual after `ra run`); loop 0546Z adds `ra demo`;
 * loop 0616Z adds `ra moa` (mixture-of-agents one-shot);
 * loop 0646Z adds `ra swarm` run/apply (worktree teams one-shot);
 * loop 0716Z adds `ra sandbox exec` (sandboxed command one-shot);
 * loop 0746Z adds `ra eval` (eval-suite one-shot);
 * loop 0816Z adds `ra warm` (model warm-load one-shot);
 * loop 0846Z adds `ra provider probe` (provider enumeration one-shot);
 * loop 0916Z adds `ra undo` (checkpoint restore one-shot);
 * loop 0946Z adds `ra bench hybrid run` (hybrid bench one-shot);
 * loop 1016Z adds `ra bench external` (external-suite bench one-shot);
 * loop 1046Z adds `ra skills import` (skill fetch/install one-shot);
 * loop 1116Z adds `ra update --apply` (git fast-forward one-shot);
 * loop 1146Z adds `ra setup` (scan/config one-shot, --check unposted)
 * and `ra init` (first-run scaffold one-shot);
 * daily 1209Z adds `ra hooks test` (hook dry-fire one-shot,
 * executes configured hook commands; list/validate unposted);
 * loop 1246Z adds `ra pack init` (pack scaffold one-shot,
 * list/show/validate/proof read-only unposted);
 * loop 1316Z adds `ra bench init` / `ra bench smoke` (legacy
 * benchmark scaffold + smoke-scenario one-shots, --cwd path
 * never sent, usage errors unposted);
 * loop 1346Z adds `ra mcp add` / `ra mcp remove` (config-mutating
 * one-shots, server name/command/url/args never sent, usage +
 * config-load errors unposted, list/status/debug/skills/tasks/
 * auth unposted PROVISIONAL);
 * loop 1446Z adds legacy `ra benchmark run <name|all>` (scenario
 * one-shot, scenario name + --cwd path never sent, `ra bench run`
 * without --suite usage failure unposted, non-zero code = error
 * terminal PROVISIONAL);
 * loop 1516Z adds `ra session fork|rewind|redo|import|delete`
 * (history-mutating one-shots, session ids + import file path +
 * cwd never sent, usage errors unposted, unknown id / runtime
 * failure = error terminal PROVISIONAL; list/show/export
 * read-only unposted);
 * loop 1546Z adds `ra harness apply-proposal|revert-proposal`
 * (matrix-mutating one-shots, proposal id + --cwd path never
 * sent, usage errors unposted, IterateError / throw = error
 * terminal PROVISIONAL);
 * loop 1616Z adds `ra harness gate|iterate` (gate-state /
 * proposal-writing one-shots, profile id + --from run id +
 * --cwd path never sent, usage/validation errors unposted —
 * poster created after flag/profile validation, gate verdict
 * non-zero = error terminal PROVISIONAL mirroring exit code,
 * IterateError / throw = error terminal; deltas read-only
 * unposted residual);
 * loop 1646Z adds `ra mcp skills approve|revoke` (approval-pin
 * mutating one-shots, server/skill names + digest never sent,
 * usage/unknown-server errors unposted — poster created after
 * action validation, revoke no-pin = error terminal PROVISIONAL
 * mirroring exit 1, throw = error terminal; list/show/files
 * read-only unposted, auth/tasks residual);
 * loop 1716Z adds `ra mcp auth` + `ra mcp tasks
 * start|cancel|collect|forget` (config/task mutating one-shots,
 * server/ticket/operation/label/args/env-var names never sent,
 * usage/unknown-server/stdio-noop + tasks status/list read-only
 * unposted, forget-unknown / collect-not-ready = error terminal
 * PROVISIONAL mirroring exit 1, throw = error terminal);
 * loop 1746Z adds `ra skills new|export|remove` (scaffold /
 * portable-export / removal mutating one-shots, skill name +
 * dest/path never sent, usage errors unposted — poster created
 * after argument validation, declined/non-TTY removal = error
 * terminal PROVISIONAL mirroring exit 2, throw = error
 * terminal; list/show/run read/print unposted PROVISIONAL);
 * loop 1816Z adds `ra workflow new` + `ra harness
 * defaults-snapshot` (scaffold / snapshot-file mutating
 * one-shots, workflow name + file path + --cwd/--rationale
 * never sent, usage errors unposted — poster created after
 * name validation, throw = error terminal re-raised;
 * workflow list/show/validate/runs + run (already emitTree)
 * and harness smoke/audit/defaults-diff read/check paths
 * unposted PROVISIONAL);
 * loop 1846Z adds `ra agents new` + `ra config edit` (scaffold /
 * config-mutating one-shots, agent name/path and config
 * key/value/file never sent, usage errors unposted — posters
 * created after name / edit-shape validation, deeper config
 * usage = error terminal PROVISIONAL mirroring exit code,
 * throw = error terminal re-raised; agents list + config
 * show/path/validate/schema read-only unposted PROVISIONAL);
 * loop 1916Z adds `ra doctor --fix` + `ra security
 * scan-history` (config-repair / full-history scan one-shots,
 * category + cwd never sent, usage errors unposted — posters
 * created after flag/category/subcommand validation, terminal
 * mirrors exit code PROVISIONAL, throw = error terminal
 * re-raised; plain doctor/completions/selfcheck read-only
 * unposted PROVISIONAL);
 * loop 2016Z adds `ra bench manifest dry-run` + `ra bench
 * protocol dry-run` (headless-contract / mock-protocol dry-run
 * one-shots, task/session/out paths + model/arms/task content
 * never sent, usage errors unposted — posters created after
 * --live/subcommand/required-flag/arm validation, dry-run-gated
 * so live/plan forms never post, terminal mirrors exit code
 * PROVISIONAL, throw = error terminal; manifest
 * show/validate/atif + protocol plan read-only unposted
 * PROVISIONAL);
 * loop 2046Z adds `ra trust` / `ra trust --remove` + `ra auth
 * login` (trust-store / provider-config mutating one-shots,
 * dir/provider/env-var/base-url never sent, usage errors
 * unposted — posters created after flag/subcommand/provider
 * validation, throw = error terminal re-raised; trust --list
 * + auth list read-only unposted PROVISIONAL);
 * loop 2116Z adds `ra github install` + `ra export --out`
 * (workflow-file / session-file writing one-shots, cwd/target/
 * out paths + session content never sent, usage errors unposted
 * — posters created after flag validation, exists-no-force /
 * no-messages = error terminal PROVISIONAL mirroring exit code,
 * throw = error terminal re-raised; plain `ra export` stdout
 * read-only + legion run/pilot already emitTree unposted here);
 * loop 2146Z adds `ra plugins import|remove` + `ra lang <code>`
 * (import-manifest / locale-lock mutating one-shots, plugin name
 * + language code never sent, usage errors unposted — posters
 * created after action/name/code validation, not-imported /
 * no-match / refused = error terminal PROVISIONAL mirroring exit
 * code, throw = error terminal; plugins list/list-imported/
 * verify + bare `ra lang` read-only unposted PROVISIONAL);
 * loop 2216Z adds `ra catalog` + `ra sessions --kill|--switch`
 * (network-fetch / session-mutating one-shots, session id + cwd
 * never sent, usage errors unposted — posters created after flag
 * validation, not-found = error terminal PROVISIONAL mirroring
 * exit code, catalog throw = error terminal then EXIT.PROVIDER
 * preserved; sessions list + bench external-bar bare/candidate
 * judging read-only unposted PROVISIONAL);
 * loop 2246Z adds `ra ping` + `ra models` + `ra which`
 * (network-probe one-shots, provider/model/host never sent,
 * usage errors unposted — posters created after flag
 * validation, throw = error terminal re-raised, exit 0 =
 * done; `ra verify` + all `ra intelligence` subcommands
 * read-only unposted PROVISIONAL — intelligence mode-set is
 * advisory only, observe is a snapshot read; `ra experience
 * export --out` file-writing judged mutating, poster owed
 * next slice, list/show/search read-only);
 * loop 2316Z adds `ra experience export --training --out`
 * (file-writing one-shot, out path + record content never
 * sent, poster only on strict valid shape so usage errors
 * unposted, terminal mirrors exit code PROVISIONAL;
 * list/show/search + stdout export read-only unposted).
 * Terminal post fires once
 * and is awaited by callers because every path process.exit()s right
 * after; the deadline-bounded poster keeps no-daemon silent. Task
 * text never rides — command name only.
 */
export function cliTreePoster(
  command: string,
  opts: { runId?: string; model?: string; port?: number; fetchImpl?: TreeEventFetch } = {},
): (status: "running" | "done" | "error") => Promise<void> {
  let terminalPosted = false;
  return async (status) => {
    if (status !== "running") {
      if (terminalPosted) return;
      terminalPosted = true;
    }
    await postTreeEvent(opts.port ?? Number(process.env.RA_DAEMON_PORT ?? 8080), cliRunTreeEvent({
      command, status,
      ...(opts.runId ? { runId: opts.runId } : {}),
      ...(opts.model ? { model: opts.model } : {}),
    }), opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {});
  };
}
