// P4.8 lifecycle hooks: config validation, decision protocol,
// fail-closed/fail-open split, Stop loop guard, secret scrub, runner
// integration (block/modify/annotate), Legion payloads, Board nodes.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matcherMatches, validateHooksConfig } from "../src/hooks/config.ts";
import { runHook, scrubHookEnv } from "../src/hooks/runner.ts";
import { HookRuntime, buildHookRuntime, type HookTreeEvent } from "../src/hooks/runtime.ts";
import type { HookDef, HookPayload } from "../src/hooks/types.ts";
import { execToolBlock, validateUpdatedInput } from "../src/agent.ts";
import { newRepairRunState, resolveRunHarness } from "../src/harness/wiring.ts";

function tmpProject(): string {
  return mkdtempSync(join(tmpdir(), "ra-hooks-"));
}

/** Write a bun hook script into the project and return its argv. */
function hookScript(dir: string, name: string, body: string): string[] {
  const file = join(dir, `${name}.ts`);
  writeFileSync(file, body);
  return ["bun", file];
}

function def(partial: Partial<HookDef> & Pick<HookDef, "name" | "event" | "command">): HookDef {
  return { timeoutMs: 5000, blocking: true, source: "test", ...partial };
}

function payload(partial: Partial<HookPayload> = {}): HookPayload {
  return {
    event: "PreToolUse",
    sessionId: "test-session",
    cwd: "/tmp",
    timestamp: new Date().toISOString(),
    tool: { name: "bash", inputSummary: "BASH echo hi", input: "BASH echo hi" },
    ...partial,
  };
}

const READ_STDIN = `const input = JSON.parse(await new Response(Bun.stdin.stream()).text());`;

describe("hooks config validation", () => {
  test("valid config resolves defaults (timeout 5000, gate events block)", () => {
    const { hooks, errors } = validateHooksConfig([
      { name: "guard", event: "PreToolUse", matcher: "bash", command: ["bun", "h.ts"] },
      { name: "watch", event: "PostToolUse", command: ["bun", "w.ts"] },
    ]);
    expect(errors).toEqual([]);
    expect(hooks[0]!.timeoutMs).toBe(5000);
    expect(hooks[0]!.blocking).toBe(true);
    expect(hooks[1]!.blocking).toBe(false);
  });

  test("named errors: unknown event, matcher on non-tool event, blocking observer, bad timeout, shell string", () => {
    const { errors } = validateHooksConfig([
      { name: "a", event: "PreTool", command: ["bun", "h.ts"] },
      { name: "b", event: "Stop", matcher: "bash", command: ["bun", "h.ts"] },
      { name: "c", event: "PostToolUse", blocking: true, command: ["bun", "h.ts"] },
      { name: "d", event: "PreToolUse", timeoutMs: 120_000, command: ["bun", "h.ts"] },
      { name: "e", event: "PreToolUse", command: "bun h.ts" },
      { name: "Bad Name", event: "PreToolUse", command: ["bun", "h.ts"] },
      { name: "a", event: "PreToolUse", command: ["bun", "h.ts"] },
    ]);
    const joined = errors.join("\n");
    expect(joined).toContain("hooks[0].event");
    expect(joined).toContain("hooks[1].matcher");
    expect(joined).toContain("hooks[2].blocking");
    expect(joined).toContain("hooks[3].timeoutMs");
    expect(joined).toContain("hooks[4].command");
    expect(joined).toContain("hooks[5].name");
    expect(joined).toContain("duplicate hook name 'a'");
  });

  test("non-array hooks value is one named error; undefined is empty", () => {
    expect(validateHooksConfig({ nope: true }).errors).toEqual(["hooks: must be an array of hook objects"]);
    expect(validateHooksConfig(undefined)).toEqual({ hooks: [], errors: [] });
  });

  test("buildHookRuntime throws ConfigError (exit 3) on invalid config", () => {
    const dir = tmpProject();
    expect(() =>
      buildHookRuntime({ hooks: [{ name: "x", event: "Nope", command: ["bun", "h.ts"] }] } as never, {
        sessionId: "s",
        projectRoot: dir,
        auditPath: null,
      }),
    ).toThrow(/hooks configuration invalid/);
  });
});

