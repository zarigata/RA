// tests/board-tree-narrow.test.ts — ROADMAP 496 narrow tree view
// (2026-12-17). A 128-node tree (TREE_MAX_DEPTH) at 420px clipped
// 271/384 labels in the rig: per-level indent (.55rem narrow,
// 1rem desktop) accumulated past the viewport from ~node 36, and
// unbroken task/model labels never wrapped on desktop. Fix is
// CSS-only, same DOM both render paths (server renderTreeNodes +
// client renderTreeInto share ul.tree/.node-btn/.model/.status):
// indent stops accumulating past a depth cap (guide border stays),
// labels wrap anywhere at every width. Rig proof (seeded 128-node
// running chain, puppeteer): 0 clipped labels at 420x800 + desktop.
import { describe, expect, test } from "bun:test";
import { AgentTreeStore, buildBoardState, renderBoard, type BoardState } from "../src/server/web.ts";

type Node = BoardState["tree"][number];
const HUGE = "extremelylongunbrokentasklabel".repeat(4);

function chain(depth: number): Node {
  let node: Node | null = null;
  for (let i = depth - 1; i >= 0; i--) {
    node = {
      id: `narrow-${i}`,
      role: i % 7 === 0 ? "guardian-of-the-threshold" : "builder",
      task: i % 11 === 0 ? HUGE : `node ${i} wiring the narrow tree`,
      status: "running", kind: "agent",
      model: i % 13 === 0 ? "some-very-long-model-identifier-without-breaks-0123456789" : "local-model",
      startedAt: Date.now(), tokensIn: 0, tokensOut: 0, costUsd: 0,
      children: node ? [node] : [],
    } as Node;
  }
  return node!;
}

function htmlWith(tree: Node[]): string {
  const state = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp");
  state.intelligence = null; state.hybridBench = null;
  state.sessions = []; state.sessionsTotal = 0;
  state.moa = []; state.swarm = [];
  state.providers = { configured: [], rows: [] };
  state.workflowRuns = []; state.compare = null; state.compareError = null;
  state.tasks = []; state.tasksTotal = 0; state.checkpoints = [];
  state.tree = tree; state.treeTotal = tree.length;
  return renderBoard(state, { mode: "advanced" });
}

const html = htmlWith([chain(128)]);
const treeSection = html.slice(html.indexOf('id="tree-section"'), html.indexOf('id="intelligence-section"'));

describe("128-node tree narrow (ROADMAP 496)", () => {
  test("all 128 nodes render with labels, deepest included", () => {
    expect(treeSection.match(/data-node-id="narrow-\d+"/g)?.length).toBe(128);
    expect(treeSection).toContain("node 127 wiring the narrow tree");
    expect(treeSection).toContain(HUGE);
    // running chain: every branch open so labels are actually shown
    expect(treeSection.match(/<details class="branch" open>/g)?.length).toBe(127);
  });

  test("indent stops accumulating past the depth cap, both widths", () => {
    // desktop: levels 1-8 indent 1rem, deeper levels add nothing
    expect(html).toContain(
      "#tree-section ul.tree ul.tree ul.tree ul.tree ul.tree ul.tree ul.tree ul.tree ul.tree{padding-left:0}",
    );
    // narrow (<=900px block): levels 1-4 indent .55rem, deeper add nothing.
    // Worst-case indent 4*.55rem=35px at 420px — labels keep ~340px.
    expect(html).toContain(
      "#tree-section ul.tree ul.tree ul.tree ul.tree ul.tree{padding-left:0}",
    );
    expect(html).toContain("#tree-section ul.tree{padding-left:.55rem}");
  });

  test("unbroken labels wrap at every width, not just narrow", () => {
    expect(html).toContain("#tree-section li{overflow-wrap:anywhere}");
    expect(html).toContain("#tree-section .node-btn{max-width:100%;overflow-wrap:anywhere}");
    expect(html).toContain("#tree-section .model,#tree-section .status{overflow-wrap:anywhere}");
  });

  test("hostile labels escaped; empty tree stays honest", () => {
    const hostile = htmlWith([{
      id: 'x"><script>alert(1)</script>', role: "<b>role</b>",
      task: `<img src=x onerror=alert(1)>${HUGE}`, status: "running",
      kind: "agent", model: '"><svg onload=alert(1)>',
      startedAt: Date.now(), tokensIn: 0, tokensOut: 0, costUsd: 0, children: [],
    } as Node]);
    const sec = hostile.slice(hostile.indexOf('id="tree-section"'), hostile.indexOf('id="intelligence-section"'));
    expect(sec).not.toContain("<script>alert(1)</script>");
    expect(sec).not.toContain("<img src=x");
    expect(sec).not.toContain("<svg onload");
    const empty = htmlWith([]);
    expect(empty).toContain("No agent activity yet.");
  });

  test("single node and shallow tree unchanged in shape", () => {
    const one = htmlWith([chain(1)]);
    expect(one.match(/data-node-id="narrow-0"/g)?.length).toBeGreaterThanOrEqual(1);
    expect(one).toContain(HUGE); // node 0 carries the unbroken label
  });
});
