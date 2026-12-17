// tests/board.test.ts — P4.6 v2 "the Board": token auth posture, SSE live
// push, Band/Board derivation from real stores, 128-node tree rendering,
// checkpoint diff endpoint. The director's eyeball gates the look; these
// tests pin the contracts underneath it.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startDaemon } from "../src/server/daemon.ts";
import { isLoopbackHost, resolveAuth, tokenMatches } from "../src/server/auth.ts";
import { AgentTreeStore, buildBand, buildBoardState, buildTasks, laneBandStates, renderBoard } from "../src/server/web.ts";
import { LaneLedger, DEFAULT_LANE_WINDOWS } from "../src/usage-lanes.ts";
import { snapshotFile } from "../src/server/checkpoint.ts";
import { listHarnessProfiles } from "../src/harness/matrix.ts";

const TOKEN = "board-test-token-0123456789";
const AUTH_PORT = 4321;
const LOOP_PORT = 4322;
let authServer: ReturnType<typeof startDaemon> | null = null;
let loopServer: ReturnType<typeof startDaemon> | null = null;
let diffCwd = "";

beforeAll(() => {
  diffCwd = tmpTracker.dir("ra-board-");
  writeFileSync(join(diffCwd, "a.txt"), "one\ntwo\n", "utf-8");
  snapshotFile(diffCwd, "a.txt");
  writeFileSync(join(diffCwd, "a.txt"), "one\nTWO\nthree\n", "utf-8");
  authServer = startDaemon({ port: AUTH_PORT, host: "0.0.0.0", token: TOKEN, cwd: diffCwd });
  loopServer = startDaemon({ port: LOOP_PORT, cwd: diffCwd });
});

afterAll(() => {
  authServer?.stop(true);
  loopServer?.stop(true);
  if (diffCwd) rmSync(diffCwd, { recursive: true, force: true });
});

