// tests/plan-edit-review.test.ts — P8 W1-B3 plan mode + edit review.
//
// Pins: plan gate (approve / approve-edited / reject / no-surface
// fail-closed), plan step parsing, edit review (rejected edit never
// touches disk; accepted edit applies), diff rendering with line
// numbers, and the pipeline plan gate (no write before approve).

import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gatePlan, makePlan, parsePlanKey, parsePlanSteps, renderPlan } from "../src/plan-mode.ts";
import { ApprovalBroker, type ApprovalRequest } from "../src/approvals.ts";
import { diffLines, formatDiffWithLines } from "../src/diff.ts";
import { runTaskAgent } from "../src/agent.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

describe("plan gate (unit)", () => {
  test("approve passes the plan through with approved status", async () => {
    const plan = makePlan("add a file", "1. write a.txt\n2. verify");
    const gate = await gatePlan(plan, { surface: async () => ({ action: "approve" }) });
    expect(gate.blocked).toBeUndefined();
    expect(gate.plan.status).toBe("approved");
    expect(gate.plan.steps.map((s) => s.text)).toEqual(["write a.txt", "verify"]);
  });

  test("approve-edited replaces the body and re-parses steps", async () => {
    const plan = makePlan("add a file", "1. write a.txt");
    const gate = await gatePlan(plan, {
      surface: async () => ({ action: "approve-edited", body: "1. write b.txt\n2. test it" }),
    });
    expect(gate.plan.body).toContain("b.txt");
    expect(gate.plan.steps.map((s) => s.text)).toEqual(["write b.txt", "test it"]);
    expect(gate.plan.edited).toBe(true);
  });

  test("reject blocks execution by name", async () => {
    const plan = makePlan("add a file", "1. write a.txt");
    const gate = await gatePlan(plan, { surface: async () => ({ action: "reject", reason: "wrong file" }) });
    expect(gate.blocked).toContain("rejected");
    expect(gate.blocked).toContain("wrong file");
    expect(gate.blocked).toContain("nothing written");
  });

  test("no surface + no autoApprove fails closed by name", async () => {
    const plan = makePlan("add a file", "1. write a.txt");
    const gate = await gatePlan(plan, {});
    expect(gate.blocked).toContain("awaits approval");
    expect(gate.blocked).toContain("--approve-plan");
  });

  test("autoApprove is the explicit CI opt-in", async () => {
    const plan = makePlan("add a file", "1. write a.txt");
    const gate = await gatePlan(plan, { autoApprove: true });
    expect(gate.blocked).toBeUndefined();
    expect(gate.plan.status).toBe("approved");
  });

  test("step parsing + plan keys + rendering", () => {
    expect(parsePlanSteps("intro\n- first\n* second\n3) third").map((s) => s.text)).toEqual(["first", "second", "third"]);
    expect(parsePlanKey("")).toBe("approve");
    expect(parsePlanKey("e")).toBe("edit");
    expect(parsePlanKey("n")).toBe("reject");
    const text = renderPlan(makePlan("task x", "1. do it")).join("\n");
    expect(text).toContain("task x");
    expect(text).toContain("do it");
  });
});

describe("diff rendering with line numbers", () => {
  test("stacked style carries old/new numbers and hunk context", () => {
    const lines = diffLines("a\nb\nc\nd\ne\nf\ng\n", "a\nb\nC\nd\ne\nf\ng\n");
    const out = formatDiffWithLines(lines, { style: "stacked" });
    expect(out).toContain("@@");
    expect(out).toContain("- c");
    expect(out).toContain("+ C");
    expect(out).toMatch(/\b3\b/); // line number of the change
  });

  test("side-by-side style renders both columns", () => {
    const lines = diffLines("one\ntwo\n", "one\nTWO\n");
    const out = formatDiffWithLines(lines, { style: "side-by-side" });
    expect(out).toContain("two");
    expect(out).toContain("TWO");
  });
});

// ------------------------------------------------------------ agent-level

function sse(content: string, model?: string): Response {
  const payload = JSON.stringify({
    model,
    choices: [{ delta: { content } }],
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
  });
  return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
}

function startWriteProvider() {
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "claude-sonnet-5.5" }] });
      if (url.pathname === "/v1/chat/completions") {
        const body = (await req.json()) as { model?: string; messages?: Array<{ role: string; content: string }> };
        const seen = (body.messages ?? []).filter((m) => m.role === "assistant").map((m) => m.content).join("\n");
        if (seen.includes("WRITE reviewed.txt")) return sse("DONE finished", body.model);
        return sse("WRITE reviewed.txt\n```\nreviewed content\n```", body.model);
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://localhost:${server.port}/v1` };
}

function baseConfig(url: string): RaConfig {
  return {
    model: "fakelan/claude-sonnet-5.5",
    small_model: "fakelan/claude-sonnet-5.5",
    agent: { ptah: { model: "fakelan/claude-sonnet-5.5" } },
    provider: { fakelan: { options: { baseURL: url }, models: { "claude-sonnet-5.5": { context: 200_000 } } } },
    capability_router: { enabled: false },
    context: { adaptive: false },
  } as unknown as RaConfig;
}

describe("edit review (scripted fake provider)", () => {
  test("rejected edit never touches disk; prompt carries the diff preview", async () => {
    const { server, url } = startWriteProvider();
    const cwd = mkdtempSync(join(tmpdir(), "ra-review-reject-"));
    const seen: ApprovalRequest[] = [];
    const broker = new ApprovalBroker({
      mode: "ask",
      surface: async (r) => {
        seen.push(r);
        return "deny";
      },
    });
    try {
      // The loop may end by naming the unapplied edit (needsEdit
      // guard) — either way the rejected file must not exist.
      await runTaskAgent("ptah", "write the file", baseConfig(url), { cwd }, {}, {
        maxSteps: 4,
        approvals: broker,
        editReview: "review",
      }).catch(() => undefined);
      expect(existsSync(join(cwd, "reviewed.txt"))).toBe(false);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen[0]!.reason).toBe("edit-review");
      expect(seen[0]!.diffPreview ?? "").toContain("reviewed content");
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("accepted edit applies; existing file content is replaced only after accept", async () => {
    const { server, url } = startWriteProvider();
    const cwd = mkdtempSync(join(tmpdir(), "ra-review-accept-"));
    writeFileSync(join(cwd, "reviewed.txt"), "original\n", "utf-8");
    const broker = new ApprovalBroker({ mode: "ask", surface: async () => "allow-once" });
    try {
      await runTaskAgent("ptah", "write the file", baseConfig(url), { cwd }, {}, {
        maxSteps: 4,
        approvals: broker,
        editReview: "review",
      });
      expect(readFileSync(join(cwd, "reviewed.txt"), "utf-8")).toContain("reviewed content");
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("auto review mode applies without prompting", async () => {
    const { server, url } = startWriteProvider();
    const cwd = mkdtempSync(join(tmpdir(), "ra-review-auto-"));
    let prompts = 0;
    const broker = new ApprovalBroker({
      mode: "ask",
      surface: async () => {
        prompts++;
        return "deny";
      },
    });
    try {
      await runTaskAgent("ptah", "write the file", baseConfig(url), { cwd }, {}, {
        maxSteps: 4,
        approvals: broker,
        editReview: "auto",
      });
      expect(prompts).toBe(0);
      expect(existsSync(join(cwd, "reviewed.txt"))).toBe(true);
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
