// tests/compaction-policy.test.ts — P11.3 residual: live enforcement
// of the compaction-policy ablation variable. Pure units for
// resolveCompactionPolicy / pruneToolOutputs, plus the full agent
// loop against a scripted fake provider (recorded/mocked lane only,
// no live model): default summary-compacts as before, "none" never
// compacts but the critical-pressure checkpoint still fires, "prune"
// prunes old tool outputs at the same triggers with no summary call,
// hostile values are refused by name before any model call.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTaskAgent } from "../src/agent.ts";
import {
  PRUNE_MIN_TOOL_RESULT_CHARS,
  pruneToolOutputs,
  resolveCompactionPolicy,
  type CompactionMessage,
} from "../src/compaction.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

// ---- pure: policy resolution ----

describe("resolveCompactionPolicy", () => {
  test("unset is the auto-threshold default; known kinds pass through", () => {
    expect(resolveCompactionPolicy(undefined)).toBe("auto-threshold");
    expect(resolveCompactionPolicy("auto-threshold")).toBe("auto-threshold");
    expect(resolveCompactionPolicy("none")).toBe("none");
    expect(resolveCompactionPolicy("prune")).toBe("prune");
  });

  test("hostile/mistyped values are refused by name, never coerced", () => {
    for (const bad of ["banana", "NONE", "", null, 0, true, {}, ["none"]]) {
      expect(() => resolveCompactionPolicy(bad)).toThrow(/Invalid compactionPolicy/);
    }
    expect(() => resolveCompactionPolicy("banana")).toThrow(/banana/);
    expect(() => resolveCompactionPolicy("banana")).toThrow(/auto-threshold.*none.*prune/);
  });
});

// ---- pure: prune ----

const BIG = "x".repeat(PRUNE_MIN_TOOL_RESULT_CHARS + 500);
function history(): CompactionMessage[] {
  return [
    { role: "system", content: "SYS" },
    { role: "user", content: "Task: the original objective" },
    { role: "assistant", content: "READ big.txt" },
    { role: "user", content: `Tool result:\nfile big.txt contents ${BIG}\nContinue your assigned role.` },
    { role: "assistant", content: "noted, deciding next" },
    { role: "user", content: "a real user instruction, never pruned " + BIG },
    { role: "user", content: `Tool result:\nError: small failure` },
    { role: "assistant", content: "tail assistant one" },
    { role: "user", content: `Tool result:\nrecent ${BIG}` },
    { role: "assistant", content: "tail assistant two" },
  ];
}

describe("pruneToolOutputs", () => {
  test("prunes old middle tool outputs; head, tail, and turns verbatim", () => {
    const msgs = history();
    const r = pruneToolOutputs(msgs, { verbatimTail: 3 })!;
    expect(r).not.toBeNull();
    expect(r.pruned).toBe(1);
    expect(r.charsRemoved).toBeGreaterThan(PRUNE_MIN_TOOL_RESULT_CHARS);
    // Head anchor + verbatim tail byte-for-byte.
    expect(r.messages[0]).toEqual(msgs[0]);
    expect(r.messages[1]).toEqual(msgs[1]);
    expect(r.messages.slice(-3)).toEqual(msgs.slice(-3));
    // Assistant + real user turns in the middle untouched wholesale.
    expect(r.messages[2]).toEqual(msgs[2]);
    expect(r.messages[4]).toEqual(msgs[4]);
    expect(r.messages[5]).toEqual(msgs[5]);
    // Small tool result (error) preserved.
    expect(r.messages[6]).toEqual(msgs[6]);
    // Pruned body: honest marker, identity first line, suffix kept.
    const pruned = r.messages[3]!.content;
    expect(pruned).toContain('[pruned by compaction policy "prune"');
    expect(pruned).toContain("chars of old tool output removed");
    expect(pruned).toContain("began: file big.txt contents");
    expect(pruned).toContain("Continue your assigned role.");
    expect(pruned).not.toContain(BIG);
    // Input never mutated.
    expect(msgs[3]!.content).toContain(BIG);
  });

  test("idempotent: a second pass finds nothing to prune", () => {
    const once = pruneToolOutputs(history(), { verbatimTail: 3 })!;
    expect(pruneToolOutputs(once.messages, { verbatimTail: 3 })).toBeNull();
  });

  test("empty / tiny / tool-free histories return null", () => {
    expect(pruneToolOutputs([], { verbatimTail: 6 })).toBeNull();
    expect(pruneToolOutputs([{ role: "system", content: "s" }], { verbatimTail: 6 })).toBeNull();
    const hugeTurns: CompactionMessage[] = [
      { role: "system", content: "s" },
      { role: "user", content: "task" },
      { role: "assistant", content: BIG.repeat(20) },
      { role: "user", content: BIG.repeat(20) },
      { role: "assistant", content: "a" },
      { role: "user", content: "u" },
      { role: "assistant", content: "b" },
    ];
    // Huge non-tool turns are NOT pruned — prune is not a summary.
    expect(pruneToolOutputs(hugeTurns, { verbatimTail: 2 })).toBeNull();
  });

  test("verbatimTail floor is 2 even when 0/negative is passed", () => {
    const msgs = history();
    const r = pruneToolOutputs(msgs, { verbatimTail: 0 })!;
    // Last two messages stay verbatim; the recent big tool result at
    // index 8 is inside that floor and must survive.
    expect(r.messages[8]).toEqual(msgs[8]);
    expect(r.messages[9]).toEqual(msgs[9]);
  });
});

