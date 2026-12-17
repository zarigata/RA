// HookRuntime (P4.8): the per-run dispatcher every integration point
// shares — runner tool path, Legion lead, MoA layers, pack proofs.
// One runtime per run carries the session context, the audit trail,
// the Stop-block loop guard, and the Board annotation emitter, so a
// firing means the same thing everywhere it happens.

import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { ConfigError, type RaConfig } from "../../../anubis/src/config.ts";
import { matcherMatches, validateHooksConfig } from "./config.ts";
import { BRAND } from "../brand.ts";
import { runHook } from "./runner.ts";
import {
  STOP_BLOCK_LIMIT,
  type HookDef,
  type HookEventName,
  type HookFiring,
  type HookOutcome,
  type HookPayload,
} from "./types.ts";

/** Board tree-event shape (daemon POST /api/tree/event); kind "hook" = annotation node. */
export interface HookTreeEvent {
  id: string;
  parentId?: string;
  role: string;
  task: string;
  status: "done" | "error";
  kind: "hook";
  result?: string;
}

export type HookTreeEmitter = (event: HookTreeEvent) => void | Promise<void>;

export interface HookRuntimeOptions {
  sessionId: string;
  /** Project root: hook cwd confinement + relative command anchor. */
  projectRoot: string;
  emitTree?: HookTreeEmitter;
  /** Per-runtime firing observer (TUI hook panel, P5.4). Observability only. */
  onFiring?: (firing: HookFiring) => void;
  /** JSONL audit file; default ~/.ra/hooks-audit.jsonl. `null` disables the file (tests). */
  auditPath?: string | null;
  env?: Record<string, string | undefined>;
  /**
   * Approval surface for RA_CHECK_FAILURE=ask when a blocking hook's
   * verdict cannot be read (P6.4). Absent = cannot-check stops.
   */
  onCheckAsk?: (check: string, detail: string) => boolean;
  /** Async cannot-check approval (P8 W1-B1: the TUI approval modal). */
  onCheckAskAsync?: (check: string, detail: string) => Promise<boolean>;
}

let sessionSeq = 0;
export function newHookSessionId(): string {
  return `ra-${Date.now().toString(36)}-${(++sessionSeq).toString(36)}`;
}

/**
 * Process-wide firing observer (P5.4 TUI hook panel): runtimes are
 * built deep inside agent/MoA/Legion code, so the TUI registers here
 * once and receives every firing from every runtime in the process —
 * the same records the Board nodes and audit JSONL carry.
 */
let firingListener: ((firing: HookFiring) => void) | undefined;
export function setHookFiringListener(fn: ((firing: HookFiring) => void) | undefined): void {
  firingListener = fn;
}

const SUMMARY_CAP = 200;
export function summarize(text: string, cap = SUMMARY_CAP): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > cap ? `${oneLine.slice(0, cap)}…` : oneLine;
}

export class HookRuntime {
  readonly audit: HookFiring[] = [];
  private stopBlocks = 0;
  private firingSeq = 0;

  constructor(
    readonly hooks: HookDef[],
    private opts: HookRuntimeOptions,
  ) {}

  get sessionId(): string {
    return this.opts.sessionId;
  }

  /** Fast path: does any hook listen to this event (optionally for this tool)? */
  hasHooks(event: HookEventName, toolName?: string): boolean {
    return this.hooks.some((h) => h.event === event && (toolName === undefined || matcherMatches(h.matcher, toolName)));
  }

  private record(firing: HookFiring, parentNodeId?: string): void {
    this.audit.push(firing);
    try {
      this.opts.onFiring?.(firing);
    } catch { /* observers never break a run */ }
    try {
      firingListener?.(firing);
    } catch { /* observers never break a run */ }
    const auditPath = this.opts.auditPath === undefined ? join(homedir(), ".ra", "hooks-audit.jsonl") : this.opts.auditPath;
    if (auditPath) {
      try {
        mkdirSync(dirname(auditPath), { recursive: true });
        appendFileSync(
          auditPath,
          `${JSON.stringify({ at: new Date().toISOString(), sessionId: this.opts.sessionId, ...firing })}\n`,
        );
      } catch { /* audit is visibility, never a single point of failure */ }
    }
    if (this.opts.emitTree) {
      const blocked = firing.action === "block" || firing.action === "failed-closed";
      const event: HookTreeEvent = {
        id: `hook-${this.opts.sessionId}-${++this.firingSeq}`,
        parentId: parentNodeId,
        role: `hook:${firing.hook}`,
        task: firing.event,
        status: blocked ? "error" : "done",
        kind: "hook",
        result: `${firing.action}${firing.reason ? `: ${firing.reason}` : ""}${firing.annotation ? ` — ${firing.annotation}` : ""}`.slice(0, 500),
      };
      try {
        void this.opts.emitTree(event);
      } catch { /* Board is observability only */ }
    }
  }

