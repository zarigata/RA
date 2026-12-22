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
    // Chokepoint bound (W1-m): constructors cap some fields, but
    // append() is the retention seam — any caller (hostile/legacy/
    // future) must not retain an unbounded line past the trim/read
    // ceilings. Normal records pass through byte-identical.
    record = boundJournalRecordForAppend(record);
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

/** Retention bounds (W1-m, PROVISIONAL): the candidate pool is
 * caller/config-sized, so an unbounded pool writes a journal line
 * past the 8 MiB trim / 4 MiB read-tail ceilings and the evidence
 * is cut mid-record on read. Chosen retained first, then pool
 * order; omission named by a marker candidate; normal pools
 * byte-identical. Caps mirror tribunal journal retention. */
export const JOURNAL_CANDIDATES_MAX = 64;
export const JOURNAL_CANDIDATE_ITEM_MAX_CHARS = 512;

const RETENTION_TRUNCATED_RE = /… \[[^\]]* truncated in journal retention: \d+ chars exceeds the \d+-char cap\]$/;

function boundRetentionField(text: string, label: string, cap = JOURNAL_CANDIDATE_ITEM_MAX_CHARS): string {
  if (text.length <= cap) return text;
  // Already bounded at a construction site (cap + named suffix):
  // re-truncating would eat the naming — keep byte-identical.
  if (text.length <= cap + 256 && RETENTION_TRUNCATED_RE.test(text)) return text;
  return `${text.slice(0, cap)}… [${label} truncated in journal retention: ${text.length} chars exceeds the ${cap}-char cap]`;
}

/** Append-chokepoint caps (W1-m, PROVISIONAL): prose mirrors the
 * 2116Z render cap, identifiers the candidate retention cap;
 * reason gets headroom for the tribunal-waiver detail list
 * (32 x 512 joined at construction). */
export const JOURNAL_APPEND_PROSE_MAX_CHARS = 2_048;
export const JOURNAL_APPEND_REASON_MAX_CHARS = 32_768;
export const JOURNAL_APPEND_TOOLS_MAX = 64;
export const JOURNAL_APPEND_SIGNALS_MAX = 64;

function boundAppendString(v: unknown, label: string, cap: number): string {
  const text = typeof v === "string" ? v : String(v);
  return boundRetentionField(text, label, cap);
}

/** Unknown/extra fields (future or hostile): deep-bound generic
 * JSON so retention stays finite without dropping evidence. */
function boundAppendUnknown(v: unknown, label: string, depth = 0, seen = new WeakSet<object>()): unknown {
  if (typeof v === "string") return boundRetentionField(v, label, JOURNAL_APPEND_PROSE_MAX_CHARS);
  if (v === null || typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v !== "object") return boundRetentionField(String(v), label, JOURNAL_APPEND_PROSE_MAX_CHARS);
  if (seen.has(v)) return `[journal retention: circular ${label} omitted]`;
  if (depth >= 4) return `[journal retention: ${label} nested past 4 levels omitted]`;
  seen.add(v);
  if (Array.isArray(v)) {
    const kept = v.slice(0, JOURNAL_APPEND_TOOLS_MAX).map((x) => boundAppendUnknown(x, label, depth + 1, seen));
    if (v.length > JOURNAL_APPEND_TOOLS_MAX) kept.push(`[journal retention: ${v.length - JOURNAL_APPEND_TOOLS_MAX} more ${label} item(s) omitted]`);
    return kept;
  }
  const entries = Object.entries(v as Record<string, unknown>);
  const out: Record<string, unknown> = {};
  for (const [k, val] of entries.slice(0, JOURNAL_APPEND_SIGNALS_MAX)) {
    out[boundRetentionField(k, `${label} key`)] = boundAppendUnknown(val, label, depth + 1, seen);
  }
  if (entries.length > JOURNAL_APPEND_SIGNALS_MAX) {
    out["[journal retention]"] = `${entries.length - JOURNAL_APPEND_SIGNALS_MAX} more ${label} field(s) omitted`;
  }
  return out;
}

function boundAppendExtras(obj: Record<string, unknown>, known: Set<string>, label: string): void {
  for (const k of Object.keys(obj)) {
    if (!known.has(k)) obj[k] = boundAppendUnknown(obj[k], `${label} ${k}`);
  }
}

