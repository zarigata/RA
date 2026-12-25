// src/resume.ts — adaptive low-context runs (ra.78).
// When a model's context runs low mid-task, the agent loop checkpoints a
// handoff packet (objective, progress, TODO state, next steps) and ends the
// run cleanly; runTaskAgent resumes a fresh, SHORTER run seeded with that
// packet. Objectives stay crystal clear across resumes even though each
// individual run is small — the local-first contract.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RA_GLOBAL, slugifyCwd } from "../../anubis/src/config.ts";
import type { RaConfig } from "../../anubis/src/config.ts";
import { contextPolicy, modelKind, modelMaxContext, usableContext } from "../../anubis/src/context-limits.ts";
import { escalationChain } from "../../anubis/src/routing.ts";
import { pickForJobLive } from "../../anubis/src/capability.ts";
import { jobForRole, type Job } from "../../anubis/src/profiles.ts";
import { isAirgapped } from "./airgap.ts";
import { BRAND } from "./brand.ts";
import { formatTodos, listTodos, type TodoItem } from "./tools/index.ts";

/** Why a run ended early and handed off. */
export type HandoffReason = "low-context" | "context-overflow" | "step-limit" | "policy-blocked";

export interface ContextStats {
  windowTokens: number;
  usedTokens: number;
  source: string;
  /** Automatic continuations used (across the whole task). */
  resumes: number;
  /** Mid-run compactions performed. */
  compactions: number;
  /** P6.4: one record per compaction (survival-contract evidence). */
  compactionEvents?: import("./compaction.ts").CompactionEvent[];
  /** P11.3: opt-in compaction policy in force; absent = default
   * auto-threshold (default run record unchanged). */
  compactionPolicy?: import("./compaction.ts").CompactionPolicyKind;
  /** P11.3: prune passes performed (prune policy only). */
  prunes?: number;
  /** P11.3: opt-in reasoning-in-history arm in force; absent = not
   * opted in (current behaviour, default run record unchanged). */
  reasoningInHistory?: import("./reasoning-history.ts").ReasoningInHistory;
  /** P11.3: assistant turns whose inline reasoning was stripped
   * from history (strip arm only, counted when > 0). */
  reasoningStripped?: number;
  /** P11.3: opt-in tool-set preset in force; absent = not opted in
   * (current behaviour, default run record unchanged). */
  toolSet?: import("./tool-set.ts").ToolSetPreset;
  /** P11.3: opt-in system instruction in force, hash+chars only
   * (raw text never stamps); absent = not opted in (current
   * behaviour, default run record unchanged). */
  systemInstruction?: { sha256: string; chars: number };
  /** P11.3: opt-in profile-field overrides in force; absent = not
   * opted in (registry/arm profile as resolved, record unchanged). */
  profileOverrides?: import("./profile-overrides.ts").ProfileOverrides;
  /** P11.3: opt-in stationarity bound in force; absent = not opted
   * in (tracker default, record unchanged). */
  stationarity?: import("./stationarity.ts").StationarityBound;
  /** Context-pressure escalations to a bigger-window model. */
  escalations: number;
  /** Local-lane context floor: served window read from the host at
   * bind (null = host does not say); absent = cloud / not assessed. */
  servedContextTokens?: number | null;
  servedContextSource?: string;
  /** bind | refuse | warn-unknown | warn-raised (context-limits). */
  localFloorVerdict?: string;
  /** Named verdict reason (model, served, required). */
  localFloorReason?: string;
  /** Local degraded-load warnings (ROADMAP 796): profile-required
   * runtime features RA could not verify on the local serve, named
   * with the verify step. Absent = none required / verified / cloud. */
  runtimeFeatureWarnings?: string[];
}

export interface HandoffInput {
  role: string;
  /** The original objective — restated verbatim in every continuation. */
  objective: string;
  reason: HandoffReason;
  continuation: number;
  model: string;
  windowTokens: number;
  usedTokens: number;
  filesWritten: string[];
  todos: TodoItem[];
  lastAssistant: string;
  /** Tail of the conversation (newest last), for the digest. */
  recent: Array<{ role: string; content: string }>;
}


