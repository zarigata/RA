// P6.5 loop health surface (read-only): what the self-improvement
// loop has actually done, from the records it already leaves on disk
// — meta-watch snapshots (benchmarks/meta-watch/<board>/<date>.json,
// SavedSnapshot in daily.ts) and profile proposals
// (benchmarks/proposals/*.json, Proposal in harness/iterate.ts).
//
// Honesty rules, pinned by ra/tests/loop-health.test.ts:
// - read-only: this module never writes, applies, or fetches;
// - missing/corrupt/hostile files yield an honest empty + a corrupt
//   count, never invented numbers and never a throw;
// - only validated scalar fields surface (no rows, no candidate
//   profiles, no notes) — a hostile file cannot smuggle bulk text
//   or secrets into the Board through this surface;
// - "candidates queued" = boards whose LATEST snapshot verdict is
//   "above" (movers awaiting matrix-refresh / profile-iterate);
//   "gate verdicts pending" = proposals still "proposed", awaiting
//   the single human gate (apply-proposal). Distinct queues, both
//   counted from disk, lists capped with honest totals.
// PROVISIONAL (2026-12-19): built ahead of the P6.1 cadence entry
// gate — the surface is read-only data addition; the scheduled loop
// itself still waits on that gate (ROADMAP P6.5).

import { existsSync } from "node:fs";
import { readJsonFileBounded } from "../server/bounded-json.ts";
import { scanDirBounded } from "../server/bounded-dir.ts";
import { join } from "node:path";
import { RA_ROOT } from "../paths.ts";

/** Per-file read bound; larger files count corrupt, never parsed. */
export const LOOP_HEALTH_FILE_BYTES = 2 * 1024 * 1024;
export const LOOP_HEALTH_BOARDS_SHOWN = 12;
export const LOOP_HEALTH_PROPOSALS_SHOWN = 12;
/** Per-directory scan cap (W1-m residual, PROVISIONAL): downstream
 * board/file caps already existed, but readdir materialised the
 * whole directory first. Streaming scan stops here; a truncated
 * directory counts corrupt (honestly incomplete), never complete. */
export const LOOP_HEALTH_DIR_SCAN_MAX = 4096;
const MAX_BOARDS_SCANNED = 64;
const MAX_FILES_SCANNED = 512;
const BOARD_RE = /^[a-z0-9][a-z0-9-]*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface LoopBoardHealth {
  board: string;
  /** Latest snapshot date for this board (YYYY-MM-DD). */
  date: string;
  fetchedAt: string;
  delta: number | null;
  verdict: "above" | "below" | null;
  rows: number;
  runId: string | null;
  snapshots: number;
}

export interface LoopProposalHealth {
  id: string;
  profileId: string;
  createdAt: string;
  live: boolean;
  totalFailures: number;
}

export interface LoopHealth {
  /** Newest snapshot across boards; null when none on disk. */
  lastRun: LoopBoardHealth | null;
  boards: LoopBoardHealth[];
  boardsTotal: number;
  /** Boards whose latest verdict is "above" — movers queued. */
  candidatesQueued: number;
  /** Proposals still "proposed" — awaiting apply-proposal. */
  gatePending: LoopProposalHealth[];
  gatePendingTotal: number;
  proposalsTotal: number;
  /** Files skipped as corrupt/oversize/hostile across both stores. */
  corrupt: number;
}

const EMPTY: LoopHealth = {
  lastRun: null, boards: [], boardsTotal: 0, candidatesQueued: 0,
  gatePending: [], gatePendingTotal: 0, proposalsTotal: 0, corrupt: 0,
};

