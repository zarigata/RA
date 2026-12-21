// routing-journal.ts — "why this model", always answerable (P7 M1).
//
// Every routing decision emits a journal record: the inputs (complexity
// signals, context size, failure history, budget state, mode/privacy),
// the candidates considered with scores and rejection reasons, the chosen
// level+model, and the reason. Records persist append-only to
// ~/.ra/routing-journal.jsonl and are embedded in run records (agent
// TaskResult.routing, Legion task results) so a run explains itself
// without the journal file. L0 Scarab executions and L1 duty records
// (classify / compress / error-classify) ride the same journal with
// token-free / duty markers — the seam M3 escalation records extend.

import { BRAND } from "./brand.ts";
import { appendFileSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { readTextFileTail } from "./server/bounded-json.ts";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Level } from "./intelligence-config.ts";

export interface JournalCandidate {
  model: string;
  level: Level;
  /** Evidence score (higher = stronger); null = unmeasured. */
  score: number | null;
  /** Why this candidate was not chosen (absent for the chosen one). */
  rejected?: string;
}

export interface RoutingInputs {
  complexity: number;
  complexitySignals: Record<string, string | number | boolean>;
  contextTokens?: number;
  failureHistory: number;
  mode: string;
  budgetState?: string;
  privacy?: string;
}

export interface RoutingJournalRecord {
  id: string;
  at: string;
  kind:
    | "route"
    | "scarab"
    | "duty"
    | "provider-failure"
    // M3: escalation lifecycle (trigger → mentor → outcome).
    | "escalation"
    | "escalation-denied"
    | "escalation-outcome"
    | "completion-rejected"
    // M4: experience retrieval (Board seam for M5).
    | "memory-hit"
    // M5: quality-tribunal verdicts + test-weakening waivers (§9).
    | "tribunal"
    | "tribunal-waiver";
  taskSummary: string;
  level: Level;
  model: string | null;
  /** L1 duty name (classify/compress/error-classify) for kind=duty. */
  duty?: string;
  /** L0: deterministic tools used; token-free evidence. */
  tools?: string[];
  tokenFree?: boolean;
  inputs?: RoutingInputs;
  candidates?: JournalCandidate[];
  chosen?: string;
  reason: string;
  /** Provider-failure records: typed error kind + approved alternative. */
  errorKind?: string;
  alternative?: string;
  outcome?: string;
  /** M3 escalation records: why / prev / selected / evidence / cost / guidance / resolved. */
  escalation?: {
    trigger: string;
    previousModel: string;
    previousLevel: Level;
    selectedModel?: string;
    selectedLevel?: Level;
    fingerprintHash?: string;
    fingerprintClass?: string;
    fingerprintCount?: number;
    estimatedCostUsd?: number;
    actualCostUsd?: number;
    guidanceSummary?: string;
    resolved?: boolean;
    /** Links an outcome record to its escalation record. */
    escalationId?: string;
    deniedBy?: string;
  };
  /** M4 memory-hit records: retrieved experience + applied strategy. */
  memory?: {
    experienceId: string;
    score: number;
    fingerprintHash?: string;
    strategySummary?: string;
    applied: boolean;
  };
  /** M5 tribunal records: per-role verdicts + evidence (§9). */
  tribunal?: {
    verdict: "pass" | "fail";
    builderModel: string;
    roles: Array<{ role: string; status: string; findings: string[] }>;
    testWeakeningWaived?: boolean;
    modelReview?: string;
  };
}

export function routingJournalPath(): string {
  return join(homedir(), ".ra", "routing-journal.jsonl");
}

let seq = 0;

export function newJournalId(now = Date.now()): string {
  seq += 1;
  return `rj-${now.toString(36)}-${seq.toString(36)}`;
}

const JOURNAL_KINDS = new Set([
  "route", "scarab", "duty", "provider-failure", "escalation", "escalation-denied",
  "escalation-outcome", "completion-rejected", "memory-hit", "tribunal", "tribunal-waiver",
]);
const JOURNAL_LEVELS = new Set(["scarab", "anubis", "horus", "thoth", "ra"]);

/** Minimal shape a journal record needs to render/filter safely (W2). */
export function isJournalRecordShape(v: unknown): v is RoutingJournalRecord {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.id === "string" &&
    typeof r.at === "string" &&
    typeof r.kind === "string" && JOURNAL_KINDS.has(r.kind) &&
    typeof r.taskSummary === "string" &&
    typeof r.level === "string" && JOURNAL_LEVELS.has(r.level) &&
    (r.model === null || typeof r.model === "string") &&
    typeof r.reason === "string"
  );
}

/** W2 bounds: the journal is append-only evidence; reads take the
 * tail and appends trim past a ceiling so a years-long journal
 * cannot make every `ra journal` read (or Board render) unbounded. */
export const JOURNAL_READ_TAIL_BYTES = 4 * 1024 * 1024;
export const JOURNAL_TRIM_BYTES = 8 * 1024 * 1024;

/** Read at most the last `maxBytes` of a file, dropping a partial
 * first line. Shared fd-bounded tail (W1-m): the old stat-then-whole
 * branch blocked on a fifo journal and loaded a lying-size file. */