/** Bound a record at the append() chokepoint. Shallow-copies in
 * input key order and overwrites known fields in place, so a
 * normal record serializes byte-identical; truncation/omission
 * named; chosen candidate retained first. */
export function boundJournalRecordForAppend(record: RoutingJournalRecord): RoutingJournalRecord {
  const r = { ...record } as unknown as Record<string, unknown>;
  const id = (v: unknown, label: string) => boundAppendString(v, label, JOURNAL_CANDIDATE_ITEM_MAX_CHARS);
  const prose = (v: unknown, label: string) => boundAppendString(v, label, JOURNAL_APPEND_PROSE_MAX_CHARS);
  r.id = id(r.id, "journal id");
  r.at = id(r.at, "timestamp");
  r.kind = id(r.kind, "journal kind");
  r.taskSummary = prose(r.taskSummary, "task summary");
  r.level = id(r.level, "level");
  if (r.model != null) r.model = id(r.model, "model");
  if (r.duty != null) r.duty = id(r.duty, "duty");
  if (Array.isArray(r.tools)) {
    const toolsMarked = r.tools.length === JOURNAL_APPEND_TOOLS_MAX + 1 && typeof r.tools[JOURNAL_APPEND_TOOLS_MAX] === "string" && (r.tools[JOURNAL_APPEND_TOOLS_MAX] as string).startsWith("[journal retention:");
    const tools = r.tools.slice(0, JOURNAL_APPEND_TOOLS_MAX).map((t) => id(t, "tool"));
    if (toolsMarked) tools.push(r.tools[JOURNAL_APPEND_TOOLS_MAX] as string);
    else if (r.tools.length > JOURNAL_APPEND_TOOLS_MAX) tools.push(`[journal retention: ${r.tools.length - JOURNAL_APPEND_TOOLS_MAX} more tool(s) omitted]`);
    r.tools = tools;
  } else if (r.tools != null) r.tools = [id(r.tools, "tool")];
  if (r.inputs && typeof r.inputs === "object" && !Array.isArray(r.inputs)) {
    const inp = { ...(r.inputs as Record<string, unknown>) };
    if (inp.complexitySignals && typeof inp.complexitySignals === "object" && !Array.isArray(inp.complexitySignals)) {
      const entries = Object.entries(inp.complexitySignals as Record<string, unknown>);
      const signals: Record<string, unknown> = {};
      const signalsMarked = entries.length === JOURNAL_APPEND_SIGNALS_MAX + 1 && entries[JOURNAL_APPEND_SIGNALS_MAX]![0] === "[journal retention]";
      for (const [k, v] of entries.slice(0, signalsMarked ? JOURNAL_APPEND_SIGNALS_MAX + 1 : JOURNAL_APPEND_SIGNALS_MAX)) {
        signals[k === "[journal retention]" ? k : id(k, "signal name")] = typeof v === "number" || typeof v === "boolean" ? v : id(v, "signal value");
      }
      if (!signalsMarked && entries.length > JOURNAL_APPEND_SIGNALS_MAX) signals["[journal retention]"] = `${entries.length - JOURNAL_APPEND_SIGNALS_MAX} more signal(s) omitted`;
      inp.complexitySignals = signals;
    }
    for (const f of ["mode", "budgetState", "privacy"] as const) if (inp[f] != null) inp[f] = id(inp[f], f);
    boundAppendExtras(inp, new Set(["complexity", "complexitySignals", "contextTokens", "failureHistory", "mode", "budgetState", "privacy"]), "inputs");
    r.inputs = inp;
  }
  if (Array.isArray(r.candidates)) {
    const valid = r.candidates.filter((c) => c && typeof c === "object" && typeof (c as JournalCandidate).model === "string") as JournalCandidate[];
    const dropped = r.candidates.length - valid.length;
    const alreadyMarked = valid.length === JOURNAL_CANDIDATES_MAX + 1 &&
      typeof valid[valid.length - 1]?.model === "string" &&
      valid[valid.length - 1]!.model.startsWith("[journal retention:");
    let bounded = alreadyMarked
      ? valid.map((c) => ({ ...c, model: boundRetentionField(c.model, "candidate model"), ...(c.rejected ? { rejected: boundRetentionField(c.rejected, "rejection reason") } : {}) }))
      : boundJournalCandidates(valid, (typeof r.chosen === "string" ? r.chosen : typeof r.model === "string" ? r.model : null), record.level);
    if (dropped > 0) {
      bounded = [...bounded, { model: `[journal retention: ${dropped} malformed candidate(s) omitted]`, level: record.level, score: null, rejected: "omitted from journal retention — malformed candidate entry" }];
    }
    r.candidates = bounded;
  }
  if (r.chosen != null) r.chosen = id(r.chosen, "chosen model");
  r.reason = boundAppendString(r.reason, "reason", JOURNAL_APPEND_REASON_MAX_CHARS);
  if (r.errorKind != null) r.errorKind = id(r.errorKind, "error kind");
  if (r.alternative != null) r.alternative = id(r.alternative, "alternative");
  if (r.outcome != null) r.outcome = id(r.outcome, "outcome");
  if (r.escalation && typeof r.escalation === "object" && !Array.isArray(r.escalation)) {
    const e = { ...(r.escalation as Record<string, unknown>) };
    for (const f of ["trigger", "previousModel", "previousLevel", "selectedModel", "selectedLevel", "fingerprintHash", "fingerprintClass", "escalationId"] as const) {
      if (e[f] != null) e[f] = id(e[f], f);
    }
    if (e.guidanceSummary != null) e.guidanceSummary = prose(e.guidanceSummary, "guidance summary");
    if (e.deniedBy != null) e.deniedBy = prose(e.deniedBy, "denied by");
    boundAppendExtras(e, new Set(["trigger", "previousModel", "previousLevel", "selectedModel", "selectedLevel", "fingerprintHash", "fingerprintClass", "fingerprintCount", "estimatedCostUsd", "actualCostUsd", "guidanceSummary", "resolved", "escalationId", "deniedBy"]), "escalation");
    r.escalation = e;
  }
  if (r.memory && typeof r.memory === "object" && !Array.isArray(r.memory)) {
    const m = { ...(r.memory as Record<string, unknown>) };
    if (m.experienceId != null) m.experienceId = id(m.experienceId, "experience id");
    if (m.fingerprintHash != null) m.fingerprintHash = id(m.fingerprintHash, "fingerprint");
    if (m.strategySummary != null) m.strategySummary = prose(m.strategySummary, "strategy summary");
    boundAppendExtras(m, new Set(["experienceId", "score", "fingerprintHash", "strategySummary", "applied"]), "memory");
    r.memory = m;
  }
  if (r.tribunal && typeof r.tribunal === "object" && !Array.isArray(r.tribunal)) {
    const t = { ...(r.tribunal as Record<string, unknown>) };
    if (t.verdict != null) t.verdict = id(t.verdict, "tribunal verdict");
    if (t.builderModel != null) t.builderModel = id(t.builderModel, "builder model");
    if (t.modelReview != null) t.modelReview = id(t.modelReview, "model review");
    if (Array.isArray(t.roles)) {
      const validRoles = t.roles.filter((x) => x && typeof x === "object") as Array<Record<string, unknown>>;
      const rolesMarked = validRoles.length === JOURNAL_RENDER_ROLES_MAX + 1 && validRoles[JOURNAL_RENDER_ROLES_MAX]?.role === "[journal retention]";
      const roles = validRoles.slice(0, rolesMarked ? JOURNAL_RENDER_ROLES_MAX + 1 : JOURNAL_RENDER_ROLES_MAX).map((role) => {
        const out = { ...role };
        if (out.role != null) out.role = id(out.role, "tribunal role");
        if (out.status != null) out.status = id(out.status, "tribunal role status");
        if (Array.isArray(out.findings)) {
          const findingsMarked = out.findings.length === JOURNAL_RENDER_FINDINGS_MAX + 1 && typeof out.findings[JOURNAL_RENDER_FINDINGS_MAX] === "string" && (out.findings[JOURNAL_RENDER_FINDINGS_MAX] as string).startsWith("[journal retention:");
          const findings = out.findings.slice(0, JOURNAL_RENDER_FINDINGS_MAX).map((f) => boundAppendString(f, "finding", JOURNAL_CANDIDATE_ITEM_MAX_CHARS));
          if (findingsMarked) findings.push(out.findings[JOURNAL_RENDER_FINDINGS_MAX] as string);
          else if (out.findings.length > JOURNAL_RENDER_FINDINGS_MAX) findings.push(`[journal retention: ${out.findings.length - JOURNAL_RENDER_FINDINGS_MAX} more finding(s) omitted]`);
          out.findings = findings;
        }
        boundAppendExtras(out, new Set(["role", "status", "findings"]), "tribunal role");
        return out;
      });
      if (!rolesMarked && validRoles.length > JOURNAL_RENDER_ROLES_MAX) {
        roles.push({ role: "[journal retention]", status: "omitted", findings: [`${validRoles.length - JOURNAL_RENDER_ROLES_MAX} more role(s) omitted from journal retention`] });
      }
      t.roles = roles;
    }
    boundAppendExtras(t, new Set(["verdict", "builderModel", "roles", "testWeakeningWaived", "modelReview"]), "tribunal");
    r.tribunal = t;
  }
  boundAppendExtras(r, new Set(["id", "at", "kind", "taskSummary", "level", "model", "duty", "tools", "tokenFree", "inputs", "candidates", "chosen", "reason", "errorKind", "alternative", "outcome", "escalation", "memory", "tribunal"]), "journal");
  return r as unknown as RoutingJournalRecord;
}

