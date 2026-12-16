// tests/compaction-contract.test.ts — P6.4 compaction survival contract.
//
// The video lesson: compaction is where rules die (Claude Code drops
// conversation-only rules like "use pnpm, never npm"). RA's contract:
// structured six-section summary, verbatim rules block, re-injection
// set re-read from disk (RA.md + plan + ≤5 edited files), newest
// messages kept verbatim, per-profile threshold, visible events.
// Proven pure + end-to-end against a scripted fake provider.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assembleStructuredSummary,
  buildReinjectionSet,
  extractErrorsAndFixes,
  extractVerbatimRules,
  parseStructuredSummary,
  planCompactionV2,
  renderReinjection,
  renderStructuredSummary,
  type CompactionMessage,
} from "../src/compaction.ts";
import { compactionThresholdTokens, resolveRunHarness } from "../src/harness/wiring.ts";
import { runTaskAgent } from "../src/agent.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

const msg = (role: CompactionMessage["role"], content: string): CompactionMessage => ({ role, content });

function longConversation(): CompactionMessage[] {
  return [
    msg("system", "You are a coding agent."),
    msg("user", "Task: fix the build."),
    msg("assistant", "READ package.json"),
    msg("user", "Tool result:\n{\"name\":\"app\"}\nContinue."),
    msg("user", "One more thing: use pnpm, never npm for installs."),
    msg("assistant", "BASH pnpm install"),
    msg("user", "Tool result:\nError: lockfile conflict\nContinue."),
    msg("assistant", "BASH pnpm install --no-frozen-lockfile"),
    msg("user", "Tool result:\nok installed\nContinue."),
    msg("assistant", "WRITE src/fix.ts\n```\nexport const x = 1;\n```"),
    msg("user", "Tool result:\nwrote src/fix.ts\nContinue."),
    msg("assistant", "TEST"),
    msg("user", "Tool result:\n3 pass 0 fail\nContinue."),
  ];
}

describe("planCompactionV2", () => {
  test("under threshold → null", () => {
    expect(planCompactionV2(longConversation(), { thresholdChars: 1_000_000, verbatimTail: 4 })).toBeNull();
  });

  test("head keeps system + task anchor; tail is byte-identical; middle folds", () => {
    const msgs = longConversation();
    const plan = planCompactionV2(msgs, { thresholdChars: 10, verbatimTail: 4 })!;
    expect(plan.head.map((m) => m.content)).toEqual(["You are a coding agent.", "Task: fix the build."]);
    expect(plan.verbatimTail).toEqual(msgs.slice(-4));
    expect(plan.summarize.length).toBe(msgs.length - 2 - 4);
    expect(plan.summarize.some((m) => m.content.includes("pnpm"))).toBe(true);
  });

  test("no middle span → null (head + tail cover everything)", () => {
    const msgs = [msg("system", "s"), msg("user", "task"), msg("assistant", "a"), msg("user", "b")];
    expect(planCompactionV2(msgs, { thresholdChars: 1, verbatimTail: 4 })).toBeNull();
  });
});

describe("verbatim rules block (pnpm survival)", () => {
  test("conversation rule survives the fold verbatim", () => {
    const plan = planCompactionV2(longConversation(), { thresholdChars: 10, verbatimTail: 4 })!;
    const rules = extractVerbatimRules(plan.summarize);
    expect(rules).toContain("One more thing: use pnpm, never npm for installs.");
    const { text, schemaOk } = assembleStructuredSummary(plan, "## Intent\nFix the build.\n## Decisions\n- Use the lockfile-free install.\n## Pending\n- Run the full suite.");
    expect(schemaOk).toBe(true);
    expect(text).toContain("## Verbatim rules");
    expect(text).toContain("use pnpm, never npm for installs.");
  });

  test("non-rule lines are not extracted", () => {
    const rules = extractVerbatimRules([msg("user", "the test is not passing yet, can you look?")]);
    expect(rules).toEqual([]);
  });

  test("tool results never count as rules", () => {
    const rules = extractVerbatimRules([msg("user", "Tool result:\nnever use npm, always pnpm\nContinue.")]);
    expect(rules).toEqual([]);
  });
});

