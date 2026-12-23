import { runTaskAgent, aggregateMoa, getActiveSubagentTracker, type TaskResult } from "./agent.ts";
import { withAgentRun, settledPool, currentScope, runSignal, runStats } from "./execution.ts";
import type { RaConfig } from "../../anubis/src/config.ts";
import type { ToolContext } from "./tools/index.ts";
import { loadEnv } from "../../anubis/src/env.ts";
import { ANUBIS_HOME } from "./paths.ts";
import { redact } from "../../anubis/src/redact.ts";
import { roleDisplayName, roleKeyFromDisplayName } from "../../anubis/src/ui.ts";
import { attachToolCalls, collectToolCallEvent, sanitizeToolCalls, toolCallsFromError, type CollectedToolCall } from "./run-events.ts";
import { UsageError } from "./exit-codes.ts";

export interface TeamResult {
  status: "completed" | "partial" | "failed" | "cancelled";
  task: string;
  results: Array<TaskResult & { status: "completed" | "failed" | "cancelled"; error?: string }>;
  synthesis: string;
  error?: string;
  stats: ReturnType<typeof runStats>;
}
export interface TeamOptions {
  roles?: string[];
  concurrency?: number;
  onProgress?: (message: string) => void;
}

/** PROVISIONAL entry bounds (W1-m team run, 2026-12-23): task
 *  128Ki mirrors the synthesis render cap, roles 16 / role 512 /
 *  model 512 / error 8Ki / agent table 4096 mirror prior W1-m
 *  caps. Junk refuses by name or deny-to-default (progress,
 *  permission); never raw-throws, never stores unbounded, never
 *  silently defaults a junk moa config into a provider attempt. */
