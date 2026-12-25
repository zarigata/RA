// Generic-default harness selector (P10.1, director order 2026-12-16;
// source: docs/muse/HARNESS-REGRESSION-P0.md).
//
// Evidence (benchmarks/RESULTS.md, docs/muse): several tuned profiles
// measured WORSE than the generic control in paired live runs (Kimi TB
// 4/36 vs generic 8/36, Qwen4 TB 10/36 vs 13/36, Laguna TB equal score
// at ~7x tokens), and Qwen4 TB's historical gate passed against a
// zero-token invalid baseline. So the default flips: a profile is
// selected only with CURRENT VALID LIVE evidence of benefit over the
// generic control for that profile/task-family. Everything else runs
// the generic harness. Proven profiles are not blanket-replaced —
// valid evidence keeps them selected. An explicit experimental
// override (opts or RA_HARNESS_EXPERIMENTAL=1) preserves operator
// choice and is labelled experimental in the selection record.
//
// Valid evidence means ALL of:
// - live lane (recorded/mock summaries never count);
// - paired: profile and generic legs in the same summary (same
//   suite/scaffold/model), so the comparison is apples-to-apples;
// - both legs actually ran: medianTokens > 0 on both legs and a
//   judgeable cleanPassAt1 (zero-token / provider-dead legs are
//   invalid comparators — the historical Qwen4 TB gate bug);
// - benefit: profile pass@1 strictly above generic pass@1;
// - current: dated within EVIDENCE_FRESHNESS_DAYS of selection;
// - right tier (ROADMAP 518): adapter-tier numbers (weights trained
//   inside another harness) are harness-paired to that harness — they
//   are never bare-model evidence and never earn tuned/selection here;
// - same config: when the evidence carries a profile fingerprint it
//   must match the candidate's current fingerprint (a profile edited
//   since its evidence was earned has not earned its new settings).
//   Legacy summaries carry no fingerprint; those are accepted but the
//   reason says so (P10.3 instrumentation closes this).
//
// Every selection records its reason and the candidate fingerprint so
// logs/Board/doctor can show WHY a harness is in force.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { scanDirBounded } from "../server/bounded-dir.ts";
import { readJsonFileBounded, readTextFileBounded } from "../server/bounded-json.ts";
import { join } from "node:path";
import { RA_ROOT } from "../paths.ts";
import type { BenchSummary } from "../bench/run.ts";
import { genericProfile, type EvidenceTier, type HarnessProfile } from "./matrix.ts";
import { judgeLeg, MAX_PLAUSIBLE_ROW_TOKENS } from "../bench/validity.ts";
import { adapterReadingFromSummary } from "../bench/adapter-provenance.ts";

/** PROVISIONAL (director may retune): evidence older than this is stale. */
export const EVIDENCE_FRESHNESS_DAYS = 90;

export interface ProfileEvidence {
  profileId: string;
  /** Task family = bench suite the evidence was earned on. */
  taskFamily: string;
  runId: string;
  /** ISO date of the run. */
  date: string;
  live: boolean;
  profilePassAt1: number;
  genericPassAt1: number;
  profileMedianTokens: number;
  genericMedianTokens: number;
  /** Null when every row died before judgement (provider-dead leg). */
  profileCleanPassAt1: number | null;
  genericCleanPassAt1: number | null;
  /** Fingerprint of the profile config that earned this, when recorded. */
  fingerprint?: string;
  /** P10.2 leg-validity facts (provider-degraded share + clean
   * denominators — the P10.1 residual). Absent on hand-built legacy
   * evidence: judgeLeg then treats infra as 0 only when the fields
   * are absent AND cleanTasks is absent (see judgeEvidence). */
  profileProviderErrors?: number;
  genericProviderErrors?: number;
  profileCheckUnavailable?: number;
  genericCheckUnavailable?: number;
  profileTotalRows?: number;
  genericTotalRows?: number;
  profileTasks?: number;
  genericTasks?: number;
  profileCleanTasks?: number;
  genericCleanTasks?: number;
  /** P10.2: summary disagrees with its raw rows — rows win, evidence void. */
  rowsMismatch?: string;
  /** ROADMAP 518: what the numbers measure. Absent = harness-paired
   * (RA's own profile-vs-generic legs). `adapter` is refused by name:
   * adapter+harness scores are not bare-model evidence. */
  evidenceTier?: EvidenceTier;
  /** Adapter id + training harness, required when tier is `adapter`. */
  adapterId?: string;
  trainingHarness?: string;
}

