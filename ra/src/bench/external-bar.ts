// Qwen4 external bar (P11.5, director order 2026-12-16; source: HF
// harness-hub Harness Leaderboard brief in the goal workspace,
// data generated 2026-12-16).
//
// LABELLING LAW (the core of this module): every number recorded
// here is THEIRS — other harnesses running Qwen4-35B-A3B on their
// board — never an RA result. Every record carries `external: true`
// plus provenance, and every formatter output carries the external
// label in the same output as any number, so a bar number can never
// be quoted bare as if RA measured it.
//
// The evaluator is comparability-guarded: a candidate RA summary
// earns beat/match/below ONLY when genuinely comparable (live lane,
// same model family, high effort, declared TB2.1+DeepSWE-equivalent
// task set, 3 attempts/task, sane numbers). Mock/recorded/dry-run
// numbers can NEVER earn beat/match (provenance law, P10.2/P11.1).
// Unknown cost stays null — never zero, never an efficiency win.
// No live runs happen here; attempting the bar needs director
// budget. Board numbers are a 2026-12-16 snapshot and may drift.

import { scrubConfigString } from "../harness/resolved-config.ts";

export const EXTERNAL_BAR_SCHEMA = 1;

/** Printed with every external number, in the same output. */
export const EXTERNAL_LABEL = "EXTERNAL (theirs, not RA results)";

export interface ExternalBarRow {
  harness: string;
  role: "score-bar" | "efficiency-bar" | "context";
  /** Macro resolve rate as reported by the board. */
  macroResolve: number;
  /** Cost in USD as reported by the board; null = not reported in
   * the brief (never zero, never invented). */
  costUsdReported: number | null;
  /** Tokens as reported (board rounds to 0.1M); null = not reported. */
  tokensReported: number | null;
  /** Pass-all-3 reliability; null = not reported in the brief. */
  passAll3: number | null;
  external: true;
  provenance: string;
}

export interface ExternalBar {
  schema: typeof EXTERNAL_BAR_SCHEMA;
  external: true;
  label: typeof EXTERNAL_LABEL;
  provenance: string;
  source: {
    board: string;
    url: string;
    /** Board data generation date (snapshot; may drift). */
    dataGenerated: string;
  };
  model: {
    /** Model family the bar applies to. */
    id: string;
    /** Weights variant the board ran. */
    boardVariant: string;
    effort: "high";
  };
  method: {
    benchmarks: string[];
    runner: string;
    attemptsPerTask: 3;
    metric: string;
    costAccounting: string;
  };
  rows: ExternalBarRow[];
  /** Harness names of the two bars (rows carry the numbers). */
  scoreBarHarness: string;
  efficiencyBarHarness: string;
}

const PROVENANCE =
  "harness-hub Harness Leaderboard (HF space), data generated 2026-12-16; " +
  "recorded from the director brief HARNESS_LEADERBOARD_BRIEF_2026-12-16.md; " +
  "snapshot — board numbers may drift";

function row(
  harness: string,
  role: ExternalBarRow["role"],
  macroResolve: number,
  costUsdReported: number | null,
  tokensReported: number | null,
  passAll3: number | null,
): ExternalBarRow {
  return {
    harness, role, macroResolve, costUsdReported, tokensReported, passAll3,
    external: true, provenance: PROVENANCE,
  };
}

const QWEN4_BAR: ExternalBar = {
  schema: EXTERNAL_BAR_SCHEMA,
  external: true,
  label: EXTERNAL_LABEL,
  provenance: PROVENANCE,
  source: {
    board: "harness-hub Harness Leaderboard",
    url: "https://huggingface.co/spaces/harness-hub/harness-leaderboard",
    dataGenerated: "2026-12-16",
  },
  model: { id: "Qwen4-35B-A3B", boardVariant: "Qwen4-35B-A3B-FP8", effort: "high" },
  method: {
    benchmarks: ["Terminal-Bench 2.1", "DeepSWE v1.1"],
    runner: "Harbor",
    attemptsPerTask: 3,
    metric: "macro resolve rate",
    costAccounting: "measured outside the harness (proxy tokens, Harbor time)",
  },
  rows: [
    row("claude-code", "score-bar", 0.619, 0.053, 11_900_000, 0.447),
    row("openhands", "context", 0.615, 0.035, 7_600_000, null),
    row("deepseek-harness", "context", 0.601, null, null, null),
    row("pi", "efficiency-bar", 0.536, 0.019, 4_300_000, null),
    row("mistral-vibe", "context", 0.481, null, null, null),
  ],
  scoreBarHarness: "claude-code",
  efficiencyBarHarness: "pi",
};

