// tests/tool-set-preset.test.ts — P11.3 residual: live enforcement
// of the tool-set ablation variable (generic|minimal|bash-only).
// Pure units for resolveToolSet / intersectToolSet, the ablation
// seam (ArmRunConfig.toolSet, changed-fields exactly tools.verbs),
// and the full agent loop against a scripted fake provider
// (recorded/mocked lane only, no live model): hint offers only
// preset verbs and out-of-preset calls are refused, not executed.
//
// Measured enforcement seam (2026-12-17): no native tool
// definitions are sent to the provider — tools ride the text hint;
// the capabilities set (resolveCapabilities) drives hint, MCP
// gating, and execToolBlock's assertTool refusal. The preset
// intersects into the whitelist before capabilities resolve, so it
// only ever narrows (role/config/parent/read-only rules still win).

import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTaskAgent } from "../src/agent.ts";
import {
  TOOL_SET_PRESETS,
  TOOL_SET_VERBS,
  intersectToolSet,
  resolveToolSet,
} from "../src/tool-set.ts";
import {
  BASH_ONLY_ARM_TOOLS,
  GENERIC_ARM_TOOLS,
  MINIMAL_ARM_TOOLS,
} from "../src/harness/arms.ts";
import { armRunConfig, planAblation } from "../src/harness/ablation.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

// ---- pure: preset resolution ----

describe("resolveToolSet", () => {
  test("unset stays unset (not opted in); known presets pass through", () => {
    expect(resolveToolSet(undefined)).toBeUndefined();
    for (const p of TOOL_SET_PRESETS) expect(resolveToolSet(p)).toBe(p);
  });

  test("hostile/mistyped values are refused by name, never coerced", () => {
    for (const bad of ["banana", "BASH-ONLY", "Bash-Only", "bash", "", null, 0, true, {}, ["bash-only"], "x".repeat(10_000)]) {
      expect(() => resolveToolSet(bad)).toThrow(/Invalid toolSet/);
    }
    expect(() => resolveToolSet("banana")).toThrow(/banana/);
    expect(() => resolveToolSet("banana")).toThrow(/generic.*minimal.*bash-only/);
  });

  test("preset verb lists are the arms.ts constants, not copies", () => {
    expect(TOOL_SET_VERBS.generic).toBe(GENERIC_ARM_TOOLS);
    expect(TOOL_SET_VERBS.minimal).toBe(MINIMAL_ARM_TOOLS);
    expect(TOOL_SET_VERBS["bash-only"]).toBe(BASH_ONLY_ARM_TOOLS);
    expect([...TOOL_SET_VERBS["bash-only"]]).toEqual(["bash", "done"]);
  });
});

describe("intersectToolSet", () => {
  test("no preset = whitelist unchanged (incl. undefined)", () => {
    expect(intersectToolSet(undefined, undefined)).toBeUndefined();
    expect(intersectToolSet(["read", "done"], undefined)).toEqual(["read", "done"]);
  });

  test("preset with no whitelist = the preset list (capabilities still narrow)", () => {
    expect(intersectToolSet(undefined, "bash-only")).toEqual(["bash", "done"]);
    expect(intersectToolSet(undefined, "minimal")).toEqual([...MINIMAL_ARM_TOOLS]);
    expect(intersectToolSet(undefined, "generic")).toEqual([...GENERIC_ARM_TOOLS]);
  });

  test("intersection never widens: read-only whitelist + bash-only gains no bash", () => {
    expect(intersectToolSet(["read", "grep", "done"], "bash-only")).toEqual(["done"]);
    expect(intersectToolSet(["read", "done"], "generic")).toEqual(["read", "done"]);
    expect(intersectToolSet(["bash", "read", "task", "mcp"], "minimal")).toEqual(["read", "bash"]);
    expect(intersectToolSet([], "bash-only")).toEqual([]);
    // Case-insensitive whitelist, preset order preserved.
    expect(intersectToolSet(["DONE", "Bash"], "bash-only")).toEqual(["bash", "done"]);
  });
});

// ---- ablation seam ----

