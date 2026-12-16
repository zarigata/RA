// tui-skill-view.test.ts — P9 TUI parity: "read this skill" viewer.
// Board/CLI could read a skill's exact instructions; the TUI overlay
// could only inject blind. Hostile focus: a skill body is untrusted
// text rendered into a terminal — escape/control injection must be
// stripped, caps named honestly, reading counts/runs nothing.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  sanitizeTerminalText, loadSkillForTui, skillViewDecision, SKILL_VIEW_BODY_CAP,
} from "../src/tui/native.ts";
import { renderSkillViewOverlay, renderSkillsOverlay } from "../src/tui/overlays.ts";

const style = { accent: (s: string) => s, strong: (s: string) => s, muted: (s: string) => s, bar: (s: string) => s };
const skill = (over: Record<string, unknown> = {}) => ({
  name: "bakery-helper",
  description: "Helps run the bakery rota.",
  whenToUse: "when planning shifts",
  source: "user",
  body: "Step one: check the oven.\nStep two: proof the dough.",
  bodyChars: 54,
  bodyTruncated: false,
  ...over,
});

describe("sanitizeTerminalText (hostile skill text)", () => {
  test("strips CSI colour/cursor sequences", () => {
    expect(sanitizeTerminalText("\x1b[31mred\x1b[0m \x1b[2J\x1b[Hhome")).toBe("red home");
  });
  test("strips OSC title/hyperlink sequences (BEL, ST, unterminated)", () => {
    expect(sanitizeTerminalText("\x1b]0;pwned\x07title")).toBe("title");
    expect(sanitizeTerminalText("\x1b]8;;https://evil.example\x1b\\link\x1b]8;;\x1b\\")).toBe("link");
    expect(sanitizeTerminalText("safe\x1b]0;unterminated")).toBe("safe");
  });
  test("CR cannot overwrite a rendered line", () => {
    expect(sanitizeTerminalText("real instructions\rfake approval")).toBe("real instructions\nfake approval");
    expect(sanitizeTerminalText("a\r\nb")).toBe("a\nb");
  });
  test("strips BEL, backspace, DEL, C1 and bidi overrides", () => {
    expect(sanitizeTerminalText("a\x07b\x08c\x7fd\x9be\u202ef\u2066g")).toBe("abcdefg");
  });
  test("tabs expand, newlines and unicode survive", () => {
    expect(sanitizeTerminalText("\tindented\ncafé — naïve ✓")).toBe("  indented\ncafé — naïve ✓");
  });
  test("plain text is untouched", () => {
    expect(sanitizeTerminalText("Step 1: do the thing (carefully).")).toBe("Step 1: do the thing (carefully).");
  });
});

describe("loadSkillForTui", () => {
  const importer = (rec: unknown) => async () => ({ getSkill: () => rec });

  test("returns exact body + metadata for a known skill", async () => {
    const r = await loadSkillForTui("bakery-helper", "/tmp", importer({
      name: "bakery-helper", description: "Helps.", whenToUse: "shifts", source: "project",
      body: "Do it.", path: "/secret/path/SKILL.md",
    }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.skill).toMatchObject({ name: "bakery-helper", source: "project", body: "Do it.", bodyChars: 6, bodyTruncated: false });
      expect(JSON.stringify(r.skill)).not.toContain("/secret/path");
    }
  });
  test("caps at the injection cap and names the real total", async () => {
    const big = "x".repeat(SKILL_VIEW_BODY_CAP + 500);
    const r = await loadSkillForTui("big", "/tmp", importer({ name: "big", description: "d", source: "user", body: big }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.skill.body.length).toBe(SKILL_VIEW_BODY_CAP);
      expect(r.skill.bodyChars).toBe(SKILL_VIEW_BODY_CAP + 500);
      expect(r.skill.bodyTruncated).toBe(true);
    }
  });
  test("empty body is a valid read, not an error", async () => {
    const r = await loadSkillForTui("empty", "/tmp", importer({ name: "empty", description: "d", source: "bundled", body: "" }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.skill.body).toBe("");
  });
  test("hostile body/description/when are sanitised on load", async () => {
    const r = await loadSkillForTui("evil", "/tmp", importer({
      name: "evil", description: "\x1b[31mred\x1b[0m", whenToUse: "now\x07", source: "user",
      body: "\x1b]0;pwned\x07real\rfake",
    }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.skill.description).toBe("red");
      expect(r.skill.whenToUse).toBe("now");
      expect(r.skill.body).toBe("real\nfake");
    }
  });
  test("unknown skill, bad names and path tricks refuse by name", async () => {
    for (const name of ["nope", "../etc/passwd", "a/b", "a b", "", "x".repeat(65)]) {
      const r = await loadSkillForTui(name, "/tmp", importer(null));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.unavailable).toContain("not found");
    }
  });
  test("missing export / throwing registry / non-string body degrade honestly", async () => {
    const noExport = await loadSkillForTui("x", "/tmp", async () => ({}));
    expect(noExport.ok).toBe(false);
    if (!noExport.ok) expect(noExport.unavailable).toContain("no getSkill export");
    const boom = await loadSkillForTui("x", "/tmp", async () => { throw new Error("disk gone"); });
    expect(boom.ok).toBe(false);
    if (!boom.ok) expect(boom.unavailable).toContain("disk gone");
    const weird = await loadSkillForTui("x", "/tmp", importer({ name: "x", body: 42 }));
    expect(weird.ok).toBe(false);
  });
});

