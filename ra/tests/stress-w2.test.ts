// tests/stress-w2.test.ts — W2 reliability sweep: long-session
// stress pins.
//
// Bounds asserted here: tool-output store eviction caps, shaped
// output stays in budget on multi-MB inputs, error-tail char cap,
// 128-node Legion tree render data, tree store node/depth/string
// caps with cycle safety, journal tail-read + trim ceilings,
// experience load at 50k records, compaction extractors at 5k
// messages, session message cap. Each is a budget assertion, not
// just "does not crash".

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolOutputStore, errorPreservingTail, shapeToolOutput } from "../src/tool-output.ts";
import { AgentTreeStore, TREE_MAX_DEPTH, TREE_MAX_NODES, buildBoardState, renderBoard, type TreeNode } from "../src/server/web.ts";
import { RoutingJournal, JOURNAL_READ_TAIL_BYTES, JOURNAL_TRIM_BYTES, newJournalId } from "../src/routing-journal.ts";
import { ExperienceStore } from "../src/experience-store.ts";
import { assembleStructuredSummary, extractErrorsAndFixes, extractFilesTouched, planCompactionV2, type CompactionMessage } from "../src/compaction.ts";
import { appendMessage, loadSession } from "../src/server/session.ts";

function tmp(prefix: string): string {
  return tmpTracker.dir(prefix);
}

function countNodes(roots: TreeNode[]): { count: number; maxDepth: number } {
  let count = 0;
  let maxDepth = 0;
  const stack: Array<{ n: TreeNode; d: number }> = roots.map((n) => ({ n, d: 0 }));
  while (stack.length) {
    const { n, d } = stack.pop()!;
    count += 1;
    if (d > maxDepth) maxDepth = d;
    for (const c of n.children) stack.push({ n: c, d: d + 1 });
  }
  return { count, maxDepth };
}

describe("tool output bounds", () => {
  test("store evicts oldest under entry + char caps; newest stays exact", () => {
    const store = new ToolOutputStore({ maxEntries: 4, maxTotalChars: 1000 });
    const ids: string[] = [];
    for (let i = 0; i < 10; i++) ids.push(store.put(`line-${i}\n${"x".repeat(290)}`));
    expect(store.size).toBeLessThanOrEqual(4);
    expect(store.storedChars).toBeLessThanOrEqual(1000);
    expect(store.get(ids[0]!)).toBeNull(); // evicted → OUTPUT names the fix
    expect(store.get(ids[9]!)).toContain("line-9");
    expect(store.lineCount(ids[9]!)).toBe(2);
  });

  test("default caps hold at 100 outputs", () => {
    const store = new ToolOutputStore();
    for (let i = 0; i < 100; i++) store.put(`out ${i}`);
    expect(store.size).toBe(64);
  });

  test("shapeToolOutput: 5MB input stays in budget, middle error preserved, fast", () => {
    const store = new ToolOutputStore();
    const lines: string[] = [];
    for (let i = 0; i < 100_000; i++) lines.push(i === 50_000 ? "src/x.ts:42: error: boom in the middle" : `filler line ${i} ${"y".repeat(30)}`);
    const raw = lines.join("\n");
    expect(raw.length).toBeGreaterThan(4_000_000);
    const t0 = Date.now();
    const shaped = shapeToolOutput(raw, { headTailChars: 10_000, errorContextLines: 2 }, store);
    const elapsed = Date.now() - t0;
    expect(shaped.text.length).toBeLessThanOrEqual(10_000 + 600);
    expect(shaped.text).toContain("error: boom in the middle");
    expect(shaped.errorLinesKept).toBeGreaterThanOrEqual(1);
    expect(elapsed).toBeLessThan(2000);
    // Retrieval of the exact middle line still works.
    expect(store.get(shaped.id!, 50_001, 50_001)).toContain("boom in the middle");
  });

  test("shapeToolOutput: single 5MB line hard-trims inside budget", () => {
    const store = new ToolOutputStore();
    const shaped = shapeToolOutput("z".repeat(5_000_000), { headTailChars: 10_000, errorContextLines: 2 }, store);
    expect(shaped.text.length).toBeLessThanOrEqual(10_000 + 600);
    expect(shaped.text).toContain("hard-trimmed");
  });

  test("errorPreservingTail caps chars, not just lines", () => {
    const lines: string[] = [];
    for (let i = 0; i < 100; i++) lines.push(i === 3 ? `error: early failure ${"e".repeat(10_000)}` : `row ${i} ${"r".repeat(10_000)}`);
    const out = errorPreservingTail(lines.join("\n"));
    expect(out.length).toBeLessThanOrEqual(4200);
    expect(out).toContain("4|error: early failure");
    expect(out).toContain("row 99");
  });
});

