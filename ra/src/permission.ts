// Permission engine — per-tool allow/ask/deny rules from config.

import type { RaConfig } from "../../anubis/src/config.ts";
import { guardCheck, type CheckFailureOptions } from "./check-failure.ts";
import { globMatch } from "./glob-match.ts";

export type Permission = "allow" | "ask" | "deny";

/** W1-m core bounds (PROVISIONAL, 2026-12-22): hostile/null shapes
 *  crashed the permission core or granted by accident (bogus rule
 *  value + autoApprove, mutable TOOL_VERBS poison). Unreadable =
 *  ask/deny, never allow, never raw throw; normal behaviour
 *  byte-identical. */
export const TOOL_VERBS = Object.freeze(["write", "edit", "multiedit", "read", "outline", "diagnose", "glob", "grep", "bash", "bash_bg", "bash_poll", "test", "webfetch", "websearch", "skill", "repomap", "todo", "task", "mcp", "question", "lspdefs", "lsprefs", "code", "done"] as const);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const THREW = Symbol("threw");
const safeGet = (v: unknown, key: string): unknown => {
  try { return isRecord(v) ? v[key] : undefined; } catch { return THREW; }
};
const asPermission = (v: unknown): Permission | undefined =>
  v === "allow" || v === "ask" || v === "deny" ? v : undefined;
/** W1-m entry bounds (2026-12-24): hostile getters/proxies in
 *  bashRules/whitelist/parent layers raw-threw, an empty bashLayers
 *  holder waved ANY shell command through (fail-open), an unreadable
 *  specific role rule fell through to a wildcard allow, and one
 *  hostile config value hid every restricted tool. Unreadable =
 *  narrow/deny by name, never allow, never raw throw. */
const MAX_SCAN = 1024;
const safeArray = (v: unknown): unknown[] | null => {
  if (!Array.isArray(v)) return null;
  try {
    const out: unknown[] = [];
    for (const item of v) { out.push(item); if (out.length >= MAX_SCAN) break; }
    return out;
  } catch { return null; }
};
const sanitizeRule = (r: unknown): BashRule | null => {
  const pattern = safeGet(r, "pattern");
  const level = asPermission(safeGet(r, "level"));
  return typeof pattern === "string" && level !== undefined ? { pattern, level } : null;
};
const sanitizeLayer = (layer: unknown): { rules: BashRule[]; fallback: Permission } => {
  const raw = safeArray(safeGet(layer, "rules"));
  // Unreadable rules may hide a deny — the whole layer denies,
  // whatever its fallback claims.
  if (raw === null) return { rules: [], fallback: "deny" };
  return {
    rules: raw.map(sanitizeRule).filter((r): r is BashRule => r !== null),
    fallback: asPermission(safeGet(layer, "fallback")) ?? "deny",
  };
};
export interface BashRule { pattern: string; level: Permission }
export interface AgentCapabilities {
  readonly tools: ReadonlySet<string>;
  readonly readOnly: boolean;
  readonly bashLayers: ReadonlyArray<{ rules: ReadonlyArray<BashRule>; fallback: Permission }>;
}
const permissionVerb = (verb: string) => verb === "multiedit" ? "edit" : verb === "outline" ? "read" : verb === "code" ? "bash" : verb === "diagnose" || verb === "test" || verb === "bash_bg" || verb === "bash_poll" ? "bash" : verb === "repomap" || verb === "lspdefs" || verb === "lsprefs" ? "read" : verb;

