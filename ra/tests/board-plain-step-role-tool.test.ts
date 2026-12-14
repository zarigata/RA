// tests/board-plain-step-role-tool.test.ts — P9 loop: starter
// workflow plan step role/tool in plain words. The plain step line
// used to interpolate raw operator vocabulary ("Ask an AI helper
// (scout)", "Run a tool on this computer: glob" / a declared slug).
// Known roles/tools get hand copy; declared tools are named in
// plain display words; hostile values never reach starter raw.
// Advanced keeps the exact role/tool. Recorded/mocked only — no
// workflow module executed, no model, no paid API.

import { describe, expect, test } from "bun:test";
import { plainStepRole, plainStepTool } from "../src/server/plain-words.ts";
import { shapeWorkflowPreview } from "../src/server/board-workflow.ts";
import { renderBoard, buildBoardState, AgentTreeStore } from "../src/server/web.ts";
import type { WorkflowDef } from "../src/workflows/types.ts";

describe("plainStepRole", () => {
  test("every known role reads as plain words, never the raw word", () => {
    const known: Record<string, string> = {
      scout: "look around and report what it finds",
      builder: "build or change things",
      critic: "check the work and point out problems",
      verify: "double-check that things really work",
      docs: "write or update the written guides",
      planner: "make a plan before anything changes",
    };
    for (const [role, words] of Object.entries(known)) {
      expect(plainStepRole(role)).toBe(words);
      expect(plainStepRole(role)).not.toContain(role);
    }
  });

  test("unknown/hostile roles fall back generic, never raw", () => {
    for (const raw of [undefined, null, 42, "", "  ", "maat", "SCOUT", "/home/someone/.env",
      "https://x.example/?sig=secret", "sk-" + "a".repeat(30), "party\u{1F389}", "a\u0007b",
      "word-".repeat(200)]) {
      expect(plainStepRole(raw)).toBe("help with this step");
    }
  });
});

describe("plainStepTool", () => {
  test("every built-in tool reads as plain words, never the raw word", () => {
    const known: Record<string, string> = {
      grep: "search the project's files for matching words",
      glob: "list the files that match a pattern",
      read: "read a file",
      git: "look at the project's saved history",
      test: "run the project's automatic checks",
      shell: "run a command",
    };
    for (const [tool, words] of Object.entries(known)) {
      expect(plainStepTool(tool)).toBe(words);
    }
    expect(plainStepTool("grep")).not.toContain("grep");
    expect(plainStepTool("glob")).not.toContain("glob");
  });

  test("declared/pack tool slugs are named in plain display words", () => {
    expect(plainStepTool("snapshot-fetch")).toBe("do the \u201cSaved copy fetch\u201d job");
    expect(plainStepTool("applyProfiles")).toBe("do the \u201cApply AI model setups\u201d job");
    expect(plainStepTool("lint")).toBe("do the \u201cLint\u201d job");
  });

  test("hostile tool values never leak raw", () => {
    for (const raw of [undefined, null, 42, "", "  ", "/home/someone/.env", "..\\..\\secret",
      "https://x.example/?sig=secret", "sk-" + "a".repeat(30), "api-key-helper",
      "\u{1F389}\u{1F389}", "\u0000\u001f"]) {
      expect(plainStepTool(raw)).toBe("do a saved job");
    }
    const huge = plainStepTool("word-".repeat(200));
    expect(huge.length).toBeLessThanOrEqual(64);
    expect(plainStepTool("ship-it-\u{1F680}")).toBe("do the \u201cShip it\u201d job");
    expect(plainStepTool("fix\u0000the\u001ftill")).not.toMatch(/[\u0000-\u001f]/);
  });
});

