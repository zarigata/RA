// Tuned-profile iteration loop (P5.2): regression gate, bench-delta
// report, and the proposal → apply → revert cycle that turns bench
// failure evidence into profile edits.
//
// Laws enforced here, not by reviewer memory:
// - The gate judges LIVE summaries only. Recorded-lane summaries are
//   refused by name (exit 3) — machinery proofs never gate quality.
// - Comparability is strict: same suite, same scaffold version, same
//   runs-per-task. Anything else is a named refusal, never a silent
//   comparison across incomparable numbers.
// - A pass@1 drop beyond tolerance FAILS the gate (exit 1) and names
//   the tasks that flipped. Token growth >20% at equal pass@1 warns.
// - Proposals never auto-apply. apply-proposal smoke-gates the
//   candidate, refuses stale/synthetic proposals, writes provenance,
//   and leaves evalStatus untouched (only live bench tunes —
//   bench/status.ts). revert-proposal restores the prior profile
//   call byte-identical from the stored original text.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { scanDirBounded } from "../server/bounded-dir.ts";
import { readJsonFileBounded, readTextFileBounded } from "../server/bounded-json.ts";
import { dirname, join } from "node:path";
import { RA_ROOT } from "../paths.ts";
import type { BenchRow, BenchSummary, ProfileScore } from "../bench/run.ts";
import type { BenchSuite } from "../bench/tasks.ts";
import { applyEdits, classifyFailure, proposeEdits, type FailureClass, type ProfileEdit } from "./failures.ts";
import {
  listHarnessProfiles,
  locateProfileCall,
  renderProfileCall,
  validateProfile,
  type HarnessProfile,
} from "./matrix.ts";
import { runHarnessSmoke } from "./smoke.ts";
import { judgeLeg } from "../bench/validity.ts";

export class IterateError extends Error {
  readonly exitCode: number;
  constructor(message: string, exitCode: number) {
    super(message);
    this.name = "IterateError";
    this.exitCode = exitCode;
  }
}

/** PROVISIONAL caps (W1-m residual): harness store whole-file reads.
 * Scan files (summaries) oversize = corrupt-counted/skipped; named
 * stores (gate state, proposal, rows, matrix, changelog) refused by
 * name, file left untouched — resumable state is never overwritten. */
export const ITERATE_SUMMARY_MAX_BYTES = 8 * 1024 * 1024;
export const ITERATE_ROWS_MAX_BYTES = 16 * 1024 * 1024;
/** PROVISIONAL (W1-m residual): runs/proposals dir entries scanned
 * (real runs dir ~104). Past this completeness is unprovable, so the
 * scan refuses by name — gate/iterate verdicts and proposal ids are
 * never derived from a silent subset. */
export const ITERATE_RUNS_SCAN_MAX = 4096;
export const ITERATE_PROPOSALS_SCAN_MAX = 4096;
export const GATE_STATE_MAX_BYTES = 4 * 1024 * 1024;
export const PROPOSAL_MAX_BYTES = 4 * 1024 * 1024;
export const MATRIX_SOURCE_MAX_BYTES = 8 * 1024 * 1024;
export const CHANGELOG_MAX_BYTES = 8 * 1024 * 1024;
/** PROVISIONAL entry caps (W1-m delegate beyond smoke, 2026-12-25):
 * ids that become filenames are basename-only; gate flipped/degraded
 * lists are capped with the omission named in the reason. */
export const ITERATE_ID_MAX_CHARS = 512;
export const GATE_TASK_LIST_MAX = 1_000;

/** An id that will be joined into a path must be a plain basename:
 * no separators, no dot-segments, no NUL — a planted summary runId
 * or a CLI proposal id must never read/write outside its dir. */
function assertBasenameId(id: unknown, what: string): string {
  if (typeof id !== "string" || !id || id.length > ITERATE_ID_MAX_CHARS ||
      id.includes("/") || id.includes("\\") || id.includes("\0") || id === "." || id === "..") {
    throw new IterateError(`${what} id is not a plain basename (empty, over ${ITERATE_ID_MAX_CHARS} chars, or contains a path separator) — refusing`, 3);
  }
  return id;
}
function isRecord(v: unknown): v is Record<string, any> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function readNamedText(path: string, cap: number, what: string): string {
  const r = readTextFileBounded(path, cap);
  if (r.ok) return r.text;
  if (r.reason === "too_large") {
    throw new IterateError(`${what} ${path} is ${r.size} bytes, over the ${cap}-byte read cap — refusing, file left untouched (fix: shrink/archive it, then re-run)`, 3);
  }
  throw new IterateError(`${what} ${path}: ${r.reason === "missing" ? "missing" : "not a readable file"} — refusing`, 3);
}

function readNamedJson(path: string, cap: number, what: string): unknown {
  const text = readNamedText(path, cap, what);
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new IterateError(`${what} ${path}: not valid JSON — refusing, file left untouched`, 3);
  }
}

// ------------------------------------------------------------ summaries

export function defaultRunsDir(root = RA_ROOT): string {
  return join(root, "benchmarks", "runs");
}

export function defaultProposalsDir(root = RA_ROOT): string {
  return join(root, "benchmarks", "proposals");
}

export function defaultGateStatePath(root = RA_ROOT): string {
  return join(root, "benchmarks", "gate-state.json");
}

export function defaultMatrixPath(root = RA_ROOT): string {
  return join(root, "ra", "src", "harness", "matrix.ts");
}

function isSummaryShape(v: unknown): v is BenchSummary {
  if (!v || typeof v !== "object") return false;
  const s = v as BenchSummary;
  return typeof s.runId === "string" && typeof s.suite === "string" && Array.isArray(s.scores);
}

