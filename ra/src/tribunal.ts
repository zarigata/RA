// tribunal.ts — quality tribunal (P7 M5, directive §9).
//
// Completion is judged by INDEPENDENT reviewer roles, never by the
// builder: deterministic evidence first (L0 Scarab tools), model review
// selective (L1/L3 per config, budget-gated at the M2 gateway choke
// point). Roles:
//
//   code      correctness / maintainability / complexity / security
//             heuristics over the run's diff (conflict markers and
//             debugger statements block; smell signals warn).
//   testing   runs the configured verification command (or consumes
//             the runtime's independent-verification result), checks
//             acceptance-criteria evidence, and enforces the
//             test-weakening guard: agents may not weaken tests to
//             pass — removed/loosened assertions block completion
//             unless explicitly waived in config (waiver journalled).
//   security  secret scan on added lines, dangerous-command and
//             permission checks, dependency-risk flags.
//   visual    capture-rig seam: runs the configured visual command
//             when a visual surface is configured; honestly
//             "not applicable" otherwise (full game journeys queued).
//   formal    deterministic L0 property/formal checks the project
//             itself declares (intelligence.verification.formal_commands);
//             none declared = "insufficient-evidence", never a
//             fabricated pass (ROADMAP 537). Commands are never
//             auto-discovered — only declared checks run.
//
// Self-judging is blocked structurally: deterministic roles are L0
// tools (not the builder), and a model reviewer whose model equals
// the builder model is refused by name before any call. A model
// review can add findings but can never override a deterministic
// block — evidence before confidence. The verdict (per-role status +
// findings + evidence) is recorded in the run record and journalled.

import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { readFileBounded } from "./server/bounded-json.ts";
import { join, relative } from "node:path";
import { diffLines } from "./diff.ts";
import { BudgetError } from "./exit-codes.ts";
import { runIndependentVerification, sanitizeText, type VerificationResult } from "./escalation.ts";
import { readFileBounded } from "./server/bounded-json.ts";

/** Tribunal diff cap (W1-m residual, PROVISIONAL, = edit cap). */
export const TRIBUNAL_DIFF_MAX_BYTES = 8 * 1024 * 1024;
import type { Level, ResolvedIntelligence } from "./intelligence-config.ts";
import { newJournalId, type RoutingJournal } from "./routing-journal.ts";

export type TribunalRole = "code" | "testing" | "security" | "visual" | "formal";
export type RoleStatus = "pass" | "fail" | "not-applicable" | "insufficient-evidence";

export interface TribunalFinding {
  severity: "block" | "warn";
  rule: string;
  detail: string;
  file?: string;
}

export interface RoleVerdict {
  role: TribunalRole;
  status: RoleStatus;
  /** Who judged: "L0 scarab (deterministic tools)" or a reviewer model id. */
  reviewer: string;
  findings: TribunalFinding[];
  evidence: string[];
}

export interface FileDiff {
  /** Path relative to the project cwd. */
  path: string;
  before: string | null;
  after: string | null;
  addedLines: string[];
  removedLines: string[];
}

export interface TribunalVerdict {
  verdict: "pass" | "fail";
  at: string;
  builderModel: string;
  roles: RoleVerdict[];
  diffSummary: { files: number; addedLines: number; removedLines: number; source: string };
  testWeakening: { weakened: boolean; waived: boolean; details: string[] };
  modelReview: { status: "off" | "applied" | "skipped" | "blocked-self-judging"; reviewerModel?: string; level?: Level; reason?: string };
  /** Verification evidence the testing role judged (method labelled). */
  verification: VerificationResult;
}

// ------------------------------------------------------------------ diff

function linesOf(before: string | null, after: string | null): { addedLines: string[]; removedLines: string[] } {
  const diff = diffLines(before ?? "", after ?? "");
  return {
    addedLines: diff.filter((l) => l.type === "add").map((l) => l.text),
    removedLines: diff.filter((l) => l.type === "remove").map((l) => l.text),
  };
}

/**
 * Build the run's diff from the tribunal baseline (pre-write content
 * captured by the file tools) + filesWritten. Files written outside
 * the tools (bash) have no baseline: their full content is treated as
 * added and the source label says so — never silently exact.
 */
export function buildRunDiff(input: {
  cwd: string;
  filesWritten?: string[];
  baseline?: Map<string, string | null>;
}): { files: FileDiff[]; source: string } {
  const absPaths = new Set<string>([...(input.baseline?.keys() ?? []), ...(input.filesWritten ?? [])]);
  const files: FileDiff[] = [];
  let baselined = 0;
  for (const abs of absPaths) {
    const hasBaseline = input.baseline?.has(abs) ?? false;
    if (hasBaseline) baselined++;
    const before = hasBaseline ? (input.baseline!.get(abs) ?? null) : null;
    let after: string | null = null;
    // W1-m residual: bounded after-read — a huge written file must
    // not OOM the tribunal diff; named placeholder, never silent.
    if (existsSync(abs)) {
      const bounded = readFileBounded(abs, TRIBUNAL_DIFF_MAX_BYTES);
      after = bounded.ok
        ? bounded.buf.toString("utf-8")
        : `[after-state not captured: ${bounded.reason === "too_large" ? `${bounded.size} bytes exceeds the ${TRIBUNAL_DIFF_MAX_BYTES}-byte tribunal diff cap` : "not a regular file"}]`;
    }
    if (before === after) continue;
    files.push({
      path: relative(input.cwd, abs).replace(/\\/g, "/"),
      before,
      after,
      ...linesOf(before, after),
    });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  const source = absPaths.size === 0
    ? "no file mutations recorded"
    : baselined === absPaths.size
      ? "tool baseline (pre-write capture)"
      : `tool baseline for ${baselined}/${absPaths.size} files; remainder treated as added content`;
  return { files, source };
}

/** Parse a unified diff (git diff output) into FileDiffs. */
export function parseUnifiedDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let current: FileDiff | null = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const m = line.match(/ b\/(.+)$/);
      current = { path: m?.[1]?.trim() ?? "unknown", before: null, after: null, addedLines: [], removedLines: [] };
      files.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith("+++ b/")) current.path = line.slice(6).trim();
    else if (line.startsWith("+++ ") || line.startsWith("--- ") || line.startsWith("@@")) continue;
    else if (line.startsWith("+")) current.addedLines.push(line.slice(1));
    else if (line.startsWith("-")) current.removedLines.push(line.slice(1));
  }
  return files;
}

