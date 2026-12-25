// Profile-staleness audit (P4 meta-watch 2026-12-10, shipped 2026-12-11).
//
// Claude Code's harness-audit finds agent code written for older
// models; December 2026 added the sharper edge — vendors retire
// model ids on a schedule (Copilot six models Dec 14, Codex dropped
// GPT-5.6 Sol/Terra Dec 2), so a profile tuned against a retired
// or superseded id is silently worthless. This audit names every
// evidence-bearing profile whose model moved under it:
//
//   stale-evidence   latest live bench summary older than the age cap
//   evidence-missing profile claims live-eval but no live summary exists
//   superseded-id    gateway serves a newer version of the profile's
//                    stem and no served id resolves to the profile
//   not-served       profile has live evidence but the gateway no
//                    longer serves any id resolving to it (retirement)
//   unmapped-served  a served id resolves only by inference (no
//                    exact/alias profile) — named, never silently bound
//   floating-alias   evidence-bearing profile keyed to an alias known
//                    to move under its id (DeepSeek swapped the
//                    checkpoint behind `deepseek-flash` 2026-12-14,
//                    vendor numbers) — evidence may describe other
//                    weights than the id serves today
//   checkpoint-moved pinned dated checkpoint differs from the tag on
//                    the latest live evidence or on a served id
//                    resolving to the profile
//   removal-passed   vendor-scheduled removal date is today or past
//                    — the lane is dead, a finding, not a warning
//   removal-date-invalid catalog removal date is not a real
//                    calendar day — named, never silently ignored
//
// A removal still ahead but inside the warn window is a WARNING
// (removalWarnings, like known-floating aliases without evidence):
// named with model + date + successor while there is still lead
// time to move, without failing the audit a month early. It
// escalates to removal-passed on the date itself. Removal checks
// run for every profile carrying a removal annotation, evidence
// or not: the annotation is explicit catalog fact (only annotated
// profiles can fire, so no signal drowning) and a dead lane breaks
// routing whether or not it was ever benched.
//
// Known-floating profiles without live evidence and audited profiles
// whose checkpoint is unknown are named in the report (warnings /
// unknown list), never silently dropped and never invented.
//
// Scope discipline: staleness is judged only for profiles carrying
// live evidence (or a live-eval claim). The matrix holds 119
// profiles; one gateway serves a subset, and flagging every
// unserved profile would drown the signal. Fresh, served profiles
// stay silent. Findings exit 1, mirroring defaults-diff.

import { existsSync } from "node:fs";
import { scanDirBounded } from "../server/bounded-dir.ts";
import { readJsonFileBounded } from "../server/bounded-json.ts";
import { join } from "node:path";
import {
  checkpointTagFromModelId,
  isCheckpointTag,
  isRemovalDate,
  listHarnessProfiles,
  resolveHarnessDetailed,
  type HarnessProfile,
} from "./matrix.ts";

export interface ProfileEvidence {
  profileId: string;
  /** Latest live bench summary date (YYYY-MM-DD). */
  latestLiveDate: string;
  /** Live summaries naming this profile. */
  runs: number;
  /** Checkpoint tag stamped on the latest live summary, when reported. */
  checkpoint?: string;
}

export type AuditFindingKind =
  | "stale-evidence"
  | "evidence-missing"
  | "superseded-id"
  | "not-served"
  | "unmapped-served"
  | "floating-alias"
  | "checkpoint-moved"
  | "removal-scheduled"
  | "removal-passed"
  | "removal-date-invalid";

export interface AuditFinding {
  kind: AuditFindingKind;
  /** Profile id, or the served id for unmapped-served. */
  subject: string;
  detail: string;
}

