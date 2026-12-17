// tests/board-run.test.ts — P9 queue #1: Board run execution route.
// Starter Run/Stop wired through the session/permission machinery:
// ApprovalBroker "ask" mode with the page as surface. Every executor
// here is scripted (recorded lane — no model, no paid API, labelled);
// the real pipeline is exercised only by the director's own runs.

import { describe, expect, test } from "bun:test";
import { BoardRunManager, type BoardRunExecutor } from "../src/server/board-run.ts";
import {
  AgentTreeStore,
  buildBoardState,
  handleBoardApi,
  renderBoard,
} from "../src/server/web.ts";

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

async function until(fn: () => boolean, ms = 2000): Promise<void> {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error("until() timed out");
    await tick(5);
  }
}

function manager(executor: BoardRunExecutor, extra: object = {}) {
  const recorded: Array<[string, string]> = [];
  const m = new BoardRunManager({
    cwd: "/tmp",
    executor,
    recordSession: (role, content) => recorded.push([role, content]),
    cancelActive: () => true,
    ...extra,
  });
  return { m, recorded };
}

describe("BoardRunManager lifecycle", () => {
  test("start → done: summary, files, session recorded user+assistant", async () => {
    const { m, recorded } = manager(async () => ({ summary: "Built the page.", filesWritten: ["index.html"] }));
    const snap = m.start("a landing page for my bakery");
    expect(snap?.status).toBe("running");
    expect(snap?.title).toBe("a landing page for my bakery");
    await until(() => m.snapshot().status === "done");
    const done = m.snapshot();
    expect(done.summary).toBe("Built the page.");
    expect(done.filesWritten).toEqual(["index.html"]);
    expect(done.message).toContain("1 file changed");
    expect(done.finishedAt).not.toBeNull();
    expect(recorded.map(([r]) => r)).toEqual(["user", "assistant"]);
  });

  test("second start while busy is refused (null), never queued", async () => {
    let release!: () => void;
    const { m } = manager(() => new Promise((res) => { release = () => res({ summary: "ok", filesWritten: [] }); }));
    expect(m.start("first")).not.toBeNull();
    expect(m.start("second")).toBeNull();
    release();
    await until(() => m.snapshot().status === "done");
    expect(m.start("third")).not.toBeNull();
    release();
    await until(() => m.snapshot().status === "done");
  });

  test("executor failure → failed with named error, not fake success", async () => {
    const { m } = manager(async () => { throw new Error("no model configured"); });
    m.start("anything");
    await until(() => m.snapshot().status === "failed");
    expect(m.snapshot().error).toContain("no model configured");
    expect(m.snapshot().summary).toBeNull();
  });

  test("empty summary → failed by name (cannot say what it did)", async () => {
    const { m } = manager(async () => ({ summary: "", filesWritten: [] }));
    m.start("anything");
    await until(() => m.snapshot().status === "failed");
    expect(m.snapshot().error).toContain("without a summary");
  });

  test("secrets are redacted from title, summary, and approval detail", async () => {
    const secret = "sk-" + "a".repeat(30);
    const { m } = manager(async ({ approvals }) => {
      await approvals.ask({ tool: "bash", summary: `echo ${secret}`, detail: `echo ${secret}`, reason: "permission-ask" });
      return { summary: `used ${secret}`, filesWritten: [] };
    });
    m.start(`build with ${secret}`);
    await until(() => m.snapshot().status === "waiting-approval");
    const pending = m.snapshot().pendingApprovals[0]!;
    expect(pending.summary).not.toContain(secret);
    expect(pending.detail).not.toContain(secret);
    expect(m.snapshot().title).not.toContain(secret);
    m.decide(pending.id, "allow-once");
    await until(() => m.snapshot().status === "done");
    expect(m.snapshot().summary).not.toContain(secret);
  });
});

