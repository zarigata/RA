// Subagent tree — tracks spawned subagents and renders a visual tree for the TUI.
// When a agent spawns a subagent via TASK, the tree records the parent→child
// relationship and can render it as an indented tree.

import { t } from "../i18n.ts";
import { roleDisplayName } from "../../../anubis/src/ui.ts";

export interface SubagentNode {
  role: string;
  task: string;
  status: "running" | "done" | "error" | "cancelled";
  model?: string;
  started?: number;
  ended?: number;
  result?: string;
  children: SubagentNode[];
  depth: number;
}

/** W1-m entry bounds (PROVISIONAL): role/task/result and node shape
 *  cross delegate boundaries, so junk must degrade, never throw,
 *  coerce into invented text, or inject terminal controls/newlines
 *  into the render. Stored strings are control-stripped and capped;
 *  total tracked nodes, nesting depth, render lines and flatten
 *  output are capped (over-cap spawns return a detached, finishable
 *  node); render/flatten walk iteratively with a cycle guard, so a
 *  mutated/cyclic/deep node graph cannot stack-overflow or emit
 *  unbounded output. Normal trees render byte-identical. */
export const TREE_ROLE_MAX_CHARS = 128;
export const TREE_TASK_MAX_CHARS = 4_096;
export const TREE_MODEL_MAX_CHARS = 128;
export const TREE_MAX_NODES = 4_096;
export const TREE_MAX_DEPTH = 128;

const STATUSES = new Set(["running", "done", "error", "cancelled"]);

/** String or "" — junk (incl. throwing-toString) is never coerced.
 *  C0/C1 controls (ESC, newline, tab…) become spaces so stored and
 *  rendered text can never break out of its line or drive the TTY. */
function cleanStr(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  return v.slice(0, max).replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
}

function cleanResult(v: unknown, max: number): string | undefined {
  return typeof v === "string" ? cleanStr(v, max) : undefined;
}

/** Field read that survives throwing getters on mutated nodes. */
function safeGet(obj: unknown, key: string): unknown {
  try {
    return (obj as Record<string, unknown>)?.[key];
  } catch {
    return undefined;
  }
}

function safeDepth(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.min(TREE_MAX_DEPTH, Math.max(0, Math.floor(v)))
    : 0;
}

export class SubagentTree {
  private root: SubagentNode | null = null;
  private stack: SubagentNode[] = [];
  private nodeCount = 0;

  private makeNode(role: unknown, task: unknown, depth: number): SubagentNode {
    return {
      role: cleanStr(role, TREE_ROLE_MAX_CHARS),
      task: cleanStr(task, TREE_TASK_MAX_CHARS),
      status: "running", children: [], depth, started: Date.now(),
    };
  }

  /** Start tracking a root agent (e.g. ptah). */
  startRoot(role: string, task: string): SubagentNode {
    this.root = this.makeNode(role, task, 0);
    this.stack = [this.root];
    this.nodeCount = 1;
    return this.root;
  }

  /** Explicit ownership is safe when sibling agents complete out of order. */
  beginNode(role: string, task: string, parent: SubagentNode): SubagentNode {
    const parentDepth = safeDepth(safeGet(parent, "depth"));
    const node = this.makeNode(role, task, Math.min(TREE_MAX_DEPTH, parentDepth + 1));
    node.started = Date.now();
    // Junk/frozen/non-array-children parent, over-depth, or node cap:
    // return the node detached (still finishable), never throw.
    if (parent && typeof parent === "object" && parentDepth < TREE_MAX_DEPTH
      && this.nodeCount < TREE_MAX_NODES) {
      try {
        const children = safeGet(parent, "children");
        if (Array.isArray(children)) {
          children.push(node);
          this.nodeCount++;
        }
      } catch { /* frozen children: detached */ }
    }
    return node;
  }

  finishNode(node: SubagentNode, status: SubagentNode["status"], result?: string): void {
    if (!node || typeof node !== "object") return;
    try {
      // Junk status reads as error, never as a misleading done tick.
      node.status = STATUSES.has(status) ? status : "error";
      node.result = cleanResult(result, 300);
      node.ended = Date.now();
    } catch { /* frozen node: degrade, never throw */ }
  }

