// tui-skill-filter.test.ts — P9 TUI parity: skills browser
// search/filter. Board search + palette could find a skill by
// words; the TUI `/skills` browser was a plain ↑↓ list. `/` (or
// typing) opens a filter line: plain words, case-insensitive
// substring on name+description+when-to-use, selection clamps to
// matches, esc clears before closing, enter/v/e/d/n/i/p act on
// the filtered selection, empty result teaches + names the way
// back. Pure reducer over the loaded list; hostile focus: huge/
// control filter text, no-match, selection clamp, esc layering,
// actions on the filtered row, narrow render, never mutates.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  filterSkills, sanitizeSkillFilterText, selectedFilteredSkill,
  skillBrowserKey, SKILL_FILTER_CAP,
  type SkillBrowserState, type SkillSummary,
} from "../src/tui/native.ts";
import { renderSkillsOverlay } from "../src/tui/overlays.ts";

const style = {
  accent: (s: string) => s, strong: (s: string) => s,
  muted: (s: string) => s, bar: (s: string) => s,
};

const skills: SkillSummary[] = [
  { name: "promptup", description: "Improve a rough prompt before sending it.", whenToUse: "When a draft feels vague.", source: "bundled" },
  { name: "code-review", description: "Review a diff for bugs and risks.", whenToUse: "Before merging a change.", source: "bundled" },
  { name: "bakery-rota", description: "Plan the bakery staff rota for the week.", whenToUse: "When scheduling shifts.", source: "user" },
  { name: "deploy-check", description: "Check a release is safe to ship.", whenToUse: "Before a production deploy.", source: "project" },
];

const browse = (filter = "", selected = 0): SkillBrowserState => ({ filter, filtering: false, selected });
const typing = (filter = "", selected = 0): SkillBrowserState => ({ filter, filtering: true, selected });
const text = (t: string) => ({ type: "text", text: t });

function typeWords(state: SkillBrowserState, words: string): SkillBrowserState {
  let s = state;
  for (const ch of words) s = skillBrowserKey(s, skills, text(ch)).state;
  return s;
}

describe("filter matching", () => {
  test("empty/whitespace filter matches all, as a fresh array", () => {
    const all = filterSkills(skills, "");
    expect(all.map((s) => s.name)).toEqual(skills.map((s) => s.name));
    expect(all).not.toBe(skills);
    expect(filterSkills(skills, "   ")).toHaveLength(4);
  });
  test("case-insensitive substring on name, description, and when-to-use", () => {
    expect(filterSkills(skills, "REVIEW").map((s) => s.name)).toEqual(["code-review"]);
    expect(filterSkills(skills, "bakery").map((s) => s.name)).toEqual(["bakery-rota"]);
    expect(filterSkills(skills, "shifts").map((s) => s.name)).toEqual(["bakery-rota"]);
    expect(filterSkills(skills, "vague").map((s) => s.name)).toEqual(["promptup"]);
  });
  test("every typed word must match; hyphens read as spaces; no fuzzy", () => {
    expect(filterSkills(skills, "review diff").map((s) => s.name)).toEqual(["code-review"]);
    expect(filterSkills(skills, "review bakery")).toEqual([]);
    expect(filterSkills(skills, "code review").map((s) => s.name)).toEqual(["code-review"]);
    expect(filterSkills(skills, "code-review").map((s) => s.name)).toEqual(["code-review"]);
    expect(filterSkills(skills, "rvw")).toEqual([]);
    expect(filterSkills(skills, "bundled")).toEqual([]); // source is not searched
  });
  test("filtering never mutates the list or its skills", () => {
    const before = JSON.stringify(skills);
    filterSkills(skills, "review");
    skillBrowserKey(typing("review", 0), skills, text("x"));
    expect(JSON.stringify(skills)).toBe(before);
  });
});

