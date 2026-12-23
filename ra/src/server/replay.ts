// Session replay + time-travel debugging — reconstruct a session's message
// timeline and step through it.

import { loadSession, snapshotSessionMessages, type Session, type Message } from "./session.ts";
import { safeGet } from "../../../anubis/src/truncate.ts";

// Core hostile-shape bounds (W1-m residual, 2026-12-23; PROVISIONAL
// deny/default): replay cores read session.messages/entries directly,
// so null sessions and throwing getters crashed raw, a negative index
// sliced from the end (nearly the whole timeline), and a non-function
// or throwing predicate crashed findStep (all proven live). Invalid
// entries are dropped, invalid/negative index = no steps, a throwing
// predicate is a non-match for that step; normal timelines identical.
function msgs(session: Session): Message[] {
  return snapshotSessionMessages(safeGet(session, "messages"));
}
function stepCount(index: number | undefined, total: number): number {
  if (index === undefined) return total;
  if (typeof index !== "number" || !Number.isFinite(index)) return 0;
  return Math.max(0, Math.min(Math.floor(index) + 1, total));
}

export interface ReplayStep {
  index: number;
  role: Message["role"];
  content: string;
  ts: number;
}

/** Flatten a session's messages into an ordered, indexed timeline. */
export function replayTimeline(session: Session): ReplayStep[] {
  return msgs(session).map((m, i) => ({ index: i, role: m.role, content: m.content, ts: m.ts }));
}

/** Return the state of the session up to (and including) a given step index. */
export function replayUpTo(session: Session, index: number): Message[] {
  const all = msgs(session);
  return all.slice(0, stepCount(index, all.length));
}

/** Reconstruct the conversation as a transcript up to a step index. */
export function replayTranscript(session: Session, index?: number): string {
  const all = msgs(session);
  return all.slice(0, stepCount(index, all.length)).map((m) => `[${m.role}] ${m.content}`).join("\n");
}

/** Find the first message matching a predicate (for time-travel to a decision). */
export function findStep(session: Session, predicate: (m: Message) => boolean): number {
  if (typeof predicate !== "function") return -1;
  const all = msgs(session);
  for (let i = 0; i < all.length; i++) {
    try { if (predicate(all[i]!)) return i; } catch { /* non-match */ }
  }
  return -1;
}

/** Load a session and return its replay timeline. */
export function loadReplay(cwd: string): ReplayStep[] {
  return replayTimeline(loadSession(typeof cwd === "string" ? cwd : ""));
}
