// Full-history secret scan (P10.6b): credential-shaped patterns over
// every reachable git blob, deduped by blob OID, findings aggregated
// by fingerprint across blob versions.
//
// REDACTION LAW: a finding never carries the matched value or any
// substring of it — only pattern class, path(s), commit(s) that
// introduced/changed the blob, line number(s), a length bucket, and a
// truncated one-way fingerprint (sha256, domain-separated, first 12
// hex). Reports built from these findings are safe to print, paste,
// and commit. Suspected-real findings are a director rotation
// decision; this module never rewrites history and never prints
// values. Placeholder/fixture matches are classified with a reason,
// never hidden.
//
// Honest limits: split/obfuscated/encoded secrets, secrets in binary
// or oversized blobs (skipped + counted), non-git copies, and
// host-side (e.g. GitHub) state are outside what this scan can prove.

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

export type SecretClass =
  | "provider-key"
  | "github-token"
  | "aws-access-key"
  | "slack-token"
  | "google-api-key"
  | "nvidia-api-key"
  | "bearer-token"
  | "private-key"
  | "generic-assignment"
  | "url-credentials"
  | "jwt";

export type Classification = "suspected-real" | "fixture-placeholder";

export interface SecretFinding {
  class: SecretClass;
  classification: Classification;
  /** Why a fixture/placeholder was classified so; null if suspected. */
  reason: string | null;
  /** Truncated one-way fingerprint; never reversible to the value. */
  fingerprint: string;
  lengthBucket: string;
  paths: string[];
  /** Commits that introduced/changed a containing blob (capped). */
  commits: string[];
  commitCount: number;
  lines: number[];
  /** Distinct blob versions containing this value. */
  blobCount: number;
}

export interface AllowlistEntry {
  /** Match by fingerprint (preferred: exact value, still redacted). */
  fingerprint?: string;
  /** Match by path substring. */
  pathIncludes?: string;
  class?: SecretClass;
  reason: string;
}

export interface ScanOptions {
  maxBlobBytes?: number;
  allowlist?: AllowlistEntry[];
  /** Injectable git runner for hostile-output tests. */
  git?: (args: string[], input?: string) => { status: number; stdout: Buffer; stderr: string };
}

export interface ScanReport {
  repo: string;
  head: string | null;
  commitsScanned: number;
  blobsScanned: number;
  blobsSkippedBinary: number;
  blobsSkippedOversized: number;
  malformedLines: number;
  emptyHistory: boolean;
  findings: SecretFinding[];
  suspected: number;
  placeholders: number;
  byClass: Record<string, number>;
}

export const DEFAULT_MAX_BLOB_BYTES = 2 * 1024 * 1024;
const COMMIT_LIST_CAP = 10;

export function fingerprint(value: string): string {
  return createHash("sha256").update("ra-secret-scan\0").update(value).digest("hex").slice(0, 12);
}

export function lengthBucket(len: number): string {
  if (len < 16) return "<16";
  if (len < 32) return "16-31";
  if (len < 64) return "32-63";
  if (len < 128) return "64-127";
  return "128+";
}

/** Shannon entropy, bits per character. */
export function entropy(value: string): number {
  if (!value) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / value.length;
    h -= p * Math.log2(p);
  }
  return h;
}

// Word markers match a whole [-_./]-separated segment (or segment
// prefix followed by digits), so a random real key that merely
// contains the letters is not downgraded.
// Strong markers downgrade any class; weak markers (test/mock/…)
// only downgrade generic/bearer/url matches — a provider-shaped
// test-mode key is still a credential and stays suspected.
const STRONG_MARKERS = [
  "example", "placeholder", "dummy", "fake", "redacted", "changeme",
  "wrong", "invalid", "hunter", "plaintext", "lorem", "deadbeef",
  "cafebabe", "qwerty", "letmein", "notareal", "password",
];
const WEAK_MARKERS = ["sample", "your", "insert", "replace", "test", "mock", "stub", "fixture"];
const SUBSTRING_MARKERS = ["xxxxxxxx", "00000000", "1234567890", "abcdefghij", "abcdef", "012345", "example"];

