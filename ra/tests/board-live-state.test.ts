// tests/board-live-state.test.ts — P9 Board live-state slimming
// (2026-12-15): every SSE state frame and the embedded ra-state JSON
// shipped the full BoardState, but the client render path reads only
// the live slice — harnessRows alone was 39,569 of a 45,111 B
// empty-store frame, re-shaped on every tree event for sections the
// client never re-renders. Pins: exact live key set, picker/builder
// agreement, band/tasks/sessions/tree parity with the full state,
// embedded JSON slim while static sections stay server-rendered,
// a drift guard extracting the client render path's `s.<field>`
// reads, and live-daemon frames (SSE live-shaped, /api/board full).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { startDaemon } from "../src/server/daemon.ts";
import {
  AgentTreeStore,
  BOARD_LIVE_STATE_KEYS,
  buildBoardLiveState,
  buildBoardState,
  CLIENT_JS,
  liveBoardState,
  renderBoard,
} from "../src/server/web.ts";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());

const STATIC_KEYS = [
  "harness", "harnessRows", "intelligence", "hybridBench", "moa",
  "swarm", "checkpoints", "providers", "workflowRuns", "compare",
  "compareError", "smoke", "bench",
];

describe("BoardLiveState shape", () => {
  test("builder emits exactly the live keys, no static slice", () => {
    const live = buildBoardLiveState(new AgentTreeStore(), Date.now(), null);
    expect(Object.keys(live).sort()).toEqual([...BOARD_LIVE_STATE_KEYS].sort());
    for (const key of STATIC_KEYS) expect(key in live).toBe(false);
    expect(live.ok).toBe(true);
    expect(live.authAudit).toBeNull();
  });

  test("picker emits exactly the live keys from a full state", () => {
    const full = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp", null, null);
    const picked = liveBoardState(full);
    expect(Object.keys(picked).sort()).toEqual([...BOARD_LIVE_STATE_KEYS].sort());
    // Picker is a view, not a copy: shared slices are the same objects.
    expect(picked.sessions).toBe(full.sessions);
    expect(picked.tree).toBe(full.tree);
    expect(picked.band).toBe(full.band);
    expect(picked.tasks).toBe(full.tasks);
    expect(picked.authAudit).toBeNull();
  });

  test("builder parity with full state: same sessions/tree/band/tasks truth", () => {
    const store = new AgentTreeStore();
    const full = buildBoardState(store, Date.now(), "/tmp", null, null);
    const live = buildBoardLiveState(store, Date.now(), null);
    expect(live.sessionsTotal).toBe(full.sessionsTotal);
    expect(live.sessions.map((s) => s.id)).toEqual(full.sessions.map((s) => s.id));
    expect(live.treeTotal).toBe(full.treeTotal);
    expect(live.tree.map((n) => n.id)).toEqual(full.tree.map((n) => n.id));
    expect(live.tasksTotal).toBe(full.tasksTotal);
    expect(live.tasks.map((t) => `${t.id}|${t.status}`)).toEqual(
      full.tasks.map((t) => `${t.id}|${t.status}`),
    );
    expect(live.band.runningNodes).toBe(full.band.runningNodes);
    expect(live.band.lanes.length).toBe(full.band.lanes.length);
  });

  test("authAudit snapshot passes through untouched", () => {
    const audit = { entries: [], totals: { "wrong-token": 2, "rate-limited": 0, "drive-by": 1 }, since: 123 };
    const live = buildBoardLiveState(new AgentTreeStore(), Date.now(), audit as never);
    expect(live.authAudit).toBe(audit as never);
  });

  test("live frame drops the static slices' bytes whatever the store holds", () => {
    const store = new AgentTreeStore();
    const full = JSON.stringify(buildBoardState(store, Date.now(), "/tmp", null, null));
    const live = JSON.stringify(buildBoardLiveState(store, Date.now(), null));
    // harnessRows alone is ~39.6 KB on any store (119 profiles); the
    // live frame must not carry it, so it is at least ~30 KB smaller
    // than the full state even when sessions/tree dominate both.
    expect(live).not.toContain("harnessRows");
    expect(live.length).toBeLessThan(full.length - 30_000);
  });
});

describe("embedded ra-state JSON", () => {
  test("embedded JSON is the live slice; static sections stay server-rendered", () => {
    const full = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp", null, null);
    const html = renderBoard(full, { mode: "advanced" });
    const match = html.match(/id="ra-state">(.*?)<\/script>/s);
    expect(match).not.toBeNull();
    const embedded = JSON.parse(match![1].replace(/\\u003c/g, "<"));
    expect(Object.keys(embedded).sort()).toEqual([...BOARD_LIVE_STATE_KEYS].sort());
    // The harness matrix is still in the page, rendered server-side.
    expect(html).toContain('id="harness-section"');
    expect(full.harnessRows.length).toBeGreaterThan(0);
    expect(html).toContain(full.harnessRows[0].id);
    expect(match![1]).not.toContain("harnessRows");
  });
});

