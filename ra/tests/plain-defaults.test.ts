// tests/plain-defaults.test.ts — P10.5 small slice (2026-12-16):
// remove default hieroglyphs / splash / god-name wall; Egyptian
// styling opt-in only (RA_EGYPTIAN=1), splash opt-in only
// (RA_SPLASH=1, RA_NO_SPLASH force-off). Source:
// docs/muse/RA-DAILY-DRIVER-UX-V2.md. Persisted role keys unchanged —
// display layer only.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_UI_CONFIG,
  egyptianStylingEnabled,
  getPalette,
  listPalettes,
  roleDisplayName,
  splashEnabled,
} from "../../anubis/src/ui.ts";
import { renderSplash, renderStageProgress, renderTaskComplete } from "../../anubis/src/tui.ts";
import { formatAssignments, resolveAll } from "../../anubis/src/router.ts";
import { getTuiGlyphs, buildHeader } from "../src/tui/chrome.ts";

const HIEROGLYPH = /[\u{13000}-\u{1342F}]/u;
const src = (rel: string) => readFileSync(join(import.meta.dir, "..", rel), "utf8");
const anubisSrc = (rel: string) =>
  readFileSync(join(import.meta.dir, "..", "..", "anubis", rel), "utf8");

describe("splash gate (off by default, opt-in, force-off)", () => {
  test("default off: no env, empty env, unrelated env", () => {
    expect(splashEnabled({})).toBe(false);
    expect(splashEnabled({ RA_EGYPTIAN: "1" })).toBe(false);
    expect(splashEnabled({ TERM: "xterm-256color" })).toBe(false);
  });
  test("RA_SPLASH=1/true opts in; other values do not", () => {
    expect(splashEnabled({ RA_SPLASH: "1" })).toBe(true);
    expect(splashEnabled({ RA_SPLASH: "true" })).toBe(true);
    expect(splashEnabled({ RA_SPLASH: "0" })).toBe(false);
    expect(splashEnabled({ RA_SPLASH: "yes" })).toBe(false);
    expect(splashEnabled({ RA_SPLASH: "" })).toBe(false);
    expect(splashEnabled({ RA_SPLASH: "1; rm -rf /" })).toBe(false);
  });
  test("RA_NO_SPLASH force-off wins over opt-in (legacy escape hatch)", () => {
    expect(splashEnabled({ RA_SPLASH: "1", RA_NO_SPLASH: "1" })).toBe(false);
    expect(splashEnabled({ RA_SPLASH: "1", RA_NO_SPLASH: "0" })).toBe(false);
    expect(splashEnabled({ RA_NO_SPLASH: "1" })).toBe(false);
  });
  test("every default surface routes through the gate (wiring pins)", () => {
    expect(src("src/tui/app.ts")).toContain("if (splashEnabled(process.env))");
    expect(src("src/tui/app.ts")).not.toContain("if (!process.env.RA_NO_SPLASH)");
    expect(src("src/tui/legacy.ts")).toContain("if (splashEnabled())");
    expect(anubisSrc("src/runner.ts")).toContain("splashEnabled()");
  });
});

