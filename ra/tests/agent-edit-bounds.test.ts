// tests/agent-edit-bounds.test.ts — W1-m residual (2026-12-20):
// edit/write-path whole-file reads (named residual of the agent
// file-read slice). Verdict: EDIT/APPLYEDIT/MULTIEDIT, edit
// previews, tribunal baseline + after-read, write-guard
// fingerprinting and MOVE all loaded the whole target unbounded
// (fifo blocked on open, huge file OOM'd before any refusal).
// Now stat-first caps (PROVISIONAL 8 MiB = read cap): edit paths
// refuse BY NAME with no mutation; WRITE-overwrite and MOVE stay
// allowed above the cap with bounded baseline/fingerprint capture.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync, rmSync, truncateSync, writeFileSync, readFileSync,
  closeSync, openSync, existsSync, statSync, utimesSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  toolEdit, toolMultiEdit, toolWrite, toolMove,
  previewEdit, previewMultiEdit, previewWrite,
  AGENT_FILE_EDIT_MAX_BYTES,
} from "../src/tools/index.ts";
import {
  fingerprintFile, recordCurrentFingerprint, staleReadRefusal,
  FINGERPRINT_MAX_BYTES, type ReadFingerprints,
} from "../src/write-guard.ts";
import { buildRunDiff } from "../src/tribunal.ts";

function dir(): string {
  return mkdtempSync(join(tmpdir(), "ra-aeb-"));
}
function sparse(path: string, bytes: number): void {
  const fd = openSync(path, "w");
  truncateSync(path, bytes);
  closeSync(fd);
}
function mkfifo(path: string): boolean {
  if (process.platform === "win32") return false;
  return spawnSync("mkfifo", [path]).status === 0;
}