describe("hostile filter text", () => {
  test("huge filter text is capped, typed or pasted", () => {
    const huge = "a".repeat(100_000);
    expect([...sanitizeSkillFilterText(huge)]).toHaveLength(SKILL_FILTER_CAP);
    const r = skillBrowserKey(typing(), skills, { type: "paste", text: huge });
    expect([...r.state.filter]).toHaveLength(SKILL_FILTER_CAP);
    const grown = skillBrowserKey(typing("a".repeat(SKILL_FILTER_CAP)), skills, text("b"));
    expect([...grown.state.filter]).toHaveLength(SKILL_FILTER_CAP);
  });
  test("control/escape sequences are stripped, never stored or echoed", () => {
    const hostile = "\x1b[31mred\x1b]0;pwned\x07\x00\x07 review\r\n\x1b[2J";
    const clean = sanitizeSkillFilterText(hostile);
    expect(clean).not.toContain("\x1b");
    expect(clean).not.toContain("pwned");
    expect(clean).toContain("red");
    const r = skillBrowserKey(typing(), skills, { type: "paste", text: hostile });
    expect(r.state.filter).not.toContain("\x1b");
    const frame = renderSkillsOverlay({
      screenW: 100, screenH: 24, style, skills: [], selected: 0,
      filter: hostile, filtering: true, total: skills.length,
    }).lines.join("\n");
    expect(frame).not.toContain("\x1b");
    expect(frame).not.toContain("pwned");
  });
  test("bidi overrides and newlines cannot paint over the browser", () => {
    const clean = sanitizeSkillFilterText("rev\u202eiew\nnext\tline");
    expect(clean).not.toContain("\u202e");
    expect(clean).not.toContain("\n");
    expect(clean).toContain("next line");
  });
});

describe("browser key layering", () => {
  test("/ opens the filter line; typing letters are filter text, enter applies", () => {
    let r = skillBrowserKey(browse(), skills, text("/"));
    expect(r.state).toEqual({ filter: "", filtering: true, selected: 0 });
    // v/e are letters while typing, not view/edit actions.
    const typed = typeWords(r.state, "review");
    expect(typed.filter).toBe("review");
    expect(typed.filtering).toBe(true);
    r = skillBrowserKey(typed, skills, { type: "enter" });
    expect(r.action).toBe("none");
    expect(r.state).toEqual({ filter: "review", filtering: false, selected: 0 });
    expect(selectedFilteredSkill(r.state, skills)?.name).toBe("code-review");
  });
  test("typing a plain letter while browsing starts a fresh filter", () => {
    const r = skillBrowserKey(browse("review", 0), skills, text("b"));
    expect(r.state.filter).toBe("b");
    expect(r.state.filtering).toBe(true);
    // The previously selected skill still matches "b", so it stays selected.
    expect(selectedFilteredSkill(r.state, skills)?.name).toBe("code-review");
    const pasted = skillBrowserKey(browse(), skills, { type: "paste", text: "bakery rota" });
    expect(pasted.state.filter).toBe("bakery rota");
    expect(selectedFilteredSkill(pasted.state, skills)?.name).toBe("bakery-rota");
  });
  test("esc clears the filter before it closes the browser", () => {
    // While typing: esc clears + back to browsing, selection lands
    // on the same skill in the full list.
    const whileTyping = skillBrowserKey(typing("bakery", 0), skills, { type: "escape" });
    expect(whileTyping.action).toBe("none");
    expect(whileTyping.state).toEqual({ filter: "", filtering: false, selected: 2 });
    // Browsing with an applied filter: esc clears, does not close.
    const applied = skillBrowserKey(browse("deploy", 0), skills, { type: "escape" });
    expect(applied.action).toBe("none");
    expect(applied.state).toEqual({ filter: "", filtering: false, selected: 3 });
    // No filter: esc closes. Ctrl+C always closes.
    expect(skillBrowserKey(browse(), skills, { type: "escape" }).action).toBe("close");
    expect(skillBrowserKey(typing("review"), skills, { type: "ctrl", name: "c" }).action).toBe("close");
  });
  test("backspace edits (and reopens an applied filter); ctrl+u clears the line", () => {
    const edited = skillBrowserKey(typing("reviewx"), skills, { type: "backspace" });
    expect(edited.state.filter).toBe("review");
    const reopened = skillBrowserKey(browse("review"), skills, { type: "backspace" });
    expect(reopened.state).toEqual({ filter: "revie", filtering: true, selected: 0 });
    const cleared = skillBrowserKey(typing("review"), skills, { type: "ctrl", name: "u" });
    expect(cleared.state.filter).toBe("");
    expect(cleared.state.filtering).toBe(true);
  });
  test("/ reopens an applied filter for editing", () => {
    const r = skillBrowserKey(browse("review", 0), skills, text("/"));
    expect(r.state).toEqual({ filter: "review", filtering: true, selected: 0 });
  });
});

