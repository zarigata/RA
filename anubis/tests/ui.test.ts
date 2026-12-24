import { describe, expect, test } from "bun:test";
import { DEFAULT_UI_CONFIG, egyptianStylingEnabled, formatBox, getPalette, levelDisplayName, listPalettes, parseLevelName, roleDisplayName, roleKeyFromDisplayName, splashEnabled, statusColor, userThemesDir, type StatusKind } from "../src/ui.ts";

describe("ui customization", () => {
  test("lists color palettes", () => {
    expect(listPalettes().length).toBeGreaterThanOrEqual(10);
  });

  test("gets palette by name", () => {
    const palette = getPalette("nord");
    expect(palette.name).toBe("Nord");
    expect(palette.background).toBe("#2e3440");
  });

  test("falls back to default palette", () => {
    expect(getPalette("missing").name).toBe("Stone"); // P10.5 plain default
  });

  test("formats box with rounded border by default", () => {
    const box = formatBox("Title", "Line 1\nLine 2");
    expect(box).toContain("Title");
    expect(box).toContain("Line 1");
    expect(box).toContain("╭");
  });

  test("default ui config matches theme defaults", () => {
    expect(DEFAULT_UI_CONFIG.palette).toBe("stone"); // P10.5 plain default
    expect(DEFAULT_UI_CONFIG.borderStyle).toBe("rounded");
  });
});

describe("status kind → palette colour mapping", () => {
  const p = getPalette("pharaonic");
  test("every StatusKind maps to its palette colour", () => {
    const map: Record<StatusKind, string> = {
      ok: p.success,
      warn: p.warning,
      error: p.error,
      busy: p.accent,
      info: p.muted,
    };
    for (const k of Object.keys(map) as StatusKind[]) {
      expect(statusColor(p, k)).toBe(map[k]);
    }
  });
  test("same meaning = same colour across palettes", () => {
    const nord = getPalette("nord");
    expect(statusColor(nord, "ok")).toBe(nord.success);
    expect(statusColor(nord, "error")).not.toBe(statusColor(nord, "ok"));
  });
});

describe("ui direct entry bounds (W1-m, 2026-12-24)", () => {
  const evil = (key: string) => {
    const o: Record<string, unknown> = {};
    Object.defineProperty(o, key, { get() { throw new Error("boom-" + key); } });
    return o;
  };
  const proxy = new Proxy({}, { get() { throw new Error("proxy-get"); } });
  const huge = "x".repeat(100_000);

  test("hostile env/config read as unset, normal gates unchanged", () => {
    for (const env of [null, "junk", 42, evil("RA_EGYPTIAN"), proxy] as never[]) {
      expect(egyptianStylingEnabled(env)).toBe(false);
      expect(splashEnabled(env)).toBe(false);
      expect(roleDisplayName("thoth", env)).toBe("planner");
      expect(levelDisplayName("ra", env)).toBe("frontier");
    }
    for (const cfg of [evil("egyptian"), proxy, "junk"] as never[]) {
      expect(egyptianStylingEnabled({}, cfg)).toBe(false);
    }
    expect(splashEnabled({}, evil("splash") as never)).toBe(false);
    // Non-string env value no longer blocks the config opt-in.
    expect(egyptianStylingEnabled({ RA_EGYPTIAN: 1 } as never, { egyptian: true })).toBe(true);
    expect(egyptianStylingEnabled({ RA_EGYPTIAN: "1" })).toBe(true);
    expect(egyptianStylingEnabled({ RA_EGYPTIAN: "0" }, { egyptian: true })).toBe(false);
    expect(splashEnabled({ RA_NO_SPLASH: "1", RA_SPLASH: "1" })).toBe(false);
    expect(roleDisplayName("Thoth", { RA_EGYPTIAN: "1" })).toBe("Thoth");
  });

  test("hostile names/palettes/opts degrade, prototype keys never resolve", () => {
    for (const junk of [null, 42, {}] as never[]) {
      expect(roleKeyFromDisplayName(junk)).toBe("");
      expect(parseLevelName(junk)).toBeNull();
      expect(roleDisplayName(junk, {})).toBe("");
    }
    expect(roleDisplayName("__proto__", {})).toBe("__proto__");
    expect(roleDisplayName("constructor", {})).toBe("constructor");
    expect(levelDisplayName("__proto__", {})).toBe("__proto__");
    expect(parseLevelName("constructor")).toBeNull();
    expect(getPalette("__proto__", { dir: "/nonexistent-w1m" }).name).toBe("Stone");
    expect(getPalette("constructor", { dir: "/nonexistent-w1m" }).name).toBe("Stone");
    expect(roleDisplayName(huge, {})).toBe(huge); // passthrough pin, callers cap
    // Hostile known-roster: junk elements / throwing iterator read as absent.
    expect(roleKeyFromDisplayName("planner", [null, 42, {}] as never)).toBe("thoth");
    expect(roleKeyFromDisplayName("planner", { [Symbol.iterator]() { throw new Error("iter"); } } as never)).toBe("thoth");
    expect(roleKeyFromDisplayName("planner", ["planner", "thoth"])).toBe("planner");
    expect(statusColor(null as never, "ok")).toBe("");
    expect(statusColor(evil("success") as never, "ok")).toBe("");
    expect(statusColor({ ...getPalette("stone"), success: huge }, "ok").length).toBeLessThan(600);
    expect(userThemesDir(null as never)).toBe("");
    expect(userThemesDir({ dir: 42 } as never)).toContain(".ra");
    expect(userThemesDir({ home: 42 } as never)).toContain(".ra");
    expect(userThemesDir({ home: "/tmp/h" })).toBe("/tmp/h/.ra/themes");
  });
});