describe("auth posture", () => {
  test("loopback detection covers the usual spellings", () => {
    for (const h of ["127.0.0.1", "127.5.0.9", "::1", "[::1]", "localhost"]) {
      expect(isLoopbackHost(h)).toBe(true);
    }
    for (const h of ["0.0.0.0", "192.168.1.10", "example.com"]) {
      expect(isLoopbackHost(h)).toBe(false);
    }
  });

  test("resolveAuth: loopback open by default, non-loopback always enforced", () => {
    expect(resolveAuth("127.0.0.1").enforced).toBe(false);
    expect(resolveAuth("127.0.0.1", TOKEN).enforced).toBe(true);
    const remote = resolveAuth("0.0.0.0", TOKEN);
    expect(remote.enforced).toBe(true);
    expect(remote.token).toBe(TOKEN);
  });

  test("tokenMatches is exact", () => {
    expect(tokenMatches(TOKEN, TOKEN)).toBe(true);
    expect(tokenMatches(TOKEN, "board-test-token-012345678X")).toBe(false);
    expect(tokenMatches(TOKEN, null)).toBe(false);
    expect(tokenMatches(TOKEN, "")).toBe(false);
  });

  test("daemon defaults to a loopback bind", () => {
    expect(loopServer?.hostname).toBe("127.0.0.1");
  });

  test("non-loopback bind: no token → 401, bearer → 200, query sets cookie", async () => {
    const base = `http://127.0.0.1:${AUTH_PORT}`;
    expect((await fetch(`${base}/api/state`)).status).toBe(401);
    expect((await fetch(`${base}/`)).status).toBe(401);
    expect((await fetch(`${base}/health`)).status).toBe(200); // liveness stays public

    const bearer = await fetch(`${base}/api/state`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(bearer.status).toBe(200);

    const viaQuery = await fetch(`${base}/?token=${TOKEN}`);
    expect(viaQuery.status).toBe(200);
    const cookie = viaQuery.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("ra_token=");
    const viaCookie = await fetch(`${base}/api/board`, { headers: { Cookie: cookie.split(";")[0]! } });
    expect(viaCookie.status).toBe(200);

    const wrong = await fetch(`${base}/api/state`, { headers: { Authorization: "Bearer nope-nope-nope" } });
    expect(wrong.status).toBe(401);
  });
});

describe("SSE live push", () => {
  test("/api/events streams state on connect and after a tree event", async () => {
    const base = `http://127.0.0.1:${LOOP_PORT}`;
    const ac = new AbortController();
    const res = await fetch(`${base}/api/events`, { signal: ac.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    const readUntil = async (needle: string, timeoutMs: number) => {
      const deadline = Date.now() + timeoutMs;
      while (!buf.includes(needle) && Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
      }
      return buf.includes(needle);
    };
    expect(await readUntil("event: state", 4000)).toBe(true);
    await fetch(`${base}/api/tree/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "sse-node", role: "scout", task: "sse probe", status: "running" }),
    });
    expect(await readUntil("sse-node", 4000)).toBe(true);
    ac.abort();
  });
});

describe("band + board derivation", () => {
  function seededStore(): AgentTreeStore {
    const store = new AgentTreeStore();
    store.upsert({ id: "task-1", role: "ptah", task: "ship the board", status: "running", model: "claude-sonnet-5.5" });
    store.upsert({ id: "t1-tool", parentId: "task-1", role: "tool:grep", task: "grep TODO", status: "done", kind: "tool" });
    store.upsert({ id: "t1-llm", parentId: "task-1", role: "builder", task: "write code", status: "done", tokensIn: 1000, tokensOut: 500, costUsd: 0.01, budgetTokens: 5000 });
    store.upsert({ id: "t1-verify", parentId: "task-1", role: "verify", task: "bun test", status: "done", kind: "tool", testStatus: "pass" });
    return store;
  }

  test("band reads active task, model+harness, and test status from the tree", () => {
    const band = buildBand(seededStore().tree());
    expect(band.activeTask).toBe("ship the board");
    expect(band.activeModel).toBe("claude-sonnet-5.5");
    expect(band.activeHarness).toBeTruthy();
    expect(band.testStatus).toBe("pass");
    expect(band.runningNodes).toBe(1);
    expect(band.totalNodes).toBe(4);
  });

  test("tree nodes carry the resolved harness stamp (P4.4 client panel truth)", () => {
    const store = new AgentTreeStore();
    store.upsert({ id: "n1", role: "ptah", task: "build", status: "running", model: "ollama/qwen3-coder:30b" });
    store.upsert({ id: "n2", parentId: "n1", role: "tool:grep", task: "grep", status: "done", kind: "tool" });
    const [root] = store.tree();
    // P10.1: stamp shows the harness in force (generic absent valid
    // live evidence) plus the candidate it defaulted from.
    expect(root!.harness).toEqual({
      profileId: "generic",
      tier: "mid-cloud",
      source: "alias",
      editFormat: "search-replace",
      repair: "lenient",
      candidateId: "qwen3-coder-30b",
      experimental: false,
    });
    expect(root!.children[0]!.harness).toBeUndefined(); // tool workers have no model
    const html = renderBoard(buildBoardState(store, Date.now(), diffCwd));
    expect(html).toContain("generic (mid-cloud, alias match · edits search-replace · repair lenient)");
  });

  test("band carries the lane strip from the ledger (P5.1-prep)", () => {
    const dir = tmpTracker.dir("ra-band-lanes-");
    const T0 = Date.parse("2026-12-04T12:00:00Z");
    const ledger = new LaneLedger(join(dir, "usage-lanes.json"), structuredClone(DEFAULT_LANE_WINDOWS), () => T0);
    ledger.record("feverdream/claude-opus-5", { tokensIn: 1_240_000, tokensOut: 0, estimated: false }, T0); // 62% of 2M
    ledger.record("feverdream/minimax-m2.5", { tokensIn: 4_150_000, tokensOut: 0, estimated: false }, T0); // 83% of 5M
    const states = ledger.states(T0);
    const lanes = laneBandStates([states.leverage, states.volume, states.local]);
    const band = buildBand(seededStore().tree(), T0, lanes);
    expect(band.lanes.map((l) => l.lane)).toEqual(["leverage", "volume", "local"]);
    const lev = band.lanes[0]!;
    expect(lev.fraction).toBeCloseTo(0.62);
    expect(lev.capTokens).toBe(2_000_000);
    expect(lev.capped).toBe(false);
    expect(lev.resetInMs).toBe(5 * 3_600_000);
    expect(band.lanes[2]!.capTokens).toBeNull(); // local uncapped
    const state = buildBoardState(seededStore(), T0, diffCwd);
    state.band = band;
    const html = renderBoard(state);
    expect(html).toContain("lane · leverage");
    expect(html).toContain("62%");
    expect(html).toContain("83%");
    expect(html).toContain("lane-bar hot"); // volume ≥80% renders hot
    expect(html).toContain("resets in 5h");
    expect(html).toContain("provisional cap");
    expect(html).toContain("ledger-derived");
    // Server-rendered band only (client script carries the literal):
    expect(html.split("<script>")[0]).not.toContain("provider-reported:");
    // ROADMAP 517: provider-reported remaining renders beside the
    // ledger numbers, labelled; ledger fraction unchanged.
    ledger.recordGatewayCaps("leverage", { remainingTokens: 123_456, remainingRequests: 42, resetAt: new Date(T0 + 3_600_000).toISOString() }, T0);
    const lanes2 = laneBandStates([ledger.state("leverage", T0), ledger.state("volume", T0), ledger.state("local", T0)]);
    expect(lanes2[0]!.providerReported?.remainingTokens).toBe(123_456);
    expect(lanes2[0]!.fraction).toBeCloseTo(0.62);
    expect(lanes2[1]!.providerReported).toBeNull();
    const state2 = buildBoardState(seededStore(), T0, diffCwd);
    state2.band = buildBand(seededStore().tree(), T0, lanes2);
    const html2 = renderBoard(state2);
    expect(html2).toContain("provider-reported:");
    expect(html2).toContain("42 req left");
  });

  test("task rows sum tokens/cost and compute tool-worker reuse", () => {
    const [row] = buildTasks(seededStore().tree());
    expect(row!.tokensIn).toBe(1000);
    expect(row!.tokensOut).toBe(500);
    expect(row!.costUsd).toBeCloseTo(0.01);
    expect(row!.reuse).toBeCloseTo(0.5); // 2 tool nodes of 4
    expect(row!.tests).toBe("pass");
    expect(row!.nodes).toBe(4);
  });

  test("board state carries every view's data", () => {
    const state = buildBoardState(seededStore(), Date.now(), diffCwd);
    expect(state.band.activeTask).toBe("ship the board");
    expect(state.tasks.length).toBeGreaterThan(0);
    expect(Array.isArray(state.moa)).toBe(true);
    expect(Array.isArray(state.swarm)).toBe(true);
    expect(state.checkpoints.some((c) => c.files.includes("a.txt"))).toBe(true);
    expect(state.harnessRows.length).toBe(listHarnessProfiles().length);
    expect(state.smoke.checks).toBeGreaterThan(0);
    expect(state.smoke.passed).toBe(state.smoke.checks);
  });
});

describe("128-node tree", () => {
  test("renders every node; finished branches collapsed, running open", () => {
    const store = new AgentTreeStore();
    store.upsert({ id: "root", role: "ptah", task: "legion pilot", status: "running" });
    for (let i = 0; i < 127; i++) {
      store.upsert({
        id: `n-${i}`,
        parentId: i < 64 ? "root" : `n-${i - 64}`,
        role: i % 3 === 0 ? "tool:grep" : "builder",
        task: `subtask ${i}`,
        status: i === 126 ? "running" : "done",
        kind: i % 3 === 0 ? "tool" : "llm",
      });
    }
    expect(store.size).toBe(128);
    const html = renderBoard(buildBoardState(store, Date.now(), diffCwd));
    // Count only the seeded legion nodes (persisted sessions seed extra roots).
    const rendered = html.match(/data-node-id="(?:root|n-\d+)"/g)?.length ?? 0;
    expect(rendered).toBe(128);
    expect(html).toContain("subtask 126");
    expect(html).toContain('<details class="branch" open>'); // running branch open
    expect(html).toContain('<details class="branch">'); // finished branches collapsed
  });

  test("hostile node text stays escaped in the Board", () => {
    const store = new AgentTreeStore();
    store.upsert({ id: "x", role: "ptah", task: "<img src=x onerror=alert(1)>", status: "running" });
    const html = renderBoard(buildBoardState(store, Date.now(), diffCwd));
    expect(html).not.toContain("<img src=x onerror=alert(1)>");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});

describe("checkpoint diff endpoint", () => {
  test("GET /api/diff returns checkpoint → current lines", async () => {
    const res = await fetch(`http://127.0.0.1:${LOOP_PORT}/api/diff?file=${encodeURIComponent("a.txt")}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    const texts = body.diff.map((l: { type: string; text: string }) => `${l.type}:${l.text}`);
    expect(texts).toContain("remove:two");
    expect(texts).toContain("add:TWO");
    expect(texts).toContain("add:three");
  });

  test("diff rejects traversal and unknown files", async () => {
    expect((await fetch(`http://127.0.0.1:${LOOP_PORT}/api/diff?file=${encodeURIComponent("../x")}`)).status).toBe(400);
    expect((await fetch(`http://127.0.0.1:${LOOP_PORT}/api/diff?file=nope.txt`)).status).toBe(404);
  });
});
