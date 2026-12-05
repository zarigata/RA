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

export interface RecordedLaneOptions {
  /** Task-id prefix → handler producing the lane's output text. */
  handlers?: Record<string, (prompt: string, cwd: string) => Promise<string> | string>;
  /** Simulated per-call latency base (ms). Stated in pilot reports. */
  baseLatencyMs?: number;
}

export function recordedLlmLane(opts: RecordedLaneOptions = {}): LlmRunner {
  const base = opts.baseLatencyMs ?? 120;
  return async ({ task, model, prompt, cwd }) => {
    const handler = Object.entries(opts.handlers ?? {}).find(([prefix]) => task.id.startsWith(prefix))?.[1];
    const text = handler
      ? await handler(prompt, cwd)
      : `Recorded lane completed "${task.title}" from a ${prompt.length}-char scoped packet.`;
    const tokensIn = Math.ceil(prompt.length / 4);
    const tokensOut = Math.ceil(text.length / 4);
    // Deterministic latency model: base + output size. Labelled as a
    // model wherever pilot numbers are published.
    await new Promise((r) => setTimeout(r, base + Math.ceil(tokensOut / 20)));
    return { text, tokensIn, tokensOut, costUsd: estimateCost(model, tokensIn, tokensOut) };
  };
}
