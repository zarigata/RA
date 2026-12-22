// meta-watch daily driver (P5.3 remainder, 2026-12-05) — the live
// invocation the fixture-proven seam was waiting for. Reads the
// configured live sources (workflows/meta-watch.sources.json), runs
// the meta-watch workflow once per board with the previous day's
// persisted snapshot as the movement baseline, and saves today's
// fetched snapshot under benchmarks/meta-watch/<board>/<date>.json
// so tomorrow measures against today.
//
// Honesty rules, pinned by ra/tests/meta-watch-daily.test.ts:
// - the snapshot is LIVE (real fetch through the workflow's
//   snapshot-fetch tool worker); scout/draft lanes run recorded
//   (deterministic, zero model spend) — recorded evidence is never
//   re-labelled live, and the snapshot file says which is which;
// - a failed fetch saves NO snapshot and reports the named
//   snapshot-fetch error — a missing day stays missing, never
//   backfilled from a half-fetched page;
// - previous = the latest snapshot dated strictly before today, so
//   a same-day re-run re-measures against the same baseline and
//   overwrites today's snapshot (idempotent daily invocation).

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { readJsonFileBounded } from "../server/bounded-json.ts";
import { readDirNamesBounded } from "../server/bounded-dir.ts";
import { join } from "node:path";
import { resolveInputs, runWorkflow, type WorkflowRunRecord } from "../workflows/index.ts";
import metaWatch from "../../../workflows/meta-watch.ts";

export interface MetaWatchSource {
  /** Snapshot-store key, e.g. "usage". Lowercase slug. */
  board: string;
  /** Human label for reports. */
  name: string;
  /** Ranking page URL (https). */
  url: string;
}

export interface MetaWatchSourcesConfig {
  version: number;
  threshold: number;
  fetchTimeoutMs: number;
  sources: MetaWatchSource[];
}

export interface SnapshotRow {
  model: string;
  rank: number;
  source: string;
}

export interface SavedSnapshot {
  board: string;
  date: string;
  /** The configured source URL the rows were fetched from. */
  url: string;
  /** ISO timestamp of the fetch (or of the seed). */
  fetchedAt: string;
  /** Workflow run id that produced the rows; null for seeded baselines. */
  runId: string | null;
  /** Scout verdict vs the previous snapshot; null when no baseline existed. */
  delta: number | null;
  verdict: "above" | "below" | null;
  /** Provenance note — live fetch vs seeded baseline. */
  note: string;
  rows: SnapshotRow[];
}

export interface BoardResult {
  board: string;
  status: "completed" | "failed";
  rows: number;
  delta: number | null;
  verdict: "above" | "below" | null;
  runId: string;
  snapshotPath: string | null;
  /** Named failure (snapshot-fetch: ...) when status is failed. */
  error: string | null;
  /** The workflow's drafted entry / no-change note (completed runs). */
  result: string | null;
}

export class MetaWatchConfigError extends Error {}

/** Sources-config read cap (W1-m, PROVISIONAL): shipped config is 250 B. */
export const META_WATCH_CONFIG_MAX_BYTES = 1024 * 1024;
/** Snapshot/rows read cap (W1-m, PROVISIONAL): real snapshots are ~3 KiB. */
export const META_WATCH_SNAPSHOT_MAX_BYTES = 8 * 1024 * 1024;
/** Snapshot-dir scan cap (W1-m residual, PROVISIONAL): one file per
 * day per board. A truncated subset could pick the wrong "latest"
 * baseline silently — refuse it by name (no baseline) instead. */
export const META_WATCH_DIR_SCAN_MAX = 4096;

const BOARD_RE = /^[a-z0-9][a-z0-9-]*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function configFail(detail: string): never {
  throw new MetaWatchConfigError(`meta-watch-sources: ${detail}`);
}

