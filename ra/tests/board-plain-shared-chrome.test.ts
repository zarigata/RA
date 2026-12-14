// tests/board-plain-shared-chrome.test.ts — P9 loop: starter
// shared-chrome plain words. The workflow empty state told Starter
// to create one "from the terminal with ra workflow new <name>",
// and the shared palette/skip-link spoke operator ("Commands",
// "command palette", "Write a request (composer)", bare "starter"
// hints, "Skip to the composer"). Starter now reads plain words;
// the Advanced workflow empty state keeps the exact terminal
// command, and palette actions/modes are unchanged. Mocked lane
// only — no model, no paid API.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { AgentTreeStore, buildBoardState, renderBoard } from "../src/server/web.ts";

const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"));
const advanced = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"), { mode: "advanced" });
const client = readFileSync(new URL("../src/server/web.ts", import.meta.url), "utf8");

describe("workflow empty state plain words", () => {
  test("starter branch is plain, advanced branch keeps the terminal command", () => {
    const start = client.indexOf("function wfRenderList()");
    const slice = client.slice(start, client.indexOf("function wfSelectedSummary()", start));
    // The terminal command exists exactly once, behind the detail arm.
    expect(slice.split("ra workflow new").length - 1).toBe(1);
    expect(slice).toContain("detail\n        ? 'Workflows are saved multi-step plans. Create one from the terminal");
    expect(slice).toContain("None are saved yet — that is normal, and everything above works without them.");
    expect(slice).toContain("If one is set up for you, it will appear here with its plan ready to preview before anything runs.");
    // No other terminal/CLI instruction rides the empty state.
    const empty = slice.slice(slice.indexOf("teaching-empty"), slice.indexOf("continue;"));
    expect(empty.toLowerCase()).not.toContain("cli");
    expect(empty.split("terminal").length - 1).toBe(1);
  });
});

describe("palette + skip-link plain words", () => {
  test("shared chrome says quick actions, never command palette/composer", () => {
    for (const page of [html, advanced]) {
      expect(page).toContain('aria-label="Open quick actions">Quick actions<kbd>Ctrl K</kbd>');
      expect(page).toContain('aria-label="Quick actions"');
      expect(page).toContain('placeholder="Type what you want to do…" aria-label="Search quick actions"');
      expect(page).toContain('aria-label="Quick actions">');
      expect(page).toContain(">Skip to writing your request</a>");
      expect(page).toContain("<span>Write a request</span>");
      expect(page).not.toContain("command palette");
      expect(page).not.toContain("Type a command");
      expect(page).not.toContain("Write a request (composer)");
      expect(page).not.toContain("Skip to the composer");
      expect(page).not.toContain('<span class="palette-hint">starter</span>');
      expect(page).not.toContain('<span class="palette-hint">starter ·');
    }
  });

  test("palette actions and mode gating unchanged (hostile: no entry lost)", () => {
    for (const action of [
      "mode-starter", "mode-advanced", "focus-composer", "promptup", "run",
      "read-conversation", "run-workflow", "undo", "add-skill", "remove-skill",
      "jump-board-section", "jump-moa-section", "jump-harness-section",
    ]) expect(html).toContain(`data-action="${action}"`);
    // Advanced-only jumps stay advanced-only; plain entries stay both-mode.
    expect(html).toContain('data-action="jump-moa-section" data-palette-mode="advanced"');
    expect(html).toContain('data-action="focus-composer" data-palette-mode="both"');
    expect(html).toContain('<span class="palette-hint">plain words</span>');
    expect(html).toContain('<span class="palette-hint">plain words · plan preview first</span>');
    // Keyboard contract untouched.
    expect(html).toContain("Arrow keys to choose · Enter to go · Esc to close · Ctrl+K anywhere opens this");
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('role="combobox"');
  });

  test("narrow palette rule follows the base rule (cascade pin)", () => {
    const base = html.indexOf("#palette{position:fixed");
    const narrow = html.lastIndexOf("@media(max-width:640px){#palette{left:var(--s3);right:var(--s3);width:auto;margin-left:0}}");
    expect(base).toBeGreaterThan(-1);
    expect(narrow).toBeGreaterThan(base);
  });

  test("empty/huge/offline chrome: static text, no interpolation to break", () => {
    // Chrome is server-rendered static copy: an empty board (no
    // tasks/sessions/models) still carries it whole, and nothing in
    // it interpolates user or server data.
    const palette = html.slice(html.indexOf('id="palette-backdrop"'), html.indexOf("<script"));
    expect(palette).not.toContain("${");
    expect(palette).not.toContain("undefined");
    expect(palette).not.toContain("NaN");
  });
});
