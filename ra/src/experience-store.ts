// experience-store.ts — verified knowledge that returns to local (P7 M4).
//
// Directive §8: the experience system stores ONLY verified outcomes —
// a solution becomes knowledge when independent verification passed
// after it (tests green / acceptance command exit 0), never because a
// model said so. Records carry provenance, verification-based
// confidence, project scope and reusability class. Retrieval runs
// BEFORE escalation: a repeat problem should be solved locally from
// memory, cloud avoided. Deduplication reinforces instead of
// duplicating; contradictions (same fingerprint, conflicting verified
// solutions) flag both records and retrieval prefers stronger
// evidence; temporary-context records expire.
//
// Storage: append-only JSONL at ~/.ra/experience/experience.jsonl.
// Lines are records or events (reinforce / contradict / expire);
// loading folds events into current state, so restarts recover
// without duplicating work (§17 K). The training exporter is
// disabled by default and only ever exports sanitized verified
// records — it is data export, not training; no weights are modified
// and no code path in RA trains (config validation refuses
// automatic_weight_training: true).

import { BRAND } from "./brand.ts";
import { appendFileSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { readTextFileTail } from "./server/bounded-json.ts";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { sanitizeText } from "./escalation.ts";
import { signatureSimilarity } from "./failure-fingerprint.ts";

export const MEMORY_CLASSES = [
  "user-preferences",
  "project-architecture",
  "engineering-experience",
  "verified-solution",
  "failure-pattern",
  "coding-conventions",
  "technology-skills",
  "temporary-context",
] as const;
export type MemoryClass = (typeof MEMORY_CLASSES)[number];

export type ReusabilityClass = "global" | "project" | "task";

export interface ExperienceRecord {
  id: string;
  version: 1;
  memoryClass: MemoryClass;
  problemCategory: string;
  description: string;
  technology: string[];
  /** Failure fingerprint hash this knowledge answers (when known). */
  fingerprint?: string;
  fingerprintClass?: string;
  rootCause: string;
  failedStrategies: string[];
  successfulStrategy: string;
  verifiedSolution: string;
  testProcedure: string;
  constraints: string[];
  modelUsed: string;
  timestamp: string;
  /** Journal ids / run ids / verification outputs proving the outcome. */
  evidenceRefs: string[];
  /** Verification-based confidence in [0,1] (evidence strength, not model say-so). */
  confidence: number;
  projectScope: string;
  reusability: ReusabilityClass;
  provenance: { source: string; taskSummary: string; model: string; runId?: string };
  reinforcements: number;
  /** Ids of records with conflicting verified solutions for the same fingerprint. */
  contradictions: string[];
  expiresAt?: string;
  status: "active" | "contradicted" | "expired";
}

export class ExperienceError extends Error {
  readonly code = "RA_EXPERIENCE_ERROR";
  readonly exitCode = 1;
}

export function experienceStorePath(): string {
  return process.env.RA_EXPERIENCE_PATH ?? join(homedir(), ".ra", "experience", "experience.jsonl");
}

let seq = 0;
function newExperienceId(now: number): string {
  seq += 1;
  return `exp-${now.toString(36)}-${seq.toString(36)}`;
}

type StoreLine =
  | { type: "record"; record: ExperienceRecord }
  | { type: "reinforce"; id: string; at: string; evidenceRef?: string }
  | { type: "contradict"; id: string; otherId: string; at: string }
  | { type: "expire"; id: string; at: string };

export interface RecordVerifiedInput {
  memoryClass?: MemoryClass;
  problemCategory: string;
  description: string;
  technology?: string[];
  fingerprint?: string;
  fingerprintClass?: string;
  rootCause: string;
  failedStrategies?: string[];
  successfulStrategy: string;
  verifiedSolution: string;
  testProcedure: string;
  constraints?: string[];
  modelUsed: string;
  evidenceRefs: string[];
  /** Verification evidence: the gate. testsPassed must be true. */
  verification: { testsPassed: boolean; method: string; detail: string };
  projectScope?: string;
  reusability?: ReusabilityClass;
  provenance: { source: string; taskSummary: string; model: string; runId?: string };
}

export interface RetrievalQuery {
  fingerprint?: string;
  fingerprintClass?: string;
  category?: string;
  technology?: string[];
  text?: string;
  projectScope?: string;
  limit?: number;
}

export interface RetrievalHit {
  record: ExperienceRecord;
  score: number;
  reasons: string[];
}

function normalizeStrategy(s: string): string {
  return s.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 300);
}

