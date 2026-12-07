// bench/hybrid.ts — §18 hybrid benchmark (P7 M5).
//
// Four arms on IDENTICAL tasks with identical criteria (the tasks'
// own verify.ts, controls proven both ways first):
//
//   local-only          intelligence.mode=offline, memory off
//   cloud-only          intelligence.mode=cloud-only, memory off
//   hybrid              intelligence.mode=hybrid, memory off
//   hybrid+experience   intelligence.mode=hybrid, memory on
//
// Arms are REAL: each arm installs its provider-gateway policy
// (M2 choke point) and every scripted/live provider call passes
// assertProviderCallAllowed — the offline arm's cloud calls are
// denied by the gateway itself, counted as denied, never as
// external calls. Held-out discipline: tasks split deterministically
// into seed tasks (experience seeding ONLY) and eval tasks (all
// arms evaluated); the split is disjoint by construction and pinned
// by tests. Repeat-problem eval tasks share a failure-fingerprint
// category with seed tasks — the experience arm must resolve them
// from memory, the plain hybrid arm must spend cloud.
//
// Recorded lane (default): scripted fake providers (labelled
// recorded/scripted everywhere). The script models difficulty
// classes from task metadata (easy = local-solvable, medium =
// mentor-unlocked, hard = mentor-unlocked with extra retries, a
// deterministic share unsolvable). Solved tasks replay the
// reference solution (recorded-lane convention) and completion is
// decided by the real verifier — never by the script's claim.
// Live lane (--live, captain-fired): the real agent loop per arm
// with arm configs; tokens/cost from the usage ledger split by
// endpoint class, calls from lane-ledger deltas, completion by
// runVerify. Metrics per §18; local-execution share is MEASURED
// against the 80–95% design target, never assumed.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { estimateCost, loadUsage } from "../../../anubis/src/cost.ts";
import { loadRaConfig, type RaConfig } from "../../../anubis/src/config.ts";
import { assertProviderCallAllowed, clearProviderPolicy, installProviderPolicy, isPolicyDenial } from "../../../anubis/src/provider-gateway.ts";
import { runTaskAgent } from "../agent.ts";
import { ExperienceStore } from "../experience-store.ts";
import { endpointClassForModel, policyFromIntelligence, resolveIntelligence } from "../intelligence-config.ts";
import { RA_ROOT } from "../paths.ts";
import { BENCH_MAX_STEPS, BENCH_TOOLS, buildScaffold } from "./run.ts";
import { genericProfile } from "../harness/matrix.ts";
import {
  cleanupWorktree,
  copyTree,
  defaultTasksRoot,
  loadSuite,
  materialize,
  runControls,
  runVerify,
  type BenchSuite,
  type BenchTask,
  type ControlResult,
} from "./tasks.ts";

export type HybridArm = "local-only" | "cloud-only" | "hybrid" | "hybrid+experience";
export const HYBRID_ARMS: HybridArm[] = ["local-only", "cloud-only", "hybrid", "hybrid+experience"];

export interface ArmSpec {
  arm: HybridArm;
  mode: "offline" | "cloud-only" | "hybrid";
  memoryEnabled: boolean;
  description: string;
}

export const ARM_SPECS: Record<HybridArm, ArmSpec> = {
  "local-only": { arm: "local-only", mode: "offline", memoryEnabled: false, description: "OFFLINE gateway policy; cloud calls denied at the choke point" },
  "cloud-only": { arm: "cloud-only", mode: "cloud-only", memoryEnabled: false, description: "CLOUD-ONLY gateway policy; local calls denied at the choke point" },
  hybrid: { arm: "hybrid", mode: "hybrid", memoryEnabled: false, description: "HYBRID: local first, mentor escalation within budget, return to local" },
  "hybrid+experience": { arm: "hybrid+experience", mode: "hybrid", memoryEnabled: true, description: "HYBRID + experience retrieval before escalation (held-out seeded)" },
};

/** Scaffold context window the recorded lane measures utilization against (stated). */
export const HYBRID_CONTEXT_TOKENS = 32768;
const CLOUD_BASE = "https://recorded-cloud.invalid/v1";
const LOCAL_BASE = "http://localhost:11434/v1";

// ------------------------------------------------------------ task model

export interface TaskProfile {
  taskId: string;
  category: string;
  fingerprint: string;
  localSolvable: boolean;
  mentorUnlocks: boolean;
  unsolvable: boolean;
}