// ---- full loop against a scripted fake provider ----

interface ChatBody { messages?: Array<{ role: string; content: string }> }

function startFake(script: string[]) {
  const bodies: ChatBody[] = [];
  let n = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "tiny" }] });
      if (url.pathname === "/v1/chat/completions") {
        bodies.push((await req.json()) as ChatBody);
        const step = script[Math.min(n, script.length - 1)]!;
        n++;
        const payload = JSON.stringify({
          model: "tiny",
          choices: [{ delta: { content: step } }],
          usage: { prompt_tokens: 800, completion_tokens: 100, total_tokens: 900 },
        });
        return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://localhost:${server.port}/v1`, bodies };
}

function config(url: string, adaptive: boolean): RaConfig {
  return {
    model: "fakelan/tiny",
    small_model: "fakelan/tiny",
    agent: { thoth: { model: "fakelan/tiny" } },
    provider: { fakelan: { options: { baseURL: url }, models: { tiny: { context: 8192 } } } },
    capability_router: { enabled: false },
    context: { adaptive, resume_limit: 2, low_watermark: 0.5, critical_watermark: 0.8 },
  } as RaConfig;
}

/** Seeded history: big old tool outputs in the middle, small tail. */
function seededHistory(toolChars: number) {
  const body = "y".repeat(toolChars);
  const msgs: Array<{ role: "user" | "assistant"; content: string }> = [
    { role: "user", content: "earlier task anchor" },
  ];
  for (let k = 0; k < 3; k++) {
    msgs.push({ role: "assistant", content: `READ file-${k}.txt` });
    msgs.push({ role: "user", content: `Tool result:\nfile-${k} ${body}\nContinue your assigned role.` });
  }
  for (let k = 0; k < 6; k++) {
    msgs.push({ role: k % 2 ? "user" : "assistant", content: `tail turn ${k} keep verbatim` });
  }
  return msgs;
}

const OBJECTIVE = "Summarize the migration notes precisely";

