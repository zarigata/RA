// capability-registry.ts — measured per-model capability records (P7 M1).
//
// Directive §4: routing selects from MEASURED evidence, never self-reported
// confidence. The registry is built from bench artifacts that already
// exist — benchmarks/eval-status.json (tuned/live-eval entries) and
// benchmarks/runs/*-summary.json + *.jsonl rows (pass@1 per suite, median
// tokens/ms, provider-error counts, per-row failure classes) — plus the
// harness matrix (context window per profile) and the provider probe map
// when present (health). Every field carries its source; absent evidence
// stays absent (labelled unrecorded), never fabricated. Models are
// interchangeable through the registry: routing asks for records, not
// vendor names.

import { existsSync, statSync } from "node:fs";
import { scanDirBounded } from "./server/bounded-dir.ts";
import { readJsonFileBounded, readTextFileBounded } from "./server/bounded-json.ts";
import { join } from "node:path";
import { priceFor } from "../../anubis/src/cost.ts";
import { FAILURE_CLASSES, isFailureClass, isInfraFailureClass, type FailureClass } from "./harness/failures.ts";
import { resolveRunHarness } from "./harness/wiring.ts";
import { judgeLeg } from "./bench/validity.ts";
import { laneForModel } from "./lanes.ts";

export interface SuiteEvidence {
  passAt1: number;
  /** pass@1 excluding provider-error rows (null when every row errored). */
  cleanPassAt1: number | null;
  runsPerTask: number;
  tasksCovered: number;
  date: string;
  live: boolean;
  source: string;
  /** P10.2: leg passed judgeLeg (live, nonzero tokens, not
   * provider-degraded, complete clean denominator). Invalid legs
   * stay visible for provenance but never feed bestPassAt1/routing.
   * Eval-status entries are the transition gate's own record. */
  valid?: boolean;
  invalidReason?: string;
}

export interface ToolCallReliability {
  /** Failed rows by class (provider-error excluded from the reliability rate). */
  failureClasses: Partial<Record<FailureClass, number>>;
  totalRows: number;
  failedRows: number;
  /**
   * 1 − (tool-call-malformed + edit-format-reject) / judged rows, where
   * judged = rows that are not provider-error. Null when no judged rows.
   */
  reliability: number | null;
  source: string;
}

export type CostClass = "local" | "free" | "paid";

export interface ModelCapability {
  /** Configured model id (e.g. feverdream/glm-coding-plan). */
  model: string;
  profileId: string | null;
  suites: Record<string, SuiteEvidence>;
  /** Best measured pass@1 across suites (clean preferred), null = unmeasured. */
  bestPassAt1: number | null;
  medianTokens: number | null;
  medianWallMs: number | null;
  toolCall: ToolCallReliability | null;
  costClass: CostClass;
  /** Nominal context window from the harness profile, null = unknown. */
  contextTokens: number | null;
  /** Provider health from probe/bench evidence: down = last evidence all provider-error. */
  health: "ok" | "down" | "unknown";
  sources: string[];
}

interface EvalStatusEntry {
  profileId?: string;
  status?: string;
  suite?: string;
  date?: string;
  model?: string;
  passAt1?: number;
  runsPerTask?: number;
  tasksCovered?: number;
}

interface SummaryScore {
  profileId?: string;
  passAt1?: number;
  cleanPassAt1?: number | null;
  providerErrors?: number;
  checkUnavailable?: number;
  cleanTasks?: number;
  medianTokens?: number;
  medianWallMs?: number;
  runsPerTask?: number;
  tasks?: number;
  perTask?: Record<string, { n: number; c: number }>;
}

interface SummaryFile {
  model?: string;
  suite?: string;
  live?: boolean;
  date?: string;
  scores?: SummaryScore[];
}

interface BenchRow {
  model?: string;
  profileId?: string;
  pass?: boolean;
  failureClass?: string;
}

/** PROVISIONAL caps (W1-m residual): eval-status/summary JSON and
 * JSONL rows. Oversize/fifo/corrupt = no evidence from that file,
 * skipped whole — a partial rows aggregate would bias reliability. */