function hashCode(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

/** Deterministic scripted difficulty profile from task metadata (recorded lane). */
export function profileForTask(task: BenchTask): TaskProfile {
  const category = `${task.meta.suite}-${task.meta.difficulty}`;
  const unsolvable = task.meta.difficulty === "hard" && hashCode(task.meta.id) % 2 === 0;
  return {
    taskId: task.meta.id,
    category,
    fingerprint: `fp-${category}`,
    localSolvable: task.meta.difficulty === "easy",
    mentorUnlocks: !unsolvable,
    unsolvable,
  };
}

/**
 * Held-out split: sorted tasks, every 3rd (index % 3 == 0) seeds
 * experience; the rest are evaluated. Disjoint by construction.
 */
export function splitHeldOut(tasks: BenchTask[]): { seed: BenchTask[]; eval: BenchTask[] } {
  const sorted = [...tasks].sort((a, b) => `${a.meta.suite}/${a.meta.id}`.localeCompare(`${b.meta.suite}/${b.meta.id}`));
  const seed: BenchTask[] = [];
  const evalTasks: BenchTask[] = [];
  sorted.forEach((t, i) => (i % 3 === 0 ? seed : evalTasks).push(t));
  return { seed, eval: evalTasks };
}

export function loadHybridTasks(suite: BenchSuite | "all", cwd = RA_ROOT): BenchTask[] {
  const root = defaultTasksRoot(cwd);
  if (suite !== "all") return loadSuite(suite, root);
  const ownwork = existsSync(join(root, "ownwork")) ? loadSuite("ownwork", root) : [];
  return [...loadSuite("tb", root), ...loadSuite("pro", root), ...ownwork];
}

// ------------------------------------------------------------ arm config

/** The RA config an arm runs under (live lane + enforcement tests). */
export function armConfigFor(
  arm: HybridArm,
  base: RaConfig,
  opts: { localModel: string; cloudModel: string; verifyCommand: string; experiencePath: string },
): RaConfig {
  const spec = ARM_SPECS[arm];
  return {
    ...base,
    model: arm === "cloud-only" ? opts.cloudModel : opts.localModel,
    small_model: opts.localModel,
    capability_router: { ...base.capability_router, enabled: false },
    intelligence: {
      mode: spec.mode,
      tiers: {
        anubis: { model: opts.localModel },
        horus: { model: opts.localModel },
        thoth: { model: opts.cloudModel },
        ra: { model: opts.cloudModel },
      },
      cloud: { authorized: true },
      memory: { enabled: spec.memoryEnabled, path: opts.experiencePath },
      verification: { command: opts.verifyCommand },
      routing: { escalation_cooldown_steps: 0 },
    },
  } as RaConfig;
}

// ------------------------------------------------------------ rows/metrics

export interface HybridRow {
  arm: HybridArm;
  taskId: string;
  suite: BenchSuite;
  pass: boolean;
  localCalls: number;
  cloudCalls: number;
  /** Calls that actually reached an external endpoint (post-gateway). */
  externalCalls: number;
  /** Cloud attempts the gateway denied (offline arm evidence). */
  deniedCloud: number;
  tokensIn: number;
  tokensOut: number;
  cloudTokens: number;
  costUsd: number;
  wallMs: number;
  retries: number;
  memoryHit: boolean;
  memoryUseful: boolean;
  repeatProblem: boolean;
  contextUtilization: number;
  verifyError?: string;
}

export interface ArmMetrics {
  arm: HybridArm;
  tasks: number;
  verifiedCompletionRate: number;
  /** Share of eval tasks completed with zero cloud calls. */
  localOnlyCompletion: number;
  /** Share completed with >=1 cloud call. */
  cloudAssistedCompletion: number;
  /** localCalls / (localCalls + cloudCalls) — measured, vs the 80–95% target. */
  localExecutionShare: number;
  cloudCallsPerCompleted: number | null;
  cloudTokensPerCompleted: number | null;
  costPerCompletedUsd: number | null;
  meanWallMs: number;
  totalRetries: number;
  /** Tasks this arm fails that local-only passes. */
  regressions: number;
  /** Useful memory hits / hits (null when memory off or no hits). */
  memoryUsefulness: number | null;
  /** Repeat-problem tasks resolved without cloud / repeat tasks. */
  repeatedProblemResolution: number | null;
  meanContextUtilization: number;
  externalCalls: number;
  deniedCloud: number;
}

export function scoreHybridRows(rows: HybridRow[]): ArmMetrics[] {
  const baselinePass = new Set(rows.filter((r) => r.arm === "local-only" && r.pass).map((r) => r.taskId));
  return HYBRID_ARMS.filter((arm) => rows.some((r) => r.arm === arm)).map((arm) => {
    const rs = rows.filter((r) => r.arm === arm);
    const passed = rs.filter((r) => r.pass);
    const localCalls = rs.reduce((s, r) => s + r.localCalls, 0);
    const cloudCalls = rs.reduce((s, r) => s + r.cloudCalls, 0);
    const hits = rs.filter((r) => r.memoryHit);
    const repeats = rs.filter((r) => r.repeatProblem);
    return {
      arm,
      tasks: rs.length,
      verifiedCompletionRate: rs.length ? passed.length / rs.length : 0,
      localOnlyCompletion: rs.length ? passed.filter((r) => r.cloudCalls === 0).length / rs.length : 0,
      cloudAssistedCompletion: rs.length ? passed.filter((r) => r.cloudCalls > 0).length / rs.length : 0,
      localExecutionShare: localCalls + cloudCalls > 0 ? localCalls / (localCalls + cloudCalls) : 1,
      cloudCallsPerCompleted: passed.length ? cloudCalls / passed.length : null,
      cloudTokensPerCompleted: passed.length ? rs.reduce((s, r) => s + r.cloudTokens, 0) / passed.length : null,
      costPerCompletedUsd: passed.length ? rs.reduce((s, r) => s + r.costUsd, 0) / passed.length : null,
      meanWallMs: rs.length ? rs.reduce((s, r) => s + r.wallMs, 0) / rs.length : 0,
      totalRetries: rs.reduce((s, r) => s + r.retries, 0),
      regressions: rs.filter((r) => !r.pass && baselinePass.has(r.taskId)).length,
      memoryUsefulness: hits.length ? hits.filter((r) => r.memoryUseful).length / hits.length : null,
      repeatedProblemResolution: repeats.length ? repeats.filter((r) => r.pass && r.cloudCalls === 0).length / repeats.length : null,
      meanContextUtilization: rs.length ? rs.reduce((s, r) => s + r.contextUtilization, 0) / rs.length : 0,
      externalCalls: rs.reduce((s, r) => s + r.externalCalls, 0),
      deniedCloud: rs.reduce((s, r) => s + r.deniedCloud, 0),
    };
  });
}

export interface HybridSummary {
  runId: string;
  date: string;
  lane: "recorded" | "live";
  suite: string;
  localModel: string;
  cloudModel: string;
  scaffoldVersion: string;
  seedTaskIds: string[];
  evalTaskIds: string[];
  controls: ControlResult[];
  metrics: ArmMetrics[];
  rows: number;
  honesty: string[];
}

export function hybridRunId(now: Date): string {
  return "hybrid-" + now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

// ------------------------------------------------------- recorded lane

interface Counters {
  localCalls: number;
  cloudCalls: number;
  externalCalls: number;
  deniedCloud: number;
  tokensIn: number;
  tokensOut: number;
  cloudTokens: number;
  costUsd: number;
  wallMs: number;
  retries: number;
  memoryHit: boolean;
  memoryUseful: boolean;
}

function treeBytes(dir: string): number {
  let total = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) total += treeBytes(p);
    else if (e.isFile()) total += statSync(p).size;
  }
  return total;
}

