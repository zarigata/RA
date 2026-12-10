// The Board (P4.6 v2, Wave 1): RA's control plane — Band telemetry,
// past-task Board, live agent tree, MoA, swarm, checkpoints, providers,
// harness browser. Bun-served, zero dependencies.
//
// Rendering contract: the page is server-rendered from current state
// (first paint needs no JS, screenshots are truthful), then SSE push
// (/api/events) keeps it live. Client updates use DOM APIs with
// textContent only — session data is never injected as HTML. Every
// server-interpolated value goes through escapeHtml, and the embedded
// JSON escapes `<` so hostile strings cannot break out of the script
// block (pinned by test since slice 1).
//
// Craft law (director): hand-written CSS, ink/stone/brass, dense
// dev-tool layout, real numbers only. No gradients, no glass, no
// template cards. Architecture: docs/WEB_UI.md.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { listHarnessProfiles, type HarnessProfile } from "../harness/matrix.ts";
import { effortFor, profileSummary, providerEffortParams, providerKindForProfile, resolveRunHarness } from "../harness/wiring.ts";
import { runHarnessSmoke, type SmokeReport } from "../harness/smoke.ts";
import { listSessions, type Session } from "./session.ts";
import { listCheckpoints } from "./checkpoint.ts";
import { listSwarms } from "../swarm.ts";
import { listWorkflowRuns } from "../workflows/runs.ts";
import type { WorkflowRunRecord } from "../workflows/types.ts";
import { compareWorkflowRuns, summarizeWorkflowRun, WorkflowCompareError, type WorkflowRunDiff, type WorkflowRunSummary } from "./run-compare.ts";
import { defaultStatusPath, effectiveEvalStatus, loadEvalStatusStore, type EvalStatusStore } from "../bench/status.ts";
import { defaultGateStatePath, loadGateState, type GateStateEntry } from "../harness/iterate.ts";
import { RA_ROOT } from "../paths.ts";
import { buildReport, isFree, isSubscriptionCovered, loadUsage, priceFor } from "../../../anubis/src/cost.ts";
import { loadRaConfig } from "../../../anubis/src/config.ts";
import { LaneLedger, laneLedgerPath, laneWindowsFromConfig, fmtResetIn, type LaneState } from "../usage-lanes.ts";
import { buildCapabilityRegistry } from "../capability-registry.ts";
import { ExperienceStore, experienceStorePath } from "../experience-store.ts";
import { fmtBytes } from "../hardware.ts";
import { resolveIntelligence } from "../intelligence-config.ts";
import { buildIntelligenceSnapshot, type IntelligenceSnapshot } from "../observability.ts";
import { hybridNonMeasurementReason, selectHybridSummary } from "../bench/hybrid.ts";
import { RoutingJournal } from "../routing-journal.ts";

export type TreeStatus = "running" | "done" | "error" | "cancelled" | "saved";
/** "hook" nodes annotate lifecycle-hook firings (P4.8): role `hook:<name>`, task = event, result = decision. */
export type NodeKind = "llm" | "tool" | "session" | "hook" | "compaction";
export type TestStatus = "pass" | "fail" | "unknown";

export interface TreeNode {
  id: string;
  sessionId?: string;
  parentId?: string;
  role: string;
  task: string;
  status: TreeStatus;
  kind: NodeKind;
  model?: string;
  /**
   * Resolved harness profile in force for this node's model (P4.4) —
   * stamped server-side from the shared resolver so the client node
   * panel shows the same truth as the server-rendered detail.
   */
  harness?: { profileId: string; tier: string; source: string; editFormat: string; repair: string };
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  budgetTokens?: number;
  result?: string;
  testStatus?: TestStatus;
  startedAt: number;
  endedAt?: number;
  children: TreeNode[];
}

export interface TreeEvent {
  id?: string;
  sessionId?: string;
  parentId?: string;
  role: string;
  task: string;
  status?: TreeStatus;
  kind?: NodeKind;
  model?: string;
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number;
  budgetTokens?: number;
  result?: string;
  testStatus?: TestStatus;
}

const STATUSES = new Set<TreeStatus>(["running", "done", "error", "cancelled", "saved"]);
const KINDS = new Set<NodeKind>(["llm", "tool", "session", "hook", "compaction"]);
const TEST_STATUSES = new Set<TestStatus>(["pass", "fail", "unknown"]);

function nonNeg(n: number | undefined, fallback: number): number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** W2 bounds: the daemon accepts tree events over HTTP, so the store
 * must not grow without limit, render unbounded depth, or carry
 * unbounded strings into every Board payload. */
export const TREE_MAX_NODES = 1024;
export const TREE_MAX_DEPTH = 128;

function capStr(v: string | undefined, max: number): string | undefined {
  return typeof v === "string" ? v.slice(0, max) : undefined;
}

/** In-memory agent tree: flat node store, nested on read. */
export class AgentTreeStore {
  private nodes = new Map<string, Omit<TreeNode, "children">>();
  private seq = 0;

  upsert(event: TreeEvent): TreeNode {
    const id = capStr(event.id, 200) ?? `node-${++this.seq}`;
    const existing = this.nodes.get(id);
    const status = event.status && STATUSES.has(event.status) ? event.status : existing?.status ?? "running";
    const node: Omit<TreeNode, "children"> = {
      id,
      sessionId: capStr(event.sessionId, 200) ?? existing?.sessionId,
      parentId: capStr(event.parentId, 200) ?? existing?.parentId,
      role: capStr(event.role, 100) ?? "",
      task: capStr(event.task, 500) ?? "",
      status,
      kind: event.kind && KINDS.has(event.kind) ? event.kind : existing?.kind ?? "llm",
      model: capStr(event.model, 200) ?? existing?.model,
      tokensIn: nonNeg(event.tokensIn, existing?.tokensIn ?? 0),
      tokensOut: nonNeg(event.tokensOut, existing?.tokensOut ?? 0),
      costUsd: nonNeg(event.costUsd, existing?.costUsd ?? 0),
      budgetTokens: event.budgetTokens ?? existing?.budgetTokens,
      result: capStr(event.result, 2000) ?? existing?.result,
      testStatus:
        event.testStatus && TEST_STATUSES.has(event.testStatus) ? event.testStatus : existing?.testStatus,
      startedAt: existing?.startedAt ?? Date.now(),
      endedAt: status === "running" ? undefined : existing?.endedAt ?? Date.now(),
    };
    this.nodes.set(id, node);
    this.evictOverflow();
    return { ...node, children: [] };
  }

  /**
   * Bound the store (W2). Eviction priority: seeded "saved" session
   * roots first (they are filler so the tree is never empty), then
   * oldest finished nodes, then oldest overall — live/running work
   * is the last thing the Board may forget.
   */
  private evictOverflow(): void {
    while (this.nodes.size > TREE_MAX_NODES) {
      let victim: string | undefined;
      for (const n of this.nodes.values()) {
        if (n.status === "saved") { victim = n.id; break; }
      }
      if (!victim) {
        for (const n of this.nodes.values()) {
          if (n.status !== "running") { victim = n.id; break; }
        }
      }
      victim ??= this.nodes.keys().next().value as string;
      this.nodes.delete(victim);
    }
  }

  /** Seed one root per persisted session so the tree is never empty theatre. */
  seedFromSessions(sessions: Session[]): void {
    for (const s of sessions) {
      // Seeding fills an empty tree; it must never push live nodes
      // out of a full one (W2: 1000+ persisted sessions exist).
      if (this.nodes.size >= TREE_MAX_NODES) break;
      if (this.nodes.has(s.id)) continue;
      this.nodes.set(s.id, {
        id: s.id,
        sessionId: s.id,
        role: "session",
        task: s.cwd,
        status: "saved",
        kind: "session",
        model: s.modelOverride,
        tokensIn: 0,
        tokensOut: 0,
        costUsd: 0,
        startedAt: s.created ?? 0,
        endedAt: s.created ?? 0,
      });
    }
    this.evictOverflow();
  }

  tree(): TreeNode[] {
    const byId = new Map<string, TreeNode>();
    for (const n of this.nodes.values()) {
      const copy: TreeNode = { ...n, children: [] };
      // P4.4: stamp the resolved harness for the node's model (shared
      // resolver — the client panel must not re-derive it).
      if (copy.model) {
        const s = profileSummary(resolveRunHarness(copy.model));
        copy.harness = { profileId: s.profileId, tier: s.tier, source: s.source, editFormat: s.editFormat, repair: s.repair };
      }
      byId.set(n.id, copy);
    }
    // W2: parent links are attacker/accident-shaped input (daemon
    // POSTs). Compute each node's depth with a cycle-safe walk;
    // nodes in a parent cycle or deeper than TREE_MAX_DEPTH are
    // promoted to roots (link broken) instead of vanishing from
    // the render or nesting without bound.
    const depthOf = (node: TreeNode): number => {
      let depth = 0;
      let cur: TreeNode | undefined = node;
      const seen = new Set<string>();
      while (cur?.parentId && byId.has(cur.parentId) && cur.parentId !== cur.id) {
        if (seen.has(cur.id)) return Number.POSITIVE_INFINITY; // cycle
        seen.add(cur.id);
        depth += 1;
        if (depth > TREE_MAX_DEPTH) return depth;
        cur = byId.get(cur.parentId);
      }
      return depth;
    };
    const roots: TreeNode[] = [];
    for (const node of byId.values()) {
      const parent = node.parentId ? byId.get(node.parentId) : undefined;
      if (parent && parent.id !== node.id && depthOf(node) <= TREE_MAX_DEPTH) parent.children.push(node);
      else roots.push(node);
    }
    // Iterative sort (explicit stack): a deep chain must not
    // overflow the call stack on every Board render.
    const stack: TreeNode[][] = [roots];
    while (stack.length) {
      const list = stack.pop()!;
      list.sort((a, b) => a.startedAt - b.startedAt);
      for (const n of list) if (n.children.length) stack.push(n.children);
    }
    return roots;
  }

  get size(): number {
    return this.nodes.size;
  }

  clear(): void {
    this.nodes.clear();
  }
}

// ---------------------------------------------------------------- state

export interface WebState {
  ok: true;
  generatedAt: string;
  health: { pid: number; uptimeMs: number };
  sessions: Array<{
    id: string;
    cwd: string;
    created: number;
    messages: number;
    model: string | null;
    harness: {
      profileId: string;
      tier: string;
      evalStatus: string;
      /** How the profile matched (exact/alias/inferred) — P4.4 resolved-in-force display. */
      source: string;
      editFormat: string;
      repair: string;
      contextBudget: number;
    } | null;
  }>;
  tree: TreeNode[];
  harness: {
    profiles: number;
    tiers: Record<string, number>;
    smokePassed: number;
  };
}

export interface BandState {
  costUsd: number;
  /** Models with recorded usage but no price on file (cost shown excludes them). */
  unpricedModels: number;
  tokensIn: number;
  tokensOut: number;
  activeTask: string | null;
  activeElapsedMs: number;
  activeModel: string | null;
  activeHarness: string | null;
  /** P6.4 effort surface: active node's reasoning effort + provider mapping. */
  activeEffort: string | null;
  testStatus: TestStatus;
  testDetail: string;
  runningNodes: number;
  totalNodes: number;
  /** P5.1-prep: per-lane usage windows from the lane ledger. */
  lanes: LaneBandState[];
  /** P7 M5: intelligence strip (mode/level/route/escalations/tribunal). */
  intelligence: BandIntelligence | null;
}

/** P7 M5 Band slice of the observability snapshot (§15). */
export interface BandIntelligence {
  mode: string;
  level: string | null;
  model: string | null;
  localOrCloud: string | null;
  escalations: number;
  lastEscalation: string | null;
  tribunal: string | null;
  memories: number;
}

/** One lane's window, Band-shaped (capTokens null = uncapped). */
export interface LaneBandState {
  lane: string;
  usedTokens: number;
  capTokens: number | null;
  fraction: number;
  requests: number;
  resetInMs: number;
  resetAt: string;
  provisional: boolean;
  capped: boolean;
  capSource: string;
}

export function laneBandStates(states: LaneState[]): LaneBandState[] {
  return states.map((s) => ({
    lane: s.lane,
    usedTokens: s.usedTokens,
    capTokens: s.tokenCap > 0 ? s.tokenCap : null,
    fraction: s.fraction,
    requests: s.requests,
    resetInMs: s.resetInMs,
    resetAt: s.resetAt,
    provisional: s.provisional,
    capped: s.capped,
    capSource: s.capSource,
  }));
}

function loadLaneBandStates(now: number): LaneBandState[] {
  try {
    const ledger = new LaneLedger(laneLedgerPath(), laneWindowsFromConfig(loadRaConfig(join(RA_ROOT, "anubis"))));
    const states = ledger.states(now);
    return laneBandStates([states.leverage, states.volume, states.local]);
  } catch {
    return []; // a bad lanes config must never take the Band down
  }
}

export interface TaskRow {
  id: string;
  title: string;
  status: TreeStatus;
  startedAt: number;
  durationMs: number;
  nodes: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  /** Share of subtree nodes executed by zero-token tool workers (0..1). */
  reuse: number;
  tests: TestStatus;
  /** Workflow name when this row is a workflow run record (P5.5 compare). */
  workflow?: string;
}

export interface MoaBoardView {
  name: string;
  mission: string;
  status: string;
  proposals: Array<{ agent: string; model?: string; status: string; ms?: number; note?: string; tokensIn?: number; tokensOut?: number; tokensEstimated?: boolean; lane?: string }>;
  critics: Array<{ agent: string; model?: string; status: string; ms?: number; note?: string; tokensIn?: number; tokensOut?: number; tokensEstimated?: boolean; lane?: string }>;
  updatedAt: string;
}

