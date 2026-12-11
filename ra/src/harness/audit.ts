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
//
// Scope discipline: staleness is judged only for profiles carrying
// live evidence (or a live-eval claim). The matrix holds 118
// profiles; one gateway serves a subset, and flagging every
// unserved profile would drown the signal. Fresh, served profiles
// stay silent. Findings exit 1, mirroring defaults-diff.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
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
}

export type AuditFindingKind =
  | "stale-evidence"
  | "evidence-missing"
  | "superseded-id"
  | "not-served"
  | "unmapped-served";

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
}

/** PROVISIONAL: live evidence older than this is stale (meta-watch 2026-12-11). */
export const DEFAULT_MAX_AGE_DAYS = 14;

/**
 * Collect per-profile live evidence from bench summaries in a runs
 * directory. Only `live: true` summaries count; recorded lanes are
 * never evidence. The `generic` control is not a profile.
 */
export function collectLiveEvidence(runsDir: string): Map<string, ProfileEvidence> {
  const out = new Map<string, ProfileEvidence>();
  if (!existsSync(runsDir)) return out;
  for (const name of readdirSync(runsDir)) {
    if (!name.endsWith("-summary.json")) continue;
    let summary: { live?: unknown; date?: unknown; scores?: unknown };
    try {
      summary = JSON.parse(readFileSync(join(runsDir, name), "utf8"));
    } catch {
      continue; // unreadable summary is not evidence; never guessed at
    }
    if (summary.live !== true || typeof summary.date !== "string") continue;
    if (!Array.isArray(summary.scores)) continue;
    for (const score of summary.scores) {
      const profileId = (score as { profileId?: unknown }).profileId;
      if (typeof profileId !== "string" || profileId === "generic") continue;
      const prev = out.get(profileId);
      if (!prev) {
        out.set(profileId, { profileId, latestLiveDate: summary.date, runs: 1 });
      } else {
        prev.runs++;
        if (summary.date > prev.latestLiveDate) prev.latestLiveDate = summary.date;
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
  const m = bareId.match(/^(.*?)(\d+(?:\.\d+)*)/);
  if (!m || !m[1]) return null;
  return { stem: m[1], version: m[2]!.split(".").map(Number) };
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
}

export function auditHarness(input: AuditInput): AuditReport {
  const profiles = input.profiles ?? listHarnessProfiles();
  const maxAgeDays = input.maxAgeDays ?? DEFAULT_MAX_AGE_DAYS;
  const now = input.now ?? new Date();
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

  // Served-id checks.
  let servedChecked: number | null = null;
  if (input.servedIds) {
    servedChecked = input.servedIds.length;
    const servedProfileIds = new Set<string>();
    for (const servedId of input.servedIds) {
      const { profile, source } = resolveHarnessDetailed(servedId, profiles);
      if (source === "inferred") {
        findings.push({
          kind: "unmapped-served",
          subject: servedId,
          detail: `served id resolves only by inference (${profile.family}/${profile.tier}) — add a profile or a named exclusion`,
        });
      } else {
        servedProfileIds.add(profile.id);
      }
    }
    for (const p of audited) {
      if (servedProfileIds.has(p.id)) continue;
      const own = stemVersion(p.id);
      const newer = own
        ? input.servedIds.find((sid) => {
            const sv = stemVersion(sid.includes("/") ? sid.slice(sid.lastIndexOf("/") + 1) : sid);
            return sv && sv.stem === own.stem && versionGreater(sv.version, own.version);
          })
        : undefined;
      if (newer) {
        findings.push({
          kind: "superseded-id",
          subject: p.id,
          detail: `gateway serves ${newer} and no served id resolves to this profile — evidence may describe superseded weights`,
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
  return {
    ok: findings.length === 0,
    maxAgeDays,
    auditedProfiles: audited.length,
    servedChecked,
    findings,
  };
}

export function formatAuditReport(r: AuditReport): string {
  const lines: string[] = [
    `harness audit: ${r.auditedProfiles} evidence-bearing profiles, evidence cap ${r.maxAgeDays}d` +
      (r.servedChecked == null
        ? ", served-id checks skipped (no --served-file/--provider)"
        : `, ${r.servedChecked} served ids checked`),
  ];
  if (r.ok) {
    lines.push("clean — every evidence-bearing profile is fresh and served");
  } else {
    for (const f of r.findings) lines.push(`  ${f.kind} ${f.subject}: ${f.detail}`);
    lines.push(`${r.findings.length} finding(s) — re-bench, re-map, or retire each named profile`);
  }
  return lines.join("\n");
}
