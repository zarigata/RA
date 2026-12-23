// Lifecycle hooks (P4.8): deterministic, user-declared gates around
// agent actions — Claude Code parity for the event surface RA actually
// has. Native hooks live in ra.json `hooks` (and per-pack `hooks`);
// imported plugin hooks keep their own runtime in plugins/hook-shim.ts
// (shell commands, opt-in policy). Native hooks differ on purpose:
// argv commands (no shell interpolation), an explicit blocking flag
// with fail-closed semantics, and a typed payload.
//
// Trust model (docs/HOOKS.md): hooks are the user's own code, with the
// same trust as the user's shell. RA's job is determinism + visibility:
// scrubbed env, capped output, confined cwd, an audit record and a
// Board node for every firing. RA does not sandbox hooks.

/** The P4.8 event surface. Names follow Claude Code's lifecycle. */
// W1-m: registries are frozen / mutator-proof — pushed poison must
// never mint a hook event or make an observer event blockable.
class FrozenSet<T> extends Set<T> {
  constructor(values: Iterable<T>) {
    super();
    for (const v of values) super.add(v);
  }
  override add(): this { return this; }
  override delete(): boolean { return false; }
  override clear(): void { /* frozen */ }
}

export const HOOK_EVENTS = Object.freeze([
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PreEdit",
  "Stop",
  "SubagentStart",
  "SubagentStop",
  "PreCompact",
  "TaskComplete",
  // P8 W1-M11: fires when an approval is about to be requested
  // (ask permission / edit review / cannot-check ask). Blocking:
  // a block denies without prompting.
  "PermissionRequest",
  // P8 W1-M11: observer event for turn-complete / approval notices.
  "Notification",
] as const);

export type HookEventName = (typeof HOOK_EVENTS)[number];

/** Events whose matcher is matched against a tool name. */
export const TOOL_MATCHER_EVENTS: ReadonlySet<HookEventName> = Object.freeze(new FrozenSet<HookEventName>(["PreToolUse", "PostToolUse", "PreEdit", "PermissionRequest"]));

/**
 * Events that can block. PostToolUse/SubagentStop/TaskComplete fire
 * after the fact — a blocking flag there is a config error, because
 * there is nothing left to stop. PreCompact blocks by skipping the
 * compaction; SessionStart blocks by aborting the run.
 */
export const BLOCKABLE_EVENTS: ReadonlySet<HookEventName> = Object.freeze(new FrozenSet<HookEventName>([
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PreEdit",
  "Stop",
  "SubagentStart",
  "PreCompact",
  "PermissionRequest",
]));

/** Default `blocking` when the config omits it: gates block, observers watch. */
export function defaultBlocking(event: HookEventName): boolean {
  // W1-m: an unknown/unreadable event defaults to gate (fail closed);
  // known observer events keep their exact defaults.
  if (!(HOOK_EVENTS as readonly string[]).includes(event as string)) return true;
  return event === "UserPromptSubmit" || event === "PreToolUse" || event === "PreEdit" || event === "Stop" || event === "SubagentStart" || event === "PermissionRequest";
}

/** One hook as declared in ra.json / pack config (validated form). */
export interface HookDef {
  /** Slug name; appears in audit records and Board nodes as `hook:<name>`. */
  name: string;
  event: HookEventName;
  /** Tool-name glob (tool events only). `*` wildcard, `|` alternation, case-insensitive. */
  matcher?: string;
  /** argv array — spawned directly, never through a shell. */
  command: string[];
  /** Per-hook timeout in ms (default 5000, max 60000). */
  timeoutMs: number;
  /** Blocking hooks fail closed; observers fail open. */
  blocking: boolean;
  /**
   * Trust ramp (P9 638): "enforce" (default) blocks for real;
   * "shadow" computes the blocking verdict and records it
   * (shadow-block / shadow-modify) but never blocks or modifies.
   */
  mode?: HookMode;
  /** Where the def came from ("ra.json" | "pack:<name>") — audit provenance. */
  source: string;
}

/**
 * Typed payload written to the hook's stdin as JSON. Metadata-safe by
 * construction: summaries are truncated, every string passes the
 * vibeguard redactor, and neither env values nor transcripts are ever
 * included. `tool.input` (the full tool-call text) is present only on
 * PreToolUse, where a hook may return a validated replacement.
 */
export interface HookPayload {
  event: HookEventName;
  sessionId: string;
  cwd: string;
  timestamp: string;
  tool?: { name: string; inputSummary: string; input?: string };
  edit?: { path: string; verb: string };
  prompt?: { summary: string };
  agent?: { role: string; model?: string; harnessProfile?: string };
  subagent?: { role: string; kind?: "llm" | "tool"; model?: string; harnessProfile?: string; taskId?: string };
  budget?: { tokensUsed?: number; tokensRemaining?: number; contextPressure?: string };
  result?: { status?: string; summary?: string };
  /** PreCompact (P6.4): the fold about to happen and what will be re-injected after it. */
  compact?: { summarizeCount: number; reinject: string[]; thresholdTokens: number };
}

export type HookMode = "enforce" | "shadow";

export type HookDecisionAction =
  | "allow" | "block" | "annotate" | "modify" | "failed-open" | "failed-closed"
  /** Shadow mode: the hook would have blocked; the call proceeded. */
  | "shadow-block"
  /** Shadow mode: the hook would have replaced the tool input; not applied. */
  | "shadow-modify";

/** Audit record for one hook firing — every firing leaves one. */
export interface HookFiring {
  hook: string;
  source: string;
  event: HookEventName;
  action: HookDecisionAction;
  reason?: string;
  exitCode?: number | null;
  ms: number;
  timedOut?: boolean;
  /** PostToolUse-style annotation text the hook produced (capped). */
  annotation?: string;
  /** Present only on shadow-mode firings, so audit readers can tell at a glance. */
  mode?: "shadow";
}

/** Aggregated outcome of firing every matching hook for one event. */
export interface HookOutcome {
  blocked: boolean;
  /** Name of the hook that blocked (first block wins). */
  blockedBy?: string;
  reason?: string;
  /** PreToolUse only: replacement tool-call text (validated by the caller). */
  updatedInput?: string;
  updatedBy?: string;
  /** Annotations to surface to the model (PostToolUse) or the audit. */
  annotations: string[];
  firings: HookFiring[];
}

export const HOOK_TIMEOUT_DEFAULT_MS = 5_000;
export const HOOK_TIMEOUT_MAX_MS = 60_000;
/** stdout/stderr each capped at 64KB; excess is truncated, never buffered whole. */
export const HOOK_OUTPUT_CAP_BYTES = 64 * 1024;
/** Stop hooks may block completion at most this many times per task. */
export const STOP_BLOCK_LIMIT = 3;
