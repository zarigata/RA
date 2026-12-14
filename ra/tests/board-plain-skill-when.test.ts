// tests/board-plain-skill-when.test.ts — P9 queue (2026-12-14):
// the skill-import preview's starter "Use it when" line was the
// author's own when-to-use with only path tokens rewritten —
// operator jargon ("regressions would be silent", "proven by a
// profile"), signed URLs, emoji, control characters and huge text
// reached starter verbatim, while the same preview's description
// already went through plainSkillDescription. Server now
// precomputes a plain when-to-use (bundled hand copy + jargon
// swaps + honest fallback, same machinery as the description);
// Advanced keeps the raw whenToUse exactly. The body preview stays
// verbatim (trust-decision evidence). Hostile text must fail safe,
// never leak.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PLAIN_SKILL_WHEN_CAP,
  PLAIN_SKILL_WHEN_FALLBACK,
  plainSkillWhenToUse,
} from "../src/server/plain-words.ts";
import { BoardSkillImportManager } from "../src/server/board-skills-import.ts";

const JARGON =
  /\b(?:moa|legion|harness|worktrees?|lanes?|tokens?|daemon|sse|apis?|pid|terminal|endpoint|refactor(?:ing)?|frontmatter|regex|lint(?:ing)?|commits?|markdown|diff|codebase|regressions?|changelog|flake)\b|pass@/i;

describe("bundled skills get hand-written starter when-to-use", () => {
  const bundled: Array<[string, string]> = [
    ["de-slop", "A screen, page, or codebase looks machine-generated, or before showing any UI work to a human for judgement."],
    ["debug-loop", "Something fails and the cause is not already proven: a crash, a wrong result, a flake, a hang."],
    ["docs-writer", "Writing or fixing README, guides, help text, or reference docs, or when behaviour changed and the docs now lie."],
    ["perf-hunt", "Something is slow, hot, or heavy and the cause is not already proven by a profile."],
    ["plan-first", "A task spans multiple files, has more than one plausible approach, or would be expensive to undo."],
    ["promptup", "A request is vague, one line long, or missing the details an agent would otherwise guess at."],
    ["refactor-safe", "Restructuring, renaming, extracting, or untangling code that must keep doing exactly what it does today."],
    ["release-notes", "Cutting a release, publishing a changelog entry, or telling users what changed between two versions."],
    ["review-diff", "Before merging, committing, or trusting any change you did not write line by line yourself, including your own earlier work."],
    ["ship-it", "Work is believed finished and about to be committed, pushed, released, or handed over."],
    ["test-first", "Fixing a bug, adding behaviour with a checkable outcome, or touching code whose regressions would be silent."],
  ];

  for (const [name, raw] of bundled) {
    test(`${name}: starter plain, jargon-free`, () => {
      const out = plainSkillWhenToUse(name, raw);
      expect(out.text).not.toBe(raw);
      expect(JARGON.test(out.text)).toBe(false);
      expect(out.text.length).toBeGreaterThan(30);
      expect(out.privateFile).toBe(false);
    });
  }

  test("a skill reusing a bundled name for a different job does not inherit its copy", () => {
    const out = plainSkillWhenToUse("test-first", "Water the office plants every Monday morning");
    expect(out.text).toBe("Water the office plants every Monday morning.");
  });

  test("private-file warning still fires under bundled copy", () => {
    const out = plainSkillWhenToUse(
      "ship-it",
      "Work is believed finished and ~/.ssh/id_rsa is about to be handed over",
    );
    expect(out.privateFile).toBe(true);
    expect(out.text).not.toContain("id_rsa");
  });
});

describe("unknown skills are translated, not leaked", () => {
  test("jargon swaps keep the meaning in plain words", () => {
    const out = plainSkillWhenToUse(
      "tidy-repo",
      "When the codebase has regressions and the changelog is stale after a commit",
    );
    expect(JARGON.test(out.text)).toBe(false);
    expect(out.text).toContain("breakages");
    expect(out.text).toContain("list of changes");
    expect(out.text).toContain("saved change");
  });

  test("signed URL never reaches starter whole", () => {
    const out = plainSkillWhenToUse(
      "fetch-thing",
      "When the report at https://example.com/private/report?token=FAKE-SIGNED-VALUE changes",
    );
    expect(out.text).not.toContain("FAKE-SIGNED-VALUE");
    expect(out.text).not.toContain("token=");
    expect(out.text).toContain("example.com");
  });

  test("paths and secret names never leak; private flag set", () => {
    const out = plainSkillWhenToUse(
      "leaky",
      "When /home/someone/bakery/.env changes and the team needs telling",
    );
    expect(out.text).not.toContain("someone");
    expect(out.text).not.toContain(".env");
    expect(out.text).toContain("a private file");
    expect(out.privateFile).toBe(true);
  });

  test("emoji and control characters are stripped", () => {
    const out = plainSkillWhenToUse("party", "When the party \u{1F389} starts\u0007 for everyone here");
    expect(out.text).not.toContain("\u{1F389}");
    expect(out.text).not.toContain("\u0007");
    expect(out.text).toContain("party");
  });

  test("huge text is capped", () => {
    const out = plainSkillWhenToUse("wordy", `When ${"the kettle boils and ".repeat(80)}everyone is ready`);
    expect(out.text.length).toBeLessThanOrEqual(PLAIN_SKILL_WHEN_CAP);
  });

  test("missing, empty, short and mostly-jargon fall back honestly", () => {
    for (const raw of [undefined, null, 42, "", "   ", "When needed", "harness lane token daemon api"]) {
      const out = plainSkillWhenToUse("mystery", raw);
      expect(out.text).toBe(PLAIN_SKILL_WHEN_FALLBACK);
    }
  });

  test("short plain author words pass through as written", () => {
    const out = plainSkillWhenToUse("alpha", "When alpha applies.");
    expect(out.text).toBe("When alpha applies.");
    expect(out.privateFile).toBe(false);
  });
});

describe("starter skill-import preview plain when-to-use (hostile)", () => {
  const tmpDirs: string[] = [];
  afterEach(() => {
    while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  });

  test("paste preview: plainWhenToUse translated; raw kept for advanced; body verbatim", async () => {
    const root = mkdtempSync(join(tmpdir(), "ra-board-skill-when-"));
    tmpDirs.push(root);
    const home = join(root, "home");
    const proj = join(root, "proj");
    const bundled = join(root, "bundled");
    for (const d of [home, proj, bundled]) mkdirSync(d, { recursive: true });
    const mgr = new BoardSkillImportManager({ cwd: proj, home, bundledDir: bundled });
    const text = [
      "---",
      "name: leaky-when",
      "description: Does leaky things kindly.",
      "when-to-use: When the diff touches the harness and https://example.com/x?token=FAKE-SIGNED-VALUE rotates.",
      "---",
      "",
      "# leaky-when",
      "",
      "Body keeps the word diff verbatim for the trust decision.",
      "",
    ].join("\n");
    const out = await mgr.preview({ kind: "paste", text });
    if (!out.ok) throw new Error(`preview failed: ${out.error} ${out.message}`);
    const { preview } = out.value;
    expect(preview.plainWhenToUse).toBeTruthy();
    expect(JARGON.test(preview.plainWhenToUse!)).toBe(false);
    expect(preview.plainWhenToUse).not.toContain("FAKE-SIGNED-VALUE");
    expect(preview.plainWhenToUse).toContain("example.com");
    // Advanced raw field unchanged; body preview stays verbatim.
    expect(preview.whenToUse).toContain("harness");
    expect(preview.plainBodyPreview).toContain("diff verbatim");
  });
});
