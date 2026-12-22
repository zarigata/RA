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

import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { readDirNamesBounded, readDirNamesOrRefuse } from "../server/bounded-dir.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { estimateCost, loadUsage } from "../../../anubis/src/cost.ts";
import { ConfigError, loadRaConfig, type RaConfig } from "../../../anubis/src/config.ts";
import { loadEnv } from "../../../anubis/src/env.ts";
import { isProviderError, classifyProviderError } from "../../../anubis/src/provider-error.ts";
import { assertProviderCallAllowed, clearProviderPolicy, installProviderPolicy, isPolicyDenial, type EndpointClass } from "../../../anubis/src/provider-gateway.ts";
import { runTaskAgent } from "../agent.ts";
import { ExperienceStore } from "../experience-store.ts";
import { endpointClassForModel, policyFromIntelligence, resolveIntelligence } from "../intelligence-config.ts";
import { RA_ROOT } from "../paths.ts";
import { BENCH_MAX_STEPS, BENCH_META_MAX_BYTES, BENCH_ROWS_MAX_BYTES, BENCH_SUMMARY_MAX_BYTES, BENCH_TOOLS, buildScaffold } from "./run.ts";
import { readJsonFileBounded, readTextFileBounded } from "../server/bounded-json.ts";

/** PROVISIONAL per-dir scan cap (W1-m): worktree wipe + runs-dir
 *  summary scan refuse a truncated subset by name — a partial wipe
 *  overlays stale files, a partial runs scan can present a stale
 *  run as latest. */
export const HYBRID_DIR_SCAN_MAX = 4096;
import { genericProfile } from "../harness/matrix.ts";
import {
  cleanupWorktree,
  copyTree,
  treeBytes,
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
  opts: {
    localModel: string;
    cloudModel: string;
    verifyCommand: string;
    experiencePath: string;
    /**
     * Endpoint class designated for the local model. "local" marks a
     * self-hosted model behind a remote gateway as local-class
     * (local-class-via-gateway — bytes still leave the machine to the
     * operator's gateway; never true-local). Absent = URL-derived.
     */
    localEndpointClass?: EndpointClass;
  },
): RaConfig {
  const spec = ARM_SPECS[arm];
  const primary = arm === "cloud-only" ? opts.cloudModel : opts.localModel;
  // P7 live-lane fix (2026-12-07): pin EVERY model slot the runner
  // consults, like bench/run.ts liveLane. The base config's active
  // profile contributes agent.ptah.model + tier_models, and
  // resolveRoleModel prefers agent.ptah.model over config.model — the
  // unpinned arm config silently ran the profile's ollama-cloud model
  // in every arm (ProviderError: OLLAMA_API_KEY not set, swallowed by
  // a bare catch into 60 zero-token rows).
  const cfg = {
    ...base,
    model: primary,
    // Small-model helpers (compaction, classification) ride the arm's
    // own side: local in local/hybrid arms, cloud in cloud-only (a
    // local helper call there would be gateway-denied by design).
    small_model: primary,
    agent: { ...base.agent, ptah: { model: primary } },
    capability_router: { ...base.capability_router, enabled: false },
    intelligence: {
      mode: spec.mode,
      tiers: {
        anubis: { model: opts.localModel, ...(opts.localEndpointClass ? { endpoint_class: opts.localEndpointClass } : {}) },
        horus: { model: opts.localModel, ...(opts.localEndpointClass ? { endpoint_class: opts.localEndpointClass } : {}) },
        thoth: { model: opts.cloudModel },
        ra: { model: opts.cloudModel },
      },
      cloud: { authorized: true },
      memory: { enabled: spec.memoryEnabled, path: opts.experiencePath },
      verification: { command: opts.verifyCommand },
      routing: { escalation_cooldown_steps: 0 },
    },
  } as RaConfig;
  (cfg as RaConfig & { tier_models?: Record<string, string> }).tier_models = {
    meta: primary,
    light: primary,
    heavy: primary,
    code: primary,
  };
  return cfg;
}

// ------------------------------------------------------------ rows/metrics

export type CellErrorClass = "policy-denial" | "provider" | "config" | "other";

export interface CellError {
  class: CellErrorClass;
  message: string;
}

/**
 * Classify a live-cell failure for the row. RA's error-visibility
 * law: a failed cell records WHY — policy denial, provider failure,
 * config error, or other — never a silent zero-token row (the
 * 2026-12-07 live run's 60 silent cells are the defect this fixes).
 */
export function classifyCellError(e: unknown): CellError {
  const message = (e instanceof Error ? e.message : String(e)).slice(0, 300);
  if (isPolicyDenial(e)) return { class: "policy-denial", message };
  if (e instanceof ConfigError) return { class: "config", message };
  if (isProviderError(e) || classifyProviderError(e) !== undefined) return { class: "provider", message };
  return { class: "other", message };
}

