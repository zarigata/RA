// Tasks-over-MCP (ROADMAP 2026-12-07): ticket + caller-driven poll +
// collect by name, out-of-band completion. Fake pooled clients + real
// stdio fixture; no paid lanes, placeholder values only.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  McpConnectionPool, type McpClientFactory, type McpPooledClient, type McpServerEntry,
} from "../src/mcp.ts";
import {
  cancelMcpTask, collectMcpTask, forgetMcpTask, listMcpTaskTickets,
  parseMcpTask, parseMcpTaskResult, pollMcpTask, readMcpTaskStore, startMcpTask,
} from "../src/mcp-tasks.ts";

const CTX = { cwd: process.cwd() };
const http = (headers?: Record<string, string>): McpServerEntry =>
  ({ url: "http://127.0.0.1:9/mcp", headers });

const tmpDirs: string[] = [];
afterAll(() => { for (const d of tmpDirs) rmSync(d, { recursive: true, force: true }); });
function tmpStore(): string {
  const dir = mkdtempSync(join(tmpdir(), "ra-mcp-tasks-"));
  tmpDirs.push(dir);
  return join(dir, "tasks.json");
}

interface FakeState {
  status: string;
  result?: unknown;
  create?: unknown;
  get?: unknown;
  message?: string;
}

/** Fake server: task state flips out-of-band via `state.status`. */
function fakePool(state: FakeState) {
  const made: Array<McpPooledClient & { methods: string[] }> = [];
  const factory: McpClientFactory = () => {
    const fake = {
      methods: [] as string[],
      async start() {},
      async callTool() { return "ok"; },
      async requestMethod(method: string, params?: Record<string, unknown>) {
        fake.methods.push(method);
        if (method === "tasks/create")
          return state.create ?? { task: { taskId: "task-42", status: "working", ttl: 3_600_000, pollInterval: 500, statusMessage: "rendering" } };
        if (method === "tasks/get")
          return state.get ?? { task: { taskId: params?.taskId, status: state.status, statusMessage: state.message } };
        if (method === "tasks/result")
          return state.result ?? { content: [{ type: "text", text: "render done" }] };
        if (method === "tasks/cancel")
          return { task: { taskId: params?.taskId, status: "cancelled" } };
        throw new Error(`MCP ${method} error: method not found`);
      },
      async close() {},
    };
    made.push(fake);
    return fake;
  };
  return { pool: new McpConnectionPool(factory), made };
}