const FORMAT_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;
/** Junk-safe bounded text: non-strings degrade to "", control/format
 * chars (bidi, zero-width) stripped, over-cap named. Normal text
 * under the cap stays byte-identical. */
function boundedText(v: unknown, cap: number): string {
  if (typeof v !== "string") return "";
  const clean = v.replace(FORMAT_CHARS, "");
  return clean.length > cap ? `${clean.slice(0, cap)}\u2026 [truncated: ${clean.length} chars exceeds the ${cap}-char cap]` : clean;
}
/** Single-line label (role/model/reason): newlines flattened too. */
function boundedLabel(v: unknown, cap = 120): string {
  return boundedText(v, cap).replace(/\s+/g, " ").trim();
}
/** Finite floored number in [min, max]; junk/non-finite -> fallback. */
function boundedNum(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : fallback;
  return Math.min(max, Math.max(min, n));
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s).replace(/\s+\n/g, "\n");

/**
 * Build the handoff packet: everything a fresh run needs to continue the
 * objective without replaying the transcript. This is the L0–L4 context
 * packet from the design pack — the raw transcript stays behind.
 */
export function buildHandoff(i: HandoffInput): string {
  const inp = (i && typeof i === "object" ? i : {}) as HandoffInput;
  const files = Array.isArray(inp.filesWritten) ? inp.filesWritten : [];
  const shownFiles = files.slice(0, 50);
  const todos = Array.isArray(inp.todos) ? inp.todos : [];
  const objective = boundedText(inp.objective, 16_000).trim();
  const lastAssistant = boundedText(inp.lastAssistant, 2_000);
  const lines: string[] = [
    `# ${BRAND.proseName} handoff \u2014 ${boundedLabel(inp.role) || "agent"} (continuation ${boundedNum(inp.continuation, 0, 0, 10_000)})`,
    `Reason: ${boundedLabel(inp.reason) || "unknown"} on ${boundedLabel(inp.model) || "unknown model"} \u2014 ~${boundedNum(inp.usedTokens, 0, 0, 100_000_000)}/${boundedNum(inp.windowTokens, 0, 0, 100_000_000)} context tokens used.`,
    "",
    "## Objective (unchanged)",
    objective,
    "",
    "## Files written or edited so far",
    shownFiles.length
      ? shownFiles.map((f) => `- ${boundedLabel(f, 300)}`).join("\n") +
        (files.length > shownFiles.length ? `\n- \u2026 [${files.length - shownFiles.length} more files omitted: exceeds the 50-file cap]` : "")
      : "(none yet)",
    "",
    "## TODO state",
    todos.length ? formatTodos(todos.slice(0, 100)) + (todos.length > 100 ? `\n\u2026 [${todos.length - 100} more todos omitted: exceeds the 100-todo cap]` : "") : "(no todos recorded)",
    "",
    "## Most recent assistant output",
    lastAssistant.trim() ? clip(lastAssistant, 2000) : "(none)",
    "",
    "## Recent exchanges (newest last)",
  ];
  const recent = Array.isArray(inp.recent) ? inp.recent : [];
  const tail = recent.slice(-6);
  if (!tail.length) lines.push("(none)");
  tail.forEach((m, idx) => {
    const msg = (m && typeof m === "object" ? m : {}) as { role: string; content: string };
    lines.push(`${idx + 1}. ${boundedLabel(msg.role, 60) || "unknown"}: ${clip(boundedText(msg.content, 400), 400)}`);
  });
  lines.push(
    "",
    "## Next steps",
    "Continue the objective above. Do NOT redo completed work; pick up exactly where the exchanges end.",
    "Finish the current sub-step, then return DONE with a summary when the objective is met.",
  );
  return lines.join("\n");
}

/** Persist a handoff under ~/.ra/handoffs/<project-slug>/ and return its path. */
export function saveHandoff(cwd: string, role: string, index: number, content: string): string {
  const safeCwd = typeof cwd === "string" && cwd ? cwd.slice(0, 200) : ".";
  const dir = join(RA_GLOBAL, "handoffs", slugifyCwd(safeCwd));
  mkdirSync(dir, { recursive: true });
  // Role is a filename segment, never a path: separators/traversal and
  // format chars cannot escape the handoffs dir.
  const safeRole = boundedLabel(role, 60).replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[.-]+/, "") || "role";
  const p = join(dir, `${safeRole}-${boundedNum(index, 0, 0, 10_000)}-${Date.now()}.md`);
  writeFileSync(p, boundedText(content, 262_144), "utf-8");
  return p;
}

