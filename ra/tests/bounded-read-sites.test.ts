// W1-m residual (2026-12-21): the last stat-then-whole-read sites
// (session index, board-undo inspect, MCP tool-cache/approvals/tasks,
// long-horizon checkpoint, routing journal) blocked forever on a fifo
// store file and loaded lying-size files whole past their caps.
// Proven pre-fix: fifo at approvals/tasks/cache/checkpoint/journal
// each hung past a 3 s timeout (rc=124); cache symlink ->
// /proc/kallsyms read whole and misnamed "corrupt". All now ride the
// fd-capped bounded helpers; head/tail/stream helpers got the same
// O_NONBLOCK + fstat open-race recheck and invalid-cap refusal.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readMcpToolCache } from "../src/mcp.ts";
import { readMcpSkillApprovals } from "../src/mcp-skills.ts";
import { readMcpTaskStore } from "../src/mcp-tasks.ts";
import { readCheckpoint } from "../src/long-horizon.ts";
import { RoutingJournal } from "../src/routing-journal.ts";
import {
  readTextFileHead, readTextFileTail, streamFileIntoHash,
} from "../src/server/bounded-json.ts";
import { SESSION_INDEX_FILE, clearSessionSummaryCache, listSessionSummaries } from "../src/server/session.ts";
import { BoardUndoManager } from "../src/server/board-undo.ts";
import { clearCheckpoints, snapshotFiles } from "../src/server/checkpoint.ts";

function withDir(run: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "ra-bounded-sites-"));
  try { run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}
function fifo(dir: string, name = "store.json"): string | null {
  if (process.platform === "win32") return null;
  const p = join(dir, name);
  return spawnSync("mkfifo", [p]).status === 0 ? p : null;
}

describe("stat-then-whole-read sites on bounded helpers (W1-m)", () => {
  test("fifo store files refuse by name, never block", () => {
    withDir((dir) => {
      const p = fifo(dir);
      if (!p) return;
      expect(readMcpSkillApprovals(p)).toEqual({});
      expect(() => readMcpTaskStore(p)).toThrow(/cannot read.*unreadable/);
      const diags: string[] = [];
      expect(readMcpToolCache(p, (d) => diags.push(d.detail))).toEqual({});
      expect(diags[0]).toContain("unreadable/oversize");
      expect(() => readCheckpoint(p)).toThrow(/not readable.*unreadable/);
      expect(new RoutingJournal(p).read()).toEqual([]);
    });
  });

  test("lying stat size (procfs) refuses oversize by name, not corrupt", () => {
    if (!existsSync("/proc/kallsyms")) return;
    withDir((dir) => {
      const p = join(dir, "store.json");
      symlinkSync("/proc/kallsyms", p); // stat 0, ~10 MB real; caps are 4 MiB
      const diags: string[] = [];
      expect(readMcpToolCache(p, (d) => diags.push(d.detail))).toEqual({});
      expect(diags[0]).toContain("unreadable/oversize");
      expect(readMcpSkillApprovals(p)).toEqual({});
      expect(() => readMcpTaskStore(p)).toThrow(/over the 4 MiB cap/);
      expect(() => readCheckpoint(p)).toThrow(/exceeds 4194304 cap/);
    });
  });

  test("missing and valid stores behave exactly as before", () => {
    withDir((dir) => {
      const missing = join(dir, "nope.json");
      expect(readMcpSkillApprovals(missing)).toEqual({});
      expect(readMcpTaskStore(missing)).toEqual({});
      expect(readMcpToolCache(missing)).toEqual({});
      expect(() => readCheckpoint(missing)).toThrow(/not readable.*missing/);
      const ok = join(dir, "ok.json");
      writeFileSync(ok, JSON.stringify({ version: 1, approvals: {} }));
      expect(readMcpSkillApprovals(ok)).toEqual({});
      writeFileSync(ok, JSON.stringify({ version: 1, tickets: {} }));
      expect(readMcpTaskStore(ok)).toEqual({});
      writeFileSync(ok, "x".repeat(4 * 1024 * 1024 + 1));
      expect(() => readMcpTaskStore(ok)).toThrow(/over the 4 MiB cap/);
    });
  });

  test("fifo session index heals from full scan instead of blocking", () => {
    withDir((dir) => {
      writeFileSync(join(dir, "s1.json"), JSON.stringify({
        id: "s1", cwd: "/tmp/s1", messages: [{ role: "user", content: "hi", ts: 1 }],
        simpleMode: false, created: 1000, updated: 2000,
      }));
      if (!fifo(dir, SESSION_INDEX_FILE)) return;
      clearSessionSummaryCache();
      const out = listSessionSummaries(dir);
      expect(out.map((s) => s.id)).toContain("s1");
    });
  });

  test("fifo undo target refuses by name in preview, never blocks/throws", () => {
    withDir((dir) => {
      writeFileSync(join(dir, "a.txt"), "before\n");
      snapshotFiles(dir, ["a.txt"], "before edit");
      rmSync(join(dir, "a.txt"));
      if (!fifo(dir, "a.txt")) { clearCheckpoints(dir); return; }
      const out = new BoardUndoManager({ cwd: dir }).preview();
      expect(out.ok).toBe(true);
      if (out.ok) {
        const file = out.value.preview!.files.find((f) => f.file === "a.txt");
        expect(file?.status).toBe("refused");
        expect(file?.reason).toContain("unreadable");
      }
      clearCheckpoints(dir);
    });
  });

  test("head/tail/stream helpers: invalid cap + fifo refuse, valid unchanged", () => {
    withDir((dir) => {
      const p = join(dir, "log.txt");
      writeFileSync(p, "one\ntwo\nthree\n");
      expect(readTextFileHead(p, 4)).toMatchObject({ ok: true, text: "one\n", truncated: true });
      expect(readTextFileTail(p, 10)).toMatchObject({ ok: true, text: "three\n", truncated: true });
      for (const cap of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(readTextFileHead(p, cap).ok).toBe(false);
        expect(readTextFileTail(p, cap).ok).toBe(false);
      }
      const hash = createHash("sha256");
      const streamed = streamFileIntoHash(hash, p, Number.POSITIVE_INFINITY);
      expect(streamed.retained).toBeNull(); // infinite retain cannot unbound memory
      expect(streamed.bytes).toBe(14);
      const f = fifo(dir, "pipe.txt");
      if (f) {
        expect(readTextFileHead(f, 10).ok).toBe(false);
        expect(readTextFileTail(f, 10).ok).toBe(false);
        expect(() => streamFileIntoHash(createHash("sha256"), f)).toThrow(/not a regular file/);
      }
      const sub = join(dir, "dir.txt");
      mkdirSync(sub);
      expect(readTextFileTail(sub, 10).ok).toBe(false);
    });
  });
});
