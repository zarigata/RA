import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getPalette,
  listPalettes,
  loadUserThemes,
  userThemesDir,
  USER_THEME_MAX_BYTES,
  USER_THEME_MAX_FILES,
} from "../src/ui.ts";

const valid = (name: string, over: Record<string, unknown> = {}) => ({
  name,
  foreground: "#ffffff",
  background: "#101018",
  accent: "#AC91FF",
  muted: "#9a9ab0",
  success: "#CAFF16",
  warning: "#ffcc33",
  error: "#ff5577",
  ...over,
});

function withThemes(files: Record<string, string | object>, run: (dir: string, home: string) => void) {
  const home = mkdtempSync(join(tmpdir(), "ra-themes-"));
  const dir = join(home, ".ra", "themes");
  mkdirSync(dir, { recursive: true });
  for (const [file, body] of Object.entries(files)) {
    writeFileSync(join(dir, file), typeof body === "string" ? body : JSON.stringify(body));
  }
  try {
    run(dir, home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

describe("user theme files (W1-m)", () => {
  test("no themes dir: byte-identical builtin behaviour, stone default", () => {
    const home = mkdtempSync(join(tmpdir(), "ra-themes-"));
    try {
      expect(loadUserThemes({ home })).toEqual({ themes: [], problems: [] });
      expect(listPalettes({ home }).map((p) => p.name)).toEqual(listPalettes({ dir: join(home, "nope") }).map((p) => p.name));
      expect(getPalette("missing", { home }).name).toBe("Stone");
      expect(getPalette("stone", { home }).name).toBe("Stone");
      expect(userThemesDir({ home })).toBe(join(home, ".ra", "themes"));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("valid user theme loads, normalizes hex, reaches getPalette + listPalettes (picker surface)", () => {
    withThemes({ "fever.json": valid("Fever") }, (_dir, home) => {
      const { themes, problems } = loadUserThemes({ home });
      expect(problems).toEqual([]);
      expect(themes).toHaveLength(1);
      expect(themes[0]!.accent).toBe("#ac91ff");
      expect(getPalette("fever", { home }).name).toBe("Fever");
      expect(getPalette("FEVER", { home }).background).toBe("#101018");
      const listed = listPalettes({ home });
      expect(listed[listed.length - 1]!.name).toBe("Fever");
      // Picker ids are name.toLowerCase() in ra/src/tui/app.ts themeEntries.
      expect(listed.map((p) => p.name.toLowerCase())).toContain("fever");
    });
  });

  test("hostile files refused by name, never crash, valid sibling still loads", () => {
    withThemes(
      {
        "a-good.json": valid("Goodone"),
        "b-empty.json": "",
        "c-malformed.json": "{nope",
        "d-array.json": "[1,2]",
        "e-string.json": '"hello"',
        "f-null.json": "null",
        "g-badhex.json": valid("Badhex", { accent: "red" }),
        "h-shorthex.json": valid("Shorthex", { accent: "#fff" }),
        "i-missing.json": (() => { const v = valid("Missing"); delete (v as Record<string, unknown>)["error"]; return v; })(),
        "j-extra.json": valid("Extra", { apiKey: "sk-should-not-be-here" }),
        "k-badname.json": valid("bad name!"),
        "l-longname.json": valid("A".repeat(33)),
        "m-builtin.json": valid("Nord"),
        "n-dupe.json": valid("GOODONE"),
        "o-lowcontrast.json": valid("Murky", { foreground: "#202028", background: "#101018" }),
        "p-huge.json": " ".repeat(USER_THEME_MAX_BYTES + 1),
        "q-nonstring.json": valid("Nonstring", { accent: 123 }),
        "r-ignored.txt": JSON.stringify(valid("Txttheme")),
      },
      (_dir, home) => {
        const { themes, problems } = loadUserThemes({ home });
        expect(themes.map((t) => t.name)).toEqual(["Goodone"]);
        const byFile = Object.fromEntries(problems.map((p) => [p.file, p.reason]));
        for (const f of ["b-empty.json","c-malformed.json","d-array.json","e-string.json","f-null.json","g-badhex.json","h-shorthex.json","i-missing.json","j-extra.json","k-badname.json","l-longname.json","m-builtin.json","n-dupe.json","o-lowcontrast.json","p-huge.json","q-nonstring.json"]) {
          expect(byFile[f]).toBeTruthy();
        }
        expect(byFile["j-extra.json"]).toContain("apiKey");
        expect(byFile["m-builtin.json"]).toContain("builtin");
        expect(byFile["o-lowcontrast.json"]).toContain("contrast");
        expect(getPalette("nord", { home }).background).toBe("#2e3440"); // builtin not shadowed
        expect(getPalette("murky", { home }).name).toBe("Stone"); // refused theme never enabled
      },
    );
  });

  test("directory-as-file and unreadable file skipped by name", () => {
    withThemes({ "a-good.json": valid("Goodone") }, (dir, home) => {
      mkdirSync(join(dir, "b-dir.json"));
      const unreadable = join(dir, "c-unreadable.json");
      writeFileSync(unreadable, JSON.stringify(valid("Unreadable")));
      chmodSync(unreadable, 0o000);
      try {
        const { themes, problems } = loadUserThemes({ home });
        // Root can still read chmod-000 files; only assert the dir refusal there.
        expect(problems.map((p) => p.file)).toContain("b-dir.json");
        expect(themes.map((t) => t.name)).toContain("Goodone");
        if (process.getuid?.() !== 0) {
          expect(problems.map((p) => p.file)).toContain("c-unreadable.json");
          expect(themes.map((t) => t.name)).not.toContain("Unreadable");
        }
      } finally {
        chmodSync(unreadable, 0o644);
      }
    });
  });

  test("file-count cap: excess named, first files win deterministically", () => {
    const files: Record<string, object> = {};
    for (let i = 0; i < USER_THEME_MAX_FILES + 3; i++) {
      files[`t${String(i).padStart(2, "0")}.json`] = valid(`Theme${i}`);
    }
    withThemes(files, (_dir, home) => {
      const { themes, problems } = loadUserThemes({ home });
      expect(themes).toHaveLength(USER_THEME_MAX_FILES);
      expect(problems).toHaveLength(3);
      expect(problems[0]!.reason).toContain("cap");
    });
  });

  test("lying stat size (procfs) refuses over-cap by name, valid sibling still loads (W1-m TOCTOU)", () => {
    if (!existsSync("/proc/kallsyms")) return; // procfs-only surface
    withThemes({ "fever.json": valid("Fever") }, (dir, home) => {
      symlinkSync("/proc/kallsyms", join(dir, "huge.json"));
      const { themes, problems } = loadUserThemes({ home });
      expect(themes.map((t) => t.name)).toEqual(["Fever"]);
      expect(problems).toHaveLength(1);
      expect(problems[0]!.file).toBe("huge.json");
      expect(problems[0]!.reason).toContain(`over ${USER_THEME_MAX_BYTES}-byte cap`);
    });
  });

  test("oversize valid JSON refuses over-cap with size, not malformed", () => {
    const body = JSON.stringify(valid("Padded")) + " ".repeat(USER_THEME_MAX_BYTES);
    withThemes({ "padded.json": body }, (_dir, home) => {
      const { themes, problems } = loadUserThemes({ home });
      expect(themes).toEqual([]);
      expect(problems).toHaveLength(1);
      expect(problems[0]!.reason).toContain(`over ${USER_THEME_MAX_BYTES}-byte cap (${body.length} bytes)`);
    });
  });

  test("contrast floor boundary: readable light-on-dark and dark-on-light pass", () => {
    withThemes(
      {
        "a.json": valid("Paper", { foreground: "#1a1a1a", background: "#fafafa" }),
        "b.json": valid("Ink", { foreground: "#f5f5f5", background: "#111111" }),
      },
      (_dir, home) => {
        expect(loadUserThemes({ home }).themes.map((t) => t.name)).toEqual(["Paper", "Ink"]);
      },
    );
  });
});