export interface AuditReport {
  ok: boolean;
  maxAgeDays: number;
  /** Profiles carrying live evidence or a live-eval claim. */
  auditedProfiles: number;
  /** Served ids checked, or null when no served list was supplied. */
  servedChecked: number | null;
  findings: AuditFinding[];
  /** Removals inside the warn window (kind removal-scheduled); warnings, not findings — exit stays 0. */
  removalWarnings: AuditFinding[];
  removalWarnDays: number;
  /** Profiles known-floating (named even without live evidence). */
  floatingAliases: string[];
  /** Audited profiles with no checkpoint pin/floating mark — unknown, named. */
  checkpointUnknown: string[];
}

/** PROVISIONAL: live evidence older than this is stale (meta-watch 2026-12-11). */
export const DEFAULT_MAX_AGE_DAYS = 14;

/** PROVISIONAL (W1-m residual): bench summary read cap. */
export const AUDIT_SUMMARY_MAX_BYTES = 8 * 1024 * 1024;

/** PROVISIONAL (W1-m residual): runs-dir entries scanned (real ~104).
 * Past this the latest live run could hide past the cap, so the audit
 * refuses by name instead of reporting stale/absent from a subset. */
export const AUDIT_RUNS_SCAN_MAX = 4096;

/** PROVISIONAL (W1-m audit entry bounds, 2026-12-25): served-id list
 * cap (real gateways serve hundreds). Past this the audit refuses by
 * name instead of minting a finding per id from an unbounded list
 * (probe: 200k ids -> 200k findings, 31 MB JSON). Mirrors the
 * runs-scan refusal: never audit a silent subset. */
export const AUDIT_SERVED_MAX = 8192;

/** PROVISIONAL (W1-m audit entry bounds): served-id echo cap in
 * findings/JSON; longer ids are named truncated, never echoed whole
 * (probe: one 1 MB id became a 1 MB subject). Mirrors render id cap. */
export const AUDIT_SERVED_ID_MAX_CHARS = 512;

export class AuditError extends Error {
  constructor(message: string) { super(message); this.name = "AuditError"; }
}

/** PROVISIONAL: warn this many days before a scheduled removal (meta-watch 2026-12-13). */
export const DEFAULT_REMOVAL_WARN_DAYS = 30;

/**
 * Collect per-profile live evidence from bench summaries in a runs
 * directory. Only `live: true` summaries count; recorded lanes are
 * never evidence. The `generic` control is not a profile.
 */
export function collectLiveEvidence(runsDir: string): Map<string, ProfileEvidence> {
  const out = new Map<string, ProfileEvidence>();
  if (!existsSync(runsDir)) return out;
  const names: string[] = [];
  const scan = scanDirBounded(runsDir, AUDIT_RUNS_SCAN_MAX, (x) => {
    if (x.endsWith("-summary.json")) names.push(x);
  });
  if (scan.truncated) throw new AuditError(`bench runs dir ${runsDir} has more than ${AUDIT_RUNS_SCAN_MAX} entries — refusing to audit live evidence from a partial scan; prune/archive old runs`);
  for (const name of names.sort()) {
    // W1-m residual: stat-first cap; oversize/fifo/corrupt summary
    // is not evidence, never guessed at (PROVISIONAL cap).
    const bounded = readJsonFileBounded(join(runsDir, name), AUDIT_SUMMARY_MAX_BYTES);
    if (!bounded.ok) continue;
    const summary = bounded.value as { live?: unknown; date?: unknown; scores?: unknown; checkpoint?: unknown };
    // Only a real YYYY-MM-DD day is evidence: an unreadable date
    // previously flowed into the age check as NaN and read as fresh.
    if (summary.live !== true || !isRemovalDate(summary.date)) continue;
    if (!Array.isArray(summary.scores)) continue;
    for (const score of summary.scores) {
      const profileId = (score as { profileId?: unknown }).profileId;
      if (typeof profileId !== "string" || profileId === "generic") continue;
      // Only a well-formed dated tag counts; a malformed stamp is
      // not evidence and is never guessed at.
      const checkpoint = isCheckpointTag(summary.checkpoint) ? summary.checkpoint : undefined;
      const prev = out.get(profileId);
      if (!prev) {
        out.set(profileId, {
          profileId,
          latestLiveDate: summary.date,
          runs: 1,
          ...(checkpoint ? { checkpoint } : {}),
        });
      } else {
        prev.runs++;
        if (summary.date > prev.latestLiveDate) {
          // Newer evidence supersedes: its stamp (or absence = unknown)
          // replaces the older one, never carried forward silently.
          prev.latestLiveDate = summary.date;
          if (checkpoint) prev.checkpoint = checkpoint;
          else delete prev.checkpoint;
        } else if (summary.date === prev.latestLiveDate && checkpoint) {
          prev.checkpoint = checkpoint;
        }
      }
    }
  }
  return out;
}