/** Load + validate the live-sources config. Errors name file + key + shape. */
export function loadSourcesConfig(path: string): MetaWatchSourcesConfig {
  // Stat-first cap (W1-m): a huge/hostile config was read whole and
  // a fifo blocked the daily run; refuse both by name.
  const bounded = readJsonFileBounded(path, META_WATCH_CONFIG_MAX_BYTES);
  if (!bounded.ok) {
    if (bounded.reason === "missing") configFail(`${path}: file not found — expected the meta-watch live-sources config`);
    if (bounded.reason === "too_large") configFail(`${path}: is ${bounded.size} bytes, over the ${META_WATCH_CONFIG_MAX_BYTES}-byte cap — refusing to read it whole`);
    if (bounded.reason === "unreadable") configFail(`${path}: not a readable regular file — refusing to open it`);
    configFail(`${path}: invalid JSON — expected {version, threshold, fetchTimeoutMs, sources:[{board, name, url}]}`);
  }
  const raw: unknown = bounded.value;
  const cfg = raw as Partial<MetaWatchSourcesConfig>;
  if (typeof cfg !== "object" || cfg === null) configFail(`${path}: expected a JSON object`);
  if (typeof cfg.threshold !== "number" || !(cfg.threshold >= 0)) configFail(`${path}: threshold: expected a non-negative number`);
  if (typeof cfg.fetchTimeoutMs !== "number" || !(cfg.fetchTimeoutMs > 0)) configFail(`${path}: fetchTimeoutMs: expected a positive number`);
  if (!Array.isArray(cfg.sources) || cfg.sources.length === 0) configFail(`${path}: sources: expected a non-empty array of {board, name, url}`);
  const boards = new Set<string>();
  for (const [i, s] of cfg.sources.entries()) {
    const src = s as Partial<MetaWatchSource>;
    if (typeof src.board !== "string" || !BOARD_RE.test(src.board)) configFail(`${path}: sources[${i}].board: expected a lowercase slug (a-z, 0-9, -)`);
    if (boards.has(src.board)) configFail(`${path}: sources[${i}].board: duplicate board '${src.board}' — one source per board`);
    boards.add(src.board);
    if (typeof src.name !== "string" || !src.name) configFail(`${path}: sources[${i}].name: expected a non-empty string`);
    if (typeof src.url !== "string") configFail(`${path}: sources[${i}].url: expected an https URL string`);
    let parsed: URL;
    try {
      parsed = new URL(src.url);
    } catch {
      configFail(`${path}: sources[${i}].url: '${src.url}' is not a valid URL`);
    }
    if (parsed.protocol !== "https:" && parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
      configFail(`${path}: sources[${i}].url: expected https (http only for loopback fixtures), got '${src.url}'`);
    }
  }
  return {
    version: typeof cfg.version === "number" ? cfg.version : 1,
    threshold: cfg.threshold,
    fetchTimeoutMs: cfg.fetchTimeoutMs,
    sources: cfg.sources as MetaWatchSource[],
  };
}

export function snapshotPath(storeDir: string, board: string, date: string): string {
  return join(storeDir, board, `${date}.json`);
}

/** Latest snapshot dated strictly before `date` for the board, or null. */
export function loadPreviousSnapshot(storeDir: string, board: string, date: string): SavedSnapshot | null {
  const dir = join(storeDir, board);
  if (!existsSync(dir)) return null;
  const scan = readDirNamesBounded(dir, META_WATCH_DIR_SCAN_MAX);
  if (scan.truncated) {
    console.warn(`meta-watch: snapshot directory ${dir} has more than ${META_WATCH_DIR_SCAN_MAX} entries — refusing a partial scan for the previous snapshot, measuring with no baseline.`);
    return null;
  }
  const dates = scan.names
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -".json".length))
    .filter((d) => DATE_RE.test(d) && d < date)
    .sort();
  const latest = dates[dates.length - 1];
  if (!latest) return null;
  // Stat-first cap (W1-m): oversize/fifo baseline is named and
  // treated as no baseline (delta stays honestly null), never
  // read whole or blocked on; file left untouched.
  const bounded = readJsonFileBounded(join(dir, `${latest}.json`), META_WATCH_SNAPSHOT_MAX_BYTES);
  if (!bounded.ok) {
    if (bounded.reason === "too_large" || bounded.reason === "unreadable") {
      console.warn(`meta-watch: previous snapshot ${join(dir, `${latest}.json`)} ${bounded.reason === "too_large" ? `is ${bounded.size} bytes, over the ${META_WATCH_SNAPSHOT_MAX_BYTES}-byte cap` : "is not a readable regular file"} — measuring with no baseline, file left untouched.`);
    }
    return null;
  }
  const parsed = bounded.value as SavedSnapshot;
  if (!parsed || !Array.isArray(parsed.rows)) return null;
  return parsed;
}

