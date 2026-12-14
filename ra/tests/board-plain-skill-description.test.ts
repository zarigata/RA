// tests/board-plain-skill-description.test.ts — P9 queue
// (2026-12-14): starter skill cards showed the author's own
// description with only path tokens rewritten — operator jargon
// ("Review a diff…", "range of commits…"), signed URLs, emoji,
// control characters and huge text reached starter verbatim.
// Server now precomputes a plain description (bundled hand copy +
// jargon swaps + honest fallback, same machinery as workflow
// cards); Advanced keeps the raw description exactly. Hostile
// descriptions must fail safe, never leak.

import { describe, expect, test } from "bun:test";
import {
  PLAIN_SKILL_DESCRIPTION_CAP,
  PLAIN_SKILL_FALLBACK,
  plainSkillDescription,
} from "../src/server/plain-words.ts";
import { handleSkillsApi, renderBoard, AgentTreeStore, buildBoardState } from "../src/server/web.ts";

const JARGON =
  /\b(?:moa|legion|harness|worktrees?|lanes?|tokens?|daemon|sse|apis?|pid|terminal|endpoint|refactor(?:ing)?|frontmatter|regex|lint(?:ing)?|commits?|markdown|diff)\b|pass@/i;

describe("bundled skills get hand-written starter copy", () => {
  const bundled: Array<[string, string]> = [
    ["de-slop", "Review and fix AI-slop tells in UI and code — generic gradients, glassmorphism, emoji icons, flat hierarchy, fake data — replacing them with real design decisions."],
    ["debug-loop", "Debug by evidence — reproduce, narrow, hypothesise, test one change at a time — instead of guessing patches until the symptom moves."],
    ["docs-writer", "Write docs that match the shipped behaviour — verified against the code, task-first structure, runnable examples, no filler — and update them in the same change as the code."],
    ["perf-hunt", "Hunt performance problems by measurement — reproduce with numbers, profile to the hot spot, fix the proven cause, re-measure the same way — never optimise on a hunch."],
    ["plan-first", "Write the plan before the code — scope, files, order, verification, risks — so the work can be checked against intent instead of reconstructed afterwards."],
    ["promptup", "Turn a rough request into a clear, buildable prompt — goal, context, constraints, acceptance criteria — and show what changed and why."],
    ["refactor-safe", "Refactor without changing behaviour — characterise first, move in small reversible steps, keep tests green after every step, never mix behaviour change into the refactor."],
    ["release-notes", "Turn a range of commits into honest release notes — user-visible changes grouped and verified against the diff, breaking changes first, nothing claimed that did not ship."],
    ["review-diff", "Review a diff like an adversary — correctness, scope, missing tests, secrets, error cases — with findings tied to file and line, not vibes."],
    ["ship-it", "The verify-commit-push checklist — tests green with numbers, diff reviewed, docs current, small commits pushed — so finished work never sits unshipped or unproven."],
    ["test-first", "Write the failing test before the fix or feature, so the test proves the behaviour exists instead of ratifying whatever the code happens to do."],
  ];

  for (const [name, raw] of bundled) {
    test(`${name}: starter plain, jargon-free`, () => {
      const out = plainSkillDescription(name, raw);
      expect(out.text).not.toBe(raw);
      expect(JARGON.test(out.text)).toBe(false);
      expect(out.text.length).toBeGreaterThan(30);
      expect(out.privateFile).toBe(false);
    });
  }

  test("a project skill reusing a bundled name for a different job does not inherit its copy", () => {
    const out = plainSkillDescription("review-diff", "Water the office plants every Monday morning");
    expect(out.text).toBe("Water the office plants every Monday morning.");
  });

  test("private-file warning still fires under bundled copy", () => {
    const out = plainSkillDescription("review-diff", "Review a diff and check ~/.ssh/id_rsa stays out of it");
    expect(out.privateFile).toBe(true);
    expect(out.text).not.toContain("id_rsa");
  });
});

