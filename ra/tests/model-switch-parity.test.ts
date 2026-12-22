// tests/model-switch-parity.test.ts — mid-task model-switch parity
// (ROADMAP 798, meta-watch 2026-12-18): a scripted two-model switch
// must preserve session state, re-resolve the harness per model, keep
// budget accounting separated per model, and keep transcript identity
// (who wrote which turn) intact. Gap found + fixed in this slice:
// assistant messages carried no model attribution, so after a switch
// the transcript/export could not say which model wrote earlier turns;
// /model also accepted typo'd ids silently (now warns by name in TUI).
// Recorded/mocked lanes only — no provider calls.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendMessage,
  attributionFromModels,
  deleteSession,
  exportSession,
  loadSession,
  normalizeSession,
  sanitizeModelAttribution,
  saveSession,
} from "../src/server/session.ts";
import { buildTranscript } from "../src/server/transcript.ts";
import { resolveHarnessDetailed, unknownModelWarning } from "../src/harness/matrix.ts";
import { readFileSync } from "node:fs";
import { resolveRunHarness } from "../src/harness/wiring.ts";
import { buildReport, formatSessionUsage } from "../../anubis/src/cost.ts";

const MODEL_A = "glm-5.3";
const MODEL_B = "qwen4";

describe("scripted two-model switch: session state + transcript identity", () => {
  test("switch preserves id/history/prefs; each turn keeps its model", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-switch-"));
    try {
      const s = loadSession(cwd);
      s.modelOverride = MODEL_A;
      s.effort = "high";
      s.permissionMode = "auto";
      appendMessage(s, "user", "first task");
      appendMessage(s, "assistant", "answer from A", { model: MODEL_A });
      const idBefore = s.id;

      // The switch itself (what TUI /model does): override + persist.
      s.modelOverride = MODEL_B;
      saveSession(s);
      appendMessage(s, "user", "second task");
      appendMessage(s, "assistant", "answer from B", { model: MODEL_B });

      const reloaded = loadSession(cwd);
      expect(reloaded.id).toBe(idBefore);
      expect(reloaded.modelOverride).toBe(MODEL_B);
      expect(reloaded.effort).toBe("high");
      expect(reloaded.permissionMode).toBe("auto");
      expect(reloaded.messages.map((m) => m.content)).toEqual([
        "first task",
        "answer from A",
        "second task",
        "answer from B",
      ]);
      // Attribution survives the switch AND the disk round-trip.
      expect(reloaded.messages[1]!.model).toBe(MODEL_A);
      expect(reloaded.messages[3]!.model).toBe(MODEL_B);
      expect(reloaded.messages[0]!.model).toBeUndefined();

      // Export + Board transcript name the author per turn.
      const md = exportSession(reloaded);
      expect(md).toContain(`## assistant (${MODEL_A})`);
      expect(md).toContain(`## assistant (${MODEL_B})`);
      const tr = buildTranscript(reloaded);
      expect(tr.messages[1]!.model).toBe(MODEL_A);
      expect(tr.messages[3]!.model).toBe(MODEL_B);
      expect(tr.model).toBe(MODEL_B);
    } finally {
      deleteSession(loadSession(cwd).id);
      rmSync(cwd, { recursive: true });
    }
  });

  test("unattributed turns stay unattributed — never back-filled", () => {
    const s = normalizeSession(
      {
        id: "x",
        cwd: "/tmp/x",
        modelOverride: MODEL_B,
        messages: [{ role: "assistant", content: "old turn", ts: 1 }],
      },
      "/tmp/x",
    )!;
    expect(s.messages[0]!.model).toBeUndefined();
    expect(exportSession(s)).toContain("## assistant\n");
    expect(buildTranscript(s).messages[0]!.model).toBeUndefined();
  });
});

describe("harness re-resolution per model", () => {
  test("switching model re-resolves profile + selection, by name", () => {
    const a = resolveRunHarness(MODEL_A);
    const b = resolveRunHarness(MODEL_B);
    expect(a.profile.id).toBe("glm-5.3");
    expect(b.profile.id).toBe("qwen4-35b-a3b");
    expect(a.selection.reason).toContain("glm-5.3");
    expect(b.selection.reason).toContain("qwen4-35b-a3b");
  });

  test("unknown model resolves inferred/generic — the /model warning case", () => {
    const r = resolveHarnessDetailed("totally-unknown-model-xyz");
    expect(r.source).toBe("inferred");
    expect(resolveRunHarness("totally-unknown-model-xyz").profile.id).toBe("generic");
    // Known ids never warn.
    expect(["exact", "alias"]).toContain(resolveHarnessDetailed(MODEL_A).source);
    expect(["exact", "alias"]).toContain(resolveHarnessDetailed(MODEL_B).source);
  });
});