/** All bench summaries in a runs dir, oldest first. Corrupt files are counted, skipped. */
export function loadBenchSummaries(runsDir: string): { summaries: BenchSummary[]; corrupt: number } {
  if (!existsSync(runsDir)) return { summaries: [], corrupt: 0 };
  const summaries: BenchSummary[] = [];
  let corrupt = 0;
  const names: string[] = [];
  const scan = scanDirBounded(runsDir, ITERATE_RUNS_SCAN_MAX, (x) => {
    if (/^bench-.*-summary\.json$/.test(x) && x !== "bench-summary-latest.json") names.push(x);
  });
  if (scan.truncated) throw new IterateError(`bench runs dir ${runsDir} has more than ${ITERATE_RUNS_SCAN_MAX} entries — refusing to judge from a partial summary scan; prune/archive old runs`, 3);
  for (const f of names.sort()) {
    const bounded = readJsonFileBounded(join(runsDir, f), ITERATE_SUMMARY_MAX_BYTES);
    if (bounded.ok && isSummaryShape(bounded.value)) summaries.push(bounded.value);
    else corrupt++; // corrupt/oversize/fifo counted, skipped
  }
  summaries.sort((a, b) => a.date.localeCompare(b.date) || a.runId.localeCompare(b.runId));
  return { summaries, corrupt };
}

/** JSONL rows for one run (empty when the rows file is absent). */
export function loadSummaryRows(runsDir: string, runId: string): BenchRow[] {
  const path = join(runsDir, `${assertBasenameId(runId, "bench run")}.jsonl`);
  if (!existsSync(path)) return [];
  // Oversize rows refused by name: returning []/partial would
  // fabricate failure evidence. Missing stays empty (above).
  const text = readNamedText(path, ITERATE_ROWS_MAX_BYTES, "bench rows file");
  const rows: BenchRow[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line) as BenchRow);
    } catch {
      // A torn final line never invalidates the rows before it.
    }
  }
  return rows;
}

interface ScoredSummary {
  summary: BenchSummary;
  score: ProfileScore;
}

function scoredFor(profileId: string, summaries: BenchSummary[]): ScoredSummary[] {
  const out: ScoredSummary[] = [];
  if (!Array.isArray(summaries)) return out;
  for (const summary of summaries) {
    if (!isRecord(summary) || !Array.isArray(summary.scores)) continue;
    const score = summary.scores.find((s) => isRecord(s) && s.profileId === profileId);
    if (score) out.push({ summary, score });
  }
  return out;
}

// ------------------------------------------------------------------ gate

export interface GateVerdict {
  profileId: string;
  status: "pass" | "fail" | "refused";
  /** Process exit code per docs/EXIT_CODES.md (0 pass, 1 fail, 3 refused). */
  exitCode: 0 | 1 | 3;
  reason: string;
  suite?: BenchSuite;
  scaffoldVersion?: string;
  tolerance: number;
  latestRunId?: string;
  previousRunId?: string;
  latestPassAt1?: number;
  previousPassAt1?: number;
  /** latest − previous pass@1 (negative = regression). */
  deltaPassAt1?: number;
  /** Tasks at 100% before, below 100% now. */
  flipped: string[];
  /** Tasks whose per-task pass rate decreased (superset of flipped). */
  degraded: string[];
  /** Median tokens up >20% at equal pass@1 — warning, not failure. */
  tokenWarning: boolean;
  medianTokensLatest?: number;
  medianTokensPrevious?: number;
}

export interface GateOptions {
  suite?: BenchSuite;
  /** Allowed pass@1 drop (default 0 — any drop fails). */
  tolerance?: number;
}

/**
 * Judge a profile's latest live summary against its previous live
 * summary of the same suite. Pure: persistence is the caller's job
 * (writeGateState), so dry checks never touch disk.
 */