export interface SwarmView {
  id: string;
  status: string;
  tasks: number;
  ready: number;
  failed: number;
  worktrees: string[];
}

export interface ProviderRow {
  model: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  /** False when no price is on file — cost displays as "unpriced", never $0. */
  priced: boolean;
  /** Mean card latency for this model across team boards; null = no data. */
  avgMs: number | null;
}

export interface HarnessRow {
  id: string;
  model: string;
  family: string;
  tier: string;
  /** Effective status: earned live-eval (bench store) beats the shipped label. */
  evalStatus: string;
  contextBudget: number;
  editFormat: string;
  repair: string;
  smokePassed: number;
  smokeChecks: number;
  /** Latest bench score for this profile (P4.10), or null when never benched. */
  bench: { suite: string; passAt1: number; passAtK: number; runsPerTask: number; live: boolean; date: string } | null;
  /** Bench trend across summaries, oldest first (P5.5); empty = never benched. */
  trend: BenchTrendPoint[];
  /** Last regression-gate verdict (P5.2); null = gate never run for this profile. */
  gate: GateStateEntry | null;
}

/** One bench summary's score for one profile — a trend point (P5.5). */
export interface BenchTrendPoint {
  runId: string;
  date: string;
  suite: string;
  /** Live lanes render brass; recorded lanes render greyed + labelled. */
  live: boolean;
  passAt1: number;
  medianTokens: number;
  /** Unexecutable rate: call-level exact when the summary carries it
   * (P6.4 2026-12-09), else the row-level proxy; null = unmeasured. */
  unexecutableRate?: number | null;
  /** True when unexecutableRate is the call-level exact rate. */
  unexecutableExact?: boolean;
}

export interface BenchBoardInfo {
  runId: string;
  suite: string;
  model: string;
  live: boolean;
  scaffoldVersion: string;
  date: string;
  tuned: string[];
}

export interface BoardState extends WebState {
  band: BandState;
  tasks: TaskRow[];
  moa: MoaBoardView[];
  swarm: SwarmView[];
  checkpoints: Array<{ id: string; ts: number; files: string[] }>;
  providers: { configured: string[]; rows: ProviderRow[] };
  harnessRows: HarnessRow[];
  smoke: { passed: number; checks: number; ok: boolean };
  /** Latest P4.10 bench summary (null until the first bench run lands). */
  bench: BenchBoardInfo | null;
  /** Workflow run records available for comparison (P5.5), newest first. */
  workflowRuns: WorkflowRunSummary[];
  /** Resolved comparison when ?compare=a,b (or the client) asked for one. */
  compare: WorkflowRunDiff | null;
  /** Why the requested comparison could not resolve (shown, never silent). */
  compareError: string | null;
  /** P7 M5 observability snapshot (§15); null when config/journal unavailable. */
  intelligence: IntelligenceSnapshot | null;
  /** §18 hybrid bench: newest measurable run; provider-dead runs named as skipped, never as scores. */
  hybridBench: HybridBenchBoardInfo | null;
}

export interface HybridBenchBoardInfo {
  runId: string;
  lane: string;
  localModel: string;
  cloudModel: string;
  localEndpointClass: string;
  nonMeasurement: string | null;
  arms: Array<{ arm: string; verified: number; localExecShare: number; cloudCallsPerCompleted: number | null; costPerCompletedUsd: number | null; cellErrors: string }>;
  skipped: Array<{ runId: string; reason: string }>;
}

export function buildWebState(store: AgentTreeStore, startedAt: number): WebState {
  const sessions = listSessions();
  store.seedFromSessions(sessions);
  const profiles = listHarnessProfiles();
  const tiers: Record<string, number> = {};
  for (const p of profiles) tiers[p.tier] = (tiers[p.tier] ?? 0) + 1;
  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    health: { pid: process.pid, uptimeMs: Date.now() - startedAt },
    sessions: sessions.map((s) => {
      // P4.4: the Board shows the RESOLVED profile in force, through the
      // same validated resolver the runner uses — never a re-derivation.
      const resolved = s.modelOverride ? resolveRunHarness(s.modelOverride) : null;
      return {
        id: s.id,
        cwd: s.cwd,
        created: s.created,
        messages: s.messages.length,
        model: s.modelOverride ?? null,
        harness: resolved ? profileSummary(resolved) : null,
      };
    }),
    tree: store.tree(),
    harness: {
      profiles: profiles.length,
      tiers,
      smokePassed: profiles.filter((p) => p.evalStatus === "smoke-passed").length,
    },
  };
}

function flatten(nodes: TreeNode[], out: TreeNode[] = []): TreeNode[] {
  for (const n of nodes) {
    out.push(n);
    flatten(n.children, out);
  }
  return out;
}

function subtreeTestStatus(nodes: TreeNode[]): TestStatus {
  let latest: { at: number; status: TestStatus } | null = null;
  for (const n of flatten(nodes)) {
    const status: TestStatus | null =
      n.testStatus && n.testStatus !== "unknown"
        ? n.testStatus
        : n.role === "verify" || n.role === "test"
          ? n.status === "done"
            ? "pass"
            : n.status === "error"
              ? "fail"
              : null
          : null;
    if (!status) continue;
    const at = n.endedAt ?? n.startedAt;
    if (!latest || at >= latest.at) latest = { at, status };
  }
  return latest?.status ?? "unknown";
}

function priceKnown(model: string): boolean {
  if (isFree(model) || isSubscriptionCovered(model)) return true;
  const p = priceFor(model);
  return p.in > 0 || p.out > 0;
}

export function bandIntelligenceOf(snapshot: IntelligenceSnapshot | null): BandIntelligence | null {
  if (!snapshot) return null;
  const lastEsc = snapshot.escalations.at(-1);
  const lastTrib = snapshot.tribunal.recent.at(-1);
  return {
    mode: snapshot.mode,
    level: snapshot.active?.level ?? null,
    model: snapshot.active?.model ?? null,
    localOrCloud: snapshot.active?.localOrCloud ?? null,
    escalations: snapshot.retries.escalations,
    lastEscalation: lastEsc ? `${lastEsc.trigger}${lastEsc.to ? ` → ${lastEsc.to}` : ""}` : null,
    tribunal: lastTrib ? lastTrib.verdict.toUpperCase() : snapshot.tribunal.independentReview ? "armed" : "off",
    memories: snapshot.memories.retrieved,
  };
}

export function buildBand(tree: TreeNode[], now = Date.now(), lanesOverride?: LaneBandState[], intelligence?: BandIntelligence | null, userEffort?: import("../harness/wiring.ts").UserEffort, effortCeiling?: import("../harness/wiring.ts").EffortLevel): BandState {
  const all = flatten(tree);
  const reports = buildReport(loadUsage());
  const active = tree.find((n) => n.status === "running") ?? null;
  const tests = subtreeTestStatus(tree);
  const testNode = [...all]
    .filter((n) => n.testStatus && n.testStatus !== "unknown")
    .sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt))[0];
  return {
    costUsd: reports.reduce((s, r) => s + r.cost, 0),
    unpricedModels: reports.filter((r) => !priceKnown(r.model)).length,
    tokensIn: reports.reduce((s, r) => s + r.inputTokens, 0),
    tokensOut: reports.reduce((s, r) => s + r.outputTokens, 0),
    activeTask: active ? active.task : null,
    activeElapsedMs: active ? Math.max(0, now - active.startedAt) : 0,
    activeModel: active?.model ?? null,
    activeHarness: active?.model ? resolveRunHarness(active.model).profile.id : null,
    activeEffort: active?.model
      ? (() => {
          const p = resolveRunHarness(active.model).profile;
          const eff = effortFor(p, active.role === "thoth" ? "planner" : active.role, userEffort, effortCeiling);
          return `${eff.level} → ${providerEffortParams(eff, providerKindForProfile(p)).label}${eff.clampedByCeiling ? ` (clamped by effort_ceiling=${eff.ceiling}, requested ${eff.requestedLevel})` : ""}`;
        })()
      : null,
    testStatus: tests,
    testDetail: testNode
      ? `${testNode.role}: ${testNode.task}`
      : tests === "unknown"
        ? "no test result recorded yet"
        : "from verify node",
    runningNodes: all.filter((n) => n.status === "running").length,
    totalNodes: all.length,
    lanes: lanesOverride ?? loadLaneBandStates(now),
    intelligence: intelligence ?? null,
  };
}

export function buildTasks(tree: TreeNode[], now = Date.now()): TaskRow[] {
  return tree.map((root) => {
    const nodes = flatten([root]);
    const toolNodes = nodes.filter((n) => n.kind === "tool").length;
    // Reuse = share of work executed by zero-token tool workers. Hook
    // annotation nodes (P4.8) are neither work nor workers — excluding
    // them keeps the metric comparable with pre-hook runs.
    const workNodes = nodes.filter((n) => n.kind !== "hook").length;
    const end = root.endedAt ?? now;
    return {
      id: root.id,
      title: root.task,
      status: root.status,
      startedAt: root.startedAt,
      durationMs: Math.max(0, end - root.startedAt),
      nodes: nodes.length,
      tokensIn: nodes.reduce((s, n) => s + n.tokensIn, 0),
      tokensOut: nodes.reduce((s, n) => s + n.tokensOut, 0),
      costUsd: nodes.reduce((s, n) => s + n.costUsd, 0),
      reuse: workNodes ? toolNodes / workNodes : 0,
      tests: subtreeTestStatus([root]),
    };
  });
}

