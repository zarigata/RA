// Task-fit tool subsets (P6.4 — IBM VAKRA/CUGA lesson).
//
// IBM took one open model from 28% → 53% on multi-step tasks with
// three harness settings, one of which was handing the model only
// the tools that fit its task. A scout that can WRITE will
// eventually write; a critic that can BASH will wander. RA's rule:
// each role is handed only fitting verbs, the subset is recorded in
// the run record, and an out-of-subset call is refused by name.
//
// OUTPUT (retrieval of shaped tool output) and DONE are in every
// subset: retrieval is reading your own output, not a capability.

export interface ToolSubset {
  /** Role the subset was resolved for. */
  role: string;
  /** Allowed verbs (lowercase), or null = full set. */
  verbs: ReadonlySet<string> | null;
  /** Human label for run records and refusals. */
  label: string;
}

const READ_TOOLS = ["read", "outline", "diagnose", "glob", "grep", "repomap", "lspdefs", "lsprefs"];
const ALWAYS = ["output", "done", "question"];

// W1-m: frozen — pushed poison must never widen a role subset
// (critic + "bash" was the probe grant).
export const ROLE_TOOL_SUBSETS: Record<string, readonly string[]> = Object.freeze({
  scout: [...READ_TOOLS, "webfetch", "websearch", "skill", "todo", "mcp", ...ALWAYS],
  planner: [...READ_TOOLS, "webfetch", "websearch", "skill", "todo", "task", "mcp", ...ALWAYS],
  builder: ["write", "edit", "multiedit", "move", "read", "outline", "diagnose", "glob", "grep", "bash", "code", "bash_bg", "bash_poll", "test", "todo", "task", "mcp", ...ALWAYS],
  critic: [...READ_TOOLS, ...ALWAYS],
  verify: ["read", "grep", "glob", "test", "bash", "bash_bg", "bash_poll", ...ALWAYS],
  docs: ["read", "write", "edit", "move", "glob", "grep", ...ALWAYS],
});
for (const verbs of Object.values(ROLE_TOOL_SUBSETS)) Object.freeze(verbs);

/** Agent-role → subset-role mapping for the standalone runner. */
const AGENT_ROLE_SUBSETS: Record<string, string> = {
  ptah: "builder",
  thoth: "planner",
  scout: "scout",
};

/**
 * Resolve the tool subset for a role. Legion subagent roles map
 * directly; runner agent roles map via AGENT_ROLE_SUBSETS; anything
 * else gets the full set, labelled — never silently restricted.
 */
export function toolSubsetForRole(role: string): ToolSubset {
  // W1-m: unreadable role = deny-all subset, never the full set;
  // own-property lookups only ("constructor"/"__proto__" are unknown
  // string roles = full set labelled, per the documented rule).
  if (typeof role !== "string" || !role) {
    return { role: "(unreadable)", verbs: new Set(), label: "no tools (unreadable role)" };
  }
  const direct = Object.prototype.hasOwnProperty.call(ROLE_TOOL_SUBSETS, role)
    ? ROLE_TOOL_SUBSETS[role] : undefined;
  if (direct) return { role, verbs: new Set(direct), label: `${role} subset (${direct.length} tools)` };
  const mapped = Object.prototype.hasOwnProperty.call(AGENT_ROLE_SUBSETS, role)
    ? AGENT_ROLE_SUBSETS[role] : undefined;
  if (mapped) {
    const verbs = ROLE_TOOL_SUBSETS[mapped]!;
    return { role: mapped, verbs: new Set(verbs), label: `${mapped} subset via ${role} (${verbs.length} tools)` };
  }
  return { role, verbs: null, label: `full tool set (no subset defined for role '${role}')` };
}

/** Is `verb` allowed under this subset? Full set allows everything. */
export function subsetAllows(subset: ToolSubset, verb: string): boolean {
  // W1-m: unreadable subset/verb denies; full set only for a shaped
  // subset (verbs null + named role), never a forged/string verbs.
  if (!subset || typeof subset !== "object" || typeof verb !== "string" || !verb) return false;
  if (subset.verbs === null) return typeof subset.role === "string" && subset.role.length > 0;
  return subset.verbs instanceof Set && subset.verbs.has(verb.toLowerCase());
}

/** The named refusal an out-of-subset call receives. */
export function subsetRefusal(subset: ToolSubset, verb: string): string {
  const shaped = subset && typeof subset === "object" ? subset : undefined;
  const allowed = shaped?.verbs instanceof Set ? [...shaped.verbs].sort().join(", ") : shaped ? "all" : "none";
  const role = typeof shaped?.role === "string" && shaped.role ? shaped.role : "(unreadable)";
  const shown = typeof verb === "string" && verb ? verb.toUpperCase() : "(unreadable)";
  return `Error: tool '${shown}' is outside the ${role} tool subset (task-fit subsetting, P6.4). Allowed here: ${allowed}. Use an allowed tool, or finish with DONE and let the lead re-scope the task.`;
}
