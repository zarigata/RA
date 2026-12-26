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
import { listHarnessProfiles, type HarnessProfile } from "../harness/matrix.ts";
import { orderModelsByRoleFit, pickProfileForRole, resolveRunHarness } from "../harness/wiring.ts";
import { classForRole } from "../lanes.ts";
import { toolSubsetForRole } from "../tool-subsets.ts";
import { routeWork, PACE_WAIT_CEILING_MS } from "../router-lanes.ts";
import type { LaneLedger } from "../usage-lanes.ts";
import type { RaConfig } from "../../../anubis/src/config.ts";
import type { CapabilityRegistry } from "../capability-registry.ts";
import type { ResolvedIntelligence } from "../intelligence-config.ts";
import { routeIntelligence } from "../routing-engine.ts";
import type { RoutingJournal, RoutingJournalRecord } from "../routing-journal.ts";
import { recordScarabEvidence } from "../scarab.ts";
import { BudgetLedger } from "./budgets.ts";
import { ToolCache } from "./cache.ts";
import { ScopeClaims } from "./claims.ts";
import { buildContextPacket, compressReturn } from "./context.ts";
import { applyReuseLadder } from "./reuse-ladder.ts";
import { Scheduler } from "./scheduler.ts";
import { reconcileUsage, usageFromError, type ReconciledUsage } from "./usage.ts";
import { runToolWorker, validateLegionConfig, type LegionConfig } from "./tool-workers.ts";
import { armProcKill, readProcOutputCapped } from "../proc-output.ts";
import type { LegionRunReport, LegionTask, LlmRunner, SubagentResult, SubagentRole, TreeEmitter } from "./types.ts";
import { summarize, summarizeToolArgs, type HookRuntime } from "../hooks/index.ts";

/**
 * Matrix role-fit lane choice — delegates to the shared P4.4 wiring scorer
 * (harness/wiring.ts) so Legion, MoA, and the runner score identically.
 */
/** PROVISIONAL hostile-entry caps (W1-m 2026-12-26). */
export const LEGION_PROJECT_CHARS_MAX = 512;
export const LEGION_PATH_CHARS_MAX = 8_192;
export const LEGION_PROFILES_MAX = 4_096;

/** Read one field; a throwing getter/Proxy trap reads absent for
 *  that field only, never raw-throws out of the entry point. */