export const MOA_TEAM_TASK_MAX_CHARS = 131_072;
export const MOA_TEAM_ROLES_MAX = 16;
export const MOA_TEAM_ROLE_MAX_CHARS = 512;
export const MOA_TEAM_MODEL_MAX_CHARS = 512;
export const MOA_TEAM_ERROR_MAX_CHARS = 8_192;
export const MOA_TEAM_AGENT_TABLE_MAX = 4_096;
const MOA_TEAM_THREW = Symbol("moa-team-threw");
function moaTeamRec(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function moaTeamGet(o: Record<string, unknown>, key: string): unknown {
  try { return o[key]; } catch { return MOA_TEAM_THREW; }
}
function moaTeamUnreadable(what: string): UsageError {
  return new UsageError(`MoA ${what} is unreadable; run refused before any model call (fix: pass a plain ${what} object)`);
}
function moaTeamCap(text: string, cap: number, label: string): string {
  if (text.length <= cap) return text;
  return `${text.slice(0, cap)}… [${label} truncated in MoA team run: ${text.length} chars exceeds the ${cap}-char cap]`;
}
function moaTeamErrorText(reason: unknown): string {
  let text: string;
  try { text = String(reason); } catch { text = "unreadable error"; }
  return moaTeamCap(redact(text).text, MOA_TEAM_ERROR_MAX_CHARS, "error");
}

/** Independent read-only proposals; implementation belongs in /code or isolated worktrees. */
export async function runMoaTeam(task: string, config: RaConfig, ctx: ToolContext, options: TeamOptions = {}): Promise<TeamResult> {
  if (typeof task !== "string" || !task.trim()) throw new UsageError("MoA needs a task");
  if (!moaTeamRec(config)) throw new UsageError("MoA needs a config object");
  if (!moaTeamRec(ctx)) throw new UsageError("MoA needs a tool context object");
  if (!moaTeamRec(options)) throw new UsageError("MoA needs an options object");
  const boundedTask = moaTeamCap(task, MOA_TEAM_TASK_MAX_CHARS, "task");
  const optRoles = moaTeamGet(options, "roles");
  const optConcurrency = moaTeamGet(options, "concurrency");
  const optProgress = moaTeamGet(options, "onProgress");
  if (optRoles === MOA_TEAM_THREW || optConcurrency === MOA_TEAM_THREW || optProgress === MOA_TEAM_THREW) {
    throw moaTeamUnreadable("options");
  }
  const moa = moaTeamGet(config, "moa");
  if (moa === MOA_TEAM_THREW) throw moaTeamUnreadable("config");
  if (moa != null && !moaTeamRec(moa)) {
    throw new UsageError("MoA config moa must be an object (fix: set moa.roles / moa.concurrency in config, or omit moa)");
  }
  const agentTable = moaTeamGet(config, "agent");
  const permission = moaTeamGet(config, "permission");
  const agentLimits = moaTeamGet(config, "agent_limits");
  if (agentTable === MOA_TEAM_THREW || permission === MOA_TEAM_THREW || agentLimits === MOA_TEAM_THREW) {
    throw moaTeamUnreadable("config");
  }
  const knownRoles = moaTeamRec(agentTable) ? Object.keys(agentTable) : [];
  if (knownRoles.length > MOA_TEAM_AGENT_TABLE_MAX) {
    throw new UsageError(`MoA config agent table has ${knownRoles.length} entries, over the ${MOA_TEAM_AGENT_TABLE_MAX}-entry cap; run refused before any model call`);
  }
  const moaRoles = moaTeamRec(moa) ? moaTeamGet(moa, "roles") : undefined;
  if (moaRoles === MOA_TEAM_THREW) throw moaTeamUnreadable("config");
  // Plain functional names accepted as input aliases; god-name keys
  // keep working and remain what is persisted/run (display only).
  const rawRoles = optRoles ?? moaRoles ?? ["thoth", "ptah", "maat", "sekhmet"];
  const rolesError = () => new UsageError("MoA needs 1–16 unique valid role names");
  if (!Array.isArray(rawRoles) || !rawRoles.length || rawRoles.length > MOA_TEAM_ROLES_MAX) throw rolesError();
  const roles: string[] = [];
  for (const r of rawRoles) {
    if (typeof r !== "string" || r.length > MOA_TEAM_ROLE_MAX_CHARS) throw rolesError();
    roles.push(roleKeyFromDisplayName(r, knownRoles));
  }
  if (new Set(roles).size !== roles.length || roles.some(r => !/^[a-z][a-z0-9_-]{0,63}$/i.test(r))) throw rolesError();
  const moaParallel = moaTeamRec(moa) ? moaTeamGet(moa, "parallel") : undefined;
  const moaConcurrency = moaTeamRec(moa) ? moaTeamGet(moa, "concurrency") : undefined;
  if (moaParallel === MOA_TEAM_THREW || moaConcurrency === MOA_TEAM_THREW) throw moaTeamUnreadable("config");
  const concurrency = optConcurrency ?? (moaParallel === false ? 1 : moaConcurrency ?? 4);
  if (!Number.isInteger(concurrency) || (concurrency as number) < 1 || (concurrency as number) > 16) {
    throw new UsageError("MoA concurrency must be an integer from 1 to 16");
  }
  const signal = moaTeamGet(ctx, "signal");
  if (signal === MOA_TEAM_THREW) throw moaTeamUnreadable("tool context");
  // Progress is observability: junk/throwing callbacks never kill or
  // mask the run (mirrors bogus tree/renderer handling in execution).
  const progress = typeof optProgress === "function"
    ? (message: string) => { try { (optProgress as (m: string) => void)(message); } catch { /* observability only */ } }
    : (_message: string) => {};
  let readonly: RaConfig;
  try {
    const perm = moaTeamRec(permission) ? permission : {};
    const tool = moaTeamRec(perm.tool) ? perm.tool : {};
    readonly = {
      ...config,
      permission: { ...perm, tool: { ...tool, write: "deny", edit: "deny", bash: "deny", mcp: "deny", todo: "deny" } },
    } as RaConfig;
  } catch { throw moaTeamUnreadable("config"); }
  return withAgentRun({ label: "moa", task: boundedTask, limits: agentLimits as RaConfig["agent_limits"], tree: getActiveSubagentTracker(), signal: signal as ToolContext["signal"], parallel: true }, async () => {
    const env = loadEnv(ANUBIS_HOME);
    progress(`MOA read-only proposals: ${roles.map((r) => roleDisplayName(r)).join(", ")} · concurrency ${concurrency}`);
    const settled = await settledPool(roles, concurrency as number, async role => {
      progress(`${roleDisplayName(role)}: started`);
      // P11.2 residual: record executed tool calls like MoA layers.
      const calls: CollectedToolCall[] = [];
      let result: TaskResult;
      try {
        result = await runTaskAgent(role, `Provide your role's independent proposal or review for this goal. This is read-only; do not implement it.\n\nGoal: ${boundedTask}`, readonly, ctx, env, { onEvent: (e) => collectToolCallEvent(calls, e) });
      } catch (e) {
        attachToolCalls(e, calls);
        throw e;
      }
      progress(`${roleDisplayName(role)}: completed [${moaTeamCap(typeof result.model === "string" ? result.model : "", MOA_TEAM_MODEL_MAX_CHARS, "model")}]`);
      const clean = sanitizeToolCalls(calls);
      return clean.length ? { ...result, toolCalls: clean } : result;
    });
    const failureModel = (role: string): string => {
      const entry = moaTeamRec(agentTable) ? moaTeamGet(agentTable, role) : undefined;
      const entryModel = moaTeamRec(entry) ? moaTeamGet(entry, "model") : undefined;
      const fallback = moaTeamGet(config, "model");
      const model = typeof entryModel === "string" && entryModel ? entryModel
        : typeof fallback === "string" ? fallback : "";
      return model.slice(0, MOA_TEAM_MODEL_MAX_CHARS);
    };
    const results: TeamResult["results"] = settled.map((r, i) => r.status === "fulfilled"
      ? { ...r.value, status: "completed" }
      : { role: roles[i], model: failureModel(roles[i]), output: "", status: runSignal()?.aborted ? "cancelled" : "failed", error: moaTeamErrorText(r.reason), ...(toolCallsFromError(r.reason) ? { toolCalls: toolCallsFromError(r.reason) } : {}) });
    const successful = results.filter(r => r.status === "completed");
    let synthesis = "", error: string | undefined;
    if (successful.length && !runSignal()?.aborted) {
      progress("synthesis: started");
      try { synthesis = await aggregateMoa(boundedTask, successful, config); }
      catch (e) { error = moaTeamErrorText(e); }
    }
    const status = runSignal()?.aborted ? "cancelled" : !successful.length ? "failed" : successful.length < roles.length || error ? "partial" : "completed";
    const scope = currentScope();
    if (scope?.node && status !== "completed") scope.run.tree?.finishNode(scope.node, status === "cancelled" ? "cancelled" : "error", status);
    return { status, task: boundedTask, results, synthesis, error, stats: runStats() };
  });
}

/** MoA render bounds (W1-m residual, PROVISIONAL): formatTeam /
 *  formatLayered embed model-supplied synthesis, proposal outputs
 *  (no-synthesis fallback), agreement notes and errors whole into
 *  terminal/chat replies — proven live 2026-12-21 on 1ab6b81:
 *  16 roles x 8Mi chars rendered 134,218,218 chars (formatTeam) /
 *  150,995,994 (formatLayered with note+error). Caps mirror the
 *  aggregate-prompt slice (32Ki/role, 128Ki total); truncation and
 *  omission are named with exact original lengths, headers kept,
 *  normal/at-cap renders byte-identical. Full outputs stay in the
 *  structured result (--json); only the human render is bounded. */
export const MOA_RENDER_PROPOSAL_MAX_CHARS = 32_768;
export const MOA_RENDER_PROPOSALS_MAX_CHARS = 131_072;
export const MOA_RENDER_SYNTHESIS_MAX_CHARS = 131_072;
export const MOA_RENDER_ERROR_MAX_CHARS = 2_048;
export const MOA_RENDER_NOTE_MAX_CHARS = 2_048;
export const MOA_RENDER_NOTES_MAX = 32;
/* W1-m residual (2026-12-22): card/header fields (status/role/model/
 * models/critics/board path) echoed whole and card/proposal rows
 * uncapped — 10K-char fields x 10K rows rendered team 221,240,119 /
 * layered 402,480,322 chars, both threw on null. Identifier 512 /
 * list 100 / rows 100 PROVISIONAL mirror prior W1-m slices. */
export const MOA_RENDER_ID_MAX_CHARS = 512;
export const MOA_RENDER_LIST_MAX = 100;
export const MOA_RENDER_ROWS_MAX = 100;
const MOA_RENDER_MARKED_RE = /(?:… \[[^\]]* truncated(?::| in render:) \d+ chars exceeds the \d+-char (?:render )?cap\]|\n\[[^\]]* truncated: \d+ chars exceeds the \d+-char render cap; tail not shown\])$/;
function moaRenderStr(text: unknown): string {
  return typeof text === "string" ? text : text == null ? "" : String(text);
}
export function boundMoaRenderId(text: unknown, label: string): string {
  return boundMoaRenderLine(moaRenderStr(text), MOA_RENDER_ID_MAX_CHARS, label);
}
export function moaRenderArr(v: unknown): any[] { return Array.isArray(v) ? v : []; }
export function moaRenderNum(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}
export function boundMoaRenderList(items: unknown, label: string, map: (item: any) => string = (i) => boundMoaRenderId(i, label)): string {
  const arr = moaRenderArr(items);
  const shown = arr.slice(0, MOA_RENDER_LIST_MAX).map(map).join(", ");
  return arr.length > MOA_RENDER_LIST_MAX
    ? `${shown}${shown ? ", " : ""}… [${arr.length - MOA_RENDER_LIST_MAX} more ${label}(s) omitted in render (${MOA_RENDER_LIST_MAX}-item cap)]`
    : shown;
}