const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/**
 * Shape-check a stored record (W2): parseable-but-wrong lines
 * (missing id, string confidence, absent arrays) must be skipped
 * by name, never crash retrieval/formatting downstream.
 */
export function isExperienceRecordShape(v: unknown): v is ExperienceRecord {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  const prov = r.provenance as Record<string, unknown> | null;
  return (
    r.version === 1 &&
    typeof r.id === "string" && r.id.length > 0 &&
    typeof r.memoryClass === "string" && (MEMORY_CLASSES as readonly string[]).includes(r.memoryClass) &&
    typeof r.problemCategory === "string" &&
    typeof r.description === "string" &&
    typeof r.rootCause === "string" &&
    typeof r.successfulStrategy === "string" &&
    typeof r.verifiedSolution === "string" &&
    typeof r.testProcedure === "string" &&
    typeof r.modelUsed === "string" &&
    typeof r.timestamp === "string" &&
    isStrArr(r.technology) && isStrArr(r.failedStrategies) && isStrArr(r.constraints) && isStrArr(r.evidenceRefs) &&
    typeof r.confidence === "number" && Number.isFinite(r.confidence) &&
    typeof r.projectScope === "string" &&
    (r.reusability === "global" || r.reusability === "project" || r.reusability === "task") &&
    !!prov && typeof prov === "object" && typeof prov.source === "string" && typeof prov.taskSummary === "string" && typeof prov.model === "string" &&
    typeof r.reinforcements === "number" && Number.isFinite(r.reinforcements) &&
    isStrArr(r.contradictions) &&
    (r.status === "active" || r.status === "contradicted" || r.status === "expired")
  );
}

/** Append-only store read cap (W1-m, PROVISIONAL): newest tail only. */
export const EXPERIENCE_READ_CAP_BYTES = 32 * 1024 * 1024;

/** Append-store compaction cap (2026-12-26, PROVISIONAL): record +
 *  reinforce/contradict/expire event lines appended forever while
 *  load() folds them into current state — past this size the event
 *  history is invisible disk growth. Deliberately below the read
 *  cap so the fold is complete: over cap, the next append first
 *  rewrites the store to one record line per folded record
 *  (reinforcements/confidence/contradictions/status preserved
 *  exactly), atomically; a truncated (over-read-cap) load never
 *  compacts — older records beyond the tail must not be deleted
 *  by a partial fold. Any failure falls back to the plain append. */
export const EXPERIENCE_COMPACT_BYTES = 16 * 1024 * 1024;

export class ExperienceStore {
  private records: Map<string, ExperienceRecord> | null = null;
  /** Lines skipped as corrupt/malformed on the last load (W2: named, counted). */
  skippedLines = 0;
  /** True when the last load read only the newest tail (oversize store). */
  loadTruncated = false;

  constructor(
    private readonly path: string = experienceStorePath(),
    private readonly opts: { tempTtlHours?: number; now?: () => number } = {},
  ) {}

  private now(): number { return this.opts.now?.() ?? Date.now(); }

  /** Set when an over-cap fold did not shrink the store, so a
   *  legitimately huge record set is not re-stringified per append;
   *  cleared once the store is observed back under cap. */
  private compactionNoGain = false;

