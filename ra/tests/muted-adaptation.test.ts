// tests/muted-adaptation.test.ts — W1-m residual: muted-contrast
// adaptation surfaced honestly. A theme whose authored muted is
// below 4.5:1 on its background is recolored at TUI paint time
// (readablePalette); doctor + the /theme picker now name that
// instead of a plain pass / silent recolor. Refusal was rejected
// (PROVISIONAL): builtins like Pharaonic/Nord adapt the same way,
// so user themes must not be held stricter. No network, no models.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mutedAdaptation, readablePalette, BODY_CONTRAST_FLOOR } from "../src/tui/theme.ts";
import { userThemeDoctorChecks, doctorExitCode } from "../src/doctor.ts";
import { getPalette, listPalettes, type ColorPalette } from "../../anubis/src/ui.ts";

const palette = (name: string, muted: string): ColorPalette => ({
  name,
  foreground: "#ffffff",
  background: "#101018",
  accent: "#ac91ff",
  muted,
  success: "#caff16",
  warning: "#ffcc33",
  error: "#ff5577",
});

describe("mutedAdaptation", () => {
  test("illegible muted (= background) is adapted, ratio ~1", () => {
    const a = mutedAdaptation(palette("Dim", "#101018"));
    expect(a).not.toBeNull();
    expect(a!.adapted).toBe(true);
    expect(a!.ratio).toBeCloseTo(1, 5);
    // And the paint path really does recolor it to the floor.
    expect(readablePalette(palette("Dim", "#101018")).muted).not.toBe("#101018");
  });

  test("readable muted is not adapted and paints unchanged", () => {
    const p = palette("Fever", "#c9c9dd");
    const a = mutedAdaptation(p);
    expect(a!.adapted).toBe(false);
    expect(a!.ratio).toBeGreaterThanOrEqual(BODY_CONTRAST_FLOOR);
    expect(readablePalette(p).muted).toBe(p.muted);
  });

  test("builtins: Pharaonic/Nord adapted, Emerald not (picker marks honestly)", () => {
    expect(mutedAdaptation(getPalette("pharaonic"))!.adapted).toBe(true);
    expect(mutedAdaptation(getPalette("nord"))!.adapted).toBe(true);
    expect(mutedAdaptation(getPalette("emerald"))!.adapted).toBe(false);
    // Every builtin either paints authored muted or is marked adapted.
    for (const p of listPalettes()) {
      const a = mutedAdaptation(p)!;
      expect(a.adapted).toBe(readablePalette(p).muted !== p.muted);
    }
  });

  test("hostile palettes: null/garbage/huge/non-hex never throw, return null", () => {
    // @ts-expect-error deliberate hostile input
    expect(mutedAdaptation(null)).toBeNull();
    // @ts-expect-error deliberate hostile input
    expect(mutedAdaptation({ muted: 42, background: "#000000" })).toBeNull();
    expect(mutedAdaptation(palette("X", "red"))).toBeNull();
    expect(mutedAdaptation(palette("X", `#${"a".repeat(100_000)}`))).toBeNull();
    expect(mutedAdaptation({ ...palette("X", "#ffffff"), background: "" })).toBeNull();
  });
});

describe("doctor names muted adaptation", () => {
  test("loaded adapted theme: still pass, detail names theme + authored ratio", () => {
    const checks = userThemeDoctorChecks({ themes: [palette("Dim", "#101018")], problems: [] });
    expect(checks[0]!.status).toBe("pass");
    expect(doctorExitCode(checks)).toBe(0);
    expect(checks[0]!.detail).toContain("muted adapted for readability");
    expect(checks[0]!.detail).toContain("Dim 1.00:1");
  });

  test("loaded readable theme: detail byte-identical to pre-slice pass", () => {
    const checks = userThemeDoctorChecks({ themes: [palette("Fever", "#c9c9dd")], problems: [] });
    expect(checks[0]!.detail).toBe("all ~/.ra/themes/*.json files accepted");
  });

  test("refused + adapted: fail detail carries both, exit stays config-class", () => {
    const checks = userThemeDoctorChecks({
      themes: [palette("Dim", "#101018")],
      problems: [{ file: "broken.json", reason: "malformed JSON" }],
    });
    expect(checks[0]!.status).toBe("fail");
    expect(checks[0]!.detail).toContain("broken.json: malformed JSON");
    expect(checks[0]!.detail).toContain("Dim 1.00:1");
    expect(doctorExitCode(checks)).toBe(3);
  });

  test("cap: 20 adapted themes show 8 + honest +12, count never lies", () => {
    const themes = Array.from({ length: 20 }, (_, i) => palette(`Dim${i}`, "#101018"));
    const checks = userThemeDoctorChecks({ themes, problems: [] });
    expect(checks[0]!.detail).toContain("+12 more adapted");
    expect(checks[0]!.detail).not.toContain("Dim19");
  });

  test("hostile: secret-shaped adapted theme name scrubbed; garbage themes safe", () => {
    const checks = userThemeDoctorChecks({
      themes: [palette("api_key=fakevalue123456", "#101018")],
      problems: [],
    });
    expect(JSON.stringify(checks)).not.toContain("fakevalue123456");
    expect(checks[0]!.detail).toContain("muted adapted");
    // @ts-expect-error deliberate hostile input
    expect(userThemeDoctorChecks({ themes: [null, { name: "x" }], problems: [] })[0]!.status).toBe("pass");
  });
});

describe("picker + docs wiring", () => {
  test("/theme picker detail marks adapted themes (source pin)", () => {
    const app = readFileSync(join(import.meta.dir, "..", "src", "tui", "app.ts"), "utf8");
    expect(app).toContain("mutedAdaptation(p)?.adapted");
    expect(app).toContain("muted adapted for readability");
  });

  test("docs/THEMES.md documents adaptation + doctor note", () => {
    const doc = readFileSync(join(import.meta.dir, "..", "..", "docs", "THEMES.md"), "utf8");
    expect(doc).toContain("muted");
    expect(doc).toContain("adapted");
    expect(doc).toContain("4.5:1");
  });
});
