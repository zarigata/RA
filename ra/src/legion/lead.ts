// The Legion lead (P4.11). One lead per project orchestrates the
// roster and enforces the token laws in code:
//   tool-first routing   — a task with a deterministic tool never calls an LLM
//   scoped packets       — each subagent sees only its declared files
//   compressed returns   — summaries + artifact refs flow up, never transcripts
//   budgets              — reserve before spawn; exhausted budget denies the spawn
//   cheap lanes          — model picked by matrix role fit, cost-weighted
//   result cache         — repeated tool queries return free
//   scope claims         — disjoint writers parallel, overlapping serialise
//   worktree isolation   — writers run in their own git worktree
//   live tree events     — every spawn/finish posts to the Board
//   handoff              — under budget pressure the lead writes a handoff file

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { estimateCost } from "../../../anubis/src/cost.ts";
import { listHarnessProfiles, resolveHarness, type HarnessProfile } from "../harness/matrix.ts";
import { BudgetLedger } from "./budgets.ts";
import { ToolCache } from "./cache.ts";
import { ScopeClaims } from "./claims.ts";
import { buildContextPacket, compressReturn } from "./context.ts";
import { applyReuseLadder } from "./reuse-ladder.ts";
import { Scheduler } from "./scheduler.ts";
import { runToolWorker, validateLegionConfig, type LegionConfig } from "./tool-workers.ts";
import type { LegionRunReport, LegionTask, LlmRunner, SubagentResult, SubagentRole, TreeEmitter } from "./types.ts";

const COST_RANK: Record<string, number> = { "free-local": 0, low: 1, mid: 2, high: 3, frontier: 4 };
const ROLE_KEY: Record<SubagentRole, "planner" | "builder" | "critic" | "scout"> = {
  planner: "planner",
  builder: "builder",
  critic: "critic",
  verify: "critic",
  scout: "scout",
  docs: "scout",
};

/** Matrix role-fit lane choice: fit dominates, cost breaks ties toward cheap. */
export function pickModelForRole(role: SubagentRole, profiles: HarnessProfile[] = listHarnessProfiles()): HarnessProfile {
  const key = ROLE_KEY[role];
  const costWeight = role === "scout" || role === "docs" ? 3 : 1;
  let best = profiles[0]!;
  let bestScore = -Infinity;
  for (const p of profiles) {
    const score = p.roles[key] * 10 - (COST_RANK[p.costTier] ?? 2) * costWeight;
    if (score > bestScore) {
      best = p;
      bestScore = score;
    }
  }
  return best;
}

export interface LegionLeadOptions {
  project: string;
  cwd: string;
  config?: Partial<LegionConfig> & Record<string, unknown>;
  runLlm: LlmRunner;
  emitTree?: TreeEmitter;
  reuseLadder?: boolean;
  /** Where handoffs land (default ~/.ra/legion). */
  handoffDir?: string;
}

export class LegionLead {
  readonly config: LegionConfig;
  readonly budgets: BudgetLedger;
  readonly cache = new ToolCache();
  readonly claims = new ScopeClaims();
  readonly scheduler: Scheduler;
  private leadId: string;

  constructor(private opts: LegionLeadOptions) {
    const { config, errors } = validateLegionConfig(opts.config ?? {});
    if (errors.length) throw new Error(`legion config invalid: ${errors.join("; ")}`);
    this.config = config;
    this.budgets = new BudgetLedger(config.projectBudgetTokens);
    this.scheduler = new Scheduler({
      llmConcurrency: config.llmConcurrency,
      toolConcurrency: config.toolConcurrency,
    });
    this.leadId = `legion-${opts.project.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-lead`;
  }

  private async emit(event: Parameters<TreeEmitter>[0]): Promise<void> {
    try {
      await this.opts.emitTree?.(event);
    } catch {
      /* the Board is observability, never a single point of failure */
    }
  }

  private async makeWorktree(taskId: string): Promise<{ cwd: string; branch?: string }> {
    const rel = join(".ra-legion", taskId);
    const branch = `legion/${taskId}`;
    const proc = Bun.spawn(["git", "worktree", "add", "-b", branch, rel, "HEAD"], {
      cwd: this.opts.cwd,
      stdout: "pipe",
      stderr: "pipe",
    });
    const code = await proc.exited;
    if (code !== 0) return { cwd: this.opts.cwd };
    return { cwd: join(this.opts.cwd, rel), branch };
  }