export function evaluateGate(profileId: string, summaries: BenchSummary[], opts: GateOptions = {}): GateVerdict {
  const tolerance = (opts as GateOptions | null)?.tolerance ?? 0;
  if (typeof tolerance !== "number" || !Number.isFinite(tolerance) || tolerance < 0 || tolerance > 1) {
    // NaN/Infinity tolerance used to PASS any regression
    // (-delta > NaN is false); config gate_tolerance reaches here
    // unvalidated. Invalid tolerance refuses, never passes.
    return {
      profileId: typeof profileId === "string" ? profileId : "",
      status: "refused", exitCode: 3, tolerance: 0, flipped: [], degraded: [], tokenWarning: false,
      reason: "gate tolerance is not a finite number in 0..1 — refusing to judge (an invalid tolerance can never earn a pass)",
    };
  }
  const base: GateVerdict = {
    profileId,
    status: "refused",
    exitCode: 3,
    reason: "",
    tolerance,
    flipped: [],
    degraded: [],
    tokenWarning: false,
  };
  const scored = scoredFor(profileId, summaries);
  if (!scored.length) {
    return { ...base, reason: `no bench summaries contain profile '${profileId}' — run \`ra bench run --profile ${profileId} --live\` first` };
  }
  const live = scored.filter((s) => s.summary.live);
  if (!live.length) {
    return {
      ...base,
      reason: `only recorded-lane summaries exist for '${profileId}' (${scored.length}) — the gate only judges live data; recorded runs prove machinery, never quality`,
    };
  }
  const latest = opts.suite ? [...live].reverse().find((s) => s.summary.suite === opts.suite) : live[live.length - 1];
  if (!latest) {
    return { ...base, reason: `no live ${opts.suite} summary for '${profileId}'` };
  }
  const suite = latest.summary.suite;
  const previous = [...live].reverse().find((s) => s.summary.suite === suite && s.summary.runId !== latest.summary.runId);
  if (!previous) {
    return {
      ...base,
      suite,
      latestRunId: latest.summary.runId,
      reason: `only one live ${suite} summary for '${profileId}' (${latest.summary.runId}) — the gate needs a previous live summary to compare against`,
    };
  }
  if (latest.summary.scaffoldVersion !== previous.summary.scaffoldVersion) {
    return {
      ...base,
      suite,
      latestRunId: latest.summary.runId,
      previousRunId: previous.summary.runId,
      reason: `scaffold changed (${previous.summary.scaffoldVersion} → ${latest.summary.scaffoldVersion}): summaries are incomparable — re-baseline with two live runs under ${latest.summary.scaffoldVersion}`,
    };
  }
  if (latest.score.runsPerTask !== previous.score.runsPerTask) {
    return {
      ...base,
      suite,
      latestRunId: latest.summary.runId,
      previousRunId: previous.summary.runId,
      reason: `runs-per-task changed (${previous.score.runsPerTask} → ${latest.score.runsPerTask}): pass@1 across different run counts is not a regression signal — re-run with --runs ${previous.score.runsPerTask}`,
    };
  }

  // P10.2 gate fix: comparability includes the served model and the
  // exact task set — a profile silently riding a different model
  // (hidden routing) or a different fixture set is not a regression
  // signal in either direction.
  if (latest.summary.model !== previous.summary.model) {
    return {
      ...base,
      suite,
      latestRunId: latest.summary.runId,
      previousRunId: previous.summary.runId,
      reason: `model changed (${previous.summary.model} → ${latest.summary.model}): hidden routing — summaries are incomparable, re-baseline on one served model`,
    };
  }
  const latestPerTask = isRecord(latest.score.perTask) ? latest.score.perTask : {};
  const previousPerTask = isRecord(previous.score.perTask) ? previous.score.perTask : {};
  const latestTasks = Object.keys(latestPerTask).sort();
  const previousTasks = Object.keys(previousPerTask).sort();
  if (latestTasks.length !== previousTasks.length || latestTasks.some((t, i) => t !== previousTasks[i])) {
    const shown = (ts: string[]) => ts.slice(0, 20).join(", ") + (ts.length > 20 ? `, … ${ts.length - 20} more` : "");
    return {
      ...base,
      suite,
      latestRunId: latest.summary.runId,
      previousRunId: previous.summary.runId,
      reason: `task set changed (baseline [${shown(previousTasks)}] vs latest [${shown(latestTasks)}]): unmatched fixtures — summaries are incomparable`,
    };
  }
  // P10.2: both legs must be valid evidence before any verdict. The
  // historical bug: a zero-token provider-dead baseline at 0% made
  // every later score an improvement and the gate PASSed (qwen4
  // Dec-5 void PASSes). An invalid baseline can never earn a pass,
  // and an invalid latest leg can never earn one either — refused,
  // never fail (a dead provider is not a quality verdict).
  for (const [label, leg] of [["baseline", previous], ["latest", latest]] as const) {
    const verdict = judgeLeg(
      {
        live: leg.summary.live,
        passAt1: leg.score.passAt1,
        cleanPassAt1: leg.score.cleanPassAt1,
        medianTokens: leg.score.medianTokens,
        providerErrors: leg.score.providerErrors,
        checkUnavailable: leg.score.checkUnavailable,
        totalRows: leg.score.tasks * leg.score.runsPerTask,
        tasks: leg.score.tasks,
        runsPerTask: leg.score.runsPerTask,
        cleanTasks: leg.score.cleanTasks,
        perTask: leg.score.perTask,
      },
      `${label} leg (${leg.summary.runId})`,
    );
    if (!verdict.valid) {
      return {
        ...base,
        suite,
        latestRunId: latest.summary.runId,
        previousRunId: previous.summary.runId,
        reason: `invalid ${label} can never earn a gate pass: ${verdict.reasons.join("; ")} — re-fire both arms provider-clean`,
      };
    }
  }

  const delta = latest.score.passAt1 - previous.score.passAt1;
  const flippedAll: string[] = [];
  const degradedAll: string[] = [];
  for (const [taskId, prev] of Object.entries(previousPerTask)) {
    const prevRate = isRecord(prev) && prev.n ? prev.c / prev.n : 0;
    const cur = latestPerTask[taskId];
    const curRate = isRecord(cur) && cur.n ? cur.c / cur.n : 0;
    if (curRate < prevRate) degradedAll.push(taskId);
    if (prevRate === 1 && curRate < 1) flippedAll.push(taskId);
  }
  flippedAll.sort();
  degradedAll.sort();
  const flipped = flippedAll.slice(0, GATE_TASK_LIST_MAX);
  const degraded = degradedAll.slice(0, GATE_TASK_LIST_MAX);

  const tokenGrowth =
    previous.score.medianTokens > 0 ? latest.score.medianTokens / previous.score.medianTokens - 1 : 0;
  const tokenWarning = Math.abs(delta) <= tolerance && tokenGrowth > 0.2;

  const common = {
    suite,
    scaffoldVersion: latest.summary.scaffoldVersion,
    latestRunId: latest.summary.runId,
    previousRunId: previous.summary.runId,
    latestPassAt1: latest.score.passAt1,
    previousPassAt1: previous.score.passAt1,
    deltaPassAt1: delta,
    flipped,
    degraded,
    tokenWarning,
    medianTokensLatest: latest.score.medianTokens,
    medianTokensPrevious: previous.score.medianTokens,
  };
  if (-delta > tolerance) {
    return {
      ...base,
      ...common,
      status: "fail",
      exitCode: 1,
      reason: `pass@1 dropped ${(previous.score.passAt1 * 100).toFixed(1)}% → ${(latest.score.passAt1 * 100).toFixed(1)}% (tolerance ${(tolerance * 100).toFixed(1)}%)${flippedAll.length ? `; flipped pass→fail: ${flippedAll.slice(0, 20).join(", ")}${flippedAll.length > 20 ? `, … ${flippedAll.length - 20} more flipped task(s)` : ""}` : ""}`,
    };
  }
  return {
    ...base,
    ...common,
    status: "pass",
    exitCode: 0,
    reason:
      delta > 0
        ? `pass@1 improved ${(previous.score.passAt1 * 100).toFixed(1)}% → ${(latest.score.passAt1 * 100).toFixed(1)}%`
        : `pass@1 held at ${(latest.score.passAt1 * 100).toFixed(1)}% (drop within tolerance ${(tolerance * 100).toFixed(1)}%)`,
  };
}