export function boundMoaRenderText(text: string, cap: number, label: string): string {
  const s = moaRenderStr(text);
  if (s.length <= cap || MOA_RENDER_MARKED_RE.test(s)) return s;
  return `${s.slice(0, cap)}\n[${label} truncated: ${s.length} chars exceeds the ${cap}-char render cap; tail not shown]`;
}

export function boundMoaRenderLine(text: string, cap: number, label: string): string {
  const s = moaRenderStr(text);
  if (s.length <= cap || MOA_RENDER_MARKED_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${label} truncated: ${s.length} chars exceeds the ${cap}-char render cap]`;
}

export function boundMoaProposals<T extends { output: string }>(results: T[], header: (r: T) => string): string[] {
  let remaining = MOA_RENDER_PROPOSALS_MAX_CHARS;
  const all = moaRenderArr(results) as T[];
  const parts = all.slice(0, MOA_RENDER_ROWS_MAX).map((r) => {
    const head = boundMoaRenderLine(moaRenderStr(header(r ?? ({} as T))), MOA_RENDER_ID_MAX_CHARS, "proposal header");
    const output = moaRenderStr(r?.output);
    r = { ...r, output };
    if (remaining <= 0) {
      return `${head}\n[output omitted: ${r.output.length} chars exceeds the ${MOA_RENDER_PROPOSALS_MAX_CHARS}-char proposals render budget; full output in the structured result]`;
    }
    const cap = Math.min(MOA_RENDER_PROPOSAL_MAX_CHARS, remaining);
    remaining -= Math.min(r.output.length, cap);
    if (r.output.length <= cap) return `${head}\n${r.output}`;
    const why = cap < MOA_RENDER_PROPOSAL_MAX_CHARS
      ? `the ${MOA_RENDER_PROPOSALS_MAX_CHARS}-char proposals render budget`
      : `the ${MOA_RENDER_PROPOSAL_MAX_CHARS}-char per-proposal render cap`;
    return `${head}\n${r.output.slice(0, cap)}\n[output truncated: ${r.output.length} chars exceeds ${why}; tail not shown, full output in the structured result]`;
  });
  if (all.length > MOA_RENDER_ROWS_MAX) parts.push(`[${all.length - MOA_RENDER_ROWS_MAX} more proposal(s) omitted in render (${MOA_RENDER_ROWS_MAX}-row cap); full outputs in the structured result]`);
  return parts;
}

export function formatTeam(result: TeamResult, env: Record<string, string | undefined> = process.env): string {
  const r: any = result ?? {};
  const results = moaRenderArr(r.results);
  const role = (v: unknown) => boundMoaRenderId(roleDisplayName(moaRenderStr(v), env ?? {}), "role");
  return [
    `MOA ${boundMoaRenderId(r.status, "status")} · ${moaRenderNum(r.stats?.calls)} model calls · ${moaRenderNum(r.stats?.agents)} agents`,
    ...results.slice(0, MOA_RENDER_ROWS_MAX).map((x: any) => `  ${x?.status === "completed" ? "✓" : "✗"} ${role(x?.role)} [${boundMoaRenderId(x?.model, "model")}]${x?.error ? `: ${boundMoaRenderLine(x.error, MOA_RENDER_ERROR_MAX_CHARS, "error")}` : ""}`),
    ...(results.length > MOA_RENDER_ROWS_MAX ? [`  ${results.length - MOA_RENDER_ROWS_MAX} more result(s) omitted in render (${MOA_RENDER_ROWS_MAX}-row cap)`] : []),
    r.synthesis ? boundMoaRenderText(r.synthesis, MOA_RENDER_SYNTHESIS_MAX_CHARS, "synthesis") : "No synthesis available. Successful proposals are retained below.",
    ...(!r.synthesis ? boundMoaProposals(results.filter((x: any) => x?.status === "completed"), (x: any) => `## ${role(x?.role)}`) : []),
    r.error ? `Synthesis error: ${boundMoaRenderLine(r.error, MOA_RENDER_ERROR_MAX_CHARS, "error")}` : "",
    "Proposals are read-only. Use /code to implement or /swarm for isolated coding tasks.",
  ].filter(Boolean).join("\n");
}