describe("selection clamps to matches", () => {
  test("narrowing the filter clamps selection; keeping the skill keeps it", () => {
    // Selected deploy-check (full index 3); filter to one match.
    const narrowed = typeWords(browse("", 3), "bakery");
    expect(narrowed.selected).toBe(0);
    expect(selectedFilteredSkill(narrowed, skills)?.name).toBe("bakery-rota");
    // Filter that still contains the selected skill keeps it selected.
    const kept = typeWords(browse("", 2), "a");
    expect(selectedFilteredSkill(kept, skills)?.name).toBe("bakery-rota");
  });
  test("up/down move within matches only, at both ends", () => {
    let s = browse("e", 0); // promptup? no e... matches: code-review, bakery-rota? (week), deploy-check
    const names = filterSkills(skills, "e").map((x) => x.name);
    expect(names.length).toBeGreaterThan(1);
    s = skillBrowserKey(s, skills, { type: "up" }).state;
    expect(s.selected).toBe(0);
    for (let i = 0; i < 10; i++) s = skillBrowserKey(s, skills, { type: "down" }).state;
    expect(s.selected).toBe(names.length - 1);
    // Same while typing.
    const t = skillBrowserKey(typing("e", 0), skills, { type: "down" }).state;
    expect(t.selected).toBe(1);
  });
  test("no match: selection is 0, no skill, enter/v/e/d do nothing", () => {
    const s = browse("zzzz", 0);
    expect(selectedFilteredSkill(s, skills)).toBeUndefined();
    for (const key of [{ type: "enter" }, { type: "right" }, text("v"), text("e"), text("d")]) {
      const r = skillBrowserKey(s, skills, key);
      expect(r.action).toBe("none");
      expect(r.skill).toBeUndefined();
    }
    expect(skillBrowserKey(s, skills, { type: "down" }).state.selected).toBe(0);
  });
});

describe("actions on the filtered row", () => {
  test("enter/v/e/d act on the filtered selection, not the full-list index", () => {
    const s = browse("bakery", 0); // full-list index 0 is promptup
    expect(skillBrowserKey(s, skills, { type: "enter" })).toMatchObject({ action: "inject", skill: { name: "bakery-rota" } });
    expect(skillBrowserKey(s, skills, text("v"))).toMatchObject({ action: "view", skill: { name: "bakery-rota" } });
    expect(skillBrowserKey(s, skills, { type: "right" })).toMatchObject({ action: "view", skill: { name: "bakery-rota" } });
    expect(skillBrowserKey(s, skills, text("e"))).toMatchObject({ action: "edit", skill: { name: "bakery-rota" } });
    expect(skillBrowserKey(s, skills, text("d"))).toMatchObject({ action: "remove", skill: { name: "bakery-rota", source: "user" } });
  });
  test("n/i/p work with a filter applied and at no match", () => {
    for (const s of [browse("bakery"), browse("zzzz"), browse()]) {
      expect(skillBrowserKey(s, skills, text("n")).action).toBe("new");
      expect(skillBrowserKey(s, skills, text("i")).action).toBe("import");
      expect(skillBrowserKey(s, skills, text("p")).action).toBe("paste");
    }
  });
  test("uppercase action keys still act; other keys are inert while browsing", () => {
    expect(skillBrowserKey(browse("bakery"), skills, text("V")).action).toBe("view");
    expect(skillBrowserKey(browse(), skills, { type: "tab" }).action).toBe("none");
    expect(skillBrowserKey(browse(), skills, text(" ")).action).toBe("none");
  });
});