describe("tool-set ablation seam", () => {
  test("variant carries toolSet; changed-fields exactly tools.verbs", () => {
    for (const value of ["minimal", "bash-only"] as const) {
      const plan = planAblation(armRunConfig("generic"), "tool-set", value);
      if (!plan.ok) throw new Error(plan.errors.join("; "));
      expect(plan.variant.toolSet).toBe(value);
      expect(plan.changedFields).toEqual(["tools.verbs"]);
      expect(plan.variant.tools).toEqual([...TOOL_SET_VERBS[value]]);
      expect(plan.base.toolSet).toBeUndefined();
    }
    const back = planAblation(armRunConfig("minimal"), "tool-set", "bash-only");
    if (!back.ok) throw new Error(back.errors.join("; "));
    expect(back.variant.toolSet).toBe("bash-only");
    expect(back.changedFields).toEqual(["tools.verbs"]);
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
const NOTES = "migration notes body";

async function runLoop(
  script: string[],
  opts: { toolSet?: "generic" | "minimal" | "bash-only"; allowedTools?: string[] },
) {
  const { server, url, bodies } = startFake(script);
  const cwd = mkdtempSync(join(tmpdir(), "ra-toolset-"));
  writeFileSync(join(cwd, "notes.txt"), NOTES);
  try {
    const result = await runTaskAgent("ptah", OBJECTIVE, config(url),
      { cwd }, {}, { maxSteps: 6, ...opts });
    return {
      result, bodies,
      notesAfter: readFileSync(join(cwd, "notes.txt"), "utf-8"),
      evilExists: existsSync(join(cwd, "evil.txt")),
    };
  } finally { server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
}

const joined = (b: ChatBody) => b.messages!.map((m) => m.content).join("\n");
const systemOf = (b: ChatBody) => b.messages!.find((m) => m.role === "system")!.content;

describe("agent loop tool-set preset (fake provider)", () => {
  test("unset: full hint (incl. TASK), READ executes, record unstamped", async () => {
    const { result, bodies } = await runLoop(["READ notes.txt", "DONE summarized"], {});
    expect(result.output).toContain("summarized");
    const sys = systemOf(bodies[0]!);
    expect(sys).toContain("Or: TASK");
    expect(sys).toContain("READ path/to/file");
    expect(joined(bodies[1]!)).toContain(NOTES);
    expect(result.context?.toolSet).toBeUndefined();
  });

  test("bash-only: hint offers only BASH/DONE; READ+EDIT refused, BASH runs", async () => {
    const { result, bodies, notesAfter } = await runLoop([
      "READ notes.txt",
      "EDIT notes.txt\n<<<<<<< OLD\nmigration notes body\n=======\npwned\n>>>>>>> NEW",
      "BASH cat notes.txt",
      "DONE summarized",
    ], { toolSet: "bash-only" });
    expect(result.output).toContain("summarized");
    const sys = systemOf(bodies[0]!);
    expect(sys).toContain("Or: BASH command here");
    expect(sys).toContain("Or: DONE");
    for (const section of ["READ path/to/file", "WRITE path/to/file", "Or: EDIT", "Or: GREP", "Or: TASK", "Or: TEST", "Or: WEBFETCH", "EDIT uses"]) {
      expect(sys).not.toContain(section);
    }
    // READ refused (notes body never delivered as a tool result),
    // EDIT refused (file untouched), BASH executed (body delivered).
    expect(joined(bodies[1]!)).toContain("not permitted");
    expect(joined(bodies[1]!)).not.toContain(NOTES);
    expect(joined(bodies[2]!)).toContain("not permitted");
    expect(notesAfter).toBe(NOTES);
    expect(joined(bodies[3]!)).toContain(NOTES);
    expect(result.context?.toolSet).toBe("bash-only");
  });

  test("minimal: hint is read/grep/edit/bash/test/done; WRITE refused, READ runs", async () => {
    const { result, bodies, evilExists } = await runLoop([
      "WRITE evil.txt\n```\nx\n```",
      "READ notes.txt",
      "DONE summarized",
    ], { toolSet: "minimal" });
    expect(result.output).toContain("summarized");
    const sys = systemOf(bodies[0]!);
    for (const section of ["READ path/to/file", "Or: GREP", "Or: BASH", "Or: TEST", "Or: DONE"]) {
      expect(sys).toContain(section);
    }
    for (const section of ["WRITE path/to/file", "Or: TASK", "Or: WEBFETCH", "Or: GLOB", "Or: OUTLINE"]) {
      expect(sys).not.toContain(section);
    }
    expect(joined(bodies[1]!)).toContain("not permitted");
    expect(evilExists).toBe(false);
    expect(joined(bodies[2]!)).toContain(NOTES);
    expect(result.context?.toolSet).toBe("minimal");
  });

  test("generic: typed set offered, delegation/web narrowed away, TASK refused", async () => {
    const { result, bodies } = await runLoop([
      "TASK scout look around",
      "DONE summarized",
    ], { toolSet: "generic" });
    expect(result.output).toContain("summarized");
    const sys = systemOf(bodies[0]!);
    expect(sys).toContain("WRITE path/to/file");
    expect(sys).toContain("READ path/to/file");
    for (const section of ["Or: TASK", "Or: WEBFETCH", "Or: SKILL", "Or: TODO"]) {
      expect(sys).not.toContain(section);
    }
    expect(joined(bodies[1]!)).toContain("not permitted");
    expect(result.context?.toolSet).toBe("generic");
  });

  test("intersection with allowedTools never widens (bash-only + read/done = no bash)", async () => {
    const { result, bodies } = await runLoop([
      "BASH cat notes.txt",
      "DONE summarized",
    ], { toolSet: "bash-only", allowedTools: ["read", "done"] });
    expect(result.output).toContain("summarized");
    const sys = systemOf(bodies[0]!);
    expect(sys).not.toContain("Or: BASH");
    expect(sys).not.toContain("READ path/to/file");
    expect(joined(bodies[1]!)).toContain("not permitted");
    expect(joined(bodies[1]!)).not.toContain(NOTES);
    expect(result.context?.toolSet).toBe("bash-only");
  });

  test("hostile value refused by name before any model call", async () => {
    const { server, url, bodies } = startFake(["DONE never"]);
    const cwd = mkdtempSync(join(tmpdir(), "ra-toolset-"));
    try {
      await expect(runTaskAgent("ptah", OBJECTIVE, config(url),
        { cwd }, {}, { maxSteps: 4, toolSet: "banana" as never }))
        .rejects.toThrow(/Invalid toolSet.*banana/);
      expect(bodies.length).toBe(0);
    } finally { server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });
});