  private writeHandoff(done: SubagentResult[], pending: string[], reason: string): string {
    const dir = this.opts.handoffDir ?? join(homedir(), ".ra", "legion");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${this.opts.project.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-handoff-${Date.now()}.json`);
    writeFileSync(
      path,
      JSON.stringify(
        {
          project: this.opts.project,
          reason,
          writtenAt: new Date().toISOString(),
          budget: { project: this.budgets.projectBudget, spent: this.budgets.totalSpent(), remaining: this.budgets.remaining() },
          completed: done.map((r) => ({ taskId: r.taskId, status: r.status, summary: r.summary, artifacts: r.artifacts })),
          pending,
        },
        null,
        2,
      ),
    );
    return path;
  }

  async run(tasks: LegionTask[]): Promise<LegionRunReport> {
    if (tasks.length > this.config.maxSubagents) {
      throw new Error(`legion roster ${tasks.length} exceeds cap ${this.config.maxSubagents} (hard cap 128)`);
    }
    const started = Date.now();
    await this.emit({
      id: this.leadId,
      role: "lead",
      task: `${this.opts.project} legion (${tasks.length} subagents)`,
      status: "running",
      kind: "llm",
      budgetTokens: this.config.projectBudgetTokens,
    });

    const results = new Map<string, SubagentResult>();
    const pending = new Map(tasks.map((t) => [t.id, t]));
    let handoffPath: string | undefined;

    while (pending.size) {
      const ready = [...pending.values()].filter((t) => (t.after ?? []).every((d) => results.has(d)));
      if (!ready.length) {
        // Dependency cycle or missing dep: fail the rest loudly.
        for (const t of pending.values()) {
          results.set(t.id, {
            taskId: t.id,
            status: "error",
            summary: `unmet dependencies: ${(t.after ?? []).filter((d) => !results.has(d)).join(", ")}`,
            artifacts: [],
            tokensIn: 0,
            tokensOut: 0,
            costUsd: 0,
            ms: 0,
            cacheHit: false,
          });
        }
        break;
      }
      for (const t of ready) pending.delete(t.id);
      const wave = await Promise.all(ready.map((t) => this.runTask(t, results)));
      for (const r of wave) results.set(r.taskId, r);

      // Context/budget pressure: bank a handoff before the budget runs dry.
      if (!handoffPath && pending.size && this.budgets.headroom() < 0.2) {
        handoffPath = this.writeHandoff([...results.values()], [...pending.keys()], "project budget headroom below 20%");
        await this.emit({
          id: `${this.leadId}-handoff`,
          parentId: this.leadId,
          role: "lead",
          task: "checkpoint handoff written",
          status: "done",
          kind: "tool",
          result: handoffPath,
        });
      }
    }

    const all = tasks.map((t) => results.get(t.id)!).filter(Boolean);
    const totals = {
      subagents: all.length,
      toolWorkers: all.filter((r) => tasks.find((t) => t.id === r.taskId)?.tool).length,
      llmCalls: all.filter((r) => !tasks.find((t) => t.id === r.taskId)?.tool && r.status !== "denied").length,
      cacheHits: all.filter((r) => r.cacheHit).length,
      tokensIn: all.reduce((s, r) => s + r.tokensIn, 0),
      tokensOut: all.reduce((s, r) => s + r.tokensOut, 0),
      costUsd: all.reduce((s, r) => s + r.costUsd, 0),
      wallMs: Date.now() - started,
      denied: all.filter((r) => r.status === "denied").length,
    };
    await this.emit({
      id: this.leadId,
      role: "lead",
      task: `${this.opts.project} legion (${tasks.length} subagents)`,
      status: totals.denied ? "error" : "done",
      kind: "llm",
      tokensIn: totals.tokensIn,
      tokensOut: totals.tokensOut,
      costUsd: totals.costUsd,
      budgetTokens: this.config.projectBudgetTokens,
      result: `${totals.toolWorkers} tool workers · ${totals.llmCalls} LLM calls · ${totals.cacheHits} cache hits · ${totals.denied} denied`,
    });
    return { project: this.opts.project, results: all, totals, handoffPath };
  }

  private async runTask(task: LegionTask, prior: Map<string, SubagentResult>): Promise<SubagentResult> {
    const t0 = Date.now();
    const finish = async (r: SubagentResult): Promise<SubagentResult> => {
      await this.emit({
        id: task.id,
        parentId: this.leadId,
        role: task.tool ? `tool:${task.tool.name}` : task.role,
        task: task.title,
        status: r.status === "done" ? "done" : "error",
        kind: task.tool ? "tool" : "llm",
        model: r.model,
        tokensIn: r.tokensIn,
        tokensOut: r.tokensOut,
        costUsd: r.costUsd,
        budgetTokens: task.budgetTokens,
        result: compressReturn(r.summary, 280),
        testStatus: r.testStatus,
      });
      return r;
    };

    try {
      if (task.tool) return await finish(await this.runToolTask(task, t0));
      return await finish(await this.runLlmTask(task, prior, t0));
    } catch (e) {
      return finish({
        taskId: task.id,
        status: "error",
        summary: e instanceof Error ? e.message : String(e),
        artifacts: [],
        tokensIn: 0,
        tokensOut: 0,
        costUsd: 0,
        ms: Date.now() - t0,
        cacheHit: false,
      });
    }
  }

  private async runToolTask(task: LegionTask, t0: number): Promise<SubagentResult> {
    const tool = task.tool!;
    const deps = tool.deps ?? task.packetFiles ?? [];
    const cached = this.cache.get(this.opts.cwd, tool.name, tool.args, deps);
    if (cached) {
      return {
        taskId: task.id,
        status: "done",
        summary: cached.summary,
        artifacts: cached.artifacts,
        tokensIn: 0,
        tokensOut: 0,
        costUsd: 0,
        ms: Date.now() - t0,
        cacheHit: true,
        testStatus: cached.testStatus,
      };
    }
    const release = await this.claims.acquire(task.id, task.scopes ?? []);
    try {
      const outcome = await this.scheduler.submit("tool", task.priority ?? 0, async () => {
        await this.emit({
          id: task.id,
          parentId: this.leadId,
          role: `tool:${tool.name}`,
          task: task.title,
          status: "running",
          kind: "tool",
        });
        const cwd = task.write ? (await this.makeWorktree(task.id)).cwd : this.opts.cwd;
        return runToolWorker(tool.name, tool.args, cwd, this.config);
      });
      this.cache.set(this.opts.cwd, tool.name, tool.args, deps, outcome);
      return {
        taskId: task.id,
        status: "done",
        summary: compressReturn(outcome.summary),
        artifacts: outcome.artifacts,
        tokensIn: 0,
        tokensOut: 0,
        costUsd: 0,
        ms: Date.now() - t0,
        cacheHit: false,
        testStatus: outcome.testStatus,
      };
    } finally {
      release();
    }
  }

  private async runLlmTask(task: LegionTask, prior: Map<string, SubagentResult>, t0: number): Promise<SubagentResult> {
    const profile = task.model ? resolveHarness(task.model) : pickModelForRole(task.role);
    const model = task.model ?? profile.id;
    const packet = buildContextPacket(this.opts.cwd, task.packetFiles ?? []);
    const depSummaries = (task.after ?? [])
      .map((d) => prior.get(d))
      .filter(Boolean)
      .map((r) => `[${r!.taskId}] ${r!.summary}`)
      .join("\n");
    const cap = task.budgetTokens ?? Math.min(profile.contextBudget, 80_000);
    const estimate = packet.estTokens + 800;
    if (!this.budgets.reserve(task.id, estimate, cap)) {
      return {
        taskId: task.id,
        status: "denied",
        summary: `spawn denied: project budget exhausted (need ~${estimate} tokens, ${this.budgets.remaining()} remaining)`,
        artifacts: [],
        tokensIn: 0,
        tokensOut: 0,
        costUsd: 0,
        ms: Date.now() - t0,
        cacheHit: false,
        model,
      };
    }
    const release = await this.claims.acquire(task.id, task.scopes ?? []);
    try {
      const outcome = await this.scheduler.submit("llm", task.priority ?? 0, async () => {
        await this.emit({
          id: task.id,
          parentId: this.leadId,
          role: task.role,
          task: task.title,
          status: "running",
          kind: "llm",
          model,
          budgetTokens: cap,
        });
        let cwd = this.opts.cwd;
        let branch: string | undefined;
        if (task.write) {
          const wt = await this.makeWorktree(task.id);
          cwd = wt.cwd;
          branch = wt.branch;
        }
        const system = applyReuseLadder(
          `You are RA's ${task.role} subagent under harness profile ${profile.id} (${profile.model}). Stay inside your scope; return a compact summary.`,
          { enabled: this.opts.reuseLadder ?? task.role === "builder" },
        );
        const prompt = [system, "", task.prompt ?? task.title, depSummaries ? `\nPrior results:\n${depSummaries}` : "", packet.text ? `\nContext packet:\n${packet.text}` : ""].join("\n");
        const res = await this.opts.runLlm({ task, model, prompt, cwd });
        return { ...res, branch };
      });
      const spent = outcome.tokensIn + outcome.tokensOut;
      this.budgets.settle(task.id, spent);
      return {
        taskId: task.id,
        status: "done",
        summary: compressReturn(outcome.text),
        artifacts: outcome.branch ? [`worktree:${outcome.branch}`] : [],
        tokensIn: outcome.tokensIn,
        tokensOut: outcome.tokensOut,
        costUsd: outcome.costUsd || estimateCost(model, outcome.tokensIn, outcome.tokensOut),
        ms: Date.now() - t0,
        cacheHit: false,
        model,
      };
    } catch (e) {
      this.budgets.settle(task.id, 0);
      throw e;
    } finally {
      release();
    }
  }
}

export function legionHandoffDirExists(dir: string): boolean {
  return existsSync(dir);
}
