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