interface StemVersion {
  stem: string;
  version: number[];
}

/** Split a bare model id into stem + first dotted version run. */
export function stemVersion(bareId: string): StemVersion | null {
  if (typeof bareId !== "string") return null;
  const m = bareId.match(/^(.*?)(\d+(?:\.\d+)*)/);
  if (!m || !m[1]) return null;
  const parts = m[2]!.split(".");
  // W1-m entry bounds: a 400-digit component parses to Infinity and
  // a 100k-part version is junk, not a version — refuse (null)
  // instead of letting Infinity win every superseded comparison.
  if (parts.length > 8 || parts.some((p) => p.length > 15)) return null;
  return { stem: m[1], version: parts.map(Number) };
}

function versionGreater(a: number[], b: number[]): boolean {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

export interface AuditInput {
  profiles?: HarnessProfile[];
  evidence: Map<string, ProfileEvidence>;
  /** Bare or provider-prefixed served ids; omit to skip served checks. */
  servedIds?: string[] | null;
  now?: Date;
  maxAgeDays?: number;
  /** Warn window before a scheduled removal; negative = no warnings, findings still fire. */
  removalWarnDays?: number;
}

export function auditHarness(input: AuditInput): AuditReport {
  const profiles = input.profiles ?? listHarnessProfiles();
  // W1-m entry bounds: NaN/Infinity maxAgeDays made `ageDays > cap`
  // always false — stale evidence silently read clean. Mirror the
  // removalWarnDays guard; negative clamps to 0 (CLI refuses it).
  const maxAgeDays =
    input.maxAgeDays != null && Number.isFinite(input.maxAgeDays)
      ? Math.max(0, Math.floor(input.maxAgeDays))
      : DEFAULT_MAX_AGE_DAYS;
  const removalWarnDays =
    input.removalWarnDays != null && Number.isFinite(input.removalWarnDays)
      ? Math.floor(input.removalWarnDays)
      : DEFAULT_REMOVAL_WARN_DAYS;
  const removalWarnings: AuditFinding[] = [];
  const now = input.now ?? new Date();
  // An invalid clock NaNs every age/removal comparison into silence.
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new AuditError("harness audit: `now` is not a valid date — refusing to audit against an unreadable clock");
  }
  const findings: AuditFinding[] = [];

  const audited = profiles.filter(
    (p) => input.evidence.has(p.id) || p.evalStatus === "live-eval",
  );

  // Evidence age / presence.
  for (const p of audited) {
    const ev = input.evidence.get(p.id);
    if (!ev) {
      findings.push({
        kind: "evidence-missing",
        subject: p.id,
        detail: `evalStatus is live-eval but no live bench summary names this profile`,
      });
      continue;
    }
    if (!isRemovalDate(ev.latestLiveDate)) {
      // Unreadable evidence date is named, never silently fresh
      // (NaN age previously passed every cap).
      findings.push({
        kind: "stale-evidence",
        subject: p.id,
        detail: `latest live evidence date ${boundAuditRender(ev.latestLiveDate, "evidence date", AUDIT_SERVED_ID_MAX_CHARS)} is not a real calendar date (YYYY-MM-DD) — freshness cannot be proven; re-bench or fix the summary`,
      });
      continue;
    }
    const ageDays = Math.floor(
      (now.getTime() - Date.parse(`${ev.latestLiveDate}T00:00:00Z`)) / 86_400_000,
    );
    if (ageDays > maxAgeDays) {
      findings.push({
        kind: "stale-evidence",
        subject: p.id,
        detail: `latest live evidence ${ev.latestLiveDate} is ${ageDays}d old (cap ${maxAgeDays}d, ${ev.runs} live runs)`,
      });
    }
  }

  // Checkpoint pinning (meta-watch 2026-12-16).
  const floatingAliases = profiles.filter((p) => p.checkpoint?.floating).map((p) => p.id);
  const checkpointUnknown = audited
    .filter((p) => !p.checkpoint?.tag && !p.checkpoint?.floating)
    .map((p) => p.id);
  for (const p of audited) {
    if (p.checkpoint?.floating) {
      findings.push({
        kind: "floating-alias",
        subject: p.id,
        detail: `known-floating alias${p.checkpoint.note ? ` (${p.checkpoint.note})` : ""} — live evidence may describe a checkpoint the id no longer serves; pin a dated checkpoint or re-bench`,
      });
    }
    const evCheckpoint = input.evidence.get(p.id)?.checkpoint;
    if (p.checkpoint?.tag && evCheckpoint && evCheckpoint !== p.checkpoint.tag) {
      findings.push({
        kind: "checkpoint-moved",
        subject: p.id,
        detail: `pinned checkpoint ${p.checkpoint.tag} but latest live evidence is stamped ${evCheckpoint} — evidence describes different weights than the pin`,
      });
    }
  }

  // Scheduled-removal watcher (meta-watch 2026-12-13).
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  for (const p of profiles) {
    if (!p.removal) continue;
    const { date, successor, note } = p.removal;
    if (!isRemovalDate(date)) {
      findings.push({
        kind: "removal-date-invalid",
        subject: p.id,
        detail: `catalog removal date ${JSON.stringify(date)} is not a real calendar date (YYYY-MM-DD) — fix the catalog entry; an unreadable removal date is never treated as no removal`,
      });
      continue;
    }
    const daysUntil = Math.round((Date.parse(`${date}T00:00:00Z`) - todayUtc) / 86_400_000);
    if (daysUntil > removalWarnDays) continue; // far future: silent
    let successorText: string;
    if (!successor) {
      successorText = "no successor recorded — record the successor lane";
    } else if (successor === p.id) {
      successorText = `successor ${successor} is the profile itself — not a successor lane`;
    } else {
      const resolved = resolveHarnessDetailed(successor, profiles);
      successorText =
        resolved.source !== "inferred" && resolved.profile.id !== p.id
          ? `move to successor lane ${resolved.profile.id}`
          : `successor ${successor} does not resolve to any catalog profile — record a real successor lane`;
    }
    const provenance = note ? ` (${note})` : "";
    if (daysUntil <= 0) {
      findings.push({
        kind: "removal-passed",
        subject: p.id,
        detail: `scheduled removal ${date} ${daysUntil === 0 ? "is today" : `passed ${-daysUntil}d ago`}${provenance} — this lane is dead or dying; ${successorText}`,
      });
    } else {
      removalWarnings.push({
        kind: "removal-scheduled",
        subject: p.id,
        detail: `scheduled removal ${date} in ${daysUntil}d${provenance} — ${successorText} before the date`,
      });
    }
  }

  // Served-id checks.
  let servedChecked: number | null = null;
  if (input.servedIds) {
    // W1-m entry bounds: refuse an unbounded/non-string served list
    // by name (non-strings crashed inside the resolver); duplicates
    // are one served id, not one finding each.
    if (!Array.isArray(input.servedIds)) {
      throw new AuditError("harness audit: servedIds must be a list of model ids");
    }
    if (input.servedIds.length > AUDIT_SERVED_MAX) {
      throw new AuditError(`harness audit: ${input.servedIds.length} served ids exceeds the ${AUDIT_SERVED_MAX}-id cap — refusing to audit from an unbounded list; prune the served file`);
    }
    const servedIds = [...new Set(input.servedIds)];
    for (const [i, sid] of servedIds.entries()) {
      if (typeof sid !== "string") {
        throw new AuditError(`harness audit: servedIds[${i}] is not a model id string`);
      }
    }
    servedChecked = servedIds.length;
    const servedProfileIds = new Set<string>();
    for (const servedId of servedIds) {
      const { profile, source } = resolveHarnessDetailed(servedId, profiles);
      if (source === "inferred") {
        findings.push({
          kind: "unmapped-served",
          subject: boundAuditRender(servedId, "served id", AUDIT_SERVED_ID_MAX_CHARS),
          detail: `served id resolves only by inference (${profile.family}/${profile.tier}) — add a profile or a named exclusion`,
        });
      } else {
        servedProfileIds.add(profile.id);
        const servedTag = checkpointTagFromModelId(servedId);
        if (profile.checkpoint?.tag && servedTag && servedTag !== profile.checkpoint.tag) {
          findings.push({
            kind: "checkpoint-moved",
            subject: profile.id,
            detail: `pinned checkpoint ${profile.checkpoint.tag} but served id ${boundAuditRender(servedId, "served id", AUDIT_SERVED_ID_MAX_CHARS)} carries checkpoint ${servedTag} — the alias moved under the pin`,
          });
        }
      }
    }
    for (const p of audited) {
      if (servedProfileIds.has(p.id)) continue;
      const own = stemVersion(p.id);
      const newer = own
        ? servedIds.find((sid) => {
            const sv = stemVersion(sid.includes("/") ? sid.slice(sid.lastIndexOf("/") + 1) : sid);
            return sv && sv.stem === own.stem && versionGreater(sv.version, own.version);
          })
        : undefined;
      if (newer) {
        findings.push({
          kind: "superseded-id",
          subject: p.id,
          detail: `gateway serves ${boundAuditRender(newer, "served id", AUDIT_SERVED_ID_MAX_CHARS)} and no served id resolves to this profile — evidence may describe superseded weights`,
        });
      } else if (input.evidence.has(p.id)) {
        findings.push({
          kind: "not-served",
          subject: p.id,
          detail: `has live evidence (${input.evidence.get(p.id)!.latestLiveDate}) but no served id resolves to this profile — retired or moved gateway`,
        });
      }
    }
  }

  findings.sort((a, b) => a.subject.localeCompare(b.subject) || a.kind.localeCompare(b.kind));
  removalWarnings.sort((a, b) => a.subject.localeCompare(b.subject));
  return {
    ok: findings.length === 0,
    maxAgeDays,
    removalWarnings,
    removalWarnDays,
    auditedProfiles: audited.length,
    servedChecked,
    findings,
    floatingAliases,
    checkpointUnknown,
  };
}


