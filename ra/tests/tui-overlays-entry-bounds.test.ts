import { describe, expect, test } from "bun:test";
import {
  renderMenuOverlay, renderShortcutsOverlay, renderOnboardingOverlay,
  renderSetupOverlay, renderSkillsOverlay, renderSkillViewOverlay,
  renderSkillNewOverlay, renderSkillNewPreviewOverlay,
  renderSkillRemovePreviewOverlay, renderSkillImportOverlay,
  renderSkillPasteOverlay, renderSkillImportPreviewOverlay,
  renderPromptUpOverlay,
  OVERLAY_LABEL_MAX_CHARS, OVERLAY_BODY_SCAN_MAX_CHARS,
} from "../src/tui/overlays.ts";

// W1-m delegate beyond tui/palette (loop 2346Z): explorer.ts was
// already entry-bounded, overlays.ts only clamped screen dims —
// null/junk opts, entries, themes, skills and preview fields
// raw-threw (throwing getters included), display text echoed
// ANSI/OSC/control, and a 1M-char paste line hung the wrap.
// Offline only; valid inputs byte-identical (snapshot proof in
// claim file ra-loop-2026-12-25-2346).

const st = {
  accent: (s: string) => s, strong: (s: string) => s,
  muted: (s: string) => s, bar: (s: string) => s,
};
const evil = "\x1b]8;;http://x\x07LINK\x1b]8;;\x07\x1b[2J\x07\x00";
const getter = (o: Record<string, unknown>, k: string) =>
  Object.defineProperty(o, k, { get() { throw new Error("boom"); } });
const noEsc = (v: unknown) =>
  expect(JSON.stringify(v, (_k, x) => (x instanceof Map ? [...x] : x))).not.toContain("\x1b");

describe("tui overlays entry bounds (W1-m)", () => {
  test("null/junk opts and throwing getters degrade, never throw", () => {
    noEsc(renderMenuOverlay(null as never));
    noEsc(renderShortcutsOverlay({ screenW: 80, screenH: 24, style: null, themeName: evil } as never));
    noEsc(renderSkillsOverlay(null as never));
    noEsc(renderPromptUpOverlay(null as never));
    const frame = renderMenuOverlay({
      base: "x", screenW: 80, screenH: 24, x: NaN, y: Infinity, title: evil,
      entries: [null, 42, getter({}, "label"), { label: "Quit" }],
      selected: NaN, style: { accent: () => { throw new Error("style"); } },
    } as never);
    noEsc(frame);
    // junk rows blanked, click indexes of later valid rows preserved
    expect([...frame.hitbox.values()]).toEqual([0, 1, 2, 3]);
    expect(frame.lines.map((l) => l.text).join("\n")).toContain("Quit");
  });

  test("hostile display text is control-stripped in every overlay", () => {
    noEsc(renderOnboardingOverlay({ screenW: 80, screenH: 24, style: st, step: 1,
      themes: [null, { id: evil, name: evil }], selectedTheme: 0, version: evil } as never));
    noEsc(renderSetupOverlay({ screenW: 80, screenH: 24, style: st, phase: "pick",
      scanLines: [evil, 42], found: null, small: evil, big: evil, selected: 0, version: evil } as never));
    noEsc(renderSkillsOverlay({ screenW: 80, screenH: 24, style: st,
      skills: [null, { name: evil, description: evil, source: evil, trustLines: [evil, 42] }],
      selected: 1, filter: evil, total: NaN } as never));
    noEsc(renderSkillViewOverlay({ screenW: 80, screenH: 24, style: st,
      skill: { name: evil, description: evil, source: evil, body: evil,
        bodyChars: NaN, bodyTruncated: true, trustLines: [42] }, scroll: NaN } as never));
    noEsc(renderSkillNewOverlay({ screenW: 80, screenH: 24, style: st,
      form: { step: 9, title: evil, description: evil, whenToUse: evil, error: evil } } as never));
    noEsc(renderSkillNewPreviewOverlay({ screenW: 80, screenH: 24, style: st,
      preview: { name: evil, plainSummary: evil, shadowPlain: evil,
        plainWarnings: [evil, null], targetPath: evil } } as never));
    noEsc(renderSkillRemovePreviewOverlay({ screenW: 80, screenH: 24, style: st,
      preview: { plainName: evil, summary: evil, livesPlain: evil, shadowPlain: evil,
        usagePlain: evil, plainWarnings: [null], privateFile: true, dir: evil,
        fileCount: NaN, totalBytes: Infinity } } as never));
    noEsc(renderSkillImportOverlay({ screenW: 80, screenH: 24, style: st,
      form: { url: evil, target: "x", error: evil } } as never));
    noEsc(renderSkillImportPreviewOverlay({ screenW: 80, screenH: 24, style: st,
      preview: { name: evil, plainName: evil, plainSummary: evil, plainDescription: evil,
        sourcePlain: evil, targetPlain: evil, plainWarnings: [null], privateFile: true,
        secretCount: 1, requiresForce: false, sha256Short: evil, bytes: NaN,
        plainBodyPreview: evil, bodyTruncated: true, targetDir: evil } } as never));
    noEsc(renderPromptUpOverlay({ screenW: 80, screenH: 24, style: st,
      original: evil, improved: `${evil}z`,
      changes: [null, { kind: evil, why: evil }], source: evil, scroll: NaN } as never));
  });

  test("huge inputs are scan-capped before wrapping (no hang, no flood)", () => {
    const paste = renderSkillPasteOverlay({ screenW: 80, screenH: 24, style: st,
      form: { text: evil + "y".repeat(OVERLAY_BODY_SCAN_MAX_CHARS), target: "user", error: evil } } as never);
    noEsc(paste);
    expect(paste.length).toBeLessThanOrEqual(24);
    const view = renderSkillViewOverlay({ screenW: 80, screenH: 24, style: st,
      skill: { name: "x", description: "d", source: "user",
        body: "x".repeat(OVERLAY_BODY_SCAN_MAX_CHARS), bodyChars: 1, bodyTruncated: false } } as never);
    expect(view.lines.length).toBeLessThanOrEqual(24);
    const menu = renderMenuOverlay({ base: [], screenW: 80, screenH: 24, x: 1, y: 1,
      title: "t", entries: [{ label: "x".repeat(100_000) }], selected: 0, style: st });
    for (const l of menu.lines) expect(l.text.length).toBeLessThanOrEqual(OVERLAY_LABEL_MAX_CHARS + 64);
  });

  test("valid inputs render unchanged (identity payloads intact)", () => {
    const menu = renderMenuOverlay({ base: Array(24).fill("base"), screenW: 80, screenH: 24,
      x: 5, y: 3, title: "Menu",
      entries: [{ label: "Open", detail: "ctrl+o" }, { separator: true, label: "" }, { label: "Quit" }],
      selected: 1, style: st });
    const text = menu.lines.map((l) => l.text).join("\n");
    expect(text).toContain("Open");
    expect(text).toContain("Quit");
    expect([...menu.hitbox.values()]).toEqual([0, 1]);
    const skills = renderSkillsOverlay({ screenW: 100, screenH: 24, style: st,
      skills: [{ name: "de-slop", description: "clean", source: "bundled" }],
      selected: 0, total: 1 });
    expect(skills.lines.join("\n")).toContain("/de-slop");
    expect([...skills.hit.values()]).toEqual([0]);
  });
});
