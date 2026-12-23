// One-hook execution (P4.8). argv spawn (never a shell), JSON payload
// on stdin, scrubbed env, cwd confined to the project root, output
// capped at 64KB per stream, hard timeout with TERM→KILL escalation.
//
// Decision protocol (Claude parity, tightened):
//   exit 2                          → block (reason: JSON reason, else stderr, else generic)
//   stdout {"decision":"block"}     → block
//   stdout {"decision":"allow","updatedInput":"..."} → allow + modify (PreToolUse)
//   stdout {"annotation":"..."}     → allow + annotation (any event)
//   exit 0, other/no JSON           → allow (plain stdout on PostToolUse = annotation)
//   exit 0, broken JSON / unknown
//     decision                      → cannot-check: blocking hook fails
//                                     closed (RA_CHECK_FAILURE governs:
//                                     stop | ask | proceed, labelled);
//                                     observer fails open, named
//   timeout / crash / other exit    → blocking hook: block ("hook failed…")
//                                     observer: allow, audited as failed-open
// Never throws: every failure mode is a decision, not an exception.

import { isAbsolute, resolve, sep } from "node:path";
import { redactHookValue } from "../redact-value.ts";
import { CheckUnavailableError, guardCheckAsync, type CheckFailureOptions } from "../check-failure.ts";
import { BLOCKABLE_EVENTS, HOOK_EVENTS, HOOK_OUTPUT_CAP_BYTES, HOOK_TIMEOUT_MAX_MS, type HookDef, type HookFiring, type HookPayload } from "./types.ts";
import { readProcOutputCapped } from "../proc-output.ts";

/**
 * Env keys matching this never reach a hook process. Same key-name
 * family as config-cli's SECRET_KEY masking, widened to bare KEY/AUTH
 * segments so FOO_KEY and MY_AUTH_TOKEN are scrubbed too.
 */
export const HOOK_ENV_SECRET_RE = /(api[-_]?key|token|secret|password|passwd|credential|authorization|auth|key)/i;

export function scrubHookEnv(env: Record<string, string | undefined> = process.env): Record<string, string> {
  // W1-m: unreadable env = empty env; non-string values and throwing
  // getters are dropped, never leaked into the hook process.
  const out: Record<string, string> = {};
  if (!env || typeof env !== "object" || Array.isArray(env)) return out;
  let keys: string[];
  try { keys = Object.keys(env); } catch { return out; }
  for (const k of keys) {
    let v: unknown;
    try { v = env[k]; } catch { continue; }
    if (typeof v !== "string") continue;
    if (HOOK_ENV_SECRET_RE.test(k)) continue;
    out[k] = v;
  }
  return out;
}

interface ParsedStdout {
  decision?: string;
  reason?: string;
  updatedInput?: string;
  annotation?: string;
  /**
   * Set when the hook *tried* to speak the JSON protocol and failed:
   * stdout starts with `{` but does not parse, or `decision` carries
   * a value outside {allow, block}. That is a cannot-check moment
   * (P6.4) — never a silent allow.
   */
  unparseable?: string;
}

function parseStdout(stdout: string): ParsedStdout | null {
  const text = stdout.trim();
  if (!text.startsWith("{")) return null;
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(text) as Record<string, unknown>;
  } catch (e) {
    return { unparseable: `stdout is not valid JSON (${e instanceof Error ? e.message : String(e)})` };
  }
  // W1-m: a protocol field present with the wrong type is garbage
  // verdict, not a silent allow (decision:123 used to pass).
  for (const field of ["decision", "reason", "updatedInput", "annotation"] as const) {
    if (j[field] !== undefined && typeof j[field] !== "string") {
      return { unparseable: `'${field}' must be a string` };
    }
  }
  const decision = typeof j.decision === "string" ? j.decision : undefined;
  if (decision !== undefined && decision !== "allow" && decision !== "block") {
    return { unparseable: `unknown decision '${decision}' (expected allow|block)` };
  }
  return {
    decision,
    reason: typeof j.reason === "string" ? j.reason : undefined,
    updatedInput: typeof j.updatedInput === "string" ? j.updatedInput : undefined,
    annotation: typeof j.annotation === "string" ? j.annotation : undefined,
  };
}

export interface HookRunResult {
  firing: HookFiring;
  /** Present when the hook asked to replace the tool input (PreToolUse). */
  updatedInput?: string;
}

/**
 * Run one hook. `projectRoot` confines cwd and anchors relative
 * command paths (command[0] with a "/" resolves against the root).
 */