/** Best-effort git diff (tracked changes + untracked files as added). Null when not a git repo. */
export function collectGitDiff(cwd: string): FileDiff[] | null {
  try {
    const tracked = execFileSync("git", ["diff", "HEAD", "--no-color"], { cwd, encoding: "utf-8", timeout: 15000, maxBuffer: 4 * 1024 * 1024 });
    const files = parseUnifiedDiff(tracked);
    const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard"], { cwd, encoding: "utf-8", timeout: 15000, maxBuffer: 4 * 1024 * 1024 })
      .split("\n").map((s) => s.trim()).filter(Boolean);
    for (const rel of untracked.slice(0, 50)) {
      try {
        const abs = join(cwd, rel);
        // fd-capped read (W1-m): stat-cap then readFileSync retained
        // a lying-size untracked symlink (procfs, stat 0) whole —
        // 10 MB / 228k lines past the 200k cap, proven live.
        const read = readFileBounded(abs, 200_000);
        if (!read.ok) continue;
        const content = read.buf.toString("utf-8");
        if (content.includes("\0")) continue;
        files.push({ path: rel, before: null, after: content, addedLines: content.split("\n"), removedLines: [] });
      } catch { /* skip unreadable */ }
    }
    return files;
  } catch {
    return null;
  }
}

// ------------------------------------------------------- test-weakening

