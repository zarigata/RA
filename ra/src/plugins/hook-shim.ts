// hook-shim.ts — runtime for imported Claude-Code-style command hooks.
// SECURITY: default-deny. Nothing here runs until (a) the user imported the
// entry with `--with-hooks` (or re-imported after opting in) AND (b) ra.json
// says `plugin_runtime.hooks: "on"` (or RA_PLUGIN_HOOKS=on). Trust ramp:
// `plugin_runtime.hooks: "shadow"` (or RA_PLUGIN_HOOKS=shadow) runs the
// hooks and records would-block verdicts in ~/.ra/hooks-audit.jsonl
// (action "shadow-block", same aggregate the Board history reads) but
// never blocks — foreign hooks earn enforce, they do not start there.
// Every handler
// runs via the shell with a per-hook timeout (default 30 s, kill on expiry)
// and receives a secret-redacted JSON session context on stdin.
//
// Claude Code decision protocol:
//   exit 0                → allow / continue
//   exit 2                → block (stderr feeds back to the model)
//   stdout JSON {"decision":"block","reason"} → block
//   stdout JSON hookSpecificOutput.permissionDecision "deny"|"ask"|"allow"
//   anything else         → non-blocking error (logged, execution continues)

import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { appendFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { readJsonFileBounded } from "../server/bounded-json.ts";
import { redactHookValue } from "../redact-value.ts";
import { hookDefsDigest } from "./digest.ts";
import { readProcOutputCapped, resolveProcTimeoutMs } from "../proc-output.ts";

/** One command handler inside a Claude hooks block. */
export interface HookCommand {
  type: string;
  command: string;
  timeout?: number;
}

/** A matcher group as written in settings.json / plugin.json hooks. */
export interface HookMatcherGroup {
  matcher?: string;
  hooks?: HookCommand[];
}

export interface RegisteredHook {
  id: string;
  /** RA hook name this handler is bound to (e.g. "tool.execute.before"). */
  raHook: string;
  /** Original Claude event name (e.g. "PreToolUse"). */
  event: string;
  /** Regex source matched against the tool name (from Claude `matcher`). */
  matcher?: string;
  handler: HookCommand;
  /** Plugin root substituted for $CLAUDE_PLUGIN_ROOT in the command. */
  pluginRoot?: string;
}

export type HookDecisionAction = "allow" | "block" | "ask" | "deny";
export interface HookDecision {
  action: HookDecisionAction;
  reason?: string;
}

const DEFAULT_TIMEOUT_MS = 30_000;

// W1-m residual (2026-12-20): manifest + ra.json policy were whole-file
// reads on the per-tool-call hook path — one huge/hostile file could OOM
// or stall every tool call (fifo blocked too). Stat-first caps
// PROVISIONAL, parity with import.ts manifest/config caps (defined here:
// import.ts imports this module, so the reverse would cycle). Oversize/
// corrupt manifest = no hooks run (fail-closed), refused by name.
export const HOOK_MANIFEST_MAX_BYTES = 4 * 1024 * 1024;
export const HOOK_CONFIG_MAX_BYTES = 1024 * 1024;

/** Extract command handlers from a Claude hooks JSON value, keeping matchers. */
export function extractHookCommands(hooksJson: Record<string, unknown>): RegisteredHook[] {
  const out: RegisteredHook[] = [];
  for (const [event, groups] of Object.entries(hooksJson)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) {
      const group = g as HookMatcherGroup;
      if (!group || !Array.isArray(group.hooks)) continue;
      for (const h of group.hooks) {
        if (!h || h.type !== "command" || typeof h.command !== "string" || !h.command.trim()) continue;
        out.push({ id: "", raHook: "", event, matcher: typeof group.matcher === "string" && group.matcher ? group.matcher : undefined, handler: h });
      }
    }
  }
  return out;
}

