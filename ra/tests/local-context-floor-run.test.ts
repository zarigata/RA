// tests/local-context-floor-run.test.ts — local-lane context floor at
// agent bind (ROADMAP 2026-12-09): a local model serving below the
// required window is refused BY NAME before any chat call, a 64k serve
// binds, an unannotated serve warns-unknown and binds — and the served
// context + verdict land in the run record (result.context) either way.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTaskAgent } from "../src/agent.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

function startFakeLocal(annotation: Record<string, unknown>) {
  const bodies: Array<Record<string, unknown>> = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") {
        return Response.json({ data: [{ id: "tiny", ...annotation }] });
      }
      if (url.pathname === "/v1/chat/completions") {
        bodies.push((await req.json()) as Record<string, unknown>);
        const payload = JSON.stringify({
          model: "tiny",
          choices: [{ delta: { content: "DONE floor test finished" } }],
          usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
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

function config(url: string): RaConfig {
  return {
    model: "fakelan/tiny",
    small_model: "fakelan/tiny",
    agent: { thoth: { model: "fakelan/tiny" } },
    provider: { fakelan: { options: { baseURL: url }, models: { tiny: { context: 131072 } } } },
    capability_router: { enabled: false },
    context: { adaptive: true, resume_limit: 0 },
  } as RaConfig;
}

async function run(annotation: Record<string, unknown>) {
  const { server, url, bodies } = startFakeLocal(annotation);
  const cwd = mkdtempSync(join(tmpdir(), "ra-floor-"));
  try {
    const result = await runTaskAgent("thoth", "Summarize the notes", config(url), { cwd }, {}, 4);
    return { result, bodies };
  } finally {
    server.stop(true);
    rmSync(cwd, { recursive: true, force: true });
  }
}

describe("local context floor at agent bind", () => {
  test("4k served: refused by name before any chat call, record carries served + verdict", async () => {
    const { result, bodies } = await run({ max_context_length: 4096 });
    expect(bodies.length).toBe(0);
    expect(result.output).toContain("local context floor refusal");
    expect(result.output).toContain("tiny");
    expect(result.output).toContain("4096");
    expect(result.context?.servedContextTokens).toBe(4096);
    expect(result.context?.servedContextSource).toBe("openai-models");
    expect(result.context?.localFloorVerdict).toBe("refuse");
    expect(result.context?.localFloorReason).toContain("65536");
  });

  test("64k served: binds, run completes, record carries served context", async () => {
    const { result, bodies } = await run({ max_context_length: 65536 });
    expect(bodies.length).toBeGreaterThan(0);
    expect(result.output).toContain("floor test finished");
    expect(result.context?.servedContextTokens).toBe(65536);
    expect(result.context?.localFloorVerdict).toBe("bind");
  });

  test("unannotated served: warn-unknown binds, never recorded as verified", async () => {
    const { result, bodies } = await run({});
    expect(bodies.length).toBeGreaterThan(0);
    expect(result.output).toContain("floor test finished");
    expect(result.context?.servedContextTokens).toBeNull();
    expect(result.context?.localFloorVerdict).toBe("warn-unknown");
    expect(result.context?.localFloorReason).toContain("unknown");
  });
});
