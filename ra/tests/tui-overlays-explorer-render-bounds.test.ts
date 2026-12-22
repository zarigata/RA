import { describe, expect, test } from "bun:test";
import {
  renderMenuOverlay, renderShortcutsOverlay, renderOnboardingOverlay,
  renderSetupOverlay, renderSkillsOverlay, renderSkillViewOverlay,
  renderPromptUpOverlay,
} from "../src/tui/overlays.ts";
import { renderExplorer, renderRightPane, flattenTree, parseWebResults } from "../src/tui/explorer.ts";
import { visibleWidth } from "../src/tui/markdown.ts";

// W1-m residual (2026-12-22): overlays/explorer echoed hostile screen
// dims unbounded. Proven pre-fix on 90bb223 (10K fields, 1e6 dims):
// menu 10,062,028 chars, shortcuts 24,999,963 / 1,000,000 rows,
// onboarding 19,000,037. Offline only, recorded shapes.

const big = "x".repeat(10_000);
const st = { accent: (s: string) => s, strong: (s: string) => s, muted: (s: string) => s, bar: (s: string) => s };
const maxLine = (lines: string[]) => Math.max(0, ...lines.map((l) => visibleWidth(l)));

describe("tui overlays/explorer render bounds (W1-m)", () => {
  test("menu/shortcuts/onboarding/setup dims and fields are bounded", () => {
    const menu = renderMenuOverlay({ base: Array(100_000).fill(big), screenW: 1e6, screenH: 1e6, x: NaN, y: Infinity, title: big, entries: Array.from({ length: 1000 }, () => ({ label: big, detail: big })), selected: NaN, style: st });
    expect(menu.lines.length).toBeLessThanOrEqual(256);
    expect(maxLine(menu.lines.map((l) => l.text))).toBeLessThanOrEqual(512);
    for (const [w, h] of [[-5, -5], [NaN, NaN], [0, 0], [1e9, 1e9]] as const) {
      expect(renderShortcutsOverlay({ screenW: w, screenH: h, style: st, themeName: big }).length).toBeLessThanOrEqual(256);
      const ob = renderOnboardingOverlay({ screenW: w, screenH: h, style: st, step: 1, themes: Array.from({ length: 1000 }, (_, i) => ({ id: big + i, name: big })), selectedTheme: NaN, version: big });
      expect(ob.lines.length).toBeLessThanOrEqual(256);
      expect(maxLine(ob.lines)).toBeLessThanOrEqual(512);
      const su = renderSetupOverlay({ screenW: w, screenH: h, style: st, phase: "pick", scanLines: Array(1000).fill(big), found: [], small: big, big, selected: NaN, version: big });
      expect(su.lines.length).toBeLessThanOrEqual(256);
      expect(maxLine(su.lines)).toBeLessThanOrEqual(512);
    }
  });

  test("skills/skill-view/promptup hostile lists and text are bounded", () => {
    const skills = renderSkillsOverlay({ screenW: 1e6, screenH: 1e6, style: st, selected: NaN, skills: Array.from({ length: 1000 }, () => ({ name: big, description: big, whenToUse: big, source: big, trustLines: Array(1000).fill(big) })) });
    expect(skills.lines.length).toBeLessThanOrEqual(256);
    expect(maxLine(skills.lines)).toBeLessThanOrEqual(512);
    const view = renderSkillViewOverlay({ screenW: 1e6, screenH: 1e6, style: st, skill: { name: big, description: big, source: big, body: Array(5000).fill(big).join("\n"), bodyChars: 1e9, bodyTruncated: true, trustLines: Array(1000).fill(big) }, scroll: Infinity });
    expect(view.lines.length).toBeLessThanOrEqual(256);
    expect(maxLine(view.lines)).toBeLessThanOrEqual(512);
    const pu = renderPromptUpOverlay({ screenW: 1e6, screenH: 1e6, style: st, original: big, improved: `${big} y`, changes: Array.from({ length: 1000 }, () => ({ kind: big, why: big })), source: big, scroll: NaN });
    expect(pu.lines.length).toBeLessThanOrEqual(256);
    expect(maxLine(pu.lines)).toBeLessThanOrEqual(512);
  });

  test("explorer dims, panes, flatten and web parse are bounded", () => {
    const root: any = { name: ".", path: "", dir: true, children: Array.from({ length: 1000 }, (_, i) => ({ name: big + i, path: `f${i}`, dir: false })) };
    const ex = renderExplorer({ screenW: 1e6, screenH: 1e6, root, expanded: new Set(), right: { kind: "web", query: big, results: Array.from({ length: 1000 }, () => ({ title: big, url: big, snippet: big })) }, agents: [], ascii: false, style: st });
    expect(ex.lines.length).toBeLessThanOrEqual(256);
    expect(maxLine(ex.lines)).toBeLessThanOrEqual(512);
    const card = renderRightPane({ kind: "agent", card: { role: big, category: big, description: big, scope: big } }, [], 1e6, st);
    expect(card.length).toBeLessThanOrEqual(210);
    expect(maxLine(card.map((l) => l.text))).toBeLessThanOrEqual(512);
    const agents = renderRightPane({ kind: "agent" }, Array.from({ length: 1000 }, () => ({ role: big, category: big, description: big })) as any, 1e6, st);
    expect(maxLine(agents.map((l) => l.text))).toBeLessThanOrEqual(512);
    // deep hostile tree: no stack overflow, row/depth caps hold
    let deep: any = { name: "leaf", path: "leaf", dir: false };
    for (let i = 0; i < 5000; i++) deep = { name: `d${i}`, path: `d${i}`, dir: true, children: [deep] };
    const flat = flattenTree({ name: ".", path: "", dir: true, children: [deep] }, new Set(Array.from({ length: 5000 }, (_, i) => `d${i}`)));
    expect(flat.length).toBeLessThanOrEqual(66);
    expect(parseWebResults(Array.from({ length: 5000 }, (_, i) => `${i}. ${big}\nhttp://x/${big}\n${big}`).join("\n")).length).toBeLessThanOrEqual(200);
    for (const [w, h] of [[-1, -1], [NaN, NaN]] as const) {
      expect(renderExplorer({ screenW: w, screenH: h, root, expanded: new Set(), right: { kind: "sessions", list: [] }, agents: [], ascii: true, style: st }).lines.length).toBeLessThanOrEqual(256);
    }
  });

  test("normal sizes render recognisably", () => {
    const menu = renderMenuOverlay({ base: Array(24).fill(""), screenW: 80, screenH: 24, x: 2, y: 2, title: "Menu", entries: [{ label: "Open" }, { label: "Quit", detail: "bye" }], selected: 0, style: st });
    expect(menu.lines.some((l) => l.text.includes("Open"))).toBe(true);
    expect(renderShortcutsOverlay({ screenW: 80, screenH: 24, style: st, themeName: "fever" }).join("\n")).toContain("fever");
    expect(renderSkillsOverlay({ screenW: 80, screenH: 24, style: st, selected: 0, skills: [{ name: "demo", description: "does things", source: "bundled" }] }).lines.join("\n")).toContain("demo");
  });
});