export const CAPABILITY_JSON_MAX_BYTES = 8 * 1024 * 1024;
/** PROVISIONAL (W1-m residual): runs-dir entries scanned (real ~104).
 * Past this completeness is unprovable: summary/rows sections are
 * dropped whole (eval-status only, never a crash — agent/Board path)
 * and the cache signature carries a truncated marker. */
export const CAPABILITY_RUNS_SCAN_MAX = 4096;
export const CAPABILITY_ROWS_MAX_BYTES = 16 * 1024 * 1024;

function readJson<T>(path: string): T | null {
  const r = readJsonFileBounded(path, CAPABILITY_JSON_MAX_BYTES);
  return r.ok ? (r.value as T) : null;
}

function costClassFor(model: string): CostClass {
  if (laneForModel(model) === "local") return "local";
  const p = priceFor(model);
  return p.inputPerM === 0 && p.outputPerM === 0 ? "free" : "paid";
}

export class CapabilityRegistry {
  private byModel = new Map<string, ModelCapability>();
  private byProfile = new Map<string, ModelCapability>();

  constructor(records: ModelCapability[] = []) {
    for (const r of records) this.add(r);
  }

  add(record: ModelCapability): void {
    this.byModel.set(record.model, record);
    if (record.profileId) this.byProfile.set(record.profileId, record);
  }

  /** Record for a model id (exact, then via its harness profile). */
  get(model: string): ModelCapability | null {
    const direct = this.byModel.get(model);
    if (direct) return direct;
    try {
      const profileId = resolveRunHarness(model).selection.candidateId; // P10.1: capability keys on candidate, not selected harness
      return this.byProfile.get(profileId) ?? null;
    } catch {
      return null;
    }
  }

  all(): ModelCapability[] {
    return [...this.byModel.values()].sort((a, b) => a.model.localeCompare(b.model));
  }

  get size(): number {
    return this.byModel.size;
  }

  toJSON(): { version: 1; models: ModelCapability[] } {
    return { version: 1, models: this.all() };
  }
}

function ensureRecord(map: Map<string, ModelCapability>, model: string, profileId: string | null): ModelCapability {
  let rec = map.get(model);
  if (!rec) {
    let contextTokens: number | null = null;
    try {
      contextTokens = resolveRunHarness(model).selection.candidate.contextWindow ?? null;
    } catch {
      contextTokens = null;
    }
    rec = {
      model,
      profileId,
      suites: {},
      bestPassAt1: null,
      medianTokens: null,
      medianWallMs: null,
      toolCall: null,
      costClass: costClassFor(model),
      contextTokens,
      health: "unknown",
      sources: [],
    };
    map.set(model, rec);
  }
  if (!rec.profileId && profileId) rec.profileId = profileId;
  return rec;
}

/**
 * Build the registry from bench artifacts under `benchDir`
 * (default: <repo>/benchmarks resolved from this module). Missing files
 * yield an empty registry, never an error — routing then falls back to
 * tier order and says so in the journal.
 */
/** P9 performance (2026-12-14): signature-keyed registry cache.
 * The Board rebuilds intelligence state on every SSE state event
 * and every 5 s telemetry tick; re-reading every bench summary/row
 * file (~7–18 ms measured, 104 files) each time was pure repeat
 * work — bench artifacts change only when a bench run lands.
 * Exact invalidation, mirroring the session-summary cache: every
 * build stats the input files (eval-status + runs summaries/rows),
 * so a changed, new, or deleted artifact is seen on the next
 * build; a mid-read change is returned fresh but not cached.
 * Callers get fresh cloned records, so add()/mutation can never
 * poison the cache. Bounded by bench-dir count. */
export const CAPABILITY_REGISTRY_CACHE_MAX = 8;

const registryCache = new Map<string, { signature: string; records: ModelCapability[] }>();

/** Test/ops visibility: how many bench dirs the registry cache holds. */
export function capabilityRegistryCacheSize(): number {
  return registryCache.size;
}

