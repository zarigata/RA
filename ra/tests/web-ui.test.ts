// tests/web-ui.test.ts — P4.6 web UI slice 1: /api/state contract, live
// tree events (nesting + validation), harness API, server-rendered page,
// and the escaping contract (hostile strings never reach HTML raw).

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { startDaemon } from "../src/server/daemon.ts";
import { AgentTreeStore, buildWebState, escapeHtml, renderDashboard } from "../src/server/web.ts";
import { listHarnessProfiles } from "../src/harness/matrix.ts";

const PROFILE_COUNT = listHarnessProfiles().length;

const PORT = 4319;
const base = `http://127.0.0.1:${PORT}`;
let server: ReturnType<typeof startDaemon> | null = null;

beforeAll(() => {
  server = startDaemon({ port: PORT });
});

afterAll(() => {
  server?.stop(true);
});

describe("web UI state API", () => {
  test("/api/state carries sessions, tree, harness, health", async () => {
    const res = await fetch(`${base}/api/state`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(Array.isArray(body.sessions)).toBe(true);
    expect(Array.isArray(body.tree)).toBe(true);
    expect(body.harness.profiles).toBe(PROFILE_COUNT);
    expect(body.harness.smokePassed).toBe(PROFILE_COUNT);
    expect(body.health.pid).toBeGreaterThan(0);
    for (const s of body.sessions) {
      expect("messages" in s && typeof s.messages).toBe("number");
      expect(JSON.stringify(s)).not.toContain('"content"');
    }
  });

  test("/api/harness lists profiles and resolves a model", async () => {
    const list = await (await fetch(`${base}/api/harness`)).json();
    expect(list.profiles.length).toBe(PROFILE_COUNT);
    const one = await (await fetch(`${base}/api/harness?model=${encodeURIComponent("ollama-lan/qwen3.8:latest")}`)).json();
    // P10.1: selected harness is generic absent valid live evidence;
    // the candidate profile is named in the selection record.
    expect(one.profile.id).toBe("generic");
    expect(one.selection.candidateId).toBe("qwen3.8-27b");
    expect(one.selection.selected).toBe("generic");
    expect(one.selection.reason).toContain("generic default");
  });
});

describe("live agent tree", () => {
  test("events upsert, nest by parentId, and update in place", async () => {
    const post = (payload: unknown) =>
      fetch(`${base}/api/tree/event`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

    expect((await post({ id: "web-test-root", role: "ptah", task: "build slice", status: "running" })).status).toBe(200);
    expect((await post({ id: "web-test-child", parentId: "web-test-root", role: "scout", task: "scan repo", status: "running", model: "qwen3.8:latest" })).status).toBe(200);
    expect((await post({ id: "web-test-child", role: "scout", task: "scan repo", status: "done" })).status).toBe(200);

    const { tree } = await (await fetch(`${base}/api/tree`)).json();
    const root = tree.find((n: { id: string }) => n.id === "web-test-root");
    expect(root).toBeTruthy();
    expect(root.children.length).toBe(1);
    expect(root.children[0].id).toBe("web-test-child");
    expect(root.children[0].status).toBe("done");
    expect(root.children[0].model).toBe("qwen3.8:latest");
    expect(root.children[0].endedAt).toBeGreaterThan(0);
  });

  test("invalid events are rejected with 400", async () => {
    const post = (payload: unknown) =>
      fetch(`${base}/api/tree/event`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    expect((await post({ task: "no role" })).status).toBe(400);
    expect((await post({ role: "ptah" })).status).toBe(400);
    expect((await post({ role: "  ", task: "blank role" })).status).toBe(400);
  });

  test("store seeds one saved root per session and never duplicates", () => {
    const store = new AgentTreeStore();
    const session = { id: "/tmp/x", cwd: "/tmp/x", messages: [], simpleMode: false, created: 123 };
    store.seedFromSessions([session]);
    store.seedFromSessions([session]);
    expect(store.size).toBe(1);
    expect(store.tree()[0]!.status).toBe("saved");
  });
});

describe("rendered page + escaping", () => {
  test("GET / serves the Board with panels and SSE", async () => {
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("FEVERBUG");
    expect(html).toContain("Agent tree (live)");
    expect(html).toContain("Harness matrix");
    expect(html).toContain("/api/events");
    expect(html).toContain("/api/state");
    expect(html).toContain("web-test-root"); // live tree is server-rendered
  });

  test("hostile strings are escaped in HTML and embedded JSON", async () => {
    const payload = "<script>alert(1)</script>";
    await fetch(`${base}/api/tree/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "web-test-xss", role: "ptah", task: payload, status: "running" }),
    });
    const html = await (await fetch(`${base}/`)).text();
    expect(html).not.toContain(payload);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(escapeHtml(payload)).toBe("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  test("renderDashboard is pure over state (no daemon needed)", () => {
    const store = new AgentTreeStore();
    store.upsert({ id: "a", role: "thoth", task: "plan <b>now</b>", status: "running" });
    const html = renderDashboard(buildWebState(store, Date.now()));
    expect(html).toContain("plan &lt;b&gt;now&lt;/b&gt;");
    expect(html).not.toContain("plan <b>now</b>");
  });
});
