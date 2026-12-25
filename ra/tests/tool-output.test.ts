// tests/tool-output.test.ts — P6.4 error-visibility fidelity.
//
// Claude Code's ~10k head+tail cut loses middle build errors
// unrecoverably. RA's policy: head+tail budget + error lines always
// preserved + labelled cut + exact retrieval via OUTPUT <id> <range>.
// Proven pure + end-to-end against a scripted fake provider whose
// BASH output buries the error in the middle.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorPreservingTail, isErrorLine, shapeToolOutput, ToolOutputStore } from "../src/tool-output.ts";
import { runTaskAgent } from "../src/agent.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

function bigOutput(errorAt = 250, total = 500): string {
  const lines: string[] = [];
  for (let i = 1; i <= total; i++) {
    lines.push(i === errorAt ? `src/build.ts:42:7 error TS2304: Cannot find name 'pnpm'` : `compiling module ${i} ok ${"x".repeat(30)}`);
  }
  return lines.join("\n");
}

describe("shapeToolOutput", () => {
  test("under budget passes through untouched", () => {
    const store = new ToolOutputStore();
    const r = shapeToolOutput("short output", { headTailChars: 4000, errorContextLines: 2 }, store);
    expect(r.shaped).toBe(false);
    expect(r.text).toBe("short output");
    expect(store.size).toBe(0);
  });

  test("middle build error survives; cut is labelled with retrieval hint", () => {
    const store = new ToolOutputStore();
    const raw = bigOutput();
    const r = shapeToolOutput(raw, { headTailChars: 4000, errorContextLines: 2 }, store);
    expect(r.shaped).toBe(true);
    expect(r.text).toContain("error TS2304");
    expect(r.text).toContain("250|src/build.ts:42:7");
    expect(r.text).toContain("[preserved error lines]");
    expect(r.text).toContain(`OUTPUT ${r.id} <start>-<end>`);
    expect(r.text).toContain("of 500 omitted");
    expect(r.errorLinesKept).toBeGreaterThanOrEqual(1);
    // Head and tail present.
    expect(r.text).toContain("compiling module 1 ok");
    expect(r.text).toContain("compiling module 500 ok");
    // Middle non-error lines are gone.
    expect(r.text).not.toContain("compiling module 300 ok");
  });

  test("budget honoured (budget + marker allowance)", () => {
    const store = new ToolOutputStore();
    const r = shapeToolOutput(bigOutput(), { headTailChars: 4000, errorContextLines: 2 }, store);
    expect(r.text.length).toBeLessThanOrEqual(4600);
  });

  test("retrieval returns the exact omitted range", () => {
    const store = new ToolOutputStore();
    const raw = bigOutput();
    const r = shapeToolOutput(raw, { headTailChars: 4000, errorContextLines: 2 }, store);
    const got = store.get(r.id!, 248, 252)!;
    const expected = raw.split("\n").slice(247, 252).map((l, i) => `${248 + i}|${l}`).join("\n");
    expect(got).toBe(expected);
    expect(store.get("out-999")).toBeNull();
  });

  test("leading Error: stays first (status checks keep working)", () => {
    const store = new ToolOutputStore();
    const raw = `Error: build failed\n${bigOutput(400, 600)}`;
    const r = shapeToolOutput(raw, { headTailChars: 4000, errorContextLines: 1 }, store);
    expect(r.text.startsWith("Error: build failed")).toBe(true);
  });

  test("error context lines ride along", () => {
    const store = new ToolOutputStore();
    const r = shapeToolOutput(bigOutput(250, 500), { headTailChars: 4000, errorContextLines: 2 }, store);
    expect(r.text).toContain("248|compiling module 248");
    expect(r.text).toContain("252|compiling module 252");
  });
});

describe("isErrorLine", () => {
  test("classifies error signal, spares ordinary output", () => {
    expect(isErrorLine("src/x.ts:10:3 error TS1: boom")).toBe(true);
    expect(isErrorLine("Error: file not found: x")).toBe(true);
    expect(isErrorLine("    at runTask (agent.ts:100:5)")).toBe(true);
    expect(isErrorLine("(fail) some test")).toBe(true);
    expect(isErrorLine("compiling module 3 ok")).toBe(false);
    expect(isErrorLine("3 pass 0 fail")).toBe(false);
  });
});

describe("errorPreservingTail (Legion workers)", () => {
  test("early error rides along with the tail", () => {
    const text = ["line 1", "Error: first failure", ...Array.from({ length: 30 }, (_, i) => `line ${i + 3}`)].join("\n");
    const out = errorPreservingTail(text, 5);
    expect(out).toContain("[earlier error lines]");
    expect(out).toContain("2|Error: first failure");
    expect(out).toContain("line 32");
  });
});

// ------------------------------------------------------------ end-to-end

interface ChatBody { model?: string; messages?: Array<{ role: string; content: string }> }

