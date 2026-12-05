// tests/tool-subsets.test.ts — P6.4 task-fit tool subsetting.
//
// IBM's lesson: handing a model only fitting tools took one open
// model 28% → 53%. RA subsets per role, refuses out-of-subset calls
// by name, advertises only subset verbs in the tool hint, and
// records the subset in the run record.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROLE_TOOL_SUBSETS, subsetAllows, subsetRefusal, toolSubsetForRole } from "../src/tool-subsets.ts";
import { buildToolHint, execToolBlock, runTaskAgent } from "../src/agent.ts";
import { resolveRunHarness } from "../src/harness/wiring.ts";
import { newRepairRunState } from "../src/harness/wiring.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

describe("subset tables", () => {
  test("scout cannot write or run bash; builder can; critic is read-only", () => {
    const scout = toolSubsetForRole("scout");
    expect(subsetAllows(scout, "read")).toBe(true);
    expect(subsetAllows(scout, "write")).toBe(false);
    expect(subsetAllows(scout, "bash")).toBe(false);
    const builder = toolSubsetForRole("builder");
    expect(subsetAllows(builder, "write")).toBe(true);
    expect(subsetAllows(builder, "test")).toBe(true);
    const critic = toolSubsetForRole("critic");
    expect(subsetAllows(critic, "edit")).toBe(false);
    expect(subsetAllows(critic, "grep")).toBe(true);
    const verify = toolSubsetForRole("verify");
    expect(subsetAllows(verify, "test")).toBe(true);
    expect(subsetAllows(verify, "write")).toBe(false);
  });

  test("OUTPUT and DONE ride every subset (retrieval is not a capability)", () => {
    for (const role of Object.keys(ROLE_TOOL_SUBSETS)) {
      const s = toolSubsetForRole(role);
      expect(subsetAllows(s, "output"), role).toBe(true);
      expect(subsetAllows(s, "done"), role).toBe(true);
    }
  });

  test("runner roles map (ptah→builder, thoth→planner); unknown role = full, labelled", () => {
    expect(toolSubsetForRole("ptah").role).toBe("builder");
    expect(toolSubsetForRole("thoth").role).toBe("planner");
    const unk = toolSubsetForRole("some-custom-agent");
    expect(unk.verbs).toBeNull();
    expect(unk.label).toContain("full tool set");
    expect(subsetAllows(unk, "bash")).toBe(true);
  });

  test("refusal names the tool, the subset, and the allowed verbs", () => {
    const msg = subsetRefusal(toolSubsetForRole("scout"), "write");
    expect(msg).toContain("'WRITE'");
    expect(msg).toContain("scout tool subset");
    expect(msg).toContain("read");
  });
});

describe("hint advertises only subset verbs", () => {
  test("scout hint hides WRITE/BASH, keeps READ/OUTPUT", () => {
    const profile = resolveRunHarness("claude-sonnet-5.5").profile;
    const hint = buildToolHint(undefined, [], profile, toolSubsetForRole("scout"));
    expect(hint).toContain("READ path/to/file");
    expect(hint).toContain("OUTPUT <id>");
    expect(hint).not.toContain("WRITE path/to/file");
    expect(hint).not.toContain("BASH command");
  });
});

describe("enforcement", () => {
  test("execToolBlock refuses an out-of-subset WRITE for a scout", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-subset-"));
    try {
      const harness = {
        profile: resolveRunHarness("claude-sonnet-5.5").profile,
        repairState: newRepairRunState(),
        toolSubset: toolSubsetForRole("scout"),
      };
      const r = await execToolBlock({ cwd }, "WRITE evil.ts\n```\nx\n```", undefined, null, undefined, [], undefined, harness);
      expect(r.done).toBe(false);
      expect(r.note).toContain("outside the scout tool subset");
      const ok = await execToolBlock({ cwd }, "GLOB **/*.ts", undefined, null, undefined, [], undefined, harness);
      expect(ok.note).not.toContain("outside the scout tool subset");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("run record carries the subset (fake provider, scout role)", async () => {
    const bodies: Array<{ messages?: Array<{ role: string; content: string }> }> = [];
    let step = 0;
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "claude-sonnet-5.5" }] });
        if (url.pathname === "/v1/chat/completions") {
          bodies.push((await req.json()) as { messages?: Array<{ role: string; content: string }> });
          step++;
          const content = step === 1 ? "WRITE nope.ts\n```\nx\n```" : "DONE subset proven";
          const payload = JSON.stringify({ choices: [{ delta: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
          return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
        }
        return new Response("not found", { status: 404 });
      },
    });
    const cwd = mkdtempSync(join(tmpdir(), "ra-subset-e2e-"));
    try {
      const config = {
        model: "fakelan/claude-sonnet-5.5",
        small_model: "fakelan/claude-sonnet-5.5",
        agent: { scout: { model: "fakelan/claude-sonnet-5.5" } },
        provider: { fakelan: { options: { baseURL: `http://localhost:${server.port}/v1` }, models: { "claude-sonnet-5.5": { context: 200_000 } } } },
        capability_router: { enabled: false },
        context: { adaptive: false },
      } as RaConfig;
      const result = await runTaskAgent("scout", "Scout the repo", config, { cwd }, {}, { toolRole: "scout" });
      expect(result.output).toContain("subset proven");
      expect(result.toolSubset?.role).toBe("scout");
      expect(result.toolSubset?.verbs).toContain("read");
      expect(result.toolSubset?.verbs).not.toContain("write");
      const joined = (bodies[1]?.messages ?? []).map((m) => m.content).join("\n");
      expect(joined).toContain("outside the scout tool subset");
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 60_000);
});