/** Fresh copy each call — callers can never mutate the canonical bar. */
export function qwen4ExternalBar(): ExternalBar {
  return structuredClone(QWEN4_BAR);
}

export function scoreBarRow(bar: ExternalBar = QWEN4_BAR): ExternalBarRow {
  return bar.rows.find((r) => r.role === "score-bar")!;
}

export function efficiencyBarRow(bar: ExternalBar = QWEN4_BAR): ExternalBarRow {
  return bar.rows.find((r) => r.role === "efficiency-bar")!;
}

/* W1-m render bounds: hostile report objects (huge ids/prose,
 * uncapped rows/lists) rendered multi-MB-to-GB (see
 * docs/assets/w1m-bench-render-bounds.txt). Identifier 512 / prose
 * 2,048 / rows 1,000 / list 100 mirror prior W1-m render slices;
 * truncation/omission named, normal output byte-identical,
 * already-marked text un-re-truncated, hostile shapes render
 * instead of throwing. */
export const EXTERNAL_BAR_RENDER_ID_MAX_CHARS = 512;
export const EXTERNAL_BAR_RENDER_PROSE_MAX_CHARS = 2_048;
export const EXTERNAL_BAR_RENDER_ROWS_MAX = 1_000;
export const EXTERNAL_BAR_RENDER_LIST_MAX = 100;
const EXTERNAL_BAR_RENDER_TRUNCATED_RE = /… \[[^\]]* truncated in render: \d+ chars exceeds the \d+-char cap\]$/;
function boundExternalBarRender(text: unknown, label: string, cap: number): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  if (s.length <= cap || EXTERNAL_BAR_RENDER_TRUNCATED_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${label} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
function externalBarRenderArr(v: unknown): any[] { return Array.isArray(v) ? v : []; }
function externalBarRenderNum(v: unknown): number { return typeof v === "number" ? v : Number.NaN; }
function boundExternalBarList(items: unknown, label: string, sep = ", "): string {
  const arr = externalBarRenderArr(items);
  const shown = arr.slice(0, EXTERNAL_BAR_RENDER_LIST_MAX).map((x) => boundExternalBarRender(x, label, EXTERNAL_BAR_RENDER_ID_MAX_CHARS)).join(sep);
  return arr.length > EXTERNAL_BAR_RENDER_LIST_MAX
    ? `${shown}${sep}+${arr.length - EXTERNAL_BAR_RENDER_LIST_MAX} more ${label}(s) omitted in render (${EXTERNAL_BAR_RENDER_LIST_MAX}-item cap)`
    : shown;
}

function fmtRate(v: number | null): string {
  return v === null || v === undefined ? "not reported (null, never zero)" : externalBarRenderNum(v).toFixed(3);
}

function fmtCost(v: number | null): string {
  return v === null || v === undefined ? "cost not reported (null, never zero)" : `$${externalBarRenderNum(v).toFixed(3)}`;
}

function fmtTokens(v: number | null): string {
  return v === null || v === undefined ? "tokens not reported" : `${(externalBarRenderNum(v) / 1_000_000).toFixed(1)}M tok`;
}

/**
 * Human-readable bar. The external label rides the header, every
 * row line, and the footer — no number is ever printed bare.
 */
export function formatExternalBar(bar: ExternalBar = qwen4ExternalBar()): string {
  const b: any = bar ?? {};
  const id = (t: unknown, l: string) => boundExternalBarRender(t, l, EXTERNAL_BAR_RENDER_ID_MAX_CHARS);
  const prose = (t: unknown, l: string) => boundExternalBarRender(t, l, EXTERNAL_BAR_RENDER_PROSE_MAX_CHARS);
  const rows = externalBarRenderArr(b.rows);
  const lines: string[] = [
    `Qwen4 external bar — ${EXTERNAL_LABEL}`,
    `source: ${prose(b.source?.board, "source board")} (${prose(b.source?.url, "source url")}), data generated ${id(b.source?.dataGenerated, "data generated")} — ${EXTERNAL_LABEL}`,
    `model: ${id(b.model?.boardVariant, "board variant")}, effort ${id(b.model?.effort, "effort")}; ${boundExternalBarList(b.method?.benchmarks, "benchmark", " + ")} via ${prose(b.method?.runner, "runner")}, ${id(b.method?.attemptsPerTask, "attempts per task")} attempts/task, ${prose(b.method?.metric, "metric")}; cost ${prose(b.method?.costAccounting, "cost accounting")}`,
  ];
  for (const r of rows.slice(0, EXTERNAL_BAR_RENDER_ROWS_MAX)) {
    const tag = r?.role === "context" ? "context" : id(r?.role, "row role");
    lines.push(
      `  ${id(r?.harness, "harness")} [${tag}]: macro ${fmtRate(r?.macroResolve)} · ${fmtCost(r?.costUsdReported)} · ${fmtTokens(r?.tokensReported)} · pass-all-3 ${fmtRate(r?.passAll3)} — ${EXTERNAL_LABEL}`,
    );
  }
  if (rows.length > EXTERNAL_BAR_RENDER_ROWS_MAX) lines.push(`  ${rows.length - EXTERNAL_BAR_RENDER_ROWS_MAX} more row(s) omitted in render (${EXTERNAL_BAR_RENDER_ROWS_MAX}-row cap)`);
  const scoreRow = rows.find((r: any) => r?.role === "score-bar");
  const effRow = rows.find((r: any) => r?.role === "efficiency-bar");
  lines.push(
    `target: match/beat ${id(b.scoreBarHarness, "score-bar harness")} macro ${fmtRate(scoreRow?.macroResolve ?? null)} (${EXTERNAL_LABEL}); ` +
    `efficiency bar ${id(b.efficiencyBarHarness, "efficiency-bar harness")} ${fmtCost(effRow?.costUsdReported ?? null)} (${EXTERNAL_LABEL}). ` +
    `Live attempt gated on director budget; suite-equivalence is declared, not verified.`,
  );
  return lines.join("\n");
}

// ------------------------------------------------------------ evaluator

export type CandidateLane = "live" | "recorded" | "mock" | "dry-run";

/** Candidate RA summary shape. All fields untrusted at runtime —
 * evaluateExternalBar accepts unknown and refuses/nulls by name. */
export interface CandidateSummary {
  model?: string;
  effort?: string;
  /** Suite identity, e.g. "terminal-bench-2.1+deepswe-1.1". */
  suite?: string;
  /** Caller declares the task set equivalent to TB2.1+DeepSWE.
   * Declared, never verified by this module. */
  taskSetEquivalent?: boolean;
  lane?: CandidateLane | string;
  macroResolve?: number;
  /** USD on the same reported basis as the board; null/omitted =
   * unknown (stays null, never zero, never an efficiency win). */
  costUsd?: number | null;
  passAll3?: number | null;
  taskCount?: number;
  attemptsPerTask?: number;
}

export type BarVerdict = "beat" | "match" | "below" | "not-comparable";
export type EfficiencyVerdict = "beat" | "match" | "above" | "unknown" | "not-comparable";

export interface ExternalBarEvaluation {
  verdict: BarVerdict;
  comparable: boolean;
  /** Named reasons the candidate is not comparable (empty when it is). */
  reasons: string[];
  /** Non-blocking notes (declared-not-verified, nulled fields). */
  notes: string[];
  label: typeof EXTERNAL_LABEL;
  provenance: string;
  /** The bar being judged against — always external-labelled. */
  scoreBar: { harness: string; macroResolve: number; passAll3: number | null; external: true; label: typeof EXTERNAL_LABEL };
  /** Candidate macro minus bar macro; null when not comparable. */
  deltaMacro: number | null;
  efficiency: {
    verdict: EfficiencyVerdict;
    candidateCostUsd: number | null;
    barHarness: string;
    barCostUsd: number;
    external: true;
    label: typeof EXTERNAL_LABEL;
    reasons: string[];
  };
  /** Scrubbed/nulled echo of what was judged (secrets never echoed). */
  candidate: {
    model: string | null;
    effort: string | null;
    suite: string | null;
    lane: string | null;
    macroResolve: number | null;
    costUsd: number | null;
    passAll3: number | null;
    taskCount: number | null;
    attemptsPerTask: number | null;
  };
}

/** PROVISIONAL sanity caps: beyond these a number is hostile/broken,
 * nulled by name rather than judged. */
export const MAX_CANDIDATE_TASKS = 100_000;
export const MAX_CANDIDATE_COST_USD = 10_000;

function rateOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null;
}

