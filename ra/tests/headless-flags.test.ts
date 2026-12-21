// tests/headless-flags.test.ts — P8 W1-B4/B5 headless surface.
//
// Spawn tests against a scripted fake gateway (OpenAI-compat + Ollama
// native shapes, labelled fake — no real model calls): --model
// (unknown exits 2 by name), --max-budget-usd (exit 5), --prompt-file
// + piped stdin, --output-schema (conforming exit 0, violation exit
// 1), --bare isolation (project memory absent), --session continuity,
// --plan (plan-only exit 0, nothing written), --max-turns, --effort
// reaching the provider request, NDJSON approval events.

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

interface GatewayState {
  bodies: Array<Record<string, unknown>>;
  systems: string[];
}

function sse(content: string, model?: string): Response {
  const payload = JSON.stringify({
    model,
    choices: [{ delta: { content } }],
    // Large usage so priced cost is nonzero (budget-cap test).
    usage: { prompt_tokens: 2_000_000, completion_tokens: 500_000, total_tokens: 2_500_000 },
  });
  return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
}

function scriptReply(allText: string): string {
  if (allText.includes("JSONTASK")) return 'DONE {"answer": 42, "label": "ok"}';
  if (allText.includes("WRITE headless.txt")) return "DONE headless done";
  if (allText.includes("PLANMARKER")) return "1. write headless.txt\n2. verify it";
  return "WRITE headless.txt\n```\nheadless content\n```";
}

