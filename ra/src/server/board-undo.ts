// Board undo (P9 queue, 2026-12-13) — undo the last change from the
// page, safely. Mirrors the workflow launcher's contract:
//
//   preview → plain-words description of exactly what undoing the
//             LATEST checkpoint would do, per file, plus a one-time
//             confirm token bound to that checkpoint and to hashes of
//             the current files + saved copies. Mutates nothing.
//   confirm → token only (the client can never name a path, cwd or
//             checkpoint). The checkpoint must still be latest and
//             every hash must still match, or NOTHING is restored
//             and the refusal says why by name. Success consumes the
//             undo point, exactly like terminal `ra undo`.
//   deny    → token invalidated, nothing restored.
//
// While a Board run/workflow is active both steps refuse 409 — undo
// mid-run would fight the agent. Hostile-manifest hardening lives in
// checkpoint.ts (traversal/absolute/symlink entries refuse by name);
// this layer adds caps (display + inspect), binary/large labelling,
// and honest counts. No model calls, no network.

import { createHash, randomUUID } from "node:crypto";
import { BRAND } from "../brand.ts";
import { existsSync, statSync } from "node:fs";
import { diffLines } from "../diff.ts";
import {
  checkpointSnapshotPath,
  checkpointTargetPath,
  listCheckpoints,
  restoreLatestDetailed,
  type NamedCheckpoint,
  type RefusedEntry,
} from "./checkpoint.ts";
import { plainApprovalText, plainMessageWhen, plainPathLabel } from "./plain-words.ts";
import { readFileBounded } from "./bounded-json.ts";

export const UNDO_TOKEN_TTL_MS = 10 * 60_000;
/** Files shown in a preview payload; the rest are counted, not hidden. */
export const UNDO_PREVIEW_FILE_CAP = 100;
/** Entries inspected (and hash-bound) at most; beyond this, terminal. */
export const UNDO_INSPECT_CAP = 2_000;
/** Above this, line counts are labelled unavailable instead of computed. */
export const UNDO_DIFF_BYTE_CAP = 512 * 1024;
/** Above this, the fingerprint uses size+mtime instead of content hash. */
export const UNDO_HASH_BYTE_CAP = 8 * 1024 * 1024;
const MAX_PENDING_TOKENS = 8;

export type UndoFileStatus = "restore" | "matches" | "remove" | "missing-snapshot" | "refused";

export interface UndoFilePreview {
  file: string;
  /** Starter label: "index.html in bakery" / "a private file". */
  plainFile: string;
  /** True when plainFile hides a secret-looking name — UI warns. */
  privateFile?: boolean;
  status: UndoFileStatus;
  /** Plain-words consequence, starter-safe (no jargon, no raw path). */
  plain: string;
  /** Starter-safe refusal reason (raw `reason` is advanced-only). */
  plainReason?: string;
  /** Lines changed since the save (+added / −removed), when countable. */
  added: number | null;
  removed: number | null;
  binary?: boolean;
  large?: boolean;
  reason?: string;
}

export interface UndoPreview {
  checkpointId: string;
  /** ISO time the undo point was saved. */
  savedAt: string;
  /** Starter saved time: "yesterday at 2:49 pm". */
  plainSavedWhen: string;
  /** Secret-looking files in the whole point (incl. omitted rows). */
  privateFileCount: number;
  label?: string;
  summary: string;
  warning: string;
  files: UndoFilePreview[];
  totalFiles: number;
  omittedFiles: number;
  /** Older undo points that would remain after this one is used. */
  olderUndoPoints: number;
  counts: Record<UndoFileStatus, number>;
}

export interface UndoResult {
  checkpointId: string;
  restored: string[];
  removed: string[];
  alreadyMatching: string[];
  refused: RefusedEntry[];
  missingSnapshots: string[];
  /** Starter labels for the lists above (advanced keeps raw). */
  plainRestored: string[];
  plainRemoved: string[];
  plainAlreadyMatching: string[];
  plainMissingSnapshots: string[];
  plainRefused: Array<{ plainFile: string; privateFile?: boolean; plainReason: string }>;
  privateFileCount: number;
  remainingUndoPoints: number;
  message: string;
}

