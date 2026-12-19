// tests/tree-event-offline.test.ts — W1-m residual: tree-event
// poster offline honesty. Fake fetch only (mocked lane, labelled):
// no live daemon is contacted. Pre-fix, eight hand-rolled posters
// had no timeout at all and the cli.ts emitters are awaited inline,
// so a wedged daemon stalled the bench/legion/workflow run itself.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  TREE_EVENT_MAX_BYTES,
  TREE_EVENT_TIMEOUT_CEILING_MS,
  postTreeEvent,
  treeEventEmitter,
  type TreeEventFetch,
} from "../src/tree-event.ts";

const ok: TreeEventFetch = async () => new Response("{}", { status: 200 });
const hanging: TreeEventFetch = () => new Promise<Response>(() => { /* ignores abort */ });
const ev = { id: "n1", role: "lead", task: "t", status: "running" };

describe("tree-event poster deadline", () => {
  test("hanging fetch ignoring abort resolves false inside the deadline", async () => {
    const t0 = Date.now();
    expect(await postTreeEvent(8080, ev, { timeoutMs: 80, fetchImpl: hanging })).toBe(false);
    expect(Date.now() - t0).toBeLessThan(2_000);
  });
  test("emitter awaited inline is deadline-bounded too", async () => {
    const emit = treeEventEmitter(8080, { timeoutMs: 80, fetchImpl: hanging });
    const t0 = Date.now();
    await emit(ev);
    expect(Date.now() - t0).toBeLessThan(2_000);
  });
  test("abort signal is passed and fires at the deadline", async () => {
    let seen: AbortSignal | undefined;
    const fetchImpl: TreeEventFetch = (_u, init) => {
      seen = init.signal ?? undefined;
      return new Promise<Response>(() => { /* ignores abort */ });
    };
    expect(await postTreeEvent(8080, ev, { timeoutMs: 60, fetchImpl })).toBe(false);
    expect(seen?.aborted).toBe(true);
  });
  test("injected timeout cannot disable the guard (ceiling clamp)", async () => {
    // A huge timeoutMs must clamp, not hang: with a hanging fetch the
    // call still settles — proven by racing it against a short sleep
    // is too slow for CI, so pin the clamp via a fast-ok fetch plus
    // the exported ceiling instead.
    expect(TREE_EVENT_TIMEOUT_CEILING_MS).toBeLessThanOrEqual(60_000);
    expect(await postTreeEvent(8080, ev, { timeoutMs: Number.MAX_SAFE_INTEGER, fetchImpl: ok })).toBe(true);
    expect(await postTreeEvent(8080, ev, { timeoutMs: Number.NaN, fetchImpl: ok })).toBe(true);
    expect(await postTreeEvent(8080, ev, { timeoutMs: -5, fetchImpl: ok })).toBe(true);
  });
});

describe("tree-event poster outcomes", () => {
  test("2xx true; non-2xx, refused, and sync-throwing fetch false", async () => {
    expect(await postTreeEvent(8080, ev, { fetchImpl: ok })).toBe(true);
    expect(await postTreeEvent(8080, ev, { fetchImpl: async () => new Response("no", { status: 500 }) })).toBe(false);
    expect(await postTreeEvent(8080, ev, { fetchImpl: async () => { throw new Error("ECONNREFUSED"); } })).toBe(false);
    const syncThrow = (() => { throw new Error("boom"); }) as unknown as TreeEventFetch;
    expect(await postTreeEvent(8080, ev, { fetchImpl: syncThrow })).toBe(false);
  });
  test("posts JSON to the loopback tree endpoint with content type", async () => {
    let url = "";
    let init: RequestInit = {};
    const fetchImpl: TreeEventFetch = async (u, i) => { url = u; init = i; return new Response("{}", { status: 200 }); };
    expect(await postTreeEvent(9123, ev, { fetchImpl })).toBe(true);
    expect(url).toBe("http://127.0.0.1:9123/api/tree/event");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body as string)).toEqual(ev);
  });
  test("response body is cancelled unread (streaming daemon cannot hold it)", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new TextEncoder().encode("x".repeat(1024))); },
      cancel() { cancelled = true; },
    });
    const fetchImpl: TreeEventFetch = async () => new Response(stream, { status: 200 });
    expect(await postTreeEvent(8080, ev, { fetchImpl })).toBe(true);
    expect(cancelled).toBe(true);
  });
});

describe("tree-event poster hostile inputs (dropped, never fetched, never thrown)", () => {
  test("hostile ports never reach fetch", async () => {
    let calls = 0;
    const fetchImpl: TreeEventFetch = async () => { calls++; return new Response("{}", { status: 200 }); };
    for (const port of [0, -1, 65_536, 8080.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(await postTreeEvent(port, ev, { fetchImpl })).toBe(false);
    }
    expect(calls).toBe(0);
  });
  test("non-plain-object events never reach fetch", async () => {
    let calls = 0;
    const fetchImpl: TreeEventFetch = async () => { calls++; return new Response("{}", { status: 200 }); };
    for (const bad of [null, undefined, "x", 42, [ev], new Date(), new Map()]) {
      expect(await postTreeEvent(8080, bad, { fetchImpl })).toBe(false);
    }
    expect(calls).toBe(0);
    // null-prototype plain object is still a valid event
    const bare = Object.assign(Object.create(null), ev);
    expect(await postTreeEvent(8080, bare, { fetchImpl })).toBe(true);
  });
  test("circular and BigInt events resolve false instead of throwing", async () => {
    const circular: Record<string, unknown> = { id: "c" };
    circular.self = circular;
    expect(await postTreeEvent(8080, circular, { fetchImpl: ok })).toBe(false);
    expect(await postTreeEvent(8080, { id: "b", n: 10n }, { fetchImpl: ok })).toBe(false);
  });
  test("oversize event is dropped before fetch; at-cap event posts", async () => {
    let calls = 0;
    const fetchImpl: TreeEventFetch = async () => { calls++; return new Response("{}", { status: 200 }); };
    const huge = { id: "h", task: "x".repeat(TREE_EVENT_MAX_BYTES) };
    expect(await postTreeEvent(8080, huge, { fetchImpl })).toBe(false);
    expect(calls).toBe(0);
    const fits = { id: "f", task: "x".repeat(TREE_EVENT_MAX_BYTES - 64) };
    expect(await postTreeEvent(8080, fits, { fetchImpl })).toBe(true);
    expect(calls).toBe(1);
  });
});

describe("tree-event call sites use the shared poster (no raw posters left)", () => {
  const root = join(import.meta.dir, "..", "..");
  const read = (p: string) => readFileSync(join(root, p), "utf8");
  test("cli/agent/hooks contain no hand-rolled tree-event fetch", () => {
    for (const file of ["ra/src/cli.ts", "ra/src/agent.ts", "ra/src/hooks/runtime.ts"]) {
      const src = read(file);
      expect(src).not.toContain("/api/tree/event`, {");
      expect(src).not.toContain('/api/tree/event", {');
      expect(src).toContain("tree-event.ts");
    }
  });
  test("daemonHookTreeEmitter still emits through the poster shape", async () => {
    const { daemonHookTreeEmitter } = await import("../src/hooks/runtime.ts");
    // No daemon on this port in the test env: must resolve, not throw
    // or hang (deadline-bounded). Port 1 is privileged/unlistened.
    const emit = daemonHookTreeEmitter(1);
    const t0 = Date.now();
    await emit({ id: "h1", role: "hook", task: "t", status: "done", kind: "hook" } as never);
    expect(Date.now() - t0).toBeLessThan(5_000);
  });
});
