// tests/board-state-caps.test.ts — P9 performance (2026-12-14):
// Board state payload caps + telemetry light path. Measured uncapped
// on a real store: 3,512 sessions + 1,079 tasks = 1.6 MB per SSE
// state event, a 3,512-row DOM rebuild per tree event, and the 5 s
// telemetry tick full-building state (~250 ms) to send ~1 KB.
// Caps keep the newest rows and label the true total — never silent.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AgentTreeStore,
  BOARD_SESSIONS_CAP,
  BOARD_TASKS_CAP,
  BOARD_TREE_CAP,
  capTreeRoots,
  treeCountLabel,
  type TreeNode,
  buildBoardState,
  buildBoardTelemetry,
  buildWebState,
  capNewest,
  capTasks,
  cappedCountLabel,
  renderBoard,
  type TaskRow,
} from "../src/server/web.ts";

function task(id: string, startedAt: number): TaskRow {
  return {
    id, title: `task ${id}`, status: "done", startedAt, durationMs: 1,
    nodes: 1, tokensIn: 0, tokensOut: 0, costUsd: 0, reuse: 0, tests: "unknown",
  };
}

describe("capNewest", () => {
  test("under cap: rows untouched, total honest", () => {
    expect(capNewest([1, 2, 3], 100)).toEqual({ rows: [1, 2, 3], total: 3 });
    expect(capNewest([], 100)).toEqual({ rows: [], total: 0 });
  });
  test("over cap: newest kept in order, total is the true count", () => {
    const rows = Array.from({ length: 3512 }, (_, i) => i);
    const capped = capNewest(rows, BOARD_SESSIONS_CAP);
    expect(capped.rows.length).toBe(BOARD_SESSIONS_CAP);
    expect(capped.rows[0]).toBe(0);
    expect(capped.rows.at(-1)).toBe(BOARD_SESSIONS_CAP - 1);
    expect(capped.total).toBe(3512);
  });
  test("exactly at cap is not truncated", () => {
    const rows = Array.from({ length: BOARD_SESSIONS_CAP }, (_, i) => i);
    expect(capNewest(rows, BOARD_SESSIONS_CAP).rows.length).toBe(BOARD_SESSIONS_CAP);
    expect(capNewest(rows, BOARD_SESSIONS_CAP).total).toBe(BOARD_SESSIONS_CAP);
  });
});

describe("capTasks", () => {
  test("newest first regardless of input order, capped, total honest", () => {
    const tasks = Array.from({ length: 1079 }, (_, i) => task(`t${i}`, i));
    const capped = capTasks(tasks);
    expect(capped.rows.length).toBe(BOARD_TASKS_CAP);
    expect(capped.total).toBe(1079);
    expect(capped.rows[0]!.id).toBe("t1078");
    expect(capped.rows.at(-1)!.startedAt).toBe(1079 - BOARD_TASKS_CAP);
    for (let i = 1; i < capped.rows.length; i++) {
      expect(capped.rows[i - 1]!.startedAt).toBeGreaterThanOrEqual(capped.rows[i]!.startedAt);
    }
  });
  test("equal starts keep input order (stable)", () => {
    const capped = capTasks([task("a", 5), task("b", 5), task("c", 9), task("d", 5)]);
    expect(capped.rows.map((t) => t.id)).toEqual(["c", "a", "b", "d"]);
  });
  test("empty and hostile starts do not throw", () => {
    expect(capTasks([])).toEqual({ rows: [], total: 0 });
    const capped = capTasks([task("nan", Number.NaN), task("neg", -5), task("big", 1e15)]);
    expect(capped.total).toBe(3);
    expect(capped.rows[0]!.id).toBe("big");
  });
});

describe("cappedCountLabel", () => {
  test("cap is stated, never silent; uncapped reads plain", () => {
    expect(cappedCountLabel(100, 3512, "session(s)")).toBe("showing newest 100 of 3512 session(s)");
    expect(cappedCountLabel(7, 7, "session(s)")).toBe("7 session(s)");
    expect(cappedCountLabel(0, 0, "session(s)")).toBe("0 session(s)");
  });
});