export async function runHook(
  def: HookDef,
  payload: HookPayload,
  projectRoot: string,
  opts: { env?: Record<string, string | undefined>; checkFailure?: CheckFailureOptions } = {},
): Promise<HookRunResult> {
  // W1-m: normalise hostile def/payload/root/opts before anything
  // reads them. Unreadable def/event/root fails closed (a gate that
  // cannot be read must not wave the call through); only exact-false
  // blocking is an observer; only exact "shadow" withholds power.
  const safeOpts = opts && typeof opts === "object" && !Array.isArray(opts) ? opts : {};
  const d = (def && typeof def === "object" && !Array.isArray(def) ? def : {}) as HookDef;
  const name = typeof d.name === "string" && d.name ? d.name : "(unreadable hook)";
  const source = typeof d.source === "string" && d.source ? d.source : "(unreadable)";
  const eventKnown = (HOOK_EVENTS as readonly string[]).includes(d.event as string);
  const blocking = d.blocking === false ? false
    : d.blocking === true ? true
    : eventKnown ? BLOCKABLE_EVENTS.has(d.event) : true;
  const closed = (why: string): HookRunResult => ({
    firing: {
      hook: name, source, event: eventKnown ? d.event : "PreToolUse",
      action: blocking ? "failed-closed" : "failed-open",
      reason: `hook failed: ${why}`, exitCode: null, ms: 0,
    },
  });
  if (!eventKnown) return closed(`unknown hook event '${String(d.event)}'`);
  if (typeof projectRoot !== "string" || !projectRoot) return closed("unreadable project root");
  if (!Array.isArray(d.command) || !d.command.length ||
      !d.command.every((c) => typeof c === "string" && c.length)) {
    return closed("command must be a non-empty argv array of strings");
  }
  if (typeof d.timeoutMs !== "number" || !Number.isFinite(d.timeoutMs) || d.timeoutMs <= 0) {
    return closed(`invalid timeoutMs '${String(d.timeoutMs)}'`);
  }
  const safeDef: HookDef = {
    ...d, name, source, blocking,
    command: [...d.command],
    timeoutMs: Math.min(Math.floor(d.timeoutMs), HOOK_TIMEOUT_MAX_MS),
    mode: d.mode === "shadow" ? "shadow" : "enforce",
  };
  const safePayload: HookPayload = payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload : ({ event: d.event, sessionId: "", cwd: projectRoot, timestamp: "" } as HookPayload);
  def = safeDef; payload = safePayload; opts = safeOpts;
  if (def.mode !== "shadow") return runHookEnforcing(def, payload, projectRoot, opts);
  // Shadow (P9 638): compute the blocking verdict exactly as enforce
  // would — including cannot-check, which must record a would-block
  // rather than prompt the human or proceed under RA_CHECK_FAILURE —
  // then convert: block/failed-closed become shadow-block, modify
  // becomes shadow-modify with the replacement dropped. The hook ran
  // for real; only its power over the call is withheld.
  const { firing } = await runHookEnforcing(def, payload, projectRoot, {
    ...opts,
    checkFailure: { env: { RA_CHECK_FAILURE: "stop" } },
  });
  const action =
    firing.action === "block" || firing.action === "failed-closed"
      ? "shadow-block"
      : firing.action === "modify"
        ? "shadow-modify"
        : firing.action;
  return { firing: { ...firing, action, mode: "shadow" } };
}