  private maybeCompact(): void {
    let size: number;
    try { size = statSync(this.path).size; } catch { return; }
    if (size <= EXPERIENCE_COMPACT_BYTES) { this.compactionNoGain = false; return; }
    if (this.compactionNoGain) return;
    const records = this.load();
    if (this.loadTruncated) return; // partial fold: never delete unseen history
    const body = records.map((record) => JSON.stringify({ type: "record", record })).join("\n") + (records.length ? "\n" : "");
    if (Buffer.byteLength(body) >= size) { this.compactionNoGain = true; return; }
    const tmp = `${this.path}.tmp-${process.pid}`;
    try { writeFileSync(tmp, body, "utf-8"); renameSync(tmp, this.path); }
    catch (e) { try { unlinkSync(tmp); } catch { /* best effort */ } throw e; }
    console.warn(`${BRAND.proseName} experience: compacted ${this.path} (${size} bytes) to ${records.length} folded record(s) — store exceeded the ${EXPERIENCE_COMPACT_BYTES}-byte compaction cap${this.skippedLines ? `; ${this.skippedLines} corrupt/malformed line(s) dropped` : ""}.`);
  }

  private append(line: StoreLine): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      // Compact BEFORE appending: callers fold the new line into the
      // in-memory map only after append() returns, so the snapshot
      // is exactly the pre-event state and the event lands after it.
      try { this.maybeCompact(); } catch { /* housekeeping; plain append below */ }
      appendFileSync(this.path, `${JSON.stringify(line)}\n`, "utf-8");
    } catch (e) {
      throw new ExperienceError(
        `experience: cannot write store ${this.path}: ${e instanceof Error ? e.message : String(e)} (fix: make the directory writable, or set RA_EXPERIENCE_PATH)`,
      );
    }
  }

  /** Load + fold events. Corrupt lines are skipped, never fatal. */
  load(): ExperienceRecord[] {
    if (this.records) return [...this.records.values()];
    const map = new Map<string, ExperienceRecord>();
    this.skippedLines = 0;
    this.loadTruncated = false;
    {
      // Stat-first tail read (W1-m): the append-only store grows
      // forever and was read whole on retrieval paths; a fifo at
      // the path blocked. Oversize loads the newest tail only and
      // says so — the file is never renamed/truncated here.
      const bounded = readTextFileTail(this.path, EXPERIENCE_READ_CAP_BYTES);
      let rawText = "";
      if (bounded.ok) {
        rawText = bounded.text;
        this.loadTruncated = bounded.truncated;
        if (bounded.truncated) console.warn(`${BRAND.proseName} experience: ${this.path} is ${bounded.size} bytes, over the ${EXPERIENCE_READ_CAP_BYTES}-byte read cap — loaded newest tail only, older records not in memory; file left untouched.`);
      } else if (bounded.reason !== "missing") {
        console.warn(`${BRAND.proseName} experience: cannot read ${this.path} (not a readable regular file) — starting with an empty in-memory store; writes will fail by name until fixed.`);
      }
      for (const raw of rawText.split("\n")) {
        if (!raw.trim()) continue;
        let line: StoreLine;
        try { line = JSON.parse(raw) as StoreLine; } catch { this.skippedLines++; continue; }
        if (line.type === "record") {
          if (!isExperienceRecordShape(line.record)) { this.skippedLines++; continue; } // unknown versions/shapes skipped, never guessed
          map.set(line.record.id, { ...line.record, contradictions: [...line.record.contradictions] });
        } else if (line.type === "reinforce") {
          const rec = map.get(line.id);
          if (rec) {
            rec.reinforcements += 1;
            if (line.evidenceRef && !rec.evidenceRefs.includes(line.evidenceRef)) rec.evidenceRefs.push(line.evidenceRef);
            rec.confidence = Math.min(0.99, rec.confidence + 0.03);
          }
        } else if (line.type === "contradict") {
          const a = map.get(line.id);
          const b = map.get(line.otherId);
          if (a && !a.contradictions.includes(line.otherId)) { a.contradictions.push(line.otherId); a.status = "contradicted"; }
          if (b && !b.contradictions.includes(line.id)) { b.contradictions.push(line.id); b.status = "contradicted"; }
        } else if (line.type === "expire") {
          const rec = map.get(line.id);
          if (rec) rec.status = "expired";
        } else {
          this.skippedLines++;
        }
      }
      if (this.skippedLines > 0) {
        console.warn(`${BRAND.proseName} experience: ${this.path}: skipped ${this.skippedLines} corrupt/malformed line(s) — valid records loaded; the file was left untouched.`);
      }
    }
    // Expiry is time-based for the temporary-context class.
    const now = this.now();
    for (const rec of map.values()) {
      if (rec.status === "active" && rec.expiresAt && Date.parse(rec.expiresAt) <= now) rec.status = "expired";
    }
    this.records = map;
    return [...map.values()];
  }

  /** Force a reload from disk (restart recovery / external writers). */
  reload(): ExperienceRecord[] {
    this.records = null;
    return this.load();
  }

  get(id: string): ExperienceRecord | null {
    return this.load().find((r) => r.id === id) ?? null;
  }

  list(filter: { memoryClass?: MemoryClass; includeExpired?: boolean } = {}): ExperienceRecord[] {
    filter = filter ?? {}; // W1-m null guard (empty store masked it)
    return this.load()
      .filter((r) => filter.includeExpired || r.status !== "expired")
      .filter((r) => !filter.memoryClass || r.memoryClass === filter.memoryClass)
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  }

  /**
   * Record a verified solution. The verification gate is absolute:
   * without passing independent verification + evidence refs, nothing
   * is stored — unverified model output never becomes knowledge.
   * Same fingerprint + same strategy reinforces the existing record
   * instead of duplicating it; same fingerprint + a different
   * verified strategy flags a contradiction on both records.
   */
  recordVerified(input: RecordVerifiedInput): { record: ExperienceRecord; reinforced: boolean; contradiction?: string } {
    input = input ?? ({} as RecordVerifiedInput); // W1-m: named refusal, not raw TypeError
    if (!input.verification?.testsPassed) {
      throw new ExperienceError("experience: refusing to store unverified knowledge — verification.testsPassed must be true (independent verification passed); unverified model output never becomes knowledge");
    }
    if (!input.evidenceRefs?.length) {
      throw new ExperienceError("experience: refusing to store knowledge without evidenceRefs (journal/run/verification references)");
    }
    if (typeof input.successfulStrategy !== "string" || !input.successfulStrategy.trim() || typeof input.verifiedSolution !== "string" || !input.verifiedSolution.trim()) {
      throw new ExperienceError("experience: successfulStrategy and verifiedSolution are required");
    }
    const records = this.load();
    const strategyKey = normalizeStrategy(input.successfulStrategy);
    if (input.fingerprint) {
      const same = records.find(
        (r) => r.status !== "expired" && r.fingerprint === input.fingerprint && normalizeStrategy(r.successfulStrategy) === strategyKey,
      );
      if (same) {
        const at = new Date(this.now()).toISOString();
        this.append({ type: "reinforce", id: same.id, at, evidenceRef: input.evidenceRefs[0] });
        same.reinforcements += 1;
        for (const ref of input.evidenceRefs) if (!same.evidenceRefs.includes(ref)) same.evidenceRefs.push(ref);
        same.confidence = Math.min(0.99, same.confidence + 0.03);
        same.timestamp = at;
        return { record: same, reinforced: true };
      }
    }
    const memoryClass = input.memoryClass ?? "verified-solution";
    const now = this.now();
    const record: ExperienceRecord = {
      id: newExperienceId(now),
      version: 1,
      memoryClass,
      problemCategory: input.problemCategory,
      description: input.description.slice(0, 1000),
      technology: input.technology ?? [],
      ...(input.fingerprint ? { fingerprint: input.fingerprint } : {}),
      ...(input.fingerprintClass ? { fingerprintClass: input.fingerprintClass } : {}),
      rootCause: input.rootCause.slice(0, 1000),
      failedStrategies: input.failedStrategies ?? [],
      successfulStrategy: input.successfulStrategy.slice(0, 1000),
      verifiedSolution: input.verifiedSolution.slice(0, 4000),
      testProcedure: input.testProcedure.slice(0, 1000),
      constraints: input.constraints ?? [],
      modelUsed: input.modelUsed,
      timestamp: new Date(now).toISOString(),
      evidenceRefs: [...input.evidenceRefs],
      // Verification-based confidence: command-verified > test-evidence;
      // more evidence refs = stronger. Model confidence plays no part.
      confidence: Math.min(0.95, (input.verification.method === "command" ? 0.85 : 0.7) + Math.min(0.1, input.evidenceRefs.length * 0.02)),
      projectScope: input.projectScope ?? "global",
      reusability: input.reusability ?? "global",
      provenance: input.provenance,
      reinforcements: 0,
      contradictions: [],
      ...(memoryClass === "temporary-context"
        ? { expiresAt: new Date(now + (this.opts.tempTtlHours ?? 24) * 3600_000).toISOString() }
        : {}),
      status: "active",
    };
    this.append({ type: "record", record });
    this.records!.set(record.id, record);

    let contradiction: string | undefined;
    if (input.fingerprint) {
      const conflicting = records.find(
        (r) => r.id !== record.id && r.status !== "expired" && r.fingerprint === input.fingerprint && normalizeStrategy(r.successfulStrategy) !== strategyKey,
      );
      if (conflicting) {
        const at = new Date(now).toISOString();
        this.append({ type: "contradict", id: record.id, otherId: conflicting.id, at });
        record.contradictions.push(conflicting.id);
        record.status = "contradicted";
        if (!conflicting.contradictions.includes(record.id)) conflicting.contradictions.push(record.id);
        conflicting.status = "contradicted";
        contradiction = conflicting.id;
      }
    }
    return { record, reinforced: false, ...(contradiction ? { contradiction } : {}) };
  }

  /**
   * Record a failure pattern from observed run evidence (fingerprints
   * + counts). Failure patterns are evidence, not model claims — but
   * they still require evidence refs and carry lower confidence.
   */
  recordFailurePattern(input: {
    fingerprint: string;
    fingerprintClass: string;
    description: string;
    failedStrategies: string[];
    evidenceRefs: string[];
    provenance: { source: string; taskSummary: string; model: string; runId?: string };
    projectScope?: string;
    technology?: string[];
  }): ExperienceRecord {
    if (!input.evidenceRefs.length) throw new ExperienceError("experience: failure patterns require evidenceRefs (observed run evidence)");
    const now = this.now();
    const record: ExperienceRecord = {
      id: newExperienceId(now),
      version: 1,
      memoryClass: "failure-pattern",
      problemCategory: input.fingerprintClass,
      description: input.description.slice(0, 1000),
      technology: input.technology ?? [],
      fingerprint: input.fingerprint,
      fingerprintClass: input.fingerprintClass,
      rootCause: "unresolved — failure pattern recorded from run evidence",
      failedStrategies: input.failedStrategies,
      successfulStrategy: "",
      verifiedSolution: "",
      testProcedure: "",
      constraints: [],
      modelUsed: input.provenance.model,
      timestamp: new Date(now).toISOString(),
      evidenceRefs: [...input.evidenceRefs],
      confidence: 0.5,
      projectScope: input.projectScope ?? "global",
      reusability: "project",
      provenance: input.provenance,
      reinforcements: 0,
      contradictions: [],
      status: "active",
    };
    this.append({ type: "record", record });
    this.load();
    this.records!.set(record.id, record);
    return record;
  }

  /**
   * Retrieval before escalation: fingerprint exact match dominates,
   * then category, technology overlap and text similarity. Expired
   * records never surface. Contradicted records rank below clean ones
   * with equal evidence; stronger evidence (confidence ×
   * reinforcements × evidence count) wins ties.
   */
  search(query: RetrievalQuery): RetrievalHit[] {
    query = query ?? ({} as RetrievalQuery); // W1-m null/hostile-shape guard
    const hits: RetrievalHit[] = [];
    for (const rec of this.load()) {
      if (rec.status === "expired") continue;
      if (query.projectScope && rec.reusability === "project" && rec.projectScope !== query.projectScope && rec.projectScope !== "global") continue;
      let score = 0;
      const reasons: string[] = [];
      if (query.fingerprint && rec.fingerprint === query.fingerprint) { score += 0.5; reasons.push("fingerprint exact match"); }
      else if (query.fingerprintClass && rec.fingerprintClass === query.fingerprintClass) { score += 0.15; reasons.push(`same failure class (${query.fingerprintClass})`); }
      if (typeof query.category === "string" && query.category && rec.problemCategory.toLowerCase() === query.category.toLowerCase()) { score += 0.2; reasons.push("category match"); }
      if (Array.isArray(query.technology) && query.technology.length && rec.technology.length) {
        const overlap = query.technology.filter((t) => typeof t === "string" && rec.technology.some((r) => r.toLowerCase() === t.toLowerCase())).length;
        if (overlap) { score += Math.min(0.15, overlap * 0.05); reasons.push(`technology overlap (${overlap})`); }
      }
      if (typeof query.text === "string" && query.text) {
        const sim = signatureSimilarity(query.text.toLowerCase(), `${rec.description} ${rec.rootCause} ${rec.successfulStrategy}`.toLowerCase());
        if (sim > 0) { score += sim * 0.3; reasons.push(`text similarity ${sim.toFixed(2)}`); }
      }
      if (score <= 0) continue;
      // Evidence strength breaks ties; contradictions discount.
      const evidenceBoost = rec.confidence * 0.05 + Math.min(0.05, rec.reinforcements * 0.01) + Math.min(0.03, rec.evidenceRefs.length * 0.005);
      const contradictionPenalty = rec.status === "contradicted" ? 0.1 : 0;
      hits.push({ record: rec, score: Math.min(1, score + evidenceBoost - contradictionPenalty), reasons });
    }
    hits.sort((a, b) => b.score - a.score || b.record.confidence - a.record.confidence);
    const limit = typeof query.limit === "number" && Number.isFinite(query.limit) ? Math.min(1000, Math.max(0, Math.floor(query.limit))) : 5; // PROVISIONAL cap
    return hits.slice(0, limit);
  }

  /**
   * Training-data export (disabled by default). Produces sanitized
   * JSONL from VERIFIED records only, headed by the explicit label
   * that this is data export — not training; no weights modified.
   */
  exportTraining(input: { enabled: boolean; env?: Record<string, string> }): string {
    if (!input?.enabled) { // W1-m: null = disabled refusal by name
      throw new ExperienceError(`experience export: training-data export is disabled by default — set intelligence.memory.training_export_enabled: true to enable it (export only; ${BRAND.proseName} never trains weights automatically)`);
    }
    const verified = this.load().filter((r) => r.status !== "expired" && r.memoryClass === "verified-solution" && r.verifiedSolution);
    const lines: string[] = [
      JSON.stringify({
        type: "header",
        label: "training-data export — not training; no weights modified",
        generatedAt: new Date(this.now()).toISOString(),
        records: verified.length,
        source: "verified records only (independent verification passed)",
        formats: "SFT-style messages; DPO pairs derivable from failedStrategies vs successfulStrategy",
      }),
    ];
    for (const rec of verified) {
      const problem = sanitizeText(`Problem (${rec.problemCategory}): ${rec.description}\nRoot cause: ${rec.rootCause}\nFailed strategies: ${rec.failedStrategies.join("; ") || "none recorded"}`, input.env).text;
      const solution = sanitizeText(`Strategy: ${rec.successfulStrategy}\nSolution: ${rec.verifiedSolution}\nVerification: ${rec.testProcedure}`, input.env).text;
      lines.push(JSON.stringify({
        type: "sft",
        id: rec.id,
        messages: [
          { role: "user", content: problem },
          { role: "assistant", content: solution },
        ],
        metadata: {
          fingerprint: rec.fingerprint ?? null,
          confidence: rec.confidence,
          reinforcements: rec.reinforcements,
          evidenceRefs: rec.evidenceRefs,
          provenance: rec.provenance,
        },
      }));
    }
    return `${lines.join("\n")}\n`;
  }
}

