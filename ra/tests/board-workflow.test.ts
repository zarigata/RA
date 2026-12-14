// tests/board-workflow.test.ts — P9 queue: Board workflow launcher.
// Starter list → plan preview → one-time approval token → launch
// exactly that plan. Every executor/loader here is scripted
// (recorded lane — no workflow module executed, no model, no paid
// API, labelled); the director's first real launch is the live proof.

import { describe, expect, test } from "bun:test";
import {
  BoardWorkflowManager,
  shapeWorkflowPreview,
  type BoardWorkflowExecutor,
} from "../src/server/board-workflow.ts";
import { BoardRunManager } from "../src/server/board-run.ts";
import { handleBoardApi, renderBoard, buildBoardState, AgentTreeStore } from "../src/server/web.ts";
import type { WorkflowDef } from "../src/workflows/types.ts";
import type { WorkflowLoadResult } from "../src/workflows/load.ts";

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 2000): Promise<void> {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error("until() timed out");
    await tick(5);
  }
}

const reviewDef: WorkflowDef = {
  name: "review-thing",
  description: "Review a change with helpers and checks",
  budgetTokens: 100_000,
  inputs: {
    range: { type: "string", default: "HEAD~1..HEAD", description: "Git range to review" },
  },
  tools: { lint: { command: ["bunx", "eslint", "."] } },
  steps: [
    { kind: "tool", id: "inventory", title: "list changed files", tool: "glob", args: { pattern: "src/**/*.ts" } },
    {
      kind: "agent", id: "analyse", title: "analyse the change", role: "scout",
      prompt: "Analyse {input.range}\n{inventory.summary}", inputs: ["inventory"],
      budgetTokens: 40_000, write: true, scopes: ["src"],
    },
    { kind: "gate", id: "check", title: "tests pass", check: { kind: "command", argv: ["bun", "test", "tests/x.test.ts"] }, inputs: ["analyse"] },
  ],
};

const requiredDef: WorkflowDef = {
  name: "needs-input",
  description: "Needs a topic",
  budgetTokens: 10_000,
  inputs: { topic: { type: "string", required: true, description: "What to look at" } },
  steps: [{ kind: "agent", id: "look", title: "look", role: "scout", prompt: "Look at {input.topic}", budgetTokens: 5_000 }],
};

const packDef: WorkflowDef = {
  name: "pack-thing",
  description: "Plan from a pack",
  budgetTokens: 50_000,
  packInventory: true,
  inputs: { pack: { type: "string", default: "mmorpg" } },
  steps: [],
};

function loadResult(defs: WorkflowDef[] = [reviewDef], failures: WorkflowLoadResult["failures"] = []): WorkflowLoadResult {
  return { workflows: defs.map((def) => ({ def, file: `/home/user/workflows/${def.name}.ts` })), failures };
}

function manager(
  executor: BoardWorkflowExecutor = async () => ({
    recordId: "wf-test-1", status: "completed", result: "All good.",
    stepsDone: 3, stepsTotal: 3, tokensIn: 100, tokensOut: 50, costUsd: 0,
  }),
  extra: object = {},
) {
  const calls: Array<Parameters<BoardWorkflowExecutor>[0]> = [];
  const recorded: Array<[string, string]> = [];
  const m = new BoardWorkflowManager({
    cwd: "/tmp",
    loadWorkflows: async () => loadResult(),
    executor: async (ctx) => { calls.push(ctx); return executor(ctx); },
    recordSession: (role, content) => recorded.push([role, content]),
    cancelActive: () => true,
    ...extra,
  });
  return { m, calls, recorded };
}