/** Scripted fake providers behind the real M2 gateway choke point. */
class ScriptedProviders {
  readonly counters: Counters = {
    localCalls: 0, cloudCalls: 0, externalCalls: 0, deniedCloud: 0,
    tokensIn: 0, tokensOut: 0, cloudTokens: 0, costUsd: 0, wallMs: 0,
    retries: 0, memoryHit: false, memoryUseful: false,
  };
  constructor(
    private readonly localModel: string,
    private readonly cloudModel: string,
    private readonly promptTokens: number,
    private readonly solutionTokens: number,
  ) {}

  private wall(tokensOut: number): void {
    this.counters.wallMs += 120 + Math.ceil(tokensOut / 20);
  }

  /** Local model attempt. Returns true when this attempt solves. */
  localAttempt(solves: boolean): boolean {
    assertProviderCallAllowed({ baseURL: LOCAL_BASE, kind: "local", model: this.localModel, estTokensIn: this.promptTokens, estTokensOut: 256 });
    this.counters.localCalls++;
    this.counters.tokensIn += this.promptTokens;
    const out = solves ? this.solutionTokens : 180;
    this.counters.tokensOut += out;
    this.wall(out);
    return solves;
  }

  /** Cloud mentor call through the gateway. False when denied (counted, never external). */
  cloudMentor(): boolean {
    try {
      assertProviderCallAllowed({ baseURL: CLOUD_BASE, kind: "cloud", model: this.cloudModel, estTokensIn: 850, estTokensOut: 320, escalation: true });
    } catch (e) {
      if (isPolicyDenial(e)) {
        this.counters.deniedCloud++;
        return false;
      }
      throw e;
    }
    this.counters.externalCalls++;
    this.counters.cloudCalls++;
    this.counters.tokensIn += 850;
    this.counters.tokensOut += 320;
    this.counters.cloudTokens += 850 + 320;
    this.counters.costUsd += estimateCost(this.cloudModel, 850, 320);
    this.wall(320);
    return true;
  }

