// tests/tui-tree-entry-bounds.test.ts — W1-m hostile-bounds:
// tui/tree.ts entry delegate (SubagentTree). Junk role/task/result/
// parent/status degrade without throwing or coercing, terminal
// controls never reach the render, node/depth/output caps hold,
// and cyclic/deep mutated graphs cannot stack-overflow.
// Valid trees render byte-identical. Recorded/mocked only.
import { describe, expect, test } from "bun:test";
import {
  SubagentTree, TREE_MAX_DEPTH, TREE_MAX_NODES, TREE_ROLE_MAX_CHARS, TREE_TASK_MAX_CHARS,
} from "../src/tui/tree.ts";

// biome-ignore lint/suspicious/noExplicitAny: hostile entry values
const hostile = (v: unknown): any => v;
const evil = { toString() { throw new Error("boom /home/secret"); } };

describe("tui tree entry bounds", () => {
  test("valid tree renders byte-identical", () => {
    const tr = new SubagentTree();
    tr.startRoot("ptah", "build app");
    tr.spawn("explore", "find files");
    tr.complete("found 2 files");
    tr.spawn("general", "write tests");
    tr.complete("tests written");
    tr.complete("app built");
    expect(tr.render({})).toBe(
      "╭ subagents ──────────────\n✓ builder: build app\n  ✓ explore: find files\n  ✓ general: write tests\n╰─",
    );
    expect(tr.flatten().map((n) => [n.role, n.status, n.depth])).toEqual([
      ["ptah", "done", 0], ["explore", "done", 1], ["general", "done", 1],
    ]);
    const long = new SubagentTree();
    const n = long.startRoot("explore", "x".repeat(61));
    n.model = "qwen";
    expect(long.render({})).toContain(`explore [qwen]: ${"x".repeat(57)}…`);
  });

  test("junk role/task/result never throw or coerce", () => {
    for (const v of [123, null, undefined, {}, [], evil]) {
      const tr = new SubagentTree();
      const root = tr.startRoot(hostile(v), hostile(v));
      expect(root.role).toBe("");
      expect(root.task).toBe("");
      tr.spawn(hostile(v), hostile(v));
      tr.complete(hostile(v));
      tr.error(hostile(v));
      expect(tr.render({})).not.toContain("123");
      expect(tr.flatten()[1].result).toBeUndefined();
    }
  });

  test("huge/control-laden strings are capped and cannot inject lines or ESC", () => {
    const tr = new SubagentTree();
    const n = tr.startRoot("r".repeat(100_000), "x\x1b[31mRED\nINJECTED");
    n.model = hostile("m".repeat(100_000) + "\nINJ2");
    expect(n.role.length).toBe(TREE_ROLE_MAX_CHARS);
    const s = tr.render({});
    expect(s).not.toContain("\x1b");
    expect(s.split("\n").length).toBe(3);
    expect(s.length).toBeLessThan(400);
    const big = new SubagentTree();
    expect(big.startRoot("a", "y".repeat(100_000)).task.length).toBe(TREE_TASK_MAX_CHARS);
  });

  test("junk parent/status/node degrade detached or error, never throw", () => {
    const tr = new SubagentTree();
    tr.startRoot("a", "b");
    for (const p of [null, undefined, 42, "x", evil,
      { depth: Infinity, children: "no" }, { depth: -5, children: null },
      { depth: 1.9, children: Object.freeze([]) }]) {
      const node = tr.beginNode("c", "d", hostile(p));
      expect(node.status).toBe("running");
      tr.finishNode(node, "done", "ok");
      expect(node.status).toBe("done");
    }
    const root = tr.flatten()[0];
    tr.finishNode(root, hostile("bogus"), hostile(evil));
    expect(root.status).toBe("error"); // never a misleading done tick
    expect(root.result).toBeUndefined();
    tr.finishNode(hostile(null), "done");
    tr.finishNode(hostile(Object.freeze({})), "done");
  });

  test("node and depth caps: over-cap spawns detach but stay finishable", () => {
    const tr = new SubagentTree();
    const root = tr.startRoot("a", "b");
    for (let i = 0; i < TREE_MAX_NODES + 500; i++) tr.beginNode("c", "d", root);
    expect(tr.flatten().length).toBe(TREE_MAX_NODES);
    expect(tr.render({}).split("\n").length).toBeLessThanOrEqual(TREE_MAX_NODES + 3);
    const deep = new SubagentTree();
    let p = deep.startRoot("a", "b");
    for (let i = 0; i < 100_000; i++) p = deep.beginNode("c", "d", p);
    expect(p.depth).toBeLessThanOrEqual(TREE_MAX_DEPTH);
    expect(deep.flatten().length).toBe(TREE_MAX_DEPTH + 1);
    deep.finishNode(p, "done");
    expect(p.status).toBe("done");
  });

  test("cyclic/mutated graphs render and flatten without overflow", () => {
    const tr = new SubagentTree();
    const n = tr.startRoot("a", "b");
    n.children.push(n);
    expect(tr.flatten().length).toBe(1);
    expect(tr.render({})).toContain("truncated");
    const junk = new SubagentTree();
    const j = hostile(junk.startRoot("a", "b"));
    j.task = null; j.children = null; j.status = "bogus"; j.model = evil;
    expect(junk.render({})).toContain("✗ a: ");
    const getter = new SubagentTree();
    const g = hostile(getter.startRoot("a", "b"));
    Object.defineProperty(g, "children", { get() { throw new Error("getter boom"); } });
    expect(getter.render({})).toContain("a: b");
    expect(getter.flatten().length).toBe(1);
  });

  test("spawn flood without root stays bounded and clear resets", () => {
    const tr = new SubagentTree();
    for (let i = 0; i < 50_000; i++) tr.spawn("a", "b");
    expect(tr.hasTree).toBe(false);
    expect(tr.render({})).toBe("");
    tr.clear();
    tr.startRoot("ptah", "again");
    expect(tr.flatten().length).toBe(1);
  });
});
