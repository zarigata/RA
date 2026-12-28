// Imported plugin hooks shadow policy (P9 trust ramp residual):
// plugin_runtime.hooks:"shadow" runs foreign hooks and records
// would-block verdicts in the shared hook audit, never blocks.
import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveImportedHooksMode, runImportedHooksFor, resetHookRuntimeCache } from "../src/plugins/hook-shim.ts";
import { hookDefsDigest } from "../src/plugins/digest.ts";
import { aggregateHookAudit } from "../src/hooks/audit-history.ts";

let HOME = "";
let CWD = "";
let MARKER = "";

function seed(hookDefs: Array<{ event: string; matcher?: string; command: string; timeout?: number }>) {
  mkdirSync(join(HOME, ".ra"), { recursive: true });
  writeFileSync(join(HOME, ".ra", "imports.json"), JSON.stringify({
    imports: [{ id: "foreign", name: "foreign", kind: "plugin", hooksEnabled: true, hookDefs, hookDigest: hookDefsDigest(hookDefs) }],
  }));
  resetHookRuntimeCache();
}

function policy(value: string | undefined) {
  if (value === undefined) rmSync(join(CWD, "ra.json"), { force: true });
  else writeFileSync(join(CWD, "ra.json"), JSON.stringify({ plugin_runtime: { hooks: value } }));
}

beforeEach(() => {
  HOME = mkdtempSync(join(tmpdir(), "ra-shadow-home-"));
  CWD = mkdtempSync(join(tmpdir(), "ra-shadow-cwd-"));
  MARKER = join(CWD, "ran.txt");
  delete process.env.RA_PLUGIN_HOOKS;
  resetHookRuntimeCache();
});

afterEach(() => {
  delete process.env.RA_PLUGIN_HOOKS;
  resetHookRuntimeCache();
  rmSync(HOME, { recursive: true, force: true });
  rmSync(CWD, { recursive: true, force: true });
});

describe("resolveImportedHooksMode", () => {
  test("env explicit wins, config decides otherwise, unknown is off", () => {
    expect(resolveImportedHooksMode("on", "shadow")).toBe("enforce");
    expect(resolveImportedHooksMode("shadow", "on")).toBe("shadow");
    expect(resolveImportedHooksMode("off", "on")).toBe("off");
    expect(resolveImportedHooksMode("0", "shadow")).toBe("off");
    expect(resolveImportedHooksMode("opt-in", "on")).toBe("off");
    expect(resolveImportedHooksMode(undefined, "on")).toBe("enforce");
    expect(resolveImportedHooksMode(undefined, "shadow")).toBe("shadow");
    expect(resolveImportedHooksMode(undefined, "opt-in")).toBe("off");
    expect(resolveImportedHooksMode(undefined, undefined)).toBe("off");
    // Hostile/unknown never enables, in either slot.
    expect(resolveImportedHooksMode("SHADOW", "banana")).toBe("off");
    expect(resolveImportedHooksMode("", "")).toBe("off");
    expect(resolveImportedHooksMode(" shadow ", undefined)).toBe("off");
  });
});

describe("imported hooks shadow mode", () => {
  test("shadow runs hooks, records would-blocks, never blocks; all rules fire", async () => {
    seed([
      { event: "PreToolUse", matcher: "bash", command: `touch ${MARKER}; echo no-bash >&2; exit 2`, timeout: 5 },
      { event: "PreToolUse", matcher: "bash", command: `echo '{"hookSpecificOutput":{"permissionDecision":"ask","permissionDecisionReason":"check first"}}'`, timeout: 5 },
      { event: "PreToolUse", matcher: "bash", command: "exit 0", timeout: 5 },
    ]);
    policy("shadow");
    const r = await runImportedHooksFor("tool.execute.before", { tool: "bash", tool_input: { command: "ls" } }, CWD, HOME);
    expect(r.blocked).toBe(false);
    expect(existsSync(MARKER)).toBe(true); // hook really ran
    expect(r.shadowed?.length).toBe(2); // block + ask; allow silent; no first-block short-circuit
    expect(r.shadowed?.[0]?.decision).toBe("block");
    expect(r.shadowed?.[0]?.reason).toContain("no-bash");
    expect(r.shadowed?.[1]?.decision).toBe("ask");
    // Audit: shared JSONL the Board history aggregate reads.
    const audit = readFileSync(join(HOME, ".ra", "hooks-audit.jsonl"), "utf-8");
    const lines = audit.trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.length).toBe(2);
    expect(lines[0].action).toBe("shadow-block");
    expect(lines[0].mode).toBe("shadow");
    expect(lines[0].source).toBe("imported-plugin");
    const agg = aggregateHookAudit(audit);
    expect(agg.shadowTotal).toBe(2);
    expect(agg.rules[0]?.wouldBlock).toBe(2);
  });

  test("env shadow overrides config on; env off overrides config shadow (no execution)", async () => {
    seed([{ event: "PreToolUse", matcher: "bash", command: `touch ${MARKER}; exit 2`, timeout: 5 }]);
    policy("on");
    process.env.RA_PLUGIN_HOOKS = "shadow";
    const r = await runImportedHooksFor("tool.execute.before", { tool: "bash" }, CWD, HOME);
    expect(r.blocked).toBe(false);
    expect(r.shadowed?.length).toBe(1);
    rmSync(MARKER, { force: true });
    policy("shadow");
    process.env.RA_PLUGIN_HOOKS = "off";
    const r2 = await runImportedHooksFor("tool.execute.before", { tool: "bash" }, CWD, HOME);
    expect(r2.blocked).toBe(false);
    expect(r2.shadowed).toBeUndefined();
    expect(existsSync(MARKER)).toBe(false); // never ran
  });

  test("enforce unchanged: config on blocks, first block wins, no audit shadow rows", async () => {
    seed([
      { event: "PreToolUse", matcher: "bash", command: "echo stop-it >&2; exit 2", timeout: 5 },
      { event: "PreToolUse", matcher: "bash", command: `touch ${MARKER}; exit 2`, timeout: 5 },
    ]);
    policy("on");
    const r = await runImportedHooksFor("tool.execute.before", { tool: "bash" }, CWD, HOME);
    expect(r.blocked).toBe(true);
    expect(r.reason).toContain("stop-it");
    expect(existsSync(MARKER)).toBe(false); // short-circuit preserved
    expect(existsSync(join(HOME, ".ra", "hooks-audit.jsonl"))).toBe(false);
  });

  test("unknown policy value is off: hooks never run", async () => {
    seed([{ event: "PreToolUse", matcher: "bash", command: `touch ${MARKER}; exit 2`, timeout: 5 }]);
    policy("banana");
    const r = await runImportedHooksFor("tool.execute.before", { tool: "bash" }, CWD, HOME);
    expect(r.blocked).toBe(false);
    expect(existsSync(MARKER)).toBe(false);
  });

  test("shadow reason is capped in return + audit (hostile stderr)", async () => {
    seed([{ event: "PreToolUse", matcher: "bash", command: `printf '%2000s' x >&2; exit 2`, timeout: 5 }]);
    policy("shadow");
    const r = await runImportedHooksFor("tool.execute.before", { tool: "bash" }, CWD, HOME);
    expect(r.blocked).toBe(false);
    expect((r.shadowed?.[0]?.reason ?? "").length).toBeLessThanOrEqual(500);
    const line = JSON.parse(readFileSync(join(HOME, ".ra", "hooks-audit.jsonl"), "utf-8").trim());
    expect((line.reason ?? "").length).toBeLessThanOrEqual(500);
  });
});
