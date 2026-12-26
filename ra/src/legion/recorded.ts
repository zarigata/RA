// Recorded LLM lane (P4.11 pilot). When no model endpoint is reachable,
// the Legion pilot runs its LLM subagents on a recorded lane: a
// deterministic stand-in that does the task's real file work from a
// template and accounts tokens honestly (chars/4 over the actual
// prompt it received, plus its actual output). It proves scheduling,
// budgets, claims, caching, and tool-first routing — it does NOT
// prove live-model quality or wall-clock, and every report that uses
// it must say so.

import { estimateCost } from "../../../anubis/src/cost.ts";
import type { LlmRunner } from "./types.ts";

// W1-m entry bounds (loop 0616Z, PROVISIONAL): probe pre-fix found
// recordedLlmLane raw-throwing TypeErrors on null opts/input and
// Symbol title/model, echoing throwing getters, accepting a
// non-function handler (raw throw at call time), a handler returning
// a number (text=42, tokensOut=NaN — dishonest accounting), and
// baseLatencyMs NaN/2^40 silently collapsing to a 1ms timer
// (TimeoutOverflow/NaN warnings) so the stated latency model lied.
// Now opts/handlers are snapshotted + validated by name at
// construction, the runner input is validated before any handler
// runs, handler output must be a bounded string, and the simulated
// wait is capped. Hostile values are never stringified. Sane
// inputs (pilot/proof/run-cli shapes) unchanged.
export const RECORDED_LATENCY_MAX_MS = 60_000;
export const RECORDED_HANDLERS_MAX = 1024;
export const RECORDED_PREFIX_MAX = 512;
export const RECORDED_ID_MAX = 512;
export const RECORDED_TITLE_MAX = 8192;
export const RECORDED_MODEL_MAX = 512;
export const RECORDED_PATH_MAX = 4096;
export const RECORDED_TEXT_MAX = 8_000_000;

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function readField(obj: Record<string, unknown>, key: string, where: string): unknown {
  try {
    return obj[key];
  } catch {
    throw new Error(`${where}: ${key} could not be read`);
  }
}

function boundName(value: unknown, key: string, max: number, where: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max
      || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`${where}: ${key} must be a non-empty string of at most ${max} chars without control characters`);
  }
  return value;
}

function boundText(value: unknown, key: string, where: string): string {
  if (typeof value !== "string" || value.length > RECORDED_TEXT_MAX) {
    throw new Error(`${where}: ${key} must be a string of at most ${RECORDED_TEXT_MAX} chars`);
  }
  return value;
}

export interface RecordedLaneOptions {
  /** Task-id prefix → handler producing the lane's output text. */
  handlers?: Record<string, (prompt: string, cwd: string) => Promise<string> | string>;
  /** Simulated per-call latency base (ms). Stated in pilot reports. */
  baseLatencyMs?: number;
}

export function recordedLlmLane(opts: RecordedLaneOptions = {}): LlmRunner {
  const where = "recordedLlmLane";
  if (!isPlainRecord(opts)) throw new Error(`${where}: opts must be an object`);
  const rawBase = readField(opts, "baseLatencyMs", where);
  let base = 120;
  if (rawBase !== undefined) {
    if (typeof rawBase !== "number" || !Number.isFinite(rawBase)
        || rawBase < 0 || rawBase > RECORDED_LATENCY_MAX_MS) {
      throw new Error(`${where}: baseLatencyMs must be a finite number between 0 and ${RECORDED_LATENCY_MAX_MS}`);
    }
    base = rawBase;
  }
  const rawHandlers = readField(opts, "handlers", where);
  const handlers: Array<[string, (prompt: string, cwd: string) => Promise<string> | string]> = [];
  if (rawHandlers !== undefined) {
    if (!isPlainRecord(rawHandlers)) throw new Error(`${where}: handlers must be an object`);
    let entries: Array<[string, unknown]>;
    try {
      entries = Object.entries(rawHandlers);
    } catch {
      throw new Error(`${where}: handlers could not be read`);
    }
    if (entries.length > RECORDED_HANDLERS_MAX) {
      throw new Error(`${where}: handlers must have at most ${RECORDED_HANDLERS_MAX} entries`);
    }
    for (const [prefix, handler] of entries) {
      if (prefix.length > RECORDED_PREFIX_MAX || /[\u0000-\u001f\u007f]/.test(prefix)) {
        throw new Error(`${where}: handlers key must be a string of at most ${RECORDED_PREFIX_MAX} chars without control characters`);
      }
      if (typeof handler !== "function") {
        throw new Error(`${where}: handlers[${JSON.stringify(prefix)}] must be a function`);
      }
      handlers.push([prefix, handler as (prompt: string, cwd: string) => Promise<string> | string]);
    }
  }
  return async (input) => {
    const at = "recordedLlmLane runner";
    if (!isPlainRecord(input)) throw new Error(`${at}: input must be an object`);
    const task = readField(input, "task", at);
    if (!isPlainRecord(task)) throw new Error(`${at}: task must be an object`);
    const taskId = boundName(readField(task, "id", at), "task.id", RECORDED_ID_MAX, at);
    const rawTitle = readField(task, "title", at);
    if (typeof rawTitle !== "string" || rawTitle.length > RECORDED_TITLE_MAX
        || /[\u0000-\u001f\u007f]/.test(rawTitle)) {
      throw new Error(`${at}: task.title must be a string of at most ${RECORDED_TITLE_MAX} chars without control characters`);
    }
    const title = rawTitle;
    const model = boundName(readField(input, "model", at), "model", RECORDED_MODEL_MAX, at);
    const prompt = boundText(readField(input, "prompt", at), "prompt", at);
    const cwd = boundName(readField(input, "cwd", at), "cwd", RECORDED_PATH_MAX, at);
    const handler = handlers.find(([prefix]) => taskId.startsWith(prefix))?.[1];
    const rawText = handler
      ? await handler(prompt, cwd)
      : `Recorded lane completed "${title}" from a ${prompt.length}-char scoped packet.`;
    const text = boundText(rawText, "handler result", at);
    const tokensIn = Math.ceil(prompt.length / 4);
    const tokensOut = Math.ceil(text.length / 4);
    // Deterministic latency model: base + output size, capped so a
    // huge recorded output cannot park the pilot. Labelled as a
    // model wherever pilot numbers are published.
    const waitMs = Math.min(RECORDED_LATENCY_MAX_MS, base + Math.ceil(tokensOut / 20));
    await new Promise((r) => setTimeout(r, waitMs));
    return { text, tokensIn, tokensOut, costUsd: estimateCost(model, tokensIn, tokensOut) };
  };
}
