import { readJsonFileBounded } from "../server/bounded-json.ts";
import { join, resolve } from "node:path";
import type { RaConfig } from "../../../anubis/src/config.ts";
import { loadEnv } from "../../../anubis/src/env.ts";
import { resolveRoleModel } from "../../../anubis/src/router.ts";
import { ANUBIS_HOME } from "../paths.ts";
import { runTaskAgent, loadAgentMeta, getActiveSubagentTracker } from "../agent.ts";
import { visibleCatalog } from "../agents/catalog.ts";
import { startSwarm, applySwarm, loadSwarm, listSwarms, formatSwarm } from "../swarm.ts";
import { UsageError } from "../exit-codes.ts";
import { BRAND } from "../brand.ts";
import { withAgentRun, currentScope } from "../execution.ts";
import { attachToolCalls, collectToolCallEvent, sanitizeToolCalls, type CollectedToolCall } from "../run-events.ts";

/** PROVISIONAL cap for the user-supplied swarm TASKS.json (W1-m). */
export const SWARM_TASKS_MAX_BYTES = 4 * 1024 * 1024;

/* W1-m entry bounds (PROVISIONAL, 2026-12-23): dispatch entries
 * raw-threw TypeError on junk shapes (null/non-array args iterated
 * char-wise or crashed, non-string elements crashed on startsWith,
 * commandWords crashed on non-strings), accepted unbounded argv
 * counts and command text (500k words), accepted concurrency far
 * past startSwarm's 1-16 (incl. Infinity from huge digit strings)
 * until after the tasks file was read, and let junk cwd/config
 * reach resolve()/config.agent_limits on the run path. Caps mirror
 * prior W1-m: argv 64 (real swarm argv is action+target+flags),
 * command text 64 Ki chars, cwd path 4,096 (SWARM_PATH_MAX_CHARS),
 * concurrency 1-16 (startSwarm). Huge single args keep the bounded
 * echo refusals below; help stays junk-tolerant; junk config
 * degrades in agentCatalog via resolveRoleModel, refused by name
 * only where swarm run dereferences it. */
export const SWARM_ARGS_MAX = 64;
export const COMMAND_WORDS_MAX_CHARS = 65_536;
const TEAMS_CWD_MAX_CHARS = 4_096;

export function agentCatalog(config: RaConfig, cwd = process.cwd()) {
  return visibleCatalog(cwd).map((entry) => {
    const meta = loadAgentMeta(entry.role, cwd);
    return {
      role: entry.role,
      model: meta.model ?? resolveRoleModel(entry.role, config).model,
      // steps: with huge digits parses to Infinity; never emit it.
      maxSteps: typeof meta.steps === "number" && Number.isFinite(meta.steps) && meta.steps > 0 ? meta.steps : 16,
      category: entry.category,
      description: entry.description,
      scope: entry.scope,
    };
  });
}
export const SWARM_HELP = `${BRAND.proseName} swarm — isolated coding teams
  ra swarm run TASKS.json [--concurrency N] [--merge] [--json]
  ra swarm list [--json]
  ra swarm status ID [--json]
  ra swarm apply ID [--json]

TASKS.json is an array: [{"id":"api","prompt":"Implement the API","files":["src/api/"]}]
Optional task fields: model (provider/model), files (owned paths or directories).
Run requires a clean Git checkout and preserves every worktree. Apply is explicit;
--merge applies automatically only when every task succeeded and integration is clean.
After a conflict, resolve and commit in the reported integration worktree, then apply again.`;

/** Quote-aware splitting for TUI arguments; never invokes a shell. */
export function commandWords(text: string): string[] {
  if (typeof text !== "string") throw new Error("command text must be a string (fix: pass the typed command line)");
  if (text.length > COMMAND_WORDS_MAX_CHARS) throw new Error(`command text is ${text.length} chars, over the ${COMMAND_WORDS_MAX_CHARS}-char cap; refused whole, never truncated (fix: shorten the command, e.g. move tasks into a TASKS.json file)`);
  const words: string[] = [];
  let word = "", quote = "", active = false;
  for (const char of text) {
    if (quote) { if (char === quote) quote = ""; else word += char; active = true; }
    else if (char === '"' || char === "'") { quote = char; active = true; }
    else if (/\s/.test(char)) { if (active) words.push(word); word = ""; active = false; }
    else { word += char; active = true; }
  }
  if (quote) throw new Error("Unclosed quote in command");
  if (active) words.push(word);
  return words;
}

/* W1-m render bounds (PROVISIONAL): swarm id/status rendered whole,
 * rows uncapped. Identifier 512 / rows 100 mirror swarm render caps. */
