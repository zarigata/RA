// tests/board-unsaved-work.test.ts — P9 Board unsaved-work guard
// (2026-12-15, captain priority rule: starter craft/reliability
// above the secret-grammar tail). The composer (50k chars), both
// skill-import text/link fields (300k) and workflow inputs held the
// only copy of unsent words; reload/close lost them silently. The
// guard warns via native beforeunload only while a field differs
// from its last submitted/initial value, and deliberately persists
// NO draft (typed secrets must not be stored, P7). The pure helper
// is extracted from the served client JS and hostile-tested
// directly, so the pins cover the exact code the browser runs.

import { describe, expect, test } from "bun:test";
import { AgentTreeStore, buildBoardState, renderBoard, type BoardState } from "../src/server/web.ts";

function controlledState(): BoardState {
  const state = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp");
  state.intelligence = null;
  state.hybridBench = null;
  state.sessions = [];
  state.tree = [];
  state.moa = [];
  state.swarm = [];
  state.providers = { configured: [], rows: [] };
  state.workflowRuns = [];
  state.compare = null;
  state.compareError = null;
  state.tasks = [];
  state.checkpoints = [];
  return state;
}

const starterHtml = renderBoard(controlledState());
const advancedHtml = renderBoard(controlledState(), { mode: "advanced" });

function clientJs(html: string): string {
  const start = html.lastIndexOf("<script>");
  const end = html.lastIndexOf("</script>");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return html.slice(start + "<script>".length, end);
}

type Count = (pairs: unknown) => number;
function extractCount(html: string): Count {
  const js = clientJs(html);
  const start = js.indexOf("function unsavedWorkCount");
  const end = js.indexOf("// unsaved-work:end", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const factory = new Function(
    `${js.slice(start, end)}\nreturn unsavedWorkCount;`,
  ) as () => Count;
  const count = factory();
  expect(typeof count).toBe("function");
  return count;
}

const count = extractCount(starterHtml);

describe("unsavedWorkCount (extracted client code)", () => {
  test("empty and whitespace-only fields are clean", () => {
    expect(count([])).toBe(0);
    expect(count([["", ""]])).toBe(0);
    expect(count([["   \n\t ", ""]])).toBe(0);
  });

  test("unsent words count; each dirty field counts once", () => {
    expect(count([["build a bakery site", ""]])).toBe(1);
    expect(count([["a", ""], ["b", ""], ["", ""]])).toBe(2);
  });

  test("submitted words are clean; editing after submit is dirty again", () => {
    expect(count([["build it", "build it"]])).toBe(0);
    expect(count([["build it bigger", "build it"]])).toBe(1);
    // Edited back to exactly the submitted words: nothing to lose.
    expect(count([["build it", "build it"]])).toBe(0);
  });

  test("clearing after submit is clean (the saved copy lives in RA)", () => {
    expect(count([["", "build it"]])).toBe(0);
    expect(count([["  ", "build it"]])).toBe(0);
  });

  test("workflow default untouched is clean; changed default is dirty", () => {
    expect(count([["Empty list", "Empty list"]])).toBe(0);
    expect(count([["three cats", "Empty list"]])).toBe(1);
    expect(count([["true", ""]])).toBe(1);
  });

  test("hostile shapes never throw and never trap the user", () => {
    expect(count(null)).toBe(0);
    expect(count(undefined)).toBe(0);
    expect(count("words")).toBe(0);
    expect(count([null, 42, "x", {}, [null, null], [42, "a"], ["a", 42]])).toBe(1);
    expect(count([[undefined, undefined]])).toBe(0);
  });

  test("huge field lists are capped, huge values still compare exactly", () => {
    const many = Array.from({ length: 1000 }, () => ["x", ""]);
    expect(count(many)).toBe(256);
    const huge = "a".repeat(300_000);
    expect(count([[huge, ""]])).toBe(1);
    expect(count([[huge, huge]])).toBe(0);
    expect(count([[huge + "b", huge]])).toBe(1);
  });
});

describe("served Board guard wiring", () => {
  const js = clientJs(starterHtml);

  test("beforeunload warns only when the guard count is positive", () => {
    expect(js).toContain("window.addEventListener('beforeunload'");
    expect(js).toContain("if (unsavedGuardCount() > 0)");
    expect(js).toContain("event.preventDefault()");
  });

  test("composer and both skill-import field pairs are guarded", () => {
    for (const id of [
      "composer-input",
      "skill-import-text",
      "skill-import-url",
      "skill-import-text-adv",
      "skill-import-url-adv",
    ]) {
      expect(js).toContain(`'${id}'`);
    }
    expect(js).toContain("guardField(document.getElementById(id))");
  });

  test("workflow input fields are guarded from their initial value", () => {
    expect(js).toContain("guardField(field)");
  });

  test("accepted submits mark saved; rejected submits do not", () => {
    // Run: only on r.ok with a run snapshot (busy/rejected stays dirty).
    expect(js).toContain("if (r.ok && body.run) {");
    expect(js).toContain("markGuardSaved(composer);");
    // Skill import: only after a confirmed install result.
    expect(js).toContain("markGuardSaved(textEl)");
    expect(js).toContain("markGuardSaved(urlEl)");
    // Workflow launch: only inside the r.ok branch.
    expect(js).toContain("for (const f of Object.values(fields)) markGuardSaved(f)");
  });

  test("no draft persistence: guard stores nothing in web storage", () => {
    const start = js.indexOf("// ---- unsaved-work guard");
    const end = js.indexOf("// table-scroll:start", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const guard = js.slice(start, end);
    expect(guard).not.toContain("localStorage");
    expect(guard).not.toContain("sessionStorage");
    expect(guard).not.toContain("document.cookie");
  });

  test("transient fields are excluded (search, palette, filters)", () => {
    const start = js.indexOf("for (const id of ['composer-input'");
    const end = js.indexOf("// table-scroll:start", start);
    const registration = js.slice(start, end);
    expect(registration).not.toContain("skills-search");
    expect(registration).not.toContain("palette-input");
  });

  test("starter hint teaches the guard in plain words", () => {
    expect(starterHtml).toContain(
      "While words here are unsent, this page will warn you before a reload or close can lose them.",
    );
  });

  test("advanced render carries the same guard", () => {
    const advJs = clientJs(advancedHtml);
    expect(advJs).toContain("function unsavedWorkCount");
    expect(advJs).toContain("window.addEventListener('beforeunload'");
    expect(extractCount(advancedHtml)([["x", ""]])).toBe(1);
  });
});
