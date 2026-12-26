// Tuned-labelling enforcement (P4.10, closing the P4.3 rule in code).
//
// A harness profile counts as "tuned" (evalStatus "live-eval") ONLY when a
// bench summary proves it: a LIVE run (real model endpoint, not recorded
// lanes) covering a FULL suite (every task attempted) under a named
// scaffold version. Partial suites, recorded-lane runs, and the generic
// baseline can never tune a profile. The runner writes transitions here
// with provenance; the Board and `ra bench summary` read them back.
//
// The registry in matrix.ts stays the source of profile *settings*; this
// store (benchmarks/eval-status.json) is the source of eval *status*
// earned after ship. effectiveEvalStatus() merges the two.

import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BRAND } from "../brand.ts";
import { RA_ROOT } from "../paths.ts";
import type { EvalStatus, HarnessProfile } from "../harness/matrix.ts";
import type { BenchSuite } from "./tasks.ts";
import { judgeLeg } from "./validity.ts";
import { readTextFileBounded } from "../server/bounded-json.ts";
import type { AdapterProvenance } from "./adapter-provenance.ts";

export interface TunedRecord {
  profileId: string;
  status: "live-eval";
  suite: BenchSuite;
  /** ISO date of the qualifying run. */
  date: string;
  /** Model id the run executed (endpoint mapping is the operator's record). */
  model: string;
  /** Endpoint label (host only, never credentials). */
  endpoint: string;
  scaffoldVersion: string;
  passAt1: number;
  runsPerTask: number;
  tasksCovered: number;
}

export interface EvalStatusStore {
  version: 1;
  tuned: Record<string, TunedRecord>;
}

/** Anchored at the RA repo root, never process.cwd() (see tasks.ts). */
export function defaultStatusPath(root = RA_ROOT): string {
  return join(root, "benchmarks", "eval-status.json");
}

/** W1-m residual (2026-12-20): stat-first cap, PROVISIONAL. The store
 * was read whole unbounded (fifo blocked, huge file OOM'd); oversize /
 * non-file now refuse BY NAME like corruption — never read as empty,
 * so a later save can never silently wipe earned tuned labels. */
export const EVAL_STATUS_MAX_BYTES = 1024 * 1024;

export function loadEvalStatusStore(path = defaultStatusPath()): EvalStatusStore {
  const bounded = readTextFileBounded(path, EVAL_STATUS_MAX_BYTES);
  if (!bounded.ok && bounded.reason === "missing") return { version: 1, tuned: {} };
  if (!bounded.ok) {
    throw new Error(
      `${BRAND.proseName} configuration invalid: ${path}: eval status store is ${bounded.reason === "too_large" ? `too large (${bounded.size} bytes, cap ${EVAL_STATUS_MAX_BYTES})` : "not a readable file"}; fix: repair the file, or delete it and re-earn tuned labels with a live bench run`,
    );
  }
  let parsed: EvalStatusStore;
  try {
    parsed = JSON.parse(bounded.text) as EvalStatusStore;
  } catch (e) {
    // Named config-class failure (W2): tuned labels are earned state,
    // so a corrupt store stops by name instead of silently wiping.
    throw new Error(
      `${BRAND.proseName} configuration invalid: ${path}: eval status store is corrupt (${e instanceof Error ? e.message : String(e)}; fix: repair the JSON, or delete the file and re-earn tuned labels with a live bench run)`,
    );
  }
  if (!parsed || typeof parsed !== "object" || parsed.version !== 1 || typeof parsed.tuned !== "object" || parsed.tuned === null || Array.isArray(parsed.tuned)) {
    throw new Error(`${BRAND.proseName} configuration invalid: ${path}: eval status store has an unsupported shape (expected {version:1, tuned:{...}}; fix: repair the file or delete it and re-earn tuned labels)`);
  }
  return parsed;
}

/* Save-cap guard (2026-12-26): save wrote unbounded while load
 * refuses over EVAL_STATUS_MAX_BYTES — proven live: a compact
 * 1,035,203-byte store (200 records) loaded fine, then the bench-run
 * final save re-serialised pretty to 1,053,416 bytes and every later
 * load refused, bricking earned tuned labels. Records are earned
 * state, never shed silently: pretty when it fits (byte-identical
 * normal path), compact when only that fits, else refuse by name
 * with the store untouched. UTF-8 bytes, not chars. */
