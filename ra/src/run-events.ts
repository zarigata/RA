// NDJSON run events (P5.4): the streaming event schema for
// `ra run --format ndjson`. One JSON object per line on stdout so CI
// and scripts can consume progress live instead of waiting for the
// final last-run record (`--json`).
//
// Schema (v1) — every event carries `type`, `runId`, and `at`
// (ISO-8601). Event types:
//   run.start  { task, cwd, stages[] }                  — once, first line
//   step.tool  { stage, step, tool, status }            — one per tool call
//   step.edit  { stage, step, tool, files[] }           — file mutations only
//   step.done  { stage, model, host?, status, ms,
//                tokensIn, tokensOut, costUsd }         — once per stage
//   run.end    { status, exit, ms, tokensIn, tokensOut,
//                costUsd, filesWritten[], error? }      — once, last line
//
// `step` is the agent-loop iteration inside the stage (0-based).
// `status` on step.done: "done" | "degraded" (advisory stage fell
// back to a degraded note) | "failed". `run.end.exit` is the process
// exit code (docs/EXIT_CODES.md) — the stream and the exit status
// always agree. Tokens are provider-reported usage when available,
// chars/4 estimates otherwise; costUsd is the priced estimate (0 for
// unpriced/free lanes — the token counts are the honest currency).

export type RunEvent =
  | { type: "run.start"; runId: string; at: string; task: string; cwd: string; stages: string[] }
  // P8 W1-B1: approval prompts/decisions stream alongside tool events.
  | { type: "approval.requested"; runId: string; at: string; tool: string; summary: string; reason: string }
  | { type: "approval.decided"; runId: string; at: string; tool: string; summary: string; reason: string; decision: string; via?: string }
  | { type: "step.tool"; runId: string; at: string; stage: string; step: number; tool: string; status: "done" | "error" }
  | { type: "step.edit"; runId: string; at: string; stage: string; step: number; tool: string; files: string[] }
  | {
      type: "step.done"; runId: string; at: string; stage: string; model: string; host?: string;
      status: "done" | "degraded" | "failed"; ms: number; tokensIn: number; tokensOut: number; costUsd: number;
    }
  | {
      type: "run.end"; runId: string; at: string; status: "completed" | "failed"; exit: number; ms: number;
      tokensIn: number; tokensOut: number; costUsd: number; filesWritten: string[]; error?: string;
    };

/**
 * Tool/edit events as the agent loop emits them (runner stamps
 * runId/stage). `observation` is INTERNAL (P11.2 residual): the
 * runner records it into the session tool-call log and strips it
 * before forwarding to the public NDJSON stream, whose v1 schema
 * above is unchanged — tool-result text never widens that surface.
 */
export type AgentRunEvent =
  | { type: "step.tool"; step: number; tool: string; status: "done" | "error"; observation?: string }
  | { type: "step.edit"; step: number; tool: string; files: string[] };

/** One executed tool call as recorded on a session turn (P11.2). */
export interface CollectedToolCall {
  tool: string;
  status: "done" | "error";
  files?: string[];
  observation?: string;
}

/**
 * Fold one agent-loop event into a turn's tool-call log: step.tool
 * appends, step.edit merges its files into the call that produced
 * them. Single source for the pipeline runner and CLI/TUI chat
 * turns so every surface records the same shape. Sanitizing,
 * redaction and caps happen at record time (session.ts).
 */
export function collectToolCallEvent(list: CollectedToolCall[], e: AgentRunEvent): void {
  if (e.type === "step.tool") {
    list.push({ tool: e.tool, status: e.status, ...(e.observation ? { observation: e.observation } : {}) });
  } else {
    const last = list[list.length - 1];
    if (last && last.tool === e.tool) last.files = [...(last.files ?? []), ...e.files];
  }
}

export interface RunEventSink {
  emit(event: RunEvent): void;
  /** Totals accumulated from step.done events (for run.end on failure paths). */
  totals(): { tokensIn: number; tokensOut: number; costUsd: number };
}

/**
 * NDJSON sink: writes one compact JSON line per event. Totals are
 * accumulated from step.done so the CLI can stamp an honest run.end
 * even when the runner throws mid-stage.
 */
export function createRunEventSink(write: (line: string) => void): RunEventSink {
  let tokensIn = 0;
  let tokensOut = 0;
  let costUsd = 0;
  return {
    emit(event) {
      if (event.type === "step.done") {
        tokensIn += event.tokensIn;
        tokensOut += event.tokensOut;
        costUsd += event.costUsd;
      }
      write(JSON.stringify(event));
    },
    totals: () => ({ tokensIn, tokensOut, costUsd }),
  };
}

export function newRunId(): string {
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
