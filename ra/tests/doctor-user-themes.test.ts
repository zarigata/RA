// tests/doctor-user-themes.test.ts — W1-m residual: refused user
// theme files (~/.ra/themes/*.json) surface in `ra doctor` as the
// config.user-themes check instead of silently never appearing.
// None = info (named absence), loaded = pass with names, refused =
// config-class fail naming file + reason (capped, scrubbed — doctor
// --json stays paste-safe). Pure helper + one spawned doctor --json
// with a temp HOME carrying one valid + one refused theme. No network
// beyond refused localhost probes.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doctorExitCode, userThemeDoctorChecks, type DoctorCheck } from "../src/doctor.ts";
import { loadUserThemes, type ColorPalette } from "../../anubis/src/ui.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

const palette = (name: string): ColorPalette => ({
  name,
  foreground: "#ffffff",
  background: "#101018",
  accent: "#ac91ff",
  muted: "#9a9ab0",
  success: "#caff16",
  warning: "#ffcc33",
  error: "#ff5577",
});

describe("userThemeDoctorChecks", () => {
  test("none: info named absence, never fails doctor", () => {
    const checks = userThemeDoctorChecks({ themes: [], problems: [] });
    expect(checks).toHaveLength(1);
    expect(checks[0]!.id).toBe("config.user-themes");
    expect(checks[0]!.category).toBe("config");
    expect(checks[0]!.status).toBe("info");
    expect(checks[0]!.detail).toContain("~/.ra/themes/*.json");
    expect(doctorExitCode(checks)).toBe(0);
  });

  test("loaded only: pass with count + names", () => {
    const checks = userThemeDoctorChecks({ themes: [palette("Fever"), palette("Orchid")], problems: [] });
    expect(checks[0]!.status).toBe("pass");
    expect(checks[0]!.name).toContain("2 loaded: Fever, Orchid");
    expect(doctorExitCode(checks)).toBe(0);
  });

  test("refused: config-class fail naming file + reason, fix line, exit 3", () => {
    const checks = userThemeDoctorChecks({
      themes: [palette("Fever")],
      problems: [{ file: "broken.json", reason: "malformed JSON" }],
    });
    expect(checks[0]!.status).toBe("fail");
    expect(checks[0]!.name).toContain("1 loaded, 1 refused");
    expect(checks[0]!.detail).toContain("broken.json: malformed JSON");
    expect(checks[0]!.fix).toContain("~/.ra/themes");
    expect(doctorExitCode(checks)).toBe(3);
  });

  test("cap: detail shows 8, count stays honest with +N more", () => {
    const problems = Array.from({ length: 20 }, (_, i) => ({ file: `t${i}.json`, reason: "malformed JSON" }));
    const checks = userThemeDoctorChecks({ themes: [], problems });
    expect(checks[0]!.name).toContain("0 loaded, 20 refused");
    expect(checks[0]!.detail).toContain("+12 more refused");
    expect(checks[0]!.detail).not.toContain("t19.json");
  });

  test("hostile: secret-shaped filename/field, control chars, huge reason scrubbed + capped", () => {
    const checks = userThemeDoctorChecks({
      themes: [],
      problems: [{
        file: "sk-abcdefgh12345678.json",
        reason: `unexpected field(s): api_key=supersecretvalue\u0007 ${"x".repeat(5000)}`,
      }],
    });
    const blob = JSON.stringify(checks);
    expect(blob).not.toContain("sk-abcdefgh12345678");
    expect(blob).not.toContain("supersecretvalue");
    expect(blob).not.toContain("\u0007");
    expect(checks[0]!.detail!.length).toBeLessThan(400);
  });

  test("hostile shape: null-ish result never crashes", () => {
    // @ts-expect-error deliberate hostile input
    expect(userThemeDoctorChecks(null)[0]!.status).toBe("info");
    // @ts-expect-error deliberate hostile input
    expect(userThemeDoctorChecks({ themes: "nope", problems: [{}] })[0]!.status).toBe("fail");
  });

  test("loader integration: real files -> check names the refused one", () => {
    const home = mkdtempSync(join(tmpdir(), "ra-doctor-themes-"));
    try {
      const dir = join(home, ".ra", "themes");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "fever.json"), JSON.stringify(palette("Fever")));
      writeFileSync(join(dir, "dim.json"), JSON.stringify({ ...palette("Dim"), foreground: "#111111" }));
      const checks = userThemeDoctorChecks(loadUserThemes({ home }));
      expect(checks[0]!.status).toBe("fail");
      expect(checks[0]!.detail).toContain("dim.json");
      expect(checks[0]!.detail).toContain("contrast");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("ra doctor --json (spawned, temp HOME themes)", () => {
  test("refused theme surfaces machine-readably; valid theme counted", () => {
    const home = mkdtempSync(join(tmpdir(), "ra-doctor-themes-spawn-"));
    try {
      const dir = join(home, ".ra", "themes");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "fever.json"), JSON.stringify(palette("Fever")));
      writeFileSync(join(dir, "broken.json"), "{not json");
      const r = spawnSync(process.execPath, [CLI, "doctor", "--json"], {
        encoding: "utf-8",
        timeout: 120_000,
        env: {
          ...process.env,
          HOME: home,
          OLLAMA_LAN_URL: "http://127.0.0.1:1",
          OLLAMA_LOCAL_URL: "http://127.0.0.1:1",
          OLLAMA_API_KEY: "",
          ZAI_API_KEY: "",
        },
      });
      const report = JSON.parse(r.stdout ?? "{}") as { checks: DoctorCheck[]; lines?: string[] };
      const check = report.checks.find((c) => c.id === "config.user-themes");
      expect(check).toBeDefined();
      expect(check!.status).toBe("fail");
      expect(check!.category).toBe("config");
      expect(check!.name).toContain("1 loaded, 1 refused");
      expect(check!.detail).toContain("broken.json: malformed JSON");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 240_000);
});