export interface HarnessSelection {
  /** Profile actually in force (generic unless evidence/override). */
  profile: HarnessProfile;
  /** Registry/inferred candidate the selector judged. */
  candidateId: string;
  /** The candidate profile itself (identity/capability surfaces). */
  candidate: HarnessProfile;
  selected: "generic" | "profile";
  /** True only via explicit experimental override without valid evidence. */
  experimental: boolean;
  /** Human-readable reason, safe to log/display (no secrets/endpoints). */
  reason: string;
  /** Candidate config fingerprint (see profileFingerprint). */
  fingerprint: string;
  /** Run id of the evidence that kept the profile, when selected on evidence. */
  evidenceRunId?: string;
}

/**
 * Stable fingerprint of the behaviour-bearing profile config. Display
 * fields (model name, notes, aliases, role-fit scores, cost/latency
 * tiers, eval status) are excluded: editing a note must not void
 * evidence, editing retry/edit/context behaviour must.
 */
/** PROVISIONAL caps (W1-m selector entry bounds, 2026-12-25):
 * evidence/summary lists scanned, identifier echo in reasons.
 * Mirror prior W1-m slices (runs scan 4096, id echo 512). */
export const SELECTOR_EVIDENCE_MAX = 4096;
export const SELECTOR_SCORES_MAX = 1024;
export const SELECTOR_ID_MAX_CHARS = 512;

/** Bounded identifier echo for reasons: normal ids byte-identical. */
function boundId(v: unknown): string {
  const s = typeof v === "string" ? v : String(v ?? "");
  return s.length <= SELECTOR_ID_MAX_CHARS
    ? s
    : `${s.slice(0, SELECTOR_ID_MAX_CHARS)}… [truncated: ${s.length} chars exceeds the ${SELECTOR_ID_MAX_CHARS}-char cap]`;
}
function rateOk(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
}

export function profileFingerprint(p: HarnessProfile): string {
  const q: any = p && typeof p === "object" ? p : {};
  const behaviour = {
    id: q.id,
    family: q.family,
    tier: q.tier,
    contextWindow: q.contextWindow,
    contextBudget: q.contextBudget,
    pressure: q.pressure,
    promptStyle: q.promptStyle,
    toolCall: q.toolCall,
    editFormat: q.editFormat,
    temperature: q.temperature,
    reasoning: q.reasoning,
    retry: q.retry,
    compaction: q.compaction,
    toolOutput: q.toolOutput,
    checkpoint: q.checkpoint ?? null,
  };
  // Hostile shapes (circular refs, multi-MB strings) must not crash
  // or balloon selection; normal profiles serialise byte-identically.
  const seen = new WeakSet<object>();
  const json = JSON.stringify(behaviour, (_k, v) => {
    if (typeof v === "string" && v.length > 4096) return `${v.slice(0, 4096)}…[${v.length} chars]`;
    if (v && typeof v === "object") {
      if (seen.has(v)) return "[circular]";
      seen.add(v);
    }
    return v;
  });
  return createHash("sha256").update(json).digest("hex").slice(0, 16);
}

export type EvidenceVerdict =
  | { valid: true }
  | { valid: false; why: string };