function readTailText(path: string, maxBytes: number): string {
  const read = readTextFileTail(path, maxBytes);
  if (!read.ok) throw new Error(`routing journal ${read.reason}: ${path}`);
  return read.text;
}

/** P9 performance (2026-12-14): parsed-record cache for read().
 * The Board rebuilds intelligence state on every SSE state event
 * and every 5 s telemetry tick; re-parsing the 4 MB journal tail
 * (~25 ms measured, 2,383 records) each time was the single
 * largest slice. Exact invalidation, mirroring the session-summary
 * cache: every read stats the file, so an external append/rewrite
 * (mtime or size change) is seen on the next read; same-process
 * append() invalidates explicitly, covering a rewrite that
 * preserves both. Returned records are deep-frozen, so caller
 * mutation can never poison the cache. Bounded by path count —
 * tests point journals at many temp files. */
export const JOURNAL_READ_CACHE_MAX = 8;

interface JournalReadCacheEntry {
  mtimeMs: number;
  size: number;
  records: RoutingJournalRecord[];
}

const journalReadCache = new Map<string, JournalReadCacheEntry>();

/** Test/ops visibility: how many journal paths the read cache holds. */
export function routingJournalCacheSize(): number {
  return journalReadCache.size;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export class RoutingJournal {
  private appendWarned = false;

  constructor(private readonly path: string = routingJournalPath()) {}

  append(record: RoutingJournalRecord): RoutingJournalRecord {
    journalReadCache.delete(this.path);
    // Best-effort (W2): the journal is evidence, not the run — a
    // read-only ~/.ra must not kill a task. Warn once by name.
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      appendFileSync(this.path, `${JSON.stringify(record)}\n`, "utf-8");
      this.trimIfOversized();
    } catch (e) {
      if (!this.appendWarned) {
        this.appendWarned = true;
        console.warn(`${BRAND.proseName} routing journal: cannot write ${this.path} (${e instanceof Error ? e.message : String(e)}) — decisions continue unjournalled; fix permissions to restore evidence.`);
      }
    }
    return record;
  }

  /** Past the ceiling, rewrite keeping the newest tail of complete lines (atomic). */
  private trimIfOversized(): void {
    if (statSync(this.path).size <= JOURNAL_TRIM_BYTES) return;
    const tail = readTailText(this.path, JOURNAL_READ_TAIL_BYTES);
    const tmp = `${this.path}.trim-${process.pid}.tmp`;
    writeFileSync(tmp, tail.endsWith("\n") ? tail : `${tail}\n`, "utf-8");
    renameSync(tmp, this.path);
  }

  /** Read records (newest last), optionally filtered. Corrupt lines
   * are skipped, never fatal. Records are deep-frozen (shared with
   * the read cache — treat as read-only evidence). */
  read(filter: { kind?: RoutingJournalRecord["kind"]; model?: string; limit?: number } = {}): RoutingJournalRecord[] {
    const all = this.readAll();
    const out = all.filter(
      (rec) =>
        (!filter.kind || rec.kind === filter.kind) &&
        (!filter.model || rec.model === filter.model || rec.chosen === filter.model),
    );
    // limit 0 (or negative) means no records — slice(-0) would lie.
    return filter.limit != null ? (filter.limit > 0 ? out.slice(-filter.limit) : []) : out;
  }

  private readAll(): RoutingJournalRecord[] {
    let st: { mtimeMs: number; size: number };
    try {
      st = statSync(this.path);
    } catch {
      journalReadCache.delete(this.path);
      return [];
    }
    const hit = journalReadCache.get(this.path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.records;
    let text: string;
    try {
      text = readTailText(this.path, JOURNAL_READ_TAIL_BYTES);
    } catch (e) {
      journalReadCache.delete(this.path);
      console.warn(`${BRAND.proseName} routing journal: cannot read ${this.path} (${e instanceof Error ? e.message : String(e)}) — treating the journal as empty.`);
      return [];
    }
    const records: RoutingJournalRecord[] = [];
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const rec: unknown = JSON.parse(line);
        if (isJournalRecordShape(rec)) records.push(deepFreeze(rec));
      } catch {
        continue;
      }
    }
    // Cache only if the file held still while we read it; a mid-read
    // change means the stat no longer describes these bytes.
    try {
      const after = statSync(this.path);
      if (after.mtimeMs === st.mtimeMs && after.size === st.size) {
        journalReadCache.delete(this.path);
        journalReadCache.set(this.path, { mtimeMs: st.mtimeMs, size: st.size, records });
        while (journalReadCache.size > JOURNAL_READ_CACHE_MAX) {
          const oldest = journalReadCache.keys().next().value as string;
          journalReadCache.delete(oldest);
        }
      } else {
        journalReadCache.delete(this.path);
      }
    } catch {
      journalReadCache.delete(this.path);
    }
    return records;
  }
}

let shared: RoutingJournal | null = null;

export function sharedRoutingJournal(): RoutingJournal {
  if (!shared) shared = new RoutingJournal();
  return shared;
}