function readField(obj: object, key: string): unknown {
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function boundedString(v: unknown, max: number): string | undefined {
  return typeof v === "string" && v.length > 0 && v.length <= max ? v : undefined;
}

function isRecordLike(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

export function pickModelForRole(role: SubagentRole, profiles: HarnessProfile[] = listHarnessProfiles()): HarnessProfile {
  // Junk/empty/hostile profile list denies to the real matrix,
  // never a raw throw (W1-m 2026-12-26: a throwing profiles Proxy
  // and hostile entry getters previously raw-threw here).
  let list: HarnessProfile[] | undefined;
  try {
    if (Array.isArray(profiles) && profiles.length && profiles.length <= LEGION_PROFILES_MAX) {
      const copy: HarnessProfile[] = [];
      for (const entry of profiles) {
        if (!isRecordLike(entry) || typeof readField(entry, "id") !== "string") throw new Error("junk profile entry");
        copy.push(entry);
      }
      list = copy;
    }
  } catch {
    list = undefined;
  }
  if (!list) return pickProfileForRole(role, listHarnessProfiles());
  try {
    return pickProfileForRole(role, list);
  } catch {
    return pickProfileForRole(role, listHarnessProfiles());
  }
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
  /**
   * Native lifecycle hooks (P4.8): SubagentStart/Stop per subagent,
   * PreToolUse/PostToolUse around tool workers. Pack hooks ride here
   * (built by the caller: ra.json hooks first, then pack hooks).
   */
  hooks?: HookRuntime;
  /**
   * Usage-aware routing (P5.1-prep): when present, every LLM spawn is
   * routed against lane windows BEFORE the project-budget reserve —
   * leverage-class work queues for the leverage reset, volume-class
   * degrades to the freest lane and never touches leverage. Spawn
   * usage settles into the ledger. Absent = pre-P5.1 behaviour
   * (recorded pilots stay ledger-free unless they opt in).
   */
  laneRouter?: {
    ledger: LaneLedger;
    /** Candidate model ids (default: matrix profiles ranked by role fit). */
    candidates?: string[];
    /** Clock + sleep seams for queue-until-reset (tests inject fakes). */
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    /** Record settled tokens as estimates (recorded-lane runs). */
    estimatedTokens?: boolean;
  };
  /**
   * P7 intelligence routing: when present (with laneRouter), spawns route
   * through the evidence-based engine (levels, registry, policy) with
   * routeWork as the lane-pacing inner step, and every decision journals.
   * Tool tasks journal L0 Scarab evidence. Absent = laneRouter behaviour.
   */
  intelligence?: {
    resolved: ResolvedIntelligence;
    config: RaConfig;
    registry: CapabilityRegistry;
    journal: RoutingJournal;
  };
}

export class LegionLead {
  readonly config: LegionConfig;
  readonly budgets: BudgetLedger;
  readonly cache = new ToolCache();
  readonly claims = new ScopeClaims();
  readonly scheduler: Scheduler;
  private leadId: string;
  /** Run-wide appended-usage report ids already accounted for
   * (ROADMAP 509 residual): reset per run(), shared across tasks
   * so a spend re-reported by a second task counts once. */
  private seenUsageReportIds = new Set<string>();

  private opts: LegionLeadOptions;

  constructor(opts: LegionLeadOptions) {
    // PROVISIONAL entry bounds (W1-m 2026-12-23): junk options refuse
    // by name here instead of raw TypeErrors deep in a run.
    // Snapshot (W1-m 2026-12-26): each field is read once through a
    // guarded read — throwing getters/Proxies refuse or drop by
    // name, oversize project/path strings refuse, junk optional
    // fields drop, and the caller's object is never retained, so
    // later mutation cannot rewire project/cwd/runLlm mid-run.
    if (!opts || typeof opts !== "object" || Array.isArray(opts)) throw new Error("legion lead: options must be an object");
    const project = boundedString(readField(opts, "project"), LEGION_PROJECT_CHARS_MAX);
    if (!project) throw new Error("legion lead: project must be a non-empty string");
    const cwd = boundedString(readField(opts, "cwd"), LEGION_PATH_CHARS_MAX);
    if (!cwd) throw new Error("legion lead: cwd must be a non-empty string");
    const runLlm = readField(opts, "runLlm");
    if (typeof runLlm !== "function") throw new Error("legion lead: runLlm must be a function");
    let validated: ReturnType<typeof validateLegionConfig>;
    try {
      validated = validateLegionConfig(readField(opts, "config") ?? {});
    } catch {
      validated = { config: validateLegionConfig(null).config, errors: ["legion config must be an object"] };
    }
    const { config, errors } = validated;
    if (errors.length) throw new Error(`legion config invalid: ${errors.join("; ")}`);
    const emitTree = readField(opts, "emitTree");
    const handoffDir = boundedString(readField(opts, "handoffDir"), LEGION_PATH_CHARS_MAX);
    const reuseLadder = readField(opts, "reuseLadder");
    const hooksRaw = readField(opts, "hooks");
    const hooks = isRecordLike(hooksRaw)
      && typeof readField(hooksRaw, "hasHooks") === "function"
      && typeof readField(hooksRaw, "fire") === "function"
      ? (hooksRaw as unknown as HookRuntime)
      : undefined;
    const laneRaw = readField(opts, "laneRouter");
    let laneRouter: LegionLeadOptions["laneRouter"];
    if (isRecordLike(laneRaw) && readField(laneRaw, "ledger")) {
      const candRaw = readField(laneRaw, "candidates");
      let candidates: string[] | undefined;
      try {
        if (Array.isArray(candRaw)) {
          candidates = candRaw.slice(0, LEGION_PROFILES_MAX)
            .filter((c): c is string => typeof c === "string" && c.length <= LEGION_PROJECT_CHARS_MAX);
        }
      } catch { candidates = undefined; }
      const now = readField(laneRaw, "now");
      const sleep = readField(laneRaw, "sleep");
      const estimatedTokens = readField(laneRaw, "estimatedTokens");
      laneRouter = {
        ledger: readField(laneRaw, "ledger") as LaneLedger,
        candidates,
        now: typeof now === "function" ? (now as () => number) : undefined,
        sleep: typeof sleep === "function" ? (sleep as (ms: number) => Promise<void>) : undefined,
        estimatedTokens: typeof estimatedTokens === "boolean" ? estimatedTokens : undefined,
      };
    }
    const intelRaw = readField(opts, "intelligence");
    const intelligence = isRecordLike(intelRaw)
      && readField(intelRaw, "resolved") && readField(intelRaw, "config")
      && readField(intelRaw, "registry") && readField(intelRaw, "journal")
      ? {
          resolved: readField(intelRaw, "resolved") as ResolvedIntelligence,
          config: readField(intelRaw, "config") as RaConfig,
          registry: readField(intelRaw, "registry") as CapabilityRegistry,
          journal: readField(intelRaw, "journal") as RoutingJournal,
        }
      : undefined;
    this.opts = {
      project,
      cwd,
      runLlm: runLlm as LlmRunner,
      emitTree: typeof emitTree === "function" ? (emitTree as TreeEmitter) : undefined,
      handoffDir,
      reuseLadder: typeof reuseLadder === "boolean" ? reuseLadder : undefined,
      hooks,
      laneRouter,
      intelligence,
    };
    this.config = config;
    this.budgets = new BudgetLedger(config.projectBudgetTokens);
    this.scheduler = new Scheduler({
      llmConcurrency: config.llmConcurrency,
      toolConcurrency: config.toolConcurrency,
    });
    this.leadId = `legion-${project.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-lead`;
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
    const kill = armProcKill(proc, 120_000);
    let err, code: number;
    try {
      [, err, code] = await Promise.all([readProcOutputCapped(proc.stdout), readProcOutputCapped(proc.stderr), proc.exited]);
    } finally { kill.clear(); }
    if (code !== 0 || kill.timedOut()) {
      // Named, never silent: fallback loses worktree isolation.
      console.error(`legion: worktree isolation unavailable for task ${taskId} (git worktree add ${kill.timedOut() ? "timed out after 120000ms" : `exit ${code}`}: ${err.text.trim().slice(-300) || "no stderr"}) — writer runs in the shared tree`);
      return { cwd: this.opts.cwd };
    }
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
    if (!Array.isArray(tasks)) throw new Error("legion lead: tasks must be an array");
    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i] as LegionTask | null;
      if (!t || typeof t !== "object" || typeof t.id !== "string" || !t.id) {
        throw new Error(`legion lead: task at index ${i} must be an object with a non-empty string id`);
      }
    }
    if (tasks.length > this.config.maxSubagents) {
      throw new Error(`legion roster ${tasks.length} exceeds cap ${this.config.maxSubagents} (hard cap 128)`);
    }
    const started = Date.now();
    this.seenUsageReportIds = new Set<string>();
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
      appendedTokensIn: all.reduce((s, r) => s + (r.appendedTokensIn ?? 0), 0),
      appendedTokensOut: all.reduce((s, r) => s + (r.appendedTokensOut ?? 0), 0),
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

  /** Hook payload identity for one subagent (role + profile in force). */
  private subagentIdentity(task: LegionTask): { role: string; kind: "llm" | "tool"; model?: string; harnessProfile?: string; taskId: string } {
    if (task.tool) return { role: task.role, kind: "tool", taskId: task.id };
    const profile = task.model ? resolveRunHarness(task.model).profile : pickModelForRole(task.role);
    return { role: task.role, kind: "llm", model: task.model ?? profile.id, harnessProfile: profile.id, taskId: task.id };
  }

  private async runTask(task: LegionTask, prior: Map<string, SubagentResult>): Promise<SubagentResult> {
    const t0 = Date.now();
    const finish = async (r: SubagentResult): Promise<SubagentResult> => {
      // Native SubagentStop (P4.8): observe-only; annotations join the
      // compressed return the lead (and dependents) will read.
      if (this.opts.hooks?.hasHooks("SubagentStop")) {
        const stop = await this.opts.hooks.fire("SubagentStop", {
          subagent: this.subagentIdentity(task),
          result: { status: r.status, summary: summarize(r.summary) },
          budget: { tokensUsed: this.budgets.totalSpent(), tokensRemaining: this.budgets.remaining() },
          nodeId: task.id,
        });
        if (stop.annotations.length) r = { ...r, summary: `${r.summary}\n${stop.annotations.join("\n")}` };
      }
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
      // Native SubagentStart (P4.8): a blocking hook denies the spawn
      // before any budget is reserved or claim taken.
      if (this.opts.hooks?.hasHooks("SubagentStart")) {
        const start = await this.opts.hooks.fire("SubagentStart", {
          subagent: this.subagentIdentity(task),
          budget: { tokensUsed: this.budgets.totalSpent(), tokensRemaining: this.budgets.remaining() },
          nodeId: task.id,
        });
        if (start.blocked) {
          return await finish({
            taskId: task.id,
            status: "denied",
            summary: `spawn denied by hook '${start.blockedBy}': ${start.reason ?? "denied"}`,
            artifacts: [],
            tokensIn: 0,
            tokensOut: 0,
            costUsd: 0,
            ms: Date.now() - t0,
            cacheHit: false,
          });
        }
      }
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
    // Native PreToolUse (P4.8) around tool workers: fires after the
    // cache check (a cache hit executes nothing) and before the scope
    // claim, so a blocked worker holds no claim and runs no tool.
    if (this.opts.hooks?.hasHooks("PreToolUse", tool.name)) {
      const pre = await this.opts.hooks.fire("PreToolUse", {
        tool: { name: tool.name, inputSummary: summarizeToolArgs(tool.args) },
        subagent: this.subagentIdentity(task),
        budget: { tokensUsed: this.budgets.totalSpent(), tokensRemaining: this.budgets.remaining() },
        nodeId: task.id,
      });
      if (pre.blocked) {
        return {
          taskId: task.id,
          status: "denied",
          summary: `tool '${tool.name}' denied by hook '${pre.blockedBy}': ${pre.reason ?? "denied"}`,
          artifacts: [],
          toolCalls: [{ tool: tool.name, status: "error", observation: `denied by hook '${pre.blockedBy}': ${pre.reason ?? "denied"}` }],
          tokensIn: 0,
          tokensOut: 0,
          costUsd: 0,
          ms: Date.now() - t0,
          cacheHit: false,
        };
      }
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
      // P7 L0 Scarab: every tool-worker execution leaves token-free evidence.
      if (this.opts.intelligence) {
        recordScarabEvidence(
          { taskSummary: task.title, tools: [tool.name], outcome: outcome.testStatus ? `test:${outcome.testStatus}` : "done" },
          this.opts.intelligence.journal,
        );
      }
      // Native PostToolUse (P4.8): observe + annotate the return.
      let summary = outcome.summary;
      if (this.opts.hooks?.hasHooks("PostToolUse", tool.name)) {
        const post = await this.opts.hooks.fire("PostToolUse", {
          tool: { name: tool.name, inputSummary: summarizeToolArgs(tool.args) },
          subagent: this.subagentIdentity(task),
          result: { status: "done", summary: summarize(outcome.summary) },
          nodeId: task.id,
        });
        if (post.annotations.length) summary = `${summary}\n${post.annotations.join("\n")}`;
      }
      return {
        taskId: task.id,
        status: "done",
        summary: compressReturn(summary),
        artifacts: outcome.artifacts,
        // P11.2 residual: the executed call itself, so workflow/Board
        // trajectories carry it. Cache hits above record none (the
        // tool did not run); observation is sanitized at stamp time.
        toolCalls: [{ tool: tool.name, status: "done", observation: outcome.summary }],
        tokensIn: 0,
        tokensOut: 0,
        costUsd: 0,
        ms: Date.now() - t0,
        cacheHit: false,
        testStatus: outcome.testStatus,
        level: "scarab",
      };
    } finally {
      release();
    }
  }

  /** Settle reconciled usage into the project budget + lane ledger. */
  private settleUsage(taskId: string, model: string, usage: ReconciledUsage, tokensEstimated: boolean): void {
    this.budgets.settle(taskId, usage.tokensIn + usage.tokensOut);
    // P5.1-prep: settled usage lands in the lane window it routed to.
    this.opts.laneRouter?.ledger.record(model, {
      tokensIn: usage.tokensIn, tokensOut: usage.tokensOut,
      estimated: (this.opts.laneRouter.estimatedTokens ?? false) || tokensEstimated,
    }, this.opts.laneRouter.now?.() ?? Date.now());
  }

  /**
   * Cost of reconciled usage: reported costs win; any portion without
   * a reported cost (base or appended) is priced from the table, so
   * appended spend is never silently free and base spend is never
   * priced twice.
   */
  private usageCost(model: string, usage: ReconciledUsage): number {
    const baseIn = usage.tokensIn - usage.appendedTokensIn;
    const baseOut = usage.tokensOut - usage.appendedTokensOut;
    const baseReported = usage.costUsd !== undefined ? usage.costUsd - (usage.appendedCostUsd ?? 0) : undefined;
    const baseCost = baseReported && baseReported > 0 ? baseReported : estimateCost(model, baseIn, baseOut);
    const appendedCost = usage.appendedCostUsd ?? estimateCost(model, usage.appendedTokensIn, usage.appendedTokensOut);
    return baseCost + appendedCost;
  }

  private async runLlmTask(task: LegionTask, prior: Map<string, SubagentResult>, t0: number): Promise<SubagentResult> {
    const packet = buildContextPacket(this.opts.cwd, task.packetFiles ?? []);
    const depSummaries = (task.after ?? [])
      .map((d) => prior.get(d))
      .filter(Boolean)
      .map((r) => `[${r!.taskId}] ${r!.summary}`)
      .join("\n");
    const estimate = packet.estTokens + 800;

    // Usage-aware routing (P5.1-prep): lane windows decide BEFORE the
    // project-budget reserve. A pinned task.model is the only
    // candidate (router may queue/deny it, never silently switch);
    // otherwise candidates are matrix profiles ranked by role fit.
    let routedModel: string | undefined;
    let routeNote = "";
    let routingRecord: RoutingJournalRecord | undefined;
    if (this.opts.laneRouter) {
      const lr = this.opts.laneRouter;
      const now = lr.now ?? (() => Date.now());
      const candidates = task.model
        ? [task.model]
        : lr.candidates ?? orderModelsByRoleFit(listHarnessProfiles().map((p) => p.id), task.role);
      const workClass = task.workClass ?? classForRole(task.role);
      // P7: with intelligence routing present, the evidence engine picks
      // level+model (routeWork stays its lane-pacing inner step) and the
      // decision journals; otherwise the lane router decides directly.
      const intel = this.opts.intelligence;
      const decide = () => {
        if (!intel) return routeWork({ workClass, candidates, ledger: lr.ledger, estTokens: estimate, now: now() });
        const d = routeIntelligence({
          task: task.prompt ?? task.title,
          role: task.role,
          candidates,
          resolved: intel.resolved,
          config: intel.config,
          registry: intel.registry,
          ledger: lr.ledger,
          estTokens: estimate,
          workClass,
          allowScarab: false,
          now: now(),
          journal: intel.journal,
        });
        routingRecord = d.journal;
        if (d.action === "route") {
          return { action: "route" as const, model: d.model!, lane: d.laneDecision?.action === "route" ? d.laneDecision.lane : ("volume" as const), degraded: d.level !== "horus", reason: d.reason };
        }
        if (d.action === "queue") {
          const waitMs = Math.max(0, Date.parse(d.waitUntil ?? "") - now());
          return { action: "queue" as const, waitUntil: d.waitUntil ?? "", waitMs, reason: d.reason };
        }
        return { action: "deny" as const, reason: d.reason };
      };
      let decision = decide();
      if (decision.action === "queue" && (!Number.isFinite(decision.waitMs) || decision.waitMs > PACE_WAIT_CEILING_MS)) {
        // A wait beyond the timer ceiling would collapse to ~1ms and
        // spawn into a spent window; deny by name with the reset.
        return {
          taskId: task.id, status: "denied",
          summary: `spawn denied: lane reset ${decision.waitUntil} is beyond the inline wait ceiling (${decision.reason})`,
          artifacts: [], tokensIn: 0, tokensOut: 0, costUsd: 0, ms: Date.now() - t0, cacheHit: false,
        };
      }
      if (decision.action === "queue") {
        // Wait-until-reset: sleep to the reset, then re-route once.
        // The window rolls inside the ledger; a still-queued spawn
        // after its reset is denied by name, never spun on.
        await (lr.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(decision.waitMs);
        decision = decide();
        if (decision.action === "queue") {
          return {
            taskId: task.id, status: "denied",
            summary: `spawn denied: lane window still spent after reset wait (${decision.reason})`,
            artifacts: [], tokensIn: 0, tokensOut: 0, costUsd: 0, ms: Date.now() - t0, cacheHit: false,
          };
        }
      }
      if (decision.action === "deny") {
        return {
          taskId: task.id, status: "denied",
          summary: `spawn denied by lane router: ${decision.reason}`,
          artifacts: [], tokensIn: 0, tokensOut: 0, costUsd: 0, ms: Date.now() - t0, cacheHit: false,
        };
      }
      routedModel = decision.model;
      if (decision.degraded) routeNote = ` [lane router: ${decision.reason}]`;
    }

    const profile = routedModel ? resolveRunHarness(routedModel).profile : task.model ? resolveRunHarness(task.model).profile : pickModelForRole(task.role);
    const model = routedModel ?? task.model ?? profile.id;
    const cap = task.budgetTokens ?? Math.min(profile.contextBudget, 80_000);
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
      // ROADMAP 509: reconcile base session usage with appended
      // subagent reports (spend session messages don't carry) exactly
      // once; totals, budget settle and the lane ledger all see the
      // reconciled figure — no invisible spend, no double count.
      const usage = reconcileUsage(outcome, outcome.appendedUsage, task.id, this.seenUsageReportIds);
      this.settleUsage(task.id, model, usage, outcome.tokensEstimated ?? false);
      return {
        taskId: task.id,
        status: "done",
        summary: compressReturn(outcome.text) + routeNote,
        artifacts: outcome.branch ? [`worktree:${outcome.branch}`] : [],
        tokensIn: usage.tokensIn,
        tokensOut: usage.tokensOut,
        costUsd: this.usageCost(model, usage),
        ...appendedFields(usage),
        ...(outcome.tokensEstimated ? { tokensEstimated: true } : {}),
        ...(outcome.toolCalls?.length ? { toolCalls: outcome.toolCalls } : {}),
        ms: Date.now() - t0,
        cacheHit: false,
        model,
        toolSubset: toolSubsetForRole(task.role).label,
        ...(routingRecord ? { level: routingRecord.level, routingId: routingRecord.id } : {}),
      };
    } catch (e) {
      // A subagent that spent tokens and then failed still spent
      // them: salvage any usage the error carries instead of
      // recording a clean zero (ROADMAP 509).
      const usage = usageFromError(e, task.id, this.seenUsageReportIds);
      this.settleUsage(task.id, model, usage, false);
      // Tool calls executed before the failure still happened (P11.2).
      const salvagedCalls = (e as { toolCalls?: unknown } | null)?.toolCalls;
      return {
        taskId: task.id,
        status: "error",
        summary: e instanceof Error ? e.message : String(e),
        artifacts: [],
        ...(Array.isArray(salvagedCalls) && salvagedCalls.length ? { toolCalls: salvagedCalls } : {}),
        tokensIn: usage.tokensIn,
        tokensOut: usage.tokensOut,
        costUsd: this.usageCost(model, usage),
        ...appendedFields(usage),
        ms: Date.now() - t0,
        cacheHit: false,
        model,
        toolSubset: toolSubsetForRole(task.role).label,
        ...(routingRecord ? { level: routingRecord.level, routingId: routingRecord.id } : {}),
      };
    } finally {
      release();
    }
  }
}

export function legionHandoffDirExists(dir: string): boolean {
  if (typeof dir !== "string" || !dir) return false;
  return existsSync(dir);
}

/** Result fields naming the appended (non-session) portion, when any. */
function appendedFields(usage: ReconciledUsage): Partial<SubagentResult> {
  if (!usage.reportsAppended && !usage.reportsIgnored) return {};
  return {
    appendedTokensIn: usage.appendedTokensIn,
    appendedTokensOut: usage.appendedTokensOut,
    usageReportsAppended: usage.reportsAppended,
    usageReportsIgnored: usage.reportsIgnored,
  };
}