describe("Egyptian styling opt-in", () => {
  test("off by default, on only for RA_EGYPTIAN=1/true", () => {
    expect(egyptianStylingEnabled({})).toBe(false);
    expect(egyptianStylingEnabled({ RA_EGYPTIAN: "1" })).toBe(true);
    expect(egyptianStylingEnabled({ RA_EGYPTIAN: "true" })).toBe(true);
    expect(egyptianStylingEnabled({ RA_EGYPTIAN: "0" })).toBe(false);
    expect(egyptianStylingEnabled({ RA_EGYPTIAN: "𓂀".repeat(10_000) })).toBe(false);
  });
  test("anubis splash banner: plain by default, hieroglyph opt-in", () => {
    expect(renderSplash(undefined, {})).not.toMatch(HIEROGLYPH);
    expect(renderSplash(undefined, {})).toContain("RA");
    expect(renderSplash(undefined, { RA_EGYPTIAN: "1" })).toMatch(HIEROGLYPH);
    expect(renderSplash("pharaonic", {})).not.toMatch(HIEROGLYPH);
  });
  test("TUI brand glyph: plain by default, hieroglyph opt-in, ASCII wins", () => {
    expect(getTuiGlyphs(false, {}).brand).not.toMatch(HIEROGLYPH);
    expect(getTuiGlyphs(false, { RA_EGYPTIAN: "1" }).brand).toMatch(HIEROGLYPH);
    expect(getTuiGlyphs(true, { RA_EGYPTIAN: "1" }).brand).toBe("RA");
    const header = buildHeader({
      width: 56, app: "RA", version: "1", profile: "default",
      glyphs: getTuiGlyphs(false, {}),
    });
    expect(header).not.toMatch(HIEROGLYPH);
  });
});

describe("plain default palette", () => {
  test("stone is the default; pharaonic remains selectable, not default", () => {
    expect(DEFAULT_UI_CONFIG.palette).toBe("stone");
    expect(DEFAULT_UI_CONFIG.unicodeBanners).toBe(false);
    expect(getPalette("missing").name).toBe("Stone");
    expect(getPalette("pharaonic").name).toBe("Pharaonic");
    expect(getPalette("papyrus").name).toBe("Papyrus");
    expect(listPalettes().map((p) => p.name)).toContain("Stone");
  });
  test("TUI defaults to stone; saved/config theme still honoured (pin)", () => {
    const app = src("src/tui/app.ts");
    expect(app).toContain('savedTheme ?? config.theme ?? "stone"');
    expect(app).not.toContain('?? "pharaonic"');
  });
});

describe("god-names: plain functional display, keys unchanged", () => {
  test("role display names plain by default, god-names opt-in", () => {
    const plain: Record<string, string> = {
      thoth: "planner", ptah: "builder", maat: "reviewer",
      sekhmet: "adversarial reviewer", seshat: "documenter",
      osiris: "fixer", anubis: "orchestrator", isis: "researcher",
      horus: "quick tasks",
    };
    for (const [role, name] of Object.entries(plain)) {
      expect(roleDisplayName(role, {})).toBe(name);
      expect(roleDisplayName(role, { RA_EGYPTIAN: "1" })).toBe(role);
    }
    // Unknown / hostile roles pass through untouched (display only).
    expect(roleDisplayName("custom-agent", {})).toBe("custom-agent");
    expect(roleDisplayName("", {})).toBe("");
    expect(roleDisplayName("x".repeat(10_000), {}).length).toBe(10_000);
  });
  test("stage progress + task complete show functional names by default", () => {
    const stage = renderStageProgress("thoth", "qwen3.8:latest", "plan", { env: {} });
    expect(stage).toContain("stage: planner");
    expect(stage).not.toContain("thoth");
    const done = renderTaskComplete("fix", ["thoth", "ptah"], "ok", { env: {} });
    expect(done).toContain("stages: planner → builder");
    const egyptian = renderTaskComplete("fix", ["thoth", "ptah"], "ok", {
      env: { RA_EGYPTIAN: "1" },
    });
    expect(egyptian).toContain("stages: thoth → ptah");
  });
  test("roles table shows functional names; assignment keys unchanged", () => {
    const assignments = resolveAll({ agent: {}, model: "m" });
    expect(assignments.map((a) => a.role)).toContain("thoth"); // key kept
    const table = formatAssignments(assignments, {});
    expect(table).toContain("planner");
    expect(table).not.toContain("thoth");
    expect(formatAssignments(assignments, { RA_EGYPTIAN: "1" })).toContain("thoth");
    // Empty assignments never crash (hostile/degenerate input).
    expect(formatAssignments([], {})).toContain("ROLE");
  });
});