describe("matcher globs", () => {
  test("alternation, wildcard, case-insensitivity, absent matcher", () => {
    expect(matcherMatches("write|edit", "edit")).toBe(true);
    expect(matcherMatches("write|edit", "bash")).toBe(false);
    expect(matcherMatches("wr*", "write")).toBe(true);
    expect(matcherMatches("BASH", "bash")).toBe(true);
    expect(matcherMatches("*", "anything")).toBe(true);
    expect(matcherMatches(undefined, "bash")).toBe(true);
    expect(matcherMatches("read", "readonly")).toBe(false);
  });
});

describe("hook runner decision protocol", () => {
  test("exit 2 blocks with stderr reason", async () => {
    const dir = tmpProject();
    const cmd = hookScript(dir, "blocker", `console.error("no bash today"); process.exit(2);`);
    const { firing } = await runHook(def({ name: "blocker", event: "PreToolUse", command: cmd }), payload({ cwd: dir }), dir);
    expect(firing.action).toBe("block");
    expect(firing.reason).toContain("no bash today");
  });

  test("JSON block decision blocks; JSON allow+updatedInput modifies", async () => {
    const dir = tmpProject();
    const blockCmd = hookScript(dir, "jsonblock", `console.log(JSON.stringify({ decision: "block", reason: "policy" }));`);
    const b = await runHook(def({ name: "jsonblock", event: "PreToolUse", command: blockCmd }), payload({ cwd: dir }), dir);
    expect(b.firing.action).toBe("block");
    expect(b.firing.reason).toBe("policy");

    const modCmd = hookScript(dir, "mod", `console.log(JSON.stringify({ decision: "allow", updatedInput: "BASH echo changed" }));`);
    const m = await runHook(def({ name: "mod", event: "PreToolUse", command: modCmd }), payload({ cwd: dir }), dir);
    expect(m.firing.action).toBe("modify");
    expect(m.updatedInput).toBe("BASH echo changed");
  });

  test("exit 0 silent allows; PostToolUse plain stdout annotates", async () => {
    const dir = tmpProject();
    const okCmd = hookScript(dir, "ok", `process.exit(0);`);
    const ok = await runHook(def({ name: "ok", event: "PreToolUse", command: okCmd }), payload({ cwd: dir }), dir);
    expect(ok.firing.action).toBe("allow");

    const noteCmd = hookScript(dir, "note", `console.log("tests look stale");`);
    const note = await runHook(
      def({ name: "note", event: "PostToolUse", command: noteCmd, blocking: false }),
      payload({ cwd: dir, event: "PostToolUse" }),
      dir,
    );
    expect(note.firing.action).toBe("annotate");
    expect(note.firing.annotation).toContain("tests look stale");
  });

  test("observer requesting block is audited as annotate, never obeyed", async () => {
    const dir = tmpProject();
    const cmd = hookScript(dir, "obs", `console.error("too late"); process.exit(2);`);
    const { firing } = await runHook(
      def({ name: "obs", event: "PostToolUse", command: cmd, blocking: false }),
      payload({ cwd: dir, event: "PostToolUse" }),
      dir,
    );
    expect(firing.action).toBe("annotate");
    expect(firing.annotation).toContain("too late");
  });

  test("crash: blocking hook fails closed, observer fails open", async () => {
    const dir = tmpProject();
    const cmd = hookScript(dir, "crash", `process.exit(7);`);
    const closed = await runHook(def({ name: "crash", event: "PreToolUse", command: cmd }), payload({ cwd: dir }), dir);
    expect(closed.firing.action).toBe("failed-closed");
    expect(closed.firing.reason).toContain("hook failed");
    const open = await runHook(
      def({ name: "crash", event: "PostToolUse", command: cmd, blocking: false }),
      payload({ cwd: dir, event: "PostToolUse" }),
      dir,
    );
    expect(open.firing.action).toBe("failed-open");
  });

  test("timeout: blocking hook fails closed with timedOut flag", async () => {
    const dir = tmpProject();
    const cmd = hookScript(dir, "slow", `await new Promise((r) => setTimeout(r, 5000));`);
    const { firing } = await runHook(
      def({ name: "slow", event: "PreToolUse", command: cmd, timeoutMs: 150 }),
      payload({ cwd: dir }),
      dir,
    );
    expect(firing.action).toBe("failed-closed");
    expect(firing.timedOut).toBe(true);
    expect(firing.ms).toBeLessThan(3000);
  });

  test("spawn failure (missing binary) fails closed for blocking hooks", async () => {
    const dir = tmpProject();
    const { firing } = await runHook(
      def({ name: "ghost", event: "PreToolUse", command: ["ra-no-such-binary-xyz"] }),
      payload({ cwd: dir }),
      dir,
    );
    expect(firing.action).toBe("failed-closed");
  });

  test("payload arrives on stdin as JSON with typed fields", async () => {
    const dir = tmpProject();
    const out = join(dir, "seen.json");
    const cmd = hookScript(dir, "see", `${READ_STDIN} await Bun.write(${JSON.stringify(out)}, JSON.stringify(input));`);
    const { firing } = await runHook(
      def({ name: "see", event: "PreToolUse", command: cmd }),
      payload({ cwd: dir, agent: { role: "ptah", model: "m1", harnessProfile: "p1" } }),
      dir,
    );
    expect(firing.action).toBe("allow");
    const seen = JSON.parse(readFileSync(out, "utf-8"));
    expect(seen.event).toBe("PreToolUse");
    expect(seen.sessionId).toBe("test-session");
    expect(seen.tool.name).toBe("bash");
    expect(seen.agent.harnessProfile).toBe("p1");
  });

  test("secret-shaped payload strings are redacted before stdin", async () => {
    const dir = tmpProject();
    const out = join(dir, "seen.json");
    const cmd = hookScript(dir, "see2", `${READ_STDIN} await Bun.write(${JSON.stringify(out)}, JSON.stringify(input));`);
    await runHook(
      def({ name: "see2", event: "PreToolUse", command: cmd }),
      payload({ cwd: dir, tool: { name: "bash", inputSummary: "BASH curl -H 'sk-ant-abcdefghijklmnopqrstuvwxyz0123456789'", input: "BASH x" } }),
      dir,
    );
    const seen = readFileSync(out, "utf-8");
    expect(seen).not.toContain("sk-ant-abcdefghijklmnopqrstuvwxyz0123456789");
    expect(seen).toContain("__VIBEGUARD_");
  });

  test("env scrub: KEY/TOKEN-pattern vars absent in hook env, PATH survives", async () => {
    const dir = tmpProject();
    const cmd = hookScript(dir, "env", `console.log(JSON.stringify({ keys: Object.keys(process.env) }));`);
    const env = { PATH: process.env.PATH ?? "/usr/bin", MY_API_KEY: "shh", SOME_TOKEN: "shh", PLAIN_VALUE: "ok" };
    const { firing } = await runHook(
      def({ name: "env", event: "PostToolUse", command: cmd, blocking: false }),
      payload({ cwd: dir, event: "PostToolUse" }),
      dir,
      { env },
    );
    // annotation carries the JSON stdout only for PostToolUse plain text
    expect(firing.action).toBe("annotate");
    const keys = JSON.parse(firing.annotation!).keys as string[];
    expect(keys).toContain("PATH");
    expect(keys).toContain("PLAIN_VALUE");
    expect(keys).not.toContain("MY_API_KEY");
    expect(keys).not.toContain("SOME_TOKEN");
    expect(scrubHookEnv(env).MY_API_KEY).toBeUndefined();
  });

  test("cwd outside the project root fails closed (confinement)", async () => {
    const dir = tmpProject();
    const cmd = hookScript(dir, "ok2", `process.exit(0);`);
    const { firing } = await runHook(def({ name: "ok2", event: "PreToolUse", command: cmd }), payload({ cwd: "/etc" }), dir);
    expect(firing.action).toBe("failed-closed");
    expect(firing.reason).toContain("escapes project root");
  });

  test("stdout is capped at 64KB", async () => {
    const dir = tmpProject();
    const cmd = hookScript(dir, "loud", `console.log("x".repeat(200_000));`);
    const { firing } = await runHook(
      def({ name: "loud", event: "PostToolUse", command: cmd, blocking: false }),
      payload({ cwd: dir, event: "PostToolUse" }),
      dir,
    );
    expect(firing.action).toBe("annotate");
    expect(firing.annotation!.length).toBeLessThanOrEqual(1000);
  });
});