describe("agent tree bounds (128-node Legion render data)", () => {
  test("128-node tree renders complete, sorted, JSON-bounded", () => {
    const store = new AgentTreeStore();
    store.upsert({ id: "root", role: "lead", task: "legion run", status: "running" });
    for (let i = 0; i < 127; i++) {
      store.upsert({ id: `n-${i}`, parentId: "root", role: "worker", task: `task ${i}`, status: i % 3 === 0 ? "done" : "running", tokensIn: 100, tokensOut: 50 });
    }
    const tree = store.tree();
    expect(tree).toHaveLength(1);
    expect(tree[0]!.children).toHaveLength(127);
    const { count } = countNodes(tree);
    expect(count).toBe(128);
    expect(JSON.stringify(tree).length).toBeLessThan(500_000);
  });

  test("node cap evicts finished first; running nodes survive", () => {
    const store = new AgentTreeStore();
    for (let i = 0; i < 1100; i++) store.upsert({ id: `done-${i}`, role: "w", task: "t", status: "done" });
    for (let i = 0; i < 100; i++) store.upsert({ id: `run-${i}`, role: "w", task: "t", status: "running" });
    expect(store.size).toBe(TREE_MAX_NODES);
    const { count } = countNodes(store.tree());
    expect(count).toBe(TREE_MAX_NODES);
    const ids = new Set<string>();
    const stack = [...store.tree()];
    while (stack.length) { const n = stack.pop()!; ids.add(n.id); stack.push(...n.children); }
    for (let i = 0; i < 100; i++) expect(ids.has(`run-${i}`)).toBe(true);
  });

  test("5000-deep parent chain: no stack overflow, depth capped, nothing lost", () => {
    const store = new AgentTreeStore();
    for (let i = 0; i < 5000; i++) {
      store.upsert({ id: `c-${i}`, parentId: i === 0 ? undefined : `c-${i - 1}`, role: "w", task: "t", status: "done" });
    }
    const tree = store.tree();
    const { count, maxDepth } = countNodes(tree);
    expect(count).toBe(store.size); // every stored node renders exactly once
    expect(maxDepth).toBeLessThanOrEqual(TREE_MAX_DEPTH);
    expect(() => JSON.stringify(tree)).not.toThrow();
  });

  test("parent cycle promotes to roots instead of vanishing", () => {
    const store = new AgentTreeStore();
    store.upsert({ id: "a", parentId: "b", role: "w", task: "t", status: "done" });
    store.upsert({ id: "b", parentId: "a", role: "w", task: "t", status: "done" });
    store.upsert({ id: "c", parentId: "a", role: "w", task: "t", status: "done" });
    const { count } = countNodes(store.tree());
    expect(count).toBe(3);
  });

  test("session seeding never evicts live nodes from a full tree", () => {
    const store = new AgentTreeStore();
    store.upsert({ id: "root", role: "lead", task: "legion", status: "running" });
    for (let i = 0; i < 127; i++) store.upsert({ id: `n-${i}`, parentId: "root", role: "w", task: "t", status: "done" });
    const sessions = Array.from({ length: 2000 }, (_, i) => ({
      id: `sess-${i}`, cwd: `/tmp/p${i}`, messages: [], simpleMode: false, created: i,
    })) as never[];
    store.seedFromSessions(sessions);
    expect(store.size).toBe(TREE_MAX_NODES);
    const { count } = countNodes(store.tree());
    expect(count).toBe(TREE_MAX_NODES);
    const ids = new Set<string>();
    const stack = [...store.tree()];
    while (stack.length) { const n = stack.pop()!; ids.add(n.id); stack.push(...n.children); }
    expect(ids.has("root")).toBe(true);
    for (let i = 0; i < 127; i++) expect(ids.has(`n-${i}`)).toBe(true); // live legion nodes all survive seeding
  });

  test("string fields are capped at the store boundary", () => {
    const store = new AgentTreeStore();
    const node = store.upsert({ id: "x".repeat(500), role: "r".repeat(500), task: "t".repeat(5000), result: "z".repeat(9000), model: "m".repeat(500) });
    expect(node.id.length).toBe(200);
    expect(node.role.length).toBe(100);
    expect(node.task.length).toBe(500);
    expect(node.result!.length).toBe(2000);
    expect(node.model!.length).toBe(200);
  });
});

