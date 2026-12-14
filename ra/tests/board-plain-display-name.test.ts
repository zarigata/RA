// tests/board-plain-display-name.test.ts — P9 queue (2026-12-14):
// starter skill/workflow headings + aria labels showed raw slug
// names (de-slop, perf-hunt, meta-watch) and plan steps fell back
// to raw step ids, while descriptions/help/defaults were already
// plain. Server now precomputes plainName/plainTitle/plainWorkflow;
// Advanced keeps the exact name, and the raw name is still what
// selection/submission uses. Hostile names must not leak in starter.

import { describe, expect, test } from "bun:test";
import {
  BoardWorkflowManager,
  shapeWorkflowPreview,
  summarizeWorkflow,
} from "../src/server/board-workflow.ts";
import { plainDisplayName } from "../src/server/plain-words.ts";
import {
  AgentTreeStore,
  buildBoardState,
  handleSkillsApi,
  renderBoard,
} from "../src/server/web.ts";
import type { WorkflowDef } from "../src/workflows/types.ts";
import metaWatch from "../../workflows/meta-watch.ts";
import reviewChange from "../../workflows/review-change.ts";

describe("plainDisplayName: bundled names read as words", () => {
  test("bundled skills", () => {
    expect(plainDisplayName("de-slop", "A saved skill")).toBe("De-slop");
    expect(plainDisplayName("perf-hunt", "A saved skill")).toBe("Speed hunt");
    expect(plainDisplayName("promptup", "A saved skill")).toBe("PromptUp");
    expect(plainDisplayName("refactor-safe", "A saved skill")).toBe("Refactor safe");
    expect(plainDisplayName("test-first", "A saved skill")).toBe("Automatic check first");
    expect(plainDisplayName("docs-writer", "A saved skill")).toBe("Docs writer");
  });

  test("bundled workflows + camel/snake/step ids", () => {
    expect(plainDisplayName("meta-watch", "A saved workflow")).toBe("Meta watch");
    expect(plainDisplayName("review-change", "A saved workflow")).toBe("Review change");
    expect(plainDisplayName("fetchTimeout", "A step")).toBe("Fetch timeout");
    expect(plainDisplayName("run_checks_now", "A step")).toBe("Run checks now");
    expect(plainDisplayName("legion-check", "A step")).toBe("AI team check");
  });

  test("a name already written as words keeps its words", () => {
    expect(plainDisplayName("My Bakery Helper", "A saved skill")).toBe("My Bakery Helper");
    expect(plainDisplayName("  Fix   the  till  ", "A saved skill")).toBe("Fix the till");
  });
});

describe("plainDisplayName: hostile names never leak", () => {
  const fb = "A saved skill";
  test("empty / non-string / punctuation-only", () => {
    for (const v of ["", "   ", null, undefined, 42, {}, "---", "___"]) {
      expect(plainDisplayName(v, fb)).toBe(fb);
    }
  });

  test("secret / path / URL-looking names hide whole", () => {
    for (const v of [
      "api-key-helper", "my-secret-skill", "token-refresh", ".env",
      "/home/someone/skill", "C:\\Users\\someone\\skill",
      "https://example.com/skill", "sk-abcdefghijklmnop",
      "helper with secret inside", "aB3".repeat(14),
    ]) {
      expect(plainDisplayName(v, fb)).toBe(fb);
    }
  });

  test("huge names capped, controls + emoji stripped", () => {
    const huge = plainDisplayName("word-".repeat(200), fb);
    expect(huge.length).toBeLessThanOrEqual(48);
    expect(huge.endsWith("…")).toBe(true);
    expect(plainDisplayName("fix\u0000the\u001ftill", fb)).not.toMatch(/[\u0000-\u001f]/);
    expect(plainDisplayName("ship-it-\u{1F680}", fb)).toBe("Ship it");
    expect(plainDisplayName("\u{1F680}\u{1F680}", fb)).toBe(fb);
  });
});

describe("workflow summary/preview/snapshot plain names, raw kept", () => {
  test("bundled summaries: plain heading, exact name untouched", () => {
    for (const [def, plain] of [[metaWatch, "Meta watch"], [reviewChange, "Review change"]] as const) {
      const s = summarizeWorkflow({ def, file: `/w/${def.name}.ts` });
      expect(s.name).toBe(def.name);
      expect(s.plainName).toBe(plain);
    }
  });

  test("preview plainName + plain step titles (raw id fallback plain)", () => {
    const def = {
      name: "meta-watch", description: "x", budgetTokens: 1000,
      steps: [
        { id: "fetch-sources", kind: "tool", tool: "echo", title: undefined },
        { id: "s2", kind: "tool", tool: "echo", title: "Check the till" },
      ],
    } as unknown as WorkflowDef;
    const p = shapeWorkflowPreview(def, "/w/x.ts", {}, "recorded");
    expect(p.name).toBe("meta-watch");
    expect(p.plainName).toBe("Meta watch");
    expect(p.steps[0]!.title).toBe("fetch-sources");
    expect(p.steps[0]!.plainTitle).toBe("Bring in sources");
    expect(p.steps[1]!.plainTitle).toBe("Check the till");
  });

  test("idle snapshot plainWorkflow is null, not invented", () => {
    const m = new BoardWorkflowManager({ cwd: "/tmp" });
    expect(m.snapshot().workflow).toBeNull();
    expect(m.snapshot().plainWorkflow).toBeNull();
  });
});

describe("skills API plainName, raw kept for selection/removal", () => {
  test("starter heading plain, exact name still the identity", async () => {
    const res = await handleSkillsApi({
      loadSkillsModule: async () => ({
        listSkills: () => [
          { name: "perf-hunt", description: "Find slow spots.", source: "bundled" },
          { name: "api-key-helper", description: "x", source: "user" },
        ],
      }),
    });
    const body = await res.json() as { skills: Array<{ name: string; plainName: string }> };
    expect(body.skills[0]).toMatchObject({ name: "perf-hunt", plainName: "Speed hunt" });
    expect(body.skills[1]!.name).toBe("api-key-helper");
    expect(body.skills[1]!.plainName).toBe("A saved skill");
  });
});

describe("client wiring pins", () => {
  const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"));

  test("starter headings/aria plain, advanced raw, raw still submitted", () => {
    expect(html).toContain("el('h4', null, s.plainName || s.name)");
    expect(html).toContain("detail ? w.name : (w.plainName || w.name)");
    expect(html).toContain("'Plan: ' + (detail ? summary.name : (summary.plainName || summary.name))");
    expect(html).toContain("detail ? step.title : (step.plainTitle || step.title)");
    expect(html).toContain("run.plainWorkflow || run.workflow");
    expect(html).toContain("detail ? p.name : (p.plainName || p.name)");
    // Identity/submission still the raw name, never the plain label.
    expect(html).toContain("wfSelect(w.name)");
    expect(html).toContain("body: JSON.stringify({ name: summary.name, inputs, mode })");
    expect(html).toContain("openSkillRemove(s.name, s.source, false, rm)");
  });
});