/** Claude event + matcher → RA hook name (null = RA has no such surface). */
export function claudeEventToRaHook(event: string, matcher?: string): string | null {
  switch (event) {
    case "PreToolUse": return "tool.execute.before";
    case "PostToolUse": return "tool.execute.after";
    case "UserPromptSubmit": return "tui.prompt.append";
    case "Stop":
    case "SubagentStop": return "agent.turn.end";
    case "SessionStart": return "session.start";
    case "SessionEnd": return "session.end";
    case "PreCompact": return "context.compact";
    default: return null; // Notification — Wave B left unmapped (TUI seam)
  }
}

/** Claude tool matcher (e.g. "Bash", "Write|Edit") → RA tool name or null. */
export function matcherToRaTool(matcher?: string): string | null {
  if (!matcher) return null;
  const m = matcher.trim();
  if (!m) return null;
  const map: Record<string, string> = { bash: "bash", write: "write", edit: "edit", multiedit: "multiedit", read: "read", glob: "glob", grep: "grep", webfetch: "webfetch", websearch: "websearch", todo: "todo", task: "task", mcp: "mcp", skill: "skill", repomap: "repomap", test: "test", outline: "outline", diagnose: "diagnose" };
  for (const part of m.split("|")) {
    const hit = map[part.trim().toLowerCase()];
    if (hit) return hit;
  }
  return null;
}

function hookApplies(hook: RegisteredHook, inputTool: string): boolean {
  const tool = matcherToRaTool(hook.matcher);
  return tool === null || tool === inputTool;
}

export interface RunHookResult {
  decision: HookDecision;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

/**
 * Run one command hook: shell + JSON stdin + timeout + decision parsing.
 * Never throws — a failed spawn is a non-blocking error (allow, logged).
 */
export async function runHookCommand(
  hook: RegisteredHook,
  input: Record<string, unknown>,
  cwd: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<RunHookResult> {
  const ctx = { ...input, hook_event_name: hook.event };
  const stdin = JSON.stringify(redactHookValue(ctx));
  const raw = hook.handler.command;
  const command = hook.pluginRoot ? raw.replaceAll("$CLAUDE_PLUGIN_ROOT", hook.pluginRoot) : raw;
  let timedOut = false;
  let proc: ReturnType<typeof Bun.spawn> | null = null;
  try {
    // Windows has no /bin/sh — Bun.spawn on win32 resolves `sh` via Git-Bash
    // (present on every runner with git); PATH lookup covers both platforms.
    const shell = process.platform === "win32" ? "sh" : "/bin/sh";
    proc = Bun.spawn([shell, "-c", command], {
      cwd,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      // GAP-19: $CLAUDE_PLUGIN_ROOT must resolve inside the hook's shell —
      // exported as an env var so both $VAR and ${VAR} forms expand natively
      // (the string replaceAll below only covers the bare form).
      ...(hook.pluginRoot ? { env: { ...process.env, CLAUDE_PLUGIN_ROOT: hook.pluginRoot } } : {}),
    });
    const timeoutMs2 = resolveProcTimeoutMs(hook.handler.timeout ? hook.handler.timeout * 1000 : timeoutMs, DEFAULT_TIMEOUT_MS);
    // Hard cap on the post-kill drain: killing a shell doesn't necessarily
    // close its pipes on every bun/platform combo (orphaned children hold
    // them open) — never let a hook hang the agent past timeout + grace.
    const graceMs = 500;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      proc?.kill(); // TERM first …
      // … escalate to KILL: some sh/bun combos leave a TERM'd child's pipes
      // open, hanging the Response readers past every deadline (seen on
      // linux/bun-1.4 CI). KILL after a grace period keeps hooks non-blocking.
      killTimer = setTimeout(() => { try { proc?.kill(9); } catch { /* already gone */ } }, 250);
    }, timeoutMs2);
    const drain = async (readable: ReadableStream<Uint8Array> | "pipe" | undefined, what: string): Promise<string> => {
      try {
        return await Promise.race([
          readProcOutputCapped(readable as ReadableStream<Uint8Array>).then((o) => o.text),
          // Full timeout window + grace: normal hooks keep their whole budget;
          // only killed hooks hit this cap when pipes stay open.
          new Promise<string>((resolve) => setTimeout(() => resolve(`<<hook ${what} unreadable>>`), timeoutMs2 + graceMs)),
        ]);
      } catch {
        return "";
      }
    };
    try {
      // Fast-exiting hooks (e.g. bare `exit 3`) can close stdin before this
      // write lands — EPIPE is not an error, the hook just didn't read stdin.
      try {
        proc.stdin!.write(stdin);
        proc.stdin!.end();
      } catch { /* stdin closed early — proceed to drain output */ }
      const [stdout, stderr] = await Promise.all([
        drain(proc.stdout, "stdout"),
        drain(proc.stderr, "stderr"),
      ]);
      await Promise.race([
        proc.exited,
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs2 + 2 * graceMs)),
      ]);
      const code = proc.exitCode;
      if (timedOut) {
        return { decision: { action: "allow", reason: "hook timed out (non-blocking)" }, stdout: "", stderr, timedOut: true };
      }
      if (code === 2) {
        return { decision: { action: "block", reason: stderr.trim() || `hook ${hook.id} blocked via exit 2` }, stdout, stderr };
      }
      // JSON stdout decision output (documented CC protocol extension).
      const parsed = parseStdoutDecision(stdout);
      if (parsed) return { decision: parsed, stdout, stderr };
      if (code !== 0) {
        return { decision: { action: "allow", reason: `hook exited ${code} (non-blocking error)` }, stdout, stderr };
      }
      return { decision: { action: "allow" }, stdout, stderr };
    } finally {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
    }
  } catch (e) {
    return { decision: { action: "allow", reason: `hook spawn failed (non-blocking): ${String(e)}` }, stdout: "", stderr: String(e) };
  }
}

