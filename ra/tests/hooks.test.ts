// P4.8 lifecycle hooks: config validation, decision protocol,
// fail-closed/fail-open split, Stop loop guard, secret scrub, runner
// integration (block/modify/annotate), Legion payloads, Board nodes.
import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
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
  return tmpTracker.dir("ra-hooks-");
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

import { LegionLead } from "../src/legion/lead.ts";
import { validatePack } from "../src/packs/pack.ts";
import { AgentTreeStore, buildBoardState, renderBoard } from "../src/server/web.ts";

describe("Legion hook integration (P4.8)", () => {
  const okLlm = async () => ({ text: "done", tokensIn: 10, tokensOut: 5, costUsd: 0 });

  test("SubagentStart block denies the spawn; payload carries role + profile", async () => {
    const dir = tmpProject();
    const seenFile = join(dir, "start-payload-scout.json");
    const cmd = hookScript(
      dir,
      "gate-start",
      `${READ_STDIN} await Bun.write(${JSON.stringify(dir)} + "/start-payload-" + input.subagent.role + ".json", JSON.stringify(input)); if (input.subagent?.role === "builder") { console.error("builders frozen"); process.exit(2); }`,
    );
    const rt = new HookRuntime([def({ name: "gate-start", event: "SubagentStart", command: cmd })], {
      sessionId: "legion-test",
      projectRoot: dir,
      auditPath: null,
    });
    const lead = new LegionLead({ project: "hooktest", cwd: dir, runLlm: okLlm, hooks: rt });
    const report = await lead.run([
      { id: "b1", title: "build thing", role: "builder", prompt: "build" },
      { id: "s1", title: "scout thing", role: "scout", prompt: "scout" },
    ]);
    const b1 = report.results.find((r) => r.taskId === "b1")!;
    const s1 = report.results.find((r) => r.taskId === "s1")!;
    expect(b1.status).toBe("denied");
    expect(b1.summary).toContain("spawn denied by hook 'gate-start'");
    expect(s1.status).toBe("done");
    const seen = JSON.parse(readFileSync(seenFile, "utf-8"));
    expect(seen.subagent.role).toBe("scout");
    expect(seen.subagent.kind).toBe("llm");
    expect(typeof seen.subagent.harnessProfile).toBe("string");
    expect(seen.budget.tokensRemaining).toBeGreaterThan(0);
  });

  test("PreToolUse block denies a tool worker; PostToolUse annotates its return", async () => {
    const dir = tmpProject();
    writeFileSync(join(dir, "a.ts"), "export const needle = 1;\n");
    const blockCmd = hookScript(dir, "nogrep", `console.error("grep is off-limits"); process.exit(2);`);
    const noteCmd = hookScript(dir, "noter", `console.log(JSON.stringify({ annotation: "inventory noted" }));`);
    const rt = new HookRuntime(
      [
        def({ name: "nogrep", event: "PreToolUse", matcher: "grep", command: blockCmd }),
        def({ name: "noter", event: "PostToolUse", matcher: "glob", command: noteCmd, blocking: false }),
      ],
      { sessionId: "legion-test", projectRoot: dir, auditPath: null },
    );
    const lead = new LegionLead({ project: "hooktest", cwd: dir, runLlm: okLlm, hooks: rt });
    const report = await lead.run([
      { id: "g1", title: "grep needle", role: "scout", tool: { name: "grep", args: { pattern: "needle" } } },
      { id: "g2", title: "glob ts", role: "scout", tool: { name: "glob", args: { pattern: "*.ts" } } },
    ]);
    const g1 = report.results.find((r) => r.taskId === "g1")!;
    const g2 = report.results.find((r) => r.taskId === "g2")!;
    expect(g1.status).toBe("denied");
    expect(g1.summary).toContain("denied by hook 'nogrep'");
    expect(g2.status).toBe("done");
    expect(g2.summary).toContain("[hook:noter] inventory noted");
  });

  test("SubagentStop annotations join the compressed return", async () => {
    const dir = tmpProject();
    const cmd = hookScript(dir, "stop-note", `console.log(JSON.stringify({ annotation: "reviewed by policy" }));`);
    const rt = new HookRuntime([def({ name: "stop-note", event: "SubagentStop", command: cmd, blocking: false })], {
      sessionId: "legion-test",
      projectRoot: dir,
      auditPath: null,
    });
    const lead = new LegionLead({ project: "hooktest", cwd: dir, runLlm: okLlm, hooks: rt });
    const report = await lead.run([{ id: "s1", title: "scout", role: "scout", prompt: "scout" }]);
    expect(report.results[0]!.summary).toContain("[hook:stop-note] reviewed by policy");
  });
});