/** Extract a top-level function body from CLIENT_JS by name
 * (brace-matched; strings/comments in these bodies carry no braces
 * that would unbalance the count — the drift assertion below would
 * catch a mis-extraction as a missing-field failure). */
function clientFunction(name: string): string {
  const start = CLIENT_JS.indexOf(`function ${name}(`);
  expect(start).toBeGreaterThan(-1);
  const open = CLIENT_JS.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < CLIENT_JS.length; i++) {
    if (CLIENT_JS[i] === "{") depth++;
    else if (CLIENT_JS[i] === "}") {
      depth--;
      if (depth === 0) return CLIENT_JS.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces extracting ${name}`);
}

describe("client render-path drift guard", () => {
  test("every s.<field> the render path reads is a live key", () => {
    const bodies = ["render", "renderStarterStatus", "renderStarterConversations"]
      .map(clientFunction)
      .join("\n");
    const reads = new Set([...bodies.matchAll(/\bs\.([a-zA-Z]+)/g)].map((m) => m[1]));
    // The extraction must actually see the known reads, or the guard
    // is vacuous.
    for (const known of ["health", "generatedAt", "sessions", "sessionsTotal", "band", "tasks", "tasksTotal", "tree", "treeTotal", "authAudit"]) {
      expect(reads.has(known)).toBe(true);
    }
    for (const field of reads) {
      expect(BOARD_LIVE_STATE_KEYS as readonly string[]).toContain(field);
    }
  });

  test("global state.<field> reads outside render stay within live keys", () => {
    const reads = new Set([...CLIENT_JS.matchAll(/\bstate\.([a-zA-Z]+)/g)].map((m) => m[1]));
    expect(reads.size).toBeGreaterThan(0);
    for (const field of reads) {
      expect(BOARD_LIVE_STATE_KEYS as readonly string[]).toContain(field);
    }
  });
});

describe("live daemon frames", () => {
  const PORT = 4396;
  let server: ReturnType<typeof startDaemon> | null = null;
  beforeAll(() => {
    server = startDaemon({ port: PORT, cwd: tmpTracker.dir("ra-live-state-") });
  });
  afterAll(() => {
    server?.stop(true);
  });

  async function readFirstStateFrame(): Promise<Record<string, unknown>> {
    const abort = new AbortController();
    const res = await fetch(`http://127.0.0.1:${PORT}/api/events`, { signal: abort.signal });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = "";
    const deadline = Date.now() + 10_000;
    try {
      while (!text.includes("\n\n") && Date.now() < deadline) {
        const next = await Promise.race([
          reader.read(),
          new Promise<null>((r) => setTimeout(() => r(null), Math.max(1, deadline - Date.now()))),
        ]);
        if (next === null || next.done) break;
        text += dec.decode(next.value, { stream: true });
      }
    } finally {
      abort.abort();
    }
    const dataLine = text.split("\n").find((l) => l.startsWith("data: "));
    expect(dataLine).toBeDefined();
    return JSON.parse(dataLine!.slice("data: ".length));
  }

  test("SSE initial frame is live-shaped; /api/board stays full", async () => {
    const frame = await readFirstStateFrame();
    expect(Object.keys(frame).sort()).toEqual([...BOARD_LIVE_STATE_KEYS].sort());
    for (const key of STATIC_KEYS) expect(key in frame).toBe(false);

    const board = await (await fetch(`http://127.0.0.1:${PORT}/api/board`)).json() as Record<string, unknown>;
    expect(Array.isArray(board.harnessRows)).toBe(true);
    expect((board.harnessRows as unknown[]).length).toBeGreaterThan(0);
    expect("intelligence" in board).toBe(true);
  }, 20_000);

  test("Board page embeds live JSON and still renders the harness section", async () => {
    const html = await (await fetch(`http://127.0.0.1:${PORT}/?mode=advanced`)).text();
    const match = html.match(/id="ra-state">(.*?)<\/script>/s);
    expect(match).not.toBeNull();
    const embedded = JSON.parse(match![1].replace(/\\u003c/g, "<"));
    expect(Object.keys(embedded).sort()).toEqual([...BOARD_LIVE_STATE_KEYS].sort());
    expect(html).toContain('id="harness-section"');
  }, 20_000);
});