  /** Cloud model solves directly (cloud-only arm). */
  cloudSolve(solves: boolean): boolean {
    assertProviderCallAllowed({ baseURL: CLOUD_BASE, kind: "cloud", model: this.cloudModel, estTokensIn: this.promptTokens, estTokensOut: 1024 });
    this.counters.externalCalls++;
    this.counters.cloudCalls++;
    this.counters.tokensIn += this.promptTokens;
    const out = solves ? this.solutionTokens : 240;
    this.counters.tokensOut += out;
    this.counters.cloudTokens += this.promptTokens + out;
    this.counters.costUsd += estimateCost(this.cloudModel, this.promptTokens, out);
    this.wall(out);
    return solves;
  }
}

function installArmPolicy(arm: HybridArm, localModel: string, cloudModel: string): void {
  const cfg = armConfigFor(arm, { model: localModel } as RaConfig, {
    localModel, cloudModel, verifyCommand: "true", experiencePath: "/tmp/ra-hybrid-unused.jsonl",
  });
  installProviderPolicy(policyFromIntelligence(resolveIntelligence(cfg)));
}

async function runRecordedTask(
  arm: HybridArm,
  task: BenchTask,
  profile: TaskProfile,
  opts: { localModel: string; cloudModel: string; store: ExperienceStore | null; seededCategories: Set<string> },
): Promise<HybridRow> {
  const scaffold = buildScaffold(task, genericProfile());
  const promptTokens = Math.ceil((scaffold.system.length + scaffold.user.length) / 4);
  // Output tokens model the files the agent must produce
  // (meta.expectedFiles), not whole solution-tree bytes — ownwork
  // solutions are full-tree snapshots and would swamp the metric.
  const solutionBytes = task.meta.expectedFiles.reduce((sum, f) => {
    try {
      return sum + statSync(join(task.dir, "solution", f)).size;
    } catch {
      return sum;
    }
  }, 0);
  const solutionTokens = Math.ceil((solutionBytes > 0 ? solutionBytes : treeBytes(join(task.dir, "solution"))) / 4);
  const p = new ScriptedProviders(opts.localModel, opts.cloudModel, promptTokens, solutionTokens);
  const c = p.counters;
  const repeatProblem = !profile.localSolvable && opts.seededCategories.has(profile.category);
  let solved = false;

  if (arm === "cloud-only") {
    solved = p.cloudSolve(!profile.unsolvable);
    if (!solved) {
      c.retries++;
      solved = p.cloudSolve(false);
    }
  } else if (arm === "local-only") {
    if (profile.localSolvable) {
      solved = p.localAttempt(true);
    } else {
      p.localAttempt(false);
      c.retries++;
      p.localAttempt(false);
      c.retries++;
      p.localAttempt(false);
      // Escalation attempted; the OFFLINE gateway denies it by name.
      p.cloudMentor();
    }
  } else {
    // hybrid / hybrid+experience: local first.
    if (profile.localSolvable) {
      solved = p.localAttempt(true);
    } else {
      p.localAttempt(false);
      c.retries++;
      p.localAttempt(false);
      let unlocked = false;
      if (arm === "hybrid+experience" && opts.store) {
        const hits = opts.store.search({ fingerprint: profile.fingerprint, category: profile.category, text: task.instruction, limit: 3 })
          .filter((h) => h.record.memoryClass === "verified-solution" && h.score >= 0.3);
        if (hits.length) {
          c.memoryHit = true;
          unlocked = profile.mentorUnlocks;
          c.memoryUseful = unlocked;
        }
      }
      if (!unlocked) {
        unlocked = p.cloudMentor() && profile.mentorUnlocks;
      }
      if (unlocked) {
        solved = p.localAttempt(true);
        if (!solved && task.meta.difficulty === "hard") {
          c.retries++;
          solved = p.localAttempt(true);
        }
      } else {
        c.retries++;
        p.localAttempt(false);
      }
    }
  }

  // Recorded-lane convention: solved tasks replay the reference
  // solution; the REAL verifier decides completion either way.
  const worktree = materialize(task, "fixture");
  try {
    if (solved) {
      for (const e of readdirSync(worktree)) rmSync(join(worktree, e), { recursive: true, force: true });
      copyTree(join(task.dir, "solution"), worktree);
    }
    const verify = await runVerify(task, worktree);
    return {
      arm,
      taskId: task.meta.id,
      suite: task.meta.suite,
      pass: verify.pass,
      localCalls: c.localCalls,
      cloudCalls: c.cloudCalls,
      externalCalls: c.externalCalls,
      deniedCloud: c.deniedCloud,
      tokensIn: c.tokensIn,
      tokensOut: c.tokensOut,
      cloudTokens: c.cloudTokens,
      costUsd: c.costUsd,
      wallMs: c.wallMs,
      retries: c.retries,
      memoryHit: c.memoryHit,
      memoryUseful: c.memoryUseful,
      repeatProblem,
      contextUtilization: c.tokensIn / HYBRID_CONTEXT_TOKENS,
      ...(verify.error ? { verifyError: verify.error } : {}),
    };
  } finally {
    cleanupWorktree(worktree);
  }
}