/** The task string for continuation run N: original objective + handoff. */
export function buildContinuationTask(objective: string, handoff: string, continuation: number, limit: number): string {
  return [
    `CONTINUATION ${boundedNum(continuation, 0, 0, 10_000)}/${boundedNum(limit, 0, 0, 10_000)} of an interrupted agent run \u2014 the previous run's context filled up. This is a fresh, shorter run seeded with its state.`,
    "",
    "Original objective (unchanged):",
    boundedText(objective, 16_000).trim(),
    "",
    "--- HANDOFF FROM PREVIOUS RUN ---",
    boundedText(handoff, 32_000),
    "--- END HANDOFF ---",
    "",
    "Continue the objective. Do NOT redo work already marked complete. Be economical with context: read only what the handoff does not already answer. Return DONE with a summary when the objective is met.",
  ].join("\n");
}

/**
 * Step budget per continuation — runs get shorter as context pressure rises:
 * base → 75% → 50% → 50%… (never below 2 so a run can always act + finish).
 */
export function resumeStepBudget(base: number, resumeIndex: number): number {
  const idx = boundedNum(resumeIndex, 0, 0, 3);
  const factor = [1, 0.75, 0.5, 0.5][idx] ?? 0.5;
  return Math.max(2, Math.floor(boundedNum(base, 2, 0, 100_000) * factor));
}

/** The wrap-up notice injected when the ledger crosses the low watermark. */
export function lowContextNotice(remainingTokens: number): string {
  return [
    `[SYSTEM] Context is running low (~${boundedNum(remainingTokens, 0, 0, 100_000_000)} tokens of headroom left). Wrap up efficiently:`,
    "1. Restate your objective in one line so the continuation run inherits it.",
    "2. Update your TODO list (TODO add/done) to show exactly what is done and what remains.",
    "3. Finish only the current sub-step — do not start new exploratory reads or spawn subagents.",
    "This run will be checkpointed and continued in a fresh context carrying your summary.",
  ].join("\n");
}

/**
 * After `resume_limit` continuations still end resumable, pick a model with a
 * larger usable context to finish the job (the design pack's escalation
 * trigger: "required context exceeds the practical local-server budget").
 * Returns null when nothing bigger is reachable (airgap, no keys) — the
 * caller returns the partial result honestly instead.
 */
export async function pickContextEscalation(
  job: Job,
  config: RaConfig,
  env: Record<string, string>,
  currentModel: string,
  currentWindow: number,
): Promise<string | null> {
  if (isAirgapped(config, env)) return null;
  const candidates: string[] = [];
  try {
    const routing = await pickForJobLive(job, config, env);
    if (routing) candidates.push(routing.primary.model, ...routing.chain);
  } catch { /* mosaic unavailable — fall through to the chain candidates */ }
  for (const m of escalationChain(currentModel, config)) candidates.push(m);
  // The BIG lane is the natural escalation target when it is a cloud model.
  if (config.model && modelKind(config.model, config) === "cloud" && env.OLLAMA_API_KEY) candidates.push(config.model);

  const policy = contextPolicy(config);
  for (const cand of [...new Set(candidates)]) {
    if (cand === currentModel) continue;
    const max = modelMaxContext(cand, config);
    const usable = usableContext(max, cand, modelKind(cand, config), policy);
    if (usable.windowTokens > currentWindow) return cand;
  }
  return null;
}

/** Convenience: the project TODO state for handoff packets. */
export function todoState(cwd: string): TodoItem[] {
  try {
    return listTodos({ cwd });
  } catch {
    return [];
  }
}

/** Job lookup re-export so callers don't need profiles.ts just for this. */
export function jobFor(role: string, tier?: string): Job {
  return jobForRole(role, tier);
}