/** Judge one evidence record for a candidate at selection time. Pure. */
export function judgeEvidence(
  ev: ProfileEvidence,
  candidate: HarnessProfile,
  opts: { taskFamily?: string; now?: Date } = {},
): EvidenceVerdict {
  if (!ev || typeof ev !== "object") return { valid: false, why: "evidence record is not an object — refused, never coerced" };
  const candId = candidate && typeof candidate === "object" ? candidate.id : undefined;
  if (ev.profileId !== candId) return { valid: false, why: `evidence is for '${boundId(ev.profileId)}', not '${boundId(candId)}'` };
  if (opts.taskFamily && ev.taskFamily !== opts.taskFamily) {
    return { valid: false, why: `evidence task-family '${boundId(ev.taskFamily)}' != requested '${boundId(opts.taskFamily)}'` };
  }
  if (ev.evidenceTier !== undefined && ev.evidenceTier !== "bare-model" && ev.evidenceTier !== "harness-paired" && ev.evidenceTier !== "adapter") {
    return { valid: false, why: `run ${boundId(ev.runId)} carries unknown evidence tier '${boundId(ev.evidenceTier)}' — refused, never coerced` };
  }
  if (ev.evidenceTier === "adapter") {
    const pairing = ev.adapterId && ev.trainingHarness
      ? `adapter '${boundId(ev.adapterId)}' trained in '${boundId(ev.trainingHarness)}'`
      : "adapter without a named adapter id + training harness";
    return { valid: false, why: `run ${boundId(ev.runId)} is adapter-tier evidence (${pairing}) — harness-paired to its training harness, never bare-model evidence, cannot earn tuned/selection` };
  }
  if (!ev.live) return { valid: false, why: `run ${boundId(ev.runId)} is recorded-lane, not live` };
  // Impossible usage can never prove benefit (mirror judgeLeg's
  // rate/plausibility law on the legacy no-infra-facts path too:
  // pass@1 2.5 / clean NaN / median Infinity judged valid pre-fix).
  for (const [label, median] of [["generic", ev.genericMedianTokens], ["profile", ev.profileMedianTokens]] as const) {
    if (typeof median !== "number" || !Number.isFinite(median) || median <= 0 || median > MAX_PLAUSIBLE_ROW_TOKENS) {
      return { valid: false, why: label === "generic"
        ? `run ${boundId(ev.runId)} generic leg is invalid (median tokens ${String(median)} — zero-token/provider-dead baseline can never prove benefit)`
        : `run ${boundId(ev.runId)} profile leg is invalid (median tokens ${String(median)})` };
    }
  }
  if (ev.genericCleanPassAt1 === null || ev.profileCleanPassAt1 === null) {
    return { valid: false, why: `run ${boundId(ev.runId)} has a provider-dead leg (no judgeable clean rows)` };
  }
  if (!rateOk(ev.profileCleanPassAt1) || !rateOk(ev.genericCleanPassAt1)) {
    return { valid: false, why: `run ${boundId(ev.runId)} has impossible clean pass@1 (profile ${String(ev.profileCleanPassAt1)}, generic ${String(ev.genericCleanPassAt1)} — not a finite rate in [0,1])` };
  }
  if (ev.rowsMismatch) {
    return { valid: false, why: `run ${boundId(ev.runId)} summary disagrees with raw rows (${boundId(ev.rowsMismatch)}) — raw rows are the source of truth` };
  }
  // P10.2: shared leg judge for both arms — provider-degraded share
  // and clean-rate denominators (P10.1 residual). Evidence carrying
  // no infra facts at all (hand-built/legacy) is judged on the facts
  // it does carry; evidence from summaries always carries them.
  const hasInfraFacts =
    ev.profileTotalRows !== undefined || ev.genericTotalRows !== undefined ||
    ev.profileProviderErrors !== undefined || ev.genericProviderErrors !== undefined;
  if (hasInfraFacts) {
    for (const [label, leg] of [
      ["profile", {
        live: ev.live, passAt1: ev.profilePassAt1, cleanPassAt1: ev.profileCleanPassAt1,
        medianTokens: ev.profileMedianTokens, providerErrors: ev.profileProviderErrors,
        checkUnavailable: ev.profileCheckUnavailable, totalRows: ev.profileTotalRows,
        tasks: ev.profileTasks, cleanTasks: ev.profileCleanTasks,
      }],
      ["generic", {
        live: ev.live, passAt1: ev.genericPassAt1, cleanPassAt1: ev.genericCleanPassAt1,
        medianTokens: ev.genericMedianTokens, providerErrors: ev.genericProviderErrors,
        checkUnavailable: ev.genericCheckUnavailable, totalRows: ev.genericTotalRows,
        tasks: ev.genericTasks, cleanTasks: ev.genericCleanTasks,
      }],
    ] as const) {
      const verdict = judgeLeg(leg, `${label} leg`);
      if (!verdict.valid) return { valid: false, why: `run ${boundId(ev.runId)} ${verdict.reasons.join("; ")}` };
    }
  }
  if (!Number.isFinite(ev.profilePassAt1) || !Number.isFinite(ev.genericPassAt1)) {
    return { valid: false, why: `run ${boundId(ev.runId)} has non-finite pass@1` };
  }
  if (!rateOk(ev.profilePassAt1) || !rateOk(ev.genericPassAt1)) {
    return { valid: false, why: `run ${boundId(ev.runId)} has impossible pass@1 (profile ${String(ev.profilePassAt1)}, generic ${String(ev.genericPassAt1)} — outside [0,1])` };
  }
  if (!(ev.profilePassAt1 > ev.genericPassAt1)) {
    return {
      valid: false,
      why: `run ${boundId(ev.runId)} shows no benefit (${(ev.profilePassAt1 * 100).toFixed(1)}% vs generic ${(ev.genericPassAt1 * 100).toFixed(1)}%)`,
    };
  }
  const when = typeof ev.date === "string" ? Date.parse(ev.date) : Number.NaN;
  if (!Number.isFinite(when)) return { valid: false, why: `run ${boundId(ev.runId)} has an unparseable date '${boundId(ev.date)}'` };
  const nowDate = opts.now ?? new Date();
  const now = nowDate instanceof Date ? nowDate.getTime() : Number.NaN;
  if (!Number.isFinite(now)) return { valid: false, why: `run ${boundId(ev.runId)} cannot be judged current — selection time is invalid` };
  const ageDays = (now - when) / 86_400_000;
  if (ageDays < -1) return { valid: false, why: `run ${boundId(ev.runId)} is dated in the future (${boundId(ev.date)})` };
  if (ageDays > EVIDENCE_FRESHNESS_DAYS) {
    return { valid: false, why: `run ${boundId(ev.runId)} evidence is stale (${Math.floor(ageDays)}d old, limit ${EVIDENCE_FRESHNESS_DAYS}d)` };
  }
  if (ev.fingerprint && ev.fingerprint !== profileFingerprint(candidate)) {
    return { valid: false, why: `run ${boundId(ev.runId)} evidence fingerprint ${boundId(ev.fingerprint)} != current profile fingerprint ${profileFingerprint(candidate)} (config changed since evidence)` };
  }
  return { valid: true };
}