/** A child can narrow its inherited capabilities, never expand them. */
export function resolveCapabilities(config: RaConfig, role: Record<string, Permission> = {}, whitelist?: string[], bashRules: BashRule[] = [], parent?: AgentCapabilities): AgentCapabilities {
  // Unreadable config/role = deny-all (done only); a present-but-
  // unreadable whitelist/rules/parent narrows, never widens.
  const cfgOk = isRecord(config);
  const roleOk = isRecord(role);
  const rawRules = safeArray(bashRules);
  const rulesOk = rawRules !== null;
  const safeRules: BashRule[] = rawRules === null ? []
    : rawRules.map(sanitizeRule).filter((r): r is BashRule => r !== null);
  const level = (tool: string): Permission => {
    if (!roleOk) return "deny";
    // An unreadable specific rule never falls through to a wildcard
    // allow — it asks (broker decides / headless denies by name).
    const own = safeGet(role, tool);
    if (own === THREW) return "ask";
    const ownLevel = asPermission(own);
    if (ownLevel !== undefined) return ownLevel;
    if (tool === "write") {
      const edit = safeGet(role, "edit");
      if (edit === THREW) return "ask";
      const editLevel = asPermission(edit);
      if (editLevel !== undefined) return editLevel;
    }
    const star = safeGet(role, "*");
    if (star === THREW) return "ask";
    return asPermission(star) ?? (own !== undefined || star !== undefined ? "ask" : "allow");
  };
  const roleAllows = (verb: string) => {
    const permission = permissionVerb(verb);
    const allowed = verb !== "diagnose" && permission === "bash" && safeRules.some(r => r.level === "allow") ? true : level(permission) !== "deny";
    // P8 W1-B1: `ask` tools stay in the capability set — the approval
    // broker decides at call time (prompt interactively, named
    // fail-closed denial headless). Excluding them here was the
    // silent-deny: an ask rule behaved exactly like deny.
    return allowed && toolPermission(config, permission) !== "deny" && toolPermission(config, verb) !== "deny";
  };
  // P8 W1-B1: read-only derives from DENY only — ask keeps write/edit
  // capable so the broker can prompt (or deny by name headless).
  const rawParentTools = parent === undefined ? undefined : safeGet(parent, "tools");
  const parentTools = parent === undefined ? undefined
    : (rawParentTools instanceof Set ? rawParentTools as Set<unknown> : new Set());
  const rawParentLayers = parent === undefined ? [] : safeArray(safeGet(parent, "bashLayers"));
  const parentLayers = parent === undefined ? []
    : (rawParentLayers === null ? [{ rules: [], fallback: "deny" as Permission }] : rawParentLayers.map(sanitizeLayer));
  const readOnly = !cfgOk || !roleOk || safeGet(parent, "readOnly") === true || process.env.RA_SANDBOX === "read-only" || safeGet(safeGet(config, "sandbox"), "mode") === "read-only" ||
    ((toolPermission(config, "write") === "deny" || level("write") === "deny") && (toolPermission(config, "edit") === "deny" || level("edit") === "deny"));
  const rawNames = whitelist === undefined ? undefined : safeArray(whitelist);
  const names = whitelist === undefined ? undefined
    : rawNames === null ? [] : rawNames.filter((t): t is string => typeof t === "string").map(t => t.toLowerCase());
  const parentHas = (verb: string): boolean => {
    if (!parentTools) return true;
    try { return parentTools.has(verb) === true; } catch { return false; }
  };
  const tools = new Set(TOOL_VERBS.filter(verb => verb === "done" ||
    (cfgOk && roleOk && (!names || names.includes(verb)) && roleAllows(verb) && parentHas(verb) &&
      !(readOnly && ["write", "edit", "multiedit", "todo", "mcp", "bash_bg", "code"].includes(verb)))));
  return { tools, readOnly, bashLayers: [...parentLayers, { rules: safeRules, fallback: rulesOk ? level("bash") : "deny" }] };
}

