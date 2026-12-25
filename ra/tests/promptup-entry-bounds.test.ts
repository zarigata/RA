// tests/promptup-entry-bounds.test.ts — W1-m hostile-bounds: promptup
// project-conventions entry delegates (promptUpLocal project shape,
// extractConventions). The project shape is caller/on-disk-derived: a
// hostile source must never break the idempotence RegExp or echo
// ESC/newlines, conventions fold bounded (<=40 pool, <=200 chars,
// control/format stripped), counts stay sane, junk/getters never
// raw-throw, and a junk prompt is refused by name (type only).
// Valid loader output is byte-identical. Recorded/mocked only.
import { describe, expect, test } from "bun:test";
import {
  extractConventions, promptUp, promptUpLocal,
  PROJECT_REDACTIONS_MAX, PROJECT_SKIPPED_MAX_CHARS,
  type ProjectConventions,
} from "../src/promptup.ts";

const ESC = "";
// biome-ignore lint/suspicious/noExplicitAny: hostile entry values
const hostile = (v: unknown): any => v;
const PROMPT = "fix the bug and run tests";
const valid: ProjectConventions = {
  source: "AGENTS.md",
  conventions: ["always run tests before commit"],
  truncated: false,
  redactions: 0,
};

describe("promptup entry bounds", () => {
  test("valid project folds byte-identical to the pre-bounds shape", () => {
    const r = promptUpLocal(PROMPT, { project: valid });
    expect(r.improved).toContain("## Project conventions (from AGENTS.md)\n- Always run tests before commit.");
    expect(r.project).toEqual({ source: "AGENTS.md", folded: 1, truncated: false, redactions: 0, conflicts: 0 });
    expect(promptUpLocal(PROMPT).project).toBeUndefined();
  });

  test("hostile source is ignored whole, never regex-injected or echoed", () => {
    for (const source of [`${ESC}[31mEVIL\n${"z".repeat(5000)}`, "AGENTS.md[", "../../etc/passwd", "", 42, null]) {
      const r = promptUpLocal(PROMPT, { project: hostile({ ...valid, source }) });
      expect(r).toEqual(promptUpLocal(PROMPT));
      expect(r.improved).not.toContain(ESC);
    }
  });

  test("junk conventions shape/items never raw-throw or fold", () => {
    for (const conventions of ["always run tests", null, 42, {}, [null, 42, {}, ["x"], "", "   "]]) {
      const r = promptUpLocal(PROMPT, { project: hostile({ ...valid, conventions }) });
      expect(r.improved).not.toContain("Project conventions");
    }
  });

  test("huge/control-char conventions fold bounded and labelled truncated", () => {
    const r = promptUpLocal(PROMPT, {
      project: { ...valid, conventions: [`always run tests ${ESC}[31m${"y".repeat(100_000)}`] },
    });
    expect(r.improved.length).toBeLessThan(1000);
    expect(r.improved).not.toContain(ESC);
    expect(r.project?.truncated).toBe(true);
    for (const c of r.changes) expect(c.why.length).toBeLessThan(400);
  });

  test("convention pool is capped before scoring", () => {
    const many = Array.from({ length: 100_000 }, (_, i) => `always run tests ${i}`);
    const r = promptUpLocal(PROMPT, { project: { ...valid, conventions: many } });
    expect(r.project?.folded).toBeLessThanOrEqual(6);
    expect(r.project?.truncated).toBe(true);
    expect(r.improved.length).toBeLessThan(2000);
  });

  test("redactions/skipped counts and text stay sane and bounded", () => {
    const junk = promptUpLocal(PROMPT, { project: hostile({ ...valid, redactions: "5" }) });
    expect(junk.changes.some((c) => c.kind === "project-redacted")).toBe(false);
    const huge = promptUpLocal(PROMPT, { project: { ...valid, redactions: 1e308 } });
    expect(huge.project?.redactions).toBe(PROJECT_REDACTIONS_MAX);
    expect(huge.changes.find((c) => c.kind === "project-redacted")?.why).not.toContain("1e+308");
    const skipped = promptUpLocal(PROMPT, {
      project: { ...valid, conventions: [], skipped: `${ESC}[31m${"q".repeat(100_000)}` },
    });
    const why = skipped.changes.find((c) => c.kind === "project-skipped")?.why ?? "";
    expect(why).not.toContain(ESC);
    expect(why.length).toBeLessThan(PROJECT_SKIPPED_MAX_CHARS + 120);
  });

  test("throwing getters degrade to the base result", async () => {
    const evilProject = Object.defineProperty({}, "source", {
      get() { throw new Error(`boom ${ESC} secret`); },
    });
    expect(promptUpLocal(PROMPT, { project: hostile(evilProject) })).toEqual(promptUpLocal(PROMPT));
    const evilOpts = Object.defineProperty({}, "project", {
      get() { throw new Error("boom"); },
    });
    expect(promptUpLocal(PROMPT, hostile(evilOpts))).toEqual(promptUpLocal(PROMPT));
    const evilPolish = Object.defineProperty({}, "polish", {
      get() { throw new Error("boom"); },
    });
    expect(await promptUp(PROMPT, hostile(evilPolish))).toEqual(promptUpLocal(PROMPT));
  });

  test("junk prompt refused by name; extractConventions junk/huge-line bounded", () => {
    for (const junk of [null, 42, ["fix"], { prompt: "fix" }]) {
      expect(() => promptUpLocal(hostile(junk))).toThrow(/promptup: prompt refused: (object|number|array) \(expected a string\)/);
    }
    for (const junk of [null, 42, ["- must test"], {}]) {
      expect(extractConventions(hostile(junk))).toEqual({ conventions: [], truncated: false });
    }
    const huge = extractConventions(`- must ${"x".repeat(5_000_000)}`);
    expect(huge.truncated).toBe(true);
    expect(huge.conventions[0]!.length).toBeLessThanOrEqual(200);
    // Valid extraction unchanged.
    expect(extractConventions("- always run tests before commit\n")).toEqual({
      conventions: ["always run tests before commit"], truncated: false,
    });
  });
});