export interface HybridRow {
  arm: HybridArm;
  taskId: string;
  suite: BenchSuite;
  /** seed = experience-seeding cell; eval = scored cell (absent = eval, pre-resume rows). */
  phase?: "seed" | "eval";
  pass: boolean;
  /** Why the cell failed to run/complete (live lane; absent = ran clean). */
  cellError?: CellError;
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
  /** Live-cell failure classes in this arm (empty = every cell ran). */
  cellErrors: Partial<Record<CellErrorClass, number>>;
  /** First cell error message in this arm (named, never silent). */
  firstCellError?: string;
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
      cellErrors: rs.reduce<Partial<Record<CellErrorClass, number>>>((acc, r) => {
        if (r.cellError) acc[r.cellError.class] = (acc[r.cellError.class] ?? 0) + 1;
        return acc;
      }, {}),
      ...(rs.find((r) => r.cellError) ? { firstCellError: rs.find((r) => r.cellError)!.cellError!.message } : {}),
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
  /** Endpoint class designated for the local model ("url-derived" = gateway URL rule). */
  localEndpointClass: EndpointClass | "url-derived";
  scaffoldVersion: string;
  seedTaskIds: string[];
  evalTaskIds: string[];
  controls: ControlResult[];
  metrics: ArmMetrics[];
  rows: number;
  honesty: string[];
  /** True when fewer than totalCells eval rows are checkpointed (resumable, never a full measurement). */
  partial?: boolean;
  /** Eval cells checkpointed so far. */
  completedCells?: number;
  /** Eval cells in the full run (4 arms × eval tasks). */
  totalCells?: number;
  /** Seed cells checkpointed so far. */
  completedSeedCells?: number;
  /** True when this run was completed via --resume after an interruption. */
  resumed?: boolean;
}

/** Resume refused: missing meta sidecar or config mismatch (named, never silent). */
export class HybridResumeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HybridResumeError";
  }
}

/**
 * Test hook simulating a mid-run kill (VM reboot): thrown after N
 * newly checkpointed cells. Checkpointed rows survive; no summary
 * is written — exactly like a real kill.
 */
export class HybridAbortError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HybridAbortError";
  }
}

/** Run configuration sidecar, written before the first cell runs. */
export interface HybridRunMeta {
  runId: string;
  lane: "recorded" | "live";
  suite: string;
  localModel: string;
  cloudModel: string;
  localEndpointClass: EndpointClass | "url-derived";
  scaffoldVersion: string;
  seedTaskIds: string[];
  evalTaskIds: string[];
  controls: ControlResult[];
  startedAt: string;
}

export function hybridCellKey(phase: "seed" | "eval", arm: HybridArm, taskId: string): string {
  return `${phase}|${arm}|${taskId}`;
}

export function hybridMetaPath(runId: string, runsDir: string): string {
  return join(runsDir, `${runId}-meta.json`);
}

export function hybridRowsPath(runId: string, runsDir: string): string {
  return join(runsDir, `${runId}.jsonl`);
}

export function loadHybridMeta(runId: string, runsDir: string): HybridRunMeta | null {
  // W1-m residual: bounded like bench meta; oversize/non-file = null.
  const r = readJsonFileBounded(hybridMetaPath(runId, runsDir), BENCH_META_MAX_BYTES);
  return r.ok ? (r.value as HybridRunMeta) : null;
}

/**
 * Checkpointed rows for a run. Torn trailing lines (kill mid-write)
 * are skipped — the cell simply re-runs on resume.
 */
export function loadHybridRows(runId: string, runsDir: string): HybridRow[] {
  const path = hybridRowsPath(runId, runsDir);
  const bounded = readTextFileBounded(path, BENCH_ROWS_MAX_BYTES);
  if (!bounded.ok && bounded.reason === "missing") return [];
  if (!bounded.ok) {
    throw new Error(
      `hybrid rows ${path}: ${bounded.reason === "too_large" ? `too large (${bounded.size} bytes, cap ${BENCH_ROWS_MAX_BYTES})` : "not a readable file"} — refusing to treat checkpointed rows as empty (fix: inspect/move the file, then resume)`,
    );
  }
  const rows: HybridRow[] = [];
  for (const line of bounded.text.split("\n")) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line) as HybridRow);
    } catch {
      // torn write from a kill: skip, the cell re-runs on resume
    }
  }
  return rows;
}

