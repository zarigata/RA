// tests/board-workflow-plain-description.test.ts — P9 queue
// (2026-12-14): starter workflow cards showed raw workflow-file
// descriptions ("MoA review of a git diff, gated by scoped
// tests…"). Server now precomputes a plain description; Advanced
// keeps the raw text. Hostile descriptions (missing, empty, huge,
// jargon-only, paths, secrets, emoji) must fail safe to honest
// plain words, never leak operator jargon into Starter.

import { describe, expect, test } from "bun:test";
import { shapeWorkflowPreview, summarizeWorkflow } from "../src/server/board-workflow.ts";
import {
  PLAIN_WORKFLOW_DESCRIPTION_CAP,
  PLAIN_WORKFLOW_FALLBACK,
  plainSkillDescription,
  plainStepTitle,
  plainWorkflowDescription,
} from "../src/server/plain-words.ts";
import { AgentTreeStore, buildBoardState, renderBoard } from "../src/server/web.ts";
import type { WorkflowDef } from "../src/workflows/types.ts";

const JARGON =
  /\b(?:moa|legion|harness|worktrees?|lanes?|tokens?|daemon|sse|apis?|pid|terminal|endpoint)\b|pass@/i;

function def(name: string, description: string): WorkflowDef {
  return {
    name,
    description,
    budgetTokens: 10_000,
    steps: [
      { kind: "agent", id: "look", title: "look", role: "scout", prompt: "x", budgetTokens: 1_000 },
    ],
  };
}

describe("bundled workflows get hand-written starter copy", () => {
  const bundled: Array<[string, string]> = [
    ["review-change", "MoA review of a git diff, gated by scoped tests, with a routed verdict"],
    ["pilot-fix", "Fleet pilot Legion leg: scout → pin-test evidence → fenced builder → fence gate → post-fix test → critic → synthesis (mmorpg pack)"],
    ["matrix-refresh", "Draft + apply harness profile candidates, gated by smoke and matrix tests (P4.3 slice pattern)"],
    ["meta-watch", "Daily meta watch: fetch a ranking snapshot (live sources or supplied rows) to a snapshot file, measure rank movement vs the previous snapshot with a deterministic scout tool; movement at or above threshold drafts a META_LOG entry + matrix-refresh candidates, otherwise records no-change (P5.3)"],
    ["pack-inventory", "Read-only test-suite inventory of a fleet project through its pack (steps derived from the pack inventory spec)"],
    ["profile-iterate", "One P5.2 profile iteration: read a bench summary, analyse failure classes, draft an edit proposal (benchmarks/proposals/), dry-check the regression gate, smoke-gate the matrix, report validation commands. Never applies — apply-proposal is an operator act after live numbers."],
  ];

  for (const [name, raw] of bundled) {
    test(`${name}: starter plain, advanced raw kept`, () => {
      const summary = summarizeWorkflow({ def: def(name, raw), file: `/w/${name}.ts` });
      expect(summary.description).toBe(raw);
      expect(summary.plainDescription).not.toBe(raw);
      expect(JARGON.test(summary.plainDescription)).toBe(false);
      expect(summary.plainDescription.length).toBeGreaterThan(30);
      const preview = shapeWorkflowPreview(def(name, raw), `/w/${name}.ts`, {}, "recorded");
      expect(preview.description).toBe(raw);
      expect(preview.plainDescription).toBe(summary.plainDescription);
    });
  }

  test("a user workflow reusing a bundled name for a different job does not inherit its copy", () => {
    const out = plainWorkflowDescription("review-change", "Water the office plants every Monday morning");
    expect(out.text).toBe("Water the office plants every Monday morning.");
  });
});

describe("unknown workflows are translated, not leaked", () => {
  test("jargon swaps keep the meaning in plain words", () => {
    const out = plainWorkflowDescription(
      "my-job",
      "Ask the Legion to tidy the bakery site inside a worktree, then report pass@1 for the change",
    );
    expect(JARGON.test(out.text)).toBe(false);
    expect(out.text).toContain("a team of AI helpers");
    expect(out.text).toContain("separate copy of your project");
    expect(out.text).toContain("automatic check success rate");
    const infra = plainWorkflowDescription(
      "watcher",
      "Watch the daemon over SSE and the API, note the pid and lane token use for the shop page",
    );
    expect(JARGON.test(infra.text)).toBe(false);
    expect(infra.text).toContain("FeverBug on this computer");
    expect(infra.text).toContain("live updates");
  });

  test("phase tags dropped, plain description passes through capitalised", () => {
    const out = plainWorkflowDescription("tidy", "tidy the photo folder and rename duplicates (P9.4 slice)");
    expect(out.text).toBe("Tidy the photo folder and rename duplicates.");
  });

  test("paths, urls, and secret names never leak; private flag set", () => {
    const out = plainWorkflowDescription(
      "hostile",
      "Tidy /home/someone/bakery using the .env beside https://files.example.com/dl?sig=SECRETTOKEN today",
    );
    for (const leak of ["someone", ".env", "sig=", "SECRETTOKEN", "/home/"]) {
      expect(out.text).not.toContain(leak);
    }
    expect(out.text).toContain("a private file");
    expect(out.privateFile).toBe(true);
  });

  test("emoji stripped from starter card text", () => {
    const out = plainWorkflowDescription("party", "🎉 Celebrate the launch 🚀 with confetti");
    expect(out.text).toBe("Celebrate the launch with confetti.");
  });
});