  /** Begin a subagent spawn. Must be called inside the parent's execution. */
  spawn(role: string, task: string): SubagentNode {
    const parent = this.stack[this.stack.length - 1] ?? this.root;
    const parentDepth = parent ? safeDepth(safeGet(parent, "depth")) : 0;
    const node = this.makeNode(role, task, Math.min(TREE_MAX_DEPTH, parentDepth + 1));
    delete node.started; // spawn nodes historically carry no start stamp
    if (parent && parentDepth < TREE_MAX_DEPTH && this.nodeCount < TREE_MAX_NODES) {
      try {
        const children = safeGet(parent, "children");
        if (Array.isArray(children)) {
          children.push(node);
          this.nodeCount++;
        }
      } catch { /* detached */ }
    }
    if (this.stack.length < TREE_MAX_NODES) this.stack.push(node);
    return node;
  }

  /** Mark the current subagent as complete. */
  complete(result?: string): void {
    const node = this.stack.pop();
    if (node) {
      try {
        node.status = "done";
        node.result = cleanResult(result, 200);
      } catch { /* frozen */ }
    }
  }

  /** Mark the current subagent as errored. */
  error(msg?: string): void {
    const node = this.stack.pop();
    if (node) {
      try {
        node.status = "error";
        node.result = cleanResult(msg, 200);
      } catch { /* frozen */ }
    }
  }

  /** Reset the tree for a new run. */
  clear(): void {
    this.root = null;
    this.stack = [];
    this.nodeCount = 0;
  }

  /** Whether any agents have been tracked. */
  get hasTree(): boolean {
    return this.root !== null;
  }

  /** Render the tree as a string with indentation and status indicators. */
  render(env: Record<string, string | undefined> = process.env): string {
    if (!this.root) return "";
    const lines: string[] = [t("╭ subagents ──────────────")];
    let truncated = false;
    // Iterative DFS (order-identical to the old recursion) with a
    // cycle guard and node cap: mutated graphs cannot overflow.
    const seen = new Set<unknown>();
    const work: Array<{ node: unknown; prefix: string; depth: number }> =
      [{ node: this.root, prefix: "", depth: 0 }];
    while (work.length > 0) {
      if (seen.size >= TREE_MAX_NODES) { truncated = true; break; }
      const { node, prefix, depth } = work.pop()!;
      if (!node || typeof node !== "object" || seen.has(node)) {
        if (node && typeof node === "object") truncated = true;
        continue;
      }
      seen.add(node);
      const status = safeGet(node, "status");
      const icon = status === "running" ? "⏳" : status === "done" ? "✓"
        : status === "cancelled" ? "⏹" : "✗";
      const taskClean = cleanStr(safeGet(node, "task"), TREE_TASK_MAX_CHARS);
      const task = taskClean.length > 60 ? taskClean.slice(0, 57) + "…" : taskClean;
      const role = cleanStr(
        roleDisplayName(cleanStr(safeGet(node, "role"), TREE_ROLE_MAX_CHARS), env),
        TREE_ROLE_MAX_CHARS,
      );
      const model = cleanStr(safeGet(node, "model"), TREE_MODEL_MAX_CHARS).trim();
      lines.push(`${prefix}${icon} ${role}${model ? ` [${model}]` : ""}: ${task}`);
      if (depth >= TREE_MAX_DEPTH) {
        const kids = safeGet(node, "children");
        if (Array.isArray(kids) && kids.length > 0) truncated = true;
        continue;
      }
      const children = safeGet(node, "children");
      if (Array.isArray(children)) {
        for (let i = children.length - 1; i >= 0; i--) {
          work.push({ node: children[i], prefix: prefix + "  ", depth: depth + 1 });
        }
      }
    }
    if (truncated) lines.push("  … (tree truncated)");
    lines.push("╰─");
    return lines.join("\n");
  }

  /** Get a flat list of all nodes (for testing or compact display). */
  flatten(): SubagentNode[] {
    if (!this.root) return [];
    const out: SubagentNode[] = [];
    const seen = new Set<unknown>();
    const work: unknown[] = [this.root];
    while (work.length > 0 && out.length < TREE_MAX_NODES) {
      const node = work.pop();
      if (!node || typeof node !== "object" || seen.has(node)) continue;
      seen.add(node);
      out.push(node as SubagentNode);
      const children = safeGet(node, "children");
      if (Array.isArray(children)) {
        for (let i = children.length - 1; i >= 0; i--) work.push(children[i]);
      }
    }
    return out;
  }
}