describe("unknown skills are translated, not leaked", () => {
  test("jargon swaps keep the meaning in plain words", () => {
    const out = plainSkillDescription(
      "tidy-repo",
      "Refactor the settings for the team, lint the notes, then deploy everything after the commit lands safely",
    );
    expect(JARGON.test(out.text)).toBe(false);
    expect(out.text.toLowerCase()).toContain("tidy up");
    expect(out.text).toContain("saved change");
  });

  test("signed URL never reaches starter whole", () => {
    const out = plainSkillDescription(
      "fetch-thing",
      "Fetch the report from https://example.com/private/report?token=SECRETVALUE123 and summarise it kindly",
    );
    expect(out.text).not.toContain("SECRETVALUE123");
    expect(out.text).not.toContain("token=");
    expect(out.text).toContain("example.com");
  });

  test("paths and secret names never leak; private flag set", () => {
    const out = plainSkillDescription(
      "env-check",
      "Compare /home/someone/project/.env with ~/.ssh/id_rsa and the cert.pem before starting work",
    );
    expect(out.text).not.toContain(".env");
    expect(out.text).not.toContain("id_rsa");
    expect(out.text).not.toContain("cert.pem");
    expect(out.text).not.toContain("someone");
    expect(out.text).toContain("a private file");
    expect(out.privateFile).toBe(true);
  });

  test("emoji and control characters stripped", () => {
    const out = plainSkillDescription("party", "🎉 Plan the party\u0007 carefully with a checklist for everyone involved");
    expect(out.text).not.toContain("🎉");
    expect(out.text).not.toContain("\u0007");
    expect(out.text).toContain("Plan the party");
  });

  test("plain description passes through capitalised with a full stop", () => {
    const out = plainSkillDescription("plants", "water the office plants every monday morning");
    expect(out.text).toBe("Water the office plants every monday morning.");
  });

  test("huge description is capped, jargon-free, ends cleanly", () => {
    const out = plainSkillDescription("big", "Sort the workshop shelves carefully. ".repeat(400));
    expect(out.text.length).toBeLessThanOrEqual(PLAIN_SKILL_DESCRIPTION_CAP);
    expect(/[.!?…]$/.test(out.text)).toBe(true);
  });
});

describe("hostile descriptions fail safe to the honest fallback", () => {
  const cases: Array<[string, unknown, unknown]> = [
    ["missing", "x", undefined],
    ["null", "x", null],
    ["number", "x", 42],
    ["object", "x", { text: "hi" }],
    ["empty", "x", ""],
    ["whitespace", "x", "   \n\t "],
    ["two words", "x", "Does things"],
    ["jargon only", "x", "harness lane token daemon api endpoint"],
    ["mostly jargon", "x", "harness lane token daemon does one thing"],
    ["non-string name", 42, "harness lane token daemon api"],
  ];
  for (const [label, name, desc] of cases) {
    test(label, () => {
      expect(plainSkillDescription(name, desc).text).toBe(PLAIN_SKILL_FALLBACK);
    });
  }
});

describe("wiring: /api/skills plain for starter, raw kept for advanced", () => {
  test("handleSkillsApi precomputes plainDescription, keeps raw description", async () => {
    const raw = "Review a diff like an adversary — correctness, scope, missing tests, secrets, error cases — with findings tied to file and line, not vibes.";
    const res = await handleSkillsApi({
      loadSkillsModule: async () => ({
        listSkills: () => [
          { name: "review-diff", description: raw, source: "bundled", path: "/x/review-diff/SKILL.md" },
          { name: "mine", description: "Refactor the harness config and lint everything before the commit", source: "project", path: "/p/.ra/skills/mine/SKILL.md" },
        ],
      }),
    });
    const body = (await res.json()) as { skills: Array<Record<string, string>> };
    expect(body.skills[0]!.description).toBe(raw);
    expect(body.skills[0]!.plainDescription).not.toBe(raw);
    expect(JARGON.test(body.skills[0]!.plainDescription!)).toBe(false);
    expect(body.skills[1]!.description).toContain("Refactor");
    expect(JARGON.test(body.skills[1]!.plainDescription!)).toBe(false);
  });

  test("client wiring: starter card reads plain, advanced registry reads raw", () => {
    const html = renderBoard(buildBoardState(new AgentTreeStore()));
    expect(html).toContain("s.plainDescription || s.description");
    expect(html).toContain("s.description || '—'");
  });
});