  /**
   * Fire every hook matching `event` (and `toolName` when given), in
   * declaration order. First block wins. PreToolUse modifications chain:
   * each later hook sees the updated tool input.
   */
  async fire(
    event: HookEventName,
    partial: Partial<HookPayload> & { toolName?: string; nodeId?: string } = {},
  ): Promise<HookOutcome> {
    const toolName = partial.toolName ?? partial.tool?.name;
    const matching = this.hooks.filter((h) => h.event === event && (toolName === undefined || matcherMatches(h.matcher, toolName)));
    const outcome: HookOutcome = { blocked: false, annotations: [], firings: [] };
    if (!matching.length) return outcome;

    let currentInput = partial.tool?.input;
    for (const def of matching) {
      const payload: HookPayload = {
        event,
        sessionId: this.opts.sessionId,
        cwd: partial.cwd ?? this.opts.projectRoot,
        timestamp: new Date().toISOString(),
        ...(partial.tool
          ? { tool: { ...partial.tool, ...(currentInput !== undefined ? { input: currentInput } : {}) } }
          : toolName
            ? { tool: { name: toolName, inputSummary: "" } }
            : {}),
        ...(partial.edit ? { edit: partial.edit } : {}),
        ...(partial.prompt ? { prompt: partial.prompt } : {}),
        ...(partial.agent ? { agent: partial.agent } : {}),
        ...(partial.subagent ? { subagent: partial.subagent } : {}),
        ...(partial.budget ? { budget: partial.budget } : {}),
        ...(partial.result ? { result: partial.result } : {}),
      };
      const { firing, updatedInput } = await runHook(def, payload, this.opts.projectRoot, {
        env: this.opts.env,
        checkFailure: { onAsk: this.opts.onCheckAsk, onAskAsync: this.opts.onCheckAskAsync },
      });
      this.record(firing, partial.nodeId);
      outcome.firings.push(firing);
      if (firing.annotation) outcome.annotations.push(`[hook:${def.name}] ${firing.annotation}`);
      // Shadow verdicts are visible but powerless (P9 638): annotate
      // what would have happened, then keep firing later hooks so
      // every rule's verdict is on the record, not just the first.
      if (firing.action === "shadow-block") {
        outcome.annotations.push(`[hook:${def.name}] shadow: would block ${event} — ${firing.reason ?? "no reason given"} (call proceeded; set mode: "enforce" to gate)`);
      } else if (firing.action === "shadow-modify") {
        outcome.annotations.push(`[hook:${def.name}] shadow: would modify the tool input — not applied (set mode: "enforce" to apply)`);
      }
      if (firing.action === "block" || firing.action === "failed-closed") {
        outcome.blocked = true;
        outcome.blockedBy = def.name;
        outcome.reason = firing.reason ?? `hook '${def.name}' blocked ${event}`;
        return outcome;
      }
      if (updatedInput !== undefined && event === "PreToolUse") {
        currentInput = updatedInput;
        outcome.updatedInput = updatedInput;
        outcome.updatedBy = def.name;
      }
    }
    return outcome;
  }

  /**
   * Stop gate with the loop guard: a blocking Stop hook may refuse
   * completion at most STOP_BLOCK_LIMIT times per task; after that the
   * agent completes and the exhaustion is annotated, never silent.
   */
  async fireStop(partial: Partial<HookPayload> & { nodeId?: string } = {}): Promise<HookOutcome & { guardExhausted: boolean }> {
    const outcome = await this.fire("Stop", partial);
    if (!outcome.blocked) return { ...outcome, guardExhausted: false };
    this.stopBlocks++;
    if (this.stopBlocks > STOP_BLOCK_LIMIT) {
      return {
        ...outcome,
        blocked: false,
        guardExhausted: true,
        annotations: [
          ...outcome.annotations,
          `[hook:${outcome.blockedBy}] Stop-block limit (${STOP_BLOCK_LIMIT}) reached — completing anyway. Last reason: ${outcome.reason ?? ""}`,
        ],
      };
    }
    return { ...outcome, guardExhausted: false };
  }

  get stopBlockCount(): number {
    return this.stopBlocks;
  }
}

/**
 * Build the runtime for a run from ra.json hooks (+ optional pack hooks
 * appended after, so user policy runs before pack policy). Invalid
 * config throws ConfigError (exit 3) naming every bad field.
 */
export function buildHookRuntime(
  config: RaConfig,
  opts: HookRuntimeOptions & { packHooks?: unknown; packName?: string },
): HookRuntime {
  const fromConfig = validateHooksConfig((config as RaConfig & { hooks?: unknown }).hooks, { source: "ra.json" });
  const errors = [...fromConfig.errors];
  let hooks = fromConfig.hooks;
  if (opts.packHooks !== undefined) {
    const fromPack = validateHooksConfig(opts.packHooks, {
      path: "pack.hooks",
      source: `pack:${opts.packName ?? "unknown"}`,
    });
    errors.push(...fromPack.errors);
    hooks = [...hooks, ...fromPack.hooks];
  }
  if (errors.length) {
    throw new ConfigError(`${BRAND.proseName} hooks configuration invalid: ${errors.join("; ")} (fix the hooks block; run \`ra hooks validate\`)`);
  }
  return new HookRuntime(hooks, opts);
}

/**
 * Best-effort daemon poster for Board hook annotations, mirroring the
 * Legion pilot's emitTree: no daemon listening is not an error.
 */
export function daemonHookTreeEmitter(port = Number(process.env.RA_DAEMON_PORT ?? 8080)): HookTreeEmitter {
  return async (event) => {
    try {
      await fetch(`http://127.0.0.1:${port}/api/tree/event`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(event),
      });
    } catch { /* no daemon: hooks still gate, the Board just doesn't show it */ }
  };
}
