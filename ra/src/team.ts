import { runTaskAgent, aggregateMoa, getActiveSubagentTracker, type TaskResult } from "./agent.ts";
import { withAgentRun, settledPool, currentScope, runSignal, runStats } from "./execution.ts";
import type { RaConfig } from "../../anubis/src/config.ts";
import type { ToolContext } from "./tools/index.ts";
import { loadEnv } from "../../anubis/src/env.ts";
import { ANUBIS_HOME } from "./paths.ts";
import { redact } from "../../anubis/src/redact.ts";
import { roleDisplayName, roleKeyFromDisplayName } from "../../anubis/src/ui.ts";
import { attachToolCalls, collectToolCallEvent, sanitizeToolCalls, toolCallsFromError, type CollectedToolCall } from "./run-events.ts";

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

/** Independent read-only proposals; implementation belongs in /code or isolated worktrees. */
export async function runMoaTeam(task: string, config: RaConfig, ctx: ToolContext, options: TeamOptions = {}): Promise<TeamResult> {
  // Plain functional names accepted as input aliases; god-name keys
  // keep working and remain what is persisted/run (display only).
  const roles = (options.roles ?? config.moa?.roles ?? ["thoth", "ptah", "maat", "sekhmet"])
    .map((r) => roleKeyFromDisplayName(r, Object.keys(config.agent ?? {})));
  if (!task.trim()) throw new Error("MoA needs a task");
  if (!roles.length || roles.length > 16 || new Set(roles).size !== roles.length || roles.some(r => !/^[a-z][a-z0-9_-]{0,63}$/i.test(r))) throw new Error("MoA needs 1–16 unique valid role names");
  const concurrency = options.concurrency ?? (config.moa?.parallel === false ? 1 : config.moa?.concurrency ?? 4);
  const readonly: RaConfig = {
    ...config,
    permission: { ...config.permission, tool: { ...config.permission?.tool, write: "deny", edit: "deny", bash: "deny", mcp: "deny", todo: "deny" } },
  };
  return withAgentRun({ label: "moa", task, limits: config.agent_limits, tree: getActiveSubagentTracker(), signal: ctx.signal, parallel: true }, async () => {
    const env = loadEnv(ANUBIS_HOME);
    options.onProgress?.(`MOA read-only proposals: ${roles.map((r) => roleDisplayName(r)).join(", ")} · concurrency ${concurrency}`);
    const settled = await settledPool(roles, concurrency, async role => {
      options.onProgress?.(`${roleDisplayName(role)}: started`);
      // P11.2 residual: record executed tool calls like MoA layers.
      const calls: CollectedToolCall[] = [];
      let result: TaskResult;
      try {
        result = await runTaskAgent(role, `Provide your role's independent proposal or review for this goal. This is read-only; do not implement it.\n\nGoal: ${task}`, readonly, ctx, env, { onEvent: (e) => collectToolCallEvent(calls, e) });
      } catch (e) {
        attachToolCalls(e, calls);
        throw e;
      }
      options.onProgress?.(`${roleDisplayName(role)}: completed [${result.model}]`);
      const clean = sanitizeToolCalls(calls);
      return clean.length ? { ...result, toolCalls: clean } : result;
    });
    const results: TeamResult["results"] = settled.map((r, i) => r.status === "fulfilled"
      ? { ...r.value, status: "completed" }
      : { role: roles[i], model: config.agent?.[roles[i]]?.model ?? config.model, output: "", status: runSignal()?.aborted ? "cancelled" : "failed", error: redact(String(r.reason)).text, ...(toolCallsFromError(r.reason) ? { toolCalls: toolCallsFromError(r.reason) } : {}) });
    const successful = results.filter(r => r.status === "completed");
    let synthesis = "", error: string | undefined;
    if (successful.length && !runSignal()?.aborted) {
      options.onProgress?.("synthesis: started");
      try { synthesis = await aggregateMoa(task, successful, config); }
      catch (e) { error = redact(String(e)).text; }
    }
    const status = runSignal()?.aborted ? "cancelled" : !successful.length ? "failed" : successful.length < roles.length || error ? "partial" : "completed";
    const scope = currentScope();
    if (scope?.node && status !== "completed") scope.run.tree?.finishNode(scope.node, status === "cancelled" ? "cancelled" : "error", status);
    return { status, task, results, synthesis, error, stats: runStats() };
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