describe("budget accounting stays separated per model", () => {
  test("usage report rows are per-model across a switch", () => {
    const rows = buildReport({
      [MODEL_A]: { model: MODEL_A, inputTokens: 1000, outputTokens: 200 },
      [MODEL_B]: { model: MODEL_B, inputTokens: 500, outputTokens: 50 },
    });
    expect(rows.length).toBe(2);
    const byModel = Object.fromEntries(rows.map((r) => [r.model, r]));
    expect(byModel[MODEL_A]!.inputTokens).toBe(1000);
    expect(byModel[MODEL_B]!.inputTokens).toBe(500);
    const text = formatSessionUsage([
      { session: "s1", model: MODEL_A, inputTokens: 1000, outputTokens: 200, cost: 0.01 },
      { session: "s1", model: MODEL_B, inputTokens: 500, outputTokens: 50, cost: 0.002 },
    ]);
    expect(text).toContain(`s1 · ${MODEL_A}:`);
    expect(text).toContain(`s1 · ${MODEL_B}:`);
  });
});

describe("hostile attribution", () => {
  test("sanitize drops non-strings, control chars, oversize; trims", () => {
    expect(sanitizeModelAttribution("  glm-5.3 ")).toBe("glm-5.3");
    expect(sanitizeModelAttribution("")).toBeUndefined();
    expect(sanitizeModelAttribution(42)).toBeUndefined();
    expect(sanitizeModelAttribution(null)).toBeUndefined();
    expect(sanitizeModelAttribution("a\nb")).toBeUndefined();
    expect(sanitizeModelAttribution("x".repeat(201))).toBeUndefined();
    expect(sanitizeModelAttribution("x".repeat(200))).toBe("x".repeat(200));
  });

  test("hostile session file: bad model dropped, message kept; redo stack too", () => {
    const s = normalizeSession(
      {
        id: "x",
        cwd: "/tmp/x",
        messages: [
          { role: "assistant", content: "a", ts: 1, model: { evil: true } },
          { role: "assistant", content: "b", ts: 2, model: "ok-model" },
          { role: "assistant", content: "c", ts: 3, model: "bad\u0007model" },
        ],
        redoStack: [
          {
            checkpointId: "cp1",
            ts: 4,
            messages: [{ role: "assistant", content: "d", ts: 4, model: "redo-model" }],
          },
        ],
      },
      "/tmp/x",
    )!;
    expect(s.messages.map((m) => m.model)).toEqual([undefined, "ok-model", undefined]);
    expect(s.messages.length).toBe(3);
    expect(s.redoStack![0]!.messages[0]!.model).toBe("redo-model");
  });

  test("appendMessage sanitizes at the seam", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-switch-"));
    try {
      const s = loadSession(cwd);
      appendMessage(s, "assistant", "hi", { model: "  spaced-model  " });
      appendMessage(s, "assistant", "hi2", { model: "bad\u0000model" });
      expect(s.messages[0]!.model).toBe("spaced-model");
      expect(s.messages[1]!.model).toBeUndefined();
    } finally {
      deleteSession(loadSession(cwd).id);
      rmSync(cwd, { recursive: true });
    }
  });
});

describe("ROADMAP 800: unknown-model warning parity (798 residual)", () => {
  test("exact and alias ids do not warn", () => {
    expect(unknownModelWarning(MODEL_A)).toBeNull();
    expect(unknownModelWarning(MODEL_B)).toBeNull();
  });
  test("unknown/typo/empty/huge ids warn by name, never refuse", () => {
    const w = unknownModelWarning("totally-unknown-model-xyz")!;
    expect(w).toContain("totally-unknown-model-xyz");
    expect(w).toContain("generic harness");
    expect(w).toContain("ra models");
    expect(unknownModelWarning("")).toContain("no harness profile matches ''");
    expect(unknownModelWarning("x".repeat(5000))).toContain("generic harness");
  });
  test("both TUI front doors use the shared helper (no silent surface)", () => {
    for (const f of ["../src/tui/app.ts", "../src/tui/legacy.ts"]) {
      const src = readFileSync(new URL(f, import.meta.url), "utf8");
      expect(src).toContain("unknownModelWarning(arg)");
    }
    const legacy = readFileSync(new URL("../src/tui/legacy.ts", import.meta.url), "utf8");
    expect(legacy).toContain("/model <id> switches");
  });
});