/** W1-m harness render bounds (PROVISIONAL, 2026-12-22): formatAuditReport
 * echoed ids/prose/lists whole, rows uncapped — hostile inputs
 * rendered multi-MB (see docs/assets/w1m-harness-render-bounds.txt).
 * Identifier 512 / prose 2,048 / rows 1,000 / list 100 mirror prior
 * W1-m render slices; truncation/omission named, normal output
 * byte-identical, already-marked text un-re-truncated, hostile
 * shapes render instead of throwing. */
export const AUDIT_RENDER_ID_MAX_CHARS = 512;
export const AUDIT_RENDER_PROSE_MAX_CHARS = 2_048;
export const AUDIT_RENDER_ROWS_MAX = 1_000;
export const AUDIT_RENDER_LIST_MAX = 100;
const AUDIT_RENDER_TRUNCATED_RE = /… \[[^\]]* truncated in render: \d+ chars exceeds the \d+-char cap\]$/;
function boundAuditRender(text: unknown, label: string, cap: number): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  if (s.length <= cap || AUDIT_RENDER_TRUNCATED_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${label} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
function auditRenderArr(v: unknown): any[] { return Array.isArray(v) ? v : []; }

export function formatAuditReport(r: AuditReport): string {
  const a: any = r ?? {};
  const findings = auditRenderArr(a.findings);
  const removalWarnings = auditRenderArr(a.removalWarnings);
  const floatingAliases = auditRenderArr(a.floatingAliases);
  const checkpointUnknown = auditRenderArr(a.checkpointUnknown);
  const id = (t: unknown, l: string) => boundAuditRender(t, l, AUDIT_RENDER_ID_MAX_CHARS);
  const prose = (t: unknown, l: string) => boundAuditRender(t, l, AUDIT_RENDER_PROSE_MAX_CHARS);
  const lines: string[] = [
    `harness audit: ${id(a.auditedProfiles, "audited profiles")} evidence-bearing profiles, evidence cap ${id(a.maxAgeDays, "evidence cap")}d` +
      (a.servedChecked == null
        ? ", served-id checks skipped (no --served-file/--provider)"
        : `, ${id(a.servedChecked, "served ids")} served ids checked`),
  ];
  if (a.ok) {
    lines.push("clean — every evidence-bearing profile is fresh and served");
  } else {
    for (const f of findings.slice(0, AUDIT_RENDER_ROWS_MAX)) lines.push(`  ${id(f?.kind, "finding kind")} ${id(f?.subject, "finding subject")}: ${prose(f?.detail, "finding detail")}`);
    if (findings.length > AUDIT_RENDER_ROWS_MAX) lines.push(`  ${findings.length - AUDIT_RENDER_ROWS_MAX} more finding(s) omitted in render (${AUDIT_RENDER_ROWS_MAX}-row cap)`);
    lines.push(`${findings.length} finding(s) — re-bench, re-map, or retire each named profile`);
  }
  for (const w of removalWarnings.slice(0, AUDIT_RENDER_ROWS_MAX)) {
    lines.push(`  warning ${id(w?.kind, "warning kind")} ${id(w?.subject, "warning subject")}: ${prose(w?.detail, "warning detail")}`);
  }
  if (removalWarnings.length > AUDIT_RENDER_ROWS_MAX) lines.push(`  ${removalWarnings.length - AUDIT_RENDER_ROWS_MAX} more removal warning(s) omitted in render (${AUDIT_RENDER_ROWS_MAX}-row cap)`);
  const findingSubjects = new Set(findings.filter((f) => f?.kind === "floating-alias").map((f) => f.subject));
  const floatingShown = floatingAliases.filter((x) => !findingSubjects.has(x));
  for (const fid of floatingShown.slice(0, AUDIT_RENDER_ROWS_MAX)) {
    lines.push(`  warning floating-alias ${id(fid, "floating alias")}: known-floating alias, no live evidence yet — pin a dated checkpoint before tuning against it`);
  }
  if (floatingShown.length > AUDIT_RENDER_ROWS_MAX) lines.push(`  ${floatingShown.length - AUDIT_RENDER_ROWS_MAX} more floating alias warning(s) omitted in render (${AUDIT_RENDER_ROWS_MAX}-row cap)`);
  if (checkpointUnknown.length) {
    const named = checkpointUnknown.slice(0, 12).map((x) => id(x, "checkpoint-unknown profile")).join(", ");
    const more = checkpointUnknown.length > 12 ? ` (+${checkpointUnknown.length - 12} more)` : "";
    lines.push(`  checkpoint unknown for ${checkpointUnknown.length} audited profile(s): ${named}${more} — unknown, not assumed pinned`);
  }
  return lines.join("\n");
}
