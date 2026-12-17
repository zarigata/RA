// tests/legacy-tui-parse.test.ts — P12.5 slice 19: `bun build --compile`
// regression pin. Slice 10's prose rename turned a plain string in
// src/tui/legacy.ts into a template literal but kept the old closing `"`,
// leaving the module unparseable (odd backtick count). Source-text-only
// prose pins never imported the module, so --help/--version stayed green
// while the non-TTY / RA_LEGACY_TUI path and the compiled binary were
// broken. These pins import the module for real and bundle the whole CLI
// graph (same parser frontend as --compile, without the ~112 MB binary
// or compiler cache, so the offline list stays fast and hermetic).
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");

describe("legacy TUI module parses (slice 19 compile regression)", () => {
  test("legacy.ts imports and exports startLegacyTui", async () => {
    const mod = await import("../src/tui/legacy.ts");
    expect(typeof mod.startLegacyTui).toBe("function");
  });

  test("app.ts (static legacy importer) imports", async () => {
    const mod = await import("../src/tui/app.ts");
    expect(Object.keys(mod).length).toBeGreaterThan(0);
  });

  test("whole CLI graph bundles clean (compile frontend parse)", () => {
    const out = mkdtempSync(join(tmpdir(), "ra-bundle-parse-"));
    try {
      const r = spawnSync(
        process.execPath,
        // --target bun: --compile implies it; plain bundle defaults to
        // browser and rejects node: builtins unrelated to parse health.
        ["build", "--target", "bun", "ra/src/cli.ts", "--outdir", out],
        { cwd: root, encoding: "utf-8", timeout: 60_000 },
      );
      expect(r.stderr ?? "").not.toContain("error:");
      expect(r.status).toBe(0);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 90_000);
});