export function assertTool(capabilities: AgentCapabilities | undefined, verb: string): void {
  if (capabilities === undefined) return;
  const tools = safeGet(capabilities, "tools");
  let permitted = false;
  if (typeof verb === "string" && tools instanceof Set) {
    try { permitted = tools.has(verb) === true; } catch { permitted = false; }
  }
  if (!permitted) {
    throw new Error(`Tool '${typeof verb === "string" ? verb.slice(0, 80) : "?"}' is not permitted by inherited agent capabilities`);
  }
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
  if (typeof command !== "string") return null;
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

function bashSegmentAllowed(layer: unknown, segment: string): boolean {
  const { rules, fallback } = sanitizeLayer(layer);
  const match = rules.find(r => r.pattern !== "*" && globMatch(r.pattern, segment));
  return (match?.level ?? fallback) === "allow";
}

export function assertBash(capabilities: AgentCapabilities | undefined, command: string, opts: CheckFailureOptions = {}): void {
  if (capabilities === undefined) return;
  const layers = safeArray(safeGet(capabilities, "bashLayers"));
  // Empty/unreadable layers = corrupt holder: fail CLOSED by name.
  // (Pre-fix, bashLayers: [] waved any command through unchecked.)
  if (typeof command !== "string" || !command.trim() || layers === null || layers.length === 0) {
    throw new Error("Shell command is not permitted by inherited agent capabilities");
  }
  const segments = splitShellSegments(command);
  if (segments === null) {
    // Cannot-check: substitution or unbalanced quotes hide what
    // would run. Stop by default (P6.4); proceed mode falls back
    // to the legacy whole-string check, labelled.
    guardCheck("bash-policy", `command cannot be checked segment-wise (substitution or unbalanced quotes): ${command.trim().slice(0, 120)}`, opts);
    for (const layer of layers) {
      if (!bashSegmentAllowed(layer, command.trim())) throw new Error("Shell command is not permitted by inherited agent capabilities");
    }
    return;
  }
  for (const segment of segments) {
    for (const layer of layers) {
      if (!bashSegmentAllowed(layer, segment)) {
        throw new Error(`Shell command is not permitted by inherited agent capabilities (segment: ${segment.slice(0, 120)})`);
      }
    }
  }
}

/** Map a tool name to its permission rule. Defaults to "allow" when unset. */
export function toolPermission(config: RaConfig, tool: string): Permission {
  if (!isRecord(config) || typeof tool !== "string" || !tool) return "ask";
  const permission = safeGet(config, "permission");
  if (permission === undefined) return "allow";
  if (!isRecord(permission)) return "ask";
  const rawRules = safeGet(permission, "tool");
  if (rawRules === undefined) return "allow";
  if (!isRecord(rawRules)) return "ask";
  const pick = (key: string) => {
    const v = safeGet(rawRules, key);
    return v === undefined ? undefined : asPermission(v) ?? "ask" as Permission;
  };
  const own = pick(tool) ?? (tool === "write" ? pick("edit") : tool === "code" ? pick("bash") : undefined) ?? pick("*") ?? "allow";
  // Import-safety (2026-12-27): Claude settings import stores rules
  // namespaced (`claude:<verb>`, `claude:<verb>:Read(./.env)`) so an
  // import can never overwrite the user's own keys — but enforcement
  // never read them, so an imported deny (incl. secret-path rules)
  // was recorded, reported, and silently inert: the exact drop the
  // Codex/OpenCode migration audit flagged. Imported rules now
  // NARROW only, never widen (same posture as env recorded-not-
  // applied): bare deny → deny, bare ask → ask floor; a specifier
  // deny/ask cannot be evaluated at verb level, so it floors at ask
  // (broker decides, headless denies by name) instead of vanishing;
  // imported allow grants nothing. Most restrictive wins over the
  // user's own rule — deleting the claude: key lifts it. Unreadable
  // imported values floor at ask, never allow.
  const rank = (p: Permission) => p === "deny" ? 2 : p === "ask" ? 1 : 0;
  let floor: Permission = "allow";
  const verbs = tool === "write" ? [tool, "edit"] : tool === "code" ? [tool, "bash"] : [tool];
  for (const verb of verbs) {
    const bare = pick(`claude:${verb}`);
    if (bare !== undefined && rank(bare) > rank(floor)) floor = bare;
  }
  let keys: string[] = [];
  try { keys = Object.keys(rawRules).slice(0, MAX_SCAN); } catch { floor = rank(floor) < 1 ? "ask" : floor; }
  for (const key of keys) {
    if (floor === "deny") break;
    if (!verbs.some((verb) => key.startsWith(`claude:${verb}:`))) continue;
    const v = pick(key);
    if (v !== undefined && v !== "allow" && floor === "allow") floor = "ask";
  }
  return rank(floor) > rank(own) ? floor : own;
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
  // ask mode: only an exact-true approval grants; a throwing or
  // non-boolean approver denies.
  const onAsk = safeGet(opts, "onAsk");
  if (typeof onAsk === "function") {
    try { return (onAsk as (t: string) => unknown)(tool) === true; } catch { return false; }
  }
  return safeGet(opts, "autoApprove") === true;
}

/** List tools that are explicitly denied or require approval. */
export function restrictedTools(config: RaConfig): string[] {
  const rules = safeGet(safeGet(config, "permission"), "tool");
  if (!isRecord(rules)) return [];
  let keys: string[];
  try { keys = Object.keys(rules).slice(0, MAX_SCAN); } catch { return ["*"]; }
  // Per-entry: one unreadable value lists its own tool as restricted
  // (unreadable ≠ allow) instead of hiding every restriction.
  return keys.filter(k => safeGet(rules, k) !== "allow");
}
