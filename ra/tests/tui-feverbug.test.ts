// tests/tui-feverbug.test.ts — P12.5 slice 5: TUI labels/splash say
// FeverBug/FEVERBUG sourced from the BRAND registry, while compat stays
// byte-stable: RA_* env (RA_EGYPTIAN opt-in only), machine-greppable
// RA prefer/lane/intent lines, role keys, approval text (untouched
// module), launchers/JSON (pinned in cli-feverbug.test.ts).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "../src/brand.ts";
import {
  APP_NAME,
  APP_TAGLINE,
  preferLine,
  renderRolesTable,
  renderSplash,
  renderStageProgress,
  renderTaskComplete,
} from "../../anubis/src/tui.ts";
import { buildHeader, buildInputLabel, getTuiGlyphs } from "../src/tui/chrome.ts";
import { renderOnboardingOverlay, renderShortcutsOverlay } from "../src/tui/overlays.ts";
import { visibleWidth } from "../src/tui/markdown.ts";

const HIEROGLYPH = /[\u{13000}-\u{1342F}]/u;
const st = {
  accent: (s: string) => s,
  strong: (s: string) => s,
  muted: (s: string) => s,
  bar: (s: string) => s,
};

describe("TUI FeverBug labels (P12.5 slice 5)", () => {
  test("APP_NAME/APP_TAGLINE come from the BRAND registry, no duplicates", () => {
    expect(APP_NAME).toBe(BRAND.proseName);
    expect(APP_TAGLINE).toBe(BRAND.tagline);
    const tui = readFileSync(join(import.meta.dir, "..", "..", "anubis", "src", "tui.ts"), "utf8");
    expect(tui).toContain('from "../../ra/src/brand.ts"');
    expect(tui).not.toContain('"FeverBug"');
    expect(tui).not.toContain('"FEVERBUG"');
    expect(tui).not.toContain("Relic Agent");
  });

  test("splash default: FEVERBUG plain, tagline, machine prefer line verbatim", () => {
    const splash = renderSplash(undefined, {});
    expect(splash).toContain(`${BRAND.proseName} TUI`);
    expect(splash).toContain(BRAND.displayName);
    expect(splash).toContain(BRAND.tagline);
    expect(splash).toContain("RA prefer small@");
    expect(splash).not.toContain("Relic Agent");
    expect(splash).not.toMatch(HIEROGLYPH);
  });

  test("RA_EGYPTIAN opt-in only; hostile values stay plain", () => {
    expect(renderSplash(undefined, { RA_EGYPTIAN: "1" })).toMatch(HIEROGLYPH);
    expect(renderSplash(undefined, { RA_EGYPTIAN: "1" })).toContain(BRAND.displayName);
    for (const v of ["0", "yes", "", "1; rm -rf /", "𓂀".repeat(1000), "TRUE", " true"]) {
      const s = renderSplash(undefined, { RA_EGYPTIAN: v });
      expect(s, `RA_EGYPTIAN=${JSON.stringify(v.slice(0, 20))}`).not.toMatch(HIEROGLYPH);
      expect(s).toContain(BRAND.displayName);
    }
  });

  test("roles/stage/done boxes branded; machine lines + role keys verbatim", () => {
    expect(renderRolesTable("planner  m")).toContain(`${BRAND.proseName} /roles`);
    const stage = renderStageProgress("thoth", "glm-5.2", "x", { env: {} });
    expect(stage).toContain(`${BRAND.proseName} pipeline`);
    expect(stage).toContain("stage: planner");
    const done = renderTaskComplete("fix", ["thoth", "ptah"], "ok", {
      lane: "RA lane thoth@local → ptah@cloud",
      intent: "RA intent code",
      prefer: "RA prefer small@local → big@cloud",
      env: {},
    });
    expect(done).toContain(`${BRAND.proseName} ✓ done`);
    expect(done).toContain(`${BRAND.proseName} dev cycle complete.`);
    expect(done).toContain("RA lane thoth@local");
    expect(done).toContain("RA intent code");
    expect(done).toContain("RA prefer small@local");
    expect(preferLine({})).toStartWith("RA prefer small@");
  });

  test("header/input label at 40/80/120 cols carry FeverBug, fit width", () => {
    for (const width of [40, 80, 120]) {
      const header = buildHeader({
        width, app: APP_NAME, version: "1", profile: "default",
        smallModel: "ollama/qwen3:4b", bigModel: "ollama-cloud/glm-5.2",
        lane: "small@local · big@cloud", glyphs: getTuiGlyphs(false, {}),
      });
      expect(header, `width ${width}`).toContain(BRAND.proseName);
      expect(visibleWidth(header), `width ${width}`).toBeLessThanOrEqual(width);
    }
    const label = buildInputLabel({ app: APP_NAME, glyphs: getTuiGlyphs(false, {}) });
    expect(label).toContain(BRAND.proseName);
    // ASCII brand glyph = prose initials, hieroglyph never in ASCII mode.
    expect(getTuiGlyphs(true, {}).brand).toBe("FB");
    expect(getTuiGlyphs(true, { RA_EGYPTIAN: "1" }).brand).toBe("FB");
    expect(getTuiGlyphs(false, { RA_EGYPTIAN: "bogus" }).brand).not.toMatch(HIEROGLYPH);
  });

  test("shortcuts + onboarding welcome branded at 40/80/120", () => {
    for (const width of [40, 80, 120]) {
      const shortcuts = renderShortcutsOverlay({
        screenW: width, screenH: 24, style: st, themeName: "Stone",
      }).join("\n");
      expect(shortcuts, `width ${width}`).toContain(`${BRAND.proseName} shortcuts`);
      expect(shortcuts).not.toContain("RA shortcuts");
      const onboard = renderOnboardingOverlay({
        screenW: Math.max(width, 44), screenH: 24, style: st,
        step: 2, themes: [], selectedTheme: 0, version: "1",
      }).lines.join("\n");
      expect(onboard, `width ${width}`).toContain(`Welcome to ${BRAND.proseName} (1)`);
      expect(onboard).not.toContain("Welcome to RA");
      expect(onboard).not.toContain("RA plans");
      expect(onboard).not.toContain("RA answers");
    }
  });

  test("hostile/degenerate inputs never crash the branded renderers", () => {
    expect(renderRolesTable("")).toContain(BRAND.proseName);
    expect(renderStageProgress("", "", "", { env: {} })).toContain(BRAND.proseName);
    const huge = renderTaskComplete("x".repeat(5000), [], "y".repeat(5000), { env: {} });
    expect(huge).toContain(`${BRAND.proseName} dev cycle complete.`);
    expect(renderSplash("no-such-theme", { RA_EGYPTIAN: "1" })).toContain(BRAND.displayName);
  });
});
