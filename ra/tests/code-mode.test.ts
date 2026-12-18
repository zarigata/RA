// Code Mode (ROADMAP 2026-12-07): classifier review, sandboxed
// ephemeral script, per-call gating inside the script (permissions
// + PreToolUse hooks incl. hook-timeout fail-closed), budgets,
// recorded-lane economy fixture. No model is run; inner tool notes
// in the economy fixture are canned (recorded), token counts are
// chars/4 estimates.
import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  classifyCodeScript,
  formatCodeModeNote,
  runCodeScript,
  CODE_MODE_MAX_SCRIPT_BYTES,
  type CodeToolCaller,
} from "../src/code-mode.ts";
import { execToolBlock } from "../src/agent.ts";
import { HookRuntime } from "../src/hooks/runtime.ts";
import type { HookDef } from "../src/hooks/types.ts";
import { newRepairRunState, resolveRunHarness } from "../src/harness/wiring.ts";

const estTokens = (text: string) => Math.ceil(text.length / 4);
const okCaller = (notes: Record<string, string>): CodeToolCaller =>
  async (text) => ({ done: false, note: notes[text] ?? `note:${text}` });

describe("code-mode classifier review", () => {
  test("empty / non-string / oversize refused by name", () => {
    expect(classifyCodeScript("").ok).toBe(false);
    expect(classifyCodeScript("   \n ").ok).toBe(false);
    expect(classifyCodeScript(undefined).ok).toBe(false);
    const huge = `return "${"x".repeat(CODE_MODE_MAX_SCRIPT_BYTES)}";`;
    const verdict = classifyCodeScript(huge);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.refusal).toContain("cap");
  });

  test("host-access constructs refused by name", () => {
    const cases: Array<[string, string]> = [
      [`import fs from "node:fs"; return 1;`, "import"],
      [`const fs = require("fs"); return 1;`, "require"],
      [`return process.env.HOME;`, "process"],
      [`return Bun.file("x");`, "Bun"],
      [`return globalThis;`, "globalThis"],
      [`return await fetch("https://example.com");`, "fetch"],
      [`return eval("1+1");`, "eval"],
      [`return Function("return 1")();`, "Function"],
      [`return tool.constructor("return 1")();`, "constructor"],
      [`return ({}).__proto__;`, "__proto__"],
      [`return Object.getPrototypeOf(tool);`, "getPrototypeOf"],
      ["return `${process.env.HOME}`;", "process"],
    ];
    for (const [source, name] of cases) {
      const verdict = classifyCodeScript(source);
      expect(verdict.ok).toBe(false);
      if (!verdict.ok) expect(verdict.refusal).toContain(name);
    }
  });

  test("prose in strings/comments is not code", () => {
    expect(classifyCodeScript(`return await tool("GREP process");`).ok).toBe(true);
    expect(classifyCodeScript(`// never touch process or fetch here\nreturn 1;`).ok).toBe(true);
    expect(classifyCodeScript("return `count: ${1 + 2}`;").ok).toBe(true);
  });
});