describe("workflow list + plan preview (nothing runs)", () => {
  test("list summarises workflows and names broken files, redacted", async () => {
    const secret = "sk-" + "a".repeat(30);
    const { m } = manager(undefined, {
      loadWorkflows: async () => loadResult([reviewDef], [{ file: "/w/broken.ts", errors: [`bad ${secret}`] }]),
    });
    const list = await m.list();
    expect(list.workflows).toHaveLength(1);
    expect(list.workflows[0]).toMatchObject({ name: "review-thing", steps: 3, budgetTokens: 100_000, packInventory: false });
    expect(list.workflows[0]!.inputs[0]).toMatchObject({ name: "range", defaultValue: "HEAD~1..HEAD", required: false, plainDescription: "Git range to review", descriptionPrivateFile: false });
    expect(list.failures[0]!.errors[0]).not.toContain(secret);
  });

  test("empty list is an honest empty, not an error", async () => {
    const { m } = manager(undefined, { loadWorkflows: async () => loadResult([]) });
    expect(await m.list()).toEqual({ workflows: [], failures: [] });
  });

  test("preview: plain steps, writes, commands, practice cost class, token — executor untouched", async () => {
    const { m, calls } = manager();
    const out = await m.preview("review-thing", {}, undefined);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.token.length).toBeGreaterThan(10);
    expect(out.expiresAt).toBeGreaterThan(Date.now());
    const p = out.preview;
    expect(p.mode).toBe("recorded");
    expect(p.modeLabel).toContain("Practice run");
    expect(p.costClass).toContain("No AI models are called");
    expect(p.costClass).toContain("still really run");
    expect(p.steps.map((s) => s.plain)).toEqual([
      "Use a helper on this computer to list the files that match a pattern",
      "Ask a practice helper to look around and report what it finds — no AI model is called",
      "Check the work — run the project's automatic checks",
    ]);
    expect(p.writes).toEqual(["src"]);
    expect(p.commands).toContain("bun test tests/x.test.ts");
    expect(p.commands).toContain("lint: bunx eslint .");
    expect(p.warnings.join(" ")).toContain("can change files in: src");
    expect(p.inputs).toEqual([{ name: "range", value: "HEAD~1..HEAD" }]);
    expect(calls).toHaveLength(0);
    expect(m.snapshot().status).toBe("idle");
  });

  test("live preview: cost class says may cost money, cap is not a quote", async () => {
    const { m } = manager();
    const out = await m.preview("review-thing", {}, "live");
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.preview.modeLabel).toContain("Real run");
    expect(out.preview.costClass).toContain("may cost money");
    expect(out.preview.costClass).toContain("not a price quote");
    expect(out.preview.steps[1]!.plain).toBe("Ask an AI helper to look around and report what it finds");
    expect(out.preview.warnings.join(" ")).toContain("Nothing is auto-approved");
  });

  test("unknown and hostile names refused by name, never as a path", async () => {
    const { m, calls } = manager();
    for (const name of ["nope", "../../etc/passwd", "/etc/passwd", "review-thing.ts", "", 42, null]) {
      const out = await m.preview(name, {}, undefined);
      expect(out.ok).toBe(false);
      if (!out.ok) {
        expect(out.status).toBe(404);
        expect(out.error).toBe("workflow_unknown");
      }
    }
    const hostile = await m.preview("../../etc/passwd", {}, undefined);
    if (!hostile.ok) expect(hostile.message).toContain("never as file paths");
    expect(calls).toHaveLength(0);
  });

  test("broken workflow file is a named 422, not a silent skip", async () => {
    const { m } = manager(undefined, {
      loadWorkflows: async () => loadResult([], [{ file: "/w/broken.ts", errors: ["steps: empty"] }]),
    });
    const out = await m.preview("broken", {}, undefined);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.status).toBe(422);
      expect(out.message).toContain("steps: empty");
    }
  });

  test("hostile inputs refused: unknown key, missing required, huge, too many, bad mode", async () => {
    const { m } = manager(undefined, { loadWorkflows: async () => loadResult([reviewDef, requiredDef]) });
    const unknown = await m.preview("review-thing", { bogus: "x" }, undefined);
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.message).toContain("unknown input 'bogus'");
    const missing = await m.preview("needs-input", {}, undefined);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.message).toContain("missing required input 'topic'");
    const huge = await m.preview("review-thing", { range: "x".repeat(4001) }, undefined);
    expect(huge.ok).toBe(false);
    if (!huge.ok) expect(huge.error).toBe("input_too_large");
    const many = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, "v"]));
    const tooMany = await m.preview("review-thing", many, undefined);
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) expect(tooMany.error).toBe("inputs_too_many");
    const badMode = await m.preview("review-thing", {}, "yolo");
    expect(badMode.ok).toBe(false);
    if (!badMode.ok) expect(badMode.error).toBe("mode_invalid");
  });

  test("pack-inventory preview expands via injected expander; missing pack named", async () => {
    const expanded: WorkflowDef = { ...packDef, packInventory: false, steps: reviewDef.steps };
    const { m } = manager(undefined, {
      loadWorkflows: async () => loadResult([packDef]),
      expandPackInventory: async (_def: WorkflowDef, packName: string) => {
        expect(packName).toBe("mmorpg");
        return expanded;
      },
    });
    const out = await m.preview("pack-thing", {}, undefined);
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.preview.pack).toBe("mmorpg");
      expect(out.preview.stepCount).toBe(3);
    }
    const noPack: WorkflowDef = { ...packDef, inputs: { pack: { type: "string" } } };
    const { m: m2 } = manager(undefined, { loadWorkflows: async () => loadResult([noPack]) });
    const refused = await m2.preview("pack-thing", {}, undefined);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toBe("pack_required");
  });

  test("shapeWorkflowPreview caps and redacts hostile description", () => {
    const secret = "sk-" + "b".repeat(30);
    const def: WorkflowDef = { ...reviewDef, description: `desc ${secret} ${"x".repeat(900)}` };
    const p = shapeWorkflowPreview(def, "/w/x.ts", { range: "HEAD" }, "recorded");
    expect(p.description).not.toContain(secret);
    expect(p.description.length).toBeLessThanOrEqual(500);
  });
});

