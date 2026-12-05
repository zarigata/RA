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
//   timeout / crash / other exit    → blocking hook: block ("hook failed…")
//                                     observer: allow, audited as failed-open
// Never throws: every failure mode is a decision, not an exception.

import { isAbsolute, resolve, sep } from "node:path";
import { redact } from "../../../anubis/src/redact.ts";
import { HOOK_OUTPUT_CAP_BYTES, type HookDef, type HookFiring, type HookPayload } from "./types.ts";

/**
 * Env keys matching this never reach a hook process. Same key-name
 * family as config-cli's SECRET_KEY masking, widened to bare KEY/AUTH
 * segments so FOO_KEY and MY_AUTH_TOKEN are scrubbed too.
 */
export const HOOK_ENV_SECRET_RE = /(api[-_]?key|token|secret|password|passwd|credential|authorization|auth|key)/i;

export function scrubHookEnv(env: Record<string, string | undefined> = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (HOOK_ENV_SECRET_RE.test(k)) continue;
    out[k] = v;
  }
  return out;
}

/** Redact secret-shaped substrings from every string in the payload. */
function redactValue<T>(value: T): T {
  if (typeof value === "string") return redact(value).text as unknown as T;
  if (Array.isArray(value)) return value.map(redactValue) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = redactValue(v);
    return out as unknown as T;
  }
  return value;
}

interface ParsedStdout {
  decision?: string;
  reason?: string;
  updatedInput?: string;
  annotation?: string;
}

function parseStdout(stdout: string): ParsedStdout | null {
  const text = stdout.trim();
  if (!text.startsWith("{")) return null;
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    return {
      decision: typeof j.decision === "string" ? j.decision : undefined,
      reason: typeof j.reason === "string" ? j.reason : undefined,
      updatedInput: typeof j.updatedInput === "string" ? j.updatedInput : undefined,
      annotation: typeof j.annotation === "string" ? j.annotation : undefined,
    };
  } catch {
    return null;
  }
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
  opts: { env?: Record<string, string | undefined> } = {},
): Promise<HookRunResult> {
  const t0 = Date.now();
  const base = { hook: def.name, source: def.source, event: def.event };
  const fail = (why: string, exitCode: number | null, timedOut = false): HookRunResult => ({
    firing: def.blocking
      ? { ...base, action: "failed-closed", reason: `hook failed: ${why}`, exitCode, ms: Date.now() - t0, timedOut }
      : { ...base, action: "failed-open", reason: `hook failed (non-blocking): ${why}`, exitCode, ms: Date.now() - t0, timedOut },
  });

  const root = resolve(projectRoot);
  const cwd = resolve(payload.cwd || root);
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
        new Response(readable as ReadableStream<Uint8Array>).text(),
        new Promise<string>((resolveRace) => setTimeout(() => resolveRace(""), def.timeoutMs + 750)),
      ]);
      return text.length > HOOK_OUTPUT_CAP_BYTES ? text.slice(0, HOOK_OUTPUT_CAP_BYTES) : text;
    } catch {
      return "";
    }
  };

  try {
    try {
      proc.stdin!.write(JSON.stringify(redactValue(payload)));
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