describe("structured summary schema", () => {
  test("render → parse round-trips all six sections", () => {
    const text = renderStructuredSummary({
      intent: "Fix the build.",
      decisions: ["Use pnpm."],
      filesTouched: ["src/fix.ts"],
      errorsAndFixes: ["Error: lockfile conflict — fixed"],
      pending: ["Run the full suite."],
      verbatimRules: ["use pnpm, never npm"],
    });
    const parsed = parseStructuredSummary(text)!;
    expect(parsed.intent).toBe("Fix the build.");
    expect(parsed.decisions).toEqual(["Use pnpm."]);
    expect(parsed.filesTouched).toEqual(["src/fix.ts"]);
    expect(parsed.verbatimRules).toEqual(["use pnpm, never npm"]);
  });

  test("missing section → parse null; assembly degrades honestly (schemaOk false)", () => {
    expect(parseStructuredSummary("## Intent\nx")).toBeNull();
    const plan = planCompactionV2(longConversation(), { thresholdChars: 10, verbatimTail: 4 })!;
    const { text, schemaOk } = assembleStructuredSummary(plan, "freeform blob with no sections");
    expect(schemaOk).toBe(false);
    expect(parseStructuredSummary(text)).not.toBeNull(); // rendered form always carries the schema
    expect(text).toContain("freeform blob");
  });

  test("errors+fixes: error then success = fixed; trailing error = unresolved", () => {
    const plan = planCompactionV2(longConversation(), { thresholdChars: 10, verbatimTail: 2 })!;
    const ef = extractErrorsAndFixes(plan.summarize);
    expect(ef.length).toBe(1);
    expect(ef[0]!.fixed).toBe(true);
    const { text } = assembleStructuredSummary(plan, "## Intent\nx\n## Decisions\n- d\n## Pending\n- p", ["src/fix.ts"]);
    expect(text).toContain("Error: lockfile conflict — fixed");
    expect(text).toContain("src/fix.ts");
  });
});