describe("approval gate: deny / expiry / changed plan run nothing", () => {
  test("launch without a preview token is refused, nothing runs", async () => {
    const { m, calls } = manager();
    for (const token of [undefined, "", "made-up-token", 7]) {
      const out = await m.launch(token);
      expect(out.ok).toBe(false);
    }
    expect(calls).toHaveLength(0);
  });

  test("deny kills the token; later launch refused; executor never called", async () => {
    const { m, calls } = manager();
    const preview = await m.preview("review-thing", {}, undefined);
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(m.deny(preview.token)).toBe(true);
    expect(m.deny(preview.token)).toBe(false);
    const out = await m.launch(preview.token);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.status).toBe(404);
    expect(calls).toHaveLength(0);
    expect(m.snapshot().status).toBe("idle");
  });

  test("expired approval refused by name, nothing runs", async () => {
    let now = 1_000_000;
    const { m, calls } = manager(undefined, { now: () => now, tokenTtlMs: 60_000 });
    const preview = await m.preview("review-thing", {}, undefined);
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    now += 61_000;
    const out = await m.launch(preview.token);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.status).toBe(410);
      expect(out.error).toBe("approval_expired");
    }
    expect(calls).toHaveLength(0);
  });

  test("plan changed since preview: launch refused, nothing runs", async () => {
    let def = reviewDef;
    const { m, calls } = manager(undefined, { loadWorkflows: async () => loadResult([def]) });
    const preview = await m.preview("review-thing", {}, "live");
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    def = { ...reviewDef, budgetTokens: 999_999 };
    const out = await m.launch(preview.token);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.status).toBe(409);
      expect(out.error).toBe("plan_changed");
    }
    expect(calls).toHaveLength(0);
  });

  test("approval token is single-use", async () => {
    const { m, calls } = manager();
    const preview = await m.preview("review-thing", {}, undefined);
    if (!preview.ok) throw new Error("preview failed");
    expect((await m.launch(preview.token)).ok).toBe(true);
    await until(() => m.snapshot().status === "done");
    const again = await m.launch(preview.token);
    expect(again.ok).toBe(false);
    expect(calls).toHaveLength(1);
  });
});