function parseStdoutDecision(stdout: string): HookDecision | null {
  const text = stdout.trim();
  if (!text.startsWith("{")) return null;
  try {
    const j = JSON.parse(text) as {
      decision?: string;
      reason?: string;
      hookSpecificOutput?: { permissionDecision?: string; reason?: string };
    };
    if (j.decision === "block") return { action: "block", reason: j.reason ?? "hook blocked (JSON decision)" };
    if (j.hookSpecificOutput?.permissionDecision) {
      const pd = String(j.hookSpecificOutput.permissionDecision).toLowerCase();
      if (pd === "deny" || pd === "ask" || pd === "allow") return { action: pd, reason: j.hookSpecificOutput.reason ?? j.reason };
    }
    return null;
  } catch {
    return null;
  }
}

// ---- Opt-in policy + registration ----------------------------------------------------
//
// The registry lives in the import manifest (`~/.ra/imports.json`): each
// plugin record with hooksEnabled=true carries runnable hook definitions.
// At runtime `runImportedHooksFor` reads the manifest once (cached) and only
// executes when the ra.json `plugin_runtime.hooks` policy (or
// RA_PLUGIN_HOOKS=on env override) says so — default is "opt-in" (= off).

interface ManifestWithRuntime {
  imports?: Array<{ id?: string; name?: string; source?: string; kind?: string; originPath?: string; hooksEnabled?: boolean; hookDefs?: HookRecord[]; hookDigest?: string }>;
}

interface HookRecord {
  event: string;
  matcher?: string;
  command: string;
  timeout?: number;
}

/**
 * Load every runnable (enabled) imported hook from the manifest.
 * Digest gate: a record whose hookDefs no longer match their import-time
 * pin is refused by name (onRefuse) — tampered hook commands never run.
 * Legacy records without a pin still load (compat, PROVISIONAL);
 * `ra plugins verify` flags them unpinned.
 */
