// Session transcript view-model for the Board (P9 queue: transcript
// viewer). Pure shaping of a persisted Session into what the web UI
// may show: secrets redacted (vibeguard, same as session export),
// sizes capped with the caps LABELLED in the payload — a truncated
// or omitted message is never silently presented as the whole
// record (P7: evidence before confidence, no simulated metrics).
// Every count here is computed from the real session file.

import { redact } from "../../../anubis/src/redact.ts";
import { safeGet } from "../../../anubis/src/truncate.ts";
import { BRAND } from "../brand.ts";
import { sanitizeModelAttribution } from "../model-attribution.ts";
import { saneEpochMs } from "./bounded-json.ts";
import {
  previewFromMessages, SESSION_CORE_MESSAGES_MAX, SESSION_PREVIEW_CHARS, snapshotMessage,
  type Message, type Session,
} from "./session.ts";
import { countWords, plainMessageLength, plainMessageWhen, plainProjectLabel, plainWhen } from "./plain-words.ts";

/** Newest messages kept in one transcript payload. */
export const TRANSCRIPT_MESSAGE_CAP = 200;
/** Per-message character cap (content beyond this is labelled). */
export const TRANSCRIPT_CHAR_CAP = 20_000;
/** Total content budget across the payload; oldest drop first. */
export const TRANSCRIPT_TOTAL_CHAR_CAP = 400_000;
export { SESSION_PREVIEW_CHARS };

/** Entry hostile-shape bounds (W1-m residual, 2026-12-23;
 *  PROVISIONAL deny/default): the session comes off disk (or an
 *  injected finder), so null/junk sessions, non-array messages,
 *  null/numeric-content entries and throwing getters crashed
 *  buildTranscript/sessionPreview raw, junk roles polluted counts
 *  (NaN) with plainRole undefined, and numeric/1 MB id/cwd/model
 *  fields leaked whole (all proven live). Fields are snapshotted
 *  via safeGet, entries via snapshotMessage (invalid dropped,
 *  model/ts sanitised), scan capped like the session core;
 *  normal sessions shape byte-identically. */
export const TRANSCRIPT_ID_CAP = 512;
export const TRANSCRIPT_CWD_CAP = 4096;
function cappedStr(v: unknown, cap: number): string {
  return typeof v === "string" ? v.slice(0, cap) : "";
}

export type TranscriptRole = Message["role"];

/** Plain words for starter mode; advanced keeps the raw role name. */
export function plainRole(role: TranscriptRole): string {
  switch (role) {
    case "user":
      return "You";
    case "assistant":
      return BRAND.proseName;
    case "system":
    default:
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
  /** Model that produced this message, when stamped (advanced data;
   *  absent = unattributed, never inferred from the session model). */
  model?: string;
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
  const words = countWords(m.content);
  return {
    index,
    role: m.role,
    plainRole: plainRole(m.role),
    ts: m.ts,
    plainWhen: plainMessageWhen(m.ts, now),
    chars: m.content.length,
    words,
    plainLength: plainMessageLength(words),
    content: truncated ? text.slice(0, TRANSCRIPT_CHAR_CAP) : text,
    truncated,
    redactions: count,
    ...(m.model ? { model: m.model } : {}),
  };
}

/**
 * Shape a session for the Board transcript viewer. Caps keep the
 * NEWEST messages (the end of the conversation is what a reader
 * returning to it needs first); whatever was dropped is counted in
 * `omittedMessages` so the UI can say so plainly.
 */
export function buildTranscript(session: Session, now: number = Date.now()): Transcript {
  const at = typeof now === "number" && Number.isFinite(now) ? now : Date.now();
  const rawMsgs = safeGet(session, "messages");
  let scanned: unknown[] = [];
  try { scanned = Array.isArray(rawMsgs) ? rawMsgs.slice(0, SESSION_CORE_MESSAGES_MAX) : []; } catch { scanned = []; }
  const all: { m: Message; index: number }[] = [];
  for (let i = 0; i < scanned.length; i++) {
    const snap = snapshotMessage(scanned[i]);
    if (snap) all.push({ m: snap, index: i });
  }
  const counts: Record<TranscriptRole, number> = { user: 0, assistant: 0, system: 0 };
  let totalChars = 0;
  for (const { m } of all) {
    counts[m.role]++;
    totalChars += m.content.length;
  }

  // Walk newest-first until either cap binds, then restore order.
  const kept: TranscriptMessage[] = [];
  let budget = TRANSCRIPT_TOTAL_CHAR_CAP;
  for (let i = all.length - 1; i >= 0 && kept.length < TRANSCRIPT_MESSAGE_CAP; i--) {
    const shaped = shapeMessage(all[i]!.m, all[i]!.index, at);
    if (kept.length > 0 && shaped.content.length > budget) break;
    budget -= shaped.content.length;
    kept.push(shaped);
  }
  kept.reverse();

  const created = saneEpochMs(safeGet(session, "created")) ?? 0;
  const updated = saneEpochMs(safeGet(session, "updated")) ?? null;
  const cwd = cappedStr(safeGet(session, "cwd"), TRANSCRIPT_CWD_CAP);
  return {
    id: cappedStr(safeGet(session, "id"), TRANSCRIPT_ID_CAP),
    cwd,
    projectLabel: plainProjectLabel(cwd),
    whenWords: plainWhen(updated ?? created, at),
    created,
    updated,
    model: sanitizeModelAttribution(safeGet(session, "modelOverride")) ?? null,
    messageCount: all.length,
    omittedMessages: all.length - kept.length,
    counts,
    totalChars,
    redactions: kept.reduce((n, m) => n + m.redactions, 0),
    firstTs: all.length ? all[0]!.m.ts : null,
    lastTs: all.length ? all[all.length - 1]!.m.ts : null,
    messages: kept,
  };
}

/**
 * One-line preview for session lists: the first thing the user
 * asked (falling back to the first message), redacted, whitespace
 * collapsed, capped. Empty session → "" (the UI teaches instead).
 */
export function sessionPreview(session: Pick<Session, "messages">): string {
  const msgs = safeGet(session, "messages");
  return previewFromMessages(Array.isArray(msgs) ? msgs : []);
}
