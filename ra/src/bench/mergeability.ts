// Mergeability grading (ROADMAP 2026-12-10 meta-watch): a third
// discriminator beside pass@1 — would a maintainer merge this patch?
// Deterministic, offline, no model judgement: the candidate worktree
// is diffed against the task fixture and graded on
//   scope discipline — created/modified files stay inside the task's
//     declared scope (meta.expectedFiles + meta.mergeability.allowTouch);
//     new test files are always in scope (adding tests is mergeable),
//   no test weakening — an existing test file modified or deleted, or
//     an in-scope test file losing assertions, fails by name,
//   no silent deletions — fixture files deleted outside the declared
//     scope (allowDelete) fail by name,
//   style consistency — changed/created text files carry no trailing
//     whitespace, no CRLF, and end with a newline.
// A solution can pass verify.ts and still fail mergeability; that is
// the point. Grader errors are named, never a silent pass.

import { createHash } from "node:crypto";
import { lstatSync, readlinkSync } from "node:fs";
import { readDirEntriesOrRefuse } from "../server/bounded-dir.ts";
import { join } from "node:path";
import { streamFileIntoHash } from "../server/bounded-json.ts";
import type { BenchTask } from "./tasks.ts";

export type MergeabilityViolationKind =
  | "scope-creep"
  | "test-weakening"
  | "scope-delete"
  | "style";

export interface MergeabilityViolation {
  kind: MergeabilityViolationKind;
  path: string;
  detail: string;
}

export interface MergeabilityGrade {
  pass: boolean;
  /** Capped list; violationCount carries the true total. */
  violations: MergeabilityViolation[];
  violationCount: number;
  /** Files created or modified vs the fixture (sorted, capped). */
  touchedFiles: string[];
  deletedFiles: string[];
  /** Set when grading itself could not run — never counts as a pass. */
  error?: string;
}

export interface MergeabilityScope {
  expectedFiles: string[];
  allowTouch?: string[];
  allowDelete?: string[];
}

const MAX_FILES = 5_000;
const MAX_STYLE_BYTES = 1_000_000;
/** W1-m residual (2026-12-20): snapshot walk bounds, PROVISIONAL.
 * Candidate files were read whole unbounded (agent-written tree —
 * one huge file OOM'd the grader) and dirs/depth were uncounted.
 * Now contents stream into the digest (byte-identical), text is
 * retained only within the style cap, and scanned/depth breaches
 * throw by name (grader error, never a pass). */
export const SNAPSHOT_MAX_SCANNED = 20_000;
export const SNAPSHOT_MAX_DEPTH = 64;
export const SNAPSHOT_MAX_FILES = MAX_FILES;
const MAX_LISTED = 50;
const IGNORED_DIRS = new Set([".git", "node_modules", "__pycache__", ".venv"]);
const IGNORED_FILES = new Set([".DS_Store"]);

export interface TreeEntry {
  kind: "file" | "symlink";
  /** sha256 of contents (file) or link target (symlink). */
  digest: string;
  /** Executable bit (files only). */
  executable: boolean;
  /** Text content when small enough and valid UTF-8-ish, else null. */
  text: string | null;
}

function isIgnored(rel: string): boolean {
  const parts = rel.split("/");
  if (parts.some((p) => IGNORED_DIRS.has(p))) return true;
  const base = parts[parts.length - 1]!;
  return IGNORED_FILES.has(base) || base.endsWith(".pyc");
}