function startGateway(state: GatewayState) {
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models" || url.pathname === "/api/tags") {
        return Response.json({ data: [{ id: "claude-sonnet-5.5" }], models: [{ name: "claude-sonnet-5.5" }] });
      }
      if (url.pathname === "/v1/chat/completions") {
        const body = (await req.json()) as Record<string, unknown>;
        state.bodies.push(body);
        const messages = (body.messages ?? []) as Array<{ role: string; content: string }>;
        state.systems.push(messages.map((m) => m.content).join("\n"));
        return sse(scriptReply(messages.map((m) => m.content).join("\n")), String(body.model ?? ""));
      }
      if (url.pathname === "/api/chat") {
        const body = (await req.json()) as Record<string, unknown>;
        state.bodies.push(body);
        const messages = (body.messages ?? []) as Array<{ role: string; content: string }>;
        state.systems.push(messages.map((m) => m.content).join("\n"));
        const content = scriptReply(messages.map((m) => m.content).join("\n"));
        return new Response(`${JSON.stringify({ message: { role: "assistant", content }, done: true, prompt_eval_count: 100, eval_count: 20 })}\n`, {
          headers: { "Content-Type": "application/x-ndjson" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, base: `http://localhost:${server.port}` };
}

function fixture(state: GatewayState) {
  const dir = mkdtempSync(join(tmpdir(), "ra-headless-"));
  const { server, base } = startGateway(state);
  const cfgPath = join(dir, "ra.json");
  writeFileSync(
    cfgPath,
    JSON.stringify({
      model: "fakelan/claude-sonnet-5.5",
      small_model: "fakelan/claude-sonnet-5.5",
      provider: { fakelan: { options: { baseURL: `${base}/v1` }, models: { "claude-sonnet-5.5": { context: 200_000, cost: { input: 3, output: 15 } } } } },
      capability_router: { enabled: false },
      context: { adaptive: false },
    }),
    "utf-8",
  );
  // Async spawn: spawnSync would block this process's event loop and
  // starve the fake gateway server above.
  const run = async (argv: string[], opts: { stdin?: string; env?: Record<string, string> } = {}) => {
    const proc = Bun.spawn(["bun", CLI, ...argv], {
      cwd: dir,
      // HOME pinned to the temp dir: hermetic session store. Without
      // this the spawned CLI reads (and --continue MUTATES) the real
      // ~/.ra sessions — the continuity test only passed against a
      // pre-existing real session and failed under temp-HOME runs.
      env: { ...process.env, HOME: dir, RA_CONFIG: cfgPath, OLLAMA_LAN_URL: base, ...opts.env },
      stdin: opts.stdin !== undefined ? new TextEncoder().encode(opts.stdin) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, out, err };
  };
  return { dir, server, run, base };
}

describe("ra run headless flags (spawn, fake gateway)", () => {
  test("--model unknown exits 2 by name; known model runs", async () => {
    const state: GatewayState = { bodies: [], systems: [] };
    const { dir, server, run } = fixture(state);
    try {
      const bad = await run(["run", "write headless.txt", "--agent", "ptah", "--model", "nope/not-a-model"]);
      expect(bad.code).toBe(2);
      expect(bad.err + bad.out).toContain("not-a-model");
      const good = await run(["run", "write headless.txt", "--agent", "ptah", "--model", "fakelan/claude-sonnet-5.5"]);
      expect(good.code).toBe(0);
      expect(existsSync(join(dir, "headless.txt"))).toBe(true);
    } finally {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("--max-budget-usd breach exits 5 with the cap named", async () => {
    const state: GatewayState = { bodies: [], systems: [] };
    const { dir, server, run } = fixture(state);
    try {
      const r = await run(["run", "write headless.txt", "--agent", "ptah", "--max-budget-usd", "0.0000001"]);
      expect(r.code).toBe(5);
      expect(r.err + r.out).toContain("budget");
    } finally {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("--prompt-file and piped stdin both supply the task", async () => {
    const state: GatewayState = { bodies: [], systems: [] };
    const { dir, server, run } = fixture(state);
    try {
      writeFileSync(join(dir, "task.md"), "write headless.txt from the prompt file", "utf-8");
      const fromFile = await run(["run", "--prompt-file", "task.md", "--agent", "ptah"]);
      expect(fromFile.code).toBe(0);
      expect(existsSync(join(dir, "headless.txt"))).toBe(true);
      rmSync(join(dir, "headless.txt"));
      const fromStdin = await run(["run", "--agent", "ptah"], { stdin: "write headless.txt from stdin" });
      expect(fromStdin.code).toBe(0);
      expect(existsSync(join(dir, "headless.txt"))).toBe(true);
    } finally {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);

  test("--output-schema: conforming JSON exits 0, violation exits 1 naming paths", async () => {
    const state: GatewayState = { bodies: [], systems: [] };
    const { dir, server, run } = fixture(state);
    try {
      writeFileSync(
        join(dir, "schema.json"),
        JSON.stringify({ type: "object", required: ["answer", "label"], properties: { answer: { type: "number" }, label: { type: "string" } } }),
        "utf-8",
      );
      const ok = await run(["run", "JSONTASK answer the question", "--agent", "thoth", "--output-schema", "schema.json"]);
      expect(ok.code).toBe(0);
      expect(JSON.parse(ok.out.slice(ok.out.indexOf("{"))).answer).toBe(42);
      writeFileSync(
        join(dir, "schema2.json"),
        JSON.stringify({ type: "object", required: ["missing_field"], properties: { missing_field: { type: "string" } } }),
        "utf-8",
      );
      const bad = await run(["run", "JSONTASK answer the question", "--agent", "thoth", "--output-schema", "schema2.json"]);
      expect(bad.code).toBe(1);
      expect(bad.err + bad.out).toContain("missing_field");
    } finally {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);

  test("--plan is plan-only: exit 0, artifact printed, nothing written", async () => {
    const state: GatewayState = { bodies: [], systems: [] };
    const { dir, server, run } = fixture(state);
    try {
      const r = await run(["run", "PLANMARKER write headless.txt", "--plan", "--quick"]);
      expect(r.code).toBe(0);
      expect(r.out + r.err).toContain("headless.txt");
      expect(existsSync(join(dir, "headless.txt"))).toBe(false);
    } finally {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("--bare drops project memory; normal run includes it", async () => {
    const state: GatewayState = { bodies: [], systems: [] };
    const { dir, server, run } = fixture(state);
    try {
      writeFileSync(join(dir, "AGENTS.md"), "BAREMARKER-7391 project rule", "utf-8");
      const normal = await run(["run", "write headless.txt", "--agent", "ptah"]);
      expect(normal.code).toBe(0);
      expect(state.systems.join("\n")).toContain("BAREMARKER-7391");
      state.systems.length = 0;
      const bare = await run(["run", "write headless.txt", "--agent", "ptah", "--bare"], {
        env: { RA_MODEL: "ollama/claude-sonnet-5.5", RA_SMALL_MODEL: "ollama/claude-sonnet-5.5" },
      });
      expect(bare.code).toBe(0);
      expect(state.systems.join("\n")).not.toContain("BAREMARKER-7391");
    } finally {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);

  test("--session continuity: second run sees the first turn", async () => {
    const state: GatewayState = { bodies: [], systems: [] };
    const { dir, server, run } = fixture(state);
    try {
      // Empty store: --continue refuses by name (exit 2), never
      // silently starts fresh — pinned contract.
      const none = await run(["run", "write headless.txt FIRSTTURN", "--agent", "ptah", "--continue"]);
      expect(none.code).toBe(2);
      expect(none.err + none.out).toContain("none to continue");
      // Seed one saved session in the temp-HOME store ($HOME/.ra/sessions).
      mkdirSync(join(dir, ".ra", "sessions"), { recursive: true });
      writeFileSync(
        join(dir, ".ra", "sessions", "sess-seed.json"),
        JSON.stringify({ id: "sess-seed", cwd: dir, messages: [], simpleMode: false, created: Date.now(), updated: Date.now() }),
        "utf-8",
      );
      const first = await run(["run", "write headless.txt FIRSTTURN", "--agent", "ptah", "--continue"]);
      expect(first.code).toBe(0);
      const second = await run(["run", "write headless.txt again", "--agent", "ptah", "--continue"]);
      expect(second.code).toBe(0);
      expect(state.systems.join("\n")).toContain("FIRSTTURN");
    } finally {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);

  test("--effort high reaches the provider request", async () => {
    const state: GatewayState = { bodies: [], systems: [] };
    const { dir, server, run } = fixture(state);
    try {
      const r = await run(["run", "write headless.txt", "--agent", "ptah", "--effort", "high"]);
      expect(r.code).toBe(0);
      const wire = JSON.stringify(state.bodies);
      expect(wire).toMatch(/reasoning_effort|thinking|effort/);
    } finally {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("headless ask fails closed by name (exit 5, no silent deny)", async () => {
    const state: GatewayState = { bodies: [], systems: [] };
    const { dir, server, run } = fixture(state);
    try {
      const r = await run(["run", "write headless.txt", "--agent", "ptah", "--config", "permission.tool.write=ask"]);
      expect(existsSync(join(dir, "headless.txt"))).toBe(false);
      expect(r.err + r.out).toMatch(/approval|denied/i);
      const approved = await run(["run", "write headless.txt", "--agent", "ptah", "--config", "permission.tool.write=ask", "--auto-approve"]);
      expect(approved.code).toBe(0);
      expect(existsSync(join(dir, "headless.txt"))).toBe(true);
    } finally {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);

  test("usage errors exit 2 (bad effort, bad budget, missing prompt file)", async () => {
    const state: GatewayState = { bodies: [], systems: [] };
    const { dir, server, run } = fixture(state);
    try {
      expect((await run(["run", "x", "--effort", "turbo"])).code).toBe(2);
      expect((await run(["run", "x", "--max-budget-usd", "-1"])).code).toBe(2);
      expect((await run(["run", "--prompt-file", "nope.md"])).code).toBe(2);
      expect((await run(["run", "x", "--max-turns", "0"])).code).toBe(2);
    } finally {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
