// P9 638 shadow-mode hook verdicts: a native blocking hook may
// declare mode: "shadow" — its verdict is computed exactly as a
// blocking hook's and recorded (shadow-block / shadow-modify in the
// audit JSONL, Board node, annotation, TUI strip), but the call
// proceeds and a modify is never applied. Enforce is unchanged.
import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { validateHooksConfig } from "../src/hooks/config.ts";
import { runHook } from "../src/hooks/runner.ts";
import { HookRuntime, type HookTreeEvent } from "../src/hooks/runtime.ts";
import type { HookDef, HookPayload } from "../src/hooks/types.ts";
import { buildHookStrip } from "../src/tui/chrome.ts";

function tmpProject(): string {
  return tmpTracker.dir("ra-hooks-shadow-");
}

function hookScript(dir: string, name: string, body: string): string[] {
  const file = join(dir, `${name}.ts`);
  writeFileSync(file, body);
  return ["bun", file];
}

function def(partial: Partial<HookDef> & Pick<HookDef, "name" | "event" | "command">): HookDef {
  return { timeoutMs: 5000, blocking: true, source: "test", ...partial };
}

function payload(dir: string, partial: Partial<HookPayload> = {}): HookPayload {
  return {
    event: "PreToolUse",
    sessionId: "test-session",
    cwd: dir,
    timestamp: new Date().toISOString(),
    tool: { name: "bash", inputSummary: "BASH echo hi", input: "BASH echo hi" },
    ...partial,
  };
}

const BLOCKER = `await new Response(Bun.stdin.stream()).text(); console.error("no bash here"); process.exit(2);`;
const JSON_BLOCKER = `await new Response(Bun.stdin.stream()).text(); console.log(JSON.stringify({ decision: "block", reason: "json says no" }));`;
const MODIFIER = `await new Response(Bun.stdin.stream()).text(); console.log(JSON.stringify({ decision: "allow", updatedInput: "BASH echo changed" }));`;
const ALLOWER = `await new Response(Bun.stdin.stream()).text();`;

describe("shadow mode config validation", () => {
  test("shadow resolves blocking=true even on observer-default gate events", () => {
    const { hooks, errors } = validateHooksConfig([
      { name: "ramp", event: "SessionStart", mode: "shadow", command: ["bun", "h.ts"] },
      { name: "gate", event: "PreToolUse", mode: "enforce", command: ["bun", "h.ts"] },
      { name: "plain", event: "PreToolUse", command: ["bun", "h.ts"] },
    ]);
    expect(errors).toEqual([]);
    expect(hooks[0]!.mode).toBe("shadow");
    expect(hooks[0]!.blocking).toBe(true);
    expect(hooks[1]!.mode).toBe("enforce");
    expect(hooks[2]!.mode).toBe("enforce");
  });

  test("named errors: unknown mode, shadow observer event, shadow + blocking:false", () => {
    const { errors } = validateHooksConfig([
      { name: "a", event: "PreToolUse", mode: "watch", command: ["bun", "h.ts"] },
      { name: "b", event: "PostToolUse", mode: "shadow", command: ["bun", "h.ts"] },
      { name: "c", event: "PreToolUse", mode: "shadow", blocking: false, command: ["bun", "h.ts"] },
      { name: "d", event: "PreToolUse", mode: 42, command: ["bun", "h.ts"] },
    ]);
    const joined = errors.join("\n");
    expect(joined).toContain("hooks[0].mode");
    expect(joined).toContain("hooks[1].mode");
    expect(joined).toContain("no verdict to shadow");
    expect(joined).toContain("hooks[2].mode");
    expect(joined).toContain("hooks[3].mode");
  });
});