describe("Board approval surface", () => {
  test("ask parks as pending approval; allow-once lets the tool proceed", async () => {
    let proceeded: boolean | null = null;
    const { m } = manager(async ({ approvals }) => {
      expect(approvals.mode).toBe("ask"); // web never auto-approves
      proceeded = await approvals.ask({
        tool: "write", summary: "index.html", diffPreview: "+<h1>Hi</h1>", reason: "permission-ask",
      });
      return { summary: proceeded ? "wrote it" : "skipped", filesWritten: proceeded ? ["index.html"] : [] };
    });
    m.start("make a page");
    await until(() => m.snapshot().status === "waiting-approval");
    const pending = m.snapshot().pendingApprovals;
    expect(pending).toHaveLength(1);
    expect(pending[0]!.tool).toBe("write");
    expect(pending[0]!.diffPreview).toContain("+<h1>Hi</h1>");
    expect(m.snapshot().message).toContain("needs your okay");
    expect(m.decide(pending[0]!.id, "allow-once")).toBe(true);
    await until(() => m.snapshot().status === "done");
    expect(proceeded).toBe(true);
    expect(m.snapshot().approvalsDecided).toBe(1);
    expect(m.snapshot().pendingApprovals).toHaveLength(0);
  });

  test("deny is honoured; allow-session covers the next ask without parking", async () => {
    const seen: boolean[] = [];
    const { m } = manager(async ({ approvals }) => {
      seen.push(await approvals.ask({ tool: "bash", summary: "rm x", detail: "rm x", bashPrefix: "rm", reason: "permission-ask" }));
      seen.push(await approvals.ask({ tool: "edit", summary: "a.ts", reason: "edit-review" }));
      seen.push(await approvals.ask({ tool: "edit", summary: "b.ts", reason: "edit-review" }));
      return { summary: "done", filesWritten: [] };
    });
    m.start("tidy up");
    await until(() => m.snapshot().pendingApprovals.length === 1);
    m.decide(m.snapshot().pendingApprovals[0]!.id, "deny");
    await until(() => m.snapshot().pendingApprovals.length === 1);
    m.decide(m.snapshot().pendingApprovals[0]!.id, "allow-session");
    await until(() => m.snapshot().status === "done");
    expect(seen).toEqual([false, true, true]); // third ask covered by session grant
    expect(m.snapshot().approvalsDecided).toBe(2);
  });

  test("undecided approval times out as deny (walk-away safe)", async () => {
    let proceeded: boolean | null = null;
    const { m } = manager(
      async ({ approvals }) => {
        proceeded = await approvals.ask({ tool: "bash", summary: "ls", detail: "ls", reason: "permission-ask" });
        return { summary: "done", filesWritten: [] };
      },
      { approvalTimeoutMs: 30 },
    );
    m.start("look around");
    await until(() => m.snapshot().status === "done");
    expect(proceeded).toBe(false);
    expect(m.snapshot().approvalsDecided).toBe(1);
  });

  test("decide with unknown/stale id returns false", async () => {
    const { m } = manager(async () => ({ summary: "ok", filesWritten: [] }));
    expect(m.decide("ap-999", "allow-once")).toBe(false);
  });
});

describe("Board stop", () => {
  test("stop denies pending approvals, cancels, lands stopped", async () => {
    let cancels = 0;
    let proceeded: boolean | null = null;
    const { m } = manager(
      async ({ approvals }) => {
        proceeded = await approvals.ask({ tool: "bash", summary: "sleep 99", detail: "sleep 99", reason: "permission-ask" });
        throw new Error("Turn cancelled by user");
      },
      { cancelActive: () => { cancels++; return true; } },
    );
    m.start("long job");
    await until(() => m.snapshot().status === "waiting-approval");
    expect(m.stop()).toBe(true);
    await until(() => m.snapshot().status === "stopped");
    expect(proceeded).toBe(false);
    expect(cancels).toBe(1);
    expect(m.snapshot().pendingApprovals).toHaveLength(0);
    expect(m.snapshot().message).toContain("Undo");
  });

  test("stop when idle is false, not fake success", () => {
    const { m } = manager(async () => ({ summary: "ok", filesWritten: [] }));
    expect(m.stop()).toBe(false);
    expect(m.snapshot().status).toBe("idle");
  });
});

