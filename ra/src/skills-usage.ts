// skills-usage.ts — skill usage telemetry (P9 queue). Real counts only
// (P7: no simulated metrics): one append-only JSONL line per actual skill
// invocation — skill name, surface, timestamp. No prompt content, no
// arguments, nothing leaves the machine. Store: ~/.ra/skill-usage.jsonl
// (home via the RA_PLUGIN_HOME seam, same as skills.ts).
//
// Coverage, honestly: "cli" (`ra skills run`), "agent" (the SKILL tool
// loading a body mid-run), "slash" (`/<skill>` dispatch — the TUI injects
// through this same path, so TUI use counts here), "board" (Board
// "Use this skill" + Run — recorded only when the run actually starts,
// never on a busy/validation refusal). Listing/showing a skill is not
// a use, and neither is merely arming the Board composer chip.
// Opt out with RA_NO_TELEMETRY=1. Recording never throws: telemetry must
// not break the run it is counting.

import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { readTextFileTail } from "./server/bounded-json.ts";
import { homedir } from "node:os";
import { join } from "node:path";

// ponytail: RA_PLUGIN_HOME seam shared with skills.ts — prod callers never set it.
const userHome = () => process.env.RA_PLUGIN_HOME ?? homedir();

export type SkillUseSurface = "cli" | "agent" | "slash" | "board";

export interface SkillUsageOptions {
  /** Home directory (default: RA_PLUGIN_HOME or ~). Tests pass a temp dir. */
  home?: string;
  /** Clock override for tests. */
  now?: () => Date;
}

export interface SkillUsageCount {
  total: number;
  lastAt: string;
  bySurface: Partial<Record<SkillUseSurface, number>>;
}

export interface SkillUsageReport {
  counts: Map<string, SkillUsageCount>;
  /** Lines in the store that did not parse (counted, never hidden). */
  skippedLines: number;
  /** True when only the newest tail was counted (oversize store) —
   * counts are then a floor, never presented as the whole store. */
  truncated: boolean;
}

const NAME_RE = /^[a-z0-9][a-z0-9_-]*$/i;
const SURFACES = new Set<string>(["cli", "agent", "slash", "board"]);
/** Rotate (keep one .old) past this size so the store stays bounded. */
export const USAGE_ROTATE_BYTES = 8 * 1024 * 1024;
/** W1-m residual (2026-12-20), PROVISIONAL: counts read at most the
 * newest 16 MiB (2x the rotation size, so a store RA wrote itself
 * always counts whole); a pre-seeded huge/fifo store cannot OOM or
 * hang the Board/CLI, and truncation is reported, not hidden. */
export const USAGE_READ_MAX_BYTES = 16 * 1024 * 1024;

export function skillUsagePath(opts: SkillUsageOptions = {}): string {
  return join(opts.home ?? userHome(), ".ra", "skill-usage.jsonl");
}

/** Record one real invocation. Fire-and-forget: never throws. */
export function recordSkillUse(name: string, surface: SkillUseSurface, opts: SkillUsageOptions = {}): void {
  try {
    if (process.env.RA_NO_TELEMETRY === "1") return;
    if (!NAME_RE.test(name) || !SURFACES.has(surface)) return;
    const path = skillUsagePath(opts);
    mkdirSync(join(opts.home ?? userHome(), ".ra"), { recursive: true });
    try {
      if (existsSync(path) && statSync(path).size > USAGE_ROTATE_BYTES) {
        renameSync(path, `${path}.old`); // one generation kept; counts restart honestly
      }
    } catch { /* rotation failure must not lose the append below */ }
    const at = (opts.now?.() ?? new Date()).toISOString();
    appendFileSync(path, `${JSON.stringify({ skill: name, surface, at })}\n`, "utf-8");
  } catch { /* telemetry never breaks a run */ }
}

/** Aggregate the store. Missing store = honest zero, not an error. */
export function skillUsageCounts(opts: SkillUsageOptions = {}): SkillUsageReport {
  const counts = new Map<string, SkillUsageCount>();
  let skippedLines = 0;
  const bounded = readTextFileTail(skillUsagePath(opts), USAGE_READ_MAX_BYTES);
  if (!bounded.ok) return { counts, skippedLines, truncated: false };
  const raw = bounded.text;
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as { skill?: unknown; surface?: unknown; at?: unknown };
      if (typeof row.skill !== "string" || !NAME_RE.test(row.skill)) { skippedLines++; continue; }
      if (typeof row.surface !== "string" || !SURFACES.has(row.surface)) { skippedLines++; continue; }
      if (typeof row.at !== "string" || Number.isNaN(Date.parse(row.at))) { skippedLines++; continue; }
      const cur = counts.get(row.skill) ?? { total: 0, lastAt: row.at, bySurface: {} };
      cur.total++;
      if (row.at > cur.lastAt) cur.lastAt = row.at;
      const s = row.surface as SkillUseSurface;
      cur.bySurface[s] = (cur.bySurface[s] ?? 0) + 1;
      counts.set(row.skill, cur);
    } catch {
      skippedLines++;
    }
  }
  return { counts, skippedLines, truncated: bounded.truncated };
}