describe("shadow mode runner verdicts", () => {
  test("exit-2 would-block records shadow-block with the reason kept", async () => {
    const dir = tmpProject();
    const { firing } = await runHook(
      def({ name: "ramp", event: "PreToolUse", mode: "shadow", command: hookScript(dir, "block", BLOCKER) }),
      payload(dir),
      dir,
    );
    expect(firing.action).toBe("shadow-block");
    expect(firing.mode).toBe("shadow");
    expect(firing.reason).toContain("no bash here");
    expect(firing.exitCode).toBe(2);
  });

  test("JSON block verdict shadows the same way", async () => {
    const dir = tmpProject();
    const { firing } = await runHook(
      def({ name: "ramp", event: "PreToolUse", mode: "shadow", command: hookScript(dir, "jblock", JSON_BLOCKER) }),
      payload(dir),
      dir,
    );
    expect(firing.action).toBe("shadow-block");
    expect(firing.reason).toContain("json says no");
  });

  test("shadow modify is recorded and the replacement is dropped", async () => {
    const dir = tmpProject();
    const result = await runHook(
      def({ name: "ramp", event: "PreToolUse", mode: "shadow", command: hookScript(dir, "mod", MODIFIER) }),
      payload(dir),
      dir,
    );
    expect(result.firing.action).toBe("shadow-modify");
    expect(result.updatedInput).toBeUndefined();
  });

  test("shadow allow stays allow, stamped with the mode", async () => {
    const dir = tmpProject();
    const { firing } = await runHook(
      def({ name: "ramp", event: "PreToolUse", mode: "shadow", command: hookScript(dir, "ok", ALLOWER) }),
      payload(dir),
      dir,
    );
    expect(firing.action).toBe("allow");
    expect(firing.mode).toBe("shadow");
  });

  test("shadow timeout would-blocks (fail-closed verdict, no power)", async () => {
    const dir = tmpProject();
    const slow = hookScript(dir, "slow", `await new Promise((r) => setTimeout(r, 5000));`);
    const { firing } = await runHook(
      def({ name: "ramp", event: "PreToolUse", mode: "shadow", timeoutMs: 200, command: slow }),
      payload(dir),
      dir,
    );
    expect(firing.action).toBe("shadow-block");
    expect(firing.timedOut).toBe(true);
    expect(firing.reason).toContain("timed out");
  });

  test("shadow crash would-blocks", async () => {
    const dir = tmpProject();
    const crash = hookScript(dir, "crash", `process.exit(7);`);
    const { firing } = await runHook(
      def({ name: "ramp", event: "PreToolUse", mode: "shadow", command: crash }),
      payload(dir),
      dir,
    );
    expect(firing.action).toBe("shadow-block");
    expect(firing.reason).toContain("exited 7");
  });

  test("shadow unparseable verdict would-blocks without asking or proceeding", async () => {
    const dir = tmpProject();
    const broken = hookScript(dir, "broken", `await new Response(Bun.stdin.stream()).text(); console.log("{not json");`);
    let asked = false;
    const { firing } = await runHook(
      def({ name: "ramp", event: "PreToolUse", mode: "shadow", command: broken }),
      payload(dir),
      dir,
      {
        // Even with proceed configured + an ask surface wired, shadow
        // records the would-block: prompting or proceeding would hide
        // exactly the verdict the ramp exists to reveal.
        env: { ...process.env, RA_CHECK_FAILURE: "proceed" },
        checkFailure: { onAsk: () => { asked = true; return true; } },
      },
    );
    expect(firing.action).toBe("shadow-block");
    expect(firing.reason).toContain("unparseable");
    expect(asked).toBe(false);
  });

  test("enforce mode is unchanged: the same blocker still blocks", async () => {
    const dir = tmpProject();
    const { firing } = await runHook(
      def({ name: "gate", event: "PreToolUse", command: hookScript(dir, "block2", BLOCKER) }),
      payload(dir),
      dir,
    );
    expect(firing.action).toBe("block");
    expect(firing.mode).toBeUndefined();
  });
});