function registryInputSignature(benchDir: string): string {
  const parts: string[] = [];
  const stamp = (path: string, name: string) => {
    try {
      const st = statSync(path);
      parts.push(`${name}:${st.mtimeMs}:${st.size}`);
    } catch {
      parts.push(`${name}:-`);
    }
  };
  stamp(join(benchDir, "eval-status.json"), "eval-status.json");
  const runsDir = join(benchDir, "runs");
  let names: string[] = [];
  try {
    const scan = scanDirBounded(runsDir, CAPABILITY_RUNS_SCAN_MAX, (f) => {
      if (f.endsWith("-summary.json") || f.endsWith(".jsonl")) names.push(f);
    });
    names.sort();
    if (scan.truncated) parts.push("runs:truncated");
  } catch {
    names = [];
  }
  for (const name of names) stamp(join(runsDir, name), `runs/${name}`);
  return parts.join("|");
}

export function buildCapabilityRegistry(benchDir: string = join(import.meta.dir, "..", "..", "benchmarks")): CapabilityRegistry {
  const signature = registryInputSignature(benchDir);
  const hit = registryCache.get(benchDir);
  if (hit && hit.signature === signature) {
    return new CapabilityRegistry(structuredClone(hit.records));
  }
  const built = buildCapabilityRegistryUncached(benchDir);
  // Cache only if the inputs held still while we read them.
  if (registryInputSignature(benchDir) === signature) {
    registryCache.delete(benchDir);
    registryCache.set(benchDir, { signature, records: built.all() });
    while (registryCache.size > CAPABILITY_REGISTRY_CACHE_MAX) {
      const oldest = registryCache.keys().next().value as string;
      registryCache.delete(oldest);
    }
    return new CapabilityRegistry(structuredClone(built.all()));
  }
  registryCache.delete(benchDir);
  return built;
}