export function boundJournalCandidates(
  candidates: JournalCandidate[],
  chosenModel: string | null,
  level: Level,
): JournalCandidate[] {
  const bounded = candidates.map((c) => ({
    ...c,
    model: boundRetentionField(c.model, "candidate model"),
    ...(c.rejected ? { rejected: boundRetentionField(c.rejected, "rejection reason") } : {}),
  }));
  if (bounded.length <= JOURNAL_CANDIDATES_MAX) return bounded;
  const chosen = bounded.filter((c) => chosenModel != null && c.model === boundRetentionField(chosenModel, "candidate model"));
  const rest = bounded.filter((c) => !chosen.includes(c));
  const kept = [...chosen, ...rest].slice(0, JOURNAL_CANDIDATES_MAX);
  const omitted = bounded.length - kept.length;
  kept.push({
    model: `[journal retention: ${omitted} more candidate(s) omitted]`,
    level,
    score: null,
    rejected: "omitted from journal retention — pool exceeded the candidate cap",
  });
  return kept;
}

export const JOURNAL_RENDER_ITEM_MAX_CHARS = 2_048;
export const JOURNAL_RENDER_FINDINGS_MAX = 40;
export const JOURNAL_RENDER_ROLES_MAX = 16;
export const JOURNAL_RENDER_CANDIDATES_MAX = 40;