export const SWARM_LIST_ROWS_MAX = 100;
export function formatSwarmList(data: Array<{ id: string; status: string; results: unknown[] }>): string {
  const all = Array.isArray(data) ? data : [];
  if (!all.length) return "No recorded swarms.";
  const bound = (v: unknown, label: string) => {
    const s = typeof v === "string" ? v : v == null ? "" : String(v);
    return s.length <= 512 ? s : `${s.slice(0, 512)}… [${label} truncated in swarm list render: ${s.length} chars exceeds the 512-char cap]`;
  };
  const lines = all.slice(0, SWARM_LIST_ROWS_MAX).map(s => {
    // Hostile getters degrade the row, never drop the whole list.
    try { return `${bound(s?.id, "id")} · ${bound(s?.status, "status")} · ${Array.isArray(s?.results) ? s.results.length : 0} tasks`; }
    catch { return "unreadable swarm row · unknown · 0 tasks"; }
  });
  if (all.length > SWARM_LIST_ROWS_MAX) lines.push(`Showing ${SWARM_LIST_ROWS_MAX} of ${all.length} swarms (${all.length - SWARM_LIST_ROWS_MAX} more omitted in swarm list render: exceeds the ${SWARM_LIST_ROWS_MAX}-row cap).`);
  return lines.join("\n");
}

/* W1-m render bounds (PROVISIONAL): swarm argv/target echoes
 * rendered whole. Identifier 512 / path 2,048 mirror prior caps;
 * truncation named, normal output byte-identical, --json data
 * untouched. formatSwarm/formatSwarmList already bounded. */
export const SWARM_ECHO_ID_MAX_CHARS = 512;
export const SWARM_ECHO_PATH_MAX_CHARS = 2_048;
function boundSwarmEcho(v: unknown, label: string, cap = SWARM_ECHO_ID_MAX_CHARS): string {
  const s = typeof v === "string" ? v : v == null ? "" : String(v);
  return s.length <= cap ? s : `${s.slice(0, cap)}… [${label} truncated in swarm render: ${s.length} chars exceeds the ${cap}-char cap]`;
}