describe("agent loop compaction policy (fake provider)", () => {
  test("legacy default: summary-compacts at the fixed threshold as before", async () => {
    const { server, url, bodies } = startFake(["## Intent\nfolded summary", "DONE finished"]);
    const cwd = mkdtempSync(join(tmpdir(), "ra-policy-"));
    try {
      const result = await runTaskAgent("thoth", OBJECTIVE, config(url, false),
        { cwd, history: seededHistory(22_000) }, {}, { maxSteps: 4 });
      expect(result.output).toContain("finished");
      expect(bodies.length).toBe(2); // summarizer call + main call
      expect(bodies[0]!.messages!.map((m) => m.content).join("\n")).toContain("Conversation span to summarize");
      const main = bodies[1]!.messages!.map((m) => m.content).join("\n");
      expect(main).toContain("Earlier conversation compacted");
      expect(main).not.toContain("y".repeat(5_000));
      expect(result.context?.compactions).toBe(1);
      expect(result.context?.compactionPolicy).toBeUndefined(); // default record unchanged
      expect(result.context?.prunes).toBeUndefined();
    } finally { server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("legacy none: no compaction call, history sent verbatim", async () => {
    const { server, url, bodies } = startFake(["DONE finished"]);
    const cwd = mkdtempSync(join(tmpdir(), "ra-policy-"));
    try {
      const result = await runTaskAgent("thoth", OBJECTIVE, config(url, false),
        { cwd, history: seededHistory(22_000) }, {}, { maxSteps: 4, compactionPolicy: "none" });
      expect(result.output).toContain("finished");
      expect(bodies.length).toBe(1); // main call only — no summarizer
      const main = bodies[0]!.messages!.map((m) => m.content).join("\n");
      expect(main).toContain("y".repeat(5_000)); // old tool output intact
      expect(main).not.toContain("Earlier conversation compacted");
      expect(result.context?.compactions).toBe(0);
      expect(result.context?.compactionPolicy).toBe("none");
    } finally { server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("legacy prune: tool outputs pruned at the trigger, no summary call", async () => {
    const { server, url, bodies } = startFake(["DONE finished"]);
    const cwd = mkdtempSync(join(tmpdir(), "ra-policy-"));
    try {
      const result = await runTaskAgent("thoth", OBJECTIVE, config(url, false),
        { cwd, history: seededHistory(22_000) }, {}, { maxSteps: 4, compactionPolicy: "prune" });
      expect(result.output).toContain("finished");
      expect(bodies.length).toBe(1); // no summarizer call
      const main = bodies[0]!.messages!.map((m) => m.content).join("\n");
      expect(main).toContain('[pruned by compaction policy "prune"');
      expect(main).not.toContain("y".repeat(5_000));
      expect(main).not.toContain("Earlier conversation compacted");
      expect(main).toContain("tail turn 5 keep verbatim");
      expect(main).toContain("earlier task anchor");
      expect(result.context?.compactions).toBe(0);
      expect(result.context?.prunes).toBe(1);
      expect(result.context?.compactionPolicy).toBe("prune");
    } finally { server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("adaptive prune: prunes at the profile threshold, run proceeds", async () => {
    const { server, url, bodies } = startFake(["DONE finished"]);
    const cwd = mkdtempSync(join(tmpdir(), "ra-policy-"));
    try {
      const result = await runTaskAgent("thoth", OBJECTIVE, config(url, true),
        { cwd, history: seededHistory(8_000) }, {}, { maxSteps: 4, compactionPolicy: "prune" });
      expect(result.output).toContain("finished");
      expect(bodies.length).toBe(1);
      const main = bodies[0]!.messages!.map((m) => m.content).join("\n");
      expect(main).toContain('[pruned by compaction policy "prune"');
      expect(main).not.toContain("y".repeat(5_000));
      expect(result.context?.prunes).toBe(1);
      expect(result.context?.compactions).toBe(0);
      expect(result.context?.resumes).toBe(0);
    } finally { server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("adaptive none: never compacts, critical checkpoint still fires", async () => {
    // ~31k chars of padding pushes the 8k window past critical; with
    // compaction disabled the run must checkpoint + resume (the
    // low-context safety), never silently overflow.
    const padding = "lorem ipsum dolor sit amet consetetur sadipscing elitr sed diam ".repeat(460);
    const { server, url, bodies } = startFake([
      `${padding}\nREAD definitely-missing-notes.txt`,
      "DONE continued and finished",
    ]);
    const cwd = mkdtempSync(join(tmpdir(), "ra-policy-"));
    try {
      const result = await runTaskAgent("thoth", OBJECTIVE, config(url, true),
        { cwd }, {}, { maxSteps: 8, compactionPolicy: "none" });
      expect(result.output).toContain("continued and finished");
      expect(result.context?.resumes).toBe(1); // checkpoint fired
      expect(result.context?.compactions).toBe(0);
      expect(result.context?.compactionPolicy).toBe("none");
      const cont = bodies[1]!.messages!.map((m) => m.content).join("\n");
      expect(cont).toContain("CONTINUATION 1/2");
      expect(cont).toContain(OBJECTIVE);
    } finally { server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("hostile policy value refused by name before any model call", async () => {
    const { server, url, bodies } = startFake(["DONE never"]);
    const cwd = mkdtempSync(join(tmpdir(), "ra-policy-"));
    try {
      await expect(runTaskAgent("thoth", OBJECTIVE, config(url, true),
        { cwd }, {}, { maxSteps: 4, compactionPolicy: "banana" as never }))
        .rejects.toThrow(/Invalid compactionPolicy.*banana/);
      expect(bodies.length).toBe(0);
    } finally { server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });
});