export interface HybridRecordedOptions {
  suite?: BenchSuite | "all";
  localModel?: string;
  cloudModel?: string;
  cwd?: string;
  tasksRoot?: string;
  taskIds?: string[];
  /** Experience store path (default: temp under ~/.ra/bench/hybrid). */
  experiencePath?: string;
  writeArtifacts?: boolean;
  now?: () => Date;
}

export async function runHybridRecorded(opts: HybridRecordedOptions = {}): Promise<{ summary: HybridSummary; rows: HybridRow[] }> {
  const cwd = opts.cwd ?? RA_ROOT;
  const suite = opts.suite ?? "all";
  const localModel = opts.localModel ?? "recorded/local-horus";
  const cloudModel = opts.cloudModel ?? "anthropic/claude-sonnet-4-5";
  const all = loadHybridTasks(suite, cwd).filter((t) => !opts.taskIds?.length || opts.taskIds.includes(t.meta.id));
  if (!all.length) throw new Error("hybrid bench: no tasks selected");
  const { seed, eval: evalTasks } = splitHeldOut(all);
  const controls = await runControls(all);
  const bad = controls.filter((c) => !c.ok);
  if (bad.length) throw new Error(`hybrid bench: verifier controls failed for ${bad.map((b) => b.taskId).join(", ")} — broken tasks never score`);

  // Experience seeding: seed tasks ONLY, through the hybrid flow,
  // recorded into a real ExperienceStore (verified outcomes only).
  const expPath = opts.experiencePath ?? join(homedir(), ".ra", "bench", "hybrid-experience.jsonl");
  mkdirSync(join(expPath, ".."), { recursive: true });
  rmSync(expPath, { force: true });
  const store = new ExperienceStore(expPath);
  const seededCategories = new Set<string>();
  installArmPolicy("hybrid", localModel, cloudModel);
  for (const task of seed) {
    const profile = profileForTask(task);
    const row = await runRecordedTask("hybrid", task, profile, { localModel, cloudModel, store: null, seededCategories });
    if (row.pass) {
      store.recordVerified({
        problemCategory: profile.category,
        description: `${task.meta.title} (${profile.category} repeat-problem class)`,
        fingerprint: profile.fingerprint,
        fingerprintClass: profile.category,
        rootCause: `scripted recorded lane: ${profile.category} stall class`,
        failedStrategies: ["local attempt (scripted)"],
        successfulStrategy: `mentor-guided local implementation for ${profile.category}`,
        verifiedSolution: `reference solution verified by ${task.meta.id} verify.ts (recorded lane)`,
        testProcedure: `bun verify.ts (${task.meta.id})`,
        modelUsed: localModel,
        evidenceRefs: [`hybrid-seed:${task.meta.id}`],
        verification: { testsPassed: true, method: "command", detail: "recorded-lane verifier passed on replayed solution" },
        provenance: { source: "hybrid-bench-seed-recorded", taskSummary: task.meta.id, model: localModel },
      });
      seededCategories.add(profile.category);
    }
  }

  const rows: HybridRow[] = [];
  try {
    for (const arm of HYBRID_ARMS) {
      installArmPolicy(arm, localModel, cloudModel);
      for (const task of evalTasks) {
        rows.push(await runRecordedTask(arm, task, profileForTask(task), {
          localModel, cloudModel,
          store: arm === "hybrid+experience" ? store : null,
          seededCategories,
        }));
      }
    }
  } finally {
    clearProviderPolicy();
  }

  const now = (opts.now ?? (() => new Date()))();
  const summary: HybridSummary = {
    runId: hybridRunId(now),
    date: now.toISOString().slice(0, 10),
    lane: "recorded",
    suite,
    localModel,
    cloudModel,
    scaffoldVersion: "ra-bench-scaffold-v1",
    seedTaskIds: seed.map((t) => t.meta.id),
    evalTaskIds: evalTasks.map((t) => t.meta.id),
    controls,
    metrics: scoreHybridRows(rows),
    rows: rows.length,
    honesty: [
      "recorded lane: scripted fake providers behind the real M2 gateway choke point (arm enforcement is real; model behaviour is scripted by difficulty class)",
      "completion decided by each task's real verify.ts after recorded solution replay; controls proven both ways",
      "tokens are chars/4 estimates; cost uses the price table for the named cloud model; wall time uses the recorded-lane model (120ms + out/20 per call)",
      "held-out: experience seeded only from seed tasks; eval tasks disjoint (pinned by tests)",
      "local-execution share measured from call counters; 80–95% is the design target, not a claim",
      "regressions in the recorded lane are 0 by script construction; the live lane measures real regressions",
    ],
  };
  if (opts.writeArtifacts ?? true) writeHybridArtifacts(summary, rows, cwd);
  return { summary, rows };
}

