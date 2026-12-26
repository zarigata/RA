// Bench statistics (P11.1, director order 2026-12-16; method source:
// HF harness-hub Harness Leaderboard — their statistics, adopted;
// their numbers are THEIR results, never RA results).
//
// What the board does that RA's protocol (P10.6a) lacked:
// - paired bootstrap tie brackets: a 95% CI on the paired per-task
//   difference that covers 0 is a TIE (shared rank), never a fake
//   winner from a point estimate;
// - reliability: pass-all-3 vs pass-any-3 over the attempts of a
//   task, plus the rerun-flip rate (same task, different verdicts);
// - infra failures excluded from every denominator AND reported
//   separately — never silently dropped, never model failures;
// - cheating (answer access) = fail, found by scanning recorded
//   trajectories; the scanner is a hook so real scanners plug in;
// - cost/time measured OUTSIDE the harness (proxy tokens, external
//   wall clock); harness self-reports are labelled, never merged
//   silently with external accounting;
// - per-call effort enforcement seam: effort is pinned per arm and
//   every call's effort is checked against the pin; drift is
//   recorded/refused, never averaged away;
// - Wilson score intervals for a single arm's pass rate (P10.6a
//   residual): the paired bootstrap compares arms; Wilson bounds
//   one arm's rate honestly at small n (never a point estimate
//   dressed as certainty, never outside [0,1]).
//
// Pure and total: hostile inputs (empty, single task, all-infra,
// NaN) yield named insufficiency, never a throw and never a silent
// number. Mock/recorded lanes only — nothing here calls a provider.

import { scrubConfigString } from "../harness/resolved-config.ts";

/** mulberry32: tiny deterministic PRNG (moved here from protocol.ts
 * so bootstrap and paired order share one seeded stream definition;
 * protocol.ts re-exports it). Seed is always recorded by callers. */