/**
 * Paired profile-vs-generic evidence from bench summaries: one record
 * per (summary, non-generic profile) where the same summary also
 * carries the generic leg. Unpaired summaries yield nothing — a
 * profile score without its generic control proves no benefit.
 */
export function evidenceFromSummaries(summaries: BenchSummary[]): ProfileEvidence[] {
  const out: ProfileEvidence[] = [];
  if (!Array.isArray(summaries)) return out;
  for (const s of summaries.slice(0, SELECTOR_EVIDENCE_MAX)) {
    // Junk summaries yield no evidence (generic default), never a
    // crash: selection must survive bench bookkeeping on disk.
    if (!s || typeof s !== "object" || !Array.isArray(s.scores)) continue;
    if (typeof s.runId !== "string" || typeof s.date !== "string" || typeof s.suite !== "string") continue;
    const scores = s.scores.slice(0, SELECTOR_SCORES_MAX)
      .filter((x) => x && typeof x === "object" && typeof x.profileId === "string");
    const generic = scores.find((x) => x.profileId === "generic");
    if (!generic) continue;
    const totalRows = (x: typeof generic) =>
      Number.isFinite(x.tasks) && Number.isFinite(x.runsPerTask) ? x.tasks * x.runsPerTask : undefined;
    for (const score of scores) {
      if (score.profileId === "generic") continue;
      // ROADMAP 518 residual: adapter provenance stamped on the
      // summary (either leg — an adapter generic contaminates the
      // comparison too) makes this adapter-tier evidence, refused
      // by judgeEvidence. Malformed provenance on disk reads as
      // unnamed adapter, never laundered to harness-paired.
      const legAdapter = adapterReadingFromSummary(s, score.profileId);
      const genericAdapter = adapterReadingFromSummary(s, "generic");
      const adapter = legAdapter.kind !== "none" ? legAdapter : genericAdapter;
      out.push({
        profileId: score.profileId,
        taskFamily: s.suite,
        runId: s.runId,
        date: s.date,
        live: s.live === true,
        profilePassAt1: score.passAt1,
        genericPassAt1: generic.passAt1,
        profileMedianTokens: score.medianTokens,
        genericMedianTokens: generic.medianTokens,
        profileCleanPassAt1: score.cleanPassAt1 ?? null,
        genericCleanPassAt1: generic.cleanPassAt1 ?? null,
        fingerprint: typeof s.profileFingerprints?.[score.profileId] === "string" ? s.profileFingerprints[score.profileId] : undefined,
        profileProviderErrors: score.providerErrors,
        genericProviderErrors: generic.providerErrors,
        profileCheckUnavailable: score.checkUnavailable,
        genericCheckUnavailable: generic.checkUnavailable,
        profileTotalRows: totalRows(score),
        genericTotalRows: totalRows(generic),
        profileTasks: score.tasks,
        genericTasks: generic.tasks,
        profileCleanTasks: score.cleanTasks,
        genericCleanTasks: generic.cleanTasks,
        // RA bench legs measure profile+harness vs generic+harness,
        // unless a leg ran adapter weights (above).
        ...(adapter.kind === "none"
          ? { evidenceTier: "harness-paired" as const }
          : {
              evidenceTier: "adapter" as const,
              ...(adapter.kind === "named"
                ? { adapterId: adapter.adapterId, trainingHarness: adapter.trainingHarness }
                : {}),
            }),
      });
    }
  }
  return out;
}