describe("board narrow-render pins (W2 screenshot QA)", () => {
  test("wide tables scroll in-section instead of crushing; band wraps at token joints", () => {
    const store = new AgentTreeStore();
    store.upsert({ id: "root", role: "lead", task: "legion", status: "running", model: "glm-5.3" });
    const html = renderBoard(buildBoardState(store, Date.now(), tmp("ra-w2-board-")));
    // Narrow table rule: natural-width tables inside overflow-x:auto sections.
    expect(html).toContain("table{min-width:40rem}");
    expect(html).toContain("#intelligence-section table{min-width:36rem}");
    expect(html).toContain("#intelligence-section td:first-child{white-space:nowrap}");
    // Band stat values carry <wbr> at _ and = joints (server render).
    expect(html).toContain("reasoning_<wbr>effort=<wbr>medium");
  });
});

describe("journal + experience scale", () => {
  const record = (i: number) => ({
    id: newJournalId(1700000000000 + i),
    at: new Date(1700000000000 + i).toISOString(),
    kind: "route" as const,
    taskSummary: `task ${i} ${"s".repeat(120)}`,
    level: "horus" as const,
    model: "m",
    reason: "r",
  });

  test("read tail-caps a >4MB journal: newest present, oldest beyond tail absent, fast", () => {
    const dir = tmp("ra-w2-journal-");
    const p = join(dir, "journal.jsonl");
    const lines: string[] = [];
    for (let i = 0; i < 40_000; i++) lines.push(JSON.stringify(record(i)));
    writeFileSync(p, lines.join("\n") + "\n");
    expect(statSync(p).size).toBeGreaterThan(JOURNAL_READ_TAIL_BYTES);
    const journal = new RoutingJournal(p);
    const t0 = Date.now();
    const records = journal.read();
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(records.length).toBeGreaterThan(0);
    expect(records.length).toBeLessThan(40_000);
    expect(records[records.length - 1]!.taskSummary).toContain("task 39999");
    expect(records[0]!.taskSummary).not.toContain("task 0 ");
  });

  test("append trims an oversized journal back under the ceiling", () => {
    const dir = tmp("ra-w2-journal-");
    const p = join(dir, "journal.jsonl");
    const lines: string[] = [];
    for (let i = 0; i < 60_000; i++) lines.push(JSON.stringify(record(i)));
    writeFileSync(p, lines.join("\n") + "\n");
    expect(statSync(p).size).toBeGreaterThan(JOURNAL_TRIM_BYTES);
    const journal = new RoutingJournal(p);
    journal.append(record(60_000));
    expect(statSync(p).size).toBeLessThanOrEqual(JOURNAL_READ_TAIL_BYTES + 4096);
    const records = journal.read();
    expect(records[records.length - 1]!.taskSummary).toContain("task 60000");
  });

  test("experience store loads 50k records inside budget", () => {
    const dir = tmp("ra-w2-exp-");
    const p = join(dir, "experience.jsonl");
    const base = {
      version: 1, memoryClass: "verified-solution", problemCategory: "p", description: "d",
      technology: [], rootCause: "r", failedStrategies: [], successfulStrategy: "s",
      verifiedSolution: "v", testProcedure: "t", constraints: [], modelUsed: "m",
      timestamp: "2026-12-08T00:00:00.000Z", evidenceRefs: ["e"], confidence: 0.9,
      projectScope: "ra", reusability: "global",
      provenance: { source: "test", taskSummary: "t", model: "m" },
      reinforcements: 0, contradictions: [], status: "active",
    };
    const lines: string[] = [];
    for (let i = 0; i < 50_000; i++) lines.push(JSON.stringify({ type: "record", record: { ...base, id: `exp-${i}` } }));
    writeFileSync(p, lines.join("\n") + "\n");
    const store = new ExperienceStore(p);
    const t0 = Date.now();
    const records = store.load();
    expect(records).toHaveLength(50_000);
    expect(Date.now() - t0).toBeLessThan(5000);
  });
});