export function saveSnapshot(storeDir: string, snapshot: SavedSnapshot): string {
  const path = snapshotPath(storeDir, snapshot.board, snapshot.date);
  mkdirSync(join(storeDir, snapshot.board), { recursive: true });
  writeFileSync(path, JSON.stringify(snapshot, null, 2) + "\n");
  return path;
}

/**
 * Fetched rows from a completed run's snapshot file. Step summaries
 * are compressed to ~1200 chars and cannot carry a full ranking
 * (the first live fetch proved it), so the workflow writes rows to
 * the snapshotFile path and the driver reads them back from disk.
 */
export function extractRows(snapshotFilePath: string): SnapshotRow[] {
  // Stat-first cap (W1-m): the workflow-written rows file is
  // fetch-shaped data; oversize/fifo yields no rows, named.
  const bounded = readJsonFileBounded(snapshotFilePath, META_WATCH_SNAPSHOT_MAX_BYTES);
  if (!bounded.ok) {
    if (bounded.reason === "too_large" || bounded.reason === "unreadable") {
      console.warn(`meta-watch: fetched rows file ${snapshotFilePath} ${bounded.reason === "too_large" ? `is ${bounded.size} bytes, over the ${META_WATCH_SNAPSHOT_MAX_BYTES}-byte cap` : "is not a readable regular file"} — treating as no rows.`);
    }
    return [];
  }
  try {
    const rows = bounded.value as unknown;
    if (!Array.isArray(rows)) return [];
    return rows
      .filter((r): r is SnapshotRow => !!r && typeof r === "object" && typeof (r as SnapshotRow).model === "string" && typeof (r as SnapshotRow).rank === "number")
      .map((r) => ({ model: r.model, rank: r.rank, source: typeof r.source === "string" ? r.source : "unknown" }));
  } catch {
    return [];
  }
}

function scoutVerdict(record: WorkflowRunRecord): { delta: number | null; verdict: "above" | "below" | null } {
  const scout = record.steps.find((s) => s.stepId === "scout");
  const m = scout?.summary.match(/delta=(\d+) verdict=(above|below)/);
  if (!m) return { delta: null, verdict: null };
  return { delta: Number(m[1]), verdict: m[2] as "above" | "below" };
}

/** The drafted META_LOG entry / no-change note — record.result is the final gate line, not the draft. */
function draftedResult(record: WorkflowRunRecord): string | null {
  const draft = record.steps.find((s) => s.stepId === "draft-entry" && s.status === "done");
  if (draft) return draft.summary;
  const quiet = record.steps.find((s) => s.stepId === "no-change" && s.status === "done");
  if (quiet) return quiet.summary;
  return record.result ?? null;
}

function fetchError(record: WorkflowRunRecord): string {
  const step = record.steps.find((s) => s.stepId === "fetch-sources");
  const line = step?.summary.split("\n").find((l) => l.includes("snapshot-fetch:"));
  return line?.trim() ?? `workflow ${record.id} ended ${record.status} without a named fetch error`;
}

export interface DailyOptions {
  config: MetaWatchSourcesConfig;
  /** Entry date, YYYY-MM-DD. */
  date: string;
  storeDir: string;
  runsDir: string;
  cwd: string;
}

