// Subagent steering (P8 W1-M8): a file mailbox per session/run.
// The TUI (/steer) or CLI (ra legion steer) appends a steering note;
// the running agent drains its inbox between turns and the note
// joins the conversation labelled as user steering. Finished
// subagents resume by re-spawning with their prior output as
// context (resumeSubagentTask builds that prompt).

import { mkdirSync, writeFileSync } from "node:fs";
import { readTextFileTail } from "./server/bounded-json.ts";
import { dirname, join } from "node:path";
import { RA_GLOBAL } from "../../anubis/src/config.ts";
import { normalizeSteerer } from "./shared-surface.ts";

/** Mailbox drain cap (W1-m, PROVISIONAL): newest notes win. */
export const STEER_READ_CAP_BYTES = 1024 * 1024;

export interface SteerNote {
  text: string;
  from: string;
  ts: number;
}

function steerPath(key: string): string {
  return join(RA_GLOBAL, "steer", `${key.replace(/[^a-zA-Z0-9._-]/g, "_")}.jsonl`);
}

export function sendSteer(key: string, text: string, from = "user"): SteerNote {
  // Attribution is normalised at the door (ROADMAP 506): control
  // chars/label brackets stripped, capped, reserved service/system
  // names refused — a steerer can never impersonate the service
  // identity or break out of the [steering from …] label. The
  // legacy local default "user" stays valid here; shared-surface
  // runs additionally require a named human (shared-surface.ts).
  const note: SteerNote = { text, from: normalizeSteerer(from), ts: Date.now() };
  const p = steerPath(key);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify(note)}\n`, { flag: "a" });
  return note;
}

/**
 * Drain queued steering notes with attribution preserved (each
 * note delivered once). Malformed lines are dropped individually —
 * one corrupt line never silently eats the other steerers' notes.
 * A note whose `from` cannot be normalised (empty/reserved) is
 * dropped rather than re-attributed to someone else.
 */
export function drainSteerNotes(key: string): SteerNote[] {
  const p = steerPath(key);
  // Stat-first tail read (W1-m): a huge/hostile mailbox was read
  // whole between agent turns; a fifo blocked the loop. Oversize
  // drains the newest tail and names the drop (oldest notes lost).
  const bounded = readTextFileTail(p, STEER_READ_CAP_BYTES);
  if (!bounded.ok) return [];
  if (bounded.truncated) console.warn(`steer: ${p} is ${bounded.size} bytes, over the ${STEER_READ_CAP_BYTES}-byte drain cap — oldest queued notes dropped, newest delivered.`);
  const lines = bounded.text.split("\n").filter(Boolean);
  writeFileSync(p, "", "utf-8");
  const notes: SteerNote[] = [];
  for (const line of lines) {
    try {
      const raw = JSON.parse(line) as Partial<SteerNote>;
      if (typeof raw.text !== "string") continue;
      notes.push({
        text: raw.text,
        from: normalizeSteerer(raw.from ?? "user"),
        ts: typeof raw.ts === "number" && Number.isFinite(raw.ts) ? raw.ts : 0,
      });
    } catch {
      continue;
    }
  }
  return notes;
}

/** Drain queued steering notes for a run (each note delivered once). */
export function drainSteer(key: string): string[] {
  return drainSteerNotes(key).map((n) => n.text);
}

/** Build the resume prompt for a finished subagent (context preserved). */
export function resumeSubagentTask(role: string, originalTask: string, priorOutput: string, followUp: string): string {
  return [
    `You previously worked as the ${role} subagent on: ${originalTask}`,
    "",
    "Your prior result:",
    priorOutput.slice(0, 6000),
    "",
    `Follow-up from the lead: ${followUp}`,
    "",
    "Continue from your prior work — do not redo finished steps. Verify against actual files before claiming anything.",
  ].join("\n");
}