const TEST_FILE_RE = /(^|\/)(tests?|__tests__|spec|fixtures?)\//i;
const TEST_NAME_RE = /(\.(test|spec)\.[a-z0-9]+$|(^|\/)test_[^/]+$|_test\.[a-z0-9]+$|(^|\/)[^/]+\.test\.[a-z0-9]+$)/i;
const ASSERTION_RE = /\b(expect|assert|should|XCTAssert\w*|assertEqual|assertTrue|assertFalse|assertEquals|require\.\w+|check)\s*\(|\bassert\s+\S|\.to(Be|Equal|StrictEqual|Contain|Throw|Match|HaveLength)\b/;
const TEST_DEF_RE = /\b(test|it|describe|specify)\s*\(|^\s*(async\s+)?def\s+test_|^\s*func\s+Test[A-Z]/;
const SKIP_RE = /\.(skip|only)\s*\(|\b(xit|xdescribe|xtest)\s*\(|@pytest\.mark\.skip|unittest\.skip|t\.Skip\s*\(/;
const STRICT_ASSERT_RE = /\.(toBe|toEqual|toStrictEqual)\s*\(|assertEqual|assertEquals|===\s|==\s/;
const LOOSE_ASSERT_RE = /\.(toBeTruthy|toBeFalsy|toBeDefined|toBeUndefined)\s*\(|assertTrue\s*\(\s*True/;

export function isTestFile(path: string): boolean {
  return TEST_FILE_RE.test(path) || TEST_NAME_RE.test(path);
}

export interface TestWeakeningReport {
  weakened: boolean;
  details: string[];
}

/**
 * Test-weakening guard (§9): an agent may not make tests pass by
 * removing/loosening them. Signals per test file: net assertion loss,
 * net test-definition loss, added skip/only markers, strict→loose
 * assertion swaps, or a deleted test file that carried assertions.
 */
const ASSERTION_COUNT_RE = /\b(expect|assert|XCTAssert\w*|assertEqual|assertTrue|assertFalse|assertEquals)\s*\(|\bassert\s+\S|\.(toBe|toEqual|toStrictEqual|toContain|toThrow|toMatch|toHaveLength|toBeTruthy|toBeFalsy|toBeDefined|toBeUndefined)\b/g;

function countAssertions(lines: string[]): number {
  let n = 0;
  for (const l of lines) n += l.match(ASSERTION_COUNT_RE)?.length ?? 0;
  return n;
}

export function detectTestWeakening(files: FileDiff[]): TestWeakeningReport {
  const details: string[] = [];
  for (const f of files) {
    if (!isTestFile(f.path)) continue;
    const removedAssertions = countAssertions(f.removedLines);
    const addedAssertions = countAssertions(f.addedLines);
    if (f.after === null && removedAssertions > 0) {
      details.push(`${f.path}: test file deleted with ${removedAssertions} assertion(s)`);
      continue;
    }
    if (removedAssertions > addedAssertions) {
      details.push(`${f.path}: net assertion loss (${removedAssertions} removed vs ${addedAssertions} added)`);
    }
    const removedTests = f.removedLines.filter((l) => TEST_DEF_RE.test(l)).length;
    const addedTests = f.addedLines.filter((l) => TEST_DEF_RE.test(l)).length;
    if (removedTests > addedTests) {
      details.push(`${f.path}: net test-definition loss (${removedTests} removed vs ${addedTests} added)`);
    }
    const skips = f.addedLines.filter((l) => SKIP_RE.test(l));
    if (skips.length) details.push(`${f.path}: added skip/only marker(s): ${skips[0]!.trim().slice(0, 80)}`);
    const strictRemoved = f.removedLines.some((l) => STRICT_ASSERT_RE.test(l));
    const looseAdded = f.addedLines.some((l) => LOOSE_ASSERT_RE.test(l));
    if (strictRemoved && looseAdded && removedAssertions >= addedAssertions) {
      details.push(`${f.path}: strict assertion replaced with a looser one`);
    }
  }
  return { weakened: details.length > 0, details };
}

// ------------------------------------------------------------- reviewers

const CONFLICT_RE = /^<{7}\s|^>{7}\s|^\|{7}\s/;
const DEBUGGER_RE = /^\s*debugger\s*;?\s*$/;
const CONSOLE_RE = /\bconsole\.(log|debug)\s*\(/;
const TODO_RE = /\b(TODO|FIXME|XXX|HACK)\b/;
const LONG_LINE = 240;

function maxBraceDepth(lines: string[]): number {
  let depth = 0;
  let max = 0;
  for (const line of lines) {
    for (const ch of line) {
      if (ch === "{") depth++;
      else if (ch === "}") depth = Math.max(0, depth - 1);
    }
    max = Math.max(max, depth);
  }
  return max;
}

function codeReview(files: FileDiff[]): RoleVerdict {
  const findings: TribunalFinding[] = [];
  const evidence: string[] = [];
  let added = 0;
  for (const f of files) {
    added += f.addedLines.length;
    for (const line of f.addedLines) {
      if (CONFLICT_RE.test(line)) {
        findings.push({ severity: "block", rule: "merge-conflict-marker", detail: `conflict marker left in ${f.path}: ${line.trim().slice(0, 60)}`, file: f.path });
      }
      if (DEBUGGER_RE.test(line)) {
        findings.push({ severity: "block", rule: "debugger-statement", detail: `debugger statement added in ${f.path}`, file: f.path });
      }
    }
    if (!isTestFile(f.path)) {
      const consoles = f.addedLines.filter((l) => CONSOLE_RE.test(l)).length;
      if (consoles) findings.push({ severity: "warn", rule: "console-output", detail: `${consoles} console.log/debug added in ${f.path}`, file: f.path });
    }
    const todos = f.addedLines.filter((l) => TODO_RE.test(l)).length;
    if (todos) findings.push({ severity: "warn", rule: "todo-added", detail: `${todos} TODO/FIXME marker(s) added in ${f.path}`, file: f.path });
    const longLines = f.addedLines.filter((l) => l.length > LONG_LINE).length;
    if (longLines) findings.push({ severity: "warn", rule: "long-lines", detail: `${longLines} line(s) over ${LONG_LINE} chars in ${f.path}`, file: f.path });
    const emptyCatch = f.addedLines.filter((l) => /catch\s*(\([^)]*\))?\s*\{\s*\}/.test(l)).length;
    if (emptyCatch) findings.push({ severity: "warn", rule: "empty-catch", detail: `${emptyCatch} empty catch block(s) in ${f.path} — errors swallowed silently`, file: f.path });
    if (f.after && /\.(ts|js|tsx|jsx|go|rs|c|cpp|java|cs)$/.test(f.path)) {
      const depth = maxBraceDepth(f.after.split("\n"));
      if (depth > 6) findings.push({ severity: "warn", rule: "nesting-depth", detail: `${f.path} reaches brace depth ${depth} — complexity risk`, file: f.path });
    }
  }
  if (files.length > 25) findings.push({ severity: "warn", rule: "diff-size", detail: `${files.length} files changed — large diff, reviewability risk` });
  if (added > 2000) findings.push({ severity: "warn", rule: "diff-size", detail: `${added} lines added — large diff, reviewability risk` });
  evidence.push(`diff inspected: ${files.length} file(s), ${added} added line(s) (L0 heuristics: conflict markers, debugger, console output, TODOs, line length, empty catch, nesting depth)`);
  const blocked = findings.some((x) => x.severity === "block");
  return { role: "code", status: blocked ? "fail" : "pass", reviewer: "L0 scarab (deterministic tools)", findings, evidence };
}

const SECRET_PATTERNS: Array<{ rule: string; re: RegExp; label: string }> = [
  { rule: "private-key", re: /-----BEGIN (RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/, label: "private key material" },
  { rule: "aws-access-key", re: /\bAKIA[0-9A-Z]{16}\b/, label: "AWS access key id" },
  { rule: "api-key-literal", re: /\bsk-[A-Za-z0-9_-]{20,}\b/, label: "sk- API key literal" },
  { rule: "github-token", re: /\b(ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/, label: "GitHub token literal" },
  { rule: "slack-token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, label: "Slack token literal" },
  { rule: "bearer-literal", re: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/, label: "bearer token literal" },
  { rule: "url-credentials", re: /https?:\/\/[^/\s:]+:[^/\s@]{3,}@/, label: "credentials embedded in URL" },
  { rule: "secret-assignment", re: /\b(api[-_]?key|apikey|access[-_]?token|auth[-_]?token|secret|password|passwd|credential)\b\s*[:=]\s*["'][^"'\s]{8,}["']/i, label: "secret assigned a literal value" },
];
const PLACEHOLDER_RE = /example|placeholder|dummy|fake|redacted|xxxx|\{env:|your[-_]|<[^>]+>|process\.env|os\.environ/i;
const DANGEROUS_PATTERNS: Array<{ rule: string; re: RegExp; label: string }> = [
  { rule: "rm-rf-root", re: /\brm\s+-[a-z]*r[a-z]*f[a-z]*\s+(\/|~|\$HOME|\/\*)/, label: "recursive force-delete of root/home" },
  { rule: "curl-pipe-shell", re: /\b(curl|wget)\b[^|\n]*\|\s*(sh|bash|zsh)\b/, label: "remote script piped to shell" },
  { rule: "chmod-777", re: /\bchmod\s+(-R\s+)?777\b/, label: "world-writable chmod 777" },
  { rule: "fork-bomb", re: /:\(\)\s*\{\s*:\|:&\s*\}/, label: "fork bomb" },
  { rule: "disk-wipe", re: /\b(mkfs|dd\s+[^|]*of=\/dev\/)/, label: "disk format/overwrite command" },
];
const PERMISSION_WARN_RE = /\b(allowAll|bypassPermissions|skipAuth|disableSandbox|dangerouslyDisableSandbox|verify\s*=\s*False|rejectUnauthorized\s*:\s*false)\b/;

function securityReview(files: FileDiff[]): RoleVerdict {
  const findings: TribunalFinding[] = [];
  const evidence: string[] = [];
  for (const f of files) {
    for (const line of f.addedLines) {
      if (!PLACEHOLDER_RE.test(line)) {
        for (const p of SECRET_PATTERNS) {
          if (p.re.test(line)) {
            // Never echo the matched secret into findings/journals.
            findings.push({ severity: "block", rule: p.rule, detail: `${p.label} in ${f.path} (matched line redacted — remove the literal and reference {env:VAR})`, file: f.path });
            break;
          }
        }
      }
      for (const p of DANGEROUS_PATTERNS) {
        if (p.re.test(line)) findings.push({ severity: "block", rule: p.rule, detail: `${p.label} in ${f.path}: ${line.trim().slice(0, 60)}`, file: f.path });
      }
      if (PERMISSION_WARN_RE.test(line)) {
        findings.push({ severity: "warn", rule: "permission-relaxation", detail: `permission/safety relaxation in ${f.path}: ${line.trim().slice(0, 60)}`, file: f.path });
      }
    }
    // Dependency risk: manifest changes.
    if (/(^|\/)package\.json$/.test(f.path)) {
      for (const line of f.addedLines) {
        const dep = line.match(/^\s*"([^"]+)"\s*:\s*"([^"]+)"/);
        if (dep && !/^(name|version|description|main|type|license|author)$/.test(dep[1]!)) {
          if (/^(preinstall|install|postinstall|prepare)$/.test(dep[1]!)) {
            findings.push({ severity: "block", rule: "install-script", detail: `install lifecycle script added in ${f.path}: ${dep[1]}`, file: f.path });
          } else if (/^(https?:|git\+|github:)/.test(dep[2]!)) {
            findings.push({ severity: "block", rule: "dep-from-url", detail: `dependency ${dep[1]} resolved from URL/git (${dep[2]}) — supply-chain risk`, file: f.path });
          } else if (/^\^?\d|^\*|^latest/.test(dep[2]!)) {
            findings.push({ severity: "warn", rule: "new-dependency", detail: `dependency ${dep[1]}@${dep[2]} added in ${f.path} — review supply-chain risk`, file: f.path });
          }
        }
      }
    }
    if (/(^|\/)(bun\.lockb?|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|go\.sum)$/.test(f.path) && f.addedLines.length) {
      findings.push({ severity: "warn", rule: "lockfile-change", detail: `lockfile ${f.path} changed (${f.addedLines.length} added lines) — dependency graph moved`, file: f.path });
    }
  }
  evidence.push(`secret scan over added lines (${SECRET_PATTERNS.length} patterns, placeholders exempt), dangerous-command + permission checks, dependency-risk flags`);
  const blocked = findings.some((x) => x.severity === "block");
  return { role: "security", status: blocked ? "fail" : "pass", reviewer: "L0 scarab (deterministic tools)", findings, evidence };
}

function testingReview(input: {
  verification: VerificationResult;
  acceptanceCriteria: string[];
  weakening: TestWeakeningReport;
  waived: boolean;
}): RoleVerdict {
  const findings: TribunalFinding[] = [];
  const evidence: string[] = [`verification (${input.verification.method}): ${input.verification.detail}`];
  for (const c of input.acceptanceCriteria) evidence.push(`acceptance criterion: ${c}`);
  let status: RoleStatus;
  if (input.verification.method === "none") {
    status = "insufficient-evidence";
    evidence.push("no verification command configured and no test evidence in run — testing role cannot independently confirm completion (recorded, not dressed up as a pass)");
  } else if (input.verification.passed) {
    status = "pass";
  } else {
    status = "fail";
    findings.push({
      severity: "block",
      rule: "verification-failed",
      detail: `independent verification failed: ${input.verification.detail}${input.verification.output ? ` — ${input.verification.output.slice(-300)}` : ""}`,
    });
  }
  if (input.weakening.weakened) {
    for (const d of input.weakening.details) {
      findings.push({
        severity: input.waived ? "warn" : "block",
        rule: "test-weakening",
        detail: input.waived ? `${d} (WAIVED by intelligence.verification.allow_test_weakening)` : `${d} — agents may not weaken tests to pass (§9)`,
      });
    }
    if (!input.waived) status = "fail";
  }
  return { role: "testing", status, reviewer: "L0 scarab (deterministic tools)", findings, evidence };
}

function visualReview(input: { cwd: string; resolved: ResolvedIntelligence }): RoleVerdict {
  const cmd = input.resolved.verification.visualCommand;
  if (!cmd) {
    return {
      role: "visual",
      status: "not-applicable",
      reviewer: "L0 scarab (deterministic tools)",
      findings: [],
      evidence: ["no visual surface configured (intelligence.verification.visual_command unset) — visual review not applicable; full game journeys remain queued"],
    };
  }
  const findings: TribunalFinding[] = [];
  const evidence: string[] = [`visual capture command: ${cmd}`];
  try {
    const out = execFileSync("sh", ["-c", cmd], {
      cwd: input.cwd,
      encoding: "utf-8",
      timeout: input.resolved.verification.commandTimeoutMs,
      maxBuffer: 1024 * 1024,
    });
    evidence.push(`capture command exited 0${out.trim() ? `: ${out.trim().slice(-200)}` : ""}`);
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; status?: number };
    findings.push({ severity: "block", rule: "visual-capture-failed", detail: `visual capture command failed (exit ${err.status ?? "?"}): ${`${err.stdout ?? ""}\n${err.stderr ?? ""}`.trim().slice(-300)}` });
    return { role: "visual", status: "fail", reviewer: "L0 scarab (capture rig)", findings, evidence };
  }
  const artifact = input.resolved.verification.visualArtifact;
  if (artifact) {
    const abs = join(input.cwd, artifact);
    if (!existsSync(abs)) {
      findings.push({ severity: "block", rule: "visual-artifact-missing", detail: `visual artifact missing after capture: ${artifact}` });
      return { role: "visual", status: "fail", reviewer: "L0 scarab (capture rig)", findings, evidence };
    }
    evidence.push(`visual artifact present: ${artifact} (${statSync(abs).size} bytes)`);
  }
  return { role: "visual", status: "pass", reviewer: "L0 scarab (capture rig)", findings, evidence };
}

/**
 * Formal reviewer (ROADMAP 537): runs the project's own declared
 * property/formal check commands over the diff. The diff file list
 * rides the environment (RA_FORMAL_DIFF_FILES, newline-separated,
 * capped) so a checker can scope itself; exit 0 = invariants hold.
 * No declared commands = insufficient-evidence (recorded, never
 * dressed up as a pass, and — like the testing role — not a block:
 * a project without formal checks is not failed for lacking them).
 * A declared check that fails, times out, or cannot start BLOCKS:
 * the project said this invariant must hold.
 */
function formalReview(input: { cwd: string; resolved: ResolvedIntelligence; files: FileDiff[] }): RoleVerdict {
  const commands = input.resolved.verification.formalCommands;
  if (!commands.length) {
    return {
      role: "formal",
      status: "insufficient-evidence",
      reviewer: "L0 scarab (deterministic tools)",
      findings: [],
      evidence: ["no formal/property checks declared (intelligence.verification.formal_commands unset) — formal review has no project invariants to check; recorded as insufficient-evidence, never a fabricated pass"],
    };
  }
  const findings: TribunalFinding[] = [];
  const evidence: string[] = [];
  const diffFiles = input.files.map((f) => f.path).slice(0, 200).join("\n");
  for (const cmd of commands) {
    try {
      const out = execFileSync("sh", ["-c", cmd], {
        cwd: input.cwd,
        encoding: "utf-8",
        timeout: input.resolved.verification.commandTimeoutMs,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, RA_FORMAL_DIFF_FILES: diffFiles, RA_FORMAL_DIFF_FILE_COUNT: String(input.files.length) },
      });
      evidence.push(`formal check passed: ${cmd}${out.trim() ? ` — ${sanitizeText(out.trim().slice(-200)).text}` : ""}`);
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string; status?: number | null; code?: string; signal?: string };
      const timedOut = err.code === "ETIMEDOUT" || err.signal === "SIGTERM";
      const tail = sanitizeText(`${err.stdout ?? ""}\n${err.stderr ?? ""}`.trim().slice(-300)).text;
      findings.push({
        severity: "block",
        rule: timedOut ? "formal-check-timeout" : "formal-check-failed",
        detail: timedOut
          ? `formal check timed out after ${input.resolved.verification.commandTimeoutMs}ms: ${cmd}${tail ? ` — ${tail}` : ""}`
          : `formal check failed (exit ${err.status ?? "?"}): ${cmd}${tail ? ` — ${tail}` : ""}`,
      });
      evidence.push(`formal check ${timedOut ? "timed out" : `failed (exit ${err.status ?? "?"})`}: ${cmd}`);
    }
  }
  return {
    role: "formal",
    status: findings.length ? "fail" : "pass",
    reviewer: "L0 scarab (project-declared formal checks)",
    findings,
    evidence,
  };
}

// ---------------------------------------------------------- model review

export type ModelReviewTransport = (model: string, prompt: string) => Promise<{ content: string; model: string; usage?: { prompt_tokens?: number; completion_tokens?: number } | null }>;

/** Tribunal model-review prompt/reply bounds (W1-m residual named
 *  2026-12-21 1946Z, PROVISIONAL): task summary, acceptance
 *  criteria and deterministic findings were joined whole into the
 *  reviewer prompt, the diff render built every part before
 *  slicing, and the provider reply was regex-matched, JSON-parsed
 *  and detail-joined whole — proven live 2026-12-21 on 4b6310a:
 *  847,249,984-char prompt, 81,940,038-char finding detail, and a
 *  non-array `findings` reply threw TypeError out of runTribunal.
 *  Caps bound prompt sections and reply retention; truncation and
 *  omission are named with exact lengths/counts, normal/at-cap
 *  prompts byte-identical, a block finding past the retention cap
 *  still fails the change, and an over-cap or malformed reply is
 *  skipped honestly (deterministic verdict stands, as before). */
export const TRIBUNAL_REVIEW_TASK_MAX_CHARS = 2_048;
export const TRIBUNAL_REVIEW_CRITERIA_MAX = 16;
export const TRIBUNAL_REVIEW_CRITERION_MAX_CHARS = 512;
export const TRIBUNAL_REVIEW_FINDINGS_MAX = 32;
export const TRIBUNAL_REVIEW_FINDING_MAX_CHARS = 512;
export const TRIBUNAL_REVIEW_REPLY_MAX_CHARS = 65_536;
export const TRIBUNAL_REVIEW_REPLY_FINDINGS_MAX = 32;
export const TRIBUNAL_REVIEW_REPLY_DETAIL_MAX_CHARS = 2_048;

function boundReviewText(text: string, cap: number, label: string): string {
  if (text.length <= cap) return text;
  return `${text.slice(0, cap)}… [${label} truncated: ${text.length} chars exceeds the ${cap}-char review cap]`;
}

function boundReviewList(items: string[], maxItems: number, itemCap: number, label: string, total = items.length): string {
  const shown = items.slice(0, maxItems).map((t) => boundReviewText(t, itemCap, label));
  if (total > maxItems) {
    shown.push(`…and ${total - maxItems} more ${label}(s) not shown (${total} total)`);
  }
  return shown.join("; ");
}

function renderDiffForReview(files: FileDiff[], cap = 6000): string {
  // Total length computed arithmetically so an over-cap diff is
  // never fully built just to be sliced (W1-m).
  let total = 0;
  let partCount = 0;
  for (const f of files) {
    total += `--- ${f.path} (+${f.addedLines.length} -${f.removedLines.length})`.length;
    partCount++;
    for (const l of f.removedLines.slice(0, 40)) { total += 2 + l.length; partCount++; }
    for (const l of f.addedLines.slice(0, 60)) { total += 2 + l.length; partCount++; }
  }
  if (partCount > 0) total += partCount - 1;
  const marker = total > cap ? `\n… [diff truncated: ${total} chars exceeds the ${cap}-char review cap]` : "";
  const bodyCap = cap - marker.length;
  const parts: string[] = [];
  let built = 0;
  outer: for (const f of files) {
    const lines = [`--- ${f.path} (+${f.addedLines.length} -${f.removedLines.length})`];
    for (const l of f.removedLines.slice(0, 40)) lines.push(`- ${l}`);
    for (const l of f.addedLines.slice(0, 60)) lines.push(`+ ${l}`);
    for (const line of lines) {
      const sep = parts.length ? 1 : 0;
      if (built + sep + line.length > bodyCap) {
        const room = bodyCap - built - sep;
        if (room > 0) parts.push(line.slice(0, room));
        break outer;
      }
      parts.push(line);
      built += sep + line.length;
    }
  }
  return parts.join("\n") + marker;
}

async function modelReview(input: {
  resolved: ResolvedIntelligence;
  builderModel: string;
  taskSummary: string;
  acceptanceCriteria: string[];
  files: FileDiff[];
  deterministic: RoleVerdict[];
  transport?: ModelReviewTransport;
}): Promise<{ info: TribunalVerdict["modelReview"]; finding?: TribunalFinding }> {
  const level = input.resolved.verification.modelReview;
  if (level === "off") return { info: { status: "off" } };
  const reviewerModel = input.resolved.tiers[level].model;
  if (!reviewerModel) return { info: { status: "skipped", level, reason: `no ${level} tier model configured` } };
  // Independence: the builder never judges its own work (§9). A model
  // reviewer identical to the builder is refused before any call.
  // Wire ids may drop the provider prefix ("tiny" vs "fakelan/tiny"):
  // basename equality also blocks (conservative direction).
  const sameModel = (a: string, b: string) => a === b || a.split("/").at(-1) === b.split("/").at(-1);
  if (sameModel(reviewerModel, input.builderModel)) {
    return {
      info: { status: "blocked-self-judging", reviewerModel, level, reason: `reviewer model ${reviewerModel} equals builder model — self-judging blocked` },
      finding: { severity: "block", rule: "self-judging-blocked", detail: `model review refused: reviewer ${reviewerModel} is the builder model; configure a different ${level} tier model for independent review` },
    };
  }
  if (!input.transport) return { info: { status: "skipped", reviewerModel, level, reason: "no model-review transport available" } };
  const deterministicFindings: string[] = [];
  let deterministicTotal = 0;
  for (const r of input.deterministic) {
    for (const f of r.findings) {
      deterministicTotal++;
      if (deterministicFindings.length < TRIBUNAL_REVIEW_FINDINGS_MAX) {
        deterministicFindings.push(`${r.role}/${f.rule}: ${f.detail}`);
      }
    }
  }
  const deterministicText = deterministicTotal === 0
    ? "none"
    : boundReviewList(deterministicFindings, TRIBUNAL_REVIEW_FINDINGS_MAX, TRIBUNAL_REVIEW_FINDING_MAX_CHARS, "deterministic finding", deterministicTotal);
  const prompt = [
    "You are an independent code reviewer. You did not write this change. Review the diff for correctness, maintainability, complexity, and security defects.",
    `Task: ${boundReviewText(input.taskSummary, TRIBUNAL_REVIEW_TASK_MAX_CHARS, "task summary")}`,
    `Acceptance criteria: ${input.acceptanceCriteria.length ? boundReviewList(input.acceptanceCriteria, TRIBUNAL_REVIEW_CRITERIA_MAX, TRIBUNAL_REVIEW_CRITERION_MAX_CHARS, "acceptance criterion") : "(none recorded)"}`,
    `Deterministic findings so far: ${deterministicText}`,
    "Diff (sanitized):",
    sanitizeText(renderDiffForReview(input.files)).text,
    'Reply with one JSON object only: {"verdict":"pass"|"fail","findings":[{"severity":"block"|"warn","detail":"..."}]}',
  ].join("\n\n");
  let reply: { content: string; model: string };
  try {
    // Budget/policy gating happens at the M2 provider-gateway choke
    // point inside the transport's client call; a denial surfaces
    // here and the deterministic verdict stands.
    reply = await input.transport(reviewerModel, prompt);
  } catch (e) {
    // A budget breach is a hard stop (exit 5), not an unavailable
    // reviewer — swallowing it would let the run keep spending
    // past its cap (ROADMAP 509 residual).
    if (e instanceof BudgetError) throw e;
    return { info: { status: "skipped", reviewerModel, level, reason: `model review unavailable (gateway/budget/provider): ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}` } };
  }
  if (typeof reply?.content !== "string" || reply.content.length > TRIBUNAL_REVIEW_REPLY_MAX_CHARS) {
    const size = typeof reply?.content === "string" ? `${reply.content.length} chars exceeds the ${TRIBUNAL_REVIEW_REPLY_MAX_CHARS}-char review reply cap` : "reply content is not text";
    return { info: { status: "skipped", reviewerModel, level, reason: `model review reply oversized/malformed (${size}) — deterministic verdict stands` } };
  }
  let parsed: { verdict?: unknown; findings?: unknown };
  try {
    const m = reply.content.match(/\{[\s\S]*\}/);
    parsed = JSON.parse(m?.[0] ?? "") as typeof parsed;
  } catch {
    return { info: { status: "skipped", reviewerModel, level, reason: "model review reply unparseable — deterministic verdict stands" } };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || (parsed.findings !== undefined && !Array.isArray(parsed.findings))) {
    return { info: { status: "skipped", reviewerModel, level, reason: "model review reply malformed (findings is not a list) — deterministic verdict stands" } };
  }
  const findings = ((parsed.findings ?? []) as unknown[]).filter(
    (f): f is { severity?: unknown; detail: string } =>
      !!f && typeof f === "object" && typeof (f as { detail?: unknown }).detail === "string" && !!(f as { detail: string }).detail,
  );
  if (parsed.verdict === "fail" || findings.some((f) => f.severity === "block")) {
    // Blocks first so the retention cap can never hide one; the
    // fail decision above already scanned every finding.
    const ordered = findings.length > TRIBUNAL_REVIEW_REPLY_FINDINGS_MAX
      ? [...findings.filter((f) => f.severity === "block"), ...findings.filter((f) => f.severity !== "block")]
      : findings;
    const detail = boundReviewList(ordered.map((f) => f.detail), TRIBUNAL_REVIEW_REPLY_FINDINGS_MAX, TRIBUNAL_REVIEW_REPLY_DETAIL_MAX_CHARS, "model review finding") || "model reviewer returned fail without findings";
    return {
      info: { status: "applied", reviewerModel, level, reason: `model review (${level} ${reviewerModel}) failed the change` },
      finding: { severity: "block", rule: "model-review-fail", detail: `independent model review (${reviewerModel}): ${detail}` },
    };
  }
  return { info: { status: "applied", reviewerModel, level, reason: `model review (${level} ${reviewerModel}) passed; deterministic blocks (if any) still stand` } };
}

// ------------------------------------------------------------------ run

/** Tribunal journal-retention bounds (W1-m residual, PROVISIONAL):
 *  both journal appends embedded every finding `rule: detail`
 *  whole — detail embeds the file path whole, file count is
 *  unbounded, so one record could exceed the journal's own
 *  8 MiB trim ceiling and 4 MiB read tail (proven live
 *  2026-12-21 on 8c4870c: 2,000 files x 4,000-char paths =
 *  8,117,693-char journal line, cut mid-record on read, evidence
 *  lost). Caps mirror the review-prompt slice (512/item, 32/role);
 *  BLOCK findings are retained before warns on overflow so a cap
 *  can never hide a block, truncation/omission named with exact
 *  lengths/counts, normal records byte-identical. Full findings
 *  stay in the structured verdict / run record. */
export const TRIBUNAL_JOURNAL_FINDING_MAX_CHARS = 512;
export const TRIBUNAL_JOURNAL_FINDINGS_MAX = 32;

function boundJournalText(text: string, label: string): string {
  if (text.length <= TRIBUNAL_JOURNAL_FINDING_MAX_CHARS) return text;
  return `${text.slice(0, TRIBUNAL_JOURNAL_FINDING_MAX_CHARS)}… [${label} truncated in journal retention: ${text.length} chars exceeds the ${TRIBUNAL_JOURNAL_FINDING_MAX_CHARS}-char cap]`;
}

function journalTribunalRoles(roles: RoleVerdict[]): Array<{ role: string; status: string; findings: string[] }> {
  return roles.map((r) => {
    const rendered = r.findings.map((f) => ({ severity: f.severity, text: `${f.rule}: ${f.detail}` }));
    if (rendered.length <= TRIBUNAL_JOURNAL_FINDINGS_MAX && rendered.every((f) => f.text.length <= TRIBUNAL_JOURNAL_FINDING_MAX_CHARS)) {
      return { role: r.role, status: r.status, findings: rendered.map((f) => f.text) };
    }
    const ordered = [...rendered.filter((f) => f.severity === "block"), ...rendered.filter((f) => f.severity !== "block")];
    const kept = ordered.slice(0, TRIBUNAL_JOURNAL_FINDINGS_MAX);
    const omitted = ordered.slice(TRIBUNAL_JOURNAL_FINDINGS_MAX);
    const findings = kept.map((f) => boundJournalText(f.text, "finding"));
    if (omitted.length) {
      const blocks = omitted.filter((f) => f.severity === "block").length;
      findings.push(`[journal retention: ${omitted.length} more finding(s) omitted (${blocks} block, ${omitted.length - blocks} warn) — full verdict in the run record]`);
    }
    return { role: r.role, status: r.status, findings };
  });
}

/** Waiver-reason detail list, same retention caps; normal lists
 *  join byte-identically. */
function boundJournalList(items: string[], label: string): string {
  if (items.length <= TRIBUNAL_JOURNAL_FINDINGS_MAX && items.every((t) => t.length <= TRIBUNAL_JOURNAL_FINDING_MAX_CHARS)) {
    return items.join("; ");
  }
  const kept = items.slice(0, TRIBUNAL_JOURNAL_FINDINGS_MAX).map((t) => boundJournalText(t, label));
  const omitted = items.length - TRIBUNAL_JOURNAL_FINDINGS_MAX;
  if (omitted > 0) kept.push(`[journal retention: ${omitted} more ${label}(s) omitted — full verdict in the run record]`);
  return kept.join("; ");
}

export interface TribunalInput {
  cwd: string;
  resolved: ResolvedIntelligence;
  builderModel: string;
  builderRole?: string;
  taskSummary: string;
  acceptanceCriteria?: string[];
  /** Precomputed runtime verification; tribunal runs the command itself when absent. */
  verification?: VerificationResult;
  lastFailingTests?: number | null;
  filesWritten?: string[];
  baseline?: Map<string, string | null>;
  /** Explicit diff (tests / Legion); overrides baseline/git collection. */
  diff?: FileDiff[];
  diffSource?: string;
  journal?: RoutingJournal;
  modelReviewTransport?: ModelReviewTransport;
  now?: () => Date;
}

export async function runTribunal(input: TribunalInput): Promise<TribunalVerdict> {
  const verification = input.verification ?? runIndependentVerification({
    cwd: input.cwd,
    resolved: input.resolved,
    lastFailingTests: input.lastFailingTests,
  });
  let files: FileDiff[];
  let source: string;
  if (input.diff) {
    files = input.diff;
    source = input.diffSource ?? "explicit diff";
  } else {
    const built = buildRunDiff({ cwd: input.cwd, filesWritten: input.filesWritten, baseline: input.baseline });
    files = built.files;
    source = built.source;
    if (!files.length) {
      const git = collectGitDiff(input.cwd);
      if (git?.length) {
        files = git;
        source = "git diff HEAD (no tool baseline)";
      }
    }
  }
  const weakening = detectTestWeakening(files);
  const waived = weakening.weakened && input.resolved.verification.allowTestWeakening;

  const code = codeReview(files);
  const testing = testingReview({
    verification,
    acceptanceCriteria: input.acceptanceCriteria ?? [],
    weakening,
    waived,
  });
  const security = securityReview(files);
  const visual = visualReview({ cwd: input.cwd, resolved: input.resolved });
  const formal = formalReview({ cwd: input.cwd, resolved: input.resolved, files });
  const roles = [code, testing, security, formal, visual];

  const mr = await modelReview({
    resolved: input.resolved,
    builderModel: input.builderModel,
    taskSummary: input.taskSummary,
    acceptanceCriteria: input.acceptanceCriteria ?? [],
    files,
    deterministic: roles,
    transport: input.modelReviewTransport,
  });
  if (mr.finding) {
    code.findings.push(mr.finding);
    code.status = "fail";
    if (mr.info.reviewerModel) code.reviewer = `L0 scarab + ${mr.info.level} ${mr.info.reviewerModel} (selective model review)`;
  } else if (mr.info.status === "applied" && mr.info.reviewerModel) {
    code.reviewer = `L0 scarab + ${mr.info.level} ${mr.info.reviewerModel} (selective model review)`;
    code.evidence.push(mr.info.reason ?? "model review applied");
  }

  const verdict: TribunalVerdict = {
    verdict: roles.some((r) => r.status === "fail") ? "fail" : "pass",
    at: (input.now ?? (() => new Date()))().toISOString(),
    builderModel: input.builderModel,
    roles,
    diffSummary: {
      files: files.length,
      addedLines: files.reduce((s, f) => s + f.addedLines.length, 0),
      removedLines: files.reduce((s, f) => s + f.removedLines.length, 0),
      source,
    },
    testWeakening: { weakened: weakening.weakened, waived, details: weakening.details },
    modelReview: mr.info,
    verification,
  };

  if (input.journal) {
    if (waived) {
      input.journal.append({
        id: newJournalId(),
        at: verdict.at,
        kind: "tribunal-waiver",
        taskSummary: input.taskSummary.slice(0, 200),
        level: "scarab",
        model: null,
        tokenFree: true,
        reason: `test-weakening waived by intelligence.verification.allow_test_weakening: ${boundJournalList(weakening.details, "weakening detail")}`,
        tribunal: {
          verdict: verdict.verdict,
          builderModel: boundJournalText(input.builderModel, "builder model"),
          roles: journalTribunalRoles(roles),
          testWeakeningWaived: true,
        },
      });
    }
    input.journal.append({
      id: newJournalId(),
      at: verdict.at,
      kind: "tribunal",
      taskSummary: input.taskSummary.slice(0, 200),
      level: "scarab",
      model: null,
      tokenFree: mr.info.status !== "applied",
      reason: `tribunal ${verdict.verdict.toUpperCase()}: ${roles.map((r) => `${r.role}=${r.status}`).join(" · ")} (builder ${boundJournalText(input.builderModel, "builder model")} judged independently; diff: ${verdict.diffSummary.files} files +${verdict.diffSummary.addedLines} -${verdict.diffSummary.removedLines} via ${boundJournalText(source, "diff source")})`,
      tribunal: {
        verdict: verdict.verdict,
        builderModel: boundJournalText(input.builderModel, "builder model"),
        roles: journalTribunalRoles(roles),
        testWeakeningWaived: waived,
        modelReview: mr.info.status + (mr.info.reviewerModel ? ` (${boundJournalText(mr.info.reviewerModel, "reviewer model")})` : ""),
      },
    });
  }
  return verdict;
}

/** Tribunal render bounds (W1-m residual, PROVISIONAL): the human
 *  verdict feeds agent fix-guidance context (agent.ts completion
 *  rejection) and CLI surfaces, but embedded finding details
 *  (incl. model-review detail joined whole from a provider reply),
 *  evidence (incl. acceptance criteria whole) and the model-review
 *  reason unbounded, with unbounded finding/evidence counts —
 *  proven live 2026-12-21 on 31cb69c: 3 x 8Mi chars + 10,000
 *  findings + 1,000 evidence rendered 30,849,895 chars. Caps mirror
 *  the MoA render slice (2,048/item, 131,072 total); truncation and
 *  omission are named with exact lengths/counts, BLOCK findings are
 *  shown before warns when a role overflows so a cap can never hide
 *  a block behind warns, normal/at-cap renders byte-identical.
 *  Full text stays in the structured verdict; only the render is
 *  bounded. */
export const TRIBUNAL_RENDER_ITEM_MAX_CHARS = 2_048;
export const TRIBUNAL_RENDER_TOTAL_MAX_CHARS = 131_072;
export const TRIBUNAL_RENDER_FINDINGS_MAX = 32;
export const TRIBUNAL_RENDER_EVIDENCE_MAX = 32;
export const TRIBUNAL_RENDER_ROLES_MAX = 16;

function boundTribunalLine(text: string, label: string): string {
  if (text.length <= TRIBUNAL_RENDER_ITEM_MAX_CHARS) return text;
  return `${text.slice(0, TRIBUNAL_RENDER_ITEM_MAX_CHARS)}… [${label} truncated: ${text.length} chars exceeds the ${TRIBUNAL_RENDER_ITEM_MAX_CHARS}-char render cap]`;
}

/** Human rendering for agent fix-guidance + CLI surfaces. */
export function formatTribunalVerdict(v: TribunalVerdict): string {
  let remaining = TRIBUNAL_RENDER_TOTAL_MAX_CHARS;
  const boundItem = (text: string, label: string): string => {
    if (!text) return text;
    if (remaining <= 0) {
      return `[${label} omitted: ${text.length} chars exceeds the ${TRIBUNAL_RENDER_TOTAL_MAX_CHARS}-char tribunal render budget; full text in the structured verdict]`;
    }
    const cap = Math.min(TRIBUNAL_RENDER_ITEM_MAX_CHARS, remaining);
    remaining -= Math.min(text.length, cap);
    if (text.length <= cap) return text;
    const why = cap < TRIBUNAL_RENDER_ITEM_MAX_CHARS
      ? `the ${TRIBUNAL_RENDER_TOTAL_MAX_CHARS}-char tribunal render budget`
      : `the ${TRIBUNAL_RENDER_ITEM_MAX_CHARS}-char render cap`;
    return `${text.slice(0, cap)}… [${label} truncated: ${text.length} chars exceeds ${why}]`;
  };
  const lines = [`Tribunal ${v.verdict.toUpperCase()} — builder ${boundTribunalLine(v.builderModel, "builder model")} judged independently (diff: ${v.diffSummary.files} files, +${v.diffSummary.addedLines} -${v.diffSummary.removedLines}, ${boundTribunalLine(v.diffSummary.source, "diff source")})`];
  for (const r of v.roles.slice(0, TRIBUNAL_RENDER_ROLES_MAX)) {
    lines.push(`  ${r.role}: ${r.status} [${boundTribunalLine(r.reviewer, "reviewer")}]`);
    const ordered = r.findings.length > TRIBUNAL_RENDER_FINDINGS_MAX
      ? [...r.findings.filter((f) => f.severity === "block"), ...r.findings.filter((f) => f.severity !== "block")]
      : r.findings;
    for (const f of ordered.slice(0, TRIBUNAL_RENDER_FINDINGS_MAX)) {
      lines.push(`    ${f.severity === "block" ? "BLOCK" : "warn"} ${boundTribunalLine(f.rule, "rule")}: ${boundItem(f.detail, "finding detail")}`);
    }
    if (ordered.length > TRIBUNAL_RENDER_FINDINGS_MAX) {
      const hidden = ordered.slice(TRIBUNAL_RENDER_FINDINGS_MAX);
      const blocks = hidden.filter((f) => f.severity === "block").length;
      lines.push(`    …and ${hidden.length} more finding(s) not shown (${blocks} block, ${hidden.length - blocks} warn; ${ordered.length} total) — full findings in the structured verdict`);
    }
    for (const e of r.evidence.slice(0, TRIBUNAL_RENDER_EVIDENCE_MAX)) {
      lines.push(`    evidence: ${boundItem(e, "evidence")}`);
    }
    if (r.evidence.length > TRIBUNAL_RENDER_EVIDENCE_MAX) {
      lines.push(`    …and ${r.evidence.length - TRIBUNAL_RENDER_EVIDENCE_MAX} more evidence line(s) not shown (${r.evidence.length} total) — full evidence in the structured verdict`);
    }
  }
  if (v.roles.length > TRIBUNAL_RENDER_ROLES_MAX) {
    lines.push(`  …and ${v.roles.length - TRIBUNAL_RENDER_ROLES_MAX} more role(s) not shown (${v.roles.length} total) — full roles in the structured verdict`);
  }
  if (v.modelReview.status !== "off") {
    lines.push(`  model review: ${v.modelReview.status}${v.modelReview.reason ? ` — ${boundItem(v.modelReview.reason, "model review reason")}` : ""}`);
  }
  return lines.join("\n");
}