export function hybridRunsDir(cwd = RA_ROOT): string {
  return join(cwd, "benchmarks", "runs");
}

export function writeHybridArtifacts(summary: HybridSummary, rows: HybridRow[], cwd = RA_ROOT): { summaryPath: string; rowsPath: string } {
  const dir = hybridRunsDir(cwd);
  mkdirSync(dir, { recursive: true });
  const summaryPath = join(dir, `${summary.runId}-summary.json`);
  const rowsPath = join(dir, `${summary.runId}.jsonl`);
  writeFileSync(summaryPath, JSON.stringify(summary, null, 2), "utf-8");
  writeFileSync(rowsPath, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf-8");
  writeFileSync(join(dir, "hybrid-summary-latest.json"), JSON.stringify(summary, null, 2), "utf-8");
  return { summaryPath, rowsPath };
}

export function loadLatestHybridSummary(cwd = RA_ROOT): HybridSummary | null {
  const path = join(hybridRunsDir(cwd), "hybrid-summary-latest.json");
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as HybridSummary;
  } catch {
    return null;
  }
}

export function formatHybridSummary(summary: HybridSummary): string {
  const lines: string[] = [];
  lines.push(`Hybrid bench (§18) — ${summary.lane} lane · suite ${summary.suite} · local ${summary.localModel} · cloud ${summary.cloudModel} · ${summary.runId}`);
  lines.push(`held-out split: ${summary.seedTaskIds.length} seed tasks (experience seeding only) · ${summary.evalTaskIds.length} eval tasks · controls ${summary.controls.filter((c) => c.ok).length}/${summary.controls.length} ok`);
  lines.push("");
  lines.push("arm | verified | local-only | cloud-assisted | local-exec share | cloud calls/done | cloud tok/done | cost/done | mean wall | retries | regressions | memory useful | repeat resolved | ctx util");
  for (const m of summary.metrics) {
    lines.push([
      m.arm,
      m.verifiedCompletionRate.toFixed(3),
      m.localOnlyCompletion.toFixed(3),
      m.cloudAssistedCompletion.toFixed(3),
      m.localExecutionShare.toFixed(3),
      m.cloudCallsPerCompleted?.toFixed(2) ?? "—",
      m.cloudTokensPerCompleted != null ? Math.round(m.cloudTokensPerCompleted).toLocaleString() : "—",
      m.costPerCompletedUsd != null ? `$${m.costPerCompletedUsd.toFixed(4)}` : "—",
      `${Math.round(m.meanWallMs)}ms`,
      String(m.totalRetries),
      String(m.regressions),
      m.memoryUsefulness != null ? m.memoryUsefulness.toFixed(3) : "n/a",
      m.repeatedProblemResolution != null ? m.repeatedProblemResolution.toFixed(3) : "n/a",
      m.meanContextUtilization.toFixed(3),
    ].join(" | "));
  }
  lines.push("");
  for (const h of summary.honesty) lines.push(`honesty: ${h}`);
  return lines.join("\n");
}