describe("state shape", () => {
  test("web state sessions capped with honest total in any HOME", () => {
    const state = buildWebState(new AgentTreeStore(), Date.now());
    expect(state.sessions.length).toBeLessThanOrEqual(BOARD_SESSIONS_CAP);
    expect(state.sessionsTotal).toBeGreaterThanOrEqual(state.sessions.length);
    if (state.sessionsTotal > BOARD_SESSIONS_CAP) {
      expect(state.sessions.length).toBe(BOARD_SESSIONS_CAP);
    }
  });
  test("board state tasks capped newest-first with honest total", () => {
    const state = buildBoardState(new AgentTreeStore(), Date.now(), process.cwd());
    expect(state.tasks.length).toBeLessThanOrEqual(BOARD_TASKS_CAP);
    expect(state.tasksTotal).toBeGreaterThanOrEqual(state.tasks.length);
    for (let i = 1; i < state.tasks.length; i++) {
      expect(state.tasks[i - 1]!.startedAt).toBeGreaterThanOrEqual(state.tasks[i]!.startedAt);
    }
    // Starter recent (first 6) is therefore the newest work.
    expect(state.tasks.slice(0, 6).every((t) => typeof t.starterTitle === "string")).toBe(true);
  });
  test("rendered Advanced labels the caps honestly", () => {
    const state = buildBoardState(new AgentTreeStore(), Date.now(), process.cwd());
    state.sessionsTotal = state.sessions.length + 3412;
    state.tasksTotal = state.tasks.length + 979;
    const html = renderBoard(state, { mode: "advanced" });
    expect(html).toContain(`showing newest ${state.sessions.length} of ${state.sessionsTotal} session(s)`);
    if (state.tasks.length) {
      expect(html).toContain(`Showing the newest ${state.tasks.length} of ${state.tasksTotal} tasks.`);
    }
  });
});

describe("telemetry light path", () => {
  test("band+health only — no heavy state keys", () => {
    const t = buildBoardTelemetry(new AgentTreeStore(), Date.now() - 1000);
    expect(Object.keys(t).sort()).toEqual(["band", "health"]);
    expect(t.health.pid).toBe(process.pid);
    expect(t.health.uptimeMs).toBeGreaterThanOrEqual(1000);
    expect(typeof t.band.runningNodes).toBe("number");
    expect(JSON.stringify(t).length).toBeLessThan(20000);
  });
  test("band reflects the live tree (running node counted)", () => {
    const store = new AgentTreeStore();
    store.upsert({ id: "n1", role: "builder", task: "probe", status: "running" });
    const t = buildBoardTelemetry(store, Date.now());
    expect(t.band.runningNodes).toBe(1);
    expect(t.band.activeTask).toBe("probe");
  });
  test("daemon tick uses the light path, not a full state build", () => {
    const daemon = readFileSync(join(import.meta.dir, "../src/server/daemon.ts"), "utf-8");
    const tick = daemon.slice(daemon.indexOf("const tick = setInterval"));
    expect(tick.slice(0, 400)).toContain("buildBoardTelemetry(treeStore, startedAt)");
    expect(tick.slice(0, 400)).not.toContain("buildBoardState");
  });
  test("client count label mirrors the server honesty rule", () => {
    const web = readFileSync(join(import.meta.dir, "../src/server/web.ts"), "utf-8");
    expect(web).toContain("'showing newest ' + s.sessions.length + ' of ' + s.sessionsTotal");
    expect(web).toContain("' Showing the newest ' + tasks.length + ' of ' + total + ' tasks.'");
  });
});

// --- tree payload cap (2026-12-14): tree was 278,944 B of 388,607 B
// (1,024 seeded saved roots) while sessions/tasks capped at 100.
function root(id: string, startedAt: number, status: TreeNode["status"] = "saved", children: TreeNode[] = []): TreeNode {
  return { id, role: "session", task: `/tmp/${id}`, status, kind: "session", tokensIn: 0, tokensOut: 0, costUsd: 0, startedAt, children };
}