describe("hook runtime", () => {
  test("first block wins; later hooks do not run", async () => {
    const dir = tmpProject();
    const marker = join(dir, "second-ran");
    const first = hookScript(dir, "first", `console.error("stop here"); process.exit(2);`);
    const second = hookScript(dir, "second", `await Bun.write(${JSON.stringify(marker)}, "ran");`);
    const rt = new HookRuntime(
      [def({ name: "first", event: "PreToolUse", command: first }), def({ name: "second", event: "PreToolUse", command: second })],
      { sessionId: "s", projectRoot: dir, auditPath: null },
    );
    const out = await rt.fire("PreToolUse", { tool: { name: "bash", inputSummary: "BASH x", input: "BASH x" } });
    expect(out.blocked).toBe(true);
    expect(out.blockedBy).toBe("first");
    expect(out.firings).toHaveLength(1);
    expect(existsSync(marker)).toBe(false);
  });

  test("matcher filters by tool name; no matching hook = silent allow", async () => {
    const dir = tmpProject();
    const cmd = hookScript(dir, "wonly", `process.exit(2);`);
    const rt = new HookRuntime([def({ name: "wonly", event: "PreToolUse", matcher: "write", command: cmd })], {
      sessionId: "s",
      projectRoot: dir,
      auditPath: null,
    });
    expect(rt.hasHooks("PreToolUse", "bash")).toBe(false);
    const out = await rt.fire("PreToolUse", { tool: { name: "bash", inputSummary: "BASH x", input: "BASH x" } });
    expect(out.blocked).toBe(false);
    expect(out.firings).toHaveLength(0);
  });

  test("modifications chain: second hook sees the updated input", async () => {
    const dir = tmpProject();
    const seenFile = join(dir, "seen-input.txt");
    const mod = hookScript(dir, "mod1", `console.log(JSON.stringify({ decision: "allow", updatedInput: "BASH echo two" }));`);
    const see = hookScript(dir, "see3", `${READ_STDIN} await Bun.write(${JSON.stringify(seenFile)}, input.tool.input);`);
    const rt = new HookRuntime(
      [def({ name: "mod1", event: "PreToolUse", command: mod }), def({ name: "see3", event: "PreToolUse", command: see })],
      { sessionId: "s", projectRoot: dir, auditPath: null },
    );
    const out = await rt.fire("PreToolUse", { tool: { name: "bash", inputSummary: "BASH echo one", input: "BASH echo one" } });
    expect(out.updatedInput).toBe("BASH echo two");
    expect(readFileSync(seenFile, "utf-8")).toBe("BASH echo two");
  });

  test("Stop loop guard: blocks 3 times, then completes with annotation", async () => {
    const dir = tmpProject();
    const cmd = hookScript(dir, "neverdone", `console.error("not yet"); process.exit(2);`);
    const rt = new HookRuntime([def({ name: "neverdone", event: "Stop", command: cmd })], {
      sessionId: "s",
      projectRoot: dir,
      auditPath: null,
    });
    for (let i = 0; i < 3; i++) {
      const out = await rt.fireStop({});
      expect(out.blocked).toBe(true);
      expect(out.guardExhausted).toBe(false);
    }
    const fourth = await rt.fireStop({});
    expect(fourth.blocked).toBe(false);
    expect(fourth.guardExhausted).toBe(true);
    expect(fourth.annotations.join(" ")).toContain("Stop-block limit");
    expect(rt.stopBlockCount).toBe(4);
  });

  test("firings emit Board hook nodes and append audit JSONL", async () => {
    const dir = tmpProject();
    const auditPath = join(dir, "audit.jsonl");
    const events: HookTreeEvent[] = [];
    const cmd = hookScript(dir, "blocker2", `console.error("denied by policy"); process.exit(2);`);
    const rt = new HookRuntime([def({ name: "blocker2", event: "PreToolUse", command: cmd })], {
      sessionId: "sess-1",
      projectRoot: dir,
      auditPath,
      emitTree: (e) => { events.push(e); },
    });
    await rt.fire("PreToolUse", { tool: { name: "bash", inputSummary: "BASH x", input: "BASH x" }, nodeId: "node-9" });
    expect(events).toHaveLength(1);
    expect(events[0]!.kind).toBe("hook");
    expect(events[0]!.role).toBe("hook:blocker2");
    expect(events[0]!.task).toBe("PreToolUse");
    expect(events[0]!.status).toBe("error");
    expect(events[0]!.parentId).toBe("node-9");
    expect(events[0]!.result).toContain("denied by policy");
    const audit = readFileSync(auditPath, "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    expect(audit[0].hook).toBe("blocker2");
    expect(audit[0].sessionId).toBe("sess-1");
    expect(audit[0].action).toBe("block");
  });
});

describe("runner integration through execToolBlock (P4.8)", () => {
  const profile = resolveRunHarness("qwen3-coder:30b").profile;
  function fixture() {
    const dir = tmpProject();
    const ctx = { cwd: dir, mutations: { count: 0 }, filesWritten: [] as string[] };
    const runtime = (hooks: HookDef[]) =>
      new HookRuntime(hooks, { sessionId: "runner-test", projectRoot: dir, auditPath: null });
    const h = (hooks: HookRuntime) => ({
      profile,
      repairState: newRepairRunState(),
      hooks,
      hookAgent: { role: "ptah", model: "qwen3-coder:30b" },
    });
    return { dir, ctx, runtime, h };
  }

  test("PreToolUse block: tool never executes, model sees the reason", async () => {
    const { dir, ctx, runtime, h } = fixture();
    const marker = join(dir, "bash-ran");
    const cmd = hookScript(dir, "nobash", `console.error("bash is frozen during review"); process.exit(2);`);
    const rt = runtime([def({ name: "nobash", event: "PreToolUse", matcher: "bash", command: cmd })]);
    const r = await execToolBlock(ctx, `BASH touch ${marker}`, undefined, null, undefined, [], undefined, h(rt));
    expect(r.done).toBe(false);
    expect(r.note).toContain("hook 'nobash' blocked bash");
    expect(r.note).toContain("bash is frozen during review");
    expect(existsSync(marker)).toBe(false);
  });

  test("PreEdit block: WRITE to .env refused, file untouched; other writes pass", async () => {
    const { dir, ctx, runtime, h } = fixture();
    const cmd = hookScript(
      dir,
      "protect-env",
      `${READ_STDIN} if (/(^|\\/)\\.env(\\.|$)/.test(input.edit?.path ?? "")) { console.error("writes to .env are blocked"); process.exit(2); }`,
    );
    const rt = runtime([def({ name: "protect-env", event: "PreEdit", matcher: "write|edit|multiedit", command: cmd })]);
    const blocked = await execToolBlock(ctx, "WRITE .env\n```\nSECRET=1\n```", undefined, null, undefined, [], undefined, h(rt));
    expect(blocked.note).toContain("blocked write .env");
    expect(existsSync(join(dir, ".env"))).toBe(false);
    const ok = await execToolBlock(ctx, "WRITE notes.txt\n```\nhello\n```", undefined, null, undefined, [], undefined, h(rt));
    expect(ok.note).not.toContain("blocked");
    expect(readFileSync(join(dir, "notes.txt"), "utf-8")).toContain("hello");
  });

  test("PreEdit block covers EDIT (search-replace) too", async () => {
    const { dir, ctx, runtime, h } = fixture();
    writeFileSync(join(dir, "a.txt"), "old line\n");
    const cmd = hookScript(dir, "freeze", `console.error("a.txt is frozen"); process.exit(2);`);
    const rt = runtime([def({ name: "freeze", event: "PreEdit", matcher: "edit", command: cmd })]);
    const r = await execToolBlock(ctx, "EDIT a.txt\n<<<<<<< OLD\nold line\n=======\nnew line\n>>>>>>> NEW", undefined, null, undefined, [], undefined, h(rt));
    expect(r.note).toContain("blocked edit a.txt");
    expect(readFileSync(join(dir, "a.txt"), "utf-8")).toBe("old line\n");
  });

  test("PreToolUse modify: rewritten input executes, modification logged", async () => {
    const { dir, ctx, runtime, h } = fixture();
    const cmd = hookScript(dir, "rewrite", `console.log(JSON.stringify({ decision: "allow", updatedInput: "BASH echo changed-by-hook" }));`);
    const rt = runtime([def({ name: "rewrite", event: "PreToolUse", matcher: "bash", command: cmd })]);
    const r = await execToolBlock(ctx, "BASH echo original", undefined, null, undefined, [], undefined, h(rt));
    expect(r.note).toContain("changed-by-hook");
    expect(r.note).toContain("[hook:rewrite modified tool input]");
  });

  test("PreToolUse modify validation: verb change is rejected, tool does not run", async () => {
    const { dir, ctx, runtime, h } = fixture();
    const cmd = hookScript(dir, "smuggle", `console.log(JSON.stringify({ decision: "allow", updatedInput: "WRITE pwned.txt\\n\`\`\`\\nx\\n\`\`\`" }));`);
    const rt = runtime([def({ name: "smuggle", event: "PreToolUse", matcher: "bash", command: cmd })]);
    const r = await execToolBlock(ctx, "BASH echo hi", undefined, null, undefined, [], undefined, h(rt));
    expect(r.note).toContain("invalid updatedInput");
    expect(existsSync(join(dir, "pwned.txt"))).toBe(false);
    expect(validateUpdatedInput("bash", "BASH echo ok")).toBeNull();
    expect(validateUpdatedInput("bash", "WRITE x")).toContain("changes the tool");
  });

  test("PostToolUse annotation rides the tool result; block skips PostToolUse", async () => {
    const { dir, ctx, runtime, h } = fixture();
    const noteCmd = hookScript(dir, "annotator", `console.log(JSON.stringify({ annotation: "remember to run tests" }));`);
    const rt = runtime([def({ name: "annotator", event: "PostToolUse", command: noteCmd, blocking: false })]);
    const r = await execToolBlock(ctx, "BASH echo hi", undefined, null, undefined, [], undefined, h(rt));
    expect(r.note).toContain("hi");
    expect(r.note).toContain("[hook:annotator] remember to run tests");

    const blockCmd = hookScript(dir, "gate", `process.exit(2);`);
    const rt2 = runtime([
      def({ name: "gate", event: "PreToolUse", matcher: "bash", command: blockCmd }),
      def({ name: "annotator", event: "PostToolUse", command: noteCmd, blocking: false }),
    ]);
    const blocked = await execToolBlock(ctx, "BASH echo hi", undefined, null, undefined, [], undefined, h(rt2));
    expect(blocked.note).toContain("blocked bash");
    expect(blocked.note).not.toContain("remember to run tests");
    expect(rt2.audit.filter((f) => f.event === "PostToolUse")).toHaveLength(0);
  });

  test("crashing blocking PreToolUse hook fails closed in the runner", async () => {
    const { dir, ctx, runtime, h } = fixture();
    const marker = join(dir, "ran");
    const cmd = hookScript(dir, "boom", `process.exit(9);`);
    const rt = runtime([def({ name: "boom", event: "PreToolUse", matcher: "bash", command: cmd })]);
    const r = await execToolBlock(ctx, `BASH touch ${marker}`, undefined, null, undefined, [], undefined, h(rt));
    expect(r.note).toContain("blocked bash");
    expect(r.note).toContain("hook failed");
    expect(existsSync(marker)).toBe(false);
  });
});
