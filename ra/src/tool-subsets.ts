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

export const ROLE_TOOL_SUBSETS: Record<string, string[]> = {
  scout: [...READ_TOOLS, "webfetch", "websearch", "skill", "todo", "mcp", ...ALWAYS],
  planner: [...READ_TOOLS, "webfetch", "websearch", "skill", "todo", "task", "mcp", ...ALWAYS],
  builder: ["write", "edit", "multiedit", "move", "read", "outline", "diagnose", "glob", "grep", "bash", "code", "bash_bg", "bash_poll", "test", "todo", "task", "mcp", ...ALWAYS],
  critic: [...READ_TOOLS, ...ALWAYS],
  verify: ["read", "grep", "glob", "test", "bash", "bash_bg", "bash_poll", ...ALWAYS],
  docs: ["read", "write", "edit", "move", "glob", "grep", ...ALWAYS],
};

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
  const direct = ROLE_TOOL_SUBSETS[role];
  if (direct) return { role, verbs: new Set(direct), label: `${role} subset (${direct.length} tools)` };
  const mapped = AGENT_ROLE_SUBSETS[role];
  if (mapped) {
    const verbs = ROLE_TOOL_SUBSETS[mapped]!;
    return { role: mapped, verbs: new Set(verbs), label: `${mapped} subset via ${role} (${verbs.length} tools)` };
  }
  return { role, verbs: null, label: `full tool set (no subset defined for role '${role}')` };
}

/** Is `verb` allowed under this subset? Full set allows everything. */
export function subsetAllows(subset: ToolSubset, verb: string): boolean {
  return subset.verbs === null || subset.verbs.has(verb.toLowerCase());
}

/** The named refusal an out-of-subset call receives. */
export function subsetRefusal(subset: ToolSubset, verb: string): string {
  const allowed = subset.verbs ? [...subset.verbs].sort().join(", ") : "all";
  return `Error: tool '${verb.toUpperCase()}' is outside the ${subset.role} tool subset (task-fit subsetting, P6.4). Allowed here: ${allowed}. Use an allowed tool, or finish with DONE and let the lead re-scope the task.`;
}