/** W1-m harness render bounds (PROVISIONAL, 2026-12-22): gate/delta/proposal renders
 * echoed ids/prose/lists whole, rows uncapped — hostile inputs
 * rendered multi-MB (see docs/assets/w1m-harness-render-bounds.txt).
 * Identifier 512 / prose 2,048 / rows 1,000 / list 100 mirror prior
 * W1-m render slices; truncation/omission named, normal output
 * byte-identical, already-marked text un-re-truncated, hostile
 * shapes render instead of throwing. */
export const ITERATE_RENDER_ID_MAX_CHARS = 512;
export const ITERATE_RENDER_PROSE_MAX_CHARS = 2_048;
export const ITERATE_RENDER_ROWS_MAX = 1_000;
export const ITERATE_RENDER_LIST_MAX = 100;
const ITERATE_RENDER_TRUNCATED_RE = /… \[[^\]]* truncated in render: \d+ chars exceeds the \d+-char cap\]$/;
function boundIterateRender(text: unknown, label: string, cap: number): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  if (s.length <= cap || ITERATE_RENDER_TRUNCATED_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${label} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
function iterateRenderArr(v: unknown): any[] { return Array.isArray(v) ? v : []; }

function iterateRenderJson(v: unknown, label: string): string {
  let s: string;
  try { s = JSON.stringify(v) ?? String(v); } catch { s = "[unserializable value omitted in render]"; }
  return boundIterateRender(s, label, ITERATE_RENDER_PROSE_MAX_CHARS);
}
function iterateRenderNum(v: unknown): number { return typeof v === "number" && Number.isFinite(v) ? v : 0; }

export function formatGateVerdict(v: GateVerdict): string {
  const g: any = v ?? {};
  const id = (t: unknown, l: string) => boundIterateRender(t, l, ITERATE_RENDER_ID_MAX_CHARS);
  const degraded = iterateRenderArr(g.degraded);
  const flipped = iterateRenderArr(g.flipped);
  const lines = [
    `ra harness gate ${id(g.profileId, "profile id")}: ${id(String(g.status ?? "").toUpperCase(), "gate status")}${g.suite ? ` (${id(g.suite, "suite")}, scaffold ${id(g.scaffoldVersion ?? "?", "scaffold version")})` : ""}`,
    `  ${boundIterateRender(g.reason, "gate reason", ITERATE_RENDER_PROSE_MAX_CHARS)}`,
  ];
  if (g.latestRunId) lines.push(`  latest ${id(g.latestRunId, "latest run id")}${g.previousRunId ? ` vs previous ${id(g.previousRunId, "previous run id")}` : ""}`);
  if (degraded.length && !flipped.length) {
    const shown = degraded.slice(0, ITERATE_RENDER_LIST_MAX).map((t) => id(t, "degraded task")).join(", ");
    lines.push(`  degraded tasks: ${shown}${degraded.length > ITERATE_RENDER_LIST_MAX ? `, ${degraded.length - ITERATE_RENDER_LIST_MAX} more degraded task(s) omitted in render (${ITERATE_RENDER_LIST_MAX}-item cap)` : ""}`);
  }
  if (g.tokenWarning) {
    lines.push(
      `  warning: median tokens ${id(g.medianTokensPrevious, "median tokens")} → ${id(g.medianTokensLatest, "median tokens")} (>20% growth at equal pass@1) — efficiency regression, not a quality failure`,
    );
  }
  return lines.join("\n");
}

// ------------------------------------------------------------ gate state

export interface GateStateEntry {
  verdict: "pass" | "fail" | "refused";
  deltaPassAt1: number | null;
  date: string;
  suite: string | null;
  latestRunId: string | null;
  previousRunId: string | null;
  tolerance: number;
  tokenWarning: boolean;
  reason: string;
}

export interface GateStateStore {
  version: 1;
  profiles: Record<string, GateStateEntry>;
}

export function loadGateState(path = defaultGateStatePath()): GateStateStore {
  if (!existsSync(path)) return { version: 1, profiles: {} };
  const parsed = readNamedJson(path, GATE_STATE_MAX_BYTES, "gate state store") as GateStateStore;
  if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.profiles)) {
    throw new IterateError(`gate state store ${path}: unsupported shape (expected {version:1, profiles:{...}})`, 3);
  }
  return parsed;
}

export function recordGateVerdict(store: GateStateStore, v: GateVerdict, date: string): GateStateStore {
  if (!isRecord(store) || !isRecord(store.profiles) || !isRecord(v) || typeof v.profileId !== "string" || !v.profileId) {
    throw new IterateError("gate state record: store/verdict shape unsupported — refusing", 3);
  }
  // defineProperty: a "__proto__" profile id must become an own
  // entry, not silently set the prototype and vanish from JSON.
  Object.defineProperty(store.profiles, v.profileId, { enumerable: true, writable: true, configurable: true, value: {
    verdict: v.status,
    deltaPassAt1: v.deltaPassAt1 ?? null,
    date,
    suite: v.suite ?? null,
    latestRunId: v.latestRunId ?? null,
    previousRunId: v.previousRunId ?? null,
    tolerance: v.tolerance,
    tokenWarning: v.tokenWarning,
    reason: v.reason,
  } });
  return store;
}

