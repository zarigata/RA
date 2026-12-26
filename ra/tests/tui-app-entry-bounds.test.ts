// W1-m tui/app.ts startTui entry bounds (loop 0646Z): probe pre-fix
// startTui ran side effects (dirs/env/locale/active-session) and
// mutated the caller's opts.cwd before delegating; with an active
// session present, null opts raw-threw TypeError reading remoteUrl,
// and on a TTY the fullscreen path consumed junk effort/model/
// sessionId/remoteUrl unbounded (legacy path already snapshot).
// Now startTui snapshots via the legacy gate before any side
// effect, refuses an unusable cwd by name, drops junk optional
// fields by name, never mutates the caller's object, and only
// adopts a bounded active-session cwd. Hostile values are never
// stringified. Synthetic fixtures only, recorded lane (headless
// legacy delegate, temp HOME).
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("startTui entry bounds: headless integration (temp HOME)", () => {
  test("null refuses by name with active session; junk drops; caller unmutated", () => {
    const home = mkdtempSync(join(tmpdir(), "ra-app-home-"));
    const work = mkdtempSync(join(tmpdir(), "ra-app-work-"));
    const other = mkdtempSync(join(tmpdir(), "ra-app-other-"));
    const appPath = join(import.meta.dir, "..", "src", "tui", "app.ts");
    const legacyPath = join(import.meta.dir, "..", "src", "tui", "legacy.ts");
    const script = `
      import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
      import { join } from "node:path";
      const { startTui } = await import(${JSON.stringify(appPath)});
      const { startLegacyTui } = await import(${JSON.stringify(legacyPath)});
      const work = ${JSON.stringify(work)};
      const other = ${JSON.stringify(other)};
      // Seed a session in "other" and point the active-session
      // pointer at it, so startTui's active-session branch fires.
      await startLegacyTui({ cwd: other, headless: true });
      const dir = join(process.env.HOME, ".ra", "sessions");
      const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
      const seeded = JSON.parse(readFileSync(join(dir, files[0]), "utf-8"));
      writeFileSync(join(process.env.HOME, ".ra", "active-session.json"),
        JSON.stringify({ id: seeded.id, cwd: other }));
      for (const [name, v] of [["NULL", null], ["SYMBOL", { cwd: Symbol("x") }],
          ["HUGE", { cwd: "/tmp/" + "a".repeat(100000) }]]) {
        try { await startTui(v); console.log(name + ":started"); }
        catch (e) { console.log(name + ":" + e.constructor.name + ":" + e.message); }
      }
      const evil = { cwd: work, headless: true };
      Object.defineProperty(evil, "remoteUrl", { get() { throw new Error("boom"); } });
      Object.defineProperty(evil, "model", { get() { throw new Error("boom"); } });
      await startTui(evil);
      console.log("EVIL:done cwd=" + evil.cwd);
      const junk = { cwd: work, headless: true, effort: "turbo",
        permissionMode: "yolo", editReview: "never",
        model: "m".repeat(100000), sessionId: "s".repeat(100000) };
      await startTui(junk);
      console.log("JUNK:done cwd=" + junk.cwd + " modelLen=" + junk.model.length);
      const sane = { cwd: work, headless: true, effort: "high",
        permissionMode: "plan", editReview: "review", model: "ollama-cloud/glm-5.2" };
      await startTui(sane);
      console.log("SANE:done cwd=" + sane.cwd);
    `;
    try {
      const r = spawnSync(process.execPath, ["-e", script], {
        encoding: "utf-8", timeout: 60_000,
        env: { ...process.env, HOME: home, RA_LEGACY_TUI: "1" },
      });
      expect(r.status).toBe(0);
      // Named refusal, never a raw TypeError, even with an active session.
      expect(r.stdout).toContain("NULL:Error:ra: TUI options must be an object");
      expect(r.stdout).toContain("SYMBOL:Error:ra: TUI cwd must be");
      expect(r.stdout).toContain("HUGE:Error:ra: TUI cwd must be");
      expect(r.stdout).not.toContain("TypeError");
      // Throwing getters degrade; caller object never mutated
      // (active-session cwd adoption happens on the snapshot only).
      expect(r.stdout).toContain(`EVIL:done cwd=${work}`);
      expect(r.stdout).toContain(`JUNK:done cwd=${work} modelLen=100000`);
      expect(r.stdout).toContain(`SANE:done cwd=${work}`);
      // Bounded named warning, no unbounded echo of junk values.
      expect(r.stderr).toContain("ignoring invalid TUI option(s)");
      expect(r.stderr.length).toBeLessThan(2_000);
      expect(r.stderr).not.toContain("s".repeat(200));
      expect(r.stderr).not.toContain("turbo");
      // Nothing junk persisted into any session store.
      const dir = join(home, ".ra", "sessions");
      for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
        const body = readFileSync(join(dir, f), "utf-8");
        expect(body).not.toContain("turbo");
        expect(body).not.toContain("yolo");
        const s = JSON.parse(body);
        if (s.effort !== undefined) expect(["low", "standard", "high"]).toContain(s.effort);
        if (typeof s.modelOverride === "string")
          expect(s.modelOverride.length).toBeLessThanOrEqual(256);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(work, { recursive: true, force: true });
      rmSync(other, { recursive: true, force: true });
    }
  });
});