describe("launch lifecycle (scripted executor, recorded lane)", () => {
  test("approve → run → done: executor gets exact def/inputs/mode, session recorded, practice cost label", async () => {
    const { m, calls, recorded } = manager();
    const preview = await m.preview("review-thing", { range: "HEAD~2..HEAD" }, undefined);
    if (!preview.ok) throw new Error("preview failed");
    const launched = await m.launch(preview.token);
    expect(launched.ok).toBe(true);
    await until(() => m.snapshot().status === "done");
    const snap = m.snapshot();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.def.name).toBe("review-thing");
    expect(calls[0]!.inputs).toEqual({ range: "HEAD~2..HEAD" });
    expect(calls[0]!.mode).toBe("recorded");
    expect(calls[0]!.approvals.mode).toBe("ask"); // web never auto-approves
    expect(snap.result).toBe("All good.");
    expect(snap.recordId).toBe("wf-test-1");
    expect(snap.message).toContain("3 of 3 steps");
    expect(snap.costLabel).toContain("no AI models were called");
    expect(recorded.map(([r]) => r)).toEqual(["user", "assistant"]);
  });

  test("busy: second launch 409 and approval kept until the first finishes", async () => {
    let release!: () => void;
    let first = true;
    const { m, calls } = manager(() => {
      if (first) {
        first = false;
        return new Promise((res) => {
          release = () => res({ status: "completed", result: "one", stepsDone: 3, stepsTotal: 3, tokensIn: 0, tokensOut: 0, costUsd: 0 });
        });
      }
      return Promise.resolve({ status: "completed", result: "two", stepsDone: 3, stepsTotal: 3, tokensIn: 0, tokensOut: 0, costUsd: 0 });
    });
    const p1 = await m.preview("review-thing", {}, undefined);
    const p2 = await m.preview("review-thing", {}, undefined);
    if (!p1.ok || !p2.ok) throw new Error("preview failed");
    expect((await m.launch(p1.token)).ok).toBe(true);
    const busy = await m.launch(p2.token);
    expect(busy.ok).toBe(false);
    if (!busy.ok) expect(busy.status).toBe(409);
    release();
    await until(() => m.snapshot().status === "done");
    expect((await m.launch(p2.token)).ok).toBe(true);
    await until(() => m.snapshot().result === "two");
    expect(calls).toHaveLength(2);
  });

  test("busyElsewhere (composer run) blocks launch with 409", async () => {
    const { m, calls } = manager(undefined, { busyElsewhere: () => true });
    const preview = await m.preview("review-thing", {}, undefined);
    if (!preview.ok) throw new Error("preview failed");
    const out = await m.launch(preview.token);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.status).toBe(409);
    expect(calls).toHaveLength(0);
  });

  test("composer run refuses while a workflow launch is busy (cross-check)", () => {
    const run = new BoardRunManager({
      cwd: "/tmp",
      executor: async () => ({ summary: "x", filesWritten: [] }),
      busyElsewhere: () => true,
    });
    expect(run.start("anything")).toBeNull();
  });

  test("stop denies parked approvals, cancels, settles stopped; idle stop is false", async () => {
    let cancelled = false;
    let release!: () => void;
    const { m } = manager(
      () => new Promise((res) => {
        release = () => res({ status: "failed", stepsDone: 1, stepsTotal: 3, tokensIn: 0, tokensOut: 0, costUsd: 0 });
      }),
      { cancelActive: () => { cancelled = true; return true; } },
    );
    expect(m.stop()).toBe(false);
    const preview = await m.preview("review-thing", {}, undefined);
    if (!preview.ok) throw new Error("preview failed");
    await m.launch(preview.token);
    expect(m.stop()).toBe(true);
    expect(cancelled).toBe(true);
    release();
    await until(() => m.snapshot().status === "stopped");
    expect(m.snapshot().message).toContain("already finished stay finished");
  });

  test("per-tool ask inside the run parks on the page; allow-once proceeds", async () => {
    let proceeded: boolean | null = null;
    const { m } = manager(async ({ approvals }) => {
      proceeded = await approvals.ask({ tool: "bash", summary: "bun test", reason: "permission-ask" });
      return { status: "completed", result: proceeded ? "ran" : "skipped", stepsDone: 3, stepsTotal: 3, tokensIn: 0, tokensOut: 0, costUsd: 0 };
    });
    const preview = await m.preview("review-thing", {}, "live");
    if (!preview.ok) throw new Error("preview failed");
    await m.launch(preview.token);
    await until(() => m.snapshot().status === "waiting-approval");
    const pending = m.snapshot().pendingApprovals;
    expect(pending).toHaveLength(1);
    expect(pending[0]!.tool).toBe("bash");
    expect(m.decide(pending[0]!.id, "allow-once")).toBe(true);
    await until(() => m.snapshot().status === "done");
    expect(proceeded).toBe(true);
    expect(m.snapshot().approvalsDecided).toBe(1);
  });

  test("undecided per-tool ask times out as deny", async () => {
    let proceeded: boolean | null = null;
    const { m } = manager(
      async ({ approvals }) => {
        proceeded = await approvals.ask({ tool: "write", summary: "x.ts", reason: "permission-ask" });
        return { status: "completed", result: "done", stepsDone: 3, stepsTotal: 3, tokensIn: 0, tokensOut: 0, costUsd: 0 };
      },
      { approvalTimeoutMs: 30 },
    );
    const preview = await m.preview("review-thing", {}, "live");
    if (!preview.ok) throw new Error("preview failed");
    await m.launch(preview.token);
    await until(() => m.snapshot().status === "done");
    expect(proceeded).toBe(false);
  });

  test("huge result capped + labelled; secrets redacted from result and progress; progress capped", async () => {
    const secret = "sk-" + "c".repeat(30);
    const { m } = manager(async ({ onProgress }) => {
      for (let i = 0; i < 50; i++) onProgress(`wave ${i} ${secret}`);
      return {
        status: "completed", result: `${secret} ${"y".repeat(20_000)}`,
        stepsDone: 3, stepsTotal: 3, tokensIn: 0, tokensOut: 0, costUsd: 0,
      };
    });
    const preview = await m.preview("review-thing", {}, undefined);
    if (!preview.ok) throw new Error("preview failed");
    await m.launch(preview.token);
    await until(() => m.snapshot().status === "done");
    const snap = m.snapshot();
    expect(snap.resultTruncated).toBe(true);
    expect(snap.result!.length).toBeLessThanOrEqual(8_000);
    expect(snap.result).not.toContain(secret);
    expect(snap.progress).toHaveLength(30);
    expect(snap.progress.join(" ")).not.toContain(secret);
  });

  test("executor failure and non-completed status are named failures, never fake success", async () => {
    const { m } = manager(async () => { throw new Error("no model configured"); });
    const p1 = await m.preview("review-thing", {}, "live");
    if (!p1.ok) throw new Error("preview failed");
    await m.launch(p1.token);
    await until(() => m.snapshot().status === "failed");
    expect(m.snapshot().error).toContain("no model configured");

    const { m: m2 } = manager(async () => ({
      recordId: "wf-test-9", status: "denied", stepsDone: 1, stepsTotal: 3, tokensIn: 0, tokensOut: 0, costUsd: 0,
    }));
    const p2 = await m2.preview("review-thing", {}, undefined);
    if (!p2.ok) throw new Error("preview failed");
    await m2.launch(p2.token);
    await until(() => m2.snapshot().status === "failed");
    expect(m2.snapshot().error).toContain("'denied'");
    expect(m2.snapshot().error).toContain("wf-test-9");
  });
});