/**
 * Classify a matched value. Returns a reason when the value is
 * recognisably a fixture/placeholder/reference, else null (suspected).
 * The value itself is never returned or logged.
 */
export function placeholderReason(value: string, path: string, cls?: SecretClass): string | null {
  const lower = value.toLowerCase();
  if (value.includes("${") || value.includes("{{")) return "template reference, not a literal";
  if (/process\.env|os\.environ|getenv|env:/i.test(value)) return "environment reference, not a literal";
  if (/^<[^>]+>$/.test(value)) return "angle-bracket placeholder";
  if (/^\*+$/.test(value) || /^\.+$/.test(value)) return "masked placeholder";
  if (/(^|\/)\.env\.example$|\.example$/.test(path)) return "example env file";
  const segments = lower.split(/[-_./]+/).filter(Boolean);
  const specific = cls !== undefined && cls !== "generic-assignment" && cls !== "bearer-token" && cls !== "url-credentials";
  const markers = specific ? STRONG_MARKERS : [...STRONG_MARKERS, ...WEAK_MARKERS];
  for (const marker of markers) {
    if (segments.some((s) => s === marker || s.startsWith(marker))) {
      return `placeholder marker '${marker}'`;
    }
  }
  for (const marker of SUBSTRING_MARKERS) {
    if (lower.includes(marker)) return `placeholder marker '${marker}'`;
  }
  if (/^(.)\1{7,}$/.test(value)) return "single repeated character";
  if (value.length >= 20 && entropy(value) < 3.0) return "low entropy (repeated pattern, not key-shaped)";
  // Shape-only downgrades never apply to provider-shaped classes
  // (an AWS access key id is uppercase-alphanumeric by design).
  if (!specific && /^[a-z]+([-_][a-z]+)+$/.test(value)) return "word-like identifier, not credential-shaped";
  if (!specific && /^[A-Z][A-Z0-9_]+$/.test(value)) return "env-var-name-shaped identifier";
  return null;
}

interface RawMatch {
  class: SecretClass;
  value: string;
  line: number;
  /** Private-key header with no key body after it. */
  headerOnly?: boolean;
}