let shared: ExperienceStore | null = null;
export function sharedExperienceStore(tempTtlHours?: number): ExperienceStore {
  if (!shared) shared = new ExperienceStore(experienceStorePath(), { tempTtlHours });
  return shared;
}
export function setSharedExperienceStore(store: ExperienceStore | null): void {
  shared = store;
}

/** W1-m render bounds (PROVISIONAL, 2026-12-22): guidance fields
 *  echoed whole into agent context, failed-strategy rows uncapped,
 *  threw on null — 10K-char fields x 1K rows rendered 20,047,378
 *  chars on a11e09c. Identifier 512, prose 4,096 (verified solution
 *  keeps its 2,000 cap, now named), failed rows 25 x 512, reasons
 *  joined 1,024 mirror prior render caps. Truncation/omission
 *  named, normal output byte-identical, already-marked text
 *  un-re-truncated, hostile shapes render. */
export const MEMORY_RENDER_ID_MAX_CHARS = 512;
export const MEMORY_RENDER_PROSE_MAX_CHARS = 4_096;
export const MEMORY_RENDER_SOLUTION_MAX_CHARS = 2_000;
export const MEMORY_RENDER_REASONS_MAX_CHARS = 1_024;
export const MEMORY_RENDER_FAILED_ROWS_MAX = 25;
export const MEMORY_RENDER_FAILED_MAX_CHARS = 512;
const MEMORY_RENDER_MARKED_RE = /… \[[^\]]* truncated(?: in render)?: \d+ chars exceeds the \d+-char (?:render )?cap\]$/;
function boundMemoryRender(text: unknown, label: string, cap: number): string {
  const str = typeof text === "string" ? text : text == null ? "" : String(text);
  if (str.length <= cap || (str.length <= cap + 128 && MEMORY_RENDER_MARKED_RE.test(str))) return str;
  return `${str.slice(0, cap)}… [${label} truncated in render: ${str.length} chars exceeds the ${cap}-char cap]`;
}
const memoryNum = (v: unknown): string => (typeof v === "number" && Number.isFinite(v) ? v.toFixed(2) : "0.00");

