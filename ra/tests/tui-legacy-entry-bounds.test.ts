// W1-m tui/legacy.ts entry bounds (loop 0446Z): probe pre-fix
// raw-threw TypeError/ENAMETOOLONG on null/junk/missing/huge cwd,
// echoed a 100k-char sessionId unbounded, and persisted junk
// effort/permissionMode/editReview/model (100k + control chars)
// into the session store. Now a validated snapshot refuses an
// unusable cwd by name and drops junk optional fields by name;
// hostile values are never stringified. Sane inputs unchanged.
// Synthetic fixtures only, recorded lane (headless, temp HOME).
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshotLegacyTuiOptions } from "../src/tui/legacy.ts";

const junk = [null, undefined, 42, "nope", true, Symbol("x"), [], 10n] as unknown[];

describe("legacy TUI entry bounds: snapshot gate", () => {
  test("junk options / junk cwd refuse by name, never raw-throw", () => {
    for (const j of junk) {
      expect(() => snapshotLegacyTuiOptions(j)).toThrow("legacy TUI options must be an object");
    }
    for (const cwd of [undefined, null, 42, "", "x".repeat(100_000), "/tmp/\x1b[31mEVIL", 10n, {}]) {
      expect(() => snapshotLegacyTuiOptions({ cwd, headless: true })).toThrow("legacy TUI cwd must be");
    }
  });

  test("junk optional fields drop by name, never mint junk state", () => {
    const { options, dropped } = snapshotLegacyTuiOptions({
      cwd: "/tmp/work", headless: true,
      effort: "turbo", permissionMode: "yolo", editReview: "never",
      model: "m".repeat(100_000), sessionId: "s".repeat(100_000), remoteUrl: 42,
    });
    expect(options).toEqual({ cwd: "/tmp/work", headless: true, remoteUrl: null,
      sessionId: undefined, model: undefined, effort: undefined,
      permissionMode: undefined, editReview: undefined });
    expect(dropped.sort()).toEqual(
      ["editReview", "effort", "model", "permissionMode", "remoteUrl", "sessionId"]);
  });

  test("control/whitespace/BigInt/cyclic/evil-toString fields drop un-echoed", () => {
    let evilCalls = 0;
    const evil = { toString() { evilCalls++; return "EVIL"; } };
    const cyclic: Record<string, unknown> = { cwd: "/tmp/work", headless: true };
    cyclic.self = cyclic;
    const { options, dropped } = snapshotLegacyTuiOptions({
      ...cyclic, model: evil, sessionId: "a b\x1b[31m", remoteUrl: "http://x/\x07",
      effort: 10n, permissionMode: cyclic, editReview: ["review"],
    });
    expect(options.model).toBeUndefined();
    expect(options.sessionId).toBeUndefined();
    expect(options.remoteUrl).toBeNull();
    expect(dropped.length).toBe(6);
    expect(evilCalls).toBe(0);
    expect(snapshotLegacyTuiOptions({ cwd: "/tmp", model: "a b" }).options.model).toBeUndefined();
    expect(snapshotLegacyTuiOptions({ cwd: "/tmp", model: "\x1b[31mEVIL" }).options.model).toBeUndefined();
  });

  test("throwing getters degrade to dropped/absent, never raw-throw", () => {
    const evil: Record<string, unknown> = { cwd: "/tmp/work", headless: true };
    Object.defineProperty(evil, "model", { get() { throw new Error("boom"); } });
    Object.defineProperty(evil, "effort", { get() { throw new Error("boom"); } });
    const { options } = snapshotLegacyTuiOptions(evil);
    expect(options.cwd).toBe("/tmp/work");
    expect(options.model).toBeUndefined();
    expect(options.effort).toBeUndefined();
    const noCwd: Record<string, unknown> = { headless: true };
    Object.defineProperty(noCwd, "cwd", { get() { throw new Error("boom"); } });
    expect(() => snapshotLegacyTuiOptions(noCwd)).toThrow("legacy TUI cwd must be");
  });

  test("sane options pass through unchanged; snapshot is mutation-safe", () => {
    const sane = {
      cwd: "/tmp/work", headless: true, remoteUrl: "http://127.0.0.1:8791",
      sessionId: "sess-abc123", model: "ollama-cloud/glm-5.2",
      effort: "high", permissionMode: "read-only", editReview: "review",
    } as const;
    const { options, dropped } = snapshotLegacyTuiOptions({ ...sane });
    expect(options).toEqual({ ...sane });
    expect(dropped).toEqual([]);
    const mutable = { cwd: "/tmp/work", model: "a/b" };
    const snap = snapshotLegacyTuiOptions(mutable).options;
    mutable.cwd = "/tmp/evil"; mutable.model = "evil";
    expect(snap.cwd).toBe("/tmp/work");
    expect(snap.model).toBe("a/b");
    // Absent optionals stay absent (no dropped noise), remoteUrl null.
    const bare = snapshotLegacyTuiOptions({ cwd: "/tmp/work" });
    expect(bare.dropped).toEqual([]);
    expect(bare.options.remoteUrl).toBeNull();
    expect(bare.options.headless).toBeUndefined();
  });
});

