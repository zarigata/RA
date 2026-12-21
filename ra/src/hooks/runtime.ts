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
import { postTreeEvent } from "../tree-event.ts";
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
  // Bounded scan (W1-m): collapse whitespace / trim / cap without
  // materialising a rewritten copy of a huge input. Output is
  // identical to replace(/\s+/g, " ").trim() then slice+ellipsis.
  let out = "";
  let pendingSpace = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (/\s/.test(ch)) {
      if (out) pendingSpace = true;
      continue;
    }
    if (pendingSpace) {
      out += " ";
      pendingSpace = false;
      if (out.length > cap) return `${out.slice(0, cap)}…`;
    }
    out += ch;
    if (out.length > cap) return `${out.slice(0, cap)}…`;
  }
  return out;
}

/**
 * Bounded, never-throwing tool-args summary for hook payloads (W1-m).
 * Replaces summarize(JSON.stringify(args)): stringify materialised the
 * whole payload before the 200-char cap and threw raw on cyclic /
 * BigInt / deep args, escaping with any secret in a throwing getter /
 * toJSON message. This walker emits the same JSON shape for ordinary
 * small args, stops once the summary cap is filled, never calls
 * toJSON, marks cycles/unreadable values by name only (no error text
 * is ever echoed), and caps depth / string / key materialisation.
 * PROVISIONAL caps.
 */
const ARGS_SUMMARY_DEPTH_CAP = 32;
const ARGS_SUMMARY_STRING_CAP = 256;
const ARGS_SUMMARY_BIGINT_CAP = 10n ** 64n;

export function summarizeToolArgs(args: unknown, cap = SUMMARY_CAP): string {
  let out = "";
  const seen = new Set<object>();
  // Internal sentinel: summary full, unwind without building more.
  const FULL = Symbol("full");
  const emit = (s: string): void => {
    out += s;
    if (out.length > cap) throw FULL;
  };
  const emitString = (s: string): void => {
    if (s.length <= ARGS_SUMMARY_STRING_CAP) emit(JSON.stringify(s));
    else emit(`${JSON.stringify(s.slice(0, ARGS_SUMMARY_STRING_CAP))}…`);
  };
  const walk = (value: unknown, depth: number): void => {
    if (value === null) return emit("null");
    switch (typeof value) {
      case "string":
        return emitString(value);
      case "number":
        return emit(Number.isFinite(value) ? String(value) : "null");
      case "boolean":
        return emit(value ? "true" : "false");
      case "bigint":
        return emit(
          value <= ARGS_SUMMARY_BIGINT_CAP && value >= -ARGS_SUMMARY_BIGINT_CAP
            ? `${value}n`
            : "[bigint]",
        );
      case "undefined":
      case "function":
      case "symbol":
        return emit("null");
      case "object":
        break;
      default:
        return emit("null");
    }
    if (depth > ARGS_SUMMARY_DEPTH_CAP) return emit("[deep]");
    if (seen.has(value)) return emit("[cyclic]");
    let isArray: boolean;
    try {
      isArray = Array.isArray(value);
    } catch {
      return emit("[unreadable]");
    }
    if (!isArray) {
      let proto: unknown;
      try {
        proto = Object.getPrototypeOf(value);
      } catch {
        return emit("[unreadable]");
      }
      if (proto !== Object.prototype && proto !== null) {
        // Non-plain object: never invoke toJSON (it can throw / leak).
        // Dates keep their JSON shape; everything else is named only.
        if (value instanceof Date) {
          try {
            return emitString(value.toISOString());
          } catch {
            return emit("[unreadable]");
          }
        }
        return emit("[object]");
      }
    }
    seen.add(value);
    try {
      if (isArray) {
        emit("[");
        let len: number;
        try {
          len = (value as unknown[]).length;
        } catch {
          emit("[unreadable]]");
          return;
        }
        for (let i = 0; i < len; i++) {
          if (i) emit(",");
          let item: unknown;
          try {
            item = (value as unknown[])[i];
          } catch {
            emit("[unreadable]");
            continue;
          }
          walk(item, depth + 1);
        }
        emit("]");
        return;
      }
      emit("{");
      let first = true;
      // for-in enumerates without materialising a keys array; own
      // enumerable string keys only, matching JSON.stringify.
      try {
        for (const key in value as Record<string, unknown>) {
          let own: boolean;
          try {
            own = Object.prototype.hasOwnProperty.call(value, key);
          } catch {
            continue;
          }
          if (!own) continue;
          let item: unknown;
          try {
            item = (value as Record<string, unknown>)[key];
          } catch {
            if (!first) emit(",");
            first = false;
            emitString(key);
            emit(":[unreadable]");
            continue;
          }
          // JSON.stringify drops undefined/function/symbol values.
          if (item === undefined || typeof item === "function" || typeof item === "symbol") {
            continue;
          }
          if (!first) emit(",");
          first = false;
          emitString(key);
          emit(":");
          walk(item, depth + 1);
        }
      } catch (e) {
        if (e === FULL) throw e;
        emit(first ? "[unreadable]" : ",[unreadable]");
        first = false;
      }
      emit("}");
    } finally {
      seen.delete(value);
    }
  };
  try {
    if (args === undefined) return "";
    walk(args, 0);
  } catch (e) {
    if (e !== FULL) return "[unreadable]";
  }
  return summarize(out, cap);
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
  // Shared deadline-bounded poster (tree-event.ts): no daemon or a
  // wedged daemon never stalls hook gating; the Board just doesn't
  // show the annotation.
  return async (event) => { await postTreeEvent(port, event); };
}