export function saveGateState(store: GateStateStore, path = defaultGateStatePath()): void {
  let text: string;
  try { text = JSON.stringify(store, null, 2) + "\n"; }
  catch { throw new IterateError("gate state store is not serializable — refusing, file left untouched", 3); }
  // Loader bounds UTF-8 bytes; chars undercount multibyte reasons.
  if (Buffer.byteLength(text, "utf8") > GATE_STATE_MAX_BYTES) {
    text = JSON.stringify(store) + "\n";
  }
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > GATE_STATE_MAX_BYTES) {
    throw new IterateError(`gate state store would be ${bytes} bytes, over the ${GATE_STATE_MAX_BYTES}-byte cap — refusing, file left untouched`, 3);
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

// ------------------------------------------------------------ delta report

export interface DeltaRow {
  profileId: string;
  suite: BenchSuite;
  live: boolean;
  runId: string;
  profilePassAt1: number;
  genericPassAt1: number;
  /** profile − generic pass@1 (the harness's measured value). */
  deltaPassAt1: number;
  deltaMedianTokens: number;
  deltaMedianWallMs: number;
  /** True when delta ≤ 0 on BOTH suites (latest paired summaries). */
  reworkFlag: boolean;
  /** P10.2: both legs valid evidence (judgeLeg). Invalid deltas are
   * shown for provenance, never counted toward rework/promotion. */
  valid: boolean;
  invalidReason?: string;
}

/**
 * Profile-vs-generic deltas from the latest paired summary per
 * (profile, suite) — a summary containing both that profile and the
 * generic leg. (Per-suite-latest hid every profile except the most
 * recent run's: 2026-12-06 the opus summaries masked glm/bonsai.)
 * Profiles at ≤0 on both suites are flagged for rework — a harness
 * that cannot beat generic has not earned its settings.
 */
export function deltaReport(summaries: BenchSummary[]): DeltaRow[] {
  const rows: DeltaRow[] = [];
  const clean = (Array.isArray(summaries) ? summaries : []).filter(
    (s) => isRecord(s) && Array.isArray(s.scores),
  ) as BenchSummary[];
  const suites = [...new Set(clean.map((s) => s.suite))];
  for (const suite of suites) {
    const paired = clean.filter(
      (s) => s.suite === suite && s.scores.some((x) => isRecord(x) && x.profileId === "generic"),
    );
    const profileIds = [...new Set(paired.flatMap((s) => s.scores.filter(isRecord).map((x) => x.profileId)))].filter((id) => typeof id === "string" && id !== "generic");
    for (const profileId of profileIds) {
      const withProfile = paired.filter((s) => s.scores.some((x) => isRecord(x) && x.profileId === profileId));
      const latest = withProfile[withProfile.length - 1];
      if (!latest) continue;
      const generic = latest.scores.find((x) => isRecord(x) && x.profileId === "generic")!;
      const score = latest.scores.find((x) => isRecord(x) && x.profileId === profileId)!;
      rows.push({
        profileId,
        suite,
        live: latest.live,
        runId: latest.runId,
        profilePassAt1: score.passAt1,
        genericPassAt1: generic.passAt1,
        deltaPassAt1: score.passAt1 - generic.passAt1,
        deltaMedianTokens: score.medianTokens - generic.medianTokens,
        deltaMedianWallMs: score.medianWallMs - generic.medianWallMs,
        reworkFlag: false,
        ...(() => {
          const legFacts = (sc: ProfileScore) => ({
            live: latest.live,
            passAt1: sc.passAt1,
            cleanPassAt1: sc.cleanPassAt1,
            medianTokens: sc.medianTokens,
            providerErrors: sc.providerErrors,
            checkUnavailable: sc.checkUnavailable,
            totalRows: sc.tasks * sc.runsPerTask,
            tasks: sc.tasks,
            runsPerTask: sc.runsPerTask,
            cleanTasks: sc.cleanTasks,
            perTask: sc.perTask,
          });
          const pv = judgeLeg(legFacts(score), "profile leg");
          const gv = judgeLeg(legFacts(generic), "generic leg");
          const reasons = [...pv.reasons, ...gv.reasons];
          return reasons.length ? { valid: false, invalidReason: reasons.join("; ") } : { valid: true };
        })(),
      });
    }
  }
  const byProfile = new Map<string, DeltaRow[]>();
  for (const r of rows) {
    const list = byProfile.get(r.profileId) ?? [];
    list.push(r);
    byProfile.set(r.profileId, list);
  }
  for (const list of byProfile.values()) {
    if (list.length >= 2 && list.every((r) => r.valid && r.deltaPassAt1 <= 0)) {
      for (const r of list) r.reworkFlag = true;
    }
  }
  return rows.sort((a, b) => a.profileId.localeCompare(b.profileId) || a.suite.localeCompare(b.suite));
}


export function formatDeltaReport(rows: DeltaRow[]): string {
  const all = iterateRenderArr(rows);
  if (!all.length) return "ra harness deltas: no paired profile-vs-generic summaries yet (run `ra bench run --profile <id> --generic`)";
  const id = (t: unknown, l: string) => boundIterateRender(t, l, ITERATE_RENDER_ID_MAX_CHARS);
  const lines = ["profile · suite · pass@1 (profile vs generic) · Δpass@1 · Δmedian-tokens · Δmedian-ms"];
  for (const r of all.slice(0, ITERATE_RENDER_ROWS_MAX)) {
    const d = iterateRenderNum(r?.deltaPassAt1), dt = iterateRenderNum(r?.deltaMedianTokens), dm = iterateRenderNum(r?.deltaMedianWallMs);
    lines.push(
      `${id(r?.profileId, "profile id")} · ${id(r?.suite, "suite")}${r?.live ? "" : " (recorded)"} · ${(iterateRenderNum(r?.profilePassAt1) * 100).toFixed(1)}% vs ${(iterateRenderNum(r?.genericPassAt1) * 100).toFixed(1)}% · Δ${d >= 0 ? "+" : ""}${(d * 100).toFixed(1)}% · Δtok ${dt >= 0 ? "+" : ""}${dt} · Δms ${dm >= 0 ? "+" : ""}${dm}${r?.reworkFlag ? " · REWORK (≤0 on both suites)" : ""}${r?.valid ? "" : ` · INVALID (${boundIterateRender(r?.invalidReason, "invalid reason", ITERATE_RENDER_PROSE_MAX_CHARS)})`}`,
    );
  }
  if (all.length > ITERATE_RENDER_ROWS_MAX) lines.push(`  ${all.length - ITERATE_RENDER_ROWS_MAX} more delta row(s) omitted in render (${ITERATE_RENDER_ROWS_MAX}-row cap)`);
  return lines.join("\n");
}

// -------------------------------------------------------------- proposals

export interface Proposal {
  id: string;
  profileId: string;
  createdAt: string;
  status: "proposed" | "applied" | "reverted";
  /** Source summary the failure evidence came from. */
  sourceRunId: string;
  suite: BenchSuite;
  scaffoldVersion: string;
  /** True when the source summary is live; synthetic/recorded proposals cannot apply without --allow-synthetic. */
  live: boolean;
  model: string;
  failureCounts: Partial<Record<FailureClass, number>>;
  totalFailures: number;
  edits: ProfileEdit[];
  notes: string[];
  /** The candidate profile (base + edits). evalStatus always equals the base's. */
  candidate: HarnessProfile;
  /** Hash of the base profile at proposal time — apply refuses when stale. */
  baseProfileHash: string;
  /** Exact `profile(...)` call text at apply time; revert restores it byte-identical. */
  priorCallText?: string;
  newCallText?: string;
  appliedAt?: string;
  revertedAt?: string;
  /** Exact command sequence that validates the candidate live. */
  benchCommand: string;
  gateCommand: string;
}

export function profileHash(p: HarnessProfile): string {
  let text: string | undefined;
  try { text = JSON.stringify(p); } catch { text = undefined; }
  if (typeof text !== "string") throw new IterateError("profile is not serializable — refusing to hash", 3);
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

export function countFailures(rows: BenchRow[], profileId: string): { counts: Partial<Record<FailureClass, number>>; total: number } {
  const counts: Partial<Record<FailureClass, number>> = {};
  let total = 0;
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!isRecord(r) || r.profileId !== profileId || r.pass) continue;
    total++;
    const cls = classifyFailure({
      failureClass: r.failureClass,
      verifyError: r.verifyError,
      failedChecks: r.failedChecks,
      wallMs: r.wallMs,
    });
    counts[cls] = (counts[cls] ?? 0) + 1;
  }
  return { counts, total };
}