function startOutputProvider() {
  const bodies: ChatBody[] = [];
  let step = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "claude-sonnet-5.5" }] });
      if (url.pathname === "/v1/chat/completions") {
        const body = (await req.json()) as ChatBody;
        bodies.push(body);
        const joined = (body.messages ?? []).map((m) => m.content).join("\n");
        step++;
        let content: string;
        if (step === 1) {
          content = "WRITE gen.py\n```\nfor i in range(1, 501):\n    print(f\"src/build.ts:42:7 error TS2304 boom\" if i == 250 else f\"compiling module {i} ok \" + \"x\" * 30)\n```";
        } else if (step === 2) {
          content = "BASH python3 gen.py";
        } else if (step === 3) {
          const id = joined.match(/\[RA tool-output (out-\d+):/)?.[1];
          content = id ? `OUTPUT ${id} 251-255` : "DONE no marker seen";
        } else {
          content = "DONE retrieved";
        }
        const payload = JSON.stringify({
          model: body.model,
          choices: [{ delta: { content } }],
          usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
        });
        return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://localhost:${server.port}/v1`, bodies };
}

describe("error visibility (fake provider, error buried mid-output)", () => {
  test("shaped result keeps the error; OUTPUT retrieves exact lines", async () => {
    const { server, url, bodies } = startOutputProvider();
    const cwd = mkdtempSync(join(tmpdir(), "ra-toolout-"));
    try {
      const config = {
        model: "fakelan/claude-sonnet-5.5",
        small_model: "fakelan/claude-sonnet-5.5",
        agent: { ptah: { model: "fakelan/claude-sonnet-5.5" } },
        provider: { fakelan: { options: { baseURL: url }, models: { "claude-sonnet-5.5": { context: 200_000 } } } },
        capability_router: { enabled: false },
        context: { adaptive: false },
      } as RaConfig;
      const result = await runTaskAgent("ptah", "Generate and run the build script", config, { cwd }, {}, 8);
      expect(result.output).toContain("retrieved");
      // The BASH result the model saw was shaped but kept the error.
      const afterBash = bodies[2]!;
      const joinedBash = (afterBash.messages ?? []).map((m) => m.content).join("\n");
      expect(joinedBash).toContain("error TS2304");
      expect(joinedBash).toContain("[RA tool-output out-");
      expect(joinedBash).not.toContain("compiling module 300 ok");
      // The OUTPUT retrieval returned exact lines 248-252.
      const afterOutput = bodies[3]!;
      const joinedOut = (afterOutput.messages ?? []).map((m) => m.content).join("\n");
      // BASH output carries 3 header lines, so module 250 sits at
      // stored line 253.
      expect(joinedOut).toContain("253|src/build.ts:42:7 error TS2304 boom");
      expect(joinedOut).toContain("251|compiling module 248 ok");
      expect(joinedOut).toContain("255|compiling module 252 ok");
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("W1-m tool-output entry bounds", () => {
  test("junk shapes degrade, never throw; NaN caps cannot unbound the store", () => {
    expect(isErrorLine(null as never)).toBe(false);
    expect(shapeToolOutput(null as never, null as never, null as never).text).toBe("");
    const big = `error boom\n${"y\n".repeat(6000)}`;
    const nanBudget = shapeToolOutput(big, { headTailChars: NaN, errorContextLines: NaN }, new ToolOutputStore());
    expect(nanBudget.shaped).toBe(true);
    expect(nanBudget.text.length).toBeLessThanOrEqual(10_600);
    const noStore = shapeToolOutput(big, { headTailChars: 100, errorContextLines: 1 }, null as never);
    expect(noStore.id).toBeUndefined();
    expect(noStore.text).toContain("not stored");
    expect(noStore.text).not.toContain("OUTPUT undefined");
    const store = new ToolOutputStore({ maxEntries: NaN, maxTotalChars: NaN });
    for (let i = 0; i < 200; i++) store.put("z".repeat(1000));
    expect(store.size).toBe(64);
    expect(new ToolOutputStore(null as never).put(null as never)).toBe("out-1");
    const s2 = new ToolOutputStore();
    const id = s2.put("a\nb\nc");
    expect(s2.get(id, NaN, NaN)).toBe("1|a\n2|b\n3|c");
  });
  test("tail caps honoured for junk numbers; lines=0 keeps no tail lines", () => {
    expect(errorPreservingTail(null as never)).toBe("");
    const many = `error first\n${"y\n".repeat(100)}`;
    expect(errorPreservingTail(many, NaN, NaN).length).toBeLessThanOrEqual(4000);
    expect(errorPreservingTail(many, -1, -5).length).toBeLessThanOrEqual(64);
    const zero = errorPreservingTail(many, 0, 4000);
    expect(zero).toContain("error first");
    expect(zero.split("\n").length).toBeLessThanOrEqual(4);
  });
});