describe("workflow plan preview plain step lines, raw kept for advanced", () => {
  const def = {
    name: "plain-steps", description: "x", budgetTokens: 1000,
    steps: [
      { id: "look", kind: "agent", role: "scout", title: "Look first", prompt: "x", budgetTokens: 100 },
      { id: "make", kind: "agent", role: "builder", title: "Make it", prompt: "x", budgetTokens: 100 },
      { id: "find", kind: "tool", tool: "grep", title: "Find words" },
      { id: "snap", kind: "tool", tool: "snapshot-fetch", title: "Take a snapshot", write: true },
      {
        id: "both", kind: "parallel", title: "Together",
        steps: [
          { id: "check", kind: "agent", role: "critic", title: "Check it", prompt: "x", budgetTokens: 100 },
          { id: "hist", kind: "tool", tool: "git", title: "History" },
        ],
      },
    ],
  } as unknown as WorkflowDef;

  test("recorded preview: plain lines, exact role/tool on the step", () => {
    const p = shapeWorkflowPreview(def, "/w/x.ts", {}, "recorded");
    expect(p.steps.map((s) => s.plain)).toEqual([
      "Ask a practice helper to look around and report what it finds — no AI model is called",
      "Ask a practice helper to build or change things — no AI model is called",
      "Use a helper on this computer to search the project's files for matching words",
      "Use a helper on this computer to do the \u201cSaved copy fetch\u201d job (can change files)",
      "Do several steps at the same time",
    ]);
    expect(p.steps[0]).toMatchObject({ role: "scout" });
    expect(p.steps[2]).toMatchObject({ tool: "grep" });
    expect(p.steps[3]).toMatchObject({ tool: "snapshot-fetch" });
    const kids = p.steps[4]!.children!;
    expect(kids.map((s) => s.plain)).toEqual([
      "Ask a practice helper to check the work and point out problems — no AI model is called",
      "Use a helper on this computer to look at the project's saved history",
    ]);
    expect(kids[0]).toMatchObject({ role: "critic" });
    expect(kids[1]).toMatchObject({ tool: "git" });
    for (const s of [...p.steps, ...kids]) {
      expect(s.plain).not.toMatch(/\((scout|builder|critic|verify|docs|planner)\)/);
      expect(s.plain).not.toContain("snapshot-fetch");
    }
  });

  test("live preview: AI helper wording, same plain role", () => {
    const p = shapeWorkflowPreview(def, "/w/x.ts", {}, "live");
    expect(p.steps[0]!.plain).toBe("Ask an AI helper to look around and report what it finds");
  });

  test("starter commands name a declared tool in plain words, raw kept", () => {
    const withTool = {
      ...def,
      tools: { "snapshot-fetch": { command: ["bun", "snapshot.ts"] }, "api-key-helper": { command: ["bun", "x.ts"] } },
    } as unknown as WorkflowDef;
    const p = shapeWorkflowPreview(withTool, "/w/x.ts", {}, "recorded");
    expect(p.commands).toContain("snapshot-fetch: bun snapshot.ts");
    expect(p.plainCommands).toContain("Saved copy fetch — run the saved \u201cSaved copy\u201d script");
    expect(p.plainCommands.join(" ")).not.toContain("snapshot.ts");
    expect(p.plainCommands.join(" ")).not.toContain("snapshot-fetch");
    expect(p.plainCommands.join(" ")).not.toContain("api-key-helper");
    expect(p.plainCommands.join(" ")).not.toContain("bun ");
    expect(p.plainCommands.some((c) => c.startsWith("Saved helper — run a saved script"))).toBe(true);
  });

  test("hostile role/tool in a def never reach the plain line raw", () => {
    const hostile = {
      name: "hostile-steps", description: "x", budgetTokens: 1000,
      steps: [
        { id: "a", kind: "agent", role: "/home/someone/.env", title: "A", prompt: "x", budgetTokens: 100 },
        { id: "b", kind: "tool", tool: "https://x.example/?sig=secret", title: "B" },
      ],
    } as unknown as WorkflowDef;
    const p = shapeWorkflowPreview(hostile, "/w/x.ts", {}, "recorded");
    expect(p.steps[0]!.plain).toBe("Ask a practice helper to help with this step — no AI model is called");
    expect(p.steps[1]!.plain).toBe("Use a helper on this computer to do a saved job");
    expect(p.steps.map((s) => s.plain).join(" ")).not.toContain(".env");
    expect(p.steps.map((s) => s.plain).join(" ")).not.toContain("sig=secret");
  });
});

describe("client wiring pins", () => {
  const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"));

  test("advanced step raw line carries exact role/tool; starter line is the plain one", () => {
    expect(html).toContain("step.role ? ' role ' + step.role");
    expect(html).toContain("step.tool ? ' tool ' + step.tool");
    expect(html).toContain("detail ? step.title : (step.plainTitle || step.title)");
    expect(html).not.toContain("Ask an AI helper (");
    expect(html).not.toContain("Run a tool on this computer:");
  });
});