describe("code-mode script execution", () => {
  test("parallel + chained calls; only script output returns, ledger names calls", async () => {
    const dir = tmpTracker.dir("ra-code-");
    const caller = okCaller({ "READ a.txt": "alpha ".repeat(200), "READ b.txt": "beta" });
    const result = await runCodeScript({ cwd: dir },
      `const [a, b] = await Promise.all([tool("READ a.txt"), tool("READ b.txt")]);
       return a.trim().split(" ").length + " alphas, " + b;`,
      caller);
    expect(result.ok).toBe(true);
    expect(result.output).toBe("200 alphas, beta");
    expect(result.output).not.toContain("alpha alpha"); // intermediate note stayed inside
    expect(result.ledger.map((e) => `${e.verb}:${e.status}`)).toEqual(["read:ok", "read:ok"]);
    expect(formatCodeModeNote(result)).toContain("[code-mode: 2 tool call(s): read:ok, read:ok]");
  });

  test("refused inner call throws by name; catchable; uncaught ends script with refusal", async () => {
    const dir = tmpTracker.dir("ra-code-");
    const caller: CodeToolCaller = async (text) =>
      text.startsWith("BASH")
        ? { done: false, note: "Error: hook 'nobash' blocked bash: frozen" }
        : { done: false, note: "fine" };
    const caught = await runCodeScript({ cwd: dir },
      `try { await tool("BASH rm x"); return "not reached"; }
       catch (e) { return "caught: " + e.message; }`,
      caller);
    expect(caught.ok).toBe(true);
    expect(caught.output).toContain("hook 'nobash' blocked bash");
    expect(caught.ledger[0]!.status).toBe("refused");

    const uncaught = await runCodeScript({ cwd: dir }, `return await tool("BASH rm x");`, caller);
    expect(uncaught.ok).toBe(false);
    expect(uncaught.refusal).toContain("hook 'nobash' blocked bash");
  });

  test("budgets: call cap, nested CODE, DONE, empty tool() all refused by name", async () => {
    const dir = tmpTracker.dir("ra-code-");
    const caller = okCaller({});
    const capped = await runCodeScript({ cwd: dir },
      `for (let i = 0; i < 5; i++) await tool("READ f" + i); return "done";`,
      caller, { maxCalls: 2 });
    expect(capped.ok).toBe(false);
    expect(capped.refusal).toContain("call budget exhausted (2");
    expect(capped.ledger.filter((e) => e.status === "ok").length).toBe(2);

    const nested = await runCodeScript({ cwd: dir }, `return await tool("CODE\\n\`\`\`js\\nreturn 1;\\n\`\`\`");`, caller);
    expect(nested.ok).toBe(false);
    expect(nested.refusal).toContain("nested CODE");

    const done = await runCodeScript({ cwd: dir }, `return await tool("DONE finished");`,
      async () => ({ done: true, note: "finished" }));
    expect(done.ok).toBe(false);
    expect(done.refusal).toContain("DONE inside a code script");

    const empty = await runCodeScript({ cwd: dir }, `return await tool("  ");`, caller);
    expect(empty.ok).toBe(false);
    expect(empty.refusal).toContain("empty text");
  });

  test("infinite loop killed at timeout, named; script error named", async () => {
    const dir = tmpTracker.dir("ra-code-");
    const hung = await runCodeScript({ cwd: dir }, `while (true) {}`, okCaller({}), { timeoutMs: 800 });
    expect(hung.ok).toBe(false);
    expect(hung.refusal).toContain("timed out after 800ms");
    const boom = await runCodeScript({ cwd: dir }, `throw new Error("kaboom");`, okCaller({}));
    expect(boom.ok).toBe(false);
    expect(boom.refusal).toContain("kaboom");
  });

  test("output capped and secret-redacted", async () => {
    const dir = tmpTracker.dir("ra-code-");
    const big = await runCodeScript({ cwd: dir }, `return "x".repeat(200000);`, okCaller({}));
    expect(big.ok).toBe(true);
    expect(big.output).toContain("output truncated");
    expect(big.output.length).toBeLessThan(40000);
    const secret = await runCodeScript({ cwd: dir },
      `return "key sk-${"a".repeat(24)} end";`, okCaller({}));
    expect(secret.output).not.toContain(`sk-${"a".repeat(24)}`);
  });
});

