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

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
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

export class RoutingJournal {
  constructor(private readonly path: string = routingJournalPath()) {}

  append(record: RoutingJournalRecord): RoutingJournalRecord {
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, `${JSON.stringify(record)}\n`, "utf-8");
    return record;
  }

  /** Read records (newest last), optionally filtered. Corrupt lines are skipped, never fatal. */
  read(filter: { kind?: RoutingJournalRecord["kind"]; model?: string; limit?: number } = {}): RoutingJournalRecord[] {
    if (!existsSync(this.path)) return [];
    const out: RoutingJournalRecord[] = [];
    for (const line of readFileSync(this.path, "utf-8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line) as RoutingJournalRecord;
        if (filter.kind && rec.kind !== filter.kind) continue;
        if (filter.model && rec.model !== filter.model && rec.chosen !== filter.model) continue;
        out.push(rec);
      } catch {
        continue;
      }
    }
    return filter.limit != null ? out.slice(-filter.limit) : out;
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

/** One-line human rendering of a record (CLI + run summaries). */
export function formatJournalRecord(rec: RoutingJournalRecord): string {
  const head = `[${rec.at}] ${rec.kind} L${{ scarab: 0, anubis: 1, horus: 2, thoth: 3, ra: 4 }[rec.level]} ${rec.level}${rec.model ? ` ${rec.model}` : ""}${rec.tokenFree ? " (token-free)" : ""}`;
  const lines = [head, `  task: ${rec.taskSummary}`, `  why: ${rec.reason}`];
  if (rec.candidates?.length) {
    for (const c of rec.candidates) {
      lines.push(`  - ${c.model} [${c.level}] score=${c.score == null ? "unmeasured" : c.score.toFixed(3)}${c.rejected ? ` rejected: ${c.rejected}` : " ← chosen"}`);
    }
  }
  if (rec.errorKind) lines.push(`  error: ${rec.errorKind}${rec.alternative ? ` → alternative ${rec.alternative}` : ""}`);
  if (rec.escalation) {
    const e = rec.escalation;
    lines.push(`  escalation: ${e.trigger} ${e.previousModel} [${e.previousLevel}]${e.selectedModel ? ` → ${e.selectedModel} [${e.selectedLevel}]` : ""}${e.fingerprintHash ? ` fp=${e.fingerprintHash}×${e.fingerprintCount ?? 1}` : ""}${e.estimatedCostUsd != null ? ` est=$${e.estimatedCostUsd.toFixed(4)}` : ""}${e.actualCostUsd != null ? ` actual=$${e.actualCostUsd.toFixed(4)}` : ""}${e.resolved != null ? ` resolved=${e.resolved}` : ""}${e.deniedBy ? ` denied: ${e.deniedBy}` : ""}`);
    if (e.guidanceSummary) lines.push(`  guidance: ${e.guidanceSummary}`);
  }
  if (rec.memory) {
    lines.push(`  memory: experience ${rec.memory.experienceId} score=${rec.memory.score.toFixed(2)} applied=${rec.memory.applied}${rec.memory.strategySummary ? ` — ${rec.memory.strategySummary}` : ""}`);
  }
  if (rec.tribunal) {
    const t = rec.tribunal;
    lines.push(`  tribunal: ${t.verdict.toUpperCase()} (builder ${t.builderModel}${t.modelReview ? ` · model review ${t.modelReview}` : ""}${t.testWeakeningWaived ? " · test-weakening WAIVED by config" : ""})`);
    for (const r of t.roles) {
      lines.push(`    ${r.role}: ${r.status}${r.findings.length ? ` — ${r.findings.join("; ")}` : ""}`);
    }
  }
  return lines.join("\n");
}
