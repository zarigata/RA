// Workflow run records (P4.9): one JSON file per run under
// ~/.ra/workflows/runs/. Kept dependency-light (fs + types only) so
// the Board can read records without pulling the runner's graph into
// the daemon. The runner writes a checkpoint after every wave, so a
// crashed run still leaves an honest partial record.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { WorkflowRunRecord } from "./types.ts";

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
  for (const file of readdirSync(runsDir).filter((f) => f.endsWith(".json")).sort().reverse()) {
    try {
      const record = JSON.parse(readFileSync(join(runsDir, file), "utf-8")) as WorkflowRunRecord;
      if (record && typeof record.id === "string" && typeof record.workflow === "string") out.push(record);
    } catch {
      /* skip corrupt record */
    }
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
