// tests/board-workflow-plain-cost.test.ts — P9 loop: starter
// workflow plan cost/step-count plain words. The preview cost line
// was shared by both modes: a real run told Starter it "caps itself
// at N tokens" with cost depending on "your providers", and the
// step-count line said "routing" steps. Starter now reads
// plainCostClass + plain counts; Advanced keeps the exact token
// cap, providers wording and counts. Mocked lane only — no model,
// no paid API.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { plainCostClass, shapeWorkflowPreview } from "../src/server/board-workflow.ts";
import type { WorkflowDef } from "../src/workflows/types.ts";

const JARGON = /\b(tokens?|providers?|routing|budget|cap|lane|harness|daemon|endpoint)\b/i;

const def: WorkflowDef = {
  name: "review-thing",
  description: "Review a change",
  budgetTokens: 100_000,
  steps: [
    { kind: "agent", id: "look", title: "look", role: "scout", prompt: "Look", budgetTokens: 5_000 },
  ],
};

describe("plainCostClass", () => {
  test("live: honest about money + limit, no operator vocabulary", () => {
    const plain = plainCostClass("live");
    expect(plain).toContain("may cost money");
    expect(plain).toContain("AI service you use");
    expect(plain).toContain("cannot know the exact cost");
    expect(JARGON.test(plain)).toBe(false);
    expect(plain).not.toContain("100,000");
  });

  test("practice: no AI cost, tool/check steps still really happen", () => {
    const plain = plainCostClass("recorded");
    expect(plain).toContain("no AI cost");
    expect(plain).toContain("still really happen on this computer");
    expect(JARGON.test(plain)).toBe(false);
  });

  test("hostile mode values fall to the practice wording, never throw", () => {
    for (const mode of [undefined, null, "", "LIVE", 42, {}] as unknown[]) {
      const plain = plainCostClass(mode as never);
      expect(plain).toContain("no AI cost");
      expect(JARGON.test(plain)).toBe(false);
    }
  });
});

describe("preview carries both cost lines", () => {
  test("live preview: plain for starter, exact cap for advanced", () => {
    const p = shapeWorkflowPreview(def, "/tmp/review-thing.ts", {}, "live");
    expect(p.plainCostClass).toBe(plainCostClass("live"));
    expect(p.costClass).toContain("100,000 tokens");
    expect(p.costClass).toContain("your providers");
    expect(p.costClass).toContain("not a price quote");
  });

  test("practice preview: plain line matches, advanced unchanged", () => {
    const p = shapeWorkflowPreview(def, "/tmp/review-thing.ts", {}, "recorded");
    expect(p.plainCostClass).toBe(plainCostClass("recorded"));
    expect(p.costClass).toContain("No AI models are called");
  });
});

describe("client picks cost + totals by mode", () => {
  const client = readFileSync(new URL("../src/server/web.ts", import.meta.url), "utf8");
  const start = client.indexOf("const preview = wfState.preview;");
  const slice = client.slice(start, client.indexOf("const shownInputs", start));

  test("starter reads plainCostClass, advanced reads exact costClass", () => {
    expect(slice).toContain("detail ? preview.costClass : (preview.plainCostClass || preview.costClass)");
  });

  test("starter totals are plain; routing/token-cap stay advanced-only", () => {
    expect(slice).toContain("where a helper thinks");
    expect(slice).toContain("that chooses what happens next");
    expect(slice).toContain("that choose what happens next");
    // The jargon counts exist exactly once, in the detail arm.
    expect(slice.split("' routing'").length - 1).toBe(1);
    expect(slice.split("budget cap").length - 1).toBe(1);
    const starterArm = slice.slice(slice.indexOf(": preview.stepCount + (preview.stepCount"));
    expect(starterArm).not.toContain("routing");
    expect(starterArm).not.toContain("tokens");
    expect(starterArm).not.toContain("budget");
  });
});