describe("hostile descriptions fail safe to the honest fallback", () => {
  for (const [label, description] of [
    ["missing", undefined],
    ["null", null],
    ["number", 42],
    ["empty", ""],
    ["whitespace", "   \n\t "],
    ["two words", "MoA stuff"],
    ["jargon only", "MoA Legion harness worktree lane token daemon SSE API pid pass@1"],
    ["mostly jargon", "Run the MoA Legion harness worktree lane token daemon job"],
  ] as Array<[string, unknown]>) {
    test(label, () => {
      expect(plainWorkflowDescription("whatever", description).text).toBe(PLAIN_WORKFLOW_FALLBACK);
      expect(plainWorkflowDescription(undefined, description).text).toBe(PLAIN_WORKFLOW_FALLBACK);
    });
  }

  test("huge description is capped, jargon-free, and ends cleanly", () => {
    const huge = `Review the bakery menu and check prices. ${"MoA harness token ".repeat(400)}`;
    const out = plainWorkflowDescription("huge", huge);
    expect(out.text.length).toBeLessThanOrEqual(PLAIN_WORKFLOW_DESCRIPTION_CAP);
    expect(JARGON.test(out.text)).toBe(false);
  });

  test("huge plain description caps at a sentence or ellipsis", () => {
    const out = plainWorkflowDescription("long", "Check the shop. ".repeat(100));
    expect(out.text.length).toBeLessThanOrEqual(PLAIN_WORKFLOW_DESCRIPTION_CAP);
    expect(out.text.endsWith(".") || out.text.endsWith("…")).toBe(true);
  });

  test("summary of a description-less workflow still renders the fallback", () => {
    const summary = summarizeWorkflow({ def: def("blank", ""), file: "/w/blank.ts" });
    expect(summary.plainDescription).toBe(PLAIN_WORKFLOW_FALLBACK);
    expect(summary.description).toBe("");
  });
});

describe("client wiring: starter reads plain, advanced reads raw", () => {
  test("workflow card + plan lede branch on detail", () => {
    const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"));
    expect(html).toContain(
      "detail ? (w.description || 'A saved multi-step plan.') : (w.plainDescription || 'A saved multi-step plan.')",
    );
    expect(html).toContain(
      "detail ? (summary.description || 'A saved multi-step plan.') : (summary.plainDescription || 'A saved multi-step plan.')",
    );
  });
});

describe("automatic-checks wording: starter never says test(s)", () => {
  const TEST_WORD = /\btests?\b|\btesting\b/i;

  test("bundled workflow hand copy says automatic checks", () => {
    const known: Array<[string, string]> = [
      ["review-change", "MoA review of a git diff, gated by scoped tests"],
      ["pilot-fix", "Fleet pilot fix with a failing test first"],
      ["matrix-refresh", "Draft + apply harness profile candidates, gated by smoke and matrix tests"],
      ["pack-inventory", "Read-only test-suite inventory for a fleet pack"],
      ["profile-iterate", "One profile iteration from bench evidence"],
    ];
    for (const [name, raw] of known) {
      const out = plainWorkflowDescription(name, raw);
      expect(TEST_WORD.test(out.text)).toBe(false);
      expect(out.text).toContain("automatic check");
    }
    expect(plainWorkflowDescription("matrix-refresh", known[2]![1]).text).toBe(
      "Draft updates to how FeverBug talks to each AI model, run quick automatic checks on them, then apply only the ones that pass.",
    );
  });

  test("bundled skill hand copy says automatic checks", () => {
    const known: Array<[string, string]> = [
      ["debug-loop", "Debug by evidence, one test at a time"],
      ["refactor-safe", "Refactor without changing behaviour, tests after each step"],
      ["review-diff", "Review a diff for mistakes and missing tests"],
      ["ship-it", "Verify-commit-push finishing checklist, tests pass"],
      ["test-first", "Write a failing test before the change"],
    ];
    for (const [name, raw] of known) {
      const out = plainSkillDescription(name, raw);
      expect(TEST_WORD.test(out.text)).toBe(false);
    }
  });

  test("generic swaps translate test words, a-test grammar included", () => {
    const out = plainWorkflowDescription(
      "my-job",
      "Run smoke tests and scoped tests, write a test for the till, keep testing the change, then read the bench summary",
    );
    expect(TEST_WORD.test(out.text)).toBe(false);
    expect(out.text).toContain("quick automatic checks");
    expect(out.text).toContain("automatic checks for the changed part");
    expect(out.text).toContain("an automatic check for the till");
    expect(out.text).toContain("automatic checking the change");
    expect(out.text).toContain("automatic check summary");
  });

  test("step title translates tests; hostile titles never leak", () => {
    expect(plainStepTitle("harness matrix tests").text)
      .toBe("AI model setup table automatic checks");
    expect(plainStepTitle("run the test suite").text)
      .toBe("Run the automatic check suite");
    const secret = plainStepTitle("tests for /home/someone/.env and sk-live-1234567890abcdef");
    expect(secret.privateFile).toBe(true);
    expect(secret.text).not.toContain(".env");
    expect(secret.text).not.toContain("sk-live");
    expect(plainStepTitle("").text).toBe("A step");
    expect(plainStepTitle("tests ".repeat(500)).text.length).toBeLessThanOrEqual(80);
  });

  test("hostile description with test words leaks no path or secret", () => {
    const out = plainWorkflowDescription(
      "my-job",
      "Run the tests in /home/someone/project with the key from .env before shipping the change",
    );
    expect(TEST_WORD.test(out.text)).toBe(false);
    expect(out.text).not.toContain("/home/someone");
    expect(out.text).not.toContain("someone");
    expect(out.text).not.toContain(".env");
    expect(out.privateFile).toBe(true);
    const huge = plainWorkflowDescription("my-job", "run the tests ".repeat(500));
    expect(huge.text.length).toBeLessThanOrEqual(PLAIN_WORKFLOW_DESCRIPTION_CAP);
    expect(TEST_WORD.test(huge.text)).toBe(false);
  });
});