export interface BuildProposalOptions {
  proposalsDir?: string;
  now?: () => Date;
}

/**
 * Build an edit proposal from a summary's failure evidence. Never
 * writes the matrix; writes only the proposal file. Candidate edits
 * that would invalidate the profile are dropped with a note.
 */
export function buildProposal(
  profile: HarnessProfile,
  summary: BenchSummary,
  rows: BenchRow[],
  opts: BuildProposalOptions = {},
): Proposal {
  assertBasenameId((profile as HarnessProfile | null)?.id, "profile");
  if (!isRecord(summary) || !Array.isArray(summary.scores)) {
    throw new IterateError("bench summary shape unsupported — refusing to build a proposal", 3);
  }
  const now = (opts.now ?? (() => new Date()))();
  const { counts, total } = countFailures(rows, profile.id);
  const { edits, notes } = proposeEdits(profile, counts, total);
  let candidate = applyEdits(profile, edits);
  const errors = validateProfile(candidate);
  let keptEdits = edits;
  if (errors.length) {
    // Drop edits one at a time (last first) until the candidate validates.
    keptEdits = [...edits];
    while (keptEdits.length && validateProfile(applyEdits(profile, keptEdits)).length) {
      const dropped = keptEdits.pop()!;
      notes.push(`edit ${dropped.field} dropped: candidate would violate profile schema (${errors.join("; ")})`);
    }
    candidate = applyEdits(profile, keptEdits);
  }
  if (candidate.evalStatus !== profile.evalStatus) {
    throw new IterateError(`proposal for ${profile.id} would change evalStatus — proposals never tune`, 3);
  }
  const score = summary.scores.find((s) => s.profileId === profile.id);
  const runs = score?.runsPerTask ?? 3;
  const date = now.toISOString().slice(0, 10).replace(/-/g, "");
  const dir = opts.proposalsDir ?? defaultProposalsDir();
  let existing = 0;
  if (existsSync(dir)) {
    const scan = scanDirBounded(dir, ITERATE_PROPOSALS_SCAN_MAX, (f) => {
      if (f.startsWith(`prop-${profile.id}-${date}-`)) existing++;
    });
    if (scan.truncated) throw new IterateError(`proposals dir ${dir} has more than ${ITERATE_PROPOSALS_SCAN_MAX} entries — refusing to mint a proposal id from a partial count; prune/archive old proposals`, 3);
  }
  const proposal: Proposal = {
    id: `prop-${profile.id}-${date}-${existing + 1}`,
    profileId: profile.id,
    createdAt: now.toISOString(),
    status: "proposed",
    sourceRunId: summary.runId,
    suite: summary.suite,
    scaffoldVersion: summary.scaffoldVersion,
    live: summary.live,
    model: summary.model,
    failureCounts: counts,
    totalFailures: total,
    edits: keptEdits,
    notes,
    candidate,
    baseProfileHash: profileHash(profile),
    benchCommand: `ra bench run --suite ${summary.suite} --model ${summary.model} --profile ${profile.id} --generic --runs ${runs} --live`,
    gateCommand: `ra harness gate ${profile.id} --suite ${summary.suite}`,
  };
  saveProposal(proposal, dir);
  return proposal;
}