describe("pack hooks (P4.8)", () => {
  const basePack = {
    name: "demo",
    version: 1,
    description: "demo pack",
    root: "/tmp/demo",
    languages: ["ts"],
    lead: {},
    tools: [{ name: "ls", command: ["ls"], class: "read" }],
    suites: {
      scoped: [{ name: "unit", command: ["bun", "test"], class: "write" }],
      battery: { name: "all", command: ["bun", "test"], class: "write" },
    },
    claims: { recordDir: "/tmp/claims", scopeRule: "claim first" },
    conventions: { scopedWhileIterating: true, fullBatteryBeforeClose: true, notes: [] },
  };

  test("valid pack hooks load with pack source provenance", () => {
    const { pack, errors } = validatePack({
      ...basePack,
      hooks: [{ name: "guard", event: "PreToolUse", matcher: "shell", command: ["bun", "hooks/guard.ts"] }],
    });
    expect(errors).toEqual([]);
    expect(pack!.hooks).toHaveLength(1);
    expect(pack!.hooks![0]!.source).toBe("pack:demo");
  });

  test("invalid pack hooks produce named pack.hooks errors", () => {
    const { errors } = validatePack({
      ...basePack,
      hooks: [{ name: "guard", event: "PostToolUse", blocking: true, command: ["bun", "g.ts"] }],
    });
    expect(errors.join("\n")).toContain("pack.hooks[0].blocking");
  });
});

describe("Board hook nodes (P4.8)", () => {
  test("store keeps kind hook; rendered Board shows the decision badge", () => {
    const store = new AgentTreeStore();
    store.upsert({ id: "lead-1", role: "lead", task: "demo legion", status: "running", kind: "llm" });
    store.upsert({
      id: "hook-1",
      parentId: "lead-1",
      role: "hook:protect-env",
      task: "PreEdit",
      status: "error",
      kind: "hook",
      result: "block: writes to .env are blocked",
    });
    const tree = store.tree();
    const hookNode = tree[0]!.children.find((n) => n.id === "hook-1")!;
    expect(hookNode.kind).toBe("hook");
    const html = renderBoard(buildBoardState(store, Date.now(), tmpProject()));
    expect(html).toContain("hook:protect-env");
    expect(html).toContain("hook-decision-block");
    expect(html).toContain("lifecycle hook");
  });

  test("hook nodes do not inflate the reuse metric (tool-worker share)", () => {
    const store = new AgentTreeStore();
    store.upsert({ id: "lead-1", role: "lead", task: "demo", status: "done", kind: "llm" });
    store.upsert({ id: "t1", parentId: "lead-1", role: "tool:grep", task: "grep", status: "done", kind: "tool" });
    store.upsert({ id: "h1", parentId: "lead-1", role: "hook:x", task: "PreToolUse", status: "done", kind: "hook", result: "allow" });
    const state = buildBoardState(store, Date.now(), tmpProject());
    const task = state.tasks.find((t) => t.title === "demo")!;
    // 1 tool node of 2 non-hook nodes (lead + tool) = 50%, not 1/3.
    expect(task.reuse).toBeCloseTo(0.5, 5);
  });
});

import { runLayeredMoa } from "../src/moa/layers.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