describe("agent EDIT-path bounds", () => {
  test("caps pinned literal (PROVISIONAL 8 MiB, aligned read/edit/fingerprint)", () => {
    expect(AGENT_FILE_EDIT_MAX_BYTES).toBe(8 * 1024 * 1024);
    expect(FINGERPRINT_MAX_BYTES).toBe(8 * 1024 * 1024);
  });

  test("normal edit/multiedit/preview unchanged", () => {
    const d = dir();
    try {
      writeFileSync(join(d, "a.txt"), "one\ntwo\n");
      expect(toolEdit({ cwd: d }, "a.txt", "one", "1")).toContain("Edited a.txt");
      expect(readFileSync(join(d, "a.txt"), "utf-8")).toBe("1\ntwo\n");
      expect(toolMultiEdit({ cwd: d }, "a.txt", [{ old: "two", new: "2" }]))
        .toContain("Edited a.txt (1 edits)");
      const prev = previewEdit({ cwd: d }, "a.txt", "1", "one");
      expect(prev.ok).toBe(true);
      if (prev.ok) expect(prev.newText).toBe("one\n2\n");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("oversize sparse refused by name on EDIT/MULTIEDIT/previews, no mutation", () => {
    const d = dir();
    try {
      const big = join(d, "big.txt");
      sparse(big, AGENT_FILE_EDIT_MAX_BYTES + 1);
      for (const out of [
        toolEdit({ cwd: d }, "big.txt", "x", "y"),
        toolMultiEdit({ cwd: d }, "big.txt", [{ old: "x", new: "y" }]),
      ]) {
        expect(out).toContain("too large to edit whole");
        expect(out).toContain(String(AGENT_FILE_EDIT_MAX_BYTES));
        expect(out).toContain("no change made");
      }
      for (const prev of [
        previewEdit({ cwd: d }, "big.txt", "x", "y"),
        previewMultiEdit({ cwd: d }, "big.txt", [{ old: "x", new: "y" }]),
        previewWrite({ cwd: d }, "big.txt", "new body"),
      ]) {
        expect(prev.ok).toBe(false);
        if (!prev.ok) expect(prev.error).toContain("too large to edit whole");
      }
      expect(statSync(big).size).toBe(AGENT_FILE_EDIT_MAX_BYTES + 1);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("fifo refused by name on EDIT/preview/MOVE, never opened (would block)", () => {
    const d = dir();
    try {
      if (!mkfifo(join(d, "pipe.txt"))) return;
      expect(toolEdit({ cwd: d }, "pipe.txt", "x", "y"))
        .toContain("not a readable regular file");
      const prev = previewWrite({ cwd: d }, "pipe.txt", "body");
      expect(prev.ok).toBe(false);
      expect(toolMove({ cwd: d }, "pipe.txt", "moved.txt", { destinationApproved: true }))
        .toContain("not a regular file");
      expect(existsSync(join(d, "moved.txt"))).toBe(false);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("WRITE overwrite of oversize allowed; baseline is named placeholder, not content/null", () => {
    const d = dir();
    try {
      sparse(join(d, "big.txt"), AGENT_FILE_EDIT_MAX_BYTES + 5);
      const baseline = new Map<string, string | null>();
      const out = toolWrite({ cwd: d, baseline }, "big.txt", "small now\n");
      expect(out).toContain("Wrote big.txt");
      expect(readFileSync(join(d, "big.txt"), "utf-8")).toBe("small now\n");
      const captured = [...baseline.values()][0];
      expect(captured).toContain("baseline not captured");
      expect(captured).toContain(String(AGENT_FILE_EDIT_MAX_BYTES + 5));
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("MOVE of oversize allowed (rename O(1)); fingerprint is stat marker", () => {
    const d = dir();
    try {
      sparse(join(d, "big.bin"), AGENT_FILE_EDIT_MAX_BYTES + 7);
      const readFingerprints: ReadFingerprints = new Map();
      const out = toolMove({ cwd: d, readFingerprints }, "big.bin", "moved.bin",
        { destinationApproved: true });
      expect(out).toContain("Moved big.bin -> moved.bin");
      expect(statSync(join(d, "moved.bin")).size).toBe(AGENT_FILE_EDIT_MAX_BYTES + 7);
      const fp = [...readFingerprints.values()][0];
      expect(fp).toStartWith(`oversize:${AGENT_FILE_EDIT_MAX_BYTES + 7}:`);
      // Unchanged oversize file: no stale refusal; size change trips it.
      const holder = { readFingerprints };
      const destAbs = [...readFingerprints.keys()][0]!;
      expect(staleReadRefusal(holder, destAbs, "moved.bin")).toBeNull();
      sparse(join(d, "moved.bin"), AGENT_FILE_EDIT_MAX_BYTES + 9);
      expect(staleReadRefusal(holder, destAbs, "moved.bin")).toContain("stale-read refused");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("write-guard fingerprint: hash under cap, marker over, null absent, fifo marker", () => {
    const d = dir();
    try {
      writeFileSync(join(d, "a.txt"), "hello");
      const h1 = fingerprintFile(join(d, "a.txt"));
      expect(h1).toMatch(/^[0-9a-f]{64}$/);
      writeFileSync(join(d, "a.txt"), "hellp"); // same size edit still caught
      expect(fingerprintFile(join(d, "a.txt"))).not.toBe(h1);
      sparse(join(d, "big.txt"), FINGERPRINT_MAX_BYTES + 1);
      expect(fingerprintFile(join(d, "big.txt")))
        .toStartWith(`oversize:${FINGERPRINT_MAX_BYTES + 1}:`);
      expect(fingerprintFile(join(d, "nope.txt"))).toBeNull();
      if (mkfifo(join(d, "pipe.txt"))) {
        expect(fingerprintFile(join(d, "pipe.txt"))).toStartWith("nonfile:");
      }
      // Hash baseline vs file grown past cap: stale, never equal.
      const readFingerprints: ReadFingerprints = new Map();
      const holder = { readFingerprints };
      recordCurrentFingerprint(holder, join(d, "a.txt"));
      sparse(join(d, "a.txt"), FINGERPRINT_MAX_BYTES + 1);
      expect(staleReadRefusal(holder, join(d, "a.txt"), "a.txt"))
        .toContain("stale-read refused");
      // mtime-only change above cap also trips (marker semantics).
      recordCurrentFingerprint(holder, join(d, "big.txt"));
      const later = new Date(Date.now() + 60_000);
      utimesSync(join(d, "big.txt"), later, later);
      expect(staleReadRefusal(holder, join(d, "big.txt"), "big.txt"))
        .toContain("stale-read refused");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("tribunal diff: oversize after-state is named placeholder, normal unchanged", () => {
    const d = dir();
    try {
      sparse(join(d, "big.txt"), AGENT_FILE_EDIT_MAX_BYTES + 3);
      writeFileSync(join(d, "small.txt"), "after\n");
      const baseline = new Map<string, string | null>([
        [join(d, "big.txt"), "before"],
        [join(d, "small.txt"), "before\n"],
      ]);
      const diff = buildRunDiff({ cwd: d, baseline });
      const big = diff.files.find((f) => f.path === "big.txt");
      expect(big?.after).toContain("after-state not captured");
      expect(big?.after).toContain(String(AGENT_FILE_EDIT_MAX_BYTES + 3));
      const small = diff.files.find((f) => f.path === "small.txt");
      expect(small?.after).toBe("after\n");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