describe("MCP tasks ticket + poll + collect", () => {
  test("start issues ticket at once; poll running->complete out-of-band; collect by name returns result", async () => {
    const state: FakeState = { status: "working", message: "rendering" };
    const { pool, made } = fakePool(state);
    const path = tmpStore();
    const ticket = await startMcpTask("s", http(), "render", { width: 800 }, "hero",
      { pool, storePath: path, context: CTX });
    expect(ticket).toMatchObject({ name: "hero", taskId: "task-42", operation: "render", status: "working" });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, "utf8")).not.toContain("127.0.0.1");

    const running = await pollMcpTask("s", http(), "hero", { pool, storePath: path, context: CTX });
    expect(running.status).toBe("working");
    const early = await collectMcpTask("s", http(), "hero", { pool, storePath: path, context: CTX });
    expect(early.ready).toBe(false);
    // Not-ready collect never calls the (potentially blocking) result method.
    expect(made[0]!.methods).not.toContain("tasks/result");

    state.status = "completed"; state.message = "done";
    const done = await pollMcpTask("s", http(), "hero", { pool, storePath: path, context: CTX });
    expect(done.status).toBe("completed");
    const collected = await collectMcpTask("s", http(), "hero", { pool, storePath: path, context: CTX });
    expect(collected.ready).toBe(true);
    if (collected.ready) {
      expect(JSON.stringify(collected.result)).toContain("render done");
      expect(collected.ticket.collectedAt).toBeGreaterThan(0);
    }
    // One pooled connection served create+polls+collect (liveness kept).
    expect(made.length).toBe(1);
    await pool.closeAll();
  });

  test("unknown / expired / config-voided tickets refused by name; list + forget local", async () => {
    const state: FakeState = { status: "working" };
    const { pool } = fakePool(state);
    const path = tmpStore();
    await expect(pollMcpTask("s", http(), "nope", { pool, storePath: path, context: CTX }))
      .rejects.toThrow(/unknown ticket 'nope'/);
    await startMcpTask("s", http(), "render", {}, "hero", { pool, storePath: path, context: CTX, now: 1_000 });
    // Same name, repointed config = ticket void (fingerprint-bound).
    await expect(pollMcpTask("s", http({ Authorization: "Bearer placeholder" }), "hero",
      { pool, storePath: path, context: CTX })).rejects.toThrow(/unknown ticket 'hero'/);
    // Expired (ttl 1h from t=1000).
    await expect(collectMcpTask("s", http(), "hero",
      { pool, storePath: path, context: CTX, now: 1_000 + 3_600_001 })).rejects.toThrow(/expired/);
    const listed = listMcpTaskTickets("s", http(), { storePath: path, context: CTX, now: 1_000 + 3_600_001 });
    expect(listed.map((t) => [t.name, t.expired])).toEqual([["hero", true]]);
    expect(forgetMcpTask("s", http(), "hero", { storePath: path, context: CTX })).toBe(true);
    expect(forgetMcpTask("s", http(), "hero", { storePath: path, context: CTX })).toBe(false);
    await pool.closeAll();
  });

  test("duplicate label refused before server call; failed/cancelled collect refused by name; cancel works", async () => {
    const state: FakeState = { status: "failed", message: "boom api_key=placeholdervalue" };
    const { pool, made } = fakePool(state);
    const path = tmpStore();
    await startMcpTask("s", http(), "render", {}, "hero", { pool, storePath: path, context: CTX });
    await expect(startMcpTask("s", http(), "render", {}, "hero", { pool, storePath: path, context: CTX }))
      .rejects.toThrow(/already exists/);
    expect(made[0]!.methods.filter((m) => m === "tasks/create").length).toBe(1);
    await expect(collectMcpTask("s", http(), "hero", { pool, storePath: path, context: CTX }))
      .rejects.toThrow(/failed/);
    await expect(collectMcpTask("s", http(), "hero", { pool, storePath: path, context: CTX }))
      .rejects.not.toThrow(/placeholdervalue/);
    const cancelled = await cancelMcpTask("s", http(), "hero", { pool, storePath: path, context: CTX });
    expect(cancelled.status).toBe("cancelled");
    state.status = "cancelled";
    await expect(collectMcpTask("s", http(), "hero", { pool, storePath: path, context: CTX }))
      .rejects.toThrow(/cancelled/);
    await pool.closeAll();
  });

  test("corrupt store fails closed by name and is never clobbered; store-off refuses", async () => {
    const state: FakeState = { status: "working" };
    const { pool } = fakePool(state);
    const path = tmpStore();
    writeFileSync(path, "{not json");
    expect(() => readMcpTaskStore(path)).toThrow(/corrupt JSON/);
    await expect(startMcpTask("s", http(), "render", {}, "hero", { pool, storePath: path, context: CTX }))
      .rejects.toThrow(/corrupt JSON/);
    expect(readFileSync(path, "utf8")).toBe("{not json");
    writeFileSync(path, JSON.stringify({ version: 99, tickets: {} }));
    expect(() => readMcpTaskStore(path)).toThrow(/unrecognised shape/);
    await expect(startMcpTask("s", http(), "render", {}, "hero", { pool, storePath: null, context: CTX }))
      .rejects.toThrow(/ticket store is off/);
    await pool.closeAll();
  });

  test("hostile shapes refused by name: bad id, unknown status, id mismatch, oversize args/result", async () => {
    expect(parseMcpTask({ taskId: "t1", status: "running" }, "tasks/get").status).toBe("working");
    expect(parseMcpTask({ task: { id: "t2", status: "done" } }, "tasks/get").status).toBe("completed");
    expect(() => parseMcpTask({ task: { taskId: "../etc", status: "working" } }, "tasks/create"))
      .toThrow(/invalid task id/);
    expect(() => parseMcpTask({ task: { taskId: "t1", status: "exploded" } }, "tasks/get"))
      .toThrow(/unknown task status 'exploded'/);
    expect(() => parseMcpTask({ task: { taskId: "other", status: "working" } }, "tasks/get", "mine"))
      .toThrow(/answered task 'other'.*refused by name/);
    expect(() => parseMcpTask(null, "tasks/create")).toThrow(/no task object/);
    expect(() => parseMcpTaskResult("x".repeat(1024 * 1024 + 1), "hero")).toThrow(/1 MiB/);
    const scrubbed = parseMcpTaskResult({ note: "token api_key=placeholdervalue" }, "hero");
    expect(JSON.stringify(scrubbed.result)).not.toContain("placeholdervalue");

    const state: FakeState = { status: "completed", result: "y".repeat(1024 * 1024 + 1) };
    const { pool } = fakePool(state);
    const path = tmpStore();
    await expect(startMcpTask("s", http(), "bad op!", {}, undefined, { pool, storePath: path, context: CTX }))
      .rejects.toThrow(/invalid operation name/);
    await expect(startMcpTask("s", http(), "render", { blob: "z".repeat(70_000) }, undefined,
      { pool, storePath: path, context: CTX })).rejects.toThrow(/64 KiB/);
    await startMcpTask("s", http(), "render", {}, "big", { pool, storePath: path, context: CTX });
    await expect(collectMcpTask("s", http(), "big", { pool, storePath: path, context: CTX }))
      .rejects.toThrow(/1 MiB/);
    await pool.closeAll();
  });

  test("pool liveness: JSON-RPC error on tasks/get keeps connection for next poll", async () => {
    const state: FakeState = { status: "working", get: undefined };
    const { pool, made } = fakePool(state);
    const path = tmpStore();
    await startMcpTask("s", http(), "render", {}, "hero", { pool, storePath: path, context: CTX });
    // Server answers a different task id once: refused, connection kept.
    state.get = { task: { taskId: "someone-else", status: "working" } };
    await expect(pollMcpTask("s", http(), "hero", { pool, storePath: path, context: CTX }))
      .rejects.toThrow(/refused by name/);
    state.get = undefined; state.status = "completed";
    const done = await pollMcpTask("s", http(), "hero", { pool, storePath: path, context: CTX });
    expect(done.status).toBe("completed");
    expect(made.length).toBe(1);
    await pool.closeAll();
  });

  test("real stdio fixture: start ticket, poll completed, collect by name, list", async () => {
    const fixture = join(import.meta.dir, "fixtures/mcp-server.ts");
    const path = tmpStore();
    const cfg: McpServerEntry = { command: "bun", args: [fixture] };
    const pool = new McpConnectionPool();
    const ticket = await startMcpTask("fixture", cfg, "render", {}, "hero",
      { pool, storePath: path, context: CTX });
    expect(ticket).toMatchObject({ name: "hero", taskId: "task-1", status: "working" });
    const polled = await pollMcpTask("fixture", cfg, "hero", { pool, storePath: path, context: CTX });
    expect(polled.status).toBe("completed");
    const collected = await collectMcpTask("fixture", cfg, "hero", { pool, storePath: path, context: CTX });
    expect(collected.ready).toBe(true);
    if (collected.ready) expect(JSON.stringify(collected.result)).toContain("render done");
    expect(listMcpTaskTickets("fixture", cfg, { storePath: path, context: CTX })
      .map((t) => t.name)).toEqual(["hero"]);
    await pool.closeAll();
  });
});
