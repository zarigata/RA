// Permission engine — per-tool allow/ask/deny rules from config.

import type { RaConfig } from "../../anubis/src/config.ts";
import { guardCheck, type CheckFailureOptions } from "./check-failure.ts";

export type Permission = "allow" | "ask" | "deny";

export const TOOL_VERBS = ["write", "edit", "multiedit", "read", "outline", "diagnose", "glob", "grep", "bash", "bash_bg", "bash_poll", "test", "webfetch", "websearch", "skill", "repomap", "todo", "task", "mcp", "question", "lspdefs", "lsprefs", "code", "done"] as const;
export interface BashRule { pattern: string; level: Permission }
export interface AgentCapabilities {
  readonly tools: ReadonlySet<string>;
  readonly readOnly: boolean;
  readonly bashLayers: ReadonlyArray<{ rules: ReadonlyArray<BashRule>; fallback: Permission }>;
}
const permissionVerb = (verb: string) => verb === "multiedit" ? "edit" : verb === "outline" ? "read" : verb === "code" ? "bash" : verb === "diagnose" || verb === "test" || verb === "bash_bg" || verb === "bash_poll" ? "bash" : verb === "repomap" || verb === "lspdefs" || verb === "lsprefs" ? "read" : verb;

/** A child can narrow its inherited capabilities, never expand them. */
export function resolveCapabilities(config: RaConfig, role: Record<string, Permission> = {}, whitelist?: string[], bashRules: BashRule[] = [], parent?: AgentCapabilities): AgentCapabilities {
  const level = (tool: string) => role[tool] ?? (tool === "write" ? role.edit : undefined) ?? role["*"] ?? "allow";
  const roleAllows = (verb: string) => {
    const permission = permissionVerb(verb);
    const allowed = verb !== "diagnose" && permission === "bash" && bashRules.some(r => r.level === "allow") ? true : level(permission) !== "deny";
    // P8 W1-B1: `ask` tools stay in the capability set — the approval
    // broker decides at call time (prompt interactively, named
    // fail-closed denial headless). Excluding them here was the
    // silent-deny: an ask rule behaved exactly like deny.
    return allowed && toolPermission(config, permission) !== "deny" && toolPermission(config, verb) !== "deny";
  };
  // P8 W1-B1: read-only derives from DENY only — ask keeps write/edit
  // capable so the broker can prompt (or deny by name headless).
  const readOnly = parent?.readOnly === true || process.env.RA_SANDBOX === "read-only" || config.sandbox?.mode === "read-only" ||
    ((toolPermission(config, "write") === "deny" || level("write") === "deny") && (toolPermission(config, "edit") === "deny" || level("edit") === "deny"));
  const names = whitelist?.map(t => t.toLowerCase());
  const tools = new Set(TOOL_VERBS.filter(verb => verb === "done" ||
    ((!names || names.includes(verb)) && roleAllows(verb) && (!parent || parent.tools.has(verb)) &&
      !(readOnly && ["write", "edit", "multiedit", "todo", "mcp", "bash_bg", "code"].includes(verb)))));
  return { tools, readOnly, bashLayers: [...(parent?.bashLayers ?? []), { rules: bashRules, fallback: level("bash") }] };
}

export function assertTool(capabilities: AgentCapabilities | undefined, verb: string): void {
  if (capabilities && !capabilities.tools.has(verb)) throw new Error(`Tool '${verb}' is not permitted by inherited agent capabilities`);
}

/**
 * Split a shell command into the segments that would actually run
 * (`&&`, `||`, `;`, `|`, `&`, newline — quote-aware). Returns null
 * when the command cannot be checked segment-wise: command/process
 * substitution (`$(…)`, backticks, `<(…)`) hides the real command,
 * and unbalanced quotes hide the segment boundaries. Null is a
 * cannot-check moment (P6.4) — the caller must not fall back to
 * whole-string matching silently.
 */
export function splitShellSegments(command: string): string[] | null {
  const segments: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote === "'") {
      cur += c;
      if (c === "'") quote = null;
      continue;
    }
    if (c === "\\" && quote !== "'") { cur += c + (command[i + 1] ?? ""); i++; continue; }
    if (c === "'" && quote === null) { quote = "'"; cur += c; continue; }
    if (c === '"') { quote = quote === '"' ? null : '"'; cur += c; continue; }
    // Substitution executes in double quotes and unquoted, never in '…'.
    if (c === "`") return null;
    if (c === "$" && command[i + 1] === "(") return null;
    if ((c === "<" || c === ">") && command[i + 1] === "(") return null;
    if (quote === null) {
      const two = command.slice(i, i + 2);
      if (two === "&&" || two === "||") { segments.push(cur); cur = ""; i++; continue; }
      if (c === ";" || c === "|" || c === "&" || c === "\n") { segments.push(cur); cur = ""; continue; }
    }
    cur += c;
  }
  if (quote !== null) return null;
  segments.push(cur);
  return segments.map((s) => s.trim()).filter(Boolean);
}

function bashSegmentAllowed(layer: { rules: ReadonlyArray<BashRule>; fallback: Permission }, segment: string): boolean {
  const match = layer.rules.find(r => r.pattern !== "*" && new RegExp("^" + r.pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$").test(segment));
  return (match?.level ?? layer.fallback) === "allow";
}

export function assertBash(capabilities: AgentCapabilities | undefined, command: string, opts: CheckFailureOptions = {}): void {
  if (!capabilities) return;
  const segments = splitShellSegments(command);
  if (segments === null) {
    // Cannot-check: substitution or unbalanced quotes hide what
    // would run. Stop by default (P6.4); proceed mode falls back
    // to the legacy whole-string check, labelled.
    guardCheck("bash-policy", `command cannot be checked segment-wise (substitution or unbalanced quotes): ${command.trim().slice(0, 120)}`, opts);
    for (const layer of capabilities.bashLayers) {
      if (!bashSegmentAllowed(layer, command.trim())) throw new Error("Shell command is not permitted by inherited agent capabilities");
    }
    return;
  }
  for (const segment of segments) {
    for (const layer of capabilities.bashLayers) {
      if (!bashSegmentAllowed(layer, segment)) {
        throw new Error(`Shell command is not permitted by inherited agent capabilities (segment: ${segment.slice(0, 120)})`);
      }
    }
  }
}

/** Map a tool name to its permission rule. Defaults to "allow" when unset. */
export function toolPermission(config: RaConfig, tool: string): Permission {
  const rules = config.permission?.tool ?? {};
  return rules[tool] ?? (tool === "write" ? rules.edit : tool === "code" ? rules.bash : undefined) ?? rules["*"] ?? "allow";
}

/**
 * Decide whether a tool call may proceed.
 * - allow → true
 * - deny  → false
 * - ask   → depends on `autoApprove`: if true, proceed; if false (headless), deny.
 *
 * When `onAsk` is provided, it's called for `ask` rules to get interactive
 * approval. In TUI mode this can prompt the user; in headless mode it auto-denies.
 */
export function canRunTool(
  config: RaConfig,
  tool: string,
  opts?: { autoApprove?: boolean; onAsk?: (tool: string) => boolean },
): boolean {
  const perm = toolPermission(config, tool);
  if (perm === "allow") return true;
  if (perm === "deny") return false;
  // ask mode
  if (opts?.onAsk) return opts.onAsk(tool);
  return opts?.autoApprove ?? false;
}

/** List tools that are explicitly denied or require approval. */
export function restrictedTools(config: RaConfig): string[] {
  const rules = config.permission?.tool ?? {};
  return Object.entries(rules)
    .filter(([, v]) => v !== "allow")
    .map(([k]) => k);
}