describe("/api/run routes (handler, scripted executor)", () => {
  const call = (m: BoardRunManager, method: string, path: string, body?: unknown) =>
    handleBoardApi(
      new Request(`http://127.0.0.1${path}`, {
        method,
        ...(body !== undefined
          ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
          : {}),
      }),
      new URL(`http://127.0.0.1${path}`),
      { cwd: "/tmp", boardRun: m },
    );

  test("POST starts (202), GET reports, busy POST is 409 with snapshot", async () => {
    let release!: () => void;
    const { m } = manager(() => new Promise((res) => { release = () => res({ summary: "ok", filesWritten: [] }); }));
    const started = await call(m, "POST", "/api/run", { prompt: "build a thing" });
    expect(started?.status).toBe(202);
    expect((await started!.json()).run.status).toBe("running");

    const busy = await call(m, "POST", "/api/run", { prompt: "another" });
    expect(busy?.status).toBe(409);
    const busyBody = await busy!.json();
    expect(busyBody.error).toBe("run_busy");
    expect(busyBody.run.status).toBe("running");

    release();
    await until(() => m.snapshot().status === "done");
    const status = await call(m, "GET", "/api/run");
    expect((await status!.json()).run.status).toBe("done");
  });

  test("validation still runs before anything starts", async () => {
    const { m } = manager(async () => ({ summary: "ok", filesWritten: [] }));
    expect((await call(m, "POST", "/api/run", { prompt: "" }))?.status).toBe(400);
    expect((await call(m, "POST", "/api/run", {}))?.status).toBe(400);
    expect(m.snapshot().status).toBe("idle");
  });

  test("stop route: idle 409 named; running stops", async () => {
    let release!: () => void;
    const { m } = manager(() => new Promise((res) => { release = () => res({ summary: "ok", filesWritten: [] }); }));
    const idle = await call(m, "POST", "/api/run/stop");
    expect(idle?.status).toBe(409);
    expect((await idle!.json()).error).toBe("nothing_running");
    await call(m, "POST", "/api/run", { prompt: "go" });
    const stopped = await call(m, "POST", "/api/run/stop");
    expect(stopped?.status).toBe(200);
    release();
    await until(() => m.snapshot().status === "stopped");
  });

  test("approval route: bad decision 400, unknown id 404, real decide 200", async () => {
    const { m } = manager(async ({ approvals }) => {
      await approvals.ask({ tool: "write", summary: "x.html", reason: "permission-ask" });
      return { summary: "ok", filesWritten: [] };
    });
    await call(m, "POST", "/api/run", { prompt: "go" });
    await until(() => m.snapshot().pendingApprovals.length === 1);
    const id = m.snapshot().pendingApprovals[0]!.id;

    expect((await call(m, "POST", "/api/run/approval", { id, decision: "yolo" }))?.status).toBe(400);
    expect((await call(m, "POST", "/api/run/approval", { decision: "deny" }))?.status).toBe(400);
    expect((await call(m, "POST", "/api/run/approval", { id: "ap-999", decision: "deny" }))?.status).toBe(404);
    const ok = await call(m, "POST", "/api/run/approval", { id, decision: "allow-once" });
    expect(ok?.status).toBe(200);
    await until(() => m.snapshot().status === "done");
  });
});

describe("starter surface carries the approval UI", () => {
  const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"), { mode: "starter" });

  test("approval + result panels, plain choices, wired endpoints", () => {
    expect(html).toContain('id="approval-panel"');
    expect(html).toContain('id="run-result"');
    expect(html).toContain('aria-label="FeverBug needs your okay"');
    expect(html).toContain("Allow this once");
    expect(html).toContain("Allow for this run");
    expect(html).toContain("Say no");
    expect(html).toContain("apiFetch('/api/run/approval'");
    expect(html).toContain("apiFetch('/api/run/stop'");
    expect(html).toContain("pollRun()");
  });

  test("no stale not-wired copy for run/stop", () => {
    expect(html).not.toContain("Running from this page is not wired up yet");
    expect(html).not.toContain("Stopping from this page is not wired up yet");
  });
});

