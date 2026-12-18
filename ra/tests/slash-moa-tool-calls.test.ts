// tests/slash-moa-tool-calls.test.ts — P11.2 residual (2026-12-18):
// slash-command-internal tools and MoA-step calls record executed
// tool calls like Board/chat/workflow turns already do. Scripted
// fake provider + injected seams only — no model, no paid API.
// Honest absences pinned: /help, recorded MoA lane and plain cards
// record none; nothing is invented.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { dispatchCommand, expandPreExec } from "../src/commands/index.ts";
import { runLayeredMoa } from "../src/moa/layers.ts";
import { defineWorkflow, runWorkflow } from "../src/workflows/index.ts";
import { startSwarm } from "../src/swarm.ts";
import { toolCallsFromError, type CollectedToolCall } from "../src/run-events.ts";
import { appendMessage, type Session } from "../src/server/session.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

const SECRET = "sk-" + "a1b2c3d4".repeat(4);

function startFake(script: string[]) {
  let n = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "tiny" }] });
      if (url.pathname === "/v1/chat/completions") {
        await req.json();
        const step = script[Math.min(n, script.length - 1)]!;
        n++;
        const payload = JSON.stringify({ model: "tiny", choices: [{ delta: { content: step } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
        return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://localhost:${server.port}/v1` };
}
const cfg = (url: string): RaConfig => ({
  model: "fakelan/tiny", small_model: "fakelan/tiny",
  provider: { fakelan: { options: { baseURL: url }, models: { tiny: { context: 8192 } } } },
  capability_router: { enabled: false },
} as RaConfig);

function slashCtx(cwd: string, config: RaConfig) {
  const replies: Array<{ text: string; toolCalls?: CollectedToolCall[] }> = [];
  const session: Session = { id: cwd, cwd, messages: [], simpleMode: false, created: 1 };
  const ctx = {
    config,
    session,
    plugins: { emit: async () => {} },
    ctx: { cwd, filesWritten: [] },
    reply: (text: string, toolCalls?: CollectedToolCall[]) => {
      replies.push({ text, toolCalls });
      appendMessage(session, "assistant", text, { model: config.model, ...(toolCalls?.length ? { toolCalls } : {}) });
    },
  };
  return { ctx: ctx as never, replies, session };
}

describe("MoA card tool-call recording (injected seam)", () => {
  test("card stamps sanitized calls, secret redacted, hostile dropped; plain card none", async () => {
    const boardRoot = tmpTracker.dir("ra-moa-tc-board-");
    const result = await runLayeredMoa("goal", { model: "m1", small_model: "m1" } as RaConfig, { cwd: process.cwd() }, {
      models: ["m1", "m2"], layers: 1, boardName: "tc", boardRoot,
      synthesize: async () => "synth",
      runAgent: async (role, _task, c) => {
        const model = c.agent?.[role]?.model ?? "m1";
        if (model === "m2") return { role, model, output: "plain proposal src/x.ts" };
        return {
          role, model, output: "proposal src/x.ts",
          toolCalls: [
            { tool: "read", status: "done" as const, observation: `key is ${SECRET}` },
            { tool: "BAD TOOL!", status: "done" as const },
            "garbage",
          ] as never,
        };
      },
    });
    const withCalls = result.results.find((r) => r.model === "m1")!;
    expect(withCalls.toolCalls).toHaveLength(1);
    expect(withCalls.toolCalls![0]!.tool).toBe("read");
    expect(withCalls.toolCalls![0]!.observation).not.toContain(SECRET);
    expect(result.results.find((r) => r.model === "m2")!.toolCalls).toBeUndefined();
  });

  test("failed card salvages error-carried calls", async () => {
    const boardRoot = tmpTracker.dir("ra-moa-tc-board2-");
    const result = await runLayeredMoa("goal", { model: "m1", small_model: "m1" } as RaConfig, { cwd: process.cwd() }, {
      models: ["m1"], layers: 1, boardName: "tc2", boardRoot,
      synthesize: async () => "synth",
      runAgent: async () => {
        const e = new Error("provider down") as Error & { toolCalls?: unknown };
        e.toolCalls = [{ tool: "grep", status: "done", observation: "needle" }];
        throw e;
      },
    });
    expect(result.results[0]!.status).toBe("failed");
    expect(result.results[0]!.toolCalls).toEqual([{ tool: "grep", status: "done", observation: "needle" }]);
  });

  test("workflow MoA step recorded lane records none (honest absence)", async () => {
    const cwd = tmpTracker.dir("ra-moa-tc-wf-");
    const runs = tmpTracker.dir("ra-moa-tc-runs-");
    const def = defineWorkflow({
      name: "moa-calls-wf", description: "moa calls", budgetTokens: 100_000,
      steps: [{ kind: "moa", id: "mix", prompt: "weigh it", budgetTokens: 5_000 }],
    });
    const record = await runWorkflow(def, { cwd, inputs: {}, runsDir: runs });
    const out = record.steps.find((o) => o.stepId === "mix")!;
    expect(out.status).toBe("done");
    expect(out.toolCalls).toBeUndefined();
  });
});

describe("slash-command tool-call recording (fake provider)", () => {
  test("/review agent READ records on the session turn; DONE does not", async () => {
    const cwd = tmpTracker.dir("ra-slash-tc-");
    writeFileSync(join(cwd, "note.txt"), "hello from note\n");
    const { server, url } = startFake(["READ note.txt", "DONE The note says hello."]);
    try {
      const { ctx, session } = slashCtx(cwd, cfg(url));
      await dispatchCommand("/review the note", ctx);
      const stamped = session.messages.filter((m) => m.toolCalls?.length);
      expect(stamped).toHaveLength(1);
      expect(stamped[0]!.toolCalls![0]!.tool).toBe("read");
      expect(stamped[0]!.toolCalls![0]!.observation).toContain("hello from note");
    } finally { server.stop(true); }
  });

  test("/ls records list (error shape too); /help records nothing", async () => {
    const cwd = tmpTracker.dir("ra-slash-ls-");
    writeFileSync(join(cwd, "a.txt"), "a\n");
    const { ctx, replies } = slashCtx(cwd, cfg("http://127.0.0.1:1/v1"));
    await dispatchCommand("/ls", ctx);
    expect(replies.at(-1)!.toolCalls).toEqual([
      expect.objectContaining({ tool: "list", status: "done" }),
    ]);
    await dispatchCommand("/ls missing-dir-xyz", ctx);
    expect(replies.at(-1)!.toolCalls![0]).toMatchObject({ tool: "list", status: "error" });
    await dispatchCommand("/help", ctx);
    expect(replies.at(-1)!.toolCalls).toBeUndefined();
  });

  test("custom command pre-exec bash + agent calls merge, secret redacted pre-persist", async () => {
    const cwd = tmpTracker.dir("ra-slash-custom-");
    mkdirSync(join(cwd, ".ra", "commands"), { recursive: true });
    writeFileSync(join(cwd, ".ra", "commands", "peek.md"),
      `---\nname: peek\ndescription: peek\n---\nContext: !\`echo token=${SECRET}\`\nSummarize it.`);
    const { server, url } = startFake(["DONE summarized"]);
    try {
      const { ctx, session } = slashCtx(cwd, cfg(url));
      await dispatchCommand("/peek", ctx);
      const stamped = session.messages.filter((m) => m.toolCalls?.length);
      expect(stamped).toHaveLength(1);
      expect(stamped[0]!.toolCalls![0]).toMatchObject({ tool: "bash", status: "done" });
      expect(JSON.stringify(session.messages)).not.toContain(SECRET);
    } finally { server.stop(true); }
  });

  test("expandPreExec records failed shell as error call", async () => {
    const cwd = tmpTracker.dir("ra-preexec-");
    const calls: CollectedToolCall[] = [];
    const out = await expandPreExec("x !`exit 3` y", cwd, 10_000, calls);
    expect(out).toContain("x");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.tool).toBe("bash");
  });
});

describe("swarm + error salvage shapes", () => {
  test("swarm manifest stamps sanitized calls; secret never persists", async () => {
    const repo = tmpTracker.dir("ra-swarm-tc-");
    const git = (...args: string[]) => spawnSync("git", args, { cwd: repo, encoding: "utf-8" });
    git("init", "-q"); git("config", "user.email", "t@t.t"); git("config", "user.name", "t");
    writeFileSync(join(repo, "seed.txt"), "seed\n");
    git("add", "-A"); git("commit", "-qm", "seed");
    const manifest = await startSwarm({
      repo,
      runAgent: async (worktree) => {
        writeFileSync(join(worktree, "out.txt"), "out\n");
        return {
          output: "did it", model: "fake",
          toolCalls: [{ tool: "write", status: "done" as const, observation: `wrote with ${SECRET}` }],
        };
      },
    }, [{ id: "t1", prompt: "write out.txt" }]);
    expect(manifest.results[0]!.ok).toBe(true);
    expect(manifest.results[0]!.toolCalls).toHaveLength(1);
    expect(JSON.stringify(manifest)).not.toContain(SECRET);
  });

  test("toolCallsFromError: hostile shapes drop, empty is undefined", () => {
    expect(toolCallsFromError(new Error("x"))).toBeUndefined();
    expect(toolCallsFromError(null)).toBeUndefined();
    const e = new Error("x") as Error & { toolCalls?: unknown };
    e.toolCalls = [{ tool: "read", status: "done", observation: SECRET }, { nope: 1 }, 42];
    const salvaged = toolCallsFromError(e)!;
    expect(salvaged).toHaveLength(1);
    expect(salvaged[0]!.observation).not.toContain(SECRET);
  });

  test("wiring pins: moa step + slash moa/team aggregate stamps present", () => {
    const runner = readFileSync(join(import.meta.dir, "..", "src", "workflows", "runner.ts"), "utf-8");
    expect(runner).toContain("result.results.flatMap((r) => r.toolCalls ?? [])");
    const commands = readFileSync(join(import.meta.dir, "..", "src", "commands", "index.ts"), "utf-8");
    expect(commands).toContain("layered.results.flatMap((r) => r.toolCalls ?? [])");
    expect(commands).toContain("team.results.flatMap((r) => r.toolCalls ?? [])");
  });
});