export async function swarmCommand(args: string[], cwd: string, config: RaConfig, onProgress?: (message: string) => void) {
  if (!Array.isArray(args)) throw new UsageError("swarm arguments must be a list of strings (fix: ra swarm help)");
  if (args.length > SWARM_ARGS_MAX) throw new UsageError(`swarm got ${args.length} arguments, over the ${SWARM_ARGS_MAX}-argument cap; refused before any work (fix: ra swarm help)`);
  for (let i = 0; i < args.length; i++) {
    if (typeof args[i] !== "string") throw new UsageError(`swarm argument ${i} must be a string (fix: ra swarm help)`);
  }
  const positional: string[] = [];
  let merge = false, concurrency: number | undefined;
  for (let i = 0; i < args.length; i++) {
    const value = args[i];
    if (value === "--json") continue;
    if (value === "--cwd") { if (!args[++i] || args[i].startsWith("--")) throw new Error("--cwd needs a directory"); continue; }
    if (value === "--merge") { merge = true; continue; }
    if (value === "--concurrency") { if (!args[++i] || args[i].startsWith("--")) throw new UsageError("--concurrency needs a positive integer (fix: ra swarm run TASKS.json --concurrency 2)"); if (!/^\d+$/.test(args[i]) || Number(args[i]) < 1) throw new UsageError(`--concurrency needs a positive integer (got "${boundSwarmEcho(args[i], "--concurrency value")}"; fix: e.g. --concurrency 2)`); if (Number(args[i]) > 16) throw new UsageError(`--concurrency must be an integer from 1 to 16 (got "${boundSwarmEcho(args[i], "--concurrency value")}"; fix: e.g. --concurrency 2)`); concurrency = Number(args[i]); continue; }
    if (value.startsWith("--")) throw new UsageError(`unknown swarm option: ${boundSwarmEcho(value, "option")} (fix: ra swarm help)`);
    positional.push(value);
  }
  const [action, target] = positional;
  if (!action || action === "help") return { data: { help: SWARM_HELP }, text: SWARM_HELP, code: 0 };
  if (positional.length > (action === "list" ? 1 : 2)) throw new UsageError(`unexpected swarm argument '${boundSwarmEcho(positional[action === "list" ? 1 : 2], "argument")}' (fix: ra swarm help)`);
  if (action !== "run" && (merge || concurrency !== undefined)) throw new UsageError("--merge and --concurrency apply only to swarm run (fix: drop them, or use ra swarm run)");
  if (typeof cwd !== "string" || !cwd.trim() || cwd.length > TEAMS_CWD_MAX_CHARS || /[\x00-\x1f\x7f]/.test(cwd)) {
    throw new UsageError(`swarm cwd must be a path of at most ${TEAMS_CWD_MAX_CHARS} characters; refused before any git or file work (fix: pass a plain directory path)`);
  }
  if (action === "list") {
    const data = listSwarms(cwd);
    return { data, text: formatSwarmList(data), code: 0 };
  }
  if (action !== "run" && action !== "status" && action !== "apply") throw new UsageError(`unknown swarm action: ${boundSwarmEcho(action, "action")} (fix: use run, list, status or apply)\n${SWARM_HELP}`);
  if (!target) throw new UsageError(`swarm ${action} needs ${action === "run" ? "a TASKS.json path" : "a swarm id"} (fix: ra swarm ${action} ${action === "run" ? "TASKS.json" : "<id>"})\n${SWARM_HELP}`);
  if (action === "status" || action === "apply") {
    const data = action === "status" ? loadSwarm(cwd, target) : applySwarm(cwd, target);
    return { data, text: formatSwarm(data), code: action === "apply" && data.status !== "applied" ? 1 : 0 };
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new UsageError("swarm run needs a config object; refused before reading the tasks file (fix: run via ra swarm so config is loaded)");
  const boundedTasks = readJsonFileBounded(resolve(cwd, target), SWARM_TASKS_MAX_BYTES);
  if (!boundedTasks.ok) {
    if (boundedTasks.reason === "missing") throw new Error(`swarm tasks file not found: ${boundSwarmEcho(resolve(cwd, target), "tasks path", SWARM_ECHO_PATH_MAX_CHARS)} (fix: pass an existing TASKS.json path)`);
    if (boundedTasks.reason === "too_large") throw new UsageError(`swarm tasks file ${boundSwarmEcho(target, "tasks path", SWARM_ECHO_PATH_MAX_CHARS)} is ${boundedTasks.size} bytes, over the ${SWARM_TASKS_MAX_BYTES}-byte read cap (fix: split the task list, then re-run)`);
    throw new UsageError(`swarm tasks file ${boundSwarmEcho(target, "tasks path", SWARM_ECHO_PATH_MAX_CHARS)} is not valid JSON: ${boundSwarmEcho(boundedTasks.reason, "reason", SWARM_ECHO_PATH_MAX_CHARS)} (fix the file — a JSON array of {id, prompt, files?} — then re-run)`);
  }
  const tasks: unknown = boundedTasks.value;
  const data = await withAgentRun({ label: "swarm", task: target, limits: config.agent_limits, tree: getActiveSubagentTracker(), parallel: true }, async () => {
    const env = loadEnv(ANUBIS_HOME);
    const manifest = await startSwarm({
      repo: cwd, concurrency, onProgress,
      runAgent: async (worktree, task) => {
        const cfg: RaConfig = task.model ? { ...config, agent: { ...config.agent, ptah: { model: task.model } } } : config;
        if (task.model && "tier_models" in cfg) Object.assign(cfg, { tier_models: undefined });
        const ownership = task.files ? `\nOnly change these owned paths: ${task.files.join(", ")}.` : "";
        // P11.2 residual: collect executed calls for the manifest +
        // the recording slash turn (salvaged onto the throw).
        const calls: CollectedToolCall[] = [];
        try {
          const r = await runTaskAgent("ptah", `${task.prompt}${ownership}\nUse file tools for edits, verify the result, and do not run git commands; RA handles the branch and commit.`, cfg, { cwd: worktree }, env, { onEvent: (e) => collectToolCallEvent(calls, e) });
          return calls.length ? { ...r, toolCalls: calls } : r;
        } catch (e) {
          attachToolCalls(e, calls);
          throw e;
        }
      },
    }, tasks);
    const scope = currentScope();
    if (scope?.node && manifest.status !== "ready") scope.run.tree?.finishNode(scope.node, manifest.status === "cancelled" ? "cancelled" : "error", manifest.status);
    return manifest;
  });
  const result = merge && data.status === "ready" ? applySwarm(cwd, data.id) : data;
  const toolCalls = sanitizeToolCalls(result.results.flatMap((r) => r.toolCalls ?? []));
  return { data: result, text: formatSwarm(result), code: result.status === "ready" || result.status === "applied" ? 0 : result.status === "cancelled" ? 130 : 1, ...(toolCalls.length ? { toolCalls } : {}) };
}
