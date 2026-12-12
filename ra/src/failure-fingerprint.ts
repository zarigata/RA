// failure-fingerprint.ts — stable failure identity (P7 M3).
//
// Escalation triggers need EVIDENCE, not vibes: two failures are "the
// same failure" when their error class matches and their normalized
// signatures match. Normalization strips the parts that change between
// identical failures — absolute paths, line/column numbers, ids,
// timestamps, addresses — so a repeated dead approach fingerprints
// identically across attempts, files and runs. The fingerprint is
// recorded per attempt in the run record and is the key the
// experience store retrieves by (M4).

import { createHash } from "node:crypto";
import { classifyFailure, type FailureClass } from "./harness/failures.ts";

/** Runtime failure classes: bench classes + in-run evidence classes. */
export type RunFailureClass =
  | FailureClass
  | "test-failure"
  | "compile-error"
  | "tool-error"
  | "no-progress";

export interface FailureFingerprint {
  cls: RunFailureClass;
  /** Normalized signature text (stable across paths/lines/ids). */
  signature: string;
  /** Short stable hash of class + signature (16 hex chars). */
  hash: string;
}

const TEST_FAILURE_RE = /\b(\d+)\s+(?:tests?\s+)?(?:failed|failing|failures?)\b|✗|✘|assertion(?:error)?|expect\(.*\)\.(?:toBe|toEqual|toContain)|FAIL\s+\S|test suite failed/i;
const COMPILE_RE = /\berror\s+(?:TS\d+|CS\d+|E\d{3,4})\b|syntaxerror|typeerror:|referenceerror:|cannot find (?:module|name)|undefined (?:reference|symbol)|compilation (?:failed|error)|parse error/i;

/** Classify one in-run failure from its evidence text. */
export function classifyRunFailure(text: string): RunFailureClass {
  const bench = classifyFailure({ verifyError: text });
  // Bench patterns run first for provider/timeout/context (infra must
  // never be misread as capability); test/compile evidence refines the
  // generic wrong-answer bucket into actionable runtime classes.
  if (bench === "provider-error" || bench === "check-unavailable" || bench === "timeout" || bench === "context-overflow") return bench;
  if (TEST_FAILURE_RE.test(text)) return "test-failure";
  if (COMPILE_RE.test(text)) return "compile-error";
  if (bench !== "wrong-answer") return bench;
  if (/^error:/i.test(text.trim()) || /\btool\b.*\bfailed\b/i.test(text)) return "tool-error";
  return bench;
}

/**
 * Normalize failure text into a stable signature: paths → basename,
 * line/col → dropped, ids/hashes/addresses/timestamps → placeholders,
 * whitespace collapsed, lowercased, truncated. Two runs of the same
 * dead approach produce byte-identical signatures.
 */
export function normalizeFailureText(text: string): string {
  let s = text;
  // Timestamps / dates first (they contain digits + separators).
  s = s.replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g, "<ts>");
  s = s.replace(/\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/g, "<time>");
  // UUIDs and long hex ids.
  s = s.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>");
  s = s.replace(/\b0x[0-9a-f]+\b/gi, "<addr>");
  s = s.replace(/\b[0-9a-f]{16,}\b/gi, "<hash>");
  // Absolute / home paths → basename (the file matters, the mount point doesn't).
  s = s.replace(/(?:[A-Za-z]:)?(?:\/[\w.@-]+)+\/?/g, (m) => {
    const parts = m.split("/").filter(Boolean);
    return parts.length ? `<path>/${parts[parts.length - 1]}` : "<path>";
  });
  s = s.replace(/~\/[\w./-]+/g, "<path>");
  // Line/column references in their common shapes.
  s = s.replace(/:(\d+)(?::(\d+))?\b/g, ":<line>");
  s = s.replace(/\bline\s+\d+\b/gi, "line <line>");
  s = s.replace(/\((\d+),(\d+)\)/g, "(<line>,<col>)");
  s = s.replace(/\bL\d+\b/g, "L<line>");
  // Volatile counters that ride along in tool output.
  s = s.replace(/\b(pid|port|fd|handle)[\s:=]+\d+\b/gi, "$1 <n>");
  s = s.replace(/\bin\s+\d+(?:\.\d+)?\s*(?:ms|s|sec|seconds)\b/gi, "in <dur>");
  s = s.replace(/\s+/g, " ").trim().toLowerCase();
  return s.slice(0, 400);
}

/** Fingerprint one failure: class + normalized signature + stable hash. */
export function fingerprintFailure(text: string, cls?: RunFailureClass): FailureFingerprint {
  const resolvedCls = cls ?? classifyRunFailure(text);
  const signature = normalizeFailureText(text);
  const hash = createHash("sha256").update(`${resolvedCls}\n${signature}`).digest("hex").slice(0, 16);
  return { cls: resolvedCls, signature, hash };
}

/** Semantic similarity between two signatures: token-set Jaccard in [0,1]. */
export function signatureSimilarity(a: string, b: string): number {
  const tok = (s: string) => new Set(s.split(/[^a-z0-9]+/).filter((t) => t.length > 2));
  const ta = tok(a);
  const tb = tok(b);
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

/** Parse a failing-test count from tool output (bun/pytest/cargo/generic shapes). */
export function parseFailingTestCount(text: string): number | null {
  const patterns: RegExp[] = [
    /\b(\d+)\s+fail(?:ed|ures?)?\b/i, // bun: "3 fail"
    /\b(\d+)\s+(?:tests?\s+)?(?:failed|failing)\b/i, // pytest / generic
    /failures?:\s*(\d+)/i,
    /\bFAILED\s*\(failures=(\d+)/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) return Number(m[1]);
  }
  if (/\b0\s+fail/i.test(text) || /all tests passed/i.test(text)) return 0;
  return null;
}
