// Legion types (P4.11). A Legion is one lead agent orchestrating up to
// `maxSubagents` subagents over a project: LLM subagents (role + model +
// harness profile from the matrix) and zero-token tool workers
// (deterministic executors). Token laws are enforced by the lead, not
// requested in prose.

import type { UsageReport } from "./usage.ts";
import type { CollectedToolCall } from "../run-events.ts";

export type { UsageReport };

export type SubagentRole = "scout" | "builder" | "critic" | "verify" | "docs" | "planner";

export interface ToolSpec {
  /** Tool name in the global registry or a local project tool. */
  name: string;
  args: Record<string, unknown>;
  /** Files the result depends on; the cache key hashes their mtimes. */
  deps?: string[];
}

export interface LegionTask {
  id: string;
  title: string;
  role: SubagentRole;
  /** Present → deterministic tool worker (tool-first routing). Absent → LLM. */
  tool?: ToolSpec;
  /** Write scopes (paths). Overlapping scopes serialise via claims. */
  scopes?: string[];
  /** Files packed into the subagent's scoped context packet. */
  packetFiles?: string[];
  /** Higher runs first within a lane. Default 0. */
  priority?: number;
  /** Per-subagent token cap; the lead reserves against the project budget. */
  budgetTokens?: number;
  /** Model id override; otherwise resolved from the matrix by role fit. */
  model?: string;
  /**
   * Work class for the usage-aware router (P5.1-prep): leverage-class
   * work may spend the Opus 5 lane; volume-class never does. Absent →
   * derived from the role (planner = leverage, else volume).
   */
  workClass?: "leverage" | "volume";
  /** Writer tasks run in an isolated git worktree. */
  write?: boolean;
  /** Prompt body for LLM tasks (packet files are appended by the lead). */
  prompt?: string;
  /** Task ids that must finish first (their compressed returns join the packet). */
  after?: string[];
}

export interface SubagentResult {
  taskId: string;
  status: "done" | "error" | "denied";
  /** Compressed return: summary + artifact refs. Raw transcripts never flow up. */
  summary: string;
  artifacts: string[];
  /** Reconciled total: base session usage + appended subagent reports. */
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  /** Portion session messages didn't carry (ROADMAP 509); absent = none. */
  appendedTokensIn?: number;
  appendedTokensOut?: number;
  /** Appended reports added / ignored as duplicate-or-in-session. */
  usageReportsAppended?: number;
  usageReportsIgnored?: number;
  /** True when any part of the token total is an estimate, not reported. */
  tokensEstimated?: boolean;
  ms: number;
  cacheHit: boolean;
  model?: string;
  /** Set on verify-role tasks when the worker reported a test outcome. */
  testStatus?: "pass" | "fail" | "unknown";
  /** P6.4 task-fit tool subset the subagent ran under. */
  toolSubset?: string;
  /** P7: intelligence level that served this task (scarab = tool worker). */
  level?: string;
  /** P7: routing journal record id ("why this model" for this spawn). */
  routingId?: string;
  /**
   * Tool calls this task actually executed (P11.2 residual): tool
   * workers record their own call (cache hits / hook denials record
   * none / an error call), LLM lanes report the agent loop's calls.
   * Absent = none recorded — never invented. Sanitized (redacted,
   * capped) where stamped into run/session records.
   */
  toolCalls?: CollectedToolCall[];
}

export interface LegionRunReport {
  project: string;
  results: SubagentResult[];
  totals: {
    subagents: number;
    toolWorkers: number;
    llmCalls: number;
    cacheHits: number;
    tokensIn: number;
    tokensOut: number;
    costUsd: number;
    /** Of the totals above, the appended (non-session) portion. */
    appendedTokensIn: number;
    appendedTokensOut: number;
    wallMs: number;
    denied: number;
  };
  handoffPath?: string;
}

/** Tree event shape the daemon accepts (POST /api/tree/event). */
export interface LegionTreeEvent {
  id: string;
  parentId?: string;
  role: string;
  task: string;
  status: "queued" | "running" | "done" | "error" | "saved";
  kind?: "llm" | "tool" | "session" | "hook";
  model?: string;
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number;
  budgetTokens?: number;
  result?: string;
  testStatus?: "pass" | "fail" | "unknown";
}

export type TreeEmitter = (event: LegionTreeEvent) => void | Promise<void>;

/** An LLM lane: given a prompt, returns text + honest token accounting. */
export type LlmRunner = (input: {
  task: LegionTask;
  model: string;
  prompt: string;
  cwd: string;
}) => Promise<{
  text: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  /**
   * Spend the session messages don't carry (nested subagents, side
   * calls) — Pi appendUsage() pattern (ROADMAP 509). The lead
   * reconciles these into run totals exactly once; duplicates and
   * in-session re-reports are ignored, never double-counted.
   */
  appendedUsage?: UsageReport[];
  /** True when tokensIn/Out include estimates, not provider reports. */
  tokensEstimated?: boolean;
  /** Tool calls the lane's agent loop executed (P11.2 residual). */
  toolCalls?: CollectedToolCall[];
}>;