export function loadEnabledHooks(home = homedir(), opts: { onRefuse?: (importId: string, reason: string) => void } = {}): Array<RegisteredHook & { importId: string }> {
  const manifestPath = join(home, ".ra", "imports.json");
  const bounded = readJsonFileBounded(manifestPath, HOOK_MANIFEST_MAX_BYTES);
  if (!bounded.ok) {
    if (bounded.reason !== "missing") opts.onRefuse?.("(manifest)", `imports manifest ${bounded.reason}${bounded.size !== undefined ? ` (${bounded.size} bytes, cap ${HOOK_MANIFEST_MAX_BYTES})` : ""} — no imported hooks will run; fix or move it, then retry`);
    return [];
  }
  const manifest = (bounded.value && typeof bounded.value === "object" ? bounded.value : {}) as ManifestWithRuntime;
  const out: Array<RegisteredHook & { importId: string }> = [];
  for (const rec of manifest.imports ?? []) {
    if (!rec.hooksEnabled || !Array.isArray(rec.hookDefs)) continue;
    if (rec.hookDigest && hookDefsDigest(rec.hookDefs) !== rec.hookDigest) {
      opts.onRefuse?.(String(rec.id ?? rec.name ?? ""), "hook definitions changed since import (digest pin mismatch) — refusing to run them; re-import from a trusted source to re-pin");
      continue;
    }
    // hookDefs may come from the manifest (plain) or from importEntry (full).
    for (const d of rec.hookDefs) {
      const raHook = claudeEventToRaHook(d.event, d.matcher);
      if (!raHook) continue;
      out.push({
        id: `${rec.id ?? rec.name}:${d.event}`,
        importId: String(rec.id ?? rec.name ?? ""),
        raHook,
        event: d.event,
        matcher: d.matcher,
        handler: { type: "command", command: d.command, timeout: d.timeout },
        pluginRoot: rec.kind === "plugin" ? rec.originPath : undefined,
      });
    }
  }
  return out;
}

/** Read the project ra.json plugin_runtime policy without loadRaConfig's throw. */
export function readHooksPolicy(cwd = process.cwd()): { hooks?: string } {
  const candidates = [process.env.RA_CONFIG, join(cwd, "ra.json"), join(cwd, "..", "ra.json"), join(cwd, "..", "..", "ra.json")];
  for (const p of candidates) {
    if (!p || !existsSync(p)) continue;
    const bounded = readJsonFileBounded(p, HOOK_CONFIG_MAX_BYTES);
    if (bounded.ok && bounded.value && typeof bounded.value === "object") {
      const cfg = bounded.value as { plugin_runtime?: { hooks?: string } };
      return cfg.plugin_runtime ?? {};
    } /* oversize/corrupt/non-file: next candidate, never enables hooks */
  }
  return {};
}

// ---- Agent-side wiring ----------------------------------------------------------------

// ponytail: process-wide cache keyed by (manifest path, mtime) — one stat per
// tool call; manifest rewrites (tests, re-imports) invalidate automatically.
let cacheKey = "";
let cachedRunnables: Array<RegisteredHook & { importId: string }> = [];

export type ImportedHooksMode = "off" | "shadow" | "enforce";

/**
 * Resolve the imported-hooks mode. PROVISIONAL precedence (mirrors the
 * pre-shadow behaviour, extended narrowly): an explicit RA_PLUGIN_HOOKS
 * value wins ("on"→enforce, "shadow"→shadow, "0"/"off"/"opt-in"→off);
 * otherwise ra.json `plugin_runtime.hooks` decides ("on"/"shadow");
 * anything else — unknown, hostile, absent — is off. Shadow never
 * widens: it runs hooks but withholds the block.
 */
export function resolveImportedHooksMode(envValue: string | undefined, configValue: string | undefined): ImportedHooksMode {
  if (envValue === "on") return "enforce";
  if (envValue === "shadow") return "shadow";
  if (envValue === "0" || envValue === "off" || envValue === "opt-in") return "off";
  if (configValue === "on") return "enforce";
  if (configValue === "shadow") return "shadow";
  return "off";
}