const PATTERNS: { class: SecretClass; re: RegExp; group?: number }[] = [
  // OpenAI / Anthropic style. Length floor keeps regex literals and
  // prose mentions of the prefix out of the findings.
  { class: "provider-key", re: /\bsk-(?:proj-|ant-api\d+-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g },
  { class: "github-token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/g },
  { class: "github-token", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { class: "aws-access-key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { class: "slack-token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { class: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { class: "nvidia-api-key", re: /\bnvapi-[A-Za-z0-9_-]{20,}\b/g },
  { class: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  // Authorization header bearer tokens (value is group 1).
  { class: "bearer-token", re: /\bBearer\s+([A-Za-z0-9._~+/=-]{16,})/g, group: 1 },
  // scheme://user:password@host — fingerprint covers the password only.
  { class: "url-credentials", re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"]+:([^\s/@'"]{4,})@/gi, group: 1 },
];

const PRIVATE_KEY_HEADER = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g;
const GENERIC_QUOTED =
  /\b(?:api[_-]?key|apikey|access[_-]?key|client[_-]?secret|secret[_-]?key|auth[_-]?token|access[_-]?token|private[_-]?key|password|passwd|secret|token)\b\s*[:=]\s*(["'`])([^"'`\s]{8,})\1/gi;
const GENERIC_ENV =
  /^\s*(?:export\s+)?[A-Z0-9_]*(?:API_KEY|ACCESS_KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY)[A-Z0-9_]*\s*=\s*([^\s#]{12,})\s*$/gm;

export type TextFinding = Omit<SecretFinding, "paths" | "commits" | "commitCount" | "blobCount">;

/**
 * Scan one blob's text. Returns redacted findings (no commits yet).
 * Generic assignments need entropy + length so config prose does not
 * flood the report; provider-shaped patterns are specific enough to
 * report at any entropy, with placeholder classification sorting.
 */
export function scanText(text: string, path: string, allowlist: AllowlistEntry[] = []): TextFinding[] {
  const raw: RawMatch[] = [];
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") lineStarts.push(i + 1);
  const lineOf = (index: number) => {
    let lo = 0, hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= index) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  };

  for (const { class: cls, re, group } of PATTERNS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      raw.push({ class: cls, value: group ? m[group]! : m[0], line: lineOf(m.index) });
    }
  }
  // Private keys: header + base64 body is suspected; a bare header
  // (docs, redaction word-lists, this scanner's own regex) is not.
  PRIVATE_KEY_HEADER.lastIndex = 0;
  for (const m of text.matchAll(PRIVATE_KEY_HEADER)) {
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 4096);
    const body = after.match(/^\s*\n((?:[A-Za-z0-9+/=]{40,}\s*\n?)+)/);
    raw.push({
      class: "private-key",
      value: body ? m[0] + body[1]!.replace(/\s+/g, "") : m[0],
      line: lineOf(m.index),
      headerOnly: !body,
    });
  }
  for (const m of text.matchAll(GENERIC_QUOTED)) {
    const value = m[2]!;
    if (value.length < 12 || entropy(value) < 3.2) continue;
    raw.push({ class: "generic-assignment", value, line: lineOf(m.index) });
  }
  for (const m of text.matchAll(GENERIC_ENV)) {
    const value = m[1]!.replace(/^["']|["']$/g, "");
    if (value.length < 12 || entropy(value) < 3.2) continue;
    raw.push({ class: "generic-assignment", value, line: lineOf(m.index) });
  }

  // A provider-shaped value inside a generic assignment is one secret,
  // not two: drop generic matches overlapping a specific-class match.
  const specific = raw.filter((r) => r.class !== "generic-assignment");
  const kept = raw.filter(
    (r) =>
      r.class !== "generic-assignment" ||
      !specific.some((s) => s.line === r.line && (r.value.includes(s.value) || s.value.includes(r.value))),
  );

  const byKey = new Map<string, TextFinding>();
  for (const r of kept) {
    const fp = fingerprint(r.value);
    const key = `${r.class}:${fp}`;
    const existing = byKey.get(key);
    if (existing) {
      if (!existing.lines.includes(r.line)) existing.lines.push(r.line);
      continue;
    }
    let reason = r.headerOnly
      ? "private-key header only, no key body"
      : placeholderReason(r.value, path, r.class);
    if (!reason) {
      const allowed = allowlist.find(
        (a) =>
          (!a.fingerprint || a.fingerprint === fp) &&
          (!a.pathIncludes || path.includes(a.pathIncludes)) &&
          (!a.class || a.class === r.class) &&
          (a.fingerprint || a.pathIncludes),
      );
      if (allowed) reason = `allowlist: ${allowed.reason}`;
    }
    byKey.set(key, {
      class: r.class,
      classification: reason ? "fixture-placeholder" : "suspected-real",
      reason,
      fingerprint: fp,
      lengthBucket: lengthBucket(r.value.length),
      lines: [r.line],
    });
  }
  return [...byKey.values()];
}

function defaultGit(cwd: string) {
  return (args: string[], input?: string) => {
    const r = spawnSync("git", args, { cwd, input, maxBuffer: 512 * 1024 * 1024 });
    return {
      status: r.status ?? 1,
      stdout: (r.stdout as Buffer) ?? Buffer.alloc(0),
      stderr: r.stderr?.toString("utf8") ?? "",
    };
  };
}

export class SecretScanError extends Error {}

/**
 * Scan all reachable history of the git repo at `cwd`. Blob set from
 * `rev-list --objects --all` (deduped by OID); paths + introducing
 * commits from one `log --raw` pass; contents read once via
 * `cat-file --batch`. Binary and oversized blobs are skipped and
 * counted, never silently ignored.
 */
export function scanHistory(cwd: string, opts: ScanOptions = {}): ScanReport {
  const maxBlobBytes = opts.maxBlobBytes ?? DEFAULT_MAX_BLOB_BYTES;
  const git = opts.git ?? defaultGit(cwd);

  const probe = git(["rev-parse", "--git-dir"]);
  if (probe.status !== 0) {
    throw new SecretScanError(`not a git repository: ${cwd} (Next: pass --cwd DIR pointing at a git checkout)`);
  }
  const headRes = git(["rev-parse", "--short", "HEAD"]);
  const head = headRes.status === 0 ? headRes.stdout.toString("utf8").trim() || null : null;

  const revList = git(["rev-list", "--all"]);
  const commits = revList.stdout.toString("utf8").split("\n").map((s) => s.trim()).filter(Boolean);
  const report: ScanReport = {
    repo: cwd,
    head,
    commitsScanned: commits.length,
    blobsScanned: 0,
    blobsSkippedBinary: 0,
    blobsSkippedOversized: 0,
    malformedLines: 0,
    emptyHistory: commits.length === 0,
    findings: [],
    suspected: 0,
    placeholders: 0,
    byClass: {},
  };
  if (commits.length === 0) return report;

  const blobs = new Map<string, { paths: Set<string>; commits: Set<string> }>();
  const recFor = (oid: string) => {
    let rec = blobs.get(oid);
    if (!rec) {
      rec = { paths: new Set(), commits: new Set() };
      blobs.set(oid, rec);
    }
    return rec;
  };

  // Paths + introducing commits from raw diffs (one pass).
  const rawLog = git(["log", "--all", "--raw", "--no-renames", "--no-abbrev", "--format=C %H"]);
  let currentCommit: string | null = null;
  for (const line of rawLog.stdout.toString("utf8").split("\n")) {
    if (!line) continue;
    const cm = line.match(/^C ([0-9a-f]{40,64})$/);
    if (cm) {
      currentCommit = cm[1]!;
      continue;
    }
    const rm = line.match(/^:\d+ \d+ ([0-9a-f]{40,64}) ([0-9a-f]{40,64}) [A-Z]\t([\s\S]*)$/);
    if (!rm || !currentCommit) {
      report.malformedLines++;
      continue;
    }
    const newOid = rm[2]!;
    if (/^0+$/.test(newOid)) continue; // deletion
    const rec = recFor(newOid);
    rec.paths.add(rm[3]!.replace(/^"|"$/g, ""));
    rec.commits.add(currentCommit);
  }

  // Every reachable object (catches merge-resolution blobs raw diffs
  // miss); batch-check below keeps only blobs and gives sizes, so
  // oversized blobs are never read into memory whole.
  const objects = git(["rev-list", "--objects", "--all"]);
  for (const line of objects.stdout.toString("utf8").split("\n")) {
    if (!line.trim()) continue;
    const m = line.match(/^([0-9a-f]{40,64})(?: ([\s\S]*))?$/);
    if (!m) {
      report.malformedLines++;
      continue;
    }
    const rec = recFor(m[1]!);
    if (m[2]) rec.paths.add(m[2]);
  }

  const oids = [...blobs.keys()];
  const sizes = new Map<string, number>();
  if (oids.length) {
    const check = git(["cat-file", "--batch-check"], oids.join("\n") + "\n");
    for (const line of check.stdout.toString("utf8").split("\n")) {
      if (!line.trim()) continue;
      const m = line.match(/^([0-9a-f]{40,64}) (\w+) (\d+)$/);
      if (!m) {
        if (!/ missing$/.test(line)) report.malformedLines++;
        continue;
      }
      if (m[2] === "blob") sizes.set(m[1]!, Number(m[3]));
    }
  }

  const toRead = [...sizes.keys()].filter((oid) => {
    if (sizes.get(oid)! > maxBlobBytes) {
      report.blobsSkippedOversized++;
      return false;
    }
    return true;
  });

  // Aggregate by class+fingerprint across blob versions.
  const aggregated = new Map<string, SecretFinding & { _paths: Set<string>; _commits: Set<string>; _lines: Set<number> }>();
  if (toRead.length) {
    const batch = git(["cat-file", "--batch"], toRead.join("\n") + "\n");
    const buf = batch.stdout;
    let offset = 0;
    const seen = new Set<string>();
    while (offset < buf.length) {
      const nl = buf.indexOf(0x0a, offset);
      if (nl < 0) {
        report.malformedLines++;
        break;
      }
      const header = buf.subarray(offset, nl).toString("utf8");
      const m = header.match(/^([0-9a-f]{40,64}) blob (\d+)$/);
      if (!m) {
        report.malformedLines++;
        break; // stream desync: stop rather than guess at contents
      }
      const oid = m[1]!;
      const size = Number(m[2]);
      const start = nl + 1;
      const content = buf.subarray(start, start + size);
      offset = start + size + 1; // trailing LF after contents
      if (content.length !== size || !blobs.has(oid)) {
        report.malformedLines++;
        continue;
      }
      seen.add(oid);
      const rec = blobs.get(oid)!;
      const path = [...rec.paths].sort()[0] ?? "";
      if (content.subarray(0, 8000).includes(0)) {
        report.blobsSkippedBinary++;
        continue;
      }
      report.blobsScanned++;
      for (const f of scanText(content.toString("utf8"), path, opts.allowlist ?? [])) {
        const key = `${f.class}:${f.fingerprint}`;
        let agg = aggregated.get(key);
        if (!agg) {
          agg = {
            ...f,
            paths: [],
            commits: [],
            commitCount: 0,
            blobCount: 0,
            _paths: new Set(),
            _commits: new Set(),
            _lines: new Set(),
          };
          aggregated.set(key, agg);
        }
        // Suspected in any version wins over placeholder in another.
        if (f.classification === "suspected-real") {
          agg.classification = "suspected-real";
          agg.reason = null;
        }
        agg.blobCount++;
        for (const p of rec.paths) agg._paths.add(p);
        for (const c of rec.commits) agg._commits.add(c);
        for (const l of f.lines) agg._lines.add(l);
      }
    }
    for (const oid of toRead) if (!seen.has(oid)) report.malformedLines++;
  }

  report.findings = [...aggregated.values()].map(({ _paths, _commits, _lines, ...f }) => {
    const commitList = [..._commits].sort();
    return {
      ...f,
      paths: [..._paths].sort(),
      commits: commitList.slice(0, COMMIT_LIST_CAP).map((c) => c.slice(0, 7)),
      commitCount: commitList.length,
      lines: [..._lines].sort((a, b) => a - b),
    };
  });
  report.findings.sort((a, b) =>
    a.classification === b.classification
      ? a.class.localeCompare(b.class) || a.fingerprint.localeCompare(b.fingerprint)
      : a.classification === "suspected-real"
        ? -1
        : 1,
  );
  report.suspected = report.findings.filter((f) => f.classification === "suspected-real").length;
  report.placeholders = report.findings.length - report.suspected;
  for (const f of report.findings) report.byClass[f.class] = (report.byClass[f.class] ?? 0) + 1;
  return report;
}


/** W1-m render bounds (PROVISIONAL, 2026-12-22): fields echoed whole
 *  flooded this render (see docs/assets/w1m-report-render-bounds.txt).
 *  Identifier 512 / prose 2,048 / rows 1,000 / list 100 mirror prior
 *  render slices; truncation/omission named, normal output
 *  byte-identical, already-marked text un-re-truncated. */
export const SCAN_RENDER_ID_MAX_CHARS = 512;
export const SCAN_RENDER_PROSE_MAX_CHARS = 2_048;
export const SCAN_RENDER_MAX_ROWS = 1_000;
export const SCAN_RENDER_MAX_LIST = 100;
const SCAN_TRUNC_RE = /… \[[^\]]*truncated[^\]]*\]$/;
function boundScanText(text: unknown, cap: number, what: string): string {
  const s = typeof text === "string" ? text : String(text ?? "");
  if (s.length <= cap) return s;
  if (s.length <= cap + 160 && SCAN_TRUNC_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${what} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}

/** Human report. Redacted by construction: findings carry no values. */
export function formatScanReport(report: ScanReport): string {
  const findings = Array.isArray(report?.findings) ? report.findings : [];
  const byClass = report?.byClass && typeof report.byClass === "object" ? Object.entries(report.byClass) : [];
  const lines: string[] = [];
  lines.push(`secret scan (full history, redacted): ${boundScanText(report?.repo, SCAN_RENDER_PROSE_MAX_CHARS, "repo")}`);
  lines.push(
    `head ${report?.head == null ? "(none)" : boundScanText(report.head, SCAN_RENDER_ID_MAX_CHARS, "head")} · commits ${report?.commitsScanned} · blobs scanned ${report?.blobsScanned}` +
      ` · skipped binary ${report?.blobsSkippedBinary} · skipped oversized ${report?.blobsSkippedOversized}` +
      (report?.malformedLines ? ` · malformed git lines ${report.malformedLines}` : ""),
  );
  if (report?.emptyHistory) lines.push("empty history: no commits reachable, nothing to scan");
  lines.push(
    `findings ${findings.length}: suspected-real ${report?.suspected} · fixture/placeholder ${report?.placeholders}` +
      (byClass.length
        ? ` · by class ${byClass.slice(0, SCAN_RENDER_MAX_LIST).map(([k, v]) => `${boundScanText(k, SCAN_RENDER_ID_MAX_CHARS, "class")}=${v}`).join(" ")}${byClass.length > SCAN_RENDER_MAX_LIST ? ` … ${byClass.length - SCAN_RENDER_MAX_LIST} more class(es) omitted in render (${SCAN_RENDER_MAX_LIST}-item cap)` : ""}`
        : ""),
  );
  const list = (vals: unknown, cap: number, what: string) => {
    const arr = Array.isArray(vals) ? vals : [];
    const shown = arr.slice(0, SCAN_RENDER_MAX_LIST).map((v) => boundScanText(v, cap, what)).join(",");
    return arr.length > SCAN_RENDER_MAX_LIST ? `${shown},…${arr.length - SCAN_RENDER_MAX_LIST} more ${what}(s) omitted in render (${SCAN_RENDER_MAX_LIST}-item cap)` : shown;
  };
  for (const f of findings.slice(0, SCAN_RENDER_MAX_ROWS)) {
    const commits = Array.isArray(f?.commits) ? f.commits : [];
    lines.push(
      `  [${boundScanText(f?.classification, SCAN_RENDER_ID_MAX_CHARS, "classification")}] ${boundScanText(f?.class, SCAN_RENDER_ID_MAX_CHARS, "class")} fp=${boundScanText(f?.fingerprint, SCAN_RENDER_ID_MAX_CHARS, "fingerprint")} len=${boundScanText(f?.lengthBucket, SCAN_RENDER_ID_MAX_CHARS, "length bucket")}` +
        ` ${list(f?.paths, SCAN_RENDER_PROSE_MAX_CHARS, "path")}:${list(f?.lines, SCAN_RENDER_ID_MAX_CHARS, "line")}` +
        ` commits=${commits.length ? list(commits, SCAN_RENDER_ID_MAX_CHARS, "commit") : "(unknown)"}` +
        `${typeof f?.commitCount === "number" && f.commitCount > Math.min(commits.length, SCAN_RENDER_MAX_LIST) ? ` (+${f.commitCount - Math.min(commits.length, SCAN_RENDER_MAX_LIST)} more)` : ""}` +
        ` blobs=${f?.blobCount}` +
        (f?.reason ? ` — ${boundScanText(f.reason, SCAN_RENDER_PROSE_MAX_CHARS, "reason")}` : ""),
    );
  }
  if (findings.length > SCAN_RENDER_MAX_ROWS) lines.push(`  … ${findings.length - SCAN_RENDER_MAX_ROWS} more finding row(s) omitted in render (${SCAN_RENDER_MAX_ROWS}-row cap)`);
  if ((report?.suspected ?? 0) > 0) {
    lines.push(
      "suspected-real findings need director rotation via the provider dashboard; values are never printed and history is never rewritten by this tool.",
    );
  }
  lines.push(
    "limits: split/obfuscated/encoded secrets, binary/oversized blobs (counted above), non-git copies, and host-side state are not proven clean by this scan.",
  );
  return lines.join("\n");
}
