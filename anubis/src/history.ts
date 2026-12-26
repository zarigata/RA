// src/history.ts — append-only full-dev history (last N runs)
import { appendFileSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { readTextFileTail } from "../../ra/src/server/bounded-json.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import type { LastRun } from "./last-run.ts";
import { boundLastRunWrite, capLastRunField, capLastRunList, coreArr, coreLen, formatLaneLine, formatPreferLine, isLastRunShape, normalizeLastRun, snapshotLastRun } from "./last-run.ts";
import { BRAND } from "../../ra/src/brand.ts";

const MAX = 20;

/** W1-m residual (2026-12-21, PROVISIONAL): history.jsonl was read
 *  whole unbounded on every load/append-trim — only the newest MAX
 *  records are ever kept, so read a bounded tail (partial first line
 *  dropped by the helper); a fifo no longer blocks. */
export const HISTORY_TAIL_MAX_BYTES = 4 * 1024 * 1024;

export function historyPath(): string {
  return join(homedir(), ".ra", "history.jsonl");
}

/** Per-record write cap (PROVISIONAL): MAX(20) records x 192 KiB
 *  stays under the 4 MiB tail read; normal records byte-identical. */
export const HISTORY_WRITE_MAX_BYTES = 192 * 1024;

export function appendHistory(run: LastRun): void {
  const bound = boundLastRunWrite(run, HISTORY_WRITE_MAX_BYTES);
  if (!bound) return; // junk appends must not pollute the store
  try {
    mkdirSync(join(homedir(), ".ra"), { recursive: true });
    appendFileSync(historyPath(), bound.json + "\n", "utf-8");
    // Trim to last MAX lines (ponytail: rewrite whole file).
    // Append-store residual (2026-12-26, PROVISIONAL): the count
    // trigger alone never fired on a store bloated with invalid or
    // oversize lines (valid records stay <= MAX while the file
    // grows forever past the reader's tail cap, proven live at
    // 6.4 MB). A size trigger past the tail cap rewrites to the
    // reader-visible last MAX — records beyond the tail were
    // already invisible to loadHistory, so nothing readable is
    // lost. Under-cap appends stay byte-identical (MAX records x
    // the per-record write cap fits under the tail cap).
    const lines = loadHistoryRaw();
    let overSize = false;
    try { overSize = statSync(historyPath()).size > HISTORY_TAIL_MAX_BYTES; } catch { /* size unknown: count trigger only */ }
    if (lines.length > MAX || overSize) {
      const p = historyPath();
      const tmp = `${p}.tmp.${process.pid}`;
      try {
        writeFileSync(tmp, lines.slice(-MAX).map((l) => boundLastRunWrite(l, HISTORY_WRITE_MAX_BYTES)?.json ?? "").filter(Boolean).join("\n") + "\n", "utf-8");
        renameSync(tmp, p);
      } catch (e) { try { unlinkSync(tmp); } catch { /* best effort */ } throw e; }
    }
  } catch { /* best-effort: persistence must not crash a finished run */ }
}

function loadHistoryRaw(): LastRun[] {
  const tail = readTextFileTail(historyPath(), HISTORY_TAIL_MAX_BYTES);
  if (!tail.ok) return [];
  return tail.text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        const parsed: unknown = JSON.parse(line);
        // Shape-valid records only (W2): a parseable-but-wrong line
        // must not crash formatHistory's joins/slices/Date calls.
        return isLastRunShape(parsed) ? normalizeLastRun(parsed) : null;
      } catch {
        return null;
      }
    })
    .filter((x): x is LastRun => !!x);
}

export function loadHistory(limit = 10): LastRun[] {
  const n = typeof limit === "number" && Number.isFinite(limit)
    ? Math.min(1000, Math.max(0, Math.floor(limit))) : 10;
  return n === 0 ? [] : loadHistoryRaw().slice(-n).reverse();
}

/** History render bounds (W1-m residual, 2026-12-22; PROVISIONAL):
 *  rows/files/hosts/intent/stages echoed whole, runs uncapped.
 *  100 runs max, per-run lists 25 items x 256 chars, truncation/
 *  omission named; normal (<=20 stored) output byte-identical. */
export const HISTORY_RENDER_RUNS_MAX = 100;

export function formatHistory(runs: LastRun[]): string {
  const total = coreLen(runs);
  const list = coreArr(runs, HISTORY_RENDER_RUNS_MAX)
    .map((r) => snapshotLastRun(r))
    .filter((r): r is LastRun => !!r);
  if (list.length === 0) return `No ${BRAND.proseName} full-dev history yet.`;
  const latest = list[0]!;
  const head = [
    Array.isArray(latest.timings) && latest.timings.length ? formatLaneLine(latest) : null,
    formatPreferLine(latest),
  ].filter(Boolean);
  const body = list
    .slice(0, HISTORY_RENDER_RUNS_MAX)
    .map((r, i) => {
      const d = typeof r.at === "number" && Number.isFinite(r.at) ? new Date(r.at) : null;
      const when = d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 19) : "unknown";
      const fileNames = (Array.isArray(r.filesWritten) ? r.filesWritten : []).map((f) =>
        typeof f === "string" ? f.split("/").pop() ?? "" : "",
      );
      const files = capLastRunList(fileNames, ",", 25, 256) || "none";
      const ms = typeof r.ms === "number" && Number.isFinite(r.ms) ? ` ${(r.ms / 1000).toFixed(1)}s` : "";
      const hosts = Array.isArray(r.hosts) && r.hosts.length ? ` [${capLastRunList(r.hosts, ",", 25, 256)}]` : "";
      const intent = r.intent ? ` {${capLastRunField(r.intent, 256)}}` : "";
      const small = (Array.isArray(r.timings) ? r.timings : []).find(
        (t) => t && typeof t === "object" && (t.host === "251" || t.host === "local"),
      );
      const lane = small ? ` ${capLastRunField(small.stage, 256)}@${capLastRunField(small.host, 256)}` : "";
      const task = typeof r.task === "string" ? r.task : "";
      const taskShown = task.length <= 60 ? task : `${task.slice(0, 60)}… [task truncated in last-run render: ${task.length} chars total]`;
      return `${i + 1}. ${when}${ms}${hosts}${intent}${lane} ${capLastRunList(r.stages, "→", 25, 256)} → ${files}\n   ${taskShown}`;
    })
    .join("\n");
  const omitted = total > HISTORY_RENDER_RUNS_MAX
    ? `\n… [+${total - HISTORY_RENDER_RUNS_MAX} more runs omitted in history render]`
    : "";
  return [...head, body + omitted].join("\n");
}