describe("starter approval + run-result plain-words (snapshot)", () => {
  test("pending approval carries plain text + private flag; raw kept for advanced", async () => {
    const { m } = manager(async ({ approvals }) => {
      await approvals.ask({
        tool: "edit",
        summary: "edit /home/someone/bakery/.env",
        detail: "Review edit to /home/someone/bakery/.env before it applies",
        diffPreview: "- PORT=1\n+ PORT=2",
        reason: "edit-review",
      });
      return { summary: "done", filesWritten: [] };
    });
    m.start("change the port");
    await until(() => m.snapshot().status === "waiting-approval");
    const a = m.snapshot().pendingApprovals[0]!;
    expect(a.summary).toContain("/home/someone/bakery/.env"); // advanced raw
    expect(a.plainSummary).toBe("edit a private file");
    expect(a.plainDetail).toBe("Review edit to a private file before it applies");
    expect(a.plainDiffPreview).toContain("PORT=2");
    expect(a.privateFile).toBe(true);
    expect(JSON.stringify([a.plainSummary, a.plainDetail])).not.toContain("someone");
    m.decide(a.id, "deny");
    await until(() => m.snapshot().status === "done");
  });

  test("plain changed-file names beside raw filesWritten", async () => {
    const { m } = manager(async () => ({
      summary: "Built it.",
      filesWritten: ["/home/someone/bakery/index.html", "/home/someone/bakery/.env"],
    }));
    m.start("build");
    await until(() => m.snapshot().status === "done");
    const done = m.snapshot();
    expect(done.filesWritten[0]).toContain("/home/someone");
    expect(done.plainFilesWritten).toEqual(["index.html", "a private file"]);
  });

  test("plain summary: no home/windows path, signed URL, or secret name; raw kept", async () => {
    const { m } = manager(async () => ({
      summary: "Updated /home/someone/bakery/src/app.ts and C:\\Users\\someone\\notes.txt; fetched https://files.example.com/dl?sig=SECRETTOKEN and/or 1/2 done. Key at ~/.ssh/id_rsa, settings in .env.",
      filesWritten: [],
    }));
    m.start("build");
    await until(() => m.snapshot().status === "done");
    const done = m.snapshot();
    expect(done.summary).toContain("/home/someone"); // advanced/API raw
    const plain = done.plainSummary ?? "";
    for (const leak of ["/home/someone", "someone", "sig=", "SECRETTOKEN", "id_rsa", ".env", "C:", "\\Users"]) {
      expect(plain).not.toContain(leak);
    }
    expect(plain).toContain("app.ts in src");
    expect(plain).toContain("a web page at files.example.com");
    expect(plain).toContain("and/or 1/2"); // prose slashes untouched
    expect(plain).toContain("a private file");
    expect(done.privateFile).toBe(true);
    expect(done.plainError).toBeNull();
  });

  test("plain error: exception paths/URLs/secret names hidden; huge + control chars capped", async () => {
    const { m } = manager(async () => {
      throw new Error("ENOENT /home/someone/bakery/.env via https://api.example.com/v1?key=SECRETTOKEN \u0007" + "x".repeat(5000));
    });
    m.start("build");
    await until(() => m.snapshot().status === "failed");
    const done = m.snapshot();
    expect(done.error).toContain("/home/someone"); // advanced/API raw
    const plain = done.plainError ?? "";
    for (const leak of ["/home/someone", "someone", "key=", "SECRETTOKEN", ".env", "\u0007"]) {
      expect(plain).not.toContain(leak);
    }
    expect(plain).toContain("a private file");
    expect(plain.length).toBeLessThanOrEqual(1001);
    expect(done.privateFile).toBe(true);
    expect(done.plainSummary).toBeNull();
  });

  test("clean summary/error: plain equals words, no private flag; idle nulls", async () => {
    const { m } = manager(async () => ({ summary: "Built the page and/or menu.", filesWritten: [] }));
    expect(m.snapshot().plainSummary).toBeNull();
    expect(m.snapshot().plainError).toBeNull();
    expect(m.snapshot().privateFile).toBe(false);
    m.start("build");
    await until(() => m.snapshot().status === "done");
    expect(m.snapshot().plainSummary).toBe("Built the page and/or menu.");
    expect(m.snapshot().privateFile).toBe(false);
  });

  test("starter client renders plain summary/error only + private warning", () => {
    const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"), { mode: "starter" });
    const result = html.slice(html.indexOf("function renderRunResult"), html.indexOf("function applyRunSnapshot"));
    expect(result).toContain("run.plainSummary");
    expect(result).toContain("run.plainError");
    expect(result).toContain("run.privateFile");
    expect(result).toContain("mention a private file");
    expect(result).not.toContain("run.summary");
    expect(result).not.toContain("run.error");
  });
});
