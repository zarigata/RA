// tests/run-events.test.ts — P5.4 NDJSON run events: schema/sink units
// plus spawn-level end-to-end against a scripted fake Ollama (the
// adaptive-run pattern): `ra run --format ndjson` streams parseable
// lines, run.end.exit equals the process exit code, human output is
// unchanged by default, and bad formats are usage errors.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createRunEventSink, newRunId, sanitizeToolCalls, toolCallsFromError,
  attachToolCalls, collectToolCallEvent, SESSION_TOOL_CALLS_MAX,
  SESSION_TOOL_FILES_MAX, type RunEvent, type CollectedToolCall,
} from "../src/run-events.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

describe("run-event sink", () => {
  test("writes one compact JSON line per event and totals step.done spend", () => {
    const lines: string[] = [];
    const sink = createRunEventSink((l) => lines.push(l));
    const runId = newRunId();
    sink.emit({ type: "run.start", runId, at: "2026-12-04T00:00:00.000Z", task: "t", cwd: "/tmp", stages: ["thoth"] });
    sink.emit({ type: "step.done", runId, at: "2026-12-04T00:00:01.000Z", stage: "thoth", model: "m", status: "done", ms: 5, tokensIn: 100, tokensOut: 20, costUsd: 0.01 });
    sink.emit({ type: "step.done", runId, at: "2026-12-04T00:00:02.000Z", stage: "ptah", model: "m", status: "degraded", ms: 7, tokensIn: 50, tokensOut: 10, costUsd: 0.005 });
    expect(lines.length).toBe(3);
    for (const line of lines) {
      const parsed = JSON.parse(line) as RunEvent;
      expect(parsed.runId).toBe(runId);
      expect(line).not.toContain("\n");
    }
    expect(sink.totals()).toEqual({ tokensIn: 150, tokensOut: 30, costUsd: 0.015 });
  });
});