describe("shadow mode runtime", () => {
  test("would-block proceeds, annotates, audits, and later hooks still fire", async () => {
    const dir = tmpProject();
    const auditPath = join(dir, "audit.jsonl");
    const tree: HookTreeEvent[] = [];
    const rt = new HookRuntime(
      [
        def({ name: "ramp-a", event: "PreToolUse", mode: "shadow", command: hookScript(dir, "ba", BLOCKER) }),
        def({ name: "ramp-b", event: "PreToolUse", mode: "shadow", command: hookScript(dir, "bb", JSON_BLOCKER) }),
        def({ name: "watcher", event: "PreToolUse", blocking: false, command: hookScript(dir, "ok2", ALLOWER) }),
      ],
      { sessionId: "shadow-test", projectRoot: dir, auditPath, emitTree: (e) => { tree.push(e); } },
    );
    const outcome = await rt.fire("PreToolUse", {
      tool: { name: "bash", inputSummary: "BASH echo hi", input: "BASH echo hi" },
    });
    expect(outcome.blocked).toBe(false);
    expect(outcome.firings.map((f) => f.action)).toEqual(["shadow-block", "shadow-block", "allow"]);
    expect(outcome.annotations.join("\n")).toContain("shadow: would block PreToolUse");
    expect(outcome.annotations.join("\n")).toContain("call proceeded");
    // Audit JSONL carries both verdicts with the mode stamp.
    const records = readFileSync(auditPath, "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    expect(records.map((r: { action: string }) => r.action)).toEqual(["shadow-block", "shadow-block", "allow"]);
    expect(records[0].mode).toBe("shadow");
    // Board nodes: shadow verdicts are done (the call proceeded), not error.
    expect(tree.map((e) => e.status)).toEqual(["done", "done", "done"]);
    expect(tree[0]!.result).toContain("shadow-block");
  });

  test("shadow modify does not chain into later hooks", async () => {
    const dir = tmpProject();
    const seen = hookScript(
      dir,
      "seen",
      `const input = JSON.parse(await new Response(Bun.stdin.stream()).text()); console.log(JSON.stringify({ annotation: input.tool.input }));`,
    );
    const rt = new HookRuntime(
      [
        def({ name: "ramp-mod", event: "PreToolUse", mode: "shadow", command: hookScript(dir, "mod2", MODIFIER) }),
        def({ name: "watcher", event: "PreToolUse", blocking: false, command: seen }),
      ],
      { sessionId: "shadow-test", projectRoot: dir, auditPath: null },
    );
    const outcome = await rt.fire("PreToolUse", {
      tool: { name: "bash", inputSummary: "BASH echo hi", input: "BASH echo hi" },
    });
    expect(outcome.blocked).toBe(false);
    expect(outcome.updatedInput).toBeUndefined();
    expect(outcome.annotations.join("\n")).toContain("would modify the tool input — not applied");
    expect(outcome.annotations.join("\n")).toContain("BASH echo hi");
    expect(outcome.annotations.join("\n")).not.toContain("echo changed");
  });

  test("an enforce hook after a shadow would-block still blocks for real", async () => {
    const dir = tmpProject();
    const rt = new HookRuntime(
      [
        def({ name: "ramp", event: "PreToolUse", mode: "shadow", command: hookScript(dir, "ba2", BLOCKER) }),
        def({ name: "gate", event: "PreToolUse", command: hookScript(dir, "bb2", JSON_BLOCKER) }),
      ],
      { sessionId: "shadow-test", projectRoot: dir, auditPath: null },
    );
    const outcome = await rt.fire("PreToolUse", {
      tool: { name: "bash", inputSummary: "BASH echo hi", input: "BASH echo hi" },
    });
    expect(outcome.blocked).toBe(true);
    expect(outcome.blockedBy).toBe("gate");
    expect(outcome.firings.map((f) => f.action)).toEqual(["shadow-block", "block"]);
  });

  test("shadow Stop hook never refuses completion and never spends the guard", async () => {
    const dir = tmpProject();
    const rt = new HookRuntime(
      [def({ name: "ramp-stop", event: "Stop", mode: "shadow", command: hookScript(dir, "stop", BLOCKER) })],
      { sessionId: "shadow-test", projectRoot: dir, auditPath: null },
    );
    for (let i = 0; i < 5; i++) {
      const outcome = await rt.fireStop({});
      expect(outcome.blocked).toBe(false);
      expect(outcome.guardExhausted).toBe(false);
    }
    expect(rt.stopBlockCount).toBe(0);
  });
});

describe("shadow verdict surfaces", () => {
  test("TUI strip warns on shadow verdicts and counts them apart from blocks", () => {
    const firings = [
      { hook: "a", event: "PreToolUse", action: "shadow-block", reason: "would stop bash" },
      { hook: "b", event: "PreToolUse", action: "allow" },
      { hook: "c", event: "PreToolUse", action: "shadow-modify" },
      { hook: "d", event: "PreToolUse", action: "allow" },
    ];
    const lines = buildHookStrip(firings, { width: 100 });
    expect(lines[0]!.text).toContain("2 shadow");
    expect(lines[0]!.text).not.toContain("blocked");
    expect(lines[0]!.kind).toBe("warn");
    const narrow = buildHookStrip(firings.slice(0, 1), { width: 40 });
    expect(narrow[0]!.kind).toBe("warn");
    expect(narrow[0]!.text).toContain("SHADOW-BLOCK");
  });

  test("Board decision badge has a brass shadow style, forced-colors covered", async () => {
    const web = readFileSync(join(import.meta.dir, "..", "src", "server", "web.ts"), "utf-8");
    expect(web).toContain(".hook-decision-shadow-block,.hook-decision-shadow-modify{color:var(--brass);border-color:var(--brass)}");
    // The forced-colors block already recolors every .hook-decision.
    expect(web).toContain(".pill,.plain-pill,.gate,.hook-decision{border-color:CanvasText;color:CanvasText}");
  });
});

describe("ra hooks CLI shadow mode", () => {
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

  test("list shows shadow; test prints the verdict and exits 0", () => {
    const { run } = cliFixture(
      JSON.stringify({ model: "m", small_model: "s", hooks: [{ name: "cli-ramp", event: "PreToolUse", matcher: "bash", mode: "shadow", command: ["bun", "__SCRIPT__"] }] }),
    );
    const list = run(["hooks", "list"]);
    expect(list.code).toBe(0);
    expect(list.out).toContain("cli-ramp");
    expect(list.out).toContain("shadow");
    const asJson = run(["hooks", "list", "--json"]);
    expect(JSON.parse(asJson.out).hooks[0].mode).toBe("shadow");
    const fired = run(["hooks", "test", "PreToolUse", "--tool", "bash"]);
    expect(fired.code).toBe(0);
    expect(fired.out).toContain("shadow-block");
    expect(fired.out).toContain("decision: allowed");
    expect(run(["hooks", "validate"]).code).toBe(0);
  });

  test("invalid shadow config exits 3 with the named mode error", () => {
    const { run } = cliFixture(
      JSON.stringify({ model: "m", small_model: "s", hooks: [{ name: "bad", event: "PostToolUse", mode: "shadow", command: ["bun", "__SCRIPT__"] }] }),
    );
    const v = run(["hooks", "validate"]);
    expect(v.code).toBe(3);
    expect(v.out).toContain("hooks[0].mode");
  });
});
