// tests/tui-hooks.test.ts — P5.4 TUI hook panel: hook firings reach
// the TUI status area as they happen (same records as Board nodes +
// audit JSONL), blocks visibly distinct. Pins the runtime listener
// seam and the pure strip builder the app renders.

import { describe, expect, test, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HookRuntime, setHookFiringListener } from "../src/hooks/runtime.ts";
import type { HookDef, HookFiring } from "../src/hooks/types.ts";
import { buildHookStrip } from "../src/tui/chrome.ts";

afterEach(() => setHookFiringListener(undefined));

const firing = (over: Partial<HookFiring> = {}): HookFiring => ({
  hook: "guard",
  source: "test",
  event: "PreToolUse",
  action: "allow",
  ms: 3,
  ...over,
});

describe("hook strip rendering", () => {
  test("empty state renders no lines", () => {
    expect(buildHookStrip([], { width: 80 })).toEqual([]);
  });

  test("blocks and fail-closed render in the error kind with reason; allow ok; annotate info", () => {
    const lines = buildHookStrip(
      [
        firing({ hook: "ok-hook", action: "allow" }),
        firing({ hook: "note-hook", action: "annotate", annotation: "watch the tests" }),
        firing({ hook: "guard", action: "block", reason: "writes outside scope" }),
        firing({ hook: "strict", action: "failed-closed", reason: "hook crashed" }),
      ],
      { width: 100, max: 4 },
    );
    expect(lines.map((l) => l.kind)).toEqual(["ok", "info", "error", "error"]);
    expect(lines[2]!.text).toContain("hook guard · PreToolUse · BLOCK — writes outside scope");
    expect(lines[1]!.text).toContain("ANNOTATE — watch the tests");
    expect(lines[3]!.text).toContain("FAILED-CLOSED");
  });

  test("only the latest firings show, with a summary line when truncated", () => {
    const many = Array.from({ length: 6 }, (_, i) => firing({ hook: `h${i}`, action: i === 5 ? "block" : "allow", reason: i === 5 ? "no" : undefined }));
    const lines = buildHookStrip(many, { width: 100 });
    expect(lines).toHaveLength(4); // summary + latest 3
    expect(lines[0]!.text).toContain("6 firings · 1 blocked");
    expect(lines[0]!.kind).toBe("warn");
    expect(lines[3]!.text).toContain("h5");
    expect(lines[3]!.kind).toBe("error");
  });

  test("long reasons truncate to the strip width", () => {
    const lines = buildHookStrip([firing({ action: "block", reason: "x".repeat(300) })], { width: 40 });
    expect(lines[0]!.text.length).toBeLessThanOrEqual(40);
  });
});

describe("runtime firing listener seam", () => {
  test("firings reach the process-wide listener and the per-runtime observer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-tui-hooks-"));
    const script = join(dir, "blocker.ts");
    writeFileSync(script, `console.error("blocked by panel test"); process.exit(2);\n`);
    const def: HookDef = { name: "panel-guard", event: "PreToolUse", command: ["bun", script], timeoutMs: 5000, blocking: true, source: "test" };

    const globalSeen: HookFiring[] = [];
    const localSeen: HookFiring[] = [];
    setHookFiringListener((f) => globalSeen.push(f));
    const rt = new HookRuntime([def], {
      sessionId: "s",
      projectRoot: dir,
      auditPath: null,
      onFiring: (f) => localSeen.push(f),
    });
    const out = await rt.fire("PreToolUse", { tool: { name: "bash", inputSummary: "BASH x", input: "BASH x" } });
    expect(out.blocked).toBe(true);
    expect(globalSeen).toHaveLength(1);
    expect(localSeen).toHaveLength(1);
    expect(globalSeen[0]!.hook).toBe("panel-guard");
    expect(globalSeen[0]!.action).toBe("block");
    expect(globalSeen[0]!.reason).toContain("blocked by panel test");

    // The strip renders exactly what the listener received.
    const lines = buildHookStrip(globalSeen, { width: 100 });
    expect(lines[0]!.kind).toBe("error");
    expect(lines[0]!.text).toContain("panel-guard");
    rmSync(dir, { recursive: true, force: true });
  });

  test("a throwing observer never breaks the run", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-tui-hooks-"));
    const script = join(dir, "ok.ts");
    writeFileSync(script, `process.exit(0);\n`);
    const def: HookDef = { name: "ok-hook", event: "PreToolUse", command: ["bun", script], timeoutMs: 5000, blocking: true, source: "test" };
    setHookFiringListener(() => { throw new Error("observer boom"); });
    const rt = new HookRuntime([def], { sessionId: "s", projectRoot: dir, auditPath: null });
    const out = await rt.fire("PreToolUse", { tool: { name: "bash", inputSummary: "BASH x", input: "BASH x" } });
    expect(out.blocked).toBe(false);
    expect(out.firings).toHaveLength(1);
    rmSync(dir, { recursive: true, force: true });
  });
});