describe("run-events entry bounds (W1-m)", () => {
  const evil = (key: string) => {
    const o: Record<string, unknown> = { tool: "read", status: "done" };
    Object.defineProperty(o, key, { get() { throw new Error("boom"); } });
    return o;
  };

  test("sanitize drops unreadable entries, never raw-throws", () => {
    expect(sanitizeToolCalls([{ tool: "Read", status: "done", files: ["a.ts"], observation: "ok" }]))
      .toEqual([{ tool: "read", status: "done", files: ["a.ts"], observation: "ok" }]);
    for (const key of ["tool", "status", "files", "observation"]) {
      expect(sanitizeToolCalls([evil(key), { tool: "read", status: "done" }]))
        .toEqual([{ tool: "read", status: "done" }]);
    }
    expect(sanitizeToolCalls([new Proxy({}, { get() { throw new Error("boom"); } })])).toEqual([]);
    expect(sanitizeToolCalls(new Proxy([], { get() { throw new Error("boom"); } }))).toEqual([]);
    expect(sanitizeToolCalls(null)).toEqual([]);
    // control-char file names drop; scan is bounded, cap holds
    expect(sanitizeToolCalls([{ tool: "read", status: "done", files: ["a\nb.ts", "c\rd", "e\0f", "ok.ts"] }])[0]?.files)
      .toEqual(["ok.ts"]);
    const huge = sanitizeToolCalls([{ tool: "read", status: "done", files: Array(100_000).fill("x.ts") }]);
    expect(huge[0]?.files?.length).toBe(SESSION_TOOL_FILES_MAX);
  });

  test("error salvage is best-effort, never replaces the throw", () => {
    expect(toolCallsFromError(evil("toolCalls"))).toBeUndefined();
    expect(toolCallsFromError(null)).toBeUndefined();
    const frozen = Object.freeze(new Error("x"));
    expect(() => attachToolCalls(frozen, [{ tool: "read", status: "done" }])).not.toThrow();
    expect(() => attachToolCalls(new Proxy({}, { set() { throw new Error("boom"); } }),
      [{ tool: "read", status: "done" }])).not.toThrow();
    const e = new Error("x") as Error & { toolCalls?: CollectedToolCall[] };
    attachToolCalls(e, null as unknown as CollectedToolCall[]);
    expect(e.toolCalls).toBeUndefined();
    attachToolCalls(e, [{ tool: "read", status: "done" }]);
    expect(toolCallsFromError(e)).toEqual([{ tool: "read", status: "done" }]);
  });

  test("collect drops junk and caps growth at record caps", () => {
    const list: CollectedToolCall[] = [];
    collectToolCallEvent(list, null as never);
    collectToolCallEvent(list, { type: "step.tool", step: 0, tool: "read", status: "bogus" } as never);
    collectToolCallEvent(list, { type: "step.tool", step: 0, tool: "read", status: "done", observation: "hi" });
    collectToolCallEvent(list, { type: "step.edit", step: 0, tool: "read", files: "nope" } as never);
    collectToolCallEvent(list, { type: "step.edit", step: 0, tool: "read", files: Array(100_000).fill("x.ts") });
    expect(list).toEqual([{ tool: "read", status: "done", observation: "hi", files: Array(SESSION_TOOL_FILES_MAX).fill("x.ts") }]);
    const many: CollectedToolCall[] = [];
    for (let i = 0; i < SESSION_TOOL_CALLS_MAX + 50; i++) {
      collectToolCallEvent(many, { type: "step.tool", step: i, tool: "read", status: "done" });
    }
    expect(many.length).toBe(SESSION_TOOL_CALLS_MAX);
  });

  test("sink totals cannot be poisoned; junk events drop", () => {
    expect(() => createRunEventSink(null as never)).toThrow("write must be a function");
    const lines: string[] = [];
    const sink = createRunEventSink((l) => lines.push(l));
    sink.emit(null as never);
    const cyclic: Record<string, unknown> = { type: "run.start" };
    cyclic.self = cyclic;
    sink.emit(cyclic as never);
    sink.emit({ type: "step.done", tokensIn: NaN, tokensOut: Infinity, costUsd: -5 } as never);
    sink.emit({ type: "step.done", tokensIn: 10, tokensOut: 2, costUsd: 0.5 } as never);
    expect(sink.totals()).toEqual({ tokensIn: 10, tokensOut: 2, costUsd: 0.5 });
    expect(lines.length).toBe(2);
  });
});

// ---- spawn end-to-end against a scripted fake Ollama ----

function startFakeOllama(script: Array<string | { status: number; error: string }>) {
  let n = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "tiny" }] });
      if (url.pathname === "/v1/chat/completions") {
        await req.json().catch(() => ({}));
        const step = script[Math.min(n, script.length - 1)]!;
        n++;
        if (typeof step === "object") return new Response(step.error, { status: step.status });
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
  return { server, url: `http://localhost:${server.port}/v1` };
}