// ----------------------------------------------------------- live lane

export interface HybridLiveOptions {
  suite?: BenchSuite | "all";
  localModel: string;
  cloudModel: string;
  cwd?: string;
  config?: RaConfig;
  env?: Record<string, string>;
  taskIds?: string[];
  writeArtifacts?: boolean;
  now?: () => Date;
}

/**
 * Live hybrid bench (captain-fired): the real agent loop per arm.
 * Completion by runVerify; tokens split by endpoint class from the
 * usage ledger; cloud calls = mentor escalations + cloud-primary
 * calls (lane request deltas). Never run by the M5 crew (no token).
 */
export async function runHybridLive(opts: HybridLiveOptions): Promise<{ summary: HybridSummary; rows: HybridRow[] }> {
  const cwd = opts.cwd ?? RA_ROOT;
  const suite = opts.suite ?? "all";
  const baseConfig = opts.config ?? loadRaConfig(join(RA_ROOT, "anubis"));
  const env = opts.env ?? {};
  const all = loadHybridTasks(suite, cwd).filter((t) => !opts.taskIds?.length || opts.taskIds.includes(t.meta.id));
  if (!all.length) throw new Error("hybrid bench: no tasks selected");
  const { seed, eval: evalTasks } = splitHeldOut(all);
  const controls = await runControls(all);
  const bad = controls.filter((c) => !c.ok);
  if (bad.length) throw new Error(`hybrid bench: verifier controls failed for ${bad.map((b) => b.taskId).join(", ")}`);

  const expPath = join(homedir(), ".ra", "bench", "hybrid-live-experience.jsonl");
  mkdirSync(join(expPath, ".."), { recursive: true });
  rmSync(expPath, { force: true });
  const store = new ExperienceStore(expPath);
  const seededCategories = new Set<string>();

  const runLiveTask = async (arm: HybridArm, task: BenchTask, phase: "seed" | "eval"): Promise<HybridRow> => {
    const worktree = materialize(task, "fixture");
    const verifyCommand = `bun ${join(task.dir, "verify.ts")} .`;
    const cfg = armConfigFor(arm, baseConfig, { localModel: opts.localModel, cloudModel: opts.cloudModel, verifyCommand, experiencePath: expPath });
    const scaffold = buildScaffold(task, genericProfile());
    const before = loadUsage();
    const t0 = Date.now();
    let mentorCalls = 0;
    let memoryHits = 0;
    let failureCount = 0;
    try {
      const result = await runTaskAgent("ptah", scaffold.user, cfg, {
        cwd: worktree,
        capabilities: { tools: new Set(BENCH_TOOLS), readOnly: false, bashLayers: [{ rules: [], fallback: "allow" as const }] },
      } as Parameters<typeof runTaskAgent>[3], { RA_CHAT_TIMEOUT_MS: "600000", ...env }, {
        maxSteps: BENCH_MAX_STEPS,
        harnessProfileId: "generic",
        experienceStore: arm === "hybrid+experience" || phase === "seed" ? store : undefined,
      });
      mentorCalls = result.mentorEscalations?.length ?? 0;
      memoryHits = result.memoryHits?.length ?? 0;
      failureCount = (result.failureFingerprints ?? []).reduce((s, f) => s + f.count, 0);
    } catch {
      // Failed cells still consumed tokens; usage delta below records them.
    }
    const wallMs = Date.now() - t0;
    const after = loadUsage();
    let tokensIn = 0;
    let tokensOut = 0;
    let cloudTokens = 0;
    let costUsd = 0;
    let localCalls = 0;
    let cloudCalls = mentorCalls;
    for (const [m, u] of Object.entries(after)) {
      const prev = before[m];
      const inD = u.inputTokens - (prev?.inputTokens ?? 0);
      const outD = u.outputTokens - (prev?.outputTokens ?? 0);
      if (inD <= 0 && outD <= 0) continue;
      tokensIn += inD;
      tokensOut += outD;
      costUsd += estimateCost(m, inD, outD);
      if (endpointClassForModel(m, cfg) === "external") {
        cloudTokens += inD + outD;
        if (arm === "cloud-only") cloudCalls++;
      } else {
        localCalls++;
      }
    }
    if (arm !== "cloud-only" && localCalls === 0 && tokensIn > 0) localCalls = 1;
    const verify = await runVerify(task, worktree);
    const profile = profileForTask(task);
    const row: HybridRow = {
      arm,
      taskId: task.meta.id,
      suite: task.meta.suite,
      pass: verify.pass,
      localCalls,
      cloudCalls,
      externalCalls: cloudCalls,
      deniedCloud: 0,
      tokensIn,
      tokensOut,
      cloudTokens,
      costUsd,
      wallMs,
      retries: failureCount,
      memoryHit: memoryHits > 0,
      memoryUseful: memoryHits > 0 && verify.pass,
      repeatProblem: !profile.localSolvable && seededCategories.has(profile.category),
      contextUtilization: tokensIn / HYBRID_CONTEXT_TOKENS,
      ...(verify.error ? { verifyError: verify.error } : {}),
    };
    cleanupWorktree(worktree);
    return row;
  };

  for (const task of seed) {
    const row = await runLiveTask("hybrid", task, "seed");
    if (row.pass) seededCategories.add(profileForTask(task).category);
  }
  const rows: HybridRow[] = [];
  for (const arm of HYBRID_ARMS) {
    for (const task of evalTasks) rows.push(await runLiveTask(arm, task, "eval"));
  }
  const now = (opts.now ?? (() => new Date()))();
  const summary: HybridSummary = {
    runId: hybridRunId(now),
    date: now.toISOString().slice(0, 10),
    lane: "live",
    suite,
    localModel: opts.localModel,
    cloudModel: opts.cloudModel,
    scaffoldVersion: "ra-bench-scaffold-v1",
    seedTaskIds: seed.map((t) => t.meta.id),
    evalTaskIds: evalTasks.map((t) => t.meta.id),
    controls,
    metrics: scoreHybridRows(rows),
    rows: rows.length,
    honesty: [
      "live lane: real agent loop per arm; arm configs differ only in intelligence.mode + memory.enabled",
      "completion by each task's real verify.ts; controls proven both ways",
      "tokens/cost from the usage ledger split by endpoint class; cloud calls = mentor escalations (+ cloud-primary model deltas in cloud-only)",
      "held-out: experience seeded only from seed tasks; eval tasks disjoint",
      "local-execution share measured from call counters; 80–95% is the design target, not a claim",
    ],
  };
  if (opts.writeArtifacts ?? true) writeHybridArtifacts(summary, rows, cwd);
  return { summary, rows };
}