/** Render bound (W1-m, PROVISIONAL): legacy/hostile journal lines
 * are shape-checked only for string-ness, so any field can carry
 * megabytes into `ra journal` / Board whyThisModel. Every rendered
 * string caps at JOURNAL_RENDER_ITEM_MAX_CHARS with truncation
 * named; normal records render byte-identical. */
function boundRenderField(v: unknown, label: string, cap = JOURNAL_RENDER_ITEM_MAX_CHARS): string {
  const text = typeof v === "string" ? v : String(v);
  return text.length <= cap
    ? text
    : `${text.slice(0, cap)}… [${label} truncated in journal render: ${text.length} chars exceeds the ${cap}-char cap]`;
}

/** Identifier-shaped fields (model/id/kind) render at the
 * retention item cap; prose fields (task/reason/guidance) at the
 * render item cap. */
const ID = JOURNAL_CANDIDATE_ITEM_MAX_CHARS;

/** One-line human rendering of a record (CLI + run summaries). */
export function formatJournalRecord(recIn: RoutingJournalRecord): string {
  const b = boundRenderField;
  // W1-m: kind/level echoed whole (200,035 chars proven) and a null
  // record threw; cap identifiers, render hostile shapes.
  const rec = (recIn && typeof recIn === "object" ? recIn : {}) as RoutingJournalRecord;
  const head = `[${b(rec.at, "timestamp", ID)}] ${b(rec.kind, "kind", ID)} L${{ scarab: 0, anubis: 1, horus: 2, thoth: 3, ra: 4 }[rec.level]} ${b(rec.level, "level", ID)}${rec.model ? ` ${b(rec.model, "model", ID)}` : ""}${rec.tokenFree ? " (token-free)" : ""}`;
  const lines = [head, `  task: ${b(rec.taskSummary, "task summary")}`, `  why: ${b(rec.reason, "reason")}`];
  // Numeric/array guards (W2): records are shape-checked on read,
  // but nested optionals can still drift — render, never throw.
  const fmtNum = (v: unknown, digits: number): string =>
    typeof v === "number" && Number.isFinite(v) ? v.toFixed(digits) : "unmeasured";
  if (Array.isArray(rec.candidates)) {
    const valid = rec.candidates.filter((c) => c && typeof c.model === "string");
    // Overflow: chosen candidate retained first (tribunal blocks-
    // first precedent), omission named; ≤cap order untouched.
    let shown = valid;
    if (valid.length > JOURNAL_RENDER_CANDIDATES_MAX) {
      const chosen = valid.filter((c) => !c.rejected);
      const rest = valid.filter((c) => c.rejected);
      shown = [...chosen, ...rest].slice(0, JOURNAL_RENDER_CANDIDATES_MAX);
    }
    for (const c of shown) {
      lines.push(`  - ${b(c.model, "candidate model", ID)} [${b(c.level, "candidate level", ID)}] score=${fmtNum(c.score, 3)}${c.rejected ? ` rejected: ${b(c.rejected, "rejection reason", ID)}` : " ← chosen"}`);
    }
    if (valid.length > JOURNAL_RENDER_CANDIDATES_MAX) {
      lines.push(`  [journal render: ${valid.length - JOURNAL_RENDER_CANDIDATES_MAX} more candidate(s) omitted]`);
    }
  }
  if (rec.errorKind) lines.push(`  error: ${b(rec.errorKind, "error kind", ID)}${rec.alternative ? ` → alternative ${b(rec.alternative, "alternative", ID)}` : ""}`);
  if (rec.escalation && typeof rec.escalation === "object") {
    const e = rec.escalation;
    lines.push(`  escalation: ${b(e.trigger, "escalation trigger", ID)} ${b(e.previousModel, "previous model", ID)} [${b(e.previousLevel, "previous level", ID)}]${e.selectedModel ? ` → ${b(e.selectedModel, "selected model", ID)} [${b(e.selectedLevel, "selected level", ID)}]` : ""}${e.fingerprintHash ? ` fp=${b(e.fingerprintHash, "fingerprint", ID)}×${b(e.fingerprintCount ?? 1, "fingerprint count", ID)}` : ""}${typeof e.estimatedCostUsd === "number" ? ` est=$${fmtNum(e.estimatedCostUsd, 4)}` : ""}${typeof e.actualCostUsd === "number" ? ` actual=$${fmtNum(e.actualCostUsd, 4)}` : ""}${e.resolved != null ? ` resolved=${b(e.resolved, "resolved", ID)}` : ""}${e.deniedBy ? ` denied: ${b(e.deniedBy, "denied by", ID)}` : ""}`);
    if (e.guidanceSummary) lines.push(`  guidance: ${b(e.guidanceSummary, "guidance summary")}`);
  }
  if (rec.memory && typeof rec.memory === "object") {
    lines.push(`  memory: experience ${b(rec.memory.experienceId, "experience id", ID)} score=${fmtNum(rec.memory.score, 2)} applied=${b(rec.memory.applied, "applied", ID)}${rec.memory.strategySummary ? ` — ${b(rec.memory.strategySummary, "strategy summary")}` : ""}`);
  }
  if (rec.tribunal && typeof rec.tribunal === "object") {
    const t = rec.tribunal;
    lines.push(`  tribunal: ${b(String(t.verdict ?? "?").toUpperCase(), "tribunal verdict", ID)} (builder ${b(t.builderModel, "builder model", ID)}${t.modelReview ? ` · model review ${b(t.modelReview, "model review", ID)}` : ""}${t.testWeakeningWaived ? " · test-weakening WAIVED by config" : ""})`);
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
      lines.push(`    ${b(r.role, "tribunal role", ID)}: ${b(r.status, "tribunal role status", ID)}${shown.length ? ` — ${shown.join("; ")}` : ""}`);
    }
    if (roles.length > JOURNAL_RENDER_ROLES_MAX) {
      lines.push(`    [journal render: ${roles.length - JOURNAL_RENDER_ROLES_MAX} more role(s) omitted]`);
    }
  }
  return lines.join("\n");
}