describe("legacy TUI entry bounds: headless integration (temp HOME)", () => {
  test("junk fields never persist; null refuses by name; sane persists", () => {
    const home = mkdtempSync(join(tmpdir(), "ra-legacy-home-"));
    const work = mkdtempSync(join(tmpdir(), "ra-legacy-work-"));
    const legacyPath = join(import.meta.dir, "..", "src", "tui", "legacy.ts");
    const script = `
      const { startLegacyTui } = await import(${JSON.stringify(legacyPath)});
      const work = ${JSON.stringify(work)};
      try { await startLegacyTui(null); console.log("NULL:started"); }
      catch (e) { console.log("NULL:" + e.message); }
      await startLegacyTui({ cwd: work, headless: true, effort: "turbo",
        permissionMode: "yolo", editReview: "never",
        model: "m".repeat(100000), sessionId: "s".repeat(100000) });
      console.log("JUNK:done");
      await startLegacyTui({ cwd: work, headless: true, effort: "high",
        permissionMode: "plan", editReview: "review", model: "ollama-cloud/glm-5.2" });
      console.log("SANE:done");
    `;
    try {
      const r = spawnSync(process.execPath, ["-e", script], {
        encoding: "utf-8", timeout: 60_000,
        env: { ...process.env, HOME: home },
      });
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("NULL:ra: legacy TUI options must be an object");
      expect(r.stdout).toContain("JUNK:done");
      expect(r.stdout).toContain("SANE:done");
      // Bounded named warning, no unbounded echo of junk values.
      expect(r.stderr).toContain("ignoring invalid legacy TUI option(s)");
      expect(r.stderr.length).toBeLessThan(2_000);
      expect(r.stderr).not.toContain("s".repeat(200));
      const dir = join(home, ".ra", "sessions");
      const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
      expect(files.length).toBeGreaterThan(0);
      for (const f of files) {
        const body = readFileSync(join(dir, f), "utf-8");
        expect(body.length).toBeLessThan(10_000);
        expect(body).not.toContain("turbo");
        expect(body).not.toContain("yolo");
        expect(body).not.toContain("\x1b");
        const s = JSON.parse(body);
        if (s.effort !== undefined) expect(["low", "standard", "high"]).toContain(s.effort);
        if (s.permissionMode !== undefined)
          expect(["ask", "auto", "read-only", "plan"]).toContain(s.permissionMode);
        if (typeof s.modelOverride === "string")
          expect(s.modelOverride.length).toBeLessThanOrEqual(256);
      }
      const all = files.map((f) => readFileSync(join(dir, f), "utf-8")).join("\n");
      expect(all).toContain('"effort": "high"');
      expect(all).toContain('"permissionMode": "plan"');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(work, { recursive: true, force: true });
    }
  }, 90_000);
});
