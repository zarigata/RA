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
// - same config: when the evidence carries a profile fingerprint it
//   must match the candidate's current fingerprint (a profile edited
//   since its evidence was earned has not earned its new settings).
//   Legacy summaries carry no fingerprint; those are accepted but the
//   reason says so (P10.3 instrumentation closes this).
//
// Every selection records its reason and the candidate fingerprint so
// logs/Board/doctor can show WHY a harness is in force.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { RA_ROOT } from "../paths.ts";
import type { BenchSummary } from "../bench/run.ts";
import { genericProfile, type HarnessProfile } from "./matrix.ts";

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
export function profileFingerprint(p: HarnessProfile): string {
  const behaviour = {
    id: p.id,
    family: p.family,
    tier: p.tier,
    contextWindow: p.contextWindow,
    contextBudget: p.contextBudget,
    pressure: p.pressure,
    promptStyle: p.promptStyle,
    toolCall: p.toolCall,
    editFormat: p.editFormat,
    temperature: p.temperature,
    reasoning: p.reasoning,
    retry: p.retry,
    compaction: p.compaction,
    toolOutput: p.toolOutput,
    checkpoint: p.checkpoint ?? null,
  };
  return createHash("sha256").update(JSON.stringify(behaviour)).digest("hex").slice(0, 16);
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
  if (ev.profileId !== candidate.id) return { valid: false, why: `evidence is for '${ev.profileId}', not '${candidate.id}'` };
  if (opts.taskFamily && ev.taskFamily !== opts.taskFamily) {
    return { valid: false, why: `evidence task-family '${ev.taskFamily}' != requested '${opts.taskFamily}'` };
  }
  if (!ev.live) return { valid: false, why: `run ${ev.runId} is recorded-lane, not live` };
  if (!(ev.genericMedianTokens > 0)) {
    return { valid: false, why: `run ${ev.runId} generic leg is invalid (median tokens ${ev.genericMedianTokens} — zero-token/provider-dead baseline can never prove benefit)` };
  }
  if (!(ev.profileMedianTokens > 0)) {
    return { valid: false, why: `run ${ev.runId} profile leg is invalid (median tokens ${ev.profileMedianTokens})` };
  }
  if (ev.genericCleanPassAt1 === null || ev.profileCleanPassAt1 === null) {
    return { valid: false, why: `run ${ev.runId} has a provider-dead leg (no judgeable clean rows)` };
  }
  if (!Number.isFinite(ev.profilePassAt1) || !Number.isFinite(ev.genericPassAt1)) {
    return { valid: false, why: `run ${ev.runId} has non-finite pass@1` };
  }
  if (!(ev.profilePassAt1 > ev.genericPassAt1)) {
    return {
      valid: false,
      why: `run ${ev.runId} shows no benefit (${(ev.profilePassAt1 * 100).toFixed(1)}% vs generic ${(ev.genericPassAt1 * 100).toFixed(1)}%)`,
    };
  }
  const when = Date.parse(ev.date);
  if (!Number.isFinite(when)) return { valid: false, why: `run ${ev.runId} has an unparseable date '${ev.date}'` };
  const now = (opts.now ?? new Date()).getTime();
  const ageDays = (now - when) / 86_400_000;
  if (ageDays < -1) return { valid: false, why: `run ${ev.runId} is dated in the future (${ev.date})` };
  if (ageDays > EVIDENCE_FRESHNESS_DAYS) {
    return { valid: false, why: `run ${ev.runId} evidence is stale (${Math.floor(ageDays)}d old, limit ${EVIDENCE_FRESHNESS_DAYS}d)` };
  }
  if (ev.fingerprint && ev.fingerprint !== profileFingerprint(candidate)) {
    return { valid: false, why: `run ${ev.runId} evidence fingerprint ${ev.fingerprint} != current profile fingerprint ${profileFingerprint(candidate)} (config changed since evidence)` };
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
  for (const s of summaries) {
    const generic = s.scores.find((x) => x.profileId === "generic");
    if (!generic) continue;
    for (const score of s.scores) {
      if (score.profileId === "generic") continue;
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
      });
    }
  }
  return out;
}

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
      for (const f of readdirSync(dir).filter((x) => /^bench-.*-summary\.json$/.test(x) && x !== "bench-summary-latest.json").sort()) {
        try {
          const parsed = JSON.parse(readFileSync(join(dir, f), "utf-8")) as BenchSummary;
          if (parsed && typeof parsed.runId === "string" && Array.isArray(parsed.scores)) summaries.push(parsed);
        } catch {
          // Corrupt summary = no evidence from it, never a crash.
        }
      }
    }
  } catch {
    // Unreadable runs dir = no evidence.
  }
  const evidence = evidenceFromSummaries(summaries);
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
  const evidence = (opts.evidence ?? loadProfileEvidence())
    .filter((ev) => ev.profileId === candidate.id)
    .sort((a, b) => b.date.localeCompare(a.date) || b.runId.localeCompare(a.runId));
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
          `profile '${candidate.id}' kept on current valid live evidence: run ${ev.runId} (${ev.taskFamily}, ${ev.date}) ` +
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
        `EXPERIMENTAL override: profile '${candidate.id}' selected without current valid live evidence of benefit` +
        (firstRejection ? ` (latest evidence rejected: ${firstRejection})` : " (no paired live evidence on record)"),
    };
  }
  return {
    ...base,
    profile: genericProfile(),
    selected: "generic",
    experimental: false,
    reason:
      `generic default: profile '${candidate.id}' has no current valid live evidence of benefit over generic` +
      (firstRejection ? ` (latest evidence rejected: ${firstRejection})` : " (no paired live evidence on record)") +
      "; explicit experimental override preserves operator choice",
  };
}

/** Env form of the experimental override (explicit, never implicit). */
export function experimentalOverrideFromEnv(env: Record<string, string | undefined> = process.env): boolean {
  return env.RA_HARNESS_EXPERIMENTAL === "1";
}
