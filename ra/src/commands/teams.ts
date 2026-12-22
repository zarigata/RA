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

export function agentCatalog(config: RaConfig, cwd = process.cwd()) {
  return visibleCatalog(cwd).map((entry) => {
    const meta = loadAgentMeta(entry.role, cwd);
    return {
      role: entry.role,
      model: meta.model ?? resolveRoleModel(entry.role, config).model,
      maxSteps: meta.steps ?? 16,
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
  const lines = all.slice(0, SWARM_LIST_ROWS_MAX).map(s => `${bound(s?.id, "id")} · ${bound(s?.status, "status")} · ${Array.isArray(s?.results) ? s.results.length : 0} tasks`);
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
  const positional: string[] = [];
  let merge = false, concurrency: number | undefined;
  for (let i = 0; i < args.length; i++) {
    const value = args[i];
    if (value === "--json") continue;
    if (value === "--cwd") { if (!args[++i] || args[i].startsWith("--")) throw new Error("--cwd needs a directory"); continue; }
    if (value === "--merge") { merge = true; continue; }
    if (value === "--concurrency") { if (!args[++i] || args[i].startsWith("--")) throw new UsageError("--concurrency needs a positive integer (fix: ra swarm run TASKS.json --concurrency 2)"); if (!/^\d+$/.test(args[i]) || Number(args[i]) < 1) throw new UsageError(`--concurrency needs a positive integer (got "${boundSwarmEcho(args[i], "--concurrency value")}"; fix: e.g. --concurrency 2)`); concurrency = Number(args[i]); continue; }
    if (value.startsWith("--")) throw new UsageError(`unknown swarm option: ${boundSwarmEcho(value, "option")} (fix: ra swarm help)`);
    positional.push(value);
  }
  const [action, target] = positional;
  if (!action || action === "help") return { data: { help: SWARM_HELP }, text: SWARM_HELP, code: 0 };
  if (positional.length > (action === "list" ? 1 : 2)) throw new UsageError(`unexpected swarm argument '${boundSwarmEcho(positional[action === "list" ? 1 : 2], "argument")}' (fix: ra swarm help)`);
  if (action !== "run" && (merge || concurrency !== undefined)) throw new UsageError("--merge and --concurrency apply only to swarm run (fix: drop them, or use ra swarm run)");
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