/** Guidance message for a memory hit (verified strategy tried locally first). */
export function renderMemoryGuidance(hit: RetrievalHit): string {
  const h: any = hit ?? {};
  const r: any = h.record ?? {};
  const reasons = Array.isArray(h.reasons) ? h.reasons : [];
  const failed = Array.isArray(r.failedStrategies) ? r.failedStrategies : [];
  const failedShown = failed.slice(0, MEMORY_RENDER_FAILED_ROWS_MAX).map((x: unknown) => boundMemoryRender(x, "failed strategy", MEMORY_RENDER_FAILED_MAX_CHARS));
  if (failed.length > failedShown.length) failedShown.push(`(${failed.length - failedShown.length} more failed strateg${failed.length - failedShown.length === 1 ? "y" : "ies"} omitted in render: ${MEMORY_RENDER_FAILED_ROWS_MAX}-row cap)`);
  return [
    `Verified prior solution retrieved from experience memory (${boundMemoryRender(r.id, "id", MEMORY_RENDER_ID_MAX_CHARS)}, score ${memoryNum(h.score)}: ${boundMemoryRender(reasons.join(", "), "reasons", MEMORY_RENDER_REASONS_MAX_CHARS)}; confidence ${memoryNum(r.confidence)}, reinforced ${typeof r.reinforcements === "number" && Number.isFinite(r.reinforcements) ? r.reinforcements : 0}×). Apply this verified strategy locally before any escalation:`,
    `Root cause (verified): ${boundMemoryRender(r.rootCause, "root cause", MEMORY_RENDER_PROSE_MAX_CHARS)}`,
    `Successful strategy: ${boundMemoryRender(r.successfulStrategy, "strategy", MEMORY_RENDER_PROSE_MAX_CHARS)}`,
    `Verified solution: ${boundMemoryRender(r.verifiedSolution, "verified solution", MEMORY_RENDER_SOLUTION_MAX_CHARS)}`,
    failed.length ? `Strategies that failed before (avoid): ${failedShown.join(" · ")}` : "",
    `Test procedure that proved it: ${boundMemoryRender(r.testProcedure, "test procedure", MEMORY_RENDER_PROSE_MAX_CHARS)}`,
    "Implement it with tools now. If it fails here, say what differed and continue.",
  ].filter(Boolean).join("\n");
}
