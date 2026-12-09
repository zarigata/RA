// Subagent steering (P8 W1-M8): a file mailbox per session/run.
// The TUI (/steer) or CLI (ra legion steer) appends a steering note;
// the running agent drains its inbox between turns and the note
// joins the conversation labelled as user steering. Finished
// subagents resume by re-spawning with their prior output as
// context (resumeSubagentTask builds that prompt).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { RA_GLOBAL } from "../../anubis/src/config.ts";

export interface SteerNote {
  text: string;
  from: string;
  ts: number;
}

function steerPath(key: string): string {
  return join(RA_GLOBAL, "steer", `${key.replace(/[^a-zA-Z0-9._-]/g, "_")}.jsonl`);
}

export function sendSteer(key: string, text: string, from = "user"): SteerNote {
  const note: SteerNote = { text, from, ts: Date.now() };
  const p = steerPath(key);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify(note)}\n`, { flag: "a" });
  return note;
}

/** Drain queued steering notes for a run (each note delivered once). */
export function drainSteer(key: string): string[] {
  const p = steerPath(key);
  if (!existsSync(p)) return [];
  let notes: SteerNote[] = [];
  try {
    notes = readFileSync(p, "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as SteerNote);
  } catch {
    return [];
  }
  writeFileSync(p, "", "utf-8");
  return notes.map((n) => n.text);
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