function readMoaBoards(): MoaBoardView[] {
  const root = join(homedir(), ".ra", "teams");
  if (!existsSync(root)) return [];
  const out: MoaBoardView[] = [];
  try {
    for (const name of readdirSync(root)) {
      const p = join(root, name, "board.json");
      if (!existsSync(p)) continue;
      try {
        const data = JSON.parse(readFileSync(p, "utf-8")) as {
          mission?: string;
          status?: string;
          updatedAt?: string;
          cards?: Array<{ agent: string; model?: string; layer?: number; status: string; ms?: number; note?: string; tokensIn?: number; tokensOut?: number; tokensEstimated?: boolean; lane?: string }>;
        };
        const cards = Array.isArray(data.cards) ? data.cards : [];
        const pick = (c: (typeof cards)[number]) => ({
          agent: c.agent,
          model: c.model,
          status: c.status,
          ms: c.ms,
          note: c.note,
          tokensIn: c.tokensIn,
          tokensOut: c.tokensOut,
          tokensEstimated: c.tokensEstimated,
          lane: c.lane,
        });
        out.push({
          name,
          mission: data.mission ?? "",
          status: data.status ?? "unknown",
          proposals: cards.filter((c) => (c.layer ?? 1) <= 1).map(pick),
          critics: cards.filter((c) => (c.layer ?? 1) >= 2).map(pick),
          updatedAt: data.updatedAt ?? "",
        });
      } catch {
        /* skip corrupt board */
      }
    }
  } catch {
    return [];
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function readSwarms(cwd: string): SwarmView[] {
  try {
    return listSwarms(cwd).map((m) => ({
      id: m.id,
      status: m.status,
      tasks: m.tasks.length,
      ready: m.results.filter((r) => r.status === "ready").length,
      failed: m.results.filter((r) => r.status === "failed").length,
      worktrees: m.results.map((r) => r.worktree).filter((w): w is string => !!w),
    }));
  } catch {
    return [];
  }
}

function readProviders(moa: MoaBoardView[]): BoardState["providers"] {
  let configured: string[] = [];
  try {
    const cfg = loadRaConfig();
    configured = Object.keys((cfg.provider as Record<string, unknown> | undefined) ?? {});
  } catch {
    configured = [];
  }
  const latency = new Map<string, number[]>();
  for (const board of moa) {
    for (const c of [...board.proposals, ...board.critics]) {
      if (c.model && typeof c.ms === "number") {
        const list = latency.get(c.model) ?? [];
        list.push(c.ms);
        latency.set(c.model, list);
      }
    }
  }
  const rows = buildReport(loadUsage()).map((r) => {
    const ms = latency.get(r.model);
    return {
      model: r.model,
      tokensIn: r.inputTokens,
      tokensOut: r.outputTokens,
      costUsd: r.cost,
      priced: priceKnown(r.model),
      avgMs: ms?.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : null,
    };
  });
  return { configured, rows };
}

let smokeCache: { profileCount: number; report: SmokeReport } | null = null;
function cachedSmoke(profiles: HarnessProfile[]): SmokeReport {
  if (!smokeCache || smokeCache.profileCount !== profiles.length) {
    smokeCache = { profileCount: profiles.length, report: runHarnessSmoke(profiles) };
  }
  return smokeCache.report;
}

/**
 * Workflow run records as past-task rows (P4.9). Live tree roots win
 * on id clash (a running workflow already shows via its tree); the
 * records keep finished runs visible across daemon restarts.
 */
export function workflowRunTasks(records: WorkflowRunRecord[] = listWorkflowRuns()): TaskRow[] {
  return records.map((r) => {
    const startedAt = Date.parse(r.startedAt) || 0;
    const endedAt = r.endedAt ? Date.parse(r.endedAt) : startedAt + r.totals.wallMs;
    const testStatus: TestStatus = r.steps.some((s) => s.testStatus === "fail")
      ? "fail"
      : r.steps.some((s) => s.testStatus === "pass")
        ? "pass"
        : "unknown";
    return {
      id: r.id,
      title: `workflow ${r.workflow}`,
      status: r.status === "completed" ? "done" : r.status === "running" ? "running" : "error",
      startedAt,
      durationMs: Math.max(0, endedAt - startedAt),
      nodes: r.steps.length + r.steps.flatMap((s) => s.children ?? []).length + 1,
      tokensIn: r.totals.tokensIn,
      tokensOut: r.totals.tokensOut,
      costUsd: r.totals.costUsd,
      reuse: r.totals.steps ? Math.min(1, r.totals.toolSteps / Math.max(1, r.totals.toolSteps + r.totals.llmCalls)) : 0,
      tests: testStatus,
      workflow: r.workflow,
    };
  });
}

interface BenchSummaryShape {
  runId: string;
  suite: string;
  model: string;
  live: boolean;
  scaffoldVersion: string;
  date: string;
  scores: Array<{ profileId: string; passAt1: number; passAtK: number; runsPerTask: number; medianTokens?: number }>;
}

/** Bench artifacts are RA-repo data: when the daemon's project cwd has
 *  no benchmarks/runs, anchor at the RA repo root (never silently
 *  empty just because the daemon was started from a subdir). */
function benchRoot(cwd: string): string {
  return existsSync(join(cwd, "benchmarks", "runs")) ? cwd : RA_ROOT;
}

/** Latest bench summary + tuned store from the repo's benchmarks/ (P4.10). */
export function readBenchBoard(cwd: string): { summary: BenchSummaryShape | null; store: EvalStatusStore } {
  const root = benchRoot(cwd);
  let summary: BenchSummaryShape | null = null;
  try {
    const p = join(root, "benchmarks", "runs", "bench-summary-latest.json");
    if (existsSync(p)) summary = JSON.parse(readFileSync(p, "utf-8")) as BenchSummaryShape;
  } catch {
    summary = null;
  }
  let store: EvalStatusStore = { version: 1, tuned: {} };
  try {
    store = loadEvalStatusStore(defaultStatusPath(root));
  } catch {
    store = { version: 1, tuned: {} };
  }
  return { summary, store };
}

const TREND_POINTS_MAX = 12;

/**
 * Per-profile bench trend across every summary in benchmarks/runs/
 * (P5.5). Points sort by (date, runId); the `bench-summary-latest`
 * alias is skipped so a run never counts twice. Corrupt summaries
 * are skipped, never fatal — the Board must not die on one bad file.
 */
export function readBenchTrends(cwd: string): Map<string, BenchTrendPoint[]> {
  const dir = join(benchRoot(cwd), "benchmarks", "runs");
  const byProfile = new Map<string, BenchTrendPoint[]>();
  if (!existsSync(dir)) return byProfile;
  const files = readdirSync(dir)
    .filter((f) => /^bench-.*-summary\.json$/.test(f) && f !== "bench-summary-latest.json")
    .sort();
  for (const f of files) {
    let s: BenchSummaryShape;
    try {
      s = JSON.parse(readFileSync(join(dir, f), "utf-8")) as BenchSummaryShape;
    } catch {
      continue;
    }
    if (!s || typeof s.runId !== "string" || !Array.isArray(s.scores)) continue;
    for (const score of s.scores) {
      if (!score || typeof score.profileId !== "string" || typeof score.passAt1 !== "number") continue;
      const list = byProfile.get(score.profileId) ?? [];
      list.push({
        runId: s.runId,
        date: typeof s.date === "string" ? s.date : "",
        suite: typeof s.suite === "string" ? s.suite : "",
        live: s.live === true,
        passAt1: score.passAt1,
        medianTokens: typeof score.medianTokens === "number" ? score.medianTokens : 0,
        unexecutableRate: typeof (score as { unexecutableExact?: { rate?: number | null } }).unexecutableExact?.rate === "number"
          ? (score as { unexecutableExact: { rate: number } }).unexecutableExact.rate
          : typeof (score as { unexecutable?: { rate?: number | null } }).unexecutable?.rate === "number"
            ? (score as { unexecutable: { rate: number } }).unexecutable.rate
            : null,
        unexecutableExact: typeof (score as { unexecutableExact?: { rate?: number | null } }).unexecutableExact?.rate === "number",
      });
      byProfile.set(score.profileId, list);
    }
  }
  for (const [id, list] of byProfile) {
    list.sort((a, b) => a.date.localeCompare(b.date) || a.runId.localeCompare(b.runId));
    byProfile.set(id, list.slice(-TREND_POINTS_MAX));
  }
  return byProfile;
}

interface BenchRunRecordShape {
  id: string;
  suite: string;
  model: string;
  live: boolean;
  startedAt: string;
  tasks: Array<{ pass: boolean; wallMs: number }>;
  totals: { tokensIn: number; tokensOut: number; costUsd: number; passed: number; total: number };
}

/** Bench run records (~/.ra/bench/runs) as past-task rows (P4.10). */
export function benchRunTasks(dir = join(homedir(), ".ra", "bench", "runs")): TaskRow[] {
  if (!existsSync(dir)) return [];
  const rows: TaskRow[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    try {
      const r = JSON.parse(readFileSync(join(dir, f), "utf-8")) as BenchRunRecordShape;
      const startedAt = Date.parse(r.startedAt) || 0;
      rows.push({
        id: r.id,
        title: `bench ${r.suite} · ${r.model}${r.live ? "" : " (recorded)"}`,
        status: r.totals.passed === r.totals.total ? "done" : "error",
        startedAt,
        durationMs: r.tasks.reduce((s, t) => s + t.wallMs, 0),
        nodes: r.tasks.length + 1,
        tokensIn: r.totals.tokensIn,
        tokensOut: r.totals.tokensOut,
        costUsd: r.totals.costUsd,
        reuse: 0, // bench lanes are LLM/recorded — no tool workers, honestly 0
        tests: r.totals.total && r.totals.passed === r.totals.total ? "pass" : "fail",
      });
    } catch {
      /* unreadable record: skip, never break the Board */
    }
  }
  return rows;
}

interface LegionRunRecordShape {
  id: string;
  task: string;
  mode: "recorded" | "live";
  pack?: string;
  startedAt: string;
  endedAt: string;
  status: "completed" | "failed" | "denied";
  totals: { subagents: number; toolWorkers: number; llmCalls: number; tokensIn: number; tokensOut: number; costUsd: number; wallMs: number };
  results: Array<{ testStatus?: string }>;
}

/** Legion run records (~/.ra/legion/runs) as past-task rows (live-readiness). */
export function legionRunTasks(dir = join(homedir(), ".ra", "legion", "runs")): TaskRow[] {
  if (!existsSync(dir)) return [];
  const rows: TaskRow[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    try {
      const r = JSON.parse(readFileSync(join(dir, f), "utf-8")) as LegionRunRecordShape;
      const startedAt = Date.parse(r.startedAt) || 0;
      const endedAt = Date.parse(r.endedAt) || startedAt + r.totals.wallMs;
      const tests: TestStatus = r.results.some((s) => s.testStatus === "fail") ? "fail" : r.results.some((s) => s.testStatus === "pass") ? "pass" : "unknown";
      rows.push({
        id: r.id,
        title: `legion run · ${r.task.slice(0, 60)}${r.mode === "recorded" ? " (recorded)" : ""}${r.pack ? ` · pack ${r.pack}` : ""}`,
        status: r.status === "completed" ? "done" : "error",
        startedAt,
        durationMs: Math.max(0, endedAt - startedAt),
        nodes: r.totals.subagents + 1,
        tokensIn: r.totals.tokensIn,
        tokensOut: r.totals.tokensOut,
        costUsd: r.totals.costUsd,
        reuse: r.totals.subagents ? Math.min(1, r.totals.toolWorkers / Math.max(1, r.totals.toolWorkers + r.totals.llmCalls)) : 0,
        tests,
      });
    } catch {
      /* unreadable record: skip, never break the Board */
    }
  }
  return rows;
}

/** P7 M5: load the observability snapshot from real stores; never breaks the Board. */
export function loadIntelligenceSnapshot(now = Date.now()): IntelligenceSnapshot | null {
  try {
    const config = loadRaConfig(join(RA_ROOT, "anubis"));
    const resolved = resolveIntelligence(config);
    let lanes: Array<{ lane: string; usedTokens: number; capTokens: number | null; fraction: number; requests: number }> = [];
    try {
      lanes = loadLaneBandStates(now).map((l) => ({ lane: l.lane, usedTokens: l.usedTokens, capTokens: l.capTokens, fraction: l.fraction, requests: l.requests }));
    } catch { /* lanes optional */ }
    return buildIntelligenceSnapshot({
      config,
      resolved,
      journal: new RoutingJournal(),
      registry: buildCapabilityRegistry(),
      lanes,
      experienceStore: new ExperienceStore(experienceStorePath()),
      now,
    });
  } catch {
    return null;
  }
}

/** §18 hybrid bench for the Board: newest measurable run; dead runs skipped + named. */
export function loadHybridBenchBoardInfo(): HybridBenchBoardInfo | null {
  try {
    const selection = selectHybridSummary(RA_ROOT);
    if (!selection) return null;
    const s = selection.summary;
    return {
      runId: s.runId,
      lane: s.lane,
      localModel: s.localModel,
      cloudModel: s.cloudModel,
      localEndpointClass: s.localEndpointClass,
      nonMeasurement: hybridNonMeasurementReason(s),
      arms: s.metrics.map((m) => ({
        arm: m.arm,
        verified: m.verifiedCompletionRate,
        localExecShare: m.localExecutionShare,
        cloudCallsPerCompleted: m.cloudCallsPerCompleted,
        costPerCompletedUsd: m.costPerCompletedUsd,
        cellErrors: Object.entries(m.cellErrors).map(([c, n]) => `${c}×${n}`).join(" · "),
      })),
      skipped: selection.skipped,
    };
  } catch {
    return null;
  }
}

export function buildBoardState(
  store: AgentTreeStore,
  startedAt: number,
  cwd = process.cwd(),
  comparePair?: readonly [string, string] | null,
): BoardState {
  const base = buildWebState(store, startedAt);
  const profiles = listHarnessProfiles();
  const smoke = cachedSmoke(profiles);
  const smokeById = new Map(smoke.profiles.map((p) => [p.id, p]));
  const moa = readMoaBoards();
  let checkpoints: BoardState["checkpoints"] = [];
  try {
    checkpoints = listCheckpoints(cwd).map((c) => ({ id: c.id, ts: c.ts, files: c.files }));
  } catch {
    checkpoints = [];
  }
  const benchBoard = readBenchBoard(cwd);
  const benchByProfile = new Map((benchBoard.summary?.scores ?? []).map((s) => [s.profileId, s]));
  const trends = readBenchTrends(cwd);
  let gateState: ReturnType<typeof loadGateState> = { version: 1, profiles: {} };
  try {
    gateState = loadGateState(defaultGateStatePath(benchRoot(cwd)));
  } catch {
    gateState = { version: 1, profiles: {} };
  }
  const runRecords = listWorkflowRuns();
  let compare: WorkflowRunDiff | null = null;
  let compareError: string | null = null;
  if (comparePair) {
    const [aId, bId] = comparePair;
    const ra = runRecords.find((r) => r.id === aId);
    const rb = runRecords.find((r) => r.id === bId);
    if (!ra || !rb) {
      compareError = `unknown workflow run: ${!ra ? aId : bId}`;
    } else {
      try {
        compare = compareWorkflowRuns(ra, rb);
      } catch (e) {
        compareError = e instanceof WorkflowCompareError ? e.message : "comparison failed";
      }
    }
  }
  const intelligence = loadIntelligenceSnapshot();
  const hybridBench = loadHybridBenchBoardInfo();
  return {
    ...base,
    intelligence,
    hybridBench,
    band: buildBand(base.tree, Date.now(), undefined, bandIntelligenceOf(intelligence), (() => { try { return loadRaConfig(join(RA_ROOT, "anubis")).effort; } catch { return undefined; } })(), (() => { try { return resolveIntelligence(loadRaConfig(join(RA_ROOT, "anubis"))).effortCeiling; } catch { return undefined; } })()),
    tasks: (() => {
      const live = buildTasks(base.tree);
      const liveIds = new Set(live.map((t) => t.id));
      return [...live, ...workflowRunTasks().filter((t) => !liveIds.has(t.id)), ...benchRunTasks().filter((t) => !liveIds.has(t.id)), ...legionRunTasks().filter((t) => !liveIds.has(t.id))];
    })(),
    moa,
    swarm: readSwarms(cwd),
    checkpoints,
    providers: readProviders(moa),
    harnessRows: profiles.map((p) => {
      const bench = benchByProfile.get(p.id);
      return {
        id: p.id,
        model: p.model,
        family: p.family,
        tier: p.tier,
        evalStatus: effectiveEvalStatus(p, benchBoard.store),
        contextBudget: p.contextBudget,
        editFormat: p.editFormat,
        repair: p.toolCall.repair,
        smokePassed: smokeById.get(p.id)?.passed ?? 0,
        smokeChecks: smokeById.get(p.id)?.checks ?? 0,
        bench: bench && benchBoard.summary
          ? { suite: benchBoard.summary.suite, passAt1: bench.passAt1, passAtK: bench.passAtK, runsPerTask: bench.runsPerTask, live: benchBoard.summary.live, date: benchBoard.summary.date }
          : null,
        trend: trends.get(p.id) ?? [],
        gate: gateState.profiles[p.id] ?? null,
      };
    }),
    workflowRuns: runRecords.map(summarizeWorkflowRun),
    compare,
    compareError,
    smoke: { passed: smoke.totals.passed, checks: smoke.totals.checks, ok: smoke.ok },
    bench: benchBoard.summary
      ? {
          runId: benchBoard.summary.runId,
          suite: benchBoard.summary.suite,
          model: benchBoard.summary.model,
          live: benchBoard.summary.live,
          scaffoldVersion: benchBoard.summary.scaffoldVersion,
          date: benchBoard.summary.date,
          tuned: Object.keys(benchBoard.store.tuned),
        }
      : null,
  };
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ---------------------------------------------------------------- render

function fmtMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${Math.round(s - m * 60)}s`;
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function fmtUsd(n: number): string {
  return `$${n.toFixed(n >= 1 ? 2 : 4)}`;
}

function statusDot(status: TreeStatus): string {
  return `<span class="dot dot-${status}" title="${status}"></span>`;
}

function hasRunning(n: TreeNode): boolean {
  return n.status === "running" || n.children.some(hasRunning);
}

function nodeDetail(n: TreeNode): string {
  // Prefer the harness stamped onto the node by tree() (same resolver);
  // resolve here only for nodes built outside the store (tests).
  const stamped = n.harness;
  const resolved = !stamped && n.model ? resolveRunHarness(n.model) : null;
  const harness = stamped
    ? { id: stamped.profileId, tier: stamped.tier, evalStatus: "", editFormat: stamped.editFormat, repair: stamped.repair, source: stamped.source }
    : resolved
      ? { id: resolved.profile.id, tier: resolved.profile.tier, evalStatus: resolved.profile.evalStatus, editFormat: resolved.profile.editFormat, repair: resolved.profile.toolCall.repair, source: resolved.source }
      : null;
  const spent = n.tokensIn + n.tokensOut;
  const rows: Array<[string, string]> = [
    ["role", n.role],
    ["kind", n.kind === "tool" ? "tool worker (zero tokens)" : n.kind === "hook" ? "lifecycle hook" : n.kind === "compaction" ? "compaction (survival contract)" : n.kind],
    ["status", n.status],
    ["model", n.model ?? "—"],
    ["harness", harness ? `${harness.id} (${harness.tier}${harness.evalStatus ? `, ${harness.evalStatus}` : ""}, ${harness.source} match · edits ${harness.editFormat} · repair ${harness.repair})` : "—"],
    ["tokens", `${fmtTokens(n.tokensIn)} in · ${fmtTokens(n.tokensOut)} out`],
    ["budget", n.budgetTokens ? `${fmtTokens(spent)} / ${fmtTokens(n.budgetTokens)}` : "—"],
    ["cost", fmtUsd(n.costUsd)],
    ["tests", n.testStatus ?? "—"],
    ["started", new Date(n.startedAt).toISOString().slice(0, 19).replace("T", " ")],
    ["result", n.result ?? "—"],
  ];
  return `<dl class="detail">${rows
    .map(([k, v]) => `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`)
    .join("")}</dl>`;
}

function renderTreeNodes(nodes: TreeNode[]): string {
  if (!nodes.length) return `<p class="empty">No agent activity yet. POST /api/tree/event or start a session.</p>`;
  const render = (list: TreeNode[]): string =>
    `<ul class="tree">${list
      .map((n) => {
        const open = hasRunning(n) ? " open" : "";
        const kids = n.children.length
          ? `<details class="branch"${open}><summary>${n.children.length} subagent${n.children.length === 1 ? "" : "s"}</summary>${render(n.children)}</details>`
          : "";
        const hookDecision = n.kind === "hook" ? (n.result ?? "").split(/[:\s]/)[0] ?? "" : "";
        return (
          `<li data-node-id="${escapeHtml(n.id)}"${n.kind === "hook" ? ' class="node-hook"' : n.kind === "compaction" ? ' class="node-compaction"' : ""}>${statusDot(n.status)}` +
          `<button type="button" class="node-btn" data-node="${escapeHtml(n.id)}">` +
          `<span class="role">${escapeHtml(n.role)}</span> <span class="task">${escapeHtml(n.task)}</span></button>` +
          (n.model ? ` <span class="model">${escapeHtml(n.model)}</span>` : "") +
          ` <span class="status">${escapeHtml(n.status)}</span>` +
          (hookDecision ? ` <span class="hook-decision hook-decision-${escapeHtml(hookDecision)}">${escapeHtml(hookDecision)}</span>` : "") +
          `<details class="node-detail-wrap"><summary>detail</summary>${nodeDetail(n)}</details>${kids}</li>`
        );
      })
      .join("")}</ul>`;
  return render(nodes);
}

function renderSessions(state: WebState): string {
  if (!state.sessions.length) return `<p class="empty">No sessions yet.</p>`;
  const rows = state.sessions
    .map(
      (s) =>
        `<tr><td class="mono">${escapeHtml(s.id)}</td><td class="num">${s.messages}</td>` +
        `<td>${escapeHtml(new Date(s.created || 0).toISOString().slice(0, 19).replace("T", " "))}</td>` +
        `<td class="mono">${escapeHtml(s.cwd)}</td>` +
        `<td>${s.harness ? `${escapeHtml(s.harness.profileId)} <span class="tier">${escapeHtml(s.harness.tier)} · ${escapeHtml(s.harness.source)} · edits ${escapeHtml(s.harness.editFormat)} · repair ${escapeHtml(s.harness.repair)}</span>` : '<span class="dim">default lane</span>'}</td></tr>`,
    )
    .join("");
  return `<table><thead><tr><th>Session</th><th class="num">Msgs</th><th>Created</th><th>cwd</th><th>Harness profile</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function renderBand(band: BandState): string {
  // P5.5: every stat carries a full label (wide) + short label
  // (narrow) and a title with the untruncated value — at 420px the
  // Band wraps instead of ellipsising (CSS media query below).
  // W2: <wbr> after _ and = so narrow wraps break at token joints
  // ("reasoning_<wbr>effort=<wbr>medium") instead of mid-word.
  // Safe post-escape: neither char is altered by escapeHtml.
  const wbr = (s: string) => escapeHtml(s).replace(/([_=])/g, "$1<wbr>");
  const stat = (label: string, short: string, value: string, sub = "") =>
    `<div class="stat"><span class="stat-label"><span class="lbl-full">${escapeHtml(label)}</span><span class="lbl-short">${escapeHtml(short)}</span></span>` +
    `<span class="stat-value" title="${escapeHtml(sub ? `${value} — ${sub}` : value)}">${wbr(value)}</span>${sub ? `<span class="stat-sub">${wbr(sub)}</span>` : ""}</div>`;
  return (
    stat("task cost", "cost", fmtUsd(band.costUsd), band.unpricedModels ? `priced models only · ${band.unpricedModels} unpriced` : "all recorded usage") +
    stat("tokens", "tokens", `${fmtTokens(band.tokensIn)} in · ${fmtTokens(band.tokensOut)} out`) +
    stat("active task", "task", band.activeTask ?? "idle", band.activeTask ? fmtMs(band.activeElapsedMs) : "") +
    stat("model · harness", "model", band.activeModel ?? "—", band.activeHarness ?? "") +
    stat("effort", "effort", band.activeEffort ?? "—", band.activeEffort ? "profile reasoning × role floor" : "no active node") +
    stat("tests", "tests", band.testStatus.toUpperCase(), band.testDetail) +
    stat("agents", "agents", `${band.runningNodes} running`, `${band.totalNodes} nodes total`) +
    (band.intelligence
      ? stat("intelligence", "intel", `${band.intelligence.mode}${band.intelligence.level ? ` · ${band.intelligence.level}` : ""}`, band.intelligence.model ? `${band.intelligence.model} (${band.intelligence.localOrCloud ?? "?"})` : "no routing decision yet") +
        stat("escalations", "esc", String(band.intelligence.escalations), band.intelligence.lastEscalation ?? "none recorded") +
        stat("tribunal", "tribunal", band.intelligence.tribunal ?? "—", `${band.intelligence.memories} memories retrieved`)
      : "") +
    band.lanes.map((l) => {
      const pct = Math.round(l.fraction * 100);
      const hot = l.fraction >= 0.8;
      const cap = l.capTokens != null ? fmtTokens(l.capTokens) : "uncapped";
      const value = `${l.capped ? "CAPPED · " : ""}${pct}% · ${fmtTokens(l.usedTokens)}/${cap}`;
      const sub = `resets in ${fmtResetIn(l.resetInMs)} · ${l.requests} req${l.provisional ? " · provisional cap" : ""}`;
      const bar = `<span class="lane-bar${hot ? " hot" : ""}"><i style="width:${Math.min(100, pct)}%"></i></span>`;
      return `<div class="stat stat-lane"><span class="stat-label"><span class="lbl-full">lane · ${escapeHtml(l.lane)}</span><span class="lbl-short">${escapeHtml(l.lane)}</span></span><span class="stat-value" title="${escapeHtml(`${value} — ${sub}`)}">${escapeHtml(value)}</span><span class="stat-sub">${escapeHtml(sub)}</span>${bar}</div>`;
    }).join("")
  );
}

function renderTasks(tasks: TaskRow[]): string {
  if (!tasks.length) return `<p class="empty">No tasks recorded yet.</p>`;
  const rows = tasks
    .map(
      (t) =>
        `<tr data-status="${escapeHtml(t.status)}" data-title="${escapeHtml(t.title.toLowerCase())}">` +
        `<td>${escapeHtml(t.title)}</td><td><span class="pill pill-${escapeHtml(t.status)}">${escapeHtml(t.status)}</span></td>` +
        `<td class="num">${fmtUsd(t.costUsd)}</td><td class="num">${fmtTokens(t.tokensIn + t.tokensOut)}</td>` +
        `<td class="num">${fmtMs(t.durationMs)}</td><td class="num">${Math.round(t.reuse * 100)}%</td>` +
        `<td>${escapeHtml(t.tests)}</td><td class="num">${t.nodes}</td></tr>`,
    )
    .join("");
  return `<table id="board-table"><thead><tr><th>Task</th><th>Status</th><th class="num">Cost</th><th class="num">Tokens</th><th class="num">Time</th><th class="num">Reuse*</th><th>Tests</th><th class="num">Nodes</th></tr></thead><tbody>${rows}</tbody></table>
<p class="note">*Reuse = share of the task's nodes executed by zero-token tool workers (deterministic work that never touched a model).</p>`;
}

function fmtDelta(n: number, fmt: (v: number) => string): string {
  if (n === 0) return "±0";
  return `${n > 0 ? "+" : "−"}${fmt(Math.abs(n))}`;
}

function runOptionLabel(r: WorkflowRunSummary): string {
  return `${r.workflow} · ${r.startedAt.slice(0, 16).replace("T", " ")} · ${r.status} · ${fmtTokens(r.tokens)} tok`;
}

/** Two-run picker for the workflow comparison (P5.5). */
export function renderCompareControls(state: BoardState): string {
  const runs = state.workflowRuns;
  if (runs.length < 2) return "";
  const sel = state.compare;
  const options = (selectedId?: string) =>
    runs
      .map((r) => `<option value="${escapeHtml(r.id)}"${r.id === selectedId ? " selected" : ""}>${escapeHtml(runOptionLabel(r))}</option>`)
      .join("");
  return `<div class="controls compare-controls"><span class="compare-label">Compare workflow runs</span>` +
    `<select id="compare-a" aria-label="First run">${options(sel?.a.id)}</select>` +
    `<select id="compare-b" aria-label="Second run">${options(sel?.b.id)}</select>` +
    `<button type="button" id="compare-btn">Compare</button></div>`;
}

/** Server-rendered workflow run comparison (P5.5). */
export function renderCompare(state: BoardState): string {
  if (state.compareError) return `<p class="empty">Comparison unavailable: ${escapeHtml(state.compareError)}</p>`;
  const d = state.compare;
  if (!d) return "";
  const head = (r: WorkflowRunSummary) =>
    `${escapeHtml(r.id)} · ${escapeHtml(r.startedAt.slice(0, 16).replace("T", " "))} · ${escapeHtml(r.status)} · ${escapeHtml(r.mode)}${r.pack ? ` · pack ${escapeHtml(r.pack)}` : ""}`;
  const rows = d.steps
    .map((s) => {
      const outcome = s.outcomeChanged ? ` <span class="pill pill-error">${escapeHtml(s.statusA)} → ${escapeHtml(s.statusB)}</span>` : ` <span class="dim">${escapeHtml(s.statusB)}</span>`;
      return `<tr${s.outcomeChanged ? ' class="row-changed"' : ""}><td class="mono">${escapeHtml(s.key)}</td><td>${escapeHtml(s.kind)}</td>` +
        `<td>${outcome}</td><td class="num">${fmtDelta(s.tokensDelta, fmtTokens)}</td>` +
        `<td class="num">${fmtDelta(s.msDelta, fmtMs)}</td><td class="num">${fmtDelta(s.costDelta, fmtUsd)}</td></tr>`;
    })
    .join("");
  const only = [
    d.onlyA.length ? `only in A: ${d.onlyA.map(escapeHtml).join(", ")}` : "",
    d.onlyB.length ? `only in B: ${d.onlyB.map(escapeHtml).join(", ")}` : "",
  ].filter(Boolean).join(" · ");
  return `<div class="board-card compare-card"><h3>${escapeHtml(d.workflow)} — run comparison</h3>
<p class="note">A: ${head(d.a)}<br>B: ${head(d.b)}</p>
<p class="compare-totals">Δ tokens <strong>${fmtDelta(d.totals.tokensDelta, fmtTokens)}</strong> · Δ cost <strong>${fmtDelta(d.totals.costDelta, fmtUsd)}</strong> · Δ time <strong>${fmtDelta(d.totals.wallMsDelta, fmtMs)}</strong> (B − A)</p>
<table><thead><tr><th>Step</th><th>Kind</th><th>Outcome</th><th class="num">Δ tokens</th><th class="num">Δ time</th><th class="num">Δ cost</th></tr></thead><tbody>${rows}</tbody></table>
${only ? `<p class="note">${only}</p>` : ""}</div>`;
}

function renderMoa(boards: MoaBoardView[]): string {
  if (!boards.length) return `<p class="empty">No team boards yet. Run a MoA team to populate this view.</p>`;
  return boards
    .map((b) => {
      const cards = (list: MoaBoardView["proposals"]) =>
        list.length
          ? `<table><thead><tr><th>Agent</th><th>Model</th><th>Status</th><th class="num">ms</th><th class="num">Tokens</th><th>Lane</th><th>Note</th></tr></thead><tbody>${list
              .map(
                (c) =>
                  `<tr><td class="agent-cell">${escapeHtml(c.agent)}</td><td class="mono model-cell" title="${escapeHtml(c.model ?? "")}">${escapeHtml(c.model ?? "—")}</td><td>${escapeHtml(c.status)}</td><td class="num">${c.ms ?? "—"}</td><td class="num">${c.tokensIn == null ? "—" : `${c.tokensEstimated ? "~" : ""}${fmtTokens(c.tokensIn + (c.tokensOut ?? 0))}${c.tokensEstimated ? " est" : ""}`}</td><td>${escapeHtml(c.lane ?? "—")}</td><td>${escapeHtml(c.note ?? "")}</td></tr>`,
              )
              .join("")}</tbody></table>`
          : `<p class="empty">none</p>`;
      return `<div class="board-card"><h3>${escapeHtml(b.name)} <span class="pill pill-${escapeHtml(b.status)}">${escapeHtml(b.status)}</span></h3>
<p class="mission">${escapeHtml(b.mission)}</p>
<h4>Proposals (layer 1)</h4>${cards(b.proposals)}
<h4>Critics (layer 2)</h4>${cards(b.critics)}
<p class="note">Synthesis is recorded on the board mission log; updated ${escapeHtml(b.updatedAt)}. Tokens without ~ are provider-reported usage; ~… est are chars/4 estimates.</p></div>`;
    })
    .join("");
}

function renderSwarm(swarms: SwarmView[]): string {
  if (!swarms.length) return `<p class="empty">No swarms in this repository yet.</p>`;
  const rows = swarms
    .map(
      (s) =>
        `<tr><td class="mono">${escapeHtml(s.id)}</td><td>${escapeHtml(s.status)}</td><td class="num">${s.tasks}</td><td class="num">${s.ready}</td><td class="num">${s.failed}</td><td class="mono">${escapeHtml(s.worktrees.join(", ") || "—")}</td></tr>`,
    )
    .join("");
  return `<table><thead><tr><th>Swarm</th><th>Status</th><th class="num">Tasks</th><th class="num">Ready</th><th class="num">Failed</th><th>Worktrees</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function renderCheckpoints(cps: BoardState["checkpoints"]): string {
  if (!cps.length) return `<p class="empty">No checkpoints for this project yet.</p>`;
  return cps
    .map(
      (c) =>
        `<div class="board-card"><h3 class="mono">${escapeHtml(c.id)}</h3><p class="note">${escapeHtml(new Date(c.ts).toISOString().slice(0, 19).replace("T", " "))} · ${c.files.length} file(s)</p><ul class="files">${c.files
          .map(
            (f) =>
              `<li><button type="button" class="diff-btn mono" data-file="${escapeHtml(f)}">${escapeHtml(f)}</button></li>`,
          )
          .join("")}</ul></div>`,
    )
    .join("");
}

function renderProviders(p: BoardState["providers"]): string {
  const configured = p.configured.length
    ? `<p class="note">Configured providers: ${p.configured.map(escapeHtml).join(", ")}</p>`
    : `<p class="note">No custom providers configured (built-in lanes only).</p>`;
  if (!p.rows.length) return configured + `<p class="empty">No usage recorded yet.</p>`;
  const rows = p.rows
    .map(
      (r) =>
        `<tr><td class="mono">${escapeHtml(r.model)}</td><td class="num">${fmtTokens(r.tokensIn)}</td><td class="num">${fmtTokens(r.tokensOut)}</td><td class="num">${r.priced ? fmtUsd(r.costUsd) : "unpriced"}</td><td class="num">${r.avgMs == null ? "—" : fmtMs(r.avgMs)}</td></tr>`,
    )
    .join("");
  return `${configured}<table><thead><tr><th>Model</th><th class="num">Tokens in</th><th class="num">Tokens out</th><th class="num">Cost</th><th class="num">Avg latency</th></tr></thead><tbody>${rows}</tbody></table>
<p class="note">Latency = mean MoA card duration per model; — means no timed cards yet. Costs from the usage ledger (~/.ra/usage.json).</p>`;
}

/**
 * Hand-computed sparkline path (P5.5): points laid out left→right,
 * consecutive same-lane points form one polyline segment — live in
 * brass, recorded in stone grey. No chart library, no JS needed.
 */
export function sparklineSvg(points: BenchTrendPoint[], pick: (p: BenchTrendPoint) => number, domain: [number, number], height = 16): string {
  const w = 64;
  const h = height;
  const pad = 2;
  const [lo, hi] = domain;
  const span = hi - lo || 1;
  const x = (i: number) => (points.length === 1 ? w / 2 : pad + (i * (w - pad * 2)) / (points.length - 1));
  const y = (v: number) => h - pad - ((Math.min(hi, Math.max(lo, v)) - lo) / span) * (h - pad * 2);
  const segments: string[] = [];
  // Group consecutive same-lane points; a lane change starts a new
  // group seeded with the boundary point so the line stays
  // continuous while the colour marks the switch. Dots are drawn
  // once per point, coloured by the point's own lane.
  const groups: Array<{ live: boolean; idx: number[] }> = [];
  points.forEach((p, i) => {
    const g = groups[groups.length - 1];
    if (!g || g.live !== p.live) groups.push({ live: p.live, idx: i > 0 ? [i - 1, i] : [i] });
    else g.idx.push(i);
  });
  for (const g of groups) {
    if (g.idx.length < 2) continue;
    const d = g.idx.map((i) => `${x(i).toFixed(1)},${y(pick(points[i]!)).toFixed(1)}`).join(" ");
    segments.push(`<polyline class="${g.live ? "spark-live" : "spark-rec"}" points="${d}"/>`);
  }
  points.forEach((p, i) => {
    segments.push(`<circle class="${p.live ? "spark-live" : "spark-rec"}-dot" cx="${x(i).toFixed(1)}" cy="${y(pick(p)).toFixed(1)}" r="1.6"/>`);
  });
  const title = points
    .map((p) => `${p.date} ${p.suite} pass@1 ${(p.passAt1 * 100).toFixed(0)}% · median ${fmtTokens(p.medianTokens)} tok · unexec ${p.unexecutableRate != null ? `${(p.unexecutableRate * 100).toFixed(1)}% (${p.unexecutableExact ? "exact" : "proxy"})` : "n/a"}${p.live ? "" : " (recorded)"}`)
    .join("\n");
  return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img"><title>${escapeHtml(title)}</title>${segments.join("")}</svg>`;
}

function trendCell(trend: BenchTrendPoint[], paretoOptimal = false): string {
  if (!trend.length) return '<span class="dim">no bench runs</span>';
  const toks = trend.map((p) => p.medianTokens);
  const lo = Math.min(...toks);
  const hi = Math.max(...toks);
  const pad = (hi - lo) * 0.15 || Math.max(1, hi * 0.1);
  const last = trend[trend.length - 1]!;
  const star = paretoOptimal ? ' <span class="pareto-star" title="Pareto-optimal: no profile beats this pass@1 at lower median tokens">★</span>' : "";
  const unexec = last.unexecutableRate != null ? ` · unexec ${(last.unexecutableRate * 100).toFixed(1)}%${last.unexecutableExact ? "" : " (proxy)"}` : "";
  return `<span class="trend-cell">${sparklineSvg(trend, (p) => p.passAt1, [0, 1], 16)}${sparklineSvg(trend, (p) => p.medianTokens, [lo - pad, hi + pad], 11)}<span class="trend-last">${(last.passAt1 * 100).toFixed(0)}% · ${fmtTokens(last.medianTokens)} tok${unexec}${star}</span></span>`;
}

/** P6.4: profile ids on the pass@1-vs-tokens frontier (latest points). */
function paretoOptimalProfiles(rows: HarnessRow[]): Set<string> {
  const points = rows
    .filter((r) => r.trend.length)
    .map((r) => ({ id: r.id, last: r.trend[r.trend.length - 1]! }));
  const out = new Set<string>();
  for (const p of points) {
    const dominated = points.some(
      (o) => o.id !== p.id && o.last.passAt1 >= p.last.passAt1 && o.last.medianTokens <= p.last.medianTokens && (o.last.passAt1 > p.last.passAt1 || o.last.medianTokens < p.last.medianTokens),
    );
    if (!dominated) out.add(p.id);
  }
  return out;
}

function gateCell(gate: GateStateEntry | null): string {
  if (!gate) return '<span class="dim">not gated</span>';
  const delta =
    gate.deltaPassAt1 === null ? "" : ` Δ${gate.deltaPassAt1 >= 0 ? "+" : ""}${(gate.deltaPassAt1 * 100).toFixed(1)}%`;
  const warn = gate.tokenWarning ? ' <span class="gate-warn" title="median tokens up >20% at equal pass@1">tok↑</span>' : "";
  const label = gate.verdict === "pass" ? "PASS" : gate.verdict === "fail" ? "FAIL" : "REFUSED";
  return `<span class="gate gate-${gate.verdict}" title="${escapeHtml(gate.reason)}">${label}${delta}</span> <span class="dim">${escapeHtml(gate.date)}</span>${warn}`;
}

function renderHarnessRows(rows: HarnessRow[], smoke: BoardState["smoke"], bench: BenchBoardInfo | null): string {
  const anyLive = rows.some((r) => r.trend.some((p) => p.live));
  const anyTrend = rows.some((r) => r.trend.length);
  const paretoSet = paretoOptimalProfiles(rows);
  const body = rows
    .map((r) => {
      const benchCell = r.bench
        ? `${(r.bench.passAt1 * 100).toFixed(0)}% <span class="dim">${escapeHtml(r.bench.suite)}${r.bench.live ? "" : " recorded"}</span>`
        : '<span class="dim">—</span>';
      return `<tr><td class="mono">${escapeHtml(r.id)}</td><td class="mono">${escapeHtml(r.model)}</td><td>${escapeHtml(r.tier)}</td><td class="num">${fmtTokens(r.contextBudget)}</td><td>${escapeHtml(r.editFormat)}</td><td>${escapeHtml(r.repair)}</td><td>${escapeHtml(r.evalStatus)}</td><td class="num">${r.smokePassed}/${r.smokeChecks}</td><td class="num">${benchCell}</td><td>${trendCell(r.trend, paretoSet.has(r.id))}</td><td>${gateCell(r.gate)}</td></tr>`;
    })
    .join("");
  const benchLine = bench
    ? `bench ${escapeHtml(bench.runId)}: ${escapeHtml(bench.suite)} · ${escapeHtml(bench.model)} · ${bench.live ? "live" : "recorded lanes (machinery proof, not quality)"} · scaffold ${escapeHtml(bench.scaffoldVersion)} · tuned: ${bench.tuned.length ? escapeHtml(bench.tuned.join(", ")) : "none yet"}`
    : "no bench run yet (P4.10: `ra bench run --suite tb --model <id>`)";
  const trendNote = !anyTrend
    ? "trend: no bench runs yet"
    : anyLive
      ? "trend: pass@1 (top) + median tokens (below) per profile — brass = live, grey = recorded · ★ = Pareto-optimal leg"
      : "trend: no live runs yet — recorded runs shown greyed · ★ = Pareto-optimal leg";
  return `<p id="harness-summary">${rows.length} harness profiles · smoke gate ${smoke.passed}/${smoke.checks} checks ${smoke.ok ? "passing" : "FAILING"} · ${benchLine} · ${trendNote}</p>
<table><thead><tr><th>Profile</th><th>Model</th><th>Tier</th><th class="num">Budget</th><th>Edit</th><th>Repair</th><th>Eval</th><th class="num">Smoke</th><th class="num">Bench pass@1</th><th>Trend</th><th>Gate</th></tr></thead><tbody>${body}</tbody></table>`;
}

const BOARD_CSS = `
:root{--bg:#0e1013;--panel:#14171c;--panel2:#191d24;--line:#262b33;--text:#e6e0d0;--dim:#98917f;--brass:#b08d2f;--brass2:#cfa64a;--ok:#4f9d69;--err:#c0503f;--run:#cfa64a;--saved:#6d7a8c}
*{box-sizing:border-box}
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;background:var(--bg);color:var(--text);font-size:14px;line-height:1.45}
header{display:flex;align-items:baseline;gap:1rem;padding:.9rem 1.4rem;border-bottom:1px solid var(--line)}
header h1{font-family:Georgia,"Times New Roman",serif;font-size:1.3rem;font-weight:600;margin:0;letter-spacing:.02em}
header h1 .eye{color:var(--brass2)}
header .sub{color:var(--dim);font-size:.82rem}
#health{margin-left:auto;color:var(--dim);font-size:.78rem;font-family:ui-monospace,monospace}
#band{display:flex;flex-wrap:wrap;gap:0;border-bottom:2px solid var(--brass);background:var(--panel)}
.stat{display:flex;flex-direction:column;padding:.55rem 1.1rem;border-right:1px solid var(--line);min-width:9rem}
.stat-label{font-size:.66rem;text-transform:uppercase;letter-spacing:.09em;color:var(--dim)}
.lbl-short{display:none}
.stat-value{font-family:ui-monospace,monospace;font-size:1rem;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:22rem}
.stat-sub{font-size:.72rem;color:var(--dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:22rem}
.lane-bar{height:4px;background:var(--panel2);border:1px solid var(--line);margin-top:.35rem;min-width:7rem}
.lane-bar>i{display:block;height:100%;background:var(--brass)}
.lane-bar.hot>i{background:var(--err)}
.pareto-star{color:var(--brass2)}
.stat-lane .stat-value{font-size:.9rem}
nav{display:flex;gap:1rem;padding:.5rem 1.4rem;border-bottom:1px solid var(--line);font-size:.82rem;flex-wrap:wrap}
nav a{color:var(--dim);text-decoration:none}nav a:hover{color:var(--brass2)}
main{display:grid;grid-template-columns:1fr 1fr;gap:1rem;padding:1rem 1.4rem;max-width:1440px;margin:0 auto}
@media(max-width:900px){
  main{grid-template-columns:1fr;padding:.8rem}
  header{flex-wrap:wrap;padding:.8rem}
  header h1{font-size:1.1rem;white-space:nowrap}
  #health{margin-left:0}
  .stat{flex:1 1 42%;min-width:0;padding:.5rem .7rem}
  .stat-value,.stat-sub{max-width:none}
  th,td{white-space:nowrap}
  td.mono{white-space:nowrap;word-break:normal}
  /* W2 narrow fix: wide tables scroll inside their section instead
     of crushing columns to per-character wraps ("PAS SED" headers).
     The section already has overflow-x:auto; min-width gives the
     table its natural width to scroll within. */
  table{min-width:40rem}
  #intelligence-section table{min-width:36rem}
  #intelligence-section th{white-space:nowrap}
  #intelligence-section td{white-space:normal;overflow-wrap:break-word}
  #intelligence-section td:first-child{white-space:nowrap}
  #intelligence-section td.mono{white-space:normal;overflow-wrap:anywhere}
}
@media(max-width:560px){
  /* P5.5 narrow Band: two-column grid, lane strip stacked full-width,
     values wrap instead of truncating; short labels take over. */
  #band{display:grid;grid-template-columns:1fr 1fr}
  .stat{border-bottom:1px solid var(--line);min-width:0;padding:.5rem .7rem}
  .stat-lane{grid-column:1/-1}
  .lbl-full{display:none}
  .lbl-short{display:inline}
  .stat-value,.stat-sub{white-space:normal;overflow:visible;text-overflow:clip;max-width:none;overflow-wrap:break-word}
  .stat-value{font-size:.92rem}
  .lane-bar{min-width:0;width:100%}
  .compare-controls select{max-width:100%}
}
.agent-cell{white-space:nowrap}
.model-cell{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:11.5rem;word-break:normal}
.trend-cell{display:inline-flex;flex-direction:column;gap:1px;vertical-align:middle}
.trend-cell .trend-last{font-family:ui-monospace,monospace;font-size:.72rem;color:var(--dim)}
.gate{font-family:ui-monospace,monospace;font-size:.72rem;padding:.05rem .35rem;border:1px solid var(--line);border-radius:3px;white-space:nowrap}
.gate-pass{color:var(--ok);border-color:var(--ok)}
.gate-fail{color:var(--err);border-color:var(--err)}
.gate-refused{color:var(--dim)}
.gate-warn{color:var(--brass2);font-size:.72rem}
svg.spark{display:block}
.spark-live{fill:none;stroke:var(--brass2);stroke-width:1.4}
.spark-rec{fill:none;stroke:var(--saved);stroke-width:1.4}
.spark-live-dot{fill:var(--brass2)}
.spark-rec-dot{fill:var(--saved)}
.compare-controls{align-items:center}
#intelligence-section h3{font-size:.85rem;color:var(--brass2);margin:1rem 0 .4rem;font-family:Georgia,serif}
.intel-why pre{white-space:pre-wrap;word-break:break-word}
td.dim,.dim{color:var(--dim)}
.compare-label{font-size:.78rem;color:var(--dim);text-transform:uppercase;letter-spacing:.06em}
.compare-controls button{background:var(--panel2);border:1px solid var(--brass);color:var(--brass2);padding:.35rem .8rem;font:inherit;font-size:.82rem;border-radius:2px;cursor:pointer}
.compare-controls button:hover{background:var(--brass);color:#14171c}
.compare-totals{font-family:ui-monospace,monospace;font-size:.85rem}
tr.row-changed td{background:rgba(192,80,63,.08)}
section{background:var(--panel);border:1px solid var(--line);border-radius:3px;padding:.9rem 1rem;min-width:0;overflow-x:auto}
section.wide{grid-column:1/-1}
section h2{font-family:Georgia,"Times New Roman",serif;font-size:1rem;font-weight:600;margin:0 0 .6rem;color:var(--text);border-bottom:1px solid var(--line);padding-bottom:.4rem}
section h2 .kicker{color:var(--brass2);font-size:.72rem;text-transform:uppercase;letter-spacing:.1em;font-family:system-ui,sans-serif;margin-right:.5rem}
h3{font-size:.9rem;margin:.4rem 0}h4{font-size:.78rem;text-transform:uppercase;letter-spacing:.07em;color:var(--dim);margin:.7rem 0 .3rem}
table{border-collapse:collapse;width:100%;font-size:.82rem}
th,td{border-bottom:1px solid var(--line);padding:.35rem .45rem;text-align:left;vertical-align:top}
th{color:var(--dim);font-weight:600;font-size:.7rem;text-transform:uppercase;letter-spacing:.06em}
td.num,th.num{text-align:right;font-family:ui-monospace,monospace}
.mono{font-family:ui-monospace,SFMono-Regular,monospace;font-size:.76rem;word-break:break-all}
.tier,.dim{color:var(--dim)}.empty{color:var(--dim)}.note{color:var(--dim);font-size:.76rem}
.pill{font-size:.7rem;text-transform:uppercase;letter-spacing:.05em;border:1px solid var(--line);padding:.05rem .4rem;border-radius:2px;color:var(--dim)}
.pill-running{color:var(--run);border-color:var(--run)}.pill-done,.pill-completed,.pill-ready,.pill-applied{color:var(--ok);border-color:var(--ok)}
.pill-error,.pill-failed,.pill-cancelled,.pill-conflict{color:var(--err);border-color:var(--err)}
ul.tree{list-style:none;margin:.15rem 0;padding-left:1rem;border-left:1px solid var(--line)}
ul.tree>li{margin:.25rem 0;font-size:.85rem}
.role{font-weight:700;color:var(--brass2)}.model{color:var(--dim);font-family:ui-monospace,monospace;font-size:.76rem}
.status{color:var(--dim);font-size:.72rem;text-transform:uppercase;letter-spacing:.05em}
.dot{display:inline-block;width:.5rem;height:.5rem;border-radius:50%;margin-right:.4rem;background:var(--saved);vertical-align:middle}
.dot-running{background:var(--run)}.dot-done{background:var(--ok)}.dot-error,.dot-cancelled{background:var(--err)}.dot-saved{background:var(--saved)}
.node-btn{background:none;border:none;color:inherit;font:inherit;cursor:pointer;padding:0;text-align:left}
.node-btn:hover .task{color:var(--brass2)}
li.node-hook{border-left:2px solid var(--brass);padding-left:.45rem;margin-left:-.45rem}
li.node-hook .role{color:var(--brass)}
li.node-compaction{border-left:2px solid var(--saved);padding-left:.45rem;margin-left:-.45rem}
li.node-compaction .role{color:var(--saved)}
.hook-decision{font-size:.68rem;text-transform:uppercase;letter-spacing:.05em;border:1px solid var(--line);padding:.02rem .35rem;border-radius:2px;color:var(--dim)}
.hook-decision-block,.hook-decision-failed-closed{color:var(--err);border-color:var(--err)}
.hook-decision-allow,.hook-decision-annotate,.hook-decision-modify{color:var(--ok);border-color:var(--ok)}
details.branch>summary,details.node-detail-wrap>summary{cursor:pointer;color:var(--dim);font-size:.76rem}
dl.detail{display:grid;grid-template-columns:1fr 1fr;gap:.2rem .8rem;margin:.4rem 0 .4rem 1rem;font-size:.8rem}
dl.detail dt{color:var(--dim);font-size:.7rem;text-transform:uppercase;letter-spacing:.05em}
dl.detail dd{margin:0;font-family:ui-monospace,monospace;font-size:.78rem;word-break:break-word}
#node-panel{border-left:3px solid var(--brass)}
.controls{display:flex;gap:.6rem;margin-bottom:.6rem;flex-wrap:wrap}
.controls input,.controls select{background:var(--panel2);border:1px solid var(--line);color:var(--text);padding:.35rem .5rem;font:inherit;font-size:.82rem;border-radius:2px}
.board-card{border:1px solid var(--line);border-radius:3px;padding:.6rem .8rem;margin-bottom:.6rem;background:var(--panel2)}
.mission{color:var(--dim);font-size:.84rem}
ul.files{list-style:none;padding:0;margin:.3rem 0}
.diff-btn{background:none;border:none;color:var(--brass2);cursor:pointer;font:inherit;padding:.1rem 0}
.diff-btn:hover{text-decoration:underline}
pre.diff{background:#0a0c0f;border:1px solid var(--line);padding:.7rem;overflow:auto;font-size:.76rem;max-height:22rem}
.diff-add{color:var(--ok)}.diff-remove{color:var(--err)}
footer{padding:.8rem 1.4rem;color:var(--dim);font-size:.78rem;border-top:1px solid var(--line)}
code{font-family:ui-monospace,monospace;color:var(--brass2)}
`;

const CLIENT_JS = `
const stateEl = document.getElementById('ra-state');
let state = JSON.parse(stateEl.textContent);
const openBranches = new Set();
function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
function fmtMs(ms) { if (ms < 1000) return Math.round(ms) + 'ms'; const s = ms / 1000; if (s < 60) return s.toFixed(1) + 's'; const m = Math.floor(s / 60); return m + 'm ' + Math.round(s - m * 60) + 's'; }
function fmtTokens(n) { if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M'; if (n >= 1000) return (n / 1000).toFixed(1) + 'k'; return String(n); }
function fmtUsd(n) { return '$' + n.toFixed(n >= 1 ? 2 : 4); }
function findNode(nodes, id) { for (const n of nodes) { if (n.id === id) return n; const f = findNode(n.children || [], id); if (f) return f; } return null; }
function renderBand(band) {
  const host = document.getElementById('band'); host.textContent = '';
  const stats = [
    ['task cost', 'cost', fmtUsd(band.costUsd), band.unpricedModels ? 'priced models only · ' + band.unpricedModels + ' unpriced' : 'all recorded usage'],
    ['tokens', 'tokens', fmtTokens(band.tokensIn) + ' in · ' + fmtTokens(band.tokensOut) + ' out', ''],
    ['active task', 'task', band.activeTask || 'idle', band.activeTask ? fmtMs(band.activeElapsedMs) : ''],
    ['model · harness', 'model', band.activeModel || '—', band.activeHarness || ''],
    ['effort', 'effort', band.activeEffort || '—', band.activeEffort ? 'profile reasoning × role floor' : 'no active node'],
    ['tests', 'tests', band.testStatus.toUpperCase(), band.testDetail],
    ['agents', 'agents', band.runningNodes + ' running', band.totalNodes + ' nodes total'],
  ];
  if (band.intelligence) {
    stats.push(['intelligence', 'intel', band.intelligence.mode + (band.intelligence.level ? ' · ' + band.intelligence.level : ''), band.intelligence.model ? band.intelligence.model + ' (' + (band.intelligence.localOrCloud || '?') + ')' : 'no routing decision yet']);
    stats.push(['escalations', 'esc', String(band.intelligence.escalations), band.intelligence.lastEscalation || 'none recorded']);
    stats.push(['tribunal', 'tribunal', band.intelligence.tribunal || '—', band.intelligence.memories + ' memories retrieved']);
  }
  const statLabel = (full, short) => {
    const s = el('span', 'stat-label');
    s.appendChild(el('span', 'lbl-full', full));
    s.appendChild(el('span', 'lbl-short', short));
    return s;
  };
  // W2: <wbr> at _ and = joints (DOM nodes, never innerHTML) so
  // narrow wraps break at token joints, mirroring the server render.
  const wbrText = (parent, text) => {
    const parts = String(text).split(/([_=])/);
    for (const p of parts) {
      if (!p) continue;
      parent.appendChild(document.createTextNode(p));
      if (p === '_' || p === '=') parent.appendChild(document.createElement('wbr'));
    }
  };
  for (const [label, short, value, sub] of stats) {
    const d = el('div', 'stat');
    d.appendChild(statLabel(label, short));
    const v = el('span', 'stat-value');
    wbrText(v, value);
    v.title = sub ? value + ' — ' + sub : value;
    d.appendChild(v);
    if (sub) { const s = el('span', 'stat-sub'); wbrText(s, sub); d.appendChild(s); }
    host.appendChild(d);
  }
  for (const l of band.lanes || []) {
    const pct = Math.round(l.fraction * 100);
    const d = el('div', 'stat stat-lane');
    d.appendChild(statLabel('lane · ' + l.lane, l.lane));
    const laneValue = (l.capped ? 'CAPPED · ' : '') + pct + '% · ' + fmtTokens(l.usedTokens) + '/' + (l.capTokens != null ? fmtTokens(l.capTokens) : 'uncapped');
    const lv = el('span', 'stat-value', laneValue);
    d.appendChild(lv);
    const mins = Math.round(l.resetInMs / 60000);
    const resetIn = l.resetInMs <= 0 ? 'now' : mins < 60 ? mins + 'm' : Math.floor(mins / 60) + 'h ' + (mins % 60) + 'm';
    const laneSub = 'resets in ' + resetIn + ' · ' + l.requests + ' req' + (l.provisional ? ' · provisional cap' : '');
    lv.title = laneValue + ' — ' + laneSub;
    d.appendChild(el('span', 'stat-sub', laneSub));
    const bar = el('span', 'lane-bar' + (l.fraction >= 0.8 ? ' hot' : ''));
    const fill = el('i'); fill.style.width = Math.min(100, pct) + '%';
    bar.appendChild(fill);
    d.appendChild(bar);
    host.appendChild(d);
  }
}
function renderTreeInto(container, nodes) {
  container.textContent = '';
  if (!nodes.length) { container.appendChild(el('p', 'empty', 'No agent activity yet.')); return; }
  const build = (list) => {
    const ul = el('ul', 'tree');
    for (const n of list) {
      const li = el('li'); li.dataset.nodeId = n.id;
      const dot = el('span', 'dot dot-' + n.status); dot.title = n.status; li.appendChild(dot);
      const btn = el('button', 'node-btn'); btn.type = 'button'; btn.dataset.node = n.id;
      btn.appendChild(el('span', 'role', n.role));
      btn.appendChild(el('span', 'task', ' ' + n.task));
      btn.addEventListener('click', () => showNode(n.id));
      li.appendChild(btn);
      if (n.model) li.appendChild(el('span', 'model', ' ' + n.model));
      li.appendChild(el('span', 'status', ' ' + n.status));
      if (n.kind === 'hook') {
        li.className = 'node-hook';
        const decision = (n.result || '').split(/[:\s]/)[0] || '';
        if (decision) li.appendChild(el('span', 'hook-decision hook-decision-' + decision, decision));
      }
      if (n.kind === 'compaction') li.className = 'node-compaction';
      if (n.children && n.children.length) {
        const det = el('details', 'branch');
        const running = JSON.stringify(n).includes('"status":"running"');
        if (running || openBranches.has(n.id)) det.open = true;
        det.addEventListener('toggle', () => { if (det.open) openBranches.add(n.id); else openBranches.delete(n.id); });
        det.appendChild(el('summary', null, n.children.length + ' subagent' + (n.children.length === 1 ? '' : 's')));
        det.appendChild(build(n.children));
        li.appendChild(det);
      }
      ul.appendChild(li);
    }
    return ul;
  };
  container.appendChild(build(nodes));
}
function showNode(id) {
  const n = findNode(state.tree, id);
  const panel = document.getElementById('node-panel-body');
  panel.textContent = '';
  if (!n) { panel.appendChild(el('p', 'empty', 'Node not found.')); return; }
  panel.appendChild(el('h3', null, n.role + ' — ' + n.task));
  const dl = el('dl', 'detail');
  const rows = [['kind', n.kind === 'compaction' ? 'compaction (survival contract)' : n.kind], ['status', n.status], ['model', n.model || '—'], ['harness', n.harness ? n.harness.profileId + ' (' + n.harness.tier + ', ' + n.harness.source + ' match · edits ' + n.harness.editFormat + ' · repair ' + n.harness.repair + ')' : '—'], ['tokens', fmtTokens(n.tokensIn) + ' in · ' + fmtTokens(n.tokensOut) + ' out'], ['budget', n.budgetTokens ? fmtTokens(n.tokensIn + n.tokensOut) + ' / ' + fmtTokens(n.budgetTokens) : '—'], ['cost', fmtUsd(n.costUsd)], ['tests', n.testStatus || '—'], ['result', n.result || '—']];
  for (const [k, v] of rows) { const d = el('div'); d.appendChild(el('dt', null, k)); d.appendChild(el('dd', null, String(v))); dl.appendChild(d); }
  panel.appendChild(dl);
}
function applyBoardFilter() {
  const q = (document.getElementById('board-filter').value || '').toLowerCase();
  const st = document.getElementById('board-status').value;
  for (const tr of document.querySelectorAll('#board-table tbody tr')) {
    const okQ = !q || (tr.dataset.title || '').includes(q);
    const okS = !st || tr.dataset.status === st;
    tr.style.display = okQ && okS ? '' : 'none';
  }
}
function renderTasksInto(container, tasks) {
  container.textContent = '';
  if (!tasks.length) { container.appendChild(el('p', 'empty', 'No tasks recorded yet.')); return; }
  const table = el('table'); table.id = 'board-table';
  const thead = el('thead'); const htr = el('tr');
  for (const h of ['Task', 'Status', 'Cost', 'Tokens', 'Time', 'Reuse*', 'Tests', 'Nodes']) htr.appendChild(el('th', null, h));
  thead.appendChild(htr); table.appendChild(thead);
  const tbody = el('tbody');
  for (const t of tasks) {
    const tr = el('tr'); tr.dataset.status = t.status; tr.dataset.title = t.title.toLowerCase();
    tr.appendChild(el('td', null, t.title));
    const pillTd = el('td'); pillTd.appendChild(el('span', 'pill pill-' + t.status, t.status)); tr.appendChild(pillTd);
    tr.appendChild(el('td', 'num', fmtUsd(t.costUsd)));
    tr.appendChild(el('td', 'num', fmtTokens(t.tokensIn + t.tokensOut)));
    tr.appendChild(el('td', 'num', fmtMs(t.durationMs)));
    tr.appendChild(el('td', 'num', Math.round(t.reuse * 100) + '%'));
    tr.appendChild(el('td', null, t.tests));
    tr.appendChild(el('td', 'num', String(t.nodes)));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody); container.appendChild(table);
  container.appendChild(el('p', 'note', '*Reuse = share of the task nodes executed by zero-token tool workers.'));
  applyBoardFilter();
}
function renderSessionsInto(container, sessions) {
  container.textContent = '';
  if (!sessions.length) { container.appendChild(el('p', 'empty', 'No sessions yet.')); return; }
  const table = el('table');
  const thead = el('thead'); const htr = el('tr');
  for (const h of ['Session', 'Msgs', 'Created', 'cwd', 'Harness profile']) htr.appendChild(el('th', null, h));
  thead.appendChild(htr); table.appendChild(thead);
  const tbody = el('tbody');
  for (const s of sessions) {
    const tr = el('tr');
    tr.appendChild(el('td', 'mono', s.id));
    tr.appendChild(el('td', 'num', String(s.messages)));
    tr.appendChild(el('td', null, new Date(s.created || 0).toISOString().slice(0, 19).replace('T', ' ')));
    tr.appendChild(el('td', 'mono', s.cwd));
    tr.appendChild(el('td', null, s.harness ? s.harness.profileId + ' (' + s.harness.tier + ' · ' + s.harness.source + ' · edits ' + s.harness.editFormat + ' · repair ' + s.harness.repair + ')' : 'default lane'));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody); container.appendChild(table);
}
function render(s) {
  state = s;
  document.getElementById('health').textContent = 'daemon pid ' + s.health.pid + ' · up ' + Math.round(s.health.uptimeMs / 1000) + 's · ' + s.generatedAt;
  document.getElementById('session-count').textContent = s.sessions.length + ' session(s)';
  renderBand(s.band);
  renderTasksInto(document.getElementById('board'), s.tasks);
  renderTreeInto(document.getElementById('tree'), s.tree);
  renderSessionsInto(document.getElementById('sessions'), s.sessions);
}
document.getElementById('board-filter').addEventListener('input', applyBoardFilter);
document.getElementById('board-status').addEventListener('change', applyBoardFilter);
for (const btn of document.querySelectorAll('.node-btn')) btn.addEventListener('click', () => showNode(btn.dataset.node));
for (const btn of document.querySelectorAll('.diff-btn')) btn.addEventListener('click', async () => {
  const out = document.getElementById('diff-out');
  out.textContent = 'loading…';
  try {
    const r = await fetch('/api/diff?file=' + encodeURIComponent(btn.dataset.file));
    const body = await r.json();
    out.textContent = '';
    if (!r.ok) { out.appendChild(el('p', 'empty', body.error || 'no diff')); return; }
    const pre = el('pre', 'diff');
    for (const line of body.diff) {
      const span = el('span', line.type === 'add' ? 'diff-add' : line.type === 'remove' ? 'diff-remove' : '', (line.type === 'add' ? '+ ' : line.type === 'remove' ? '- ' : '  ') + line.text + '\\n');
      pre.appendChild(span);
    }
    out.appendChild(pre);
  } catch { out.textContent = 'diff unavailable'; }
});
function fmtDelta(n, fmt) { if (n === 0) return '±0'; return (n > 0 ? '+' : '−') + fmt(Math.abs(n)); }
function renderCompareInto(container, d) {
  container.textContent = '';
  const card = el('div', 'board-card compare-card');
  card.appendChild(el('h3', null, d.workflow + ' — run comparison'));
  const head = (r) => r.id + ' · ' + r.startedAt.slice(0, 16).replace('T', ' ') + ' · ' + r.status + ' · ' + r.mode + (r.pack ? ' · pack ' + r.pack : '');
  const note = el('p', 'note');
  note.appendChild(document.createTextNode('A: ' + head(d.a)));
  note.appendChild(el('br'));
  note.appendChild(document.createTextNode('B: ' + head(d.b)));
  card.appendChild(note);
  card.appendChild(el('p', 'compare-totals', 'Δ tokens ' + fmtDelta(d.totals.tokensDelta, fmtTokens) + ' · Δ cost ' + fmtDelta(d.totals.costDelta, fmtUsd) + ' · Δ time ' + fmtDelta(d.totals.wallMsDelta, fmtMs) + ' (B − A)'));
  const table = el('table');
  const thead = el('thead'); const htr = el('tr');
  for (const h of ['Step', 'Kind', 'Outcome', 'Δ tokens', 'Δ time', 'Δ cost']) htr.appendChild(el('th', null, h));
  thead.appendChild(htr); table.appendChild(thead);
  const tbody = el('tbody');
  for (const s of d.steps) {
    const tr = el('tr', s.outcomeChanged ? 'row-changed' : '');
    tr.appendChild(el('td', 'mono', s.key));
    tr.appendChild(el('td', null, s.kind));
    const oc = el('td');
    oc.appendChild(el('span', s.outcomeChanged ? 'pill pill-error' : 'dim', s.outcomeChanged ? s.statusA + ' → ' + s.statusB : s.statusB));
    tr.appendChild(oc);
    tr.appendChild(el('td', 'num', fmtDelta(s.tokensDelta, fmtTokens)));
    tr.appendChild(el('td', 'num', fmtDelta(s.msDelta, fmtMs)));
    tr.appendChild(el('td', 'num', fmtDelta(s.costDelta, fmtUsd)));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody); card.appendChild(table);
  const only = [];
  if (d.onlyA.length) only.push('only in A: ' + d.onlyA.join(', '));
  if (d.onlyB.length) only.push('only in B: ' + d.onlyB.join(', '));
  if (only.length) card.appendChild(el('p', 'note', only.join(' · ')));
  container.appendChild(card);
}
const compareBtn = document.getElementById('compare-btn');
if (compareBtn) compareBtn.addEventListener('click', async () => {
  const out = document.getElementById('compare-out');
  const a = document.getElementById('compare-a').value;
  const b = document.getElementById('compare-b').value;
  out.textContent = 'comparing…';
  try {
    const r = await fetch('/api/workflow-compare?a=' + encodeURIComponent(a) + '&b=' + encodeURIComponent(b));
    const body = await r.json();
    if (!r.ok) { out.textContent = ''; out.appendChild(el('p', 'empty', 'Comparison unavailable: ' + (body.error || 'failed'))); return; }
    renderCompareInto(out, body.compare);
    history.replaceState(null, '', '?compare=' + encodeURIComponent(a) + ',' + encodeURIComponent(b));
  } catch { out.textContent = 'comparison unavailable'; }
});
render(state);
const source = new EventSource('/api/events');
source.addEventListener('state', (e) => { try { render(JSON.parse(e.data)); } catch {} });
source.addEventListener('telemetry', (e) => { try { const t = JSON.parse(e.data); renderBand(t.band); document.getElementById('health').textContent = 'daemon pid ' + t.health.pid + ' · up ' + Math.round(t.health.uptimeMs / 1000) + 's · live'; } catch {} });
`;

/** P7 M5 Intelligence section (§15): ladder, why-this-model, escalations, tribunal, budgets, memories, success rates, provider health, hardware. */
export function renderHybridBench(info: HybridBenchBoardInfo | null): string {
  if (!info) return `<h3>Hybrid bench (§18)</h3><p class="empty">No hybrid bench run yet — <code>ra bench hybrid run --suite all</code>.</p>`;
  const rows = info.arms.map((a) =>
    `<tr><td class="mono">${escapeHtml(a.arm)}</td><td class="num">${a.verified.toFixed(3)}</td><td class="num">${a.localExecShare.toFixed(3)}</td><td class="num">${a.cloudCallsPerCompleted?.toFixed(2) ?? "—"}</td><td class="num">${a.costPerCompletedUsd != null ? `$${a.costPerCompletedUsd.toFixed(4)}` : "—"}</td><td class="dim">${escapeHtml(a.cellErrors)}</td></tr>`,
  ).join("");
  const skipped = info.skipped.map((s) =>
    `<p class="dim">skipped newer run <span class="mono">${escapeHtml(s.runId)}</span>: ${escapeHtml(s.reason)}</p>`,
  ).join("");
  const laneLabel = info.lane === "live"
    ? (info.localEndpointClass === "local" ? "live · local-class-via-gateway" : "live")
    : "recorded (scripted providers — machinery proof, not live model scores)";
  return `<h3>Hybrid bench (§18)</h3>
<p>Run <span class="mono">${escapeHtml(info.runId)}</span> · ${escapeHtml(laneLabel)} · local <span class="mono">${escapeHtml(info.localModel)}</span> · cloud <span class="mono">${escapeHtml(info.cloudModel)}</span>${info.nonMeasurement ? ` · <strong>non-measurement:</strong> ${escapeHtml(info.nonMeasurement)}` : ""}</p>
<table><thead><tr><th>Arm</th><th class="num">Verified</th><th class="num">Local-exec share</th><th class="num">Cloud calls/done</th><th class="num">Cost/done</th><th>Cell errors</th></tr></thead><tbody>${rows}</tbody></table>
${skipped}`;
}

export function renderIntelligence(snap: IntelligenceSnapshot | null, hybridBench: HybridBenchBoardInfo | null = null): string {
  if (!snap) return `<p class="empty">Intelligence snapshot unavailable (config or journal unreadable). Run <code>ra intelligence observe</code> for the same surface on the CLI.</p>${renderHybridBench(hybridBench)}`;
  const ladderRows = snap.tiers.map((t) =>
    `<tr><td class="mono">L${t.index} ${escapeHtml(t.level)}</td><td class="mono">${escapeHtml(t.model ?? "(deterministic)")}</td><td>${escapeHtml(t.endpointClass)}</td><td class="dim">${escapeHtml(t.source)}${t.allowCloud != null ? ` · allow_cloud=${t.allowCloud}` : ""}</td></tr>`,
  ).join("");
  const activeLine = snap.active
    ? `<p id="intel-active">Active: <strong>${escapeHtml(snap.active.level)}</strong> · <span class="mono">${escapeHtml(snap.active.model ?? "—")}</span> (${escapeHtml(snap.active.localOrCloud)}) · objective: ${escapeHtml(snap.active.objective)} · <span class="dim">${escapeHtml(snap.active.at)}</span></p>`
    : `<p class="empty">No routing decision recorded yet.</p>`;
  const why = snap.whyThisModel
    ? `<details class="intel-why" open><summary>Why this model (latest routing decision)</summary><pre class="diff">${escapeHtml(snap.whyThisModel)}</pre></details>`
    : "";
  const escRows = snap.escalations.length
    ? snap.escalations.map((e) => `<tr><td class="mono">${escapeHtml(e.at)}</td><td>${escapeHtml(e.trigger)}</td><td class="mono">${escapeHtml(e.from)}${e.to ? ` → ${escapeHtml(e.to)}` : ""}</td><td>${e.resolved != null ? `resolved=${e.resolved}` : e.deniedBy ? `denied: ${escapeHtml(e.deniedBy)}` : "open"}</td><td class="dim">${escapeHtml(e.reason)}</td></tr>`).join("")
    : `<tr><td colspan="5" class="dim">No escalations recorded.</td></tr>`;
  const tribRows = snap.tribunal.recent.length
    ? snap.tribunal.recent.map((t) => `<tr><td class="mono">${escapeHtml(t.at)}</td><td><span class="gate ${t.verdict === "pass" ? "gate-pass" : "gate-fail"}">${escapeHtml(t.verdict.toUpperCase())}</span></td><td class="mono">${escapeHtml(t.builderModel)}</td><td class="dim">${escapeHtml(t.roles)}</td></tr>`).join("")
    : `<tr><td colspan="4" class="dim">No tribunal verdicts yet.</td></tr>`;
  const memRows = snap.memories.recent.length
    ? snap.memories.recent.map((m) => `<tr><td class="mono">${escapeHtml(m.at)}</td><td class="mono">${escapeHtml(m.experienceId)}</td><td class="num">${m.score.toFixed(2)}</td><td>${m.applied ? "applied" : "not applied"}</td><td class="dim">${escapeHtml(m.strategy ?? "")}</td></tr>`).join("")
    : `<tr><td colspan="5" class="dim">No memories retrieved yet.</td></tr>`;
  const rateRows = snap.successRates.length
    ? snap.successRates.map((r) => `<tr><td class="mono">${escapeHtml(r.model)}</td><td class="num">${r.bestPassAt1?.toFixed(3) ?? "—"}</td><td>${escapeHtml(r.health)}</td><td>${escapeHtml(r.costClass)}</td><td class="num">${r.toolReliability == null ? "unrecorded" : r.toolReliability.toFixed(3)}</td></tr>`).join("")
    : `<tr><td colspan="5" class="dim">No measured models in the capability registry yet.</td></tr>`;
  const healthRows = snap.providerHealth.length
    ? snap.providerHealth.map((h) => `<tr><td class="mono">${escapeHtml(h.provider)}${h.model ? `/${escapeHtml(h.model)}` : ""}</td><td>${h.ok ? "OK" : `DOWN${h.errorKind ? ` (${escapeHtml(h.errorKind)})` : ""}`}</td><td class="mono">${escapeHtml(h.at)}${h.stale ? " · STALE" : ""}</td><td class="dim">${escapeHtml(h.detail ?? "")}</td></tr>`).join("")
    : `<tr><td colspan="4" class="dim">No probe records yet — run <code>ra provider probe &lt;name&gt;</code>.</td></tr>`;
  const laneRows = snap.budgets.lanes.map((l) =>
    `<tr><td>${escapeHtml(l.lane)}</td><td class="num">${Math.round(l.fraction * 100)}%</td><td class="num">${fmtTokens(l.usedTokens)}/${l.capTokens != null ? fmtTokens(l.capTokens) : "uncapped"}</td><td class="num">${l.requests} req</td></tr>`,
  ).join("");
  const caps = Object.entries(snap.budgets.caps).map(([k, v]) => `${k}=${v}`).join(" · ") || "none configured";
  const hw = snap.hardware;
  return `
<p id="intel-summary">Mode <strong>${escapeHtml(snap.mode)}</strong> (${escapeHtml(snap.modeSource)}) · cloud authorized: ${snap.cloudAuthorized ? "yes" : "no"} · journal records: ${snap.journalRecords} · retries: ${snap.retries.completionRejections} completion rejection(s), ${snap.retries.escalations} escalation(s) (${snap.retries.escalationsResolved} resolved, ${snap.retries.escalationsDenied} denied)</p>
${activeLine}
${why}
<h3>Intelligence ladder</h3>
<table><thead><tr><th>Level</th><th>Model</th><th>Route</th><th>Source</th></tr></thead><tbody>${ladderRows}</tbody></table>
<h3>Escalations</h3>
<table><thead><tr><th>At</th><th>Trigger</th><th>Route</th><th>Outcome</th><th>Reason</th></tr></thead><tbody>${escRows}</tbody></table>
<h3>Quality tribunal</h3>
<p>Independent review ${snap.tribunal.independentReview ? "ON — builder never judges own work" : "off"} · model review ${escapeHtml(snap.tribunal.modelReview)} · ${snap.tribunal.passes} pass / ${snap.tribunal.fails} fail · test-weakening waivers ${snap.tribunal.waivers}</p>
<table><thead><tr><th>At</th><th>Verdict</th><th>Builder</th><th>Roles</th></tr></thead><tbody>${tribRows}</tbody></table>
<h3>Budget burn</h3>
<p>Caps: ${escapeHtml(caps)}</p>
<table><thead><tr><th>Lane</th><th class="num">Used</th><th class="num">Tokens</th><th class="num">Requests</th></tr></thead><tbody>${laneRows || `<tr><td colspan="4" class="dim">No lane data.</td></tr>`}</tbody></table>
<h3>Memories retrieved (${snap.memories.retrieved})</h3>
${snap.experience ? `<p>Experience store: ${snap.experience.records} record(s) · ${snap.experience.verifiedSolutions} verified solutions · ${snap.experience.failurePatterns} failure patterns</p>` : ""}
<table><thead><tr><th>At</th><th>Experience</th><th class="num">Score</th><th>Applied</th><th>Strategy</th></tr></thead><tbody>${memRows}</tbody></table>
<h3>Model success rates (measured)</h3>
<table><thead><tr><th>Model</th><th class="num">pass@1</th><th>Health</th><th>Cost</th><th class="num">Tool reliability</th></tr></thead><tbody>${rateRows}</tbody></table>
<h3>Provider health</h3>
<table><thead><tr><th>Provider</th><th>Status</th><th>Probed</th><th>Detail</th></tr></thead><tbody>${healthRows}</tbody></table>
<h3>Hardware</h3>
<p>${escapeHtml(hw.platform)}/${escapeHtml(hw.arch)} · RAM ${fmtBytes(hw.ramBytes)} · CPU ${hw.cpuCount} core(s)${hw.cpuModel ? ` (${escapeHtml(hw.cpuModel)})` : ""} · VRAM ${hw.vram.status === "detected" ? `${fmtBytes(hw.vram.bytes!)} (${escapeHtml(hw.vram.source)})` : `unknown — ${escapeHtml(hw.vram.reason ?? "not exposed")}`}</p>
${renderHybridBench(hybridBench)}`;
}

export function renderBoard(state: BoardState): string {
  const embedded = JSON.stringify(state).replace(/</g, "\\u003c");
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>RA Board — Relic Agent</title>
<style>${BOARD_CSS}</style></head>
<body>
<header><h1><span class="eye">𓂀</span> RA Board</h1><span class="sub">Relic Agent — the Board: band · tasks · legion tree · harness</span><span id="health">daemon pid ${state.health.pid}</span></header>
<div id="band">${renderBand(state.band)}</div>
<nav><a href="#board-section">Board</a><a href="#tree-section">Tree</a><a href="#intelligence-section">Intelligence</a><a href="#moa-section">MoA</a><a href="#swarm-section">Swarm</a><a href="#diff-section">Checkpoints</a><a href="#providers-section">Providers</a><a href="#harness-section">Harness</a><a href="#sessions-section">Sessions</a></nav>
<main>
<section class="wide" id="board-section"><h2><span class="kicker">Board</span>Past tasks</h2>
<div class="controls"><input id="board-filter" type="search" placeholder="Filter tasks…" aria-label="Filter tasks">
<select id="board-status" aria-label="Filter by status"><option value="">all statuses</option><option>running</option><option>done</option><option>error</option><option>cancelled</option><option>saved</option></select></div>
<div id="board">${renderTasks(state.tasks)}</div>
${renderCompareControls(state)}<div id="compare-out">${renderCompare(state)}</div></section>
<section id="tree-section"><h2><span class="kicker">Legion</span>Agent tree (live)</h2><div id="tree">${renderTreeNodes(state.tree)}</div></section>
<section id="node-panel"><h2><span class="kicker">Node</span>Detail</h2><div id="node-panel-body"><p class="empty">Select a node in the tree. Finished branches stay collapsed; running branches stay open.</p></div></section>
<section id="moa-section"><h2><span class="kicker">MoA</span>Proposals · critics · synthesis</h2>${renderMoa(state.moa)}</section>
<section id="swarm-section"><h2><span class="kicker">Swarm</span>Worktrees</h2>${renderSwarm(state.swarm)}</section>
<section id="diff-section"><h2><span class="kicker">Checkpoints</span>Diff viewer</h2>${renderCheckpoints(state.checkpoints)}<div id="diff-out"></div></section>
<section class="wide" id="intelligence-section"><h2><span class="kicker">Intelligence</span>Adaptive hybrid — ladder · routing · tribunal</h2>${renderIntelligence(state.intelligence, state.hybridBench)}</section>
<section id="providers-section"><h2><span class="kicker">Providers</span>Health · cost · latency</h2>${renderProviders(state.providers)}</section>
<section class="wide" id="harness-section"><h2><span class="kicker">Harness</span>Harness matrix</h2>${renderHarnessRows(state.harnessRows, state.smoke, state.bench)}</section>
<section class="wide" id="sessions-section"><h2><span class="kicker">Sessions</span><span id="session-count">${state.sessions.length} session(s)</span></h2><div id="sessions">${renderSessions(state)}</div></section>
</main>
<footer>RA Board (P4.6 v2) · live via SSE <code>/api/events</code> · state <code>/api/state</code> · board <code>/api/board</code> · tree events <code>POST /api/tree/event</code> · sessions metadata-only; transcripts stay behind <code>GET /session?cwd=</code></footer>
<script type="application/json" id="ra-state">${embedded}</script>
<script>${CLIENT_JS}</script>
</body></html>`;
}

/** Slice-1 name kept for compatibility; renders the Board. */
export function renderDashboard(state: WebState): string {
  const board: BoardState = {
    ...state,
    band: buildBand(state.tree),
    tasks: buildTasks(state.tree),
    moa: [],
    swarm: [],
    checkpoints: [],
    providers: { configured: [], rows: [] },
    harnessRows: [],
    smoke: { passed: 0, checks: 0, ok: true },
    bench: null,
    workflowRuns: [],
    compare: null,
    compareError: null,
    intelligence: null,
    hybridBench: null,
  };
  return renderBoard(board);
}
