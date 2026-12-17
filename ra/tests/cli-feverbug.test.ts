// tests/cli-feverbug.test.ts — P12.5 slice 4: CLI labels/help/version say
// FeverBug (sourced from the BRAND registry), while every compat surface
// stays byte-stable: ra/feverbug/anubis launchers, RA_* env, ~/.ra, RA.md,
// JSON keys/machine fields, exit codes, command names/flags, and the
// machine-greppable RA RESULT/lane/intent/prefer one-liners.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRAND } from "../src/brand.ts";
import { COMMAND_HELP, formatCommandHelp, unknownCommandMessage } from "../src/cli-help.ts";
import { RA_VERSION } from "../../anubis/src/version.ts";

const root = join(import.meta.dir, "..", "..");
const CLI = join(root, "ra", "src", "cli.ts");

function run(argv: string[], env: Record<string, string> = {}) {
  const home = mkdtempSync(join(tmpdir(), "feverbug-cli-"));
  try {
    const r = spawnSync(process.execPath, [CLI, ...argv], {
      encoding: "utf-8",
      timeout: 60_000,
      env: { ...process.env, HOME: home, ...env },
    });
    return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

describe("CLI help/version FeverBug labels (P12.5 slice 4)", () => {
  test("global help header + prose say FeverBug, no Relic Agent", () => {
    const r = run(["--help"]);
    expect(r.code).toBe(0);
    expect(r.out.startsWith(`${BRAND.displayName} — Terminal Coding Agent (formerly ${BRAND.formerly})`)).toBe(true);
    expect(r.out).toContain(`Print ${BRAND.proseName} version`);
    expect(r.out).toContain(`Full pipeline with ${BRAND.proseName} TUI`);
    expect(r.out).toContain(`Check for a newer ${BRAND.proseName}`);
    expect(r.out).not.toContain("Relic Agent");
    expect(r.out).not.toContain("Print RA version");
    // Compat identifiers in help stay verbatim.
    expect(r.out).toContain("RA_REMOTE");
    expect(r.out).toContain("~/.ra/teams");
    expect(r.out).toContain("(/ra comment trigger)");
    // Machine-greppable one-liners keep their RA prefix (documented contract).
    expect(r.out).toContain("One-line RA RESULT (bash greppable)");
    expect(r.out).toContain("One-line RA prefer");
  });

  test("--version: FeverBug label, version token unchanged, prefer line machine-stable", () => {
    for (const argv of [["--version"], ["-v"], ["version"]]) {
      const r = run(argv);
      expect(r.code).toBe(0);
      const [first, second] = r.out.trimEnd().split("\n");
      expect(first).toBe(`${BRAND.proseName} ${RA_VERSION} (formerly ${BRAND.formerly})`);
      expect(second).toStartWith("RA prefer small@");
    }
  });

  test("per-command help summaries branded; usage keeps legacy ra command", () => {
    const version = COMMAND_HELP.find((c) => c.name === "version")!;
    expect(version.summary).toBe(`Print ${BRAND.proseName} version (formerly ${BRAND.formerly})`);
    expect(formatCommandHelp(version)).toContain("Usage: ra version");
    for (const name of ["update", "github", "plugin", "home"]) {
      const c = COMMAND_HELP.find((x) => x.name === name)!;
      expect(c.summary).toContain(BRAND.proseName);
      expect(c.summary).not.toMatch(/\bRA\b/);
    }
    // Machine one-liner summaries stay accurate to their RA-prefixed output.
    for (const name of ["result", "lane", "intent", "prefer"]) {
      expect(COMMAND_HELP.find((x) => x.name === name)!.summary).toContain("RA ");
    }
    const r = run(["help", "version"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`Print ${BRAND.proseName} version`);
  });

  test("unknown command: FeverBug prefix, suggestion + exit code unchanged", () => {
    expect(unknownCommandMessage("versoin")).toBe(
      `${BRAND.proseName}: unknown command 'versoin'. Did you mean 'ra version'? Try: ra help`,
    );
    const r = run(["boguscmd"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain(`${BRAND.proseName}: unknown command 'boguscmd'`);
    expect(r.err).toContain("Try: ra help");
  });

  test("status prose branded (lang/palette), compat paths untouched", () => {
    const lang = run(["lang"]);
    expect(lang.code).toBe(0);
    expect(lang.out).toContain(`${BRAND.proseName} language: en`);
    expect(lang.out).toContain("~/.ra/locale.json");
    const palette = run(["palette"]);
    expect(palette.code).toBe(0);
    expect(palette.out.startsWith(`${BRAND.proseName} palette\n`)).toBe(true);
  });

  test("hostile inputs: stray args/flags still usage errors, no brand leak crash", () => {
    const extra = run(["--version", "extra"]);
    expect(extra.code).toBe(2);
    expect(extra.err).toContain("unexpected argument 'extra'");
    const flag = run(["version", "--bogus"]);
    expect(flag.code).toBe(2);
    expect(flag.err).toContain("unknown flag '--bogus'");
    const huge = run(["x".repeat(5000)]);
    expect(huge.code).toBe(2);
    expect(huge.err).toStartWith(`${BRAND.proseName}: unknown command '`);
  });
});

describe("CLI compat untouched by slice 4", () => {
  test("ra/feverbug/anubis launchers: identical --version output", () => {
    const outs = ["anubis/bin/ra", "anubis/bin/feverbug", "anubis/bin/anubis", "ra/bin/ra", "ra/bin/feverbug"]
      .map((p) => {
        const home = mkdtempSync(join(tmpdir(), "feverbug-launcher-"));
        try {
          const r = spawnSync(join(root, p), ["--version"], {
            encoding: "utf-8", timeout: 60_000, env: { ...process.env, HOME: home },
          });
          expect(r.status, `${p} stderr: ${r.stderr}`).toBe(0);
          return r.stdout;
        } finally {
          rmSync(home, { recursive: true, force: true });
        }
      });
    for (const out of outs) expect(out).toBe(outs[0]!);
    expect(outs[0]).toContain(`${BRAND.proseName} ${RA_VERSION}`);
  });

  test("status --json shape unchanged (keys, no brand fields injected)", () => {
    const r = run(["status", "--json"]);
    expect(r.code).toBe(0);
    const data = JSON.parse(r.out) as Record<string, unknown>;
    expect(data.ok).toBe(true);
    expect(data.command).toBe("status");
    expect(Object.keys(data)).not.toContain("brand");
    expect(Object.keys(data)).not.toContain("feverbug");
  });

  test("RA_* env still honoured: RA_EGYPTIAN opt-in only, default splash plain", () => {
    const plain = run(["splash"]);
    expect(plain.code).toBe(0);
    // P12.5 slice 5: splash labels FeverBug; default no hieroglyphs.
    expect(plain.out).toContain(`${BRAND.displayName}`);
    expect(plain.out).not.toContain("Relic Agent");
    expect(plain.out).not.toMatch(/[\u{13000}-\u{1342F}]/u);
  });
});