describe("code-mode through execToolBlock (per-call gating inside)", () => {
  const profile = resolveRunHarness("qwen3-coder:30b").profile;
  function fixture() {
    const dir = tmpTracker.dir("ra-code-agent-");
    const ctx = { cwd: dir, mutations: { count: 0 }, filesWritten: [] as string[] };
    const h = (hooks?: HookRuntime) => ({
      profile, repairState: newRepairRunState(), hooks,
      hookAgent: { role: "ptah", model: "qwen3-coder:30b" },
    });
    return { dir, ctx, h };
  }
  const code = (script: string) => `CODE\n\`\`\`js\n${script}\n\`\`\``;

  test("CODE reads real files via inner READ; malformed CODE refused by name", async () => {
    const { dir, ctx, h } = fixture();
    writeFileSync(join(dir, "a.txt"), "one\ntwo\nthree\n");
    const r = await execToolBlock(ctx,
      code(`const text = await tool("READ a.txt"); return ["one","two","three"].filter((w) => text.includes(w)).length + " lines";`),
      undefined, null, undefined, [], undefined, h());
    expect(r.note).toContain("3 lines");
    expect(r.note).toContain("[code-mode: 1 tool call(s): read:ok]");
    const bad = await execToolBlock(ctx, "CODE return 1;", undefined, null, undefined, [], undefined, h());
    expect(bad.note).toContain("CODE needs a fenced js script");
  });

  test("bash:deny config denies CODE; classifier refusal surfaces through the verb", async () => {
    const { ctx, h } = fixture();
    const denied = await execToolBlock(ctx, code(`return 1;`),
      { permission: { tool: { bash: "deny" } } } as never, null, undefined, [], undefined, h());
    expect(denied.note).toContain("not permitted");
    const classified = await execToolBlock(ctx, code(`return process.env.HOME;`),
      undefined, null, undefined, [], undefined, h());
    expect(classified.note).toContain("classifier review");
    expect(classified.note).toContain("'process'");
  });

  test("hook timeout inside script refuses by name, tool never runs", async () => {
    const { dir, ctx, h } = fixture();
    const marker = join(dir, "bash-ran");
    const slowHook = join(dir, "slow.ts");
    writeFileSync(slowHook, `await new Promise((r) => setTimeout(r, 10000));`);
    const def: HookDef = {
      name: "slowgate", event: "PreToolUse", matcher: "bash",
      command: ["bun", slowHook], timeoutMs: 400, blocking: true, source: "test",
    };
    const rt = new HookRuntime([def], { sessionId: "code-test", projectRoot: dir, auditPath: null });
    const r = await execToolBlock(ctx,
      code(`return await tool("BASH touch ${marker}");`),
      undefined, null, undefined, [], undefined, h(rt));
    expect(r.note.startsWith("Error:")).toBe(true);
    expect(r.note).toContain("slowgate");
    expect(r.note).toContain("timed out");
    expect(r.note).toContain("bash:refused");
    expect(existsSync(marker)).toBe(false);
  }, 20000);
});

describe("code-mode recorded-lane economy fixture", () => {
  test("same answer via script vs direct calls, fewer est tokens return to context", async () => {
    const dir = tmpTracker.dir("ra-code-bench-");
    // Recorded fixture: canned tool notes (no model, no live lane).
    const files = ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"];
    const notes: Record<string, string> = {};
    for (const [i, f] of files.entries()) {
      notes[`READ ${f}`] = `// ${f}\n${"export const x = 1; // filler line\n".repeat(60)}TODO marker ${i}\n`;
    }
    const caller = okCaller(notes);
    const script = `const texts = await Promise.all(${JSON.stringify(files)}.map((f) => tool("READ " + f)));
return texts.map((t, i) => ${JSON.stringify(files)}[i] + ": " + (t.includes("TODO") ? "has TODO" : "clean")).join("\\n");`;
    const result = await runCodeScript({ cwd: dir }, script, caller);
    expect(result.ok).toBe(true);

    // Direct-call counterfactual: every call text + full note returns.
    const directAnswer = files.map((f) => `${f}: ${notes[`READ ${f}`]!.includes("TODO") ? "has TODO" : "clean"}`).join("\n");
    expect(result.output).toBe(directAnswer); // zero success regression on the fixture
    const directTokens = files.reduce((sum, f) => sum + estTokens(`READ ${f}`) + estTokens(notes[`READ ${f}`]!), 0);
    const scriptTokens = estTokens(script) + estTokens(formatCodeModeNote(result));
    expect(scriptTokens).toBeLessThan(directTokens);
    // Recorded numbers for the ROADMAP proof (chars/4 estimates).
    console.log(`code-mode recorded fixture: direct=${directTokens} est tokens, script=${scriptTokens} est tokens, delta=${Math.round((1 - scriptTokens / directTokens) * 100)}% fewer`);
  });
});