describe("ROADMAP 801: Board/CLI run attribution from actual stage models", () => {
  test("unique order-preserving join; duplicates collapse", () => {
    expect(attributionFromModels(["glm-5.3", "qwen4", "glm-5.3"])).toBe("glm-5.3 + qwen4");
    expect(attributionFromModels([" qwen4 "])).toBe("qwen4");
  });
  test("empty/hostile input is unattributed, never guessed", () => {
    for (const bad of [[], null, undefined, "qwen4", 42, [null, "", "  ", "a\nb", "x".repeat(201), {}]]) {
      expect(attributionFromModels(bad)).toBeUndefined();
    }
    expect(attributionFromModels([null, "qwen4", "a\tb"])).toBe("qwen4");
  });
  test("over-cap lists collapse trailing models by name, result within cap", () => {
    const many = Array.from({ length: 20 }, (_, i) => `model-${i}-${"m".repeat(30)}`);
    const out = attributionFromModels(many)!;
    expect(out.length).toBeLessThanOrEqual(200);
    expect(out).toContain("more");
    expect(sanitizeModelAttribution(out)).toBe(out);
  });
  test("Board run stamps assistant record with executor model; user turn unstamped", async () => {
    const { BoardRunManager } = await import("../src/server/board-run.ts");
    const recorded: Array<[string, string, string | undefined]> = [];
    const mgr = new BoardRunManager({
      cwd: "/tmp",
      executor: async () => ({ summary: "did it", filesWritten: [], model: "glm-5.3 + qwen4" }),
      recordSession: (role, content, model) => recorded.push([role, content, model]),
      cancelActive: () => true,
    });
    mgr.start("task");
    for (let i = 0; i < 50 && mgr.snapshot().status === "running"; i++) await Bun.sleep(10);
    expect(mgr.snapshot().status).toBe("done");
    expect(recorded).toEqual([["user", "task", undefined], ["assistant", "did it", "glm-5.3 + qwen4"]]);
  });
  test("Board run without executor model stays unattributed", async () => {
    const { BoardRunManager } = await import("../src/server/board-run.ts");
    const recorded: Array<[string, string, string | undefined]> = [];
    const mgr = new BoardRunManager({
      cwd: "/tmp",
      executor: async () => ({ summary: "did it", filesWritten: [] }),
      recordSession: (role, content, model) => recorded.push([role, content, model]),
      cancelActive: () => true,
    });
    mgr.start("task");
    for (let i = 0; i < 50 && mgr.snapshot().status === "running"; i++) await Bun.sleep(10);
    expect(recorded[1]).toEqual(["assistant", "did it", undefined]);
  });
  test("default executors + CLI derive attribution from actual outputs (source pin)", () => {
    const board = readFileSync(new URL("../src/server/board-run.ts", import.meta.url), "utf8");
    expect(board).toContain("attributionFromModels((result.outputs ?? []).map((o) => o.model))");
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
    expect(cli).toContain("sess.attributionFromModels((result.outputs ?? []).map((o) => o.model)) ?? runModel");
  });
});