describe("rendering", () => {
  test("filter line shows words, match count, and the way out (desktop + narrow)", () => {
    const matches = filterSkills(skills, "review");
    const wide = renderSkillsOverlay({
      screenW: 110, screenH: 24, style, skills: matches, selected: 0,
      filter: "review", filtering: true, total: skills.length,
    }).lines.join("\n");
    expect(wide).toContain("find: review▌");
    expect(wide).toContain("1 of 4 match");
    expect(wide).toContain("enter applies");
    expect(wide).toContain("/code-review");
    expect(wide).not.toContain("/bakery-rota");
    const applied = renderSkillsOverlay({
      screenW: 110, screenH: 24, style, skills: matches, selected: 0,
      filter: "review", filtering: false, total: skills.length,
    }).lines.join("\n");
    expect(applied).toContain("showing 1 of 4 for “review”");
    expect(applied).toContain("esc clears");
    const narrow = renderSkillsOverlay({
      screenW: 44, screenH: 24, style, skills: matches, selected: 0,
      filter: "review", filtering: true, total: skills.length,
    });
    for (const line of narrow.lines) expect(line.length).toBeLessThanOrEqual(44);
    expect(narrow.lines.join("\n")).toContain("find: review");
    expect(narrow.lines.join("\n")).toContain("esc clears");
  });
  test("no-match state teaches and names the way back; n/i/p still advertised", () => {
    for (const w of [110, 44]) {
      const frame = renderSkillsOverlay({
        screenW: w, screenH: 24, style, skills: [], selected: 0,
        filter: "zzzz", filtering: false, total: skills.length,
      });
      const textOut = frame.lines.join(" ").replace(/\s+/g, " ");
      expect(textOut).toContain("No skills match");
      expect(textOut).toContain("esc clears it and shows all 4 skills");
      expect(textOut).toContain("n makes your own");
      for (const line of frame.lines) expect(line.length).toBeLessThanOrEqual(w);
      expect(frame.hit.size).toBe(0);
    }
  });
  test("hitboxes index the filtered rows; long filter echoes its tail", () => {
    const matches = filterSkills(skills, "e");
    const frame = renderSkillsOverlay({
      screenW: 100, screenH: 24, style, skills: matches, selected: 1,
      filter: "e", filtering: false, total: skills.length,
    });
    expect(frame.hit.size).toBe(matches.length);
    expect([...frame.hit.values()]).toEqual(matches.map((_, i) => i));
    const long = renderSkillsOverlay({
      screenW: 60, screenH: 24, style, skills: [], selected: 0,
      filter: "x".repeat(150) + "tailword", filtering: true, total: skills.length,
    }).lines.join("\n");
    expect(long).toContain("tailword");
  });
  test("unfiltered browser advertises / find in header and footer tiers", () => {
    const wide = renderSkillsOverlay({ screenW: 120, screenH: 24, style, skills, selected: 0 }).lines.join("\n");
    expect(wide).toContain("/ find");
    expect(wide).toContain("p add by pasting");
    const mid = renderSkillsOverlay({ screenW: 100, screenH: 24, style, skills, selected: 0 }).lines.join("\n");
    expect(mid).toContain("↑↓ select");
    expect(mid).toContain("/ find");
    expect(mid).toContain("d remove");
    const narrow = renderSkillsOverlay({ screenW: 44, screenH: 24, style, skills, selected: 0 }).lines.join("\n");
    expect(narrow).toContain("/ find");
    expect(narrow).toContain("v e n i p d");
  });
  test("app wiring pins: reducer owns browser keys, back-state carries the filter", () => {
    const app = readFileSync(join(import.meta.dir, "../src/tui/app.ts"), "utf-8");
    expect(app).toContain("skillBrowserKey(");
    expect(app).toContain("filterSkills(modal.skills, modal.filter");
    expect(app).toContain("openSkillNew({ skills: modal.skills");
    expect(app).toContain('editSkill(sk.name, { kind: "list"');
  });
});