const SHADOW_REASON_CAP = 500;

/** Append one shadow verdict to the shared hook audit (never throws). */
function recordImportedShadow(home: string, hook: RegisteredHook, raHook: string, decision: HookDecision): void {
  try {
    const auditPath = join(home, ".ra", "hooks-audit.jsonl");
    mkdirSync(dirname(auditPath), { recursive: true });
    const reason = typeof decision.reason === "string" ? decision.reason.slice(0, SHADOW_REASON_CAP) : undefined;
    appendFileSync(auditPath, `${JSON.stringify({
      at: new Date().toISOString(),
      hook: hook.id,
      event: raHook,
      action: "shadow-block",
      mode: "shadow",
      source: "imported-plugin",
      decision: decision.action,
      ...(reason ? { reason } : {}),
    })}\n`);
  } catch { /* audit is visibility, never a single point of failure */ }
}

/**
 * Run every enabled imported hook bound to `raHook` (e.g. "tool.execute.before").
 * Default-deny: returns { blocked: false } immediately (one stat) when no
 * hooks are enabled or the global opt-in is off. Shadow mode runs every
 * matching hook (per-rule verdicts), records would-blocks, and returns
 * them in `shadowed` with blocked:false. Never throws.
 */
export async function runImportedHooksFor(
  raHook: string,
  input: Record<string, unknown>,
  cwd: string,
  // ponytail: RA_PLUGIN_HOME is a test seam (os.homedir ignores env on macOS);
  // prod callers never set it.
  home = process.env.RA_PLUGIN_HOME ?? homedir(),
): Promise<{ blocked: boolean; reason?: string; shadowed?: Array<{ id: string; decision: HookDecisionAction; reason?: string }> }> {
  if (process.env.RA_PLUGIN_HOOKS === "0" || process.env.RA_PLUGIN_HOOKS === "off" || process.env.RA_PLUGIN_HOOKS === "opt-in") return { blocked: false };
  const path = join(home, ".ra", "imports.json");
  let key = "";
  try {
    key = `${path}:${statSync(path).mtimeMs}`;
  } catch {
    return { blocked: false }; // no manifest → nothing runnable
  }
  if (key !== cacheKey) {
    try {
      cachedRunnables = loadEnabledHooks(home, { onRefuse: (id, reason) => console.error(`[plugin] ${id}: ${reason}`) });
      cacheKey = key;
    } catch {
      cachedRunnables = [];
    }
  }
  const hooks = cachedRunnables.filter((h) => h.raHook === raHook);
  if (!hooks.length) return { blocked: false };
  const mode = resolveImportedHooksMode(process.env.RA_PLUGIN_HOOKS, readHooksPolicy(cwd).hooks);
  if (mode === "off") return { blocked: false };
  const shadowed: Array<{ id: string; decision: HookDecisionAction; reason?: string }> = [];
  for (const hook of hooks) {
    if (raHook === "tool.execute.before" && !hookApplies(hook, String(input.tool ?? ""))) continue;
    const res = await runHookCommand(hook, input, cwd);
    // "ask" proceeds in enforce today (no prompt surface on this path);
    // in shadow it is still a would-intervene verdict worth recording.
    if (res.decision.action === "block" || res.decision.action === "deny" || (mode === "shadow" && res.decision.action === "ask")) {
      if (mode === "enforce") {
        return { blocked: true, reason: res.decision.reason ?? `hook ${hook.id} denied` };
      }
      recordImportedShadow(home, hook, raHook, res.decision);
      shadowed.push({ id: hook.id, decision: res.decision.action, ...(res.decision.reason ? { reason: res.decision.reason.slice(0, SHADOW_REASON_CAP) } : {}) });
    }
  }
  return shadowed.length ? { blocked: false, shadowed } : { blocked: false };
}

/** Reset the process-local registry cache (tests re-import into fresh HOMEs). */
export function resetHookRuntimeCache(): void {
  cacheKey = "";
  cachedRunnables = [];
}

