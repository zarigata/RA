// tests/escalation-read-bounds.test.ts — W1-m residual (2026-12-20):
// escalation ignore/excerpt reads + package/mentor arrays bounded.
// Hostile: oversize ignore degrades to exclude-all (never silently
// drops an exclusion), huge excerpt head-read, fifo/dir refused,
// over-cap confidential/candidates/arrays/mentor output capped,
// normal sizes byte-identical. Offline, no model calls.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, truncateSync, writeFileSync, mkdirSync, openSync, closeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import {
  buildEscalationPackage,
  loadIgnorePatterns,
  parseMentorResponse,
  pathExcluded,
  ESCALATION_IGNORE_MAX_BYTES,
  ESCALATION_MAX_CANDIDATE_FILES,
  ESCALATION_MAX_PACKAGE_ITEMS,
  MENTOR_MAX_ITEMS,
  MENTOR_MAX_PATCH_CHARS,
} from "../src/escalation.ts";

function dir(): string { return mkdtempSync(join(tmpdir(), "ra-esc-bounds-")); }
function pkg(cwd: string, files: string[], extra: Record<string, unknown> = {}) {
  return buildEscalationPackage({
    objective: "o", problem: "p", cwd, files,
    attemptedSolutions: [], errors: [], acceptanceCriteria: ["a"],
    maxPackageChars: 12000, confidentialPaths: [], env: {},
    ...extra,
  } as Parameters<typeof buildEscalationPackage>[0]);
}

describe("escalation read bounds", () => {
  test("normal ignore + excerpt unchanged; excluded named", () => {
    const d = dir();
    try {
      writeFileSync(join(d, ".gitignore"), "secret.txt\n");
      writeFileSync(join(d, "a.ts"), "export const a = 1;\n");
      writeFileSync(join(d, "secret.txt"), "nope");
      const p = pkg(d, ["a.ts", "secret.txt", ".env"]);
      expect(p.codeExcerpts).toEqual([{ path: "a.ts", excerpt: "export const a = 1;\n", truncated: false }]);
      expect(p.sanitization.excludedFiles).toEqual(["secret.txt", ".env"]);
      expect(pathExcluded("anything.ts", ["*"])).toBe(true);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("oversize ignore file degrades to exclude-all, never drops exclusion", () => {
    const d = dir();
    try {
      const fd = openSync(join(d, ".gitignore"), "w");
      truncateSync(join(d, ".gitignore"), ESCALATION_IGNORE_MAX_BYTES + 1);
      closeSync(fd);
      writeFileSync(join(d, "a.ts"), "code");
      expect(loadIgnorePatterns(d)).toContain("*");
      const p = pkg(d, ["a.ts"]);
      expect(p.codeExcerpts).toEqual([]);
      expect(p.sanitization.excludedFiles).toEqual(["a.ts"]);
      // over-long single pattern / over-cap confidential list: same
      writeFileSync(join(d, ".gitignore"), `${"x".repeat(600)}\n`);
      expect(loadIgnorePatterns(d)).toContain("*");
      rmSync(join(d, ".gitignore"));
      const p2 = pkg(d, ["a.ts"], { confidentialPaths: ["y".repeat(600)] });
      expect(p2.codeExcerpts).toEqual([]);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("huge excerpt head-read + truncated; dir/fifo refused without blocking", () => {
    const d = dir();
    try {
      writeFileSync(join(d, "big.ts"), "A".repeat(2000) + "B".repeat(5_000_000));
      mkdirSync(join(d, "subdir"));
      execFileSync("mkfifo", [join(d, "pipe")]);
      const p = pkg(d, ["big.ts", "subdir", "pipe", "missing.ts"]);
      expect(p.codeExcerpts.length).toBe(1);
      expect(p.codeExcerpts[0]!.excerpt).toBe("A".repeat(2000));
      expect(p.codeExcerpts[0]!.truncated).toBe(true);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("candidate/array/budget caps; hostile shapes do not crash", () => {
    const d = dir();
    try {
      writeFileSync(join(d, "a.ts"), "code");
      const many = Array.from({ length: ESCALATION_MAX_CANDIDATE_FILES + 500 }, () => ".env");
      const p = pkg(d, many, {
        attemptedSolutions: Array.from({ length: 500 }, (_, i) => `try ${i}`),
        errors: "not-an-array",
        maxPackageChars: Number.NaN,
      });
      expect(p.attemptedSolutions.length).toBe(ESCALATION_MAX_PACKAGE_ITEMS);
      expect(p.errors).toEqual([]);
      expect(p.sanitization.excludedFiles.length).toBeLessThanOrEqual(101);
      expect(p.sanitization.excludedFiles.at(-1)).toContain("more excluded");
      const p2 = pkg(d, ["a.ts"], { maxPackageChars: Number.POSITIVE_INFINITY });
      expect(p2.codeExcerpts.length).toBe(1); // falls back, never unbounded
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("mentor reply arrays/patches capped", () => {
    const reply = JSON.stringify({
      rootCause: "r".repeat(9000), strategy: "s",
      filesToModify: Array.from({ length: 500 }, (_, i) => `f${i}.ts`),
      steps: Array.from({ length: 500 }, () => "x".repeat(5000)),
      patches: Array.from({ length: 500 }, () => ({ path: "a.ts", patch: "p".repeat(50_000) })),
      verification: [], regressions: [], lessons: [],
    });
    const parsed = parseMentorResponse(reply);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.response.rootCause.length).toBe(4000);
      expect(parsed.response.filesToModify.length).toBe(MENTOR_MAX_ITEMS);
      expect(parsed.response.steps[0]!.length).toBe(1000);
      expect(parsed.response.patches.length).toBe(MENTOR_MAX_ITEMS);
      expect(parsed.response.patches[0]!.patch.length).toBe(MENTOR_MAX_PATCH_CHARS);
    }
  });
});
