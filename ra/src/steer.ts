// Subagent steering (P8 W1-M8): a file mailbox per session/run.
// The TUI (/steer) or CLI (ra legion steer) appends a steering note;
// the running agent drains its inbox between turns and the note
// joins the conversation labelled as user steering. Finished
// subagents resume by re-spawning with their prior output as
// context (resumeSubagentTask builds that prompt).

import { mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { readTextFileTail } from "./server/bounded-json.ts";
import { dirname, join } from "node:path";
import { RA_GLOBAL } from "../../anubis/src/config.ts";
import { normalizeSteerer } from "./shared-surface.ts";

/** Mailbox drain cap (W1-m, PROVISIONAL): newest notes win. */
export const STEER_READ_CAP_BYTES = 1024 * 1024;
/** Append-store residual 3 (2026-12-26, PROVISIONAL): sendSteer
 *  appended via flag:"a" (missed by the appendFileSync audit), so a
 *  mailbox nobody drains (dead run) grew forever past the drain cap
 *  — proven live at 3.0 MB, drain seeing only the newest tail.
 *  Past this trigger the mailbox compacts to the reader-visible
 *  tail before the new note lands; notes beyond the tail were
 *  already invisible to drain, so nothing readable is lost. */
export const STEER_COMPACT_BYTES = 2 * STEER_READ_CAP_BYTES;
/** Entry bounds (W1-m, PROVISIONAL): a steering note is an
 * instruction injected mid-run, so junk/oversize is refused or
 * dropped by name — never silently truncated into a different
 * instruction, never unbounded into the conversation. */
export const STEER_KEY_MAX_CHARS = 256;
export const STEER_TEXT_MAX_CHARS = 16_000;
export const STEER_NOTE_CAP = 100;
/** Drain timestamps outside [0, 2100-01-01] read as unknown (0). */
const STEER_TS_MAX = 4_102_444_800_000;

export interface SteerNote {
  text: string;
  from: string;
  ts: number;
}

function typeName(v: unknown): string {
  return v === null ? "null" : typeof v;
}

/** Valid mailbox key or null: non-string/empty/oversize keys never
 * reach the filesystem (empty used to share one `.jsonl` mailbox
 * across every caller; huge raw-threw ENAMETOOLONG echoing the
 * full home path). Sanitising itself is unchanged. */
function steerKey(key: unknown): string | null {
  if (typeof key !== "string" || !key || key.length > STEER_KEY_MAX_CHARS) return null;
  return key.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function steerPath(key: string): string {
  return join(RA_GLOBAL, "steer", `${key}.jsonl`);
}

export function sendSteer(key: string, text: string, from = "user"): SteerNote {
  const safeKey = steerKey(key);
  if (safeKey === null) {
    throw new Error(
      `steer: mailbox key must be a non-empty string of at most ${STEER_KEY_MAX_CHARS} chars, got ${typeof key === "string" ? `${key.length} chars` : typeName(key)}`,
    );
  }
  if (typeof text !== "string" || !text.trim()) {
    throw new Error(`steer: note text must be a non-empty string, got ${typeof text === "string" ? "empty" : typeName(text)}`);
  }
  if (text.length > STEER_TEXT_MAX_CHARS) {
    throw new Error(
      `steer: note text is ${text.length} chars, over the ${STEER_TEXT_MAX_CHARS}-char cap — refused whole, never truncated into a different instruction`,
    );
  }
  // Attribution is normalised at the door (ROADMAP 506): control
  // chars/label brackets stripped, capped, reserved service/system
  // names refused — a steerer can never impersonate the service
  // identity or break out of the [steering from …] label. The
  // legacy local default "user" stays valid here; shared-surface
  // runs additionally require a named human (shared-surface.ts).
  const note: SteerNote = { text, from: normalizeSteerer(from), ts: Date.now() };
  const p = steerPath(safeKey);
  const line = `${JSON.stringify(note)}\n`;
  try {
    mkdirSync(dirname(p), { recursive: true });
    // Compaction (residual 3): atomic tmp+rename keeping the
    // reader-visible tail + the new note. Any failure falls back
    // to the plain append — a note is never lost to compaction.
    // Under the trigger the append is byte-identical to before.
    let compacted = false;
    try {
      if (statSync(p).size > STEER_COMPACT_BYTES) {
        const tail = readTextFileTail(p, STEER_READ_CAP_BYTES);
        if (tail.ok) {
          const tmp = `${p}.tmp.${process.pid}`;
          try {
            const kept = tail.text && !tail.text.endsWith("\n") ? `${tail.text}\n` : tail.text;
            writeFileSync(tmp, kept + line, "utf-8");
            renameSync(tmp, p);
            compacted = true;
          } catch { try { unlinkSync(tmp); } catch { /* best effort */ } }
        }
      }
    } catch { /* missing/unreadable mailbox: plain append below */ }
    if (!compacted) writeFileSync(p, line, { flag: "a" });
  } catch (e) {
    // Code only: the raw error echoes the full mailbox path.
    const code = (e as { code?: unknown })?.code;
    throw new Error(`steer: could not queue the note (${typeof code === "string" ? code : "write failed"})`);
  }
  return note;
}

/**
 * Drain queued steering notes with attribution preserved (each
 * note delivered once). Malformed lines are dropped individually —
 * one corrupt line never silently eats the other steerers' notes.
 * A note whose `from` cannot be normalised (empty/reserved) is
 * dropped rather than re-attributed to someone else. Poll-path
 * contract: junk keys and unreadable mailboxes drain empty, never
 * throw into the agent loop. Oversize/empty note text and notes
 * past the newest-100 cap are dropped and counted in a warning.
 */
export function drainSteerNotes(key: string): SteerNote[] {
  const safeKey = steerKey(key);
  if (safeKey === null) return [];
  const p = steerPath(safeKey);
  // Stat-first tail read (W1-m): a huge/hostile mailbox was read
  // whole between agent turns; a fifo blocked the loop. Oversize
  // drains the newest tail and names the drop (oldest notes lost).
  const bounded = readTextFileTail(p, STEER_READ_CAP_BYTES);
  if (!bounded.ok) return [];
  if (bounded.truncated) console.warn(`steer: mailbox is ${bounded.size} bytes, over the ${STEER_READ_CAP_BYTES}-byte drain cap — oldest queued notes dropped, newest delivered.`);
  const lines = bounded.text.split("\n").filter(Boolean);
  try {
    writeFileSync(p, "", "utf-8");
  } catch (e) {
    const code = (e as { code?: unknown })?.code;
    console.warn(`steer: could not clear the mailbox after drain (${typeof code === "string" ? code : "write failed"}) — notes may redeliver next poll.`);
  }
  const notes: SteerNote[] = [];
  let dropped = 0;
  for (const line of lines) {
    try {
      const raw = JSON.parse(line) as Partial<SteerNote> | null;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) { dropped++; continue; }
      if (typeof raw.text !== "string" || !raw.text.trim() || raw.text.length > STEER_TEXT_MAX_CHARS) { dropped++; continue; }
      notes.push({
        text: raw.text,
        from: normalizeSteerer(raw.from ?? "user"),
        ts: typeof raw.ts === "number" && Number.isFinite(raw.ts) && raw.ts >= 0 && raw.ts <= STEER_TS_MAX ? raw.ts : 0,
      });
    } catch {
      dropped++;
      continue;
    }
  }
  const kept = notes.length > STEER_NOTE_CAP ? notes.slice(-STEER_NOTE_CAP) : notes;
  const overflow = notes.length - kept.length;
  if (dropped > 0 || overflow > 0) {
    console.warn(`steer: dropped ${dropped + overflow} queued note(s) at drain (${dropped} malformed/oversize, ${overflow} past the newest-${STEER_NOTE_CAP} cap).`);
  }
  return kept;
}

/** Drain queued steering notes for a run (each note delivered once). */
export function drainSteer(key: string): string[] {
  return drainSteerNotes(key).map((n) => n.text);
}

const FORMAT_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;
/** Junk-safe bounded text for the resume prompt: non-strings degrade
 * to "", control/format chars stripped, over-cap named. Normal
 * text under the cap stays byte-identical. */
function boundedText(v: unknown, cap: number): string {
  if (typeof v !== "string") return "";
  const clean = v.replace(FORMAT_CHARS, "");
  return clean.length > cap ? `${clean.slice(0, cap)}… [truncated: ${clean.length} chars exceeds the ${cap}-char cap]` : clean;
}

/** Build the resume prompt for a finished subagent (context preserved). */
export function resumeSubagentTask(role: string, originalTask: string, priorOutput: string, followUp: string): string {
  const safeRole = boundedText(role, 120).replace(/\s+/g, " ").trim() || "agent";
  return [
    `You previously worked as the ${safeRole} subagent on: ${boundedText(originalTask, 16_000)}`,
    "",
    "Your prior result:",
    boundedText(priorOutput, 6000),
    "",
    `Follow-up from the lead: ${boundedText(followUp, 16_000)}`,
    "",
    "Continue from your prior work — do not redo finished steps. Verify against actual files before claiming anything.",
  ].join("\n");
}