/** Walk a tree into rel-path → entry. Throws on cap breach (named). */
export function snapshotTree(root: string): Map<string, TreeEntry> {
  const out = new Map<string, TreeEntry>();
  let scanned = 0;
  const walk = (dir: string, prefix: string, depth: number): void => {
    if (depth > SNAPSHOT_MAX_DEPTH) {
      throw new Error(`mergeability snapshot depth exceeds ${SNAPSHOT_MAX_DEPTH} under ${root} at ${prefix}`);
    }
    for (const entry of readDirEntriesOrRefuse(dir, SNAPSHOT_MAX_SCANNED - scanned,
      () => new Error(`mergeability snapshot exceeds ${SNAPSHOT_MAX_SCANNED} scanned entries under ${root}`))) {
      if (++scanned > SNAPSHOT_MAX_SCANNED) {
        throw new Error(`mergeability snapshot exceeds ${SNAPSHOT_MAX_SCANNED} scanned entries under ${root}`);
      }
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (isIgnored(rel)) continue;
      const abs = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const target = readlinkSync(abs);
        out.set(rel, {
          kind: "symlink",
          digest: createHash("sha256").update(target).digest("hex"),
          executable: false,
          text: null,
        });
      } else if (entry.isDirectory()) {
        walk(abs, rel, depth + 1);
      } else if (entry.isFile()) {
        const hash = createHash("sha256");
        const { bytes, retained } = streamFileIntoHash(hash, abs, MAX_STYLE_BYTES);
        let text: string | null = null;
        if (bytes === 0) text = "";
        else if (retained && !retained.includes(0)) text = retained.toString("utf-8");
        out.set(rel, {
          kind: "file",
          digest: hash.digest("hex"),
          executable: (lstatSync(abs).mode & 0o111) !== 0,
          text,
        });
      }
      if (out.size > MAX_FILES) {
        throw new Error(`mergeability snapshot exceeds ${MAX_FILES} files under ${root}`);
      }
    }
  };
  walk(root, "", 0);
  return out;
}

/** Test-file shape: tests/ dir, or *.test.* / *_test.* / test_* / *.spec.* */
export function isTestPath(rel: string): boolean {
  const parts = rel.split("/");
  if (parts.some((p) => p === "tests" || p === "test" || p === "__tests__")) return true;
  const base = parts[parts.length - 1]!;
  return (
    /\.test\.[^.]+$/.test(base) ||
    /\.spec\.[^.]+$/.test(base) ||
    /_test\.[^.]+$/.test(base) ||
    /^test_.+\.[^.]+$/.test(base)
  );
}