/** Run every configured board once. Boards are independent: one failure never blocks or backfills another. */
export async function runDailyMetaWatch(opts: DailyOptions): Promise<BoardResult[]> {
  if (!DATE_RE.test(opts.date)) throw new MetaWatchConfigError(`meta-watch: date: expected YYYY-MM-DD, got '${opts.date}'`);
  const results: BoardResult[] = [];
  for (const source of opts.config.sources) {
    const previous = loadPreviousSnapshot(opts.storeDir, source.board, opts.date);
    const snapshotFile = `.ra/meta-watch/${source.board}.json`;
    const inputs = resolveInputs(metaWatch, {
      sources: JSON.stringify([source.url]),
      previous: JSON.stringify(previous?.rows ?? []),
      threshold: String(opts.config.threshold),
      fetchTimeoutMs: String(opts.config.fetchTimeoutMs),
      snapshotFile,
      date: opts.date,
    });
    const record = await runWorkflow(metaWatch, { cwd: opts.cwd, inputs, runsDir: opts.runsDir, mode: "recorded" });
    if (record.status !== "completed") {
      results.push({
        board: source.board,
        status: "failed",
        rows: 0,
        delta: null,
        verdict: null,
        runId: record.id,
        snapshotPath: null,
        error: fetchError(record),
        result: null,
      });
      continue;
    }
    const rows = extractRows(join(opts.cwd, snapshotFile));
    if (rows.length === 0) {
      // A live source that parses to zero rows (page shape changed,
      // summary-channel truncation, empty board) must never save an
      // empty snapshot — tomorrow would measure against nothing and
      // report every model as a dropout. Fail by name instead.
      results.push({
        board: source.board,
        status: "failed",
        rows: 0,
        delta: null,
        verdict: null,
        runId: record.id,
        snapshotPath: null,
        error: `meta-watch: ${source.board} fetched 0 rows from ${source.url} — page shape may have changed; no snapshot saved`,
        result: null,
      });
      continue;
    }
    const { delta, verdict } = scoutVerdict(record);
    const snapshot: SavedSnapshot = {
      board: source.board,
      date: opts.date,
      url: source.url,
      fetchedAt: new Date().toISOString(),
      runId: record.id,
      delta,
      verdict,
      note: previous
        ? `live fetch via meta-watch workflow run ${record.id} (recorded scout/draft lanes); movement vs ${previous.date} snapshot`
        : `live fetch via meta-watch workflow run ${record.id} (recorded scout/draft lanes); no previous snapshot — baseline day, movement unmeasurable`,
      rows,
    };
    const path = saveSnapshot(opts.storeDir, snapshot);
    results.push({
      board: source.board,
      status: "completed",
      rows: rows.length,
      delta,
      verdict,
      runId: record.id,
      snapshotPath: path,
      error: null,
      result: draftedResult(record),
    });
  }
  return results;
}

/* W1-m render bounds (2026-12-22): board/run/snapshot/error echoed
 * whole, rows uncapped, threw on null — 10K-char fields x 10K rows
 * rendered 300,319,999 chars. Identifier 512 / prose 2,048 / rows
 * 100 PROVISIONAL mirror prior W1-m slices; truncation/omission
 * named, normal output byte-identical, already-marked text
 * un-re-truncated, hostile shapes render. */
export const DAILY_RENDER_ID_MAX_CHARS = 512;
export const DAILY_RENDER_PROSE_MAX_CHARS = 2_048;
export const DAILY_RENDER_ROWS_MAX = 100;
const DAILY_RENDER_MARKED_RE = /… \[[^\]]* truncated(?: in render)?: \d+ chars exceeds the \d+-char (?:render )?cap\]$/;
function boundDailyRender(text: unknown, label: string, cap: number): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  if (s.length <= cap || (s.length <= cap + 128 && DAILY_RENDER_MARKED_RE.test(s))) return s;
  return `${s.slice(0, cap)}… [${label} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
const dailyNum = (v: unknown): string =>
  typeof v === "number" && Number.isFinite(v) ? String(v) : boundDailyRender(v, "number", DAILY_RENDER_ID_MAX_CHARS);

/** One report line per board — the daily cron's whole output contract. */
export function formatDailyReport(results: BoardResult[]): string {
  const rows: any[] = Array.isArray(results) ? results : [];
  const id = (t: unknown, l: string) => boundDailyRender(t, l, DAILY_RENDER_ID_MAX_CHARS);
  const lines = rows
    .slice(0, DAILY_RENDER_ROWS_MAX)
    .map((r: any) =>
      r?.status === "completed"
        ? `meta-watch ${id(r.board, "board")}: completed rows=${dailyNum(r.rows)} delta=${r.delta == null ? "?" : dailyNum(r.delta)} verdict=${r.verdict == null ? "?" : id(r.verdict, "verdict")} run=${id(r.runId, "run id")} snapshot=${r.snapshotPath == null ? "null" : id(r.snapshotPath, "snapshot path")}`
        : `meta-watch ${id(r?.board, "board")}: FAILED run=${id(r?.runId, "run id")} error=${r?.error == null ? "null" : boundDailyRender(r.error, "error", DAILY_RENDER_PROSE_MAX_CHARS)}`,
    );
  if (rows.length > DAILY_RENDER_ROWS_MAX) {
    lines.push(`meta-watch: ${rows.length - DAILY_RENDER_ROWS_MAX} more board result(s) omitted in render (${DAILY_RENDER_ROWS_MAX}-row cap)`);
  }
  return lines.join("\n");
}
