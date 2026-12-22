// scarab.ts — L0 Scarab: deterministic tools before any LLM (P7 M1).
//
// Legion tool workers (ra/src/legion/tool-workers.ts) already execute
// grep/glob/read/git/test deterministically; Scarab formalizes that layer
// as intelligence level L0: tasks classifiable as deterministic are
// routed to tools with a token-free evidence record, and every tool-
// worker execution journals an L0 record. Classification is signal-based
// (task text patterns + declared tool), never model self-report.

import { newJournalId, sharedRoutingJournal, type RoutingJournal, type RoutingJournalRecord } from "./routing-journal.ts";

export interface DeterministicClass {
  deterministic: boolean;
  /** Tool-worker names that can serve the task (empty when not deterministic). */
  tools: string[];
  /** Signal names that fired (journal evidence). */
  signals: string[];
}

const PATTERNS: Array<{ signal: string; tools: string[]; re: RegExp }> = [
  { signal: "run-tests", tools: ["test"], re: /\b(run|execute)\b[^.]*\b(tests?|suite|battery)\b|\btest suite\b/i },
  { signal: "search-code", tools: ["grep"], re: /\b(search|grep|find)\b[^.]*\b(for|in)\b|\bwhere is\b|\boccurrences of\b/i },
  { signal: "list-files", tools: ["glob", "ls"], re: /\b(list|show|inventory)\b[^.]*\b(files?|directory|tree)\b|\bwhat files\b/i },
  { signal: "git-inspect", tools: ["git"], re: /\bgit (status|diff|log|show)\b|\bwhat changed\b|\bworking tree\b/i },
  { signal: "read-file", tools: ["read"], re: /\b(read|show|cat|print)\b[^.]*\b(file|contents?)\b/i },
  { signal: "count", tools: ["grep", "glob"], re: /\bhow many\b[^.]*\b(files?|lines?|tests?|occurrences?)\b|\bcount\b/i },
  { signal: "lint", tools: ["test"], re: /\b(lint|typecheck|compile|build)\b[^.]*\b(check|it|the|this)?\b/i },
];

/**
 * Classify a task as L0-deterministic when it asks for information a
 * tool answers exactly. Conservative: implementation verbs (fix, add,
 * refactor, implement, write code) veto determinism even when a search
 * pattern matches — tools assist those tasks, they do not complete them.
 */
export function classifyDeterministic(task: string): DeterministicClass {
  // W1-m bounds (PROVISIONAL): non-string / oversize tasks are never
  // deterministic (conservative — tools assist, a model decides).
  // The implementation veto scans the whole (≤1M) task so a veto verb
  // past the pattern scan window still vetoes; signal patterns scan
  // the first 8k chars, so a huge task cannot make classification
  // expensive and a late signal alone never routes token-free.
  if (typeof task !== "string" || task.length > 1_000_000) {
    return { deterministic: false, tools: [], signals: [] };
  }
  const implementation = /\b(fix|implement|refactor|add|create|write|edit|change|update|build|make)\b/i.test(task);
  const scan = task.slice(0, 8192);
  const matched = PATTERNS.filter((p) => p.re.test(scan));
  if (!matched.length || implementation) {
    return { deterministic: false, tools: [], signals: matched.map((m) => m.signal) };
  }
  return {
    deterministic: true,
    tools: [...new Set(matched.flatMap((m) => m.tools))],
    signals: matched.map((m) => m.signal),
  };
}

/** Journal an L0 execution (Legion tool worker / runner tool-first step). */
export function recordScarabEvidence(
  input: { taskSummary: string; tools: string[]; outcome?: string; reason?: string },
  journal: RoutingJournal = sharedRoutingJournal(),
): RoutingJournalRecord {
  // W1-m bounds (PROVISIONAL): hostile shapes sanitize to an honest
  // empty record; a throwing/absent journal sink keeps the in-memory
  // record (evidence is returned, never a raw throw mid-run).
  const inp = (typeof input === "object" && input !== null && !Array.isArray(input) ? input : {}) as typeof input;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const record: RoutingJournalRecord = {
    id: newJournalId(),
    at: new Date().toISOString(),
    kind: "scarab",
    taskSummary: str(inp.taskSummary).slice(0, 200),
    level: "scarab",
    model: null,
    tools: Array.isArray(inp.tools)
      ? inp.tools.filter((t): t is string => typeof t === "string" && !!t && t.length <= 64).slice(0, 32)
      : [],
    tokenFree: true,
    reason: str(inp.reason).slice(0, 500) || "deterministic tool execution (L0 tools only) — no LLM call, no tokens",
    ...(str(inp.outcome) ? { outcome: str(inp.outcome).slice(0, 200) } : {}),
  };
  try {
    const append = (journal as { append?: unknown } | null)?.append;
    if (typeof append === "function") {
      const out = (append as (r: RoutingJournalRecord) => unknown).call(journal, record);
      if (typeof out === "object" && out !== null && !Array.isArray(out)) return out as RoutingJournalRecord;
    }
  } catch { /* journal sink unreadable: in-memory record still returned */ }
  return record;
}
