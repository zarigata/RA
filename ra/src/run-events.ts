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

import { redact } from "../../anubis/src/redact.ts";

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
  // W1-m entry bounds (PROVISIONAL): junk events/lists drop, growth
  // caps at the same record caps sanitizeToolCalls enforces, so a
  // hostile or runaway emitter cannot grow memory unbounded before
  // record time. Normal agent-loop events are byte-identical.
  if (!Array.isArray(list) || !e || typeof e !== "object") return;
  let type: unknown, tool: unknown, status: unknown, observation: unknown, files: unknown;
  try {
    type = e.type; tool = e.tool;
    status = (e as { status?: unknown }).status;
    observation = (e as { observation?: unknown }).observation;
    files = (e as { files?: unknown }).files;
  } catch { return; }
  if (typeof tool !== "string" || !tool) return;
  if (type === "step.tool") {
    if (status !== "done" && status !== "error") return;
    if (list.length >= SESSION_TOOL_CALLS_MAX) return;
    list.push({ tool, status, ...(typeof observation === "string" && observation ? { observation } : {}) });
  } else if (type === "step.edit") {
    if (!Array.isArray(files)) return;
    const last = list[list.length - 1];
    if (last && last.tool === tool) {
      const merged = [...(last.files ?? [])];
      try {
        for (const f of files) {
          if (merged.length >= SESSION_TOOL_FILES_MAX) break;
          if (typeof f === "string" && f) merged.push(f);
        }
      } catch { /* unreadable tail drops; collected prefix stands */ }
      last.files = merged;
    }
  }
}

/** PROVISIONAL caps (director may retune): bound recorded growth. */
export const SESSION_TOOL_CALLS_MAX = 64;
export const SESSION_TOOL_OBSERVATION_MAX = 2000;
export const SESSION_TOOL_FILES_MAX = 32;

const TOOL_NAME_RE = /^[a-z][a-z0-9_-]{0,63}$/i;

/**
 * Validate + bound untrusted tool-call records (disk, import, caller,
 * workflow step outputs). Malformed entries drop by shape, never
 * coerce; observations are redacted here so no path can persist a
 * secret-shaped note. Single source — session.ts re-exports it.
 */
const FILE_CONTROL_RE = /[\u0000-\u001f\u007f]/;
// PROVISIONAL scan bound: hostile files arrays are not walked whole
// to fill a 32-entry cap.
const SESSION_TOOL_FILES_SCAN_MAX = SESSION_TOOL_FILES_MAX * 16;

export function sanitizeToolCalls(raw: unknown): CollectedToolCall[] {
  if (!Array.isArray(raw)) return [];
  const out: CollectedToolCall[] = [];
  let entries: unknown[];
  try { entries = raw.slice(0, SESSION_TOOL_CALLS_MAX); } catch { return []; }
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    // W1-m entry bounds: unreadable entries (throwing getters/
    // proxies) drop by shape like any malformed entry — this seam
    // never raw-throws into session/record paths.
    let tool: unknown, status: unknown, rawFiles: unknown, rawObservation: unknown;
    try {
      const e = entry as Record<string, unknown>;
      tool = e.tool; status = e.status; rawFiles = e.files; rawObservation = e.observation;
    } catch { continue; }
    if (typeof tool !== "string" || !TOOL_NAME_RE.test(tool)) continue;
    if (status !== "done" && status !== "error") continue;
    const files: string[] = [];
    if (Array.isArray(rawFiles)) {
      try {
        let scanned = 0;
        for (const f of rawFiles) {
          if (files.length >= SESSION_TOOL_FILES_MAX || scanned++ >= SESSION_TOOL_FILES_SCAN_MAX) break;
          if (typeof f === "string" && f.length > 0 && f.length <= 512 && !FILE_CONTROL_RE.test(f)) files.push(f);
        }
      } catch { /* unreadable tail drops; collected prefix stands */ }
    }
    let observation: string | undefined;
    if (typeof rawObservation === "string" && rawObservation) {
      const safe = redact(rawObservation).text.replace(/__VIBEGUARD_\d+__/g, "[redacted]");
      observation = safe.length > SESSION_TOOL_OBSERVATION_MAX
        ? `${safe.slice(0, SESSION_TOOL_OBSERVATION_MAX)}…[truncated at ${SESSION_TOOL_OBSERVATION_MAX} chars]`
        : safe;
    }
    out.push({
      tool: tool.toLowerCase(),
      status,
      ...(files.length ? { files } : {}),
      ...(observation ? { observation } : {}),
    });
  }
  return out;
}

/**
 * Salvage executed tool calls a failing run attached to its error
 * (P11.2 residual: slash-command / MoA wrappers collect via onEvent
 * and ride the throw, like the Legion lead). Sanitized here so no
 * caller can persist a hostile/secret-bearing shape; undefined when
 * the error carries none — never invented.
 */
export function toolCallsFromError(e: unknown): CollectedToolCall[] | undefined {
  let raw: unknown;
  try { raw = (e as { toolCalls?: unknown } | null)?.toolCalls; } catch { return undefined; }
  const clean = sanitizeToolCalls(raw);
  return clean.length ? clean : undefined;
}

/** Attach collected calls to a thrown error for salvage upstream. */
export function attachToolCalls(e: unknown, calls: CollectedToolCall[]): void {
  // Best-effort salvage: a frozen/proxy error or junk calls must
  // never replace the original throw with a raw TypeError here.
  if (!Array.isArray(calls) || !calls.length || !e || typeof e !== "object") return;
  try { (e as { toolCalls?: CollectedToolCall[] }).toolCalls = calls; } catch { /* salvage drops */ }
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
  if (typeof write !== "function") {
    throw new Error("Invalid run-event sink: write must be a function");
  }
  let tokensIn = 0;
  let tokensOut = 0;
  let costUsd = 0;
  // Totals are the honest currency for run.end: only finite,
  // non-negative spend accumulates — a NaN/Infinity/negative
  // provider figure can never poison every later total.
  const spend = (v: unknown): number =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
  return {
    emit(event) {
      if (!event || typeof event !== "object" || typeof event.type !== "string") return;
      if (event.type === "step.done") {
        tokensIn += spend(event.tokensIn);
        tokensOut += spend(event.tokensOut);
        costUsd += spend(event.costUsd);
      }
      let line: string;
      try { line = JSON.stringify(event); } catch { return; }
      write(line);
    },
    totals: () => ({ tokensIn, tokensOut, costUsd }),
  };
}

export function newRunId(): string {
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