describe("ROADMAP 802: workflow step + Board workflow attribution", () => {
  test("step-output attribution folds children, splits joins, drops +N more tails", async () => {
    const { attributionFromStepOutputs } = await import("../src/model-attribution.ts");
    expect(attributionFromStepOutputs([
      { model: "glm-5.3 + qwen4" },
      { model: "glm-5.3", children: [{ model: "recorded-a" }] },
      { model: "x +3 more" },
      {},
    ])).toBe("glm-5.3 + qwen4 + recorded-a + x");
    for (const bad of [[], null, undefined, "glm-5.3", 42, [null, {}, { model: 7 }, { model: "a\nb" }, { children: "x" }]]) {
      expect(attributionFromStepOutputs(bad)).toBeUndefined();
    }
    // Self-referential children terminate (depth-bounded).
    const loop: Record<string, unknown> = { model: "glm-5.3" };
    loop.children = [loop];
    expect(attributionFromStepOutputs([loop])).toBe("glm-5.3");
  });

  test("recorded workflow: agent/MoA/parallel steps stamped, tool/gate unattributed", async () => {
    const { defineWorkflow, runWorkflow } = await import("../src/workflows/index.ts");
    const cwd = mkdtempSync(join(tmpdir(), "ra-wf-attr-"));
    const runs = mkdtempSync(join(tmpdir(), "ra-wf-attr-runs-"));
    try {
      const def = defineWorkflow({
        name: "attr-wf", description: "attribution", budgetTokens: 100_000,
        steps: [
          { kind: "tool", id: "inv", tool: "glob", args: { pattern: "*.ts" } },
          { kind: "parallel", id: "scouts", inputs: ["inv"], steps: [
            { kind: "agent", id: "s-a", role: "scout", prompt: "count {inv.summary}", budgetTokens: 5_000 },
          ] },
          { kind: "moa", id: "review", prompt: "Review {scouts.summary}", layers: 1, budgetTokens: 50_000, inputs: ["scouts"] },
          { kind: "gate", id: "ok", check: { kind: "step-status", step: "review", status: "done" } },
        ],
        recordedHandlers: { "s-a": () => "found files" },
      });
      const record = await runWorkflow(def, { cwd, inputs: {}, runsDir: runs });
      expect(record.status).toBe("completed");
      const byId = new Map(record.steps.map((s) => [s.stepId, s]));
      expect(byId.get("inv")!.model).toBeUndefined();
      expect(byId.get("ok")!.model).toBeUndefined();
      const scout = byId.get("scouts")!.children![0]!;
      expect(typeof scout.model).toBe("string");
      expect(scout.model!.length).toBeGreaterThan(0);
      expect(byId.get("scouts")!.model).toBe(scout.model);
      expect(byId.get("review")!.model).toContain("recorded-");
      const { attributionFromStepOutputs } = await import("../src/model-attribution.ts");
      expect(attributionFromStepOutputs(record.steps)).toContain("recorded-");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
      rmSync(runs, { recursive: true, force: true });
    }
  });

  test("Board workflow stamps assistant record with executor model; user turn unstamped", async () => {
    const { BoardWorkflowManager } = await import("../src/server/board-workflow.ts");
    const def = {
      name: "attr-board", description: "attribution", budgetTokens: 10_000,
      steps: [{ kind: "agent", id: "look", role: "scout", prompt: "look", budgetTokens: 5_000 }],
    } as never;
    const recorded: Array<[string, string, string | undefined]> = [];
    const mgr = new BoardWorkflowManager({
      cwd: "/tmp",
      loadWorkflows: async () => ({ workflows: [{ def, file: "/w/attr-board.ts" }], failures: [] }),
      executor: async () => ({
        recordId: "wf-attr-1", status: "completed", result: "All good.",
        stepsDone: 1, stepsTotal: 1, tokensIn: 10, tokensOut: 5, costUsd: 0,
        model: "glm-5.3 + recorded-a",
      }),
      recordSession: (role, content, model) => recorded.push([role, content, model]),
      cancelActive: () => true,
    });
    const preview = await mgr.preview("attr-board", {}, undefined);
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    const out = await mgr.launch(preview.token);
    expect(out.ok).toBe(true);
    for (let i = 0; i < 100 && mgr.snapshot().status === "running"; i++) await Bun.sleep(10);
    expect(recorded[0]![2]).toBeUndefined();
    expect(recorded[1]).toEqual(["assistant", "All good.", "glm-5.3 + recorded-a"]);
  });

  test("runner/board source pins: denied + tool steps never stamped", () => {
    const runner = readFileSync(new URL("../src/workflows/runner.ts", import.meta.url), "utf8");
    expect(runner).toContain('result.status !== "denied"');
    expect(runner).toContain("attributionFromModels(result.results.map((r) => r.model))");
    const board = readFileSync(new URL("../src/server/board-workflow.ts", import.meta.url), "utf8");
    expect(board).toContain("model: attributionFromStepOutputs(record.steps)");
    expect(board).toContain('this.record("assistant", this.result, outcome.model, outcome.toolCalls)');
  });
});