describe("Board API routes", () => {
  const req = (path: string, method = "GET", body?: unknown) =>
    new Request(`http://127.0.0.1${path}`, {
      method,
      ...(body !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });

  test("list → preview → launch → status → stop-when-idle 409", async () => {
    const { m } = manager();
    const deps = { boardWorkflow: m };
    const list = await handleBoardApi(req("/api/workflows"), new URL("http://127.0.0.1/api/workflows"), deps);
    expect(list?.status).toBe(200);
    expect((await list!.json()).workflows[0].name).toBe("review-thing");

    const preview = await handleBoardApi(
      req("/api/workflows/preview", "POST", { name: "review-thing" }),
      new URL("http://127.0.0.1/api/workflows/preview"), deps,
    );
    expect(preview?.status).toBe(200);
    const previewBody = await preview!.json();
    expect(previewBody.preview.mode).toBe("recorded");
    expect(previewBody.approval.token).toBeTruthy();

    const launch = await handleBoardApi(
      req("/api/workflows/launch", "POST", { token: previewBody.approval.token }),
      new URL("http://127.0.0.1/api/workflows/launch"), deps,
    );
    expect(launch?.status).toBe(202);
    await until(() => m.snapshot().status === "done");

    const status = await handleBoardApi(req("/api/workflows/run"), new URL("http://127.0.0.1/api/workflows/run"), deps);
    expect((await status!.json()).run.status).toBe("done");

    const stop = await handleBoardApi(req("/api/workflows/stop", "POST"), new URL("http://127.0.0.1/api/workflows/stop"), deps);
    expect(stop?.status).toBe(409);
  });

  test("unknown workflow 404, deny 200 then launch 404, bad decision 400", async () => {
    const { m, calls } = manager();
    const deps = { boardWorkflow: m };
    const unknown = await handleBoardApi(
      req("/api/workflows/preview", "POST", { name: "../../etc/passwd" }),
      new URL("http://127.0.0.1/api/workflows/preview"), deps,
    );
    expect(unknown?.status).toBe(404);

    const preview = await handleBoardApi(
      req("/api/workflows/preview", "POST", { name: "review-thing", mode: "live" }),
      new URL("http://127.0.0.1/api/workflows/preview"), deps,
    );
    const { approval } = await preview!.json();
    const deny = await handleBoardApi(
      req("/api/workflows/deny", "POST", { token: approval.token }),
      new URL("http://127.0.0.1/api/workflows/deny"), deps,
    );
    expect(deny?.status).toBe(200);
    expect((await deny!.json()).message).toContain("nothing was run");
    const launch = await handleBoardApi(
      req("/api/workflows/launch", "POST", { token: approval.token }),
      new URL("http://127.0.0.1/api/workflows/launch"), deps,
    );
    expect(launch?.status).toBe(404);
    expect(calls).toHaveLength(0);

    const badDecision = await handleBoardApi(
      req("/api/workflows/approval", "POST", { id: "x", decision: "always-yes" }),
      new URL("http://127.0.0.1/api/workflows/approval"), deps,
    );
    expect(badDecision?.status).toBe(400);
  });
});

describe("Board render: launcher surface", () => {
  const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"));

  test("starter section with plain-language lede and launcher host", () => {
    expect(html).toContain('id="workflows-heading">Saved workflows — ready-made multi-step jobs');
    expect(html).toContain('id="workflow-launcher"');
    expect(html).toContain("nothing runs until you approve that exact plan");
    expect(html).toContain("Looking for saved workflows");
  });

  test("advanced section, nav link, palette entry", () => {
    expect(html).toContain('id="workflows-section"');
    expect(html).toContain('id="workflow-launcher-advanced"');
    expect(html).toContain('<a href="#workflows-section">Workflows</a>');
    expect(html).toContain("Run a saved workflow");
    expect(html).toContain("plan preview first");
  });

  test("client wiring: endpoints, approval copy, aria, teaching empty", () => {
    for (const needle of [
      "/api/workflows/preview", "/api/workflows/launch", "/api/workflows/deny",
      "/api/workflows/stop", "/api/workflows/approval", "/api/workflows/run",
      "Approve and run this plan", "Not now", "Practice run", "Real run",
      "No saved workflows yet — that is normal",
      "aria-label', 'Plan preview for workflow '",
      "role', 'status'", "aria-live', 'polite'",
      "Stop this workflow",
    ]) {
      expect(html).toContain(needle);
    }
  });

  test("narrow + reduced-motion rules cover the launcher", () => {
    expect(html).toContain(".workflow-inputs{grid-template-columns:1fr}");
    expect(html).toContain(".workflow-card .btn{width:100%}");
    expect(html).toContain("prefers-reduced-motion: reduce");
    expect(html).toContain(":focus-visible{outline:2px solid var(--brass2)");
  });
});

describe("starter workflow plan plain-words (hostile)", () => {
  const hostileDef: WorkflowDef = {
    name: "hostile-plan",
    description: "Tidy /home/someone/bakery and C:\\Users\\someone\\notes.txt",
    budgetTokens: 10_000,
    inputs: { target: { type: "string", default: "/home/someone/bakery/.env", description: "Folder like /home/someone/bakery or C:\\Users\\someone\\notes.txt; link https://files.example.com/dl?sig=SECRETTOKEN and/or the .env beside ~/.ssh/id_rsa" } },
    tools: { deploy: { command: ["bun", "run", "/home/someone/bakery/scripts/deploy.ts"] } },
    steps: [
      {
        kind: "agent", id: "edit", title: "edit", role: "scout", prompt: "x", budgetTokens: 1_000,
        write: true,
        scopes: ["/home/someone/bakery/.env", "C:\\Users\\someone\\api-token.txt", "src", "docs", "tests", "assets"],
      },
      { kind: "gate", id: "check", title: "check", check: { kind: "command", argv: ["bun", "run", "/home/someone/bakery/scripts/deploy.ts", "--config", "C:\\Users\\someone\\.env"] }, inputs: ["edit"] },
      { kind: "gate", id: "key", title: "key", check: { kind: "file-exists", path: "/home/someone/.ssh/id_rsa" }, inputs: ["check"] },
      {
        kind: "parallel", id: "each",
        forEach: { over: "input.items", maxItems: 10, step: { kind: "agent", id: "work", role: "scout", prompt: "handle {item}", budgetTokens: 100 } },
      },
    ],
  };

  test("plain fields carry no home path, username, or secret-looking name; raw kept for advanced", () => {
    const p = shapeWorkflowPreview(hostileDef, "/home/someone/workflows/hostile-plan.ts", { target: "/home/someone/bakery/.env" }, "recorded");
    const plain = JSON.stringify({
      d: p.plainDescription, steps: p.steps.map((x) => [x.plain, x.plainNote ?? ""]),
      c: p.plainCommands, w: p.plainWarnings, i: p.plainInputs,
    });
    for (const leak of ["/home/someone", "someone", ".env", "api-token", "id_rsa", "C:", "\\Users"]) {
      expect(plain).not.toContain(leak);
    }
    expect(p.privateFile).toBe(true);
    expect(p.plainWarnings.join(" ")).toContain("2 private files");
    expect(p.plainWarnings.join(" ")).toContain("1 more place");
    expect(p.plainCommands.join(" ")).toContain("Run the saved \u201cPublish\u201d script");
    expect(p.plainCommands.join(" ")).not.toContain("deploy.ts");
    expect(p.steps.find((x) => x.id === "key")!.plain).toBe("Check that a file exists: a private file");
    expect(p.steps.find((x) => x.id === "each")!.note).toContain("forEach over input.items");
    expect(p.steps.find((x) => x.id === "each")!.plainNote).toContain("Repeats for each item in");
    expect(p.steps.find((x) => x.id === "each")!.plainNote).not.toContain("forEach");
    // Advanced raw fields unchanged.
    expect(p.commands.join(" ")).toContain("/home/someone/bakery/scripts/deploy.ts");
    expect(p.warnings.join(" ")).toContain("/home/someone/bakery/.env");
    expect(p.writes).toContain("C:\\Users\\someone\\api-token.txt");
  });

  test("clean plan has no private-file flag; plain commands describe, never quote", () => {
    const p = shapeWorkflowPreview(reviewDef, "/w/review-thing.ts", { range: "HEAD" }, "recorded");
    expect(p.privateFile).toBeUndefined();
    expect(p.plainCommands).toContain("Run the project's automatic checks");
    expect(p.plainCommands.join(" ")).not.toContain("bun test");
    expect(p.plainWarnings.join(" ")).toContain("can change files: 1 code folder");
  });

  test("test gate plain line says automatic checks; hostile files/cwd never leak", () => {
    const secret = "sk-" + "b".repeat(30);
    const def: WorkflowDef = {
      name: "gate-thing", description: "Check it", budgetTokens: 1_000,
      steps: [
        { kind: "gate", id: "plain", title: "tests pass", check: { kind: "test" } },
        {
          kind: "gate", id: "hostile", title: "tests pass",
          check: {
            kind: "test",
            files: [`/home/someone/bakery/tests/${secret}.test.ts`, "C:\\Users\\someone\\.env", "x".repeat(5_000)],
            cwd: "/home/someone/bakery",
          },
          inputs: ["plain"],
        },
        { kind: "gate", id: "empty", title: "tests pass", check: { kind: "test", files: [], cwd: "" }, inputs: ["hostile"] },
      ],
    };
    const p = shapeWorkflowPreview(def, "/w/gate-thing.ts", {}, "recorded");
    for (const step of p.steps) {
      expect(step.plain).toBe("Check the work — run the project's automatic checks");
      expect(step.plain).not.toContain("tests");
      // Advanced keeps the raw title/kind.
      expect(step.title).toBe("tests pass");
      expect(step.kind).toBe("gate");
    }
    const plain = JSON.stringify(p.steps.map((x) => x.plain));
    for (const leak of ["someone", secret, ".env", ".test.ts", "C:", "xxxx"]) {
      expect(plain).not.toContain(leak);
    }
    expect(p.privateFile).toBeUndefined();
    expect(p.checkSteps).toBe(3);
  });

  test("broken-file list: plain file + plain errors, raw kept", async () => {
    const { m } = manager(undefined, {
      loadWorkflows: async () => loadResult([], [{
        file: "/home/someone/workflows/broken.ts",
        errors: ["cannot read /home/someone/.env in C:\\Users\\someone\\x.ts", "steps: empty"],
      }]),
    });
    const list = await m.list();
    const f = list.failures[0]!;
    expect(f.file).toBe("/home/someone/workflows/broken.ts");
    expect(f.plainFile).toBe("broken.ts in workflows");
    expect(f.plainErrors.join(" ")).not.toContain("someone");
    expect(f.plainErrors.join(" ")).not.toContain(".env");
    expect(f.plainErrors.join(" ")).toContain("a private file");
    expect(list.workflows).toHaveLength(0);
  });

  test("summary plain description hides paths; client starter reads plain only", async () => {
    const { m } = manager(undefined, { loadWorkflows: async () => loadResult([hostileDef]) });
    const list = await m.list();
    expect(list.workflows[0]!.plainDescription).not.toContain("someone");
    expect(list.workflows[0]!.inputs[0]!.plainDefaultValue).toBe("a private file");
    expect(list.workflows[0]!.inputs[0]!.defaultValue).toBe("/home/someone/bakery/.env");
    // Input help: plain for starter, raw kept for advanced.
    const help = list.workflows[0]!.inputs[0]!.plainDescription;
    for (const leak of ["/home/someone", "someone", "sig=", "SECRETTOKEN", ".env", "id_rsa", "C:", "\\Users"]) {
      expect(help).not.toContain(leak);
    }
    expect(help).toContain("a web page at files.example.com");
    expect(help).toContain("and/or");
    expect(help).toContain("a private file");
    expect(list.workflows[0]!.inputs[0]!.descriptionPrivateFile).toBe(true);
    expect(list.workflows[0]!.inputs[0]!.description).toContain("/home/someone/bakery");
    expect(list.workflows[0]!.description).toContain("/home/someone/bakery");
    const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"));
    const slice = html.slice(html.indexOf("function wfRenderList"), html.indexOf("function wfRenderRun"));
    expect(slice).toContain("w.plainDescription");
    expect(slice).toContain("f.plainFile");
    expect(slice).toContain("f.plainErrors");
    expect(slice).toContain("preview.plainCommands");
    expect(slice).toContain("preview.plainWarnings");
    expect(slice).toContain("preview.plainInputs");
    expect(slice).toContain("step.plainNote");
    expect(slice).toContain("Careful: this plan touches a private file");
    expect(slice).toContain("needs a project pack first");
    expect(slice).toContain("input.plainDefaultValue");
    expect(slice).toContain("field.dataset.rawValue");
    // Input help: starter plain + private warning, raw only via detail.
    expect(slice).toContain("detail ? input.description : input.plainDescription");
    expect(slice).toContain("input.descriptionPrivateFile");
    expect(slice).not.toContain("el('span', 'input-help', input.description)");
    // Raw fields only behind the detail (advanced) branch.
    expect(slice).not.toContain("preview.commands.join");
    expect(slice).not.toContain("for (const w of preview.warnings)");
    expect(slice).not.toContain("'note: ' + step.note));\n        if (step.children");
  });
});

describe("starter workflow run plain-words (hostile)", () => {
  test("progress/result plain: no wave jargon, home path, username, or secret name; raw kept", async () => {
    const { m } = manager(async (ctx) => {
      ctx.onProgress("wave: analyse, check");
      ctx.onProgress("wave: a, b, c, d, e, f");
      ctx.onProgress("wrote /home/someone/bakery/.env");
      return {
        recordId: "wf-secret-record", status: "completed",
        result: "Updated /home/someone/bakery/src/app.ts and C:\\Users\\someone\\api-token.txt; and/or 1/2 done. Key at ~/.ssh/id_rsa.",
        stepsDone: 3, stepsTotal: 3, tokensIn: 100, tokensOut: 50, costUsd: 0,
      };
    });
    const preview = await m.preview("review-thing", {}, undefined);
    if (!preview.ok) throw new Error("preview failed");
    expect((await m.launch(preview.token)).ok).toBe(true);
    await until(() => m.snapshot().status === "done");
    const snap = m.snapshot();
    expect(snap.plainProgress[0]).toBe("Working on steps: analyse, check");
    expect(snap.plainProgress[1]).toBe("Working on steps: a, b, c, d, and 2 more");
    const plain = JSON.stringify({ p: snap.plainProgress, r: snap.plainResult });
    for (const leak of ["wave:", "/home/someone", "someone", ".env", "api-token", "id_rsa", "C:", "\\Users"]) {
      expect(plain).not.toContain(leak);
    }
    expect(snap.plainResult).toContain("app.ts in src");
    expect(snap.plainResult).toContain("and/or 1/2 done");
    expect(snap.privateFile).toBe(true);
    // Advanced raw fields unchanged.
    expect(snap.progress[0]).toBe("wave: analyse, check");
    expect(snap.result).toContain("/home/someone/bakery/src/app.ts");
    expect(snap.recordId).toBe("wf-secret-record");
  });

  test("failed status: plain error has no raw status word or record id", async () => {
    const { m } = manager(async () => ({
      recordId: "wf-failed-9", status: "budget_exceeded", result: "",
      stepsDone: 1, stepsTotal: 3, tokensIn: 0, tokensOut: 0, costUsd: 0,
    }));
    const preview = await m.preview("review-thing", {}, undefined);
    if (!preview.ok) throw new Error("preview failed");
    await m.launch(preview.token);
    await until(() => m.snapshot().status === "failed");
    const snap = m.snapshot();
    expect(snap.plainError).toContain("1 of 3 steps finished");
    expect(snap.plainError).not.toContain("budget_exceeded");
    expect(snap.plainError).not.toContain("wf-failed-9");
    expect(snap.error).toContain("budget_exceeded");
    expect(snap.privateFile).toBeUndefined();
  });

  test("exception error: plain error hides paths/secrets, flags private file", async () => {
    const { m } = manager(async () => {
      throw new Error("cannot read /home/someone/.env from C:\\Users\\someone\\deploy.ts");
    });
    const preview = await m.preview("review-thing", {}, undefined);
    if (!preview.ok) throw new Error("preview failed");
    await m.launch(preview.token);
    await until(() => m.snapshot().status === "failed");
    const snap = m.snapshot();
    expect(snap.plainError).not.toContain("someone");
    expect(snap.plainError).not.toContain(".env");
    expect(snap.plainError).toContain("a private file");
    expect(snap.plainError).toContain("deploy.ts");
    expect(snap.privateFile).toBe(true);
    expect(snap.error).toContain("/home/someone/.env");
  });

  test("clean run: no private-file flag; client starter reads plain only", async () => {
    const { m } = manager(async (ctx) => {
      ctx.onProgress("wave: analyse");
      return { recordId: "wf-1", status: "completed", result: "All good.", stepsDone: 3, stepsTotal: 3, tokensIn: 1, tokensOut: 1, costUsd: 0 };
    });
    const preview = await m.preview("review-thing", {}, undefined);
    if (!preview.ok) throw new Error("preview failed");
    await m.launch(preview.token);
    await until(() => m.snapshot().status === "done");
    expect(m.snapshot().privateFile).toBeUndefined();
    expect(m.snapshot().plainResult).toBe("All good.");
    const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"));
    const slice = html.slice(html.indexOf("function wfRenderRun"), html.indexOf("function wfApplySnapshot"));
    expect(slice).toContain("detail ? run.progress : run.plainProgress");
    expect(slice).toContain("detail ? run.error : run.plainError");
    expect(slice).toContain("detail ? run.result : run.plainResult");
    expect(slice).toContain("detail && run.tokensIn != null");
    expect(slice).toContain("detail && run.recordId");
    expect(slice).toContain("this run touched a private file");
    expect(slice).not.toContain("for (const line of run.progress)");
    expect(slice).not.toContain("el('p', 'run-error', run.error)");
    expect(slice).not.toContain("el('p', 'run-result-text', run.result)");
  });
});