export function loadProposal(id: string, proposalsDir = defaultProposalsDir()): Proposal {
  const path = join(proposalsDir, `${assertBasenameId(id, "proposal")}.json`);
  if (!existsSync(path)) throw new IterateError(`proposal '${id}' not found in ${proposalsDir} (run \`ra harness iterate <profile>\` first)`, 2);
  const parsed = readNamedJson(path, PROPOSAL_MAX_BYTES, "proposal file") as Proposal;
  if (!parsed || typeof parsed.id !== "string" || typeof parsed.profileId !== "string" || !parsed.candidate) {
    throw new IterateError(`proposal file ${path}: unsupported shape`, 3);
  }
  return parsed;
}

export function saveProposal(p: Proposal, proposalsDir = defaultProposalsDir()): void {
  const path = join(proposalsDir, `${assertBasenameId((p as Proposal | null)?.id, "proposal")}.json`);
  let text: string;
  try { text = JSON.stringify(p, null, 2) + "\n"; }
  catch { throw new IterateError("proposal is not serializable — refusing, file left untouched", 3); }
  if (Buffer.byteLength(text, "utf8") > PROPOSAL_MAX_BYTES) {
    text = JSON.stringify(p) + "\n";
  }
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > PROPOSAL_MAX_BYTES) {
    throw new IterateError(`proposal would be ${bytes} bytes, over the ${PROPOSAL_MAX_BYTES}-byte cap — refusing, file left untouched`, 3);
  }
  mkdirSync(proposalsDir, { recursive: true });
  writeFileSync(path, text);
}


export function formatProposal(p: Proposal): string {
  const q: any = p ?? {};
  const id = (t: unknown, l: string) => boundIterateRender(t, l, ITERATE_RENDER_ID_MAX_CHARS);
  const prose = (t: unknown, l: string) => boundIterateRender(t, l, ITERATE_RENDER_PROSE_MAX_CHARS);
  const edits = iterateRenderArr(q.edits);
  const notes = iterateRenderArr(q.notes);
  const counts = q.failureCounts && typeof q.failureCounts === "object" ? Object.entries(q.failureCounts) : [];
  const lines = [
    `proposal ${id(q.id, "proposal id")} — ${id(q.profileId, "profile id")} (${id(q.status, "proposal status")})`,
    `  source ${id(q.sourceRunId, "source run id")} · ${id(q.suite, "suite")} · scaffold ${id(q.scaffoldVersion, "scaffold version")} · ${q.live ? "live" : "SYNTHETIC/recorded (apply needs --allow-synthetic)"}`,
    `  failures ${id(q.totalFailures, "total failures")}: ${counts.slice(0, ITERATE_RENDER_LIST_MAX).map(([k, val]) => `${id(k, "failure class")}×${id(val, "failure count")}`).join(", ") || "none"}${counts.length > ITERATE_RENDER_LIST_MAX ? `, ${counts.length - ITERATE_RENDER_LIST_MAX} more failure class(es) omitted in render (${ITERATE_RENDER_LIST_MAX}-item cap)` : ""}`,
  ];
  if (!edits.length) lines.push("  edits: none (no field-level change proposed — see notes)");
  for (const e of edits.slice(0, ITERATE_RENDER_LIST_MAX)) lines.push(`  edit ${id(e?.field, "edit field")}: ${iterateRenderJson(e?.from, "edit from")} → ${iterateRenderJson(e?.to, "edit to")} — ${prose(e?.rationale, "edit rationale")}`);
  if (edits.length > ITERATE_RENDER_LIST_MAX) lines.push(`  ${edits.length - ITERATE_RENDER_LIST_MAX} more edit(s) omitted in render (${ITERATE_RENDER_LIST_MAX}-item cap)`);
  for (const n of notes.slice(0, ITERATE_RENDER_LIST_MAX)) lines.push(`  note: ${prose(n, "proposal note")}`);
  if (notes.length > ITERATE_RENDER_LIST_MAX) lines.push(`  ${notes.length - ITERATE_RENDER_LIST_MAX} more note(s) omitted in render (${ITERATE_RENDER_LIST_MAX}-item cap)`);
  lines.push(`  validate: ${prose(q.benchCommand, "bench command")}`);
  lines.push(`  then:     ${prose(q.gateCommand, "gate command")}`);
  lines.push(`  apply:    ra harness apply-proposal ${id(q.id, "proposal id")}`);
  return lines.join("\n");
}

// ---------------------------------------------------------- apply / revert

export interface ApplyOptions {
  matrixPath?: string;
  changelogPath?: string;
  proposalsDir?: string;
  allowSynthetic?: boolean;
  now?: () => Date;
  /** Profile source for staleness + smoke substitution (tests inject). */
  profiles?: HarnessProfile[];
}

/** Refuse an oversize changelog BEFORE apply/revert writes anything. */
function assertChangelogAppendable(path: string): void {
  if (existsSync(path)) readNamedText(path, CHANGELOG_MAX_BYTES, "profile changelog");
}

function appendChangelog(path: string, entry: string): void {
  const header = "## Profile changelog";
  let text = existsSync(path) ? readNamedText(path, CHANGELOG_MAX_BYTES, "profile changelog") : "";
  if (!text.includes(header)) {
    text += `\n${header}\n\nProfile edits landed by \`ra harness apply-proposal\` (P5.2). Each entry\nnames the proposal, the source bench summary, and the field changes;\nreverts restore the prior profile call byte-identical.\n`;
  }
  writeFileSync(path, text.replace(/\n*$/, "\n") + entry + "\n");
}

/**
 * Apply a proposal: smoke-gate the candidate inside the full matrix,
 * rewrite its profile() call, record provenance. Refuses stale,
 * synthetic (without --allow-synthetic), already-applied, and
 * smoke-failing proposals. evalStatus and the eval-status store are
 * never touched — only live bench tunes.
 */