// --------------------------------------------------------------- plan

export interface HybridPlan {
  suite: string;
  arms: ArmSpec[];
  seedTaskIds: string[];
  evalTaskIds: string[];
  cells: number;
  estTokensPerArm: number;
  note: string;
}

export function buildHybridPlan(suite: BenchSuite | "all" = "all", cwd = RA_ROOT): HybridPlan {
  const tasks = loadHybridTasks(suite, cwd);
  const { seed, eval: evalTasks } = splitHeldOut(tasks);
  const estPerTask = 6000;
  return {
    suite,
    arms: HYBRID_ARMS.map((a) => ARM_SPECS[a]),
    seedTaskIds: seed.map((t) => t.meta.id),
    evalTaskIds: evalTasks.map((t) => t.meta.id),
    cells: HYBRID_ARMS.length * evalTasks.length,
    estTokensPerArm: estPerTask * evalTasks.length,
    note: "identical tasks + verifiers per arm; arms differ only in intelligence.mode + memory.enabled, enforced at the provider gateway. Recorded lane is scripted (labelled); live lane needs --local-model + --cloud-model and the gateway token in env.",
  };
}

export function formatHybridPlan(plan: HybridPlan): string {
  const lines = [
    `Hybrid bench plan (§18) — suite ${plan.suite}: ${plan.cells} cells (4 arms × ${plan.evalTaskIds.length} eval tasks), est ~${plan.estTokensPerArm.toLocaleString()} tokens/arm`,
    `held-out split: seed [${plan.seedTaskIds.join(", ")}]`,
    `eval: [${plan.evalTaskIds.join(", ")}]`,
    "arms:",
    ...plan.arms.map((a) => `  ${a.arm}: mode=${a.mode} memory=${a.memoryEnabled ? "on" : "off"} — ${a.description}`),
    plan.note,
    "recorded: ra bench hybrid run --suite all",
    "live (captain): ra bench hybrid run --suite all --live --local-model <local-id> --cloud-model <cloud-id>",
  ];
  return lines.join("\n");
}
