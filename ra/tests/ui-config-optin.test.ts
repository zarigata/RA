// tests/ui-config-optin.test.ts — P10.5 small slice 3 (2026-12-19):
// config-file opt-in for Egyptian styling + splash (`ui.egyptian` /
// `ui.splash` booleans in ra.json), closing the env-only residual from
// P10.5 slices 1-2. Precedence (PROVISIONAL): explicit env wins over
// config; RA_NO_SPLASH force-off wins over everything; unset config =
// plain/no-splash default byte-identical. Hostile config values fail
// plain, never crash, never enable styling. Cwd-tier (project-supplied)
// config cannot opt in — same trust law as executable keys.

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  egyptianStylingEnabled,
  levelDisplayName,
  roleDisplayName,
  splashEnabled,
} from "../../anubis/src/ui.ts";
import { loadUiOptIns, uiOptInsFromConfigData } from "../../anubis/src/config.ts";
import { getTuiGlyphs } from "../src/tui/chrome.ts";
import { buildConfigSchema, validateConfigData } from "../src/config-cli.ts";

const HIEROGLYPH = /[\u{13000}-\u{1342F}]/u;
const src = (rel: string) => readFileSync(join(import.meta.dir, "..", rel), "utf8");

describe("egyptian gate: env > config > plain default", () => {
  test("config opt-in enables when env unset; default stays plain", () => {
    expect(egyptianStylingEnabled({}, { egyptian: true })).toBe(true);
    expect(egyptianStylingEnabled({}, { egyptian: false })).toBe(false);
    expect(egyptianStylingEnabled({}, {})).toBe(false);
    expect(egyptianStylingEnabled({}, null)).toBe(false);
    expect(egyptianStylingEnabled({})).toBe(false);
  });
  test("explicit env wins over config both ways", () => {
    expect(egyptianStylingEnabled({ RA_EGYPTIAN: "1" }, { egyptian: false })).toBe(true);
    expect(egyptianStylingEnabled({ RA_EGYPTIAN: "true" }, {})).toBe(true);
    expect(egyptianStylingEnabled({ RA_EGYPTIAN: "0" }, { egyptian: true })).toBe(false);
    expect(egyptianStylingEnabled({ RA_EGYPTIAN: "yes" }, { egyptian: true })).toBe(false);
  });
  test("empty env value counts as unset (config decides)", () => {
    expect(egyptianStylingEnabled({ RA_EGYPTIAN: "" }, { egyptian: true })).toBe(true);
    expect(egyptianStylingEnabled({ RA_EGYPTIAN: "" }, {})).toBe(false);
  });
  test("hostile config values never enable, never crash", () => {
    for (const v of ["1", "true", 1, [], ["x"], { nested: true }, null, "𓂀".repeat(10_000)]) {
      expect(egyptianStylingEnabled({}, { egyptian: v })).toBe(false);
    }
  });
  test("role/level display honour config opt-in; keys unchanged", () => {
    expect(roleDisplayName("thoth", {}, { egyptian: true })).toBe("thoth");
    expect(roleDisplayName("thoth", {}, {})).toBe("planner");
    expect(roleDisplayName("thoth", { RA_EGYPTIAN: "0" }, { egyptian: true })).toBe("planner");
    expect(levelDisplayName("ra", {}, { egyptian: true })).toBe("ra");
    expect(levelDisplayName("ra", {}, {})).toBe("frontier");
  });
});

describe("splash gate: force-off > env > config > off", () => {
  test("config opt-in enables when env unset; default stays off", () => {
    expect(splashEnabled({}, { splash: true })).toBe(true);
    expect(splashEnabled({}, { splash: false })).toBe(false);
    expect(splashEnabled({}, {})).toBe(false);
    expect(splashEnabled({}, null)).toBe(false);
    expect(splashEnabled({})).toBe(false);
  });
  test("explicit env wins over config both ways", () => {
    expect(splashEnabled({ RA_SPLASH: "1" }, { splash: false })).toBe(true);
    expect(splashEnabled({ RA_SPLASH: "0" }, { splash: true })).toBe(false);
    expect(splashEnabled({ RA_SPLASH: "yes" }, { splash: true })).toBe(false);
    expect(splashEnabled({ RA_SPLASH: "" }, { splash: true })).toBe(true);
  });
  test("RA_NO_SPLASH force-off wins over env AND config", () => {
    expect(splashEnabled({ RA_NO_SPLASH: "1" }, { splash: true })).toBe(false);
    expect(splashEnabled({ RA_SPLASH: "1", RA_NO_SPLASH: "0" }, { splash: true })).toBe(false);
    expect(splashEnabled({ RA_NO_SPLASH: "" }, { splash: true })).toBe(true);
  });
  test("hostile config values never enable, never crash", () => {
    for (const v of ["1", 1, [], { x: 1 }, null, "x".repeat(100_000)]) {
      expect(splashEnabled({}, { splash: v })).toBe(false);
    }
  });
});