export function applyProposal(id: string, opts: ApplyOptions = {}): Proposal {
  const proposalsDir = opts.proposalsDir ?? defaultProposalsDir();
  const proposal = loadProposal(id, proposalsDir);
  if (proposal.status !== "proposed") {
    throw new IterateError(`proposal ${id} is ${proposal.status} — only a proposed proposal can apply`, 3);
  }
  if (!proposal.live && !opts.allowSynthetic) {
    throw new IterateError(
      `proposal ${id} derives from a recorded/synthetic summary (${proposal.sourceRunId}) — refusing to retune a shipped profile on synthetic data; re-run iterate from a live summary, or pass --allow-synthetic against a scratch matrix`,
      3,
    );
  }
  const profiles = Array.isArray(opts.profiles) ? opts.profiles : listHarnessProfiles();
  const base = profiles.find((p) => p.id === proposal.profileId);
  if (!base) throw new IterateError(`profile '${proposal.profileId}' not in the matrix`, 3);
  if (profileHash(base) !== proposal.baseProfileHash) {
    throw new IterateError(
      `proposal ${id} is stale: profile ${proposal.profileId} changed since the proposal was built (hash ${proposal.baseProfileHash} ≠ ${profileHash(base)}) — re-run \`ra harness iterate ${proposal.profileId}\``,
      3,
    );
  }
  if (proposal.candidate.evalStatus !== base.evalStatus) {
    throw new IterateError(`proposal ${id} would change evalStatus (${base.evalStatus} → ${proposal.candidate.evalStatus}) — proposals never tune`, 3);
  }
  const substituted = profiles.map((p) => (p.id === proposal.profileId ? proposal.candidate : p));
  const smoke = runHarnessSmoke(substituted);
  if (!smoke.ok) {
    const failed = smoke.profiles.filter((p) => p.failed > 0).map((p) => `${p.id}: ${p.failures.join("; ")}`).join(" | ");
    throw new IterateError(`candidate fails the matrix smoke gate (${smoke.totals.passed}/${smoke.totals.checks}): ${failed}`, 1);
  }

  const matrixPath = opts.matrixPath ?? defaultMatrixPath();
  // W1-m residual: refuse oversize matrix/changelog before any write.
  assertChangelogAppendable(opts.changelogPath ?? join(RA_ROOT, "docs", "HARNESS_MATRIX.md"));
  const source = readNamedText(matrixPath, MATRIX_SOURCE_MAX_BYTES, "harness matrix source");
  const span = locateProfileCall(source, proposal.profileId);
  if (!span) throw new IterateError(`profile call for '${proposal.profileId}' not found in ${matrixPath}`, 3);
  const newCallText = renderProfileCall(proposal.candidate);
  const next = source.slice(0, span.start) + newCallText + source.slice(span.end);
  writeFileSync(matrixPath, next);

  const now = (opts.now ?? (() => new Date()))();
  proposal.status = "applied";
  proposal.appliedAt = now.toISOString();
  proposal.priorCallText = span.text;
  proposal.newCallText = newCallText;
  saveProposal(proposal, proposalsDir);

  const changelogPath = opts.changelogPath ?? join(RA_ROOT, "docs", "HARNESS_MATRIX.md");
  appendChangelog(
    changelogPath,
    `- ${now.toISOString().slice(0, 10)} · ${proposal.id} · ${proposal.profileId}: ${proposal.edits.map((e) => `${e.field} ${JSON.stringify(e.from)}→${JSON.stringify(e.to)}`).join(", ") || "no field edits"} (source ${proposal.sourceRunId}, ${proposal.suite}, scaffold ${proposal.scaffoldVersion}; smoke ${smoke.totals.passed}/${smoke.totals.checks})`,
  );
  return proposal;
}

/** Revert an applied proposal: restore the prior profile call byte-identical. */
export function revertProposal(id: string, opts: ApplyOptions = {}): Proposal {
  const proposalsDir = opts.proposalsDir ?? defaultProposalsDir();
  const proposal = loadProposal(id, proposalsDir);
  if (proposal.status !== "applied" || !proposal.priorCallText || !proposal.newCallText) {
    throw new IterateError(`proposal ${id} is ${proposal.status} — only an applied proposal can revert`, 3);
  }
  const matrixPath = opts.matrixPath ?? defaultMatrixPath();
  // W1-m residual: refuse oversize matrix/changelog before any write.
  assertChangelogAppendable(opts.changelogPath ?? join(RA_ROOT, "docs", "HARNESS_MATRIX.md"));
  const source = readNamedText(matrixPath, MATRIX_SOURCE_MAX_BYTES, "harness matrix source");
  const span = locateProfileCall(source, proposal.profileId);
  if (!span) throw new IterateError(`profile call for '${proposal.profileId}' not found in ${matrixPath}`, 3);
  if (span.text !== proposal.newCallText) {
    throw new IterateError(
      `proposal ${id} cannot revert: the ${proposal.profileId} call in ${matrixPath} no longer matches the applied text (edited since apply) — revert by hand or re-propose`,
      3,
    );
  }
  writeFileSync(matrixPath, source.slice(0, span.start) + proposal.priorCallText + source.slice(span.end));
  const now = (opts.now ?? (() => new Date()))();
  proposal.status = "reverted";
  proposal.revertedAt = now.toISOString();
  saveProposal(proposal, proposalsDir);
  const changelogPath = opts.changelogPath ?? join(RA_ROOT, "docs", "HARNESS_MATRIX.md");
  appendChangelog(changelogPath, `- ${now.toISOString().slice(0, 10)} · ${proposal.id} · ${proposal.profileId}: REVERTED (prior profile restored byte-identical)`);
  return proposal;
}