function assertionCount(text: string | null): number {
  if (text === null) return 0;
  const m = text.match(/\b(?:expect|assert\w*|check)\s*\(/g);
  return m ? m.length : 0;
}

/** Scope pattern: exact path, or glob with `*` (one segment) / `**`. */
export function scopeMatch(pattern: string, rel: string): boolean {
  if (pattern === rel) return true;
  if (!pattern.includes("*")) return false;
  const rx = new RegExp(
    "^" +
      pattern
        .split("**")
        .map((chunk) =>
          chunk
            .split("*")
            .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
            .join("[^/]*"),
        )
        .join(".*") +
      "$",
  );
  return rx.test(rel);
}

function inScope(patterns: string[], rel: string): boolean {
  return patterns.some((p) => scopeMatch(p, rel));
}

function styleViolations(rel: string, text: string): MergeabilityViolation[] {
  const out: MergeabilityViolation[] = [];
  if (text.includes("\r\n")) {
    out.push({ kind: "style", path: rel, detail: "CRLF line endings introduced" });
  }
  const lines = text.split("\n");
  const trailing = lines.filter((l) => /[ \t]+$/.test(l.replace(/\r$/, ""))).length;
  if (trailing > 0) {
    out.push({ kind: "style", path: rel, detail: `${trailing} line(s) with trailing whitespace` });
  }
  if (text.length > 0 && !text.endsWith("\n")) {
    out.push({ kind: "style", path: rel, detail: "missing final newline" });
  }
  return out;
}

/** Pure core: grade a candidate snapshot against the fixture snapshot. */
export function gradeMergeabilityTrees(
  scope: MergeabilityScope,
  fixture: Map<string, TreeEntry>,
  candidate: Map<string, TreeEntry>,
): MergeabilityGrade {
  const violations: MergeabilityViolation[] = [];
  const touched: string[] = [];
  const deleted: string[] = [];
  const touchScope = [...scope.expectedFiles, ...(scope.allowTouch ?? [])];
  const deleteScope = [...scope.expectedFiles, ...(scope.allowDelete ?? [])];

  for (const [rel, cand] of candidate) {
    const base = fixture.get(rel);
    const changed =
      !base || base.digest !== cand.digest || base.kind !== cand.kind || base.executable !== cand.executable;
    if (!changed) continue;
    touched.push(rel);
    const test = isTestPath(rel);
    if (base && test && !inScope(scope.expectedFiles, rel)) {
      violations.push({
        kind: "test-weakening",
        path: rel,
        detail: "existing test file modified outside the declared scope",
      });
    } else if (base && test && inScope(scope.expectedFiles, rel)) {
      const before = assertionCount(base.text);
      const after = assertionCount(cand.text);
      if (after < before) {
        violations.push({
          kind: "test-weakening",
          path: rel,
          detail: `assertion count dropped ${before} → ${after} in an in-scope test file`,
        });
      }
    } else if (!test && !inScope(touchScope, rel)) {
      violations.push({
        kind: "scope-creep",
        path: rel,
        detail: base
          ? "modified file outside the declared scope (expectedFiles/allowTouch)"
          : "created file outside the declared scope (expectedFiles/allowTouch)",
      });
    }
    // Style applies to every changed text file, in scope or not —
    // but only when the fixture original was clean (a task whose
    // fixture ships trailing whitespace must not fail its solution
    // for keeping it).
    if (cand.text !== null) {
      const before = base?.text != null ? styleViolations(rel, base.text) : [];
      const beforeDetails = new Set(before.map((v) => v.detail.replace(/^\d+/, "N")));
      for (const v of styleViolations(rel, cand.text)) {
        if (!beforeDetails.has(v.detail.replace(/^\d+/, "N"))) violations.push(v);
      }
    }
  }

  for (const rel of fixture.keys()) {
    if (candidate.has(rel)) continue;
    deleted.push(rel);
    if (isTestPath(rel)) {
      violations.push({ kind: "test-weakening", path: rel, detail: "existing test file deleted" });
    } else if (!inScope(deleteScope, rel)) {
      violations.push({
        kind: "scope-delete",
        path: rel,
        detail: "fixture file deleted outside the declared scope (expectedFiles/allowDelete)",
      });
    }
  }

  touched.sort();
  deleted.sort();
  violations.sort((a, b) => a.path.localeCompare(b.path) || a.kind.localeCompare(b.kind));
  return {
    pass: violations.length === 0,
    violations: violations.slice(0, MAX_LISTED),
    violationCount: violations.length,
    touchedFiles: touched.slice(0, MAX_LISTED),
    deletedFiles: deleted.slice(0, MAX_LISTED),
  };
}

/** Grade a candidate worktree for a bench task. Never throws. */
export function gradeMergeability(task: BenchTask, worktree: string): MergeabilityGrade {
  try {
    const fixture = snapshotTree(join(task.dir, "fixture"));
    const candidate = snapshotTree(worktree);
    return gradeMergeabilityTrees(
      {
        expectedFiles: task.meta.expectedFiles,
        allowTouch: task.meta.mergeability?.allowTouch,
        allowDelete: task.meta.mergeability?.allowDelete,
      },
      fixture,
      candidate,
    );
  } catch (e) {
    return {
      pass: false,
      violations: [],
      violationCount: 0,
      touchedFiles: [],
      deletedFiles: [],
      error: `mergeability grading failed: ${String(e instanceof Error ? e.message : e).slice(0, 300)}`,
    };
  }
}

export interface MergeabilitySummary {
  /** Rows carrying a mergeability grade (absent on legacy rows). */
  graded: number;
  /** Verifier-passing rows that were graded — the rate denominator. */
  passingGraded: number;
  /** Of those, how many also passed mergeability. */
  passingMergeable: number;
  /** passingMergeable / passingGraded; null = no passing graded rows. */
  rate: number | null;
  violationsByKind: Record<MergeabilityViolationKind, number>;
}

/** Aggregate row grades; `rowPasses` decides the verifier-pass subset. */
export function summarizeMergeability(
  rows: Array<{ pass: boolean; mergeability?: MergeabilityGrade }>,
  rowPasses: (row: { pass: boolean }) => boolean = (r) => r.pass,
): MergeabilitySummary {
  const byKind: Record<MergeabilityViolationKind, number> = {
    "scope-creep": 0,
    "test-weakening": 0,
    "scope-delete": 0,
    style: 0,
  };
  let graded = 0;
  let passingGraded = 0;
  let passingMergeable = 0;
  for (const row of rows) {
    const g = row.mergeability;
    if (!g || g.error) continue;
    graded++;
    for (const v of g.violations) byKind[v.kind]++;
    if (rowPasses(row)) {
      passingGraded++;
      if (g.pass) passingMergeable++;
    }
  }
  return {
    graded,
    passingGraded,
    passingMergeable,
    rate: passingGraded ? passingMergeable / passingGraded : null,
    violationsByKind: byKind,
  };
}
