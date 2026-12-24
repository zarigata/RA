// Workflow run records (P4.9): one JSON file per run under
// ~/.ra/workflows/runs/. Kept dependency-light (fs + types only) so
// the Board can read records without pulling the runner's graph into
// the daemon. The runner writes a checkpoint after every wave, so a
// crashed run still leaves an honest partial record.

import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { readDirNamesBounded } from "../server/bounded-dir.ts";
import { readJsonFileBounded } from "../server/bounded-json.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import type { WorkflowRunRecord } from "./types.ts";

/** PROVISIONAL cap for one workflow run record (W1-m residual). */
export const WORKFLOW_RUN_RECORD_MAX_BYTES = 8 * 1024 * 1024;
/** W1-m residual PROVISIONAL: streaming scan cap for the runs dir
 *  (real 16); past it listing refuses by name — a partial run list
 *  must never present as the whole history. */
export const WORKFLOW_RUNS_SCAN_MAX = 4096;
/** W1-m PROVISIONAL: id/workflow identity cap (runner ids are
 *  `wf-<base36>-<slug>`, workflow names slug-validated); a record
 *  past it is junk and skipped like a corrupt file, never leaked
 *  whole into Board/CLI surfaces. */
export const WORKFLOW_RUN_IDENTITY_MAX = 512;
/** W1-m PROVISIONAL: startedAt cap (runner writes 24-char ISO). */
export const WORKFLOW_RUN_STARTED_AT_MAX = 64;
export class WorkflowRunsError extends Error {
  constructor(message: string) { super(message); this.name = "WorkflowRunsError"; }
}

/** Run-record directory (RA_WORKFLOWS_RUNS_DIR overrides — tests/demos). */
export function defaultRunsDir(): string {
  const override = process.env.RA_WORKFLOWS_RUNS_DIR;
  return override ? override : join(homedir(), ".ra", "workflows", "runs");
}

/** W1-m: a record id becomes a filename — it must be one safe path
 *  segment. Normal runner ids (`wf-<base36>-<slug>`) always pass;
 *  separators / dot-segments / NUL / over-cap ids are refused by
 *  name (the id itself is never echoed). */
function isSafeRunId(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && id.length <= WORKFLOW_RUN_IDENTITY_MAX
    && id !== "." && id !== ".." && !/[/\\\0]/.test(id);
}

/** W1-m residual PROVISIONAL: node budget for the pre-stringify cycle
 *  walk (a record at the 8 MiB cap cannot hold more real structure). */
export const WORKFLOW_RUN_CYCLE_WALK_MAX = 1_000_000;

/** True when `root` contains a reference cycle. Iterative ancestor-set
 *  walk: shared (non-cyclic) references are legal JSON and pass.
 *  Needed because Bun 1.4.4 JSON.stringify on a root-self-referential
 *  object takes 1.6-7.8 s before throwing (measured 2026-12-24; node
 *  0 ms, nested cycle 2.6 ms) — relying on the throw hangs every
 *  cyclic save. Past the node budget it reports a cycle: refuse by
 *  name rather than stringify unbounded structure. Hostile getters
 *  throw to the caller, which names the refusal. */
function hasCycle(root: object): boolean {
  const ancestors = new Set<object>();
  const stack: Array<{ v: unknown; exit: boolean }> = [{ v: root, exit: false }];
  let nodes = 0;
  while (stack.length > 0) {
    const { v, exit } = stack.pop()!;
    if (exit) { ancestors.delete(v as object); continue; }
    if (!v || typeof v !== "object") continue;
    if (ancestors.has(v)) return true;
    if (++nodes > WORKFLOW_RUN_CYCLE_WALK_MAX) return true;
    ancestors.add(v);
    stack.push({ v, exit: true });
    for (const child of Object.values(v)) stack.push({ v: child, exit: false });
  }
  return false;
}

export function saveRunRecord(record: WorkflowRunRecord, runsDir = defaultRunsDir()): string {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new WorkflowRunsError("workflow run record must be an object — refusing to save");
  }
  if (!isSafeRunId(record.id)) {
    throw new WorkflowRunsError("workflow run record id is missing or unsafe as a filename — refusing to save");
  }
  if (typeof runsDir !== "string" || runsDir.length === 0) {
    throw new WorkflowRunsError("workflow runs directory is missing — refusing to save");
  }
  let body: string;
  try {
    if (hasCycle(record)) throw new TypeError("cyclic record");
    body = JSON.stringify(record, null, 2);
  } catch {
    throw new WorkflowRunsError("workflow run record is not JSON-serialisable — refusing to save");
  }
  if (body.length > WORKFLOW_RUN_RECORD_MAX_BYTES || Buffer.byteLength(body, "utf8") > WORKFLOW_RUN_RECORD_MAX_BYTES) {
    throw new WorkflowRunsError(`workflow run record exceeds ${WORKFLOW_RUN_RECORD_MAX_BYTES} bytes — refusing to save a record listing would skip`);
  }
  mkdirSync(runsDir, { recursive: true });
  const path = join(runsDir, `${record.id}.json`);
  writeFileSync(path, body);
  return path;
}

/** W1-m: startedAt sort key. Only a bounded ISO-date string that
 *  actually parses keeps its place in newest-first order; junk
 *  (missing/null/number/object/over-cap/unparseable) normalises to
 *  "" — the record still lists, sorted oldest, and no consumer
 *  downstream ever sees a non-string timestamp. */
function saneStartedAt(value: unknown): string {
  if (typeof value !== "string" || value.length > WORKFLOW_RUN_STARTED_AT_MAX) return "";
  if (!/^\d{4}-\d{2}-\d{2}/.test(value) || !Number.isFinite(Date.parse(value))) return "";
  return value;
}

/** All run records, newest first. Corrupt files are skipped, never fatal. */
export function listWorkflowRuns(runsDir = defaultRunsDir()): WorkflowRunRecord[] {
  if (typeof runsDir !== "string" || runsDir.length === 0 || !existsSync(runsDir)) return [];
  try {
    if (!statSync(runsDir).isDirectory()) return [];
  } catch {
    return [];
  }
  const out: WorkflowRunRecord[] = [];
  const scan = readDirNamesBounded(runsDir, WORKFLOW_RUNS_SCAN_MAX);
  if (scan.truncated) throw new WorkflowRunsError(`workflow runs directory has more than ${WORKFLOW_RUNS_SCAN_MAX} entries — too many to list completely; archive old runs or raise the cap deliberately`);
  for (const file of scan.names.filter((f) => f.endsWith(".json")).sort().reverse()) {
    const bounded = readJsonFileBounded(join(runsDir, file), WORKFLOW_RUN_RECORD_MAX_BYTES);
    if (!bounded.ok) continue; /* skip corrupt/oversize record */
    const record = bounded.value as WorkflowRunRecord;
    if (!record || typeof record !== "object" || Array.isArray(record)) continue;
    if (!isSafeRunId(record.id)) continue;
    if (typeof record.workflow !== "string" || record.workflow.length > WORKFLOW_RUN_IDENTITY_MAX) continue;
    record.startedAt = saneStartedAt(record.startedAt);
    out.push(record);
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