// Async spawn is load-bearing: spawnSync would block this process's
// event loop and starve the fake Ollama server the child talks to.
async function spawnRun(url: string, extraArgs: string[]): Promise<{ code: number; out: string; err: string; cwd: string }> {
  const cwd = tmpTracker.dir("ra-ndjson-");
  const cfgPath = join(cwd, "ra.json");
  writeFileSync(cfgPath, JSON.stringify({
    model: "fakelan/tiny",
    small_model: "fakelan/tiny",
    agent: { thoth: { model: "fakelan/tiny" }, ptah: { model: "fakelan/tiny" } },
    provider: { fakelan: { options: { baseURL: url }, models: { tiny: { context: 32768 } } } },
    capability_router: { enabled: false },
    agent_limits: { timeout_ms: 30000 },
  }));
  const proc = Bun.spawn([process.execPath, CLI, "run", "write a hello file", "--quick", "--cwd", cwd, ...extraArgs], {
    env: { ...process.env, RA_CONFIG: cfgPath },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, out, err, cwd };
}

const SUCCESS_SCRIPT = [
  "DONE plan: write hello.txt with a greeting",
  "WRITE hello.txt\n```\nhello from ndjson\n```",
  "DONE wrote hello.txt",
];

describe("ra run --format ndjson (spawned)", () => {
  test("streams run.start → step events → run.end, exit 0, stdout is pure NDJSON", async () => {
    const { server, url } = startFakeOllama(SUCCESS_SCRIPT);
    try {
      const { code, out, cwd } = await spawnRun(url, ["--format", "ndjson"]);
      expect(code).toBe(0);
      expect(out).not.toContain("\x1b"); // non-TTY clean: no ANSI on the event stream
      const events = out.trim().split("\n").map((l) => JSON.parse(l) as RunEvent);
      expect(events[0]!.type).toBe("run.start");
      const end = events.at(-1)!;
      expect(end.type).toBe("run.end");
      if (end.type === "run.end") {
        expect(end.exit).toBe(0);
        expect(end.status).toBe("completed");
        expect(end.tokensIn).toBeGreaterThan(0);
        expect(end.filesWritten.some((f) => f.endsWith("hello.txt"))).toBe(true);
      }
      const dones = events.filter((e) => e.type === "step.done");
      expect(dones.map((e) => (e.type === "step.done" ? e.stage : ""))).toEqual(["thoth", "ptah"]);
      const edits = events.filter((e) => e.type === "step.edit");
      expect(edits.length).toBeGreaterThanOrEqual(1);
      if (edits[0]!.type === "step.edit") {
        expect(edits[0]!.tool).toBe("write");
        expect(edits[0]!.files.some((f) => f.endsWith("hello.txt"))).toBe(true);
      }
      expect(events.some((e) => e.type === "step.tool" && e.tool === "write")).toBe(true);
      // one runId across the whole stream
      expect(new Set(events.map((e) => e.runId)).size).toBe(1);
      expect(existsSync(join(cwd, "hello.txt"))).toBe(true);
      rmSync(cwd, { recursive: true, force: true });
    } finally {
      server.stop(true);
    }
  }, 180_000);

  test("provider failure: run.end.exit equals the process exit code, status failed", async () => {
    const { server, url } = startFakeOllama([{ status: 500, error: "boom" }]);
    try {
      const { code, out } = await spawnRun(url, ["--format", "ndjson"]);
      expect(code).not.toBe(0);
      const events = out.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as RunEvent);
      expect(events[0]!.type).toBe("run.start");
      const end = events.at(-1)!;
      expect(end.type).toBe("run.end");
      if (end.type === "run.end") {
        expect(end.exit).toBe(code);
        expect(end.status).toBe("failed");
        expect(end.error).toBeTruthy();
      }
      const failedStage = events.find((e) => e.type === "step.done" && e.status === "failed");
      expect(failedStage).toBeTruthy();
    } finally {
      server.stop(true);
    }
  }, 180_000);

  test("human format unchanged by default (no NDJSON on stdout)", async () => {
    const { server, url } = startFakeOllama(SUCCESS_SCRIPT);
    try {
      const { code, out, cwd } = await spawnRun(url, []);
      expect(code).toBe(0);
      expect(out).toContain("RA RESULT");
      expect(out).not.toContain('"run.start"');
      rmSync(cwd, { recursive: true, force: true });
    } finally {
      server.stop(true);
    }
  }, 180_000);

  test("unknown --format and --json+ndjson conflict are usage errors (exit 2)", () => {
    const bad = spawnSync(process.execPath, [CLI, "run", "x", "--format", "yaml"], { encoding: "utf-8" });
    expect(bad.status).toBe(2);
    expect(bad.stderr ?? "").toContain("--format");
    const conflict = spawnSync(process.execPath, [CLI, "run", "x", "--json", "--format", "ndjson"], { encoding: "utf-8" });
    expect(conflict.status).toBe(2);
    expect(conflict.stderr ?? "").toContain("conflict");
  });
});