describe("MoA hook integration (P4.8)", () => {
  test("SubagentStart block fails the proposer card; synthesis still runs on survivors", async () => {
    const dir = tmpProject();
    const cmd = hookScript(
      dir,
      "moa-gate",
      `${READ_STDIN} if (input.subagent?.model === "m2") { console.error("m2 is benched"); process.exit(2); }`,
    );
    const config = {
      hooks: [{ name: "moa-gate", event: "SubagentStart", command: cmd }],
    } as unknown as RaConfig;
    const ran: string[] = [];
    const result = await runLayeredMoa("plan the thing", config, { cwd: dir }, {
      models: ["m1", "m2"],
      layers: 1,
      synthesize: async () => "synthesis",
      runAgent: async (role, _task, cfg) => {
        const model = cfg.agent?.[role]?.model ?? "tier";
        ran.push(model);
        return { role, model, output: `out from ${model}` };
      },
    });
    expect(ran).toEqual(["m1"]);
    const m2 = result.results.find((r) => r.model === "m2")!;
    expect(m2.status).toBe("failed");
    expect(m2.error).toContain("blocked subagent start");
    expect(m2.error).toContain("m2 is benched");
    expect(result.synthesis).toBe("synthesis");
  });

  test("SubagentStart block on synthesis yields partial with the hook reason", async () => {
    const dir = tmpProject();
    const cmd = hookScript(
      dir,
      "synth-gate",
      `${READ_STDIN} if (input.subagent?.role === "synthesis") { console.error("no synthesis today"); process.exit(2); }`,
    );
    const config = {
      hooks: [{ name: "synth-gate", event: "SubagentStart", command: cmd }],
    } as unknown as RaConfig;
    const result = await runLayeredMoa("plan the thing", config, { cwd: dir }, {
      models: ["m1"],
      layers: 1,
      synthesize: async () => "synthesis",
      runAgent: async (role) => ({ role, model: "m1", output: "ok" }),
    });
    expect(result.synthesis).toBe("");
    expect(result.error).toContain("blocked synthesis");
    expect(result.status).toBe("partial");
  });
});

describe("ra hooks CLI (P4.8)", () => {
  function cliFixture(hooksJson: string) {
    const dir = tmpProject();
    const script = join(dir, "guard.ts");
    writeFileSync(script, `const input = JSON.parse(await new Response(Bun.stdin.stream()).text()); if (input.tool?.name === "bash") { console.error("bash blocked by cli hook"); process.exit(2); }`);
    const cfgPath = join(dir, "ra.json");
    writeFileSync(cfgPath, hooksJson.replaceAll("__SCRIPT__", script));
    const run = (argv: string[]) => {
      const proc = Bun.spawnSync(["bun", join(import.meta.dir, "..", "src", "cli.ts"), ...argv], {
        cwd: dir,
        env: { ...process.env, RA_CONFIG: cfgPath },
      });
      return { code: proc.exitCode, out: proc.stdout.toString(), err: proc.stderr.toString() };
    };
    return { dir, run };
  }

  test("list/validate/test honor the exit-code contract", () => {
    const { run } = cliFixture(
      JSON.stringify({ model: "m", small_model: "s", hooks: [{ name: "cli-guard", event: "PreToolUse", matcher: "bash", command: ["bun", "__SCRIPT__"] }] }),
    );
    const list = run(["hooks", "list"]);
    expect(list.code).toBe(0);
    expect(list.out).toContain("cli-guard");
    expect(run(["hooks", "validate"]).code).toBe(0);
    const blocked = run(["hooks", "test", "PreToolUse", "--tool", "bash"]);
    expect(blocked.code).toBe(5);
    expect(blocked.out).toContain("BLOCKED by cli-guard");
    const allowed = run(["hooks", "test", "PreToolUse", "--tool", "read"]);
    expect(allowed.code).toBe(0);
    expect(run(["hooks", "test", "Bogus"]).code).toBe(2);
    const asJson = run(["hooks", "list", "--json"]);
    expect(JSON.parse(asJson.out).hooks[0].name).toBe("cli-guard");
  });

  test("invalid hook config exits 3 with named errors", () => {
    const { run } = cliFixture(
      JSON.stringify({ model: "m", small_model: "s", hooks: [{ name: "bad", event: "PostToolUse", blocking: true, command: ["bun", "__SCRIPT__"] }] }),
    );
    const v = run(["hooks", "validate"]);
    expect(v.code).toBe(3);
    expect(v.out).toContain("hooks[0].blocking");
  });

  test("help registry + completions carry the hooks command", async () => {
    const { commandHelp } = await import("../src/cli-help.ts");
    const { generateCompletions } = await import("../src/completions.ts");
    expect(commandHelp("hooks")?.usage).toContain("ra hooks list|validate|test");
    expect(generateCompletions("bash")).toContain("hooks");
    expect(generateCompletions("zsh")).toContain("hooks:");
  });
});