function echoString(v: unknown): string | null {
  if (typeof v !== "string") return null;
  // Cap BEFORE scrubbing: scrub regexes over a hostile megabyte
  // string are seconds of CPU for an echo nobody needs whole.
  const s = scrubConfigString(v.trim().slice(0, 1024));
  return s ? s : null;
}

/** Same model family: Qwen4-35B-A3B, optional provider prefix and
 * optional -FP8 weights suffix (the board variant). Anything else —
 * other sizes, other families — is a different bar. */
export function isQwen4BarModel(model: unknown): boolean {
  if (typeof model !== "string") return false;
  const norm = model.trim().toLowerCase().replace(/[\s_]+/g, "-");
  return /(^|[/:])qwen4-35b-a3b(-fp8)?$/.test(norm);
}

function suiteNamesBoth(suite: string): boolean {
  const s = suite.toLowerCase();
  const tb = /terminal[- ]?bench[- ]?2\.1|tb[- ]?2\.1/.test(s);
  const ds = /deep[- ]?swe[- ]?v?1\.1/.test(s);
  return tb && ds;
}

/** Board reports 3 decimals; match = equal at board precision. */
function atBoardPrecision(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/**
 * Judge a candidate RA summary against the Qwen4 external bar.
 * Pure and total: hostile shapes yield named reasons / nulled
 * fields, never a throw and never a silent pass. Beat/match/below
 * require ALL of: live lane, Qwen4-35B-A3B family, high effort,
 * declared TB2.1+DeepSWE-equivalent task set, 3 attempts/task,
 * sane macro/task-count. Anything else is not-comparable with
 * every failing reason named.
 */
export function evaluateExternalBar(input: unknown, bar: ExternalBar = QWEN4_BAR): ExternalBarEvaluation {
  const c: Record<string, unknown> =
    input !== null && typeof input === "object" && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const reasons: string[] = [];
  const notes: string[] = [];
  if (c !== input) reasons.push("candidate-not-an-object: summary must be an object");

  // Lane: only live can ever earn beat/match (provenance law).
  const lane = echoString(c.lane);
  if (lane !== "live") {
    reasons.push(
      `lane-not-live: lane '${lane ?? "(missing)"}' can never earn beat/match against the external bar — live evidence only`,
    );
  }

  const model = echoString(c.model);
  if (!isQwen4BarModel(c.model)) {
    reasons.push(
      `model-mismatch: '${model ?? "(missing)"}' is not the Qwen4-35B-A3B family the bar was measured on`,
    );
  }

  const effort = echoString(c.effort);
  if (effort?.toLowerCase() !== "high") {
    reasons.push(
      `effort-not-high: effort '${effort ?? "(missing)"}' — the bar is high-effort, effort is enforced per call on their board`,
    );
  }

  const suite = echoString(c.suite);
  if (c.taskSetEquivalent !== true) {
    reasons.push(
      "suite-not-declared-equivalent: taskSetEquivalent must be declared true (Terminal-Bench 2.1 + DeepSWE v1.1 equivalent task set)",
    );
  } else if (suite !== null && !suiteNamesBoth(suite)) {
    reasons.push(
      `suite-identity-mismatch: suite '${suite}' does not name both Terminal-Bench 2.1 and DeepSWE v1.1`,
    );
  } else {
    notes.push("suite-equivalence declared by caller, not verified by RA");
  }

  const attempts =
    typeof c.attemptsPerTask === "number" && Number.isInteger(c.attemptsPerTask)
      ? c.attemptsPerTask
      : null;
  if (attempts !== bar.method.attemptsPerTask) {
    reasons.push(
      `attempts-mismatch: attemptsPerTask ${attempts ?? "(missing/invalid)"} — the bar is ${bar.method.attemptsPerTask} attempts/task`,
    );
  }

  const macro = rateOrNull(c.macroResolve);
  if (macro === null) {
    reasons.push("macro-invalid: macroResolve must be a finite rate in [0,1]");
  }

  const taskCount =
    typeof c.taskCount === "number" &&
    Number.isInteger(c.taskCount) &&
    c.taskCount >= 1 &&
    c.taskCount <= MAX_CANDIDATE_TASKS
      ? c.taskCount
      : null;
  if (taskCount === null) {
    reasons.push(`task-count-invalid: taskCount must be an integer in [1,${MAX_CANDIDATE_TASKS}]`);
  }

  // pass-all-3: optional, but a provided insane value is hostile.
  let passAll3: number | null = null;
  if (c.passAll3 !== undefined && c.passAll3 !== null) {
    passAll3 = rateOrNull(c.passAll3);
    if (passAll3 === null) {
      reasons.push("pass-all-3-invalid: passAll3 must be a finite rate in [0,1] when provided");
    }
  }

  // Cost: unknown stays null; insane cost is nulled by name and can
  // never become an efficiency win. It does not block the score
  // verdict — cost honesty is judged on the efficiency line.
  let costUsd: number | null = null;
  const costReasons: string[] = [];
  if (c.costUsd === undefined || c.costUsd === null) {
    costReasons.push("cost-unknown: candidate cost not reported — stays null, never zero, never an efficiency win");
  } else if (
    typeof c.costUsd === "number" &&
    Number.isFinite(c.costUsd) &&
    c.costUsd >= 0 &&
    c.costUsd <= MAX_CANDIDATE_COST_USD
  ) {
    costUsd = c.costUsd;
  } else {
    costReasons.push("cost-invalid: candidate cost nulled (negative/NaN/huge/non-number) — never an efficiency win");
    notes.push("cost-invalid: candidate cost nulled by name");
  }

  const comparable = reasons.length === 0;
  const sBar = scoreBarRow(bar);
  const eBar = efficiencyBarRow(bar);

  let verdict: BarVerdict = "not-comparable";
  let deltaMacro: number | null = null;
  if (comparable && macro !== null) {
    deltaMacro = atBoardPrecision(macro) - sBar.macroResolve;
    verdict = deltaMacro > 0 ? "beat" : deltaMacro < 0 ? "below" : "match";
  }

  let effVerdict: EfficiencyVerdict;
  if (!comparable) {
    effVerdict = "not-comparable";
    costReasons.push("efficiency-not-comparable: no efficiency claim without a comparable run");
  } else if (costUsd === null) {
    effVerdict = "unknown";
  } else {
    const d = atBoardPrecision(costUsd) - (eBar.costUsdReported ?? 0);
    effVerdict = d < 0 ? "beat" : d > 0 ? "above" : "match";
  }

  return {
    verdict,
    comparable,
    reasons,
    notes,
    label: EXTERNAL_LABEL,
    provenance: bar.provenance,
    scoreBar: {
      harness: sBar.harness,
      macroResolve: sBar.macroResolve,
      passAll3: sBar.passAll3,
      external: true,
      label: EXTERNAL_LABEL,
    },
    deltaMacro,
    efficiency: {
      verdict: effVerdict,
      candidateCostUsd: costUsd,
      barHarness: eBar.harness,
      barCostUsd: eBar.costUsdReported ?? 0,
      external: true,
      label: EXTERNAL_LABEL,
      reasons: costReasons,
    },
    candidate: {
      model, effort, suite, lane, macroResolve: macro, costUsd, passAll3, taskCount,
      attemptsPerTask: attempts,
    },
  };
}

/** Human-readable evaluation; external label rides every bar number. */
export function formatExternalBarEvaluation(ev: ExternalBarEvaluation): string {
  const e: any = ev ?? {};
  const id = (t: unknown, l: string) => boundExternalBarRender(t, l, EXTERNAL_BAR_RENDER_ID_MAX_CHARS);
  const prose = (t: unknown, l: string) => boundExternalBarRender(t, l, EXTERNAL_BAR_RENDER_PROSE_MAX_CHARS);
  const lines: string[] = [
    `external-bar verdict: ${id(e.verdict, "verdict")} (vs ${id(e.scoreBar?.harness, "score-bar harness")} macro ${fmtRate(e.scoreBar?.macroResolve)} — ${EXTERNAL_LABEL})`,
  ];
  if (e.comparable) {
    lines.push(
      `candidate macro ${fmtRate(e.candidate?.macroResolve)} (live, ${id(e.candidate?.model, "candidate model")}, effort ${id(e.candidate?.effort, "candidate effort")}, ${id(e.candidate?.taskCount, "task count")} tasks × ${id(e.candidate?.attemptsPerTask, "attempts per task")}) delta ${e.deltaMacro !== null && e.deltaMacro !== undefined && externalBarRenderNum(e.deltaMacro) >= 0 ? "+" : ""}${e.deltaMacro == null ? "n/a" : externalBarRenderNum(e.deltaMacro).toFixed(3)} vs bar (${EXTERNAL_LABEL})`,
    );
  }
  const reasons = externalBarRenderArr(e.reasons);
  for (const r of reasons.slice(0, EXTERNAL_BAR_RENDER_ROWS_MAX)) lines.push(`  not-comparable: ${prose(r, "not-comparable reason")}`);
  if (reasons.length > EXTERNAL_BAR_RENDER_ROWS_MAX) lines.push(`  ${reasons.length - EXTERNAL_BAR_RENDER_ROWS_MAX} more not-comparable reason(s) omitted in render (${EXTERNAL_BAR_RENDER_ROWS_MAX}-row cap)`);
  lines.push(
    `efficiency: ${id(e.efficiency?.verdict, "efficiency verdict")} (candidate ${fmtCost(e.efficiency?.candidateCostUsd)} vs ${id(e.efficiency?.barHarness, "efficiency-bar harness")} ${fmtCost(e.efficiency?.barCostUsd)} — ${EXTERNAL_LABEL})`,
  );
  const effReasons = externalBarRenderArr(e.efficiency?.reasons);
  for (const r of effReasons.slice(0, EXTERNAL_BAR_RENDER_ROWS_MAX)) lines.push(`  efficiency: ${prose(r, "efficiency reason")}`);
  if (effReasons.length > EXTERNAL_BAR_RENDER_ROWS_MAX) lines.push(`  ${effReasons.length - EXTERNAL_BAR_RENDER_ROWS_MAX} more efficiency reason(s) omitted in render (${EXTERNAL_BAR_RENDER_ROWS_MAX}-row cap)`);
  const notes = externalBarRenderArr(e.notes);
  for (const n of notes.slice(0, EXTERNAL_BAR_RENDER_ROWS_MAX)) lines.push(`  note: ${prose(n, "note")}`);
  if (notes.length > EXTERNAL_BAR_RENDER_ROWS_MAX) lines.push(`  ${notes.length - EXTERNAL_BAR_RENDER_ROWS_MAX} more note(s) omitted in render (${EXTERNAL_BAR_RENDER_ROWS_MAX}-row cap)`);
  lines.push(`provenance: ${prose(e.provenance, "provenance")} — ${EXTERNAL_LABEL}`);
  return lines.join("\n");
}