export type UndoOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: string; message: string };

function fail<T>(status: number, error: string, message: string): UndoOutcome<T> {
  return { ok: false, status, error, message };
}

interface InspectedEntry {
  preview: UndoFilePreview;
  /** Fingerprint parts: current state + saved-copy state. */
  currentMark: string;
  snapshotMark: string;
}

interface Inspection {
  checkpoint: NamedCheckpoint;
  olderUndoPoints: number;
  entries: InspectedEntry[];
  fingerprint: string;
}

function hashBytes(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function isBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

/** Read a file for inspection; large files are marked, not loaded whole. */
function readForInspect(path: string): { buf: Buffer | null; mark: string; large: boolean } {
  // fd-capped bounded read (W1-m): stat-then-whole-read let a fifo
  // target block preview and a growing/lying-size file load whole.
  const read = readFileBounded(path, UNDO_HASH_BYTE_CAP);
  if (!read.ok) {
    if (read.reason === "too_large") {
      const st = statSync(path);
      return { buf: null, mark: `large:${read.size ?? st.size}:${Math.round(st.mtimeMs)}`, large: true };
    }
    throw new Error(`undo inspect: '${path}' is ${read.reason}`);
  }
  return { buf: read.buf, mark: `sha256:${hashBytes(read.buf)}`, large: false };
}

function lineCounts(snapshot: Buffer, current: Buffer): { added: number; removed: number } | null {
  if (snapshot.length > UNDO_DIFF_BYTE_CAP || current.length > UNDO_DIFF_BYTE_CAP) return null;
  const a = snapshot.toString("utf-8");
  const b = current.toString("utf-8");
  // LCS diff is quadratic; refuse absurd line counts honestly.
  const aLines = a.split("\n").length;
  const bLines = b.split("\n").length;
  if (aLines * bLines > 4_000_000) return null;
  let added = 0;
  let removed = 0;
  for (const line of diffLines(a, b)) {
    if (line.type === "add") added++;
    else if (line.type === "remove") removed++;
  }
  return { added, removed };
}

function countLines(buf: Buffer): number {
  if (!buf.length) return 0;
  let n = 0;
  for (const byte of buf) if (byte === 10) n++;
  return buf[buf.length - 1] === 10 ? n : n + 1;
}

/** Starter label + private flag for one undo file (never raw path). */
function plainUndoFile(rel: string): { plainFile: string; privateFile?: boolean } {
  const plainFile = plainPathLabel(rel);
  return plainFile === "a private file" ? { plainFile, privateFile: true } : { plainFile };
}

/**
 * Starter-safe refusal reason: known checkpoint reasons in plain
 * words (the raw reason can carry a symlink path or jargon like
 * "NUL byte"); anything unknown still goes through plainApprovalText
 * so no path token survives. Advanced keeps the raw `reason`.
 */
export function plainUndoReason(reason: unknown): string {
  // W1-m: null/hostile reasons crashed raw; a 100k reason echoed
  // whole through plainApprovalText. Cap before any processing.
  if (typeof reason !== "string" || !reason) return "the saved name is not a plain file name";
  reason = reason.slice(0, 512);
  if (reason.includes("symbolic link")) return "it passes through a shortcut link — undo never follows those";
  const known: Record<string, string> = {
    "empty path in the saved list": "the saved list has a blank entry",
    "path contains a NUL byte": "the saved name contains a hidden control character",
    "path uses backslash separators": "the saved name uses Windows-style separators",
    "absolute paths are never restored": "it points outside this project",
    "path climbs out of the project (..)": "it points outside this project",
    "path climbs out of the project": "it points outside this project",
    "path has an empty or . segment": "the saved name is not a plain file name",
    "a folder sits where this file should go": "a folder sits where this file should go",
    "the saved copy's id is not a plain name": "the saved copy has an unsafe name",
    "saved copy path escapes its store": "the saved copy points outside its storage",
  };
  return known[reason] ?? plainApprovalText(reason).text;
}

function refusedPreview(rel: string, reason: string): UndoFilePreview {
  reason = typeof reason === "string" ? reason.slice(0, 512) : "the saved name is not a plain file name";
  const plainReason = plainUndoReason(reason);
  return {
    file: rel, ...plainUndoFile(rel), status: "refused",
    plain: `will not be touched — ${plainReason}`, plainReason,
    added: null, removed: null, reason,
  };
}

function inspectEntry(cwd: string, cp: NamedCheckpoint, rel: string, absent: boolean): InspectedEntry {
  const target = checkpointTargetPath(cwd, rel);
  if (!target.ok) {
    return {
      preview: refusedPreview(rel, target.reason),
      currentMark: `refused:${target.reason}`,
      snapshotMark: "refused",
    };
  }
  const currentExists = existsSync(target.path);
  if (absent) {
    if (!currentExists) {
      return {
        preview: { file: rel, ...plainUndoFile(rel), status: "matches", plain: "already gone — nothing to do", added: 0, removed: 0 },
        currentMark: "absent",
        snapshotMark: "absent",
      };
    }
    const cur = readForInspect(target.path);
    const binary = cur.buf ? isBinary(cur.buf) : false;
    return {
      preview: {
        file: rel,
        ...plainUndoFile(rel),
        status: "remove",
        plain: "was created after the save — undo removes it",
        added: cur.buf && !binary ? countLines(cur.buf) : null,
        removed: 0,
        ...(binary ? { binary: true } : {}),
        ...(cur.large ? { large: true } : {}),
      },
      currentMark: cur.mark,
      snapshotMark: "absent",
    };
  }
  const store = checkpointSnapshotPath(cwd, cp.id, rel);
  if (!store.ok) {
    return {
      preview: refusedPreview(rel, store.reason),
      currentMark: currentExists ? readForInspect(target.path).mark : "absent",
      snapshotMark: `refused:${store.reason}`,
    };
  }
  if (!existsSync(store.path)) {
    return {
      preview: {
        file: rel,
        ...plainUndoFile(rel),
        status: "missing-snapshot",
        plain: "the saved copy is missing — undo cannot put this one back",
        added: null,
        removed: null,
      },
      currentMark: currentExists ? readForInspect(target.path).mark : "absent",
      snapshotMark: "missing",
    };
  }
  const snap = readForInspect(store.path);
  if (!currentExists) {
    return {
      preview: {
        file: rel,
        ...plainUndoFile(rel),
        status: "restore",
        plain: "is gone now — undo brings back the saved copy",
        added: null,
        removed: snap.buf && !isBinary(snap.buf) ? countLines(snap.buf) : null,
        ...(snap.buf && isBinary(snap.buf) ? { binary: true } : {}),
        ...(snap.large ? { large: true } : {}),
      },
      currentMark: "absent",
      snapshotMark: snap.mark,
    };
  }
  const cur = readForInspect(target.path);
  if (cur.mark === snap.mark) {
    return {
      preview: { file: rel, ...plainUndoFile(rel), status: "matches", plain: "already matches the saved copy — no change", added: 0, removed: 0 },
      currentMark: cur.mark,
      snapshotMark: snap.mark,
    };
  }
  const binary = (cur.buf ? isBinary(cur.buf) : false) || (snap.buf ? isBinary(snap.buf) : false);
  const counts = !binary && cur.buf && snap.buf ? lineCounts(snap.buf, cur.buf) : null;
  return {
    preview: {
      file: rel,
      ...plainUndoFile(rel),
      status: "restore",
      plain: binary
        ? "will go back to the saved copy (not a text file — line counts do not apply)"
        : "will go back to how it was at the save",
      added: counts?.added ?? null,
      removed: counts?.removed ?? null,
      ...(binary ? { binary: true } : {}),
      ...(cur.large || snap.large ? { large: true } : {}),
    },
    currentMark: cur.mark,
    snapshotMark: snap.mark,
  };
}

/** Inspect one entry; an unreadable target/snapshot (fifo, race-away)
 * refuses by name in the preview instead of throwing/hanging (W1-m). */
function inspectEntrySafe(cwd: string, cp: NamedCheckpoint, rel: string, absent: boolean): InspectedEntry {
  try {
    return inspectEntry(cwd, cp, rel, absent);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    return {
      preview: refusedPreview(rel, reason),
      currentMark: `refused:${reason}`,
      snapshotMark: "refused",
    };
  }
}

/** Inspect the latest checkpoint without mutating anything. */
function inspectLatest(cwd: string): Inspection | null {
  const list = listCheckpoints(cwd);
  const cp = list[0];
  if (!cp) return null;
  const entries: InspectedEntry[] = [];
  const seen = new Set<string>();
  for (const rel of cp.files) {
    if (seen.has(rel)) continue;
    seen.add(rel);
    entries.push(inspectEntrySafe(cwd, cp, rel, false));
  }
  for (const rel of cp.absent ?? []) {
    if (seen.has(rel)) continue;
    seen.add(rel);
    entries.push(inspectEntrySafe(cwd, cp, rel, true));
  }
  const fingerprint = hashBytes(
    Buffer.from(
      JSON.stringify([
        cp.id,
        cp.ts,
        entries.map((e) => [e.preview.file, e.preview.status, e.currentMark, e.snapshotMark]),
      ]),
      "utf-8",
    ),
  );
  return { checkpoint: cp, olderUndoPoints: list.length - 1, entries, fingerprint };
}

function summarize(inspection: Inspection, now: number): UndoPreview {
  const counts: Record<UndoFileStatus, number> = {
    restore: 0, matches: 0, remove: 0, "missing-snapshot": 0, refused: 0,
  };
  for (const e of inspection.entries) counts[e.preview.status]++;
  const bits: string[] = [];
  if (counts.restore) bits.push(`${counts.restore} file${counts.restore === 1 ? "" : "s"} will go back to the saved copy`);
  if (counts.remove) bits.push(`${counts.remove} created file${counts.remove === 1 ? "" : "s"} will be removed`);
  if (counts.matches) bits.push(`${counts.matches} already match${counts.matches === 1 ? "es" : ""} and will not change`);
  if (counts["missing-snapshot"]) bits.push(`${counts["missing-snapshot"]} cannot be put back (saved copy missing)`);
  if (counts.refused) bits.push(`${counts.refused} will not be touched (unsafe saved path, named below)`);
  const total = inspection.entries.length;
  return {
    checkpointId: inspection.checkpoint.id,
    savedAt: new Date(inspection.checkpoint.ts).toISOString(),
    plainSavedWhen: plainMessageWhen(inspection.checkpoint.ts, now),
    privateFileCount: inspection.entries.filter((e) => e.preview.privateFile).length,
    ...(inspection.checkpoint.label ? { label: inspection.checkpoint.label } : {}),
    summary: bits.length ? bits.join("; ") + "." : "This undo point covers no files.",
    warning:
      "Any edits made since the save to the files above will be lost, and this undo point is used up. " +
      (inspection.olderUndoPoints
        ? `${inspection.olderUndoPoints} older undo point${inspection.olderUndoPoints === 1 ? "" : "s"} would remain.`
        : "No older undo points remain after this one."),
    files: inspection.entries.slice(0, UNDO_PREVIEW_FILE_CAP).map((e) => e.preview),
    totalFiles: total,
    omittedFiles: Math.max(0, total - UNDO_PREVIEW_FILE_CAP),
    olderUndoPoints: inspection.olderUndoPoints,
    counts,
  };
}

export interface BoardUndoOptions {
  cwd: string;
  /** True while a Board run/workflow owns the project. */
  busy?: () => boolean;
  now?: () => number;
  tokenTtlMs?: number;
}

interface PendingToken {
  checkpointId: string;
  fingerprint: string;
  expiresAt: number;
}

export class BoardUndoManager {
  private readonly cwd: string;
  private readonly busyFn: () => boolean;
  private readonly nowFn: () => number;
  private readonly ttlMs: number;
  private readonly tokens = new Map<string, PendingToken>();

  constructor(opts: BoardUndoOptions) {
    // W1-m: snapshot hostile opts once (null/throwing getters raw-
    // crashed; non-function busy crashed preview; NaN/Infinity ttl
    // made tokens never expire). PROVISIONAL deny/default: unusable
    // cwd reads as no undo point, throwing busy fails closed (busy),
    // unusable clock falls back to wall time, ttl defaults + 1h cap.
    const snap = (k: string): unknown => {
      try { return opts && typeof opts === "object" ? (opts as Record<string, unknown>)[k] : undefined; }
      catch { return undefined; }
    };
    const cwd = snap("cwd");
    this.cwd = typeof cwd === "string" && cwd.length > 0 && cwd.length <= 4096 && !cwd.includes("\0") ? cwd : "";
    const busy = snap("busy");
    this.busyFn = typeof busy === "function"
      ? () => { try { return Boolean((busy as () => unknown)()); } catch { return true; } }
      : () => false;
    const now = snap("now");
    this.nowFn = () => {
      if (typeof now === "function") {
        try {
          const v = (now as () => unknown)();
          if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
        } catch { /* wall time below */ }
      }
      return Date.now();
    };
    const ttl = snap("tokenTtlMs");
    this.ttlMs = typeof ttl === "number" && Number.isFinite(ttl) && ttl > 0
      ? Math.min(Math.floor(ttl), 60 * 60_000)
      : UNDO_TOKEN_TTL_MS;
  }

  private prune(): void {
    const now = this.nowFn();
    for (const [token, pending] of this.tokens) {
      if (pending.expiresAt <= now) this.tokens.delete(token);
    }
    while (this.tokens.size >= MAX_PENDING_TOKENS) {
      const oldest = this.tokens.keys().next().value;
      if (oldest === undefined) break;
      this.tokens.delete(oldest);
    }
  }

  /**
   * Describe the latest undo point and issue a one-time confirm
   * token. `preview: null` is the honest teaching state (no undo
   * point yet) and carries no token.
   */
  preview(): UndoOutcome<{ preview: UndoPreview | null; token?: string; expiresAt?: number; message?: string }> {
    if (this.busyFn()) {
      return fail(409, "undo_busy", `${BRAND.proseName} is working on something you started here right now. Let it finish, or press Stop first — undoing mid-work would fight it. Nothing was changed.`);
    }
    const list = listCheckpoints(this.cwd);
    const cp = list[0];
    if (!cp) {
      return {
        ok: true,
        value: {
          preview: null,
          message:
            `There is nothing to undo yet. Before ${BRAND.proseName} changes any file it saves a copy of the original — that copy becomes your undo point, and it will be listed here.`,
        },
      };
    }
    const total = new Set([...cp.files, ...(cp.absent ?? [])]).size;
    if (total > UNDO_INSPECT_CAP) {
      return fail(
        422,
        "undo_too_large",
        `This undo point covers ${total.toLocaleString()} files — too many to check safely from this page. Run ra undo in your terminal inside this project instead. Nothing was changed.`,
      );
    }
    const inspection = inspectLatest(this.cwd);
    // W1-m: was unbounded recursion if the point kept racing away.
    if (!inspection) return fail(409, "undo_stale", "That undo point just went away, so there is nothing safe to preview. Nothing was changed. Open Undo again to see what remains.");
    this.prune();
    const token = randomUUID();
    const expiresAt = this.nowFn() + this.ttlMs;
    this.tokens.set(token, {
      checkpointId: inspection.checkpoint.id,
      fingerprint: inspection.fingerprint,
      expiresAt,
    });
    return { ok: true, value: { preview: summarize(inspection, this.nowFn()), token, expiresAt } };
  }

  /** Confirm with the preview token. Any mismatch restores nothing. */
  confirm(token: unknown): UndoOutcome<UndoResult> {
    if (typeof token !== "string" || !token || token.length > 128) {
      return fail(400, "token_required", "Undo needs the one-time token from the preview. Nothing was changed.");
    }
    const pending = this.tokens.get(token);
    if (!pending) {
      return fail(404, "undo_unknown", "That undo approval is not waiting — it may have been used, denied, or never issued. Nothing was changed. Open Undo again to see a fresh preview.");
    }
    if (pending.expiresAt <= this.nowFn()) {
      this.tokens.delete(token);
      return fail(410, "undo_expired", "That undo preview expired (10 minutes). Nothing was changed. Open Undo again to see a fresh preview.");
    }
    if (this.busyFn()) {
      // Approval kept, mirroring workflow launch: retry after Stop.
      return fail(409, "undo_busy", `${BRAND.proseName} is working on something you started here right now. Let it finish, or press Stop first — your undo approval is kept until it expires. Nothing was changed.`);
    }
    // One-time: consumed whatever happens next, so it cannot replay.
    this.tokens.delete(token);
    const inspection = inspectLatest(this.cwd);
    if (!inspection || inspection.checkpoint.id !== pending.checkpointId) {
      return fail(409, "undo_stale", "A newer undo point appeared since the preview (or the previewed one is gone), so undoing now would not match what you approved. Nothing was changed. Open Undo again to preview the newest point.");
    }
    if (inspection.fingerprint !== pending.fingerprint) {
      return fail(409, "undo_changed", "Files changed since the preview — what undo would do no longer matches what you approved. Nothing was changed. Open Undo again to see a fresh preview.");
    }
    const alreadyMatching = inspection.entries
      .filter((e) => e.preview.status === "matches")
      .map((e) => e.preview.file);
    const missingSnapshots = inspection.entries
      .filter((e) => e.preview.status === "missing-snapshot")
      .map((e) => e.preview.file);
    const report = restoreLatestDetailed(this.cwd);
    if (report.checkpointId !== pending.checkpointId) {
      // Cannot happen after the checks above in one process; say so
      // plainly rather than claim a clean undo.
      return fail(500, "undo_mismatch", "Undo restored a different point than previewed. Check your files, then open Undo again to see what remains.");
    }
    const bits: string[] = [];
    if (report.restored.length) bits.push(`${report.restored.length} file${report.restored.length === 1 ? "" : "s"} put back`);
    if (report.deleted.length) bits.push(`${report.deleted.length} created file${report.deleted.length === 1 ? "" : "s"} removed`);
    if (alreadyMatching.length) bits.push(`${alreadyMatching.length} already matched`);
    if (missingSnapshots.length) bits.push(`${missingSnapshots.length} could not be put back (saved copy missing)`);
    if (report.refused.length) bits.push(`${report.refused.length} not touched (unsafe saved path)`);
    return {
      ok: true,
      value: {
        checkpointId: report.checkpointId,
        restored: report.restored,
        removed: report.deleted,
        alreadyMatching,
        refused: report.refused,
        missingSnapshots,
        plainRestored: report.restored.map((f) => plainUndoFile(f).plainFile),
        plainRemoved: report.deleted.map((f) => plainUndoFile(f).plainFile),
        plainAlreadyMatching: alreadyMatching.map((f) => plainUndoFile(f).plainFile),
        plainMissingSnapshots: missingSnapshots.map((f) => plainUndoFile(f).plainFile),
        plainRefused: report.refused.map((r) => ({ ...plainUndoFile(r.file), plainReason: plainUndoReason(r.reason) })),
        privateFileCount: [...report.restored, ...report.deleted, ...alreadyMatching, ...missingSnapshots, ...report.refused.map((r) => r.file)]
          .filter((f) => plainUndoFile(f).privateFile).length,
        remainingUndoPoints: report.remaining,
        message:
          `Done — ${bits.length ? bits.join(", ") : "nothing needed changing"}. This undo point is used up. ` +
          (report.remaining
            ? `${report.remaining} older undo point${report.remaining === 1 ? "" : "s"} remain${report.remaining === 1 ? "s" : ""}.`
            : "No older undo points remain."),
      },
    };
  }

  /** Invalidate a preview token ("Keep everything"). */
  deny(token: unknown): boolean {
    if (typeof token !== "string" || !token || token.length > 128) return false;
    return this.tokens.delete(token);
  }
}