/** Test hygiene: point the shared journal at a temp file (or reset). */
export function setSharedRoutingJournal(journal: RoutingJournal | null): void {
  shared = journal;
}

export const JOURNAL_RENDER_ITEM_MAX_CHARS = 2_048;
export const JOURNAL_RENDER_FINDINGS_MAX = 40;
export const JOURNAL_RENDER_ROLES_MAX = 16;

/** One-line human rendering of a record (CLI + run summaries). */
export function formatJournalRecord(rec: RoutingJournalRecord): string {
  const head = `[${rec.at}] ${rec.kind} L${{ scarab: 0, anubis: 1, horus: 2, thoth: 3, ra: 4 }[rec.level]} ${rec.level}${rec.model ? ` ${rec.model}` : ""}${rec.tokenFree ? " (token-free)" : ""}`;
  const lines = [head, `  task: ${rec.taskSummary}`, `  why: ${rec.reason}`];
  // Numeric/array guards (W2): records are shape-checked on read,
  // but nested optionals can still drift — render, never throw.
  const fmtNum = (v: unknown, digits: number): string =>
    typeof v === "number" && Number.isFinite(v) ? v.toFixed(digits) : "unmeasured";
  if (Array.isArray(rec.candidates)) {
    for (const c of rec.candidates) {
      if (!c || typeof c.model !== "string") continue;
      lines.push(`  - ${c.model} [${c.level}] score=${fmtNum(c.score, 3)}${c.rejected ? ` rejected: ${c.rejected}` : " ← chosen"}`);
    }
  }
  if (rec.errorKind) lines.push(`  error: ${rec.errorKind}${rec.alternative ? ` → alternative ${rec.alternative}` : ""}`);
  if (rec.escalation && typeof rec.escalation === "object") {
    const e = rec.escalation;
    lines.push(`  escalation: ${e.trigger} ${e.previousModel} [${e.previousLevel}]${e.selectedModel ? ` → ${e.selectedModel} [${e.selectedLevel}]` : ""}${e.fingerprintHash ? ` fp=${e.fingerprintHash}×${e.fingerprintCount ?? 1}` : ""}${typeof e.estimatedCostUsd === "number" ? ` est=$${fmtNum(e.estimatedCostUsd, 4)}` : ""}${typeof e.actualCostUsd === "number" ? ` actual=$${fmtNum(e.actualCostUsd, 4)}` : ""}${e.resolved != null ? ` resolved=${e.resolved}` : ""}${e.deniedBy ? ` denied: ${e.deniedBy}` : ""}`);
    if (e.guidanceSummary) lines.push(`  guidance: ${e.guidanceSummary}`);
  }
  if (rec.memory && typeof rec.memory === "object") {
    lines.push(`  memory: experience ${rec.memory.experienceId} score=${fmtNum(rec.memory.score, 2)} applied=${rec.memory.applied}${rec.memory.strategySummary ? ` — ${rec.memory.strategySummary}` : ""}`);
  }
  if (rec.tribunal && typeof rec.tribunal === "object") {
    const t = rec.tribunal;
    lines.push(`  tribunal: ${String(t.verdict ?? "?").toUpperCase()} (builder ${t.builderModel}${t.modelReview ? ` · model review ${t.modelReview}` : ""}${t.testWeakeningWaived ? " · test-weakening WAIVED by config" : ""})`);
    // Render bounds (W1-m, PROVISIONAL): legacy/hostile records can
    // carry unbounded roles/findings (retention is capped at write
    // since 2026-12-21, older lines are not); truncation/omission
    // named, normal records byte-identical. Findings cap 40 keeps
    // the retention omission marker (33rd entry) visible.
    const roles = (Array.isArray(t.roles) ? t.roles : []).filter((r) => r && typeof r.role === "string");
    for (const r of roles.slice(0, JOURNAL_RENDER_ROLES_MAX)) {
      const all = Array.isArray(r.findings) ? r.findings.filter((f) => typeof f === "string") : [];
      const shown = all.slice(0, JOURNAL_RENDER_FINDINGS_MAX).map((f) =>
        f.length <= JOURNAL_RENDER_ITEM_MAX_CHARS
          ? f
          : `${f.slice(0, JOURNAL_RENDER_ITEM_MAX_CHARS)}… [finding truncated in journal render: ${f.length} chars exceeds the ${JOURNAL_RENDER_ITEM_MAX_CHARS}-char cap]`,
      );
      if (all.length > JOURNAL_RENDER_FINDINGS_MAX) {
        shown.push(`[journal render: ${all.length - JOURNAL_RENDER_FINDINGS_MAX} more finding(s) omitted]`);
      }
      lines.push(`    ${r.role}: ${r.status}${shown.length ? ` — ${shown.join("; ")}` : ""}`);
    }
    if (roles.length > JOURNAL_RENDER_ROLES_MAX) {
      lines.push(`    [journal render: ${roles.length - JOURNAL_RENDER_ROLES_MAX} more role(s) omitted]`);
    }
  }
  return lines.join("\n");
}
