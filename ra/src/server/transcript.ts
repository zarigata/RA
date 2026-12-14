// Session transcript view-model for the Board (P9 queue: transcript
// viewer). Pure shaping of a persisted Session into what the web UI
// may show: secrets redacted (vibeguard, same as session export),
// sizes capped with the caps LABELLED in the payload — a truncated
// or omitted message is never silently presented as the whole
// record (P7: evidence before confidence, no simulated metrics).
// Every count here is computed from the real session file.

import { redact } from "../../../anubis/src/redact.ts";
import type { Message, Session } from "./session.ts";
import { countWords, plainMessageLength, plainMessageWhen, plainProjectLabel, plainWhen } from "./plain-words.ts";

/** Newest messages kept in one transcript payload. */
export const TRANSCRIPT_MESSAGE_CAP = 200;
/** Per-message character cap (content beyond this is labelled). */
export const TRANSCRIPT_CHAR_CAP = 20_000;
/** Total content budget across the payload; oldest drop first. */
export const TRANSCRIPT_TOTAL_CHAR_CAP = 400_000;
/** Session-list preview length (first user words). */
export const SESSION_PREVIEW_CHARS = 120;

export type TranscriptRole = Message["role"];

/** Plain words for starter mode; advanced keeps the raw role name. */
export function plainRole(role: TranscriptRole): string {
  switch (role) {
    case "user":
      return "You";
    case "assistant":
      return "RA";
    case "system":
      return "Setup note";
  }
}

export interface TranscriptMessage {
  /** Index in the original session (stable across caps). */
  index: number;
  role: TranscriptRole;
  plainRole: string;
  ts: number;
  /** Starter message-head time words, e.g. "yesterday at 2:32 pm". */
  plainWhen: string;
  /** Original content length before redaction/capping (advanced). */
  chars: number;
  /** Real word count of the original content. */
  words: number;
  /** Starter message-head length words, e.g. "42 words". */
  plainLength: string;
  /** Redacted content, capped at TRANSCRIPT_CHAR_CAP. */
  content: string;
  /** True when content was cut at the per-message cap. */
  truncated: boolean;
  /** Secrets redacted out of this message. */
  redactions: number;
}

export interface Transcript {
  id: string;
  /** Raw project path — advanced mode only; starter uses projectLabel. */
  cwd: string;
  /** Starter plain-words project label, e.g. "in bakery". */
  projectLabel: string;
  /** Starter date words, e.g. "yesterday" (against build time). */
  whenWords: string;
  created: number;
  updated: number | null;
  model: string | null;
  /** Messages in the session file (before caps). */
  messageCount: number;
  /** Older messages dropped by the caps (0 when whole). */
  omittedMessages: number;
  /** Role counts across the WHOLE session, not just the payload. */
  counts: Record<TranscriptRole, number>;
  /** Total original characters across the whole session. */
  totalChars: number;
  /** Secrets redacted across the payload shown. */
  redactions: number;
  firstTs: number | null;
  lastTs: number | null;
  messages: TranscriptMessage[];
}

function shapeMessage(m: Message, index: number, now: number): TranscriptMessage {
  const { text, count } = redact(m.content);
  const truncated = text.length > TRANSCRIPT_CHAR_CAP;
  return {
    index,
    role: m.role,
    plainRole: plainRole(m.role),
    ts: m.ts,
    plainWhen: plainMessageWhen(m.ts, now),
    chars: m.content.length,
    words: countWords(m.content),
    plainLength: plainMessageLength(countWords(m.content)),
    content: truncated ? text.slice(0, TRANSCRIPT_CHAR_CAP) : text,
    truncated,
    redactions: count,
  };
}

/**
 * Shape a session for the Board transcript viewer. Caps keep the
 * NEWEST messages (the end of the conversation is what a reader
 * returning to it needs first); whatever was dropped is counted in
 * `omittedMessages` so the UI can say so plainly.
 */
export function buildTranscript(session: Session, now: number = Date.now()): Transcript {
  const all = session.messages;
  const counts: Record<TranscriptRole, number> = { user: 0, assistant: 0, system: 0 };
  let totalChars = 0;
  for (const m of all) {
    counts[m.role]++;
    totalChars += m.content.length;
  }

  // Walk newest-first until either cap binds, then restore order.
  const kept: TranscriptMessage[] = [];
  let budget = TRANSCRIPT_TOTAL_CHAR_CAP;
  for (let i = all.length - 1; i >= 0 && kept.length < TRANSCRIPT_MESSAGE_CAP; i--) {
    const shaped = shapeMessage(all[i]!, i, now);
    if (kept.length > 0 && shaped.content.length > budget) break;
    budget -= shaped.content.length;
    kept.push(shaped);
  }
  kept.reverse();

  return {
    id: session.id,
    cwd: session.cwd,
    projectLabel: plainProjectLabel(session.cwd),
    whenWords: plainWhen(session.updated ?? session.created, now),
    created: session.created,
    updated: session.updated ?? null,
    model: session.modelOverride ?? null,
    messageCount: all.length,
    omittedMessages: all.length - kept.length,
    counts,
    totalChars,
    redactions: kept.reduce((n, m) => n + m.redactions, 0),
    firstTs: all.length ? all[0]!.ts : null,
    lastTs: all.length ? all[all.length - 1]!.ts : null,
    messages: kept,
  };
}

/**
 * One-line preview for session lists: the first thing the user
 * asked (falling back to the first message), redacted, whitespace
 * collapsed, capped. Empty session → "" (the UI teaches instead).
 */
export function sessionPreview(session: Pick<Session, "messages">): string {
  const first = session.messages.find((m) => m.role === "user") ?? session.messages[0];
  if (!first) return "";
  const flat = redact(first.content).text.replace(/\s+/g, " ").trim();
  if (flat.length <= SESSION_PREVIEW_CHARS) return flat;
  return `${flat.slice(0, SESSION_PREVIEW_CHARS - 1).trimEnd()}…`;
}
