// tests/system-instruction.test.ts — P11.3 residual: live
// enforcement of the prompt ablation variable. Pure units for
// resolveSystemInstruction (hostile refused by name, raw text
// never echoed) and the full agent loop against a scripted fake
// provider (recorded/mocked lane only, no live model): the
// variant replaces ONLY the role-prompt head — access-mode,
// project files, and tool hint stay pinned — subagents inherit
// it, unset is unchanged, hostile dies with zero model calls.
// Run record stamps hash+chars only, never the raw text.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runTaskAgent } from "../src/agent.ts";
import {
  MAX_SYSTEM_INSTRUCTION_CHARS,
  resolveSystemInstruction,
  systemInstructionFingerprint,
} from "../src/system-instruction.ts";
import { MAX_PROMPT_CHARS } from "../src/harness/ablation.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

const VARIANT = "VARIANT HEAD: answer like a lighthouse keeper.";
const ROLE_MARKER = "You are the ptah. You implement.";

describe("resolveSystemInstruction", () => {
  test("unset stays unset; valid text verbatim (no trim mutation); cap single-sourced", () => {
    expect(resolveSystemInstruction(undefined)).toBeUndefined();
    expect(resolveSystemInstruction(VARIANT)).toBe(VARIANT);
    expect(resolveSystemInstruction("  padded head  ")).toBe("  padded head  ");
    expect(resolveSystemInstruction("x".repeat(MAX_SYSTEM_INSTRUCTION_CHARS))).toHaveLength(8_000);
    expect(MAX_PROMPT_CHARS).toBe(MAX_SYSTEM_INSTRUCTION_CHARS);
  });

  test("hostile refused by name, raw text never echoed", () => {
    for (const bad of ["", "   ", "\n\t ", "x".repeat(8_001), null, 0, 42, true, {}, ["head"]]) {
      expect(() => resolveSystemInstruction(bad)).toThrow(/Invalid systemInstruction/);
    }
    // Secret-shaped text over the cap: length named, text absent.
    const secret = `sk-${"a".repeat(8_100)}`;
    try {
      resolveSystemInstruction(secret);
      throw new Error("must refuse");
    } catch (e) {
      expect(String(e)).toContain("8103 chars");
      expect(String(e)).not.toContain("sk-aaa");
    }
    expect(() => resolveSystemInstruction(null)).toThrow(/Invalid systemInstruction: object/);
  });

  test("fingerprint deterministic hash+chars, no raw text", () => {
    const a = systemInstructionFingerprint(VARIANT);
    expect(a).toEqual(systemInstructionFingerprint(VARIANT));
    expect(a.chars).toBe(VARIANT.length);
    expect(a.sha256).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(a)).not.toContain("lighthouse");
    expect(systemInstructionFingerprint("other head").sha256).not.toBe(a.sha256);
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

function config(url: string): RaConfig {
  return {
    model: "fakelan/tiny",
    small_model: "fakelan/tiny",
    agent: { ptah: { model: "fakelan/tiny" } },
    provider: { fakelan: { options: { baseURL: url }, models: { tiny: { context: 8192 } } } },
    capability_router: { enabled: false },
    context: { adaptive: true, resume_limit: 2, low_watermark: 0.5, critical_watermark: 0.8 },
  } as RaConfig;
}

const OBJECTIVE = "Inspect the migration notes and summarize";

async function runLoop(
  script: string[],
  opts: { systemInstruction?: string; readOnly?: boolean },
) {
  const { server, url, bodies } = startFake(script);
  const cwd = tmpTracker.dir("ra-sysinstr-");
  writeFileSync(join(cwd, "notes.txt"), "migration notes body");
  try {
    const ctx = opts.readOnly
      ? { cwd, capabilities: { tools: new Set(["read", "grep", "done"]), readOnly: true, bashLayers: [] } }
      : { cwd };
    const result = await runTaskAgent("ptah", OBJECTIVE, config(url),
      ctx as Parameters<typeof runTaskAgent>[3], {},
      { maxSteps: 6, ...(opts.systemInstruction !== undefined ? { systemInstruction: opts.systemInstruction } : {}) });
    return { result, bodies };
  } finally { server.stop(true); }
}

const systemOf = (b: ChatBody) => b.messages!.find((m) => m.role === "system")!.content;

describe("agent loop system instruction (fake provider)", () => {
  test("unset: role-prompt head, record unstamped", async () => {
    const { result, bodies } = await runLoop(["DONE summarized"], {});
    const sys = systemOf(bodies[0]!);
    expect(sys.startsWith(ROLE_MARKER)).toBe(true);
    expect(sys).toContain("Project files (top level):");
    expect(sys).toContain("READ path/to/file");
    expect(result.context?.systemInstruction).toBeUndefined();
  });

  test("set: variant head replaces role prompt only; files+hint pinned; hash stamp", async () => {
    const { result, bodies } = await runLoop(["DONE summarized"], { systemInstruction: VARIANT });
    const sys = systemOf(bodies[0]!);
    expect(sys.startsWith(VARIANT)).toBe(true);
    expect(sys).not.toContain(ROLE_MARKER);
    expect(sys).toContain("Project files (top level):");
    expect(sys).toContain("notes.txt");
    expect(sys).toContain("READ path/to/file");
    expect(result.context?.systemInstruction).toEqual(systemInstructionFingerprint(VARIANT));
    expect(JSON.stringify(result.context)).not.toContain("lighthouse");
  });

  test("set + read-only: access-mode line still pinned after variant head", async () => {
    const { bodies } = await runLoop(["DONE summarized"], { systemInstruction: VARIANT, readOnly: true });
    const sys = systemOf(bodies[0]!);
    expect(sys.startsWith(VARIANT)).toBe(true);
    expect(sys).toContain("This operation is read-only, including all delegated agents.");
    expect(sys).not.toContain(ROLE_MARKER);
  });

  test("subagent spawn inherits the variant head", async () => {
    const { bodies } = await runLoop(
      ["TASK scout inspect the notes", "DONE child done", "DONE parent done"],
      { systemInstruction: VARIANT },
    );
    expect(bodies.length).toBeGreaterThanOrEqual(3);
    // bodies[1] is the child's first call.
    expect(systemOf(bodies[1]!).startsWith(VARIANT)).toBe(true);
  });

  test("hostile refused by name before any model call, no raw echo", async () => {
    const { server, url, bodies } = startFake(["DONE never"]);
    const cwd = tmpTracker.dir("ra-sysinstr-hostile-");
    try {
      await expect(runTaskAgent("ptah", OBJECTIVE, config(url),
        { cwd }, {}, { maxSteps: 4, systemInstruction: "   " }))
        .rejects.toThrow(/Invalid systemInstruction/);
      await expect(runTaskAgent("ptah", OBJECTIVE, config(url),
        { cwd }, {}, { maxSteps: 4, systemInstruction: `sk-${"b".repeat(8_100)}` }))
        .rejects.toThrow(/Invalid systemInstruction: string of 8103 chars/);
      expect(bodies.length).toBe(0);
    } finally { server.stop(true); }
  });
});
