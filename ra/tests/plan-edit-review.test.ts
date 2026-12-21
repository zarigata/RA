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
import { gatePlan, makePlan, parsePlanKey, parsePlanSteps, parsePlanStepsCounted, renderPlan, PLAN_MAX_STEPS, PLAN_STEP_TEXT_MAX_CHARS, PLAN_BODY_MAX_CHARS, capPlanBody } from "../src/plan-mode.ts";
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

describe("plan step retention bounds (W1-m 2026-12-21)", () => {
  test("huge numbered plan: retention capped, omission counted + named, body whole", () => {
    const body = "- x\n".repeat(20_000);
    const { steps, omitted } = parsePlanStepsCounted(body);
    expect(steps.length).toBe(PLAN_MAX_STEPS);
    expect(omitted).toBe(20_000 - PLAN_MAX_STEPS);
    const direct = parsePlanSteps(body);
    expect(direct.length).toBe(PLAN_MAX_STEPS + 1);
    expect(direct[direct.length - 1]!.text).toContain(`${omitted} more step(s) omitted`);
    const plan = makePlan("task", body);
    expect(plan.stepsOmitted).toBe(omitted);
    expect(plan.body.length).toBeLessThanOrEqual(PLAN_BODY_MAX_CHARS + 220); // 80k body now capped+named (body-cap slice)
    expect(plan.bodyTruncatedFrom).toBe(body.trim().length);
    const rendered = renderPlan(plan);
    expect(rendered.length).toBeLessThan(PLAN_MAX_STEPS + 10);
    expect(rendered.join("\n")).toContain("20000 steps");
    expect(rendered.join("\n")).toContain("omitted past the");
  });

  test("giant single step line: text capped with named truncation, file still detected", () => {
    const body = `1. edit \`src/app.ts\` ${"a".repeat(100_000)}`;
    const [step] = parsePlanSteps(body);
    expect(step!.text.length).toBeLessThan(PLAN_STEP_TEXT_MAX_CHARS + 120);
    expect(step!.text).toContain("step text truncated at");
    expect(step!.file).toBe("src/app.ts");
  });

  test("prose fallback also capped + counted", () => {
    const body = Array.from({ length: 2_000 }, (_, i) => `paragraph number ${i} with enough words`).join("\n\n");
    const { steps, omitted } = parsePlanStepsCounted(body);
    expect(steps.length).toBe(PLAN_MAX_STEPS);
    expect(omitted).toBe(2_000 - PLAN_MAX_STEPS);
  });

  test("normal plan byte-identical: no marker, no stepsOmitted", () => {
    const plan = makePlan("add a file", "1. write a.txt\n2. verify");
    expect(plan.stepsOmitted).toBeUndefined();
    expect(plan.steps.map((s) => s.text)).toEqual(["write a.txt", "verify"]);
    expect(renderPlan(plan).join("\n")).toContain("2 steps");
    expect(parsePlanSteps("")).toEqual([]);
    expect(parsePlanStepsCounted("")).toEqual({ steps: [], omitted: 0 });
  });

  test("approve-edited re-parses under the cap and clears stale omission", async () => {
    const huge = makePlan("t", "- x\n".repeat(5_000));
    expect(huge.stepsOmitted).toBeGreaterThan(0);
    const gate = await gatePlan(huge, { surface: async () => ({ action: "approve-edited", body: "1. only step" }) });
    expect(gate.plan.stepsOmitted).toBeUndefined();
    expect(gate.plan.steps.map((s) => s.text)).toEqual(["only step"]);
    const gate2 = await gatePlan(makePlan("t", "1. a"), {
      surface: async () => ({ action: "approve-edited", body: "- y\n".repeat(5_000) }),
    });
    expect(gate2.plan.steps.length).toBe(PLAN_MAX_STEPS);
    expect(gate2.plan.stepsOmitted).toBe(5_000 - PLAN_MAX_STEPS);
  });
});

describe("plan body cap (W1-m 2026-12-21)", () => {
  test("huge planner body: capped, truncation named in body + field + render, steps exact", () => {
    const body = "1. step one\n" + "x".repeat(8 * 1024 * 1024) + "\n2. step two";
    const plan = makePlan("task", body);
    expect(plan.body.length).toBeLessThanOrEqual(PLAN_BODY_MAX_CHARS + 220);
    expect(plan.body).toContain(`plan body truncated at ${PLAN_BODY_MAX_CHARS} chars, ${body.length} total`);
    expect(plan.bodyTruncatedFrom).toBe(body.length);
    expect(plan.steps.map((s) => s.text)).toEqual(["step one", "step two"]);
    expect(renderPlan(plan).join("\n")).toContain("tail not retained");
  });

  test("approve-edited huge body capped; stale truncation cleared on small edit", async () => {
    const huge = "1. a\n" + "y".repeat(200_000);
    const gate = await gatePlan(makePlan("t", huge), { surface: async () => ({ action: "approve-edited", body: huge }) });
    expect(gate.plan.body.length).toBeLessThanOrEqual(PLAN_BODY_MAX_CHARS + 220);
    expect(gate.plan.bodyTruncatedFrom).toBe(huge.length);
    const gate2 = await gatePlan(gate.plan, { surface: async () => ({ action: "approve-edited", body: "1. only" }) });
    expect(gate2.plan.bodyTruncatedFrom).toBeUndefined();
    expect(gate2.plan.body).toBe("1. only");
  });

  test("normal + boundary bodies byte-identical, no field", () => {
    const exact = "z".repeat(PLAN_BODY_MAX_CHARS);
    expect(capPlanBody(exact)).toEqual({ body: exact });
    expect(capPlanBody("  1. a  ")).toEqual({ body: "1. a" });
    expect(capPlanBody("")).toEqual({ body: "" });
    const plan = makePlan("t", "1. write a.txt\n2. verify");
    expect(plan.body).toBe("1. write a.txt\n2. verify");
    expect(plan.bodyTruncatedFrom).toBeUndefined();
    expect(renderPlan(plan).join("\n")).not.toContain("truncated");
    const over = capPlanBody("z".repeat(PLAN_BODY_MAX_CHARS + 1));
    expect(over.truncatedFrom).toBe(PLAN_BODY_MAX_CHARS + 1);
  });
});