async function runHookEnforcing(
  def: HookDef,
  payload: HookPayload,
  projectRoot: string,
  opts: { env?: Record<string, string | undefined>; checkFailure?: CheckFailureOptions } = {},
): Promise<HookRunResult> {
  const t0 = Date.now();
  const base = { hook: def.name, source: def.source, event: def.event };
  const fail = (why: string, exitCode: number | null, timedOut = false): HookRunResult => ({
    firing: def.blocking
      ? { ...base, action: "failed-closed", reason: `hook failed: ${why}`, exitCode, ms: Date.now() - t0, timedOut }
      : { ...base, action: "failed-open", reason: `hook failed (non-blocking): ${why}`, exitCode, ms: Date.now() - t0, timedOut },
  });

  const root = resolve(projectRoot);
  const cwd = resolve(typeof payload.cwd === "string" && payload.cwd ? payload.cwd : root);
  if (cwd !== root && !cwd.startsWith(root + sep)) {
    return fail(`cwd '${payload.cwd}' escapes project root`, null);
  }
  const argv = [...def.command];
  if (argv[0]!.includes("/") && !isAbsolute(argv[0]!)) argv[0] = resolve(root, argv[0]!);

  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(argv, {
      cwd,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: scrubHookEnv(opts.env ?? process.env),
    });
  } catch (e) {
    return fail(`spawn failed: ${e instanceof Error ? e.message : String(e)}`, null);
  }

  let timedOut = false;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const timer = setTimeout(() => {
    timedOut = true;
    try { proc.kill(); } catch { /* already gone */ }
    // Killing the direct child does not always close its pipes (orphaned
    // grandchildren hold them) — escalate so a hook can never hang RA.
    killTimer = setTimeout(() => { try { proc.kill(9); } catch { /* already gone */ } }, 250);
  }, def.timeoutMs);

  const drain = async (readable: ReadableStream<Uint8Array> | "pipe" | undefined): Promise<string> => {
    try {
      const text = await Promise.race([
        readProcOutputCapped(readable as ReadableStream<Uint8Array>, HOOK_OUTPUT_CAP_BYTES).then((o) => o.text),
        new Promise<string>((resolveRace) => setTimeout(() => resolveRace(""), def.timeoutMs + 750)),
      ]);
      return text;
    } catch {
      return "";
    }
  };

  try {
    try {
      proc.stdin!.write(JSON.stringify(redactHookValue(payload)));
      proc.stdin!.end();
    } catch { /* hook closed stdin early — it just didn't read the payload */ }
    const [stdout, stderr] = await Promise.all([drain(proc.stdout), drain(proc.stderr)]);
    await Promise.race([proc.exited, new Promise<void>((r) => setTimeout(r, def.timeoutMs + 1000))]);
    const code = proc.exitCode;
    const ms = Date.now() - t0;
    if (timedOut) return fail(`timed out after ${def.timeoutMs}ms`, code, true);

    const parsed = parseStdout(stdout);
    const blockReason = parsed?.reason ?? (stderr.trim() ? stderr.trim().slice(0, 500) : undefined);
    if (code === 2 || parsed?.decision === "block") {
      if (!def.blocking) {
        // An observer asking to block is audited, not obeyed — there is
        // nothing left to stop. The reason still surfaces as annotation.
        return {
          firing: { ...base, action: "annotate", reason: "observer requested block (ignored)", annotation: blockReason, exitCode: code, ms },
        };
      }
      return {
        firing: { ...base, action: "block", reason: blockReason ?? `hook '${def.name}' blocked via ${code === 2 ? "exit 2" : "JSON decision"}`, exitCode: code, ms },
      };
    }
    if (code !== 0) return fail(`exited ${code}`, code);

    if (parsed?.unparseable) {
      // Cannot-check (P6.4): the hook ran but its verdict cannot be
      // read. Observers fail open by design — named, never silent.
      // Blocking hooks go through RA_CHECK_FAILURE: stop (default)
      // fails closed; ask routes to the approval surface; proceed
      // allows with the label in the firing reason.
      const detail = `hook '${def.name}' output unparseable: ${parsed.unparseable}`;
      if (!def.blocking) {
        return {
          firing: { ...base, action: "failed-open", reason: `check-failure:observer ${detail}`, exitCode: code, ms },
        };
      }
      let label: string | undefined;
      try {
        label = await guardCheckAsync(`hook:${def.name}`, detail, {
          ...opts.checkFailure,
          env: opts.checkFailure?.env ?? opts.env,
          record: (l) => { label = l; opts.checkFailure?.record?.(l); },
        });
      } catch (e) {
        // W1-m: any cannot-check machinery failure fails closed —
        // never a raw throw escaping the gate, never a silent allow.
        void (e instanceof CheckUnavailableError);
        return fail(detail, code);
      }
      return {
        firing: { ...base, action: "allow", reason: label, exitCode: code, ms },
      };
    }

    if (parsed?.updatedInput !== undefined) {
      return {
        firing: { ...base, action: "modify", reason: parsed.reason, annotation: parsed.annotation, exitCode: code, ms },
        updatedInput: parsed.updatedInput,
      };
    }
    const annotation = parsed?.annotation ?? (def.event === "PostToolUse" && stdout.trim() ? stdout.trim().slice(0, 1000) : undefined);
    return {
      firing: { ...base, action: annotation ? "annotate" : "allow", annotation, exitCode: code, ms },
    };
  } finally {
    clearTimeout(timer);
    if (killTimer) clearTimeout(killTimer);
  }
}