describe("capTreeRoots", () => {
  test("under/at cap: rows untouched, total honest; empty ok", () => {
    const rows = [root("a", 1), root("b", 2)];
    expect(capTreeRoots(rows)).toEqual({ rows, total: 2 });
    expect(capTreeRoots([])).toEqual({ rows: [], total: 0 });
    const exact = Array.from({ length: BOARD_TREE_CAP }, (_, i) => root(`r${i}`, i));
    expect(capTreeRoots(exact).rows.length).toBe(BOARD_TREE_CAP);
  });
  test("over cap: newest saved roots kept, input order preserved, total true", () => {
    const rows = Array.from({ length: 1024 }, (_, i) => root(`r${i}`, i));
    const capped = capTreeRoots(rows);
    expect(capped.rows.length).toBe(BOARD_TREE_CAP);
    expect(capped.total).toBe(1024);
    expect(capped.rows[0]!.id).toBe(`r${1024 - BOARD_TREE_CAP}`);
    expect(capped.rows.at(-1)!.id).toBe("r1023");
    for (let i = 1; i < capped.rows.length; i++) {
      expect(capped.rows[i]!.startedAt).toBeGreaterThan(capped.rows[i - 1]!.startedAt);
    }
  });
  test("live roots never dropped: old running root + deep running child beat newer saved", () => {
    const deep = root("deep", 1, "done", [root("mid", 1, "done", [root("leaf", 1, "running")])]);
    const rows = [root("old-live", 0, "running"), deep, ...Array.from({ length: 200 }, (_, i) => root(`s${i}`, 100 + i))];
    const capped = capTreeRoots(rows);
    const ids = capped.rows.map((n) => n.id);
    expect(ids).toContain("old-live");
    expect(ids).toContain("deep");
    expect(capped.rows.length).toBe(BOARD_TREE_CAP);
    expect(capped.total).toBe(202);
  });
  test("non-saved finished roots outrank saved filler", () => {
    const rows = [root("err", 0, "error"), ...Array.from({ length: 200 }, (_, i) => root(`s${i}`, 100 + i))];
    expect(capTreeRoots(rows).rows.map((n) => n.id)).toContain("err");
  });
  test("more live roots than cap: all live kept past cap, saved filler dropped", () => {
    const rows = [
      ...Array.from({ length: BOARD_TREE_CAP + 5 }, (_, i) => root(`live${i}`, i, "running")),
      ...Array.from({ length: 50 }, (_, i) => root(`s${i}`, 1000 + i)),
    ];
    const capped = capTreeRoots(rows);
    expect(capped.rows.length).toBe(BOARD_TREE_CAP + 5);
    expect(capped.rows.every((n) => n.status === "running")).toBe(true);
    expect(capped.total).toBe(BOARD_TREE_CAP + 55);
  });
  test("hostile starts/depth do not throw", () => {
    const rows = [root("nan", Number.NaN), root("neg", -5), root("big", 1e15), ...Array.from({ length: 200 }, (_, i) => root(`s${i}`, i))];
    const capped = capTreeRoots(rows);
    expect(capped.rows.map((n) => n.id)).toContain("big");
    expect(capped.rows.length).toBe(BOARD_TREE_CAP);
    // Deep chain (past store depth cap) — iterative walk, no overflow.
    let node = root("leaf", 0, "running");
    for (let i = 0; i < 5000; i++) node = root(`d${i}`, 0, "done", [node]);
    const deepRows = [node, ...Array.from({ length: 200 }, (_, i) => root(`s${i}`, 100 + i))];
    expect(capTreeRoots(deepRows).rows[0]!.id).toBe("d4999");
  });
  test("treeCountLabel states the cap, never silent", () => {
    expect(treeCountLabel(100, 1024)).toBe("showing 100 of 1024 root(s) — live roots always kept, then newest");
    expect(treeCountLabel(7, 7)).toBe("7 root(s)");
    expect(treeCountLabel(0, 0)).toBe("0 root(s)");
  });
});

describe("tree cap state shape", () => {
  test("web/board state tree capped with honest total; band+tasks from full tree", () => {
    const store = new AgentTreeStore();
    store.upsert({ id: "live-1", role: "builder", task: "probe", status: "running" });
    const web = buildWebState(store, Date.now());
    expect(web.tree.length).toBeLessThanOrEqual(Math.max(BOARD_TREE_CAP, 1));
    expect(web.treeTotal).toBeGreaterThanOrEqual(web.tree.length);
    if (web.treeTotal > BOARD_TREE_CAP) expect(web.tree.length).toBe(BOARD_TREE_CAP);
    expect(web.tree.map((n) => n.id)).toContain("live-1");
    const board = buildBoardState(store, Date.now(), process.cwd());
    expect(board.treeTotal).toBe(web.treeTotal);
    // Band/tasks totals reflect the FULL tree, not the capped slice.
    expect(board.band.totalNodes).toBeGreaterThanOrEqual(board.treeTotal);
    expect(board.band.runningNodes).toBeGreaterThanOrEqual(1);
    expect(board.tasksTotal).toBeGreaterThanOrEqual(board.treeTotal);
  });
  test("rendered Advanced + client label the tree cap honestly", () => {
    const state = buildBoardState(new AgentTreeStore(), Date.now(), process.cwd());
    state.treeTotal = state.tree.length + 924;
    const html = renderBoard(state, { mode: "advanced" });
    expect(html).toContain(`showing ${state.tree.length} of ${state.treeTotal} root(s) — live roots always kept, then newest`);
    const web = readFileSync(join(import.meta.dir, "../src/server/web.ts"), "utf-8");
    expect(web).toContain("'showing ' + s.tree.length + ' of ' + s.treeTotal + ' root(s) — live roots always kept, then newest'");
  });
});
