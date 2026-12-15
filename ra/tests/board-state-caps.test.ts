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