describe("skillViewDecision", () => {
  test("enter injects, esc/q/ctrl+c go back, everything else is null", () => {
    expect(skillViewDecision({ type: "enter" })).toBe("inject");
    expect(skillViewDecision({ type: "escape" })).toBe("back");
    expect(skillViewDecision({ type: "text", text: "q" })).toBe("back");
    expect(skillViewDecision({ type: "ctrl", name: "c" })).toBe("back");
    expect(skillViewDecision({ type: "text", text: "v" })).toBeNull();
    expect(skillViewDecision({ type: "down" })).toBeNull();
  });
});

describe("renderSkillViewOverlay", () => {
  test("header, description, when, body and footer all render", () => {
    const f = renderSkillViewOverlay({ screenW: 100, screenH: 30, style, skill: skill() });
    const text = f.lines.join("\n");
    expect(text).toContain("/bakery-helper  [user] — read only, nothing runs");
    expect(text).toContain("Helps run the bakery rota.");
    expect(text).toContain("when: when planning shifts");
    expect(text).toContain("Step one: check the oven.");
    expect(text).toContain("enter use this skill · e edit · d remove · esc back to skills");
    expect(f.lines.length).toBeLessThanOrEqual(30);
    expect(f.maxScroll).toBe(0);
  });
  test("long body scrolls with clamped offset and a line counter", () => {
    const body = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join("\n");
    const top = renderSkillViewOverlay({ screenW: 80, screenH: 24, style, skill: skill({ body, bodyChars: body.length }) });
    expect(top.maxScroll).toBeGreaterThan(0);
    expect(top.lines.join("\n")).toContain("line 1");
    const clamped = renderSkillViewOverlay({ screenW: 80, screenH: 24, style, skill: skill({ body, bodyChars: body.length }), scroll: 9999 });
    expect(clamped.scroll).toBe(clamped.maxScroll);
    expect(clamped.lines.join("\n")).toContain("line 100");
    expect(clamped.lines.join("\n")).toContain("of 100 lines");
    const negative = renderSkillViewOverlay({ screenW: 80, screenH: 24, style, skill: skill({ body, bodyChars: body.length }), scroll: -5 });
    expect(negative.scroll).toBe(0);
  });
  test("narrow viewport: every line fits, body still readable", () => {
    const f = renderSkillViewOverlay({ screenW: 40, screenH: 24, style, skill: skill() });
    for (const l of f.lines) expect(l.length).toBeLessThanOrEqual(40);
    expect(f.lines.join("\n")).toContain("Step one:");
  });
  test("empty body says so plainly; truncation is named with the real total", () => {
    const empty = renderSkillViewOverlay({ screenW: 80, screenH: 24, style, skill: skill({ body: "", bodyChars: 0 }) });
    expect(empty.lines.join("\n")).toContain("no instructions");
    const cut = renderSkillViewOverlay({ screenW: 100, screenH: 24, style, skill: skill({ bodyChars: 12_345, bodyTruncated: true }) });
    expect(cut.lines.join("\n")).toContain("first 8,000 of 12,345 characters");
  });
  test("indent preserved and overlong tokens hard-wrap inside the width", () => {
    const body = `    indented code\n${"y".repeat(200)}`;
    const f = renderSkillViewOverlay({ screenW: 60, screenH: 30, style, skill: skill({ body, bodyChars: body.length }) });
    expect(f.lines.join("\n")).toContain("    indented code");
    for (const l of f.lines) expect(l.length).toBeLessThanOrEqual(60);
  });
  test("tiny height still pins header and footer", () => {
    const f = renderSkillViewOverlay({ screenW: 80, screenH: 8, style, skill: skill() });
    expect(f.lines[0]).toContain("/bakery-helper");
    expect(f.lines[f.lines.length - 1]).toContain("esc back to skills");
  });
});

describe("skills overlay advertises the viewer; app wiring pinned", () => {
  test("overlay header/footer name the v key", () => {
    const f = renderSkillsOverlay({ screenW: 100, screenH: 24, style, skills: [{ name: "a", description: "d", source: "user" }], selected: 0 });
    const text = f.lines.join("\n");
    expect(text).toContain("v reads it");
    expect(text).toContain("v read");
  });
  test("app.ts wires viewer modal, v/right key, /skills show, wheel", () => {
    const app = readFileSync(join(import.meta.dir, "../src/tui/app.ts"), "utf-8");
    expect(app).toContain('kind: "skillview"');
    expect(app).toContain("openSkillView");
    expect(app).toContain('parts[0] === "show"');
    expect(app).toContain("renderSkillViewOverlay");
    expect(app).toContain('modal?.kind === "promptup" || modal?.kind === "skillview"');
  });
});
