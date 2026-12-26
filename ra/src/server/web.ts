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
// P9 (director order 2026-12-13): two audiences, one Board — starter
// mode (plain words, default for new users) + advanced mode (full
// control plane), mode toggle persisted, Ctrl+K palette, native
// skills panel, PromptUp composer button. Craft law: hand-written
// CSS, ink/stone/brass elevated, real numbers only, no gradients,
// no glass, no emoji icons, body contrast >= 4.5:1 (test-computed).
// Architecture: docs/WEB_UI.md.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { listHarnessProfiles, type HarnessProfile } from "../harness/matrix.ts";
import { effortKneeTable, kneeLabel, type EffortKneeRow } from "../effort-knee.ts";
import { effortFor, profileSummary, providerEffortParams, providerKindForProfile, resolveRunHarness } from "../harness/wiring.ts";
import { runHarnessSmoke, type SmokeReport } from "../harness/smoke.ts";
import { findSession, listSessionSummaries, type Session } from "./session.ts";
import { readJsonFileBounded } from "./bounded-json.ts";
import { readDirNamesBounded } from "./bounded-dir.ts";

/** Board record-file cap (W1-m residual, 2026-12-20): bench/legion/
 *  MoA record JSON was read unbounded on every Board state build, so
 *  one huge/hostile record could OOM/stall the daemon. 16 MiB
 *  PROVISIONAL: real records are KBs (scores/tasks/results arrays);
 *  past the cap the record is skipped like a corrupt one. */
export const BOARD_RECORD_MAX_BYTES = 16 * 1024 * 1024;
import { buildTranscript } from "./transcript.ts";
import { plainApprovalText, plainDisplayName, plainFileList, plainImportedSource, plainPromptUpChange, plainSkillDescription, plainTampered, plainTaskTitle, plainWhen, starterConversationMeta, starterConversationTitle } from "./plain-words.ts";
import { listCheckpoints } from "./checkpoint.ts";
import { listSwarms } from "../swarm.ts";
import { listWorkflowRuns, WorkflowRunsError } from "../workflows/runs.ts";
import type { WorkflowRunRecord } from "../workflows/types.ts";
import { compareWorkflowRuns, summarizeWorkflowRun, WorkflowCompareError, type WorkflowRunDiff, type WorkflowRunSummary } from "./run-compare.ts";
import { defaultStatusPath, effectiveEvalStatus, loadEvalStatusStore, type EvalStatusStore } from "../bench/status.ts";
import { defaultGateStatePath, loadGateState, type GateStateEntry } from "../harness/iterate.ts";
import { readLoopHealth, type LoopHealth } from "../meta-watch/loop-health.ts";
import { RA_ROOT } from "../paths.ts";
import { BRAND, brandFaviconSvg } from "../brand.ts";
import { buildReport, isFree, isSubscriptionCovered, loadUsage, priceFor, priceTableFreshness, type PriceTableFreshness } from "../../../anubis/src/cost.ts";
import { loadRaConfig } from "../../../anubis/src/config.ts";
import { egyptianStylingEnabled, levelDisplayName, roleDisplayName } from "../../../anubis/src/ui.ts";
import { LaneLedger, laneLedgerPath, laneWindowsFromConfig, fmtResetIn, type LaneState } from "../usage-lanes.ts";
import { buildCapabilityRegistry } from "../capability-registry.ts";
import { ExperienceStore, experienceStorePath } from "../experience-store.ts";
import { fmtBytes } from "../hardware.ts";
import { resolveIntelligence } from "../intelligence-config.ts";
import { buildIntelligenceSnapshot, type IntelligenceSnapshot } from "../observability.ts";
import { hybridNonMeasurementReason, selectHybridSummary } from "../bench/hybrid.ts";
import { RoutingJournal } from "../routing-journal.ts";
import { APPROVAL_DECISIONS, BoardRunManager } from "./board-run.ts";
import { BoardWorkflowManager } from "./board-workflow.ts";
import { BoardUndoManager } from "./board-undo.ts";
import { BoardSkillImportManager } from "./board-skills-import.ts";
import { BoardSkillRemoveManager } from "./board-skills-remove.ts";
import { BoardSkillNewManager } from "./board-skills-new.ts";
import { showBoardSkill } from "./board-skills-show.ts";
import { loadBoardSkillEdit, saveBoardSkillEdit } from "./board-skills-edit.ts";
import { readUiSettings, writeUiSettings, type UiSettingsDeps } from "./board-ui-settings.ts";
import type { SkillFetcher } from "../skills-import.ts";
import type { ApprovalDecision } from "../approvals.ts";
import type { AuthAuditSnapshot } from "./auth.ts";
import { loadHookAuditHistory, type HookAuditHistory } from "../hooks/audit-history.ts";

export type TreeStatus = "running" | "done" | "error" | "cancelled" | "saved";
/** "hook" nodes annotate lifecycle-hook firings (P4.8): role `hook:<name>`, task = event, result = decision. */
export type NodeKind = "llm" | "tool" | "session" | "hook" | "compaction";
export type TestStatus = "pass" | "fail" | "unknown";

export interface TreeNode {
  id: string;
  sessionId?: string;
  parentId?: string;
  role: string;
  /** Plain functional display label for `role` (P10.5; key unchanged). */
  displayRole?: string;
  task: string;
  status: TreeStatus;
  kind: NodeKind;
  model?: string;
  /**
   * Resolved harness profile in force for this node's model (P4.4) —
   * stamped server-side from the shared resolver so the client node
   * panel shows the same truth as the server-rendered detail.
   */
  harness?: { profileId: string; tier: string; source: string; editFormat: string; repair: string; candidateId?: string; experimental?: boolean };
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

/** P9 performance caps (2026-12-14, PROVISIONAL): the state payload
 * carries the newest sessions/tasks only, with honest totals beside
 * them. Measured uncapped on a real store: 3,512 sessions + 1,079
 * tasks = 1.6 MB per SSE state event and a 3,512-row DOM rebuild,
 * while Starter shows 6 + 6. Advanced labels the cap, never hides it. */
export const BOARD_SESSIONS_CAP = 100;

/** Starter conversations shown before a search query (newest first). */
export const STARTER_CONVERSATIONS_SHOWN = 6;
export const BOARD_TASKS_CAP = 100;
/** Tree roots in the state payload (2026-12-14, PROVISIONAL, mirrors
 * sessions/tasks): measured on a real store the tree slice was
 * 278,944 B of a 388,607 B payload — 1,024 seeded "saved" session
 * roots re-sent on every SSE state event and rebuilt as DOM, while
 * sessions/tasks already capped at 100. Live roots are never dropped
 * to meet the cap (see capTreeRoots); the true root total rides
 * beside the slice as `treeTotal` and Advanced labels it. */
export const BOARD_TREE_CAP = 100;

/** Newest-first cap with the true total kept for honest labelling. */
export function capNewest<T>(rows: readonly T[], cap: number): { rows: T[]; total: number } {
  const total = rows.length;
  return { rows: total > cap ? rows.slice(0, cap) : [...rows], total };
}

/** Tasks newest-first (stable for equal starts), then capped. */
export function capTasks(tasks: readonly TaskRow[], cap = BOARD_TASKS_CAP): { rows: TaskRow[]; total: number } {
  const start = (t: TaskRow) => (Number.isFinite(t.startedAt) ? t.startedAt : Number.NEGATIVE_INFINITY);
  const sorted = tasks
    .map((t, i) => ({ t, i }))
    .sort((a, b) => (start(b.t) - start(a.t)) || (a.i - b.i))
    .map(({ t }) => t);
  return capNewest(sorted, cap);
}

/** True when any node in the subtree is running (iterative: hostile
 * depth must not overflow the stack on a state build). */
function containsRunning(root: TreeNode): boolean {
  const stack: TreeNode[] = [root];
  while (stack.length) {
    const n = stack.pop()!;
    if (n.status === "running") return true;
    for (const c of n.children ?? []) stack.push(c);
  }
  return false;
}

/**
 * Cap serialized tree roots without ever hiding live work: roots
 * containing a running node are always kept (even past the cap),
 * then non-"saved" roots, then newest seeded "saved" session roots;
 * ties keep input order. Returned rows preserve the tree's own
 * (startedAt-ascending) order so renders stay stable. Band/tasks are
 * computed from the full tree elsewhere — only the payload/DOM slice
 * shrinks, and `total` keeps the label honest.
 */
export function capTreeRoots(roots: readonly TreeNode[], cap = BOARD_TREE_CAP): { rows: TreeNode[]; total: number } {
  const total = roots.length;
  if (total <= cap) return { rows: [...roots], total };
  const rank = (n: TreeNode) => (containsRunning(n) ? 0 : n.status !== "saved" ? 1 : 2);
  const start = (n: TreeNode) => (Number.isFinite(n.startedAt) ? n.startedAt : Number.NEGATIVE_INFINITY);
  const ranked = roots
    .map((n, i) => ({ n, i, r: rank(n) }))
    .sort((a, b) => (a.r - b.r) || (start(b.n) - start(a.n)) || (a.i - b.i));
  const liveRoots = ranked.filter((x) => x.r === 0).length;
  const keep = new Set(ranked.slice(0, Math.max(cap, liveRoots)).map((x) => x.n));
  return { rows: roots.filter((n) => keep.has(n)), total };
}

/** Honest Advanced tree label: the cap is stated, never silent. */
export function treeCountLabel(shown: number, total: number): string {
  return total > shown
    ? `showing ${shown} of ${total} root(s) — live roots always kept, then newest`
    : `${total} root(s)`;
}

/** Honest Advanced count label: the cap is stated, never silent. */
export function cappedCountLabel(shown: number, total: number, noun: string): string {
  return total > shown ? `showing newest ${shown} of ${total} ${noun}` : `${total} ${noun}`;
}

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
  seedFromSessions(sessions: Array<{ id: string; cwd: string; created: number; modelOverride?: string | null }>): void {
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
        model: s.modelOverride ?? undefined,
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
      const copy: TreeNode = { ...n, displayRole: roleDisplayName(n.role), children: [] };
      // P4.4: stamp the resolved harness for the node's model (shared
      // resolver — the client panel must not re-derive it).
      if (copy.model) {
        const s = profileSummary(resolveRunHarness(copy.model));
        copy.harness = { profileId: s.profileId, tier: s.tier, source: s.source, editFormat: s.editFormat, repair: s.repair, candidateId: s.candidateId, experimental: s.experimental };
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
    /** Last-save time (null on pre-W1 session files). */
    updated: number | null;
    messages: number;
    /** First user words, redacted + capped (transcript viewer lists). */
    preview: string;
    /** Starter plain-words title/meta (never the raw path/ISO date). */
    starterTitle: string;
    starterMeta: string;
    /** Conversations filter haystacks (server-built): advanced raw
     * preview/id/cwd/date/model; starter plain title/meta words only. */
    searchText: string;
    plainSearchText: string;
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
  /** True session count when `sessions` is capped to the newest. */
  sessionsTotal: number;
  tree: TreeNode[];
  /** True tree-root count when `tree` is capped (live roots always kept). */
  treeTotal: number;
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
  /** P6.4: date + fresh/stale state of the price table behind costUsd. */
  priceTable: PriceTableFreshness;
  tokensIn: number;
  tokensOut: number;
  activeTask: string | null;
  /** Starter plain-words active task (never a raw path). */
  starterActiveTask?: string | null;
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
  /** ROADMAP 628: $/task effort-knee table rows (evidence-labelled). */
  effortKnees: EffortKneeRow[];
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
  /** ROADMAP 517: provider-reported remaining beside the
   * ledger-derived used/cap; null = ledger-only. */
  providerReported: { remainingTokens: number | null; remainingRequests: number | null; resetAt: string | null; observedAt: string } | null;
}

/* W1-m band bounds (PROVISIONAL): hostile lane/intelligence/tree
 * fields rendered + serialized whole (5,000 lanes, 100K strings,
 * NaN elapsed). Identifier 512 / prose 2,048 / lanes 16 mirror prior
 * slices; non-finite numbers read 0/null, normal band byte-identical. */
export const BAND_ID_MAX_CHARS = 512;
export const BAND_PROSE_MAX_CHARS = 2_048;
export const BAND_LANES_MAX = 16;
function boundBand(text: unknown, cap: number, label: string): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  return s.length <= cap ? s : `${s.slice(0, cap)}… [${label} truncated in band render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
const bandNum = (v: unknown): number => typeof v === "number" && Number.isFinite(v) ? v : 0;
const bandNumOrNull = (v: unknown): number | null => typeof v === "number" && Number.isFinite(v) ? v : null;

export function laneBandStates(states: LaneState[]): LaneBandState[] {
  return (Array.isArray(states) ? states : []).slice(0, BAND_LANES_MAX).map((s) => ({
    lane: boundBand(s?.lane, BAND_ID_MAX_CHARS, "lane"),
    usedTokens: bandNum(s?.usedTokens),
    capTokens: bandNumOrNull(s?.tokenCap) !== null && (s.tokenCap as number) > 0 ? s.tokenCap : null,
    fraction: bandNum(s?.fraction),
    requests: bandNum(s?.requests),
    resetInMs: bandNum(s?.resetInMs),
    resetAt: boundBand(s?.resetAt, BAND_ID_MAX_CHARS, "resetAt"),
    provisional: s?.provisional,
    capped: s?.capped,
    capSource: boundBand(s?.capSource, BAND_ID_MAX_CHARS, "capSource"),
    providerReported: s?.providerReported
      ? {
          remainingTokens: bandNumOrNull(s.providerReported.remainingTokens),
          remainingRequests: bandNumOrNull(s.providerReported.remainingRequests),
          resetAt: s.providerReported.resetAt == null ? null : boundBand(s.providerReported.resetAt, BAND_ID_MAX_CHARS, "resetAt"),
          observedAt: boundBand(s.providerReported.observedAt, BAND_ID_MAX_CHARS, "observedAt"),
        }
      : null,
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
  /** Starter plain-words title/when (never a raw path/ISO date). */
  starterTitle?: string;
  starterWhen?: string;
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
  /** True task count when `tasks` is capped to the newest. */
  tasksTotal: number;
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
  /** Secret-free auth-refusal audit since daemon start (advanced only); null when built without a daemon. */
  authAudit?: AuthAuditSnapshot | null;
  /** Per-rule shadow history from the hook audit log (P9 640, advanced only). */
  hookHistory?: HookAuditHistory | null;
  /** P6.5 self-improvement loop health (advanced only, read-only). */
  loopHealth?: LoopHealth | null;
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
  return buildWebStateFull(store, startedAt).state;
}

/** State plus the uncapped tree: buildBoardState derives band/tasks
 * from the full tree so capping the payload slice never shrinks
 * totals or hides active work from the numbers. */
function buildWebStateFull(store: AgentTreeStore, startedAt: number): { state: WebState; fullTree: TreeNode[] } {
  const sessions = listSessionSummaries();
  const now = Date.now();
  store.seedFromSessions(sessions);
  const fullTree = store.tree();
  const cappedTree = capTreeRoots(fullTree);
  const profiles = listHarnessProfiles();
  const tiers: Record<string, number> = {};
  for (const p of profiles) tiers[p.tier] = (tiers[p.tier] ?? 0) + 1;
  return { fullTree, state: {
    ok: true,
    generatedAt: new Date().toISOString(),
    health: { pid: process.pid, uptimeMs: Date.now() - startedAt },
    sessionsTotal: sessions.length,
    sessions: sessions.slice(0, BOARD_SESSIONS_CAP).map((s) => {
      // P4.4: the Board shows the RESOLVED profile in force, through the
      // same validated resolver the runner uses — never a re-derivation.
      const resolved = s.modelOverride ? resolveRunHarness(s.modelOverride) : null;
      const preview = s.preview;
      const starterTitle = starterConversationTitle({ cwd: s.cwd, preview });
      const starterMeta = starterConversationMeta(
        { cwd: s.cwd, created: s.created, updated: s.updated, messages: s.messageCount },
        now,
      );
      return {
        id: s.id,
        cwd: s.cwd,
        created: s.created,
        updated: s.updated,
        messages: s.messageCount,
        preview,
        starterTitle,
        starterMeta,
        ...buildConversationSearchTexts({
          id: s.id, cwd: s.cwd, preview, model: s.modelOverride,
          created: s.created, starterTitle, starterMeta,
        }),
        model: s.modelOverride,
        harness: resolved ? profileSummary(resolved) : null,
      };
    }),
    tree: cappedTree.rows,
    treeTotal: cappedTree.total,
    harness: {
      profiles: profiles.length,
      tiers,
      smokePassed: profiles.filter((p) => p.evalStatus === "smoke-passed").length,
    },
  } };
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

export function bandIntelligenceOf(snapshot: IntelligenceSnapshot | null, env: Record<string, string | undefined> = process.env): BandIntelligence | null {
  if (!snapshot) return null;
  const lastEsc = snapshot.escalations.at(-1);
  const lastTrib = snapshot.tribunal.recent.at(-1);
  return {
    mode: boundBand(snapshot.mode, BAND_ID_MAX_CHARS, "mode"),
    // Display label only (plain by default); persisted level key unchanged.
    level: snapshot.active?.level ? boundBand(levelDisplayName(snapshot.active.level, env), BAND_ID_MAX_CHARS, "level") : null,
    model: snapshot.active?.model == null ? null : boundBand(snapshot.active.model, BAND_ID_MAX_CHARS, "model"),
    localOrCloud: snapshot.active?.localOrCloud == null ? null : boundBand(snapshot.active.localOrCloud, BAND_ID_MAX_CHARS, "localOrCloud"),
    escalations: bandNum(snapshot.retries?.escalations),
    lastEscalation: lastEsc ? boundBand(`${lastEsc.trigger}${lastEsc.to ? ` → ${levelDisplayName(lastEsc.to, env)}` : ""}`, BAND_PROSE_MAX_CHARS, "lastEscalation") : null,
    tribunal: lastTrib ? boundBand(String(lastTrib.verdict ?? "").toUpperCase(), BAND_ID_MAX_CHARS, "tribunal") : snapshot.tribunal?.independentReview ? "armed" : "off",
    memories: bandNum(snapshot.memories?.retrieved),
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
    priceTable: priceTableFreshness(now),
    tokensIn: reports.reduce((s, r) => s + r.inputTokens, 0),
    tokensOut: reports.reduce((s, r) => s + r.outputTokens, 0),
    activeTask: active ? boundBand(active.task, BAND_PROSE_MAX_CHARS, "activeTask") : null,
    starterActiveTask: active ? plainTaskTitle(boundBand(active.task, BAND_PROSE_MAX_CHARS, "activeTask")) : null,
    activeElapsedMs: active ? Math.max(0, bandNum(now) - bandNum(active.startedAt)) : 0,
    activeModel: active?.model == null ? null : boundBand(active.model, BAND_ID_MAX_CHARS, "model"),
    activeHarness: active?.model ? resolveRunHarness(active.model).profile.id : null,
    activeEffort: active?.model
      ? (() => {
          const p = resolveRunHarness(active.model).profile;
          const eff = effortFor(p, active.role === "thoth" ? "planner" : active.role, userEffort, effortCeiling);
          const knee = eff.knee
            ? ` · ${eff.knee.usdPerTaskAtKnee !== undefined ? `$${eff.knee.usdPerTaskAtKnee.toFixed(2)}/task at knee ${eff.knee.level}` : `knee ${eff.knee.level}`} (${eff.knee.evidence}${eff.knee.applied ? ", applied" : eff.knee.evidence === "vendor" ? ", not routing — awaiting RA bench" : ""})`
            : "";
          return `${eff.level} → ${providerEffortParams(eff, providerKindForProfile(p)).label}${eff.clampedByCeiling ? ` (clamped by effort_ceiling=${eff.ceiling}, requested ${eff.requestedLevel})` : ""}${knee}`;
        })()
      : null,
    testStatus: tests,
    testDetail: testNode
      ? boundBand(`${roleDisplayName(testNode.role)}: ${testNode.task}`, BAND_PROSE_MAX_CHARS, "testDetail")
      : tests === "unknown"
        ? "no test result recorded yet"
        : "from verify node",
    runningNodes: all.filter((n) => n.status === "running").length,
    totalNodes: all.length,
    lanes: lanesOverride ?? loadLaneBandStates(now),
    effortKnees: effortKneeTable(listHarnessProfiles()).rows,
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


/** Board own-store directory scan cap (W1-m residual, 2026-12-20):
 *  MoA teams / bench trends / bench+legion run rows materialised
 *  whole store dirs before filtering (real stores <=109 entries).
 *  Streaming scan, PROVISIONAL cap 4,096; truncated drops the
 *  section whole — a subset trend/row list presented as complete
 *  would misstate the evidence (capability-section precedent). */
export const BOARD_STORE_SCAN_MAX = 4096;

function boardStoreNames(dir: string, scanMax: number): string[] | null {
  const { names, truncated } = readDirNamesBounded(dir, scanMax);
  return truncated ? null : names;
}

function readMoaBoards(scanMax: number = BOARD_STORE_SCAN_MAX): MoaBoardView[] {
  const root = join(homedir(), ".ra", "teams");
  if (!existsSync(root)) return [];
  const out: MoaBoardView[] = [];
  try {
    const names = boardStoreNames(root, scanMax);
    if (names === null) return [];
    for (const name of names) {
      const p = join(root, name, "board.json");
      if (!existsSync(p)) continue;
      try {
        const rec = readJsonFileBounded(p, BOARD_RECORD_MAX_BYTES);
        if (!rec.ok) continue;
        const data = rec.value as {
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
export function workflowRunTasks(records?: WorkflowRunRecord[]): TaskRow[] {
  if (!records) { try { records = listWorkflowRuns(); } catch (e) { if (e instanceof WorkflowRunsError) return []; throw e; } }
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
    const rec = readJsonFileBounded(p, BOARD_RECORD_MAX_BYTES);
    if (rec.ok) summary = rec.value as BenchSummaryShape;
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
export function readBenchTrends(cwd: string, scanMax: number = BOARD_STORE_SCAN_MAX): Map<string, BenchTrendPoint[]> {
  const dir = join(benchRoot(cwd), "benchmarks", "runs");
  const byProfile = new Map<string, BenchTrendPoint[]>();
  if (!existsSync(dir)) return byProfile;
  const names = boardStoreNames(dir, scanMax);
  if (names === null) return byProfile;
  const files = names
    .filter((f) => /^bench-.*-summary\.json$/.test(f) && f !== "bench-summary-latest.json")
    .sort();
  for (const f of files) {
    const rec = readJsonFileBounded(join(dir, f), BOARD_RECORD_MAX_BYTES);
    if (!rec.ok) continue;
    const s = rec.value as BenchSummaryShape;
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
export function benchRunTasks(dir = join(homedir(), ".ra", "bench", "runs"), scanMax: number = BOARD_STORE_SCAN_MAX): TaskRow[] {
  if (!existsSync(dir)) return [];
  const names = boardStoreNames(dir, scanMax);
  if (names === null) return [];
  const rows: TaskRow[] = [];
  for (const f of names.filter((x) => x.endsWith(".json")).sort()) {
    try {
      const rec = readJsonFileBounded(join(dir, f), BOARD_RECORD_MAX_BYTES);
      if (!rec.ok) continue;
      const r = rec.value as BenchRunRecordShape;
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
export function legionRunTasks(dir = join(homedir(), ".ra", "legion", "runs"), scanMax: number = BOARD_STORE_SCAN_MAX): TaskRow[] {
  if (!existsSync(dir)) return [];
  const names = boardStoreNames(dir, scanMax);
  if (names === null) return [];
  const rows: TaskRow[] = [];
  for (const f of names.filter((x) => x.endsWith(".json")).sort()) {
    try {
      const rec = readJsonFileBounded(join(dir, f), BOARD_RECORD_MAX_BYTES);
      if (!rec.ok) continue;
      const r = rec.value as LegionRunRecordShape;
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

/** Band with the same inputs buildBoardState uses (intelligence +
 * effort config), shared so the telemetry tick cannot drift. */
function boardBand(tree: TreeNode[], intelligence: IntelligenceSnapshot | null): BandState {
  return buildBand(tree, Date.now(), undefined, bandIntelligenceOf(intelligence), (() => { try { return loadRaConfig(join(RA_ROOT, "anubis")).effort; } catch { return undefined; } })(), (() => { try { return resolveIntelligence(loadRaConfig(join(RA_ROOT, "anubis"))).effortCeiling; } catch { return undefined; } })());
}

/** P9 performance: the 5 s telemetry tick needs band+health only.
 * Building full Board state for it cost ~250 ms CPU and read every
 * store (sessions/profiles/bench/intelligence/checkpoints) to send
 * ~1 KB. This reads the tree + intelligence + effort config only;
 * it does not seed sessions into the tree (state builds do that). */
export function buildBoardTelemetry(store: AgentTreeStore, startedAt: number): { band: BandState; health: { pid: number; uptimeMs: number } } {
  return {
    band: boardBand(store.tree(), loadIntelligenceSnapshot()),
    health: { pid: process.pid, uptimeMs: Date.now() - startedAt },
  };
}

export function buildBoardState(
  store: AgentTreeStore,
  startedAt: number,
  cwd = process.cwd(),
  comparePair?: readonly [string, string] | null,
  authAudit: AuthAuditSnapshot | null = null,
): BoardState {
  const { state: base, fullTree } = buildWebStateFull(store, startedAt);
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
  let runRecords: WorkflowRunRecord[] = [];
  try { runRecords = listWorkflowRuns(); } catch (e) { if (!(e instanceof WorkflowRunsError)) throw e; /* oversize runs dir: section dropped whole, Board never dies */ }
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
    authAudit,
    hookHistory: loadHookAuditHistory(),
    loopHealth: readLoopHealth(benchRoot(cwd)),
    ...liveBandAndTasks(fullTree, intelligence),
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

/** Band + tasks exactly as buildBoardState derives them: band from
 * the full tree + intelligence snapshot, tasks from the full tree
 * merged with recorded run tasks, capped with an honest total.
 * Shared by the full and live builders so the two can never drift. */
function liveBandAndTasks(
  fullTree: TreeNode[],
  intelligence: IntelligenceSnapshot | null,
): { band: BandState; tasks: BoardState["tasks"]; tasksTotal: number } {
  const live = buildTasks(fullTree);
  const liveIds = new Set(live.map((t) => t.id));
  const now = Date.now();
  const capped = capTasks([...live, ...workflowRunTasks().filter((t) => !liveIds.has(t.id)), ...benchRunTasks().filter((t) => !liveIds.has(t.id)), ...legionRunTasks().filter((t) => !liveIds.has(t.id))]);
  return {
    band: boardBand(fullTree, intelligence),
    tasks: capped.rows.map((t) => ({ ...t, starterTitle: plainTaskTitle(t.title), starterWhen: plainWhen(t.startedAt, now) })),
    tasksTotal: capped.total,
  };
}

/** The slice of BoardState the browser client actually renders from
 * a state payload (render + starter status/conversations + node
 * detail). Everything else in BoardState — harnessRows, intelligence,
 * moa, swarm, checkpoints, providers, bench, workflowRuns, compare,
 * hybridBench, smoke — is server-rendered once into the page and
 * never re-rendered by the client, so shipping it in every SSE frame
 * and in the embedded JSON was pure dead bytes (measured 2026-12-15:
 * harnessRows alone 39,569 of a 45,111 B empty-store frame).
 * `/api/board` stays the documented full state. The client-read
 * drift pin in tests/board-live-state.test.ts keeps this key set
 * honest: a new `s.<field>` read in the render path fails there
 * until the field joins this list. */
export interface BoardLiveState {
  ok: boolean;
  generatedAt: string;
  health: WebState["health"];
  sessionsTotal: number;
  sessions: WebState["sessions"];
  tree: WebState["tree"];
  treeTotal: number;
  band: BandState;
  tasks: BoardState["tasks"];
  tasksTotal: number;
  authAudit: AuthAuditSnapshot | null;
}

export const BOARD_LIVE_STATE_KEYS = [
  "ok", "generatedAt", "health", "sessionsTotal", "sessions",
  "tree", "treeTotal", "band", "tasks", "tasksTotal", "authAudit",
] as const;

/** Pick the live slice out of a full BoardState (embedded JSON). */
export function liveBoardState(state: BoardState): BoardLiveState {
  return {
    ok: state.ok,
    generatedAt: state.generatedAt,
    health: state.health,
    sessionsTotal: state.sessionsTotal,
    sessions: state.sessions,
    tree: state.tree,
    treeTotal: state.treeTotal,
    band: state.band,
    tasks: state.tasks,
    tasksTotal: state.tasksTotal,
    authAudit: state.authAudit ?? null,
  };
}

/** Build only the live slice (SSE initial frame + broadcasts):
 * skips reading/shaping every static section per tree event. The
 * intelligence snapshot still loads — the Band derives from it —
 * but is never serialized into the frame. */
export function buildBoardLiveState(
  store: AgentTreeStore,
  startedAt: number,
  authAudit: AuthAuditSnapshot | null = null,
): BoardLiveState {
  const { state: base, fullTree } = buildWebStateFull(store, startedAt);
  const intelligence = loadIntelligenceSnapshot();
  return {
    ok: base.ok,
    generatedAt: base.generatedAt,
    health: base.health,
    sessionsTotal: base.sessionsTotal,
    sessions: base.sessions,
    tree: base.tree,
    treeTotal: base.treeTotal,
    ...liveBandAndTasks(fullTree, intelligence),
    authAudit,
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

const AUTH_AUDIT_LABELS: Record<string, string> = {
  "wrong-token": "Wrong web token",
  "rate-limited": "Rate-limited (429)",
  "drive-by": "Drive-by refused",
};

/** Advanced "Sign-in guard": secret-free refusal audit (auth.ts).
 *  Real counts only; entries capped for display, totals honest. */
export function renderAuthAudit(audit: AuthAuditSnapshot | null | undefined): string {
  if (!audit) return `<p class="empty">Audit unavailable (state built without a daemon).</p>`;
  const shown = audit.entries.slice(0, 25);
  const rows = shown.length
    // data-label names each field in the narrow stacked-card
    // layout (<=900px), where the header row is visually hidden.
    // The client re-render (renderAuthAuditInto) sets the same
    // labels; the empty row carries none (its single cell leads
    // its card, so no label is shown for it).
    ? shown.map((e) => `<tr><td class="mono" data-label="At (UTC)">${escapeHtml(new Date(e.at).toISOString().slice(0, 19).replace("T", " "))}Z</td><td data-label="Refusal">${escapeHtml(AUTH_AUDIT_LABELS[e.kind] ?? e.kind)}${e.category ? ` <span class="dim">(${escapeHtml(e.category)})</span>` : ""}</td><td class="mono" data-label="Request">${escapeHtml(e.method)} ${escapeHtml(e.path)}</td><td class="mono" data-label="Client">${escapeHtml(e.client)}</td></tr>`).join("")
    : `<tr><td colspan="4" class="dim">No refusals recorded.</td></tr>`;
  const more = audit.entries.length > shown.length ? ` · showing newest ${shown.length} of ${audit.entries.length} kept` : "";
  return `<p>${audit.total} refusal(s) since this daemon started — wrong token ${audit.totals["wrong-token"]} · rate-limited ${audit.totals["rate-limited"]} · drive-by ${audit.totals["drive-by"]}. Newest ${audit.cap} kept in memory; restart clears it. Tokens, headers and query strings are never recorded.${more}</p>
<table><thead><tr><th>At (UTC)</th><th>Refusal</th><th>Request</th><th>Client</th></tr></thead><tbody>${rows}</tbody></table>`;
}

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
    ["role", roleDisplayName(n.role)],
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
          `<button type="button" class="node-btn" data-node="${escapeHtml(n.id)}" data-focus-key="node:${escapeHtml(n.id)}">` +
          `<span class="role">${escapeHtml(roleDisplayName(n.role))}</span> <span class="task">${escapeHtml(n.task)}</span></button>` +
          (n.model ? ` <span class="model">${escapeHtml(n.model)}</span>` : "") +
          ` <span class="status">${escapeHtml(n.status)}</span>` +
          (hookDecision ? ` <span class="hook-decision hook-decision-${escapeHtml(hookDecision)}">${escapeHtml(hookDecision)}</span>` : "") +
          `<details class="node-detail-wrap"><summary>detail</summary>${nodeDetail(n)}</details>${kids}</li>`
        );
      })
      .join("")}</ul>`;
  return render(nodes);
}

/**
 * Shadow-verdict aggregate (P9 639): the trust-ramp question "would
 * this rule have blocked anything?" answered from the same hook nodes
 * the tree renders — counts only. Hook names and reasons never enter
 * the summary, so nothing secret can leak through it. Iterative with
 * a visited set + cap: a cyclic or huge tree from a hostile event
 * post cannot hang the render (store already caps at TREE_MAX_NODES).
 */
export interface HookVerdictSummary {
  firings: number;
  blocked: number;
  shadowBlock: number;
  shadowModify: number;
  shadow: number;
}

export function hookVerdictSummary(nodes: readonly TreeNode[]): HookVerdictSummary {
  const out: HookVerdictSummary = { firings: 0, blocked: 0, shadowBlock: 0, shadowModify: 0, shadow: 0 };
  const seen = new Set<object>();
  const stack: TreeNode[] = [...nodes];
  while (stack.length && seen.size < 100_000) {
    const n = stack.pop()!;
    if (!n || typeof n !== "object" || seen.has(n)) continue;
    seen.add(n);
    if (Array.isArray(n.children)) for (const c of n.children) stack.push(c);
    if (n.kind !== "hook") continue;
    out.firings++;
    const decision = (n.result ?? "").split(/[:\s]/)[0] ?? "";
    if (decision === "block" || decision === "failed-closed") out.blocked++;
    else if (decision === "shadow-block") { out.shadowBlock++; out.shadow++; }
    else if (decision === "shadow-modify") { out.shadowModify++; out.shadow++; }
  }
  return out;
}

/** Advanced exact summary line; "" when no hook has fired in this tree. */
export function renderHookSummary(nodes: readonly TreeNode[]): string {
  const h = hookVerdictSummary(nodes);
  if (!h.firings) return "";
  const parts = [`${h.firings} firing${h.firings === 1 ? "" : "s"}`];
  if (h.blocked) parts.push(`${h.blocked} blocked`);
  if (h.shadow) parts.push(`${h.shadow} shadow (${h.shadowBlock} would-block, ${h.shadowModify} would-modify)`);
  const teach = h.shadow
    ? ` Shadow verdicts never block or change anything — when a shadow rule's would-block count looks right, promote it to <code>mode: "enforce"</code> (docs/HOOKS.md).`
    : "";
  return `<p class="hook-summary">Hooks in this live tree: ${parts.join(" · ")}.${teach}</p>`;
}

/**
 * Starter plain-words practice card; "" unless shadow verdicts exist.
 * Counts only, no hook names/reasons/jargon (hook/shadow/enforce stay
 * in Advanced). Practice mode stopped and changed nothing — said so.
 */
export function renderStarterHookPractice(state: BoardState): string {
  const h = hookVerdictSummary(state.tree);
  if (!h.shadow) return "";
  const bits: string[] = [];
  if (h.shadowBlock) bits.push(`would have stopped ${h.shadowBlock} action${h.shadowBlock === 1 ? "" : "s"}`);
  if (h.shadowModify) bits.push(`would have changed ${h.shadowModify} action${h.shadowModify === 1 ? "" : "s"} before it ran`);
  return `<div class="result-card practice-card"><h3>Safety checks in practice mode</h3><p>Some safety checks are practising on this project: they ${bits.join(" and ")}, but in practice mode they stopped and changed nothing. Whoever set them up can make them real once these numbers look right — Advanced mode shows the exact counts.</p></div>`;
}

/**
 * Advanced per-rule shadow history (P9 640): audit-log counts across
 * sessions, the promote-decision evidence. "" when no shadow verdict
 * was ever recorded — no empty section. Reasons/session ids are not
 * in the summary type at all; rule names are escaped here.
 */
export function renderHookHistory(history: HookAuditHistory | null | undefined): string {
  if (!history || !history.shadowTotal) return "";
  const rows = history.rules
    .map(
      (r) =>
        `<tr><td class="mono" data-label="Rule">${escapeHtml(r.rule)}</td><td class="num" data-label="Would-block">${r.wouldBlock}</td><td class="num" data-label="Would-modify">${r.wouldModify}</td><td class="num" data-label="Blocked (enforce)">${r.blocked}</td><td data-label="Last seen">${escapeHtml(r.lastSeen ? r.lastSeen.slice(0, 16).replace("T", " ") : "—")}</td></tr>`,
    )
    .join("");
  const scope = history.truncated
    ? `newest audit window only (file larger than the read bound)`
    : `full audit log`;
  const more = history.rulesTotal > history.rules.length ? ` · showing ${history.rules.length} of ${history.rulesTotal} rules` : "";
  const skipped = history.skipped ? ` · ${history.skipped} malformed line(s) skipped` : "";
  return `<section class="wide" id="hook-history-section"><h2><span class="kicker">Hooks</span>Shadow rules — history</h2><p class="note">${history.shadowTotal} shadow verdict(s) across ${history.recordsRead} audit record(s), ${scope}${more}${skipped}. Shadow verdicts never blocked or changed anything; when a rule's would-block count looks right, promote it to <code>mode: "enforce"</code> (docs/HOOKS.md). Reasons are never shown here.</p><div class="table-scroll"><table><thead><tr><th>Rule</th><th class="num">Would-block</th><th class="num">Would-modify</th><th class="num">Blocked (enforce)</th><th>Last seen</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}

/** Advanced "Loop health" (P6.5, PROVISIONAL ahead of P6.1 cadence):
 *  last meta-watch run, movers queued, proposals awaiting the human
 *  apply-proposal gate — real disk records only, honest empty. */
export function renderLoopHealth(health: LoopHealth | null | undefined): string {
  if (!health) return `<section class="wide" id="loop-health-section"><h2><span class="kicker">Loop</span>Self-improvement loop health</h2><p class="empty">Loop health unavailable (state built without loop records).</p></section>`;
  const last = health.lastRun
    ? `last run <strong>${escapeHtml(health.lastRun.board)}</strong> ${escapeHtml(health.lastRun.date)} · fetched ${escapeHtml(health.lastRun.fetchedAt.slice(0, 16).replace("T", " "))} UTC · ${health.lastRun.rows} row(s) · delta ${health.lastRun.delta === null ? "— (no baseline)" : health.lastRun.delta} · verdict ${health.lastRun.verdict ?? "—"}`
    : "no meta-watch run on disk yet";
  const corrupt = health.corrupt ? ` · ${health.corrupt} corrupt record(s) skipped` : "";
  const boards = health.boards.map((b) =>
    `<tr><td class="mono" data-label="Board">${escapeHtml(b.board)}</td><td data-label="Latest">${escapeHtml(b.date)}</td><td class="num" data-label="Rows">${b.rows}</td><td class="num" data-label="Delta">${b.delta === null ? "—" : b.delta}</td><td data-label="Verdict">${b.verdict ?? "—"}</td><td class="num" data-label="Snapshots">${b.snapshots}</td></tr>`).join("");
  const boardTable = boards
    ? `<div class="table-scroll"><table><thead><tr><th>Board</th><th>Latest</th><th class="num">Rows</th><th class="num">Delta</th><th>Verdict</th><th class="num">Snapshots</th></tr></thead><tbody>${boards}</tbody></table></div>${health.boardsTotal > health.boards.length ? `<p class="note">Showing ${health.boards.length} of ${health.boardsTotal} board(s).</p>` : ""}`
    : `<p class="empty">No meta-watch snapshots yet — the loop has not recorded a run.</p>`;
  const pending = health.gatePending.map((p) =>
    `<tr><td class="mono" data-label="Proposal">${escapeHtml(p.id)}</td><td class="mono" data-label="Profile">${escapeHtml(p.profileId)}</td><td data-label="Created">${escapeHtml(p.createdAt.slice(0, 16).replace("T", " "))}</td><td data-label="Evidence">${p.live ? "live" : "recorded/synthetic"}</td><td class="num" data-label="Failures">${p.totalFailures}</td></tr>`).join("");
  const gate = pending
    ? `<div class="table-scroll"><table><thead><tr><th>Proposal</th><th>Profile</th><th>Created</th><th>Evidence</th><th class="num">Failures</th></tr></thead><tbody>${pending}</tbody></table></div>${health.gatePendingTotal > health.gatePending.length ? `<p class="note">Showing ${health.gatePending.length} of ${health.gatePendingTotal} pending proposal(s).</p>` : ""}`
    : `<p class="empty">No proposals awaiting the gate.</p>`;
  return `<section class="wide" id="loop-health-section"><h2><span class="kicker">Loop</span>Self-improvement loop health</h2><p class="note">${last} · <strong>${health.candidatesQueued}</strong> candidate board(s) queued (latest verdict above threshold) · <strong>${health.gatePendingTotal}</strong> gate verdict(s) pending of ${health.proposalsTotal} proposal(s) on disk${corrupt}. Read-only: nothing here applies itself — <code>apply-proposal</code> stays the single human gate. <code>GET /api/loop-health</code></p>${boardTable}${gate}</section>`;
}

function renderSessions(state: WebState): string {
  if (!state.sessions.length) return `<p class="empty">No sessions yet.</p>`;
  // data-label names each field in the narrow stacked-card layout
  // (<=900px), where the header row is visually hidden; the client
  // re-render in renderSessionsInto carries the same labels.
  const rows = state.sessions
    .map(
      (s) =>
        `<tr data-search="${escapeHtml(s.searchText || "")}"><td class="mono" data-label="Session">${escapeHtml(s.id)}</td><td class="num" data-label="Msgs">${s.messages}</td>` +
        `<td data-label="Created">${escapeHtml(new Date(s.created || 0).toISOString().slice(0, 19).replace("T", " "))}</td>` +
        `<td class="mono" data-label="cwd">${escapeHtml(s.cwd)}</td>` +
        `<td data-label="Harness profile">${s.harness ? `${escapeHtml(s.harness.profileId)} <span class="tier">${escapeHtml(s.harness.tier)} · ${escapeHtml(s.harness.source)} · edits ${escapeHtml(s.harness.editFormat)} · repair ${escapeHtml(s.harness.repair)}</span>` : '<span class="dim">default lane</span>'}</td>` +
        `<td class="session-action-cell" data-label="Transcript"><button type="button" class="btn btn-small transcript-btn" data-session-id="${escapeHtml(s.id)}" data-focus-key="read:${escapeHtml(s.id)}" aria-label="Read transcript of session ${escapeHtml(s.id)}">Read</button></td></tr>`,
    )
    .join("");
  return `<table><thead><tr><th>Session</th><th class="num">Msgs</th><th>Created</th><th>cwd</th><th>Harness profile</th><th>Transcript</th></tr></thead><tbody>${rows}</tbody></table>`;
}

/**
 * Starter "Your past conversations" (P9 transcript viewer): the same
 * sessions Advanced lists, in plain words — what you asked first,
 * when, how long it ran — each with a Read button into the shared
 * transcript panel. Teaching empty state, never a bare blank.
 */
export function renderStarterConversations(state: BoardState, now: number = Date.now()): string {
  // All loaded conversations render (capped newest BOARD_SESSIONS_CAP);
  // only the newest STARTER_CONVERSATIONS_SHOWN show until a search
  // query filters the whole loaded set client-side.
  const rows = state.sessions;
  if (!rows.length) {
    return `<div class="teaching-empty"><strong>No conversations yet — that is normal.</strong> After your first Run, the conversation will be saved here so you can re-read exactly what you asked and what ${BRAND.proseName} answered.</div>`;
  }
  // Plain words only: project name + date words, never the raw path
  // or an ISO date (advanced keeps both). Precomputed fields come
  // from buildWebState; the fallback recomputes from the same
  // helpers so no render path can leak the path.
  return `<ul class="conversation-list">${rows.map((s, i) => {
    const title = s.starterTitle || starterConversationTitle(s);
    const meta = s.starterMeta || starterConversationMeta(s, now);
    const plainSearchText = s.plainSearchText || buildConversationSearchTexts({ starterTitle: title, starterMeta: meta }).plainSearchText;
    return `<li data-search="${escapeHtml(plainSearchText)}"${i >= STARTER_CONVERSATIONS_SHOWN ? " hidden" : ""}><span class="conversation-title">${escapeHtml(title)}</span><span class="conversation-meta">${escapeHtml(meta)}</span><button type="button" class="btn btn-small transcript-btn" data-session-id="${escapeHtml(s.id)}" data-focus-key="read:${escapeHtml(s.id)}" aria-label="Read this conversation: ${escapeHtml(title)}">Read it</button></li>`;
  }).join("")}<li class="teaching-empty" id="conversations-no-match" hidden></li></ul>`;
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
    stat("task cost", "cost", fmtUsd(band.costUsd), `${band.unpricedModels ? `priced models only · ${band.unpricedModels} unpriced` : "all recorded usage"} · ${band.priceTable.shortLabel}`) +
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
      const pr = l.providerReported;
      const prText = pr && (pr.remainingTokens != null || pr.remainingRequests != null)
        ? ` · provider-reported: ${[pr.remainingTokens != null ? `${fmtTokens(pr.remainingTokens)} tok left` : "", pr.remainingRequests != null ? `${pr.remainingRequests} req left` : ""].filter(Boolean).join(" · ")}`
        : "";
      const sub = `ledger-derived · resets in ${fmtResetIn(l.resetInMs)} · ${l.requests} req${l.provisional ? " · provisional cap" : ""}${prText}`;
      // No style attribute (CSP hash migration): the fill width rides
      // as data and the client sets it via CSSOM on hydration — CSP
      // blocks parsed style attributes but never CSSOM. Clamped both
      // ends + NaN-safe: a hostile fraction must not paint nonsense.
      const fillPct = Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
      const bar = `<span class="lane-bar${hot ? " hot" : ""}"><i data-pct="${fillPct}"></i></span>`;
      return `<div class="stat stat-lane"><span class="stat-label"><span class="lbl-full">lane · ${escapeHtml(l.lane)}</span><span class="lbl-short">${escapeHtml(l.lane)}</span></span><span class="stat-value" title="${escapeHtml(`${value} — ${sub}`)}">${escapeHtml(value)}</span><span class="stat-sub">${escapeHtml(sub)}</span>${bar}</div>`;
    }).join("") +
    (band.effortKnees ?? []).map((k) =>
      stat(`$/task · ${k.profileId}`, "$/task", kneeLabel(k), k.source),
    ).join("")
  );
}

function renderTasks(tasks: TaskRow[], total = tasks.length): string {
  if (!tasks.length) return `<p class="empty">No tasks recorded yet.</p>`;
  // data-label names each field in the narrow stacked-card layout
  // (<=900px), where the header row is visually hidden; the client
  // re-render in renderTasksInto carries the same labels.
  const rows = tasks
    .map(
      (t) =>
        `<tr data-status="${escapeHtml(t.status)}" data-title="${escapeHtml(t.title.toLowerCase())}">` +
        `<td data-label="Task">${escapeHtml(t.title)}</td><td data-label="Status"><span class="pill pill-${escapeHtml(t.status)}">${escapeHtml(t.status)}</span></td>` +
        `<td class="num" data-label="Cost">${fmtUsd(t.costUsd)}</td><td class="num" data-label="Tokens">${fmtTokens(t.tokensIn + t.tokensOut)}</td>` +
        `<td class="num" data-label="Time">${fmtMs(t.durationMs)}</td><td class="num" data-label="Reuse*">${Math.round(t.reuse * 100)}%</td>` +
        `<td data-label="Tests">${escapeHtml(t.tests)}</td><td class="num" data-label="Nodes">${t.nodes}</td></tr>`,
    )
    .join("");
  return `<table id="board-table"><thead><tr><th>Task</th><th>Status</th><th class="num">Cost</th><th class="num">Tokens</th><th class="num">Time</th><th class="num">Reuse*</th><th>Tests</th><th class="num">Nodes</th></tr></thead><tbody>${rows}</tbody></table>
<p class="note">*Reuse = share of the task's nodes executed by zero-token tool workers (deterministic work that never touched a model).${total > tasks.length ? ` Showing the newest ${tasks.length} of ${total} tasks.` : ""}</p>`;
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
      // data-label names each field in the narrow stacked-card
      // layout (<=900px); client renderCompareInto mirrors these.
      return `<tr${s.outcomeChanged ? ' class="row-changed"' : ""}><td class="mono" data-label="Step">${escapeHtml(s.key)}</td><td data-label="Kind">${escapeHtml(s.kind)}</td>` +
        `<td data-label="Outcome">${outcome}</td><td class="num" data-label="Δ tokens">${fmtDelta(s.tokensDelta, fmtTokens)}</td>` +
        `<td class="num" data-label="Δ time">${fmtDelta(s.msDelta, fmtMs)}</td><td class="num" data-label="Δ cost">${fmtDelta(s.costDelta, fmtUsd)}</td></tr>`;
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
      // data-label names each field in the narrow stacked-card
      // layout (<=900px), where the header row is visually hidden.
      // MoA is server-rendered only (no client re-render), so these
      // labels are the single source.
      const cards = (list: MoaBoardView["proposals"]) =>
        list.length
          ? `<table><thead><tr><th>Agent</th><th>Model</th><th>Status</th><th class="num">ms</th><th class="num">Tokens</th><th>Lane</th><th>Note</th></tr></thead><tbody>${list
              .map(
                (c) =>
                  `<tr><td class="agent-cell" data-label="Agent">${escapeHtml(c.agent)}</td><td class="mono model-cell" data-label="Model" title="${escapeHtml(c.model ?? "")}">${escapeHtml(c.model ?? "—")}</td><td data-label="Status">${escapeHtml(c.status)}</td><td class="num" data-label="ms">${c.ms ?? "—"}</td><td class="num" data-label="Tokens">${c.tokensIn == null ? "—" : `${c.tokensEstimated ? "~" : ""}${fmtTokens(c.tokensIn + (c.tokensOut ?? 0))}${c.tokensEstimated ? " est" : ""}`}</td><td data-label="Lane">${escapeHtml(c.lane ?? "—")}</td><td data-label="Note">${escapeHtml(c.note ?? "")}</td></tr>`,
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
  // data-label names each field in the narrow stacked-card
  // layout (<=900px), where the header row is visually hidden.
  // Swarm is server-rendered only (no client re-render), so these
  // labels are the single source.
  const rows = swarms
    .map(
      (s) =>
        `<tr><td class="mono" data-label="Swarm">${escapeHtml(s.id)}</td><td data-label="Status">${escapeHtml(s.status)}</td><td class="num" data-label="Tasks">${s.tasks}</td><td class="num" data-label="Ready">${s.ready}</td><td class="num" data-label="Failed">${s.failed}</td><td class="mono" data-label="Worktrees">${escapeHtml(s.worktrees.join(", ") || "—")}</td></tr>`,
    )
    .join("");
  return `<table><thead><tr><th>Swarm</th><th>Status</th><th class="num">Tasks</th><th class="num">Ready</th><th class="num">Failed</th><th>Worktrees</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function renderCheckpoints(cps: BoardState["checkpoints"]): string {
  if (!cps.length) return `<p class="empty">No checkpoints for this project yet.</p>`;
  return cps
    .map((c, i) => {
      // Undo goes newest-first, same as `ra undo` (PROVISIONAL): only
      // the latest checkpoint carries the undo affordance; older ones
      // stay view/diff-only and say why.
      const undo =
        i === 0
          ? `<p class="note">Latest checkpoint — undoable from here (preview first, one-time confirm token; <code>POST /api/undo/preview</code> then <code>POST /api/undo</code>).</p><button type="button" class="btn undo-advanced-btn" aria-expanded="false" aria-controls="undo-advanced-panel">${ICON_UNDO_ADVANCED}Undo this checkpoint…</button>`
          : `<p class="note">View/diff only — undo goes newest-first, same as <code>ra undo</code>. Undo the newer point(s) above first to reach this one.</p>`;
      return `<div class="board-card"><h3 class="mono">${escapeHtml(c.id)}</h3><p class="note">${escapeHtml(new Date(c.ts).toISOString().slice(0, 19).replace("T", " "))} · ${c.files.length} file(s)</p><ul class="files">${c.files
        .map(
          (f) =>
            `<li><button type="button" class="diff-btn mono" data-file="${escapeHtml(f)}">${escapeHtml(f)}</button></li>`,
        )
        .join("")}</ul>${undo}</div>`;
    })
    .join("");
}

const ICON_UNDO_ADVANCED = `<svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M6 3 2.5 6.5 6 10" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3 6.5h6a4 4 0 0 1 0 8H7" fill="none" stroke="currentColor" stroke-width="1.8"/></svg> `;

function renderProviders(p: BoardState["providers"], priceTable?: PriceTableFreshness): string {
  const configured = p.configured.length
    ? `<p class="note">Configured providers: ${p.configured.map(escapeHtml).join(", ")}</p>`
    : `<p class="note">No custom providers configured (built-in lanes only).</p>`;
  if (!p.rows.length) return configured + `<p class="empty">No usage recorded yet.</p>`;
  // data-label names each field in the narrow stacked-card
  // layout (<=900px), where the header row is visually hidden.
  // Providers is server-rendered only (no client re-render), so
  // these labels are the single source.
  const rows = p.rows
    .map(
      (r) =>
        `<tr><td class="mono" data-label="Model">${escapeHtml(r.model)}</td><td class="num" data-label="Tokens in">${fmtTokens(r.tokensIn)}</td><td class="num" data-label="Tokens out">${fmtTokens(r.tokensOut)}</td><td class="num" data-label="Cost">${r.priced ? fmtUsd(r.costUsd) : "unpriced"}</td><td class="num" data-label="Avg latency">${r.avgMs == null ? "—" : fmtMs(r.avgMs)}</td></tr>`,
    )
    .join("");
  return `${configured}<table><thead><tr><th>Model</th><th class="num">Tokens in</th><th class="num">Tokens out</th><th class="num">Cost</th><th class="num">Avg latency</th></tr></thead><tbody>${rows}</tbody></table>
<p class="note">Latency = mean MoA card duration per model; — means no timed cards yet. Costs from the usage ledger (~/.ra/usage.json)${priceTable ? `, ${escapeHtml(priceTable.label)}` : ""}; your provider bill is the source of truth.</p>`;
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

/** Live points needed before a trend earns min/max annotations (P6.4). */
export const TREND_RANGE_MIN_LIVE = 5;

/**
 * Min/max annotation for a dense live trend (P6.4): with at least
 * TREND_RANGE_MIN_LIVE live points, the sparkline cell names the
 * live pass@1 range and live median-token range so the shape has a
 * scale. Recorded points never count toward the threshold and never
 * widen the range — recorded extremes must not pose as live spread.
 * Per metric, only finite live values count; a metric short of the
 * threshold (or poisoned by NaN/Infinity) is omitted, never faked.
 * Equal min/max collapses to a flat label. Null = no annotation.
 */
export function trendRangeAnnotation(trend: BenchTrendPoint[]): string | null {
  const live = trend.filter((p) => p.live);
  const parts: string[] = [];
  const passes = live.map((p) => p.passAt1).filter((v) => Number.isFinite(v));
  if (passes.length >= TREND_RANGE_MIN_LIVE) {
    // Display clamps to the sparkline's [0,1] domain, like the dots.
    const pct = (v: number) => `${(Math.min(1, Math.max(0, v)) * 100).toFixed(0)}`;
    const lo = Math.min(...passes);
    const hi = Math.max(...passes);
    parts.push(lo === hi ? `pass ${pct(lo)}% flat` : `pass ${pct(lo)}–${pct(hi)}%`);
  }
  const toks = live.map((p) => p.medianTokens).filter((v) => Number.isFinite(v));
  if (toks.length >= TREND_RANGE_MIN_LIVE) {
    const lo = Math.min(...toks);
    const hi = Math.max(...toks);
    parts.push(lo === hi ? `tok ${fmtTokens(lo)} flat` : `tok ${fmtTokens(lo)}–${fmtTokens(hi)}`);
  }
  return parts.length ? `live range ${parts.join(" · ")}` : null;
}

function trendCell(trend: BenchTrendPoint[], paretoOptimal = false): string {
  if (!trend.length) return '<span class="dim">no bench runs</span>';
  const toks = trend.map((p) => p.medianTokens);
  const lo = Math.min(...toks);
  const hi = Math.max(...toks);
  const pad = (hi - lo) * 0.15 || Math.max(1, hi * 0.1);
  const last = trend[trend.length - 1]!;
  const star = paretoOptimal ? ' <svg class="pareto-star" width="11" height="11" viewBox="0 0 12 12" role="img" aria-label="Pareto-optimal"><title>Pareto-optimal: no profile beats this pass@1 at lower median tokens</title><path d="M6 0l1.5 4.5L12 6 7.5 7.5 6 12 4.5 7.5 0 6l4.5-1.5z" fill="currentColor"/></svg>' : "";
  const unexec = last.unexecutableRate != null ? ` · unexec ${(last.unexecutableRate * 100).toFixed(1)}%${last.unexecutableExact ? "" : " (proxy)"}` : "";
  const range = trendRangeAnnotation(trend);
  const rangeHtml = range ? `<span class="trend-range">${escapeHtml(range)}</span>` : "";
  return `<span class="trend-cell">${sparklineSvg(trend, (p) => p.passAt1, [0, 1], 16)}${sparklineSvg(trend, (p) => p.medianTokens, [lo - pad, hi + pad], 11)}<span class="trend-last">${(last.passAt1 * 100).toFixed(0)}% · ${fmtTokens(last.medianTokens)} tok${unexec}${star}</span>${rangeHtml}</span>`;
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
  const warn = gate.tokenWarning ? ' <span class="gate-warn" title="median tokens up >20% at equal pass@1">tokens up</span>' : "";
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
      // data-label names each field in the narrow stacked-card
      // layout (header row visually hidden there); desktop ignores it.
      return `<tr><td class="mono" data-label="Profile">${escapeHtml(r.id)}</td><td class="mono" data-label="Model">${escapeHtml(r.model)}</td><td data-label="Tier">${escapeHtml(r.tier)}</td><td class="num" data-label="Budget">${fmtTokens(r.contextBudget)}</td><td data-label="Edit">${escapeHtml(r.editFormat)}</td><td data-label="Repair">${escapeHtml(r.repair)}</td><td data-label="Eval">${escapeHtml(r.evalStatus)}</td><td class="num" data-label="Smoke">${r.smokePassed}/${r.smokeChecks}</td><td class="num" data-label="Bench pass@1">${benchCell}</td><td data-label="Trend">${trendCell(r.trend, paretoSet.has(r.id))}</td><td data-label="Gate">${gateCell(r.gate)}</td></tr>`;
    })
    .join("");
  const benchLine = bench
    ? `bench ${escapeHtml(bench.runId)}: ${escapeHtml(bench.suite)} · ${escapeHtml(bench.model)} · ${bench.live ? "live" : "recorded lanes (machinery proof, not quality)"} · scaffold ${escapeHtml(bench.scaffoldVersion)} · tuned: ${bench.tuned.length ? escapeHtml(bench.tuned.join(", ")) : "none yet"}`
    : "no bench run yet (P4.10: `ra bench run --suite tb --model <id>`)";
  const trendNote = !anyTrend
    ? "trend: no bench runs yet"
    : anyLive
      ? "trend: pass@1 (top) + median tokens (below) per profile — brass = live, grey = recorded · live range shown at 5+ live points · star mark = Pareto-optimal leg"
      : "trend: no live runs yet — recorded runs shown greyed · star mark = Pareto-optimal leg";
  return `<p id="harness-summary">${rows.length} harness profiles · smoke gate ${smoke.passed}/${smoke.checks} checks ${smoke.ok ? "passing" : "FAILING"} · ${benchLine} · ${trendNote}</p>
<table><thead><tr><th>Profile</th><th>Model</th><th>Tier</th><th class="num">Budget</th><th>Edit</th><th>Repair</th><th>Eval</th><th class="num">Smoke</th><th class="num">Bench pass@1</th><th>Trend</th><th>Gate</th></tr></thead><tbody>${body}</tbody></table>`;
}

/** Browser-chrome colour for the Board head; must stay equal to
 *  --bg in BOARD_CSS below (pinned by test) so mobile chrome and
 *  the ink Board meet without a seam. */
export const BOARD_THEME_COLOR = BRAND.theme.dark.void.toLowerCase();
/** Light-scheme browser-chrome colour (registry canvas). */
export const BOARD_THEME_COLOR_LIGHT = BRAND.theme.light.canvas.toLowerCase();
/** CRT browser-chrome colour (registry CRT void, slice 17). */
export const BOARD_THEME_COLOR_CRT = BRAND.theme.crt.void.toLowerCase();

/** P12.5 slice 11: pre-paint theme init. Runs in <head> before the
 *  stylesheet so an explicit stored choice never flashes the wrong
 *  theme; default (nothing stored, or a hostile/malformed value) is
 *  "system" — CSS prefers-color-scheme then decides, JS or not.
 *  Constant bytes, CSP hash-pinned in daemon.ts like CLIENT_JS.
 *  Storage key is a new client-only pref; no server state, routes,
 *  or JSON change. */
export const THEME_INIT_JS =
  "try{var t=localStorage.getItem('ra-board-theme');" +
  "document.documentElement.dataset.theme=(t==='dark'||t==='light'||t==='crt'||t==='system')?t:'system';}catch(e){" +
  "document.documentElement.dataset.theme='system';}";

/** Board CSS variables for one registry theme. Legacy variable
 *  names (--brass*) stay as internal ids; values are FEVERBUG
 *  registry tokens. Lower-cased hex keeps older pins stable. */
function boardThemeVars(t: typeof BRAND.theme.dark): string {
  const v = (hex: string) => hex.toLowerCase();
  return [
    `--bg:${v(t.void)};--panel:${v(t.panel)};--panel2:${v(t.panel2)};--panel3:${v(t.panel3)};`,
    `--line:${v(t.line)};--line-soft:${v(t.lineSoft)};`,
    `--text:${v(t.ink)};--dim:${v(t.muted)};--brass:${v(t.violet)};--brass2:${v(t.accentText)};`,
    `--on-brass:${v(t.onAccent)};--ok:${v(t.ok)};--err:${v(t.err)};--run:${v(t.run)};--saved:${v(t.saved)};`,
    `--diff:${v(t.diff)};`,
    `--brand-violet:${v(t.violet)};--brand-lime:${v(t.lime)};`,
    `--brand-cyan:${v(t.cyan)};--brand-void:${v(t.void)};`,
    `--brand-black:${v(t.blackInk)};`,
  ].join("\n  ");
}

/** Crafted tab icon (P9 starter craft; P12.5 slice 1 FEVERBUG,
 *  2026-12-16): geometric CRT-beetle mark from BRAND registry tokens
 *  (violet shell, acid-lime stripe/legs, CRT-cyan eyes on void) —
 *  silhouette stays readable one-color, no hieroglyph/Eye ornament
 *  (Egyptian stays opt-in in-page), no emoji, no external asset,
 *  legible at 16px. P12.5 slice 12: production mark, single source brandFaviconSvg() == assets/brand/favicon.svg.
 *  Served same-origin at /favicon.svg so CSP img-src 'self' covers
 *  it; constant bytes, cacheable. */
export const BOARD_FAVICON_SVG = brandFaviconSvg();

export const BOARD_CSS = `
:root{
  /* P12.5 slice 11 FEVERBUG full theme: calm dark (registry void/
     violet/lime/cyan) + calm light (cream canvas, deep violet),
     system default via prefers-color-scheme, explicit choice via
     html[data-theme]. No texture overlays anywhere — flat calm
     surfaces, code/diff/text included. Every text pairing AA
     >= 4.5:1 computed in tests/board-feverbug.test.ts, both themes. */
  color-scheme:dark;
  ${boardThemeVars(BRAND.theme.dark)}
  --s1:.25rem;--s2:.5rem;--s3:.75rem;--s4:1rem;--s5:1.5rem;--s6:2.25rem;
  --fs-xs:.72rem;--fs-sm:.82rem;--fs-md:.92rem;--fs-lg:1.05rem;--fs-xl:1.35rem;--fs-2xl:1.9rem;
  --radius:4px;--radius-lg:8px;
  --font:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
  --font-display:Georgia,"Iowan Old Style","Times New Roman",serif;
  --font-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
}
@media (prefers-color-scheme: light){
  :root:not([data-theme="dark"]):not([data-theme="light"]):not([data-theme="crt"]){
    color-scheme:light;
    ${boardThemeVars(BRAND.theme.light)}
  }
}
:root[data-theme="light"]{
  color-scheme:light;
  ${boardThemeVars(BRAND.theme.light)}
}
:root[data-theme="dark"]{color-scheme:dark}
/* P12.5 slice 17 optional EXE/CRT theme: explicit opt-in only (the
   calm system/dark/light above is unchanged and stays default).
   Square EXE corners + mono display type; phosphor flavour is
   confined to chrome/decoration rules below — code/diff/text/a11y
   surfaces stay flat, no texture over them, no animation. */
:root[data-theme="crt"]{
  color-scheme:dark;
  ${boardThemeVars(BRAND.theme.crt)}
  --radius:0px;--radius-lg:2px;
  --font-display:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{font-family:var(--font);margin:0;background:var(--bg);color:var(--text);font-size:15px;line-height:1.55}
::selection{background:var(--brand-lime);color:var(--brand-black)}
a{color:var(--brass2)}
:focus-visible{outline:2px solid var(--brass2);outline-offset:2px;border-radius:2px}
.skip-link{position:absolute;left:-9999px;top:0;background:var(--brass2);color:var(--on-brass);padding:var(--s2) var(--s4);z-index:60;font-weight:600}
.skip-link:focus{left:var(--s3);top:var(--s3)}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
/* ---- header + mode toggle ---- */
header{display:flex;align-items:center;gap:var(--s4);padding:var(--s3) var(--s5);border-bottom:2px solid var(--brand-violet);flex-wrap:wrap}
header h1{font-family:var(--font-display);font-size:var(--fs-xl);font-weight:600;margin:0;letter-spacing:.02em;white-space:nowrap;display:flex;align-items:center;gap:.5rem}
header h1 .eye{color:var(--brand-violet)}
header h1 .brand-mark{flex:none;display:block}
.brand-mark .bm-antenna{stroke:var(--brand-violet)}
.brand-mark .bm-leg{stroke:var(--ok)}
.brand-mark .bm-shell{fill:var(--brand-violet)}
.brand-mark .bm-stripe{fill:var(--brand-lime)}
.brand-mark .bm-eye{fill:var(--brand-cyan)}
header h1 .brand-board{color:var(--brand-violet)}
header .sub .formerly{color:var(--brand-cyan)}
header .sub{color:var(--dim);font-size:var(--fs-sm)}
#health{margin-left:auto;color:var(--dim);font-size:var(--fs-xs);font-family:var(--font-mono)}
body[data-mode="starter"] #health{font-family:var(--font);font-size:var(--fs-sm)}
/* connection-loss notice: hidden until the SSE link really drops;
   wording variants are server-rendered, CSS picks by mode + state,
   so toggling mode while disconnected rewords it in place. */
#connection-notice{background:var(--panel2);border-bottom:1px solid var(--line);border-left:3px solid var(--err);padding:var(--s3) var(--s5);color:var(--dim);font-size:var(--fs-md)}
#connection-notice[hidden]{display:none}
#connection-notice strong{color:var(--text)}
#connection-notice .conn-text{display:none}
body[data-mode="starter"] #connection-notice[data-connection="retrying"] .conn-starter-retrying,
body[data-mode="starter"] #connection-notice[data-connection="closed"] .conn-starter-closed,
body[data-mode="starter"] #connection-notice[data-connection="stopped"] .conn-starter-stopped,
body[data-mode="advanced"] #connection-notice[data-connection="retrying"] .conn-advanced-retrying,
body[data-mode="advanced"] #connection-notice[data-connection="closed"] .conn-advanced-closed,
body[data-mode="advanced"] #connection-notice[data-connection="stopped"] .conn-advanced-stopped{display:inline}
.mode-toggle{display:inline-flex;border:1px solid var(--brand-violet);border-radius:var(--radius);overflow:hidden}
.mode-toggle button{background:var(--panel);color:var(--dim);border:none;font:inherit;font-size:var(--fs-sm);font-weight:600;padding:.45rem 1rem;cursor:pointer;min-height:2.5rem}
.mode-toggle button[aria-pressed="true"]{background:var(--brand-lime);color:var(--brand-black)}
.mode-toggle button:hover{color:var(--text)}
.mode-toggle button[aria-pressed="true"]:hover{color:var(--brand-black)}
#palette-btn{background:var(--panel);border:1px solid var(--line);color:var(--dim);font:inherit;font-size:var(--fs-sm);padding:.45rem .8rem;border-radius:var(--radius);cursor:pointer;min-height:2.5rem}
#palette-btn:hover{color:var(--text);border-color:var(--brand-violet)}
#palette-btn kbd{font-family:var(--font-mono);font-size:var(--fs-xs);border:1px solid var(--line);border-bottom-width:2px;border-radius:3px;padding:0 .3rem;margin-left:.4rem;color:var(--text)}
.theme-toggle{display:inline-flex;border:1px solid var(--line);border-radius:var(--radius);overflow:hidden}
.theme-toggle button{background:var(--panel);color:var(--dim);border:none;font:inherit;font-size:var(--fs-sm);font-weight:600;padding:.45rem .55rem;cursor:pointer;min-height:2.5rem}
.theme-toggle button[aria-pressed="true"]{background:var(--brass2);color:var(--on-brass)}
.theme-toggle button:hover{color:var(--text)}
.theme-toggle button[aria-pressed="true"]:hover{color:var(--on-brass)}
/* EXE/CRT chrome flavour (slice 17): header/footer rules, brand
   mark glow, pressed toggles, focus ring. Decoration only — the
   segmented phosphor strip sits on the header's bottom edge, never
   over text/code/diff; nothing animates (reduced-motion moot). */
:root[data-theme="crt"] header{position:relative;border-bottom:2px solid var(--brand-violet)}
:root[data-theme="crt"] header::after{content:"";position:absolute;left:0;right:0;bottom:0;height:3px;background:repeating-linear-gradient(90deg,var(--brand-lime) 0 10px,var(--brand-violet) 10px 20px,var(--brand-cyan) 20px 30px);pointer-events:none}
:root[data-theme="crt"] header h1 .brand-board{color:var(--brand-lime)}
:root[data-theme="crt"] .brand-mark{filter:drop-shadow(0 0 3px var(--brand-lime))}
:root[data-theme="crt"] .mode-toggle{border-color:var(--brand-lime)}
:root[data-theme="crt"] .theme-toggle button[aria-pressed="true"]{background:var(--brand-lime);color:var(--brand-black)}
:root[data-theme="crt"] .theme-toggle button[aria-pressed="true"]:hover{color:var(--brand-black)}
:root[data-theme="crt"] .composer{border-top:3px solid var(--brand-lime)}
:root[data-theme="crt"] footer{border-top:2px solid var(--brand-violet)}
:root[data-theme="crt"] :focus-visible{outline-color:var(--brand-lime)}
:root[data-theme="crt"] .template-chips button,:root[data-theme="crt"] .plain-pill{border-radius:0}
/* mode visibility: both modes are server-rendered; CSS shows one.
   Default (no JS, no saved pref) is starter. */
body[data-mode="starter"] #advanced-mode,body[data-mode="starter"] #band,body[data-mode="starter"] #advanced-nav{display:none}
body[data-mode="advanced"] #starter-mode{display:none}
/* P10.5 slice 4: display settings — one section, both modes. */
#display-section{max-width:56rem;margin:0 auto 1rem}
.ui-setting-row{display:flex;align-items:center;gap:1rem;justify-content:space-between;padding:.6rem 0;border-top:1px solid var(--line)}
.ui-setting-row p{margin:.15rem 0;color:var(--dim);font-size:var(--fs-sm)}
.ui-setting-toggle{background:var(--panel);color:var(--dim);border:1px solid var(--line);border-radius:var(--radius);font:inherit;font-size:var(--fs-sm);font-weight:600;padding:.45rem .9rem;cursor:pointer;min-height:2.5rem;min-width:4.5rem;flex:none}
.ui-setting-toggle[aria-pressed="true"]{background:var(--brand-lime);color:var(--brand-black);border-color:var(--brand-lime)}
.ui-setting-toggle:disabled{cursor:not-allowed;opacity:.55}
#display-status{color:var(--dim);font-size:var(--fs-sm);min-height:1.2em}
body[data-mode="starter"] .display-advanced{display:none}
/* ---- starter mode ---- */
#starter-mode{max-width:56rem;margin:0 auto;padding:var(--s6) var(--s5) var(--s5)}
.starter-hero h2{font-family:var(--font-display);font-size:var(--fs-2xl);font-weight:600;margin:0 0 var(--s2);line-height:1.2}
.starter-hero p{color:var(--dim);font-size:var(--fs-lg);margin:0 0 var(--s5);max-width:42rem}
.composer{background:var(--panel);border:1px solid var(--line);border-top:3px solid var(--brass);border-radius:var(--radius-lg);padding:var(--s4)}
.composer label{font-weight:600;display:block;margin-bottom:var(--s2)}
#composer-input{width:100%;min-height:7rem;resize:vertical;background:var(--panel2);border:1px solid var(--line);color:var(--text);font:inherit;font-size:1rem;line-height:1.5;padding:var(--s3);border-radius:var(--radius)}
#composer-input::placeholder{color:var(--dim)}
.composer-meta{display:flex;justify-content:space-between;gap:var(--s3);color:var(--dim);font-size:var(--fs-xs);margin-top:var(--s1);flex-wrap:wrap}
.template-chips{display:flex;flex-wrap:wrap;gap:var(--s2);margin:var(--s4) 0 0;padding:0;list-style:none}
.template-chips button{background:var(--panel2);border:1px solid var(--line);color:var(--text);font:inherit;font-size:var(--fs-sm);padding:.5rem .9rem;border-radius:999px;cursor:pointer;min-height:2.75rem}
.template-chips button:hover{border-color:var(--brass);color:var(--brass2)}
.composer-actions{display:flex;flex-wrap:wrap;gap:var(--s3);margin-top:var(--s4);align-items:center}
.btn{font:inherit;font-weight:600;font-size:var(--fs-md);padding:.65rem 1.3rem;border-radius:var(--radius);cursor:pointer;min-height:3rem;border:1px solid var(--line);background:var(--panel2);color:var(--text)}
.btn:hover{border-color:var(--brass)}
.btn-primary{background:var(--brass2);border-color:var(--brass2);color:var(--on-brass)}
.btn-primary:hover{background:var(--brass);color:var(--on-brass)}
.btn[disabled]{opacity:.45;cursor:not-allowed}
.btn[disabled]:hover{border-color:var(--line)}
.btn svg{vertical-align:-2px;margin-right:.45rem}
.action-note{color:var(--dim);font-size:var(--fs-sm);flex-basis:100%;margin:0}
#starter-status{margin-top:var(--s5);background:var(--panel);border:1px solid var(--line);border-left:3px solid var(--brass);border-radius:var(--radius);padding:var(--s4)}
#starter-status h3{margin:0 0 var(--s1);font-size:var(--fs-lg);font-family:var(--font-display)}
#starter-status p{margin:0;color:var(--dim)}
#starter-status .status-live{color:var(--text)}
#starter-result{margin-top:var(--s4)}
#starter-result:empty{display:none}
.result-card{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);padding:var(--s4)}
.result-card h3{margin:0 0 var(--s2);font-family:var(--font-display);font-size:var(--fs-lg)}
.result-card p{margin:var(--s1) 0;color:var(--dim)}
.result-card .result-strong{color:var(--text)}
#promptup-panel{margin-top:var(--s4);background:var(--panel);border:1px solid var(--brass);border-radius:var(--radius-lg);padding:var(--s4)}
#promptup-panel[hidden]{display:none}
#promptup-panel h3{margin:0 0 var(--s3);font-family:var(--font-display);font-size:var(--fs-lg)}
.promptup-cols{display:grid;grid-template-columns:1fr 1fr;gap:var(--s4)}
.promptup-col h4{margin:0 0 var(--s2);font-size:var(--fs-sm);text-transform:uppercase;letter-spacing:.06em;color:var(--dim)}
.promptup-text{background:var(--panel2);border:1px solid var(--line-soft);border-radius:var(--radius);padding:var(--s3);white-space:pre-wrap;word-break:break-word;font-size:var(--fs-md);margin:0}
#promptup-changes{margin:var(--s4) 0;padding-left:1.2rem;color:var(--dim)}
#promptup-changes li{margin:var(--s1) 0}
#promptup-changes strong{color:var(--text)}
#undo-panel{margin-top:var(--s4);background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);padding:var(--s4)}
#undo-panel[hidden]{display:none}
#undo-panel h3{margin:0 0 var(--s2);font-family:var(--font-display)}
#undo-panel p,#undo-panel li{color:var(--dim)}
#undo-advanced-panel{margin-top:var(--s4);background:var(--panel);border:1px solid var(--brass);border-radius:var(--radius-lg);padding:var(--s4)}
#undo-advanced-panel[hidden]{display:none}
#undo-advanced-panel h3{margin:0 0 var(--s2);font-family:var(--font-display);font-size:var(--fs-lg)}
#undo-advanced-panel p,#undo-advanced-panel li{color:var(--dim)}
.undo-summary{color:var(--text);font-weight:600;margin:0 0 var(--s3)}
.undo-files{margin:0 0 var(--s3);padding:0;list-style:none}
.undo-files li{display:flex;gap:var(--s3);align-items:baseline;padding:var(--s2) 0;border-bottom:1px solid var(--line-soft);flex-wrap:wrap}
.undo-file-name{font-family:var(--font-mono);font-size:var(--fs-sm);color:var(--text);word-break:break-all}
.undo-file-plain{color:var(--dim)}
.undo-file-counts{font-family:var(--font-mono);font-size:var(--fs-xs);color:var(--dim);margin-left:auto;white-space:nowrap}
.undo-warning{border-left:3px solid var(--brass2);background:var(--panel2);border-radius:var(--radius);padding:var(--s3) var(--s4);margin:0 0 var(--s4);color:var(--dim)}
.undo-warning strong{color:var(--text)}
.undo-result{color:var(--text);font-weight:600;margin:0 0 var(--s3)}
.undo-error{color:var(--err);margin:0 0 var(--s3)}
.undo-meta{font-size:var(--fs-sm);color:var(--dim);margin:0 0 var(--s3)}
#approval-panel{margin-top:var(--s4);background:var(--panel);border:1px solid var(--brass);border-left:3px solid var(--brass2);border-radius:var(--radius-lg);padding:var(--s4)}
#approval-panel[hidden]{display:none}
#approval-panel h3{margin:0 0 var(--s2);font-family:var(--font-display);font-size:var(--fs-lg)}
#approval-panel .approval-plain{color:var(--text);font-weight:600;margin:0 0 var(--s2)}
#approval-panel .approval-detail,#approval-panel .approval-diff{background:var(--panel2);border:1px solid var(--line-soft);border-radius:var(--radius);padding:var(--s3);font-family:var(--font-mono);font-size:var(--fs-sm);white-space:pre-wrap;word-break:break-word;max-height:16rem;overflow:auto;margin:0 0 var(--s3)}
#approval-panel .approval-warning,.workflow-run .approval-warning,#undo-panel .approval-warning,#undo-advanced-panel .approval-warning,.skill-import-warnings .approval-warning{color:var(--brass2);font-weight:700;border:1px solid var(--brass);border-radius:var(--radius);padding:var(--s2) var(--s3);margin:0 0 var(--s3)}
#approval-panel .approval-note{color:var(--dim);font-size:var(--fs-sm);margin:var(--s3) 0 0}
#run-result{margin-top:var(--s4);background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);padding:var(--s4)}
#run-result[hidden]{display:none}
#run-result h3{margin:0 0 var(--s2);font-family:var(--font-display);font-size:var(--fs-lg)}
#run-result .run-summary{white-space:pre-wrap;word-break:break-word;color:var(--dim);margin:0}
#run-result .run-files{color:var(--dim);margin:var(--s3) 0 0;padding-left:1.2rem}
#run-result .run-error{color:var(--err);white-space:pre-wrap;word-break:break-word;margin:0}
.starter-section{margin-top:var(--s6)}
.starter-section>h3{font-family:var(--font-display);font-size:var(--fs-xl);margin:0 0 var(--s2)}
.starter-section>.lede{color:var(--dim);margin:0 0 var(--s4);max-width:42rem}
.how-steps{display:grid;grid-template-columns:repeat(3,1fr);gap:var(--s4);margin:0;padding:0;list-style:none;counter-reset:step}
.how-steps li{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);padding:var(--s4);color:var(--dim)}
.how-steps li::before{counter-increment:step;content:counter(step);display:block;font-family:var(--font-display);font-size:var(--fs-xl);color:var(--brass2);margin-bottom:var(--s2)}
.how-steps strong{color:var(--text);display:block;margin-bottom:var(--s1)}
.skill-search,.conversation-search{display:flex;flex-wrap:wrap;gap:var(--s2);align-items:flex-end;margin:0 0 var(--s4)}
.skill-search[hidden],.conversation-search[hidden]{display:none}
.skill-search-field,.conversation-search-field{flex:1 1 16rem}
.skill-search-field label,.conversation-search-field label{display:block;font-weight:600;font-size:var(--fs-sm);color:var(--text);margin-bottom:var(--s1)}
.skill-search input[type="search"],.conversation-search input[type="search"]{width:100%;box-sizing:border-box;background:var(--panel2);border:1px solid var(--line);color:var(--text);font:inherit;font-size:var(--fs-md);padding:.55rem .8rem;border-radius:var(--radius);min-height:2.75rem}
.skill-search input[type="search"]:focus,.conversation-search input[type="search"]:focus{border-color:var(--brass);outline:2px solid var(--brass2);outline-offset:1px}
.skill-search .btn,.conversation-search .btn{min-height:2.75rem}
.skill-search-count,.conversation-search-count{flex:1 1 100%;margin:0;color:var(--dim);font-size:var(--fs-sm)}
.skill-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(15rem,1fr));gap:var(--s4);margin:0;padding:0;list-style:none}
.skill-card{background:var(--panel);border:1px solid var(--line);border-top:2px solid var(--brass);border-radius:var(--radius);padding:var(--s4)}
.skill-card h4{margin:0 0 var(--s1);font-size:var(--fs-md);text-transform:none;letter-spacing:0;color:var(--text)}
.skill-card p{margin:0;color:var(--dim);font-size:var(--fs-sm)}
.skill-card .skill-source{margin-top:var(--s2);font-size:var(--fs-xs);color:var(--dim);text-transform:uppercase;letter-spacing:.06em}
.skill-card .skill-meta{margin-top:var(--s2);font-size:var(--fs-xs);color:var(--dim)}
.skill-card .skill-warn{margin-top:var(--s2);font-size:var(--fs-xs);color:var(--err)}
#skills-registry td:first-child{white-space:nowrap}
#skills-registry .skill-warn{color:var(--err)}
/* ---- add a skill (starter + advanced, shared) ---- */
.skill-import{margin-top:var(--s5);background:var(--panel);border:1px solid var(--line);border-top:3px solid var(--brass);border-radius:var(--radius-lg);padding:var(--s4)}
.skill-import h4{font-family:var(--font-display);font-size:var(--fs-lg);text-transform:none;letter-spacing:0;color:var(--text);margin:0 0 var(--s2)}
.skill-import-lede{color:var(--dim);margin:0 0 var(--s4);max-width:42rem}
.skill-import-field{display:block;font-weight:600;font-size:var(--fs-sm);color:var(--text);margin:0 0 var(--s3)}
.skill-import-field .input-help{display:block;font-weight:400;color:var(--dim);font-size:var(--fs-xs);margin-top:.15rem}
.skill-import textarea,.skill-import input[type="url"],.skill-import input[type="text"],.skill-import select{width:100%;margin-top:var(--s1);background:var(--panel2);border:1px solid var(--line);color:var(--text);font:inherit;font-size:var(--fs-md);padding:.55rem .7rem;border-radius:var(--radius);min-height:2.75rem;box-sizing:border-box}
.skill-import textarea{font-family:var(--font-mono);font-size:var(--fs-sm);line-height:1.45;resize:vertical}
.skill-import textarea:focus,.skill-import input[type="url"]:focus,.skill-import input[type="text"]:focus,.skill-import select:focus{border-color:var(--brass);outline:2px solid var(--brass2);outline-offset:1px}
.skill-import-preview{margin-top:var(--s4);background:var(--panel2);border:1px solid var(--brass);border-radius:var(--radius);padding:var(--s4)}
.skill-import-preview h5{font-family:var(--font-display);font-size:var(--fs-lg);color:var(--text);margin:0 0 var(--s2)}
.skill-import-preview h5:focus{outline:2px solid var(--brass2);outline-offset:2px}
.skill-import-summary{color:var(--text);font-weight:600;margin:0 0 var(--s3)}
.skill-import-facts{margin:0 0 var(--s3);padding:0;list-style:none}
.skill-import-facts li{display:flex;gap:var(--s3);padding:var(--s2) 0;border-bottom:1px solid var(--line-soft);flex-wrap:wrap}
.skill-import-fact-label{flex:0 0 9rem;color:var(--dim);font-size:var(--fs-sm);font-weight:600}
.skill-import-fact-value{color:var(--text);flex:1 1 16rem;overflow-wrap:anywhere}
.skill-import-fact-value.mono{font-family:var(--font-mono);font-size:var(--fs-sm)}
.skill-import-body{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--panel);border:1px solid var(--line-soft);border-radius:var(--radius);padding:var(--s3);color:var(--dim);font-family:var(--font-mono);font-size:var(--fs-sm);max-height:16rem;overflow:auto;margin:0 0 var(--s3)}
.skill-import-warnings{border-left:3px solid var(--brass2);background:var(--panel);border-radius:var(--radius);padding:var(--s3) var(--s4);margin:0 0 var(--s4);color:var(--dim)}
.skill-import-warnings p{margin:var(--s1) 0}
.skill-import-replace{display:flex;gap:.6rem;align-items:flex-start;color:var(--text);margin:0 0 var(--s4);cursor:pointer}
.skill-import-replace input{margin-top:.25rem;accent-color:var(--brass2);width:1.1rem;height:1.1rem;flex:none}
.skill-import-result{color:var(--text);font-weight:600;margin:var(--s4) 0 var(--s2)}
.skill-import-error{color:var(--err);margin:var(--s4) 0 var(--s2)}
.skill-import-meta{font-size:var(--fs-sm);color:var(--dim);margin:0 0 var(--s3)}
.skill-card .skill-remove-btn{margin-top:var(--s3)}
.skill-card .skill-read-btn{margin-top:var(--s3);margin-right:var(--s2)}
#skills-registry .skill-read-btn{white-space:nowrap}
.skill-show-out{margin-top:var(--s4)}
.skill-show-out:empty{margin-top:0}
.skill-show{border:1px solid var(--brass);border-top:3px solid var(--brass);border-radius:var(--radius-lg);background:var(--panel);padding:var(--s4)}
.skill-show h4{font-family:var(--font-display);font-size:var(--fs-lg);text-transform:none;letter-spacing:0;color:var(--text);margin:0 0 var(--s2)}
.skill-show .skill-show-lede{color:var(--dim);margin:0 0 var(--s3)}
.skill-show-body{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--panel2);border:1px solid var(--line-soft);border-radius:var(--radius);padding:var(--s3);color:var(--text);font-size:var(--fs-sm);max-height:22rem;overflow:auto;margin:0 0 var(--s3)}
.skill-show-body.mono{font-family:var(--font-mono)}
.skill-show-actions{display:flex;gap:var(--s2);flex-wrap:wrap}
.skill-card .skill-edit-btn{margin-top:var(--s3);margin-right:var(--s2)}
#skills-registry .skill-edit-btn{white-space:nowrap}
.skill-edit-out{margin-top:var(--s4)}
.skill-edit-out:empty{margin-top:0}
.skill-edit textarea,.skill-edit input[type="text"]{width:100%;margin-top:var(--s1);background:var(--panel2);border:1px solid var(--line);color:var(--text);font:inherit;font-size:var(--fs-md);padding:.55rem .7rem;border-radius:var(--radius);min-height:2.75rem;box-sizing:border-box}
.skill-edit textarea{font-family:var(--font-mono);font-size:var(--fs-sm);line-height:1.45;resize:vertical}
.skill-edit textarea:focus,.skill-edit input[type="text"]:focus{border-color:var(--brass);outline:2px solid var(--brass2);outline-offset:1px}
.skill-card .skill-use-btn{margin-top:var(--s3);margin-right:var(--s2)}
#skills-registry .skill-use-btn{white-space:nowrap}
.composer-skill{display:flex;gap:var(--s3);align-items:center;flex-wrap:wrap;background:var(--panel2);border:1px solid var(--brass);border-left:3px solid var(--brass2);border-radius:var(--radius);padding:var(--s2) var(--s3);margin-bottom:var(--s3)}
.composer-skill[hidden]{display:none}
.composer-skill-text{color:var(--text);font-size:var(--fs-sm);flex:1 1 16rem}
.composer-skill-text strong{color:var(--brass2)}
/* Attach-a-picture chips (W1-M4 residual): FeverBug violet frame,
   lime remove affordance on hover/focus; wraps at narrow widths so
   names never clip the composer. No motion to reduce (state only). */
.composer-attachments{display:flex;flex-wrap:wrap;gap:var(--s2);margin:0 0 var(--s3);padding:0;list-style:none}
.composer-attachments[hidden]{display:none}
.attachment-chip{display:inline-flex;align-items:center;gap:var(--s2);max-width:100%;background:var(--panel2);border:1px solid var(--brand-violet);border-left:3px solid var(--brand-lime);border-radius:var(--radius);padding:.35rem .4rem .35rem .7rem;font-size:var(--fs-sm)}
.attachment-chip-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:14rem}
.attachment-chip-size{color:var(--dim);font-size:var(--fs-xs);white-space:nowrap}
.attachment-chip-remove{font:inherit;font-size:var(--fs-xs);font-weight:600;min-height:2rem;padding:.25rem .6rem;border-radius:var(--radius);border:1px solid var(--line);background:var(--panel);color:var(--text);cursor:pointer}
.attachment-chip-remove:hover{border-color:var(--brand-lime)}
.composer.drag-over{border-color:var(--brand-lime);outline:2px dashed var(--brand-violet);outline-offset:-6px}
#attach-input{position:absolute;width:1px;height:1px;opacity:0;overflow:hidden}
@media(max-width:640px){.attachment-chip{flex:1 1 100%}.attachment-chip-name{max-width:none;flex:1}}
.skill-remove-out{margin-top:var(--s4)}
.skill-remove-out:empty{margin-top:0}
#skills-registry .skill-remove-btn{white-space:nowrap}
.recent-list{margin:0;padding:0;list-style:none}
.recent-list li{display:flex;gap:var(--s3);align-items:baseline;padding:var(--s2) 0;border-bottom:1px solid var(--line-soft);flex-wrap:wrap}
.recent-list .recent-title{font-weight:600}
.recent-list .recent-when{color:var(--dim);font-size:var(--fs-sm);margin-left:auto}
.plain-pill{font-size:var(--fs-xs);font-weight:700;border:1px solid var(--line);border-radius:999px;padding:.1rem .6rem;white-space:nowrap}
.plain-pill-working{color:var(--run);border-color:var(--run)}
.plain-pill-finished{color:var(--ok);border-color:var(--ok)}
.plain-pill-attention{color:var(--err);border-color:var(--err)}
.plain-pill-stopped,.plain-pill-saved{color:var(--saved);border-color:var(--saved)}
.teaching-empty{background:var(--panel);border:1px dashed var(--line);border-radius:var(--radius);padding:var(--s4);color:var(--dim)}
.teaching-empty strong{color:var(--text)}
/* ---- workflow launcher (starter + advanced, shared) ---- */
.workflow-card .workflow-meta{margin-top:var(--s2);font-size:var(--fs-xs);color:var(--dim);text-transform:uppercase;letter-spacing:.06em}
.workflow-card .btn{margin-top:var(--s3)}
.workflow-failures{margin-top:var(--s4);border:1px solid var(--err);border-radius:var(--radius);padding:var(--s4);color:var(--dim)}
.workflow-failures strong{color:var(--err)}
.workflow-plan{margin-top:var(--s5);background:var(--panel);border:1px solid var(--brass);border-top:3px solid var(--brass);border-radius:var(--radius-lg);padding:var(--s4)}
.workflow-plan h4{font-family:var(--font-display);font-size:var(--fs-lg);text-transform:none;letter-spacing:0;color:var(--text);margin:0 0 var(--s2)}
.workflow-plan .plan-lede{color:var(--dim);margin:0 0 var(--s3)}
.workflow-inputs{display:grid;grid-template-columns:repeat(auto-fill,minmax(14rem,1fr));gap:var(--s3);margin:0 0 var(--s4)}
.workflow-inputs label{display:block;font-weight:600;font-size:var(--fs-sm);color:var(--text)}
.workflow-inputs .input-help{display:block;font-weight:400;color:var(--dim);font-size:var(--fs-xs);margin-top:.15rem}
.workflow-inputs input,.workflow-inputs select{width:100%;margin-top:var(--s1);background:var(--panel2);border:1px solid var(--line);color:var(--text);font:inherit;font-size:var(--fs-md);padding:.55rem .7rem;border-radius:var(--radius);min-height:2.75rem;box-sizing:border-box}
.mode-choice{display:flex;flex-wrap:wrap;gap:var(--s3);margin:0 0 var(--s4);border:1px solid var(--line);border-radius:var(--radius);padding:var(--s3)}
.mode-choice legend{font-weight:600;font-size:var(--fs-sm);color:var(--text);padding:0 .4rem}
.mode-choice label{display:flex;gap:.5rem;align-items:flex-start;flex:1 1 14rem;color:var(--dim);font-size:var(--fs-sm);cursor:pointer}
.mode-choice input{margin-top:.2rem;accent-color:var(--brass2)}
.mode-choice strong{color:var(--text);display:block}
.plan-steps{margin:0 0 var(--s4);padding-left:1.4rem;color:var(--dim)}
.plan-steps li{margin:var(--s2) 0}
.plan-steps .step-title{color:var(--text);font-weight:600}
.plan-steps .step-raw{font-family:var(--font-mono);font-size:var(--fs-xs);display:block}
.plan-steps ol{padding-left:1.2rem;margin:var(--s1) 0}
.plan-warnings{border-left:3px solid var(--brass2);background:var(--panel2);border-radius:var(--radius);padding:var(--s3) var(--s4);margin:0 0 var(--s4);color:var(--dim)}
.plan-warnings p{margin:var(--s1) 0}
.plan-warnings strong{color:var(--text)}
.plan-cost{color:var(--text);font-weight:600;margin:0 0 var(--s3)}
.workflow-run{margin-top:var(--s5);background:var(--panel);border:1px solid var(--line);border-left:3px solid var(--brass);border-radius:var(--radius);padding:var(--s4)}
.workflow-run h4{font-family:var(--font-display);font-size:var(--fs-lg);text-transform:none;letter-spacing:0;color:var(--text);margin:0 0 var(--s2)}
.workflow-run p{color:var(--dim);margin:var(--s1) 0}
.workflow-run .run-progress{font-family:var(--font-mono);font-size:var(--fs-xs);margin:var(--s3) 0;padding-left:1.2rem;color:var(--dim)}
.workflow-run .run-result-text{white-space:pre-wrap;word-break:break-word;color:var(--dim)}
.workflow-run .run-error{color:var(--err);white-space:pre-wrap;word-break:break-word}
.workflow-note{color:var(--dim);font-size:var(--fs-sm);margin:var(--s3) 0 0}
/* ---- band (advanced) ---- */
#band{display:flex;flex-wrap:wrap;gap:0;border-bottom:2px solid var(--brass);background:var(--panel)}
.stat{display:flex;flex-direction:column;padding:.55rem 1.1rem;border-right:1px solid var(--line);min-width:9rem}
.stat-label{font-size:.66rem;text-transform:uppercase;letter-spacing:.09em;color:var(--dim)}
.lbl-short{display:none}
.stat-value{font-family:var(--font-mono);font-size:1rem;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:22rem}
.stat-sub{font-size:.72rem;color:var(--dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:22rem}
.lane-bar{height:4px;background:var(--panel2);border:1px solid var(--line);margin-top:.35rem;min-width:7rem}
.lane-bar>i{display:block;height:100%;background:var(--brass)}
.lane-bar.hot>i{background:var(--err)}
.pareto-star{color:var(--brass2);vertical-align:-1px}
.stat-lane .stat-value{font-size:.9rem}
nav{display:flex;gap:1rem;padding:.5rem 1.4rem;border-bottom:1px solid var(--line);font-size:.82rem;flex-wrap:wrap}
nav a{color:var(--dim);text-decoration:none}nav a:hover{color:var(--brass2)}
main{display:grid;grid-template-columns:1fr 1fr;gap:1rem;padding:1rem 1.4rem;max-width:1440px;margin:0 auto}
@media(max-width:900px){
  main{grid-template-columns:1fr;padding:.8rem}
  header{padding:.8rem}
  header h1{font-size:1.1rem}
  #health{margin-left:0}
  .stat{flex:1 1 42%;min-width:0;padding:.5rem .7rem}
  .stat-value,.stat-sub{max-width:none}
  th,td{white-space:nowrap}
  td.mono{white-space:nowrap;word-break:normal}
  /* W2 narrow fix: wide tables scroll inside their section instead
     of crushing columns to per-character wraps. */
  table{min-width:40rem}
  #intelligence-section table{min-width:36rem}
  #intelligence-section th{white-space:nowrap}
  #intelligence-section td{white-space:normal;overflow-wrap:break-word}
  #intelligence-section td:first-child{white-space:nowrap}
  #intelligence-section td.mono{white-space:normal;overflow-wrap:anywhere}
  .how-steps{grid-template-columns:1fr}
  .promptup-cols{grid-template-columns:1fr}
}
@media(max-width:640px){
  /* P9 narrow first-class (390px): nothing essential clipped. */
  #starter-mode{padding:var(--s5) var(--s4)}
  #connection-notice{padding:var(--s3) var(--s4)}
  .starter-hero h2{font-size:1.55rem}
  .composer-actions .btn{flex:1 1 100%}
  .template-chips li{flex:1 1 42%}
  .template-chips button{width:100%;text-align:left}
  .mode-toggle{order:3}
  #palette-btn{order:4}
  .theme-toggle{order:5}
  header .sub{flex-basis:100%}
  .skill-cards{grid-template-columns:1fr}
  .workflow-inputs{grid-template-columns:1fr}
  .mode-choice label{flex:1 1 100%}
  .workflow-card .btn{width:100%}
  .skill-import .composer-actions .btn{flex:1 1 100%}
  .skill-import-fact-label{flex-basis:100%}
  #palette{left:var(--s3);right:var(--s3);width:auto;margin-left:0}
  .recent-list .recent-when{margin-left:0;flex-basis:100%}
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
.trend-cell .trend-last{font-family:var(--font-mono);font-size:.72rem;color:var(--dim)}
.trend-cell .trend-range{font-family:var(--font-mono);font-size:.72rem;color:var(--brass2);white-space:nowrap}
.gate{font-family:var(--font-mono);font-size:.72rem;padding:.05rem .35rem;border:1px solid var(--line);border-radius:3px;white-space:nowrap}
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
#intelligence-section h3{font-size:.85rem;color:var(--brass2);margin:1rem 0 .4rem;font-family:var(--font-display)}
.intel-why pre{white-space:pre-wrap;word-break:break-word}
td.dim,.dim{color:var(--dim)}
.compare-label{font-size:.78rem;color:var(--dim);text-transform:uppercase;letter-spacing:.06em}
.compare-controls button{background:var(--panel2);border:1px solid var(--brass);color:var(--brass2);padding:.35rem .8rem;font:inherit;font-size:.82rem;border-radius:2px;cursor:pointer}
.compare-controls button:hover{background:var(--brass2);color:var(--on-brass)}
.compare-totals{font-family:var(--font-mono);font-size:.85rem}
tr.row-changed td{background:rgba(239,154,134,.10)}
section{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);padding:.9rem 1rem;min-width:0;overflow-x:auto}
section.wide{grid-column:1/-1}
section h2{font-family:var(--font-display);font-size:1rem;font-weight:600;margin:0 0 .6rem;color:var(--text);border-bottom:1px solid var(--line);padding-bottom:.4rem}
section h2 .kicker{color:var(--brass2);font-size:.72rem;text-transform:uppercase;letter-spacing:.1em;font-family:var(--font);margin-right:.5rem}
h3{font-size:.9rem;margin:.4rem 0}h4{font-size:.78rem;text-transform:uppercase;letter-spacing:.07em;color:var(--dim);margin:.7rem 0 .3rem}
table{border-collapse:collapse;width:100%;font-size:.82rem}
th,td{border-bottom:1px solid var(--line);padding:.35rem .45rem;text-align:left;vertical-align:top}
th{color:var(--dim);font-weight:600;font-size:.7rem;text-transform:uppercase;letter-spacing:.06em}
td.num,th.num{text-align:right;font-family:var(--font-mono)}
/* ---- table scroll regions (narrow a11y/craft) ----
   Client enhancer wraps each Board table: heading/controls stay put,
   only the table scrolls, region is keyboard-focusable + labelled.
   Chevron tab = more columns to the right (real scroll state). */
.table-scroll{position:relative;max-width:100%}
.table-scroll-inner{overflow-x:auto;max-width:100%;scrollbar-width:thin;scrollbar-color:var(--brass) var(--panel2)}
.table-scroll-inner:focus-visible{outline:2px solid var(--brass2);outline-offset:-2px}
.table-scroll[data-more-right="true"]::after{content:"›";position:absolute;top:0;right:0;bottom:0;width:1.35rem;display:flex;align-items:center;justify-content:center;color:var(--brass2);background:var(--panel);border-left:1px solid var(--brass);pointer-events:none;font-size:1.05rem}
@media(max-width:900px){
  /* row identity stays visible while columns scroll under it */
  .table-scroll th:first-child,.table-scroll td:first-child{position:sticky;left:0;z-index:1;background:var(--panel);box-shadow:inset -1px 0 0 var(--brass);max-width:10rem;overflow:hidden;text-overflow:ellipsis}
  /* prose/path cells wrap with caps instead of one 3,389px column */
  #skills-section td:nth-child(2){white-space:normal;overflow-wrap:break-word;min-width:13rem;max-width:20rem}
  #skills-section td:nth-child(6){white-space:normal;overflow-wrap:anywhere;max-width:14rem}
}
/* ---- skills registry stacked rows (narrow, P9) ----
   The 10-column advanced registry becomes one card per skill at
   <=900px: same DOM, same fields, same buttons, keyboard order =
   visual order; column names ride on data-label so no field loses
   its name when the header row is visually hidden. Actions wrap
   under their own skill — no sideways scroll to reach them. */
@media(max-width:900px){
  #skills-registry .table-scroll-inner{overflow-x:visible}
  #skills-registry .table-scroll[data-more-right="true"]::after{display:none}
  #skills-registry table{display:block;min-width:0;width:100%}
  #skills-registry thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  #skills-registry tbody{display:block}
  #skills-registry tbody tr{display:block;background:var(--panel2);border:1px solid var(--line);border-top:2px solid var(--brass);border-radius:var(--radius);padding:var(--s3) var(--s4);margin-bottom:var(--s3)}
  #skills-registry tbody tr[hidden]{display:none}
  #skills-registry td{display:block;border-bottom:1px solid var(--line-soft);padding:.45rem 0;white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip;min-width:0;max-width:none;position:static;box-shadow:none}
  #skills-registry td::before{content:attr(data-label);display:block;color:var(--dim);font-size:var(--fs-xs);font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin-bottom:.15rem}
  #skills-registry td:first-child{font-size:var(--fs-md);font-weight:700;color:var(--text);white-space:normal;overflow-wrap:anywhere}
  #skills-registry td:first-child::before{display:none}
  #skills-registry td.skill-action-cell{display:inline-block;border-bottom:none;padding:var(--s2) var(--s2) 0 0;vertical-align:top}
  #skills-registry td.skill-action-cell::before{display:none}
  #skills-registry td.skill-action-cell .btn{min-height:2.75rem}
  #skills-registry td.skill-action-cell .skill-meta{display:inline-block;padding:.65rem 0;color:var(--dim)}
}
/* ---- harness profiles stacked rows (narrow, P9) ----
   The 11-column advanced profiles table becomes one card per
   profile at <=900px, same pattern as the skills registry: same
   DOM, same exact fields, keyboard order = visual order; column
   names ride on data-label so Gate/Trend keep their names when
   the header row is visually hidden. No sideways scroll to reach
   the gate verdict, and row identity (profile id) leads its card. */
@media(max-width:900px){
  #harness-section .table-scroll-inner{overflow-x:visible}
  #harness-section .table-scroll[data-more-right="true"]::after{display:none}
  #harness-section table{display:block;min-width:0;width:100%}
  #harness-section thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  #harness-section tbody{display:block}
  #harness-section tbody tr{display:block;background:var(--panel2);border:1px solid var(--line);border-top:2px solid var(--brass);border-radius:var(--radius);padding:var(--s3) var(--s4);margin-bottom:var(--s3)}
  #harness-section td{display:block;background:transparent;border-bottom:1px solid var(--line-soft);padding:.45rem 0;white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip;min-width:0;max-width:none;position:static;box-shadow:none;text-align:left}
  #harness-section td:last-child{border-bottom:none}
  #harness-section td::before{content:attr(data-label);display:block;color:var(--dim);font-size:var(--fs-xs);font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin-bottom:.15rem}
  #harness-section td:first-child{font-size:var(--fs-md);font-weight:700;color:var(--text);white-space:normal;overflow-wrap:anywhere}
  #harness-section td:first-child::before{display:none}
  #harness-section .gate{white-space:normal;overflow-wrap:anywhere}
  #harness-section .trend-cell{max-width:100%}
  #harness-section svg.spark{max-width:100%}
}
/* ---- sessions stacked rows (narrow, P9) ----
   The 6-column advanced sessions table becomes one card per
   session at <=900px, same pattern as the skills registry and
   harness profiles: same DOM, same exact fields/buttons,
   keyboard order = visual order; column names ride on
   data-label so no field loses its name when the header row is
   visually hidden. The Transcript action wraps under its own
   session — no sideways scroll to reach it, and filtered-out
   rows stay hidden. */
@media(max-width:900px){
  #sessions-section .table-scroll-inner{overflow-x:visible}
  #sessions-section .table-scroll[data-more-right="true"]::after{display:none}
  #sessions-section table{display:block;min-width:0;width:100%}
  #sessions-section thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  #sessions-section tbody{display:block}
  #sessions-section tbody tr{display:block;background:var(--panel2);border:1px solid var(--line);border-top:2px solid var(--brass);border-radius:var(--radius);padding:var(--s3) var(--s4);margin-bottom:var(--s3)}
  #sessions-section tbody tr[hidden]{display:none}
  #sessions-section td{display:block;background:transparent;border-bottom:1px solid var(--line-soft);padding:.45rem 0;white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip;min-width:0;max-width:none;position:static;box-shadow:none;text-align:left}
  #sessions-section td:last-child{border-bottom:none}
  #sessions-section td::before{content:attr(data-label);display:block;color:var(--dim);font-size:var(--fs-xs);font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin-bottom:.15rem}
  #sessions-section td:first-child{font-size:var(--fs-md);font-weight:700;color:var(--text);white-space:normal;overflow-wrap:anywhere}
  #sessions-section td:first-child::before{display:none}
  #sessions-section td.session-action-cell::before{display:none}
  #sessions-section td.session-action-cell .btn{min-height:2.75rem}
}
/* ---- past-tasks stacked rows (narrow, P9) ----
   The 8-column advanced past-tasks table becomes one card per
   task at <=900px, same pattern as the skills registry, harness
   profiles and sessions: same DOM, same exact fields, keyboard
   order = visual order; column names ride on data-label so
   Tests/Nodes keep their names when the header row is visually
   hidden. Scoped to #board so the workflow-compare table in the
   same section keeps its own layout. The reuse footnote and
   capped-count note stay under the cards; filtered-out rows
   (inline display from the filter) stay hidden. */
@media(max-width:900px){
  #board-section #board .table-scroll-inner{overflow-x:visible}
  #board-section #board .table-scroll[data-more-right="true"]::after{display:none}
  #board-section #board table{display:block;min-width:0;width:100%}
  #board-section #board thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  #board-section #board tbody{display:block}
  #board-section #board tbody tr{display:block;background:var(--panel2);border:1px solid var(--line);border-top:2px solid var(--brass);border-radius:var(--radius);padding:var(--s3) var(--s4);margin-bottom:var(--s3)}
  #board-section #board tbody tr[hidden]{display:none}
  #board-section #board td{display:block;background:transparent;border-bottom:1px solid var(--line-soft);padding:.45rem 0;white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip;min-width:0;max-width:none;position:static;box-shadow:none;text-align:left}
  #board-section #board td:last-child{border-bottom:none}
  #board-section #board td::before{content:attr(data-label);display:block;color:var(--dim);font-size:var(--fs-xs);font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin-bottom:.15rem}
  #board-section #board td:first-child{font-size:var(--fs-md);font-weight:700;color:var(--text);white-space:normal;overflow-wrap:anywhere}
  #board-section #board td:first-child::before{display:none}
  #board-section #board .pill{white-space:normal;overflow-wrap:anywhere}
}
/* ---- MoA stacked rows (narrow, P9) ----
   The 7-column MoA proposals/critics tables become one card per
   card at <=900px, same pattern as the skills registry, harness
   profiles, sessions and past-tasks: same DOM, same exact fields,
   keyboard order = visual order; column names ride on data-label
   so Lane/Note keep their names when the header row is visually
   hidden. Scoped to #moa-section so no other table moves. The
   mission line and synthesis note stay with their board; the
   agent leads its card, the model un-ellipsises and wraps. */
@media(max-width:900px){
  #moa-section .table-scroll-inner{overflow-x:visible}
  #moa-section .table-scroll[data-more-right="true"]::after{display:none}
  #moa-section table{display:block;min-width:0;width:100%}
  #moa-section thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  #moa-section tbody{display:block}
  #moa-section tbody tr{display:block;background:var(--panel2);border:1px solid var(--line);border-top:2px solid var(--brass);border-radius:var(--radius);padding:var(--s3) var(--s4);margin-bottom:var(--s3)}
  #moa-section tbody tr[hidden]{display:none}
  #moa-section td{display:block;background:transparent;border-bottom:1px solid var(--line-soft);padding:.45rem 0;white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip;min-width:0;max-width:none;position:static;box-shadow:none;text-align:left}
  #moa-section td:last-child{border-bottom:none}
  #moa-section td::before{content:attr(data-label);display:block;color:var(--dim);font-size:var(--fs-xs);font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin-bottom:.15rem}
  #moa-section td:first-child{font-size:var(--fs-md);font-weight:700;color:var(--text);white-space:normal;overflow-wrap:anywhere}
  #moa-section td:first-child::before{display:none}
  #moa-section .pill{white-space:normal;overflow-wrap:anywhere}
}
/* ---- Swarm stacked rows (narrow, P9) ----
   The 6-column swarm table becomes one card per swarm at
   <=900px, same pattern as the skills registry, harness
   profiles, sessions, past-tasks and MoA: same DOM, same exact
   fields, keyboard order = visual order; column names ride on
   data-label so Failed/Worktrees keep their names when the
   header row is visually hidden. Scoped to #swarm-section so
   no other table moves. The swarm id leads its card; a huge
   worktree list wraps un-clipped. */
@media(max-width:900px){
  #swarm-section .table-scroll-inner{overflow-x:visible}
  #swarm-section .table-scroll[data-more-right="true"]::after{display:none}
  #swarm-section table{display:block;min-width:0;width:100%}
  #swarm-section thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  #swarm-section tbody{display:block}
  #swarm-section tbody tr{display:block;background:var(--panel2);border:1px solid var(--line);border-top:2px solid var(--brass);border-radius:var(--radius);padding:var(--s3) var(--s4);margin-bottom:var(--s3)}
  #swarm-section tbody tr[hidden]{display:none}
  #swarm-section td{display:block;background:transparent;border-bottom:1px solid var(--line-soft);padding:.45rem 0;white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip;min-width:0;max-width:none;position:static;box-shadow:none;text-align:left}
  #swarm-section td:last-child{border-bottom:none}
  #swarm-section td::before{content:attr(data-label);display:block;color:var(--dim);font-size:var(--fs-xs);font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin-bottom:.15rem}
  #swarm-section td:first-child{font-size:var(--fs-md);font-weight:700;color:var(--text);white-space:normal;overflow-wrap:anywhere}
  #swarm-section td:first-child::before{display:none}
  #swarm-section .pill{white-space:normal;overflow-wrap:anywhere}
}
/* ---- Providers stacked rows (narrow, P9) ----
   The 5-column providers table becomes one card per model at
   <=900px, same pattern as the skills registry, harness
   profiles, sessions, past-tasks, MoA and swarm: same DOM, same
   exact fields (incl. unpriced / dash honesty), keyboard order
   = visual order; column names ride on data-label so Cost/Avg
   latency keep their names when the header row is visually
   hidden. Scoped to #providers-section so no other table
   moves. The model leads its card; a huge model name wraps
   un-clipped. */
@media(max-width:900px){
  #providers-section .table-scroll-inner{overflow-x:visible}
  #providers-section .table-scroll[data-more-right="true"]::after{display:none}
  #providers-section table{display:block;min-width:0;width:100%}
  #providers-section thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  #providers-section tbody{display:block}
  #providers-section tbody tr{display:block;background:var(--panel2);border:1px solid var(--line);border-top:2px solid var(--brass);border-radius:var(--radius);padding:var(--s3) var(--s4);margin-bottom:var(--s3)}
  #providers-section tbody tr[hidden]{display:none}
  #providers-section td{display:block;background:transparent;border-bottom:1px solid var(--line-soft);padding:.45rem 0;white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip;min-width:0;max-width:none;position:static;box-shadow:none;text-align:left}
  #providers-section td:last-child{border-bottom:none}
  #providers-section td::before{content:attr(data-label);display:block;color:var(--dim);font-size:var(--fs-xs);font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin-bottom:.15rem}
  #providers-section td:first-child{font-size:var(--fs-md);font-weight:700;color:var(--text);white-space:normal;overflow-wrap:anywhere}
  #providers-section td:first-child::before{display:none}
  #providers-section .pill{white-space:normal;overflow-wrap:anywhere}
}
/* ---- Sign-in guard stacked rows (narrow, P9) ----
   The 4-column auth-audit refusals table becomes one card per
   refusal at <=900px, same pattern as the skills registry,
   harness profiles, sessions, past-tasks, MoA, swarm and
   providers: same DOM, same exact fields (incl. the colspan
   empty row, which leads its card unlabelled), keyboard order
   = visual order; column names ride on data-label so Request
   and Client keep their names when the header row is visually
   hidden. Scoped to #auth-audit-section so no other table
   moves. The timestamp leads its card; a huge path/client
   wraps un-clipped. */
@media(max-width:900px){
  #auth-audit-section .table-scroll-inner{overflow-x:visible}
  #auth-audit-section .table-scroll[data-more-right="true"]::after{display:none}
  #auth-audit-section table{display:block;min-width:0;width:100%}
  #auth-audit-section thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  #auth-audit-section tbody{display:block}
  #auth-audit-section tbody tr{display:block;background:var(--panel2);border:1px solid var(--line);border-top:2px solid var(--brass);border-radius:var(--radius);padding:var(--s3) var(--s4);margin-bottom:var(--s3)}
  #auth-audit-section tbody tr[hidden]{display:none}
  #auth-audit-section td{display:block;background:transparent;border-bottom:1px solid var(--line-soft);padding:.45rem 0;white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip;min-width:0;max-width:none;position:static;box-shadow:none;text-align:left}
  #auth-audit-section td:last-child{border-bottom:none}
  #auth-audit-section td::before{content:attr(data-label);display:block;color:var(--dim);font-size:var(--fs-xs);font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin-bottom:.15rem}
  #auth-audit-section td:first-child{font-size:var(--fs-md);font-weight:700;color:var(--text);white-space:normal;overflow-wrap:anywhere}
  #auth-audit-section td:first-child::before{display:none}
  #auth-audit-section .pill{white-space:normal;overflow-wrap:anywhere}
}
/* ---- Shadow-history stacked rows (P9 640) (narrow, P9) ----
   The 5-column shadow-history table becomes one card per
   rule at <=900px, same pattern as the skills registry,
   harness profiles, sessions, past-tasks, MoA, swarm and
   providers: same DOM, same exact fields (incl. the colspan
   empty row, which leads its card unlabelled), keyboard order
   = visual order; column names ride on data-label so Request
   and Client keep their names when the header row is visually
   hidden. Scoped to #hook-history-section so no other table
   moves. The rule name leads its card; a huge rule name
   wraps un-clipped. */
@media(max-width:900px){
  #hook-history-section .table-scroll-inner{overflow-x:visible}
  #hook-history-section .table-scroll[data-more-right="true"]::after{display:none}
  #hook-history-section table{display:block;min-width:0;width:100%}
  #hook-history-section thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  #hook-history-section tbody{display:block}
  #hook-history-section tbody tr{display:block;background:var(--panel2);border:1px solid var(--line);border-top:2px solid var(--brass);border-radius:var(--radius);padding:var(--s3) var(--s4);margin-bottom:var(--s3)}
  #hook-history-section tbody tr[hidden]{display:none}
  #hook-history-section td{display:block;background:transparent;border-bottom:1px solid var(--line-soft);padding:.45rem 0;white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip;min-width:0;max-width:none;position:static;box-shadow:none;text-align:left}
  #hook-history-section td:last-child{border-bottom:none}
  #hook-history-section td::before{content:attr(data-label);display:block;color:var(--dim);font-size:var(--fs-xs);font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin-bottom:.15rem}
  #hook-history-section td:first-child{font-size:var(--fs-md);font-weight:700;color:var(--text);white-space:normal;overflow-wrap:anywhere}
  #hook-history-section td:first-child::before{display:none}
  #hook-history-section .pill{white-space:normal;overflow-wrap:anywhere}
}
/* ---- Loop health stacked rows (narrow, P6.5): same stacked-card
   pattern as hook history; data-labels carry column names. */
@media(max-width:900px){
  #loop-health-section .table-scroll-inner{overflow-x:visible}
  #loop-health-section .table-scroll[data-more-right="true"]::after{display:none}
  #loop-health-section table{display:block;min-width:0;width:100%}
  #loop-health-section thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  #loop-health-section tbody{display:block}
  #loop-health-section tbody tr{display:block;background:var(--panel2);border:1px solid var(--line);border-top:2px solid var(--brass);border-radius:var(--radius);padding:var(--s3) var(--s4);margin-bottom:var(--s3)}
  #loop-health-section tbody tr[hidden]{display:none}
  #loop-health-section td{display:block;background:transparent;border-bottom:1px solid var(--line-soft);padding:.45rem 0;white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip;min-width:0;max-width:none;position:static;box-shadow:none;text-align:left}
  #loop-health-section td:last-child{border-bottom:none}
  #loop-health-section td::before{content:attr(data-label);display:block;color:var(--dim);font-size:var(--fs-xs);font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin-bottom:.15rem}
  #loop-health-section td:first-child{font-size:var(--fs-md);font-weight:700;color:var(--text);white-space:normal;overflow-wrap:anywhere}
  #loop-health-section td:first-child::before{display:none}
  #loop-health-section .pill{white-space:normal;overflow-wrap:anywhere}
}
/* ---- Intelligence stacked rows (narrow, P9) ----
   The eight intelligence tables (ladder, escalations, tribunal,
   budget lanes, memories, success rates, provider health, hybrid
   bench) become one card per row at <=900px, same pattern as
   627-634: same DOM, same exact fields incl. colspan empty rows
   (unlabelled, leading their card) and dash/unrecorded honesty,
   keyboard order = visual order; column names ride on data-label.
   Server-rendered only — no client re-render of this section, so
   labels cannot be lost on SSE. Scoped to #intelligence-section;
   huge model/lane names wrap un-clipped. */
@media(max-width:900px){
  #intelligence-section .table-scroll-inner{overflow-x:visible}
  #intelligence-section .table-scroll[data-more-right="true"]::after{display:none}
  #intelligence-section table{display:block;min-width:0;width:100%}
  #intelligence-section thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  #intelligence-section tbody{display:block}
  #intelligence-section tbody tr{display:block;background:var(--panel2);border:1px solid var(--line);border-top:2px solid var(--brass);border-radius:var(--radius);padding:var(--s3) var(--s4);margin-bottom:var(--s3)}
  #intelligence-section tbody tr[hidden]{display:none}
  #intelligence-section td{display:block;background:transparent;border-bottom:1px solid var(--line-soft);padding:.45rem 0;white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip;min-width:0;max-width:none;position:static;box-shadow:none;text-align:left}
  #intelligence-section td:last-child{border-bottom:none}
  #intelligence-section td::before{content:attr(data-label);display:block;color:var(--dim);font-size:var(--fs-xs);font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin-bottom:.15rem}
  #intelligence-section td:first-child{font-size:var(--fs-md);font-weight:700;color:var(--text);white-space:normal;overflow-wrap:anywhere}
  #intelligence-section td:first-child::before{display:none}
  #intelligence-section .pill{white-space:normal;overflow-wrap:anywhere}
}
/* Remaining sections narrow audit (ROADMAP 636): the workflow
   compare table was the last unstacked wide table (in board-section,
   outside #board, so 630 never reached it); tree/checkpoints/
   workflows are lists/cards, but deep tree indent, unbroken
   task/model/file labels and the 2-col node detail could still
   sideways-scroll at 390px. Same stacked pattern as 627-635. */
@media(max-width:900px){
  #compare-out .table-scroll-inner{overflow-x:visible}
  #compare-out .table-scroll[data-more-right="true"]::after{display:none}
  #compare-out table{display:block;min-width:0;width:100%}
  #compare-out thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  #compare-out tbody{display:block}
  #compare-out tbody tr{display:block;background:var(--panel2);border:1px solid var(--line);border-top:2px solid var(--brass);border-radius:var(--radius);padding:var(--s3) var(--s4);margin-bottom:var(--s3)}
  #compare-out tbody tr[hidden]{display:none}
  #compare-out td{display:block;background:transparent;border-bottom:1px solid var(--line-soft);padding:.45rem 0;white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip;min-width:0;max-width:none;position:static;box-shadow:none;text-align:left}
  #compare-out td:last-child{border-bottom:none}
  #compare-out td::before{content:attr(data-label);display:block;color:var(--dim);font-size:var(--fs-xs);font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin-bottom:.15rem}
  #compare-out td:first-child{font-size:var(--fs-md);font-weight:700;color:var(--text);white-space:normal;overflow-wrap:anywhere}
  #compare-out td:first-child::before{display:none}
  #compare-out .pill{white-space:normal;overflow-wrap:anywhere}
  #compare-out h3,#compare-out .compare-totals,#compare-out .note{overflow-wrap:anywhere}
  #tree-section ul.tree{padding-left:.55rem}
  /* ROADMAP 496: indent stops accumulating past 4 levels narrow —
     a 128-deep chain otherwise indents labels off a 420px screen
     (rig: 271/384 clipped). Guide border stays; labels keep width. */
  #tree-section ul.tree ul.tree ul.tree ul.tree ul.tree{padding-left:0}
  #tree-section li,#node-panel li{overflow-wrap:anywhere}
  #tree-section .node-btn{max-width:100%;overflow-wrap:anywhere}
  #tree-section .model,#tree-section .status{overflow-wrap:anywhere}
  dl.detail{grid-template-columns:1fr;margin-left:0}
  #diff-section .board-card h3,#diff-section .note{overflow-wrap:anywhere}
  #diff-section ul.files li{min-width:0}
  #diff-section .diff-btn{max-width:100%;text-align:left;overflow-wrap:anywhere;word-break:break-all}
  #diff-section pre.diff{max-width:100%}
  #workflows-section .workflow-card h3,#workflows-section .workflow-meta,.plan-steps li,.plan-steps .step-raw{overflow-wrap:anywhere}
  .compare-controls select{max-width:100%;min-width:0}
}
.mono{font-family:var(--font-mono);font-size:.76rem;word-break:break-all}
.tier,.dim{color:var(--dim)}.empty{color:var(--dim)}.note{color:var(--dim);font-size:.76rem}
.pill{font-size:.7rem;text-transform:uppercase;letter-spacing:.05em;border:1px solid var(--line);padding:.05rem .4rem;border-radius:2px;color:var(--dim)}
.pill-running{color:var(--run);border-color:var(--run)}.pill-done,.pill-completed,.pill-ready,.pill-applied{color:var(--ok);border-color:var(--ok)}
.pill-error,.pill-failed,.pill-cancelled,.pill-conflict{color:var(--err);border-color:var(--err)}
ul.tree{list-style:none;margin:.15rem 0;padding-left:1rem;border-left:1px solid var(--line)}
ul.tree>li{margin:.25rem 0;font-size:.85rem}
/* ROADMAP 496: same indent cap on desktop (past 8 levels) + unbroken
   task/model labels wrap at every width, not just narrow. */
#tree-section ul.tree ul.tree ul.tree ul.tree ul.tree ul.tree ul.tree ul.tree ul.tree{padding-left:0}
#tree-section li{overflow-wrap:anywhere}
#tree-section .node-btn{max-width:100%;overflow-wrap:anywhere}
#tree-section .model,#tree-section .status{overflow-wrap:anywhere}
.role{font-weight:700;color:var(--brass2)}.model{color:var(--dim);font-family:var(--font-mono);font-size:.76rem}
.status{color:var(--dim);font-size:.72rem;text-transform:uppercase;letter-spacing:.05em}
.dot{display:inline-block;width:.5rem;height:.5rem;border-radius:50%;margin-right:.4rem;background:var(--saved);vertical-align:middle}
.dot-running{background:var(--run)}.dot-done{background:var(--ok)}.dot-error,.dot-cancelled{background:var(--err)}.dot-saved{background:var(--saved)}
.node-btn{background:none;border:none;color:inherit;font:inherit;cursor:pointer;padding:0;text-align:left}
.node-btn:hover .task{color:var(--brass2)}
li.node-hook{border-left:2px solid var(--brass);padding-left:.45rem;margin-left:-.45rem}
li.node-hook .role{color:var(--brass2)}
li.node-compaction{border-left:2px solid var(--saved);padding-left:.45rem;margin-left:-.45rem}
li.node-compaction .role{color:var(--saved)}
.hook-decision{font-size:.68rem;text-transform:uppercase;letter-spacing:.05em;border:1px solid var(--line);padding:.02rem .35rem;border-radius:2px;color:var(--dim)}
.hook-decision-block,.hook-decision-failed-closed{color:var(--err);border-color:var(--err)}
.hook-decision-allow,.hook-decision-annotate,.hook-decision-modify{color:var(--ok);border-color:var(--ok)}
.hook-decision-shadow-block,.hook-decision-shadow-modify{color:var(--brass);border-color:var(--brass)}
.hook-summary{border-left:3px solid var(--brass);padding:.35rem .6rem;margin:.4rem 0;color:var(--dim);font-size:.84rem;overflow-wrap:anywhere}
#starter-hooks .practice-card{border-left:3px solid var(--brass);margin:var(--s4) 0}
details.branch>summary,details.node-detail-wrap>summary{cursor:pointer;color:var(--dim);font-size:.76rem}
dl.detail{display:grid;grid-template-columns:1fr 1fr;gap:.2rem .8rem;margin:.4rem 0 .4rem 1rem;font-size:.8rem}
dl.detail dt{color:var(--dim);font-size:.7rem;text-transform:uppercase;letter-spacing:.05em}
dl.detail dd{margin:0;font-family:var(--font-mono);font-size:.78rem;word-break:break-word}
#node-panel{border-left:3px solid var(--brass)}
.controls{display:flex;gap:.6rem;margin-bottom:.6rem;flex-wrap:wrap}
.controls input,.controls select{background:var(--panel2);border:1px solid var(--line);color:var(--text);padding:.35rem .5rem;font:inherit;font-size:.82rem;border-radius:2px}
.board-card{border:1px solid var(--line);border-radius:var(--radius);padding:.6rem .8rem;margin-bottom:.6rem;background:var(--panel2)}
.mission{color:var(--dim);font-size:.84rem}
ul.files{list-style:none;padding:0;margin:.3rem 0}
.diff-btn{background:none;border:none;color:var(--brass2);cursor:pointer;font:inherit;padding:.1rem 0}
.diff-btn:hover{text-decoration:underline}
pre.diff{background:var(--diff);border:1px solid var(--line);padding:.7rem;overflow:auto;font-size:.76rem;max-height:22rem;color:var(--text)}
.diff-add{color:var(--ok)}.diff-remove{color:var(--err)}
footer{padding:.8rem 1.4rem;color:var(--dim);font-size:.78rem;border-top:1px solid var(--line)}
/* footer wording variants are server-rendered, CSS picks by mode
   (same pattern as the connection notice): starter plain words,
   advanced keeps the full API reference. */
footer .footer-starter,footer .footer-advanced{display:none}
body[data-mode="starter"] footer .footer-starter{display:inline}
body[data-mode="advanced"] footer .footer-advanced{display:inline}
code{font-family:var(--font-mono);color:var(--brass2)}
/* ---- quick actions ---- */
#palette-backdrop{position:fixed;inset:0;background:rgba(5,6,8,.72);z-index:50}
#palette-backdrop[hidden]{display:none}
#palette{position:fixed;top:12vh;left:50%;margin-left:-17rem;width:34rem;max-width:calc(100vw - 2rem);background:var(--panel);border:1px solid var(--brass);border-radius:var(--radius-lg);z-index:51;box-shadow:0 1.2rem 3rem rgba(0,0,0,.55)}
#palette[hidden]{display:none}
#palette-input{width:100%;background:var(--panel2);border:none;border-bottom:1px solid var(--line);color:var(--text);font:inherit;font-size:1rem;padding:var(--s4);border-radius:var(--radius-lg) var(--radius-lg) 0 0}
#palette-list{list-style:none;margin:0;padding:var(--s2);max-height:50vh;overflow:auto}
#palette-list li{padding:.55rem .7rem;border-radius:var(--radius);cursor:pointer;color:var(--dim);display:flex;justify-content:space-between;gap:var(--s3)}
#palette-list li .palette-hint{font-size:var(--fs-xs);color:var(--dim)}
#palette-list li[aria-selected="true"]{background:var(--panel3);color:var(--text)}
.palette-foot{padding:var(--s2) var(--s4);border-top:1px solid var(--line-soft);color:var(--dim);font-size:var(--fs-xs)}
/* Narrow: this must follow the base #palette rule above — the
   earlier 640px block loses the cascade to it (390px overflow). */
@media(max-width:640px){#palette{left:var(--s3);right:var(--s3);width:auto;margin-left:0}}
/* ---- transcript viewer (P9 queue; shared starter + advanced) ---- */
.btn-small{padding:.35rem .9rem;min-height:2.5rem;font-size:var(--fs-sm)}
.conversation-list{margin:0;padding:0;list-style:none}
.conversation-list li[hidden]{display:none}
.conversation-list li{display:flex;gap:var(--s3);align-items:center;padding:var(--s2) 0;border-bottom:1px solid var(--line-soft);flex-wrap:wrap}
.conversation-list .conversation-title{font-weight:600;flex:1 1 16rem;min-width:0;overflow-wrap:break-word}
.conversation-list .conversation-meta{color:var(--dim);font-size:var(--fs-sm);white-space:nowrap}
#transcript-panel{max-width:56rem;margin:var(--s5) auto 0;padding:0 var(--s5)}
#transcript-panel[hidden]{display:none}
.transcript-card{background:var(--panel);border:1px solid var(--brass);border-radius:var(--radius-lg);padding:var(--s4)}
.transcript-head{display:flex;gap:var(--s3);align-items:flex-start;flex-wrap:wrap}
.transcript-head h3{margin:0;font-family:var(--font-display);font-size:var(--fs-lg);flex:1 1 16rem;min-width:0;overflow-wrap:break-word}
.transcript-meta{color:var(--dim);font-size:var(--fs-sm);margin:var(--s2) 0 0}
.transcript-meta .transcript-warn{color:var(--brass2)}
.transcript-controls{display:flex;gap:var(--s3);flex-wrap:wrap;margin:var(--s4) 0}
.transcript-controls input[type="search"]{flex:1 1 14rem;background:var(--panel2);border:1px solid var(--line);color:var(--text);font:inherit;font-size:var(--fs-md);padding:.55rem .8rem;border-radius:var(--radius);min-height:2.75rem}
.transcript-controls select{background:var(--panel2);border:1px solid var(--line);color:var(--text);font:inherit;font-size:var(--fs-md);padding:.55rem .8rem;border-radius:var(--radius);min-height:2.75rem}
.transcript-showing{color:var(--dim);font-size:var(--fs-sm);margin:0 0 var(--s3)}
.transcript-messages{display:flex;flex-direction:column;gap:var(--s3);max-height:70vh;overflow:auto;padding-right:var(--s1)}
.transcript-msg{background:var(--panel2);border:1px solid var(--line-soft);border-left:3px solid var(--line);border-radius:var(--radius);padding:var(--s3)}
.transcript-msg-user{border-left-color:var(--brass2)}
.transcript-msg-system{border-style:dashed}
.transcript-msg-head{display:flex;gap:var(--s3);align-items:baseline;flex-wrap:wrap;margin-bottom:var(--s2)}
.transcript-role{font-size:var(--fs-xs);font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--brass2)}
.transcript-msg-assistant .transcript-role{color:var(--saved)}
.transcript-msg-system .transcript-role{color:var(--dim)}
.transcript-when{color:var(--dim);font-size:var(--fs-xs);font-family:var(--font-mono)}
.transcript-body{margin:0;white-space:pre-wrap;word-break:break-word;font-size:var(--fs-md)}
.transcript-note{color:var(--dim);font-size:var(--fs-sm);margin:var(--s2) 0 0}
.transcript-msg .btn-small{margin-top:var(--s2)}
.transcript-msg-actions{display:flex;gap:var(--s2);flex-wrap:wrap}
.copy-btn[aria-live]{min-width:7.5rem}
.result-card .copy-btn{margin-top:var(--s3)}
@media(max-width:640px){
  #transcript-panel{padding:0 var(--s4)}
  .conversation-list .btn-small{flex:1 1 100%}
  .transcript-controls input[type="search"],.transcript-controls select{flex:1 1 100%}
}
@media (prefers-reduced-motion: reduce){
  html{scroll-behavior:auto}
  *,*::before,*::after{transition:none!important;animation:none!important}
}
/* ---- forced colors (Windows High Contrast) ----
   The OS palette replaces every author colour, so any state the
   Board conveys by background/colour alone (pressed mode, palette
   selection, primary action, status dots, lane fill, diff tint)
   would vanish. Restate those states in system colours + non-colour
   cues (outline, underline, border weight). No
   forced-color-adjust:none — the user's palette wins, always. */
@media (forced-colors: active){
  :focus-visible{outline:3px solid Highlight;outline-offset:2px}
  .skip-link:focus{outline:3px solid Highlight;outline-offset:-3px;text-decoration:underline}
  .mode-toggle,.theme-toggle{border-color:ButtonText}
  .theme-toggle button[aria-pressed="true"]{outline:3px solid Highlight;outline-offset:-3px;font-weight:700;text-decoration:underline}
  .ui-setting-toggle[aria-pressed="true"]{outline:3px solid Highlight;outline-offset:-3px;font-weight:700;text-decoration:underline}
  :root[data-theme="crt"] header::after{display:none}
  :root[data-theme="crt"] .brand-mark{filter:none}
  /* pressed/selected: Highlight outline + weight + underline, not a
     Highlight fill — Chromium's forced-colors backplate paints
     HighlightText glyphs as solid bars (measured 2026-12-15), and
     the outline cue survives every HC palette regardless. */
  .mode-toggle button[aria-pressed="true"]{outline:3px solid Highlight;outline-offset:-3px;font-weight:700;text-decoration:underline}
  #palette-backdrop{background:transparent}
  #palette-list li[aria-selected="true"]{outline:2px solid Highlight;outline-offset:-2px;font-weight:700;text-decoration:underline}
  .btn-primary{border:2px solid ButtonText;outline:1px solid ButtonText;outline-offset:2px}
  .btn[disabled]{color:GrayText;border-color:GrayText}
  .dot{border:1px solid CanvasText;background:Canvas}
  .dot-running{background:Highlight}
  .dot-done{background:CanvasText}
  .dot-error,.dot-cancelled{border-width:2px;border-radius:0}
  .lane-bar{border-color:CanvasText}
  .lane-bar>i{background:Highlight}
  .lane-bar.hot>i{background:CanvasText}
  .diff-add{text-decoration:underline}
  .diff-remove{text-decoration:underline dotted}
  tr.row-changed{outline:1px solid Highlight;outline-offset:-1px}
  .pill,.plain-pill,.gate,.hook-decision{border-color:CanvasText;color:CanvasText}
  .table-scroll[data-more-right="true"]::after{color:CanvasText;background:Canvas;border-left-color:CanvasText}
  .table-scroll-inner:focus-visible{outline:3px solid Highlight;outline-offset:-3px}
  .spark-live{stroke:Highlight}
  .spark-rec{stroke:GrayText}
  .spark-live-dot{fill:Highlight}
  .spark-rec-dot{fill:GrayText}
  .pareto-star{color:CanvasText}
  .transcript-msg-user{border-left:3px solid Highlight}
  #palette-btn kbd{border-color:CanvasText;color:CanvasText}
  .node-btn:hover .task{text-decoration:underline}
}
`;

export const CLIENT_JS = `
const stateEl = document.getElementById('ra-state');
let state = JSON.parse(stateEl.textContent);
// Lane-bar fills: server sends data-pct (no style attributes under
// the hash CSP); paint widths via CSSOM before first render.
for (const fill of document.querySelectorAll('.lane-bar>i[data-pct]')) {
  const pct = parseFloat(fill.dataset.pct);
  fill.style.width = (Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0) + '%';
}
// ---- connection-loss notice ----
// The Board is only honest while its event link is up: if the daemon
// dies/restarts, say so instead of silently showing stale state.
// connection-notice:start (pure state machine; extracted + hostile-
// tested in tests/board-connection.test.ts — keep it dependency-free)
// States: connected | grace (error seen, blip window, notice hidden)
// | retrying (notice shown, EventSource auto-reconnecting) | closed
// (notice shown, readyState CLOSED — no retry is coming) | stopped
// (notice shown, daemon sent its shutdown event — terminal: the
// truth is "FeverBug stopped", not "connection lost", and no reconnect
// is coming; only a reload after restarting FeverBug revives the page).
// Events: error | open | message | grace-elapsed | shutdown.
function connectionNoticeStep(current, event, readyState) {
  if (current === 'stopped') return 'stopped';
  if (event === 'shutdown') return 'stopped';
  if (event === 'open' || event === 'message') return 'connected';
  if (event === 'error') {
    if (readyState === 2) return 'closed';
    if (current === 'connected') return 'grace';
    return current;
  }
  if (event === 'grace-elapsed' && current === 'grace') return 'retrying';
  return current;
}
// connection-notice:end
// Grace before showing the notice on a transient drop, so a
// sub-second blip never flashes it. PROVISIONAL 1500ms (2026-12-14):
// long enough to cover a daemon restart hiccup, short enough that a
// starter user is not left typing into a dead page. CLOSED skips it.
const CONNECTION_GRACE_MS = 1500;
let connectionState = 'connected';
let connectionGraceTimer = null;
let lastHealth = state.health;
let lastHealthSuffix = '';
function refreshConnectionChrome() {
  const notice = document.getElementById('connection-notice');
  const shown = connectionState === 'retrying' || connectionState === 'closed' || connectionState === 'stopped';
  if (notice) {
    notice.hidden = !shown;
    notice.dataset.connection = shown ? connectionState : 'retrying';
    const title = notice.querySelector('strong');
    if (title) title.textContent = connectionState === 'stopped' ? '${BRAND.proseName} stopped.' : 'Connection lost.';
  }
  const health = document.getElementById('health');
  if (!health) return;
  const starter = document.body.dataset.mode !== 'advanced';
  if (shown) {
    health.textContent = starter
      ? (connectionState === 'stopped' ? '${BRAND.proseName} stopped on this computer' : 'Not connected right now')
      : connectionState === 'stopped'
        ? 'daemon stopped · SSE closed by shutdown notice'
        : 'daemon unreachable · SSE ' + (connectionState === 'closed' ? 'closed' : 'retrying');
  } else if (starter) {
    health.textContent = 'Connected to ${BRAND.proseName} on this computer';
  } else {
    health.textContent = 'daemon pid ' + lastHealth.pid + ' · up ' + Math.round(lastHealth.uptimeMs / 1000) + 's' + (lastHealthSuffix ? ' · ' + lastHealthSuffix : '');
  }
}
function connectionEvent(event, readyState) {
  const prev = connectionState;
  connectionState = connectionNoticeStep(prev, event, readyState);
  if (connectionState === 'grace' && prev !== 'grace') {
    connectionGraceTimer = setTimeout(() => { connectionGraceTimer = null; connectionEvent('grace-elapsed'); }, CONNECTION_GRACE_MS);
  }
  if (connectionState === 'connected' && connectionGraceTimer !== null) {
    clearTimeout(connectionGraceTimer);
    connectionGraceTimer = null;
  }
  if (connectionState !== prev) refreshConnectionChrome();
}
const openBranches = new Set();
function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
// ---- bounded Board requests (starter/advanced reliability, 2026-12-15) ----
// Every Board request is time-bounded: a wedged daemon that accepts
// the connection but never answers used to leave starter buttons
// disabled forever — the plain-words catch/finally paths below were
// unreachable — and the 2 s status polls overlapped without limit.
// The default bound sits ABOVE the daemon's 45 s slow-handler
// deadline (HANDLER_TIMEOUT_MS in daemon.ts) so the server's honest
// plain-words 504 is never pre-empted by the page giving up first;
// if that deadline is ever retuned upward, this must move with it.
// Status polls answer instantly when healthy, so they get a short
// bound and an in-flight guard; a timed-out poll keeps the last
// honest state and the next tick retries. Values PROVISIONAL.
// api-fetch:start (hostile-tested by extraction in
// tests/board-api-timeout.test.ts — keep it dependency-free)
var API_TIMEOUT_MS = 60000;
var API_POLL_TIMEOUT_MS = 10000;
var API_TIMEOUT_CEILING_MS = 240000;
function resolveApiTimeoutMs(value, fallback) {
  var fb = (typeof fallback === 'number' && Number.isFinite(fallback) && fallback > 0)
    ? Math.min(Math.floor(fallback), API_TIMEOUT_CEILING_MS) : API_TIMEOUT_MS;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fb;
  return Math.min(Math.floor(value), API_TIMEOUT_CEILING_MS);
}
function apiFetch(url, init, timeoutMs) {
  var ms = resolveApiTimeoutMs(timeoutMs, API_TIMEOUT_MS);
  var opts = {};
  if (init) for (var k in init) opts[k] = init[k];
  // The signal covers headers AND body read: a response whose body
  // stalls mid-JSON still rejects at the bound instead of hanging
  // the handler that awaits r.json().
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    opts.signal = AbortSignal.timeout(ms);
  } else {
    var ctrl = new AbortController();
    opts.signal = ctrl.signal;
    setTimeout(function () { try { ctrl.abort(); } catch {} }, ms);
  }
  return fetch(url, opts);
}
// api-fetch:end
// ---- keyboard focus integrity (a11y, 2026-12-14) ----
// The palette is aria-modal, so Tab must stay inside it; SSE state
// re-renders rebuild lists, so focus on a rebuilt control must land
// back on its replacement instead of dropping to <body>; identical
// starter live-region renders are skipped so screen readers are not
// re-announced the same words on every state event.
// focus-integrity:start (pure; hostile-tested by extraction in
// tests/board-focus-integrity.test.ts — keep it dependency-free)
// trapTargetIndex: where Tab/Shift+Tab lands inside a modal trap.
// focusedIndex outside [0,total) means focus escaped — pull it back.
function trapTargetIndex(focusedIndex, total, backwards) {
  const n = typeof total === 'number' ? Math.floor(total) : 0;
  if (!Number.isFinite(n) || n <= 0) return -1;
  const i = typeof focusedIndex === 'number' ? Math.floor(focusedIndex) : -1;
  if (!Number.isFinite(i) || i < 0 || i >= n) return backwards ? n - 1 : 0;
  return backwards ? (i - 1 + n) % n : (i + 1) % n;
}
// focusKeyFor: stable identity for a rebuilt control, or null when
// the id cannot identify anything (empty / non-string / huge).
function focusKeyFor(kind, id) {
  if (typeof kind !== 'string' || !kind || kind.length > 32) return null;
  if (typeof id !== 'string' || !id || id.length > 256) return null;
  return kind + ':' + id;
}
// renderSignature: length-prefixed join, so different part lists
// cannot collide into the same signature ('ab'+'c' vs 'a'+'bc').
function renderSignature(parts) {
  if (!Array.isArray(parts)) return '';
  let out = '';
  for (const part of parts.slice(0, 64)) {
    const text = part == null ? '' : String(part).slice(0, 512);
    out += text.length + ':' + text + ';';
  }
  return out;
}
// approvalSignature: identity of a pending-approval list as the
// starter panel renders it (plain words) or the advanced workflow
// panel does (raw). Identical signature = identical buttons, so the
// 2 s poll must not rebuild them under the user's keyboard focus.
// Hostile shapes sign as empty; fields are capped by renderSignature.
function approvalSignature(pending, detail) {
  if (!Array.isArray(pending)) return '';
  const parts = [detail ? 'detail' : 'plain', String(Math.min(pending.length, 16))];
  for (const a of pending.slice(0, 16)) {
    if (!a || typeof a !== 'object') { parts.push('?'); continue; }
    parts.push(
      typeof a.id === 'string' ? a.id : '',
      typeof a.tool === 'string' ? a.tool : '',
      detail ? (a.summary || '') : (a.plainSummary || ''),
      a.privateFile ? 'private' : '',
      detail ? (a.diffPreview || a.detail || '') : (a.plainDiffPreview || a.plainDetail || ''),
      detail ? '' : (a.plainBashPrefix || ''),
    );
  }
  return renderSignature(parts);
}
// newApprovalIds: ids in pending that previousIds has not seen, in
// order, deduped and capped — the announcer speaks only for these,
// so a parked approval is announced once, not on every poll.
function newApprovalIds(previousIds, pending) {
  if (!Array.isArray(pending)) return [];
  const seen = new Set(Array.isArray(previousIds) ? previousIds.filter((id) => typeof id === 'string') : []);
  const fresh = [];
  for (const a of pending.slice(0, 64)) {
    if (!a || typeof a !== 'object' || typeof a.id !== 'string' || !a.id || a.id.length > 256) continue;
    if (seen.has(a.id)) continue;
    seen.add(a.id);
    fresh.push(a.id);
    if (fresh.length >= 16) break;
  }
  return fresh;
}
// saySignature: identity of one starter-status announcement over
// the FULL title+words (renderSignature caps parts at 512 chars,
// which could skip a genuinely changed long message). Lengths are
// part of the signature; the hash walks every character.
function saySignature(title, text) {
  const t = typeof title === 'string' ? title : '';
  const x = typeof text === 'string' ? text : '';
  const joined = t.length + ':' + t + x;
  let h = 5381;
  for (let i = 0; i < joined.length; i++) h = ((h << 5) + h + joined.charCodeAt(i)) >>> 0;
  return t.length + ':' + x.length + ':' + h.toString(36);
}
// workflowCompletionWords: plain words to announce when a workflow
// is OBSERVED finishing (busy on the previous poll, terminal now),
// or '' for every other case — page load onto an already-finished
// workflow, repeated terminal polls, still-busy, hostile shapes.
// Plain name only: the announcer is shared by starter and advanced,
// so the raw workflow name never speaks here.
function workflowCompletionWords(previousStatus, run) {
  if (!run || typeof run !== 'object') return '';
  if (previousStatus !== 'running' && previousStatus !== 'waiting-approval') return '';
  const raw = typeof run.plainWorkflow === 'string' ? run.plainWorkflow : '';
  const name = raw.replace(/\\s+/g, ' ').trim().slice(0, 120) || 'A saved workflow';
  if (run.status === 'done') return ('Finished: ' + name + '. The result is in the saved workflows panel.').slice(0, 320);
  if (run.status === 'failed') return ('Did not finish: ' + name + '. The saved workflows panel says what happened.').slice(0, 320);
  if (run.status === 'stopped') return ('Stopped: ' + name + '.').slice(0, 320);
  return '';
}
// focus-integrity:end
// ---- unsaved-work guard (starter craft/reliability, 2026-12-15) ----
// The composer, skill-import fields and workflow inputs hold the only
// copy of unsent words; an accidental reload/close used to lose them
// silently. Warn with the browser's native leave-confirmation ONLY
// while a guarded field differs from its last submitted/initial
// value. Deliberately NO draft persistence: typed secrets must not
// be stored (P7). Search/palette/filter fields are transient.
// unsaved-work:start (pure; hostile-tested by extraction in
// tests/board-unsaved-work.test.ts — keep it dependency-free)
// unsavedWorkCount: pairs are [current, baseline]. Whitespace-only
// current is clean (nothing to lose, even after clearing a submitted
// prompt); exact return to the baseline is clean; anything else with
// real words in it is unsaved. Hostile shapes count as clean, never
// throw — a broken guard must not trap the user on the page.
function unsavedWorkCount(pairs) {
  if (!Array.isArray(pairs)) return 0;
  let count = 0;
  for (const pair of pairs.slice(0, 256)) {
    if (!Array.isArray(pair)) continue;
    const current = typeof pair[0] === 'string' ? pair[0] : '';
    const baseline = typeof pair[1] === 'string' ? pair[1] : '';
    if (!current.trim()) continue;
    if (current !== baseline) count += 1;
  }
  return count;
}
// unsaved-work:end
const guardedFields = new Set();
const guardBaselines = new WeakMap();
function guardField(field) {
  if (!field || guardedFields.has(field)) return;
  guardedFields.add(field);
  guardBaselines.set(field, typeof field.value === 'string' ? field.value : '');
}
function markGuardSaved(field) {
  if (!field) return;
  guardField(field);
  guardBaselines.set(field, typeof field.value === 'string' ? field.value : '');
}
function unsavedGuardCount() {
  // Attached-but-unsent pictures are unsaved work too (declared below;
  // only read on beforeunload, after the whole script has run).
  if (typeof composerAttachments !== 'undefined' && composerAttachments.length) return 1;
  const pairs = [];
  for (const field of Array.from(guardedFields)) {
    if (!field.isConnected) { guardedFields.delete(field); continue; }
    pairs.push([field.value, guardBaselines.get(field) || '']);
  }
  return unsavedWorkCount(pairs);
}
window.addEventListener('beforeunload', (event) => {
  if (unsavedGuardCount() > 0) {
    event.preventDefault();
    event.returnValue = '';
  }
});
for (const id of ['composer-input', 'skill-import-text', 'skill-import-url', 'skill-import-text-adv', 'skill-import-url-adv', 'skill-new-title', 'skill-new-description', 'skill-new-when', 'skill-new-instructions', 'skill-new-title-adv', 'skill-new-description-adv', 'skill-new-when-adv', 'skill-new-instructions-adv']) {
  guardField(document.getElementById(id));
}
// table-scroll:start (pure; hostile-tested by extraction in
// tests/board-table-scroll.test.ts — keep it dependency-free)
// tableScrollLabel: accessible name for a table scroll region.
// Heading text is normalised + capped; index disambiguates the
// several tables one section can hold; never empty.
function tableScrollLabel(heading, index) {
  const clean = typeof heading === 'string' ? heading.replace(/\\s+/g, ' ').trim().slice(0, 80) : '';
  const n = typeof index === 'number' && Number.isFinite(index) ? Math.floor(index) : 0;
  const base = clean ? clean + ' table' : 'Data table';
  return n > 0 ? base + ' ' + (n + 1) : base;
}
// scrollEdgeState: is there more table hidden left/right? Hostile
// numbers (NaN, negative, huge) collapse to "nothing hidden".
function scrollEdgeState(scrollLeft, scrollWidth, clientWidth) {
  const ok = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  if (!ok(scrollLeft) || !ok(scrollWidth) || !ok(clientWidth) || clientWidth === 0) {
    return { moreLeft: false, moreRight: false };
  }
  return {
    moreLeft: scrollLeft > 1,
    moreRight: scrollLeft + clientWidth < scrollWidth - 1,
  };
}
// table-scroll:end
// Wrap every Board table in a labelled, keyboard-focusable scroll
// region so narrow viewports scroll the table — not the heading —
// and keyboard users can reach clipped columns. Idempotent; runs
// again on DOM mutations (SSE re-renders, skills fetch). Focus
// inside a wrapped table is preserved across the move.
function enhanceTableScrollRegions() {
  const main = document.querySelector('main');
  if (!main) return;
  for (const table of main.querySelectorAll('section table')) {
    if (table.parentElement && table.parentElement.classList.contains('table-scroll-inner')) continue;
    const section = table.closest('section');
    const headingEl = section ? section.querySelector('h2') : null;
    // Label from the title words only: drop the kicker chip and any
    // live count span, whose text concatenates without spaces.
    let heading = '';
    if (headingEl) {
      const clone = headingEl.cloneNode(true);
      for (const junk of clone.querySelectorAll('.kicker, [id$="-count"]')) junk.remove();
      heading = clone.textContent.trim();
      if (!heading) {
        // Some headings are kicker + live count only (Sessions):
        // the kicker word is the title there.
        const kicker = headingEl.querySelector('.kicker');
        heading = kicker ? kicker.textContent : '';
      }
    }
    const index = section ? section.querySelectorAll('.table-scroll').length : 0;
    const outer = el('div', 'table-scroll');
    const inner = el('div', 'table-scroll-inner');
    inner.tabIndex = 0;
    inner.setAttribute('role', 'region');
    inner.setAttribute('aria-label', tableScrollLabel(heading, index));
    const active = document.activeElement;
    const refocus = active && table.contains(active) ? active : null;
    table.parentElement.insertBefore(outer, table);
    inner.appendChild(table);
    outer.appendChild(inner);
    const syncEdges = () => {
      const edges = scrollEdgeState(inner.scrollLeft, inner.scrollWidth, inner.clientWidth);
      outer.dataset.moreRight = edges.moreRight ? 'true' : 'false';
      outer.dataset.moreLeft = edges.moreLeft ? 'true' : 'false';
    };
    inner.addEventListener('scroll', syncEdges, { passive: true });
    syncEdges();
    if (refocus) refocus.focus({ preventScroll: true });
  }
}
function resyncTableScrollEdges() {
  for (const inner of document.querySelectorAll('.table-scroll-inner')) {
    const outer = inner.parentElement;
    if (!outer) continue;
    const edges = scrollEdgeState(inner.scrollLeft, inner.scrollWidth, inner.clientWidth);
    const right = edges.moreRight ? 'true' : 'false';
    const left = edges.moreLeft ? 'true' : 'false';
    if (outer.dataset.moreRight !== right) outer.dataset.moreRight = right;
    if (outer.dataset.moreLeft !== left) outer.dataset.moreLeft = left;
  }
}
enhanceTableScrollRegions();
new MutationObserver(() => enhanceTableScrollRegions())
  .observe(document.querySelector('main'), { childList: true, subtree: true });
// Tables wrapped while hidden (other mode) measure 0 wide; re-sync
// the chevron state when geometry can change without a mutation.
window.addEventListener('resize', resyncTableScrollEdges);
document.addEventListener('click', (e) => {
  if (e.target && e.target.closest && e.target.closest('.mode-toggle')) {
    setTimeout(resyncTableScrollEdges, 0);
  }
});
const FOCUS_SCOPES = ['tree', 'sessions', 'starter-conversations', 'board', 'band', 'approval-panel', 'workflow-launcher', 'workflow-launcher-advanced'];
// announceApproval: one polite sr-only live region speaks only when
// a genuinely new approval parks (plain words, capped) — the panel
// itself is not a live region, so polls never re-announce it.
function announceApproval(a) {
  const host = document.getElementById('approval-announcer');
  if (!host || !a) return;
  const words = ('${BRAND.proseName} needs your okay. ' + plainApprovalWhat(a) + ': ' + (a.plainSummary || '') + ' The Allow and Say no buttons are in the approval panel.').slice(0, 320);
  if (host.textContent !== words) host.textContent = words;
}
// announceCompletion: separate sr-only live region from approvals,
// so a workflow finishing and an approval parking in the same poll
// cannot clobber each other's announcement.
function announceCompletion(words) {
  const host = document.getElementById('completion-announcer');
  if (!host || !words) return;
  if (host.textContent !== words) host.textContent = words;
}
function captureFocus() {
  const a = document.activeElement;
  if (!a || !a.dataset || !a.dataset.focusKey) return null;
  let node = a;
  while (node && node !== document.body) {
    if (node.id && FOCUS_SCOPES.indexOf(node.id) !== -1) return { scope: node.id, key: a.dataset.focusKey };
    node = node.parentElement;
  }
  return null;
}
function restoreFocus(saved) {
  if (!saved) return;
  const a = document.activeElement;
  if (a && a !== document.body) return; // user moved focus; never steal it back
  const host = document.getElementById(saved.scope);
  if (!host) return;
  for (const c of host.querySelectorAll('[data-focus-key]')) {
    if (c.dataset.focusKey === saved.key) { c.focus({ preventScroll: true }); return; }
  }
}
function trapTab(container, backwards) {
  const items = Array.from(container.querySelectorAll('button, input, select, textarea, a[href], [tabindex]'))
    .filter((n) => !n.disabled && n.tabIndex >= 0);
  const idx = trapTargetIndex(items.indexOf(document.activeElement), items.length, backwards);
  if (idx < 0) return false;
  items[idx].focus();
  return true;
}
function fmtMs(ms) { if (ms < 1000) return Math.round(ms) + 'ms'; const s = ms / 1000; if (s < 60) return s.toFixed(1) + 's'; const m = Math.floor(s / 60); return m + 'm ' + Math.round(s - m * 60) + 's'; }
function fmtTokens(n) { if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M'; if (n >= 1000) return (n / 1000).toFixed(1) + 'k'; return String(n); }
function fmtUsd(n) { return '$' + n.toFixed(n >= 1 ? 2 : 4); }
function findNode(nodes, id) { for (const n of nodes) { if (n.id === id) return n; const f = findNode(n.children || [], id); if (f) return f; } return null; }
function renderBand(band) {
  const host = document.getElementById('band'); host.textContent = '';
  const stats = [
    ['task cost', 'cost', fmtUsd(band.costUsd), (band.unpricedModels ? 'priced models only · ' + band.unpricedModels + ' unpriced' : 'all recorded usage') + (band.priceTable && band.priceTable.shortLabel ? ' · ' + band.priceTable.shortLabel : '')],
    ['tokens', 'tokens', fmtTokens(band.tokensIn) + ' in · ' + fmtTokens(band.tokensOut) + ' out', ''],
    ['active task', 'task', band.activeTask || 'idle', band.activeTask ? fmtMs(band.activeElapsedMs) : ''],
    ['model · harness', 'model', band.activeModel || '—', band.activeHarness || ''],
    ['effort', 'effort', band.activeEffort || '—', band.activeEffort ? 'profile reasoning × role floor' : 'no active node'],
    ['tests', 'tests', band.testStatus.toUpperCase(), band.testDetail],
    ['agents', 'agents', band.runningNodes + ' running', band.totalNodes + ' nodes total'],
  ];
  for (const k of band.effortKnees || []) {
    const usd = k.usdPerTaskAtKnee != null ? '$' + k.usdPerTaskAtKnee.toFixed(2) + '/task at knee ' + k.kneeLevel : 'knee ' + k.kneeLevel + ' ($/task not recorded)';
    stats.push(['$/task · ' + k.profileId, '$/task', usd + ' (' + k.evidence + (k.routingActive ? '' : ', not routing — awaiting RA bench') + ')', k.source]);
  }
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
    const pr = l.providerReported;
    const prParts = pr ? [pr.remainingTokens != null ? fmtTokens(pr.remainingTokens) + ' tok left' : '', pr.remainingRequests != null ? pr.remainingRequests + ' req left' : ''].filter(Boolean) : [];
    const laneSub = 'ledger-derived · resets in ' + resetIn + ' · ' + l.requests + ' req' + (l.provisional ? ' · provisional cap' : '') + (prParts.length ? ' · provider-reported: ' + prParts.join(' · ') : '');
    lv.title = laneValue + ' — ' + laneSub;
    d.appendChild(el('span', 'stat-sub', laneSub));
    const bar = el('span', 'lane-bar' + (l.fraction >= 0.8 ? ' hot' : ''));
    const fill = el('i'); fill.style.width = Math.min(100, pct) + '%';
    bar.appendChild(fill);
    d.appendChild(bar);
    host.appendChild(d);
  }
}
// Shadow-verdict aggregate (P9 639), client mirror of the server
// counter: counts only from live hook nodes, textContent only.
function hookCounts(nodes) {
  var out = { firings: 0, blocked: 0, shadowBlock: 0, shadowModify: 0, shadow: 0 };
  var seen = new Set(); var stack = (nodes || []).slice();
  while (stack.length && seen.size < 100000) {
    var n = stack.pop();
    if (!n || typeof n !== 'object' || seen.has(n)) continue;
    seen.add(n);
    if (Array.isArray(n.children)) for (var i = 0; i < n.children.length; i++) stack.push(n.children[i]);
    if (n.kind !== 'hook') continue;
    out.firings++;
    var decision = (n.result || '').split(/[:\\s]/)[0] || '';
    if (decision === 'block' || decision === 'failed-closed') out.blocked++;
    else if (decision === 'shadow-block') { out.shadowBlock++; out.shadow++; }
    else if (decision === 'shadow-modify') { out.shadowModify++; out.shadow++; }
  }
  return out;
}
function renderHookSummaryInto(s) {
  var host = document.getElementById('hook-summary');
  if (host) {
    host.textContent = '';
    var h = hookCounts(s.tree);
    if (h.firings) {
      var parts = [h.firings + ' firing' + (h.firings === 1 ? '' : 's')];
      if (h.blocked) parts.push(h.blocked + ' blocked');
      if (h.shadow) parts.push(h.shadow + ' shadow (' + h.shadowBlock + ' would-block, ' + h.shadowModify + ' would-modify)');
      var teach = h.shadow ? ' Shadow verdicts never block or change anything — when the would-block count for a shadow rule looks right, promote it to mode: "enforce" (docs/HOOKS.md).' : '';
      host.appendChild(el('p', 'hook-summary', 'Hooks in this live tree: ' + parts.join(' · ') + '.' + teach));
    }
  }
  var starter = document.getElementById('starter-hooks');
  if (starter) {
    starter.textContent = '';
    var sh = hookCounts(s.tree);
    if (sh.shadow) {
      var bits = [];
      if (sh.shadowBlock) bits.push('would have stopped ' + sh.shadowBlock + ' action' + (sh.shadowBlock === 1 ? '' : 's'));
      if (sh.shadowModify) bits.push('would have changed ' + sh.shadowModify + ' action' + (sh.shadowModify === 1 ? '' : 's') + ' before it ran');
      var card = el('div', 'result-card practice-card');
      card.appendChild(el('h3', null, 'Safety checks in practice mode'));
      card.appendChild(el('p', null, 'Some safety checks are practising on this project: they ' + bits.join(' and ') + ', but in practice mode they stopped and changed nothing. Whoever set them up can make them real once these numbers look right — Advanced mode shows the exact counts.'));
      starter.appendChild(card);
    }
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
      const nodeKey = focusKeyFor('node', n.id); if (nodeKey) btn.dataset.focusKey = nodeKey;
      btn.appendChild(el('span', 'role', n.displayRole || n.role));
      btn.appendChild(el('span', 'task', ' ' + n.task));
      btn.addEventListener('click', () => showNode(n.id));
      li.appendChild(btn);
      if (n.model) li.appendChild(el('span', 'model', ' ' + n.model));
      li.appendChild(el('span', 'status', ' ' + n.status));
      if (n.kind === 'hook') {
        li.className = 'node-hook';
        const decision = (n.result || '').split(/[:\\s]/)[0] || '';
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
  panel.appendChild(el('h3', null, (n.displayRole || n.role) + ' — ' + n.task));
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
function renderTasksInto(container, tasks, total) {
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
    // Narrow stacked rows name each field from data-label (the
    // header row is visually hidden there); Tests/Nodes wrap
    // under their own task instead of scrolling off-screen.
    const taskCellLabels = ['Task', 'Status', 'Cost', 'Tokens', 'Time', 'Reuse*', 'Tests', 'Nodes'];
    Array.from(tr.children).forEach((td, i) => { td.dataset.label = taskCellLabels[i] || ''; });
    tbody.appendChild(tr);
  }
  table.appendChild(tbody); container.appendChild(table);
  container.appendChild(el('p', 'note', '*Reuse = share of the task nodes executed by zero-token tool workers.' + (total > tasks.length ? ' Showing the newest ' + tasks.length + ' of ' + total + ' tasks.' : '')));
  applyBoardFilter();
}
function renderSessionsInto(container, sessions) {
  container.textContent = '';
  if (!sessions.length) { container.appendChild(el('p', 'empty', 'No sessions yet.')); return; }
  const table = el('table');
  const thead = el('thead'); const htr = el('tr');
  for (const h of ['Session', 'Msgs', 'Created', 'cwd', 'Harness profile', 'Transcript']) htr.appendChild(el('th', null, h));
  thead.appendChild(htr); table.appendChild(thead);
  const tbody = el('tbody');
  for (const s of sessions) {
    const tr = el('tr');
    tr.dataset.search = s.searchText || '';
    tr.appendChild(el('td', 'mono', s.id));
    tr.appendChild(el('td', 'num', String(s.messages)));
    tr.appendChild(el('td', null, new Date(s.created || 0).toISOString().slice(0, 19).replace('T', ' ')));
    tr.appendChild(el('td', 'mono', s.cwd));
    tr.appendChild(el('td', null, s.harness ? s.harness.profileId + ' (' + s.harness.tier + ' · ' + s.harness.source + ' · edits ' + s.harness.editFormat + ' · repair ' + s.harness.repair + ')' : 'default lane'));
    const readCell = el('td');
    const readBtn = el('button', 'btn btn-small transcript-btn', 'Read');
    readBtn.type = 'button';
    readBtn.dataset.sessionId = s.id;
    const readKey = focusKeyFor('read', s.id); if (readKey) readBtn.dataset.focusKey = readKey;
    readBtn.setAttribute('aria-label', 'Read transcript of session ' + s.id);
    readCell.appendChild(readBtn);
    tr.appendChild(readCell);
    // Narrow stacked rows name each field from data-label (the
    // header row is visually hidden there); the transcript action
    // wraps under its own session instead of scrolling off-screen.
    const sessionCellLabels = ['Session', 'Msgs', 'Created', 'cwd', 'Harness profile', 'Transcript'];
    Array.from(tr.children).forEach((td, i) => {
      td.dataset.label = sessionCellLabels[i] || '';
      if (i === 5) td.classList.add('session-action-cell');
    });
    tbody.appendChild(tr);
  }
  table.appendChild(tbody); container.appendChild(table);
}
function renderAuthAuditInto(container, audit) {
  if (!container) return;
  container.textContent = '';
  if (!audit) { container.appendChild(el('p', 'empty', 'Audit unavailable (state built without a daemon).')); return; }
  var labels = { 'wrong-token': 'Wrong web token', 'rate-limited': 'Rate-limited (429)', 'drive-by': 'Drive-by refused' };
  var shown = audit.entries.slice(0, 25);
  var more = audit.entries.length > shown.length ? ' · showing newest ' + shown.length + ' of ' + audit.entries.length + ' kept' : '';
  container.appendChild(el('p', null, audit.total + ' refusal(s) since this daemon started — wrong token ' + audit.totals['wrong-token'] + ' · rate-limited ' + audit.totals['rate-limited'] + ' · drive-by ' + audit.totals['drive-by'] + '. Newest ' + audit.cap + ' kept in memory; restart clears it. Tokens, headers and query strings are never recorded.' + more));
  var table = el('table');
  var thead = el('thead'); var htr = el('tr');
  for (const h of ['At (UTC)', 'Refusal', 'Request', 'Client']) htr.appendChild(el('th', null, h));
  thead.appendChild(htr); table.appendChild(thead);
  var tbody = el('tbody');
  if (!shown.length) {
    var tr0 = el('tr'); var td0 = el('td', 'dim', 'No refusals recorded.'); td0.colSpan = 4; tr0.appendChild(td0); tbody.appendChild(tr0);
  }
  for (const e of shown) {
    var tr = el('tr');
    tr.appendChild(el('td', 'mono', new Date(e.at).toISOString().slice(0, 19).replace('T', ' ') + 'Z'));
    tr.appendChild(el('td', null, (labels[e.kind] || e.kind) + (e.category ? ' (' + e.category + ')' : '')));
    tr.appendChild(el('td', 'mono', e.method + ' ' + e.path));
    tr.appendChild(el('td', 'mono', e.client));
    // Narrow stacked rows name each field from data-label (the
    // header row is visually hidden there); Request/Client wrap
    // under their own refusal instead of scrolling off-screen.
    // Same labels as the server render; empty row gets none.
    var auditCellLabels = ['At (UTC)', 'Refusal', 'Request', 'Client'];
    Array.from(tr.children).forEach((td, i) => { td.dataset.label = auditCellLabels[i] || ''; });
    tbody.appendChild(tr);
  }
  table.appendChild(tbody); container.appendChild(table);
}
function render(s) {
  const savedFocus = captureFocus();
  state = s;
  lastHealth = s.health; lastHealthSuffix = s.generatedAt; refreshConnectionChrome();
  document.getElementById('session-count').textContent = (s.sessionsTotal > s.sessions.length ? 'showing newest ' + s.sessions.length + ' of ' + s.sessionsTotal : s.sessions.length) + ' session(s)';
  renderBand(s.band);
  renderTasksInto(document.getElementById('board'), s.tasks, s.tasksTotal);
  var treeCount = document.getElementById('tree-count');
  if (treeCount) treeCount.textContent = (s.treeTotal > s.tree.length ? 'showing ' + s.tree.length + ' of ' + s.treeTotal + ' root(s) — live roots always kept, then newest' : s.tree.length + ' root(s)');
  renderTreeInto(document.getElementById('tree'), s.tree);
  renderHookSummaryInto(s);
  renderSessionsInto(document.getElementById('sessions'), s.sessions);
  renderAuthAuditInto(document.getElementById('auth-audit'), s.authAudit);
  if (typeof renderStarterStatus === 'function') renderStarterStatus(s);
  if (typeof renderStarterConversations === 'function') renderStarterConversations(s);
  if (typeof applyConversationFilter === 'function') {
    conversationTotals = { loaded: s.sessions.length, total: s.sessionsTotal || s.sessions.length };
    applyConversationFilter();
  }
  restoreFocus(savedFocus);
}
document.getElementById('board-filter').addEventListener('input', applyBoardFilter);
document.getElementById('board-status').addEventListener('change', applyBoardFilter);
for (const btn of document.querySelectorAll('.node-btn')) btn.addEventListener('click', () => showNode(btn.dataset.node));
for (const btn of document.querySelectorAll('.diff-btn')) btn.addEventListener('click', async () => {
  const out = document.getElementById('diff-out');
  out.textContent = 'loading…';
  try {
    const r = await apiFetch('/api/diff?file=' + encodeURIComponent(btn.dataset.file));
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
    const cell = (cls, label, text) => { const c = el('td', cls, text); c.dataset.label = label; return c; };
    tr.appendChild(cell('mono', 'Step', s.key));
    tr.appendChild(cell(null, 'Kind', s.kind));
    const oc = cell(null, 'Outcome');
    oc.appendChild(el('span', s.outcomeChanged ? 'pill pill-error' : 'dim', s.outcomeChanged ? s.statusA + ' → ' + s.statusB : s.statusB));
    tr.appendChild(oc);
    tr.appendChild(cell('num', 'Δ tokens', fmtDelta(s.tokensDelta, fmtTokens)));
    tr.appendChild(cell('num', 'Δ time', fmtDelta(s.msDelta, fmtMs)));
    tr.appendChild(cell('num', 'Δ cost', fmtDelta(s.costDelta, fmtUsd)));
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
    const r = await apiFetch('/api/workflow-compare?a=' + encodeURIComponent(a) + '&b=' + encodeURIComponent(b));
    const body = await r.json();
    if (!r.ok) { out.textContent = ''; out.appendChild(el('p', 'empty', 'Comparison unavailable: ' + (body.error || 'failed'))); return; }
    renderCompareInto(out, body.compare);
    history.replaceState(null, '', '?compare=' + encodeURIComponent(a) + ',' + encodeURIComponent(b));
  } catch { out.textContent = 'comparison unavailable'; }
});
// ---- P9: modes, starter composer, PromptUp, skills, palette ----
function setMode(mode, persist) {
  const m = mode === 'advanced' ? 'advanced' : 'starter';
  document.body.dataset.mode = m;
  document.getElementById('mode-starter').setAttribute('aria-pressed', m === 'starter' ? 'true' : 'false');
  document.getElementById('mode-advanced').setAttribute('aria-pressed', m === 'advanced' ? 'true' : 'false');
  if (persist) { try { localStorage.setItem('ra-board-mode', m); } catch {} }
  refreshConnectionChrome();
  return m;
}
function initMode() {
  const param = new URLSearchParams(location.search).get('mode');
  if (param === 'starter' || param === 'advanced') { setMode(param, true); return; }
  let saved = null;
  try { saved = localStorage.getItem('ra-board-mode'); } catch {}
  if (saved === 'starter' || saved === 'advanced') setMode(saved, false);
  else setMode(document.body.dataset.mode === 'advanced' ? 'advanced' : 'starter', false);
}
// ---- P12.5 slice 11 + 17: Board theme (system default, dark/light, opt-in CRT) ----
// board-theme:start (pure validator; extracted + hostile-tested in
// tests/board-feverbug.test.ts — keep it dependency-free)
function boardThemeChoice(value) {
  return value === 'dark' || value === 'light' || value === 'crt' || value === 'system' ? value : 'system';
}
// board-theme:end
function resolvedTheme(choice) {
  if (choice === 'dark' || choice === 'light' || choice === 'crt') return choice;
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}
function setTheme(choice, persist) {
  const c = boardThemeChoice(choice);
  document.documentElement.dataset.theme = c;
  for (const btn of document.querySelectorAll('[data-theme-choice]')) {
    btn.setAttribute('aria-pressed', btn.dataset.themeChoice === c ? 'true' : 'false');
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', resolvedTheme(c) === 'light' ? '${BOARD_THEME_COLOR_LIGHT}' : resolvedTheme(c) === 'crt' ? '${BOARD_THEME_COLOR_CRT}' : '${BOARD_THEME_COLOR}');
  if (persist) { try { localStorage.setItem('ra-board-theme', c); } catch {} }
  return c;
}
function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem('ra-board-theme'); } catch {}
  setTheme(boardThemeChoice(saved), false);
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => { if (document.documentElement.dataset.theme === 'system') setTheme('system', false); };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
  }
}
for (const btn of document.querySelectorAll('[data-theme-choice]')) {
  btn.addEventListener('click', () => setTheme(btn.dataset.themeChoice, true));
}
initTheme();
document.getElementById('mode-starter').addEventListener('click', () => setMode('starter', true));
document.getElementById('mode-advanced').addEventListener('click', () => setMode('advanced', true));
const toAdvanced = document.getElementById('starter-to-advanced');
if (toAdvanced) toAdvanced.addEventListener('click', () => { setMode('advanced', true); window.scrollTo(0, 0); });
initMode();

// ---- P10.5 slice 4: display settings toggles (ui.egyptian/ui.splash) ----
(function initDisplaySettings() {
  var status = document.getElementById('display-status');
  var rows = [
    { key: 'egyptian', btn: document.getElementById('ui-egyptian-toggle'), note: document.getElementById('ui-egyptian-note'), label: 'Egyptian styling' },
    { key: 'splash', btn: document.getElementById('ui-splash-toggle'), note: document.getElementById('ui-splash-note'), label: 'Startup splash' },
  ];
  if (!status || rows.some(function (r) { return !r.btn; })) return;
  var settings = null;
  function paint() {
    if (!settings) return;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i], s = settings[r.key];
      var on = s.config === true;
      r.btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      r.btn.textContent = on ? 'On' : 'Off';
      r.btn.disabled = !settings.writable;
      if (r.note) {
        r.note.textContent = s.source === 'env'
          ? 'A launch setting on this computer is deciding this right now (' + (s.effective ? 'on' : 'off') + '), so this switch is saved but will not change what you see until that launch setting goes away.'
          : '';
      }
    }
    var fileEl = document.getElementById('display-file');
    if (fileEl) fileEl.textContent = settings.file ? 'Saved in ' + settings.file + ' (ui.egyptian / ui.splash).' : 'No config file yet.';
  }
  function load() {
    apiFetch('/api/ui-settings').then(function (r) { return r.json(); }).then(function (body) {
      if (!body || !body.ok) throw new Error('unavailable');
      settings = body.settings; paint();
      status.textContent = settings.writable ? '' : settings.plainMessage;
    }).catch(function () {
      status.textContent = 'These switches could not be loaded just now. Nothing was changed — reload the page to try again.';
      for (var i = 0; i < rows.length; i++) rows[i].btn.disabled = true;
    });
  }
  for (var i = 0; i < rows.length; i++) {
    (function (r) {
      r.btn.addEventListener('click', function () {
        if (!settings || !settings.writable) return;
        var next = settings[r.key].config !== true;
        r.btn.disabled = true;
        var payload = {}; payload[r.key] = next;
        apiFetch('/api/ui-settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
          .then(function (res) { return res.json(); })
          .then(function (body) {
            if (!body || !body.ok) {
              status.textContent = (body && body.plainMessage) || 'That switch could not be saved. Nothing was changed.';
              paint(); return;
            }
            settings = body.settings; paint();
            status.textContent = r.label + ' is now ' + (next ? 'on' : 'off') + ' in your settings.'
              + (settings[r.key].source === 'env' ? ' A launch setting still decides what you see for now.' : ' Reload the page to see it here; new terminal windows pick it up on their own.');
          })
          .catch(function () {
            status.textContent = 'That switch could not be saved — the connection dropped. Reload the page to see what is actually saved.';
            paint();
          });
      });
    })(rows[i]);
  }
  load();
})();

const composer = document.getElementById('composer-input');
const composerCount = document.getElementById('composer-count');
function syncCount() { composerCount.textContent = composer.value.length.toLocaleString() + ' / 50,000'; }
composer.addEventListener('input', syncCount);
syncCount();
for (const chip of document.querySelectorAll('.template-chip')) {
  chip.addEventListener('click', () => {
    composer.value = chip.dataset.template;
    syncCount();
    composer.focus();
    composer.setSelectionRange(composer.value.length, composer.value.length);
  });
}

function starterSay(title, text) {
  const host = document.getElementById('starter-status');
  if (!host) return;
  // #starter-status is a polite live region and applyRunSnapshot
  // re-says the run status on every 2 s poll: identical words must
  // not rebuild or re-announce. Changed words still speak.
  const sig = saySignature(title, text);
  if (host.dataset.saySig === sig) return;
  host.dataset.saySig = sig;
  host.dataset.renderSig = '';
  host.textContent = '';
  host.appendChild(el('h3', null, title));
  host.appendChild(el('p', 'status-live', text));
}
function plainWord(status) {
  return { running: 'Working', done: 'Finished', error: 'Needs attention', cancelled: 'Stopped', saved: 'Saved' }[status] || status;
}
function renderStarterStatus(s) {
  const host = document.getElementById('starter-status');
  if (!host || host.dataset.userMessage === '1') return;
  const sig = renderSignature([
    s.band && s.band.runningNodes > 0 ? 'working' : 'ready',
    s.band && s.band.runningNodes > 0 ? (s.band.starterActiveTask || '') : '',
    (s.tasks || []).slice(0, 6).map((t) => t.status + '|' + (t.starterTitle || '') + '|' + (t.starterWhen || '')).join(' '),
  ]);
  if (host.dataset.renderSig === sig) return; // identical words: no rebuild, no re-announce
  host.dataset.renderSig = sig;
  host.dataset.saySig = ''; // these words replaced any starterSay text
  host.textContent = '';
  if (s.band && s.band.runningNodes > 0) {
    host.appendChild(el('h3', null, 'Working now'));
    host.appendChild(el('p', 'status-live', (s.band.starterActiveTask || 'Your request') + ' — this page updates itself while ${BRAND.proseName} works.'));
  } else {
    host.appendChild(el('h3', null, 'Ready when you are'));
    host.appendChild(el('p', null, 'Nothing is running right now. Describe what you want above, then press Run. Nothing changes on your computer until you do.'));
  }
  const recent = document.getElementById('starter-recent');
  if (recent && s.tasks && s.tasks.length) {
    recent.textContent = '';
    const ul = el('ul', 'recent-list');
    for (const t of s.tasks.slice(0, 6)) {
      const li = el('li');
      const cls = { running: 'working', done: 'finished', error: 'attention', cancelled: 'stopped', saved: 'saved' }[t.status] || 'saved';
      li.appendChild(el('span', 'plain-pill plain-pill-' + cls, plainWord(t.status)));
      li.appendChild(el('span', 'recent-title', t.starterTitle || 'Saved work'));
      li.appendChild(el('span', 'recent-when', t.starterWhen || ''));
      ul.appendChild(li);
    }
    recent.appendChild(ul);
  }
}

// PromptUp: before/after, plain what-changed, never silently replaces.
let promptUpImproved = '';
async function runPromptUp() {
  const text = composer.value.trim();
  if (!text) { starterSay('Write a few words first', 'Describe what you want — even one rough sentence — then press Improve my words and ${BRAND.proseName} will help you sharpen it.'); composer.focus(); return; }
  const btn = document.getElementById('promptup-btn');
  btn.disabled = true;
  try {
    const r = await apiFetch('/api/promptup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: composer.value }) });
    const body = await r.json().catch(() => ({}));
    if (!r.ok || typeof body.improved !== 'string') {
      starterSay('Improve my words is not available right now', (body.message || 'Something went wrong on this computer.') + ' Your words are unchanged — you can still press Run exactly as written.');
      return;
    }
    promptUpImproved = body.improved;
    document.getElementById('promptup-before').textContent = body.original || composer.value;
    document.getElementById('promptup-after').textContent = body.improved;
    const list = document.getElementById('promptup-changes');
    list.textContent = '';
    // Starter plain words only (server-precomputed plainChanges):
    // the raw kind slug and raw why (project file names, quoted
    // rules, paths) never render here.
    const changes = Array.isArray(body.plainChanges) ? body.plainChanges : [];
    if (!changes.length) list.appendChild(el('li', null, 'Your wording was already clear — only light tidying was needed.'));
    for (const c of changes) {
      const li = el('li');
      li.appendChild(el('strong', null, (c.label || 'Wording improved') + ': '));
      li.appendChild(document.createTextNode(c.why || ''));
      list.appendChild(li);
    }
    if (changes.some((c) => c.privateFile)) list.appendChild(el('li', null, 'Careful: one note above mentions a private file — settings or secrets. Advanced mode shows the exact words.'));
    document.getElementById('promptup-panel').hidden = false;
    document.getElementById('promptup-accept').focus();
  } catch {
    starterSay('Could not reach ${BRAND.proseName} on this computer', 'The page lost its connection to the ${BRAND.proseName} program running locally. Check that ${BRAND.proseName} is still running, then try again. Your words are unchanged.');
  } finally { btn.disabled = false; }
}
document.getElementById('promptup-btn').addEventListener('click', runPromptUp);
document.getElementById('promptup-accept').addEventListener('click', () => {
  composer.value = promptUpImproved;
  syncCount();
  document.getElementById('promptup-panel').hidden = true;
  starterSay('Improved wording in place', 'Read it over, tweak anything, then press Run when it says what you mean.');
  composer.focus();
});
document.getElementById('promptup-edit').addEventListener('click', () => {
  composer.value = promptUpImproved;
  syncCount();
  document.getElementById('promptup-panel').hidden = true;
  composer.focus();
});
document.getElementById('promptup-keep').addEventListener('click', () => {
  document.getElementById('promptup-panel').hidden = true;
  starterSay('Keeping your words', 'Nothing was changed. Press Run whenever you are ready.');
  composer.focus();
});

// "Use this skill" (P9 native skills): arming a skill puts a removable
// chip in the composer; nothing runs and no use is counted until Run
// posts {prompt, skill} and the server resolves + starts it. The chip
// is plain words only — the skill body never enters this page.
let composerSkill = null;
function renderComposerSkill() {
  const host = document.getElementById('composer-skill');
  const text = document.getElementById('composer-skill-text');
  if (!host || !text) return;
  host.hidden = !composerSkill;
  text.textContent = '';
  if (!composerSkill) return;
  text.appendChild(document.createTextNode('Using the '));
  text.appendChild(el('strong', null, composerSkill.plainName));
  text.appendChild(document.createTextNode(' skill for your next request. Write what you want below, then press Run — ${BRAND.proseName} follows the recipe and still asks before it changes anything.'));
}
function useSkill(name, plainName) {
  composerSkill = { name: String(name || ''), plainName: String(plainName || name || 'saved') };
  renderComposerSkill();
  setMode('starter', true);
  composer.focus();
  composer.scrollIntoView();
  starterSay('Skill ready: ' + composerSkill.plainName, 'Write what you want in the box, then press Run. ${BRAND.proseName} will follow this recipe for that request. Remove skill in the composer cancels it — nothing has run yet.');
}
function clearComposerSkill() {
  composerSkill = null;
  renderComposerSkill();
}
const composerSkillRemove = document.getElementById('composer-skill-remove');
if (composerSkillRemove) composerSkillRemove.addEventListener('click', () => {
  const was = composerSkill ? composerSkill.plainName : 'skill';
  clearComposerSkill();
  starterSay('Skill removed', '${BRAND.proseName} will not use the ' + was + ' skill for your next request. Your words are unchanged.');
  composer.focus();
});

// Attach a picture (W1-M4 residual): picker button, drag/drop onto
// the composer, and paste all feed ONE add path. Chips show name +
// size with a Remove button before anything is sent; nothing uploads
// until Run posts {attachments:[{name,dataBase64}]} and the server
// re-validates (sniff + caps) — the checks here only fail fast in
// plain words. Pictures live in page memory only, never stored (P7).
let composerAttachments = [];
const ATTACH_MAX_COUNT = 4;
const ATTACH_MAX_BYTES = 5 * 1024 * 1024;
function attachSizeText(n) {
  return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
}
function renderComposerAttachments() {
  const host = document.getElementById('composer-attachments');
  if (!host) return;
  host.hidden = !composerAttachments.length;
  host.textContent = '';
  composerAttachments.forEach((att, i) => {
    const chip = el('li', 'attachment-chip');
    chip.appendChild(el('span', 'attachment-chip-name', att.name));
    chip.appendChild(el('span', 'attachment-chip-size', attachSizeText(att.size)));
    const remove = el('button', 'attachment-chip-remove', 'Remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', 'Remove picture ' + att.name + ' from your next request');
    remove.addEventListener('click', () => {
      composerAttachments.splice(i, 1);
      renderComposerAttachments();
      starterSay('Picture removed', att.name + ' will not be sent. Your words are unchanged.');
      const btn = document.getElementById('attach-btn');
      if (btn) btn.focus();
    });
    chip.appendChild(remove);
    host.appendChild(chip);
  });
}
function clearComposerAttachments() {
  composerAttachments = [];
  renderComposerAttachments();
}
function addComposerFiles(files) {
  const list = Array.from(files || []);
  if (!list.length) return;
  const refused = [];
  let pending = list.length;
  const settle = () => {
    pending -= 1;
    if (pending > 0) return;
    renderComposerAttachments();
    if (refused.length) {
      starterSay('Some pictures were not attached', refused.join(' ') + ' Nothing has been sent yet — press Run when you are ready.');
    } else if (composerAttachments.length) {
      starterSay('Picture attached', composerAttachments.map((a) => a.name).join(', ') + ' will go with your next request. Remove a picture in the composer to take it back — nothing has been sent yet.');
    }
  };
  for (const file of list) {
    const name = String(file && file.name || 'picture');
    if (!file || ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].indexOf(String(file.type || '')) < 0) {
      refused.push(name + ' is not a png, jpeg, gif or webp picture.');
      settle();
      continue;
    }
    if (file.size > ATTACH_MAX_BYTES) {
      refused.push(name + ' is ' + attachSizeText(file.size) + ' — pictures can be at most 5 MB each.');
      settle();
      continue;
    }
    if (composerAttachments.length >= ATTACH_MAX_COUNT) {
      refused.push(name + ' was left out — at most 4 pictures per request.');
      settle();
      continue;
    }
    if (composerAttachments.some((a) => a.name === name && a.size === file.size)) {
      refused.push(name + ' is already attached.');
      settle();
      continue;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result || '');
      const comma = url.indexOf(',');
      if (comma < 0) { refused.push(name + ' could not be read.'); settle(); return; }
      if (composerAttachments.length >= ATTACH_MAX_COUNT) {
        refused.push(name + ' was left out — at most 4 pictures per request.');
        settle();
        return;
      }
      composerAttachments.push({ name: name, size: file.size, dataBase64: url.slice(comma + 1) });
      settle();
    };
    reader.onerror = () => { refused.push(name + ' could not be read.'); settle(); };
    reader.readAsDataURL(file);
  }
}
const attachBtn = document.getElementById('attach-btn');
const attachInput = document.getElementById('attach-input');
if (attachBtn && attachInput) {
  attachBtn.addEventListener('click', () => attachInput.click());
  attachInput.addEventListener('change', () => {
    addComposerFiles(attachInput.files);
    attachInput.value = '';
  });
}
const composerBox = composer.closest('.composer');
if (composerBox) {
  composerBox.addEventListener('dragover', (event) => {
    if (event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files')) {
      event.preventDefault();
      composerBox.classList.add('drag-over');
    }
  });
  composerBox.addEventListener('dragleave', () => composerBox.classList.remove('drag-over'));
  composerBox.addEventListener('drop', (event) => {
    composerBox.classList.remove('drag-over');
    const files = event.dataTransfer && event.dataTransfer.files;
    if (files && files.length) {
      event.preventDefault();
      addComposerFiles(files);
    }
  });
}
composer.addEventListener('paste', (event) => {
  const items = event.clipboardData && event.clipboardData.items;
  if (!items) return;
  const files = [];
  for (const item of Array.from(items)) {
    if (item.kind === 'file' && String(item.type || '').indexOf('image/') === 0) {
      const f = item.getAsFile();
      if (f) files.push(f.name ? f : new File([f], 'pasted-picture.png', { type: f.type }));
    }
  }
  if (files.length) {
    event.preventDefault();
    addComposerFiles(files);
  }
});

// Run: posts to /api/run, then polls /api/run for honest status.
// Approvals park server-side; this page is the approval surface —
// nothing is allowed until a button here says so.
let runPollTimer = null;
function plainApprovalWhat(a) {
  if (a.tool === 'bash') return '${BRAND.proseName} wants to run a command on this computer';
  if (a.tool === 'write' || a.tool === 'edit') return '${BRAND.proseName} wants to change a file';
  if (a.tool === 'check') return '${BRAND.proseName} could not run one of its safety checks and asks whether to go on';
  return '${BRAND.proseName} wants to use its ' + a.tool + ' tool';
}
// Starter approval text is server-precomputed plain words (no raw
// path/username/secret name); advanced (detail) keeps the raw text.
// A private-file warning shows in both — the decision must be informed.
function appendApprovalText(block, a, detail) {
  const summary = detail ? (a.summary || '') : (a.plainSummary || '');
  block.appendChild(el('p', 'approval-plain', plainApprovalWhat(a) + ': ' + summary));
  if (a.privateFile) block.appendChild(el('p', 'approval-warning', 'Careful: this touches a private file — settings or secrets. Only allow it if you meant ${BRAND.proseName} to touch that.'));
  const diff = detail ? a.diffPreview : a.plainDiffPreview;
  const det = detail ? a.detail : a.plainDetail;
  if (diff) block.appendChild(el('pre', 'approval-diff', diff));
  else if (det && det !== summary) block.appendChild(el('pre', 'approval-detail', det));
}
let seenApprovalIds = [];
const decidedApprovalIds = new Set();
function renderApprovals(pending) {
  const panel = document.getElementById('approval-panel');
  const list = Array.isArray(pending) ? pending : [];
  // Announce only genuinely new approvals, once each; prune the
  // seen set to what is still parked so a resolved id can speak
  // again if it ever returns.
  const fresh = newApprovalIds(seenApprovalIds, list);
  seenApprovalIds = list.map((a) => a && a.id).filter((id) => typeof id === 'string');
  for (const id of fresh) announceApproval(list.find((a) => a && a.id === id));
  const sig = approvalSignature(list, false);
  if (panel.dataset.renderSig === sig) return; // identical buttons: keep DOM + focus as they are
  panel.dataset.renderSig = sig;
  const savedFocus = captureFocus();
  panel.textContent = '';
  if (!list.length) { panel.hidden = true; return; }
  panel.hidden = false;
  panel.appendChild(el('h3', null, '${BRAND.proseName} needs your okay'));
  for (const a of list) {
    const block = el('div', 'approval-block');
    appendApprovalText(block, a, false);
    const actions = el('div', 'composer-actions');
    const choices = [
      ['allow-once', 'Allow this once', true],
      ['allow-session', 'Allow for this run', false],
      ['allow-always', a.plainBashPrefix ? 'Always allow ' + a.plainBashPrefix : 'Always allow this', false],
      ['deny', 'Say no', false],
    ];
    for (const [decision, label, primary] of choices) {
      const btn = el('button', primary ? 'btn btn-primary' : 'btn', label);
      btn.type = 'button';
      const key = focusKeyFor('approval', a.id + ':' + decision); if (key) btn.dataset.focusKey = key;
      // A decision already sent stays sent: rebuilds must not
      // re-enable its buttons while the server still lists it.
      if (decidedApprovalIds.has(a.id)) btn.disabled = true;
      btn.addEventListener('click', async () => {
        decidedApprovalIds.add(a.id);
        for (const b of actions.querySelectorAll('button')) b.disabled = true;
        try {
          await apiFetch('/api/run/approval', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: a.id, decision }) });
        } catch {
          // The decision may never have arrived; the server refuses
          // a second decision on a resolved id, so retry is safe.
          decidedApprovalIds.delete(a.id);
          for (const b of actions.querySelectorAll('button')) b.disabled = false;
        }
        pollRun();
      });
      actions.appendChild(btn);
    }
    block.appendChild(actions);
    panel.appendChild(block);
  }
  panel.appendChild(el('p', 'approval-note', 'Saying no is safe — ${BRAND.proseName} will find another way or explain what it cannot do. If you walk away, the request is refused after 15 minutes.'));
  restoreFocus(savedFocus);
}
function renderRunResult(run) {
  const host = document.getElementById('run-result');
  const sig = renderSignature([
    run ? run.status : '',
    run ? (run.plainError || '') : '',
    run ? (run.plainSummary || '') : '',
    run && run.privateFile ? 'private' : '',
    run && Array.isArray(run.plainFilesWritten) ? run.plainFilesWritten.slice(0, 21).join('\\n') : '',
  ]);
  if (host.dataset.renderSig === sig) return; // identical result: keep DOM + focus as they are
  host.dataset.renderSig = sig;
  host.textContent = '';
  if (!run || (run.status !== 'done' && run.status !== 'failed' && run.status !== 'stopped')) { host.hidden = true; return; }
  host.hidden = false;
  host.appendChild(el('h3', null, run.status === 'done' ? 'Here is what ${BRAND.proseName} did' : run.status === 'stopped' ? 'Stopped' : 'That did not finish'));
  // Starter plain words only (server-precomputed): summary is
  // model-authored and error is exception text — raw paths, signed
  // links and secret file names never render here.
  if (run.plainError) host.appendChild(el('p', 'run-error', run.plainError));
  if (run.plainSummary) host.appendChild(el('p', 'run-summary', run.plainSummary));
  if (run.privateFile) host.appendChild(el('p', 'approval-warning', 'Careful: the words above mention a private file — settings or secrets. Advanced mode shows the exact words.'));
  if (Array.isArray(run.plainFilesWritten) && run.plainFilesWritten.length) {
    const ul = el('ul', 'run-files');
    for (const f of run.plainFilesWritten.slice(0, 20)) ul.appendChild(el('li', null, 'Changed: ' + f));
    if (run.plainFilesWritten.length > 20) ul.appendChild(el('li', null, '…and ' + (run.plainFilesWritten.length - 20) + ' more files'));
    host.appendChild(ul);
  }
}
function applyRunSnapshot(run) {
  if (!run) return;
  const busy = run.status === 'running' || run.status === 'waiting-approval';
  document.getElementById('stop-btn').disabled = !busy;
  document.getElementById('run-btn').disabled = busy;
  renderApprovals(run.pendingApprovals);
  renderRunResult(run);
  if (run.status !== 'idle') {
    document.getElementById('starter-status').dataset.userMessage = '1';
    const heads = { running: '${BRAND.proseName} is on it', 'waiting-approval': 'Your call', done: 'Done', failed: 'Needs a look', stopped: 'Stopped' };
    starterSay(heads[run.status] || '${BRAND.proseName}', run.message || '');
  }
  if (busy && !runPollTimer) runPollTimer = setInterval(pollRun, 2000);
  if (!busy && runPollTimer) { clearInterval(runPollTimer); runPollTimer = null; }
}
let runPollInFlight = false;
async function pollRun() {
  if (runPollInFlight) return; // never overlap polls against a slow/wedged daemon
  runPollInFlight = true;
  try {
    const r = await apiFetch('/api/run', null, API_POLL_TIMEOUT_MS);
    const body = await r.json().catch(() => ({}));
    if (body.run) applyRunSnapshot(body.run);
  } catch { /* page keeps last honest state; next poll retries */ }
  finally { runPollInFlight = false; }
}
async function runComposer() {
  const text = composer.value.trim();
  if (!text) { starterSay('Tell ${BRAND.proseName} what to build first', composerAttachments.length ? 'Your picture is attached — add a sentence saying what to look at or do with it, then press Run.' : 'Write a sentence or two above — or tap one of the starter ideas — then press Run.'); composer.focus(); return; }
  const btn = document.getElementById('run-btn');
  btn.disabled = true;
  document.getElementById('starter-status').dataset.userMessage = '1';
  starterSay('Sending your request…', 'Handing your words to ${BRAND.proseName} on this computer.');
  try {
    const runBody = { prompt: composer.value };
    if (composerSkill) runBody.skill = composerSkill.name;
    if (composerAttachments.length) runBody.attachments = composerAttachments.map((a) => ({ name: a.name, dataBase64: a.dataBase64 }));
    const r = await apiFetch('/api/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(runBody) });
    const body = await r.json().catch(() => ({}));
    if (body.run) applyRunSnapshot(body.run);
    // Accepted run: the words now live in FeverBug's saved conversation,
    // so leaving no longer loses them. A rejected/busy submit keeps
    // the guard armed — those words went nowhere.
    if (r.ok && body.run) {
      markGuardSaved(composer);
      clearComposerAttachments();
      if (composerSkill) { clearComposerSkill(); loadSkills(); }
    }
    if (!r.ok && typeof body.error === 'string' && body.error.indexOf('skill_') === 0) clearComposerSkill();
    if (!r.ok && !body.run) {
      starterSay('${BRAND.proseName} could not start that', body.message || 'Something went wrong on this computer. Nothing was started.');
      btn.disabled = false;
    } else if (!r.ok) {
      starterSay('One job at a time', body.message || '${BRAND.proseName} is already working on something from this page.');
    }
  } catch {
    starterSay('Could not reach ${BRAND.proseName} on this computer', 'The page lost its connection to the ${BRAND.proseName} program running locally. Check that ${BRAND.proseName} is still running, then press Run again. Nothing was started.');
    btn.disabled = false;
  }
}
document.getElementById('run-btn').addEventListener('click', runComposer);
document.getElementById('stop-btn').addEventListener('click', async () => {
  const btn = document.getElementById('stop-btn');
  btn.disabled = true;
  try {
    const r = await apiFetch('/api/run/stop', { method: 'POST' });
    const body = await r.json().catch(() => ({}));
    if (body.run) applyRunSnapshot(body.run);
    else starterSay('Nothing to stop', body.message || 'Nothing you started here is running.');
  } catch {
    starterSay('Could not reach ${BRAND.proseName} on this computer', 'The stop request did not get through. If ${BRAND.proseName} is working, it still is — try again.');
    btn.disabled = false;
  }
  pollRun();
});
pollRun();
// Undo: preview first, one-time confirm token, plain words. The page
// never sends a path or checkpoint id — only the token the preview
// issued — so what gets restored is exactly what was shown.
const undoBtn = document.getElementById('undo-btn');
let undoReturnFocus = null;
function undoWhen(iso) {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? iso : d.toLocaleString();
}
function undoCountsText(f, advanced) {
  if (f.binary) return advanced ? 'binary' : 'not a text file';
  if (f.added == null && f.removed == null) return f.large ? 'large file' : '';
  return '+' + (f.added || 0) + ' −' + (f.removed || 0) + ' lines since the save';
}
function closeUndoPanel(panel, opener) {
  panel.hidden = true;
  if (opener) opener.setAttribute('aria-expanded', 'false');
  if (undoReturnFocus && undoReturnFocus.focus) undoReturnFocus.focus();
}
async function loadUndoPreview(panel, opener, advanced) {
  const body = panel.querySelector('.undo-body');
  body.textContent = '';
  body.appendChild(el('p', null, advanced ? 'Checking the latest checkpoint…' : 'Checking what undoing would do…'));
  let data = null;
  let status = 0;
  try {
    const r = await apiFetch('/api/undo/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    status = r.status;
    data = await r.json().catch(() => ({}));
  } catch {
    body.textContent = '';
    body.appendChild(el('p', 'undo-error', 'Could not reach ${BRAND.proseName} on this computer, so nothing was checked and nothing was changed. Check that ${BRAND.proseName} is still running, then open Undo again.'));
    return;
  }
  body.textContent = '';
  if (!data || data.ok !== true) {
    body.appendChild(el('p', 'undo-error', (data && data.message) || 'Undo could not be checked right now. Nothing was changed.'));
    const retry = el('button', 'btn', 'Check again');
    retry.type = 'button';
    retry.addEventListener('click', () => loadUndoPreview(panel, opener, advanced));
    body.appendChild(retry);
    return;
  }
  if (!data.preview) {
    body.appendChild(el('p', null, data.message || 'There is nothing to undo yet.'));
    return;
  }
  const p = data.preview;
  const token = data.token;
  if (advanced) body.appendChild(el('p', 'undo-meta', 'Checkpoint ' + p.checkpointId + ' · saved ' + undoWhen(p.savedAt) + (p.label ? ' · ' + p.label : '') + ' · token expires ' + undoWhen(new Date(data.expiresAt).toISOString())));
  else body.appendChild(el('p', 'undo-meta', 'Saved ' + (p.plainSavedWhen || 'earlier') + '. Here is exactly what undoing would do:'));
  body.appendChild(el('p', 'undo-summary', p.summary));
  if (p.privateFileCount) body.appendChild(el('p', 'approval-warning', 'Careful: this undo point covers ' + (p.privateFileCount === 1 ? 'a private file' : p.privateFileCount + ' private files') + ' — settings or secrets. Undoing puts the saved copy back. Only go ahead if you meant that.'));
  const ul = el('ul', 'undo-files');
  for (const f of p.files) {
    const li = el('li');
    li.appendChild(el('span', 'undo-file-name', advanced ? f.file : (f.plainFile || 'a file')));
    li.appendChild(el('span', 'undo-file-plain', advanced && f.reason ? 'will not be touched — ' + f.reason : f.plain));
    const counts = undoCountsText(f, advanced);
    if (counts) li.appendChild(el('span', 'undo-file-counts', counts));
    ul.appendChild(li);
  }
  body.appendChild(ul);
  if (p.omittedFiles) body.appendChild(el('p', 'undo-meta', '…and ' + p.omittedFiles + ' more file' + (p.omittedFiles === 1 ? '' : 's') + ' not listed here (' + p.totalFiles + ' in total). The summary above counts every one.'));
  const warn = el('p', 'undo-warning');
  warn.appendChild(el('strong', null, 'Before you decide: '));
  warn.appendChild(document.createTextNode(p.warning));
  body.appendChild(warn);
  const actions = el('div', 'composer-actions');
  const yes = el('button', 'btn btn-primary', 'Yes, undo it');
  yes.type = 'button';
  const keep = el('button', 'btn', 'Keep everything');
  keep.type = 'button';
  yes.addEventListener('click', async () => {
    yes.disabled = true;
    keep.disabled = true;
    yes.textContent = 'Undoing…';
    try {
      const r = await apiFetch('/api/undo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: token }) });
      const out = await r.json().catch(() => ({}));
      body.textContent = '';
      if (r.ok && out.ok && out.result) {
        body.appendChild(el('p', 'undo-result', out.result.message));
        if (out.result.privateFileCount) body.appendChild(el('p', 'approval-warning', 'That included ' + (out.result.privateFileCount === 1 ? 'a private file' : out.result.privateFileCount + ' private files') + ' — settings or secrets.'));
        const list = el('ul', 'undo-files');
        const rows = [];
        const addRows = (names, plainNames, note) => { const src = advanced ? (names || []) : (plainNames || []); for (const f of src) rows.push([f, note]); };
        addRows(out.result.restored, out.result.plainRestored, 'put back');
        addRows(out.result.removed, out.result.plainRemoved, 'removed (created after the save)');
        addRows(out.result.alreadyMatching, out.result.plainAlreadyMatching, 'already matched');
        addRows(out.result.missingSnapshots, out.result.plainMissingSnapshots, 'saved copy missing — not put back');
        if (advanced) { for (const f of out.result.refused || []) rows.push([f.file, 'not touched — ' + f.reason]); }
        else { for (const f of out.result.plainRefused || []) rows.push([f.plainFile || 'a file', 'not touched — ' + f.plainReason]); }
        for (const row of rows.slice(0, 100)) { const li = el('li'); li.appendChild(el('span', 'undo-file-name', row[0])); li.appendChild(el('span', 'undo-file-plain', row[1])); list.appendChild(li); }
        if (rows.length > 100) { const li = el('li'); li.appendChild(el('span', 'undo-file-plain', '…and ' + (rows.length - 100) + ' more files (' + rows.length + ' in total).')); list.appendChild(li); }
        if (list.children.length) body.appendChild(list);
        const next = el('button', 'btn', out.result.remainingUndoPoints ? 'See the next undo point' : 'Check for undo points');
        next.type = 'button';
        next.addEventListener('click', () => loadUndoPreview(panel, opener, advanced));
        body.appendChild(next);
        next.focus();
      } else {
        body.appendChild(el('p', 'undo-error', out.message || 'Undo did not go through. Nothing was changed.'));
        const again = el('button', 'btn', 'See a fresh preview');
        again.type = 'button';
        again.addEventListener('click', () => loadUndoPreview(panel, opener, advanced));
        body.appendChild(again);
        again.focus();
      }
    } catch {
      body.textContent = '';
      body.appendChild(el('p', 'undo-error', 'The connection to ${BRAND.proseName} on this computer dropped while undoing, so this page cannot say whether it finished. Check your files, then open Undo again — it will show the current state honestly.'));
    }
  });
  keep.addEventListener('click', async () => {
    yes.disabled = true;
    keep.disabled = true;
    try { await apiFetch('/api/undo/deny', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: token }) }); } catch { /* token expires on its own */ }
    body.textContent = '';
    body.appendChild(el('p', 'undo-result', 'Okay — everything stays as it is. Nothing was changed.'));
    const again = el('button', 'btn', 'Check undo again');
    again.type = 'button';
    again.addEventListener('click', () => loadUndoPreview(panel, opener, advanced));
    body.appendChild(again);
    again.focus();
  });
  actions.appendChild(yes);
  actions.appendChild(keep);
  body.appendChild(actions);
  yes.focus();
}
function openUndoPanel(panelId, opener, advanced) {
  const panel = document.getElementById(panelId);
  if (!panel) return;
  if (!panel.hidden) { closeUndoPanel(panel, opener); return; }
  undoReturnFocus = opener || document.activeElement;
  panel.hidden = false;
  if (opener) opener.setAttribute('aria-expanded', 'true');
  panel.scrollIntoView();
  loadUndoPreview(panel, opener, advanced);
}
undoBtn.addEventListener('click', () => openUndoPanel('undo-panel', undoBtn, false));
document.addEventListener('click', (e) => {
  const btn = e.target && e.target.closest ? e.target.closest('.undo-advanced-btn') : null;
  if (btn) openUndoPanel('undo-advanced-panel', btn, true);
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !palette.hidden) return;
  const starter = document.getElementById('undo-panel');
  const adv = document.getElementById('undo-advanced-panel');
  if (adv && !adv.hidden) closeUndoPanel(adv, document.querySelector('.undo-advanced-btn'));
  else if (starter && !starter.hidden) closeUndoPanel(starter, undoBtn);
});

// Skills search/filter: one shared query for starter cards and the
// advanced registry, matched client-side against the server-built
// search text (plain words only on starter cards). Revealed only
// when at least SKILL_SEARCH_MIN skills are loaded.
const SKILL_SEARCH_MIN = 7;
let skillSearchQuery = '';
function skillQueryTerms(q) {
  const norm = String(q || '').slice(0, 200).toLowerCase().normalize('NFD')
    .replace(/[\\u0300-\\u036f]/g, '').replace(/[^\\p{L}\\p{N}]+/gu, ' ').trim();
  return norm ? norm.split(' ').slice(0, 12) : [];
}
function applySkillFilter() {
  const terms = skillQueryTerms(skillSearchQuery);
  const cards = Array.from(document.querySelectorAll('#skills-cards .skill-card'));
  const rows = Array.from(document.querySelectorAll('#skills-registry tbody tr[data-search]'));
  const total = Math.max(cards.length, rows.length);
  let shown = 0;
  for (const item of cards.concat(rows)) {
    const hay = item.dataset.search || '';
    const match = terms.every((t) => hay.includes(t));
    item.hidden = !match;
  }
  shown = cards.filter((c) => !c.hidden).length;
  const shownRows = rows.filter((r) => !r.hidden).length;
  const noneUsed = document.querySelector('#skills-cards .skill-none-used');
  if (noneUsed) noneUsed.hidden = terms.length > 0;
  const echo = skillSearchQuery.trim().slice(0, 40);
  const noMatch = document.getElementById('skills-no-match');
  if (noMatch) {
    noMatch.hidden = !(terms.length && shown === 0);
    noMatch.textContent = '';
    if (terms.length && shown === 0) {
      noMatch.appendChild(el('strong', null, 'No skills match \u201c' + echo + '\u201d. '));
      noMatch.appendChild(document.createTextNode('Try a shorter word, or clear the search to see every skill again. Nothing was removed \u2014 they are only hidden by the search.'));
    }
  }
  const noMatchAdv = document.getElementById('skills-no-match-adv');
  if (noMatchAdv) {
    noMatchAdv.hidden = !(terms.length && shownRows === 0);
    noMatchAdv.textContent = terms.length && shownRows === 0
      ? 'No skills match the filter \u201c' + echo + '\u201d. Clear it to see the full registry.'
      : '';
  }
  for (const sfx of ['', '-adv']) {
    const wrap = document.getElementById('skills-search-wrap' + sfx);
    if (wrap) wrap.hidden = total < SKILL_SEARCH_MIN;
    const input = document.getElementById('skills-search' + sfx);
    if (input && input.value !== skillSearchQuery) input.value = skillSearchQuery;
    const clear = document.getElementById('skills-search-clear' + sfx);
    if (clear) clear.hidden = !skillSearchQuery;
    const count = document.getElementById('skills-search-count' + sfx);
    const shownHere = sfx ? shownRows : shown;
    if (count) count.textContent = total < SKILL_SEARCH_MIN ? ''
      : terms.length
        ? 'Showing ' + shownHere + ' of ' + total + (total === 1 ? ' skill.' : ' skills.')
        : total + (total === 1 ? ' skill.' : ' skills.');
  }
}
for (const sfx of ['', '-adv']) {
  const input = document.getElementById('skills-search' + sfx);
  if (!input) continue;
  input.addEventListener('input', () => { skillSearchQuery = input.value.slice(0, 200); applySkillFilter(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && skillSearchQuery) { skillSearchQuery = ''; applySkillFilter(); }
  });
  const clear = document.getElementById('skills-search-clear' + sfx);
  if (clear) clear.addEventListener('click', () => {
    skillSearchQuery = '';
    applySkillFilter();
    input.focus();
  });
}

// Conversations search/filter: one shared query for the starter
// list and the advanced sessions table, matched client-side against
// the server-built search text (plain words only on starter rows).
// Revealed only when at least CONVERSATION_SEARCH_MIN conversations
// are loaded (PROVISIONAL, mirrors skills). Without a query the
// starter list shows the newest STARTER_CONVERSATIONS_SHOWN; a query
// searches every loaded conversation. Filtering covers the loaded
// (capped) set only — older conversations are labelled, not hidden
// silently.
const CONVERSATION_SEARCH_MIN = 7;
const STARTER_CONVERSATIONS_SHOWN = 6;
let conversationSearchQuery = '';
let conversationTotals = { loaded: 0, total: 0 };
function applyConversationFilter() {
  const terms = skillQueryTerms(conversationSearchQuery);
  const items = Array.from(document.querySelectorAll('#starter-conversations .conversation-list li[data-search]'));
  const rows = Array.from(document.querySelectorAll('#sessions tbody tr[data-search]'));
  const total = Math.max(items.length, rows.length, conversationTotals.loaded);
  const capped = conversationTotals.total > total;
  items.forEach((item, i) => {
    const hay = item.dataset.search || '';
    item.hidden = terms.length
      ? !terms.every((t) => hay.includes(t))
      : i >= STARTER_CONVERSATIONS_SHOWN;
  });
  for (const row of rows) {
    const hay = row.dataset.search || '';
    row.hidden = terms.length > 0 && !terms.every((t) => hay.includes(t));
  }
  const shown = items.filter((c) => !c.hidden).length;
  const shownRows = rows.filter((r) => !r.hidden).length;
  const echo = conversationSearchQuery.trim().slice(0, 40);
  const noMatch = document.getElementById('conversations-no-match');
  if (noMatch) {
    noMatch.hidden = !(terms.length && shown === 0);
    noMatch.textContent = '';
    if (terms.length && shown === 0) {
      noMatch.appendChild(el('strong', null, 'No conversations match \u201c' + echo + '\u201d. '));
      noMatch.appendChild(document.createTextNode('Try a shorter word, or clear the search to see your newest conversations again. Nothing was removed \u2014 they are only hidden by the search.'));
    }
  }
  const noMatchAdv = document.getElementById('conversations-no-match-adv');
  if (noMatchAdv) {
    noMatchAdv.hidden = !(terms.length && shownRows === 0);
    noMatchAdv.textContent = terms.length && shownRows === 0
      ? 'No sessions match the filter \u201c' + echo + '\u201d. Clear it to see every loaded session.'
      : '';
  }
  // If filtering hid the focused Read button, land focus on the
  // visible mode's search box instead of dropping it to the body.
  const active = document.activeElement;
  if (active && active !== document.body) {
    const hostItem = active.closest ? active.closest('li[data-search], tr[data-search]') : null;
    if (hostItem && hostItem.hidden) {
      const sfx = document.body.dataset.mode === 'advanced' ? '-adv' : '';
      const input = document.getElementById('conversations-search' + sfx);
      if (input) input.focus();
    }
  }
  for (const sfx of ['', '-adv']) {
    const wrap = document.getElementById('conversations-search-wrap' + sfx);
    if (wrap) wrap.hidden = total < CONVERSATION_SEARCH_MIN;
    const input = document.getElementById('conversations-search' + sfx);
    if (input && input.value !== conversationSearchQuery) input.value = conversationSearchQuery;
    const clear = document.getElementById('conversations-search-clear' + sfx);
    if (clear) clear.hidden = !conversationSearchQuery;
    const count = document.getElementById('conversations-search-count' + sfx);
    if (!count) continue;
    if (total < CONVERSATION_SEARCH_MIN) { count.textContent = ''; continue; }
    if (sfx) {
      count.textContent = (terms.length
        ? 'Showing ' + shownRows + ' of ' + total + ' loaded sessions.'
        : total + ' sessions loaded.')
        + (capped ? ' Search covers the newest ' + total + ' of ' + conversationTotals.total + ' sessions; older sessions are not searched.' : '');
    } else {
      count.textContent = (terms.length
        ? 'Showing ' + shown + ' of ' + total + (total === 1 ? ' conversation.' : ' conversations.')
        : 'Showing the newest ' + Math.min(STARTER_CONVERSATIONS_SHOWN, total) + ' of ' + total + ' conversations. Search looks through all ' + total + '.')
        + (capped ? ' There are older conversations too \u2014 search only looks through the newest ' + total + ' shown here.' : '');
    }
  }
}
for (const sfx of ['', '-adv']) {
  const input = document.getElementById('conversations-search' + sfx);
  if (!input) continue;
  input.addEventListener('input', () => { conversationSearchQuery = input.value.slice(0, 200); applyConversationFilter(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && conversationSearchQuery) { conversationSearchQuery = ''; applyConversationFilter(); }
  });
  const clear = document.getElementById('conversations-search-clear' + sfx);
  if (clear) clear.addEventListener('click', () => {
    conversationSearchQuery = '';
    applyConversationFilter();
    input.focus();
  });
}


// Read this skill: one shared viewer (starter plain words / advanced
// exact). Reading runs nothing and counts as no use; every server
// string lands via textContent — skill words are never HTML.
let skillShowReturnFocus = null;
async function openSkillShow(name, detail, opener) {
  const out = document.getElementById(detail ? 'skill-show-out-adv' : 'skill-show-out');
  if (!out) return;
  skillShowReturnFocus = opener || null;
  out.textContent = '';
  const panel = el('div', 'skill-show');
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', detail ? 'Skill detail' : 'Read this skill');
  panel.appendChild(el('p', 'skill-show-lede', detail ? 'Loading skill…' : 'Opening the skill…'));
  out.appendChild(panel);
  panel.scrollIntoView({ block: 'nearest' });
  let body = null;
  try {
    const r = await apiFetch('/api/skills/show', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name }) });
    body = await r.json().catch(() => null);
    if (!r.ok || !body || !body.ok) throw new Error('show failed');
  } catch {
    panel.textContent = '';
    panel.appendChild(el('p', 'skill-import-error', detail
      ? ((body && body.message) || 'Skill could not be loaded — ${BRAND.proseName} on this computer did not answer.')
      : ((body && body.plainMessage) || '${BRAND.proseName} could not open that skill. Nothing ran — try again, or reload the page.')));
    const close = el('button', 'btn btn-small', detail ? 'Close' : 'Close this');
    close.type = 'button';
    close.addEventListener('click', () => closeSkillShow(detail));
    panel.appendChild(close);
    close.focus();
    return;
  }
  panel.textContent = '';
  const heading = el('h4', null, detail ? body.name : ('Read: ' + (body.plainName || body.name)));
  heading.tabIndex = -1;
  panel.appendChild(heading);
  panel.appendChild(el('p', 'skill-show-lede', detail ? body.summary : body.plainSummary));
  const facts = el('ul', 'skill-import-facts');
  function fact(label, value, mono) {
    const li = el('li');
    li.appendChild(el('span', 'skill-import-fact-label', label));
    li.appendChild(el('span', 'skill-import-fact-value' + (mono ? ' mono' : ''), value));
    facts.appendChild(li);
  }
  if (detail) {
    fact('Description', body.description || '—');
    if (body.whenToUse) fact('When to use', body.whenToUse);
    fact('Source', body.source || '—');
    fact('Path', body.path || '—', true);
    fact('Body', body.bodyChars + ' chars · ' + body.bodyWords + ' words' + (body.bodyTruncated ? ' · shown to the 8,000-char injection cap' : ''));
    // Usage parity: exact total/last/surfaces, known surfaces only,
    // date only when ISO-shaped — hostile payload text never echoes.
    if (body.usageAvailable === false) fact('Usage', 'counts unavailable');
    else if (body.usage && Number.isSafeInteger(body.usage.total) && body.usage.total > 0) {
      const surfaces = ['cli', 'agent', 'slash', 'board']
        .filter((k) => body.usage.bySurface && Number.isSafeInteger(body.usage.bySurface[k]) && body.usage.bySurface[k] > 0)
        .map((k) => k + ' ' + body.usage.bySurface[k]).join(', ');
      const last = /^\\d{4}-\\d{2}-\\d{2}/.test(String(body.usage.lastAt || '')) ? String(body.usage.lastAt).slice(0, 10) : '';
      fact('Usage', body.usage.total + (last ? ' (last ' + last + (surfaces ? '; ' + surfaces : '') + ')' : (surfaces ? ' (' + surfaces + ')' : '')));
    } else fact('Usage', 'never yet — reading does not count');
    if (body.imported) fact('Provenance', 'imported (untrusted) from ' + body.imported.source + ' on ' + String(body.imported.importedAt || '').slice(0, 10) + (body.imported.editedAt ? '; edited by you on the Board ' + String(body.imported.editedAt).slice(0, 10) + ' (user-modified, not pristine)' : '') + ((body.imported.scripts || []).length ? '; scripts inert: ' + body.imported.scripts.join(', ') : ''));
    for (const t of ((body.imported && body.imported.tampered) || [])) fact('Tamper', t);
  } else {
    fact('What it does', body.plainDescription || 'A saved recipe ${BRAND.proseName} can follow.');
    if (body.plainWhenToUse) fact('Use it when', body.plainWhenToUse);
    fact('Where it lives', body.sourcePlain || 'a copy ${BRAND.proseName} already has');
    fact('Used so far', body.usagePlain || 'Usage counts are unavailable right now.');
    if (body.imported) fact('Where it came from', 'Imported by you from ' + (body.imported.plainSource || 'somewhere on this computer') + ' — ${BRAND.proseName} treats it as untrusted and never runs its scripts.');
    for (const t of ((body.imported && body.imported.plainTampered) || [])) fact('Heads up', t);
  }
  panel.appendChild(facts);
  if (body.privateFile) panel.appendChild(el('p', 'skill-warn', 'Careful: these instructions name a private file — settings or secrets. ' + (detail ? 'The exact words are below.' : 'Starter hides the exact place; Advanced mode shows the exact words.')));
  panel.appendChild(el('p', 'skill-import-meta', detail ? 'Exact SKILL.md body (what ${BRAND.proseName} follows when this skill is used):' : 'The instructions ${BRAND.proseName} would follow, in plain words:'));
  const pre = el('pre', 'skill-show-body' + (detail ? ' mono' : ''));
  pre.textContent = (detail ? body.body : body.plainBody) || (detail ? '(empty body)' : 'This skill has no instructions written yet.');
  pre.tabIndex = 0;
  pre.setAttribute('aria-label', detail ? 'Exact skill instructions' : 'Skill instructions in plain words');
  panel.appendChild(pre);
  if (body.bodyTruncated) panel.appendChild(el('p', 'skill-import-meta', detail
    ? 'Truncated at the 8,000-char injection cap — ${BRAND.proseName} follows this much and no more.'
    : 'Only the first part is shown — exactly as much as ${BRAND.proseName} would follow. The rest stays in the skill file.'));
  const actions = el('div', 'skill-show-actions');
  const use = el('button', 'btn btn-small btn-primary skill-use-btn', detail ? 'Use…' : 'Use this skill');
  use.type = 'button';
  use.setAttribute('aria-label', 'Use the ' + (body.plainName || body.name) + ' skill for your next request — nothing runs until you press Run');
  use.addEventListener('click', () => useSkill(body.name, body.plainName || body.name));
  actions.appendChild(use);
  const edit = el('button', 'btn btn-small skill-edit-btn', detail ? 'Edit…' : 'Edit this skill');
  edit.type = 'button';
  edit.setAttribute('aria-label', 'Edit the ' + (body.plainName || body.name) + ' skill — change its words, nothing runs');
  edit.addEventListener('click', () => openSkillEdit(body.name, detail, edit));
  actions.appendChild(edit);
  const close = el('button', 'btn btn-small', detail ? 'Close' : 'Close this');
  close.type = 'button';
  close.addEventListener('click', () => closeSkillShow(detail));
  actions.appendChild(close);
  panel.appendChild(actions);
  heading.focus();
}
function closeSkillShow(detail) {
  const out = document.getElementById(detail ? 'skill-show-out-adv' : 'skill-show-out');
  if (out) out.textContent = '';
  if (skillShowReturnFocus && skillShowReturnFocus.focus) skillShowReturnFocus.focus();
  skillShowReturnFocus = null;
}

// Edit this skill: one shared editor (starter plain words / advanced
// exact). The server locks bundled/compat/secret-bearing (starter)
// skills with plain guidance; editable fields are exact user words,
// landed via value/textContent only — never HTML. Unsaved edits arm
// the leave-guard and need a second, explicit discard press.
let skillEditReturnFocus = null;
let skillEditName = null;
function closeSkillEdit(detail) {
  const out = document.getElementById(detail ? 'skill-edit-out-adv' : 'skill-edit-out');
  if (out) out.textContent = '';
  const opener = skillEditReturnFocus;
  skillEditReturnFocus = null;
  if (opener && document.contains(opener) && opener.focus) { opener.focus(); return; }
  // Opener was re-rendered away (save refreshes the cards): land on
  // the refreshed Edit button for the same skill, else the heading.
  if (skillEditName) {
    const scope = detail ? '#skills-registry .skill-edit-btn' : '#skills-cards .skill-edit-btn';
    const fresh = Array.from(document.querySelectorAll(scope))
      .find((b) => (b.getAttribute('aria-label') || '').includes(skillEditName));
    if (fresh) { fresh.focus(); return; }
  }
  const head = document.getElementById(detail ? 'skills-section' : 'skills-heading');
  if (head) { head.tabIndex = -1; head.focus(); }
}
async function openSkillEdit(name, detail, opener) {
  const out = document.getElementById(detail ? 'skill-edit-out-adv' : 'skill-edit-out');
  if (!out) return;
  skillEditReturnFocus = opener || null;
  skillEditName = name;
  out.textContent = '';
  const panel = el('div', 'skill-show skill-edit');
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', detail ? 'Edit skill' : 'Edit this skill');
  panel.appendChild(el('p', 'skill-show-lede', detail ? 'Loading skill…' : 'Opening the skill…'));
  out.appendChild(panel);
  panel.scrollIntoView({ block: 'nearest' });
  let body = null;
  try {
    const r = await apiFetch('/api/skills/edit/load', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name, mode: detail ? 'advanced' : 'starter' }) });
    body = await r.json().catch(() => null);
    if (!r.ok || !body || !body.ok) throw new Error('edit load failed');
  } catch {
    panel.textContent = '';
    panel.appendChild(el('p', 'skill-import-error', detail
      ? ((body && body.message) || 'Skill could not be loaded for editing — ${BRAND.proseName} on this computer did not answer. Nothing was changed.')
      : ((body && body.plainMessage) || '${BRAND.proseName} could not open that skill for editing. Nothing was changed — try again, or reload the page.')));
    const close = el('button', 'btn btn-small', detail ? 'Close' : 'Close this');
    close.type = 'button';
    close.addEventListener('click', () => closeSkillEdit(detail));
    panel.appendChild(close);
    close.focus();
    return;
  }
  skillEditName = detail ? body.name : (body.plainName || body.name);
  panel.textContent = '';
  const heading = el('h4', null, detail ? 'Edit: ' + body.name : 'Edit: ' + (body.plainName || body.name));
  heading.tabIndex = -1;
  panel.appendChild(heading);
  panel.appendChild(el('p', 'skill-show-lede', detail ? body.summary : body.plainSummary));
  if (!body.editable) {
    panel.appendChild(el('p', 'skill-warn', detail ? (body.lockReason || body.summary) : (body.plainLockReason || body.plainSummary)));
    if (body.plainDescription) panel.appendChild(el('p', 'skill-import-meta', detail ? (body.description || body.plainDescription) : body.plainDescription));
    const actions = el('div', 'skill-show-actions');
    if (body.source === 'bundled') {
      const make = el('button', 'btn btn-small btn-primary', detail ? 'Make your own copy…' : 'Make your own skill');
      make.type = 'button';
      make.setAttribute('aria-label', 'Make your own skill with the same name to cover the built-in one');
      make.addEventListener('click', () => {
        closeSkillEdit(detail);
        const form = document.getElementById(detail ? 'skill-new-adv' : 'skill-new');
        if (form) form.scrollIntoView();
        const title = document.getElementById(detail ? 'skill-new-title-adv' : 'skill-new-title');
        if (title) { title.value = body.plainName || body.name; title.focus(); }
      });
      actions.appendChild(make);
    }
    const close = el('button', 'btn btn-small', detail ? 'Close' : 'Close this');
    close.type = 'button';
    close.addEventListener('click', () => closeSkillEdit(detail));
    actions.appendChild(close);
    panel.appendChild(actions);
    heading.focus();
    return;
  }
  if (body.imported) panel.appendChild(el('p', 'skill-import-meta', detail
    ? 'Imported (untrusted) from ' + body.imported.source + ' on ' + String(body.imported.importedAt || '').slice(0, 10) + ' — saving marks it user-modified; the changed-since-import flag stays honest.'
    : 'You imported this skill from ' + (body.imported.plainSource || 'somewhere on this computer') + '. Saving marks it as changed by you since import — ${BRAND.proseName} will not pretend it is still the untouched imported copy.'));
  if (body.hasSecret) panel.appendChild(el('p', 'skill-warn', 'Careful: this text looks like it contains a secret. You may keep those exact words or remove them, but ${BRAND.proseName} will not save a new secret into a skill.'));
  if (body.problem) panel.appendChild(el('p', 'skill-warn', detail ? 'Discovery currently refuses this copy: ' + body.problem : '${BRAND.proseName} cannot use this skill as it stands — fixing the words below can repair it.'));
  const sfx = detail ? '-adv' : '';
  function field(labelText, help, id, value, area) {
    const label = el('label', 'skill-import-field');
    label.htmlFor = id;
    label.appendChild(document.createTextNode(labelText));
    const helpEl = el('span', 'input-help', help);
    label.appendChild(helpEl);
    panel.appendChild(label);
    const input = document.createElement(area ? 'textarea' : 'input');
    if (!area) input.type = 'text';
    input.id = id;
    input.value = value || '';
    input.maxLength = area ? 8000 : 240;
    if (area) { input.rows = 9; input.spellcheck = false; }
    input.setAttribute('aria-label', labelText);
    panel.appendChild(input);
    guardField(input);
    markGuardSaved(input);
    return input;
  }
  const descEl = field(detail ? 'Description' : 'What does it do?', detail ? 'One line, shown on the card (240 chars).' : 'One line — this is what you see on its card.', 'skill-edit-description' + sfx, body.description, false);
  const whenEl = field(detail ? 'When to use (optional)' : 'When should ${BRAND.proseName} use it? (optional)', detail ? 'Trigger hint (240 chars). Clear it to remove.' : 'The situation that should trigger it. Clear it to remove.', 'skill-edit-when' + sfx, body.whenToUse || '', false);
  const instrEl = field(detail ? 'Instructions (SKILL.md body)' : 'Instructions for ${BRAND.proseName}', detail ? 'Exact body, 8,000-char injection cap. Name is fixed; unknown frontmatter is preserved.' : 'The steps ${BRAND.proseName} follows, in your own words. The name stays the same.', 'skill-edit-instructions' + sfx, body.instructions, true);
  const status = el('p', 'skill-import-meta', detail ? 'Path: ' + body.path + ' · base sha256 ' + String(body.baseSha256 || '').slice(0, 12) + '… · save refuses if the file changed on disk.' : 'Saving runs nothing and counts as no use. If the skill changes on this computer while you edit, ${BRAND.proseName} will refuse rather than overwrite unseen words.');
  if (detail) status.classList.add('mono');
  panel.appendChild(status);
  const actions = el('div', 'skill-show-actions');
  const save = el('button', 'btn btn-small btn-primary skill-edit-save-btn', detail ? 'Save changes' : 'Save my changes');
  save.type = 'button';
  save.setAttribute('aria-label', 'Save changes to the ' + (body.plainName || body.name) + ' skill');
  const cancel = el('button', 'btn btn-small', detail ? 'Cancel' : 'Cancel — keep the old words');
  cancel.type = 'button';
  actions.appendChild(save);
  actions.appendChild(cancel);
  panel.appendChild(actions);
  const loaded = { description: descEl.value, whenToUse: whenEl.value, instructions: instrEl.value };
  const dirty = () => descEl.value !== loaded.description || whenEl.value !== loaded.whenToUse || instrEl.value !== loaded.instructions;
  let discardArmed = false;
  function tryCancel() {
    if (dirty() && !discardArmed) {
      discardArmed = true;
      cancel.textContent = detail ? 'Discard unsaved changes?' : 'Throw away my changes?';
      status.textContent = detail ? 'Unsaved changes — press Discard again to drop them, or Save.' : 'You have unsaved changes. Press that button again to throw them away, or save them first.';
      cancel.focus();
      return;
    }
    for (const f of [descEl, whenEl, instrEl]) markGuardSaved(f);
    closeSkillEdit(detail);
  }
  cancel.addEventListener('click', tryCancel);
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') tryCancel(); });
  save.addEventListener('click', async () => {
    save.disabled = true;
    status.textContent = detail ? 'Saving…' : 'Saving your changes…';
    let result = null;
    try {
      const r = await apiFetch('/api/skills/edit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: body.name, mode: detail ? 'advanced' : 'starter', baseSha256: body.baseSha256, description: descEl.value.trim(), whenToUse: whenEl.value.trim(), instructions: instrEl.value.trim() }) });
      result = await r.json().catch(() => null);
      if (!r.ok || !result || !result.ok || !result.result) throw new Error('edit save failed');
    } catch {
      save.disabled = false;
      status.textContent = '';
      const err = el('p', 'skill-import-error', detail
        ? ((result && result.message) || 'Save failed — ${BRAND.proseName} on this computer did not answer. Your words are still here; nothing was changed.')
        : ((result && result.plainMessage) || '${BRAND.proseName} could not save that skill. Your words are still here and nothing was changed — try again.'));
      panel.appendChild(err);
      save.focus();
      return;
    }
    for (const f of [descEl, whenEl, instrEl]) markGuardSaved(f);
    // Refresh cards/registry BEFORE showing Saved: a Close press
    // during the refresh would focus a button the refresh then
    // re-renders away, dropping focus to BODY.
    await loadSkills();
    panel.textContent = '';
    const doneHead = el('h4', null, detail ? 'Saved: ' + result.result.name : 'Saved: ' + (result.result.plainName || result.result.name));
    doneHead.tabIndex = -1;
    panel.appendChild(doneHead);
    panel.appendChild(el('p', 'skill-import-result', detail ? result.result.message : (result.result.plainMessage || result.result.message)));
    if (detail) panel.appendChild(el('p', 'skill-import-meta', 'Path: ' + result.result.path + ' · sha256 ' + result.result.sha256));
    const doneActions = el('div', 'skill-show-actions');
    const read = el('button', 'btn btn-small skill-read-btn', detail ? 'Read…' : 'Read this skill');
    read.type = 'button';
    read.addEventListener('click', () => openSkillShow(result.result.name, detail, read));
    doneActions.appendChild(read);
    const close = el('button', 'btn btn-small', detail ? 'Close' : 'Close this');
    close.type = 'button';
    close.addEventListener('click', () => closeSkillEdit(detail));
    doneActions.appendChild(close);
    panel.appendChild(doneActions);
    doneHead.focus();
  });
  heading.focus();
}

// Skills: friendly cards in starter, full registry in advanced.
async function loadSkills() {
  const cards = document.getElementById('skills-cards');
  const registry = document.getElementById('skills-registry');
  try {
    const r = await apiFetch('/api/skills');
    const body = await r.json().catch(() => ({}));
    const skills = Array.isArray(body.skills) ? body.skills : [];
    if (!skills.length) {
      cards.textContent = '';
      const li = el('li', 'teaching-empty');
      li.appendChild(el('strong', null, 'No skills installed yet. '));
      li.appendChild(document.createTextNode('That is fine — describe the job above and ${BRAND.proseName} will still do it. Skills simply give ${BRAND.proseName} saved know-how for jobs you repeat.'));
      cards.appendChild(li);
      registry.textContent = '';
      registry.appendChild(el('p', 'empty', body.error ? 'Skills unavailable: ' + body.error : 'No skills found (bundled, user, or project).'));
      applySkillFilter();
      return;
    }
    cards.textContent = '';
    let anyUsed = false;
    for (const s of skills) {
      const li = el('li', 'skill-card');
      li.dataset.search = s.plainSearchText || '';
      li.appendChild(el('h4', null, s.plainName || s.name));
      li.appendChild(el('p', null, s.plainDescription || s.description || 'A saved recipe ${BRAND.proseName} can follow.'));
      if (s.privateFile) li.appendChild(el('p', 'skill-warn', 'Careful: its description names a private file — settings or secrets. Advanced mode shows the exact words.'));
      const sourceWords = { bundled: 'Built into ${BRAND.proseName}', user: 'Your skill', project: "This project's skill" };
      const compatFolders = ['.agents', '.claude', '.codex', '.cursor'];
      li.appendChild(el('p', 'skill-source', s.source === 'user' && compatFolders.includes(s.compat)
        ? "From another tool's skills folder (~/" + s.compat + "/skills) — ${BRAND.proseName} reads it there but does not own it"
        : s.source === 'user' && s.compat
          ? "From another tool's skills folder — ${BRAND.proseName} reads it there but does not own it"
          : sourceWords[s.source] || 'A skill'));
      if (s.imported) {
        li.appendChild(el('p', 'skill-meta', 'Imported by you from ' + (s.imported.plainSource || 'somewhere on this computer') + ' — ${BRAND.proseName} treats it as untrusted and never runs its scripts.'));
        if (s.imported.privateFile) li.appendChild(el('p', 'skill-warn', 'Careful: it came from a private file — settings or secrets. Advanced mode shows the exact place.'));
        for (const t of (s.imported.plainTampered || [])) li.appendChild(el('p', 'skill-warn', 'Heads up: ' + t));
      }
      if (s.usage && s.usage.total > 0) {
        anyUsed = true;
        li.appendChild(el('p', 'skill-meta', 'Used ' + s.usage.total + (s.usage.total === 1 ? ' time' : ' times') + ' so far.'));
      }
      const read = el('button', 'btn btn-small skill-read-btn', 'Read this skill');
      read.type = 'button';
      read.setAttribute('aria-label', 'Read the ' + (s.plainName || s.name) + ' skill — see the exact instructions ${BRAND.proseName} would follow, nothing runs');
      read.addEventListener('click', () => openSkillShow(s.name, false, read));
      li.appendChild(read);
      const edit = el('button', 'btn btn-small skill-edit-btn', 'Edit this skill');
      edit.type = 'button';
      edit.setAttribute('aria-label', 'Edit the ' + (s.plainName || s.name) + ' skill — change its words, nothing runs');
      edit.addEventListener('click', () => openSkillEdit(s.name, false, edit));
      li.appendChild(edit);
      const use = el('button', 'btn btn-small skill-use-btn', 'Use this skill');
      use.type = 'button';
      use.setAttribute('aria-label', 'Use the ' + (s.plainName || s.name) + ' skill for your next request — nothing runs until you press Run');
      use.addEventListener('click', () => useSkill(s.name, s.plainName || s.name));
      li.appendChild(use);
      if (s.source === 'user' || s.source === 'project') {
        const rm = el('button', 'btn btn-small skill-remove-btn', 'Remove…');
        rm.type = 'button';
        rm.setAttribute('aria-label', 'Remove the skill ' + (s.plainName || s.name) + ' — ${BRAND.proseName} shows exactly what would go first, nothing is removed yet');
        rm.addEventListener('click', () => openSkillRemove(s.name, s.source, false, rm));
        li.appendChild(rm);
      } else {
        li.appendChild(el('p', 'skill-meta', 'Built into ${BRAND.proseName} — it cannot be removed. Edit this skill explains how to make your own copy to change it.'));
      }
      cards.appendChild(li);
    }
    if (!anyUsed) {
      const li = el('li', 'teaching-empty skill-none-used');
      li.appendChild(el('strong', null, 'None used yet — that is normal. '));
      li.appendChild(document.createTextNode('When you or ${BRAND.proseName} actually run a skill, its real count appears on its card. ${BRAND.proseName} counts only real runs, never guesses.'));
      cards.appendChild(li);
    }
    const noMatch = el('li', 'teaching-empty');
    noMatch.id = 'skills-no-match';
    noMatch.hidden = true;
    cards.appendChild(noMatch);
    registry.textContent = '';
    const table = el('table');
    const thead = el('thead'); const htr = el('tr');
    for (const h of ['Skill', 'What it does', 'Source', 'Uses', 'Provenance', 'Path', 'Read', 'Edit', 'Use', 'Remove']) htr.appendChild(el('th', null, h));
    thead.appendChild(htr); table.appendChild(thead);
    const tbody = el('tbody');
    for (const s of skills) {
      const tr = el('tr');
      tr.dataset.search = s.searchText || '';
      tr.appendChild(el('td', 'mono', s.name));
      tr.appendChild(el('td', null, s.description || '—'));
      tr.appendChild(el('td', null, s.source || '—'));
      const u = s.usage;
      tr.appendChild(el('td', null, u && u.total > 0
        ? u.total + ' (last ' + String(u.lastAt || '').slice(0, 10) + '; ' + Object.keys(u.bySurface || {}).map((k) => k + ' ' + u.bySurface[k]).join(', ') + ')'
        : 'never yet'));
      const prov = el('td', null, s.imported
        ? 'imported (untrusted) from ' + s.imported.source + (s.imported.finalUrl && s.imported.finalUrl !== s.imported.source ? ' (final: ' + s.imported.finalUrl + ')' : '') + ' on ' + String(s.imported.importedAt || '').slice(0, 10) + ((s.imported.scripts || []).length ? '; scripts inert: ' + s.imported.scripts.join(', ') : '')
        : '—');
      for (const t of ((s.imported && s.imported.tampered) || [])) {
        prov.appendChild(document.createElement('br'));
        prov.appendChild(el('span', 'skill-warn', t));
      }
      tr.appendChild(prov);
      tr.appendChild(el('td', 'mono', s.path || '—'));
      const readCell = el('td');
      const readBtn = el('button', 'btn btn-small skill-read-btn', 'Read…');
      readBtn.type = 'button';
      readBtn.setAttribute('aria-label', 'Read the ' + s.name + ' skill — exact SKILL.md body, provenance and path, nothing runs');
      readBtn.addEventListener('click', () => openSkillShow(s.name, true, readBtn));
      readCell.appendChild(readBtn);
      tr.appendChild(readCell);
      const editCell = el('td');
      const editBtn = el('button', 'btn btn-small skill-edit-btn', 'Edit…');
      editBtn.type = 'button';
      editBtn.setAttribute('aria-label', 'Edit the ' + s.name + ' skill — exact fields, name fixed, nothing runs');
      editBtn.addEventListener('click', () => openSkillEdit(s.name, true, editBtn));
      editCell.appendChild(editBtn);
      tr.appendChild(editCell);
      const useCell = el('td');
      const useBtn = el('button', 'btn btn-small skill-use-btn', 'Use…');
      useBtn.type = 'button';
      useBtn.setAttribute('aria-label', 'Use the ' + s.name + ' skill — arms it in the Starter composer, nothing runs until Run');
      useBtn.addEventListener('click', () => useSkill(s.name, s.plainName || s.name));
      useCell.appendChild(useBtn);
      tr.appendChild(useCell);
      const rmCell = el('td');
      if (s.source === 'user' || s.source === 'project') {
        const rm = el('button', 'btn btn-small skill-remove-btn', 'Remove…');
        rm.type = 'button';
        rm.setAttribute('aria-label', 'Remove the ' + s.source + ' skill ' + s.name + ' — preview first, nothing removed yet');
        rm.addEventListener('click', () => openSkillRemove(s.name, s.source, true, rm));
        rmCell.appendChild(rm);
      } else {
        rmCell.appendChild(el('span', 'skill-meta', 'built-in'));
      }
      tr.appendChild(rmCell);
      // Narrow stacked rows name each field from data-label (the
      // header row is visually hidden there); action cells wrap
      // under their own skill instead of scrolling off-screen.
      const cellLabels = ['Skill', 'What it does', 'Source', 'Uses', 'Provenance', 'Path', 'Read', 'Edit', 'Use', 'Remove'];
      Array.from(tr.children).forEach((td, i) => {
        td.dataset.label = cellLabels[i] || '';
        if (i >= 6) td.classList.add('skill-action-cell');
      });
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    registry.appendChild(table);
    const noMatchAdv = el('p', 'empty');
    noMatchAdv.id = 'skills-no-match-adv';
    noMatchAdv.hidden = true;
    registry.appendChild(noMatchAdv);
    registry.appendChild(el('p', 'note', 'Uses are real counts from ~/.ra/skill-usage.jsonl (CLI run, agent SKILL tool, slash/TUI invocation, Board Use this skill + Run; listing or arming the composer chip is not a use). Imported skills are untrusted: scripts install inert and ${BRAND.proseName} never runs them.'));
    applySkillFilter();
  } catch {
    cards.textContent = '';
    const li = el('li', 'teaching-empty');
    li.appendChild(el('strong', null, 'Skills could not be loaded. '));
    li.appendChild(document.createTextNode('${BRAND.proseName} on this computer did not answer. Everything above still works; reload the page to try again.'));
    cards.appendChild(li);
    registry.textContent = '';
    registry.appendChild(el('p', 'empty', 'Skills unavailable (request failed).'));
    applySkillFilter();
  }
}
loadSkills();

// Add a skill: paste/link -> preview in plain words -> one-time
// approval installs exactly the previewed bytes. Starter and advanced
// share this factory; advanced adds raw fields. All server text lands
// via textContent — pasted skill words are never injected as HTML.
function initSkillImport(sfx, detail) {
  const panel = document.getElementById('skill-import' + sfx);
  if (!panel) return;
  const textEl = document.getElementById('skill-import-text' + sfx);
  const urlEl = document.getElementById('skill-import-url' + sfx);
  const targetEl = document.getElementById('skill-import-target' + sfx);
  const previewBtn = document.getElementById('skill-import-preview-btn' + sfx);
  const out = document.getElementById('skill-import-out' + sfx);
  const pasteWrap = document.getElementById('skill-import-paste-wrap' + sfx);
  const urlWrap = document.getElementById('skill-import-url-wrap' + sfx);
  const radios = Array.from(panel.querySelectorAll('input[name="skill-import-kind' + sfx + '"]'));
  let token = null;
  let lastInput = null;
  function kind() { const r = radios.find((x) => x.checked); return r ? r.value : 'paste'; }
  function syncKind() {
    const k = kind();
    pasteWrap.hidden = k !== 'paste';
    urlWrap.hidden = k !== 'url';
  }
  function clearOut(message, cls) {
    out.textContent = '';
    if (message) out.appendChild(el('p', cls || 'skill-import-result', message));
  }
  function denyQuiet() {
    if (!token) return;
    const t = token; token = null;
    apiFetch('/api/skills/import/deny', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: t }) }).catch(() => {});
  }
  // Editing after a preview cancels that preview: what you add must
  // always be what the preview showed.
  function invalidate() {
    if (!token && !out.firstChild) return;
    denyQuiet();
    lastInput = null;
    clearOut(detail ? 'Input changed — preview again before confirming. Nothing was installed.' : 'You changed the words, so that check no longer counts. Press Check it first again when you are ready — nothing was added.', 'skill-import-meta');
  }
  for (const r of radios) r.addEventListener('change', () => { syncKind(); invalidate(); });
  textEl.addEventListener('input', invalidate);
  urlEl.addEventListener('input', invalidate);
  targetEl.addEventListener('change', invalidate);
  syncKind();
  function fact(list, label, value, mono) {
    const li = el('li');
    li.appendChild(el('span', 'skill-import-fact-label', label));
    li.appendChild(el('span', 'skill-import-fact-value' + (mono ? ' mono' : ''), value));
    list.appendChild(li);
  }
  function showError(body, fallback) {
    out.textContent = '';
    out.appendChild(el('p', 'skill-import-error', (body && body.message) || fallback));
    if (detail && body && body.detail) out.appendChild(el('p', 'skill-import-meta', body.detail));
    previewBtn.focus();
  }
  async function preview(force) {
    const k = kind();
    const input = { kind: k, target: targetEl.value, force: Boolean(force) };
    if (k === 'paste') input.text = textEl.value; else input.url = urlEl.value.trim();
    if (k === 'paste' && !input.text.trim()) {
      clearOut('Paste the whole SKILL.md text first, then press Check it first. Nothing was added.', 'skill-import-error');
      textEl.focus(); return;
    }
    if (k === 'url' && !input.url) {
      clearOut('Paste a link to a SKILL.md file first, then press Check it first. Nothing was added.', 'skill-import-error');
      urlEl.focus(); return;
    }
    denyQuiet();
    previewBtn.disabled = true;
    clearOut(detail ? 'Validating and hashing…' : 'Checking it over…', 'skill-import-meta');
    try {
      const r = await apiFetch('/api/skills/import/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok || !body.preview) { showError(body, 'That skill could not be checked. Nothing was added.'); return; }
      lastInput = input;
      token = body.token || null;
      renderPreview(body.preview, body.expiresAt);
    } catch {
      showError(null, 'Could not reach ${BRAND.proseName} on this computer, so nothing was checked and nothing was added. Check that ${BRAND.proseName} is still running, then try again.');
    } finally {
      previewBtn.disabled = false;
    }
  }
  function renderPreview(p, expiresAt) {
    out.textContent = '';
    const card = el('div', 'skill-import-preview');
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', detail ? 'Skill import preview' : 'What would be added');
    const head = el('h5', null, detail ? 'Import preview — ' + p.name : 'Here is what would be added');
    head.tabIndex = -1;
    card.appendChild(head);
    card.appendChild(el('p', 'skill-import-summary', detail ? p.summary : (p.plainSummary || p.summary)));
    const facts = el('ul', 'skill-import-facts');
    fact(facts, detail ? 'Name' : 'Skill name', detail ? p.name : (p.plainName || p.name), detail);
    fact(facts, detail ? 'Description' : 'What it does', (detail ? p.description : p.plainDescription) || '—');
    if (detail ? p.whenToUse : p.plainWhenToUse) fact(facts, detail ? 'When to use' : 'Use it when', detail ? p.whenToUse : p.plainWhenToUse);
    fact(facts, detail ? 'Source' : 'Came from', detail ? (p.sourceUrl || p.sourcePlain) : p.sourcePlain, detail);
    if (detail && p.finalUrl && p.finalUrl !== p.sourceUrl) fact(facts, 'Final URL', p.finalUrl, true);
    if (detail) fact(facts, 'sha256', p.sha256, true);
    else fact(facts, 'Fingerprint', p.sha256Short + ' — a short code for the exact words checked');
    if (detail) fact(facts, 'Bytes', String(p.bytes), true);
    fact(facts, detail ? 'Target' : 'Goes to', detail ? p.target + ' · ' + p.targetDir : p.targetPlain, detail);
    if (detail) fact(facts, 'Scripts', 'none — single SKILL.md only', true);
    if (detail && p.secretCount) fact(facts, 'Secrets hidden', String(p.secretCount) + ' secret-looking value(s) redacted in this preview', true);
    if (detail && expiresAt) fact(facts, 'Token expires', new Date(expiresAt).toLocaleTimeString(), true);
    card.appendChild(facts);
    const bodyShown = detail ? p.bodyPreview : p.plainBodyPreview;
    if (bodyShown) {
      card.appendChild(el('p', 'skill-import-meta', detail ? 'Body preview (redacted, capped):' : 'The instructions themselves start like this:'));
      card.appendChild(el('pre', 'skill-import-body', bodyShown + (p.bodyTruncated ? '\\n… (more below the fold — the whole file was checked)' : '')));
    }
    if (!detail && p.privateFile) card.appendChild(el('p', 'skill-warn', 'Careful: this skill names a private file — settings or secrets. The exact words are in advanced mode; think before adding it.'));
    const warningsShown = detail ? p.warnings : p.plainWarnings;
    if (warningsShown && warningsShown.length) {
      const warn = el('div', 'skill-import-warnings');
      for (const w of warningsShown) warn.appendChild(el('p', null, w));
      card.appendChild(warn);
    }
    const actions = el('div', 'composer-actions');
    if (p.requiresForce && p.collision) {
      const label = el('label', 'skill-import-replace');
      const box = el('input');
      box.type = 'checkbox';
      box.id = 'skill-import-replace' + sfx;
      box.setAttribute('aria-label', 'Yes, ' + p.collision.replacesPlain);
      label.appendChild(box);
      label.appendChild(el('span', null, 'Yes, ' + p.collision.replacesPlain + '. I understand the existing one will no longer be the one ${BRAND.proseName} uses' + (detail && p.collision.kind === 'existing' ? ' (' + p.collision.path + ')' : '') + '.'));
      card.appendChild(label);
      const cont = el('button', 'btn btn-primary', detail ? 'Continue with force' : 'Continue — show me the final check');
      cont.type = 'button';
      cont.disabled = true;
      box.addEventListener('change', () => { cont.disabled = !box.checked; });
      cont.addEventListener('click', () => { if (box.checked) preview(true); });
      const cancel = el('button', 'btn', detail ? 'Cancel' : 'Cancel — add nothing');
      cancel.type = 'button';
      cancel.addEventListener('click', () => { clearOut('Okay — nothing was added. The existing skill stays exactly as it is.'); previewBtn.focus(); });
      actions.appendChild(cont);
      actions.appendChild(cancel);
    } else {
      const yes = el('button', 'btn btn-primary', detail ? 'Confirm import' : 'Yes, add this skill');
      yes.type = 'button';
      yes.setAttribute('aria-label', detail ? 'Confirm import of ' + p.name : 'Yes, add the skill ' + (p.plainName || p.name));
      yes.addEventListener('click', confirmAdd);
      const cancel = el('button', 'btn', detail ? 'Deny' : 'Cancel — add nothing');
      cancel.type = 'button';
      cancel.addEventListener('click', async () => {
        const t = token; token = null;
        if (t) { try { await apiFetch('/api/skills/import/deny', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: t }) }); } catch { /* approval expires on its own */ } }
        clearOut('Okay — nothing was added.');
        previewBtn.focus();
      });
      actions.appendChild(yes);
      actions.appendChild(cancel);
    }
    card.appendChild(actions);
    out.appendChild(card);
    head.focus();
  }
  async function confirmAdd() {
    const t = token; token = null;
    if (!t) { showError(null, 'That check is no longer waiting. Press Check it first again — nothing was added.'); return; }
    clearOut(detail ? 'Installing the previewed bytes…' : 'Adding it…', 'skill-import-meta');
    try {
      const r = await apiFetch('/api/skills/import/confirm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: t }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok || !body.result) { showError(body, 'That skill was not added. Nothing was changed.'); return; }
      // Installed: the pasted words/link are saved as the skill, so
      // the leave-guard stands down for these fields.
      markGuardSaved(textEl);
      markGuardSaved(urlEl);
      out.textContent = '';
      const done = el('p', 'skill-import-result', detail ? body.result.message : (body.result.plainMessage || body.result.message));
      done.tabIndex = -1;
      out.appendChild(done);
      if (detail) out.appendChild(el('p', 'skill-import-meta', 'Installed: ' + body.result.installedPath + ' · source: ' + body.result.source));
      for (const w of ((detail ? body.result.warnings : body.result.plainWarnings) || [])) out.appendChild(el('p', 'skill-import-meta', w));
      if (!detail && body.result.privateFile) out.appendChild(el('p', 'skill-warn', 'Careful: a note above names a private file — settings or secrets. Advanced mode shows the exact place.'));
      loadSkills();
      done.focus();
    } catch {
      showError(null, 'The connection to ${BRAND.proseName} on this computer dropped while adding, so this page cannot say whether it finished. Look at the skill list above — if it is there, it was added; if not, check it again.');
    }
  }
  previewBtn.addEventListener('click', () => preview(false));
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && token) {
      denyQuiet();
      clearOut('Okay — nothing was added.');
      previewBtn.focus();
    }
  });
}
initSkillImport('', false);
initSkillImport('-adv', true);


// Make your own skill: plain-words form -> preview (derived name,
// shadow/hidden stated, secrets refused) -> one-time approval writes
// exactly the previewed SKILL.md to personal skills. Starter and
// advanced share this factory; advanced adds raw fields. All server
// text lands via textContent — typed words are never injected as HTML.
function initSkillNew(sfx, detail) {
  const panel = document.getElementById('skill-new' + sfx);
  if (!panel) return;
  const titleEl = document.getElementById('skill-new-title' + sfx);
  const descEl = document.getElementById('skill-new-description' + sfx);
  const whenEl = document.getElementById('skill-new-when' + sfx);
  const instrEl = document.getElementById('skill-new-instructions' + sfx);
  const previewBtn = document.getElementById('skill-new-preview-btn' + sfx);
  const out = document.getElementById('skill-new-out' + sfx);
  let token = null;
  function clearOut(message, cls) {
    out.textContent = '';
    if (message) out.appendChild(el('p', cls || 'skill-import-result', message));
  }
  function denyQuiet() {
    if (!token) return;
    const t = token; token = null;
    apiFetch('/api/skills/new/deny', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: t }) }).catch(() => {});
  }
  // Editing after a preview cancels that preview: what you create
  // must always be what the preview showed.
  function invalidate() {
    if (!token && !out.firstChild) return;
    denyQuiet();
    clearOut(detail ? 'Input changed — preview again before confirming. Nothing was created.' : 'You changed the words, so that check no longer counts. Press Check it first again when you are ready — nothing was created.', 'skill-import-meta');
  }
  for (const field of [titleEl, descEl, whenEl, instrEl]) field.addEventListener('input', invalidate);
  function fact(list, label, value, mono) {
    const li = el('li');
    li.appendChild(el('span', 'skill-import-fact-label', label));
    li.appendChild(el('span', 'skill-import-fact-value' + (mono ? ' mono' : ''), value));
    list.appendChild(li);
  }
  function showError(body, fallback) {
    out.textContent = '';
    out.appendChild(el('p', 'skill-import-error', (body && body.message) || fallback));
    if (detail && body && body.detail) out.appendChild(el('p', 'skill-import-meta', body.detail));
    previewBtn.focus();
  }
  async function preview() {
    const input = {
      title: titleEl.value.trim(),
      description: descEl.value.trim(),
      whenToUse: whenEl.value.trim(),
      instructions: instrEl.value.trim(),
    };
    if (!input.title) { clearOut('Give the skill a name first — a few plain words. Nothing was created.', 'skill-import-error'); titleEl.focus(); return; }
    if (!input.description) { clearOut('Say what the skill does in one line — that line goes on its card. Nothing was created.', 'skill-import-error'); descEl.focus(); return; }
    if (!input.instructions) { clearOut('Write the instructions ${BRAND.proseName} should follow — the steps, in your own words. Nothing was created.', 'skill-import-error'); instrEl.focus(); return; }
    denyQuiet();
    previewBtn.disabled = true;
    clearOut(detail ? 'Validating and hashing…' : 'Checking it over…', 'skill-import-meta');
    try {
      const r = await apiFetch('/api/skills/new/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok || !body.preview) { showError(body, 'That skill could not be checked. Nothing was created.'); return; }
      token = body.token;
      renderPreview(body.preview, body.expiresAt);
    } catch {
      showError(null, 'Could not reach ${BRAND.proseName} on this computer, so nothing was checked and nothing was created. Check that ${BRAND.proseName} is still running, then try again.');
    } finally {
      previewBtn.disabled = false;
    }
  }
  function renderPreview(p, expiresAt) {
    out.textContent = '';
    const card = el('div', 'skill-import-preview');
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', detail ? 'New skill preview' : 'What would be created');
    const head = el('h5', null, detail ? 'New skill preview — ' + p.name : 'Here is what would be created');
    head.tabIndex = -1;
    card.appendChild(head);
    card.appendChild(el('p', 'skill-import-summary', detail ? p.summary : (p.plainSummary || p.summary)));
    const facts = el('ul', 'skill-import-facts');
    fact(facts, detail ? 'Name' : 'Skill name', detail ? p.name : (p.plainName || p.name), detail);
    fact(facts, detail ? 'Description' : 'What it does', p.description || '—');
    if (p.whenToUse) fact(facts, detail ? 'When to use' : 'Use it when', p.whenToUse);
    fact(facts, detail ? 'Target' : 'Lives', detail ? p.targetPath : p.livesPlain, detail);
    if (detail) fact(facts, 'sha256', p.sha256, true);
    else fact(facts, 'Fingerprint', p.sha256Short + ' — a short code for the exact words checked');
    if (detail) fact(facts, 'Bytes', String(p.bytes), true);
    if (detail && expiresAt) fact(facts, 'Token expires', new Date(expiresAt).toLocaleTimeString(), true);
    card.appendChild(facts);
    card.appendChild(el('p', 'skill-import-summary', p.shadowPlain));
    if (p.bodyPreview) {
      card.appendChild(el('p', 'skill-import-meta', detail ? 'Body preview (capped):' : 'The instructions themselves start like this:'));
      card.appendChild(el('pre', 'skill-import-body', p.bodyPreview + (p.bodyTruncated ? '\\n… (more below the fold — the whole file was checked)' : '')));
    }
    if (p.privateFile) card.appendChild(el('p', 'skill-warn', 'Careful: the one line names a private file — settings or secrets. Think before creating it.'));
    const warningsShown = detail ? p.warnings : p.plainWarnings;
    if (warningsShown && warningsShown.length) {
      const warn = el('div', 'skill-import-warnings');
      for (const w of warningsShown) warn.appendChild(el('p', null, w));
      card.appendChild(warn);
    }
    const actions = el('div', 'composer-actions');
    const yes = el('button', 'btn btn-primary', detail ? 'Confirm create' : 'Yes, make this skill');
    yes.type = 'button';
    yes.setAttribute('aria-label', detail ? 'Confirm create of ' + p.name : 'Yes, make the skill ' + (p.plainName || p.name));
    yes.addEventListener('click', confirmCreate);
    const cancel = el('button', 'btn', detail ? 'Deny' : 'Cancel — create nothing');
    cancel.type = 'button';
    cancel.addEventListener('click', async () => {
      const t = token; token = null;
      if (t) { try { await apiFetch('/api/skills/new/deny', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: t }) }); } catch { /* approval expires on its own */ } }
      clearOut('Okay — nothing was created. Your words are still in the form above.');
      previewBtn.focus();
    });
    actions.appendChild(yes);
    actions.appendChild(cancel);
    card.appendChild(actions);
    out.appendChild(card);
    head.focus();
  }
  async function confirmCreate() {
    const t = token; token = null;
    if (!t) { showError(null, 'That check is no longer waiting. Press Check it first again — nothing was created.'); return; }
    clearOut(detail ? 'Writing the previewed bytes…' : 'Making it…', 'skill-import-meta');
    try {
      const r = await apiFetch('/api/skills/new/confirm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: t }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok || !body.result) { showError(body, 'That skill was not created. Nothing was changed.'); return; }
      // Created: the typed words are saved as the skill, so the
      // leave-guard stands down for these fields.
      for (const field of [titleEl, descEl, whenEl, instrEl]) markGuardSaved(field);
      out.textContent = '';
      const done = el('p', 'skill-import-result', detail ? body.result.message : (body.result.plainMessage || body.result.message));
      done.tabIndex = -1;
      out.appendChild(done);
      if (detail) out.appendChild(el('p', 'skill-import-meta', 'Created: ' + body.result.path + ' · visible now: ' + (body.result.visible ? 'yes' : 'no — a project copy still wins here')));
      if (body.result.visible) {
        const use = el('button', 'btn btn-primary', detail ? 'Use… (arm in Starter composer)' : 'Use this skill now');
        use.type = 'button';
        use.setAttribute('aria-label', 'Use the ' + (body.result.plainName || body.result.name) + ' skill for your next request — nothing runs until you press Run');
        use.addEventListener('click', () => useSkill(body.result.name, body.result.plainName || body.result.name));
        out.appendChild(use);
      }
      loadSkills();
      done.focus();
    } catch {
      showError(null, 'The connection to ${BRAND.proseName} on this computer dropped while creating, so this page cannot say whether it finished. Look at the skill list above — if it is there, it was created; if not, check it again.');
    }
  }
  previewBtn.addEventListener('click', preview);
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && token) {
      denyQuiet();
      clearOut('Okay — nothing was created. Your words are still in the form above.');
      previewBtn.focus();
    }
  });
}
initSkillNew('', false);
initSkillNew('-adv', true);

// Remove a skill: card/registry button -> preview in plain words
// (shadow/reveal stated before confirm) -> one-time approval deletes
// exactly that folder. Starter and advanced share this factory;
// advanced adds raw path/origin/sha. All server text via textContent.
const skillRemoveState = { token: null, detail: false, opener: null };
function skillRemoveHost(detail) {
  return document.getElementById(detail ? 'skill-remove-out-adv' : 'skill-remove-out');
}
function skillRemoveFocusBack() {
  const opener = skillRemoveState.opener;
  if (opener && document.contains(opener)) { opener.focus(); return; }
  const head = document.getElementById(skillRemoveState.detail ? 'skills-section' : 'skills-heading');
  if (head) { head.tabIndex = -1; head.focus(); }
}
function skillRemoveDenyQuiet() {
  if (!skillRemoveState.token) return;
  const t = skillRemoveState.token; skillRemoveState.token = null;
  apiFetch('/api/skills/remove/deny', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: t }) }).catch(() => {});
}
function skillRemoveFact(list, label, value, mono) {
  const li = el('li');
  li.appendChild(el('span', 'skill-import-fact-label', label));
  li.appendChild(el('span', 'skill-import-fact-value' + (mono ? ' mono' : ''), value));
  list.appendChild(li);
}
async function openSkillRemove(name, origin, detail, opener) {
  skillRemoveDenyQuiet();
  skillRemoveState.detail = detail;
  skillRemoveState.opener = opener || null;
  const out = skillRemoveHost(detail);
  if (!out) return;
  out.textContent = '';
  out.appendChild(el('p', 'skill-import-meta', detail ? 'Checking copies, provenance and usage…' : 'Checking what would be removed…'));
  out.scrollIntoView();
  try {
    const r = await apiFetch('/api/skills/remove/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name, origin: origin }) });
    const body = await r.json().catch(() => ({}));
    if (!r.ok || !body.preview) {
      out.textContent = '';
      out.appendChild(el('p', 'skill-import-error', body.message || 'That skill could not be checked. Nothing was removed.'));
      if (detail && body.detail) out.appendChild(el('p', 'skill-import-meta', body.detail));
      skillRemoveFocusBack();
      return;
    }
    skillRemoveState.token = body.token || null;
    renderSkillRemovePreview(body.preview, body.expiresAt, detail);
  } catch {
    out.textContent = '';
    out.appendChild(el('p', 'skill-import-error', 'Could not reach ${BRAND.proseName} on this computer, so nothing was checked and nothing was removed. Check that ${BRAND.proseName} is still running, then try again.'));
    skillRemoveFocusBack();
  }
}
function renderSkillRemovePreview(p, expiresAt, detail) {
  const out = skillRemoveHost(detail);
  out.textContent = '';
  const card = el('div', 'skill-import-preview');
  card.setAttribute('role', 'region');
  card.setAttribute('aria-label', detail ? 'Skill removal preview' : 'What would be removed');
  const head = el('h5', null, detail ? 'Remove preview — ' + p.name : 'Remove this skill?');
  head.tabIndex = -1;
  card.appendChild(head);
  card.appendChild(el('p', 'skill-import-summary', detail ? p.summary : (p.plainSummary || p.summary)));
  const facts = el('ul', 'skill-import-facts');
  skillRemoveFact(facts, detail ? 'Name' : 'Skill name', detail ? p.name : (p.plainName || p.name), detail);
  if (detail ? p.description : p.plainDescription) skillRemoveFact(facts, detail ? 'Description' : 'What it does', detail ? p.description : p.plainDescription);
  if (p.problem) skillRemoveFact(facts, detail ? 'Problem' : 'Heads up', detail ? p.problem : 'This copy is broken and ${BRAND.proseName} cannot use it right now.');
  skillRemoveFact(facts, detail ? 'Origin' : 'Lives', detail ? p.origin + ' · ' + p.dir : p.livesPlain, detail);
  if (detail) skillRemoveFact(facts, 'Path', p.path, true);
  if (detail) skillRemoveFact(facts, 'sha256', p.sha256, true);
  if (detail) skillRemoveFact(facts, 'Files', p.fileCount + ' file(s), ' + p.totalBytes + ' bytes', true);
  if (detail) skillRemoveFact(facts, 'Visible copy', p.visible ? 'yes — ${BRAND.proseName} uses this copy' : 'no — hidden behind another copy', true);
  if (p.provenancePlain) skillRemoveFact(facts, detail ? 'Provenance' : 'Came from', detail && p.imported ? 'imported (untrusted) from ' + p.imported.source + ' on ' + p.imported.importedAt : p.provenancePlain, detail);
  skillRemoveFact(facts, detail ? 'Usage (kept)' : 'Used so far', detail ? (p.usage ? p.usage.total + ' (last ' + String(p.usage.lastAt).slice(0, 10) + '); history kept after removal' : 'never yet') : p.usagePlain);
  if (detail && expiresAt) skillRemoveFact(facts, 'Token expires', new Date(expiresAt).toLocaleTimeString(), true);
  card.appendChild(facts);
  const warn = el('div', 'skill-import-warnings');
  warn.appendChild(el('p', null, p.shadowPlain));
  if (detail) {
    for (const c of (p.hiddenBy || [])) warn.appendChild(el('p', null, 'Hidden by: ' + c.source + ' copy at ' + c.dir));
    for (const c of (p.underneath || [])) warn.appendChild(el('p', null, 'Underneath: ' + c.source + ' copy at ' + c.dir + (c.problem ? ' (broken: ' + c.problem + ')' : '')));
  }
  for (const w of (detail ? (p.warnings || []) : (p.plainWarnings || []))) warn.appendChild(el('p', null, w));
  if (p.privateFile) warn.appendChild(el('p', 'approval-warning', 'Careful: a private file — settings or secrets — is named in this check. Advanced mode shows the exact name. Only remove it if you meant ${BRAND.proseName} to delete that with the skill folder.'));
  card.appendChild(warn);
  const actions = el('div', 'composer-actions');
  const yes = el('button', 'btn btn-primary', detail ? 'Confirm remove' : 'Yes, remove this skill');
  yes.type = 'button';
  yes.setAttribute('aria-label', detail ? 'Confirm removal of ' + p.name : 'Yes, remove the skill ' + (p.plainName || p.name));
  yes.addEventListener('click', () => confirmSkillRemove(detail));
  const cancel = el('button', 'btn', detail ? 'Deny' : 'Cancel — keep this skill');
  cancel.type = 'button';
  cancel.addEventListener('click', async () => {
    const t = skillRemoveState.token; skillRemoveState.token = null;
    if (t) { try { await apiFetch('/api/skills/remove/deny', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: t }) }); } catch { /* approval expires on its own */ } }
    out.textContent = '';
    out.appendChild(el('p', 'skill-import-result', detail ? 'Okay — nothing was removed.' : 'Okay — the skill stays exactly as it is. Nothing was removed.'));
    skillRemoveFocusBack();
  });
  actions.appendChild(yes);
  actions.appendChild(cancel);
  card.appendChild(actions);
  out.appendChild(card);
  head.focus();
}
async function confirmSkillRemove(detail) {
  const out = skillRemoveHost(detail);
  const t = skillRemoveState.token; skillRemoveState.token = null;
  if (!t) {
    out.textContent = '';
    out.appendChild(el('p', 'skill-import-error', 'That check is no longer waiting. Press Remove on the skill again — nothing was removed.'));
    skillRemoveFocusBack();
    return;
  }
  out.textContent = '';
  out.appendChild(el('p', 'skill-import-meta', detail ? 'Removing the previewed folder…' : 'Removing it…'));
  try {
    const r = await apiFetch('/api/skills/remove/confirm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: t }) });
    const body = await r.json().catch(() => ({}));
    if (!r.ok || !body.result) {
      out.textContent = '';
      out.appendChild(el('p', 'skill-import-error', body.message || 'That skill was not removed. Nothing was changed.'));
      if (detail && body.detail) out.appendChild(el('p', 'skill-import-meta', body.detail));
      skillRemoveFocusBack();
      return;
    }
    out.textContent = '';
    const done = el('p', 'skill-import-result', detail ? body.result.message : (body.result.plainMessage || body.result.message));
    done.tabIndex = -1;
    out.appendChild(done);
    if (detail) out.appendChild(el('p', 'skill-import-meta', 'Removed: ' + body.result.removedDir + (body.result.revealed ? ' · now visible: ' + body.result.revealed.source + ' copy at ' + body.result.revealed.dir : ' · no copy remains')));
    loadSkills();
    done.focus();
  } catch {
    out.textContent = '';
    out.appendChild(el('p', 'skill-import-error', 'The connection to ${BRAND.proseName} on this computer dropped while removing, so this page cannot say whether it finished. Look at the skill list — if it is gone, it was removed; if it is still there, preview again.'));
    skillRemoveFocusBack();
  }
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !skillRemoveState.token) return;
  const out = skillRemoveHost(skillRemoveState.detail);
  if (!out || !out.firstChild) return;
  skillRemoveDenyQuiet();
  out.textContent = '';
  out.appendChild(el('p', 'skill-import-result', 'Okay — the skill stays exactly as it is. Nothing was removed.'));
  skillRemoveFocusBack();
});


// Workflow launcher: list → plan preview → approve exact plan → run.
// Nothing launches without the preview's one-time approval token;
// deny/expiry/changed plan run nothing (server-enforced). Starter
// shows plain words; advanced adds lanes/budgets/scopes/file.
const wfState = { workflows: [], failures: [], selected: null, preview: null, token: null, snapshot: null, note: '', plainNote: '' };
let wfPollTimer = null;
function wfHosts() {
  return [
    { host: document.getElementById('workflow-launcher'), detail: false },
    { host: document.getElementById('workflow-launcher-advanced'), detail: true },
  ].filter((h) => h.host);
}
function wfSkeleton(host) {
  if (host.dataset.ready) return;
  host.dataset.ready = '1';
  host.textContent = '';
  const list = el('div', 'workflow-list');
  const plan = el('div', 'workflow-plan-host');
  const run = el('div', 'workflow-run-host');
  host.appendChild(list); host.appendChild(plan); host.appendChild(run);
}
function wfRenderList() {
  for (const { host, detail } of wfHosts()) {
    wfSkeleton(host);
    const list = host.querySelector('.workflow-list');
    list.textContent = '';
    if (!wfState.workflows.length && !wfState.failures.length) {
      const empty = el('div', 'teaching-empty');
      empty.appendChild(el('strong', null, 'No saved workflows yet — that is normal. '));
      empty.appendChild(document.createTextNode(detail
        ? 'Workflows are saved multi-step plans. Create one from the terminal with ra workflow new <name>, and it will appear here with its plan ready to preview. Everything above works without them.'
        : 'Workflows are saved multi-step plans. None are saved yet — that is normal, and everything above works without them. If one is set up for you, it will appear here with its plan ready to preview before anything runs.'));
      list.appendChild(empty);
      continue;
    }
    const cards = el('ul', 'skill-cards');
    for (const w of wfState.workflows) {
      const li = el('li', 'skill-card workflow-card');
      li.appendChild(el('h4', null, detail ? w.name : (w.plainName || w.name)));
      li.appendChild(el('p', null, detail ? (w.description || 'A saved multi-step plan.') : (w.plainDescription || 'A saved multi-step plan.')));
      const meta = (w.packInventory ? 'steps built from a project pack' : w.steps + ' step' + (w.steps === 1 ? '' : 's')) + (detail ? ' · budget cap ' + fmtTokens(w.budgetTokens) + ' tokens' : '') + (w.requiresPack ? (detail ? ' · needs pack ' + w.requiresPack : ' · needs a project pack first') : '');
      li.appendChild(el('p', 'workflow-meta', meta));
      if (detail) li.appendChild(el('p', 'workflow-meta', w.file));
      const btn = el('button', 'btn btn-small', wfState.selected === w.name ? 'Plan open below' : 'See the plan');
      btn.type = 'button';
      btn.setAttribute('aria-label', 'See the plan for workflow ' + (detail ? w.name : (w.plainName || w.name)) + ' before running anything');
      btn.addEventListener('click', () => wfSelect(w.name));
      li.appendChild(btn);
      cards.appendChild(li);
    }
    list.appendChild(cards);
    if (wfState.failures.length) {
      const box = el('div', 'workflow-failures');
      box.appendChild(el('strong', null, 'Some workflow files are broken and cannot run:'));
      const ul = el('ul');
      for (const f of wfState.failures) ul.appendChild(el('li', null, detail
        ? f.file + ' — ' + (f.errors || []).join('; ')
        : (f.plainFile || 'A workflow file') + ' — ' + ((f.plainErrors && f.plainErrors.length) ? f.plainErrors.join('; ') : '${BRAND.proseName} could not read it. Advanced mode shows the exact reason.')));
      box.appendChild(ul);
      list.appendChild(box);
    }
  }
}
function wfSelectedSummary() {
  return wfState.workflows.find((w) => w.name === wfState.selected) || null;
}
function wfSelect(name) {
  wfState.selected = name;
  wfState.preview = null;
  wfState.token = null;
  wfState.note = '';
  wfRenderList();
  wfRenderPlan();
  const heading = document.querySelector('#workflow-launcher .workflow-plan h4, #workflow-launcher-advanced .workflow-plan h4');
  if (heading) { heading.setAttribute('tabindex', '-1'); heading.focus(); heading.scrollIntoView({ block: 'nearest' }); }
}
function wfClearPreview(note) {
  wfState.preview = null;
  wfState.token = null;
  wfState.note = note || '';
  wfRenderPlan();
}
function wfRenderPlan() {
  const summary = wfSelectedSummary();
  for (const { host, detail } of wfHosts()) {
    wfSkeleton(host);
    const planHost = host.querySelector('.workflow-plan-host');
    planHost.textContent = '';
    if (!summary) continue;
    const panel = el('div', 'workflow-plan');
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-label', 'Plan preview for workflow ' + (detail ? summary.name : (summary.plainName || summary.name)));
    panel.appendChild(el('h4', null, 'Plan: ' + (detail ? summary.name : (summary.plainName || summary.name))));
    panel.appendChild(el('p', 'plan-lede', detail ? (summary.description || 'A saved multi-step plan.') : (summary.plainDescription || 'A saved multi-step plan.')));
    // Inputs form (declared inputs only; server re-validates).
    const inputsWrap = el('div', 'workflow-inputs');
    const fields = {};
    for (const input of summary.inputs || []) {
      const label = el('label', null, (detail ? input.name : (input.plainName || input.name)) + (input.required ? ' (needed)' : ''));
      const help = detail ? input.description : input.plainDescription;
      if (help) label.appendChild(el('span', 'input-help', help));
      if (!detail && input.descriptionPrivateFile) label.appendChild(el('span', 'input-help skill-warn', 'Careful: this help mentions a private file — settings or secrets. Advanced mode shows the exact words.'));
      let field;
      if (input.type === 'boolean') {
        field = el('select');
        for (const v of ['', 'true', 'false']) { const o = el('option', null, v === '' ? 'Default' : detail ? v : v === 'true' ? 'Yes' : 'No'); o.value = v; field.appendChild(o); }
        if (input.defaultValue === 'true' || input.defaultValue === 'false') field.value = input.defaultValue;
      } else {
        field = el('input');
        field.type = input.type === 'number' ? 'number' : 'text';
        if (!detail && input.type === 'json' && input.plainDefaultValue != null) {
          // Structured default in plain words ("Empty list — nothing
          // in it yet"), never raw JSON syntax. Untouched submits the
          // raw default exactly (dataset.rawValue); a default too
          // large for the form submits nothing and the saved default
          // applies exactly. Editing is checked before preview.
          field.value = input.plainDefaultValue;
          field.dataset.plainValue = input.plainDefaultValue;
          field.dataset.structured = '1';
          if (input.defaultValue != null) field.dataset.rawValue = input.defaultValue;
        } else if (input.defaultValue != null) {
          // Starter shows the default in plain words; an untouched
          // field still submits the real default (dataset.rawValue).
          if (!detail && input.plainDefaultValue != null && input.plainDefaultValue !== input.defaultValue) {
            field.value = input.plainDefaultValue;
            field.dataset.plainValue = input.plainDefaultValue;
            field.dataset.rawValue = input.defaultValue;
          } else field.value = input.defaultValue;
        }
        if (!detail && input.type === 'json') field.dataset.structured = '1';
        field.placeholder = input.required ? 'Needed before preview' : 'Optional';
      }
      field.dataset.inputName = input.name;
      // Guarded from its initial (default) value: edits are unsent
      // words until a launch is accepted.
      guardField(field);
      field.setAttribute('aria-label', 'Workflow input ' + (detail ? input.name : (input.plainName || input.name)));
      field.addEventListener('input', () => { if (wfState.preview) wfClearPreview('You changed an input, so the old preview no longer applies. Show the plan again to approve the new one.'); });
      fields[input.name] = field;
      label.appendChild(field);
      if (!detail && input.type === 'json' && input.plainDefaultValue != null) {
        label.appendChild(el('span', 'input-help', 'Shown in plain words. Leave it as it is to use the saved value exactly; switch to Advanced mode to change it precisely.'));
        if (input.defaultPrivateFile) label.appendChild(el('span', 'input-help skill-warn', 'Careful: the saved value mentions a private file or secret-looking value. Advanced mode shows the exact value.'));
      }
      if (detail && input.defaultTooLarge) {
        label.appendChild(el('span', 'input-help', 'Saved default is too large for this form — leave empty to use it exactly, or type a replacement JSON value.'));
      }
      inputsWrap.appendChild(label);
    }
    if ((summary.inputs || []).length) panel.appendChild(inputsWrap);
    // Mode choice: practice default, real run explicit.
    const modeBox = el('fieldset', 'mode-choice');
    modeBox.appendChild(el('legend', null, 'How should it run?'));
    const modeRadios = {};
    for (const [value, title, help] of [
      ['recorded', 'Practice run', 'No AI models are called and there is no model cost. Tool and check steps still really run.'],
      ['live', 'Real run', 'Calls AI models and may cost money. Helpers ask you here before changing files or running commands.'],
    ]) {
      const label = el('label');
      const radio = el('input');
      radio.type = 'radio';
      radio.name = 'wf-mode-' + (detail ? 'advanced' : 'starter');
      radio.value = value;
      radio.checked = value === 'recorded';
      radio.addEventListener('change', () => { if (wfState.preview) wfClearPreview('You changed how it runs, so the old preview no longer applies. Show the plan again to approve the new one.'); });
      modeRadios[value] = radio;
      const text = el('span');
      text.appendChild(el('strong', null, title));
      text.appendChild(document.createTextNode(help));
      label.appendChild(radio); label.appendChild(text);
      modeBox.appendChild(label);
    }
    panel.appendChild(modeBox);
    const actions = el('div', 'composer-actions');
    const previewBtn = el('button', 'btn', wfState.preview ? 'Show the plan again' : 'Show me the plan');
    previewBtn.type = 'button';
    previewBtn.setAttribute('aria-label', 'Preview the exact plan for ' + (detail ? summary.name : (summary.plainName || summary.name)) + ' — nothing runs yet');
    previewBtn.addEventListener('click', async () => {
      const inputs = {};
      for (const [name, field] of Object.entries(fields)) {
        if (field.value === '') continue;
        if (field.dataset.plainValue && field.value === field.dataset.plainValue) {
          // Untouched plain-words field: submit the raw default
          // exactly, or nothing when it was too large for the form
          // (the saved default then applies exactly).
          if (field.dataset.rawValue) inputs[name] = field.dataset.rawValue;
          continue;
        }
        if (field.dataset.structured) {
          // Edited structured value must still be exact structured
          // data — never silently send the plain-words text as if
          // it were the value. Nothing is previewed or run.
          try { JSON.parse(field.value); } catch {
            let note = panel.querySelector('.workflow-note');
            if (!note) { note = el('p', 'workflow-note'); panel.appendChild(note); }
            note.textContent = 'That change is not in the exact format this setting needs, so nothing was previewed. Undo your edit to use the saved value, or switch to Advanced mode to change it precisely.';
            field.focus();
            return;
          }
        }
        inputs[name] = field.value;
      }
      const mode = modeRadios.live.checked ? 'live' : 'recorded';
      previewBtn.disabled = true;
      try {
        const r = await apiFetch('/api/workflows/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: summary.name, inputs, mode }) });
        const body = await r.json().catch(() => ({}));
        if (r.ok && body.preview && body.approval) {
          wfState.preview = body.preview;
          wfState.token = body.approval.token;
          wfState.note = '';
        } else {
          wfState.preview = null; wfState.token = null;
          wfState.note = body.message || '${BRAND.proseName} could not build that plan. Nothing was run.'; wfState.plainNote = body.plainMessage || wfState.note;
        }
      } catch {
        wfState.note = 'Could not reach ${BRAND.proseName} on this computer. Nothing was run.';
      }
      wfRenderPlan();
      const h = document.querySelector('#workflow-launcher .plan-steps, #workflow-launcher-advanced .plan-steps');
      if (h) h.scrollIntoView({ block: 'nearest' });
    });
    actions.appendChild(previewBtn);
    panel.appendChild(actions);
    const shownNote = !wfState.note ? '' : detail ? wfState.note : (wfState.plainNote || wfState.note);
    if (shownNote) panel.appendChild(el('p', 'workflow-note', shownNote));
    const preview = wfState.preview;
    if (preview && preview.name === summary.name) {
      panel.appendChild(el('p', 'plan-cost', preview.modeLabel + '. ' + (detail ? preview.costClass : (preview.plainCostClass || preview.costClass))));
      const otherSteps = preview.stepCount - preview.aiSteps - preview.toolSteps - preview.checkSteps;
      const totals = detail
        ? preview.stepCount + ' steps: ' + preview.aiSteps + ' helper, ' + preview.toolSteps + ' tool, ' + preview.checkSteps + ' check' + (otherSteps > 0 ? ', ' + otherSteps + ' routing' : '') + ' · budget cap ' + fmtTokens(preview.budgetTokens) + ' tokens' + (preview.pack ? ' · pack ' + preview.pack : '')
        : preview.stepCount + (preview.stepCount === 1 ? ' step' : ' steps') + ' in all: ' + preview.aiSteps + ' where a helper thinks, ' + preview.toolSteps + ' that use tools, ' + preview.checkSteps + ' that check the work' + (otherSteps > 0 ? ', ' + otherSteps + (otherSteps === 1 ? ' that chooses what happens next' : ' that choose what happens next') : '') + '.';
      panel.appendChild(el('p', 'plan-lede', totals));
      const shownInputs = detail ? preview.inputs : preview.plainInputs;
      if (shownInputs && shownInputs.length) {
        panel.appendChild(el('p', 'plan-lede', (detail ? 'Inputs: ' : 'You gave it: ') + shownInputs.map((i) => i.name + ' = ' + i.value).join(' · ')));
      }
      const ol = el('ol', 'plan-steps');
      const addStep = (parent, step) => {
        const li = el('li');
        li.appendChild(el('span', 'step-title', detail ? step.title : (step.plainTitle || step.title)));
        li.appendChild(document.createTextNode(' — ' + step.plain));
        if (detail) li.appendChild(el('span', 'step-raw', step.id + ' [' + step.kind + ']' + (step.role ? ' role ' + step.role : '') + (step.tool ? ' tool ' + step.tool : '') + ' lane ' + step.lane + ' · budget ' + step.budgetTokens + ' tok' + (step.scopes && step.scopes.length ? ' · scopes ' + step.scopes.join(', ') : '') + (step.deps && step.deps.length ? ' · after ' + step.deps.join(', ') : '')));
        if (detail && step.note) li.appendChild(el('span', 'step-raw', 'note: ' + step.note));
        else if (!detail && step.plainNote) li.appendChild(el('span', 'step-raw', 'Note: ' + step.plainNote));
        if (step.children && step.children.length) {
          const sub = el('ol');
          for (const child of step.children) addStep(sub, child);
          li.appendChild(sub);
        }
        parent.appendChild(li);
      };
      for (const step of preview.steps) addStep(ol, step);
      panel.appendChild(ol);
      const shownCommands = detail ? preview.commands : preview.plainCommands;
      if (shownCommands && shownCommands.length) {
        panel.appendChild(el('p', 'plan-lede', (detail ? 'Commands this plan can run: ' : 'What this plan can run on your computer: ') + shownCommands.join(' · ')));
      }
      const warn = el('div', 'plan-warnings');
      warn.appendChild(el('strong', null, 'Before you approve'));
      for (const w of (detail ? preview.warnings : (preview.plainWarnings || []))) warn.appendChild(el('p', null, w));
      if (preview.privateFile) warn.appendChild(el('p', 'approval-warning', 'Careful: this plan touches a private file — settings or secrets. Only approve it if you meant ${BRAND.proseName} to touch that.'));
      panel.appendChild(warn);
      const decide = el('div', 'composer-actions');
      const approveBtn = el('button', 'btn btn-primary', 'Approve and run this plan');
      approveBtn.type = 'button';
      approveBtn.setAttribute('aria-label', 'Approve and run the previewed plan for ' + (detail ? summary.name : (summary.plainName || summary.name)));
      approveBtn.addEventListener('click', async () => {
        approveBtn.disabled = true;
        try {
          const r = await apiFetch('/api/workflows/launch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: wfState.token }) });
          const body = await r.json().catch(() => ({}));
          if (body.run) wfApplySnapshot(body.run);
          if (r.ok) {
            wfState.preview = null; wfState.token = null; wfState.note = '';
            // Launched with these inputs: leaving loses nothing.
            for (const f of Object.values(fields)) markGuardSaved(f);
          }
          else { wfState.note = body.message || '${BRAND.proseName} could not start that. Nothing was run.'; wfState.plainNote = body.plainMessage || wfState.note; }
        } catch {
          wfState.note = 'Could not reach ${BRAND.proseName} on this computer. Nothing was started.';
        }
        wfRenderPlan();
        wfPoll();
      });
      const denyBtn = el('button', 'btn', 'Not now');
      denyBtn.type = 'button';
      denyBtn.setAttribute('aria-label', 'Do not run ' + (detail ? summary.name : (summary.plainName || summary.name)) + ' — nothing runs');
      denyBtn.addEventListener('click', async () => {
        const token = wfState.token;
        wfState.preview = null; wfState.token = null;
        try {
          const r = await apiFetch('/api/workflows/deny', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
          const body = await r.json().catch(() => ({}));
          wfState.note = body.message || 'Okay — nothing was run.';
        } catch {
          wfState.note = 'Okay — nothing was run. (The approval also expires on its own.)';
        }
        wfRenderPlan();
      });
      decide.appendChild(approveBtn);
      decide.appendChild(denyBtn);
      panel.appendChild(decide);
      panel.appendChild(el('p', 'workflow-note', 'Approving runs exactly this plan. If the workflow file changes before you approve, ${BRAND.proseName} refuses and asks you to preview again. The approval expires after 10 minutes.'));
    }
    planHost.appendChild(panel);
  }
}
let seenWfApprovalIds = [];
let prevWfStatus = null;
const decidedWfApprovalIds = new Set();
function wfRenderRun() {
  const run = wfState.snapshot;
  // Announce only genuinely new workflow approvals, once each
  // (shared announcer with run approvals; plain words always).
  const wfPending = run && Array.isArray(run.pendingApprovals) ? run.pendingApprovals : [];
  const wfFresh = newApprovalIds(seenWfApprovalIds, wfPending);
  seenWfApprovalIds = wfPending.map((a) => a && a.id).filter((id) => typeof id === 'string');
  for (const id of wfFresh) announceApproval(wfPending.find((a) => a && a.id === id));
  const savedFocus = captureFocus();
  for (const { host, detail } of wfHosts()) {
    wfSkeleton(host);
    const runHost = host.querySelector('.workflow-run-host');
    const sig = !run || run.status === 'idle' ? 'idle' : renderSignature([
      detail ? 'detail' : 'plain', run.status,
      detail ? run.workflow : (run.plainWorkflow || run.workflow),
      run.modeLabel || '',
      detail ? run.message : (run.plainMessage || run.message),
      ((detail ? run.progress : run.plainProgress) || []).join('\\n'),
      run.privateFile ? 'private' : '',
      approvalSignature(run.pendingApprovals, detail),
      detail ? (run.error || '') : (run.plainError || ''),
      detail ? (run.result || '') : (run.plainResult || ''),
      run.resultTruncated ? 'truncated' : '',
      detail ? (run.recordId || '') : '',
      run.stepsTotal == null ? '' : run.stepsDone + '/' + run.stepsTotal,
      detail && run.tokensIn != null ? String(run.tokensIn + run.tokensOut) : '',
      run.costUsd != null && run.mode === 'live' ? String(run.costUsd) : '',
      detail ? (run.costLabel || '') : (run.plainCostLabel || run.costLabel || ''),
    ]);
    if (runHost.dataset.renderSig === sig) continue; // identical panel: keep DOM + focus as they are
    runHost.dataset.renderSig = sig;
    runHost.textContent = '';
    if (!run || run.status === 'idle') continue;
    const panel = el('div', 'workflow-run');
    // Not a live region: progress polls would re-announce the whole
    // panel. New approvals speak via #approval-announcer instead.
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-label', 'Workflow run status');
    const shownName = detail ? run.workflow : (run.plainWorkflow || run.workflow);
    const heads = { running: 'Running: ' + shownName, 'waiting-approval': 'Your call: ' + shownName, done: 'Finished: ' + shownName, failed: 'Did not finish: ' + shownName, stopped: 'Stopped: ' + shownName };
    panel.appendChild(el('h4', null, heads[run.status] || shownName || 'Workflow'));
    if (run.modeLabel) panel.appendChild(el('p', null, run.modeLabel + '.'));
    panel.appendChild(el('p', null, (detail ? run.message : (run.plainMessage || run.message)) || ''));
    const shownProgress = detail ? run.progress : run.plainProgress;
    if (shownProgress && shownProgress.length) {
      const ul = el('ul', 'run-progress');
      for (const line of shownProgress) ul.appendChild(el('li', null, line));
      panel.appendChild(ul);
    }
    if (run.privateFile) panel.appendChild(el('p', 'approval-warning', 'Careful: this run touched a private file — settings or secrets. Advanced mode shows the exact name.'));
    for (const a of run.pendingApprovals || []) {
      const block = el('div', 'approval-block');
      appendApprovalText(block, a, detail);
      const actions = el('div', 'composer-actions');
      for (const [decision, label, primary] of [['allow-once', 'Allow this once', true], ['allow-session', 'Allow for this run', false], ['deny', 'Say no', false]]) {
        const btn = el('button', primary ? 'btn btn-primary' : 'btn', label);
        btn.type = 'button';
        const key = focusKeyFor('wf-approval', a.id + ':' + decision); if (key) btn.dataset.focusKey = key;
        if (decidedWfApprovalIds.has(a.id)) btn.disabled = true;
        btn.addEventListener('click', async () => {
          decidedWfApprovalIds.add(a.id);
          for (const b of actions.querySelectorAll('button')) b.disabled = true;
          try {
            await apiFetch('/api/workflows/approval', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: a.id, decision }) });
          } catch {
            decidedWfApprovalIds.delete(a.id);
            for (const b of actions.querySelectorAll('button')) b.disabled = false;
          }
          wfPoll();
        });
        actions.appendChild(btn);
      }
      block.appendChild(actions);
      panel.appendChild(block);
    }
    const busy = run.status === 'running' || run.status === 'waiting-approval';
    if (busy) {
      const stopBtn = el('button', 'btn', 'Stop this workflow');
      stopBtn.type = 'button';
      stopBtn.dataset.focusKey = 'wf-stop:current';
      stopBtn.setAttribute('aria-label', 'Stop the running workflow');
      stopBtn.addEventListener('click', async () => {
        stopBtn.disabled = true;
        try {
          const r = await apiFetch('/api/workflows/stop', { method: 'POST' });
          const body = await r.json().catch(() => ({}));
          if (body.run) wfApplySnapshot(body.run);
        } catch { /* poll shows the truth either way */ }
        wfPoll();
      });
      const actions = el('div', 'composer-actions');
      actions.appendChild(stopBtn);
      panel.appendChild(actions);
    }
    const shownError = detail ? run.error : run.plainError;
    if (shownError) panel.appendChild(el('p', 'run-error', shownError));
    const shownResult = detail ? run.result : run.plainResult;
    if (shownResult) {
      panel.appendChild(el('p', 'run-result-text', shownResult));
      if (run.resultTruncated) panel.appendChild(el('p', 'workflow-note', 'Result shortened for this page — the full text is in the run record' + (detail && run.recordId ? ' ' + run.recordId : '') + '.'));
    }
    if (run.stepsTotal != null) {
      panel.appendChild(el('p', null, run.stepsDone + ' of ' + run.stepsTotal + ' steps finished' + (detail && run.tokensIn != null ? ' · ' + fmtTokens(run.tokensIn + run.tokensOut) + ' tokens' : '') + (run.costUsd != null && run.mode === 'live' ? ' · ' + fmtUsd(run.costUsd) : '') + (detail && run.recordId ? ' · record ' + run.recordId : '')));
    }
    const shownCostLabel = detail ? run.costLabel : (run.plainCostLabel || run.costLabel);
    if (shownCostLabel) panel.appendChild(el('p', 'workflow-note', shownCostLabel));
    runHost.appendChild(panel);
  }
  restoreFocus(savedFocus);
}
function wfApplySnapshot(run) {
  if (!run) return;
  const completion = workflowCompletionWords(prevWfStatus, run);
  prevWfStatus = typeof run.status === 'string' ? run.status : null;
  if (completion) announceCompletion(completion);
  wfState.snapshot = run;
  wfRenderRun();
  const busy = run.status === 'running' || run.status === 'waiting-approval';
  if (busy && !wfPollTimer) wfPollTimer = setInterval(wfPoll, 2000);
  if (!busy && wfPollTimer) { clearInterval(wfPollTimer); wfPollTimer = null; }
}
let wfPollInFlight = false;
async function wfPoll() {
  if (wfPollInFlight) return; // never overlap polls against a slow/wedged daemon
  wfPollInFlight = true;
  try {
    const r = await apiFetch('/api/workflows/run', null, API_POLL_TIMEOUT_MS);
    const body = await r.json().catch(() => ({}));
    if (body.run) wfApplySnapshot(body.run);
  } catch { /* page keeps last honest state; next poll retries */ }
  finally { wfPollInFlight = false; }
}
async function loadWorkflows() {
  try {
    const r = await apiFetch('/api/workflows');
    const body = await r.json().catch(() => ({}));
    wfState.workflows = Array.isArray(body.workflows) ? body.workflows : [];
    wfState.failures = Array.isArray(body.failures) ? body.failures : [];
    if (!r.ok && body.message) wfState.failures = [{ file: 'workflow list', errors: [body.message] }];
  } catch {
    wfState.workflows = [];
    wfState.failures = [{ file: 'workflow list', errors: ['${BRAND.proseName} on this computer did not answer. Reload the page to try again.'] }];
  }
  wfRenderList();
  wfRenderPlan();
  wfPoll();
}
loadWorkflows();

// Command palette (Ctrl+K): jump, switch mode, run starter actions.
const palette = document.getElementById('palette');
const paletteBackdrop = document.getElementById('palette-backdrop');
const paletteInput = document.getElementById('palette-input');
const paletteList = document.getElementById('palette-list');
let paletteItems = Array.from(paletteList.querySelectorAll('li'));
let paletteIndex = 0;
let paletteReturnFocus = null;
function paletteSelect(i) {
  const visible = paletteItems.filter((li) => li.style.display !== 'none');
  if (!visible.length) return;
  paletteIndex = (i + visible.length) % visible.length;
  for (const li of paletteItems) li.setAttribute('aria-selected', 'false');
  const current = visible[paletteIndex];
  current.setAttribute('aria-selected', 'true');
  paletteInput.setAttribute('aria-activedescendant', current.id);
  current.scrollIntoView({ block: 'nearest' });
}
// palette-visibility:start (pure; hostile-tested by extraction)
// Advanced-only commands never list in Starter, even on an exact
// text match; only an explicit advanced board mode reveals them
// (unknown/missing mode fails safe to starter).
function paletteItemVisible(itemMode, boardMode, query, text) {
  if (itemMode === 'advanced' && boardMode !== 'advanced') return false;
  const q = String(query || '').trim().toLowerCase();
  return !q || String(text || '').toLowerCase().includes(q);
}
// palette-visibility:end
function paletteFilter() {
  const boardMode = document.body.dataset.mode === 'advanced' ? 'advanced' : 'starter';
  for (const li of paletteItems) {
    li.style.display = paletteItemVisible(li.dataset.paletteMode, boardMode, paletteInput.value, li.textContent) ? '' : 'none';
  }
  paletteSelect(0);
}
function openPalette() {
  paletteReturnFocus = document.activeElement;
  palette.hidden = false;
  paletteBackdrop.hidden = false;
  paletteInput.value = '';
  paletteFilter();
  paletteInput.focus();
}
function closePalette() {
  palette.hidden = true;
  paletteBackdrop.hidden = true;
  if (paletteReturnFocus && paletteReturnFocus.focus) paletteReturnFocus.focus();
}
function runPaletteAction(action) {
  closePalette();
  if (action === 'mode-starter') { setMode('starter', true); window.scrollTo(0, 0); return; }
  if (action === 'mode-advanced') { setMode('advanced', true); window.scrollTo(0, 0); return; }
  if (action === 'focus-composer') { setMode('starter', true); composer.focus(); composer.scrollIntoView(); return; }
  if (action === 'promptup') { setMode('starter', true); runPromptUp(); return; }
  if (action === 'run') { setMode('starter', true); runComposer(); return; }
  if (action === 'add-skill') {
    setMode('starter', true);
    const panel = document.getElementById('skill-import');
    if (panel) panel.scrollIntoView();
    const text = document.getElementById('skill-import-text');
    if (text) text.focus();
    return;
  }
  if (action === 'remove-skill') {
    setMode('starter', true);
    const section = document.getElementById('skills-heading');
    if (section) section.scrollIntoView();
    const first = document.querySelector('#skills-cards .skill-remove-btn');
    if (first) first.focus();
    else if (section) { section.tabIndex = -1; section.focus(); }
    return;
  }
  if (action === 'use-skill') {
    setMode('starter', true);
    const section = document.getElementById('skills-heading');
    if (section) section.scrollIntoView();
    const first = document.querySelector('#skills-cards .skill-use-btn');
    if (first) first.focus();
    else if (section) { section.tabIndex = -1; section.focus(); }
    return;
  }
  if (action === 'read-skill') {
    setMode('starter', true);
    const section = document.getElementById('skills-heading');
    if (section) section.scrollIntoView();
    const first = document.querySelector('#skills-cards .skill-read-btn');
    if (first) first.focus();
    else if (section) { section.tabIndex = -1; section.focus(); }
    return;
  }
  if (action === 'edit-skill') {
    setMode('starter', true);
    const section = document.getElementById('skills-heading');
    if (section) section.scrollIntoView();
    const first = document.querySelector('#skills-cards .skill-edit-btn');
    if (first) first.focus();
    else if (section) { section.tabIndex = -1; section.focus(); }
    return;
  }
  if (action === 'make-skill') {
    setMode('starter', true);
    const panel = document.getElementById('skill-new');
    if (panel) panel.scrollIntoView();
    const title = document.getElementById('skill-new-title');
    if (title) title.focus();
    return;
  }
  if (action === 'undo') { setMode('starter', true); const panel = document.getElementById('undo-panel'); if (panel && panel.hidden) openUndoPanel('undo-panel', undoBtn, false); else if (panel) panel.scrollIntoView(); return; }
  if (action === 'run-workflow') {
    setMode('starter', true);
    const section = document.getElementById('workflows-heading');
    if (section) section.scrollIntoView();
    const first = document.querySelector('#workflow-launcher .workflow-card .btn');
    if (first) first.focus();
    return;
  }
  if (action === 'read-conversation') {
    setMode('starter', true);
    const section = document.getElementById('conversations-heading');
    if (section) section.scrollIntoView();
    const first = document.querySelector('#starter-conversations .transcript-btn');
    if (first) first.focus();
    return;
  }
  if (action.startsWith('jump-')) {
    setMode('advanced', true);
    const target = document.getElementById(action.slice(5));
    if (target) target.scrollIntoView();
  }
}
document.getElementById('palette-btn').addEventListener('click', openPalette);
paletteBackdrop.addEventListener('click', closePalette);
paletteInput.addEventListener('input', paletteFilter);
paletteInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); paletteSelect(paletteIndex + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); paletteSelect(paletteIndex - 1); }
  else if (e.key === 'Enter') {
    e.preventDefault();
    const visible = paletteItems.filter((li) => li.style.display !== 'none');
    if (visible[paletteIndex]) runPaletteAction(visible[paletteIndex].dataset.action);
  } else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
});
for (const li of paletteItems) li.addEventListener('click', () => runPaletteAction(li.dataset.action));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Tab' && !palette.hidden) { e.preventDefault(); trapTab(palette, e.shiftKey); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (palette.hidden) openPalette(); else closePalette();
  } else if (e.key === 'Escape' && !palette.hidden) closePalette();
});

// ---- Copy buttons (P9 queue): copy only what is already shown.
// Transcript content arrives redacted server-side and the result card
// copies its own rendered plain words, so secrets never re-enter via
// the clipboard. Clipboard API first; textarea fallback for
// non-secure contexts (plain http on a LAN address, older browsers).
async function copyBoardText(text, btn, plain) {
  const original = btn.dataset.copyLabel || btn.textContent;
  btn.dataset.copyLabel = original;
  let ok = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch { ok = false; }
  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      ta.remove();
      if (btn.focus) btn.focus();
    } catch { ok = false; }
  }
  btn.textContent = ok
    ? (plain ? 'Copied — ready to paste' : 'Copied')
    : (plain ? 'Copy did not work — select the text by hand' : 'Copy failed');
  setTimeout(() => { btn.textContent = original; }, 2400);
  return ok;
}
document.addEventListener('click', (e) => {
  const btn = e.target && e.target.closest ? e.target.closest('[data-copy-result]') : null;
  if (!btn) return;
  const card = btn.closest('.result-card');
  if (!card) return;
  const lines = (card.innerText || '').split('\\n').map((l) => l.trim()).filter((l) =>
    l && l !== 'Latest result' && l !== 'Copy result' && l.indexOf('Copied') !== 0 && l.indexOf('Copy did not work') !== 0);
  copyBoardText(lines.join('\\n'), btn, true);
});

// ---- Transcript viewer (P9 queue): one panel, both modes. Content
// arrives redacted + capped from /api/session-transcript and is only
// ever inserted via textContent — a hostile transcript stays text.
function renderStarterConversations(s) {
  const host = document.getElementById('starter-conversations');
  if (!host || !s.sessions) return;
  const rows = s.sessions;
  const sig = renderSignature(rows.map((sess) => (sess.id || '') + '|' + (sess.starterTitle || sess.preview || '') + '|' + (sess.starterMeta || '') + '|' + (sess.messages || 0) + '|' + (sess.plainSearchText || '')));
  if (host.dataset.renderSig === sig) return; // identical list: keep DOM + focus as they are
  host.dataset.renderSig = sig;
  host.textContent = '';
  if (!rows.length) {
    const empty = el('div', 'teaching-empty');
    empty.appendChild(el('strong', null, 'No conversations yet — that is normal.'));
    empty.appendChild(document.createTextNode(' After your first Run, the conversation will be saved here so you can re-read exactly what you asked and what ${BRAND.proseName} answered.'));
    host.appendChild(empty);
    return;
  }
  const ul = el('ul', 'conversation-list');
  for (const sess of rows) {
    const li = el('li');
    li.dataset.search = sess.plainSearchText || '';
    // Plain words precomputed server-side (plain-words.ts): starter
    // never shows the raw path or an ISO date; advanced keeps both.
    const title = sess.starterTitle || sess.preview || 'A past conversation';
    li.appendChild(el('span', 'conversation-title', title));
    li.appendChild(el('span', 'conversation-meta', sess.starterMeta || (sess.messages + ' message' + (sess.messages === 1 ? '' : 's'))));
    const btn = el('button', 'btn btn-small transcript-btn', 'Read it');
    btn.type = 'button';
    btn.dataset.sessionId = sess.id;
    const sessKey = focusKeyFor('read', sess.id); if (sessKey) btn.dataset.focusKey = sessKey;
    btn.setAttribute('aria-label', 'Read this conversation: ' + title);
    li.appendChild(btn);
    ul.appendChild(li);
  }
  const noMatch = el('li', 'teaching-empty');
  noMatch.id = 'conversations-no-match';
  noMatch.hidden = true;
  ul.appendChild(noMatch);
  host.appendChild(ul);
}
let transcriptReturnFocus = null;
let transcriptData = null;
function transcriptPlain() { return document.body.dataset.mode !== 'advanced'; }
function closeTranscript() {
  const panel = document.getElementById('transcript-panel');
  panel.hidden = true;
  panel.textContent = '';
  transcriptData = null;
  if (transcriptReturnFocus && transcriptReturnFocus.focus) transcriptReturnFocus.focus();
}
function transcriptWhen(ts) {
  if (!ts) return '';
  return new Date(ts).toISOString().slice(0, 16).replace('T', ' ');
}
function renderTranscriptMessages() {
  const host = document.getElementById('transcript-messages');
  const showing = document.getElementById('transcript-showing');
  if (!host || !transcriptData) return;
  const q = document.getElementById('transcript-search').value.trim().toLowerCase();
  const role = document.getElementById('transcript-role').value;
  const plain = transcriptPlain();
  host.textContent = '';
  let shown = 0;
  for (const m of transcriptData.messages) {
    if (role && m.role !== role) continue;
    if (q && m.content.toLowerCase().indexOf(q) === -1) continue;
    shown++;
    const card = el('article', 'transcript-msg transcript-msg-' + m.role);
    const head = el('div', 'transcript-msg-head');
    head.appendChild(el('span', 'transcript-role', plain ? m.plainRole : m.role));
    if (plain) {
      head.appendChild(el('span', 'transcript-when', m.plainWhen || 'no time saved'));
      head.appendChild(el('span', 'transcript-when', m.plainLength || ''));
    } else {
      if (m.ts) head.appendChild(el('span', 'transcript-when', transcriptWhen(m.ts)));
      head.appendChild(el('span', 'transcript-when', m.chars.toLocaleString() + ' chars'));
    }
    card.appendChild(head);
    const body = el('p', 'transcript-body');
    const COLLAPSE_AT = 1200;
    if (m.content.length > COLLAPSE_AT) {
      body.textContent = m.content.slice(0, COLLAPSE_AT) + '…';
      card.appendChild(body);
      const toggle = el('button', 'btn btn-small', 'Show the whole message');
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', 'false');
      toggle.addEventListener('click', () => {
        const open = toggle.getAttribute('aria-expanded') === 'true';
        body.textContent = open ? m.content.slice(0, COLLAPSE_AT) + '…' : m.content;
        toggle.textContent = open ? 'Show the whole message' : 'Show less';
        toggle.setAttribute('aria-expanded', open ? 'false' : 'true');
      });
      card.appendChild(toggle);
    } else {
      body.textContent = m.content;
      card.appendChild(body);
    }
    if (m.truncated) card.appendChild(el('p', 'transcript-note', plain
      ? 'This message was very long, so only the first part is shown here. The full text is still saved on this computer.'
      : 'Truncated at the Board cap — full text remains in the session file.'));
    if (m.redactions) card.appendChild(el('p', 'transcript-note', m.redactions + ' secret-looking value' + (m.redactions === 1 ? ' was' : 's were') + ' hidden in this message.'));
    const copyBtn = el('button', 'btn btn-small copy-btn', m.truncated ? (plain ? 'Copy shown part' : 'Copy shown part') : (plain ? 'Copy this message' : 'Copy message'));
    copyBtn.type = 'button';
    copyBtn.setAttribute('aria-live', 'polite');
    copyBtn.setAttribute('aria-label', (plain ? 'Copy this message from ' : 'Copy message from ') + (plain ? m.plainRole : m.role));
    copyBtn.addEventListener('click', () => copyBoardText(m.content, copyBtn, plain));
    card.appendChild(copyBtn);
    host.appendChild(card);
  }
  if (!shown) host.appendChild(el('p', 'empty', transcriptData.messages.length
    ? 'No messages match that search. Clear the search to see the whole conversation.'
    : 'This conversation has no messages yet.'));
  showing.textContent = 'Showing ' + shown + ' of ' + transcriptData.messages.length + ' message' + (transcriptData.messages.length === 1 ? '' : 's') + '.';
  const copyShown = document.getElementById('transcript-copy-shown');
  if (copyShown) copyShown.disabled = shown === 0;
}
async function openTranscript(sessionId, opener) {
  const panel = document.getElementById('transcript-panel');
  transcriptReturnFocus = opener || document.activeElement;
  panel.hidden = false;
  panel.textContent = '';
  const card = el('div', 'transcript-card');
  const head = el('div', 'transcript-head');
  const title = el('h3', null, transcriptPlain() ? 'Reading a past conversation…' : 'Loading transcript…');
  title.tabIndex = -1;
  head.appendChild(title);
  const closeBtn = el('button', 'btn btn-small', 'Close');
  closeBtn.type = 'button';
  closeBtn.addEventListener('click', closeTranscript);
  head.appendChild(closeBtn);
  card.appendChild(head);
  panel.appendChild(card);
  panel.scrollIntoView();
  title.focus();
  try {
    const r = await apiFetch('/api/session-transcript?id=' + encodeURIComponent(sessionId));
    const body = await r.json().catch(() => ({}));
    if (!r.ok || !body.transcript) {
      const plainErr = transcriptPlain();
      title.textContent = plainErr ? 'That conversation could not be opened' : 'Transcript unavailable';
      // Starter reads plainMessage only — body.error/message can carry
      // the raw session id (ids can be project paths). Advanced keeps
      // the exact message.
      card.appendChild(el('p', 'transcript-meta', plainErr
        ? (body.plainMessage || 'Something went wrong on this computer. Nothing changed — pick one from your past conversations and try again.')
        : (body.message || body.error || 'Something went wrong on this computer. The saved conversation itself is untouched.')));
      return;
    }
    transcriptData = body.transcript;
    const t = transcriptData;
    const plain = transcriptPlain();
    title.textContent = plain ? 'Your conversation, word for word' : 'Transcript · ' + t.id;
    const meta = el('p', 'transcript-meta');
    const bits = [];
    bits.push(t.messageCount + ' message' + (t.messageCount === 1 ? '' : 's') + ' ' + (plain ? (t.projectLabel || 'in your project') + ', ' + (t.whenWords || 'no date saved') : 'in ' + t.cwd));
    if (plain) bits.push(t.counts.user + ' from you, ' + t.counts.assistant + ' from ${BRAND.proseName}' + (t.counts.system ? ', ' + t.counts.system + ' setup note' + (t.counts.system === 1 ? '' : 's') : ''));
    else bits.push(t.counts.user + ' user · ' + t.counts.assistant + ' assistant · ' + t.counts.system + ' system · ' + t.totalChars.toLocaleString() + ' chars' + (t.model ? ' · model ' + t.model : ''));
    meta.appendChild(document.createTextNode(bits.join(' — ') + '.'));
    if (t.omittedMessages) {
      const warn = el('span', 'transcript-warn', ' The oldest ' + t.omittedMessages + ' message' + (t.omittedMessages === 1 ? ' is' : 's are') + ' not shown here (Board size limit) — nothing was deleted.');
      meta.appendChild(warn);
    }
    if (t.redactions) meta.appendChild(document.createTextNode(' ' + t.redactions + ' secret-looking value' + (t.redactions === 1 ? ' was' : 's were') + ' hidden before showing this.'));
    card.appendChild(meta);
    const controls = el('div', 'transcript-controls');
    const search = el('input');
    search.type = 'search';
    search.id = 'transcript-search';
    search.placeholder = plain ? 'Search inside this conversation…' : 'Filter messages…';
    search.setAttribute('aria-label', 'Search inside this conversation');
    search.addEventListener('input', renderTranscriptMessages);
    controls.appendChild(search);
    const roleSel = el('select');
    roleSel.id = 'transcript-role';
    roleSel.setAttribute('aria-label', 'Show only messages from');
    const roleOptions = plain
      ? [['', 'Everyone'], ['user', 'Only me'], ['assistant', 'Only ${BRAND.proseName}'], ['system', 'Only setup notes']]
      : [['', 'all roles'], ['user', 'user'], ['assistant', 'assistant'], ['system', 'system']];
    for (const pair of roleOptions) {
      const opt = el('option', null, pair[1]);
      opt.value = pair[0];
      roleSel.appendChild(opt);
    }
    roleSel.addEventListener('change', renderTranscriptMessages);
    controls.appendChild(roleSel);
    const copyShown = el('button', 'btn btn-small copy-btn', plain ? 'Copy shown messages' : 'Copy shown');
    copyShown.type = 'button';
    copyShown.id = 'transcript-copy-shown';
    copyShown.setAttribute('aria-live', 'polite');
    copyShown.addEventListener('click', () => {
      if (!transcriptData) return;
      const q = document.getElementById('transcript-search').value.trim().toLowerCase();
      const role = document.getElementById('transcript-role').value;
      const parts = [];
      for (const m of transcriptData.messages) {
        if (role && m.role !== role) continue;
        if (q && m.content.toLowerCase().indexOf(q) === -1) continue;
        parts.push((plain ? m.plainRole : m.role) + ':\\n' + m.content);
      }
      if (parts.length) copyBoardText(parts.join('\\n\\n'), copyShown, plain);
    });
    controls.appendChild(copyShown);
    card.appendChild(controls);
    const showing = el('p', 'transcript-showing');
    showing.id = 'transcript-showing';
    showing.setAttribute('role', 'status');
    card.appendChild(showing);
    const messages = el('div', 'transcript-messages');
    messages.id = 'transcript-messages';
    card.appendChild(messages);
    renderTranscriptMessages();
  } catch {
    title.textContent = transcriptPlain() ? 'Could not reach ${BRAND.proseName} on this computer' : 'Transcript fetch failed';
    card.appendChild(el('p', 'transcript-meta', 'The page lost its connection to the ${BRAND.proseName} program running locally. Check that ${BRAND.proseName} is still running, then try again.'));
  }
}
document.addEventListener('click', (e) => {
  const btn = e.target && e.target.closest ? e.target.closest('.transcript-btn') : null;
  if (btn && btn.dataset.sessionId) openTranscript(btn.dataset.sessionId, btn);
});
document.addEventListener('keydown', (e) => {
  const panel = document.getElementById('transcript-panel');
  if (e.key === 'Escape' && panel && !panel.hidden && palette.hidden) closeTranscript();
});

render(state);
const source = new EventSource('/api/events');
source.addEventListener('open', () => connectionEvent('open', source.readyState));
source.addEventListener('error', () => connectionEvent('error', source.readyState));
// Daemon wind-down: say "FeverBug stopped" (terminal state) and close
// the EventSource so it does not hammer a dead port forever or
// silently reconnect to a different daemon later.
source.addEventListener('shutdown', () => { connectionEvent('shutdown', source.readyState); source.close(); });
source.addEventListener('state', (e) => { connectionEvent('message', source.readyState); try { render(JSON.parse(e.data)); } catch {} });
source.addEventListener('telemetry', (e) => { connectionEvent('message', source.readyState); try { const t = JSON.parse(e.data); renderBand(t.band); lastHealth = t.health; lastHealthSuffix = 'live'; refreshConnectionChrome(); } catch {} });
`;

/** P7 M5 Intelligence section (§15): ladder, why-this-model, escalations, tribunal, budgets, memories, success rates, provider health, hardware. */
export function renderHybridBench(info: HybridBenchBoardInfo | null): string {
  if (!info) return `<h3>Hybrid bench (§18)</h3><p class="empty">No hybrid bench run yet — <code>ra bench hybrid run --suite all</code>.</p>`;
  const rows = info.arms.map((a) =>
    `<tr><td class="mono" data-label="Arm">${escapeHtml(a.arm)}</td><td class="num" data-label="Verified">${a.verified.toFixed(3)}</td><td class="num" data-label="Local-exec share">${a.localExecShare.toFixed(3)}</td><td class="num" data-label="Cloud calls/done">${a.cloudCallsPerCompleted?.toFixed(2) ?? "—"}</td><td class="num" data-label="Cost/done">${a.costPerCompletedUsd != null ? `$${a.costPerCompletedUsd.toFixed(4)}` : "—"}</td><td class="dim" data-label="Cell errors">${escapeHtml(a.cellErrors)}</td></tr>`,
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
    `<tr><td class="mono" data-label="Level">L${t.index} ${escapeHtml(t.level)}</td><td class="mono" data-label="Model">${escapeHtml(t.model ?? "(deterministic)")}</td><td data-label="Route">${escapeHtml(t.endpointClass)}</td><td class="dim" data-label="Source">${escapeHtml(t.source)}${t.allowCloud != null ? ` · allow_cloud=${t.allowCloud}` : ""}</td></tr>`,
  ).join("");
  const activeLine = snap.active
    ? `<p id="intel-active">Active: <strong>${escapeHtml(snap.active.level)}</strong> · <span class="mono">${escapeHtml(snap.active.model ?? "—")}</span> (${escapeHtml(snap.active.localOrCloud)}) · objective: ${escapeHtml(snap.active.objective)} · <span class="dim">${escapeHtml(snap.active.at)}</span></p>`
    : `<p class="empty">No routing decision recorded yet.</p>`;
  const why = snap.whyThisModel
    ? `<details class="intel-why" open><summary>Why this model (latest routing decision)</summary><pre class="diff">${escapeHtml(snap.whyThisModel)}</pre></details>`
    : "";
  const escRows = snap.escalations.length
    ? snap.escalations.map((e) => `<tr><td class="mono" data-label="At">${escapeHtml(e.at)}</td><td data-label="Trigger">${escapeHtml(e.trigger)}</td><td class="mono" data-label="Route">${escapeHtml(e.from)}${e.to ? ` → ${escapeHtml(e.to)}` : ""}</td><td data-label="Outcome">${e.resolved != null ? `resolved=${e.resolved}` : e.deniedBy ? `denied: ${escapeHtml(e.deniedBy)}` : "open"}</td><td class="dim" data-label="Reason">${escapeHtml(e.reason)}</td></tr>`).join("")
    : `<tr><td colspan="5" class="dim">No escalations recorded.</td></tr>`;
  const tribRows = snap.tribunal.recent.length
    ? snap.tribunal.recent.map((t) => `<tr><td class="mono" data-label="At">${escapeHtml(t.at)}</td><td data-label="Verdict"><span class="gate ${t.verdict === "pass" ? "gate-pass" : "gate-fail"}">${escapeHtml(t.verdict.toUpperCase())}</span></td><td class="mono" data-label="Builder">${escapeHtml(t.builderModel)}</td><td class="dim" data-label="Roles">${escapeHtml(t.roles)}</td></tr>`).join("")
    : `<tr><td colspan="4" class="dim">No tribunal verdicts yet.</td></tr>`;
  const memRows = snap.memories.recent.length
    ? snap.memories.recent.map((m) => `<tr><td class="mono" data-label="At">${escapeHtml(m.at)}</td><td class="mono" data-label="Experience">${escapeHtml(m.experienceId)}</td><td class="num" data-label="Score">${m.score.toFixed(2)}</td><td data-label="Applied">${m.applied ? "applied" : "not applied"}</td><td class="dim" data-label="Strategy">${escapeHtml(m.strategy ?? "")}</td></tr>`).join("")
    : `<tr><td colspan="5" class="dim">No memories retrieved yet.</td></tr>`;
  const rateRows = snap.successRates.length
    ? snap.successRates.map((r) => `<tr><td class="mono" data-label="Model">${escapeHtml(r.model)}</td><td class="num" data-label="pass@1">${r.bestPassAt1?.toFixed(3) ?? "—"}</td><td data-label="Health">${escapeHtml(r.health)}</td><td data-label="Cost">${escapeHtml(r.costClass)}</td><td class="num" data-label="Tool reliability">${r.toolReliability == null ? "unrecorded" : r.toolReliability.toFixed(3)}</td></tr>`).join("")
    : `<tr><td colspan="5" class="dim">No measured models in the capability registry yet.</td></tr>`;
  const healthRows = snap.providerHealth.length
    ? snap.providerHealth.map((h) => `<tr><td class="mono" data-label="Provider">${escapeHtml(h.provider)}${h.model ? `/${escapeHtml(h.model)}` : ""}</td><td data-label="Status">${h.ok ? "OK" : `DOWN${h.errorKind ? ` (${escapeHtml(h.errorKind)})` : ""}`}</td><td class="mono" data-label="Probed">${escapeHtml(h.at)}${h.stale ? " · STALE" : ""}</td><td class="dim" data-label="Detail">${escapeHtml(h.detail ?? "")}</td></tr>`).join("")
    : `<tr><td colspan="4" class="dim">No probe records yet — run <code>ra provider probe &lt;name&gt;</code>.</td></tr>`;
  const laneRows = snap.budgets.lanes.map((l) =>
    `<tr><td data-label="Lane">${escapeHtml(l.lane)}</td><td class="num" data-label="Used">${Math.round(l.fraction * 100)}%</td><td class="num" data-label="Tokens">${fmtTokens(l.usedTokens)}/${l.capTokens != null ? fmtTokens(l.capTokens) : "uncapped"}</td><td class="num" data-label="Requests">${l.requests} req</td></tr>`,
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

// ---------------------------------------------------------------- P9 modes
// Two audiences, one Board (director order 2026-12-13). Starter is the
// default for new users: plain words, one big composer, teaching empty
// states. Advanced keeps every existing Board surface. Both are
// server-rendered; CSS shows one, the header toggle (persisted in
// localStorage `ra-board-mode`, `?mode=` overrides) switches. Neither
// mode hides the door to the other.

export type BoardMode = "starter" | "advanced";

const ICON_PLAY = `<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false"><path d="M3 1.5v11l9-5.5z" fill="currentColor"/></svg>`;
const ICON_STOP = `<svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true" focusable="false"><rect x="2" y="2" width="10" height="10" fill="currentColor"/></svg>`;
const ICON_UNDO = `<svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M6 3 2.5 6.5 6 10" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3 6.5h6a4 4 0 0 1 0 8H7" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>`;
const ICON_SPARK = `<svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M8 1l1.7 5.3L15 8l-5.3 1.7L8 15l-1.7-5.3L1 8l5.3-1.7z" fill="currentColor"/></svg>`;
// Crafted picture glyph for Attach (frame + sun + hills), currentColor.
const ICON_PICTURE = `<svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><rect x="1.5" y="2.5" width="13" height="11" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="5.2" cy="6" r="1.4" fill="currentColor"/><path d="M2 12.5 6 8.5l2.6 2.6L11 8.7l3 3.8" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>`;

const STARTER_TEMPLATES: Array<{ label: string; text: string }> = [
  { label: "A landing page for…", text: "Build a landing page for " },
  { label: "Fix a bug in…", text: "Fix the bug in " },
  { label: "A small game…", text: "Make a small game where " },
  { label: "Explain this code…", text: "Explain what this code does, in plain words: " },
  { label: "Tidy up my project…", text: "Tidy up my project: rename unclear things and remove dead code, but change no behaviour. Start with " },
  { label: "Write tests for…", text: "Write tests for " },
];

/** Plain-words status for starter mode — no internal vocabulary. */
export function plainStatus(status: TreeStatus): { word: string; cls: string } {
  switch (status) {
    case "running": return { word: "Working", cls: "working" };
    case "done": return { word: "Finished", cls: "finished" };
    case "error": return { word: "Needs attention", cls: "attention" };
    case "cancelled": return { word: "Stopped", cls: "stopped" };
    case "saved": return { word: "Saved", cls: "saved" };
  }
}

function plainDuration(ms: number): string {
  if (ms < 1000) return "under a second";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} second${s === 1 ? "" : "s"}`;
  const m = Math.floor(s / 60);
  return `${m} minute${m === 1 ? "" : "s"}`;
}

function renderStarterStatus(state: BoardState): string {
  const band = state.band;
  if (band.runningNodes > 0) {
    const what = escapeHtml(band.starterActiveTask || (band.activeTask ? plainTaskTitle(band.activeTask) : "your request"));
    return `<h3>Working now</h3><p class="status-live">${what} — started ${escapeHtml(plainDuration(band.activeElapsedMs))} ago. You can watch here; this page updates itself.</p>`;
  }
  return `<h3>Ready when you are</h3><p>Nothing is running right now. Describe what you want above, then press <strong>Run</strong>. Nothing changes on your computer until you do.</p>`;
}

function renderStarterResult(state: BoardState): string {
  const latest = state.tasks.find((t) => t.status === "done" || t.status === "error");
  const undoPoint = state.checkpoints[0];
  if (!latest && !undoPoint) {
    return `<div class="teaching-empty"><strong>Your results will land here.</strong> After a run you will see, in plain words, what was made, whether the automatic checks passed, and how to undo it if you do not like it.</div>`;
  }
  const lines: string[] = [];
  if (latest) {
    const st = plainStatus(latest.status);
    lines.push(`<p><span class="plain-pill plain-pill-${st.cls}">${st.word}</span> <span class="result-strong">${escapeHtml(latest.starterTitle || plainTaskTitle(latest.title))}</span></p>`);
    lines.push(`<p>Took ${escapeHtml(plainDuration(latest.durationMs))}. Automatic checks: ${latest.tests === "pass" ? "passed" : latest.tests === "fail" ? "failed — open Advanced mode or ask for a fix" : "not run for this piece of work"}.</p>`);
    if (latest.costUsd > 0) lines.push(`<p>Cost so far for this piece of work: ${fmtUsd(latest.costUsd)}. ${escapeHtml(state.band.priceTable.plainLabel)}</p>`);
  }
  if (undoPoint) {
    lines.push(`<p>Undo point saved: a copy of ${undoPoint.files.length} file${undoPoint.files.length === 1 ? "" : "s"} from before the last change (${escapeHtml(plainFileList(undoPoint.files))}). Press <strong>Undo</strong> above to see exactly what going back would do.</p>`);
  }
  return `<div class="result-card"><h3>Latest result</h3>${lines.join("")}<button type="button" class="btn btn-small copy-btn" data-copy-result aria-live="polite">Copy result</button></div>`;
}

export function renderStarterRecent(state: BoardState, now: number = Date.now()): string {
  const rows = state.tasks.slice(0, 6);
  if (!rows.length) {
    return `<div class="teaching-empty"><strong>Nothing here yet — that is normal.</strong> Your first request will appear in this list so you can see what happened and when.</div>`;
  }
  return `<ul class="recent-list">${rows.map((t) => {
    const st = plainStatus(t.status);
    const when = t.starterWhen || plainWhen(t.startedAt, now);
    const title = t.starterTitle || plainTaskTitle(t.title);
    return `<li><span class="plain-pill plain-pill-${st.cls}">${st.word}</span><span class="recent-title">${escapeHtml(title)}</span><span class="recent-when">${escapeHtml(when)}</span></li>`;
  }).join("")}</ul>`;
}

function renderUndoPanel(state: BoardState): string {
  const undoPoint = state.checkpoints[0];
  if (!undoPoint) {
    return `<h3>Undo</h3><div class="undo-body" aria-live="polite"><p>There is nothing to undo yet. Before ${BRAND.proseName} changes any file it saves a copy of the original — that copy becomes your undo point, and it will be listed here.</p></div>`;
  }
  // Server-rendered first paint; opening the panel fetches a live
  // preview (POST /api/undo/preview) and replaces this body — nothing
  // is restored until "Yes, undo it" confirms that exact preview.
  return `<h3>Undo the last change</h3>
<div class="undo-body" aria-live="polite">
<p>Before the last change, ${BRAND.proseName} saved copies of ${undoPoint.files.length} file${undoPoint.files.length === 1 ? "" : "s"} (${escapeHtml(plainFileList(undoPoint.files))}). Opening this panel checks exactly what undoing would do — nothing changes until you say yes.</p>
</div>`;
}

/** Starter mode (P9.1): composer, templates, PromptUp, plain status. */
export function renderStarter(state: BoardState): string {
  const chips = STARTER_TEMPLATES.map((t) =>
    `<li><button type="button" class="template-chip" data-template="${escapeHtml(t.text)}" aria-label="Start with: ${escapeHtml(t.label)}">${escapeHtml(t.label)}</button></li>`,
  ).join("");
  return `<div id="starter-mode">
<div class="starter-hero">
<h2>What do you want to build?</h2>
<p>Say it in your own words. ${BRAND.proseName} reads your project, makes the change, and checks its own work. You stay in charge: nothing runs until you press Run, and every change can be undone.</p>
</div>
<div class="composer">
<label for="composer-input">Describe it like you would to a helpful colleague</label>
<div class="composer-skill" id="composer-skill" hidden aria-live="polite"><span class="composer-skill-text" id="composer-skill-text"></span><button type="button" class="btn btn-small" id="composer-skill-remove" aria-label="Do not use this skill for the next run">Remove skill</button></div>
<ul class="composer-attachments" id="composer-attachments" hidden aria-live="polite" aria-label="Pictures attached to your next request"></ul>
<textarea id="composer-input" rows="5" maxlength="50000" placeholder="For example: a one-page website for my bakery, with opening hours and a big photo at the top" aria-describedby="composer-hint composer-count"></textarea>
<div class="composer-meta"><span id="composer-hint">Tip: say what it is for, who will use it, and what “done” looks like. You can attach up to 4 pictures (png, jpeg, gif or webp, 5 MB each) — press Attach a picture, drop them here, or paste one in. Or press Improve my words and ${BRAND.proseName} will help you sharpen it. While words here are unsent, this page will warn you before a reload or close can lose them.</span><span id="composer-count">0 / 50,000</span></div>
<ul class="template-chips" aria-label="Starter ideas">${chips}</ul>
<div class="composer-actions">
<button type="button" class="btn btn-primary" id="run-btn" aria-label="Run what I wrote">${ICON_PLAY}Run</button>
<button type="button" class="btn" id="promptup-btn" aria-label="Improve my words with PromptUp">${ICON_SPARK}Improve my words</button>
<button type="button" class="btn" id="attach-btn" aria-label="Attach a picture to your next request" aria-describedby="composer-hint">${ICON_PICTURE}Attach a picture</button>
<input type="file" id="attach-input" accept="image/png,image/jpeg,image/gif,image/webp" multiple tabindex="-1" aria-hidden="true">
<button type="button" class="btn" id="stop-btn" disabled aria-label="Stop the current work" title="Nothing is running from this page">${ICON_STOP}Stop</button>
<button type="button" class="btn" id="undo-btn" aria-expanded="false" aria-controls="undo-panel">${ICON_UNDO}Undo</button>
<p class="action-note" id="stop-note">Stop lights up while work you started here is running. Before ${BRAND.proseName} changes files or runs commands, it asks you here first.</p>
</div>
<div id="promptup-panel" hidden role="region" aria-label="Improved wording, before and after">
<h3>Here is a sharper version — you choose</h3>
<div class="promptup-cols">
<div class="promptup-col"><h4>Your words</h4><p class="promptup-text" id="promptup-before"></p></div>
<div class="promptup-col"><h4>Improved</h4><p class="promptup-text" id="promptup-after"></p></div>
</div>
<h4>What changed, and why</h4>
<ul id="promptup-changes"></ul>
<div class="composer-actions">
<button type="button" class="btn btn-primary" id="promptup-accept">Use the improved version</button>
<button type="button" class="btn" id="promptup-edit">Edit it myself</button>
<button type="button" class="btn" id="promptup-keep">Keep mine</button>
</div>
<p class="action-note">Your original words are never replaced without you pressing a button.</p>
</div>
<div id="undo-panel" hidden role="region" aria-label="Undo the last change">${renderUndoPanel(state)}</div>
</div>
<div id="starter-status" role="status" aria-live="polite">${renderStarterStatus(state)}</div>
<div id="starter-hooks">${renderStarterHookPractice(state)}</div>
<div id="approval-panel" hidden role="region" aria-label="${BRAND.proseName} needs your okay"></div>
<p id="approval-announcer" class="sr-only" role="status" aria-live="polite"></p>
<p id="completion-announcer" class="sr-only" role="status" aria-live="polite"></p>
<div id="run-result" hidden role="region" aria-label="Result of your last run"></div>
<div id="starter-result">${renderStarterResult(state)}</div>
<div class="starter-section" aria-labelledby="how-heading">
<h3 id="how-heading">How this works</h3>
<ol class="how-steps">
<li><strong>Describe it</strong>Plain words are fine. Vague is okay too — Improve my words helps you add the missing details.</li>
<li><strong>${BRAND.proseName} does the work</strong>It reads your project first, makes the smallest change that does the job, then runs automatic checks.</li>
<li><strong>You decide</strong>Read the result here. Happy? Keep going. Not happy? Undo puts every file back how it was.</li>
</ol>
</div>
<div class="starter-section" aria-labelledby="skills-heading">
<h3 id="skills-heading">Skills — ready-made recipes</h3>
<p class="lede">Skills are saved know-how ${BRAND.proseName} can follow: how to tidy code, how to write checks first, how to ship safely. Press Read this skill to see the exact instructions first, or Use this skill and ${BRAND.proseName} will follow that recipe for your next request — or just describe the job and ${BRAND.proseName} will use what fits. Found a skill somewhere else? Add it below — ${BRAND.proseName} checks it first, shows you exactly what would be added, and labels where it came from. Changed your mind about one? Remove… on its card shows exactly what would go, and what is underneath, before anything is deleted. Want ${BRAND.proseName} to remember your own recipe? Make your own skill below — plain words, checked first, saved to your personal skills. Typo in one of yours? Edit this skill on its card fixes the words without leaving this page.</p>
${renderSkillSearch(false)}
<ul class="skill-cards" id="skills-cards"><li class="teaching-empty"><strong>Looking for skills…</strong> If none are installed yet, this space will say so plainly — everything above still works without them.</li></ul>
<div class="skill-show-out" id="skill-show-out" aria-live="polite"></div>
<div class="skill-edit-out" id="skill-edit-out" aria-live="polite"></div>
<div class="skill-remove-out" id="skill-remove-out" aria-live="polite"></div>
${renderSkillImportPanel(false)}
${renderSkillNewPanel(false)}
</div>
<div class="starter-section" aria-labelledby="workflows-heading">
<h3 id="workflows-heading">Saved workflows — ready-made multi-step jobs</h3>
<p class="lede">A workflow is a saved plan ${BRAND.proseName} can run for you: several steps in order, with checks along the way. You always see the full plan first — what each step does, whether it can change files, and what it may cost — and nothing runs until you approve that exact plan. Listing them reads each workflow file on this computer to show its plan; running one is always your explicit choice.</p>
<div id="workflow-launcher"><p class="teaching-empty"><strong>Looking for saved workflows…</strong> If none are saved yet, this space will say so plainly.</p></div>
</div>
<div class="starter-section" aria-labelledby="recent-heading">
<h3 id="recent-heading">Recent work</h3>
<div id="starter-recent">${renderStarterRecent(state)}</div>
</div>
<div class="starter-section" aria-labelledby="conversations-heading">
<h3 id="conversations-heading">Your past conversations</h3>
<p class="lede">Every conversation is saved on this computer. Read one back any time to see exactly what you asked and what ${BRAND.proseName} answered.</p>
${renderConversationSearch(false)}
<div id="starter-conversations">${renderStarterConversations(state)}</div>
<p class="lede">Want every dial and number? <button type="button" class="btn" id="starter-to-advanced">Open Advanced mode</button></p>
</div>
</div>`;
}


/**
 * Skills search/filter (P9 queue): one shared query drives the
 * starter cards and the advanced registry. Server-rendered hidden;
 * the client reveals it only once enough skills are loaded for
 * filtering to help (SKILL_SEARCH_MIN), so no-JS and small lists
 * stay uncluttered and whole.
 */
export function renderSkillSearch(detail: boolean): string {
  const sfx = detail ? "-adv" : "";
  const label = detail ? "Filter skills" : "Find a skill";
  const placeholder = detail
    ? "Name, description, source, or path"
    : "Try a word like tidy, checks, or ship";
  const clearLabel = detail
    ? "Clear the skill filter and show every skill"
    : "Clear the search and show every skill";
  return `<div class="skill-search" id="skills-search-wrap${sfx}" hidden>
<div class="skill-search-field"><label for="skills-search${sfx}">${label}</label>
<input type="search" id="skills-search${sfx}" maxlength="200" autocomplete="off" spellcheck="false" placeholder="${placeholder}" aria-describedby="skills-search-count${sfx}"></div>
<button type="button" class="btn" id="skills-search-clear${sfx}" aria-label="${clearLabel}" hidden>Clear</button>
<p class="skill-search-count" id="skills-search-count${sfx}" aria-live="polite"></p>
</div>`;
}

/**
 * Conversations search/filter (P9 queue): one shared query drives
 * the starter list and the advanced sessions table. Server-rendered
 * hidden; the client reveals it only once enough conversations are
 * loaded for filtering to help (CONVERSATION_SEARCH_MIN, mirroring
 * skills), so no-JS and small lists stay uncluttered and whole.
 */
export function renderConversationSearch(detail: boolean): string {
  const sfx = detail ? "-adv" : "";
  const label = detail ? "Filter sessions" : "Find a past conversation";
  const placeholder = detail
    ? "Preview, session id, cwd, date, or model"
    : "Try a word from what you asked, or the project name";
  const clearLabel = detail
    ? "Clear the session filter and show every loaded session"
    : "Clear the search and show your newest conversations again";
  return `<div class="conversation-search" id="conversations-search-wrap${sfx}" hidden>
<div class="conversation-search-field"><label for="conversations-search${sfx}">${label}</label>
<input type="search" id="conversations-search${sfx}" maxlength="200" autocomplete="off" spellcheck="false" placeholder="${placeholder}" aria-describedby="conversations-search-count${sfx}"></div>
<button type="button" class="btn" id="conversations-search-clear${sfx}" aria-label="${clearLabel}" hidden>Clear</button>
<p class="conversation-search-count" id="conversations-search-count${sfx}" aria-live="polite"></p>
</div>`;
}

/**
 * "Add a skill" panel (P9 queue): paste a SKILL.md or give a link,
 * preview in plain words, then confirm with a one-time approval.
 * Starter copy is plain; advanced adds the raw contract. One shared
 * client factory drives both (ids suffixed -adv in advanced).
 */
export function renderSkillImportPanel(detail: boolean): string {
  const sfx = detail ? "-adv" : "";
  const heading = detail ? "Add a skill (import)" : "Add a skill";
  const lede = detail
    ? `Paste a SKILL.md or give an https URL. Preview validates the full import contract and hashes the exact bytes (<code>POST /api/skills/import/preview</code>); confirm installs exactly those bytes with the one-time token (<code>POST /api/skills/import/confirm</code>), deny installs nothing (<code>POST /api/skills/import/deny</code>). The client never names a path: user target is <code>~/.ra/skills</code>, project target derives from the daemon cwd. Collision needs an explicit replace confirmation naming what it shadows; provenance lands in <code>.ra-import.json</code>, untrusted, scripts never run.`
    : `Found a skill somewhere else? Paste its text or a link to it. ${BRAND.proseName} checks it first and shows you exactly what would be added, where it came from, and whether the name is already taken — nothing is added until you say yes. Added skills are labelled with where they came from, and ${BRAND.proseName} never runs scripts for them.`;
  const pasteHelp = detail
    ? "Whole SKILL.md, frontmatter name + description required, 256 KiB cap."
    : `Copy the whole file. It starts with a small header naming the skill, then the instructions ${BRAND.proseName} should follow.`;
  const urlHelp = detail
    ? "Https only (plain http to loopback), one SKILL.md, redirects re-checked, query redacted from provenance."
    : `A link straight to one SKILL.md file. ${BRAND.proseName} fetches it, checks it, and shows you what arrived before adding anything.`;
  const targetUser = detail ? "User — ~/.ra/skills (every project)" : "For me, in every project";
  const targetProject = detail ? "Project — .ra/skills in the daemon cwd" : "Only this project";
  const checkLabel = detail ? "Preview import" : "Check it first";
  return `<div class="skill-import" id="skill-import${sfx}" aria-labelledby="skill-import-heading${sfx}">
<h4 id="skill-import-heading${sfx}">${heading}</h4>
<p class="skill-import-lede">${lede}</p>
<fieldset class="mode-choice skill-import-kind"><legend>${detail ? "Source" : "How are you adding it?"}</legend>
<label><input type="radio" name="skill-import-kind${sfx}" value="paste" checked><span><strong>${detail ? "Paste SKILL.md" : "Paste the skill text"}</strong>${detail ? "Bytes are validated and hash-bound at preview." : "You already have the words — paste them below."}</span></label>
<label><input type="radio" name="skill-import-kind${sfx}" value="url"><span><strong>${detail ? "Fetch from URL" : "Give a link"}</strong>${detail ? "Fetched and hashed at preview; confirm never re-fetches." : `${BRAND.proseName} fetches the file and shows you what arrived.`}</span></label>
</fieldset>
<div class="skill-import-fieldwrap" id="skill-import-paste-wrap${sfx}">
<label class="skill-import-field" for="skill-import-text${sfx}">${detail ? "SKILL.md text" : "Skill text (the whole SKILL.md)"}<span class="input-help">${pasteHelp}</span></label>
<textarea id="skill-import-text${sfx}" rows="7" maxlength="300000" spellcheck="false" placeholder="---&#10;name: my-skill&#10;description: What this skill helps with&#10;---&#10;&#10;# My skill&#10;&#10;Instructions ${BRAND.proseName} should follow…" aria-label="${detail ? "SKILL.md text to import" : "Skill text to add"}"></textarea>
</div>
<div class="skill-import-fieldwrap" id="skill-import-url-wrap${sfx}" hidden>
<label class="skill-import-field" for="skill-import-url${sfx}">${detail ? "SKILL.md URL" : "Link to the SKILL.md file"}<span class="input-help">${urlHelp}</span></label>
<input id="skill-import-url${sfx}" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="Link to one SKILL.md file" aria-label="${detail ? "SKILL.md URL to import" : "Link to the skill file"}">
</div>
<label class="skill-import-field" for="skill-import-target${sfx}">${detail ? "Install target" : "Where should it live?"}</label>
<select id="skill-import-target${sfx}" aria-label="${detail ? "Install target" : "Where the skill should live"}">
<option value="user">${targetUser}</option>
<option value="project">${targetProject}</option>
</select>
<div class="composer-actions">
<button type="button" class="btn btn-primary" id="skill-import-preview-btn${sfx}" aria-label="${detail ? "Preview this skill import" : "Check this skill before adding it"}">${checkLabel}</button>
<p class="action-note">${detail ? "Preview mutates nothing. Deny, expiry, changed collision state, or a replayed token install nothing." : "Checking adds nothing. You will see the name, what it does, and where it came from, then decide."}</p>
</div>
<div class="skill-import-out" id="skill-import-out${sfx}" aria-live="polite"></div>
</div>`;
}

/**
 * Board "Make your own skill" panel (P9 queue): plain-words form →
 * preview (derived name, shadow/hidden state, secrets refused) →
 * one-time confirm writes exactly the previewed SKILL.md to personal
 * skills. Starter and advanced share the markup; advanced adds the
 * raw contract. See board-skills-new.ts.
 */
export function renderSkillNewPanel(detail: boolean): string {
  const sfx = detail ? "-adv" : "";
  const heading = detail ? "Make a skill (new SKILL.md)" : "Make your own skill";
  const lede = detail
    ? `Plain words in, one <code>SKILL.md</code> out: preview derives the kebab-case name, refuses secret-looking text and existing personal folders, states shadow/hidden state against project/bundled copies, and hashes the exact bytes (<code>POST /api/skills/new/preview</code>); confirm writes exactly those bytes to <code>~/.ra/skills/&lt;name&gt;/SKILL.md</code> with the one-time token (<code>POST /api/skills/new/confirm</code>), deny creates nothing (<code>POST /api/skills/new/deny</code>). The client never names a path; project-target creation stays import/CLI.`
    : `Teach ${BRAND.proseName} your own recipe: name it in plain words, say what it does, and write the steps ${BRAND.proseName} should follow. ${BRAND.proseName} checks it first and shows you exactly what would be saved — and whether another copy would still win — before anything is created. It lives in your personal skills, for every project, and you can remove it any time.`;
  const titleHelp = detail
    ? "Plain words; the kebab-case skill name is derived at preview (max 64 chars)."
    : `A few plain words, like Check my spelling. ${BRAND.proseName} turns it into the skill's name.`;
  const descHelp = detail
    ? "One line, max 240 chars; becomes the frontmatter description shown in the registry."
    : "One line. This is what you will see on its card.";
  const whenHelp = detail
    ? "Optional; becomes the when-to-use frontmatter hint, max 240 chars."
    : `Optional. The situation where ${BRAND.proseName} should reach for this recipe.`;
  const instrHelp = detail
    ? "Markdown body, max 8,000 chars (the injection cap). $ARGUMENTS marks where the task lands; without it the task is appended. Secret-looking text is refused — the body is shown to the model when used."
    : `The steps ${BRAND.proseName} should follow, in your own words. Write \$ARGUMENTS where the job you type later should land — or leave it out and ${BRAND.proseName} adds your job at the end. Never paste passwords or keys: ${BRAND.proseName} shows these words to the AI when the skill is used, and will refuse secret-looking text.`;
  const checkLabel = detail ? "Preview new skill" : "Check it first";
  return `<div class="skill-import skill-new" id="skill-new${sfx}" aria-labelledby="skill-new-heading${sfx}">
<h4 id="skill-new-heading${sfx}">${heading}</h4>
<p class="skill-import-lede">${lede}</p>
<label class="skill-import-field" for="skill-new-title${sfx}">${detail ? "Name (plain words)" : "Name your skill"}<span class="input-help">${titleHelp}</span></label>
<input id="skill-new-title${sfx}" type="text" maxlength="120" autocomplete="off" placeholder="${detail ? "Check my spelling" : "Check my spelling"}" aria-label="${detail ? "New skill name in plain words" : "Name your skill"}">
<label class="skill-import-field" for="skill-new-description${sfx}">${detail ? "Description" : "What does it do?"}<span class="input-help">${descHelp}</span></label>
<input id="skill-new-description${sfx}" type="text" maxlength="240" autocomplete="off" placeholder="Proofreads words and lists every fix" aria-label="${detail ? "New skill description" : "What the skill does, in one line"}">
<label class="skill-import-field" for="skill-new-when${sfx}">${detail ? "When to use (optional)" : `When should ${BRAND.proseName} use it? (optional)`}<span class="input-help">${whenHelp}</span></label>
<input id="skill-new-when${sfx}" type="text" maxlength="240" autocomplete="off" placeholder="Before anything is published" aria-label="${detail ? "New skill when-to-use hint" : `When ${BRAND.proseName} should use this skill`}">
<label class="skill-import-field" for="skill-new-instructions${sfx}">${detail ? "Instructions (SKILL.md body)" : `Instructions for ${BRAND.proseName}`}<span class="input-help">${instrHelp}</span></label>
<textarea id="skill-new-instructions${sfx}" rows="7" maxlength="8000" spellcheck="false" placeholder="1. Read the text I give you: $ARGUMENTS&#10;2. List every spelling fix, one per line.&#10;3. Ask before changing any file." aria-label="${detail ? "New skill instructions" : `Instructions ${BRAND.proseName} should follow`}"></textarea>
<div class="composer-actions">
<button type="button" class="btn btn-primary" id="skill-new-preview-btn${sfx}" aria-label="${detail ? "Preview this new skill" : "Check this skill before creating it"}">${checkLabel}</button>
<p class="action-note">${detail ? "Preview mutates nothing. Deny, expiry, changed shadow state, or a replayed token create nothing; an existing personal folder is never overwritten." : "Checking creates nothing. You will see the name, where it lives, and whether another copy would still win, then decide."}</p>
</div>
<div class="skill-import-out" id="skill-new-out${sfx}" aria-live="polite"></div>
</div>`;
}

/** Advanced skills registry shell (P9.2); rows fill from /api/skills. */
export function renderSkillsRegistry(): string {
  return `<p class="note">Native skills registry (bundled + user + project), loaded live from <code>GET /api/skills</code>. Starter mode shows the same list as friendly cards. Read… opens the exact SKILL.md body, provenance and path (<code>POST /api/skills/show</code>, name only, capped at the injection cap; reading is not a use). Remove… previews the exact folder, shadow/reveal state, provenance and usage before a one-time confirm token deletes anything (<code>POST /api/skills/remove/preview|confirm|deny</code>); bundled and compat copies are refused by name, the client never names a path. Make your own skill (<code>POST /api/skills/new/preview|confirm|deny</code>) derives the kebab name from plain words, refuses secret-looking text and overwrites, states shadow/hidden state, and writes exactly the previewed SKILL.md to <code>~/.ra/skills</code>. Edit… (<code>POST /api/skills/edit/load</code> + <code>POST /api/skills/edit</code>, name only) edits the winning ${BRAND.proseName}-owned copy with the name fixed, unknown frontmatter preserved, save bound to the loaded file hash; bundled/compat copies refuse by name, starter locks secret-bearing skills, imported edits are annotated user-modified.</p>
${renderSkillSearch(true)}
<div id="skills-registry"><p class="empty">Loading skills…</p></div>
<div class="skill-show-out" id="skill-show-out-adv" aria-live="polite"></div>
<div class="skill-edit-out" id="skill-edit-out-adv" aria-live="polite"></div>
<div class="skill-remove-out" id="skill-remove-out-adv" aria-live="polite"></div>
${renderSkillImportPanel(true)}
${renderSkillNewPanel(true)}`;
}

// mode "advanced" commands (section jumps into the full Board) are
// hidden while the Board is in Starter, so plain-words mode never
// lists MoA/harness/worktree jargon; "Switch to Advanced mode" stays
// visible in both as the door. Starter actions stay visible in
// Advanced too (they switch back), PROVISIONAL.
const PALETTE_COMMANDS: Array<{ action: string; label: string; hint: string; mode: "both" | "advanced" }> = [
  { action: "mode-starter", label: "Switch to Starter mode", hint: "plain words" , mode: "both" },
  { action: "mode-advanced", label: "Switch to Advanced mode", hint: "full Board" , mode: "both" },
  { action: "focus-composer", label: "Write a request", hint: "plain words" , mode: "both" },
  { action: "promptup", label: "Improve my words (PromptUp)", hint: "plain words" , mode: "both" },
  { action: "run", label: "Run what I wrote", hint: "plain words" , mode: "both" },
  { action: "jump-board-section", label: "Jump: Past tasks", hint: "advanced" , mode: "advanced" },
  { action: "jump-tree-section", label: "Jump: Agent tree", hint: "advanced" , mode: "advanced" },
  { action: "jump-intelligence-section", label: "Jump: Intelligence", hint: "advanced" , mode: "advanced" },
  { action: "jump-moa-section", label: "Jump: MoA proposals and critics", hint: "advanced" , mode: "advanced" },
  { action: "jump-swarm-section", label: "Jump: Swarm worktrees", hint: "advanced" , mode: "advanced" },
  { action: "jump-diff-section", label: "Jump: Checkpoints and diffs", hint: "advanced" , mode: "advanced" },
  { action: "jump-providers-section", label: "Jump: Providers", hint: "advanced" , mode: "advanced" },
  { action: "jump-harness-section", label: "Jump: Harness matrix and gate", hint: "advanced" , mode: "advanced" },
  { action: "jump-skills-section", label: "Jump: Skills registry", hint: "advanced" , mode: "advanced" },
  { action: "jump-sessions-section", label: "Jump: Sessions", hint: "advanced" , mode: "advanced" },
  { action: "read-conversation", label: "Read a past conversation", hint: "plain words" , mode: "both" },
  { action: "run-workflow", label: "Run a saved workflow", hint: "plain words · plan preview first" , mode: "both" },
  { action: "undo", label: "Undo the last change", hint: "plain words · preview first" , mode: "both" },
  { action: "add-skill", label: "Add a skill", hint: "plain words · check first, then add" , mode: "both" },
  { action: "remove-skill", label: "Remove a skill", hint: "plain words · preview first, then remove" , mode: "both" },
  { action: "read-skill", label: "Read a skill", hint: "plain words · exact instructions, nothing runs" , mode: "both" },
  { action: "use-skill", label: "Use a skill", hint: "plain words · recipe for your next request" , mode: "both" },
  { action: "make-skill", label: "Make your own skill", hint: "plain words · your recipe, saved" , mode: "both" },
  { action: "edit-skill", label: "Edit a skill", hint: "plain words · fix its words" , mode: "both" },
];

export function renderPalette(): string {
  const items = PALETTE_COMMANDS.map((c, i) =>
    `<li role="option" id="palette-opt-${i}" data-action="${escapeHtml(c.action)}" data-palette-mode="${c.mode}" aria-selected="${i === 0 ? "true" : "false"}"><span>${escapeHtml(c.label)}</span><span class="palette-hint">${escapeHtml(c.hint)}</span></li>`,
  ).join("");
  return `<div id="palette-backdrop" hidden></div>
<div id="palette" hidden role="dialog" aria-modal="true" aria-label="Quick actions">
<input id="palette-input" type="text" placeholder="Type what you want to do…" aria-label="Search quick actions" role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant="palette-opt-0" autocomplete="off">
<ul id="palette-list" role="listbox" aria-label="Quick actions">${items}</ul>
<div class="palette-foot">Arrow keys to choose · Enter to go · Esc to close · Ctrl+K anywhere opens this</div>
</div>`;
}

export function renderBoard(
  state: BoardState,
  opts: { mode?: BoardMode; egyptian?: boolean } = {},
): string {
  // P10.5: hieroglyph brand only under explicit RA_EGYPTIAN opt-in.
  const eye = (opts.egyptian ?? egyptianStylingEnabled())
    ? `<span class="eye" aria-hidden="true">𓂀</span> `
    : "";
  // P12.5 slice 1: FEVERBUG beetle mark (registry tokens, decorative
  // — the h1 text carries the name). Same shapes as the favicon.
  const brandMark =
    `<svg class="brand-mark" width="26" height="26" viewBox="0 0 64 64" aria-hidden="true" focusable="false">` +
    `<path class="bm-antenna" d="M22 14 14 5M42 14 50 5" stroke="${BRAND.theme.dark.violet}" stroke-width="5" stroke-linecap="round" fill="none"/>` +
    `<circle cx="13" cy="5" r="3.5" fill="${BRAND.theme.dark.lime}"/><circle cx="51" cy="5" r="3.5" fill="${BRAND.theme.dark.cyan}"/>` +
    `<path class="bm-leg" d="M15 42 6 38M15 52 6 56M49 42 58 38M49 52 58 56" stroke="${BRAND.theme.dark.lime}" stroke-width="5" stroke-linecap="round" fill="none"/>` +
    `<ellipse class="bm-shell" cx="32" cy="47" rx="17" ry="14" fill="${BRAND.theme.dark.violet}"/>` +
    `<rect class="bm-stripe" x="29" y="35" width="6" height="24" rx="3" fill="${BRAND.theme.dark.lime}"/>` +
    `<rect x="15" y="12" width="34" height="26" rx="7" fill="${BRAND.theme.dark.cream}"/>` +
    `<rect x="19" y="16" width="26" height="18" rx="5" fill="${BRAND.theme.dark.void}"/>` +
    `<circle class="bm-eye" cx="26" cy="24" r="3.5" fill="${BRAND.theme.dark.lime}"/>` +
    `<rect x="35" y="20" width="7" height="7" rx="2" fill="${BRAND.theme.dark.cyan}"/></svg>`;
  const mode: BoardMode = opts.mode === "advanced" ? "advanced" : "starter";
  // Embedded JSON is the live slice only: the client render path
  // reads nothing else, and the static sections are already
  // server-rendered into the page above.
  const embedded = JSON.stringify(liveBoardState(state)).replace(/</g, "\\u003c");
  return `<!DOCTYPE html>
<html lang="en" data-theme="system"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="${BOARD_THEME_COLOR}">
<meta name="description" content="${BRAND.displayName} Board (formerly ${BRAND.formerly}) — build in plain words, or open every dial.">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<title>${BRAND.displayName} Board — formerly ${BRAND.formerly}</title>
<script>${THEME_INIT_JS}</script><style>${BOARD_CSS}</style></head>
<body data-mode="${mode}">
<a class="skip-link" href="#composer-input">Skip to writing your request</a>
<header><h1>${eye}${brandMark}${BRAND.displayName} <span class="brand-board">Board</span></h1><span class="sub">${BRAND.proseName} <span class="formerly">(formerly ${BRAND.formerly})</span> — build in plain words, or open every dial</span>
<div class="mode-toggle" role="group" aria-label="Board mode: Starter for plain words, Advanced for every detail">
<button type="button" id="mode-starter" aria-pressed="${mode === "starter" ? "true" : "false"}">Starter</button>
<button type="button" id="mode-advanced" aria-pressed="${mode === "advanced" ? "true" : "false"}">Advanced</button>
</div>
<button type="button" id="palette-btn" aria-haspopup="dialog" aria-label="Open quick actions">Quick actions<kbd>Ctrl K</kbd></button>
<div class="theme-toggle" role="group" aria-label="Board theme: System follows your computer, or pick Dark, Light, or CRT">
<button type="button" id="theme-system" data-theme-choice="system" aria-pressed="true">System</button>
<button type="button" id="theme-dark" data-theme-choice="dark" aria-pressed="false">Dark</button>
<button type="button" id="theme-light" data-theme-choice="light" aria-pressed="false">Light</button>
<button type="button" id="theme-crt" data-theme-choice="crt" aria-pressed="false" aria-label="CRT theme (retro screen)">CRT</button>
</div>
<span id="health">${mode === "advanced" ? `daemon pid ${state.health.pid}` : `Connected to ${BRAND.proseName} on this computer`}</span></header>
<div id="connection-notice" hidden role="status" aria-live="polite" data-connection="retrying"><strong>Connection lost.</strong> <span class="conn-text conn-starter-retrying">This page lost its connection to ${BRAND.proseName} on this computer, so what you see may be out of date. Your saved work is safe, and anything you have typed stays on this page. Trying to reconnect…</span><span class="conn-text conn-starter-closed">This page lost its connection to ${BRAND.proseName} on this computer, so what you see may be out of date. Your saved work is safe, and anything you have typed stays on this page. ${BRAND.proseName} is not answering, so this page will not update — check that ${BRAND.proseName} is still running, then reload this page.</span><span class="conn-text conn-advanced-retrying">SSE link to the daemon dropped (<code>/api/events</code>); shown state may be stale. EventSource is retrying automatically…</span><span class="conn-text conn-advanced-closed">SSE link to the daemon is closed (<code>/api/events</code>, readyState CLOSED); shown state is stale and will not update. Restart the daemon, then reload.</span><span class="conn-text conn-starter-stopped">${BRAND.proseName} stopped on this computer, so this page will not update and cannot start new work. Your saved work is safe, and anything you have typed stays on this page. Start ${BRAND.proseName} again, then reload this page.</span><span class="conn-text conn-advanced-stopped">Daemon sent its shutdown event (<code>/api/events</code>) and closed the stream; shown state is final. Restart the daemon, then reload.</span></div>
<div id="transcript-panel" hidden role="region" aria-label="Conversation transcript"></div>
${renderStarter(state)}
<div id="band" role="region" aria-label="Live telemetry band">${renderBand(state.band)}</div>
<section id="display-section" aria-labelledby="display-heading"><h2 id="display-heading"><span class="kicker">Display</span>How ${BRAND.proseName} looks</h2>
<p class="note">Plain is the default. These two old favourites only appear if you turn them on, and they are saved in your own settings file.</p>
<div class="ui-setting-row"><div><strong>Egyptian styling</strong><p>Hieroglyphs and the old god-names for the team roles, instead of plain words like planner and builder.</p><p id="ui-egyptian-note"></p></div><button type="button" class="ui-setting-toggle" id="ui-egyptian-toggle" aria-pressed="false" aria-label="Egyptian styling" disabled>Off</button></div>
<div class="ui-setting-row"><div><strong>Startup splash</strong><p>A short welcome screen when ${BRAND.proseName} starts in the terminal. Off means it starts straight away.</p><p id="ui-splash-note"></p></div><button type="button" class="ui-setting-toggle" id="ui-splash-toggle" aria-pressed="false" aria-label="Startup splash" disabled>Off</button></div>
<p id="display-status" role="status" aria-live="polite"></p>
<p class="note display-advanced"><span id="display-file"></span> <code>GET /api/ui-settings</code> · <code>POST /api/ui-settings {egyptian?, splash?}</code> — strict booleans only, env (RA_EGYPTIAN / RA_SPLASH / RA_NO_SPLASH) still wins over config.</p></section>
<nav id="advanced-nav" aria-label="Advanced Board sections"><a href="#board-section">Board</a><a href="#tree-section">Tree</a><a href="#intelligence-section">Intelligence</a><a href="#moa-section">MoA</a><a href="#swarm-section">Swarm</a><a href="#diff-section">Checkpoints</a><a href="#providers-section">Providers</a><a href="#auth-audit-section">Sign-in guard</a><a href="#loop-health-section">Loop</a><a href="#harness-section">Harness</a><a href="#skills-section">Skills</a><a href="#workflows-section">Workflows</a><a href="#sessions-section">Sessions</a></nav>
<div id="advanced-mode">
<main>
<section class="wide" id="board-section"><h2><span class="kicker">Board</span>Past tasks</h2>
<div class="controls"><input id="board-filter" type="search" placeholder="Filter tasks…" aria-label="Filter tasks">
<select id="board-status" aria-label="Filter by status"><option value="">all statuses</option><option>running</option><option>done</option><option>error</option><option>cancelled</option><option>saved</option></select></div>
<div id="board">${renderTasks(state.tasks, state.tasksTotal)}</div>
${renderCompareControls(state)}<div id="compare-out">${renderCompare(state)}</div></section>
<section id="tree-section"><h2><span class="kicker">Legion</span>Agent tree (live) <span id="tree-count">${treeCountLabel(state.tree.length, state.treeTotal ?? state.tree.length)}</span></h2><div id="hook-summary">${renderHookSummary(state.tree)}</div><div id="tree">${renderTreeNodes(state.tree)}</div></section>
${renderHookHistory(state.hookHistory)}
<section id="node-panel"><h2><span class="kicker">Node</span>Detail</h2><div id="node-panel-body"><p class="empty">Select a node in the tree. Finished branches stay collapsed; running branches stay open.</p></div></section>
<section id="moa-section"><h2><span class="kicker">MoA</span>Proposals · critics · synthesis</h2>${renderMoa(state.moa)}</section>
<section id="swarm-section"><h2><span class="kicker">Swarm</span>Worktrees</h2>${renderSwarm(state.swarm)}</section>
<section id="diff-section"><h2><span class="kicker">Checkpoints</span>Diff viewer</h2>${renderCheckpoints(state.checkpoints)}<div id="undo-advanced-panel" hidden role="region" aria-label="Undo the latest checkpoint"><h3>Undo the latest checkpoint</h3><div class="undo-body" aria-live="polite"><p class="note">Preview loads when opened — nothing is restored until the one-time confirm.</p></div></div><div id="diff-out"></div></section>
<section class="wide" id="intelligence-section"><h2><span class="kicker">Intelligence</span>Adaptive hybrid — ladder · routing · tribunal</h2>${renderIntelligence(state.intelligence, state.hybridBench)}</section>
<section id="providers-section"><h2><span class="kicker">Providers</span>Health · cost · latency</h2>${renderProviders(state.providers, state.band.priceTable)}</section>
<section class="wide" id="auth-audit-section"><h2><span class="kicker">Security</span>Sign-in guard</h2><div id="auth-audit">${renderAuthAudit(state.authAudit)}</div></section>
${renderLoopHealth(state.loopHealth)}
<section class="wide" id="harness-section"><h2><span class="kicker">Harness</span>Harness matrix</h2>${renderHarnessRows(state.harnessRows, state.smoke, state.bench)}</section>
<section class="wide" id="skills-section"><h2><span class="kicker">Skills</span>Native skills registry</h2>${renderSkillsRegistry()}</section>
<section class="wide" id="workflows-section"><h2><span class="kicker">Workflows</span>Saved workflow launcher</h2>
<p class="note">Same launcher as Starter, with raw detail (lanes, budgets, scopes, file). Plan preview + one-time approval token; launch re-checks the plan, deny/expiry runs nothing. <code>GET /api/workflows</code> · <code>POST /api/workflows/preview|launch|deny|stop|approval</code> · <code>GET /api/workflows/run</code>.</p>
<div id="workflow-launcher-advanced"><p class="empty">Loading workflows…</p></div></section>
<section class="wide" id="sessions-section"><h2><span class="kicker">Sessions</span><span id="session-count">${cappedCountLabel(state.sessions.length, state.sessionsTotal, "session(s)")}</span></h2>${renderConversationSearch(true)}<div id="sessions">${renderSessions(state)}</div><p class="empty" id="conversations-no-match-adv" hidden></p></section>
</main>
</div>
<footer><span class="footer-starter">${BRAND.displayName} Board (formerly ${BRAND.formerly}) · Starter keeps it in plain words — switch to Advanced for every dial, number and technical detail. This page talks only to ${BRAND.proseName} running on your own computer.</span><span class="footer-advanced">${BRAND.displayName} Board (formerly ${BRAND.formerly}) · Starter for plain words, Advanced for the full control plane · live via SSE <code>/api/events</code> · state <code>/api/state</code> · board <code>/api/board</code> · skills <code>/api/skills</code> · run <code>POST /api/run {prompt, skill?}</code> (Use this skill resolves server-side) · PromptUp <code>POST /api/promptup</code> · transcripts <code>GET /api/session-transcript?id=</code> (secrets redacted, caps labelled) · workflows <code>GET /api/workflows</code> (plan preview + approval before anything runs) · undo <code>POST /api/undo/preview</code> + <code>POST /api/undo</code> (one-time token, newest-first) · add a skill <code>POST /api/skills/import/preview|confirm|deny</code> (previewed bytes, one-time token) · remove a skill <code>POST /api/skills/remove/preview|confirm|deny</code> (shadow/reveal preview, one-time token) · make a skill <code>POST /api/skills/new/preview|confirm|deny</code> (plain words, shadow preview, one-time token) · read a skill <code>POST /api/skills/show</code> (name only, exact body, reading counts nothing) · edit a skill <code>POST /api/skills/edit/load</code> + <code>POST /api/skills/edit</code> (name only, hash-bound save, editing counts nothing) · display switches <code>GET|POST /api/ui-settings</code> (ui.egyptian/ui.splash, strict booleans)</span></footer>
${renderPalette()}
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

// ---------------------------------------------------------------- P9 API
// Starter/advanced endpoints (P9.1–P9.3). The daemon owns auth: these
// handlers assume the request already passed the daemon's token check
// (same gate as /api/state, /api/board, /api/events) and must be wired
// AFTER that check. `handleBoardApi` returns null for paths it does
// not own so the daemon falls through to its existing routes.
//
// skills.ts / promptup.ts are loaded dynamically with honest fallbacks:
// parallel P9 crews land those modules, and the Board must degrade in
// plain words — never fake a result — when a module or shape is absent.

export interface BoardSkill {
  name: string;
  /** Starter card heading: the name in plain words. */
  plainName: string;
  description: string;
  /** Starter description: path tokens in plain words. */
  plainDescription: string;
  /** True when the plain description replaced a secret-looking name. */
  privateFile?: boolean;
  /** Advanced filter haystack: name/description/source/path, normalised. */
  searchText: string;
  /** Starter filter haystack: plain words ONLY (never raw path/description). */
  plainSearchText: string;
  source?: string;
  /** Compat folder (another tool's) when source is "user" — see skills.ts. */
  compat?: string;
  path?: string;
  whenToUse?: string;
  /** Import provenance (untrusted) when installed via `ra skills import`. */
  imported?: { source: string; finalUrl?: string; importedAt: string; untrusted: true; scripts: string[]; tampered: string[]; plainSource: string; plainTampered: string[]; privateFile?: boolean };
  /** Real invocation counts (skills-usage.ts); null = never used yet. */
  usage?: { total: number; lastAt: string; bySurface: Record<string, number> } | null;
}

export interface PromptUpChange {
  kind: string;
  why: string;
}

export interface PromptUpResult {
  original: string;
  improved: string;
  changes: PromptUpChange[];
  /** Starter what-changed list in plain words (raw changes kept for advanced/API). */
  plainChanges: Array<{ label: string; why: string; privateFile?: boolean }>;
  source: string;
  /** Per-project memory provenance (AGENTS.md/RA.md), when a project file was read. */
  project?: { source: string; folded: number; truncated: boolean; redactions: number; conflicts: number };
}

export interface BoardApiDeps {
  /** Project dir for skill discovery (daemon cwd). */
  cwd?: string;
  /** Home dir for the skill-usage store (default RA_PLUGIN_HOME seam). */
  home?: string;
  /** Injectable for tests; default dynamically imports ../skills.ts. */
  loadSkillsModule?: () => Promise<unknown>;
  /** Injectable for tests; default dynamically imports ../promptup-project.ts. */
  loadPromptUpModule?: () => Promise<unknown>;
  /** Board run manager (daemon owns one); default is a lazy singleton. */
  boardRun?: BoardRunManager;
  /** Workflow launcher manager (daemon owns one); lazy singleton default. */
  boardWorkflow?: BoardWorkflowManager;
  /** Board undo manager (daemon cwd); default cached per cwd. */
  boardUndo?: BoardUndoManager;
  /** Board skill-import manager (daemon cwd); default cached per cwd+home. */
  boardSkillImport?: BoardSkillImportManager;
  /** Board skill-remove manager (daemon cwd); default cached per cwd+home. */
  boardSkillRemove?: BoardSkillRemoveManager;
  /** Board skill-creation manager (daemon cwd); default cached per cwd+home. */
  boardSkillNew?: BoardSkillNewManager;
  /** Injectable URL fetcher for skill-import preview (tests: recorded/loopback). */
  skillImportFetcher?: SkillFetcher;
  /** Injectable for tests; default scans the session store by id. */
  findSessionById?: (id: string) => Session | null;
  /** Injectable env/root for ui-settings config discovery (tests). */
  uiSettingsEnv?: Record<string, string | undefined>;
  uiSettingsRoot?: string;
}


// W1-m (2026-12-23): board API handlers read deps directly — null
// deps, throwing getters, wrong-type cwd/home/root, non-function
// loaders/finders and junk managers crashed raw (proven live:
// run-status/transcript/ui-settings/undo-preview TypeErrors,
// handleBoardApi null req/url). PROVISIONAL deny/default, same law
// as the board-* delegate cores: snapshot known fields once,
// unreadable fields drop, present-but-unusable dirs become an
// impossible sentinel dir so bounded cores fail closed (never fall
// through to the real cwd/home/config), junk managers/loaders drop
// to the daemon defaults. Normal behaviour identical.
const BOARD_DEPS_UNREADABLE = Symbol("board-deps-unreadable");
const BOARD_BAD_DIR = "\0board-deps-invalid-dir";
function snapBoardField(o: unknown, k: string): unknown {
  try { return o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined; }
  catch { return BOARD_DEPS_UNREADABLE; }
}
function snapBoardDir(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  return typeof v === "string" && v.length > 0 && v.length <= 4096 && !v.includes("\0") ? v : BOARD_BAD_DIR;
}
function snapBoardManager<T>(v: unknown, methods: readonly string[], busyOnly = false): T | undefined {
  if (!v || typeof v !== "object") return undefined;
  for (const m of methods) {
    let f: unknown;
    try { f = (v as Record<string, unknown>)[m]; } catch { f = undefined; }
    // A busy-only partial manager is a real embedding pattern (busy
    // truth for undo/skill-edit refusal): keep it when it honestly
    // reports busy; method calls on it refuse by name downstream.
    if (typeof f !== "function") return busyOnly && safeBusy(v as { busy?: unknown }) ? (v as T) : undefined;
  }
  return v as T;
}
/** Busy read that can never throw (hostile busy getter = not busy). */
function safeBusy(m: { busy?: unknown } | undefined | null): boolean {
  try { return m?.busy === true; } catch { return false; }
}
function snapshotBoardApiDeps(deps: unknown): BoardApiDeps {
  if (!deps || typeof deps !== "object") return {};
  const out: BoardApiDeps = {};
  const cwd = snapBoardDir(snapBoardField(deps, "cwd")); if (cwd) out.cwd = cwd;
  const home = snapBoardDir(snapBoardField(deps, "home")); if (home) out.home = home;
  const root = snapBoardDir(snapBoardField(deps, "uiSettingsRoot")); if (root) out.uiSettingsRoot = root;
  const env = snapBoardField(deps, "uiSettingsEnv");
  if (env && typeof env === "object" && !Array.isArray(env)) out.uiSettingsEnv = env as Record<string, string | undefined>;
  const loadSkills = snapBoardField(deps, "loadSkillsModule");
  if (typeof loadSkills === "function") out.loadSkillsModule = loadSkills as BoardApiDeps["loadSkillsModule"];
  const loadPromptUp = snapBoardField(deps, "loadPromptUpModule");
  if (typeof loadPromptUp === "function") out.loadPromptUpModule = loadPromptUp as BoardApiDeps["loadPromptUpModule"];
  const fetcher = snapBoardField(deps, "skillImportFetcher");
  if (typeof fetcher === "function") out.skillImportFetcher = fetcher as SkillFetcher;
  const find = snapBoardField(deps, "findSessionById");
  if (typeof find === "function") out.findSessionById = find as BoardApiDeps["findSessionById"];
  const run = snapBoardManager<BoardRunManager>(snapBoardField(deps, "boardRun"), ["snapshot", "stop", "decide", "start"], true);
  if (run) out.boardRun = run;
  const workflow = snapBoardManager<BoardWorkflowManager>(snapBoardField(deps, "boardWorkflow"), ["list", "preview", "launch", "deny", "snapshot", "stop", "decide"], true);
  if (workflow) out.boardWorkflow = workflow;
  const undo = snapBoardManager<BoardUndoManager>(snapBoardField(deps, "boardUndo"), ["preview", "confirm", "deny"]);
  if (undo) out.boardUndo = undo;
  const imp = snapBoardManager<BoardSkillImportManager>(snapBoardField(deps, "boardSkillImport"), ["preview", "confirm", "deny"]);
  if (imp) out.boardSkillImport = imp;
  const rem = snapBoardManager<BoardSkillRemoveManager>(snapBoardField(deps, "boardSkillRemove"), ["preview", "confirm", "deny"]);
  if (rem) out.boardSkillRemove = rem;
  const neu = snapBoardManager<BoardSkillNewManager>(snapBoardField(deps, "boardSkillNew"), ["preview", "confirm", "deny"]);
  if (neu) out.boardSkillNew = neu;
  return out;
}

export const PROMPT_MAX_CHARS = 50_000;

function apiJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const SKILL_SEARCH_CAP = 600;

/**
 * Normalise filter text the same way the client normalises the
 * query: lowercase, diacritic-folded, punctuation to spaces, capped.
 */
export function normalizeSkillSearchText(parts: Array<string | undefined>): string {
  return parts
    .filter((x): x is string => typeof x === "string" && x.length > 0)
    .join(" ")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .slice(0, SKILL_SEARCH_CAP)
    .trim();
}

const PLAIN_SKILL_SOURCE_WORDS: Record<string, string> = {
  bundled: `built into ${BRAND.proseName}`,
  user: "your skill",
  project: "this project's skill",
};

/**
 * Build both filter haystacks. The starter one is constructed from
 * plain fields only, so typing a secret-looking path or raw
 * description word into Starter search can never match (no oracle).
 */
export function buildSkillSearchTexts(s: {
  name: string;
  plainName: string;
  description: string;
  plainDescription: string;
  source?: string;
  compat?: string;
  path?: string;
}): { searchText: string; plainSearchText: string } {
  return {
    searchText: normalizeSkillSearchText([s.name, s.description, s.source, s.compat, s.path]),
    plainSearchText: normalizeSkillSearchText([
      s.plainName,
      s.plainDescription,
      s.source === "user" && s.compat ? "another tool's skill" : s.source ? PLAIN_SKILL_SOURCE_WORDS[s.source] : undefined,
    ]),
  };
}

/**
 * Conversations filter haystacks. Advanced matches the raw fields
 * the sessions table shows (preview/id/cwd/ISO date/model). Starter
 * is built from the plain title/meta ONLY — the raw path, session
 * id, and username segments never enter it, so Starter search can
 * never act as an oracle for them (same rule as skills). The plain
 * title is the redacted first-words preview already shown on the
 * starter row, so the haystack reveals nothing the row does not.
 */
export function buildConversationSearchTexts(s: {
  id?: string;
  cwd?: string;
  preview?: string;
  model?: string | null;
  created?: number;
  starterTitle: string;
  starterMeta: string;
}): { searchText: string; plainSearchText: string } {
  const date =
    typeof s.created === "number" && Number.isFinite(s.created) && s.created > 0
      ? new Date(s.created).toISOString().slice(0, 19).replace("T", " ")
      : undefined;
  return {
    searchText: normalizeSkillSearchText([s.preview, s.id, s.cwd, date, s.model ?? undefined]),
    plainSearchText: normalizeSkillSearchText([s.starterTitle, s.starterMeta]),
  };
}

function normalizeSkills(raw: unknown): BoardSkill[] | null {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { skills?: unknown }).skills)
      ? (raw as { skills: unknown[] }).skills
      : null;
  if (!list) return null;
  const out: BoardSkill[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const s = item as Record<string, unknown>;
    if (typeof s.name !== "string" || !s.name.trim()) continue;
    const imp = s.imported && typeof s.imported === "object" ? (s.imported as Record<string, unknown>) : null;
    const descPlain = plainSkillDescription(s.name, typeof s.description === "string" ? s.description : "");
    const plainName = plainDisplayName(s.name, "A saved skill");
    const description = typeof s.description === "string" ? s.description : "";
    out.push({
      name: s.name,
      plainName,
      description,
      plainDescription: descPlain.text,
      ...buildSkillSearchTexts({
        name: s.name,
        plainName,
        description,
        plainDescription: descPlain.text,
        ...(typeof s.source === "string" ? { source: s.source } : {}),
        ...(typeof s.compat === "string" && s.compat ? { compat: s.compat.slice(0, 64) } : {}),
        ...(typeof s.path === "string" ? { path: s.path } : {}),
      }),
      ...(descPlain.privateFile ? { privateFile: true } : {}),
      ...(typeof s.source === "string" ? { source: s.source } : {}),
      ...(typeof s.compat === "string" && s.compat ? { compat: s.compat.slice(0, 64) } : {}),
      ...(typeof s.path === "string" ? { path: s.path } : {}),
      ...(typeof s.whenToUse === "string" ? { whenToUse: s.whenToUse } : {}),
      ...(imp && typeof imp.source === "string" && typeof imp.importedAt === "string"
        ? {
            imported: {
              source: imp.source,
              plainSource: plainImportedSource(imp.source).text,
              ...(plainImportedSource(imp.source).privateFile ||
              (Array.isArray(imp.tampered) && imp.tampered.some((t) => typeof t === "string" && plainTampered(t).privateFile))
                ? { privateFile: true }
                : {}),
              plainTampered: Array.isArray(imp.tampered)
                ? imp.tampered.filter((x): x is string => typeof x === "string").map((t) => plainTampered(t).text)
                : [],
              ...(typeof imp.finalUrl === "string" ? { finalUrl: imp.finalUrl } : {}),
              importedAt: imp.importedAt,
              untrusted: true as const,
              scripts: Array.isArray(imp.scripts) ? imp.scripts.filter((x): x is string => typeof x === "string") : [],
              tampered: Array.isArray(imp.tampered) ? imp.tampered.filter((x): x is string => typeof x === "string") : [],
            },
          }
        : {}),
    });
  }
  return out;
}

/** GET /api/skills — native skills registry, honest fallback. */
export async function handleSkillsApi(deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  try {
    const load = deps.loadSkillsModule ?? (() => import("../skills.ts"));
    const mod = (await load()) as { listSkills?: unknown };
    if (!mod || typeof mod.listSkills !== "function") {
      return apiJson({ skills: [], error: "skills unavailable" });
    }
    const raw = await (mod.listSkills as (cwd?: string) => unknown)(deps.cwd);
    const skills = normalizeSkills(raw);
    if (!skills) return apiJson({ skills: [], error: "skills unavailable" });
    // Real usage counts only (skills-usage.ts); a missing store is an
    // honest zero (usage: null per skill), never a fabricated number.
    let usageSkippedLines = 0;
    try {
      const { skillUsageCounts } = await import("../skills-usage.ts");
      const report = skillUsageCounts(deps.home ? { home: deps.home } : {});
      usageSkippedLines = report.skippedLines;
      for (const s of skills) s.usage = report.counts.get(s.name) ?? null;
    } catch {
      for (const s of skills) s.usage = null;
    }
    return apiJson({ ok: true, skills, usageSkippedLines });
  } catch {
    return apiJson({ skills: [], error: "skills unavailable" });
  }
}

type PromptValidation =
  | { ok: true; prompt: string; skill?: unknown; attachments?: unknown }
  | { ok: false; response: Response };

async function readPromptBody(req: Request): Promise<PromptValidation> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return {
      ok: false,
      response: apiJson(
        { ok: false, error: "invalid_json", message: "That request was not readable. Send JSON like {\"prompt\": \"what you want to build\"}." },
        400,
      ),
    };
  }
  const prompt = body && typeof body === "object" ? (body as { prompt?: unknown }).prompt : undefined;
  if (typeof prompt !== "string") {
    return {
      ok: false,
      response: apiJson(
        { ok: false, error: "prompt_required", message: `Tell ${BRAND.proseName} what you want first — the prompt field is missing or is not text.` },
        400,
      ),
    };
  }
  if (!prompt.trim()) {
    return {
      ok: false,
      response: apiJson(
        { ok: false, error: "prompt_empty", message: "Write a few words first — even one rough sentence is enough to start." },
        400,
      ),
    };
  }
  if (prompt.length > PROMPT_MAX_CHARS) {
    return {
      ok: false,
      response: apiJson(
        {
          ok: false,
          error: "prompt_too_large",
          message: `That is ${prompt.length.toLocaleString()} characters; the limit is ${PROMPT_MAX_CHARS.toLocaleString()}. Trim it to the essentials, or split the job into smaller pieces.`,
          limit: PROMPT_MAX_CHARS,
          received: prompt.length,
        },
        400,
      ),
    };
  }
  const skill = body && typeof body === "object" ? (body as { skill?: unknown }).skill : undefined;
  const attachments = body && typeof body === "object" ? (body as { attachments?: unknown }).attachments : undefined;
  return { ok: true, prompt, ...(skill !== undefined ? { skill } : {}), ...(attachments !== undefined ? { attachments } : {}) };
}

/**
 * Board "Use this skill" (P9 native skills): the client names a skill,
 * never a body or a path. The server resolves it against the daemon-cwd
 * registry, caps the body like `loadSkillBody` (8,000 chars, truncation
 * labelled in the prompt itself), and renders the task into
 * `$ARGUMENTS`/`$1..$N` with the same semantics as CLI/slash — args
 * with no placeholder are appended under a label, never dropped.
 * Pure + exported for hostile tests; the caller records the real use
 * only after the run actually starts.
 */
export const BOARD_SKILL_BODY_MAX_CHARS = 8_000;
export const BOARD_SKILL_NAME_MAX_CHARS = 64;
const BOARD_SKILL_NAME_RE = /^[a-z0-9][a-z0-9_-]*$/i;

export type BoardSkillRunResolution =
  | {
      ok: true;
      /** Executor prompt: rendered skill body + task. */
      prompt: string;
      skill: { name: string; source: string; plainName: string };
      truncated: boolean;
    }
  | { ok: false; status: number; error: string; message: string };

export function resolveBoardSkillRun(
  rawName: unknown,
  task: string,
  registry: {
    skills: Array<{ name: string; source: string; body: string }>;
    diagnostics: Array<{ name: string; problem: string }>;
  },
  substitute: (body: string, args: string) => string,
): BoardSkillRunResolution {
  if (typeof rawName !== "string" || !rawName.trim()) {
    return {
      ok: false, status: 400, error: "skill_required",
      message: `Which skill should ${BRAND.proseName} follow? Pick one with Use this skill, or remove the skill and press Run again. Nothing was started.`,
    };
  }
  const name = rawName.trim();
  if (name.length > BOARD_SKILL_NAME_MAX_CHARS || !BOARD_SKILL_NAME_RE.test(name)) {
    return {
      ok: false, status: 400, error: "skill_invalid",
      message: `That skill name is not one ${BRAND.proseName} can use. Pick a skill from the list below, or remove it and press Run again. Nothing was started.`,
    };
  }
  const refused = registry.diagnostics.find((d) => d.name === name);
  if (refused) {
    return {
      ok: false, status: 422, error: "skill_refused",
      message: `The ${plainDisplayName(name, "saved")} skill has a problem ${BRAND.proseName} cannot follow (${refused.problem}). Fix it, pick another skill, or remove it and press Run again. Nothing was started.`,
    };
  }
  const skill = registry.skills.find((x) => x.name === name);
  if (!skill) {
    return {
      ok: false, status: 404, error: "skill_unknown",
      message: `${BRAND.proseName} cannot find the ${plainDisplayName(name, "saved")} skill any more — it may have been removed. Pick another skill, or remove it and press Run again. Nothing was started.`,
    };
  }
  const body = typeof skill.body === "string" ? skill.body : "";
  const truncated = body.length > BOARD_SKILL_BODY_MAX_CHARS;
  const capped = truncated ? `${body.slice(0, BOARD_SKILL_BODY_MAX_CHARS)}\n… (skill truncated)` : body;
  return {
    ok: true,
    prompt: substitute(capped, task),
    skill: { name: skill.name, source: skill.source, plainName: plainDisplayName(skill.name, "A saved skill") },
    truncated,
  };
}

function normalizePromptUp(raw: unknown, original: string): PromptUpResult | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.improved !== "string" || !r.improved.trim()) return null;
  const changes: PromptUpChange[] = [];
  if (Array.isArray(r.changes)) {
    for (const c of r.changes) {
      if (!c || typeof c !== "object") continue;
      const change = c as Record<string, unknown>;
      const kind = typeof change.kind === "string" ? change.kind : "change";
      const why = typeof change.why === "string" ? change.why : "";
      changes.push({ kind, why });
    }
  }
  return {
    original: typeof r.original === "string" ? r.original : original,
    improved: r.improved,
    changes,
    plainChanges: changes.map((c) => plainPromptUpChange(c.kind, c.why)),
    source: typeof r.source === "string" ? r.source : "local",
    ...(r.project && typeof r.project === "object" ? { project: r.project as PromptUpResult["project"] } : {}),
  };
}

/** POST /api/promptup {prompt} — PromptUp before/after, never silent. */
export async function handlePromptUpApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const validated = await readPromptBody(req);
  if (!validated.ok) return validated.response;
  try {
    const load = deps.loadPromptUpModule ?? (() => import("../promptup-project.ts"));
    const mod = (await load()) as { promptUpLocal?: unknown; promptUpForProject?: unknown };
    if (!mod || (typeof mod.promptUpLocal !== "function" && typeof mod.promptUpForProject !== "function")) {
      return apiJson(
        {
          ok: false,
          error: "promptup_unavailable",
          message: "Improve my words is not available in this build yet.",
        },
        503,
      );
    }
    // Per-project memory: conventions from the daemon cwd's AGENTS.md/RA.md
    // fold in labelled (never a client-supplied path — no traversal surface).
    const raw = typeof mod.promptUpForProject === "function"
      ? await (mod.promptUpForProject as (prompt: string, root: string) => unknown)(validated.prompt, deps.cwd ?? process.cwd())
      : await (mod.promptUpLocal as (prompt: string) => unknown)(validated.prompt);
    const result = normalizePromptUp(raw, validated.prompt);
    if (!result) {
      return apiJson(
        {
          ok: false,
          error: "promptup_unavailable",
          message: "Improve my words returned something unreadable, so nothing was changed.",
        },
        503,
      );
    }
    return apiJson({ ok: true, ...result });
  } catch {
    return apiJson(
      {
        ok: false,
        error: "promptup_unavailable",
        message: "Improve my words is not available in this build yet.",
      },
      503,
    );
  }
}

// One Board run per daemon process. Tests inject their own manager
// with a scripted executor — the default runs the real pipeline.
let defaultBoardRun: BoardRunManager | null = null;
let defaultBoardWorkflow: BoardWorkflowManager | null = null;
function boardRunManager(deps: BoardApiDeps): BoardRunManager {
  if (deps.boardRun) return deps.boardRun;
  if (!defaultBoardRun) {
    defaultBoardRun = new BoardRunManager({
      cwd: deps.cwd ?? process.cwd(),
      busyElsewhere: () => defaultBoardWorkflow?.busy ?? false,
    });
  }
  return defaultBoardRun;
}
function boardWorkflowManager(deps: BoardApiDeps): BoardWorkflowManager {
  if (deps.boardWorkflow) return deps.boardWorkflow;
  if (!defaultBoardWorkflow) {
    defaultBoardWorkflow = new BoardWorkflowManager({
      cwd: deps.cwd ?? process.cwd(),
      busyElsewhere: () => defaultBoardRun?.busy ?? false,
    });
  }
  return defaultBoardWorkflow;
}

/**
 * POST /api/run {prompt, skill?, attachments?} — starter composer Run (P9 queue #1;
 * optional skill name from "Use this skill", resolved server-side).
 * Starts the real pipeline through the session/permission machinery:
 * ApprovalBroker in "ask" mode with this page as the surface. 202 on
 * start, 409 while a Board run is already going (never queued).
 */
export async function handleRunApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const validated = await readPromptBody(req);
  if (!validated.ok) return validated.response;
  const manager = boardRunManager(deps);
  // W1-M4 residual: expand @mentions in the USER'S words only, against
  // the daemon cwd — @img.png attaches as a provider payload image,
  // @file inlines (TUI parity), refusals placeholder honestly. A skill
  // body is author content and is never expanded; the expanded user
  // text is what $ARGUMENTS receives. Title/record keep the raw words.
  const { expandMentionsWithImages, validateUploadedImages } = await import("../tools/index.ts");
  const expanded = expandMentionsWithImages(validated.prompt, deps.cwd ?? process.cwd());
  // W1-M4 residual: composer picker/drag/paste uploads validate through
  // the same seam as @mention attach (sniff, shared 4/5 MiB caps,
  // refusal-by-name). A non-list attachments field is a malformed
  // request, refused plainly before anything starts; individual bad
  // pictures are named in the run message like refused mentions.
  if (validated.attachments !== undefined && !Array.isArray(validated.attachments)) {
    return apiJson(
      { ok: false, error: "attachments_invalid", message: `Those pictures could not be read as a list. Remove them, attach them again, and press Run. Nothing was started.` },
      400,
    );
  }
  const uploaded = validateUploadedImages(validated.attachments, expanded.images.length);
  const userText = uploaded.placeholders.length
    ? `${expanded.text}\n${uploaded.placeholders.join("\n")}`
    : expanded.text;
  const allImages = [...expanded.images, ...uploaded.images];
  const allAttached = [...expanded.attached, ...uploaded.attached];
  const allRefused = [...expanded.refused, ...uploaded.refused];
  let executorPrompt = userText;
  let skillRun: { name: string; source: string; plainName: string } | null = null;
  if (validated.skill !== undefined) {
    // "Use this skill": resolve server-side from the daemon-cwd
    // registry. Any refusal starts nothing and records no use.
    try {
      const load = deps.loadSkillsModule ?? (() => import("../skills.ts"));
      const mod = (await load()) as {
        discoverSkills?: unknown;
        getSkill?: unknown;
        substituteSkillArguments?: unknown;
      };
      if (
        !mod ||
        typeof mod.discoverSkills !== "function" ||
        typeof mod.getSkill !== "function" ||
        typeof mod.substituteSkillArguments !== "function"
      ) {
        return apiJson(
          { ok: false, error: "skill_unavailable", message: "Skills are not available in this build yet. Remove the skill and press Run again — your words still work without one. Nothing was started." },
          503,
        );
      }
      const opts = deps.home ? { home: deps.home } : {};
      const registry = (mod.discoverSkills as (cwd?: string, o?: object) => {
        skills: Array<{ name: string; source: string }>;
        diagnostics: Array<{ name: string; problem: string }>;
      })(deps.cwd, opts);
      const withBodies = registry.skills.map((entry) => {
        const full = (mod.getSkill as (n: string, cwd?: string, o?: object) => { body: string } | null)(entry.name, deps.cwd, opts);
        return { name: entry.name, source: entry.source, body: full?.body ?? "" };
      });
      const resolved = resolveBoardSkillRun(
        validated.skill,
        userText,
        { skills: withBodies, diagnostics: registry.diagnostics },
        mod.substituteSkillArguments as (body: string, args: string) => string,
      );
      if (!resolved.ok) {
        return apiJson({ ok: false, error: resolved.error, message: resolved.message }, resolved.status);
      }
      executorPrompt = resolved.prompt;
      skillRun = resolved.skill;
    } catch {
      return apiJson(
        { ok: false, error: "skill_unavailable", message: `${BRAND.proseName} could not read its skills just now. Remove the skill and press Run again — your words still work without one. Nothing was started.` },
        503,
      );
    }
  }
  const snapshot = manager.start(
    executorPrompt,
    {
      ...(skillRun
        ? {
            title: validated.prompt,
            skill: skillRun,
            recordPrompt: `Using the ${skillRun.name} skill: ${validated.prompt}`,
          }
        : { title: validated.prompt, recordPrompt: validated.prompt }),
      ...(allImages.length ? { images: allImages } : {}),
      ...(allAttached.length ? { attachedImages: allAttached } : {}),
      ...(allRefused.length ? { refusedMentions: allRefused } : {}),
    },
  );
  if (!snapshot) {
    return apiJson(
      {
        ok: false,
        error: "run_busy",
        message: `${BRAND.proseName} is already working on something you started here. Let it finish, or press Stop first.`,
        run: manager.snapshot(),
      },
      409,
    );
  }
  if (skillRun) {
    // Real use, recorded only now that the run actually started —
    // a busy/validation refusal above never counts (skills-usage.ts).
    try {
      const { recordSkillUse } = await import("../skills-usage.ts");
      recordSkillUse(skillRun.name, "board", deps.home ? { home: deps.home } : {});
    } catch { /* telemetry never breaks the run it counts */ }
  }
  return apiJson({ ok: true, message: snapshot.message, run: snapshot }, 202);
}

/** GET /api/run — current Board run snapshot (status + approvals). */
export function handleRunStatusApi(deps: BoardApiDeps = {}): Response {
  deps = snapshotBoardApiDeps(deps);
  try { return apiJson({ ok: true, run: boardRunManager(deps).snapshot() }); }
  catch { return apiJson({ ok: false, error: "run_unavailable", message: "The run status could not be read on this computer." }, 503); }
}

/** POST /api/run/stop — deny pending approvals + cancel the run. */
export function handleRunStopApi(deps: BoardApiDeps = {}): Response {
  deps = snapshotBoardApiDeps(deps);
  try { return handleRunStopApiInner(deps); }
  catch { return apiJson({ ok: false, error: "run_unavailable", message: "That stop request could not be handled on this computer." }, 503); }
}
function handleRunStopApiInner(deps: BoardApiDeps): Response {
  const manager = boardRunManager(deps);
  if (!manager.stop()) {
    return apiJson(
      { ok: false, error: "nothing_running", message: "Nothing you started here is running.", run: manager.snapshot() },
      409,
    );
  }
  return apiJson({ ok: true, message: "Stopping…", run: manager.snapshot() });
}

/** POST /api/run/approval {id, decision} — decide a parked approval. */
export async function handleRunApprovalApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable." }, 400);
  }
  const id = body && typeof body === "object" ? (body as { id?: unknown }).id : undefined;
  const decision = body && typeof body === "object" ? (body as { decision?: unknown }).decision : undefined;
  if (typeof id !== "string" || !id) {
    return apiJson({ ok: false, error: "approval_id_required", message: "Which request is this deciding? The id is missing." }, 400);
  }
  if (typeof decision !== "string" || !(APPROVAL_DECISIONS as readonly string[]).includes(decision)) {
    return apiJson(
      { ok: false, error: "decision_invalid", message: `Decision must be one of: ${APPROVAL_DECISIONS.join(", ")}.` },
      400,
    );
  }
  const manager = boardRunManager(deps);
  if (!manager.decide(id, decision as ApprovalDecision)) {
    return apiJson(
      { ok: false, error: "approval_unknown", message: "That request is no longer waiting — it may have timed out or the run stopped.", run: manager.snapshot() },
      404,
    );
  }
  return apiJson({ ok: true, run: manager.snapshot() });
}

/**
 * Route the P9 Board endpoints. Returns null for any other path so
 * the daemon's existing routing (auth, SSE, state, board, tree,
 * sessions) is untouched. Wire AFTER the daemon's auth check.
 */
/**
 * GET /api/session-transcript?id= — one saved conversation, shaped
 * for the Board viewer (redacted, capped, caps labelled — see
 * transcript.ts). The id is matched exactly against the session
 * store scan (never used as a filesystem path), so a hostile id can
 * only miss. Session ids may be project paths (id === cwd on the
 * primary session), hence no charset restriction, just a length cap.
 */
export function handleTranscriptApi(url: URL, deps: BoardApiDeps = {}): Response {
  deps = snapshotBoardApiDeps(deps);
  let id = "";
  try { id = url.searchParams.get("id") ?? ""; } catch { id = ""; }
  if (typeof id !== "string") id = "";
  // Stable error code + advanced message (exact id kept — the user
  // supplied it, and advanced is decision/debug evidence) + starter
  // plainMessage, which must never carry the id: ids can be project
  // paths. Starter client renders plainMessage only.
  if (!id) return apiJson({
    ok: false,
    error: "transcript_id_required",
    message: "id is required: pass ?id=<session id> from the sessions list",
    plainMessage: `${BRAND.proseName} was not told which conversation to open, so nothing was opened. Nothing changed. Pick one from your past conversations and try again.`,
  }, 400);
  if (id.length > 512) return apiJson({
    ok: false,
    error: "transcript_id_too_long",
    message: "id is too long to be a session id",
    plainMessage: `That conversation could not be opened — the name ${BRAND.proseName} was given for it is far too long to be one of yours. Nothing changed. Pick one from your past conversations and try again.`,
  }, 400);
  const find = deps.findSessionById ?? findSession;
  let session: Session | null;
  try { session = find(id); }
  catch { return apiJson({ ok: false, error: "transcript_unavailable", message: "That conversation could not be opened on this computer. Nothing changed.", plainMessage: `${BRAND.proseName} could not open that conversation just now. Nothing changed. Pick one from your past conversations and try again.` }, 503); }
  if (!session) return apiJson({
    ok: false,
    error: "transcript_unknown_session",
    message: `unknown session: ${id}`,
    plainMessage: `${BRAND.proseName} could not find that conversation on this computer — it may have been removed, or it belongs to a different project. Nothing changed. Pick one from your past conversations and try again.`,
  }, 404);
  return apiJson({ ok: true, transcript: buildTranscript(session) });
}

async function readJsonBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await req.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Workflow launcher (P9 queue): list → plan preview + one-time
 * approval token → launch exactly that plan. See board-workflow.ts
 * for the safety contract (deny/expiry/changed plan = nothing runs).
 */
export async function handleWorkflowsApi(deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  try {
    const { workflows, failures } = await boardWorkflowManager(deps).list();
    return apiJson({ ok: true, workflows, failures });
  } catch {
    return apiJson({ ok: false, error: "workflows_unavailable", message: "Saved workflows could not be loaded on this computer.", workflows: [], failures: [] }, 503);
  }
}

export async function handleWorkflowPreviewApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const body = await readJsonBody(req);
  if (!body) return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable." }, 400);
  const outcome = await boardWorkflowManager(deps).preview(body.name, body.inputs, body.mode);
  if (!outcome.ok) return apiJson({ ok: false, error: outcome.error, message: outcome.message, ...(outcome.plainMessage ? { plainMessage: outcome.plainMessage } : {}) }, outcome.status);
  return apiJson({ ok: true, preview: outcome.preview, approval: { token: outcome.token, expiresAt: outcome.expiresAt } });
}

export async function handleWorkflowLaunchApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const body = await readJsonBody(req);
  if (!body) return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable. Nothing was run." }, 400);
  const outcome = await boardWorkflowManager(deps).launch(body.token);
  if (!outcome.ok) return apiJson({ ok: false, error: outcome.error, message: outcome.message, ...(outcome.plainMessage ? { plainMessage: outcome.plainMessage } : {}), run: outcome.snapshot }, outcome.status);
  return apiJson({ ok: true, message: outcome.snapshot.message, run: outcome.snapshot }, 202);
}

export async function handleWorkflowDenyApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const body = await readJsonBody(req);
  if (!body) return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable." }, 400);
  if (!boardWorkflowManager(deps).deny(body.token)) {
    return apiJson({ ok: false, error: "approval_unknown", message: "That approval is no longer waiting — nothing was run either way." }, 404);
  }
  return apiJson({ ok: true, message: "Okay — nothing was run." });
}

export function handleWorkflowRunStatusApi(deps: BoardApiDeps = {}): Response {
  deps = snapshotBoardApiDeps(deps);
  try { return apiJson({ ok: true, run: boardWorkflowManager(deps).snapshot() }); }
  catch { return apiJson({ ok: false, error: "workflow_unavailable", message: "The workflow status could not be read on this computer." }, 503); }
}

export function handleWorkflowStopApi(deps: BoardApiDeps = {}): Response {
  deps = snapshotBoardApiDeps(deps);
  try { return handleWorkflowStopApiInner(deps); }
  catch { return apiJson({ ok: false, error: "workflow_unavailable", message: "That stop request could not be handled on this computer." }, 503); }
}
function handleWorkflowStopApiInner(deps: BoardApiDeps): Response {
  const manager = boardWorkflowManager(deps);
  if (!manager.stop()) {
    return apiJson({ ok: false, error: "nothing_running", message: "No workflow you started here is running.", run: manager.snapshot() }, 409);
  }
  return apiJson({ ok: true, message: "Stopping…", run: manager.snapshot() });
}

export async function handleWorkflowApprovalApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const body = await readJsonBody(req);
  if (!body) return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable." }, 400);
  const { id, decision } = body;
  if (typeof id !== "string" || !id) {
    return apiJson({ ok: false, error: "approval_id_required", message: "Which request is this deciding? The id is missing." }, 400);
  }
  if (typeof decision !== "string" || !(APPROVAL_DECISIONS as readonly string[]).includes(decision)) {
    return apiJson({ ok: false, error: "decision_invalid", message: `Decision must be one of: ${APPROVAL_DECISIONS.join(", ")}.` }, 400);
  }
  const manager = boardWorkflowManager(deps);
  if (!manager.decide(id, decision as ApprovalDecision)) {
    return apiJson({ ok: false, error: "approval_unknown", message: "That request is no longer waiting — it may have timed out or the run stopped.", run: manager.snapshot() }, 404);
  }
  return apiJson({ ok: true, run: manager.snapshot() });
}

/**
 * Board undo (P9 queue): preview → one-time confirm token → restore
 * exactly what was previewed. See board-undo.ts for the contract.
 * The manager is cached per daemon cwd so tokens survive across the
 * preview/confirm requests; busy reads the run/workflow managers
 * already in deps (one busy source of truth, never a second one).
 */
const undoManagers = new Map<string, { manager: BoardUndoManager; run?: BoardRunManager; workflow?: BoardWorkflowManager }>();
function boardUndoManager(deps: BoardApiDeps): BoardUndoManager {
  if (deps.boardUndo) return deps.boardUndo;
  const cwd = deps.cwd ?? process.cwd();
  let entry = undoManagers.get(cwd);
  if (!entry) {
    if (undoManagers.size >= 8) undoManagers.clear();
    entry = {
      manager: new BoardUndoManager({
        cwd,
        busy: () => safeBusy(entry?.run) || safeBusy(entry?.workflow) || safeBusy(defaultBoardRun) || safeBusy(defaultBoardWorkflow),
      }),
    };
    undoManagers.set(cwd, entry);
  }
  if (deps.boardRun) entry.run = deps.boardRun;
  if (deps.boardWorkflow) entry.workflow = deps.boardWorkflow;
  return entry.manager;
}

/** POST /api/undo/preview — describe latest undo point; mutates nothing. */
export function handleUndoPreviewApi(deps: BoardApiDeps = {}): Response {
  deps = snapshotBoardApiDeps(deps);
  let outcome: ReturnType<BoardUndoManager["preview"]>;
  try { outcome = boardUndoManager(deps).preview(); }
  catch { return apiJson({ ok: false, error: "undo_unavailable", message: "Undo could not be checked on this computer. Nothing was changed." }, 503); }
  if (!outcome.ok) return apiJson({ ok: false, error: outcome.error, message: outcome.message }, outcome.status);
  return apiJson({ ok: true, ...outcome.value });
}

/** POST /api/undo {token} — confirm exactly the previewed undo. */
export async function handleUndoApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const body = await readJsonBody(req);
  if (!body) return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable. Nothing was changed." }, 400);
  // Token only: any path/cwd/checkpoint fields are ignored by design.
  const outcome = boardUndoManager(deps).confirm(body.token);
  if (!outcome.ok) return apiJson({ ok: false, error: outcome.error, message: outcome.message }, outcome.status);
  return apiJson({ ok: true, result: outcome.value });
}

/** POST /api/undo/deny {token} — "Keep everything". */
export async function handleUndoDenyApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const body = await readJsonBody(req);
  if (!body) return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable." }, 400);
  if (!boardUndoManager(deps).deny(body.token)) {
    return apiJson({ ok: false, error: "undo_unknown", message: "That undo approval is no longer waiting — nothing was changed either way." }, 404);
  }
  return apiJson({ ok: true, message: "Okay — everything stays as it is. Nothing was changed." });
}


/**
 * Board "Add a skill" (P9 queue): paste/link → preview → one-time
 * confirm installs exactly the previewed bytes. See
 * board-skills-import.ts for the contract. Cached per daemon cwd+home
 * so tokens survive preview/confirm; busy reads the run/workflow
 * managers already in deps (one busy source of truth).
 */
const skillImportManagers = new Map<string, { manager: BoardSkillImportManager; run?: BoardRunManager; workflow?: BoardWorkflowManager }>();
function boardSkillImportManager(deps: BoardApiDeps): BoardSkillImportManager {
  if (deps.boardSkillImport) return deps.boardSkillImport;
  const cwd = deps.cwd ?? process.cwd();
  const key = cwd + "\n" + (deps.home ?? "");
  let entry = skillImportManagers.get(key);
  if (!entry) {
    if (skillImportManagers.size >= 8) skillImportManagers.clear();
    entry = {
      manager: new BoardSkillImportManager({
        cwd,
        ...(deps.home ? { home: deps.home } : {}),
        ...(deps.skillImportFetcher ? { fetcher: deps.skillImportFetcher } : {}),
        busy: () => safeBusy(entry?.run) || safeBusy(entry?.workflow) || safeBusy(defaultBoardRun) || safeBusy(defaultBoardWorkflow),
      }),
    };
    skillImportManagers.set(key, entry);
  }
  if (deps.boardRun) entry.run = deps.boardRun;
  if (deps.boardWorkflow) entry.workflow = deps.boardWorkflow;
  return entry.manager;
}

/** POST /api/skills/import/preview {kind, text|url, target?, force?}. */
export async function handleSkillImportPreviewApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const body = await readJsonBody(req);
  if (!body) return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable. Nothing was added." }, 400);
  const outcome = await boardSkillImportManager(deps).preview(body);
  if (!outcome.ok) return apiJson({ ok: false, error: outcome.error, message: outcome.message, ...(outcome.detail ? { detail: outcome.detail } : {}) }, outcome.status);
  return apiJson({ ok: true, ...outcome.value });
}

/** POST /api/skills/import/confirm {token} — token only, never a path. */
export async function handleSkillImportConfirmApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const body = await readJsonBody(req);
  if (!body) return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable. Nothing was added." }, 400);
  const outcome = boardSkillImportManager(deps).confirm(body.token);
  if (!outcome.ok) return apiJson({ ok: false, error: outcome.error, message: outcome.message, ...(outcome.detail ? { detail: outcome.detail } : {}) }, outcome.status);
  return apiJson({ ok: true, result: outcome.value });
}

/** POST /api/skills/import/deny {token} — "Cancel — add nothing". */
export async function handleSkillImportDenyApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const body = await readJsonBody(req);
  if (!body) return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable." }, 400);
  if (!boardSkillImportManager(deps).deny(body.token)) {
    return apiJson({ ok: false, error: "skill_import_unknown", message: "That add approval is no longer waiting — nothing was added either way." }, 404);
  }
  return apiJson({ ok: true, message: "Okay — nothing was added." });
}


/**
 * Board "Remove a skill" (P9 queue): name+origin → preview (shadow/
 * reveal, provenance, usage) → one-time confirm deletes exactly that
 * folder. See board-skills-remove.ts for the contract. Cached per
 * daemon cwd+home so tokens survive preview/confirm; busy reads the
 * run/workflow managers already in deps (one busy source of truth).
 */
const skillRemoveManagers = new Map<string, { manager: BoardSkillRemoveManager; run?: BoardRunManager; workflow?: BoardWorkflowManager }>();
function boardSkillRemoveManager(deps: BoardApiDeps): BoardSkillRemoveManager {
  if (deps.boardSkillRemove) return deps.boardSkillRemove;
  const cwd = deps.cwd ?? process.cwd();
  const key = cwd + "\n" + (deps.home ?? "");
  let entry = skillRemoveManagers.get(key);
  if (!entry) {
    if (skillRemoveManagers.size >= 8) skillRemoveManagers.clear();
    entry = {
      manager: new BoardSkillRemoveManager({
        cwd,
        ...(deps.home ? { home: deps.home } : {}),
        busy: () => safeBusy(entry?.run) || safeBusy(entry?.workflow) || safeBusy(defaultBoardRun) || safeBusy(defaultBoardWorkflow),
      }),
    };
    skillRemoveManagers.set(key, entry);
  }
  if (deps.boardRun) entry.run = deps.boardRun;
  if (deps.boardWorkflow) entry.workflow = deps.boardWorkflow;
  return entry.manager;
}

/** POST /api/skills/remove/preview {name, origin?} — name only, never a path. */
export async function handleSkillRemovePreviewApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const body = await readJsonBody(req);
  if (!body) return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable. Nothing was removed." }, 400);
  const outcome = boardSkillRemoveManager(deps).preview(body);
  if (!outcome.ok) return apiJson({ ok: false, error: outcome.error, message: outcome.message, ...(outcome.detail ? { detail: outcome.detail } : {}) }, outcome.status);
  return apiJson({ ok: true, ...outcome.value });
}

/** POST /api/skills/remove/confirm {token} — token only, never a path. */
export async function handleSkillRemoveConfirmApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const body = await readJsonBody(req);
  if (!body) return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable. Nothing was removed." }, 400);
  const outcome = boardSkillRemoveManager(deps).confirm(body.token);
  if (!outcome.ok) return apiJson({ ok: false, error: outcome.error, message: outcome.message, ...(outcome.detail ? { detail: outcome.detail } : {}) }, outcome.status);
  return apiJson({ ok: true, result: outcome.value });
}

/** POST /api/skills/remove/deny {token} — "Cancel — keep this skill". */
export async function handleSkillRemoveDenyApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const body = await readJsonBody(req);
  if (!body) return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable." }, 400);
  if (!boardSkillRemoveManager(deps).deny(body.token)) {
    return apiJson({ ok: false, error: "skill_remove_unknown", message: "That remove approval is no longer waiting — nothing was removed either way." }, 404);
  }
  return apiJson({ ok: true, message: "Okay — the skill stays exactly as it is. Nothing was removed." });
}

/**
 * Board "Make your own skill" (P9 queue): plain words → preview
 * (derived name, shadow/hidden, secrets refused) → one-time confirm
 * writes exactly the previewed SKILL.md to personal skills. See
 * board-skills-new.ts for the contract. Cached per daemon cwd+home
 * so tokens survive preview/confirm; busy reads the run/workflow
 * managers already in deps (one busy source of truth).
 */
const skillNewManagers = new Map<string, { manager: BoardSkillNewManager; run?: BoardRunManager; workflow?: BoardWorkflowManager }>();
function boardSkillNewManager(deps: BoardApiDeps): BoardSkillNewManager {
  if (deps.boardSkillNew) return deps.boardSkillNew;
  const cwd = deps.cwd ?? process.cwd();
  const key = cwd + "\n" + (deps.home ?? "");
  let entry = skillNewManagers.get(key);
  if (!entry) {
    if (skillNewManagers.size >= 8) skillNewManagers.clear();
    entry = {
      manager: new BoardSkillNewManager({
        cwd,
        ...(deps.home ? { home: deps.home } : {}),
        busy: () => safeBusy(entry?.run) || safeBusy(entry?.workflow) || safeBusy(defaultBoardRun) || safeBusy(defaultBoardWorkflow),
      }),
    };
    skillNewManagers.set(key, entry);
  }
  if (deps.boardRun) entry.run = deps.boardRun;
  if (deps.boardWorkflow) entry.workflow = deps.boardWorkflow;
  return entry.manager;
}

/** POST /api/skills/new/preview {title, description, whenToUse?, instructions} — plain words, never a path. */
export async function handleSkillNewPreviewApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const body = await readJsonBody(req);
  if (!body) return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable. Nothing was created." }, 400);
  const outcome = boardSkillNewManager(deps).preview(body);
  if (!outcome.ok) return apiJson({ ok: false, error: outcome.error, message: outcome.message, ...(outcome.detail ? { detail: outcome.detail } : {}) }, outcome.status);
  return apiJson({ ok: true, ...outcome.value });
}

/** POST /api/skills/new/confirm {token} — token only, never a path. */
export async function handleSkillNewConfirmApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const body = await readJsonBody(req);
  if (!body) return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable. Nothing was created." }, 400);
  const outcome = boardSkillNewManager(deps).confirm(body.token);
  if (!outcome.ok) return apiJson({ ok: false, error: outcome.error, message: outcome.message, ...(outcome.detail ? { detail: outcome.detail } : {}) }, outcome.status);
  return apiJson({ ok: true, result: outcome.value });
}

/** POST /api/skills/new/deny {token} — "Cancel — create nothing". */
export async function handleSkillNewDenyApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const body = await readJsonBody(req);
  if (!body) return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable." }, 400);
  if (!boardSkillNewManager(deps).deny(body.token)) {
    return apiJson({ ok: false, error: "skill_new_unknown", message: "That create approval is no longer waiting — nothing was created either way." }, 404);
  }
  return apiJson({ ok: true, message: "Okay — nothing was created." });
}

/** POST /api/skills/show {name} — read one skill, name only, never a path. */
export async function handleSkillShowApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const body = await readJsonBody(req);
  if (!body) return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable.", plainMessage: `${BRAND.proseName} could not tell which skill to open. Pick Read this skill on a card and try again.` }, 400);
  const outcome = showBoardSkill(body, { cwd: deps.cwd ?? process.cwd(), ...(deps.home ? { home: deps.home } : {}) });
  if (!outcome.ok) return apiJson({ ok: false, error: outcome.error, message: outcome.message, plainMessage: outcome.plainMessage }, outcome.status);
  return apiJson({ ok: true, ...outcome.value });
}


/**
 * Board "Edit this skill" (P9 queue): name-only load + hash-bound
 * save of the winning RA-owned copy. See board-skills-edit.ts for
 * the contract (bundled/compat refusal, starter secret lock,
 * imported provenance annotation). Busy reads the run/workflow
 * managers already in deps (one busy source of truth).
 */
function boardSkillEditBusy(deps: BoardApiDeps): boolean {
  return safeBusy(deps.boardRun) || safeBusy(deps.boardWorkflow) || safeBusy(defaultBoardRun) || safeBusy(defaultBoardWorkflow);
}

/** POST /api/skills/edit/load {name, mode} — name only, never a path. */
export async function handleSkillEditLoadApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const body = await readJsonBody(req);
  if (!body) return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable.", plainMessage: `${BRAND.proseName} could not tell which skill to edit. Pick Edit this skill on a card and try again. Nothing was changed.` }, 400);
  const outcome = loadBoardSkillEdit(body, { cwd: deps.cwd ?? process.cwd(), ...(deps.home ? { home: deps.home } : {}) });
  if (!outcome.ok) return apiJson({ ok: false, error: outcome.error, message: outcome.message, plainMessage: outcome.plainMessage }, outcome.status);
  return apiJson({ ok: true, ...outcome.value });
}

/** POST /api/skills/edit {name, mode, baseSha256, description, whenToUse?, instructions}. */
export async function handleSkillEditSaveApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const body = await readJsonBody(req);
  if (!body) return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable. Nothing was changed.", plainMessage: `${BRAND.proseName} could not read those changes, so nothing was saved. Your words are still in the editor — try again.` }, 400);
  const outcome = saveBoardSkillEdit(body, { cwd: deps.cwd ?? process.cwd(), ...(deps.home ? { home: deps.home } : {}), busy: () => boardSkillEditBusy(deps) });
  if (!outcome.ok) return apiJson({ ok: false, error: outcome.error, message: outcome.message, plainMessage: outcome.plainMessage }, outcome.status);
  return apiJson({ ok: true, result: outcome.value });
}

function uiSettingsDeps(deps: BoardApiDeps): UiSettingsDeps {
  return {
    cwd: deps.cwd ?? process.cwd(),
    ...(deps.home ? { home: deps.home } : {}),
    ...(deps.uiSettingsEnv ? { env: deps.uiSettingsEnv } : {}),
    ...(deps.uiSettingsRoot ? { root: deps.uiSettingsRoot } : {}),
  };
}

export function handleUiSettingsApi(deps: BoardApiDeps = {}): Response {
  deps = snapshotBoardApiDeps(deps);
  try { return apiJson({ ok: true, settings: readUiSettings(uiSettingsDeps(deps)) }); }
  catch { return apiJson({ ok: false, error: "ui_settings_unavailable", message: "Display settings could not be read on this computer." }, 503); }
}

export async function handleUiSettingsWriteApi(req: Request, deps: BoardApiDeps = {}): Promise<Response> {
  deps = snapshotBoardApiDeps(deps);
  const body = await readJsonBody(req);
  if (!body) return apiJson({ ok: false, error: "invalid_json", message: "That request was not readable. Nothing was changed.", plainMessage: `${BRAND.proseName} could not read that switch change, so nothing was saved.` }, 400);
  const outcome = writeUiSettings(body, uiSettingsDeps(deps));
  if (!outcome.ok) return apiJson({ ok: false, error: outcome.error, message: outcome.message, plainMessage: outcome.plainMessage }, outcome.status);
  return apiJson({ ok: true, settings: outcome.state });
}

/** Board API route table: path -> verbs handleBoardApi answers.
 *  The daemon reads this for OPTIONS/405 Allow headers; a test pins
 *  it against handleBoardApi's null contract so the two cannot drift
 *  silently. GET routes also answer HEAD (daemon alias) and every
 *  known route answers OPTIONS — neither is listed here. */
export const BOARD_API_ROUTES: Readonly<Record<string, readonly string[]>> = {
  "/api/skills": ["GET"],
  "/api/session-transcript": ["GET"],
  "/api/promptup": ["POST"],
  "/api/run": ["GET", "POST"],
  "/api/run/stop": ["POST"],
  "/api/run/approval": ["POST"],
  "/api/workflows": ["GET"],
  "/api/workflows/preview": ["POST"],
  "/api/workflows/launch": ["POST"],
  "/api/workflows/deny": ["POST"],
  "/api/workflows/run": ["GET"],
  "/api/workflows/stop": ["POST"],
  "/api/workflows/approval": ["POST"],
  "/api/undo/preview": ["POST"],
  "/api/undo": ["POST"],
  "/api/undo/deny": ["POST"],
  "/api/skills/import/preview": ["POST"],
  "/api/skills/import/confirm": ["POST"],
  "/api/skills/import/deny": ["POST"],
  "/api/skills/remove/preview": ["POST"],
  "/api/skills/remove/confirm": ["POST"],
  "/api/skills/remove/deny": ["POST"],
  "/api/skills/new/preview": ["POST"],
  "/api/skills/new/confirm": ["POST"],
  "/api/skills/new/deny": ["POST"],
  "/api/skills/show": ["POST"],
  "/api/skills/edit/load": ["POST"],
  "/api/skills/edit": ["POST"],
  "/api/ui-settings": ["GET", "POST"],
};

export async function handleBoardApi(req: Request, url: URL, deps: BoardApiDeps = {}): Promise<Response | null> {
  deps = snapshotBoardApiDeps(deps);
  let method: unknown, pathname: unknown;
  try { method = req?.method; pathname = url?.pathname; } catch { return null; }
  if (typeof method !== "string" || typeof pathname !== "string") return null;
  try { return await dispatchBoardApi(req, url, deps, method, pathname); }
  catch { return apiJson({ ok: false, error: "board_unavailable", message: "That Board request could not be handled on this computer. Nothing was changed." }, 503); }
}
async function dispatchBoardApi(req: Request, url: URL, deps: BoardApiDeps, method: string, pathname: string): Promise<Response | null> {
  if (method === "GET" && pathname === "/api/skills") return handleSkillsApi(deps);
  if (method === "GET" && pathname === "/api/session-transcript") return handleTranscriptApi(url, deps);
  if (method === "POST" && pathname === "/api/promptup") return handlePromptUpApi(req, deps);
  if (method === "POST" && pathname === "/api/run") return handleRunApi(req, deps);
  if (method === "GET" && pathname === "/api/run") return handleRunStatusApi(deps);
  if (method === "POST" && pathname === "/api/run/stop") return handleRunStopApi(deps);
  if (method === "POST" && pathname === "/api/run/approval") return handleRunApprovalApi(req, deps);
  if (method === "GET" && pathname === "/api/workflows") return handleWorkflowsApi(deps);
  if (method === "POST" && pathname === "/api/workflows/preview") return handleWorkflowPreviewApi(req, deps);
  if (method === "POST" && pathname === "/api/workflows/launch") return handleWorkflowLaunchApi(req, deps);
  if (method === "POST" && pathname === "/api/workflows/deny") return handleWorkflowDenyApi(req, deps);
  if (method === "GET" && pathname === "/api/workflows/run") return handleWorkflowRunStatusApi(deps);
  if (method === "POST" && pathname === "/api/workflows/stop") return handleWorkflowStopApi(deps);
  if (method === "POST" && pathname === "/api/workflows/approval") return handleWorkflowApprovalApi(req, deps);
  if (method === "POST" && pathname === "/api/undo/preview") return handleUndoPreviewApi(deps);
  if (method === "POST" && pathname === "/api/undo") return handleUndoApi(req, deps);
  if (method === "POST" && pathname === "/api/undo/deny") return handleUndoDenyApi(req, deps);
  if (method === "POST" && pathname === "/api/skills/import/preview") return handleSkillImportPreviewApi(req, deps);
  if (method === "POST" && pathname === "/api/skills/import/confirm") return handleSkillImportConfirmApi(req, deps);
  if (method === "POST" && pathname === "/api/skills/import/deny") return handleSkillImportDenyApi(req, deps);
  if (method === "POST" && pathname === "/api/skills/remove/preview") return handleSkillRemovePreviewApi(req, deps);
  if (method === "POST" && pathname === "/api/skills/remove/confirm") return handleSkillRemoveConfirmApi(req, deps);
  if (method === "POST" && pathname === "/api/skills/remove/deny") return handleSkillRemoveDenyApi(req, deps);
  if (method === "POST" && pathname === "/api/skills/new/preview") return handleSkillNewPreviewApi(req, deps);
  if (method === "POST" && pathname === "/api/skills/new/confirm") return handleSkillNewConfirmApi(req, deps);
  if (method === "POST" && pathname === "/api/skills/new/deny") return handleSkillNewDenyApi(req, deps);
  if (method === "POST" && pathname === "/api/skills/show") return handleSkillShowApi(req, deps);
  if (method === "POST" && pathname === "/api/skills/edit/load") return handleSkillEditLoadApi(req, deps);
  if (method === "POST" && pathname === "/api/skills/edit") return handleSkillEditSaveApi(req, deps);
  if (method === "GET" && pathname === "/api/ui-settings") return handleUiSettingsApi(deps);
  if (method === "POST" && pathname === "/api/ui-settings") return handleUiSettingsWriteApi(req, deps);
  return null;
}