/** Append one completed cell row and fsync — a reboot loses at most the in-flight cell. */
export function appendHybridRow(runId: string, runsDir: string, row: HybridRow): void {
  mkdirSync(runsDir, { recursive: true });
  const fd = openSync(hybridRowsPath(runId, runsDir), "a");
  try {
    writeSync(fd, JSON.stringify(row) + "\n");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function hybridHonesty(meta: HybridRunMeta): string[] {
  if (meta.lane === "recorded") {
    return [
      "recorded lane: scripted fake providers behind the real M2 gateway choke point (arm enforcement is real; model behaviour is scripted by difficulty class)",
      "completion decided by each task's real verify.ts after recorded solution replay; controls proven both ways",
      "tokens are chars/4 estimates; cost uses the price table for the named cloud model; wall time uses the recorded-lane model (120ms + out/20 per call)",
      "held-out: experience seeded only from seed tasks; eval tasks disjoint (pinned by tests)",
      "local-execution share measured from call counters; 80–95% is the design target, not a claim",
      "regressions in the recorded lane are 0 by script construction; the live lane measures real regressions",
    ];
  }
  return [
    "live lane: real agent loop per arm; arm configs differ only in intelligence.mode + memory.enabled (model slots pinned per arm: agent.ptah, tier_models, small_model)",
    "completion by each task's real verify.ts; controls proven both ways",
    "tokens/cost from the usage ledger split by endpoint class; call counts approximate — local/cloud calls derived from usage-ledger model deltas + mentor escalation count (the ledger stores tokens, not request counts)",
    "cell failures record cellError by class (policy-denial/provider/config/other); a zero-token row without a cellError means the model ran and produced nothing measurable",
    ...(meta.localEndpointClass === "local"
      ? ["local model is local-class-via-gateway: self-hosted behind a remote gateway, designated local-class by explicit override — bytes leave the machine to the operator's gateway; not true-local, and OFFLINE-arm results must be read with that label"]
      : ["endpoint classes are URL-derived at the gateway (loopback/LAN = local, everything else external)"]),
    "held-out: experience seeded only from seed tasks; eval tasks disjoint",
    "local-execution share measured from call counters; 80–95% is the design target, not a claim",
  ];
}

/** Summary computed from meta + checkpointed rows (on demand; partial-aware). */
export function buildHybridSummary(meta: HybridRunMeta, rows: HybridRow[], opts: { resumed?: boolean } = {}): HybridSummary {
  const evalRows = rows.filter((r) => (r.phase ?? "eval") === "eval");
  const seedRows = rows.filter((r) => r.phase === "seed");
  const totalCells = HYBRID_ARMS.length * meta.evalTaskIds.length;
  const partial = evalRows.length < totalCells || seedRows.length < meta.seedTaskIds.length;
  const honesty = hybridHonesty(meta);
  if (partial) {
    honesty.unshift(
      `PARTIAL run: ${evalRows.length}/${totalCells} eval cells + ${seedRows.length}/${meta.seedTaskIds.length} seed cells checkpointed — metrics cover completed cells only; resume with: ra bench hybrid run --resume ${meta.runId}${meta.lane === "live" ? " --live" : ""}`,
    );
  }
  if (opts.resumed) {
    honesty.push("run completed via --resume after an interruption; checkpointed cells were not re-run (seed experience replayed deterministically / store dedupe-reinforced)");
  }
  return {
    runId: meta.runId,
    date: meta.startedAt.slice(0, 10),
    lane: meta.lane,
    suite: meta.suite,
    localModel: meta.localModel,
    cloudModel: meta.cloudModel,
    localEndpointClass: meta.localEndpointClass,
    scaffoldVersion: meta.scaffoldVersion,
    seedTaskIds: meta.seedTaskIds,
    evalTaskIds: meta.evalTaskIds,
    controls: meta.controls,
    metrics: scoreHybridRows(evalRows),
    rows: evalRows.length,
    honesty,
    partial,
    completedCells: evalRows.length,
    totalCells,
    completedSeedCells: seedRows.length,
    ...(opts.resumed ? { resumed: true } : {}),
  };
}

export function hybridRunId(now: Date): string {
  return "hybrid-" + now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

// ------------------------------------------------- checkpoint / resume

export interface HybridRunOptions {
  /** Resume an interrupted run by id (meta sidecar is authoritative). */
  resume?: string;
  /** Explicit run id for a fresh run (default: timestamped). */
  runId?: string;
  /** Runs directory override (default: <cwd>/benchmarks/runs). */
  runsDir?: string;
  /** Test hook: throw HybridAbortError after N newly checkpointed cells. */
  abortAfterCells?: number;
}

interface PreparedHybridRun {
  meta: HybridRunMeta;
  seed: BenchTask[];
  evalTasks: BenchTask[];
  runsDir: string;
  /** Rows already checkpointed (resume), keyed by hybridCellKey. */
  done: Map<string, HybridRow>;
  resumed: boolean;
  checkpoint: (row: HybridRow) => void;
  allRows: () => HybridRow[];
}

async function prepareHybridRun(
  lane: "recorded" | "live",
  req: {
    suite: BenchSuite | "all";
    localModel: string;
    cloudModel: string;
    localEndpointClass?: EndpointClass;
    cwd: string;
    taskIds?: string[];
    writeArtifacts: boolean;
    now: () => Date;
  } & HybridRunOptions,
): Promise<PreparedHybridRun> {
  const runsDir = req.runsDir ?? hybridRunsDir(req.cwd);
  const all = loadHybridTasks(req.suite, req.cwd).filter((t) => !req.taskIds?.length || req.taskIds.includes(t.meta.id));
  if (!all.length) throw new Error("hybrid bench: no tasks selected");
  const { seed, eval: evalTasks } = splitHeldOut(all);

  let meta: HybridRunMeta;
  let resumed = false;
  if (req.resume) {
    const loaded = loadHybridMeta(req.resume, runsDir);
    if (!loaded) {
      throw new HybridResumeError(`cannot resume ${req.resume}: no meta sidecar at ${hybridMetaPath(req.resume, runsDir)} (run never started checkpointing, or wrong --cwd/--runs-dir)`);
    }
    meta = loaded;
    resumed = true;
    const mismatch = (field: string, metaVal: string, reqVal: string) => {
      throw new HybridResumeError(`hybrid resume config mismatch: ${field} meta=${metaVal} requested=${reqVal} — resume runs the meta config; start a fresh run for a different config`);
    };
    if (meta.lane !== lane) mismatch("lane", meta.lane, lane);
    if (meta.suite !== req.suite) mismatch("suite", meta.suite, req.suite);
    if (meta.localModel !== req.localModel) mismatch("localModel", meta.localModel, req.localModel);
    if (meta.cloudModel !== req.cloudModel) mismatch("cloudModel", meta.cloudModel, req.cloudModel);
    const reqClass = req.localEndpointClass ?? "url-derived";
    if (meta.localEndpointClass !== reqClass) mismatch("localEndpointClass", meta.localEndpointClass, reqClass);
    const seedIds = seed.map((t) => t.meta.id).join(",");
    const evalIds = evalTasks.map((t) => t.meta.id).join(",");
    if (seedIds !== meta.seedTaskIds.join(",") || evalIds !== meta.evalTaskIds.join(",")) {
      throw new HybridResumeError(`hybrid resume config mismatch: held-out split changed (meta seed=[${meta.seedTaskIds.join(",")}] eval=[${meta.evalTaskIds.join(",")}]; current seed=[${seedIds}] eval=[${evalIds}]) — task set changed since the run started`);
    }
  } else {
    const controls = await runControls(all);
    const bad = controls.filter((c) => !c.ok);
    if (bad.length) throw new Error(`hybrid bench: verifier controls failed for ${bad.map((b) => b.taskId).join(", ")} — broken tasks never score`);
    const now = req.now();
    meta = {
      runId: req.runId ?? hybridRunId(now),
      lane,
      suite: req.suite,
      localModel: req.localModel,
      cloudModel: req.cloudModel,
      localEndpointClass: req.localEndpointClass ?? "url-derived",
      scaffoldVersion: "ra-bench-scaffold-v1",
      seedTaskIds: seed.map((t) => t.meta.id),
      evalTaskIds: evalTasks.map((t) => t.meta.id),
      controls,
      startedAt: now.toISOString(),
    };
    if (req.writeArtifacts) {
      if (loadHybridMeta(meta.runId, runsDir)) {
        throw new HybridResumeError(`run ${meta.runId} already exists — resume it with --resume ${meta.runId} or start a fresh run`);
      }
      mkdirSync(runsDir, { recursive: true });
      writeFileSync(hybridMetaPath(meta.runId, runsDir), JSON.stringify(meta, null, 2), "utf-8");
      writeFileSync(hybridRowsPath(meta.runId, runsDir), "", "utf-8");
    }
  }

  const done = new Map<string, HybridRow>();
  if (req.writeArtifacts) {
    for (const row of loadHybridRows(meta.runId, runsDir)) {
      done.set(hybridCellKey(row.phase ?? "eval", row.arm, row.taskId), row);
    }
  }
  let newCells = 0;
  const checkpoint = (row: HybridRow) => {
    done.set(hybridCellKey(row.phase ?? "eval", row.arm, row.taskId), row);
    if (req.writeArtifacts) appendHybridRow(meta.runId, runsDir, row);
    newCells++;
    if (req.abortAfterCells !== undefined && newCells >= req.abortAfterCells) {
      throw new HybridAbortError(`hybrid bench aborted after ${newCells} checkpointed cells (kill simulation) — resume with --resume ${meta.runId}`);
    }
  };
  return {
    meta,
    seed,
    evalTasks,
    runsDir,
    done,
    resumed,
    checkpoint,
    allRows: () => [...done.values()],
  };
}

function finishHybridRun(prep: PreparedHybridRun, writeArtifacts: boolean): { summary: HybridSummary; rows: HybridRow[] } {
  const rows = prep.allRows().filter((r) => (r.phase ?? "eval") === "eval");
  const summary = buildHybridSummary(prep.meta, prep.allRows(), { resumed: prep.resumed });
  if (writeArtifacts) {
    writeFileSync(join(prep.runsDir, `${prep.meta.runId}-summary.json`), JSON.stringify(summary, null, 2), "utf-8");
    writeFileSync(join(prep.runsDir, "hybrid-summary-latest.json"), JSON.stringify(summary, null, 2), "utf-8");
  }
  return { summary, rows };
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
      for (const e of readDirNamesOrRefuse(worktree, HYBRID_DIR_SCAN_MAX, () => new Error(`hybrid worktree wipe refused: ${worktree} exceeds ${HYBRID_DIR_SCAN_MAX} top-level entries — partial wipe would overlay stale files`))) rmSync(join(worktree, e), { recursive: true, force: true });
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

export interface HybridRecordedOptions extends HybridRunOptions {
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
  const writeArtifacts = opts.writeArtifacts ?? true;
  const prep = await prepareHybridRun("recorded", {
    suite: opts.suite ?? "all",
    localModel: opts.localModel ?? "recorded/local-horus",
    cloudModel: opts.cloudModel ?? "anthropic/claude-sonnet-4-5",
    cwd,
    taskIds: opts.taskIds,
    writeArtifacts,
    now: opts.now ?? (() => new Date()),
    resume: opts.resume,
    runId: opts.runId,
    runsDir: opts.runsDir,
    abortAfterCells: opts.abortAfterCells,
  });
  const { localModel, cloudModel } = prep.meta;

  // Experience seeding: seed tasks ONLY, through the hybrid flow,
  // recorded into a real ExperienceStore (verified outcomes only).
  // The store is rebuilt deterministically from checkpointed seed
  // rows on every invocation — resume replays passed seed rows in
  // order instead of re-running them.
  const expPath = opts.experiencePath ?? join(homedir(), ".ra", "bench", "hybrid-experience.jsonl");
  mkdirSync(join(expPath, ".."), { recursive: true });
  rmSync(expPath, { force: true });
  const store = new ExperienceStore(expPath);
  const seededCategories = new Set<string>();
  const recordSeed = (task: BenchTask, profile: TaskProfile) => {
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
  };
  try {
    installArmPolicy("hybrid", localModel, cloudModel);
    for (const task of prep.seed) {
      const profile = profileForTask(task);
      const key = hybridCellKey("seed", "hybrid", task.meta.id);
      let row = prep.done.get(key);
      if (!row) {
        row = { ...(await runRecordedTask("hybrid", task, profile, { localModel, cloudModel, store: null, seededCategories })), phase: "seed" as const };
        prep.checkpoint(row);
      }
      if (row.pass) recordSeed(task, profile);
    }
    for (const arm of HYBRID_ARMS) {
      installArmPolicy(arm, localModel, cloudModel);
      for (const task of prep.evalTasks) {
        const key = hybridCellKey("eval", arm, task.meta.id);
        if (prep.done.has(key)) continue;
        const row = await runRecordedTask(arm, task, profileForTask(task), {
          localModel, cloudModel,
          store: arm === "hybrid+experience" ? store : null,
          seededCategories,
        });
        prep.checkpoint({ ...row, phase: "eval" });
      }
    }
  } finally {
    clearProviderPolicy();
  }
  return finishHybridRun(prep, writeArtifacts);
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
  const r = readJsonFileBounded(join(hybridRunsDir(cwd), "hybrid-summary-latest.json"), BENCH_SUMMARY_MAX_BYTES);
  return r.ok ? (r.value as HybridSummary) : null;
}

/**
 * All hybrid run summaries on disk, newest run first (run ids are
 * timestamped). Checkpointed runs (meta sidecar present) compute
 * their summary from rows on demand — partial runs included, so
 * selection can name them instead of silently ignoring them.
 */
export function listHybridSummaries(cwd = RA_ROOT, runsDir?: string): HybridSummary[] {
  const dir = runsDir ?? hybridRunsDir(cwd);
  if (!existsSync(dir)) return [];
  const byRun = new Map<string, HybridSummary>();
  const scan = readDirNamesBounded(dir, HYBRID_DIR_SCAN_MAX);
  if (scan.truncated) throw new Error(`hybrid runs dir scan truncated at ${HYBRID_DIR_SCAN_MAX} entries (${dir}) — refusing a partial summary list that could present a stale run as latest`);
  for (const name of scan.names.sort().reverse()) {
    if (!name.startsWith("hybrid-")) continue;
    if (name.endsWith("-summary.json")) {
      const r = readJsonFileBounded(join(dir, name), BENCH_SUMMARY_MAX_BYTES);
      if (r.ok) {
        const s = r.value as HybridSummary;
        if (!byRun.has(s.runId)) byRun.set(s.runId, s);
      } // unreadable/oversize summary: skip, never fabricate
    } else if (name.endsWith("-meta.json")) {
      const runId = name.slice(0, -"-meta.json".length);
      const computed = computeHybridSummary(runId, dir);
      if (computed) byRun.set(runId, computed);
    }
  }
  return [...byRun.values()].sort((a, b) => b.runId.localeCompare(a.runId));
}

/** Summary from meta + checkpointed rows, or null when no meta sidecar exists. */
export function computeHybridSummary(runId: string, runsDir: string): HybridSummary | null {
  const meta = loadHybridMeta(runId, runsDir);
  if (!meta) return null;
  return buildHybridSummary(meta, loadHybridRows(runId, runsDir));
}

export function loadHybridSummaryByRun(runId: string, cwd = RA_ROOT, runsDir?: string): HybridSummary | null {
  const dir = runsDir ?? hybridRunsDir(cwd);
  // Checkpointed runs: rows are authoritative (summary computed on
  // demand, partial-aware). Legacy runs without a meta sidecar fall
  // back to their written summary file.
  const computed = computeHybridSummary(runId, dir);
  if (computed) {
    const r = readJsonFileBounded(join(dir, `${runId}-summary.json`), BENCH_SUMMARY_MAX_BYTES);
    if (r.ok && (r.value as HybridSummary).resumed) computed.resumed = true;
    // unreadable/oversize written summary: computed summary stands
    return computed;
  }
  const r = readJsonFileBounded(join(dir, `${runId}-summary.json`), BENCH_SUMMARY_MAX_BYTES);
  return r.ok ? (r.value as HybridSummary) : null;
}

/**
 * Why a run is NOT a measurement, or null when it is one. A run where
 * every cell died at the provider (auth-blocked, route down) or where
 * no inference happened at all (live lane, zero tokens, zero verified)
 * proves lane honesty, never model scores — summary selection must
 * skip it by default and say so.
 */
export function hybridNonMeasurementReason(summary: HybridSummary): string | null {
  if (summary.partial) {
    return `partial: ${summary.completedCells ?? 0}/${summary.totalCells ?? "?"} eval cells checkpointed — resumable with --resume ${summary.runId}, not a full measurement`;
  }
  const totalTasks = summary.metrics.reduce((n, m) => n + m.tasks, 0);
  const providerErrors = summary.metrics.reduce((n, m) => n + (m.cellErrors?.provider ?? 0), 0);
  if (totalTasks > 0 && providerErrors >= totalTasks) {
    return `provider-dead: all ${totalTasks} cells are provider errors (auth/route) — auth-blocked evidence, not scores`;
  }
  if (summary.lane === "live") {
    const verified = summary.metrics.reduce((n, m) => n + m.verifiedCompletionRate * m.tasks, 0);
    const cloudTok = summary.metrics.reduce((n, m) => n + (m.cloudTokensPerCompleted ?? 0), 0);
    if (verified === 0 && cloudTok === 0 && summary.metrics.every((m) => m.meanContextUtilization === 0)) {
      return "no inference recorded (live lane, zero tokens/context on every arm) — non-measurement";
    }
  }
  return null;
}

export interface HybridSummarySelection {
  summary: HybridSummary;
  /** Newer runs skipped because they are non-measurements, newest first. */
  skipped: Array<{ runId: string; reason: string }>;
}

/**
 * Default summary selection: the newest run that is an actual
 * measurement. Provider-dead runs are skipped and named, never
 * silently presented as the latest result. Falls back to the newest
 * run (with its non-measurement reason) when nothing measurable exists.
 */
export function selectHybridSummary(cwd = RA_ROOT, runsDir?: string): HybridSummarySelection | null {
  const all = listHybridSummaries(cwd, runsDir);
  if (!all.length) return null;
  const skipped: Array<{ runId: string; reason: string }> = [];
  for (const s of all) {
    const reason = hybridNonMeasurementReason(s);
    if (!reason) return { summary: s, skipped };
    skipped.push({ runId: s.runId, reason });
  }
  return { summary: all[0], skipped: skipped.slice(1) };
}

/* W1-m render bounds: hostile report objects (huge ids/prose,
 * uncapped rows/lists) rendered multi-MB-to-GB (see
 * docs/assets/w1m-bench-render-bounds.txt). Identifier 512 / prose
 * 2,048 / rows 1,000 / list 100 mirror prior W1-m render slices;
 * truncation/omission named, normal output byte-identical,
 * already-marked text un-re-truncated, hostile shapes render
 * instead of throwing. */
export const HYBRID_RENDER_ID_MAX_CHARS = 512;
export const HYBRID_RENDER_PROSE_MAX_CHARS = 2_048;
export const HYBRID_RENDER_ROWS_MAX = 1_000;
export const HYBRID_RENDER_LIST_MAX = 100;
const HYBRID_RENDER_TRUNCATED_RE = /… \[[^\]]* truncated in render: \d+ chars exceeds the \d+-char cap\]$/;
function boundHybridRender(text: unknown, label: string, cap: number): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  if (s.length <= cap || HYBRID_RENDER_TRUNCATED_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${label} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
function hybridRenderArr(v: unknown): any[] { return Array.isArray(v) ? v : []; }
function hybridRenderNum(v: unknown): number { return typeof v === "number" ? v : Number.NaN; }
function boundHybridList(items: unknown, label: string, sep = ", "): string {
  const arr = hybridRenderArr(items);
  const shown = arr.slice(0, HYBRID_RENDER_LIST_MAX).map((x) => boundHybridRender(x, label, HYBRID_RENDER_ID_MAX_CHARS)).join(sep);
  return arr.length > HYBRID_RENDER_LIST_MAX
    ? `${shown}${sep}+${arr.length - HYBRID_RENDER_LIST_MAX} more ${label}(s) omitted in render (${HYBRID_RENDER_LIST_MAX}-item cap)`
    : shown;
}

/* Heavy metric rows (each repeats in the cell-errors pass) take a
 * tighter row cap and nested cell-error lists 50 x 128 chars
 * (PROVISIONAL), so nested lists cannot multiply the render. */
export const HYBRID_RENDER_HEAVY_ROWS_MAX = 100;
export const HYBRID_RENDER_NESTED_LIST_MAX = 50;
export const HYBRID_RENDER_NESTED_ID_MAX_CHARS = 128;

export function formatHybridSummary(summary: HybridSummary): string {
  const s: any = summary ?? {};
  const id = (t: unknown, l: string) => boundHybridRender(t, l, HYBRID_RENDER_ID_MAX_CHARS);
  const prose = (t: unknown, l: string) => boundHybridRender(t, l, HYBRID_RENDER_PROSE_MAX_CHARS);
  const seedTaskIds = hybridRenderArr(s.seedTaskIds);
  const evalTaskIds = hybridRenderArr(s.evalTaskIds);
  const controls = hybridRenderArr(s.controls);
  const metrics = hybridRenderArr(s.metrics);
  const lines: string[] = [];
  lines.push(`Hybrid bench (§18) — ${id(s.lane, "lane")} lane · suite ${id(s.suite, "suite")} · local ${id(s.localModel, "local model")} · cloud ${id(s.cloudModel, "cloud model")} · ${id(s.runId, "run id")}`);
  if (s.localEndpointClass === "local") {
    lines.push(`endpoint class: local model designated local-class-via-gateway (self-hosted behind a remote gateway — not true-local; bytes leave the machine to the operator's gateway)`);
  } else if (s.localEndpointClass === "external") {
    lines.push(`endpoint class: local model designated external`);
  }
  lines.push(`held-out split: ${seedTaskIds.length} seed tasks (experience seeding only) · ${evalTaskIds.length} eval tasks · controls ${controls.filter((c: any) => c?.ok).length}/${controls.length} ok`);
  if (s.partial) {
    lines.push(`PARTIAL: ${id(s.completedCells ?? 0, "completed cells")}/${id(s.totalCells ?? "?", "total cells")} eval cells checkpointed (${id(s.completedSeedCells ?? 0, "completed seed cells")}/${seedTaskIds.length} seed) — metrics cover completed cells only, never a full measurement`);
    lines.push(`resume: ra bench hybrid run --resume ${id(s.runId, "run id")}${s.lane === "live" ? " --live" : ""}`);
  }
  if (s.resumed) lines.push(`completed via --resume after an interruption (checkpointed cells not re-run)`);
  lines.push("");
  lines.push("arm | verified | local-only | cloud-assisted | local-exec share | cloud calls/done | cloud tok/done | cost/done | mean wall | retries | regressions | memory useful | repeat resolved | ctx util");
  for (const m of metrics.slice(0, HYBRID_RENDER_HEAVY_ROWS_MAX)) {
    lines.push([
      id(m?.arm, "arm"),
      hybridRenderNum(m?.verifiedCompletionRate).toFixed(3),
      hybridRenderNum(m?.localOnlyCompletion).toFixed(3),
      hybridRenderNum(m?.cloudAssistedCompletion).toFixed(3),
      hybridRenderNum(m?.localExecutionShare).toFixed(3),
      m?.cloudCallsPerCompleted == null ? "—" : hybridRenderNum(m.cloudCallsPerCompleted).toFixed(2),
      m?.cloudTokensPerCompleted == null ? "—" : Math.round(hybridRenderNum(m.cloudTokensPerCompleted)).toLocaleString(),
      m?.costPerCompletedUsd == null ? "—" : `$${hybridRenderNum(m.costPerCompletedUsd).toFixed(4)}`,
      `${Math.round(hybridRenderNum(m?.meanWallMs))}ms`,
      id(m?.totalRetries, "total retries"),
      id(m?.regressions, "regressions"),
      m?.memoryUsefulness == null ? "n/a" : hybridRenderNum(m.memoryUsefulness).toFixed(3),
      m?.repeatedProblemResolution == null ? "n/a" : hybridRenderNum(m.repeatedProblemResolution).toFixed(3),
      hybridRenderNum(m?.meanContextUtilization).toFixed(3),
    ].join(" | "));
  }
  if (metrics.length > HYBRID_RENDER_HEAVY_ROWS_MAX) lines.push(`${metrics.length - HYBRID_RENDER_HEAVY_ROWS_MAX} more metric row(s) omitted in render (${HYBRID_RENDER_HEAVY_ROWS_MAX}-row cap)`);
  for (const m of metrics.slice(0, HYBRID_RENDER_HEAVY_ROWS_MAX)) {
    const classes = m?.cellErrors && typeof m.cellErrors === "object" ? Object.entries(m.cellErrors) : [];
    if (classes.length) {
      const shown = classes.slice(0, HYBRID_RENDER_NESTED_LIST_MAX)
        .map(([c, n]) => `${boundHybridRender(c, "cell error class", HYBRID_RENDER_NESTED_ID_MAX_CHARS)}×${boundHybridRender(n, "cell error count", HYBRID_RENDER_NESTED_ID_MAX_CHARS)}`).join(" · ");
      const more = classes.length > HYBRID_RENDER_NESTED_LIST_MAX
        ? ` · +${classes.length - HYBRID_RENDER_NESTED_LIST_MAX} more cell error class(es) omitted in render (${HYBRID_RENDER_NESTED_LIST_MAX}-item cap)` : "";
      lines.push(`cell errors ${id(m?.arm, "arm")}: ${shown}${more} — first: ${prose(m?.firstCellError ?? "", "first cell error")}`);
    }
  }
  lines.push("");
  const honesty = hybridRenderArr(s.honesty);
  for (const h of honesty.slice(0, HYBRID_RENDER_ROWS_MAX)) lines.push(`honesty: ${prose(h, "honesty note")}`);
  if (honesty.length > HYBRID_RENDER_ROWS_MAX) lines.push(`${honesty.length - HYBRID_RENDER_ROWS_MAX} more honesty note(s) omitted in render (${HYBRID_RENDER_ROWS_MAX}-row cap)`);
  return lines.join("\n");
}

// ----------------------------------------------------------- live lane

export interface HybridLiveOptions extends HybridRunOptions {
  suite?: BenchSuite | "all";
  localModel: string;
  cloudModel: string;
  cwd?: string;
  config?: RaConfig;
  env?: Record<string, string>;
  taskIds?: string[];
  writeArtifacts?: boolean;
  now?: () => Date;
  /** Experience store path (default: per-run under ~/.ra/bench/). */
  experiencePath?: string;
  /**
   * Endpoint class designated for the local model (see armConfigFor).
   * "local" = local-class-via-gateway for self-hosted models behind a
   * remote gateway. Absent = URL-derived at the gateway.
   */
  localEndpointClass?: EndpointClass;
}

/**
 * Live hybrid bench (captain-fired): the real agent loop per arm.
 * Completion by runVerify; tokens split by endpoint class from the
 * usage ledger; cloud calls = mentor escalations + cloud-primary
 * calls (lane request deltas). Never run by the M5 crew (no token).
 */
export async function runHybridLive(opts: HybridLiveOptions): Promise<{ summary: HybridSummary; rows: HybridRow[] }> {
  const cwd = opts.cwd ?? RA_ROOT;
  const writeArtifacts = opts.writeArtifacts ?? true;
  const baseConfig = opts.config ?? loadRaConfig(join(RA_ROOT, "anubis"));
  // P7 live-lane fix: default to the real environment (loadEnv, like
  // bench/run.ts liveLane). The 2026-12-07 run passed env={} through
  // the CLI, so provider {env:VAR} templates and fromEnv keys never
  // resolved — every cell died at client pick.
  const env = opts.env ?? loadEnv();
  const prep = await prepareHybridRun("live", {
    suite: opts.suite ?? "all",
    localModel: opts.localModel,
    cloudModel: opts.cloudModel,
    localEndpointClass: opts.localEndpointClass,
    cwd,
    taskIds: opts.taskIds,
    writeArtifacts,
    now: opts.now ?? (() => new Date()),
    resume: opts.resume,
    runId: opts.runId,
    runsDir: opts.runsDir,
    abortAfterCells: opts.abortAfterCells,
  });

  // Per-run experience store: a fresh run starts clean; a resumed
  // run keeps the store its checkpointed seed cells built (the
  // store dedupe-reinforces, so re-running a seed cell whose row
  // was lost mid-write reinforces instead of duplicating).
  const expPath = opts.experiencePath ?? join(homedir(), ".ra", "bench", `hybrid-live-experience-${prep.meta.runId}.jsonl`);
  mkdirSync(join(expPath, ".."), { recursive: true });
  if (!prep.resumed) rmSync(expPath, { force: true });
  const store = new ExperienceStore(expPath);
  const seededCategories = new Set<string>();
  for (const task of prep.seed) {
    const row = prep.done.get(hybridCellKey("seed", "hybrid", task.meta.id));
    if (row?.pass) seededCategories.add(profileForTask(task).category);
  }

  const runLiveTask = async (arm: HybridArm, task: BenchTask, phase: "seed" | "eval"): Promise<HybridRow> => {
    const worktree = materialize(task, "fixture");
    const verifyCommand = `bun ${join(task.dir, "verify.ts")} .`;
    const cfg = armConfigFor(arm, baseConfig, { localModel: opts.localModel, cloudModel: opts.cloudModel, verifyCommand, experiencePath: expPath, localEndpointClass: opts.localEndpointClass });
    const scaffold = buildScaffold(task, genericProfile());
    const before = loadUsage();
    const t0 = Date.now();
    let mentorCalls = 0;
    let memoryHits = 0;
    let failureCount = 0;
    let cellError: CellError | undefined;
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
      // A gateway denial inside the run does not throw: the agent
      // checkpoints "policy-blocked" and returns partial. Surface it
      // as a named cell error — a denied cell is evidence, not a
      // silent zero (error-visibility law).
      if (result.status === "partial" && (result.output ?? "").includes("policy-blocked")) {
        const m = /Run checkpointed \(policy-blocked\): ([^\n]+)/.exec(result.output ?? "");
        cellError = { class: "policy-denial", message: (m?.[1] ?? result.output ?? "policy-blocked").slice(0, 300) };
      }
    } catch (e) {
      // Failed cells still consumed tokens; usage delta below records
      // them. The failure itself is recorded by class + message —
      // never swallowed (2026-12-07: 60 silent cells).
      cellError = classifyCellError(e);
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
      ...(cellError ? { cellError } : {}),
      localCalls,
      cloudCalls,
      externalCalls: cloudCalls,
      // A policy denial outside cloud-only is the gateway refusing an
      // external (cloud) call — counted as denied cloud evidence. In
      // cloud-only the denial is of a local call, not cloud.
      deniedCloud: cellError?.class === "policy-denial" && arm !== "cloud-only" ? 1 : 0,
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

  for (const task of prep.seed) {
    if (prep.done.has(hybridCellKey("seed", "hybrid", task.meta.id))) continue;
    const row = await runLiveTask("hybrid", task, "seed");
    prep.checkpoint({ ...row, phase: "seed" });
    if (row.pass) seededCategories.add(profileForTask(task).category);
  }
  for (const arm of HYBRID_ARMS) {
    for (const task of prep.evalTasks) {
      if (prep.done.has(hybridCellKey("eval", arm, task.meta.id))) continue;
      const row = await runLiveTask(arm, task, "eval");
      prep.checkpoint({ ...row, phase: "eval" });
    }
  }
  return finishHybridRun(prep, writeArtifacts);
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
  const p: any = plan ?? {};
  const id = (t: unknown, l: string) => boundHybridRender(t, l, HYBRID_RENDER_ID_MAX_CHARS);
  const prose = (t: unknown, l: string) => boundHybridRender(t, l, HYBRID_RENDER_PROSE_MAX_CHARS);
  const evalTaskIds = hybridRenderArr(p.evalTaskIds);
  const arms = hybridRenderArr(p.arms);
  const lines = [
    `Hybrid bench plan (§18) — suite ${id(p.suite, "suite")}: ${id(p.cells, "cells")} cells (4 arms × ${evalTaskIds.length} eval tasks), est ~${hybridRenderNum(p.estTokensPerArm).toLocaleString()} tokens/arm`,
    `held-out split: seed [${boundHybridList(p.seedTaskIds, "seed task")}]`,
    `eval: [${boundHybridList(evalTaskIds, "eval task")}]`,
    "arms:",
    ...arms.slice(0, HYBRID_RENDER_ROWS_MAX).map((a: any) => `  ${id(a?.arm, "arm")}: mode=${id(a?.mode, "arm mode")} memory=${a?.memoryEnabled ? "on" : "off"} — ${prose(a?.description, "arm description")}`),
    ...(arms.length > HYBRID_RENDER_ROWS_MAX ? [`  ${arms.length - HYBRID_RENDER_ROWS_MAX} more arm(s) omitted in render (${HYBRID_RENDER_ROWS_MAX}-row cap)`] : []),
    prose(p.note, "plan note"),
    "recorded: ra bench hybrid run --suite all",
    "live (captain): ra bench hybrid run --suite all --live --local-model <local-id> --cloud-model <cloud-id> [--local-endpoint-class local|external]",
    "  --local-endpoint-class local designates a self-hosted model behind a remote gateway as local-class (labelled local-class-via-gateway, never true-local); default is URL-derived",
    "cells checkpoint per row (fsync) under a meta sidecar; an interrupted run resumes with: ra bench hybrid run --resume <run-id> [--live] (config from meta; mismatch refuses by name)",
  ];
  return lines.join("\n");
}