function buildCapabilityRegistryUncached(benchDir: string): CapabilityRegistry {
  const map = new Map<string, ModelCapability>();

  // 1) eval-status.json — tuned/live-eval entries (the gate's own record).
  const evalStatus = readJson<{ tuned?: Record<string, EvalStatusEntry> }>(join(benchDir, "eval-status.json"));
  for (const entry of Object.values(evalStatus?.tuned ?? {})) {
    if (!entry.model || entry.suite == null || entry.passAt1 == null) continue;
    const rec = ensureRecord(map, entry.model, entry.profileId ?? null);
    rec.suites[entry.suite] = {
      passAt1: entry.passAt1,
      cleanPassAt1: null,
      runsPerTask: entry.runsPerTask ?? 0,
      tasksCovered: entry.tasksCovered ?? 0,
      date: entry.date ?? "",
      live: entry.status === "live-eval",
      source: "benchmarks/eval-status.json",
    };
    if (!rec.sources.includes("benchmarks/eval-status.json")) rec.sources.push("benchmarks/eval-status.json");
  }

  // 2) runs summaries — scores per profile (newest wins per suite).
  const runsDir = join(benchDir, "runs");
  // One bounded scan feeds sections 2+3; truncated = both dropped.
  const summaryFiles: string[] = [];
  const rowFiles: string[] = [];
  if (existsSync(runsDir)) {
    const scan = scanDirBounded(runsDir, CAPABILITY_RUNS_SCAN_MAX, (f) => {
      if (f.endsWith("-summary.json")) summaryFiles.push(f);
      else if (f.endsWith(".jsonl")) rowFiles.push(f);
    });
    if (scan.truncated) { summaryFiles.length = 0; rowFiles.length = 0; }
    summaryFiles.sort(); rowFiles.sort();
  }
  for (const file of summaryFiles) {
    const summary = readJson<SummaryFile>(join(runsDir, file));
    if (!summary?.model || !summary.suite) continue;
    for (const score of summary.scores ?? []) {
      if (score.passAt1 == null) continue;
      // The generic leg shares the model; the profile leg is the model's own.
      const rec = ensureRecord(map, summary.model, score.profileId ?? null);
      const prev = rec.suites[summary.suite];
      const isProfileLeg = score.profileId != null && score.profileId !== "generic";
      if (prev && !isProfileLeg && prev.source.includes("-summary.json")) continue;
      const leg = judgeLeg(
        {
          live: summary.live === true,
          passAt1: score.passAt1,
          cleanPassAt1: score.cleanPassAt1 ?? null,
          medianTokens: score.medianTokens,
          providerErrors: score.providerErrors,
          checkUnavailable: score.checkUnavailable,
          totalRows: (score.tasks ?? 0) * (score.runsPerTask ?? 0) || undefined,
          tasks: score.tasks,
          runsPerTask: score.runsPerTask,
          cleanTasks: score.cleanTasks,
          perTask: score.perTask,
        },
        `${score.profileId ?? "profile"} leg`,
      );
      rec.suites[summary.suite] = {
        passAt1: score.passAt1,
        cleanPassAt1: score.cleanPassAt1 ?? null,
        runsPerTask: score.runsPerTask ?? 0,
        tasksCovered: score.tasks ?? 0,
        date: summary.date ?? "",
        live: summary.live === true,
        source: `benchmarks/runs/${file}`,
        valid: leg.valid,
        ...(leg.valid ? {} : { invalidReason: leg.reasons.join("; ") }),
      };
      if (score.medianTokens != null && score.medianTokens > 0) rec.medianTokens = score.medianTokens;
      if (score.medianWallMs != null && score.medianWallMs > 0) rec.medianWallMs = score.medianWallMs;
      const src = `benchmarks/runs/${file}`;
      if (!rec.sources.includes(src)) rec.sources.push(src);
    }
  }

  // 3) JSONL rows — failure-class distribution → tool-call reliability.
  const rowAgg = new Map<string, { classes: Partial<Record<FailureClass, number>>; total: number; failed: number; providerErrors: number; infraErrors: number; files: Set<string> }>();
  for (const file of rowFiles) {
    const bounded = readTextFileBounded(join(runsDir, file), CAPABILITY_ROWS_MAX_BYTES);
    if (!bounded.ok) continue;
    const text = bounded.text;
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let row: BenchRow;
      try {
        row = JSON.parse(line) as BenchRow;
      } catch {
        continue;
      }
      if (!row.model) continue;
      const agg = rowAgg.get(row.model) ?? { classes: {}, total: 0, failed: 0, providerErrors: 0, infraErrors: 0, files: new Set<string>() };
      agg.total += 1;
      agg.files.add(file);
      if (row.pass === false) {
        agg.failed += 1;
        const cls = isFailureClass(row.failureClass) ? row.failureClass : "wrong-answer";
        agg.classes[cls] = (agg.classes[cls] ?? 0) + 1;
        if (cls === "provider-error") agg.providerErrors += 1;
        if (isInfraFailureClass(cls)) agg.infraErrors += 1;
      }
      rowAgg.set(row.model, agg);
    }
  }
  for (const [model, agg] of rowAgg) {
    const rec = ensureRecord(map, model, null);
    const judged = agg.total - agg.infraErrors;
    const toolFailures = (agg.classes["tool-call-malformed"] ?? 0) + (agg.classes["edit-format-reject"] ?? 0);
    rec.toolCall = {
      failureClasses: agg.classes,
      totalRows: agg.total,
      failedRows: agg.failed,
      reliability: judged > 0 ? 1 - toolFailures / judged : null,
      source: `benchmarks/runs/*.jsonl (${agg.files.size} file(s))`,
    };
    // Health: every judged row provider-error → the route was down.
    if (agg.total > 0 && agg.providerErrors === agg.total) rec.health = "down";
    else if (agg.total > 0) rec.health = "ok";
    const src = rec.toolCall.source;
    if (!rec.sources.includes(src)) rec.sources.push(src);
  }

  // 4) Derived: best pass@1 (clean preferred over raw).
  for (const rec of map.values()) {
    let best: number | null = null;
    for (const s of Object.values(rec.suites)) {
      if (s.valid === false) continue; // P10.2: invalid legs never route
      const v = s.cleanPassAt1 ?? s.passAt1;
      if (best == null || v > best) best = v;
    }
    rec.bestPassAt1 = best;
    if (rec.health === "unknown" && Object.keys(rec.suites).length > 0) rec.health = "ok";
  }

  return new CapabilityRegistry([...map.values()]);
}

export { FAILURE_CLASSES };