/** PROVISIONAL caps (W1-m residual): summary / rows read bounds. */
export const SELECTOR_SUMMARY_MAX_BYTES = 8 * 1024 * 1024;
export const SELECTOR_ROWS_MAX_BYTES = 16 * 1024 * 1024;
/** PROVISIONAL (W1-m residual): runs-dir entries scanned for summaries
 * (real dir ~104). Past this the scan cannot prove completeness, so
 * evidence is dropped whole (generic default) — a subset could hide
 * the newest run or a voiding rows file. Never a crash. */
export const SELECTOR_RUNS_SCAN_MAX = 4096;

let cachedEvidence: ProfileEvidence[] | null = null;

/**
 * Evidence from the repo's bench summaries (benchmarks/runs), cached
 * per process. Corrupt/absent summaries yield no evidence (generic
 * default) rather than failing the run — selection must never crash
 * a coding session over bench bookkeeping. Tests inject evidence
 * explicitly instead of touching this.
 */
export function loadProfileEvidence(root = RA_ROOT): ProfileEvidence[] {
  if (cachedEvidence && root === RA_ROOT) return cachedEvidence;
  const dir = join(root, "benchmarks", "runs");
  const summaries: BenchSummary[] = [];
  try {
    if (existsSync(dir)) {
      const names: string[] = [];
      const scan = scanDirBounded(dir, SELECTOR_RUNS_SCAN_MAX, (x) => {
        if (/^bench-.*-summary\.json$/.test(x) && x !== "bench-summary-latest.json") names.push(x);
      });
      for (const f of scan.truncated ? [] : names.sort()) {
        // W1-m residual: stat-first cap; corrupt/oversize/fifo
        // summary = no evidence from it, never a crash.
        const bounded = readJsonFileBounded(join(dir, f), SELECTOR_SUMMARY_MAX_BYTES);
        if (bounded.ok) {
          const parsed = bounded.value as BenchSummary;
          if (parsed && typeof parsed.runId === "string" && Array.isArray(parsed.scores)) summaries.push(parsed);
        }
      }
    }
  } catch {
    // Unreadable runs dir = no evidence.
  }
  const evidence = evidenceFromSummaries(summaries);
  // P10.2 raw-rows truth: legacy summaries predate cleanTasks, so
  // derive clean-task coverage from the run's JSONL rows when they
  // exist, and void evidence whose summary pass@1 disagrees with
  // the rows it claims to summarize.
  for (const ev of evidence) {
    if (ev.profileCleanTasks !== undefined && ev.genericCleanTasks !== undefined) continue;
    try {
      const rowsPath = join(dir, `${ev.runId}.jsonl`);
      // W1-m residual: oversize rows are skipped whole — a partial
      // read would fabricate a rows-mismatch verdict. Denominator
      // stays unverifiable, exactly like unreadable rows.
      const boundedRows = readTextFileBounded(rowsPath, SELECTOR_ROWS_MAX_BYTES);
      if (!boundedRows.ok) continue;
      const cleanTasks = new Map<string, Set<string>>();
      const perTask = new Map<string, Map<string, { n: number; c: number }>>();
      for (const line of boundedRows.text.split("\n")) {
        if (!line.trim()) continue;
        let row: { profileId?: string; taskId?: string; pass?: boolean; failureClass?: string };
        try { row = JSON.parse(line); } catch { continue; }
        if (!row.profileId || !row.taskId) continue;
        const tasks = perTask.get(row.profileId) ?? new Map();
        const t = tasks.get(row.taskId) ?? { n: 0, c: 0 };
        t.n++; if (row.pass) t.c++;
        tasks.set(row.taskId, t);
        perTask.set(row.profileId, tasks);
        if (row.failureClass !== "provider-error" && row.failureClass !== "check-unavailable") {
          const set = cleanTasks.get(row.profileId) ?? new Set<string>();
          set.add(row.taskId);
          cleanTasks.set(row.profileId, set);
        }
      }
      if (ev.profileCleanTasks === undefined) ev.profileCleanTasks = cleanTasks.get(ev.profileId)?.size;
      if (ev.genericCleanTasks === undefined) ev.genericCleanTasks = cleanTasks.get("generic")?.size;
      for (const [pid, claimed] of [[ev.profileId, ev.profilePassAt1], ["generic", ev.genericPassAt1]] as const) {
        const tasks = perTask.get(pid);
        if (!tasks || !tasks.size) continue;
        const recomputed = [...tasks.values()].reduce((sum, t) => sum + t.c / t.n, 0) / tasks.size;
        if (Math.abs(recomputed - claimed) > 0.0005) {
          ev.rowsMismatch = `${pid} summary pass@1 ${(claimed * 100).toFixed(1)}% vs rows ${(recomputed * 100).toFixed(1)}%`;
        }
      }
    } catch {
      // Unreadable rows = denominator stays unverifiable (judgeLeg
      // refuses when infra rows exist); never a crash.
    }
  }
  if (root === RA_ROOT) cachedEvidence = evidence;
  return evidence;
}