describe("shipped example hooks (docs/examples/hooks)", () => {
  const example = (name: string) => ["bun", join(import.meta.dir, "..", "..", "docs", "examples", "hooks", name)];

  test("protect-env blocks .env edits, allows source edits", async () => {
    const dir = tmpProject();
    const rt = new HookRuntime(
      [def({ name: "protect-env", event: "PreEdit", matcher: "write|edit|multiedit", command: example("protect-env.ts") })],
      { sessionId: "ex", projectRoot: dir, auditPath: null },
    );
    const blocked = await rt.fire("PreEdit", { tool: { name: "write", inputSummary: "WRITE .env" }, edit: { path: ".env", verb: "write" } });
    expect(blocked.blocked).toBe(true);
    expect(blocked.reason).toContain("blocked by policy");
    const blockedNested = await rt.fire("PreEdit", { tool: { name: "edit", inputSummary: "EDIT config/.env.local" }, edit: { path: "config/.env.local", verb: "edit" } });
    expect(blockedNested.blocked).toBe(true);
    const ok = await rt.fire("PreEdit", { tool: { name: "write", inputSummary: "WRITE src/app.ts" }, edit: { path: "src/app.ts", verb: "write" } });
    expect(ok.blocked).toBe(false);
  });

  test("post-edit-tests annotates the scoped verdict", async () => {
    const dir = tmpProject();
    writeFileSync(join(dir, "x.ts"), "export const x = 1;\n");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(dir, "tests"));
    writeFileSync(join(dir, "tests", "x.test.ts"), `import { expect, test } from "bun:test";\ntest("x", () => { expect(1).toBe(1); });\n`);
    const rt = new HookRuntime(
      [def({ name: "post-edit-tests", event: "PostToolUse", matcher: "write|edit|multiedit", command: example("post-edit-tests.ts"), blocking: false, timeoutMs: 30_000 })],
      { sessionId: "ex", projectRoot: dir, auditPath: null },
    );
    const out = await rt.fire("PostToolUse", {
      tool: { name: "edit", inputSummary: "EDIT x.ts" },
      edit: { path: "x.ts", verb: "edit" },
      result: { status: "done", summary: "Edited x.ts" },
    });
    expect(out.annotations.join(" ")).toContain("scoped tests PASS");
    const missing = await rt.fire("PostToolUse", {
      tool: { name: "edit", inputSummary: "EDIT y.ts" },
      edit: { path: "y.ts", verb: "edit" },
      result: { status: "done", summary: "Edited y.ts" },
    });
    expect(missing.annotations.join(" ")).toContain("no scoped test found");
  });

  test("tool-logger appends metadata-only JSONL", async () => {
    const dir = tmpProject();
    const rt = new HookRuntime(
      [def({ name: "tool-logger", event: "PostToolUse", command: example("tool-logger.ts"), blocking: false })],
      { sessionId: "ex-session", projectRoot: dir, auditPath: null },
    );
    await rt.fire("PostToolUse", {
      tool: { name: "bash", inputSummary: "BASH echo hi" },
      agent: { role: "ptah", model: "m1" },
      result: { status: "done", summary: "hi" },
    });
    const lines = readFileSync(join(dir, ".ra", "tool-use.jsonl"), "utf-8").trim().split("\n");
    const entry = JSON.parse(lines[0]!);
    expect(entry.tool).toBe("bash");
    expect(entry.sessionId).toBe("ex-session");
    expect(entry.status).toBe("done");
    expect(JSON.stringify(entry)).not.toContain("echo hi");
  });
});
