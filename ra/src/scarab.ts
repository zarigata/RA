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
  const implementation = /\b(fix|implement|refactor|add|create|write|edit|change|update|build|make)\b/i.test(task);
  const matched = PATTERNS.filter((p) => p.re.test(task));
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
  return journal.append({
    id: newJournalId(),
    at: new Date().toISOString(),
    kind: "scarab",
    taskSummary: input.taskSummary.slice(0, 200),
    level: "scarab",
    model: null,
    tools: input.tools,
    tokenFree: true,
    reason: input.reason ?? "deterministic tool execution (L0 tools only) — no LLM call, no tokens",
    ...(input.outcome ? { outcome: input.outcome } : {}),
  });
}