describe("compaction + session scale", () => {
  function bigConversation(n: number): CompactionMessage[] {
    const msgs: CompactionMessage[] = [{ role: "system", content: "sys" }, { role: "user", content: "the task" }];
    for (let i = 0; i < n; i++) {
      msgs.push({ role: "assistant", content: `WRITE src/file-${i}.ts\n\`\`\`\ncode ${i}\n\`\`\`` });
      msgs.push({ role: "user", content: i % 10 === 0 ? `Tool result:\nError: failure ${i}` : "Tool result: ok" });
    }
    return msgs;
  }

  test("planCompactionV2 partitions a 10k-message conversation linearly", () => {
    const msgs = bigConversation(5000);
    const t0 = Date.now();
    const plan = planCompactionV2(msgs, { thresholdChars: 60_000, verbatimTail: 6 });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(plan).not.toBeNull();
    expect(plan!.head.length + plan!.summarize.length + plan!.verbatimTail.length).toBe(msgs.length);
    expect(plan!.head[1]!.content).toBe("the task");
  });

  test("extractFilesTouched: recency order, capped at 200, fast at 5k files", () => {
    const msgs = bigConversation(5000);
    const t0 = Date.now();
    const files = extractFilesTouched(msgs, ["src/final.ts"]);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(files).toHaveLength(200);
    expect(files[files.length - 1]).toBe("src/final.ts");
    expect(files).toContain("src/file-4999.ts");
    expect(files).not.toContain("src/file-0.ts");
  });

  test("assembled summary stays bounded on a huge span", () => {
    const msgs = bigConversation(5000);
    const plan = planCompactionV2(msgs, { thresholdChars: 60_000, verbatimTail: 6 })!;
    const { text, summary } = assembleStructuredSummary(plan, "## Intent\ndo it\n## Decisions\n- d1\n## Pending\n- p1");
    expect(summary.filesTouched.length).toBeLessThanOrEqual(200);
    expect(summary.errorsAndFixes.length).toBeLessThanOrEqual(10);
    expect(text.length).toBeLessThan(30_000);
    expect(extractErrorsAndFixes(plan.summarize)).toHaveLength(10);
  });

  test("session messages cap at 200, newest kept", () => {
    const cwd = tmp("ra-w2-sess-");
    const s = loadSession(cwd);
    for (let i = 0; i < 500; i++) appendMessage(s, "user", `msg ${i}`);
    expect(s.messages).toHaveLength(200);
    expect(s.messages[s.messages.length - 1]!.content).toBe("msg 499");
    expect(s.messages[0]!.content).toBe("msg 300");
  });
});
