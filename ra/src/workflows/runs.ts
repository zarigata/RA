// Workflow run records (P4.9): one JSON file per run under
// ~/.ra/workflows/runs/. Kept dependency-light (fs + types only) so
// the Board can read records without pulling the runner's graph into
// the daemon. The runner writes a checkpoint after every wave, so a
// crashed run still leaves an honest partial record.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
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
export class WorkflowRunsError extends Error {
  constructor(message: string) { super(message); this.name = "WorkflowRunsError"; }
}

/** Run-record directory (RA_WORKFLOWS_RUNS_DIR overrides — tests/demos). */
export function defaultRunsDir(): string {
  return process.env.RA_WORKFLOWS_RUNS_DIR ?? join(homedir(), ".ra", "workflows", "runs");
}

export function saveRunRecord(record: WorkflowRunRecord, runsDir = defaultRunsDir()): string {
  mkdirSync(runsDir, { recursive: true });
  const path = join(runsDir, `${record.id}.json`);
  writeFileSync(path, JSON.stringify(record, null, 2));
  return path;
}

/** All run records, newest first. Corrupt files are skipped, never fatal. */
export function listWorkflowRuns(runsDir = defaultRunsDir()): WorkflowRunRecord[] {
  if (!existsSync(runsDir)) return [];
  const out: WorkflowRunRecord[] = [];
  const scan = readDirNamesBounded(runsDir, WORKFLOW_RUNS_SCAN_MAX);
  if (scan.truncated) throw new WorkflowRunsError(`workflow runs directory has more than ${WORKFLOW_RUNS_SCAN_MAX} entries — too many to list completely; archive old runs or raise the cap deliberately`);
  for (const file of scan.names.filter((f) => f.endsWith(".json")).sort().reverse()) {
    const bounded = readJsonFileBounded(join(runsDir, file), WORKFLOW_RUN_RECORD_MAX_BYTES);
    if (!bounded.ok) continue; /* skip corrupt/oversize record */
    const record = bounded.value as WorkflowRunRecord;
    if (record && typeof record.id === "string" && typeof record.workflow === "string") out.push(record);
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