describe("re-injection set", () => {
  test("RA.md rule + open plan + last 5 edited files, re-read from disk", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-compact-"));
    try {
      writeFileSync(join(cwd, "RA.md"), "# Project rules\nAlways use pnpm, never npm for installs.\n");
      mkdirSync(join(cwd, ".ra"), { recursive: true });
      writeFileSync(join(cwd, ".ra", "todos.json"), JSON.stringify([{ id: 1, text: "ship the fix", done: false }, { id: 2, text: "old", done: true }]));
      const edited: string[] = [];
      for (let i = 1; i <= 6; i++) {
        writeFileSync(join(cwd, `f${i}.ts`), `export const v${i} = ${i};\n`);
        edited.push(`f${i}.ts`);
      }
      // File changes AFTER the edit was recorded: re-injection must
      // carry the on-disk truth, not the folded conversation's copy.
      writeFileSync(join(cwd, "f6.ts"), "export const v6 = 999; // changed on disk\n");
      const items = buildReinjectionSet({ cwd, editedFiles: edited, maxFiles: 5 });
      const names = items.map((i) => i.name);
      expect(names).toContain("RA.md");
      expect(names).toContain(".ra/todos.json (open)");
      const fileItems = items.filter((i) => i.kind === "file");
      expect(fileItems.map((i) => i.name)).toEqual(["f2.ts", "f3.ts", "f4.ts", "f5.ts", "f6.ts"]);
      expect(fileItems.find((i) => i.name === "f6.ts")!.body).toContain("999");
      const rendered = renderReinjection(items);
      expect(rendered).toContain("Always use pnpm, never npm for installs.");
      expect(rendered).toContain("ship the fix");
      expect(rendered).not.toContain("old"); // done todos stay out
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("deleted edited file is named, not dropped", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-compact-"));
    try {
      const items = buildReinjectionSet({ cwd, editedFiles: ["gone.ts"], maxFiles: 5 });
      expect(items.find((i) => i.name === "gone.ts")!.body).toContain("deleted since edit");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe("per-profile threshold", () => {
  test("frontier profile: budget watermark binds (300k of 400k budget)", () => {
    const p = resolveRunHarness("claude-opus-5.5", undefined, { experimental: true }).profile;
    expect(p.compaction.thresholdFrac).toBe(0.4);
    expect(compactionThresholdTokens(p, 400_000, 1_000_000)).toBe(300_000);
  });

  test("big-budget mega-window profile: the 40% window fraction binds", () => {
    const p = { ...resolveRunHarness("claude-opus-5.5", undefined, { experimental: true }).profile, contextBudget: 800_000 };
    expect(compactionThresholdTokens(p, 800_000, 1_000_000)).toBe(400_000);
  });

  test("small local profile: watermark binds, floor respected", () => {
    const p = resolveRunHarness("qwen3-8b", undefined, { experimental: true }).profile;
    expect(compactionThresholdTokens(p, 24_000, 128_000)).toBe(14_400);
  });
});

// ------------------------------------------------------------ end-to-end

interface ChatBody { model?: string; messages?: Array<{ role: string; content: string }> }

function startCompactionProvider() {
  const bodies: ChatBody[] = [];
  let reads = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "claude-sonnet-5.5" }] });
      if (url.pathname === "/v1/chat/completions") {
        const body = (await req.json()) as ChatBody;
        bodies.push(body);
        const joined = (body.messages ?? []).map((m) => m.content).join("\n");
        let content: string;
        if (joined.includes("Conversation span to summarize")) {
          content = "## Intent\nRead the big files and report.\n## Decisions\n- Read files one at a time.\n## Pending\n- Finish the report.";
        } else if (joined.includes("structured summary (P6.4 survival contract)")) {
          content = "DONE compaction survived";
        } else {
          reads++;
          content = `READ big${Math.min(reads, 8)}.txt`;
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

describe("compaction survival (fake provider, legacy threshold)", () => {
  test("RA.md rule + structured summary survive; event recorded", async () => {
    const { server, url, bodies } = startCompactionProvider();
    const cwd = mkdtempSync(join(tmpdir(), "ra-compact-e2e-"));
    try {
      writeFileSync(join(cwd, "RA.md"), "# Project rules\nAlways use pnpm, never npm for installs.\n");
      const big = Array.from({ length: 200 }, (_, i) => `line ${i} ${"x".repeat(240)}`).join("\n");
      for (let i = 1; i <= 8; i++) writeFileSync(join(cwd, `big${i}.txt`), big);
      const config = {
        model: "fakelan/claude-sonnet-5.5",
        small_model: "fakelan/claude-sonnet-5.5",
        agent: { thoth: { model: "fakelan/claude-sonnet-5.5" } },
        provider: { fakelan: { options: { baseURL: url }, models: { "claude-sonnet-5.5": { context: 200_000 } } } },
        capability_router: { enabled: false },
        context: { adaptive: false },
      } as RaConfig;
      const result = await runTaskAgent("thoth", "Read the big files and report", config, { cwd }, {}, 16);
      expect(result.output).toContain("compaction survived");
      expect(result.context?.compactions).toBeGreaterThanOrEqual(1);
      const events = result.context?.compactionEvents ?? [];
      expect(events.length).toBeGreaterThanOrEqual(1);
      expect(events[0]!.schemaOk).toBe(true);
      expect(events[0]!.reinjected).toContain("RA.md");
      // The post-compaction request carries the structured summary
      // and the re-injected RA.md rule.
      const post = bodies[bodies.length - 1]!;
      const joined = (post.messages ?? []).map((m) => m.content).join("\n");
      expect(joined).toContain("## Verbatim rules");
      expect(joined).toContain("Always use pnpm, never npm for installs.");
      expect(joined).toContain("re-read from disk after compaction");
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 60_000);
});