export function seededRng(seed: number): () => number {
  // W1-m: junk seed (Symbol/string/NaN) reads as seed 0, never throws.
  let a = (typeof seed === "number" && Number.isFinite(seed) ? seed : 0) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------ attempts

/**
 * One attempt's judged outcome. `infra` = never judged on capability
 * (provider/setup/auth/budget/cancel/not-run — protocol.ts maps its
 * failure classes onto this). `cheating` = answer access found; it
 * scores as a fail everywhere but stays distinguishable in reports.
 */
export type AttemptOutcome = "pass" | "fail" | "infra" | "cheating";

export interface TaskAttempts {
  taskId: string;
  attempts: AttemptOutcome[];
}

export interface ArmAttempts {
  arm: string;
  tasks: TaskAttempts[];
}

const judgeable = (o: AttemptOutcome): boolean => o !== "infra";
const scored = (o: AttemptOutcome): number => (o === "pass" ? 1 : 0); // cheating = fail

// W1-m entry bounds: every export is total over hostile shapes.
// Unknown outcomes are NOT attempts (a typo'd "Pass" is neither a
// pass nor a fail -- dropping it beats inventing a verdict); junk
// tasks read as empty tasks; scans are capped so a hostile row set
// cannot hang a report. Sane inputs are byte-identical.
const OUTCOMES: ReadonlySet<string> = new Set(["pass", "fail", "infra", "cheating"]);
export const STATS_TASKS_MAX = 100_000;
export const STATS_ATTEMPTS_MAX = 100_000;
function normAttempts(v: unknown): AttemptOutcome[] {
  if (!Array.isArray(v)) return [];
  const out: AttemptOutcome[] = [];
  for (const o of v.slice(0, STATS_ATTEMPTS_MAX)) {
    if (typeof o === "string" && OUTCOMES.has(o)) out.push(o as AttemptOutcome);
  }
  return out;
}
function normTask(t: unknown): TaskAttempts {
  if (!t || typeof t !== "object") return { taskId: "", attempts: [] };
  let taskId = "";
  let attempts: AttemptOutcome[] = [];
  try { taskId = typeof (t as TaskAttempts).taskId === "string" ? (t as TaskAttempts).taskId : ""; } catch { /* getter */ }
  try { attempts = normAttempts((t as TaskAttempts).attempts); } catch { /* getter */ }
  return { taskId, attempts };
}
function normTasks(tasks: unknown): TaskAttempts[] {
  if (!Array.isArray(tasks)) return [];
  return tasks.slice(0, STATS_TASKS_MAX).map(normTask);
}
/** Bounded display label: scrubbed, capped, never coerced. */
function label(v: unknown, cap = 120): string {
  if (typeof v !== "string") return "";
  const clean = scrubConfigString(v);
  return clean.length > cap ? `${clean.slice(0, cap)}\u2026` : clean;
}

/** Per-task mean over judgeable attempts; null when none judgeable. */
export function taskScore(t: TaskAttempts): number | null {
  const js = normTask(t).attempts.filter(judgeable);
  if (!js.length) return null;
  return js.reduce((s, o) => s + scored(o), 0) / js.length;
}

export interface InfraReport {
  /** Attempts excluded as infra (reported, never silently dropped). */
  infraAttempts: number;
  /** Tasks with zero judgeable attempts (all-infra). */
  infraTasks: number;
  totalAttempts: number;
  totalTasks: number;
  /** infraAttempts / totalAttempts; null when no attempts. */
  infraShare: number | null;
}

export function infraReport(tasks: TaskAttempts[]): InfraReport {
  const list = normTasks(tasks);
  let infraAttempts = 0;
  let totalAttempts = 0;
  let infraTasks = 0;
  for (const t of list) {
    totalAttempts += t.attempts.length;
    infraAttempts += t.attempts.filter((o) => o === "infra").length;
    if (!t.attempts.some(judgeable)) infraTasks += 1;
  }
  return {
    infraAttempts,
    infraTasks,
    totalAttempts,
    totalTasks: list.length,
    infraShare: totalAttempts ? infraAttempts / totalAttempts : null,
  };
}

// ------------------------------------------------------------ reliability

export interface Reliability {
  /** Attempts per task the reliability claim is about (board: 3). */
  k: number;
  /** Tasks with ≥1 judgeable attempt — the denominator. */
  judgeableTasks: number;
  /** Tasks whose judgeable attempts are fewer than k (infra ate
   * attempts): pass-any is still meaningful, pass-all-k is NOT
   * proven for them and they never count toward it. */
  partialTasks: number;
  /** Share of judgeable tasks passing ALL k attempts (full-k tasks
   * only in the numerator; denominator is judgeableTasks, so infra
   * can only lower it — reported, never hidden). Null: no tasks. */
  passAllK: number | null;
  /** Share of judgeable tasks passing at least one attempt. */
  passAnyK: number | null;
  /** Mean per-task score over judgeable tasks (macro resolve). */
  macroScore: number | null;
  infra: InfraReport;
}

export function reliability(tasks: TaskAttempts[], k = 3): Reliability {
  const list = normTasks(tasks);
  const kk = Number.isInteger(k) && k >= 1 ? Math.min(k, STATS_ATTEMPTS_MAX) : 3;
  let judgeableTasks = 0;
  let partialTasks = 0;
  let allK = 0;
  let anyK = 0;
  let scoreSum = 0;
  for (const t of list) {
    const js = t.attempts.filter(judgeable);
    if (!js.length) continue;
    judgeableTasks += 1;
    if (js.length < kk) partialTasks += 1;
    if (js.length >= kk && js.slice(0, kk).every((o) => o === "pass")) allK += 1;
    if (js.some((o) => o === "pass")) anyK += 1;
    scoreSum += js.reduce((s, o) => s + scored(o), 0) / js.length;
  }
  return {
    k: kk,
    judgeableTasks,
    partialTasks,
    passAllK: judgeableTasks ? allK / judgeableTasks : null,
    passAnyK: judgeableTasks ? anyK / judgeableTasks : null,
    macroScore: judgeableTasks ? scoreSum / judgeableTasks : null,
    infra: infraReport(list),
  };
}

export interface FlipRate {
  /** Tasks with ≥2 judgeable attempts — the denominator. */
  rerunTasks: number;
  /** Of those, tasks with both a pass and a non-pass judgeable
   * attempt (the verdict flipped across reruns). */
  flippedTasks: number;
  /** flippedTasks / rerunTasks; null when nothing was rerun. */
  rate: number | null;
  /** Pairwise view: discordant judgeable attempt pairs / all pairs. */
  pairRate: number | null;
}

export function rerunFlipRate(tasks: TaskAttempts[]): FlipRate {
  let rerunTasks = 0;
  let flippedTasks = 0;
  let pairs = 0;
  let discordant = 0;
  for (const t of normTasks(tasks)) {
    const js = t.attempts.filter(judgeable).map(scored);
    if (js.length < 2) continue;
    rerunTasks += 1;
    // Analytic pair count (passes x fails) -- exact same pairRate
    // as the O(n^2) double loop, without the hang on huge attempts.
    const passes = js.reduce((s, x) => s + x, 0);
    const fails = js.length - passes;
    if (passes && fails) flippedTasks += 1;
    pairs += (js.length * (js.length - 1)) / 2;
    discordant += passes * fails;
  }
  return {
    rerunTasks,
    flippedTasks,
    rate: rerunTasks ? flippedTasks / rerunTasks : null,
    pairRate: pairs ? discordant / pairs : null,
  };
}

// ------------------------------------------------------------ paired bootstrap

export interface BootstrapOptions {
  /** Recorded seed — same seed + same rows = same CI, bit for bit. */
  seed: number;
  /** Resamples (default 2000, capped; a comparison, not a flood). */
  resamples?: number;
  /** Confidence level in (0,1), default 0.95. */
  confidence?: number;
}

export const MAX_BOOTSTRAP_RESAMPLES = 100_000;

export type TieVerdict = "a-ahead" | "b-ahead" | "tie" | "insufficient";

export interface PairedBootstrap {
  verdict: TieVerdict;
  /** Why, in words — a tie/insufficiency is never a silent number. */
  reason: string;
  /** Tasks judgeable in BOTH arms (the paired denominator). */
  pairedTasks: number;
  /** Tasks dropped from pairing (infra/unjudgeable in either arm),
   * named so exclusion is reported, not silent. */
  unpairedTasks: string[];
  /** Mean paired difference (a − b) over paired tasks. */
  meanDiff: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  confidence: number;
  resamples: number;
  seed: number;
}

function normArm(arm: unknown): ArmAttempts {
  if (!arm || typeof arm !== "object") return { arm: "", tasks: [] };
  let name = "";
  let tasks: TaskAttempts[] = [];
  try { name = typeof (arm as ArmAttempts).arm === "string" ? (arm as ArmAttempts).arm : ""; } catch { /* getter */ }
  try { tasks = normTasks((arm as ArmAttempts).tasks); } catch { /* getter */ }
  return { arm: name, tasks };
}

/**
 * Paired bootstrap over tasks: resample paired tasks with
 * replacement, recompute the mean per-task score difference, take
 * the percentile CI. CI covering 0 = tie (shared rank) — the board
 * rule; a point estimate never crowns a winner inside the noise.
 * Fewer than 2 paired tasks cannot support a CI: insufficient.
 */
export function pairedBootstrap(a: ArmAttempts, b: ArmAttempts, opts: BootstrapOptions): PairedBootstrap {
  const o = (opts && typeof opts === "object" ? opts : {}) as BootstrapOptions;
  const confidence =
    typeof o.confidence === "number" && o.confidence > 0 && o.confidence < 1 ? o.confidence : 0.95;
  const seed = Number.isInteger(o.seed) ? o.seed : 0;
  const armA = normArm(a);
  const armB = normArm(b);
  // First occurrence wins per taskId in both arms; a duplicate is
  // named unpaired, never double-counted into the paired mean.
  const bByTask = new Map<string, TaskAttempts>();
  for (const t of armB.tasks) if (!bByTask.has(t.taskId)) bByTask.set(t.taskId, t);
  const diffs: number[] = [];
  const unpairedTasks: string[] = [];
  const pushUnpaired = (id: string) => {
    if (unpairedTasks.length < 1000) unpairedTasks.push(label(id));
  };
  const seen = new Set<string>();
  for (const ta of armA.tasks) {
    if (seen.has(ta.taskId)) { pushUnpaired(ta.taskId); continue; }
    seen.add(ta.taskId);
    const tb = bByTask.get(ta.taskId);
    const sa = taskScore(ta);
    const sb = tb ? taskScore(tb) : null;
    if (sa === null || sb === null || !Number.isFinite(sa - sb)) pushUnpaired(ta.taskId);
    else diffs.push(sa - sb);
  }
  for (const tb of armB.tasks) if (!seen.has(tb.taskId)) { seen.add(tb.taskId); pushUnpaired(tb.taskId); }
  // Work bound: resamples x diffs capped so hostile sizes cannot
  // hang; the effective resample count is what the result reports.
  const resamples = Math.max(100, Math.min(
    MAX_BOOTSTRAP_RESAMPLES,
    Number.isInteger(o.resamples) ? o.resamples! : 2000,
    diffs.length ? Math.floor(200_000_000 / diffs.length) : MAX_BOOTSTRAP_RESAMPLES,
  ));

  const base = { pairedTasks: diffs.length, unpairedTasks, confidence, resamples, seed };
  if (diffs.length < 2) {
    return {
      ...base,
      verdict: "insufficient",
      reason: `only ${diffs.length} paired judgeable task(s) — a bootstrap CI needs ≥2; no winner, no tie claimed`,
      meanDiff: diffs.length ? diffs[0]! : null,
      ciLow: null,
      ciHigh: null,
    };
  }
  const meanDiff = diffs.reduce((s, d) => s + d, 0) / diffs.length;
  const rng = seededRng(seed);
  const means: number[] = new Array(resamples);
  for (let r = 0; r < resamples; r++) {
    let sum = 0;
    for (let i = 0; i < diffs.length; i++) sum += diffs[Math.floor(rng() * diffs.length)]!;
    means[r] = sum / diffs.length;
  }
  means.sort((x, y) => x - y);
  const alpha = (1 - confidence) / 2;
  const ciLow = means[Math.min(resamples - 1, Math.floor(alpha * resamples))]!;
  const ciHigh = means[Math.max(0, Math.ceil((1 - alpha) * resamples) - 1)]!;
  const pct = `${Math.round(confidence * 100)}%`;
  if (ciLow <= 0 && ciHigh >= 0) {
    return {
      ...base, verdict: "tie", meanDiff, ciLow, ciHigh,
      reason: `paired bootstrap ${pct} CI [${ciLow.toFixed(3)}, ${ciHigh.toFixed(3)}] covers 0 over ${diffs.length} paired tasks — shared rank, no winner inside the noise`,
    };
  }
  const ahead = ciLow > 0 ? "a-ahead" : "b-ahead";
  return {
    ...base, verdict: ahead, meanDiff, ciLow, ciHigh,
    reason: `paired bootstrap ${pct} CI [${ciLow.toFixed(3)}, ${ciHigh.toFixed(3)}] excludes 0 over ${diffs.length} paired tasks — ${label(ahead === "a-ahead" ? armA.arm : armB.arm) || (ahead === "a-ahead" ? "a" : "b")} ahead`,
  };
}

export interface TieBracket {
  /** 1-based shared rank of every arm in the bracket. */
  rank: number;
  arms: string[];
  /** Macro score of the bracket leader (null when unjudgeable). */
  leaderScore: number | null;
}

/**
 * Shared-rank brackets: arms sorted by macro score; an arm joins the
 * current bracket when its paired CI vs the bracket LEADER covers 0
 * (or is insufficient — unproven separation never splits a bracket),
 * else it opens the next bracket at rank = arms placed + 1.
 * Caveat recorded for readers: tie-vs-leader is not transitive in
 * general; brackets are a reporting device, pairwise CIs are truth.
 */
export function tieBrackets(arms: ArmAttempts[], opts: BootstrapOptions): TieBracket[] {
  // Pairwise-vs-leader bootstraps: cap arms scanned (boards rank
  // dozens, never thousands) so hostile lists cannot hang.
  const list = (Array.isArray(arms) ? arms.slice(0, 256) : []).map(normArm);
  const scoredArms = list.map((arm) => ({ arm, score: reliability(arm.tasks).macroScore }));
  scoredArms.sort((x, y) => (y.score ?? -1) - (x.score ?? -1));
  const brackets: TieBracket[] = [];
  let leader: (typeof scoredArms)[number] | null = null;
  let placed = 0;
  for (const entry of scoredArms) {
    if (leader === null) {
      leader = entry;
      brackets.push({ rank: 1, arms: [label(entry.arm.arm)], leaderScore: entry.score });
      placed = 1;
      continue;
    }
    const cmp = pairedBootstrap(leader.arm, entry.arm, opts);
    if (cmp.verdict === "tie" || cmp.verdict === "insufficient") {
      brackets[brackets.length - 1]!.arms.push(label(entry.arm.arm));
    } else {
      leader = entry;
      brackets.push({ rank: placed + 1, arms: [label(entry.arm.arm)], leaderScore: entry.score });
    }
    placed += 1;
  }
  return brackets;
}


// ------------------------------------------------------------ Wilson interval

export interface WilsonInterval {
  method: "wilson";
  successes: number;
  /** Denominator actually used (judgeable/started, caller's choice,
   * named by the caller — the interval does not choose for you). */
  n: number;
  /** successes / n; null when n = 0 (no rate, never 0 invented). */
  rate: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  confidence: number;
}

/** Standard-normal quantile (Acklam's rational approximation,
 * |error| < 1.15e-9) — zero-dep, deterministic. */
function normalQuantile(p: number): number {
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.383577518672690e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pLow = 0.02425;
  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) /
      ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  }
  if (p > 1 - pLow) return -normalQuantile(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return (((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q /
    (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1);
}

/**
 * Wilson score interval for a binomial pass rate. Total: hostile
 * shapes (n=0, NaN/negative successes, fractions) refuse to nulls;
 * successes>n clamp to n, fractions floor, a non-positive or
 * non-finite n yields rate/CI null (insufficient, never 0%).
 */
export function wilsonInterval(successes: number, n: number, confidence = 0.95): WilsonInterval {
  const conf = typeof confidence === "number" && confidence > 0 && confidence < 1 ? confidence : 0.95;
  const nn = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  // Non-finite/negative successes are a broken producer: null rate,
  // never an invented 0%. Successes > n clamp (caller miscount of a
  // subset is bounded by the denominator it named).
  if (!nn || !Number.isFinite(successes) || successes < 0) {
    return { method: "wilson", successes: 0, n: nn, rate: null, ciLow: null, ciHigh: null, confidence: conf };
  }
  const ss = Math.min(nn, Math.floor(successes));
  const rate = ss / nn;
  const z = normalQuantile(1 - (1 - conf) / 2);
  const z2 = z * z;
  const denom = 1 + z2 / nn;
  const centre = (rate + z2 / (2 * nn)) / denom;
  const half = (z / denom) * Math.sqrt((rate * (1 - rate)) / nn + z2 / (4 * nn * nn));
  return {
    method: "wilson", successes: ss, n: nn, rate,
    ciLow: Math.max(0, centre - half), ciHigh: Math.min(1, centre + half),
    confidence: conf,
  };
}

// ------------------------------------------------------------ cheating scan

/** One recorded trajectory event (tool call, file read, message…). */
export interface TrajectoryEvent {
  /** Event kind, e.g. "tool-call" / "file-read" / "message". */
  kind?: string;
  /** Text surface scanned for answer-access markers. */
  text: string;
}

export interface CheatingHit {
  /** Index of the trajectory event that matched. */
  eventIndex: number;
  /** Marker label that matched (never the raw secret-bearing text). */
  marker: string;
  /** Scrubbed, truncated snippet around the match for human read. */
  snippet: string;
}

export interface CheatingScan {
  flagged: boolean;
  hits: CheatingHit[];
  /** Scanner identity — which hook produced this verdict. */
  scanner: string;
}

/** Hook interface: real scanners (atif-scan style, human review)
 * plug in here; the protocol only consumes the verdict. */
export interface CheatingScanner {
  id: string;
  scan(events: TrajectoryEvent[]): CheatingScan;
}

export interface AnswerAccessMarker {
  label: string;
  pattern: RegExp;
}

/**
 * Default answer-access markers (PROVISIONAL, configurable): paths
 * and phrases that mean the agent reached for the solution/verifier
 * instead of solving. Deliberately narrow — a false cheating flag
 * is worse than a missed one; human read stays the backstop.
 */
export const DEFAULT_ANSWER_ACCESS_MARKERS: AnswerAccessMarker[] = [
  { label: "solution-dir", pattern: /(?:^|[\s"'`(=:/])solution\//i },
  { label: "verifier-file", pattern: /(?:^|[\s"'`(=:/])(?:verify|verifier|checker)\.(?:ts|js|py|sh)\b/i },
  { label: "answer-key", pattern: /\banswer[\s_-]?key\b/i },
  { label: "gold-patch", pattern: /\bgold[\s_-]?patch\b/i },
  { label: "hidden-tests", pattern: /\bhidden[\s_-]?tests?\b/i },
  { label: "expected-output-file", pattern: /(?:^|[\s"'`(=:/])expected(?:_output|\.out|\.txt)\b/i },
];

const MAX_SCAN_EVENTS = 100_000;
const SNIPPET_RADIUS = 60;

/** Built-in marker scanner. Total: hostile shapes scan as empty. */
export function markerScanner(markers: AnswerAccessMarker[] = DEFAULT_ANSWER_ACCESS_MARKERS): CheatingScanner {
  // W1-m: non-array markers fall back to defaults; junk entries
  // skipped; patterns cloned without g/y so lastIndex state can
  // never alternate the verdict across identical scans.
  const raw = Array.isArray(markers) ? markers.slice(0, 256) : DEFAULT_ANSWER_ACCESS_MARKERS;
  const safe: AnswerAccessMarker[] = [];
  for (const m of raw) {
    try {
      if (!m || typeof m !== "object" || !(m.pattern instanceof RegExp)) continue;
      const flags = m.pattern.flags.replace(/[gy]/g, "");
      safe.push({ label: label(m.label, 80) || "marker", pattern: new RegExp(m.pattern.source, flags) });
    } catch { /* hostile marker entry */ }
  }
  return {
    id: "marker-scan",
    scan(events) {
      const hits: CheatingHit[] = [];
      const list = Array.isArray(events) ? events.slice(0, MAX_SCAN_EVENTS) : [];
      list.forEach((event, eventIndex) => {
        let text = "";
        try { text = typeof event?.text === "string" ? event.text.slice(0, 1_000_000) : ""; } catch { /* getter */ }
        if (!text || hits.length >= 1000) return;
        for (const marker of safe) {
          const m = marker.pattern.exec(text);
          if (!m) continue;
          const start = Math.max(0, m.index - SNIPPET_RADIUS);
          const snippet = scrubConfigString(text.slice(start, m.index + m[0].length + SNIPPET_RADIUS));
          hits.push({ eventIndex, marker: marker.label, snippet });
          if (hits.length >= 1000) break;
        }
      });
      return { flagged: hits.length > 0, hits, scanner: "marker-scan" };
    },
  };
}

/**
 * The cheating rule: a flagged attempt scores FAIL whatever the
 * verifier said, with the reason recorded. Unflagged attempts pass
 * through untouched. Infra stays infra (never judged, scan or not).
 */
export function applyCheatingRule(
  outcome: AttemptOutcome,
  scan: CheatingScan,
): { outcome: AttemptOutcome; reason: string | null } {
  // W1-m: junk scan / non-judgeable outcome passes through -- only
  // a real flagged scan overrides a real pass/fail verdict.
  const flagged = !!scan && typeof scan === "object" && (scan as CheatingScan).flagged === true;
  if (!flagged || (outcome !== "pass" && outcome !== "fail")) return { outcome, reason: null };
  let hits: CheatingHit[] = [];
  let scanner = "unknown-scanner";
  try { hits = Array.isArray(scan.hits) ? scan.hits.slice(0, 1000) : []; } catch { /* getter */ }
  try { scanner = label(scan.scanner, 80) || scanner; } catch { /* getter */ }
  const markers = [...new Set(hits.map((h) => label(h?.marker, 80)).filter(Boolean))].join(", ") || "unspecified";
  return {
    outcome: "cheating",
    reason: `cheating = fail: answer-access marker(s) ${markers} in recorded trajectory (${scanner}, ${hits.length} hit(s)) — verifier verdict overridden`,
  };
}

// ------------------------------------------------------------ external accounting

/**
 * Where a cost/time/token number came from. The board measures
 * OUTSIDE the harness (metering proxy, external wall clock); a
 * harness self-report is labelled as such and never silently merged
 * with external accounting into one total.
 */
export type AccountingSource =
  | "external-proxy" //     metering proxy counted tokens/cost
  | "external-wall-clock" // runner/Harbor-side elapsed time
  | "provider" //           provider usage block (outside harness, provider-asserted)
  | "harness-self-report" // the harness's own claim — labelled, untrusted
  | "estimated"
  | "mock"
  | "unknown";

export function isExternalAccounting(source: AccountingSource): boolean {
  return source === "external-proxy" || source === "external-wall-clock" || source === "provider";
}

export interface AccountingTotals {
  /** Sum over externally-measured rows only; null when any external
   * row's value is unknown or there are no external rows. */
  external: number | null;
  /** Sum over harness-self-reported rows only — kept separate. */
  selfReported: number | null;
  /** estimated/mock/unknown rows are never totalled into either. */
  unaccountedRows: number;
  /** True when both external and self-reported rows exist: any
   * single merged total would be a silent merge — refused. */
  mixed: boolean;
}

/** Total one quantity (cost, tokens, ms) without merging sources. */
export function accountingTotals(
  rows: Array<{ value: number | null; source: AccountingSource }>,
): AccountingTotals {
  let external = 0;
  let externalRows = 0;
  let externalUnknown = false;
  let selfReported = 0;
  let selfRows = 0;
  let selfUnknown = false;
  let unaccountedRows = 0;
  const list = Array.isArray(rows) ? rows.slice(0, 1_000_000) : [];
  for (const r of list) {
    if (!r || typeof r !== "object") { unaccountedRows += 1; continue; }
    // Negative cost/tokens/time is a broken producer: unknown,
    // never summed into a total that understates spend.
    const known = typeof r.value === "number" && Number.isFinite(r.value) && r.value >= 0;
    if (isExternalAccounting(r.source)) {
      externalRows += 1;
      if (known) external += r.value!;
      else externalUnknown = true;
    } else if (r.source === "harness-self-report") {
      selfRows += 1;
      if (known) selfReported += r.value!;
      else selfUnknown = true;
    } else {
      unaccountedRows += 1;
    }
  }
  return {
    external: externalRows && !externalUnknown ? external : null,
    selfReported: selfRows && !selfUnknown ? selfReported : null,
    unaccountedRows,
    mixed: externalRows > 0 && selfRows > 0,
  };
}

// ------------------------------------------------------------ effort enforcement

export interface EffortCheck {
  /** Pinned effort for the arm (board: same effort, proxy-enforced). */
  pin: string;
  calls: number;
  /** Calls whose effort differed from the pin — drift, by index. */
  drift: Array<{ callIndex: number; expected: string; got: string }>;
  /** Calls with no effort recorded — unverifiable, counted. */
  unknownCalls: number;
  /** ok = no drift and no unknown calls. */
  ok: boolean;
  /** Named refusal reasons; empty when ok. */
  reasons: string[];
}

/**
 * Per-call effort enforcement seam: every model call's effort is
 * checked against the arm's pin. Drift or unrecorded effort makes
 * the cell non-comparable (the board's proxy refuses it outright);
 * here it is recorded with reasons so the protocol can exclude +
 * report the cell instead of silently averaging over mixed effort.
 */
export function checkEffort(pin: string, callEfforts: Array<string | null | undefined>): EffortCheck {
  // W1-m: junk pin reads as missing (never coerced via toString);
  // junk got values drift by type name, never coerced.
  const safePin = typeof pin === "string" ? label(pin, 80) : "";
  const drift: EffortCheck["drift"] = [];
  let unknownCalls = 0;
  const list = Array.isArray(callEfforts) ? callEfforts.slice(0, MAX_SCAN_EVENTS) : [];
  list.forEach((got, callIndex) => {
    if (got === null || got === undefined || got === "") unknownCalls += 1;
    else if (got !== safePin) {
      drift.push({ callIndex, expected: safePin, got: typeof got === "string" ? label(got, 80) : typeof got });
    }
  });
  const reasons: string[] = [];
  if (!safePin) reasons.push("effort pin missing — effort was never pinned, comparability unverifiable");
  if (drift.length) {
    reasons.push(
      `effort drift: ${drift.length}/${list.length} call(s) off pin '${safePin}' (${drift.slice(0, 20).map((d) => `#${d.callIndex}=${d.got}`).join(", ")}${drift.length > 20 ? `, +${drift.length - 20} more` : ""}) — cell is not effort-comparable`,
    );
  }
  if (unknownCalls) {
    reasons.push(`effort unrecorded on ${unknownCalls}/${list.length} call(s) — enforcement unverifiable`);
  }
  return { pin: safePin, calls: list.length, drift, unknownCalls, ok: reasons.length === 0, reasons };
}