function readJsonCapped(path: string): unknown {
  // Stat-first via the shared helper (W1-m): the old size check was
  // fifo-unsafe — a fifo reports size 0, passed the cap, then
  // readFileSync blocked the Board state build. Non-files and
  // oversize now throw into the corrupt count, never opened.
  const bounded = readJsonFileBounded(path, LOOP_HEALTH_FILE_BYTES);
  if (!bounded.ok) throw new Error(bounded.reason);
  return bounded.value;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function validIso(v: unknown): v is string {
  return typeof v === "string" && v.length <= 40 && !Number.isNaN(Date.parse(v));
}

function parseSnapshot(v: unknown, board: string, date: string): LoopBoardHealth | null {
  if (!isRecord(v)) return null;
  if (v.board !== board || v.date !== date) return null;
  if (!validIso(v.fetchedAt)) return null;
  if (!(v.delta === null || (typeof v.delta === "number" && Number.isFinite(v.delta)))) return null;
  if (!(v.verdict === null || v.verdict === "above" || v.verdict === "below")) return null;
  if (!Array.isArray(v.rows)) return null;
  if (!(v.runId === null || (typeof v.runId === "string" && v.runId.length <= 120))) return null;
  return {
    board, date, fetchedAt: v.fetchedAt, delta: v.delta, verdict: v.verdict,
    rows: v.rows.length, runId: v.runId, snapshots: 0,
  };
}

function parseProposal(v: unknown): (LoopProposalHealth & { status: string }) | null {
  if (!isRecord(v)) return null;
  if (typeof v.id !== "string" || !v.id || v.id.length > 160) return null;
  if (typeof v.profileId !== "string" || !v.profileId || v.profileId.length > 160) return null;
  if (!validIso(v.createdAt)) return null;
  if (v.status !== "proposed" && v.status !== "applied" && v.status !== "reverted") return null;
  if (typeof v.live !== "boolean") return null;
  if (typeof v.totalFailures !== "number" || !Number.isInteger(v.totalFailures) || v.totalFailures < 0) return null;
  return { id: v.id, profileId: v.profileId, createdAt: v.createdAt, live: v.live, totalFailures: v.totalFailures, status: v.status };
}

/** Aggregate loop health from a repo root. Never throws. */
export function readLoopHealth(root: string = RA_ROOT): LoopHealth {
  try {
    let corrupt = 0;
    const boards: LoopBoardHealth[] = [];
    const watchDir = join(root, "benchmarks", "meta-watch");
    if (existsSync(watchDir)) {
      const found: string[] = [];
      const boardScan = scanDirBounded(watchDir, LOOP_HEALTH_DIR_SCAN_MAX, (name, e) => {
        if (e.isDirectory() && BOARD_RE.test(name)) found.push(name);
      });
      if (boardScan.truncated) corrupt++;
      const names = found.sort().slice(0, MAX_BOARDS_SCANNED);
      for (const board of names) {
        const dir = join(watchDir, board);
        let files: string[] = [];
        try {
          const found: string[] = [];
          const fileScan = scanDirBounded(dir, LOOP_HEALTH_DIR_SCAN_MAX, (f) => {
            if (DATE_RE.test(f.slice(0, 10)) && f.endsWith(".json")) found.push(f);
          });
          if (fileScan.truncated) corrupt++;
          files = found.sort().slice(-MAX_FILES_SCANNED);
        } catch { corrupt++; continue; }
        let latest: LoopBoardHealth | null = null;
        let snapshots = 0;
        for (const f of files) {
          try {
            const snap = parseSnapshot(readJsonCapped(join(dir, f)), board, f.slice(0, 10));
            if (!snap) { corrupt++; continue; }
            snapshots++;
            if (!latest || snap.date > latest.date) latest = snap;
          } catch { corrupt++; }
        }
        if (latest) boards.push({ ...latest, snapshots });
      }
    }
    boards.sort((a, b) => b.fetchedAt.localeCompare(a.fetchedAt) || a.board.localeCompare(b.board));

    const pending: LoopProposalHealth[] = [];
    let proposalsTotal = 0;
    const proposalsDir = join(root, "benchmarks", "proposals");
    if (existsSync(proposalsDir)) {
      let files: string[] = [];
      try {
        const found: string[] = [];
        const propScan = scanDirBounded(proposalsDir, LOOP_HEALTH_DIR_SCAN_MAX, (f) => {
          if (f.endsWith(".json")) found.push(f);
        });
        if (propScan.truncated) corrupt++;
        files = found.sort().slice(0, MAX_FILES_SCANNED);
      } catch { corrupt++; }
      for (const f of files) {
        try {
          const p = parseProposal(readJsonCapped(join(proposalsDir, f)));
          if (!p) { corrupt++; continue; }
          proposalsTotal++;
          if (p.status === "proposed") {
            const { status: _status, ...rest } = p;
            pending.push(rest);
          }
        } catch { corrupt++; }
      }
    }
    pending.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));

    return {
      lastRun: boards[0] ?? null,
      boards: boards.slice(0, LOOP_HEALTH_BOARDS_SHOWN),
      boardsTotal: boards.length,
      candidatesQueued: boards.filter((b) => b.verdict === "above").length,
      gatePending: pending.slice(0, LOOP_HEALTH_PROPOSALS_SHOWN),
      gatePendingTotal: pending.length,
      proposalsTotal,
      corrupt,
    };
  } catch {
    return { ...EMPTY };
  }
}