describe("uiOptInsFromConfigData (pure extraction, fail plain)", () => {
  test("strict booleans only; everything else dropped", () => {
    expect(uiOptInsFromConfigData({ ui: { egyptian: true, splash: false } }))
      .toEqual({ egyptian: true, splash: false });
    expect(uiOptInsFromConfigData({ ui: { egyptian: "true", splash: 1 } })).toEqual({});
    expect(uiOptInsFromConfigData({ ui: { egyptian: true, extra: "x" } }))
      .toEqual({ egyptian: true });
  });
  test("hostile shapes yield {} and never throw", () => {
    for (const d of [null, undefined, 42, "ui", [], { ui: null }, { ui: [] },
      { ui: "egyptian" }, { ui: { egyptian: { deep: [1, 2, 3] } } }]) {
      expect(uiOptInsFromConfigData(d)).toEqual({});
    }
  });
});

describe("loadUiOptIns (disk loader, never throws)", () => {
  const dirs: string[] = [];
  const tmp = () => {
    const d = mkdtempSync(join(tmpdir(), "ra-ui-optin-"));
    dirs.push(d);
    return d;
  };
  afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

  test("reads ui opt-ins from $RA_CONFIG file", () => {
    const dir = tmp();
    const file = join(dir, "ra.json");
    writeFileSync(file, JSON.stringify({ model: "m", ui: { egyptian: true, splash: true } }));
    expect(loadUiOptIns({ RA_CONFIG: file })).toEqual({ egyptian: true, splash: true });
  });
  test("missing / corrupt / non-object / hostile-typed config fails plain", () => {
    const dir = tmp();
    expect(loadUiOptIns({ RA_CONFIG: join(dir, "nope.json") })).toEqual({});
    const bad = join(dir, "bad.json");
    writeFileSync(bad, "{not json");
    expect(loadUiOptIns({ RA_CONFIG: bad })).toEqual({});
    const arr = join(dir, "arr.json");
    writeFileSync(arr, JSON.stringify([{ ui: { egyptian: true } }]));
    expect(loadUiOptIns({ RA_CONFIG: arr })).toEqual({});
    const typed = join(dir, "typed.json");
    writeFileSync(typed, JSON.stringify({ ui: { egyptian: "1", splash: "yes" } }));
    expect(loadUiOptIns({ RA_CONFIG: typed })).toEqual({});
  });
  test("oversized config file fails plain (no huge parse on the gate path)", () => {
    const dir = tmp();
    const big = join(dir, "big.json");
    writeFileSync(big, JSON.stringify({ ui: { egyptian: true }, pad: "x".repeat(2_000_000) }));
    expect(loadUiOptIns({ RA_CONFIG: big })).toEqual({});
  });
  test("cwd-tier (project-supplied) config cannot opt in; home tier can", () => {
    const root = tmp(); const home = tmp(); const cwd = tmp();
    writeFileSync(join(cwd, "ra.json"), JSON.stringify({ ui: { egyptian: true, splash: true } }));
    expect(loadUiOptIns({}, { root, home, cwd })).toEqual({});
    mkdirSync(join(home, ".ra"), { recursive: true });
    writeFileSync(join(home, ".ra", "ra.json"), JSON.stringify({ ui: { egyptian: true } }));
    expect(loadUiOptIns({}, { root, home, cwd })).toEqual({ egyptian: true });
  });
  test("no config anywhere = plain defaults", () => {
    expect(loadUiOptIns({}, { root: tmp(), home: tmp(), cwd: tmp() })).toEqual({});
  });
});

describe("wiring: one central gate, chrome duplicate removed", () => {
  test("chrome getTuiGlyphs routes through egyptianStylingEnabled", () => {
    const chrome = src("src/tui/chrome.ts");
    expect(chrome).toContain("egyptianStylingEnabled(env");
    expect(chrome).not.toContain('env.RA_EGYPTIAN === "1"');
    expect(getTuiGlyphs(false, {}, { egyptian: true }).brand).toMatch(HIEROGLYPH);
    expect(getTuiGlyphs(false, {}, {}).brand).not.toMatch(HIEROGLYPH);
    expect(getTuiGlyphs(false, { RA_EGYPTIAN: "0" }, { egyptian: true }).brand)
      .not.toMatch(HIEROGLYPH);
    expect(getTuiGlyphs(true, {}, { egyptian: true }).brand).toBe("FB"); // ASCII wins
  });
  test("ui.ts gates consult the config loader only for the real process env", () => {
    const ui = readFileSync(join(import.meta.dir, "..", "..", "anubis", "src", "ui.ts"), "utf8");
    expect(ui).toContain("loadUiOptIns");
    expect(ui).toContain("env === process.env");
  });
});

describe("config surface: validation + schema know ui.*", () => {
  test("validateConfigData: ui booleans pass, wrong types named errors, no unknown-key warning", () => {
    const ok = validateConfigData({ ui: { egyptian: true, splash: false } }, "ra.json");
    expect(ok).toEqual([]);
    const bad = validateConfigData({ ui: { egyptian: "yes", splash: 1 } }, "ra.json");
    expect(bad.map((i) => i.key).sort()).toEqual(["ui.egyptian", "ui.splash"]);
    expect(bad.every((i) => i.severity === "error")).toBe(true);
    const notObj = validateConfigData({ ui: "egyptian" }, "ra.json");
    expect(notObj.map((i) => i.key)).toContain("ui");
  });
  test("published schema carries ui.egyptian/ui.splash booleans", () => {
    const schema = buildConfigSchema() as { properties: Record<string, any> };
    expect(schema.properties.ui.properties.egyptian).toEqual({ type: "boolean" });
    expect(schema.properties.ui.properties.splash).toEqual({ type: "boolean" });
  });
});