/** Test hook: drop the process evidence cache. */
export function resetProfileEvidenceCache(): void {
  cachedEvidence = null;
}

export interface SelectHarnessOptions {
  taskFamily?: string;
  /** Explicit operator override: run the candidate without evidence. */
  experimental?: boolean;
  /** Injected evidence (tests); defaults to loadProfileEvidence(). */
  evidence?: ProfileEvidence[];
  now?: Date;
}

/**
 * The P10.1 decision: candidate profile only on current valid live
 * evidence of benefit (or explicit experimental override), generic
 * otherwise. Pure given injected evidence/now.
 */
export function selectHarness(candidate: HarnessProfile, opts: SelectHarnessOptions = {}): HarnessSelection {
  const fingerprint = profileFingerprint(candidate);
  const base = { candidateId: candidate.id, candidate, fingerprint };
  if (candidate.id === "generic") {
    return { ...base, profile: candidate, selected: "generic", experimental: false, reason: "generic control requested" };
  }
  const rawEvidence = opts.evidence ?? loadProfileEvidence();
  const matched = (Array.isArray(rawEvidence) ? rawEvidence : [])
    .filter((ev) => ev && typeof ev === "object" && ev.profileId === candidate.id)
    .sort((a, b) =>
      String(b.date ?? "").localeCompare(String(a.date ?? "")) ||
      String(b.runId ?? "").localeCompare(String(a.runId ?? "")));
  const evidence = matched.slice(0, SELECTOR_EVIDENCE_MAX);
  const omission = matched.length > evidence.length
    ? `; ${matched.length - evidence.length} older evidence record(s) omitted (${SELECTOR_EVIDENCE_MAX}-record cap)`
    : "";
  let firstRejection: string | null = null;
  for (const ev of evidence) {
    const verdict = judgeEvidence(ev, candidate, opts);
    if (verdict.valid) {
      return {
        ...base,
        profile: candidate,
        selected: "profile",
        experimental: false,
        evidenceRunId: ev.runId,
        reason:
          `profile '${boundId(candidate.id)}' kept on current valid live evidence: run ${boundId(ev.runId)} (${boundId(ev.taskFamily)}, ${boundId(ev.date)}) ` +
          `${(ev.profilePassAt1 * 100).toFixed(1)}% vs generic ${(ev.genericPassAt1 * 100).toFixed(1)}%` +
          (ev.fingerprint ? "" : " (legacy summary, no config fingerprint recorded)"),
      };
    }
    firstRejection ??= verdict.why;
  }
  if (opts.experimental) {
    return {
      ...base,
      profile: candidate,
      selected: "profile",
      experimental: true,
      reason:
        `EXPERIMENTAL override: profile '${boundId(candidate.id)}' selected without current valid live evidence of benefit` +
        (firstRejection ? ` (latest evidence rejected: ${firstRejection})` : " (no paired live evidence on record)") + omission,
    };
  }
  return {
    ...base,
    profile: genericProfile(),
    selected: "generic",
    experimental: false,
    reason:
      `generic default: profile '${boundId(candidate.id)}' has no current valid live evidence of benefit over generic` +
      (firstRejection ? ` (latest evidence rejected: ${firstRejection})` : " (no paired live evidence on record)") +
      "; explicit experimental override preserves operator choice" + omission,
  };
}

/** Env form of the experimental override (explicit, never implicit). */
export function experimentalOverrideFromEnv(env: Record<string, string | undefined> = process.env): boolean {
  return env.RA_HARNESS_EXPERIMENTAL === "1";
}