export function saveEvalStatusStore(store: EvalStatusStore, path = defaultStatusPath()): void {
  const pretty = JSON.stringify(store, null, 2) + "\n";
  let body = pretty;
  if (Buffer.byteLength(pretty, "utf-8") > EVAL_STATUS_MAX_BYTES) {
    const compact = JSON.stringify(store) + "\n";
    const bytes = Buffer.byteLength(compact, "utf-8");
    if (bytes > EVAL_STATUS_MAX_BYTES) {
      throw new Error(`eval status store ${path} would serialise to ${bytes} bytes, over the ${EVAL_STATUS_MAX_BYTES}-byte read cap — refusing to write an unloadable store, left untouched (fix: prune stale tuned records by hand, then retry)`);
    }
    body = compact;
  }
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp.${process.pid}`;
  writeFileSync(tmp, body);
  renameSync(tmp, path);
}

/** The status a profile may claim: earned "live-eval" beats the shipped label. */
export function effectiveEvalStatus(profile: HarnessProfile, store: EvalStatusStore): EvalStatus {
  return store.tuned[profile.id] ? "live-eval" : profile.evalStatus;
}

// ------------------------------------------------------------- transitions

/** The summary facts a transition decision is allowed to look at. */
export interface TransitionInput {
  profileId: string;
  suite: BenchSuite;
  live: boolean;
  model: string;
  endpoint: string;
  scaffoldVersion: string;
  /** Task ids in the suite. */
  suiteTaskIds: string[];
  /** Task ids with at least one recorded run in this summary. */
  coveredTaskIds: string[];
  passAt1: number;
  runsPerTask: number;
  date: string;
  /** Rows lost to provider/transport errors (excluded from clean pass@1). */
  providerErrors?: number;
  /** Rows the verifier could not judge (excluded from clean pass@1). */
  checkUnavailable?: number;
  /** Total rows in this leg. */
  totalRows?: number;
  /** Pass@1 over judged (non-infra) rows; null when no clean rows exist. */
  cleanPassAt1?: number | null;
  /** P10.2: median tokens of the leg; zero/absent = never ran, never tunes. */
  medianTokens?: number;
  /** P10.2: tasks with judgeable rows (clean-rate denominator). */
  cleanTasks?: number;
  /** ROADMAP 518: this leg ran adapter weights (trained inside
   * another harness) — adapter-tier numbers never tune. */
  adapterProvenance?: AdapterProvenance;
}

export interface TransitionDecision {
  tuned: boolean;
  reason: string;
}

/**
 * Decide whether a bench summary earns the tuned label. Pure and total:
 * every refusal names its reason so summaries can record why a profile
 * stayed smoke-passed.
 */
export function evaluateTransition(input: TransitionInput): TransitionDecision {
  if (input.profileId === "generic") {
    return { tuned: false, reason: "generic baseline runs never tune a profile" };
  }
  // P10.4: bare/minimal are measurement arms, not profiles — an arm
  // leg can never earn tuned, however it scores.
  if (input.profileId === "bare" || input.profileId === "minimal") {
    return { tuned: false, reason: `${input.profileId} arm runs never tune a profile (measurement arm, P10.4)` };
  }
  if (input.adapterProvenance) {
    return {
      tuned: false,
      reason: `adapter-tier leg (adapter '${input.adapterProvenance.adapterId}' trained in '${input.adapterProvenance.trainingHarness}') — harness-paired to its training harness, never bare-model evidence, cannot tune`,
    };
  }
  if (!input.live) {
    return { tuned: false, reason: "recorded-lane runs do not tune (live endpoint required)" };
  }
  if (!input.scaffoldVersion) {
    return { tuned: false, reason: "summary carries no scaffold version (bare numbers never tune)" };
  }
  const covered = new Set(input.coveredTaskIds);
  const missing = input.suiteTaskIds.filter((id) => !covered.has(id));
  if (missing.length) {
    return { tuned: false, reason: `partial suite: ${missing.length} task(s) not attempted (${missing.join(", ")})` };
  }
  if (!(input.runsPerTask >= 1)) {
    return { tuned: false, reason: "no completed runs per task" };
  }
  // Provider-death guard (2026-12-06): a leg whose every row died at the
  // provider/transport layer proves nothing about the harness — the qwen4
  // wave stamped tuned at 0.0% on 120/120 gateway 502s. Partial provider
  // errors with clean rows remaining still count as live evidence.
  if (input.cleanPassAt1 === null || (input.totalRows !== undefined && input.totalRows > 0 && (input.providerErrors ?? 0) + (input.checkUnavailable ?? 0) >= input.totalRows)) {
    return { tuned: false, reason: "all rows are infra errors (provider death / verifier unavailable) — unjudged rows prove nothing about the harness (re-fire when the route/checker recovers)" };
  }
  // P10.2 gate fix: the shared leg judge — zero-token/zero-call,
  // provider-degraded, incomplete clean denominator, or impossible
  // numbers can never earn tuned, however high the score. A leg that
  // does not name its model is hidden routing, not evidence.
  if (!input.model) {
    return { tuned: false, reason: "summary names no model — hidden routing can never tune" };
  }
  const leg = judgeLeg(
    {
      live: input.live,
      passAt1: input.passAt1,
      cleanPassAt1: input.cleanPassAt1,
      medianTokens: input.medianTokens,
      providerErrors: input.providerErrors,
      checkUnavailable: input.checkUnavailable,
      totalRows: input.totalRows ?? input.suiteTaskIds.length * input.runsPerTask,
      tasks: input.suiteTaskIds.length,
      runsPerTask: input.runsPerTask,
      cleanTasks: input.cleanTasks,
    },
    `profile '${input.profileId}' leg`,
  );
  if (!leg.valid) {
    return { tuned: false, reason: `invalid leg can never tune: ${leg.reasons.join("; ")}` };
  }
  return { tuned: true, reason: `live ${input.suite} suite complete under scaffold ${input.scaffoldVersion}` };
}

/** Apply a qualifying transition to the store. Returns the decision either way. */
export function applyTransition(store: EvalStatusStore, input: TransitionInput): TransitionDecision {
  const decision = evaluateTransition(input);
  if (decision.tuned) {
    store.tuned[input.profileId] = {
      profileId: input.profileId,
      status: "live-eval",
      suite: input.suite,
      date: input.date,
      model: input.model,
      endpoint: input.endpoint,
      scaffoldVersion: input.scaffoldVersion,
      passAt1: input.passAt1,
      runsPerTask: input.runsPerTask,
      tasksCovered: input.suiteTaskIds.length,
    };
  }
  return decision;
}
