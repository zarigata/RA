// P12.4 — FEVERBUG central brand registry + feverbug launcher +
// opt-in migration. Pins: registry identity/tokens from the signed-off
// brand doc, legacy compat inputs recorded (never rewritten), the
// feverbug launcher dispatching the same CLI as `ra`, install PATH
// collision never overwriting a foreign `feverbug`, and migration
// being opt-in / idempotent / rollback-safe with checkpoints,
// sessions, skills, permissions, budgets, endpoints, aliases, and
// local-only flags preserved byte-for-byte and no secrets copied.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRAND, invokedAsFeverbug, invokedCommand } from "../src/brand.ts";
import {
  BRAND_MARKER_FILE,
  PRESERVED_STATE,
  applyBrandMigration,
  brandOptedIn,
  rollbackBrandMigration,
} from "../src/brand-migration.ts";
import { RA_VERSION } from "../../anubis/src/version.ts";

const root = join(import.meta.dir, "..", "..");

describe("brand registry identity", () => {
  test("display/prose/command/author/taglines match the signed-off doc", () => {
    expect(BRAND.displayName).toBe("FEVERBUG");
    expect(BRAND.proseName).toBe("FeverBug");
    expect(BRAND.command).toBe("feverbug");
    expect(BRAND.formerly).toBe("RA");
    expect(BRAND.author).toBe("FeverDream.dev");
    expect(BRAND.authorLink).toBe("https://feverdream.dev");
    expect(BRAND.tagline).toBe("Code like it's 1999. Think like it's tomorrow.");
    expect(BRAND.secondaryLine).toBe("Your machine. Your rules.");
    // `fb` stays unregistered until collision-checked (doc + P12.2).
    expect(BRAND.command).not.toBe("fb");
    expect(BRAND.legacyCommands).toEqual(["ra", "anubis"]);
  });

  test("version scheme maintained: registry version is RA_VERSION", () => {
    expect(BRAND.version).toBe(RA_VERSION);
    expect(BRAND.version).toMatch(/^\d+\.\d$/);
  });

  test("theme tokens match the brand doc palette", () => {
    expect(BRAND.theme.dark.violet).toBe("#AC91FF");
    expect(BRAND.theme.dark.lime).toBe("#CAFF16");
    expect(BRAND.theme.dark.cyan).toBe("#70F4DA");
    expect(BRAND.theme.dark.coral).toBe("#FF6D85");
    expect(BRAND.theme.dark.amber).toBe("#FFCB68");
    expect(BRAND.theme.dark.void).toBe("#111019");
    expect(BRAND.theme.dark.panel).toBe("#1B1928");
    expect(BRAND.theme.light.canvas).toBe("#F5F2E8");
    for (const v of Object.values(BRAND.theme.dark)) {
      expect(v).toMatch(/^#[0-9A-F]{6}$/);
    }
  });

  test("functional roles, no god names; asset paths exist on disk", () => {
    expect(BRAND.roles).toEqual([
      "Planner",
      "Builder",
      "Verifier",
      "Reviewer",
      "Researcher",
      "Memory",
      "Router",
    ]);
    for (const p of Object.values(BRAND.assets)) {
      expect(existsSync(join(root, p)), `asset path ${p}`).toBe(true);
    }
  });

  test("legacy compat inputs recorded, not rewritten", () => {
    expect(BRAND.compat.envPrefixes).toEqual(["RA_", "ANUBIS_"]);
    expect(BRAND.compat.stateDir).toBe("~/.ra");
    expect(BRAND.compat.projectFile).toBe("RA.md");
    expect(BRAND.compat.configFiles).toEqual(["ra.json", "anubis.json"]);
  });

  test("registry is frozen against surface-local mutation", () => {
    expect(Object.isFrozen(BRAND)).toBe(true);
    expect(Object.isFrozen(BRAND.theme.dark)).toBe(true);
    expect(Object.isFrozen(BRAND.legacyCommands)).toBe(true);
  });
});

describe("invoked command resolution", () => {
  test("feverbug / legacy / unknown / direct-entry paths", () => {
    expect(invokedCommand("/home/u/.local/bin/feverbug")).toBe("feverbug");
    expect(invokedCommand("C:\\tools\\feverbug.cmd")).toBe("feverbug");
    expect(invokedCommand("/home/u/.local/bin/ra")).toBe("ra");
    expect(invokedCommand("/home/u/.local/bin/anubis")).toBe("anubis");
    expect(invokedCommand("/repo/ra/src/cli.ts")).toBeNull();
    expect(invokedCommand("/usr/bin/bun")).toBeNull();
    expect(invokedCommand(undefined)).toBeNull();
    expect(invokedCommand("")).toBeNull();
    expect(invokedAsFeverbug("/x/feverbug")).toBe(true);
    expect(invokedAsFeverbug("/x/ra")).toBe(false);
  });
});

function fixtureState(): { dir: string; files: Map<string, string> } {
  const dir = mkdtempSync(join(tmpdir(), "feverbug-state-"));
  const files = new Map<string, string>();
  // One file per preserved category, plus a secret-bearing config.
  for (const cat of PRESERVED_STATE) {
    const p = join(dir, cat, "state.json");
    mkdirSync(join(dir, cat), { recursive: true });
    const body = JSON.stringify({ category: cat, localOnly: true, budget: 42 });
    writeFileSync(p, body);
    files.set(p, body);
  }
  const secret = join(dir, "endpoints", "secret.env");
  writeFileSync(secret, "OLLAMA_API_KEY=fixture-secret-value\n");
  files.set(secret, "OLLAMA_API_KEY=fixture-secret-value\n");
  return { dir, files };
}

function expectPreserved(files: Map<string, string>): void {
  for (const [p, body] of files) {
    expect(readFileSync(p, "utf8"), `preserved ${p}`).toBe(body);
  }
}

describe("opt-in brand migration", () => {
  test("preserved categories cover the P12.4 list", () => {
    expect([...PRESERVED_STATE]).toEqual([
      "checkpoints",
      "sessions",
      "skills",
      "permissions",
      "budgets",
      "endpoints",
      "aliases",
      "local-only-flags",
    ]);
  });

  test("no opt-in: nothing written, state untouched", () => {
    const { dir, files } = fixtureState();
    try {
      const r = applyBrandMigration(dir, { optIn: false });
      expect(r.status).toBe("refused-no-opt-in");
      expect(existsSync(join(dir, BRAND_MARKER_FILE))).toBe(false);
      expect(brandOptedIn(dir)).toBe(false);
      expectPreserved(files);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("opt-in applies marker only; idempotent; no secrets copied", () => {
    const { dir, files } = fixtureState();
    try {
      const r = applyBrandMigration(dir, { optIn: true });
      expect(r.status).toBe("applied");
      const marker = readFileSync(join(dir, BRAND_MARKER_FILE), "utf8");
      expect(JSON.parse(marker)).toEqual({
        brand: "FEVERBUG",
        command: "feverbug",
        formerly: "RA",
        version: RA_VERSION,
        optedIn: true,
      });
      expect(marker).not.toContain("fixture-secret-value");
      expect(brandOptedIn(dir)).toBe(true);
      expectPreserved(files);
      // Idempotent: second run is a no-op, marker bytes unchanged.
      const r2 = applyBrandMigration(dir, { optIn: true });
      expect(r2.status).toBe("already-applied");
      expect(readFileSync(join(dir, BRAND_MARKER_FILE), "utf8")).toBe(marker);
      expectPreserved(files);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rollback removes only the marker; second rollback is a no-op", () => {
    const { dir, files } = fixtureState();
    try {
      applyBrandMigration(dir, { optIn: true });
      expect(rollbackBrandMigration(dir).status).toBe("rolled-back");
      expect(existsSync(join(dir, BRAND_MARKER_FILE))).toBe(false);
      expect(brandOptedIn(dir)).toBe(false);
      expectPreserved(files);
      expect(rollbackBrandMigration(dir).status).toBe("nothing-to-roll-back");
      expectPreserved(files);
      // Re-opt-in after rollback works (recovery path).
      expect(applyBrandMigration(dir, { optIn: true }).status).toBe("applied");
      expectPreserved(files);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("foreign or corrupt marker: refused, never overwritten", () => {
    const { dir, files } = fixtureState();
    try {
      const p = join(dir, BRAND_MARKER_FILE);
      writeFileSync(p, "{not json");
      expect(applyBrandMigration(dir, { optIn: true }).status).toBe(
        "refused-foreign-marker",
      );
      expect(rollbackBrandMigration(dir).status).toBe("refused-foreign-marker");
      expect(readFileSync(p, "utf8")).toBe("{not json");
      writeFileSync(p, JSON.stringify({ brand: "OTHER", command: "other", optedIn: true }));
      expect(applyBrandMigration(dir, { optIn: true }).status).toBe(
        "refused-foreign-marker",
      );
      expect(brandOptedIn(dir)).toBe(false);
      expectPreserved(files);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("feverbug launcher dispatches the same CLI", () => {
  function versionOf(launcher: string): string {
    const r = spawnSync(launcher, ["--version"], {
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(r.status, `${launcher} --version stderr: ${r.stderr}`).toBe(0);
    return r.stdout;
  }

  test("anubis/bin/feverbug == anubis/bin/ra output", () => {
    const feverbug = versionOf(join(root, "anubis", "bin", "feverbug"));
    const ra = versionOf(join(root, "anubis", "bin", "ra"));
    expect(feverbug).toBe(ra);
    expect(feverbug).toContain(RA_VERSION);
  });

  test("ra/bin/feverbug == ra/bin/ra output; windows launcher present", () => {
    expect(versionOf(join(root, "ra", "bin", "feverbug"))).toBe(
      versionOf(join(root, "ra", "bin", "ra")),
    );
    const cmd = readFileSync(join(root, "ra", "bin", "feverbug.cmd"), "utf8");
    expect(cmd).toContain("src\\cli.ts");
  });
});

describe("install PATH collision", () => {
  function runInstall(dest: string, home: string) {
    const envFile = join(root, "anubis", ".env");
    const envExisted = existsSync(envFile);
    try {
      return spawnSync("bash", [join(root, "install"), "--non-interactive"], {
        encoding: "utf8",
        timeout: 60_000,
        env: { ...process.env, HOME: home, RA_INSTALL_DIR: dest },
      });
    } finally {
      // Installer seeds anubis/.env on first run; keep the tree clean.
      if (!envExisted && existsSync(envFile)) rmSync(envFile);
    }
  }

  test("clean install links feverbug beside ra/anubis, re-run idempotent", () => {
    const home = mkdtempSync(join(tmpdir(), "feverbug-home-"));
    const dest = join(home, "bin");
    try {
      const r = runInstall(dest, home);
      expect(r.status, r.stderr).toBe(0);
      for (const name of ["ra", "anubis", "feverbug"]) {
        expect(lstatSync(join(dest, name)).isSymbolicLink(), name).toBe(true);
      }
      expect(readlinkSync(join(dest, "feverbug"))).toBe(
        join(root, "anubis", "bin", "feverbug"),
      );
      const r2 = runInstall(dest, home);
      expect(r2.status, r2.stderr).toBe(0);
      expect(r2.stderr).not.toContain("PATH collision");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("foreign feverbug in DEST is never overwritten", () => {
    const home = mkdtempSync(join(tmpdir(), "feverbug-home-"));
    const dest = join(home, "bin");
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, "feverbug"), "#!/bin/sh\necho foreign-tool\n");
    try {
      const r = runInstall(dest, home);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).toContain("PATH collision");
      expect(readFileSync(join(dest, "feverbug"), "utf8")).toContain("foreign-tool");
      expect(lstatSync(join(dest, "feverbug")).isSymbolicLink()).toBe(false);
      // Legacy commands still installed.
      expect(existsSync(join(dest, "ra"))).toBe(true);
      expect(existsSync(join(dest, "anubis"))).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