describe("ROADMAP 803: MoA hard-error + CLI workflow attribution (802 residuals)", () => {
  test("hard-error attribution stamps completed partials only; hostile shapes bare", async () => {
    const { attributionFromMoaError } = await import("../src/model-attribution.ts");
    const { LayeredMoaError } = await import("../src/moa/layers.ts");
    const err = new LayeredMoaError("board exploded", [
      { status: "completed", model: "glm-5.3" },
      { status: "failed", model: "would-be" },
      { status: "cancelled", model: "never-finished" },
      { status: "completed", model: "glm-5.3" },
      { status: "completed", model: "qwen4" },
    ] as never);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe("board exploded");
    expect(attributionFromMoaError(err)).toBe("glm-5.3 + qwen4");
    for (const bad of [null, undefined, "x", 42, new Error("plain"), { results: "x" },
      { results: [{ status: "failed", model: "m" }] },
      { results: [{ status: "completed", model: "a\nb" }, null, { model: "m" }] },
      { results: [] }]) {
      expect(attributionFromMoaError(bad)).toBeUndefined();
    }
    // Huge partial list is bounded, result within the 200-char cap.
    const huge = { results: Array.from({ length: 500 }, (_, i) => ({ status: "completed", model: `model-${i}-with-a-long-name` })) };
    const out = attributionFromMoaError(huge)!;
    expect(out.length).toBeLessThanOrEqual(200);
    expect(out).toContain("more");
  });

  test("recorded workflow record carries top-level model; tool-only record bare", async () => {
    const { defineWorkflow, runWorkflow } = await import("../src/workflows/index.ts");
    const { attributionFromStepOutputs } = await import("../src/model-attribution.ts");
    const cwd = mkdtempSync(join(tmpdir(), "ra-wf-803-"));
    const runs = mkdtempSync(join(tmpdir(), "ra-wf-803-runs-"));
    try {
      const def = defineWorkflow({
        name: "attr-803", description: "attribution", budgetTokens: 100_000,
        steps: [
          { kind: "tool", id: "inv", tool: "glob", args: { pattern: "*.ts" } },
          { kind: "moa", id: "review", prompt: "Review {inv.summary}", layers: 1, budgetTokens: 50_000, inputs: ["inv"] },
        ],
      });
      const record = await runWorkflow(def, { cwd, inputs: {}, runsDir: runs });
      expect(record.status).toBe("completed");
      expect(record.model).toBe(attributionFromStepOutputs(record.steps));
      expect(record.model).toContain("recorded-");
      // Checkpointed record on disk carries it too.
      const { listWorkflowRuns } = await import("../src/workflows/index.ts");
      const listed = listWorkflowRuns(runs).find((r) => r.id === record.id);
      expect(listed?.model).toBe(record.model);

      const toolOnly = defineWorkflow({
        name: "attr-803-tool", description: "no model", budgetTokens: 10_000,
        steps: [{ kind: "tool", id: "inv", tool: "glob", args: { pattern: "*.ts" } }],
      });
      const bare = await runWorkflow(toolOnly, { cwd, inputs: {}, runsDir: runs });
      expect(bare.model).toBeUndefined();
    } finally {
      rmSync(cwd, { recursive: true, force: true });
      rmSync(runs, { recursive: true, force: true });
    }
  });

  test("source pins: layers carry partials, runner stamps, CLI prints models", () => {
    const layers = readFileSync(new URL("../src/moa/layers.ts", import.meta.url), "utf8");
    expect(layers).toContain("new LayeredMoaError(");
    expect(layers).toContain("if (results.length) throw");
    const runner = readFileSync(new URL("../src/workflows/runner.ts", import.meta.url), "utf8");
    expect(runner).toContain("attributionFromMoaError(e)");
    expect(runner).toContain("record.model = model");
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
    expect(cli).toContain("formatWorkflowRunsCli(runs.map((r) => ({ ...r, model: runModel(r) })))");
    expect(cli).toContain("models: ${boundCliText(runModel(record), \"model\", \"workflow run\")}");
    // Pre-803 records derive from steps, never from the definition.
    expect(cli).toContain("r.model ?? attributionFromStepOutputs(r.steps)");
  });
});
